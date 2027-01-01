import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bindVisitCancellation147, readSource } from '../lk1_unpaid_cancel_service/build_bundle.mjs';
import { BUNDLE_FILES } from '../lk1_unpaid_cancel_service/verify_bundle.mjs';
import { bindOrbitViva147, orbitVivaPins } from '../lk1_unpaid_cancel_service/orbit_viva_147.mjs';
import { classifyLk1Transaction, classifyLk1Booking, eligibleLk1UnpaidOperation,
  reconcileLk1UnpaidBooking, releaseAlreadyCancelledLk1Allowance, createLk1VivaCancellationProvider,
  buildLk1UnpaidScanQuery, lk1OrbitVisitReturnVerified } from '../lib/lk1UnpaidBookingCancellation.mjs';
import { eligibleLk1UnpaidOperation as eligible147 }
  from '../lk1_unpaid_cancel_service/deployed_147/lk1UnpaidBookingCancellation.mjs';
import { createLk1VivaServiceToken } from '../lib/lk1VivaServiceToken.mjs';
import { createLk1LiveGatewayGuard, lk1VivaBinding } from '../lib/lk1LiveGatewayGuard.mjs';
import { acquireLk1UnpaidScanLock, openLk1UnpaidScanCursor, scanLk1UnpaidPage } from '../lib/lk1UnpaidScanCursor.mjs';

const instant = '2099-01-01T12:01:00.000Z';
const cohort = '2099-01-01T00:00:00.000Z';
const fixture = () => {
  const op = { tenantKey: 'fixture', actorClientId: 'actor', operationId: 'fixture-operation',
    action: 'BOOK_GROUP_TRAINING', category: 'group_training', clientSubscriptionId: 'subscription',
    exerciseId: 'exercise', bookingId: 'booking', upstreamBookingId: 'booking', state: 'CONFIRMED',
    createdAt: '2099-01-01T11:00:00.000Z', updatedAt: '2099-01-01T11:01:00.000Z',
    lk1: { fingerprint: 'fixture-fingerprint', transactionId: 'transaction',
      transactionAttemptedAt: '2099-01-01T11:01:00.000Z',
      target: { eventId: 'exercise', category: 'GROUP_TRAINING', stationId: 'station', startsAt: '2099-01-01T13:00:00.000Z' },
      decision: { subscriptionVisitCount: 0, benefit: { kind: 'PERCENT_DISCOUNT', finalPriceMinor: 275000 } },
      transactionIntent: { productId: 'service', bookingId: 'booking', actorClientId: 'actor',
        studioId: 'station', chargeMinor: 275000, discountMinor: 275000 },
      checkout: { transactionId: 'transaction', toPayMinor: 275000, paymentUrl: 'https://pay.example.test/fixture' } } };
  op._id = `lk1-product:${JSON.stringify([op.tenantKey, op.actorClientId, op.operationId])}`;
  const transaction = { id: 'transaction', status: 'UNPAID', toPay: 275000,
    createDate: '2099-01-01T11:30:00.000Z',
    paymentDueDate: '2099-01-01T11:58:00.000Z', cardPaymentInfo: { status: 'NEW' } };
  const booking = { id: 'booking', clientId: 'actor', exerciseId: 'exercise',
    paymentType: 'ON_PLACE', isCancelled: false };
  return { op, transaction, booking };
};

function fakeStore(initial) {
  const row = structuredClone(initial), calls = [];
  return { row, calls, async updateOne(query, update, options) {
    calls.push({ query, update, options });
    if (query._id !== row._id || query.state !== row.state || query.bookingId !== row.bookingId
      || query['lk1.checkout.transactionId'] !== row.lk1.checkout.transactionId
      || (Object.hasOwn(query, 'lk1.transactionId') && query['lk1.transactionId'] !== row.lk1.transactionId)
      || (Object.hasOwn(query, 'lk1.unpaidCancellation.bookingId')
        && query['lk1.unpaidCancellation.bookingId'] !== row.lk1.unpaidCancellation?.bookingId)
      || (Object.hasOwn(query, 'lk1.unpaidCancellation.transactionId')
        && query['lk1.unpaidCancellation.transactionId'] !== row.lk1.unpaidCancellation?.transactionId)
      || (Object.hasOwn(query, 'updatedAt') && query.updatedAt !== row.updatedAt)
      || (query['lk1.unpaidCancellation']?.$exists === false && row.lk1.unpaidCancellation)
      || (query['lk1.unpaidCancellation.phase'] && query['lk1.unpaidCancellation.phase'] !== row.lk1.unpaidCancellation?.phase)
      || (query['lk1.unpaidCancellation.attemptedAt'] && query['lk1.unpaidCancellation.attemptedAt'] !== row.lk1.unpaidCancellation?.attemptedAt)) {
      return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
    }
    for (const [path, value] of Object.entries(update.$set)) {
      const keys = path.split('.'); let target = row;
      for (const key of keys.slice(0, -1)) target = target[key] ||= {};
      target[keys.at(-1)] = structuredClone(value);
    }
    return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
  } };
}

function fakeProvider(seed) {
  const state = structuredClone(seed), calls = [];
  return { state, calls,
    async readTransaction() { calls.push('transaction'); return structuredClone(state.transaction); },
    async readBooking() { calls.push('booking'); return structuredClone(state.booking); },
    async readCancelOptions() { calls.push('options'); return { bookingId: 'booking',
      cancellationOptions: { cancellationOnly: { available: state.cancelAvailable !== false } } }; },
    async cancelBooking() { calls.push('cancel'); if (state.cancelSucceeds !== false) state.booking.isCancelled = true;
      return { status: state.cancelSucceeds === false ? 503 : 200 }; },
  };
}

const run = (op, store, provider, mode = 'ENFORCE_NEW') => reconcileLk1UnpaidBooking({
  op, operations: store, provider, cohortFrom: cohort, mode, now: () => instant });

test('Viva offsetless cancellationDate corroborates only explicit canceled state', async () => {
  const { op, booking } = fixture();
  const localDate = '2099-01-01T11:59:59.123456';
  assert.equal(classifyLk1Booking(op, { ...booking, isCancelled: true,
    cancellationDate: localDate }).reason, 'CANCELLED');
  for (const change of [
    { isCancelled: false }, { isCancelled: undefined }, { cancelled: false },
    { status: 'ACTIVE' }, { cancellationDate: '2099-02-30T11:59:59' },
    { cancellationDate: '2099-01-01T24:00:00' },
    { cancellationDate: '2099-01-01T11:59' },
    { cancellationDate: '2099-01-01T11:59:59.1234567890' },
    { cancellationDate: null, cancelledAt: localDate },
    { cancellationDate: null, canceledAt: localDate },
    { paid: true }, { paymentStatus: 'PAID' },
  ]) assert.notEqual(classifyLk1Booking(op, { ...booking, isCancelled: true,
    cancellationDate: localDate, ...change }).reason, 'CANCELLED');
  const seed = fixture(), store = fakeStore(seed.op), provider = fakeProvider(seed);
  const cancel = provider.cancelBooking;
  provider.cancelBooking = async () => { const result = await cancel();
    provider.state.booking.cancellationDate = localDate; return result; };
  assert.deepEqual(await run(seed.op, store, provider), { state: 'CANCELLED' });
  assert.equal(provider.calls.filter(call => call === 'cancel').length, 1);
  assert.equal(store.row.state, 'RELEASED');
  assert.equal(classifyLk1Transaction(op, { ...seed.transaction,
    paymentDueDate: localDate }, instant).reason, 'DEADLINE_INVALID');
});

test('only a post-cutoff LK1 money event with no visit debit is eligible', () => {
  const { op } = fixture();
  assert.equal(eligibleLk1UnpaidOperation(op, cohort, instant).reason, 'ELIGIBLE');
  const withoutAction = structuredClone(op);
  delete withoutAction.action;
  assert.equal(eligibleLk1UnpaidOperation(withoutAction, cohort, instant).reason, 'ELIGIBLE');
  for (const mutate of [
    row => { row.action = 'BOOK_TOURNAMENT'; },
    row => { row.managedAction = 'BOOK_TOURNAMENT'; },
    row => { row.createdAt = '2098-12-31T23:59:59.999Z'; },
    row => { row.lk1.decision.subscriptionVisitCount = 1; },
    row => { delete row.lk1.checkout; },
    row => { row.lk1.transactionIntent.bookingId = 'other'; },
    row => { row.category = 'open_game'; },
    row => { row.lk1.target.startsAt = '2099-01-01T12:00:00.000Z'; },
  ]) {
    const changed = structuredClone(op); mutate(changed);
    assert.notEqual(eligibleLk1UnpaidOperation(changed, cohort, instant).reason, 'ELIGIBLE');
  }
});

function orbitVisitFixture() {
  const seed = fixture(), { op, transaction, booking } = seed;
  op.serviceDate = '2099-01-01';
  op.lk1.rule = { productId: '0812fb95-970a-43ad-8475-eb3c1f48f5dd' };
  op.lk1.target.durationMinutes = 90;
  op.lk1.target.basePriceMinor = 600000;
  op.lk1.transactionIntent.chargeMinor = op.lk1.checkout.toPayMinor = transaction.toPay = 100000;
  op.lk1.transactionIntent.discountMinor = 500000;
  op.lk1.decision = { eligible: true, eventDiscountPercent: 50, subscriptionVisitCount: 1,
    gameMinutes: { localDate: op.serviceDate, freeMinutes: 60, paidOverageMinutes: 30, discountPercent: 50 },
    benefit: { kind: 'PARTIAL_PRICE_PERCENT_DISCOUNT', basePriceMinor: 600000, finalPriceMinor: 100000, currency: 'RUB' } };
  transaction.clientId = op.actorClientId;
  transaction.products = [{ id: 'service', paymentBookingIds: [op.bookingId], discount: 500000 }];
  transaction.cardPaymentInfo = { status: 'REJECTED', declineOutcome: 'EXPIRED' };
  booking.paymentType = 'SUBSCRIPTION';
  booking.clientSubscriptionId = op.clientSubscriptionId;
  const store = fakeStore(op), update = store.updateOne;
  const locks = new Map(), changed = { balance: false, withoutReturn: false, loseProviderAck: false, otherInFlight: false };
  store.findOne = async query => {
    if (query.operationId?.$type) return changed.otherInFlight && { _id: 'second-operation' };
    const row = locks.get(query._id) || (query._id === op._id ? store.row : null);
    if (!row || (query.phase && query.phase !== row.phase)
      || (query.ownerJobKey && query.ownerJobKey !== row.ownerJobKey)
      || (query.orbitIntentId && query.orbitIntentId !== row.orbitIntentId)
      || (query['lk1.unpaidCancellation.id'] && query['lk1.unpaidCancellation.id'] !== row.lk1?.unpaidCancellation?.id)) return null;
    return structuredClone(row);
  };
  store.deleteOne = async query => {
    const lock = locks.get(query._id);
    if (lock?.ownerJobKey === query.ownerJobKey && lock.orbitIntentId === query.orbitIntentId) locks.delete(query._id);
  };
  store.updateOne = async (query, patch, options) => {
    if (query._id.startsWith('lk1-free-cancel-lock:')) {
      const row = locks.get(query._id);
      if (row && (!query.ownerJobKey || row.ownerJobKey !== query.ownerJobKey)) {
        return { acknowledged: true, matchedCount: 1, modifiedCount: 0 };
      }
      locks.set(query._id, { ...row, ...(patch.$set || patch.$setOnInsert) });
      return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
    }
    if (query['lk1.unpaidCancellation.id'] && query['lk1.unpaidCancellation.id'] !== store.row.lk1.unpaidCancellation?.id) {
      return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
    }
    const dispatch = query['lk1.unpaidCancellation.dispatchAt'];
    const current = store.row.lk1.unpaidCancellation?.dispatchAt;
    if (dispatch && (dispatch.$exists === false ? current !== undefined : dispatch !== current)) {
      return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
    }
    const result = await update(query, patch, options);
    if (result.modifiedCount === 1 && patch.$addToSet) store.row.releasedBookingIds = [patch.$addToSet.releasedBookingIds];
    if (result.modifiedCount === 1 && patch.$unset) {
      delete store.row.phase;
      delete store.row.lk1.unpaidCancellation;
    }
    return result;
  };
  const provider = fakeProvider(seed);
  provider.readCancelOptions = async () => ({ bookingId: op.bookingId,
    cancellationOptions: { subscription: { available: true } } });
  provider.returnSubscriptionVisit = async (_op, shouldStop) => {
    assert.equal(store.row.phase, 'ORBIT_VISIT_RETURN_ACTIVE');
    assert.ok(store.row.lk1.unpaidCancellation.dispatchAt);
    assert.ok([...locks.values()].some(lock => lock.ownerJobKey === op._id));
    if (shouldStop()) return { stopped: true };
    provider.calls.push('SERVICE');
    provider.state.booking.isCancelled = true;
    if (changed.loseProviderAck) throw Error('provider connection closed');
  };
  provider.readSubscriptions = async () => {
    const returned = provider.state.booking.isCancelled && !changed.withoutReturn;
    const rows = returned ? [] : [{ id: op.bookingId, exerciseId: op.exerciseId }];
    if (returned && changed.balance) rows.push({ id: 'other-booking', exerciseId: 'other-exercise' });
    return { last: true, totalElements: 1, content: [{ subscriptionId: op.clientSubscriptionId,
      product: { id: op.lk1.rule.productId }, visitsTotal: 30, visitsLeft: 30 - rows.length, bookings: rows }] };
  };
  return { op, store, provider, locks, changed };
}

test('Orbit releases operation and next visit only after the expired surcharge and one verified SERVICE return', async () => {
  for (const loseProviderAck of [false, true]) {
    const { op, store, provider, changed } = orbitVisitFixture();
    changed.loseProviderAck = loseProviderAck;
    assert.equal((await run(op, store, provider, 'SHADOW')).state, 'ELIGIBLE');
    assert.equal(store.calls.length, 0);
    assert.equal((await run(op, store, provider)).state, 'CANCELLED');
    assert.equal(lk1OrbitVisitReturnVerified(store.row), true);
    assert.equal(lk1OrbitVisitReturnVerified({ ...store.row, clientSubscriptionId: 'different' }), false);
    assert.equal((await run(store.row, store, provider)).state, 'SKIPPED');
    assert.equal(provider.calls.filter(call => call === 'SERVICE').length, 1);
    assert.equal(provider.calls.includes('cancel'), false);
  }
});

test('a different payment or family carrier must prevent SERVICE even after the initial read', async () => {
  for (const fields of [{ amountDue: { state: 'PAID' } }, { amountDue: { paidKopecks: 1 } },
    { amountDue: { transactionIds: ['other'] } }, { transactionId: 'other' }, { paymentStatus: 'PAID' },
    { transactionStatus: 'PENDING' }, { pendingPayments: [{}] }, { isFamilyBooking: true }]) {
    for (const after of [0, 1]) {
      const { op, provider, store } = orbitVisitFixture();
      const original = provider.readBooking;
      let reads = 0;
      provider.readBooking = async row => ({ ...await original(row), ...(reads++ >= after ? fields : {}) });
      await run(op, store, provider);
      assert.ok(reads > after);
      assert.equal(provider.calls.includes('SERVICE'), false);
      assert.equal(provider.calls.includes('cancel'), false);
      assert.equal(lk1OrbitVisitReturnVerified(store.row), false);
    }
  }
});

test('Orbit refuses paid, still-active or unbound checkout and respects another visit return', async () => {
  for (const change of [
    f => { f.provider.state.transaction.status = 'PAID'; },
    f => { f.provider.state.transaction.paidByOtherSaleBookingIds = [f.op.bookingId]; },
    f => { f.provider.state.transaction.paidByOtherSaleBookingIds = 'unknown'; },
    f => { f.provider.state.transaction.cardPaymentInfo.status = 'NEW'; },
    f => { f.provider.state.transaction.cardPaymentStatus = { status: 'NEW' }; },
    f => { f.provider.state.transaction.cardPayments = [{ status: 'NEW' }]; },
    f => { f.provider.state.transaction.processingStatus = 'PROCESSING'; },
    f => { f.provider.state.transaction.products[0].paymentBookingIds = ['another']; },
    f => { f.provider.state.booking.paid = true; },
    f => { f.provider.readCancelOptions = async () => ({ bookingId: f.op.bookingId,
      cancellationOptions: { subscription: { available: true }, money: { available: true } } }); },
    f => { f.changed.otherInFlight = true; },
    f => { f.locks.set('lk1-free-cancel-lock:["fixture","subscription"]', {
      _id: 'lk1-free-cancel-lock:["fixture","subscription"]', kind: 'LK1_FREE_CANCEL_LOCK_V1',
      tenantKey: 'fixture', ownerJobKey: 'some-other-job',
    }); },
  ]) {
    const f = orbitVisitFixture(); change(f);
    assert.notEqual((await run(f.op, f.store, f.provider)).state, 'CANCELLED');
    assert.equal(f.provider.calls.includes('SERVICE'), false);
    assert.equal(lk1OrbitVisitReturnVerified(f.store.row), false);
  }
});

test('opt-in 147 profile preserves ordinary scan and restores only a verified mixed Orbit debit', async t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-worker-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const payload = new Map(BUNDLE_FILES.map(file => [file, readSource(file, true)]));
  const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
  const hashes = Object.fromEntries([...payload].map(([file, bytes]) => [file, digest(bytes)]));
  assert.throws(() => bindOrbitViva147(payload, hashes), /ORBIT_VISIT_CANCEL_PROFILE_DRIFT/);
  const protocol = readSource('lib/lk1FreeCancellation.mjs', false);
  bindVisitCancellation147(payload, hashes, protocol);
  bindOrbitViva147(payload, hashes);
  assert.deepEqual(payload.get('lib/lk1FreeCancellation.mjs'), protocol);
  fs.mkdirSync(path.join(folder, 'lib'));
  for (const [file, bytes] of payload) {
    assert.equal(digest(bytes), hashes[file]);
    fs.writeFileSync(path.join(folder, file), bytes);
  }
  const load = file => import(pathToFileURL(path.join(folder, 'lib', file + '.mjs')).href);
  const { orbitVisitWorker, classifyLk1Booking: classify } = await load('lk1UnpaidBookingCancellation');
  const { futureScanQuery } = await load('lk1UnpaidScanCursor');
  const guard = await load('lk1LiveGatewayGuard');
  assert.equal(guard.LK1_UNPAID_FLOW_SHA256, orbitVivaPins.flow);
  assert.equal(guard.LK1_UNPAID_GATEWAY_SHA256, orbitVivaPins.gateway);
  const query = futureScanQuery({ tenantKey: 'fixture', cohortFrom: cohort, phase: 'UNCLAIMED' });
  assert.ok(query.$expr);
  assert.deepEqual(query.$and[0].$or[0], { 'lk1.decision.subscriptionVisitCount': 0 });
  assert.equal(query.$and[0].$or[1]['lk1.target.orbitVisitOffered'], true);
  const ordinary = fixture();
  assert.equal(classify(ordinary.op, { ...ordinary.booking, isFamilyBooking: true }).reason, 'BOOKING_PAYMENT_STATE_UNSAFE');
  for (const loseProviderAck of [false, true]) {
    const { op, provider, store, changed } = orbitVisitFixture();
    changed.loseProviderAck = loseProviderAck;
    const runProfile = (mode = 'ENFORCE_NEW') => orbitVisitWorker.reconcile({ op, provider,
      operations: store, cohortFrom: cohort, mode, now: () => instant });
    assert.equal((await runProfile()).state, 'SKIPPED');
    op.lk1.target.orbitVisitOffered = true;
    store.row.lk1.target.orbitVisitOffered = true;
    assert.equal((await runProfile('SHADOW')).state, 'ELIGIBLE');
    assert.equal(store.calls.length, 0);
    assert.equal((await runProfile()).state, 'CANCELLED');
    assert.ok(lk1OrbitVisitReturnVerified(store.row));
    assert.deepEqual(provider.calls.filter(call => ['SERVICE', 'cancel'].includes(call)), ['SERVICE']);
  }
});

test('deployed 147 profile excludes Orbit visit debits from unpaid cancellation', () => {
  assert.equal(eligible147(fixture().op, cohort, instant).reason, 'ELIGIBLE');
  const { op } = orbitVisitFixture();
  assert.equal(eligibleLk1UnpaidOperation(op, cohort, instant).reason, 'ELIGIBLE');
  assert.notEqual(eligible147(op, cohort, instant).reason, 'ELIGIBLE');
});

test('Orbit without a visit debit still requires a provider-confirmed closed card', async () => {
  const seed = fixture(), { op, transaction } = seed;
  op.lk1.rule = { productId: '0812fb95-970a-43ad-8475-eb3c1f48f5dd' };
  transaction.clientId = op.actorClientId;
  transaction.products = [{ id: 'service', paymentBookingIds: [op.bookingId], discount: 275000 }];
  const store = fakeStore(op), provider = fakeProvider(seed);
  assert.deepEqual(await run(op, store, provider), { state: 'SKIPPED', reason: 'ORBIT_SURCHARGE_CLOSURE_UNVERIFIED' });
  assert.equal(provider.calls.includes('cancel'), false);
  provider.state.transaction.cardPaymentInfo = { status: 'REJECTED', declineOutcome: 'EXPIRED' };
  assert.deepEqual(await run(op, store, provider), { state: 'CANCELLED' });
  assert.equal(provider.calls.filter(call => call === 'cancel').length, 1);
});

test('Orbit reserves the visit while the provider return is missing or changed and never repeats SERVICE', async () => {
  for (const key of ['balance', 'withoutReturn']) {
    const f = orbitVisitFixture(); f.changed[key] = true;
    assert.equal((await run(f.op, f.store, f.provider)).reason, 'ORBIT_VISIT_RETURN_UNVERIFIED');
    assert.equal(f.store.row.state, 'CONFIRMED');
    assert.equal((await run(structuredClone(f.store.row), f.store, f.provider)).reason, 'ORBIT_VISIT_RETURN_UNVERIFIED');
    assert.equal(f.provider.calls.filter(call => call === 'SERVICE').length, 1);
    f.changed[key] = false;
    assert.equal((await run(structuredClone(f.store.row), f.store, f.provider)).state, 'CANCELLED');
    assert.equal(lk1OrbitVisitReturnVerified(f.store.row), true);
    assert.equal(f.provider.calls.filter(call => call === 'SERVICE').length, 1);
  }
});

test('Orbit waits on an ambiguous FAILED sibling both before intent and immediately before SERVICE', async () => {
  for (const ambiguousAt of [1, 2]) {
    const { op, store, provider } = orbitVisitFixture();
    const read = store.findOne;
    let reads = 0;
    store.findOne = async query => {
      if (!query.operationId?.$type) return read(query);
      assert.equal(query.clientSubscriptionId, op.clientSubscriptionId);
      assert.deepEqual(query._id, { $ne: op._id });
      const guard = query.$or.find(row => row.state === 'FAILED');
      assert.deepEqual(guard.upstreamAttemptedAt, { $exists: true });
      const [field, { $range: [from, to] }] = guard.$expr.$not[0].$in;
      assert.equal(field, '$failure.statusCode');
      const blocks = code => !Number.isInteger(code) || code < from || code >= to;
      assert.deepEqual([undefined, null, 200, 399, 400, 409, 499, 500, 503, '409', [409]].map(blocks),
        [true, true, true, true, false, false, false, true, true, true, true]);
      if (++reads !== ambiguousAt) return null;
      return { _id: 'uncertain', state: 'FAILED', upstreamAttemptedAt: cohort, failure: { statusCode: 503 } };
    };
    const result = await run(op, store, provider);
    assert.equal(reads, ambiguousAt);
    assert.notEqual(result.state, 'CANCELLED');
    assert.equal(provider.calls.includes('SERVICE'), false);
    assert.equal(store.row.lk1.unpaidCancellation?.dispatchAt, undefined);
  }
});

// Run the actual selector in the CI job's disposable Mongo, without a collection or writes.
const isolatedMongo = process.env.LK_STOREFRONT_CLOSURE_TEST_MONGO_URI;
test('Orbit mixed refund distinguishes uncertain provider outcomes in Mongo', {
  skip: isolatedMongo !== 'mongodb://127.0.0.1:27017',
}, async () => {
  const { MongoClient } = await import('mongodb');
  const client = new MongoClient(isolatedMongo, { serverSelectionTimeoutMS: 5000 });
  const { op, store, provider } = orbitVisitFixture();
  const read = store.findOne;
  const rows = [undefined, null, 200, 399, 400, 409, 499, 500, 503, '409', [409]].map((code, index) => ({
    _id: 'failed-' + index, tenantKey: op.tenantKey, clientSubscriptionId: op.clientSubscriptionId,
    operationId: 'attempt-' + index, state: 'FAILED', upstreamAttemptedAt: cohort,
    ...(code === undefined ? {} : { failure: { statusCode: code } }),
  }));
  let matched;
  store.findOne = async query => {
    if (!query.operationId?.$type) return read(query);
    matched = await client.db('orbit_test').aggregate([{ $documents: rows }, { $match: query }]).toArray();
    return matched[0];
  };
  try {
    assert.equal((await run(op, store, provider)).reason, 'ORBIT_VISIT_OTHER_OPERATION_PENDING');
    assert.deepEqual(matched.map(row => row._id).sort(), [0, 1, 2, 3, 7, 8, 9, 10].map(i => 'failed-' + i).sort());
    assert.equal(provider.calls.includes('SERVICE'), false);
  } finally { await client.close(); }
});

test('Orbit first waits for another pending write, then sends one SERVICE despite concurrent retries', async () => {
  const f = orbitVisitFixture();
  f.changed.otherInFlight = true;
  assert.equal((await run(f.op, f.store, f.provider)).reason, 'ORBIT_VISIT_OTHER_OPERATION_PENDING');
  assert.equal(f.store.row.lk1.unpaidCancellation, undefined);
  f.changed.otherInFlight = false;
  const retry = structuredClone(f.store.row);
  await Promise.all([run(retry, f.store, f.provider), run(retry, f.store, f.provider)]);
  assert.equal(f.provider.calls.filter(call => call === 'SERVICE').length, 1);
  assert.equal(lk1OrbitVisitReturnVerified(f.store.row), true);
});

test('a delayed Orbit yield cannot delete the next attempt lock at the same timestamp', async () => {
  const f = orbitVisitFixture();
  const oldId = '00000000-0000-4000-8000-000000000001';
  const nextId = '00000000-0000-4000-8000-000000000002';
  const lockKey = 'lk1-free-cancel-lock:["fixture","subscription"]';
  const lock = { _id: lockKey, kind: 'LK1_FREE_CANCEL_LOCK_V1', tenantKey: 'fixture', ownerJobKey: f.op._id };
  const old = { id: oldId, phase: 'INTENT', attemptedAt: instant,
    transactionId: f.op.lk1.checkout.transactionId, bookingId: f.op.bookingId };
  f.store.row.phase = 'ORBIT_VISIT_RETURN_YIELDING';
  f.store.row.lk1.unpaidCancellation = old;
  f.locks.set(lockKey, { ...lock, orbitIntentId: oldId });
  const oldRow = structuredClone(f.store.row), deleteOne = f.store.deleteOne;
  let entered, resume;
  const waiting = new Promise(resolve => { entered = resolve; });
  const suspended = new Promise(resolve => { resume = resolve; });
  f.store.deleteOne = async query => { entered(); await suspended; return deleteOne(query); };
  const late = run(oldRow, f.store, f.provider);
  await waiting;
  f.store.row.phase = 'ORBIT_VISIT_RETURN_ACTIVE';
  f.store.row.lk1.unpaidCancellation = { ...old, id: nextId };
  f.locks.set(lockKey, { ...lock, orbitIntentId: nextId });
  resume();
  assert.equal((await late).state, 'RETRY_STORE');
  assert.equal(f.locks.get(lockKey).orbitIntentId, nextId);
  assert.equal(f.store.row.lk1.unpaidCancellation.id, nextId);
  assert.equal(f.provider.calls.includes('SERVICE'), false);
});

test('a late Orbit lock acquisition removes its own orphan when the durable attempt has yielded', async () => {
  const f = orbitVisitFixture(), updateOne = f.store.updateOne;
  f.store.updateOne = async (query, patch, options) => {
    if (patch.$setOnInsert?.orbitIntentId) {
      delete f.store.row.phase;
      delete f.store.row.lk1.unpaidCancellation;
    }
    return updateOne(query, patch, options);
  };
  assert.equal((await run(f.op, f.store, f.provider)).reason, 'ORBIT_SUBSCRIPTION_RETURN_BUSY');
  assert.equal(f.locks.size, 0);
  assert.equal(f.provider.calls.includes('SERVICE'), false);
});

test('scan cutoff is normalized to UTC before the Mongo string comparison', () => {
  const query = buildLk1UnpaidScanQuery({ tenantKey: 'fixture', cohortFrom: '2099-01-01T15:00:00+03:00' });
  assert.equal(query.createdAt.$gte, '2099-01-01T12:00:00.000Z');
  assert.throws(() => buildLk1UnpaidScanQuery({ tenantKey: 'fixture', cohortFrom: '2099-02-30T12:00:00Z' }),
    /COHORT_OR_TENANT_INVALID/);
  assert.equal(buildLk1UnpaidScanQuery({ tenantKey: 'fixture', cohortFrom: cohort,
    phase: 'INTENT' })['lk1.unpaidCancellation.phase'], 'INTENT');
  assert.deepEqual(buildLk1UnpaidScanQuery({ tenantKey: 'fixture', cohortFrom: cohort,
    phase: 'UNCLAIMED' })['lk1.unpaidCancellation'], { $exists: false });
});

test('scan cursors persist across restarts and reject cohort changes', async t => {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lk1-unpaid-cursor-')));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const file = path.join(folder, 'cursor.json');
  const config = { file, tenantKey: 'fixture', cohortFrom: cohort };
  const first = await openLk1UnpaidScanCursor(config);
  assert.equal(first.afterId('UNCLAIMED'), null);
  await first.advance('UNCLAIMED', 'lk1-product:later-page');
  await first.advance('INTENT', 'lk1-product:pending-intent');
  const restarted = await openLk1UnpaidScanCursor(config);
  assert.equal(restarted.afterId('UNCLAIMED'), 'lk1-product:later-page');
  assert.equal(restarted.afterId('INTENT'), 'lk1-product:pending-intent');
  // An installed schema-1 cursor gains the free-cancellation phase without resetting older scans.
  assert.equal(restarted.afterId('FREE'), null);
  await restarted.advance('FREE', 'lk1-free-cancel-job:fixture');
  const withFree = await openLk1UnpaidScanCursor(config);
  assert.equal(withFree.afterId('FREE'), 'lk1-free-cancel-job:fixture');
  assert.equal(withFree.afterId('INTENT'), 'lk1-product:pending-intent');
  assert.equal(withFree.afterId('UNCLAIMED'), 'lk1-product:later-page');
  await assert.rejects(withFree.advance('FREE', 'lk1-product:wrong-contour'), /SCAN_CURSOR_ADVANCE_INVALID/);
  await assert.rejects(openLk1UnpaidScanCursor({ ...config,
    cohortFrom: '2099-01-02T00:00:00.000Z' }), /SCAN_CURSOR_COHORT_DRIFT/);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  fs.chmodSync(file, 0o644);
  await assert.rejects(openLk1UnpaidScanCursor(config), /SCAN_CURSOR_FILE_UNSAFE/);
});

test('scanner restart in the middle of a page resumes without skipping a row', async t => {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lk1-unpaid-page-')));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const config = { file: path.join(folder, 'cursor.json'), tenantKey: 'fixture', cohortFrom: cohort };
  const rows = ['a', 'b', 'c'].map(id => ({ _id: `lk1-product:${id}` }));
  const visited = [];
  let stopped = false;
  const loadRows = (afterId, limit) => rows.filter(row => !afterId || row._id > afterId).slice(0, limit);
  const first = await openLk1UnpaidScanCursor(config);
  await scanLk1UnpaidPage({ phase: 'UNCLAIMED', limit: 3, cursor: first, loadRows,
    shouldStop: () => stopped, visit: async row => { visited.push(row._id);
      if (row._id === 'lk1-product:b') stopped = true; } });
  assert.equal(first.afterId('UNCLAIMED'), 'lk1-product:a');
  stopped = false;
  const restarted = await openLk1UnpaidScanCursor(config);
  await scanLk1UnpaidPage({ phase: 'UNCLAIMED', limit: 3, cursor: restarted, loadRows,
    shouldStop: () => stopped, visit: async row => { visited.push(row._id); } });
  assert.deepEqual(visited, ['lk1-product:a', 'lk1-product:b', 'lk1-product:b', 'lk1-product:c']);
  assert.equal(restarted.afterId('UNCLAIMED'), null);
});

test('one Linux scanner owns the directory across checkpoint rename, restart and forced exit',
  { skip: process.platform !== 'linux', timeout: 15_000 }, async t => {
    const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lk1-unpaid-lock-')));
    const config = { file: path.join(folder, 'cursor.json'), tenantKey: 'fixture', cohortFrom: cohort };
    const moduleUrl = new URL('../lib/lk1UnpaidScanCursor.mjs', import.meta.url).href;
    const runner = fileURLToPath(new URL('../run_lk1_unpaid_booking_cancellation.mjs', import.meta.url));
    const incumbent = spawn(process.execPath, ['--input-type=module', '-e', `
      import { acquireLk1UnpaidScanLock, openLk1UnpaidScanCursor } from ${JSON.stringify(moduleUrl)};
      const config = JSON.parse(process.argv[1]);
      const lock = await acquireLk1UnpaidScanLock(config.file);
      const cursor = await openLk1UnpaidScanCursor(config);
      await cursor.advance('INTENT', 'lk1-product:intent');
      await cursor.advance('FREE', 'lk1-free-cancel-job:fixture');
      await cursor.advance('UNCLAIMED', 'lk1-product:a');
      console.log(lock.inode);
      process.stdin.resume();
      await new Promise(resolve => process.stdin.on('end', resolve));
      await lock.close();
    `, JSON.stringify(config)], { stdio: ['pipe', 'pipe', 'inherit'] });
    const done = once(incumbent, 'exit');
    t.after(async () => { incumbent.kill('SIGKILL'); await done; fs.rmSync(folder, { recursive: true, force: true }); });
    const [inode] = await once(incumbent.stdout, 'data');
    const saved = fs.readFileSync(config.file);
    await assert.rejects(acquireLk1UnpaidScanLock(config.file), /SCAN_LOCK_HELD/);
    await assert.rejects(acquireLk1UnpaidScanLock(path.join(folder, 'another-cursor')), /SCAN_LOCK_HELD/);
    const rejected = spawnSync(process.execPath, [runner, '--run', '--once'], { encoding: 'utf8', timeout: 3000,
      env: { LK1_UNPAID_CANCEL_MODE: 'SHADOW', LK1_UNPAID_CANCEL_TENANT: config.tenantKey,
        LK1_UNPAID_CANCEL_COHORT_FROM: config.cohortFrom, LK1_UNPAID_CANCEL_CURSOR_FILE: config.file,
        LK1_UNPAID_CANCEL_MONGO_URI: 'mongodb://127.0.0.1:1', LK1_UNPAID_CANCEL_TOKEN_FILE: '/fixture' } });
    assert.equal(rejected.status, 78, rejected.stderr);
    assert.deepEqual(JSON.parse(rejected.stdout), { state: 'STOPPED', reason: 'SCAN_LOCK_HELD' });
    assert.deepEqual(fs.readFileSync(config.file), saved);
    incumbent.kill('SIGKILL');
    assert.deepEqual(await done, [null, 'SIGKILL']);

    const successor = await acquireLk1UnpaidScanLock(config.file, folder);
    assert.equal(successor.inode, String(inode).trim());
    const resumed = await openLk1UnpaidScanCursor(config);
    assert.equal(resumed.afterId('INTENT'), 'lk1-product:intent');
    assert.equal(resumed.afterId('FREE'), 'lk1-free-cancel-job:fixture');
    assert.equal(resumed.afterId('UNCLAIMED'), 'lk1-product:a');
    await resumed.advance('UNCLAIMED', 'lk1-product:b');
    await successor.close();
    const rollback = await acquireLk1UnpaidScanLock(config.file, folder);
    assert.equal((await openLk1UnpaidScanCursor(config)).afterId('UNCLAIMED'), 'lk1-product:b');
    await rollback.close();
    await assert.rejects(acquireLk1UnpaidScanLock(config.file, path.dirname(folder)), /SCAN_LOCK_CONFIG_INVALID/);
    const lockFile = path.join(folder, 'scan-worker.lock');
    fs.chmodSync(lockFile, 0o666);
    await assert.rejects(acquireLk1UnpaidScanLock(config.file), /SCAN_LOCK_FILE_UNSAFE/);
  });

test('transaction requires exact UNPAID, due date, amount and supplied aliases', () => {
  const { op, transaction } = fixture();
  assert.equal(classifyLk1Transaction(op, transaction, instant).reason, 'DUE');
  assert.equal(classifyLk1Transaction(op, {
    ...transaction, paymentDueDate: '2099-01-01T14:58:00.274625208+03:00',
  }, instant).reason, 'DUE');
  for (const change of [{ status: 'PAID' }, { status: 'WAITING' }, { status: 'PARTIALLY_PAID' },
    { paymentDueDate: undefined }, { createDate: undefined },
    { createdAt: '2099-01-01T11:29:00.000Z' },
    { paymentDueDate: '2099-01-01T12:00:30.000Z' },
    { paymentDueDate: '2099-02-30T11:58:00.000Z' },
    { clientId: 'other' }, { bookingIds: ['other'] }, { exerciseId: 'other' },
    { toPay: 1 }, { id: 'other' },
    { paymentDate: '2099-01-01T12:00:00.000Z' }, { currency: 'USD' },
    { cardPaymentInfo: { status: 'PAID' } }, { cardPaymentStatus: { status: 'PARTIALLY_PAID' } },
    { paidAmountMinor: 100 }, { cardPaymentInfo: { status: 'NEW', paidAmountMinor: 100 } }]) {
    assert.notEqual(classifyLk1Transaction(op, { ...transaction, ...change }, instant).reason, 'DUE');
  }
});

test('UNPAID is not due while its 25-minute payment link may still work', () => {
  const { op, transaction } = fixture();
  const shortProviderDue = { ...transaction, createDate: '2099-01-01T11:40:00.000Z' };
  assert.equal(classifyLk1Transaction(op, shortProviderDue, instant).reason, 'NOT_DUE');
  assert.equal(classifyLk1Transaction(op, shortProviderDue, '2099-01-01T12:05:59.999Z').reason, 'NOT_DUE');
  assert.equal(classifyLk1Transaction(op, shortProviderDue, '2099-01-01T12:06:00.000Z').reason, 'DUE');
  assert.equal(classifyLk1Transaction(op, { ...shortProviderDue,
    createDate: '2099-01-01T11:58:01.000Z' }, instant).reason, 'DEADLINE_INVALID');
  assert.equal(classifyLk1Transaction(op, { ...transaction,
    paymentDueDate: '2099-01-01T12:00:30.000Z' }, instant).reason, 'NOT_DUE');
  assert.equal(classifyLk1Transaction(op, { ...transaction,
    paymentDueDate: '2099-01-01T12:00:30.000Z' }, '2099-01-01T12:01:30.000Z').reason, 'DUE');
  const nanoZone = { ...transaction, createDate: '2099-01-01T14:30:00.123456789+03:00',
    paymentDueDate: '2099-01-01T14:55:00.000000000+03:00' };
  assert.equal(classifyLk1Transaction(op, nanoZone, '2099-01-01T11:56:00.122Z').reason, 'NOT_DUE');
  assert.equal(classifyLk1Transaction(op, nanoZone, '2099-01-01T11:56:00.123Z').reason, 'DUE');
});

test('a closed rejected card requires an exact terminal outcome in its own envelope', () => {
  const { op, transaction } = fixture();
  for (const key of ['cardPaymentInfo', 'cardPaymentStatus']) {
    for (const declineOutcome of ['CANCELLED', 'EXPIRED']) {
      const changed = { ...transaction, [key]: { status: 'REJECTED', declineOutcome } };
      assert.equal(classifyLk1Transaction(op, changed, instant).reason, 'DUE');
      assert.equal(classifyLk1Transaction(op, { ...changed, status: 'PAID' }, instant).reason, 'PAID');
      assert.equal(classifyLk1Transaction(op, { ...changed, paymentDate: instant }, instant).reason, 'PAYMENT_OR_REFUND_EVIDENCE');
      assert.equal(classifyLk1Transaction(op, { ...changed,
        [key]: { ...changed[key], paidAmountMinor: 1 } }, instant).reason, 'PAYMENT_OR_REFUND_EVIDENCE');
      assert.equal(classifyLk1Transaction(op, { ...changed,
        [key]: { ...changed[key], refundedAt: instant } }, instant).reason, 'PAYMENT_OR_REFUND_EVIDENCE');
      assert.equal(classifyLk1Transaction(op, { ...changed,
        createDate: '2099-01-01T11:40:00.000Z' }, instant).reason, 'NOT_DUE');
    }
    for (const declineOutcome of [undefined, '', 'UNKNOWN', 'PROCESSING', 'cancelled']) {
      const changed = { ...transaction, declineOutcome: 'CANCELLED',
        [key]: { status: 'REJECTED', declineOutcome } };
      assert.equal(classifyLk1Transaction(op, changed, instant).reason, 'PAYMENT_CARD_STATE_UNSAFE');
    }
  }
  for (const status of ['PAID', 'WAITING', 'PROCESSING', 'UNKNOWN']) {
    assert.equal(classifyLk1Transaction(op, { ...transaction,
      cardPaymentInfo: { status: 'REJECTED', declineOutcome: 'CANCELLED' },
      cardPaymentStatus: { status } }, instant).reason, 'PAYMENT_CARD_STATE_UNSAFE');
  }
  assert.equal(classifyLk1Transaction(op, { ...transaction,
    cardPaymentInfo: { status: 'REJECTED' },
    cardPaymentStatus: { status: 'REJECTED', declineOutcome: 'CANCELLED' } }, instant).reason,
  'PAYMENT_CARD_STATE_UNSAFE');
});

test('terminal rejected unpaid checkout supports shadow, one cancel and exact release readback', async () => {
  const seed = fixture();
  seed.transaction.cardPaymentInfo = { status: 'REJECTED', declineOutcome: 'CANCELLED' };
  const store = fakeStore(seed.op), provider = fakeProvider(seed);
  assert.deepEqual(await run(seed.op, store, provider, 'SHADOW'), { state: 'ELIGIBLE' });
  assert.equal(store.calls.length, 0);
  assert.equal(provider.calls.includes('cancel'), false);
  assert.deepEqual(await run(seed.op, store, provider), { state: 'CANCELLED' });
  assert.equal(provider.calls.filter(value => value === 'cancel').length, 1);
  assert.equal(store.row.state, 'RELEASED');
  assert.deepEqual(await run(store.row, store, provider), { state: 'SKIPPED', reason: 'OUT_OF_SCOPE' });
});

test('booking requires exact owner, exercise, ON_PLACE carrier and explicit cancellation proof', () => {
  const { op, booking } = fixture();
  assert.equal(classifyLk1Booking(op, booking).reason, 'ACTIVE');
  assert.equal(classifyLk1Booking(op, { ...booking, isCancelled: true }).reason, 'CANCELLED');
  const scoped = { ...booking, __lk1ScopedExerciseId: op.exerciseId };
  delete scoped.exerciseId;
  assert.equal(classifyLk1Booking(op, scoped).reason, 'ACTIVE');
  assert.equal(classifyLk1Booking(op, { ...scoped, __lk1ScopedExerciseId: 'other' }).reason,
    'BOOKING_BINDING_INVALID');
  assert.equal(classifyLk1Booking(op, { ...scoped, exerciseId: 'other' }).reason,
    'BOOKING_BINDING_INVALID');
  for (const change of [{ clientId: 'other' }, { exerciseId: 'other' }, { id: 'other' },
    { paymentType: 'SUBSCRIPTION' }, { isCancelled: null },
    { isCancelled: false, status: 'CANCELLED' }, { transactionStatus: 'PAID' },
    { pendingPayments: [{}] }, { paidAt: '2099-01-01T12:00:00.000Z' }]) {
    assert.notEqual(classifyLk1Booking(op, { ...booking, ...change }).reason, 'ACTIVE');
  }
});

test('shadow performs fresh readbacks without Viva or Mongo mutation', async () => {
  const seed = fixture(), store = fakeStore(seed.op), provider = fakeProvider(seed);
  assert.deepEqual(await run(seed.op, store, provider, 'SHADOW'), { state: 'ELIGIBLE' });
  assert.deepEqual(provider.calls, ['transaction', 'booking', 'options']);
  assert.equal(store.calls.length, 0);
});

test('expired UNPAID cancels once with durable intent and releases only after readback', async () => {
  const seed = fixture(), store = fakeStore(seed.op), provider = fakeProvider(seed);
  assert.deepEqual(await run(seed.op, store, provider), { state: 'CANCELLED' });
  assert.equal(provider.calls.filter(call => call === 'cancel').length, 1);
  assert.equal(store.calls.length, 2);
  assert.equal(store.calls[0].update.$set['lk1.unpaidCancellation'].phase, 'INTENT');
  assert.deepEqual(store.calls[0].options, { writeConcern: { w: 'majority', j: true } });
  assert.equal(store.row.state, 'RELEASED');
  assert.equal(store.row.releaseReason, 'LK1_UNPAID_CHECKOUT_EXPIRED');
  assert.equal((await run(store.row, store, provider)).state, 'SKIPPED');
});

test('paid, unknown deadline, missing cancel-only and CAS loss never cancel', async () => {
  for (const change of [seed => { seed.transaction.status = 'PAID'; },
    seed => { delete seed.transaction.paymentDueDate; },
    seed => { seed.cancelAvailable = false; }]) {
    const seed = fixture(); change(seed);
    const store = fakeStore(seed.op), provider = fakeProvider(seed);
    assert.equal((await run(seed.op, store, provider)).state, 'SKIPPED');
    assert.equal(provider.calls.includes('cancel'), false);
    assert.equal(store.calls.length, 0);
  }
  const seed = fixture(), provider = fakeProvider(seed);
  const lost = { async updateOne() { return { acknowledged: true, matchedCount: 0, modifiedCount: 0 }; } };
  assert.deepEqual(await run(seed.op, lost, provider), { state: 'RETRY_STORE' });
  assert.equal(provider.calls.includes('cancel'), false);
});

test('ambiguous cancel remains for review and never repeats the PUT', async () => {
  const seed = fixture(); seed.cancelSucceeds = false;
  const store = fakeStore(seed.op), provider = fakeProvider(seed);
  assert.deepEqual(await run(seed.op, store, provider), { state: 'REVIEW', reason: 'CANCEL_OUTCOME_UNKNOWN' });
  assert.equal(store.row.state, 'CONFIRMED');
  assert.equal(store.row.lk1.unpaidCancellation.phase, 'REVIEW');
  assert.equal(provider.calls.filter(call => call === 'cancel').length, 1);
  assert.equal((await run(store.row, store, provider)).state, 'SKIPPED');
});

test('payment arriving on the second read stops before Viva cancellation', async () => {
  const seed = fixture(), store = fakeStore(seed.op), provider = fakeProvider(seed);
  let reads = 0;
  provider.readTransaction = async () => {
    reads += 1;
    return { ...seed.transaction, status: reads === 1 ? 'UNPAID' : 'PAID' };
  };
  assert.deepEqual(await run(seed.op, store, provider), { state: 'REVIEW', reason: 'PAID' });
  assert.equal(provider.calls.includes('cancel'), false);
  assert.equal(store.row.state, 'CONFIRMED');
});

test('a later provider deadline on the second read stops before Viva cancellation', async () => {
  const seed = fixture(), store = fakeStore(seed.op), provider = fakeProvider(seed);
  let reads = 0;
  provider.readTransaction = async () => {
    reads += 1;
    return { ...seed.transaction,
      paymentDueDate: reads === 1 ? seed.transaction.paymentDueDate : '2099-01-01T12:00:30.000Z' };
  };
  assert.deepEqual(await run(seed.op, store, provider), { state: 'REVIEW', reason: 'NOT_DUE' });
  assert.equal(provider.calls.includes('cancel'), false);
  assert.equal(store.row.lk1.unpaidCancellation.phase, 'REVIEW');
});

test('loss of cancellation-only option after intent stops before Viva cancellation', async () => {
  const seed = fixture(), store = fakeStore(seed.op), provider = fakeProvider(seed);
  let probes = 0;
  provider.readCancelOptions = async () => ({ bookingId: 'booking',
    cancellationOptions: { cancellationOnly: { available: ++probes === 1 } } });
  assert.deepEqual(await run(seed.op, store, provider), {
    state: 'REVIEW', reason: 'CANCELLATION_ONLY_UNAVAILABLE' });
  assert.equal(provider.calls.includes('cancel'), false);
  assert.equal(store.row.state, 'CONFIRMED');
});

test('service start during preflight stops before Viva cancellation', async () => {
  const seed = fixture(), store = fakeStore(seed.op), provider = fakeProvider(seed);
  let current = instant;
  const originalProbe = provider.readCancelOptions;
  provider.readCancelOptions = async () => {
    const options = await originalProbe();
    current = '2099-01-01T13:00:00.000Z';
    return options;
  };
  const result = await reconcileLk1UnpaidBooking({ op: seed.op, operations: store,
    provider, cohortFrom: cohort, mode: 'ENFORCE_NEW', now: () => current });
  assert.deepEqual(result, { state: 'REVIEW', reason: 'SERVICE_STARTED' });
  assert.equal(provider.calls.includes('cancel'), false);
});

test('stop after the durable intent prevents Viva PUT and keeps recovery evidence', async () => {
  const seed = fixture(), store = fakeStore(seed.op), provider = fakeProvider(seed);
  let stopped = false;
  const originalProbe = provider.readCancelOptions;
  let probes = 0;
  provider.readCancelOptions = async () => {
    const result = await originalProbe();
    if (++probes === 2) stopped = true;
    return result;
  };
  const result = await reconcileLk1UnpaidBooking({ op: seed.op, operations: store,
    provider, cohortFrom: cohort, mode: 'ENFORCE_NEW', now: () => instant,
    shouldStop: () => stopped });
  assert.deepEqual(result, { state: 'STOPPED_AFTER_INTENT' });
  assert.equal(provider.calls.includes('cancel'), false);
  assert.equal(store.row.lk1.unpaidCancellation.phase, 'INTENT');
});

test('runtime change during provider reads leaves no premature write or repeat PUT', async () => {
  const seed = fixture();
  for (const boundary of ['before-intent', 'after-intent', 'after-put']) {
    const store = fakeStore(seed.op), provider = fakeProvider(seed);
    let stopped = false;
    if (boundary === 'before-intent') {
      const read = provider.readTransaction;
      provider.readTransaction = async () => { const result = await read(); stopped = true; return result; };
    } else if (boundary === 'after-intent') {
      const read = provider.readTransaction;
      let count = 0;
      provider.readTransaction = async () => { const result = await read();
        if (++count === 2) stopped = true; return result; };
    } else {
      const cancel = provider.cancelBooking;
      provider.cancelBooking = async () => { const result = await cancel(); stopped = true; return result; };
    }
    const result = await reconcileLk1UnpaidBooking({ op: seed.op, operations: store,
      provider, cohortFrom: cohort, mode: 'ENFORCE_NEW', now: () => instant,
      shouldStop: () => stopped });
    assert.equal(result.state, boundary === 'before-intent' ? 'STOPPED' : 'STOPPED_AFTER_INTENT');
    assert.equal(store.calls.length, boundary === 'before-intent' ? 0 : 1);
    assert.equal(provider.calls.filter(call => call === 'cancel').length, boundary === 'after-put' ? 1 : 0);
    if (boundary === 'after-put') {
      stopped = false;
      assert.equal((await run(store.row, store, provider)).state, 'CANCELLED');
      assert.equal(provider.calls.filter(call => call === 'cancel').length, 1);
    }
  }
});

test('restart after accepted Viva cancel releases from exact provider readback without a new PUT', async () => {
  const seed = fixture(), store = fakeStore(seed.op), provider = fakeProvider(seed);
  store.row.lk1.unpaidCancellation = { phase: 'INTENT', attemptedAt: '2099-01-01T12:00:00.000Z',
    bookingId: seed.op.bookingId, transactionId: seed.op.lk1.checkout.transactionId };
  store.row.lk1.target.startsAt = '2099-01-01T11:00:00.000Z';
  provider.state.booking.isCancelled = true;
  assert.deepEqual(await run(store.row, store, provider), { state: 'CANCELLED' });
  assert.deepEqual(provider.calls, ['transaction', 'booking', 'transaction']);
  assert.equal(store.row.state, 'RELEASED');
});

test('restart holds a missing or substituted original before any provider read or store write', async () => {
  for (const change of [{ bookingId: undefined }, { transactionId: 'other' }, { attemptedAt: 'invalid' }]) {
    const seed = fixture(), store = fakeStore(seed.op), provider = fakeProvider(seed);
    store.row.lk1.unpaidCancellation = { phase: 'INTENT', attemptedAt: instant,
      bookingId: seed.op.bookingId, transactionId: seed.op.lk1.checkout.transactionId, ...change };
    const original = structuredClone(store.row);
    assert.deepEqual(await run(store.row, store, provider),
      { state: 'PRECHECK_REQUIRED', reason: 'UNPAID_INTENT_BINDING_UNVERIFIED' });
    assert.deepEqual(provider.calls, []);
    assert.deepEqual(store.calls, []);
    assert.deepEqual(store.row, original);
  }
});

test('a late payment during the second booking or options read prevents the cancellation PUT', async () => {
  for (const method of ['readBooking', 'readCancelOptions']) {
    const seed = fixture(), store = fakeStore(seed.op), provider = fakeProvider(seed);
    const read = provider[method];
    let calls = 0;
    provider[method] = async () => {
      if (++calls === 2) provider.state.transaction.status = 'PAID';
      return read();
    };
    assert.deepEqual(await run(seed.op, store, provider), { state: 'REVIEW', reason: 'PAID' });
    assert.equal(provider.calls.includes('cancel'), false);
    assert.equal(store.row.state, 'CONFIRMED');
  }
});

test('missing identity and contradictory paid evidence cannot authorize a release', async () => {
  for (const value of [null, '', undefined]) {
    const { op, booking } = fixture();
    for (const change of [{ id: value }, { clientId: value }, { isPaid: true }]) {
      assert.notEqual(classifyLk1Booking(op, { ...booking, isCancelled: true, ...change }).reason, 'CANCELLED');
    }
  }
  for (const change of [{ id: null }, { id: '' }, { transactionId: 'other' }, { paid: true }, { isPaid: true }]) {
    const seed = fixture(), store = fakeStore(seed.op), provider = fakeProvider(seed);
    const read = provider.readBooking;
    provider.readBooking = async () => {
      if (provider.state.booking.isCancelled) Object.assign(provider.state.transaction, change);
      return read();
    };
    assert.equal((await run(seed.op, store, provider)).state, 'REVIEW');
    assert.equal(store.row.state, 'CONFIRMED');
    assert.equal(store.row.lk1.cancelledAllowanceRelease, undefined);
  }
});

test('first pass rechecks the original payment after observing a concurrent cancellation', async () => {
  for (const outcome of ['PAID', 'WAITING', 'FOREIGN', 'READ_FAILED', 'CAS_LOST', 'DUE']) {
    const seed = fixture(), store = fakeStore(seed.op), provider = fakeProvider(seed);
    const { readBooking, readTransaction } = provider;
    let reads = 0;
    provider.readBooking = async () => {
      if (++reads === 2) {
        provider.state.booking.isCancelled = true;
        if (['PAID', 'WAITING'].includes(outcome)) provider.state.transaction.status = outcome;
        if (outcome === 'FOREIGN') provider.state.transaction.id = 'another-transaction';
        if (outcome === 'CAS_LOST') store.row.lk1.unpaidCancellation.transactionId = 'changed-after-read';
      }
      return readBooking();
    };
    provider.readTransaction = async () => {
      if (reads === 2 && outcome === 'READ_FAILED') throw new Error('transaction unavailable');
      return readTransaction();
    };
    if (outcome === 'READ_FAILED') {
      await assert.rejects(run(seed.op, store, provider), /transaction unavailable/);
      assert.equal(store.row.lk1.unpaidCancellation.phase, 'INTENT');
    } else {
      const result = await run(seed.op, store, provider);
      assert.equal(result.state, outcome === 'DUE' ? 'CANCELLED' : outcome === 'CAS_LOST' ? 'RETRY_STORE' : 'REVIEW', outcome);
      assert.deepEqual(provider.calls.slice(-2), ['booking', 'transaction']);
    }
    assert.equal(provider.calls.includes('cancel'), false);
    assert.equal(store.row.state, outcome === 'DUE' ? 'RELEASED' : 'CONFIRMED');
    if (outcome !== 'DUE') assert.equal(store.row.lk1.cancelledAllowanceRelease, undefined);
  }
});

test('already cancelled allowance keeps the reservation if payment arrives during the final booking read', async () => {
  const seed = fixture();
  seed.op.serviceDate = '2099-01-01';
  seed.booking.isCancelled = true;
  const provider = fakeProvider(seed);
  const readBooking = provider.readBooking;
  let reads = 0;
  provider.readBooking = async () => {
    if (++reads === 2) provider.state.transaction.status = 'PAID';
    return readBooking();
  };
  const result = await releaseAlreadyCancelledLk1Allowance({
    op: seed.op, operations: { async updateOne() { assert.fail('must retain paid reservation'); } },
    provider, cohortFrom: cohort, mode: 'ENFORCE_NEW', now: () => instant
  });
  assert.deepEqual(result, { state: 'SKIPPED', reason: 'PAID' });
  assert.equal(provider.calls.includes('cancel'), false);
});

test('a recovered intent retains booking custody after unknown cancellation or a late payment', async () => {
  for (const outcome of ['ACTIVE', 'READ_FAILED', 'WAITING', 'PAID', 'CAS_LOST']) {
    const seed = fixture(), store = fakeStore(seed.op), provider = fakeProvider(seed);
    store.row.lk1.unpaidCancellation = { phase: 'INTENT', attemptedAt: instant,
      bookingId: seed.op.bookingId, transactionId: seed.op.lk1.checkout.transactionId };
    const snapshot = structuredClone(store.row);
    const readBooking = provider.readBooking;
    provider.readBooking = async () => {
      if (outcome === 'READ_FAILED') throw new Error('BOOKING_READ_FAILED');
      provider.state.booking.isCancelled = outcome !== 'ACTIVE';
      if (['WAITING', 'PAID'].includes(outcome)) provider.state.transaction.status = outcome;
      if (outcome === 'CAS_LOST') store.row.lk1.unpaidCancellation.bookingId = 'changed-after-read';
      return readBooking();
    };
    if (outcome === 'READ_FAILED') {
      await assert.rejects(run(snapshot, store, provider), /BOOKING_READ_FAILED/);
      assert.deepEqual(store.row, snapshot);
      assert.equal(store.calls.length, 0);
    } else {
      const result = await run(snapshot, store, provider);
      assert.equal(result.state, outcome === 'CAS_LOST' ? 'RETRY_STORE' : 'REVIEW');
      if (outcome === 'ACTIVE') assert.equal(result.reason, 'CANCEL_OUTCOME_UNKNOWN');
      assert.equal(store.row.lk1.unpaidCancellation.phase, outcome === 'CAS_LOST' ? 'INTENT' : 'REVIEW');
      if (result.state === 'REVIEW') {
        assert.deepEqual(await run(store.row, store, provider), { state: 'SKIPPED', reason: 'ALREADY_HANDLED' });
      }
    }
    assert.equal(store.row.state, 'CONFIRMED');
    assert.equal(provider.calls.includes('cancel'), false);
  }
});

test('provider sends only scoped NONE cancellation and rejects unexpected origin', async () => {
  const seed = fixture(), calls = [];
  const provider = createLk1VivaCancellationProvider({ baseUrl: 'http://127.0.0.1/', token: async () => 'fixture-token',
    fetchImpl: async (url, options) => { calls.push({ url: String(url), options });
      return { status: 200, json: async () => ({ bookingId: 'booking',
        cancellationOptions: { cancellationOnly: { available: true } } }) }; } });
  await provider.cancelBooking(seed.op);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.method, 'PUT');
  assert.equal(calls[0].options.redirect, 'error');
  assert.equal(new URL(calls[0].url).pathname, '/api/v1/clients/actor/bookings/booking/cancel');
  assert.deepEqual(JSON.parse(calls[0].options.body), { refundMethod: 'NONE', cancelExercise: false });
  assert.throws(() => createLk1VivaCancellationProvider({ baseUrl: 'https://example.test/', token: async () => 'x' }), /VIVA_ORIGIN_INVALID/);
  let stopped = false, writes = 0;
  const guarded = createLk1VivaCancellationProvider({ baseUrl: 'http://127.0.0.1/',
    token: async () => { stopped = true; return 'fixture-token'; },
    fetchImpl: async () => { writes += 1; throw new Error('PUT must not start'); } });
  assert.deepEqual(await guarded.cancelBooking(seed.op, () => stopped), { status: 0, stopped: true });
  assert.equal(writes, 0);
});

test('provider readback uses complete inclusive exercise pages and exact booking', async () => {
  const seed = fixture(), paths = [];
  const provider = createLk1VivaCancellationProvider({ baseUrl: 'http://127.0.0.1/', token: async () => 'fixture-token',
    fetchImpl: async url => { paths.push(String(url)); return { status: 200, json: async () => ({
      content: [seed.booking], last: true, totalElements: 1,
    }) }; } });
  assert.deepEqual(await provider.readBooking(seed.op), { ...seed.booking, __lk1ScopedExerciseId: seed.op.exerciseId });
  assert.match(paths[0], /\/api\/v1\/exercises\/exercise\/bookings\?showCancelled=true&page=0&size=200$/);
  const incomplete = createLk1VivaCancellationProvider({ baseUrl: 'http://127.0.0.1/', token: async () => 'fixture-token',
    fetchImpl: async () => ({ status: 200, json: async () => ({ content: [seed.booking], last: false }) }) });
  await assert.rejects(incomplete.readBooking(seed.op), /BOOKING_PAGE_INCOMPLETE/);
});

test('service token refreshes before expiry, accepts rotation and rejects unsafe config', async () => {
  let current = 0, requests = 0;
  let config = { tokenUrl: 'https://kc.vivacrm.ru/realms/prod/protocol/openid-connect/token',
    clientId: 'service', username: 'user', password: 'first' };
  const token = createLk1VivaServiceToken({ readConfig: async () => config, now: () => current,
    fetchImpl: async (url, options) => {
      assert.equal(url, config.tokenUrl);
      assert.equal(options.method, 'POST');
      assert.equal(options.body.get('password'), config.password);
      requests += 1;
      return { status: 200, json: async () => ({ access_token: `token-${requests}`, expires_in: 300 }) };
    } });
  assert.equal(await token(), 'token-1');
  assert.equal(await token(), 'token-1');
  assert.equal(requests, 1);
  config = { ...config, password: 'rotated' };
  current = 271_000;
  assert.equal(await token(), 'token-2');
  assert.equal(requests, 2);
  token.invalidate();
  assert.equal(await token(), 'token-3');
  config = { ...config, tokenUrl: 'https://example.test/token' };
  current = 542_000;
  await assert.rejects(token(), /VIVA_TOKEN_CONFIG_INVALID/);
  assert.equal(requests, 3);
});

test('service token accepts Viva seven-day TTL but refreshes its cache within fifteen minutes', async () => {
  let current = 0, requests = 0;
  const token = createLk1VivaServiceToken({ now: () => current,
    readConfig: async () => ({ tokenUrl: 'https://kc.vivacrm.ru/realms/prod/protocol/openid-connect/token',
      clientId: 'service', username: 'user', password: 'password' }),
    fetchImpl: async () => ({ status: 200, json: async () => ({ access_token: `token-${++requests}`,
      expires_in: 604800 }) }) });
  assert.equal(await token(), 'token-1');
  current = 869_000;
  assert.equal(await token(), 'token-1');
  current = 871_000;
  assert.equal(await token(), 'token-2');
});

test('ENFORCE guard pins flow, Viva binding and runtime route across PM2 restarts', async t => {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lk1-unpaid-guard-')));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const flowPath = path.join(folder, 'flows.json');
  const adminTokenFile = path.join(folder, 'admin.token');
  fs.writeFileSync(adminTokenFile, 'fixture-admin-1234', { mode: 0o600 });
  const functionBody = 'fixture gateway';
  const expectedGatewaySha = crypto.createHash('sha256').update(functionBody).digest('hex');
  const writeFlow = body => {
    fs.writeFileSync(flowPath, JSON.stringify([{
      id: 'lk_subscription_booking_router_20260804', type: 'function', func: body,
    }]));
    fs.utimesSync(flowPath, new Date(0), new Date(0));
  };
  let process = { name: 'node-red', pid: 123, pm2_env: {
    status: 'online', pm_uptime: 1000, restart_time: 1,
    VIVA_SERVICE_TOKEN_URL: 'https://kc.vivacrm.ru/realms/prod/protocol/openid-connect/token',
    VIVA_SERVICE_CLIENT_ID: 'fixture', VIVA_SERVICE_USERNAME: 'fixture-user',
    VIVA_SERVICE_PASSWORD: 'fixture-password',
  } };
  writeFlow(functionBody);
  const expectedFlowSha = crypto.createHash('sha256').update(fs.readFileSync(flowPath)).digest('hex');
  const expectedBindingSha = lk1VivaBinding(process).sha256;
  let activeFlow = JSON.parse(fs.readFileSync(flowPath, 'utf8'));
  const create = (readinessStatus = 401, fetchOverride) =>
    createLk1LiveGatewayGuard({ flowPath, processes: () => [process], expectedGatewaySha,
      expectedFlowSha, expectedBindingSha, adminTokenFile,
      fetchImpl: fetchOverride || (async (url, options) => url.endsWith('/flows')
        ? { status: options.headers.Authorization === 'Bearer fixture-admin-1234' ? 200 : 401,
          json: async () => ({ rev: 'fixture-revision', flows: structuredClone(activeFlow) }) }
        : { status: readinessStatus,
          json: async () => ({ details: { code: 'SUBSCRIPTION_BOOKING_AUTH_REQUIRED' } }) }) });
  const guard = await create();
  assert.equal(guard.check(), 'HEALTHY');
  writeFlow('removed guard');
  assert.equal(guard.check(), 'DRIFT');
  await assert.rejects(create(), /LIVE_GATEWAY_DRIFT/);
  writeFlow(functionBody);
  assert.equal(guard.check(), 'HEALTHY');
  fs.utimesSync(flowPath, new Date(2000), new Date(2000));
  assert.equal(guard.check(), 'DRIFT');
  writeFlow(functionBody);
  process = { ...process, pid: 456, pm2_env: { ...process.pm2_env, restart_time: 2 } };
  assert.equal(guard.check(), 'RESTART_PENDING');
  assert.equal((await create()).check(), 'HEALTHY');
  process = { ...process, pid: 123, pm2_env: { ...process.pm2_env, restart_time: 1,
    status: 'offline' } };
  assert.equal(guard.check(), 'RESTART_PENDING');
  await assert.rejects(create(), /LIVE_GATEWAY_RESTART_PENDING/);
  process = { ...process, pm2_env: { ...process.pm2_env, status: 'online',
    VIVA_SERVICE_PASSWORD: 'rotated' } };
  assert.equal(guard.check(), 'DRIFT');
  await assert.rejects(create(), /LIVE_GATEWAY_DRIFT/);
  process = { ...process, pm2_env: { ...process.pm2_env,
    VIVA_SERVICE_PASSWORD: 'fixture-password' } };
  process = { ...process, pm2_env: { ...process.pm2_env,
    pm_uptime: Date.now() - 1000 } };
  await assert.rejects(create(), /LIVE_GATEWAY_RESTART_PENDING/);
  process = { ...process, pm2_env: { ...process.pm2_env,
    pm_uptime: 1000 } };
  await assert.rejects(create(401, async () => { throw new Error('connection refused'); }),
    /LIVE_GATEWAY_ACTIVE_FLOW_UNVERIFIED/);
  await assert.rejects(create(401, async url => url.endsWith('/flows')
    ? { status: 200, json: async () => ({ rev: 'fixture-revision', flows: structuredClone(activeFlow) }) }
    : Promise.reject(new Error('route unavailable'))), /LIVE_GATEWAY_ROUTE_UNVERIFIED/);
  await assert.rejects(create(404),
    /LIVE_GATEWAY_ROUTE_UNVERIFIED/);
  activeFlow = [{ ...activeFlow[0], func: 'stale gateway' }];
  await assert.rejects(create(), /LIVE_GATEWAY_ACTIVE_FLOW_UNVERIFIED/);
  fs.chmodSync(adminTokenFile, 0o644);
  await assert.rejects(create(), /LIVE_GATEWAY_ADMIN_AUTH_UNAVAILABLE/);
});

test('production launcher rejects a CLI mode override before reading live state', () => {
  const launcher = fileURLToPath(new URL('../launch_lk1_unpaid_booking_cancellation.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [launcher, '--run', '--mode', 'ENFORCE_NEW'], {
    encoding: 'utf8', env: { ...process.env, LK1_UNPAID_CANCEL_MODE: 'OFF' }, timeout: 5000,
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /LAUNCH_ARGUMENT_OVERRIDE_FORBIDDEN/);
});

test('permanent flow-read hook has minimal authority, no clock/session and immediate rotation', async t => {
  const { createRequire } = await import('node:module');
  const { createFlowReadTokenAuth, SERVICE_USERNAME, SERVICE_PERMISSION } =
    createRequire(import.meta.url)('../lib/lk1FlowReadTokenAuth.cjs');
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'flow-read-auth-')));
  fs.chmodSync(directory, 0o700);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'service.token'), first = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(file, first + '\n', { mode: 0o600 });
  const hook = createFlowReadTokenAuth(file);
  const expected = { username: SERVICE_USERNAME, permissions: 'flows.read' };
  assert.equal(SERVICE_PERMISSION, 'flows.read');
  assert.deepEqual(await hook(first), expected);
  const originalNow = Date.now;
  try {
    Date.now = () => Date.parse('2099-11-19T00:00:00Z');
    assert.deepEqual(await hook(first), expected);
  } finally { Date.now = originalNow; }
  for (const input of [undefined, null, {}, '', first.slice(1), first + 'x', first.toUpperCase(),
    crypto.randomBytes(32).toString('hex')]) assert.equal(await hook(input), null);
  const next = crypto.randomBytes(32).toString('hex'), pending = path.join(directory, 'next');
  fs.writeFileSync(pending, next, { mode: 0o600 }); fs.renameSync(pending, file);
  assert.equal(await hook(first), null);
  assert.deepEqual(await hook(next), expected);
  fs.unlinkSync(file);
  assert.equal(await hook(next), null);
});

test('unsafe token custody denies the service without throwing or granting editor access', async t => {
  const { createRequire } = await import('node:module');
  const { createFlowReadTokenAuth } = createRequire(import.meta.url)('../lib/lk1FlowReadTokenAuth.cjs');
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'flow-read-custody-')));
  fs.chmodSync(directory, 0o700);
  t.after(() => { fs.chmodSync(directory, 0o700); fs.rmSync(directory, { recursive: true, force: true }); });
  const file = path.join(directory, 'token'), token = crypto.randomBytes(32).toString('hex');
  const write = value => fs.writeFileSync(file, value, { mode: 0o600 });
  const hook = createFlowReadTokenAuth(file);
  assert.equal(await hook(token), null);
  write(token); fs.chmodSync(file, 0o644); assert.equal(await hook(token), null);
  fs.chmodSync(file, 0o600); fs.chmodSync(directory, 0o755); assert.equal(await hook(token), null);
  fs.chmodSync(directory, 0o700);
  const link = path.join(directory, 'hardlink'); fs.linkSync(file, link);
  assert.equal(await hook(token), null); fs.unlinkSync(link);
  fs.renameSync(file, link); fs.symlinkSync(link, file);
  assert.equal(await hook(token), null); fs.unlinkSync(file); fs.unlinkSync(link);
  for (const value of [token + '\n\n', ' ' + token, token.slice(1), 'x'.repeat(64)]) {
    write(value); assert.equal(await hook(token), null);
  }
  fs.unlinkSync(file);
  assert.equal(spawnSync('mkfifo', ['-m', '600', file]).status, 0);
  const moduleFile = fileURLToPath(new URL('../lib/lk1FlowReadTokenAuth.cjs', import.meta.url));
  const probe = spawnSync(process.execPath, ['-e',
    'require(process.argv[1]).createFlowReadTokenAuth(process.argv[2])(process.argv[3]).then(value => process.exit(value === null ? 0 : 1))',
    moduleFile, file, token], { timeout: 2000, encoding: 'utf8' });
  assert.equal(probe.error, undefined, 'unsafe FIFO must not block the Node-RED event loop');
  assert.equal(probe.status, 0);
  assert.throws(() => createFlowReadTokenAuth('relative'), /SERVICE_TOKEN_PATH_INVALID/);
});

test('settings adapter preserves editor auth and rejects drift or competing auth configuration', async () => {
  const vm = await import('node:vm');
  const { buildFlowReadAuthSettings } = await import('../patch_lk1_flow_read_auth_settings.mjs');
  const modulePath = '/opt/padlhub-lk1-unpaid-cancel/releases/' + 'a'.repeat(40) + '/lib/lk1FlowReadTokenAuth.cjs';
  const source = Buffer.from('module.exports = { adminAuth: existingAuth, unrelated: sentinel };\n');
  const expectedSha256 = crypto.createHash('sha256').update(source).digest('hex');
  const built = buildFlowReadAuthSettings({ source, expectedSha256, modulePath });
  assert(built.candidate.subarray(0, source.length).equals(source));
  const users = [{ username: 'fixture-editor', permissions: '*' }], authenticate = () => 'fixture';
  const auth = { type: 'credentials', users, authenticate, sessionExpiryTime: 123, default: { permissions: '' } };
  const hook = async () => ({ username: 'fixture-service', permissions: 'flows.read' });
  const runSettings = existingAuth => {
    const context = { module: { exports: {} }, existingAuth, sentinel: {},
      require: file => { assert.equal(file, modulePath); return { createFlowReadTokenAuth: () => hook }; } };
    vm.runInNewContext(built.candidate.toString(), context);
    return context;
  };
  const context = runSettings(auth), patched = context.module.exports.adminAuth;
  for (const key of Object.keys(auth)) assert.equal(patched[key], auth[key]);
  assert.equal(patched.tokens, hook); assert.equal(auth.tokens, undefined);
  assert.equal(context.module.exports.unrelated, context.sentinel);
  for (const competing of [{ ...auth, tokens: [] }, { ...auth, tokens: hook },
    { ...auth, module: {} }, { ...auth, type: 'strategy' }, { ...auth, tokenHeader: 'x-token' }]) {
    assert.throws(() => runSettings(competing), /LK1_FLOW_READ_AUTH_CONFIG_CONFLICT/);
  }
  assert.throws(() => buildFlowReadAuthSettings({ source, expectedSha256: 'b'.repeat(64), modulePath }), /PREIMAGE_DRIFT/);
  assert.throws(() => buildFlowReadAuthSettings({ source, expectedSha256, modulePath: '/tmp/auth.cjs' }), /PATH_INVALID/);
  assert.throws(() => buildFlowReadAuthSettings({ source: built.candidate,
    expectedSha256: built.candidateSha256, modulePath }), /SOURCE_INVALID/);
});


test('already cancelled zero-visit checkout: dry-run and exact frozen CAS, never a Viva PUT', async () => {
  const seed = fixture(); seed.op.serviceDate = '2099-01-01'; seed.booking.isCancelled = true;
  const provider = fakeProvider(seed), calls = [], before = structuredClone(seed.op);
  const operations = {async updateOne(query, update, options) {calls.push({query, update, options});
    return {acknowledged:true,matchedCount:1,modifiedCount:1};}};
  const args = {op:seed.op, operations, provider, cohortFrom:cohort, now:()=>instant};
  assert.equal((await releaseAlreadyCancelledLk1Allowance(args)).state, 'WOULD_RELEASE_CANCELLED');
  assert.equal(calls.length,0);
  let backedUp = false;
  assert.equal((await releaseAlreadyCancelledLk1Allowance({...args,mode:'ENFORCE_NEW',backup:async op=>{
    assert.deepEqual(op,before);backedUp=true;}})).state,'RELEASED_CANCELLED');
  assert.ok(backedUp); assert.equal(calls.length,1);
  assert.deepEqual(calls[0].query.lk1,before.lk1);
  assert.equal(calls[0].query.updatedAt,before.updatedAt);
  assert.deepEqual(calls[0].options,{writeConcern:{w:'majority',j:true}});
  assert.equal(calls[0].update.$set.state,'RELEASED');
  assert.equal(calls[0].update.$set['lk1.cancelledAllowanceRelease'].bookingId,'booking');
  assert.deepEqual(seed.op,before);
  assert.ok(!provider.calls.includes('cancel') && !provider.calls.includes('options'));
});

test('cancelled release rejects visit/refund/paid/processing/foreign/active and changed fresh evidence', async () => {
  const changes = [s=>{s.op.lk1.decision.subscriptionVisitCount=1;},s=>{s.op.lk1.visitJob={};},
    s=>{s.transaction.status='PAID';},s=>{s.transaction.refundedAt=instant;},
    s=>{s.transaction.cardPaymentInfo={status:'PROCESSING'};},s=>{s.booking.clientId='other';},
    s=>{s.booking.isCancelled=false;},s=>{s.op.lk1.unpaidCancellation={phase:'INTENT'};},
    s=>{s.op.serviceDate='2099-01-02';}];
  for(const change of changes) {
    const seed=fixture();seed.op.serviceDate='2099-01-01';seed.booking.isCancelled=true;change(seed);
    const provider=fakeProvider(seed);let writes=0;
    const result=await releaseAlreadyCancelledLk1Allowance({op:seed.op,operations:{async updateOne(){writes++;}},
      provider,cohortFrom:cohort,mode:'ENFORCE_NEW',now:()=>instant});
    assert.equal(result.state,'SKIPPED');assert.equal(writes,0);
  }
  const seed=fixture();seed.op.serviceDate='2099-01-01';seed.booking.isCancelled=true;
  const provider=fakeProvider(seed);let writes=0;
  const result=await releaseAlreadyCancelledLk1Allowance({op:seed.op,operations:{async updateOne(){writes++;}},
    provider,cohortFrom:cohort,mode:'ENFORCE_NEW',now:()=>instant,
    backup:async()=>{provider.state.transaction.status='PAID';}});
  assert.equal(result.reason,'PAID');assert.equal(writes,0);
});

test('cancelled release requires modifiedCount=1 and a stop after backup prevents mutation', async () => {
  const seed=fixture();seed.op.serviceDate='2099-01-01';seed.booking.isCancelled=true;
  const args={op:seed.op,provider:fakeProvider(seed),cohortFrom:cohort,mode:'ENFORCE_NEW',now:()=>instant,
    operations:{async updateOne(){return {acknowledged:true,matchedCount:1,modifiedCount:0};}}};
  assert.equal((await releaseAlreadyCancelledLk1Allowance(args)).state,'RETRY_STORE');
  let stopped=false;
  assert.equal((await releaseAlreadyCancelledLk1Allowance({...args,shouldStop:()=>stopped,
    backup:async()=>{stopped=true;}})).state,'STOPPED');
});

// Exercise the actual bound 147 modules. Orbit and the previous locked profile
// intentionally use different payment paths and gateway pins.
async function futureProfile(t) {
  const { bindFuture147, futurePins } = await import('../lk1_unpaid_cancel_service/future_147.mjs');
  const { BUNDLE_FILES } = await import('../lk1_unpaid_cancel_service/verify_bundle.mjs');
  const { readSource } = await import('../lk1_unpaid_cancel_service/build_bundle.mjs');
  const { pathToFileURL } = await import('node:url');
  const payload = new Map(BUNDLE_FILES.map(file => [file, readSource(file, true)]));
  const files = Object.fromEntries([...payload].map(([file, bytes]) =>
    [file, crypto.createHash('sha256').update(bytes).digest('hex')]));
  bindFuture147(payload, files);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'future147-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'lib'));
  for (const [file, bytes] of payload) fs.writeFileSync(path.join(dir, file), bytes);
  const load = file => import(pathToFileURL(path.join(dir, 'lib', file)));
  const guard = await load('lk1LiveGatewayGuard.mjs');
  assert.equal(guard.LK1_UNPAID_FLOW_SHA256, futurePins.flow);
  assert.equal(guard.LK1_UNPAID_GATEWAY_SHA256, futurePins.gateway);
  assert.equal(spawnSync(process.execPath, [path.join(dir, 'run_lk1_unpaid_booking_cancellation.mjs'), '--help']).status, 0);
  return load('lk1UnpaidScanCursor.mjs');
}

function refundFixture() {
  const { op, transaction, booking } = fixture();
  op.operationId = 'lk-subscription-test';
  op._id = 'lk1-product:' + JSON.stringify([op.tenantKey, op.actorClientId, op.operationId]);
  op.serviceDate = '2099-01-01';
  const client = { id: op.actorClientId };
  Object.assign(transaction, { client, status: 'REFUND', refundSum: transaction.toPay, refundedAt: instant,
    possibleDoublePayment: false, paidByOtherSaleBookingIds: [], notRestoredBookingIds: [],
    paymentDate: transaction.createDate, transactionRefunds: [{ id: 'receipt', refundDate: instant,
      status: 'COMPLETED', refundSum: transaction.toPay, totalRefunded: transaction.toPay }],
    products: [{ id: 'service', refunded: true, refundStatus: 'FULL', linkedExerciseId: op.exerciseId,
      paymentBookingIds: [op.bookingId], pricingDetails: [{ clientBookingId: op.bookingId }] }] });
  Object.assign(booking, { client, paymentType: 'ONE_TIME', transactionId: transaction.id, isCancelled: true,
    cancellationDate: instant, exerciseDate: op.lk1.target.startsAt, __lk1ScopedExerciseId: op.exerciseId });
  const provider = fakeProvider({ transaction, booking });
  const writes = [];
  const operations = { async updateOne(...args) {
    writes.push(args);
    return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
  } };
  return { op, operations, provider, mode: 'ENFORCE_NEW', now: () => instant, cohortFrom: cohort, writes };
}

test('147 future scan separates starts, malformed events, interrupted pages and outstanding intents', async t => {
  const { futureScanQuery, visitFuture, scanMonitor } = await futureProfile(t);
  const params = { tenantKey: 'fixture', cohortFrom: cohort, afterId: 'cursor', phase: 'INTENT' };
  const locked = await import('../lk1_unpaid_cancel_service/deployed_147/lk1UnpaidBookingCancellation.mjs');
  assert.deepEqual(futureScanQuery(params), locked.buildLk1UnpaidScanQuery(params));
  const fresh = futureScanQuery({ ...params, phase: 'UNCLAIMED' }, new Date(instant));
  assert.equal(fresh._id.$gt, 'cursor');
  assert.equal(fresh.$expr.$let.vars.start.$convert.to, 'date');
  const input = refundFixture();
  input.op.lk1.target.startsAt = '2099-01-01T15:01:00+03:00';
  assert.equal((await visitFuture(input)).reason, 'SERVICE_STARTED');
  input.op.lk1.target.startsAt = '2099-01-01T12:01:00';
  assert.equal((await visitFuture(input)).reason, 'BINDING_INVALID');
  assert.deepEqual(input.provider.calls, []);
  let ms = 100;
  const monitor = scanMonitor(() => ms);
  monitor.begin('resumed');
  const resumed = monitor.report(true);
  assert.equal(resumed.state, 'SCAN_PARTIAL');
  assert.ok(resumed.partial && resumed.resumed);
  monitor.begin(null);
  monitor.observe(50);
  monitor.result({ state: 'CANCELLED' });
  const page = monitor.report(false);
  assert.equal(page.state, 'SCAN_PARTIAL');
  assert.ok(page.partial && !page.resumed);
  ms += 73;
  monitor.begin('after');
  monitor.result({ state: 'PRECHECK_REQUIRED' });
  monitor.result({ state: 'REVIEW', reason: 'PAID' });
  const summary = monitor.report(true, 1, 2);
  assert.equal(summary.openReviews, 2);
  assert.equal(summary.openIntents, 1);
  assert.equal(summary.activeOverdue, 1);
  assert.equal(summary.oldestOverdueMs, 123);
  assert.equal(summary.durationMs, 73);
  assert.equal(summary.unknown, 2);
  assert.equal(summary.pages, 2);
  assert.equal(summary.state, 'SCAN_COMPLETE');
  assert.ok(!summary.partial && !summary.resumed);
  ms += 301000;
  monitor.begin(null);
  assert.equal(monitor.report(true).slow, true);
  monitor.begin(null);
  monitor.interrupted();
  monitor.begin('after-error');
  assert.equal(monitor.report(true).state, 'SCAN_PARTIAL');
});

test('147 full refund allows an explicit successor only after two receipts and one exact CAS', async t => {
  const { visitFuture } = await futureProfile(t);
  const { patchRefundedRejoin, buildRefundedGraph } = await import('../patch_live_lk1_refunded_rejoin.mjs');
  const source = fs.readFileSync(new URL('../nodered_lk1_hub_nodes/cancelled_successor.js', import.meta.url), 'utf8');
  const patch = patchRefundedRejoin(source);
  assert.throws(() => patchRefundedRejoin(patch), /ANCHOR/);
  assert.throws(() => buildRefundedGraph(Buffer.from('[]')), /DRIFT/);
  const allows = new Function(patch.split('if (ctx.step ===')[0] + '\nreturn lk1HttpReleaseAllowsRejoin;')();
  const input = refundFixture();
  assert.equal((await visitFuture({ ...input, mode: 'SHADOW' })).state, 'WOULD_RELEASE_REFUNDED');
  assert.equal(input.writes.length, 0);
  input.provider.calls.length = 0;
  assert.equal((await visitFuture(input)).state, 'RELEASED_REFUNDED');
  assert.deepEqual(input.provider.calls, ['transaction', 'booking', 'transaction', 'booking']);
  assert.equal(input.writes.length, 1);
  const [[query, { $set }, write]] = input.writes;
  assert.deepEqual(query.$expr.$eq, ['$$ROOT', { $literal: input.op }]);
  assert.deepEqual(write.writeConcern, { w: 'majority', j: true });
  const proof = $set['lk1.cancelledAllowanceRelease'];
  const released = { ...input.op, ...$set, lk1: { ...input.op.lk1, cancelledAllowanceRelease: proof } };
  assert.ok(allows(released));
  assert.ok(!allows({ ...released, visitJob: {} }));
  assert.ok(!allows({ ...released, activationState: 'PENDING' }));
  for (const delta of [{ refundMinor: 1 }, { refundStatus: 'FAILED' }, { bookingId: 'other' },
    { transactionState: 'UNPAID_EXPIRED' }, { transactionId: 'other' }, { verifiedAt: 'bad' }]) {
    assert.ok(!allows({ ...released, lk1: { ...released.lk1, cancelledAllowanceRelease: { ...proof, ...delta } } }));
  }
  assert.ok(!allows({ ...released, releaseReason: 'CANCELLED_UNPAID_BOOKING' }));
  assert.ok(allows({ ...released, releaseReason: 'CANCELLED_UNPAID_BOOKING', lk1: {
    ...released.lk1, cancelledAllowanceRelease: { ...proof, transactionState: 'UNPAID_EXPIRED' } } }));
  input.operations.updateOne = async () => ({ acknowledged: true, matchedCount: 0, modifiedCount: 0 });
  assert.equal((await visitFuture(input)).state, 'RETRY_STORE');
});

test('147 ambiguous or changed refund, mixed visit, active booking and other payment never release', async t => {
  const { visitFuture } = await futureProfile(t);
  for (const mutate of [
    x => { x.transaction.refundSum--; }, x => { x.transaction.products[0].refundStatus = 'PARTIAL'; },
    x => { x.transaction.transactionRefunds[0].status = 'PENDING'; },
    x => { x.transaction.transactionRefunds[0].failure = true; },
    x => { x.transaction.transactionRefunds.push({}); },
    x => { x.transaction.possibleDoublePayment = true; }, x => { x.transaction.paymentStatus = 'PAID'; },
    x => { x.transaction.products[0].paymentBookingIds.push('another'); },
    x => { x.booking.isCancelled = false; }, x => { x.booking.paymentType = 'ON_PLACE'; },
    x => { x.booking.transactionId = 'other'; }, x => { x.booking.client.id = 'other'; },
    x => { x.booking.bookingStatus = 'CONFIRMED'; }, x => { x.booking.clientSubscriptionId = 'sub'; },
    (_, o) => { o.lk1.decision.subscriptionVisitCount = 1; }, (_, o) => { o.lk1.visitJob = {}; },
    (_, o) => { o.visitJob = {}; }, (_, o) => { o.managedJoinV2 = {}; },
    (_, o) => { o.activationState = 'PENDING'; }, (_, o) => { o.managedEntitlementOperationId = 'other'; },
    (_, o) => { o.lk1.decision.courtMinutes = { freeMinutes: 30 }; },
  ]) {
    const input = refundFixture();
    mutate(input.provider.state, input.op);
    await visitFuture(input);
    assert.deepEqual(input.writes, []);
    assert.ok(!input.provider.calls.includes('cancel'));
  }
  const changed = refundFixture();
  const read = changed.provider.readTransaction;
  changed.provider.readTransaction = async () => {
    const tx = await read();
    if (changed.provider.calls.length > 1) tx.transactionRefunds[0].id = 'replaced';
    return tx;
  };
  assert.equal((await visitFuture(changed)).reason, 'REFUND_UNVERIFIED');
  assert.deepEqual(changed.writes, []);
  const alt = refundFixture();
  alt.provider.state.transaction = fixture().transaction;
  Object.assign(alt.provider.state.booking, { transactionId: 'paid-elsewhere', isCancelled: false,
    cancellationDate: null, amountDue: { state: 'PAID', dueKopecks: 0, paidKopecks: 275000 } });
  assert.equal((await visitFuture(alt)).reason, 'BOOKING_PAID_OTHER_TRANSACTION');
  assert.deepEqual(alt.writes, []);
});

test('147 future profile keeps the final payment fence and observes overdue before cancellation', async t => {
  const { visitFuture } = await futureProfile(t);
  for (const paidAt of [1, 2, 3, 4, Infinity]) {
    const { op, ...seed } = fixture();
    const provider = fakeProvider(seed), operations = fakeStore(op);
    let reads = 0;
    provider.readTransaction = async () => ({ ...seed.transaction, status: ++reads >= paidAt ? 'PAID' : 'UNPAID' });
    const deadlines = [];
    const result = await visitFuture({ op, provider, operations, cohortFrom: cohort,
      now: () => instant, mode: 'ENFORCE_NEW' }, at => deadlines.push(at));
    assert.deepEqual(deadlines, paidAt === 1 ? [] : [Date.parse(seed.transaction.paymentDueDate) + 60000]);
    assert.equal(provider.calls.filter(s => s === 'cancel').length, paidAt <= 3 ? 0 : 1);
    assert.equal(result.state, paidAt === 1 ? 'SKIPPED' : paidAt === Infinity ? 'CANCELLED' : 'REVIEW');
  }
});

test('147 ON_PLACE rejects competing payment evidence before claim and after INTENT', async t => {
  const { visitFuture } = await futureProfile(t);
  for (const extra of [{ transactionId: 'other' }, { amountDue: { state: 'PAID' } },
    { amountDue: { paidKopecks: 1 } }, { amountDue: { refundedKopecks: 1 } },
    { amountDue: { transactionIds: ['other'] } }, { clientOneTimeId: 'sale' }]) {
    for (const changeAt of [1, 2]) {
      const { op, ...seed } = fixture();
      const provider = fakeProvider(seed), operations = fakeStore(op);
      let reads = 0;
      provider.readBooking = async () => ({ ...seed.booking, ...(++reads >= changeAt ? extra : {}) });
      const result = await visitFuture({ op, provider, operations, cohortFrom: cohort,
        now: () => instant, mode: 'ENFORCE_NEW' });
      assert.equal(result.state, changeAt === 1 ? 'SKIPPED' : 'REVIEW');
      assert.equal(result.reason, 'BOOKING_PAYMENT_STATE_UNSAFE');
      assert.ok(!provider.calls.includes('cancel'));
    }
  }
});
