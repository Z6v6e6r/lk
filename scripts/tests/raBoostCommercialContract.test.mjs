import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseRaBoostPurchaseResponse,
  parseRaBoostStatusResponse,
  RA_BOOST_AMOUNT_MINOR,
  RA_BOOST_PRODUCT_ID,
} from '../../src/components/subscription-storefront/raBoostCommercialContract.ts';

const orderId = '11111111-1111-4111-8111-111111111111';
const future = new Date(Date.now() + 7 * 86400000).toISOString();
const past = new Date(Date.now() - 1000).toISOString();

test('the RA Boost purchase contract binds the exact product amount, order and bank link', () => {
  assert.equal(RA_BOOST_PRODUCT_ID, 'aa5f492e-17d1-4f02-be28-16dad1660f84');
  const parsed = parseRaBoostPurchaseResponse(200, {
    contractVersion: 1, action: 'PURCHASE', status: 'AWAITING_PAYMENT', orderId,
    paymentUrl: 'https://pay.vivacrm.ru/pay/' + orderId, amountMinor: RA_BOOST_AMOUNT_MINOR, currency: 'RUB',
  });
  assert.deepEqual(parsed, {
    status: 'AWAITING_PAYMENT', orderId, amountMinor: RA_BOOST_AMOUNT_MINOR,
    paymentUrl: 'https://pay.vivacrm.ru/pay/' + orderId,
  });
  assert.equal(parseRaBoostPurchaseResponse(200, {
    contractVersion: 1, action: 'PURCHASE', status: 'ACTIVE', orderId, amountMinor: RA_BOOST_AMOUNT_MINOR,
    currency: 'RUB', activatedAt: past, expiresAt: future,
  }).status, 'ACTIVE');
});

test('an unknown or partial purchase answer never becomes a payment link', () => {
  for (const [status, payload] of [
    [202, { contractVersion: 1, action: 'PURCHASE', status: 'UNKNOWN', amountMinor: RA_BOOST_AMOUNT_MINOR, currency: 'RUB' }],
    [200, { contractVersion: 1, action: 'PURCHASE', status: 'AWAITING_PAYMENT', orderId, amountMinor: RA_BOOST_AMOUNT_MINOR + 1, currency: 'RUB', paymentUrl: 'https://pay.vivacrm.ru/pay/x' }],
    [200, { contractVersion: 1, action: 'PURCHASE', status: 'AWAITING_PAYMENT', orderId, amountMinor: RA_BOOST_AMOUNT_MINOR, currency: 'USD', paymentUrl: 'https://pay.vivacrm.ru/pay/x' }],
    [200, { contractVersion: 1, action: 'PURCHASE', status: 'AWAITING_PAYMENT', orderId, amountMinor: RA_BOOST_AMOUNT_MINOR, currency: 'RUB', paymentUrl: 'https://evil.example/pay/x' }],
    [200, { contractVersion: 1, action: 'PURCHASE', status: 'AWAITING_PAYMENT', orderId: 'not-a-uuid', amountMinor: RA_BOOST_AMOUNT_MINOR, currency: 'RUB', paymentUrl: 'https://pay.vivacrm.ru/pay/x' }],
    [200, { contractVersion: 1, action: 'PURCHASE', status: 'ACTIVE', orderId, amountMinor: RA_BOOST_AMOUNT_MINOR, currency: 'RUB', activatedAt: past, expiresAt: past }],
  ]) {
    assert.throws(() => parseRaBoostPurchaseResponse(status, payload));
  }
});

test('status requires server activation evidence and rejects a foreign order', () => {
  const active = parseRaBoostStatusResponse(200, {
    contractVersion: 1, action: 'STATUS', status: 'ACTIVE', orderId,
    amountMinor: RA_BOOST_AMOUNT_MINOR, currency: 'RUB', activatedAt: past, expiresAt: future,
  });
  assert.equal(active.status, 'ACTIVE');
  assert.equal(parseRaBoostStatusResponse(200, {
    contractVersion: 1, action: 'STATUS', status: 'CLOSED', orderId,
    amountMinor: RA_BOOST_AMOUNT_MINOR, currency: 'RUB',
  }).status, 'CLOSED');
  assert.equal(parseRaBoostStatusResponse(200, {
    contractVersion: 1, action: 'STATUS', status: 'UNKNOWN', orderId,
    amountMinor: RA_BOOST_AMOUNT_MINOR, currency: 'RUB', code: 'RA_BOOST_RIGHTS_LOCKED',
  }).code, 'RA_BOOST_RIGHTS_LOCKED');
  assert.throws(() => parseRaBoostStatusResponse(404, { code: 'RA_BOOST_ORDER_NOT_FOUND' }));
  assert.throws(() => parseRaBoostStatusResponse(200, {
    contractVersion: 1, action: 'STATUS', status: 'ACTIVE', orderId,
    amountMinor: RA_BOOST_AMOUNT_MINOR, currency: 'RUB', activatedAt: past, expiresAt: past,
  }));
});
test('the storefront RA Boost path is the only writer and never falls through to direct Viva', async () => {
  const fs = await import('node:fs');
  const source = fs.readFileSync(new URL('../../src/components/subscription-storefront/zeroCheckoutPayment.ts', import.meta.url), 'utf8');
  const branch = source.indexOf("if (key === 'ra-boost') return createRaBoostPayment");
  const direct = source.indexOf('const subHabDirect = isSubHabDirectCheckout(key);');
  assert.ok(branch > 0 && direct > branch, 'RA Boost must branch before the direct product path');
  const custody = source.slice(source.indexOf('async function createRaBoostPayment'), source.indexOf('/** Server status is the only source'));
  assert.match(custody, /createRaBoostOrder\(/);
  assert.doesNotMatch(custody, /apiBuySubscroption|apiCreateTournamentSubscriptionPurchase/);
  const reconciliation = fs.readFileSync(new URL('../../src/components/subscription-storefront/usePendingCheckoutReconciliation.ts', import.meta.url), 'utf8');
  assert.match(reconciliation, /'ra-boost'/);
});
test('the exact-head gate runs every RA Boost checkout test on a disposable Mongo', async () => {
  const fs = await import('node:fs');
  const workflow = fs.readFileSync(new URL('../../.github/workflows/lk1-subscription-enforcement.yml', import.meta.url), 'utf8');
  for (const file of ['raBoostCheckout.test.mjs', 'raBoostTerms.test.mjs', 'raBoostTermsBuild.test.mjs',
    'raBoostCommercialContract.test.mjs', 'raBoostCheckoutIngress.test.mjs']) {
    assert.ok(workflow.includes('scripts/tests/' + file), file + ' must run in the exact-head gate');
  }
  assert.match(workflow, /RA_BOOST_MONGO_URI: mongodb:\/\/127\.0\.0\.1:27019\/ra_boost_checkout_test/);
  assert.match(workflow, /127\.0\.0\.1:27019:27017/);
});
