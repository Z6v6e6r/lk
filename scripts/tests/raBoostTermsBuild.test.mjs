import assert from 'node:assert/strict';
import test from 'node:test';
import { buildRaBoostTerms, RA_BOOST_BASE_PRODUCTS } from '../ra_boost/build_terms.mjs';
import { validateRaBoostTerms } from '../validate_ra_boost_terms.mjs';

const directions = [2617, 2680, 2744, 3070, 3284, 3685, 3686, 3687, 3935, 4588, 4790, 5278,
  5280, 5549, 5550, 5551, 6181, 6306, 6326, 6859, 6977, 7291];
const types = [605, 839, 847, 1013, 1613, 2349];
const product = {
  id: 'aa5f492e-17d1-4f02-be28-16dad1660f84', name: 'РАбуста', cost: 880000, validityDays: 7,
  activationDays: 1, freezingDays: 0, type: 'GROUP', variant: 'BY_VISITS', appliesTo: 'BOOKING',
  hasStudioLimitation: false, hasDirectionLimitation: true, availableDirections: directions,
  hasTypeLimitation: true, availableTypes: types, hasDayLimitation: false,
  hasTimeRangeLimitation: false, hasDayTimeLimitation: false, onlyInternalSale: false, showToUser: true,
};
const scopes = [
  { targetKind: 'NEW_GAME', stationId: '44444444-4444-4444-8444-444444444444', scopeId: '55555555-5555-4555-8555-555555555555' },
  { targetKind: 'GROUP_TRAINING', stationId: '44444444-4444-4444-8444-444444444444', scopeId: 4588 },
];

test('an exact product card and approved scopes produce a digest-bound published snapshot', () => {
  const terms = buildRaBoostTerms({ product, scopes, validUntilMs: Date.now() + 86400000 });
  assert.equal(terms.state, 'PUBLISHED');
  assert.equal(terms.productAmountMinor, 880000);
  assert.equal(terms.durationDays, 7);
  // #539: the weekly pass is a standalone product by default.
  assert.equal(terms.saleMode, 'STANDALONE');
  assert.deepEqual(Object.values(terms.baseProducts).sort(), ['friendship', 'ra', 'residency']);
  assert.deepEqual(RA_BOOST_BASE_PRODUCTS, terms.baseProducts);
  assert.match(terms.publicationDigest, /^sha256:[0-9a-f]{64}$/);
  assert.equal(validateRaBoostTerms(terms).ok, true);
});

test('the builder refuses inferred coverage, an open-ended policy or product drift', () => {
  assert.throws(() => buildRaBoostTerms({ product, scopes: [], validUntilMs: Date.now() + 1000 }), /SCOPES_REQUIRED/);
  assert.throws(() => buildRaBoostTerms({ product, scopes, validUntilMs: Date.now() - 1 }), /VALID_UNTIL_REQUIRED/);
  for (const change of [{ cost: 879999 }, { validityDays: 30 }, { activationDays: 0 },
    { onlyInternalSale: true }, { hasStudioLimitation: true }, { availableDirections: directions.slice(1) },
    { availableTypes: [...types, 9999] }, { hasDayLimitation: true }]) {
    assert.throws(() => buildRaBoostTerms({ product: { ...product, ...change }, scopes, validUntilMs: Date.now() + 86400000 }));
  }
  assert.throws(() => buildRaBoostTerms({ product, scopes: [{ targetKind: 'NEW_GAME', stationId: 'bad', scopeId: 'bad' }], validUntilMs: Date.now() + 86400000 }), /SCOPE_STATION_INVALID/);
  assert.throws(() => buildRaBoostTerms({ product, scopes, baseProducts: { 'not-a-uuid': 'ra' }, validUntilMs: Date.now() + 86400000 }), /BASE_PRODUCT_INVALID/);
});

test('a standalone snapshot needs no base product while an add-on snapshot does', () => {
  const standalone = buildRaBoostTerms({ product, scopes, baseProducts: {}, validUntilMs: Date.now() + 86400000 });
  assert.equal(standalone.saleMode, 'STANDALONE');
  assert.deepEqual(standalone.baseProducts, {});
  assert.equal(validateRaBoostTerms(standalone).ok, true);

  assert.throws(() => buildRaBoostTerms({
    product, scopes, baseProducts: {}, saleMode: 'ADDON', validUntilMs: Date.now() + 86400000,
  }), /BASE_PRODUCTS_REQUIRED/);
  assert.throws(() => buildRaBoostTerms({
    product, scopes, saleMode: 'SOMETHING', validUntilMs: Date.now() + 86400000,
  }), /SALE_MODE_INVALID/);
});
