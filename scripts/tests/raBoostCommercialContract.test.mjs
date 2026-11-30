import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseRaBoostPurchaseResponse,
  parseRaBoostStatusResponse,
  raBoostPaidVerdict,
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

test('server activation instants are accepted in the numeric wire format', () => {
  const activatedAt = Date.now() - 1000;
  const expiresAt = Date.now() + 7 * 86400000;
  const purchase = parseRaBoostPurchaseResponse(200, {
    contractVersion: 1, action: 'PURCHASE', status: 'ACTIVE', orderId,
    amountMinor: RA_BOOST_AMOUNT_MINOR, currency: 'RUB', activatedAt, expiresAt,
  });
  assert.equal(purchase.status, 'ACTIVE');
  assert.equal(purchase.activatedAt, activatedAt);
  assert.equal(purchase.expiresAt, expiresAt);

  const status = parseRaBoostStatusResponse(200, {
    contractVersion: 1, action: 'STATUS', status: 'ACTIVE', orderId,
    amountMinor: RA_BOOST_AMOUNT_MINOR, currency: 'RUB', activatedAt, expiresAt,
  });
  assert.equal(status.activatedAt, activatedAt);

  // A non-instant activation date is ignored, but a non-instant expiry is not evidence.
  assert.equal(parseRaBoostPurchaseResponse(200, {
    contractVersion: 1, action: 'PURCHASE', status: 'ACTIVE', orderId,
    amountMinor: RA_BOOST_AMOUNT_MINOR, currency: 'RUB', activatedAt: 'yesterday', expiresAt,
  }).activatedAt, undefined);
  assert.throws(() => parseRaBoostPurchaseResponse(200, {
    contractVersion: 1, action: 'PURCHASE', status: 'ACTIVE', orderId,
    amountMinor: RA_BOOST_AMOUNT_MINOR, currency: 'RUB', activatedAt, expiresAt: 'yesterday',
  }));
});

test('a local paid marker is released only by a verified closed status', () => {
  const activatedAt = Date.now() - 1000;
  const expiresAt = Date.now() + 7 * 86400000;
  assert.equal(raBoostPaidVerdict(null), 'unverified');
  assert.equal(raBoostPaidVerdict({ status: 'ACTIVE', orderId, activatedAt, expiresAt }), 'active');
  assert.equal(raBoostPaidVerdict({ status: 'CLOSED', orderId }), 'closed');
  assert.equal(raBoostPaidVerdict({ status: 'PAID', orderId }), 'pending');
  assert.equal(raBoostPaidVerdict({ status: 'UNKNOWN', code: 'RA_BOOST_RIGHTS_LOCKED' }), 'pending');
});

test('a saved attempt without a transaction id is reconciled instead of ignored', async () => {
  const fs = await import('node:fs');
  const source = fs.readFileSync(new URL('../../src/components/subscription-storefront/zeroCheckoutPayment.ts', import.meta.url), 'utf8');
  const confirm = source.slice(source.indexOf('async function confirmRaBoostPayment'), source.indexOf('async function resumeRaBoostPayment'));
  const resume = source.slice(source.indexOf('async function resumeRaBoostPayment'), source.indexOf('export async function confirmZeroPayment'));
  for (const [name, block] of [['confirm', confirm], ['resume', resume]]) {
    assert.match(block, /if \(!attempt\.transactionId\) \{/, name + ' must reconcile a saved key without an order id');
    assert.match(block, /createRaBoostOrder\(attempt\.paymentRef\)/, name + ' must resume the server-owned lock');
    assert.match(block, /transactionId: resumed\.orderId/, name + ' must persist the recovered order id');
    assert.doesNotMatch(block, /if \(!attempt\.transactionId\) return pending;/, name + ' must not stop at a no-op');
  }
  // An expired or refunded week releases the marker so the next week can be bought.
  assert.match(source, /raBoostRevalidatedPaid\(existing\)/);
  assert.match(source, /clearAttempt\(key\);/);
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
