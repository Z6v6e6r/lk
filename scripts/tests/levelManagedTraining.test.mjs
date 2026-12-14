import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import * as crypto from 'node:crypto';
import { URL } from 'node:url';
import { Harness, fixture, actor, hash, exercise } from './helpers/trainingRegistrationOwnerHarness.mjs';
import { managedTrainingPath, managedTrainingVerifier } from '../lib/levelManagedTrainingSource.mjs';
import { composeLevelLk1Routes } from '../compose_level_lk1_routes.mjs';

const parent = process.env.LEVEL_COMBINED_PARENT;
const skip = !parent && 'needs the exact private GAME r2 + TRAINING parent';
const product = 'db7a5250-7369-4f43-8ac5-9111be24bc74';
const client = '00000000-0000-4000-8000-000000000101';
const sub = '00000000-0000-4000-8000-000000000102';
const target = { category: 'GROUP_TRAINING', stationId: exercise.studio.id, eventId: exercise.id,
  priceProductId: 'fixture-training-tariff', startsAt: exercise.timeFrom, durationMinutes: 60, basePriceMinor: 550000 };
const env = { LK_TRAINING_LEVEL_MODE: 'enforce', LK_TRAINING_LEVEL_VIVA_TENANT: 'iSkq6G',
  LK_TRAINING_LEVEL_GROUP_TYPE_IDS: '605', LK_TRAINING_LEVEL_CUP_ORIGIN: 'http://127.0.0.1:21001',
  LK_TRAINING_LEVEL_CUP_TOKEN: crypto.randomUUID() };
const path = managedTrainingPath;
const calls = new Map();
let graph;
function node(id, h) {
  if (!graph) {
    const { candidate } = composeLevelLk1Routes(readFileSync(parent), 'forward');
    graph = new Map(candidate.map(n => [n.id, n]));
  }
  if (!calls.has(id)) {
    const fn = graph.get(id);
    calls.set(id, new Function('msg', 'env', 'nodeCrypto', 'global', 'Date', 'node', 'flow',
      'splitCreateTimingCrypto', 'tournamentOwnerUrl', fn.func));
  }
  return msg => calls.get(id)(msg, { get: k => h.env[k] }, crypto, { get: k => h.globals[k], set() {} },
    h.Date, { id, warn() {}, error() {}, status() {} }, { get() {} }, crypto, { URL });
}
function signed(amount = 275000, { recovery = false, change = {}, visits = 0, productId = product } = {}) {
  const h = new Harness({ env });
  const body = { contractVersion: 1, action: 'BOOK_GROUP_TRAINING', exerciseId: exercise.id,
    stationId: target.stationId, typeId: 605, directionId: 1001, subscriptionProductId: productId, visits,
    quote: { productId: target.priceProductId, startsAt: target.startsAt, durationMinutes: 60, basePriceMinor: 550000,
      amountMinor: amount, discountPercent: amount === 0 ? 100 : 50 } };
  const msg = h.message('admit', { path, scope: 'subscription-runtime.training-registration.managed',
    provider_client_id: client, provider_client_subscription_id: sub,
    request_sha256: hash('training-registration-managed:v1\0' + JSON.stringify(body)),
    ...(recovery ? { recovery_only: true } : {}), ...change }, body);
  return { h, msg, body };
}
test('managed scope binds exact quote and target, strips delegation and never accepts a v1 admission as managed', () => {
  for (const change of [{}, { scope: fixture.claims.admit.scope }, { path: fixture.claims.admit.path },
    { target_id: crypto.randomUUID() }, { date_hint: '2035-04-03' }, { operation_id: crypto.randomUUID() }]) {
    const { h, msg } = signed(275000, { change });
    const [ok, fail] = h.compile(managedTrainingVerifier())(msg);
    if (Object.keys(change).length) { assert.ok(fail); continue; }
    assert.equal(ok.req.headers.authorization, 'Bearer ' + actor);
    assert.equal(ok.req.headers['x-subscription-actor-delegation'], undefined);
    assert.equal(ok.payload.expectedGroupDiscount.amountMinor, 275000);
    assert.ok(ok._levelManaged.binding);
  }
  const { h, msg } = signed();
  msg.payload.quote.amountMinor = 0;
  assert.equal(h.compile(managedTrainingVerifier())(msg)[1].statusCode, 400);
});

async function ingress(amount, options = {}) {
  const { h, msg } = signed(amount, options);
  const [verified] = node('lk_level_managed_training_verify', h)(msg);
  const gateway = graph.get('lk_residency_fpr_v5_gateway_20261205');
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  const [plain] = await new AsyncFunction('msg', 'env', 'node', 'fprHttps', 'fprUrl', gateway.func)(verified, {}, {}, {}, { URL });
  const [profile] = node('lk_subscription_booking_prepare_20260804', h)(plain);
  const run = node('lk_subscription_booking_router_20260804', h);
  const output = run({ ...profile, responseUrl: profile.url, statusCode: 200,
    payload: { id: options.badActor ?? client, phone: '+1 (202) 555-0100' } });
  if (options.badActor) return output;
  assert.ok(output[1], JSON.stringify(output[4]?.payload));
  return { h, run, find: output[1], ctx: output[1]._subscriptionBooking };
}
const policy = (ctx, amount, visits = 0) => {
  Object.assign(ctx, { step: 'lk1_policy_decision', category: 'group_training', managedAction: 'BOOK_GROUP_TRAINING',
    operationKey: 'lk1-product:' + JSON.stringify([ctx.tenantKey, client, ctx.operationId]),
    serviceDate: '2035-04-02', studioId: target.stationId,
    levelGroupTarget: { typeId: 605, directionId: 1001, category: 'group_training' },
    lk1: { rule: { productId: product, groupTrainingDiscountPercent: amount === 0 && !visits ? 100 : 50 }, target } });
  return { _subscriptionBooking: ctx, _managedSubscriptionPolicyDecision: {
    eligible: true, subscriptionVisitCount: visits, benefit: { finalPriceMinor: amount,
      kind: visits ? 'FREE_ENTITLEMENT' : 'PERCENT_DISCOUNT' } } };
};
const verdict = (h, message, allow = true) => {
  const b = message.payload;
  assert.equal(b.targetScope, 'DIRECTION');
  assert.equal(b.directionId, 1001);
  assert.equal(message.headers.Authorization, undefined);
  return { ...message, responseUrl: message.url, statusCode: 200, payload: {
    schemaVersion: 2, targetScope: 'DIRECTION', requestId: b.requestId, tenantId: 'iSkq6G',
    typeId: 605, directionId: 1001, enforced: true, shadow: false,
    decision: allow ? 'ALLOW' : 'DENY', code: allow ? 'ELIGIBLE' : 'OUT_OF_RANGE',
    retryable: false, rule: { minLevel: 3, maxLevel: 5.5 }, evaluatedAt: new h.Date().toISOString(),
  } };
};
test('exact canonical insert requires signed amount, visits, active DIRECTION and a majority journal', { skip }, async () => {
  for (const [amount, visits] of [[0, 0], [0, 1], [275000, 0]]) {
    const { h, run, ctx } = await ingress(amount, { visits });
    const gate = run(policy(ctx, amount, visits));
    assert.ok(gate[0], JSON.stringify(gate[4]?.payload));
    const claim = run(verdict(h, gate[0]))[3];
    assert.ok(claim);
    const [filter, update] = claim.payload;
    const read = run({ ...claim, payload: { acknowledged: true, matchedCount: 0, modifiedCount: 0,
      upsertedCount: 1, upsertedId: filter._id } })[1];
    assert.deepEqual(read.payload, [filter, { readConcern: { level: 'majority' }, readPreference: 'primary', collation: { locale: 'simple' }, limit: 2 }]);
    const insert = run({ ...read, payload: [{ ...filter, ...update.$setOnInsert }] });
    assert.ok(insert[2], JSON.stringify(insert[4]?.payload));
    const [row, options] = insert[2].payload;
    assert.equal(row.levelManagedBinding, ctx.levelManaged.binding);
    assert.deepEqual(options.writeConcern, { w: 'majority', j: true });
    assert.equal(row.lk1.decision.benefit.finalPriceMinor, amount);
    assert.equal(row.lk1.decision.subscriptionVisitCount, visits);
    assert.ok(!JSON.stringify(row).includes(actor));
  }
});
test('initial signed DIRECTION must be fresh before seat and journal', { skip }, async () => {
  for (const [offset, elapsed, allowed] of [[-86400000, 0, false], [-1001, 0, false], [1, 0, false],
    [0, 10000, false], [0, 9999, true], [-1000, 0, true]]) {
    const { h, run, ctx } = await ingress(275000);
    const decision = verdict(h, run(policy(ctx, 275000))[0]);
    decision.payload.evaluatedAt = new h.Date(h.now + offset).toISOString();
    h.now += elapsed;
    const out = run(decision);
    if (!allowed) {
      assert.ok(out[4] && !out[0] && !out[2] && !out[3], JSON.stringify({ offset, elapsed }));
      continue;
    }
    const claim = out[3];
    assert.ok(claim);
    const [filter, update] = claim.payload;
    const read = run({ ...claim, payload: { acknowledged: true, matchedCount: 0, modifiedCount: 0,
      upsertedCount: 1, upsertedId: filter._id } })[1];
    h.now += 10000;
    const late = run({ ...read, payload: [{ ...filter, ...update.$setOnInsert }] });
    assert.ok(late[4] && !late[0] && !late[2] && !late[3]);
  }
});

test('foreign profile, quote drift, deny, absent recovery and mismatched originals stop before effects', { skip }, async () => {
  assert.equal((await ingress(0, { badActor: 'foreign' }))[4].statusCode, 403);
  const { h, run, ctx } = await ingress(275000);
  assert.equal(run(policy(ctx, 200000))[4].statusCode, 409);
  const gate = run(policy(ctx, 275000));
  assert.equal(run(verdict(h, gate[0], false))[4].statusCode, 409);
  for (const payload of [[], [{ levelManagedBinding: 'other' }]]) {
    const original = await ingress(0, { recovery: true });
    const out = original.run({ ...original.find, payload });
    assert.ok(out[4] && !out[0] && !out[2] && !out[3]);
  }
});

async function journey(fault = '', covered = false, competition = null) {
  const productId = covered ? '9eb8a7a4-c195-492a-95e4-3fb82899ac10' : product;
  const subscription = competition?.subscription ?? sub;
  const own = { subscriptionId: subscription, clientId: client, productId, name: covered ? 'Academy' : 'HUB',
    status: 'ACTIVE', purchaseDate: '2034-01-01', activationDate: '2034-01-01', expirationDate: '2036-01-01', visitsLeft: 100 };
  const lesson = { ...exercise, availableClientSubscriptions: [own] };
  const rule = { productId, maxActiveBookings: 8, freeGameMinutesPerDay: 60, gameOverageDiscountPercent: 30,
    groupTrainingDiscountPercent: 50, tournamentDiscountPercent: 50 };
  const change = { provider_client_subscription_id: subscription };
  if (competition) {
    change.idempotency_key_sha256 = hash(competition.key);
    change.operation_id = new Harness({ env }).contract.trOperationId({ ...fixture.claims.admit, ...change });
  }
  const { h, run, find, ctx } = await ingress(covered ? 0 : 275000, { visits: covered ? 1 : 0, productId, change });
  if (covered) h.globals.subscriptions_lk1_plan_rules = { formatVersion: 1,
    rules: [{ ...rule, planKey: 'academy', enforceFrom: '2026-09-01' }] };
  else h.globals.subscriptions_lk1_product_policy = rule;
  const booking = { id: 'fixture-booking', exerciseId: exercise.id, clientId: client,
    ...(covered ? { paymentType: 'SUBSCRIPTION', clientSubscriptionId: subscription, count: 1 } : { paymentType: 'ON_PLACE' }),
    cancelled: false, status: 'ACTIVE', ...(covered && fault ? fault : {}) };
  const tx = { id: 'fixture-tx', clientId: client, bookingIds: [booking.id], status: 'UNPAID', toPay: 275000,
    currency: 'RUB', products: [{ id: target.priceProductId, type: 'SERVICE', count: 1, discount: 275000 }],
    createDate: new h.Date(h.now - 1000).toISOString(), paymentDueDate: new h.Date(h.now + 600000).toISOString(),
    cardPaymentStatus: { status: 'NEW' }, paymentUrl: fault === 'foreign-link' ? 'https://invalid.example/' : 'https://pay.vivacrm.ru/fixture-checkout' };
  const effects = [];
  let guard;
  const seats = competition?.seats ?? new Map();
  let gates = 0;
  let out = run({ ...find, _msgid: 'fixture-runtime-message', payload: [] });
  for (let i = 0; i < 50; i++) {
    const ix = out.findIndex(Boolean);
    const m = out[ix];
    const step = ctx.step;
    if (ix === 4) {
      const response = node('lk_subscription_booking_finalize_20260804', h)(m)[1];
      return { effects, gates, result: response.payload, code: m.payload.details?.code };
    }
    const ack = { acknowledged: true, matchedCount: 1, modifiedCount: 1, upsertedCount: 0, upsertedId: null };
    let payload;
    if (ix === 7) {
      const router = node('lk_subscription_product_router_20260907', h);
      const finish = node('lk_subscription_product_finish_20260907', h);
      let message = m;
      for (let hop = 0; hop < 10; hop++) {
        const ports = router(message);
        const port = ports.findIndex(Boolean);
        message = ports[port];
        if (port === 0) {
          assert.equal(message.method, 'GET');
          message.responseUrl = message.url;
          message.statusCode = 200;
          message.payload = message.url.endsWith('/profile') ? { id: client }
            : { content: [own], totalElements: 1, totalPages: 1, number: 0, last: true };
        } else if (port === 1) {
          const key = message.payload._id;
          const [kind, tenantKey, actorClientId, subscriptionId] = JSON.parse(key);
          message.payload = kind === 'instance'
            ? [{ _id: key, kind, tenantKey, actorClientId, subscriptionId, productId }]
            : [{ _id: key, kind, tenantKey, productId, name: own.name }];
        } else if (port === 3) {
          const [resolved] = finish(message);
          assert.equal(resolved._subscriptionBooking.lk1ProductIdentity?.productId, productId);
          out = run(resolved);
          break;
        } else assert.fail('Unexpected catalogue output ' + port);
      }
      continue;
    }
    if (ix === 6) {
      const [decision] = node('lk_subscription_managed_policy_20260820', h)(m);
      assert.ok(decision);
      out = run(decision);
      continue;
    }
    if (ix === 1 && step === 'lk1_managed_training_seat_read') {
      const [filter, options] = m.payload;
      assert.equal(options.readConcern.level, 'majority');
      const seat = seats.get(filter._id);
      payload = fault === 'wrong-seat' ? [{ ...seat, ownerBinding: 'wrong' }] : [seat];
    } else if (ix === 1) payload = step === 'lk1_daily_visit_read' ? [guard] : [];
    else if (ix === 2) {
      assert.equal(m.payload[0].levelManagedBinding, ctx.levelManaged.binding);
      if (competition) competition.inserted = true;
      payload = { acknowledged: true, insertedId: ctx.operationKey };
    } else if (ix === 3) {
      if (step === 'lk1_managed_training_seat_claim') {
        const [filter, update, options] = m.payload;
        assert.equal(filter._id, 'lk1-training-seat-v1:' + JSON.stringify([ctx.tenantKey, client, exercise.id.toLowerCase()]));
        assert.deepEqual(options, { upsert: true, writeConcern: { w: 'majority', j: true } });
        const row = update.$setOnInsert;
        assert.equal(row.ownerOperationKey, ctx.operationKey);
        assert.equal(row.ownerBinding, ctx.levelManaged.binding);
        assert.equal(row.lk1, undefined);
        assert.equal(row.clientSubscriptionId, undefined);
        if (!seats.has(filter._id)) {
          seats.set(filter._id, { ...filter, ...row });
          Object.assign(ack, { upsertedId: filter._id, matchedCount: 0, upsertedCount: 1 });
        }
        ack.modifiedCount = 0;
        if (fault === 'lost-seat') ack.acknowledged = false;
      }
      if (step === 'lk1_daily_visit_claim') {
        guard = { ...m.payload[0], ...m.payload[1].$setOnInsert };
        assert.equal(guard.ownerOperationId, ctx.operationId);
        assert.equal(m.payload[2].writeConcern.w, 'majority');
      }
      if (step === 'lk1_payment_attempt_saved') {
        assert.equal(m.payload[0].levelManagedBinding, ctx.levelManaged.binding);
        assert.equal(m.payload[0]['lk1.transactionAttemptedAt'].$exists, false);
        if (fault === 'payment-drift') ctx.lk1TransactionPayload.products[0].discount = 0;
        if (fault === 'lost-claim') ack.acknowledged = false;
      }
      payload = ack;
    } else if (m.payload?.targetScope === 'DIRECTION') {
      gates++;
      out = run(verdict(h, m, fault !== 'late-deny' || gates === 1));
      continue;
    } else if (m.url?.includes('/subscriptions')) payload = { content: [own], totalElements: 1 };
    else if (m.url?.includes('/products/one-times')) payload = [
      { id: target.priceProductId, cost: 550000, productType: 'SERVICE', trialCost: 123000 }];
    else if (step === 'lk1_group_payment_products') payload = [{ id: target.priceProductId, cost: 550000, type: 'SERVICE' }];
    else if (m.url?.endsWith('/profile')) payload = { id: client, phone: '+1 (202) 555-0100' };
    else if (step === 'booking_create') {
      assert.equal(m.method, 'POST');
      assert.ok(m.url.endsWith('/bookings'));
      assert.equal(m.payload.paymentType, booking.paymentType);
      effects.push('booking');
      payload = booking;
    } else if (step === 'lk1_transaction_create') {
      assert.equal(m.method, 'POST');
      assert.equal(m.payload.products[0].discount, 275000);
      assert.deepEqual(m.payload.products[0].bookingIds, [booking.id]);
      effects.push('payment');
      payload = fault === 'lost-payment' ? {} : { id: tx.id };
    } else if (step === 'lk1_transaction_readback') payload = tx;
    else if (step === 'lk1_managed_training_replay_booking') {
      assert.ok(m.url.endsWith('/exercises/' + ctx.exerciseId + '/bookings?showCancelled=true&page=0&size=200'));
      payload = fault === 'duplicate' ? [booking, booking] : { content: [{ ...booking, exerciseId: undefined }],
        number: 0, last: fault !== 'partial', totalElements: 1 };
    }
    else if (step === 'lk1_managed_training_replay_transaction') payload = typeof fault === 'object' ? { ...tx, ...fault } : tx;
    else if (step === 'confirmation_bookings') payload = [booking];
    else if (m.url?.includes('/exercises/')) payload = lesson;
    else if (m.url?.includes('/bookings') && m.method === 'GET') payload = [];
    else assert.fail('Unexpected step ' + step);
    out = run({ ...m, _msgid: 'fixture-dispatch', statusCode: 200, responseUrl: m.url, payload });
  }
  assert.fail('Training route loop');
}

test('daily-limit conflict cannot turn a signed original into a fresh public retry', { skip }, async () => {
  for (const isSigned of [false, true]) {
    const { run, ctx, find } = await ingress(275000);
    const row = { _id: 'lk1-product:' + JSON.stringify([ctx.tenantKey, client, ctx.operationId]),
      levelManagedBinding: ctx.levelManaged.binding, operationId: ctx.operationId,
      tenantKey: ctx.tenantKey, actorClientId: client, clientSubscriptionId: sub,
      exerciseId: exercise.id, state: 'FAILED', failure: { rawCode: 'LK1_DAILY_VISIT_CHANGED' },
      lk1: { fingerprint: 'fixture' } };
    if (!isSigned) { delete ctx.levelManaged; delete find._levelManaged; }
    const result = run({ ...find, payload: [row] });
    assert.equal(result.findIndex(Boolean), 4);
    assert.equal(result[4].payload.details.code, 'TRAINING_ORIGINAL_REQUIRED');
    assert.equal(ctx.lk1DailyVisitRetry, undefined);
  }
});

test('distinct signed keys compete for one seat across subscriptions before booking or checkout', { skip }, async () => {
  for (const [first, second] of [[false, false], [false, true], [true, false]]) {
    const seats = new Map();
    const winner = await journey('', first, { seats, key: 'first' });
    const loser = { seats, key: 'second', subscription: crypto.randomUUID() };
    const blocked = await journey('', second, loser);
    assert.equal(loser.inserted, undefined);
    assert.equal(seats.size, 1);
    assert.notEqual(winner.result.operationId, blocked.result.operationId);
    assert.deepEqual(winner.effects, first ? ['booking'] : ['booking', 'payment']);
    assert.deepEqual(blocked.effects, []);
    assert.equal(blocked.result.status, 'UNKNOWN');
    assert.equal(blocked.code, 'TRAINING_SEAT_UNRESOLVED');
  }
  for (const fault of ['lost-seat', 'wrong-seat']) {
    const outcome = await journey(fault);
    assert.equal(outcome.result.status, 'UNKNOWN');
    assert.deepEqual(outcome.effects, []);
  }
});

test('HUB runs actual pricing, both direction checks, booking, intent, checkout and final readback', { skip }, async () => {
  for (const fault of ['', 'late-deny', 'payment-drift', 'lost-claim', 'lost-payment', 'duplicate', 'partial', { refund: true },
    { possibleDoublePayment: true }, { isPaid: true }, { refundAmountMinor: 1 }, { processingStatus: 'PROCESSING' },
    { receipts: [{}] }, { transaction: { id: 'foreign' } }, { transactionStatus: { transactionId: 'foreign' } },
    { transaction: { state: 'PAID' } }, { transactionStatus: { state: 'PAID' } },
    { cardPaymentStatus: { status: 'NEW', state: 'PAID' } }, { cardPaymentStatus: { status: 'NEW', amountMinor: 400000 } },
    { products: [{ id: target.priceProductId, type: 'SERVICE', count: 1, discount: 275000, paymentStatus: 'PAID' }] },
    { amountMinor: 1 }, { totalAmountMinor: 1 }, { cardPaymentInfo: { isPaid: true } }, 'foreign-link',
    { cardPaymentInfo: { status: 'NEW', paymentStatus: 'PAID' } }, { transactionStatus: { originalStatus: 'PAID' } }]) {
    const r = await journey(fault);
    assert.equal(r.gates, 2, JSON.stringify(r));
    assert.deepEqual(r.effects, fault === 'late-deny' ? [] : ['payment-drift', 'lost-claim'].includes(fault)
      ? ['booking'] : ['booking', 'payment'], JSON.stringify(r));
    assert.equal(r.result.status, fault ? 'UNKNOWN' : 'AWAITING_PAYMENT', JSON.stringify(r));
    if (fault) assert.equal(r.result.paymentUrl, undefined);
    else assert.equal(r.result.amountMinor, 275000);
  }
});
test('Academy fully covered first visit is booked without a transaction', { skip }, async () => {
  const r = await journey('', true);
  assert.deepEqual(r.effects, ['booking'], JSON.stringify(r));
  assert.equal(r.result.status, 'CONFIRMED', JSON.stringify(r));
  assert.equal(r.result.amountMinor, 0);
  for (const changes of [{ transactionId: 'unexpected' }, { toPay: 123 }, { chargeback: true },
    { refundAmountMinor: 1 }, { transaction: { id: 'foreign' } }]) {
    const bad = await journey(changes, true);
    assert.deepEqual(bad.effects, ['booking']);
    assert.equal(bad.result.status, 'UNKNOWN', JSON.stringify(changes));
  }
});

test('settled copay with a visit reaches the exact finalizer without a stale link or a second checkout', { skip }, async () => {
  const { h, run, ctx } = await ingress(275000, { visits: 1, recovery: true });
  const now = h.now;
  const tx = 'original-transaction';
  const booking = 'original-booking';
  const url = 'https://pay.vivacrm.ru/old-original';
  const quote = { rule: { productId: product, groupTrainingDiscountPercent: 50 }, target,
    decision: { eligible: true, subscriptionVisitCount: 1, eventDiscountPercent: 0,
      gameMinutes: { freeMinutes: 30, paidOverageMinutes: 30 },
      benefit: { kind: 'PARTIAL_PRICE_PERCENT_DISCOUNT', finalPriceMinor: 275000 } },
    transactionAttemptedAt: new h.Date(now - 5000).toISOString(), transactionId: tx,
    checkout: { transactionId: tx, paymentUrl: url, toPayMinor: 275000 },
    transactionIntent: { productId: target.priceProductId, bookingId: booking, actorClientId: client, studioId: target.stationId,
      productType: 'SERVICE', baseMinor: 550000, chargeMinor: 275000, discountMinor: 275000 } };
  quote.fingerprint = JSON.stringify({ tenantKey: 'iSkq6G', actorClientId: client, clientSubscriptionId: sub,
    action: 'BOOK_GROUP_TRAINING', rule: quote.rule, target });
  const row = { _id: 'lk1-product:' + JSON.stringify(['iSkq6G', client, ctx.operationId]),
    tenantKey: 'iSkq6G', actorClientId: client, clientSubscriptionId: sub, operationId: ctx.operationId,
    category: 'group_training', exerciseId: exercise.id, bookingId: booking, state: 'CONFIRMED', lk1: quote,
    levelManagedBinding: ctx.levelManaged.binding };
  const lookup = run({ _subscriptionBooking: ctx, payload: [row] });
  assert.equal(lookup[0]?.method, 'GET', JSON.stringify(lookup[4]?.payload));
  const read = run({ ...lookup[0], statusCode: 200, responseUrl: lookup[0].url, payload: [{ id: booking,
    clientId: client, exerciseId: exercise.id, clientSubscriptionId: sub, paymentType: 'SUBSCRIPTION',
    cancelled: false, status: 'ACTIVE', count: 1, transactionId: tx }] });
  assert.equal(read[0]?.method, 'GET', JSON.stringify(read[4]?.payload));
  const paid = { id: tx, clientId: client, bookingIds: [booking], status: 'PAID', toPay: 0, paidAmountMinor: 275000,
    currency: 'RUB', products: [{ id: target.priceProductId, type: 'SERVICE', count: 1, discount: 275000 }] };
  const finalize = node('lk_subscription_booking_finalize_20260804', h);
  for (const [changes, status] of [[{ isPaid: false }, 'UNKNOWN'], [{ partiallyPaid: true }, 'UNKNOWN'], [{ chargeback: true }, 'UNKNOWN'],
    [{ bookingIds: ['foreign'] }, 'UNKNOWN'], [{}, 'CONFIRMED']]) {
    const input = structuredClone(read[0]);
    const result = run({ ...input, responseUrl: input.url, statusCode: 200, payload: { ...paid, ...changes } });
    assert.ok(result[4]);
    const response = finalize(result[4])[1];
    assert.equal(response.payload.status, status);
    assert.ok(!JSON.stringify(response).includes(url));
    if (status === 'CONFIRMED') assert.equal(response.payload.paymentUrl, null);
  }
});

test('STOP blocks new managed claims and rejects a substituted forward parent', {
  skip: skip || !process.env.LEVEL_COMBINED_STOP_PARENT,
}, async () => {
  assert.throws(() => composeLevelLk1Routes(readFileSync(parent), 'stop'), /Unreviewed/);
  const bytes = readFileSync(process.env.LEVEL_COMBINED_STOP_PARENT);
  const { candidate } = composeLevelLk1Routes(bytes, 'stop');
  const id = 'lk_subscription_booking_router_20260804';
  const stopped = candidate.find(n => n.id === id);
  const { h, ctx, find } = await ingress(275000);
  const run = new Function('msg', 'env', 'nodeCrypto', 'global', 'Date', 'node', 'flow',
    'splitCreateTimingCrypto', 'tournamentOwnerUrl', stopped.func);
  const result = run({ ...find, payload: [] }, { get: k => h.env[k] }, crypto, { get: k => h.globals[k] },
    h.Date, { id, warn() {}, error() {}, status() {} }, { get() {} }, crypto, { URL });
  assert.equal(result.findIndex(Boolean), 4);
  assert.equal(result[4].payload.operationId, ctx.operationId);
  assert.equal(result[4].payload.details.code, 'TRAINING_ORIGINAL_REQUIRED');
});
