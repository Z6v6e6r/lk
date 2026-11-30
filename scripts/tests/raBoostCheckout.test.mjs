import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { URL } from 'node:url';
import {
  composeRaBoostCheckout,
  raBoostCheckoutSource,
} from '../patch_nodered_ra_boost_checkout.mjs';

const tenant = 'iSkq6G';
const prefix = '/lk/subscriptions/ra-boost';
const productId = 'aa5f492e-17d1-4f02-be28-16dad1660f84';
const amountMinor = 880000;
const actorId = '22222222-2222-4222-8222-222222222222';
const otherActor = '99999999-9999-4999-8999-999999999999';
const baseProduct = '33333333-3333-4333-8333-333333333333';
const stationId = '44444444-4444-4444-8444-444444444444';
const scopeId = '55555555-5555-4555-8555-555555555555';
const orderId = '66666666-6666-4666-8666-666666666666';
const secondOrderId = '88888888-8888-4888-8888-888888888888';
const payUrl = 'https://pay.vivacrm.ru/synthetic-ra-boost-checkout';
const returnUrl = 'https://padlhub.ru/lk-test';
const serviceToken = 'synthetic-service-token';
const actorToken = 'Bearer test-token';
const now = Date.now();
const iso = (offset) => new Date(now + offset).toISOString();
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');
const canonical = (value) => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  return value;
};
const lockId = 'ra-boost:v1:' + sha([tenant, actorId, productId].join('\0'));

const providerFacts = {
  activationDays: 0, type: 'GROUP', variant: 'DAYS', appliesTo: 'CLIENT',
  hasStudioLimitation: false, hasDirectionLimitation: false, hasTypeLimitation: false,
  hasDayLimitation: false, hasTimeRangeLimitation: false, hasDayTimeLimitation: false,
  availableStudios: [], availableTypes: [], availableDirections: [],
};
const terms = {
  tenantKey: tenant, state: 'PUBLISHED', currency: 'RUB', saleEnabled: true,
  publicationDigest: 'sha256:' + 'a'.repeat(64), validUntilMs: now + 120_000,
  productId, productAmountMinor: amountMinor, durationDays: 7, saleMode: 'ADDON',
  baseProducts: { [baseProduct]: 'ra' },
  scopes: [{ targetKind: 'NEW_GAME', stationId, scopeId }],
  providerFacts,
};
{
  const body = Object.fromEntries(Object.entries(terms).filter(([key]) => key !== 'publicationDigest'));
  terms.publicationDigest = 'sha256:' + sha(JSON.stringify(canonical(body)));
}
const standaloneTerms = (() => {
  const body = { ...terms, saleMode: 'STANDALONE', baseProducts: {} };
  const rest = Object.fromEntries(Object.entries(body).filter(([key]) => key !== 'publicationDigest'));
  return { ...body, publicationDigest: 'sha256:' + sha(JSON.stringify(canonical(rest))) };
})();
const standaloneEnv = { LK1_RA_BOOST_CHECKOUT_TERMS: JSON.stringify(standaloneTerms) };
const baseEnv = {
  LK1_RA_BOOST_CHECKOUT_ENABLED: 'true',
  LK1_RA_BOOST_CHECKOUT_NEW_ORDERS_ENABLED: 'true',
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

const productCard = (over = {}) => ({
  ...providerFacts, id: productId, name: 'РАбуста', cost: amountMinor, validityDays: 7, ...over,
});
const owned = (over = {}) => ({
  status: 'ACTIVE', clientId: actorId, activationDate: iso(-10 * 86_400_000),
  expirationDate: iso(20 * 86_400_000), ...over,
});
const baseSubscription = (over = {}) => owned({ productId: baseProduct, ...over });
const boostSubscription = (over = {}) => owned({
  productId, activationDate: iso(-60_000), expirationDate: iso(6 * 86_400_000), ...over,
});
const transaction = (over = {}) => ({
  id: orderId, clientId: actorId, client: { id: actorId },
  products: [{ id: productId, type: 'SUBSCRIPTION', count: 1, cost: amountMinor, discount: 0 }],
  sum: amountMinor, discount: 0, toPay: amountMinor, currency: 'RUB',
  status: 'UNPAID', createDate: iso(-1_000),
  cardPaymentInfo: { paymentUrl: payUrl, status: 'NEW' },
  transactionRefunds: [], ...over,
});
const instance = (over = {}) => owned({
  productId, transactionId: orderId, status: 'ACTIVE',
  activationDate: iso(-1_000), expirationDate: iso(7 * 86_400_000 - 1_000), ...over,
});

const matches = (row, filter) => Object.entries(filter).every(([key, value]) => {
  if (value && typeof value === 'object' && Array.isArray(value.$in)) return value.$in.includes(row[key]);
  return row[key] === value;
});

class Harness {
  constructor({ env = {}, rows = null } = {}) {
    this.env = { ...baseEnv, ...env };
    this.rows = rows ?? new Map();
    this.calls = [];
    this.posts = [];
    this.collectionsWritten = [];
    this.product = productCard();
    this.productStatus = 200;
    this.subscriptions = [baseSubscription()];
    this.subscriptionsStatus = 200;
    this.createStatus = 200;
    this.payments = new Map([[orderId, transaction()]]);
    this.orderIds = [orderId, secondOrderId];
    this.orderCursor = 0;
    this.instances = [];
    this.instancesStatus = 200;
    this.clientTransactions = null;
    this.clientTransactionPages = null;
    this.profile = { id: actorId, phone: '79990000000' };
    this.profileStatus = 200;
    this.updateHook = null;
  }

  setTransaction(value) { this.payments.set(value.id, value); }
  setOrderIds(ids) { this.orderIds = ids; this.orderCursor = 0; }

  async http(msg) {
    const url = new URL(msg.url);
    this.calls.push({ method: msg.method, url: msg.url, payload: msg.payload });
    const path = url.pathname;
    const respond = (statusCode, payload) => ({ ...msg, statusCode, payload, responseUrl: msg.url });
    if (path === '/end-user/api/v1/' + tenant + '/profile') return respond(this.profileStatus, this.profile);
    if (path === '/end-user/api/v1/' + tenant + '/products/subscriptions/' + productId)
      return respond(this.productStatus, this.product);
    if (path === '/end-user/api/v1/' + tenant + '/subscriptions')
      return respond(this.subscriptionsStatus, { content: this.subscriptions });
    if (path === '/end-user/api/v1/' + tenant + '/transactions' && msg.method === 'POST') {
      this.posts.push({ url: msg.url, payload: msg.payload });
      const id = this.orderIds[this.orderCursor++];
      if (!this.payments.has(id)) this.payments.set(id, transaction({ id }));
      return respond(this.createStatus, { id, toPay: amountMinor, paymentUrl: payUrl });
    }
    const transactionId = path.match(/^\/api\/v1\/transactions\/([^/]+)$/)?.[1];
    if (transactionId) {
      const found = this.payments.get(decodeURIComponent(transactionId));
      return found ? respond(200, found) : respond(404, { code: 'SYNTHETIC_TRANSACTION_NOT_FOUND' });
    }
    if (path === '/api/v1/clients/' + actorId + '/subscriptions') {
      const page = Number(url.searchParams.get('page'));
      const size = Number(url.searchParams.get('size'));
      const content = this.instances.slice(page * size, page * size + size);
      const totalPages = Math.max(1, Math.ceil(this.instances.length / size));
      return respond(this.instancesStatus, {
        content, totalElements: this.instances.length, totalPages, number: page,
        numberOfElements: content.length, last: page === totalPages - 1,
      });
    }
    if (path === '/api/v1/clients/' + actorId + '/transactions') {
      const page = Number(url.searchParams.get('page'));
      const size = Number(url.searchParams.get('size'));
      if (this.clientTransactionPages) return respond(200, this.clientTransactionPages[page]);
      const all = this.clientTransactions ?? [...this.payments.values()];
      const content = all.slice(page * size, page * size + size);
      const totalPages = Math.max(1, Math.ceil(all.length / size));
      return respond(200, {
        content, totalElements: all.length, totalPages, number: page,
        numberOfElements: content.length, last: page === totalPages - 1,
      });
    }
    return respond(404, { code: 'SYNTHETIC_NOT_FOUND' });
  }

  async find(msg) {
    const rows = [...this.rows.values()].filter((row) => matches(row, msg.payload));
    return { ...msg, payload: rows.slice(0, msg.limit ?? rows.length) };
  }

  async insert(msg) {
    const row = { ...msg.payload };
    if (this.rows.has(row._id)) return { ...msg, error: { code: 11000, message: 'E11000 duplicate key' } };
    this.rows.set(row._id, row);
    this.collectionsWritten.push('lk_ra_boost_checkout_ops');
    return { ...msg, payload: { acknowledged: true, insertedId: row._id } };
  }

  async update(msg) {
    this.collectionsWritten.push('lk_ra_boost_checkout_ops');
    const [filter, change, options] = msg.payload;
    if (this.updateHook) this.updateHook(msg._raBoost?.phase, () => this.rows);
    const matched = [...this.rows.values()].filter((row) => matches(row, filter));
    if (!matched.length) {
      if (!options?.upsert) {
        return { ...msg, payload: { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedCount: 0, upsertedId: null } };
      }
      const row = { ...filter, ...(change.$setOnInsert ?? {}) };
      this.rows.set(row._id, row);
      return { ...msg, payload: { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedCount: 1, upsertedId: row._id } };
    }
    for (const row of matched) {
      Object.assign(row, change.$set ?? {});
      for (const key of Object.keys(change.$unset ?? {})) delete row[key];
    }
    return { ...msg, payload: { acknowledged: true, matchedCount: matched.length, modifiedCount: matched.length, upsertedCount: 0, upsertedId: null } };
  }

  async run(action, { key = 'operation-0001', body, headers = {} } = {}) {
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
    const message = { _msgid: crypto.randomUUID(), req, payload };
    const prepared = prepare(message, this.env, globals, crypto, { URL });
    if (!prepared[0]) return { ...prepared[1], req };
    let current = prepared[0];
    for (let step = 0; step < 96; step += 1) {
      const output = router(current, this.env, globals, crypto, { URL });
      if (output[4]) return { ...output[4], req };
      if (output[0]) { current = await this.http(output[0]); continue; }
      if (output[1]) { current = await this.find(output[1]); continue; }
      if (output[2]) { current = await this.update(output[2]); continue; }
      if (output[3]) { current = await this.insert(output[3]); continue; }
      throw new Error('RA Boost router produced no output');
    }
    throw new Error('RA Boost router did not settle');
  }

  seedLock(state, over = {}) {
    const row = {
      _id: lockId, kind: 'RA_BOOST_CHECKOUT_V1', tenantKey: tenant, actorClientId: actorId,
      productId, state, attemptKey: sha('operation-0001'), amountMinor,
      attemptNonce: crypto.randomUUID(),
      createdAt: iso(-120_000), updatedAt: iso(-120_000), ...over,
    };
    this.rows.set(lockId, row);
    return row;
  }
}

const stateOf = (h) => h.rows.get(lockId)?.state;

test('a new purchase creates one exact Viva order and keeps the lock in HELD', async () => {
  const h = new Harness();
  const result = await h.run('PURCHASE');
  assert.equal(result.statusCode, 200);
  assert.equal(result.payload.status, 'AWAITING_PAYMENT');
  assert.equal(result.payload.orderId, orderId);
  assert.equal(result.payload.paymentUrl, payUrl);
  assert.equal(h.posts.length, 1);
  assert.deepEqual(h.posts[0].payload.products, [{ id: productId, type: 'SUBSCRIPTION', count: 1 }]);
  assert.equal(h.posts[0].payload.paymentMethod, 'WIDGET');
  assert.equal(h.posts[0].payload.clientPhone, '79990000000');
  for (const field of ['successUrl', 'failUrl', 'baseRedirectUrl', 'redirectUrl', 'returnUrl']) {
    assert.equal(h.posts[0].payload[field], returnUrl, field);
  }
  assert.equal(stateOf(h), 'HELD');
  assert.deepEqual([...new Set(h.collectionsWritten)], ['lk_ra_boost_checkout_ops']);
});

test('a replayed key and a fresh key both resume the same open order without a second charge', async () => {
  const h = new Harness();
  await h.run('PURCHASE');
  const replay = await h.run('PURCHASE');
  const fresh = await h.run('PURCHASE', { key: 'operation-0002' });
  for (const result of [replay, fresh]) {
    assert.equal(result.statusCode, 200);
    assert.equal(result.payload.status, 'AWAITING_PAYMENT');
    assert.equal(result.payload.orderId, orderId);
  }
  assert.equal(h.posts.length, 1);
});

test('the lock blocks a second order while activation is delayed in PAID', async () => {
  const h = new Harness();
  h.seedLock('PAID', { orderId, paidAt: iso(-30_000), paymentUrl: payUrl });
  const result = await h.run('PURCHASE', { key: 'operation-0002' });
  assert.equal(result.statusCode, 200);
  assert.equal(result.payload.status, 'ACTIVATION_PENDING');
  assert.equal(result.payload.orderId, orderId);
  assert.equal(h.posts.length, 0);
  assert.equal(stateOf(h), 'PAID');
});

test('the lock is held in DISPATCHING and UNRESOLVED and never creates a second order', async () => {
  for (const state of ['DISPATCHING', 'UNRESOLVED']) {
    const h = new Harness();
    h.seedLock(state, { createdAt: iso(-5_000) });
    h.clientTransactions = [];
    const result = await h.run('PURCHASE', { key: 'operation-0002' });
    assert.equal(result.statusCode, 202, state);
    assert.equal(result.payload.status, 'UNKNOWN', state);
    assert.equal(h.posts.length, 0, state);
    assert.equal(stateOf(h), 'UNRESOLVED', state);
  }
});

test('new orders can be disabled while existing attempts stay serviceable', async () => {
  const h = new Harness({ env: { LK1_RA_BOOST_CHECKOUT_NEW_ORDERS_ENABLED: 'false' } });
  const blocked = await h.run('PURCHASE');
  assert.equal(blocked.statusCode, 503);
  assert.equal(blocked.payload.code, 'RA_BOOST_NEW_ORDERS_DISABLED');
  assert.equal(h.posts.length, 0);

  const held = new Harness({ env: { LK1_RA_BOOST_CHECKOUT_NEW_ORDERS_ENABLED: 'false' } });
  held.seedLock('HELD', { orderId, paymentUrl: payUrl });
  const resumed = await held.run('PURCHASE');
  assert.equal(resumed.payload.status, 'AWAITING_PAYMENT');
  assert.equal(held.posts.length, 0);

  const status = new Harness({ env: { LK1_RA_BOOST_CHECKOUT_NEW_ORDERS_ENABLED: 'false' } });
  status.seedLock('HELD', { orderId, paymentUrl: payUrl });
  status.setTransaction(transaction({ status: 'PAID', paymentDate: iso(-10_000) }));
  status.instances = [instance()];
  assert.equal((await status.run('STATUS')).payload.status, 'ACTIVE');
});

test('a disabled route services nothing and makes no provider call', async () => {
  const h = new Harness({ env: { LK1_RA_BOOST_CHECKOUT_ENABLED: 'false' } });
  assert.equal((await h.run('PURCHASE')).statusCode, 503);
  assert.equal(h.calls.length, 0);
});

test('the active base subscription and the exact weekly product are required', async () => {
  const missing = new Harness();
  missing.subscriptions = [];
  const result = await missing.run('PURCHASE');
  assert.equal(result.statusCode, 409);
  assert.equal(result.payload.code, 'RA_BOOST_BASE_SUBSCRIPTION_REQUIRED');
  assert.equal(missing.posts.length, 0);

  for (const product of [
    productCard({ cost: amountMinor + 1 }),
    productCard({ validityDays: 30, validityMonths: 1 }),
    productCard({ name: 'РА годовая' }),
    productCard({ onlyInternalSale: true }),
  ]) {
    const h = new Harness();
    h.product = product;
    const rejected = await h.run('PURCHASE');
    assert.equal(rejected.statusCode, 409);
    assert.equal(rejected.payload.code, 'RA_BOOST_PRODUCT_UNAVAILABLE');
    assert.equal(h.posts.length, 0);
  }
});

test('a standalone weekly pass is sold without any other subscription', async () => {
  const h = new Harness({ env: standaloneEnv });
  h.subscriptions = [];
  const result = await h.run('PURCHASE');
  assert.equal(result.statusCode, 200);
  assert.equal(result.payload.status, 'AWAITING_PAYMENT');
  assert.equal(result.payload.orderId, orderId);
  assert.equal(h.posts.length, 1);
  assert.equal(stateOf(h), 'HELD');

  // The add-on contract keeps the explicit base-subscription requirement.
  const addon = new Harness();
  addon.subscriptions = [];
  const blocked = await addon.run('PURCHASE');
  assert.equal(blocked.statusCode, 409);
  assert.equal(blocked.payload.code, 'RA_BOOST_BASE_SUBSCRIPTION_REQUIRED');
  assert.equal(addon.posts.length, 0);

  // One active weekly pass still blocks a second order in standalone mode.
  const active = new Harness({ env: standaloneEnv });
  active.subscriptions = [boostSubscription()];
  const repeat = await active.run('PURCHASE', { key: 'operation-0002' });
  assert.equal(repeat.statusCode, 409);
  assert.equal(repeat.payload.code, 'RA_BOOST_ALREADY_ACTIVE');
  assert.equal(active.posts.length, 0);
});

test('an active provider Boost blocks repeat purchase until it expires', async () => {
  const h = new Harness();
  h.subscriptions = [baseSubscription(), boostSubscription()];
  const result = await h.run('PURCHASE');
  assert.equal(result.statusCode, 409);
  assert.equal(result.payload.code, 'RA_BOOST_ALREADY_ACTIVE');
  assert.equal(h.posts.length, 0);

  const expired = new Harness();
  expired.subscriptions = [baseSubscription(), boostSubscription({ expirationDate: iso(-1_000) })];
  assert.equal((await expired.run('PURCHASE')).statusCode, 200);
  assert.equal(expired.posts.length, 1);
});

test('a stale ACTIVE lock is re-read from Viva and released after a refund', async () => {
  const h = new Harness();
  h.seedLock('ACTIVE', { orderId, paidAt: iso(-120_000), activatedAt: iso(-100_000), expiresAt: iso(6 * 86_400_000) });
  h.setTransaction(transaction({ status: 'REFUND', paymentDate: iso(-120_000) }));
  h.setOrderIds([secondOrderId]);
  h.payments.set(secondOrderId, transaction({ id: secondOrderId }));
  h.subscriptions = [baseSubscription()];
  const result = await h.run('PURCHASE', { key: 'operation-0002' });
  assert.equal(result.statusCode, 200);
  assert.equal(result.payload.status, 'AWAITING_PAYMENT');
  assert.equal(result.payload.orderId, secondOrderId);
  assert.equal(h.posts.length, 1);
  assert.equal(stateOf(h), 'HELD');
});

test('a frozen or unverifiable ACTIVE lock never authorizes a second purchase', async () => {
  const frozen = new Harness();
  frozen.seedLock('ACTIVE', { orderId, paidAt: iso(-120_000), activatedAt: iso(-100_000), expiresAt: iso(6 * 86_400_000) });
  frozen.setTransaction(transaction({ status: 'PAID', paymentDate: iso(-120_000) }));
  frozen.instances = [instance({ isFrozen: true })];
  const result = await frozen.run('PURCHASE', { key: 'operation-0002' });
  assert.equal(result.statusCode, 409);
  assert.equal(result.payload.code, 'RA_BOOST_RIGHTS_LOCKED');
  assert.equal(frozen.posts.length, 0);

  const unreadable = new Harness();
  unreadable.seedLock('ACTIVE', { orderId, paidAt: iso(-120_000), activatedAt: iso(-100_000), expiresAt: iso(6 * 86_400_000) });
  unreadable.setTransaction(transaction({ status: 'PAID', paymentDate: iso(-120_000) }));
  unreadable.instancesStatus = 500;
  const unknown = await unreadable.run('PURCHASE', { key: 'operation-0002' });
  assert.equal(unknown.statusCode, 409);
  assert.equal(unknown.payload.code, 'RA_BOOST_RIGHTS_UNVERIFIED');
  assert.equal(unreadable.posts.length, 0);
});

test('status re-reads payment and activation instead of trusting the journal', async () => {
  const h = new Harness();
  h.seedLock('HELD', { orderId, paymentUrl: payUrl });
  assert.equal((await h.run('STATUS')).payload.status, 'PENDING');

  h.setTransaction(transaction({ status: 'PAID', paymentDate: iso(-30_000) }));
  assert.equal((await h.run('STATUS')).payload.status, 'PAID');
  assert.equal(stateOf(h), 'PAID');

  h.instances = [instance()];
  const active = await h.run('STATUS');
  assert.equal(active.payload.status, 'ACTIVE');
  assert.equal(stateOf(h), 'ACTIVE');

  h.setTransaction(transaction({ status: 'REFUND', paymentDate: iso(-30_000) }));
  const closed = await h.run('STATUS');
  assert.equal(closed.payload.status, 'CLOSED');
  assert.equal(stateOf(h), 'CLOSED');
});

test('status reports a frozen instance without claiming ACTIVE rights', async () => {
  const h = new Harness();
  h.seedLock('ACTIVE', { orderId, paidAt: iso(-30_000), activatedAt: iso(-20_000), expiresAt: iso(6 * 86_400_000) });
  h.setTransaction(transaction({ status: 'PAID', paymentDate: iso(-30_000) }));
  h.instances = [instance({ isFrozen: true })];
  const result = await h.run('STATUS');
  assert.equal(result.payload.status, 'UNKNOWN');
  assert.equal(result.payload.code, 'RA_BOOST_RIGHTS_LOCKED');
  // The lock stays ACTIVE so a later unfreeze can restore rights; status never
  // reports ACTIVE while the provider instance is frozen.
  assert.equal(stateOf(h), 'ACTIVE');
});

test('ambiguous provider failure returns no link and is reconciled on the original key', async () => {
  const h = new Harness();
  h.createStatus = 500;
  h.clientTransactions = [transaction()];
  const ambiguous = await h.run('PURCHASE');
  assert.equal(ambiguous.statusCode, 202);
  assert.equal(ambiguous.payload.status, 'UNKNOWN');
  assert.equal(ambiguous.payload.paymentUrl, undefined);
  assert.equal(stateOf(h), 'UNRESOLVED');

  const recovered = await h.run('PURCHASE');
  assert.equal(recovered.statusCode, 200);
  assert.equal(recovered.payload.status, 'AWAITING_PAYMENT');
  assert.equal(recovered.payload.orderId, orderId);
  assert.equal(h.posts.length, 1);
  assert.equal(stateOf(h), 'HELD');
});

test('the Viva response must match the request, owner, product and amount before a link is returned', async () => {
  for (const wrong of [
    transaction({ toPay: amountMinor - 1 }),
    transaction({ clientId: otherActor, client: { id: otherActor } }),
    transaction({ products: [{ id: baseProduct, type: 'SUBSCRIPTION', count: 1, cost: amountMinor, discount: 0 }] }),
    transaction({ sum: amountMinor, toPay: amountMinor, discount: 100 }),
  ]) {
    const h = new Harness();
    h.setOrderIds([orderId, secondOrderId]);
    h.payments.set(orderId, wrong);
    h.clientTransactions = [];
    const result = await h.run('PURCHASE');
    assert.equal(result.statusCode, 202);
    assert.equal(result.payload.paymentUrl, undefined);
    assert.equal(stateOf(h), 'UNRESOLVED');
  }
});

test('reconciliation ignores historical transactions and rejects ambiguous matches', async () => {
  const historical = transaction({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', createDate: iso(-3_600_000) });
  const current = transaction({ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', createDate: iso(0) });
  const h = new Harness();
  h.seedLock('UNRESOLVED', { createdAt: iso(-10_000) });
  h.payments.set(historical.id, historical);
  h.payments.set(current.id, current);
  h.clientTransactions = [historical, current];
  const result = await h.run('PURCHASE');
  assert.equal(result.payload.status, 'AWAITING_PAYMENT');
  assert.equal(result.payload.orderId, current.id);
  assert.equal(h.posts.length, 0);

  const onlyOld = new Harness();
  onlyOld.seedLock('UNRESOLVED', { createdAt: iso(-10_000) });
  onlyOld.payments.set(historical.id, historical);
  onlyOld.clientTransactions = [historical];
  const none = await onlyOld.run('PURCHASE');
  assert.equal(none.statusCode, 202);
  assert.equal(none.payload.status, 'UNKNOWN');

  const ambiguous = new Harness();
  ambiguous.seedLock('UNRESOLVED', { createdAt: iso(-10_000) });
  const current2 = transaction({ id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', createDate: iso(0) });
  ambiguous.payments.set(current.id, current);
  ambiguous.payments.set(current2.id, current2);
  ambiguous.clientTransactions = [current, current2];
  assert.equal((await ambiguous.run('PURCHASE')).statusCode, 409);
});

test('reconciliation reads every provider page before deciding', async () => {
  const target = transaction({ id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', createDate: iso(0) });
  const h = new Harness();
  h.seedLock('UNRESOLVED', { createdAt: iso(-10_000) });
  h.payments.set(target.id, target);
  const empty = (number) => ({
    content: [], totalElements: 1, totalPages: 2, number, numberOfElements: 0, last: number === 1,
  });
  const found = {
    content: [target], totalElements: 1, totalPages: 2, number: 1, numberOfElements: 1, last: true,
  };
  h.clientTransactionPages = { 0: empty(0), 1: found };
  const result = await h.run('PURCHASE');
  assert.equal(result.payload.status, 'AWAITING_PAYMENT');
  assert.equal(result.payload.orderId, target.id);
});

test('a late create response cannot overwrite a lock already settled by reconciliation', async () => {
  const h = new Harness();
  let fired = false;
  h.updateHook = (phase, rows) => {
    if (phase === 'createdSaved' && !fired) {
      fired = true;
      const row = rows().get(lockId);
      row.state = 'HELD';
      row.orderId = orderId;
      row.paymentUrl = payUrl;
    }
  };
  const result = await h.run('PURCHASE');
  assert.equal(result.statusCode, 200);
  assert.equal(result.payload.status, 'AWAITING_PAYMENT');
  assert.equal(result.payload.orderId, orderId);
  assert.equal(h.posts.length, 1);
});

test('a Node-RED restart resumes from MongoDB without a second charge', async () => {
  const first = new Harness();
  await first.run('PURCHASE');
  const restarted = new Harness({ rows: first.rows });
  const result = await restarted.run('PURCHASE');
  assert.equal(result.payload.status, 'AWAITING_PAYMENT');
  assert.equal(result.payload.orderId, orderId);
  assert.equal(restarted.posts.length, 0);
});

test('a foreign or missing order is not disclosed by status', async () => {
  const h = new Harness();
  h.seedLock('HELD', { orderId, paymentUrl: payUrl });
  const foreign = await h.run('STATUS', {
    body: { contractVersion: 1, action: 'STATUS', orderId: secondOrderId },
  });
  assert.equal(foreign.statusCode, 404);
  assert.equal(foreign.payload.code, 'RA_BOOST_ORDER_NOT_FOUND');

  const missing = new Harness();
  const absent = await missing.run('STATUS');
  assert.equal(absent.statusCode, 404);
  assert.equal(missing.calls.filter((call) => call.url.includes('/api/v1/transactions/')).length, 0);
});

test('requests are bound to their route and exact shape', async () => {
  const h = new Harness();
  assert.equal((await h.run('PURCHASE', { body: { contractVersion: 1, action: 'STATUS', orderId } })).statusCode, 400);
  assert.equal((await h.run('STATUS', { body: { contractVersion: 1, action: 'PURCHASE' } })).statusCode, 400);
  assert.equal((await h.run('PURCHASE', { key: '' })).statusCode, 400);
  assert.equal((await h.run('PURCHASE', { body: { contractVersion: 1, action: 'PURCHASE', amountMinor: 1 } })).statusCode, 400);
  assert.equal((await h.run('PURCHASE', { headers: { authorization: 'Bearer' } })).statusCode, 401);
  assert.equal(h.calls.length, 0);
});


test('a cancelled provider payment closes the lock without activation', async () => {
  const h = new Harness();
  h.seedLock('HELD', { orderId, paymentUrl: payUrl });
  h.setTransaction(transaction({ status: 'CANCELLED' }));
  const result = await h.run('STATUS');
  assert.equal(result.payload.status, 'CLOSED');
  assert.equal(stateOf(h), 'CLOSED');
});

test('reconciliation accepts an already paid late order and never returns a checkout link for it', async () => {
  const paidOrder = transaction({ id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', createDate: iso(0) });
  const h = new Harness();
  h.seedLock('UNRESOLVED', { createdAt: iso(-10_000) });
  h.payments.set(paidOrder.id, transaction({ ...paidOrder, status: 'PAID', paymentDate: iso(-500) }));
  h.clientTransactions = [paidOrder];
  h.instances = [instance({ transactionId: paidOrder.id, activationDate: iso(0) })];
  const result = await h.run('PURCHASE');
  assert.equal(result.payload.status, 'ACTIVE');
  assert.equal(result.payload.orderId, paidOrder.id);
  assert.equal(result.payload.paymentUrl, undefined);
  assert.equal(stateOf(h), 'ACTIVE');
  assert.equal(h.posts.length, 0);
});

test('reconciliation leaves a paid but not yet activated order in PAID', async () => {
  const paidOrder = transaction({ id: 'ffffffff-ffff-4fff-8fff-ffffffffffff', createDate: iso(0) });
  const h = new Harness();
  h.seedLock('UNRESOLVED', { createdAt: iso(-10_000) });
  h.payments.set(paidOrder.id, transaction({ ...paidOrder, status: 'PAID', paymentDate: iso(-500) }));
  h.clientTransactions = [paidOrder];
  const result = await h.run('PURCHASE');
  assert.equal(result.payload.status, 'PAID');
  assert.equal(stateOf(h), 'PAID');
});


test('a foreign candidate is excluded from reconciliation', async () => {
  const foreign = transaction({
    id: 'dddddddd-1111-4111-8111-dddddddddddd', clientId: otherActor, client: { id: otherActor },
    createDate: iso(0),
  });
  const own = transaction({ id: 'dddddddd-2222-4222-8222-dddddddddddd', createDate: iso(0) });
  const h = new Harness();
  h.seedLock('UNRESOLVED', { createdAt: iso(-10_000) });
  h.payments.set(foreign.id, foreign);
  h.payments.set(own.id, own);
  h.clientTransactions = [foreign];
  const none = await h.run('PURCHASE');
  assert.equal(none.statusCode, 202);

  const mixed = new Harness();
  mixed.seedLock('UNRESOLVED', { createdAt: iso(-10_000) });
  mixed.payments.set(foreign.id, foreign);
  mixed.payments.set(own.id, own);
  mixed.clientTransactions = [foreign, own];
  const result = await mixed.run('PURCHASE');
  assert.equal(result.payload.orderId, own.id);
  assert.equal(result.payload.status, 'AWAITING_PAYMENT');
});

test('a closed attempt replays as CLOSED for its original key but not for a new one', async () => {
  const h = new Harness();
  h.seedLock('CLOSED', { orderId, closedReason: 'PROVIDER_CLOSED' });
  const replay = await h.run('PURCHASE');
  assert.equal(replay.payload.status, 'CLOSED');
  assert.equal(h.posts.length, 0);

  const fresh = await h.run('PURCHASE', { key: 'operation-0002' });
  assert.equal(fresh.payload.status, 'AWAITING_PAYMENT');
  assert.equal(h.posts.length, 1);
});

test('the composer adds the lock tab, insert node and duplicate-key recovery wiring', () => {
  const source = [
    { id: 'lk1tab', type: 'tab' },
    { id: 'lk1mongo', type: 'mongodb4-client' },
    {
      id: 'lk_subscription_booking_find_20260804', z: 'lk1tab', type: 'mongodb4',
      collection: 'lk_subscription_daily_booking_ops', operation: 'find', clientNode: 'lk1mongo',
    },
  ];
  const bytes = Buffer.from(JSON.stringify(source));
  const { candidate } = composeRaBoostCheckout(bytes, 'ra-boost-fixture');
  assert.deepEqual(candidate.slice(0, source.length), source);
  const ids = new Set(candidate.map((node) => node.id));
  for (const node of candidate) {
    for (const target of (node.wires || []).flat()) assert.ok(ids.has(target), node.id + ' -> ' + target);
  }
  assert.equal(candidate.filter((node) => node.collection === 'lk_ra_boost_checkout_ops').length, 3);
  const catcher = candidate.find((node) => node.type === 'catch');
  assert.ok(catcher.scope.includes('lk_ra_boost_checkout_insert_20261129'));
  assert.deepEqual(catcher.wires, [['lk_ra_boost_checkout_router_20261129']]);
  assert.throws(() => composeRaBoostCheckout(Buffer.from(JSON.stringify(candidate)), 'ra-boost-fixture'));
});


test('the composer wires admission into the router before any transport', () => {
  const source = [
    { id: 'lk1tab', type: 'tab' },
    { id: 'lk1mongo', type: 'mongodb4-client' },
    {
      id: 'lk_subscription_booking_find_20260804', z: 'lk1tab', type: 'mongodb4',
      collection: 'lk_subscription_daily_booking_ops', operation: 'find', clientNode: 'lk1mongo',
    },
  ];
  const { candidate } = composeRaBoostCheckout(Buffer.from(JSON.stringify(source)), 'ra-boost-fixture');
  const byId = new Map(candidate.map((node) => [node.id, node]));
  const prepare = byId.get('lk_ra_boost_checkout_prepare_20261129');
  assert.deepEqual(prepare.wires, [
    ['lk_ra_boost_checkout_router_20261129'],
    ['lk_ra_boost_checkout_response_20261129'],
  ]);
  // The transport node has no configured URL, so the router must be its only entry.
  const http = byId.get('lk_ra_boost_checkout_http_20261129');
  assert.equal(http.url, '');
  assert.deepEqual(candidate.filter((node) => (node.wires ?? []).flat().includes(http.id))
    .map((node) => node.id), ['lk_ra_boost_checkout_router_20261129']);
});

test('a purchase that is already paid records PAID on its first insert', async () => {
  const h = new Harness();
  h.payments.set(orderId, transaction({ status: 'PAID', paymentDate: iso(-1_000) }));
  const result = await h.run('PURCHASE');
  assert.equal(h.posts.length, 1);
  const row = h.rows.get(lockId);
  assert.equal(row.state, 'PAID');
  assert.equal(row.orderId, orderId);
  assert.equal(row.paymentUrl, undefined);
  assert.equal(result.statusCode, 200);
  assert.equal(result.payload.status, 'PAID');
  assert.equal(result.payload.paymentUrl, undefined);
});

test('a paid order recovered from reconciliation keeps its order id for status', async () => {
  const h = new Harness();
  h.createStatus = 500;
  const paidTransaction = transaction({ status: 'PAID', paymentDate: iso(-5_000) });
  h.setTransaction(paidTransaction);
  h.clientTransactions = [paidTransaction];
  const lost = await h.run('PURCHASE');
  assert.equal(lost.statusCode, 202);
  assert.equal(stateOf(h), 'UNRESOLVED');

  const recovered = await h.run('PURCHASE');
  assert.equal(h.posts.length, 1);
  const row = h.rows.get(lockId);
  assert.equal(row.state, 'PAID');
  assert.equal(row.orderId, orderId);
  assert.equal(recovered.payload.status, 'PAID');

  // Without the durable order id this status call answers 404 and the paid order is lost.
  const status = await h.run('STATUS');
  assert.equal(status.statusCode, 200);
  assert.equal(status.payload.status, 'PAID');
  assert.equal(status.payload.orderId, orderId);
});

test('a delayed close cannot overwrite a replacement purchase generation', async () => {
  const h = new Harness();
  h.seedLock('ACTIVE', { orderId, paidAt: iso(-120_000), activatedAt: iso(-100_000), expiresAt: iso(6 * 86_400_000) });
  h.setTransaction(transaction({ status: 'REFUND', paymentDate: iso(-120_000), refundSum: amountMinor }));
  let fired = false;
  h.updateHook = (phase, rows) => {
    if (phase !== 'closedSaved' || fired) return;
    fired = true;
    // A replacement purchase reached ACTIVE while the delayed answer for the old order
    // was still in flight. Its generation must not be reachable by the old filter.
    Object.assign(rows().get(lockId), {
      state: 'ACTIVE', orderId: secondOrderId, attemptKey: sha('operation-0002'),
      attemptNonce: crypto.randomUUID(), createdAt: iso(-1_000),
      paidAt: iso(-900), activatedAt: iso(-800), expiresAt: iso(6 * 86_400_000),
    });
  };
  await h.run('STATUS');
  assert.equal(fired, true);
  const row = h.rows.get(lockId);
  assert.equal(row.state, 'ACTIVE');
  assert.equal(row.orderId, secondOrderId);
});

test('expired evidence on an earlier subscription page still releases the purchase', async () => {
  const expired = instance({ expirationDate: iso(-1_000) });
  const filler = Array.from({ length: 240 }, (_, index) => baseSubscription({
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-' + String(index).padStart(12, '0'),
  }));
  const h = new Harness();
  h.seedLock('ACTIVE', { orderId, paidAt: iso(-120_000), activatedAt: iso(-100_000), expiresAt: iso(86_400_000) });
  h.setTransaction(transaction({ status: 'PAID', paymentDate: iso(-120_000) }));
  h.instances = [expired, ...filler];
  const status = await h.run('STATUS');
  assert.equal(status.statusCode, 200);
  assert.equal(status.payload.status, 'CLOSED');
  assert.equal(stateOf(h), 'CLOSED');

  // The same evidence must release the lock for the next week instead of blocking it.
  const renew = new Harness();
  renew.seedLock('ACTIVE', { orderId, paidAt: iso(-120_000), activatedAt: iso(-100_000), expiresAt: iso(86_400_000) });
  renew.setTransaction(transaction({ status: 'PAID', paymentDate: iso(-120_000) }));
  renew.instances = [expired, ...filler];
  renew.setOrderIds([secondOrderId]);
  const purchase = await renew.run('PURCHASE', { key: 'operation-0002' });
  assert.equal(purchase.statusCode, 200);
  assert.equal(purchase.payload.status, 'AWAITING_PAYMENT');
  assert.equal(purchase.payload.orderId, secondOrderId);
  assert.equal(renew.posts.length, 1);
});

test('a terminal refund with refund evidence closes the attempt instead of stalling it', async () => {
  const h = new Harness();
  h.seedLock('ACTIVE', { orderId, paidAt: iso(-120_000), activatedAt: iso(-100_000), expiresAt: iso(6 * 86_400_000) });
  h.setTransaction(transaction({
    status: 'REFUND', paymentDate: iso(-120_000), refundSum: amountMinor,
    transactionRefunds: [{ id: 'ffffffff-ffff-4fff-8fff-ffffffffffff' }],
  }));
  const status = await h.run('STATUS');
  assert.equal(status.statusCode, 200);
  assert.equal(status.payload.status, 'CLOSED');
  assert.equal(stateOf(h), 'CLOSED');
});

test('an instance without a transaction link is not activation evidence', async () => {
  const h = new Harness();
  h.seedLock('PAID', { orderId, paidAt: iso(-30_000) });
  h.setTransaction(transaction({ status: 'PAID', paymentDate: iso(-30_000) }));
  const { transactionId, ...unlinked } = instance();
  assert.equal(transactionId, orderId);
  h.instances = [unlinked];
  const status = await h.run('STATUS');
  assert.equal(status.payload.status, 'PAID');
  assert.equal(stateOf(h), 'PAID');
});

const mongoUri = process.env.RA_BOOST_MONGO_URI;
if (mongoUri && !/^mongodb:\/\/127\.0\.0\.1:2701[89]\//.test(mongoUri))
  throw new Error('RA Boost tests require an isolated loopback MongoDB');

test('real MongoDB serializes concurrent purchases with equal and different keys', { skip: !mongoUri }, async (t) => {
  const { MongoClient } = await import('mongodb');
  const client = new MongoClient(mongoUri, { directConnection: true, serverSelectionTimeoutMS: 5000 });
  const dbName = 'ra_boost_checkout_' + crypto.randomUUID().replaceAll('-', '');
  const db = client.db(dbName);
  await client.connect();
  t.after(async () => { await db.dropDatabase(); await client.close(); });
  const collection = db.collection('lk_ra_boost_checkout_ops');

  class MongoHarness extends Harness {
    async find(msg) {
      const rows = await collection.find(msg.payload, { limit: msg.limit ?? 2 }).toArray();
      return { ...msg, payload: rows };
    }
    async insert(msg) {
      try {
        const result = await collection.insertOne(msg.payload);
        return { ...msg, payload: { acknowledged: result.acknowledged, insertedId: result.insertedId } };
      } catch (error) {
        return { ...msg, error };
      }
    }
    async update(msg) {
      const [filter, change, options] = msg.payload;
      const result = await collection.updateOne(filter, change, options);
      return { ...msg, payload: result };
    }
    async http(msg) {
      if (msg.method === 'POST') await new Promise((resolve) => setTimeout(resolve, 40));
      return super.http(msg);
    }
  }

  for (const [label, keys] of [
    ['equal', ['operation-0001', 'operation-0001']],
    ['different', ['operation-0001', 'operation-0002']],
  ]) {
    await collection.deleteMany({});
    const h = new MongoHarness();
    const results = await Promise.all(keys.map((key) => h.run('PURCHASE', { key })));
    assert.equal(h.posts.length, 1, label);
    assert.equal(await collection.countDocuments({ _id: lockId }), 1, label);
    assert.ok(results.some((result) => result.statusCode === 200), label);
    const settled = await h.run('PURCHASE', { key: keys[0] });
    assert.equal(settled.statusCode, 200, label);
    assert.equal(settled.payload.orderId, orderId, label);
    assert.equal(h.posts.length, 1, label);
  }

  await collection.deleteMany({});
  const paid = new MongoHarness();
  await collection.insertOne({
    _id: lockId, kind: 'RA_BOOST_CHECKOUT_V1', tenantKey: tenant, actorClientId: actorId,
    productId, state: 'PAID', attemptKey: sha('old-key'), amountMinor,
    orderId, paymentUrl: payUrl, paidAt: Date.now() - 30_000,
    createdAt: Date.now() - 120_000, updatedAt: Date.now() - 30_000,
  });
  const blocked = await paid.run('PURCHASE', { key: 'operation-0003' });
  assert.equal(blocked.payload.status, 'ACTIVATION_PENDING');
  assert.equal(paid.posts.length, 0);

  await collection.deleteMany({});
  const unresolved = new MongoHarness();
  await collection.insertOne({
    _id: lockId, kind: 'RA_BOOST_CHECKOUT_V1', tenantKey: tenant, actorClientId: actorId,
    productId, state: 'UNRESOLVED', attemptKey: sha('lost-key'), amountMinor,
    createdAt: new Date(Date.now() - 10_000).toISOString(), updatedAt: new Date().toISOString(),
  });
  unresolved.payments.set(orderId, transaction({ createDate: new Date(Date.now() - 5_000).toISOString() }));
  unresolved.clientTransactions = [transaction({ createDate: new Date(Date.now() - 5_000).toISOString() })];
  const recovered = await Promise.all([
    unresolved.run('PURCHASE', { key: 'operation-0004' }),
    unresolved.run('PURCHASE', { key: 'operation-0005' }),
  ]);
  assert.equal(unresolved.posts.length, 0);
  assert.equal((await collection.findOne({ _id: lockId })).state, 'HELD');
  assert.ok(recovered.some((result) => result.statusCode === 200));
});

test('OPTIONS preflight stays inert', () => {
  const result = options({ req: { method: 'OPTIONS', headers: {} } }, baseEnv, globals, crypto, { URL });
  assert.equal(result.statusCode, 204);
  assert.match(result.headers['Access-Control-Allow-Headers'], /Idempotency-Key/);
});
