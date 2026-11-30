import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { RA_BOOST_BENEFIT_RULES, raBoostTermsDigest, validateRaBoostTerms } from '../validate_ra_boost_terms.mjs';

export { RA_BOOST_BENEFIT_RULES };

export const RA_BOOST_PRODUCT_ID = 'aa5f492e-17d1-4f02-be28-16dad1660f84';
export const RA_BOOST_AMOUNT_MINOR = 880000;
export const RA_BOOST_DURATION_DAYS = 7;
export const RA_BOOST_TENANT = 'iSkq6G';

/** Confirmed base products from the merged /sub_hab sale and the ordinary plans. */
export const RA_BOOST_BASE_PRODUCTS = Object.freeze({
  'b91e14d1-fe6e-4d0b-be39-3e45ad86b759': 'ra',
  '4037a3a3-e551-4f9a-a9db-1410e46b8635': 'residency',
  'b2e6a9d4-53b5-4f79-87ec-3fb076381e9b': 'friendship',
});

/** Confirmed Viva limitation lists of the exact product card. */
export const RA_BOOST_DIRECTION_IDS = Object.freeze([2617, 2680, 2744, 3070, 3284, 3685, 3686,
  3687, 3935, 4588, 4790, 5278, 5280, 5549, 5550, 5551, 6181, 6306, 6326, 6859, 6977, 7291]);
export const RA_BOOST_TYPE_IDS = Object.freeze([605, 839, 847, 1013, 1613, 2349]);
const DIRECTION_IDS = RA_BOOST_DIRECTION_IDS;
const TYPE_IDS = RA_BOOST_TYPE_IDS;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

const exactIds = (rows) => Array.isArray(rows)
  ? rows.map(row => row && typeof row === 'object' ? row.id : row)
  : null;

function productFacts(product) {
  if (!product || typeof product !== 'object' || Array.isArray(product)) throw new Error('PRODUCT_CARD_NOT_OBJECT');
  if (product.id !== RA_BOOST_PRODUCT_ID) throw new Error('PRODUCT_ID_MISMATCH');
  const name = typeof product.name === 'string' ? product.name.normalize('NFKC').toLowerCase().replace(/[\s._-]+/g, '') : '';
  if (name !== 'рабуста') throw new Error('PRODUCT_NAME_MISMATCH');
  if (product.cost !== RA_BOOST_AMOUNT_MINOR || (product.discountPrice != null && product.discountPrice !== RA_BOOST_AMOUNT_MINOR)) throw new Error('PRODUCT_AMOUNT_MISMATCH');
  if (product.validityDays !== RA_BOOST_DURATION_DAYS || product.validityMonths != null) throw new Error('PRODUCT_TERM_MISMATCH');
  if (product.activationDays !== 1 || product.freezingDays !== 0) throw new Error('PRODUCT_ACTIVATION_MISMATCH');
  if (product.type !== 'GROUP' || product.variant !== 'BY_VISITS' || product.appliesTo !== 'BOOKING') throw new Error('PRODUCT_TYPE_MISMATCH');
  if (product.onlyInternalSale === true || product.internalSaleOnly === true || product.showToUser === false) throw new Error('PRODUCT_NOT_PUBLICLY_SALEABLE');
  if (product.hasStudioLimitation !== false) throw new Error('PRODUCT_STUDIO_LIMIT_UNEXPECTED');
  if (product.hasDayLimitation || product.hasTimeRangeLimitation || product.hasDayTimeLimitation) throw new Error('PRODUCT_TIME_LIMIT_UNEXPECTED');
  const directions = exactIds(product.availableDirections), types = exactIds(product.availableTypes);
  if (product.hasDirectionLimitation !== true || !directions || directions.length !== DIRECTION_IDS.length
    || !DIRECTION_IDS.every(id => directions.includes(id))) throw new Error('PRODUCT_DIRECTIONS_MISMATCH');
  if (product.hasTypeLimitation !== true || !types || types.length !== TYPE_IDS.length
    || !TYPE_IDS.every(id => types.includes(id))) throw new Error('PRODUCT_TYPES_MISMATCH');
  return {
    activationDays: 1, type: 'GROUP', variant: 'BY_VISITS', appliesTo: 'BOOKING',
    hasStudioLimitation: false, availableStudios: [],
    hasDirectionLimitation: true, availableDirections: [...DIRECTION_IDS].sort((a, b) => a - b),
    hasTypeLimitation: true, availableTypes: [...TYPE_IDS].sort((a, b) => a - b),
    hasDayLimitation: false, hasTimeRangeLimitation: false, hasDayTimeLimitation: false,
  };
}

function scopes(value) {
  if (!Array.isArray(value) || !value.length) throw new Error('SCOPES_REQUIRED');
  const seen = new Set();
  return value.map((scope) => {
    if (!scope || typeof scope !== 'object' || Array.isArray(scope)) throw new Error('SCOPE_INVALID');
    const keys = Object.keys(scope).sort().join(',');
    if (keys !== 'scopeId,stationId,targetKind') throw new Error('SCOPE_INVALID');
    if (!UUID.test(scope.stationId)) throw new Error('SCOPE_STATION_INVALID');
    if (!['NEW_GAME', 'EXISTING_GAME', 'GROUP_TRAINING', 'TOURNAMENT'].includes(scope.targetKind)) throw new Error('SCOPE_KIND_INVALID');
    if (['NEW_GAME', 'EXISTING_GAME'].includes(scope.targetKind)) {
      if (!UUID.test(scope.scopeId)) throw new Error('SCOPE_SERVICE_INVALID');
    } else if (!Number.isSafeInteger(scope.scopeId) || scope.scopeId <= 0) throw new Error('SCOPE_DIRECTION_INVALID');
    const key = scope.targetKind + ':' + scope.stationId + ':' + scope.scopeId;
    if (seen.has(key)) throw new Error('SCOPE_DUPLICATE');
    seen.add(key);
    return { targetKind: scope.targetKind, stationId: scope.stationId, scopeId: scope.scopeId };
  });
}

/**
 * Build a publication snapshot from the exact Viva product card and the approved
 * station/event scope file. No product or coverage value is inferred here.
 */
export function buildRaBoostTerms({
  product, scopes: scopeRows, baseProducts = RA_BOOST_BASE_PRODUCTS,
  validUntilMs, now = Date.now(), saleMode = 'STANDALONE',
}) {
  if (!Number.isSafeInteger(validUntilMs) || validUntilMs <= now) throw new Error('VALID_UNTIL_REQUIRED');
  if (!['STANDALONE', 'ADDON'].includes(saleMode)) throw new Error('SALE_MODE_INVALID');
  if (!baseProducts || typeof baseProducts !== 'object' || Array.isArray(baseProducts)) throw new Error('BASE_PRODUCTS_REQUIRED');
  // A standalone weekly pass needs no other subscription. The add-on contract cannot be
  // published without the base products it depends on.
  if (!Object.keys(baseProducts).length && saleMode !== 'STANDALONE') throw new Error('BASE_PRODUCTS_REQUIRED');
  for (const [id, plan] of Object.entries(baseProducts)) {
    if (!UUID.test(id) || !['residency', 'friendship', 'friendship-2', 'ra'].includes(plan)) throw new Error('BASE_PRODUCT_INVALID');
  }
  const terms = {
    tenantKey: RA_BOOST_TENANT,
    state: 'PUBLISHED',
    currency: 'RUB',
    saleEnabled: true,
    publicationDigest: '',
    validUntilMs,
    productId: RA_BOOST_PRODUCT_ID,
    productAmountMinor: RA_BOOST_AMOUNT_MINOR,
    durationDays: RA_BOOST_DURATION_DAYS,
    saleMode,
    baseProducts: Object.fromEntries(Object.entries(baseProducts).sort(([a], [b]) => a.localeCompare(b))),
    scopes: scopes(scopeRows),
    benefitRules: { ...RA_BOOST_BENEFIT_RULES },
    providerFacts: productFacts(product),
  };
  terms.publicationDigest = raBoostTermsDigest(terms);
  const checked = validateRaBoostTerms(terms, now);
  if (!checked.ok) throw new Error('TERMS_REJECTED:' + checked.errors.join(','));
  return terms;
}

function readJson(path) {
  return JSON.parse(fs.readFileSync(path, 'utf8'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, ...args] = process.argv.slice(2);
  if (command !== 'build' || args.length < 4 || args.length > 5) {
    console.error('Usage: node scripts/ra_boost/build_terms.mjs build PRODUCT.json SCOPES.json VALID_UNTIL_ISO OUTPUT.json [STANDALONE|ADDON]');
    process.exitCode = 2;
  } else {
    try {
      const validUntilMs = Date.parse(args[2]);
      const terms = buildRaBoostTerms({
        product: readJson(args[0]), scopes: readJson(args[1]), validUntilMs,
        ...(args[4] ? { saleMode: args[4] } : {}),
      });
      fs.writeFileSync(args[3], JSON.stringify(terms, null, 2) + '\n', { flag: 'wx' });
      console.log(JSON.stringify({ ok: true, output: args[3], publicationDigest: terms.publicationDigest, termsSha256: validateRaBoostTerms(terms).termsSha256 }, null, 2));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
