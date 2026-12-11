import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { runInNewContext } from 'node:vm';
import { once } from 'node:events';
import crypto from 'node:crypto';
import { createLevelServerRuntime } from '../lib/levelServerRuntime.mjs';
import { cupTrainingPath, managedTrainingVerifier } from '../lib/levelManagedTrainingSource.mjs';
import { Harness, exercise, hash, actor, fixture } from './helpers/trainingRegistrationOwnerHarness.mjs';

const AsyncFunction = runInNewContext('Object.getPrototypeOf(async () => {}).constructor', { Buffer });
const instance = 'subscription:annual-1';
const digest = 'sha256:' + 'a'.repeat(64);
const snapshot = { snapshotId: 'snapshot:target-1', revision: 1, evidenceRef: 'evidence:target-1' };
function memory({ concurrentDispatch = false } = {}) {
  const rows = new Map();
  const matches = (row, q) => row && Object.entries(q).every(([k, v]) => v?.$exists === false ? !Object.hasOwn(row, k) : row[k] === v);
  return { collection: () => ({
    async findOne(q) { const row = rows.get(q._id); return matches(row, q) ? structuredClone(row) : null; },
    async deleteOne(q, options) {
      assert.deepEqual(options.writeConcern, { w: 'majority', j: true });
      const row = rows.get(q._id);
      if (matches(row, q)) rows.delete(q._id);
      return { acknowledged: true };
    },
    async insertOne(row) {
      if (rows.has(row._id)) throw Error('duplicate');
      rows.set(row._id, structuredClone(row));
      return { acknowledged: true, insertedId: row._id };
    },
    async updateOne(q, update, options) {
      assert.deepEqual(options.writeConcern, { w: 'majority', j: true });
      const row = rows.get(q._id);
      if (options.upsert && !row) {
        rows.set(q._id, structuredClone(update.$setOnInsert));
        return { acknowledged: true, upsertedId: q._id, upsertedCount: 1 };
      }
      if (concurrentDispatch && update.$set?.phase === 'RELEASING') row.provider = { upstreamAttemptedAt: 'claimed' };
      if (!matches(row, q) || !update.$set) return { acknowledged: true, modifiedCount: 0 };
      Object.assign(row, update.$set);
      return { acknowledged: true, modifiedCount: 1, matchedCount: 1 };
    },
  }) };
}

async function setup(t, { amount = 0, fault, db = memory(), service } = {}) {
  const h = new Harness({ env: { LK_TRAINING_LEVEL_MODE: 'enforce', LK_TRAINING_LEVEL_VIVA_TENANT: 'iSkq6G',
    LK_TRAINING_LEVEL_GROUP_TYPE_IDS: '605' } });
  const tokens = Object.fromEntries(['direction', 'context', 'entitlement', 'evidence'].map(k => [k, crypto.randomUUID()]));
  const body = { contractVersion: 1, action: 'BOOK_GROUP_TRAINING', exerciseId: exercise.id,
    stationId: exercise.studio.id, typeId: 605, directionId: 1001, subscriptionProductId: 'subscription-product',
    visits: amount ? 0 : 1, quote: { productId: 'service-1', startsAt: exercise.timeFrom,
      durationMinutes: 60, basePriceMinor: 550000, amountMinor: amount, discountPercent: amount ? 50 : 100 } };
  const time = () => new h.Date().toISOString();
  const op = { schemaVersion: 1, operationId: 'booking:fixture', subscriptionInstanceId: instance,
    operationState: 'RESERVED', compensationState: 'NONE', releaseReason: null, providerBookingId: null };
  const calls = [];
  let state = amount ? 'AWAITING_PAYMENT' : 'CONFIRMED';
  let error, override = {}, top = {};
  const server = createServer(async (req, res) => {
    try {
      let raw = '';
      for await (const part of req) raw += part;
      const request = JSON.parse(raw);
      const path = req.url.split('/').pop();
      calls.push(path);
      let result;
      assert.equal(req.method, 'POST');
      if (path === 'evaluate') {
        assert.equal(req.headers.authorization, undefined);
        assert.equal(req.headers['x-cup-training-eligibility-token'], tokens.direction);
        result = { schemaVersion: 2, requestId: request.requestId, targetScope: request.targetScope,
          typeId: request.vivaTypeId, directionId: request.directionId, tenantId: 'iSkq6G', enforced: true,
          shadow: false, evaluatedAt: time(), decision: fault === 'deny' && calls.filter(x => x === path).length > 1
            ? 'DENY' : 'ALLOW', code: 'UNRESTRICTED', retryable: false, rule: null };
      } else {
        assert.equal(req.headers.authorization, 'Bearer ' + actor);
        assert.equal(req.headers['x-subscriptions-integration-token'], path === 'runtime-context' ? tokens.context : tokens.entitlement);
        if (path === 'runtime-context') result = { schemaVersion: 1, subscriptionInstanceId: instance,
          clientSubscriptionId: request.clientSubscriptionId, policyDigest: digest, policy: { policyVersion: 3 },
          instance: { subscriptionInstanceId: instance, state: 'ACTIVE', policyVersion: 3,
            activeFrom: '2034-01-01T00:00:00Z', activeTo: '2036-01-01T00:00:00Z' } };
        else if (service) result = await service(path, request, req.headers, tokens, h.now, body);
        else if (path === 'reserve' && fault === 'fallback' && calls.filter(x => x === path).length === 1) {
          result = { ...op, aggregateRevision: 2, outcome: 'FULL_PRICE_WITHOUT_SUBSCRIPTION', replayed: false,
            operationId: null, operationState: null, decision: null, blockers: [{ code: 'ACTIVE_SERVICES_LIMIT_REACHED' }] };
        } else if (path === 'reserve') {
          assert.deepEqual(request.expectations.targetSnapshot, snapshot);
          assert.equal(req.headers['idempotency-key'], req.headers['x-correlation-id']);
          result = { ...op, aggregateRevision: 2, outcome: 'RESERVED', replayed: false, blockers: [], decision: {
            decisionKind: 'ENTITLEMENT', policyVersion: 3, policyDigest: digest, action: request.action,
            usageUnits: fault === 'usage' ? 2 : 1, target: { targetId: request.target.targetId,
              stationId: body.stationId, eventTypeId: 'viva:direction:1001:type:605', productTypeId: null,
              durationMinutes: 60, startsAt: body.quote.startsAt }, money: { currency: 'RUB', basePriceMinor: 550000,
              discountMinor: 550000 - amount, finalPriceMinor: fault === 'price' ? 1 : amount, surchargeMinor: 0 } } };
        } else if (path === 'readback') result = op;
        else {
          assert.ok(['confirm', 'release'].includes(path));
          assert.ok(req.headers['x-subscription-owner-evidence']);
          const release = path === 'release';
          Object.assign(op, { operationState: release ? (request.providerBookingId ? 'COMPENSATED' : 'FAILED') : 'CONFIRMED',
            providerBookingId: request.providerBookingId, compensationState: release ? 'APPLIED' : 'NONE',
            releaseReason: request.reason ?? null });
          result = { ...op, outcome: release ? 'RELEASED' : 'CONFIRMED', replayed: false, aggregateRevision: 3 };
        }
      }
      if (fault === 'lost-' + path) return res.destroy();
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result));
    } catch (e) { error = e; res.writeHead(500).end(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); if (error) throw error; });
  const runtime = createLevelServerRuntime({ training: { db, now: () => h.now, tenantKey: 'iSkq6G', typeIds: [605],
    origin: 'http://127.0.0.1:' + server.address().port, tokens,
    resolveTarget: async ({ signed }) => ({ ...signed, owner: 'CUP', available: true, existingBooking: false,
      observedAt: time(), subscriptionInstanceId: instance, usageUnits: 1, snapshot }),
    dispatchOnce: async () => { calls.push('dispatch'); },
    readOriginal: async ({ signed, entitlementId }) => ({
      ...signed, entitlementId, verified: true, complete: true, observedAt: time(), state, currency: 'RUB',
      bookingId: state === 'REJECTED' ? null : 'booking-1', transactionId: amount && state !== 'REJECTED' ? 'tx-1' : null,
      amountMinor: amount, paidAmountMinor: state === 'CONFIRMED' ? amount : 0, settled: state === 'CONFIRMED', dispatchFenced: true,
      noEffect: state === 'REJECTED', noOutstandingPayment: state === 'CANCELLED', returnVerified: state === 'CANCELLED',
      paymentReconciled: state === 'CANCELLED', paymentClosed: state === 'CANCELLED', ...top,
      transaction: !amount || (['REJECTED', 'CANCELLED'].includes(state) && !override.conflict) ? null : { id: 'tx-1', bookingId: 'booking-1', clientId: signed.actorClientId,
        currency: 'RUB', status: state === 'CONFIRMED' ? 'PAID' : 'UNPAID',
        toPayMinor: state === 'CONFIRMED' ? 0 : amount, paidAmountMinor: state === 'CONFIRMED' ? amount : 0, paymentDueDate: new h.Date(h.now + 60000).toISOString(),
        paymentUrl: 'https://pay.vivacrm.ru/fixture', ...(fault === 'paid' ? { originalStatus: 'PAID' } : {}), ...override },
    }),
  } });
  async function send({ stop = false, change = {} } = {}) {
    const msg = h.message('admit', { path: cupTrainingPath, scope: 'subscription-runtime.training-registration.cup',
      request_sha256: hash('training-registration-cup:v1\0' + JSON.stringify(body)), ...change }, structuredClone(body));
    const fn = new AsyncFunction('msg', 'env', 'nodeCrypto', 'global', 'Date', managedTrainingVerifier({ cup: true, stop }));
    const [, response] = await fn(msg, { get: key => h.env[key] }, crypto, { get: key => runtime[key] }, h.Date);
    assert.ok(!JSON.stringify(response.payload).includes(actor));
    return response.payload;
  }
  return { send, calls, set: (value, changes = {}, receipt = {}) => { state = value; override = changes; top = receipt; } };
}

test('CUP signed route binds one seat and one usage, then returns that usage once on verified cancellation', async t => {
  const f = await setup(t);
  assert.equal((await f.send({ change: { scope: 'subscription-runtime.training-registration.managed' } })).code,
    'TRAINING_REGISTRATION_CONTEXT_MISMATCH');
  assert.equal((await f.send({ stop: true })).status, 'UNKNOWN');
  assert.equal((await f.send({ change: { recovery_only: true } })).status, 'UNKNOWN');
  assert.deepEqual(f.calls, []);
  const results = await Promise.all(Array.from({ length: 5 }, () => f.send()));
  assert.ok(results.some(r => r.status === 'CONFIRMED' && r.usageUnits === 1), JSON.stringify({ results, calls: f.calls }));
  assert.equal((await f.send({ stop: true })).status, 'CONFIRMED');
  f.set('CANCELLED');
  assert.equal((await f.send()).status, 'RELEASED');
  assert.equal((await f.send()).usageUnits, 0);
  for (const step of ['reserve', 'dispatch', 'confirm', 'release']) assert.equal(f.calls.filter(x => x === step).length, 1);
});

test('CUP paid usage waits for settlement, removes the link and recovers lost confirmation by readback', async t => {
  const f = await setup(t, { amount: 275000, fault: 'lost-confirm' });
  assert.equal((await f.send()).status, 'AWAITING_PAYMENT');
  assert.equal(f.calls.includes('confirm'), false);
  for (const field of ['paymentClosed', 'paymentReconciled', 'noOutstandingPayment', 'returnVerified', 'noEffect']) {
    f.set('AWAITING_PAYMENT', {}, { [field]: true });
    const result = await f.send();
    assert.equal(result.status, 'UNKNOWN');
    assert.equal(result.paymentUrl, undefined);
  }
  assert.equal(f.calls.includes('release'), false);
  for (const changes of [{ paymentUrl: 'https://pay.vivacrm.ru/other' }, { bookingId: 'other' },
    { cancelled: true }, { bookingIds: ['other'] }]) {
    f.set('AWAITING_PAYMENT', changes);
    assert.equal((await f.send()).status, 'UNKNOWN');
  }
  for (const changes of [{ status: 'UNPAID' }, { refunded: true }, { paidAmountMinor: 1 }]) {
    f.set('CONFIRMED', changes);
    assert.equal((await f.send()).status, 'UNKNOWN');
  }
  assert.equal(f.calls.includes('confirm'), false);
  f.set('CONFIRMED');
  assert.equal((await f.send()).status, 'UNKNOWN');
  const recovered = await f.send({ change: { recovery_only: true } });
  assert.equal(recovered.status, 'CONFIRMED');
  assert.equal(recovered.paymentUrl, null);
  assert.equal(f.calls.filter(x => x === 'confirm').length, 1);
  assert.equal((await f.send()).status, 'CONFIRMED');
  f.set('CANCELLED', { conflict: true });
  assert.equal((await f.send()).status, 'UNKNOWN');
  assert.equal(f.calls.includes('release'), false);
  f.set('CANCELLED');
  assert.equal((await f.send()).status, 'RELEASED');
});

test('CUP uncertain reserve, direction drift, wrong units, payment or price never fall back or dispatch twice', async t => {
  for (const fault of ['lost-reserve', 'usage', 'price', 'deny', 'paid']) {
    const f = await setup(t, { amount: 275000, fault });
    for (let i = 0; i < 2; i++) assert.equal((await f.send()).status, 'UNKNOWN', fault);
    assert.equal(f.calls.filter(x => x === 'reserve').length, 1);
    assert.equal(f.calls.filter(x => x === 'dispatch').length, fault === 'paid' ? 1 : 0);
    assert.equal(f.calls.some(x => ['confirm', 'release'].includes(x)), false);
    if (fault === 'deny') {
      f.set('REJECTED', { conflict: true });
      assert.equal((await f.send()).status, 'UNKNOWN');
      assert.equal(f.calls.includes('release'), false);
      f.set('REJECTED');
      assert.equal((await f.send({ stop: true })).status, 'UNKNOWN');
      assert.equal((await f.send()).status, 'RELEASED');
      assert.equal(f.calls.filter(x => x === 'release').length, 1);
    }
  }
  const rejected = await setup(t);
  rejected.set('REJECTED');
  assert.equal((await rejected.send()).status, 'RELEASED');
  assert.equal(rejected.calls.filter(x => x === 'release').length, 1);
});

test('only proven no-reservation returns the seat, a late replay cannot steal the next seat', async t => {
  const f = await setup(t, { fault: 'fallback' });
  assert.equal((await f.send()).status, 'REFUSED');
  assert.equal(f.calls.includes('dispatch'), false);
  const retry = key => {
    const idempotency_key_sha256 = hash(key);
    const hex = hash('booked-operation-admission:v1\0lk2-api\0' + fixture.ids.tenantId + '\0'
      + fixture.claims.admit.sub + '\0' + idempotency_key_sha256).slice(7, 39).split('');
    hex[12] = '8';
    hex[16] = ((parseInt(hex[16], 16) & 3) | 8).toString(16);
    const operation_id = hex.join('').replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, '$1-$2-$3-$4-$5');
    return f.send({ change: { operation_id, idempotency_key_sha256 } });
  };
  assert.equal((await retry('second')).status, 'CONFIRMED');
  assert.equal((await f.send()).status, 'REFUSED');
  assert.equal((await retry('third')).status, 'UNKNOWN');
  assert.equal(f.calls.filter(x => x === 'reserve').length, 2);
  assert.equal(f.calls.filter(x => x === 'dispatch').length, 1);
});

test('a racing provider claim blocks a stale no-effect receipt before CUP release', async t => {
  const f = await setup(t, { db: memory({ concurrentDispatch: true }) });
  f.set('REJECTED');
  assert.equal((await f.send()).status, 'UNKNOWN');
  assert.equal(f.calls.includes('release'), false);
});
