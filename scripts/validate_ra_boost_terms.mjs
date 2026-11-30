import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const productId = 'aa5f492e-17d1-4f02-be28-16dad1660f84';
const amountMinor = 880000;
const durationDays = 7;
const tenant = 'iSkq6G';

/**
 * The approved benefit and limit rules of the ordinary РА contour. The snapshot
 * publishes them so the ЦУП validates what is granted; no value may be inferred.
 */
export const RA_BOOST_BENEFIT_RULES = Object.freeze({
  maxActiveBookings: 8,
  freeGameMinutesPerDay: 60,
  gameOverageDiscountPercent: 30,
  groupTrainingDiscountPercent: 50,
  tournamentDiscountPercent: 50,
  proDiscountPercent: 50,
  proFreeVisit: false,
  freeFirstGroupOrTournamentPerDay: true,
});
const benefitRuleKeys = Object.keys(RA_BOOST_BENEFIT_RULES).sort().join(',');
const raBoostSource = readFileSync(new URL('./nodered_subscription_price_preview_nodes/raBoost.js', import.meta.url), 'utf8');
const readPolicy = new Function(raBoostSource + '\nreturn readPilotRaBoostPolicy;')();
const canonical = (value) => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
};
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

/** The publication digest binds every policy field except the digest itself. */
export function raBoostTermsDigest(policy) {
  const rest = Object.fromEntries(Object.entries(policy || {}).filter(([key]) => key !== 'publicationDigest'));
  return 'sha256:' + sha256(JSON.stringify(canonical(rest)));
}

export function validateRaBoostTerms(raw, now = Date.now()) {
  const errors = [];
  let policy;
  try {
    policy = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    return { ok: false, errors: ['TERMS_NOT_JSON'], policy: null };
  }
  if (!readPolicy(JSON.stringify(policy), tenant, now)) errors.push('POLICY_REJECTED');
  if (policy?.tenantKey !== tenant) errors.push('TENANT_MISMATCH');
  if (policy?.productId !== productId) errors.push('PRODUCT_MISMATCH');
  if (policy?.productAmountMinor !== amountMinor) errors.push('AMOUNT_MISMATCH');
  if (policy?.durationDays !== durationDays) errors.push('DURATION_MISMATCH');
  if (policy?.saleEnabled !== true) errors.push('SALE_DISABLED');
  if (policy?.saleMode !== 'STANDALONE' && policy?.saleMode !== 'ADDON') errors.push('SALE_MODE_MISSING');
  if (!policy?.benefitRules || typeof policy.benefitRules !== 'object' || Array.isArray(policy.benefitRules)) {
    errors.push('BENEFIT_RULES_MISSING');
  } else if (Object.keys(policy.benefitRules).sort().join(',') !== benefitRuleKeys
    || Object.entries(RA_BOOST_BENEFIT_RULES).some(([key, value]) => policy.benefitRules[key] !== value)) {
    errors.push('BENEFIT_RULES_MISMATCH');
  }
  if (policy && policy.publicationDigest !== raBoostTermsDigest(policy)) errors.push('DIGEST_MISMATCH');
  return {
    ok: errors.length === 0,
    errors,
    policy: errors.length ? null : policy,
    termsSha256: sha256(JSON.stringify(canonical(policy))),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const path = process.argv[2];
  if (!path) {
    console.error('Usage: node scripts/validate_ra_boost_terms.mjs TERMS.json');
    process.exitCode = 2;
  } else {
    try {
      const result = validateRaBoostTerms(readFileSync(path, 'utf8'));
      console.log(JSON.stringify({ ok: result.ok, errors: result.errors,
        productId, amountMinor, durationDays, termsSha256: result.termsSha256 }, null, 2));
      if (!result.ok) process.exitCode = 1;
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
