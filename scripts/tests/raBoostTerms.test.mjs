import assert from 'node:assert/strict';
import test from 'node:test';
import { raBoostTermsDigest, validateRaBoostTerms } from '../validate_ra_boost_terms.mjs';

const productId = 'aa5f492e-17d1-4f02-be28-16dad1660f84';
const providerFacts = { activationDays: 0, type: 'GROUP', variant: 'DAYS', appliesTo: 'CLIENT',
  hasStudioLimitation: false, hasDirectionLimitation: false, hasTypeLimitation: false,
  hasDayLimitation: false, hasTimeRangeLimitation: false, hasDayTimeLimitation: false,
  availableStudios: [], availableTypes: [], availableDirections: [] };
const terms = {
  tenantKey: 'iSkq6G', state: 'PUBLISHED', currency: 'RUB', saleEnabled: true,
  publicationDigest: 'sha256:' + 'a'.repeat(64), validUntilMs: Date.now() + 60000,
  productId, productAmountMinor: 880000, durationDays: 7, saleMode: 'ADDON',
  baseProducts: { '33333333-3333-4333-8333-333333333333': 'ra' },
  scopes: [{ targetKind: 'NEW_GAME', stationId: '44444444-4444-4444-8444-444444444444',
    scopeId: '55555555-5555-4555-8555-555555555555' }],
  benefitRules: {
    maxActiveBookings: 8, freeGameMinutesPerDay: 60, gameOverageDiscountPercent: 30,
    groupTrainingDiscountPercent: 50, tournamentDiscountPercent: 50, proDiscountPercent: 50,
    proFreeVisit: false, freeFirstGroupOrTournamentPerDay: true,
  },
  providerFacts,
};
terms.publicationDigest = raBoostTermsDigest(terms);

test('exact weekly RA Boost terms are accepted with a stable digest', () => {
  const first = validateRaBoostTerms(JSON.stringify(terms));
  assert.equal(first.ok, true);
  assert.match(first.termsSha256, /^[a-f0-9]{64}$/);
  assert.equal(first.termsSha256, validateRaBoostTerms(JSON.stringify(terms)).termsSha256);
});

test('wrong product, amount, term, tenant or disabled sale are rejected', () => {
  for (const [change, code] of [
    [{ productId: '00000000-0000-4000-8000-000000000000' }, 'PRODUCT_MISMATCH'],
    [{ productAmountMinor: 880001 }, 'AMOUNT_MISMATCH'],
    [{ durationDays: 30 }, 'DURATION_MISMATCH'],
    [{ tenantKey: 'other' }, 'TENANT_MISMATCH'],
    [{ saleEnabled: false }, 'SALE_DISABLED'],
  ]) {
    const changed = { ...terms, ...change };
    changed.publicationDigest = raBoostTermsDigest(changed);
    const result = validateRaBoostTerms(changed);
    assert.equal(result.ok, false, JSON.stringify(change));
    assert.ok(result.errors.includes(code), code + ' in ' + result.errors.join(','));
  }
  assert.equal(validateRaBoostTerms({ ...terms, scopes: [] }).ok, false);
  assert.equal(validateRaBoostTerms({ ...terms, validUntilMs: Date.now() - 1000 }).ok, false);
});

test('the published benefit matrix is exact and cannot drift', () => {
  const drift = { ...terms, benefitRules: { ...terms.benefitRules, groupTrainingDiscountPercent: 40 } };
  drift.publicationDigest = raBoostTermsDigest(drift);
  const drifted = validateRaBoostTerms(drift);
  assert.equal(drifted.ok, false);
  assert.ok(drifted.errors.includes('BENEFIT_RULES_MISMATCH'), drifted.errors.join(','));

  const missing = { ...terms };
  delete missing.benefitRules;
  missing.publicationDigest = raBoostTermsDigest(missing);
  const absent = validateRaBoostTerms(missing);
  assert.equal(absent.ok, false);
  assert.ok(absent.errors.includes('BENEFIT_RULES_MISSING'), absent.errors.join(','));

  const extra = { ...terms, benefitRules: { ...terms.benefitRules, freeVisits: 3 } };
  extra.publicationDigest = raBoostTermsDigest(extra);
  assert.equal(validateRaBoostTerms(extra).ok, false);
});

test('the sale mode is explicit and the standalone pass needs no base product', () => {
  const missing = { ...terms };
  delete missing.saleMode;
  missing.publicationDigest = raBoostTermsDigest(missing);
  const missingResult = validateRaBoostTerms(missing);
  assert.equal(missingResult.ok, false);
  assert.ok(missingResult.errors.includes('SALE_MODE_MISSING'), missingResult.errors.join(','));

  const standalone = { ...terms, saleMode: 'STANDALONE', baseProducts: {} };
  standalone.publicationDigest = raBoostTermsDigest(standalone);
  assert.equal(validateRaBoostTerms(standalone).ok, true);

  // The add-on contract still refuses to publish without the products it prices.
  const addon = { ...terms, saleMode: 'ADDON', baseProducts: {} };
  addon.publicationDigest = raBoostTermsDigest(addon);
  assert.equal(validateRaBoostTerms(addon).ok, false);
});

test('a changed policy field without a matching publication digest is rejected', () => {
  const changed = { ...terms, scopes: [{ targetKind: 'NEW_GAME', stationId: terms.scopes[0].stationId, scopeId: terms.scopes[0].scopeId }, { targetKind: 'EXISTING_GAME', stationId: terms.scopes[0].stationId, scopeId: terms.scopes[0].scopeId }] };
  const result = validateRaBoostTerms(changed);
  assert.equal(result.ok, false);
  assert.ok(result.errors.includes('DIGEST_MISMATCH'), result.errors.join(','));
});
