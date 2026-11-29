import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { URL } from 'node:url';
import {
  composeRaBoostCheckout,
  raBoostCheckoutSource,
} from '../patch_nodered_ra_boost_checkout.mjs';

const tenant = 'iSkq6G';
const viva = 'https://api.vivacrm.ru';
const prefix = '/lk/subscriptions/ra-boost';
const productId = 'aa5f492e-17d1-4f02-be28-16dad1660f84';
const amountMinor = 880000;
const actorId = '22222222-2222-4222-8222-222222222222';
const baseProduct = '33333333-3333-4333-8333-333333333333';
const stationId = '44444444-4444-4444-8444-444444444444';
const scopeId = '55555555-5555-4555-8555-555555555555';
const orderId = '66666666-6666-4666-8666-666666666666';
const payUrl = 'https://pay.vivacrm.ru/synthetic-ra-boost-checkout';
const returnUrl = 'https://padlhub.ru/lk-test';
const serviceToken = 'synthetic-service-token';
const actorToken = 'Bearer synthetic-actor-token';
const now = Date.now();
const iso = (offset) => new Date(now + offset).toISOString();

const providerFacts = {
  activationDays: 0, type: 'GROUP', variant: 'DAYS', appliesTo: 'CLIENT',
  hasStudioLimitation: false, hasDirectionLimitation: false, hasTypeLimitation: false,
  hasDayLimitation: false, hasTimeRangeLimitation: false, hasDayTimeLimitation: false,
  availableStudios: [], availableTypes: [], availableDirections: [],
};
const terms = {
  tenantKey: tenant, state: 'PUBLISHED', currency: 'RUB', saleEnabled: true,
  publicationDigest: 'sha256:' + 'a'.repeat(64), validUntilMs: now + 120_000,
  productId, productAmountMinor: amountMinor, durationDays: 7,
  baseProducts: { [baseProduct]: 'ra' },
  scopes: [{ targetKind: 'NEW_GAME', stationId, scopeId }],
  providerFacts,
};
const env = {
  LK1_RA_BOOST_CHECKOUT_ENABLED: 'true',
  LK1_RA_BOOST_CHECKOUT_TERMS: JSON.stringify(terms),
  LK1_RA_BOOST_CHECKOUT_RETURN_URL: returnUrl,
};
const globals = {
  get: (name) => name === 'vivacrm_access_token' ? serviceToken
    : name === 'vivacrm_token_expires_at' ? Date.now() + 600_000 : null,
};

const prepare = new Function('msg', 'env', 'global', 'nodeCrypto', 'nodeUrl',
  raBoostCheckoutSource('prepare'));
const router = new Function('msg', 'env', 'global', 'nodeCrypto', 'nodeUrl',
  raBoostCheckoutSource('router'));
const options = new Function('msg', 'env', 'global', 'nodeCrypto', 'nodeUrl',
  raBoostCheckoutSource('options'));
const failure = new Function('msg', 'env', 'global', 'nodeCrypto', 'nodeUrl',
  raBoostCheckoutSource('failure'));

const productCard = (over = {}) => ({
  ...providerFacts, id: productId, name: 'РАбуста', cost: amountMinor, validityDays: 7, ...over,
});
const owned = (over = {}) => ({
  status: 'ACTIVE', clientId: actorId, activationDate: iso(-10 * 86_400_000),
  expirationDate: iso(20 * 86_400_000), ...over,
});
const baseSubscription = () => owned({ productId: baseProduct });
const boostSubscription = (over = {}) => owned({
  productId, activationDate: iso(-60_000), expirationDate: iso(6 * 86_400_000), ...over,
});
const transaction = (over = {}) => ({
  id: orderId, clientId: actorId, client: { id: actorId },
  products: [{ id: productId, type: 'SUBSCRIPTION', count: 1, cost: amountMinor, discount: 0 }],
  sum: amountMinor, discount: 0, toPay: amountMinor, currency: 'RUB',
  status: 'UNPAID', createDate: iso(-60_000),
  cardPaymentInfo: { paymentUrl: payUrl, status: 'NEW' },
  transactionRefunds: [], ...over,
});
const instance = (over = {}) => owned({
  productId, transactionId: orderId, activationDate: iso(-1_000),
  expirationDate: iso(7 * 86_400_000 - 1_000), ...over,
});

function matches(row, filter) {
  return Object.entries(filter).every(([key, value]) => {
    if (value && typeof value === 'object' && Array.isArray(value.$in)) return value.$in.includes(row[key]);
    return row[key] === value;
  });
}

class Harness {
  constructor({ env: overrides = {} } = {}) {
    this.env = { ...env, ...overrides };
    this.rows = new Map();
    this.calls = [];
    this.posts = [];
    this.collectionsWritten = [];
    this.product = productCard();
    this.productStatus = 200;
    this.subscriptions = [baseSubscription()];
    this.subscriptionsStatus = 200;
    this.createStatus = 200;
    this.createPayload = { id: orderId, toPay: amountMinor, paymentUrl: payUrl };
    this.transaction = transaction();
    this.transactionStatus = 200;
    this.instances = [];
    this.instancesStatus = 200;
    this.clientTransactions = [];
    this.profile = { id: actorId, phone: '79990000000' };
    this.profileStatus = 200;
  }

  http(msg) {
    const url = new URL(msg.url);
    this.calls.push({ method: msg.method, url: msg.url, payload: msg.payload, headers: msg.headers });
    const path = url.pathname;
    const respond = (statusCode, payload) => ({ ...msg, statusCode, payload, responseUrl: msg.url });
    if (path === '/end-user/api/v1/' + tenant + '/profile') return respond(this.profileStatus, this.profile);
    if (path === '/end-user/api/v1/' + tenant + '/products/subscriptions/' + productId)
      return respond(this.productStatus, this.product);
    if (path === '/end-user/api/v1/' + tenant + '/subscriptions')
      return respond(this.subscriptionsStatus, { content: this.subscriptions });
    if (path === '/end-user/api/v1/' + tenant + '/transactions' && msg.method === 'POST') {
      this.posts.push({ url: msg.url, payload: msg.payload });
      return respond(this.createStatus, this.createPayload);
    }
    if (path === '/api/v1/transactions/' + orderId) return respond(this.transactionStatus, this.transaction);
    if (path === '/api/v1/clients/' + actorId + '/subscriptions') {
      const page = Number(url.searchParams.get('page'));
      const size = Number(url.searchParams.get('size'));
      const content = this.instances.slice(page * size, page * size + size);
      return respond(this.instancesStatus, {
        content, totalElements: this.instances.length, totalPages: Math.max(1, Math.ceil(this.instances.length / size)),
        number: page, numberOfElements: content.length, last: page === Math.max(1, Math.ceil(this.instances.length / size)) - 1,
      });
    }
    if (path === '/api/v1/clients/' + actorId + '/transactions') return respond(200, this.clientTransactions);
    return respond(404, { code: 'SYNTHETIC_NOT_FOUND' });
  }

  find(msg) {
    const rows = [...this.rows.values()].filter((row) => matches(row, msg.payload));
    return { ...msg, payload: rows.slice(0, msg.limit ?? rows.length) };
  }

  update(msg) {
    this.collectionsWritten.push('lk_ra_boost_checkout_ops');
    const [filter, change, options] = msg.payload;
    const matched = [...this.rows.values()].filter((row) => matches(row, filter));
    if (!matched.length) {
      if (!options?.upsert) return { ...msg, payload: { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedCount: 0, upsertedId: null } };
      const seed = { ...filter };
      delete seed.$and;
      const row = { ...seed, ...(change.$setOnInsert ?? {}) };
      this.rows.set(row._id, row);
      return { ...msg, payload: { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedCount: 1, upsertedId: row._id } };
    }
    for (const row of matched) Object.assign(row, change.$set ?? {});
    return { ...msg, payload: { acknowledged: true, matchedCount: matched.length, modifiedCount: matched.length, upsertedCount: 0, upsertedId: null } };
  }

  run(action, { key = 'operation-0001', body, headers = {} } = {}) {
    const payload = body ?? (action === 'STATUS'
      ? { contractVersion: 1, action: 'STATUS', orderId }
      : { contractVersion: 1, action: 'PURCHASE' });
    const req = {
      method: 'POST', query: {}, body: payload,
      originalUrl: action === 'STATUS' ? prefix + '/status' : prefix + '/purchase',
      headers: {
        'content-type': 'application/json', authorization: actorToken,
        'x-correlation-id': 'synthetic-correlation', ...(key ? { 'idempotency-key': key } : {}), ...headers,
      },
    };
    let msg = { _msgid: crypto.randomUUID(), req, payload };
    const prepared = prepare(msg, this.env, globals, crypto, { URL });
    if (!prepared[0]) return { ...prepared[1], req };
    let current = prepared[0];
    for (let step = 0; step < 64; step += 1) {
      const output = router(current, this.env, globals, crypto, { URL });
      if (output[3]) return { ...output[3], req };
      if (output[0]) { current = this.http(output[0]); continue; }
      if (output[1]) { current = this.find(output[1]); continue; }
      if (output[2]) { current = this.update(output[2]); continue; }
      throw new Error('RA Boost router produced no output');
    }
    throw new Error('RA Boost router did not settle');
  }
}

test('purchase writes exactly one Viva transaction with the approved product and server-owned URLs', () => {
  const h = new Harness();
  const result = h.run('PURCHASE');
  assert.equal(result.statusCode, 200);
  assert.equal(result.payload.status, 'AWAITING_PAYMENT');
  assert.equal(result.payload.orderId, orderId);
  assert.equal(result.payload.paymentUrl, payUrl);
  assert.equal(result.payload.amountMinor, amountMinor);
  assert.equal(h.posts.length, 1);
  assert.equal(h.posts[0].url, viva + '/end-user/api/v1/' + tenant + '/transactions');
  assert.deepEqual(h.posts[0].payload.products, [{ id: productId, type: 'SUBSCRIPTION', count: 1 }]);
  assert.equal(h.posts[0].payload.paymentMethod, 'WIDGET');
  assert.equal(h.posts[0].payload.clientPhone, '79990000000');
  for (const field of ['successUrl', 'failUrl', 'baseRedirectUrl', 'redirectUrl', 'returnUrl']) {
    assert.equal(h.posts[0].payload[field], returnUrl, field);
  }
  assert.deepEqual([...new Set(h.collectionsWritten)], ['lk_ra_boost_checkout_ops']);
  assert.equal([...h.rows.values()][0].phase, 'HELD');
  assert.equal([...h.rows.values()][0].amountMinor, amountMinor);
});

test('a replayed idempotency key never issues a second provider charge', () => {
  const h = new Harness();
  assert.equal(h.run('PURCHASE').payload.orderId, orderId);
  const replay = h.run('PURCHASE');
  assert.equal(replay.payload.status, 'AWAITING_PAYMENT');
  assert.equal(replay.payload.orderId, orderId);
  assert.equal(h.posts.length, 1);
});

test('an open order is resumed instead of being charged under a second key', () => {
  const h = new Harness();
  assert.equal(h.run('PURCHASE').payload.status, 'AWAITING_PAYMENT');
  const second = h.run('PURCHASE', { key: 'operation-0002' });
  assert.equal(second.statusCode, 200);
  assert.equal(second.payload.status, 'AWAITING_PAYMENT');
  assert.equal(second.payload.orderId, orderId);
  assert.equal(h.posts.length, 1);
});

test('an active base subscription is required and the weekly product is never replaced by another term', () => {
  const h = new Harness();
  h.subscriptions = [];
  const missing = h.run('PURCHASE');
  assert.equal(missing.statusCode, 409);
  assert.equal(missing.payload.code, 'RA_BOOST_BASE_SUBSCRIPTION_REQUIRED');
  assert.equal(h.posts.length, 0);
  assert.equal(h.rows.size, 0);

  const expired = new Harness();
  expired.subscriptions = [owned({ productId: baseProduct, expirationDate: iso(-1_000) })];
  assert.equal(expired.run('PURCHASE').payload.code, 'RA_BOOST_BASE_SUBSCRIPTION_REQUIRED');
  assert.equal(expired.posts.length, 0);

  const annualOnly = new Harness();
  annualOnly.subscriptions = [owned({ productId: baseProduct, expirationDate: iso(300 * 86_400_000) })];
  annualOnly.product = productCard({ validityDays: 365, cost: 8_800_000 });
  assert.equal(annualOnly.run('PURCHASE').payload.code, 'RA_BOOST_PRODUCT_UNAVAILABLE');
  assert.equal(annualOnly.posts.length, 0);
});

test('repeat purchase is refused until the current Boost expires', () => {
  const h = new Harness();
  h.subscriptions = [baseSubscription(), boostSubscription()];
  const result = h.run('PURCHASE');
  assert.equal(result.statusCode, 409);
  assert.equal(result.payload.code, 'RA_BOOST_ALREADY_ACTIVE');
  assert.ok(result.payload.expiresAt > Date.now());
  assert.equal(h.posts.length, 0);

  const expiredBoost = new Harness();
  expiredBoost.subscriptions = [baseSubscription(), boostSubscription({ expirationDate: iso(-1_000) })];
  const expiredResult = expiredBoost.run('PURCHASE');
  assert.equal(expiredResult.statusCode, 200);
  assert.equal(expiredBoost.posts.length, 1);
});

test('the Viva product card must be the exact weekly product at 8 800 RUB', () => {
  for (const product of [
    productCard({ cost: amountMinor + 1 }),
    productCard({ validityDays: 30, validityMonths: 1 }),
    productCard({ name: 'РА годовая' }),
    productCard({ onlyInternalSale: true }),
    productCard({ hasDayLimitation: true }),
  ]) {
    const h = new Harness();
    h.product = product;
    const result = h.run('PURCHASE');
    assert.equal(result.statusCode, 409);
    assert.equal(result.payload.code, 'RA_BOOST_PRODUCT_UNAVAILABLE');
    assert.equal(h.posts.length, 0);
    assert.equal(h.rows.size, 0);
  }
});

test('ambiguous provider acknowledgement leaves no payment link and reconciles by the original idempotency key', () => {
  const h = new Harness();
  h.createStatus = 500;
  h.createPayload = { code: 'SYNTHETIC_PROVIDER_FAILURE' };
  h.clientTransactions = [transaction({ createDate: iso(0) })];
  const ambiguous = h.run('PURCHASE');
  assert.equal(ambiguous.statusCode, 202);
  assert.equal(ambiguous.payload.status, 'UNKNOWN');
  assert.equal(ambiguous.payload.paymentUrl, undefined);
  assert.equal([...h.rows.values()][0].phase, 'UNRESOLVED');
  const recovered = h.run('PURCHASE');
  assert.equal(recovered.statusCode, 200);
  assert.equal(recovered.payload.status, 'AWAITING_PAYMENT');
  assert.equal(recovered.payload.orderId, orderId);
  assert.equal(recovered.payload.paymentUrl, payUrl);
  assert.equal(h.posts.length, 1);
  assert.equal([...h.rows.values()][0].phase, 'HELD');
});

test('status reports payment and activation separately and activates only on a paid linked instance', () => {
  const h = new Harness();
  h.run('PURCHASE');
  assert.equal(h.run('STATUS').payload.status, 'PENDING');

  h.transaction = transaction({ status: 'PAID', paymentDate: iso(-30_000) });
  const paid = h.run('STATUS');
  assert.equal(paid.payload.status, 'PAID');
  assert.equal(h.rows.values().next().value.phase, 'PAID');

  const pendingActivation = h.run('STATUS');
  assert.equal(pendingActivation.payload.status, 'PAID');

  h.instances = [instance({ status: 'NEW' })];
  assert.equal(h.run('STATUS').payload.status, 'PAID');

  h.instances = [instance()];
  const active = h.run('STATUS');
  assert.equal(active.payload.status, 'ACTIVE');
  assert.ok(active.payload.activatedAt > 0);
  assert.ok(active.payload.expiresAt > active.payload.activatedAt);
  assert.equal(h.rows.values().next().value.phase, 'ACTIVE');

  const calls = h.calls.length;
  assert.equal(h.run('STATUS').payload.status, 'ACTIVE');
  assert.ok(!h.calls.slice(calls).some((call) => call.url.includes('/api/v1/transactions/')));
  assert.ok(!h.calls.slice(calls).some((call) => call.url.includes('/subscriptions')));
});

test('unpaid, refunded and foreign orders never report activation', () => {
  const pending = new Harness();
  pending.run('PURCHASE');
  pending.transaction = transaction({ status: 'WAITING' });
  assert.equal(pending.run('STATUS').payload.status, 'UNKNOWN');
  assert.equal(pending.rows.values().next().value.phase, 'HELD');

  const refunded = new Harness();
  refunded.run('PURCHASE');
  refunded.transaction = transaction({ status: 'REFUND', paymentDate: iso(-30_000) });
  assert.equal(refunded.run('STATUS').payload.status, 'CLOSED');
  assert.equal(refunded.rows.values().next().value.phase, 'CLOSED');

  const foreign = new Harness();
  foreign.run('PURCHASE');
  foreign.rows.forEach((row) => { row.actorClientId = '99999999-9999-4999-8999-999999999999'; });
  const before = foreign.calls.length;
  const result = foreign.run('STATUS');
  assert.equal(result.statusCode, 404);
  assert.equal(result.payload.code, 'RA_BOOST_ORDER_NOT_FOUND');
  assert.ok(!foreign.calls.slice(before).some((call) => call.url.includes('/api/v1/transactions/')));
});


test('payment evidence must match the owner, product and exact amount before activation', () => {
  const foreignActor = '99999999-9999-4999-8999-999999999999';
  for (const change of [
    { toPay: 1 },
    { clientId: foreignActor, client: { id: foreignActor } },
    { products: [{ id: baseProduct, type: 'SUBSCRIPTION', count: 1, cost: amountMinor, discount: 0 }] },
    { discount: 100, products: [{ id: productId, type: 'SUBSCRIPTION', count: 1, cost: amountMinor, discount: 100 }] },
  ]) {
    const h = new Harness();
    h.run('PURCHASE');
    h.transaction = transaction({ status: 'PAID', paymentDate: iso(-30_000), ...change });
    const result = h.run('STATUS');
    assert.equal(result.payload.status, 'UNKNOWN', JSON.stringify(change));
    assert.equal(h.rows.values().next().value.phase, 'HELD');
  }
});

test('an instance activates a purchase only for the same paid order and only after payment', () => {
  const otherOrder = '77777777-7777-4777-8777-777777777777';
  const wrongOrder = new Harness();
  wrongOrder.run('PURCHASE');
  wrongOrder.transaction = transaction({ status: 'PAID', paymentDate: iso(-30_000) });
  wrongOrder.instances = [instance({ transactionId: otherOrder })];
  assert.equal(wrongOrder.run('STATUS').payload.status, 'PAID');
  assert.equal(wrongOrder.rows.values().next().value.phase, 'PAID');

  const early = new Harness();
  early.run('PURCHASE');
  early.transaction = transaction({ status: 'PAID', paymentDate: iso(-30_000) });
  early.instances = [instance({ activationDate: iso(-120_000) })];
  assert.equal(early.run('STATUS').payload.status, 'PAID');
  assert.equal(early.rows.values().next().value.phase, 'PAID');

  const frozen = new Harness();
  frozen.run('PURCHASE');
  frozen.transaction = transaction({ status: 'PAID', paymentDate: iso(-30_000) });
  frozen.instances = [instance({ isFrozen: true })];
  assert.equal(frozen.run('STATUS').payload.status, 'PAID');

  const expired = new Harness();
  expired.run('PURCHASE');
  expired.transaction = transaction({ status: 'PAID', paymentDate: iso(-30_000) });
  expired.instances = [instance({ expirationDate: iso(-1_000) })];
  assert.equal(expired.run('STATUS').payload.status, 'PAID');
});

test('Node-RED env.get configuration is read without exposing the terms to a client', () => {
  const h = new Harness();
  h.env = { get: (name) => env[name] };
  const result = h.run('PURCHASE');
  assert.equal(result.statusCode, 200);
  assert.equal(result.payload.status, 'AWAITING_PAYMENT');
  assert.equal(h.posts.length, 1);
});


test('a lost acknowledgement is reconciled even when the client retries with a new key', () => {
  const h = new Harness();
  h.createStatus = 500;
  h.createPayload = { code: 'SYNTHETIC_PROVIDER_FAILURE' };
  h.clientTransactions = [transaction({ createDate: iso(5_000) })];
  assert.equal(h.run('PURCHASE').statusCode, 202);
  const recovered = h.run('PURCHASE', { key: 'operation-0002' });
  assert.equal(recovered.statusCode, 200);
  assert.equal(recovered.payload.status, 'AWAITING_PAYMENT');
  assert.equal(recovered.payload.orderId, orderId);
  assert.equal(h.posts.length, 1);
  assert.equal([...h.rows.values()][0].phase, 'HELD');
});

test('status stays available after the purchase terms expire', () => {
  const h = new Harness();
  h.run('PURCHASE');
  h.env = { ...h.env, LK1_RA_BOOST_CHECKOUT_TERMS: JSON.stringify({ ...terms, validUntilMs: now - 1_000 }) };
  assert.equal(h.run('STATUS').payload.status, 'PENDING');
  const disabled = { ...h, env: { ...h.env, LK1_RA_BOOST_CHECKOUT_ENABLED: 'false' } };
  const prepareDisabled = prepare({ _msgid: 'm', req: { method: 'POST', query: {}, body: { contractVersion: 1, action: 'STATUS', orderId }, headers: { 'content-type': 'application/json', authorization: actorToken } }, payload: {} }, disabled.env, globals, crypto, { URL });
  assert.equal(prepareDisabled[1].statusCode, 503);
});

test('purchase never touches the daily limit ledger', () => {
  const h = new Harness();
  h.run('PURCHASE');
  assert.deepEqual([...new Set(h.collectionsWritten)], ['lk_ra_boost_checkout_ops']);
  assert.ok(!h.calls.some((call) => call.url.includes('lk_subscription_daily_booking_ops')));
});

test('each route accepts only its own action', () => {
  const h = new Harness();
  assert.equal(h.run('PURCHASE', { body: { contractVersion: 1, action: 'STATUS', orderId } }).statusCode, 400);
  assert.equal(h.run('STATUS', { body: { contractVersion: 1, action: 'PURCHASE' } }).statusCode, 400);
  assert.equal(h.calls.length, 0);
});

test('disabled configuration, malformed requests and unknown actions fail before any provider call', () => {
  const disabled = new Harness({ env: { LK1_RA_BOOST_CHECKOUT_ENABLED: 'false' } });
  assert.equal(disabled.run('PURCHASE').statusCode, 503);
  assert.equal(disabled.calls.length, 0);

  const missingKey = new Harness();
  assert.equal(missingKey.run('PURCHASE', { key: '' }).statusCode, 400);
  assert.equal(missingKey.calls.length, 0);

  const badBody = new Harness();
  assert.equal(badBody.run('PURCHASE', { body: { contractVersion: 1, action: 'PURCHASE', amountMinor: 1 } }).statusCode, 400);
  assert.equal(badBody.calls.length, 0);

  const noAuth = new Harness();
  assert.equal(noAuth.run('PURCHASE', { headers: { authorization: 'Bearer' } }).statusCode, 401);
  assert.equal(noAuth.calls.length, 0);

  const badAction = new Harness();
  assert.equal(badAction.run('PURCHASE', { body: { contractVersion: 1, action: 'CANCEL' } }).statusCode, 400);
  assert.equal(badAction.calls.length, 0);

  const unknown = new Harness();
  const result = unknown.run('STATUS', { body: { contractVersion: 1, action: 'STATUS', orderId: 'not-a-uuid' } });
  assert.equal(result.statusCode, 400);
  assert.equal(unknown.calls.length, 0);
});

test('OPTIONS and persistence failures answer without provider detail', () => {
  const preflight = options({ req: { method: 'OPTIONS', headers: {} } }, env, globals, crypto, { URL });
  assert.equal(preflight.statusCode, 204);
  assert.equal(preflight.headers['Access-Control-Allow-Methods'], 'POST, OPTIONS');
  assert.match(preflight.headers['Access-Control-Allow-Headers'], /Idempotency-Key/);

  const failed = failure({ _msgid: 'synthetic', req: { headers: {} } }, env, globals, crypto, { URL });
  assert.equal(failed.statusCode, 503);
  assert.deepEqual(failed.payload, { code: 'RA_BOOST_CHECKOUT_UNAVAILABLE' });
});

test('composer adds only the private RA Boost tab and rejects overlaps or a missing Mongo anchor', () => {
  const source = [
    { id: 'lk1tab', type: 'tab' },
    { id: 'lk1mongo', type: 'mongodb4-client' },
    {
      id: 'lk_subscription_booking_find_20260804', z: 'lk1tab', type: 'mongodb4',
      collection: 'lk_subscription_daily_booking_ops', operation: 'find', clientNode: 'lk1mongo',
    },
  ];
  const bytes = Buffer.from(JSON.stringify(source));
  const { candidate, contract } = composeRaBoostCheckout(bytes, 'ra-boost-fixture');
  assert.deepEqual(candidate.slice(0, source.length), source);
  assert.equal(contract.deploymentId, 'ra-boost-fixture');
  assert.deepEqual(
    candidate.filter((node) => node.type === 'http in').map((node) => node.method + ' ' + node.url).sort(),
    [
      'options ' + prefix + '/purchase',
      'options ' + prefix + '/status',
      'post ' + prefix + '/purchase',
      'post ' + prefix + '/status',
    ],
  );
  assert.equal(candidate.filter((node) => node.collection === 'lk_ra_boost_checkout_ops').length, 2);
  const ids = new Set(candidate.map((node) => node.id));
  for (const node of candidate) {
    for (const target of (node.wires || []).flat()) {
      assert.ok(ids.has(target), node.id + ' -> ' + target);
    }
  }
  const catcher = candidate.find((node) => node.type === 'catch');
  assert.ok(catcher.scope.includes('lk_ra_boost_checkout_prepare_20261129'));
  assert.ok(catcher.scope.includes('lk_ra_boost_checkout_router_20261129'));
  assert.throws(() => composeRaBoostCheckout(Buffer.from(JSON.stringify(candidate)), 'ra-boost-fixture'));
  assert.throws(() => composeRaBoostCheckout(Buffer.from('[]'), 'ra-boost-fixture'));
  assert.throws(() => composeRaBoostCheckout(Buffer.from(JSON.stringify([
    { id: 'lk1tab', type: 'tab' },
    { id: 'route', type: 'http in', method: 'post', url: prefix + '/purchase' },
  ])), 'ra-boost-fixture'));
});
