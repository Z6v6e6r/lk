import { hubGatewaySource } from '../lib/eventPaymentSources.mjs';
import { composeSplitCreateReplay, patchSplitCreateReplayGateway, ROUTER_ID } from '../patch_nodered_split_create_replay.mjs';
import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { nextSubscriptionRejoinId } from '../../src/utils/subscriptionRejoin.ts';

const source = hubGatewaySource();
const prefix = `
const isObj = value => value && typeof value === 'object' && !Array.isArray(value);
const managedActionForTarget = ctx => ctx.managedAction;
const OUTPUT_FINAL=4, OUTPUT_MONGO_FIND=1, OUTPUT_MONGO_INSERT=2;
const emit = output => ({output, msg});
const finishPending = (ctx, message, details) => ({output:4, status:202, state:'PENDING_CONFIRMATION', details});
const finishError = (ctx, status, message, details) => ({output:4, status, message, details});
const finishConfirmed = (_ctx, bookingId) => {
  msg.statusCode = 200;
  msg.payload = { state: 'CONFIRMED', bookingId };
};
const toStr = value => typeof value === 'string' ? value.trim() : null;
const PREPARED_LEASE_MS = 30000;
const VIVA_API_BASE = 'https://fixture.invalid';
const prepareAdminGet = (ctx, step, path) => {
  if (msg.noServiceToken) return {output:4,status:503};
  ctx.step=step; msg.method='GET'; msg.url=VIVA_API_BASE+path; delete msg.responseUrl;
  return {output:0,msg};
};
const prepareMongoUpdate = (ctx, step, query, change) => {
  ctx.step=step; msg.payload=[query,change,{}]; return {output:3,msg};
};
const ctx = msg._subscriptionBooking;
`;
const run = new Function('msg', prefix + patchSplitCreateReplayGateway(source)
  + '\nreturn {fresh:ctx.step === "lk1_profile_continue", msg};');
// Helpers are evaluated in the same Node-RED function scope, with no I/O.
const helperValues = new Function('msg', prefix + source.split('// HUB_STEPS')[0] + '\nreturn {lk1Fingerprint,lk1RejoinNextId,lk1FenceOperationUpdate};')({ _subscriptionBooking: {} });
const base = 'lk-split-join-fixture';
function fixture(operationId = base) {
  const ctx = { caller:'split', managedAction:'JOIN_GAME', tenantKey:'fixture', actorClientId:'fixture-client',
    operationId, clientSubscriptionId:'fixture-sub', exerciseId:'fixture-exercise', step:'lk1_ingress_operation_find', lk1IngressReplay:true };
  const quote = { rule:{productId:'db7a5250-7369-4f43-8ac5-9111be24bc74'}, purchaseDate:'2026-09-01',
    target:{eventId:ctx.exerciseId}, decision:{eligible:true, subscriptionVisitCount:0, benefit:{finalPriceMinor:280000}} };
  quote.fingerprint = helperValues.lk1Fingerprint(ctx, quote);
  const record = { _id:`lk1-product:${JSON.stringify([ctx.tenantKey,ctx.actorClientId,operationId])}`,
    tenantKey:ctx.tenantKey,actorClientId:ctx.actorClientId,clientSubscriptionId:ctx.clientSubscriptionId,
    operationId,exerciseId:ctx.exerciseId,category:'open_game',state:'RELEASED',lk1:quote,
    upstreamBookingId:'fixture-booking',releaseBookingId:'fixture-booking',releaseOperationId:'fixture-leave',
    releaseSource:'GAME_LEAVE',releasedAt:'2026-09-11T12:00:00.000Z',releasedBookingIds:['fixture-booking'] };
  return {ctx,record};
}

const checkoutUrl = 'https://payments.invalid/fixture';
const activeBooking = { id: 'fixture-booking', isCancelled: false };

function createReplayInput(amount = 105000, fingerprint = helperValues.lk1Fingerprint) {
  const { ctx, record } = fixture('lk-split-create-ecp115fixture');
  Object.assign(ctx, { caller: 'split_create_readonly_preflight', managedAction: 'CREATE_GAME',
    exerciseId: 'preflight:' + ctx.operationId, lk1CreatePayload: {},
    prospectiveTarget: { studioId: 'fixture-station', roomId: 'fixture-room',
      timeFrom: '2030-01-19T14:00:00Z', timeTo: '2030-01-19T15:30:00Z' } });
  const quote = record.lk1;
  Object.assign(quote, { createPayload: ctx.lk1CreatePayload, target: { ...quote.target, category: 'GAME',
    stationId: 'fixture-station', roomId: 'fixture-room', startsAt: ctx.prospectiveTarget.timeFrom, durationMinutes: 90 },
  decision: { eligible: true, subscriptionVisitCount: amount === 0 ? 1 : 0, benefit: { finalPriceMinor: amount } } });
  if (amount > 0) Object.assign(quote, {
    transactionAttemptedAt: '2029-12-15T10:00:00Z', transactionId: 'fixture-transaction',
    transactionIntent: { bookingId: activeBooking.id, actorClientId: ctx.actorClientId,
      studioId: quote.target.stationId, chargeMinor: amount },
    checkout: { transactionId: 'fixture-transaction', toPayMinor: amount, paymentUrl: checkoutUrl },
  });
  quote.fingerprint = fingerprint(ctx, quote);
  Object.assign(record, { state: 'CONFIRMED', bookingId: activeBooking.id });
  return { _subscriptionBooking: ctx, _splitCtx: { action: 'create', paymentRef: 'fixture-new-ref' }, payload: [record] };
}

function createReplay(amount) {
  const input = createReplayInput(amount);
  const before = structuredClone(input.payload[0]);
  const request = run(input);
  assert.equal(request.output, 0);
  assert.equal(request.msg.method, 'GET');
  assert.equal(request.msg.url, 'https://fixture.invalid/api/v1/clients/fixture-client/bookings/fixture-booking');
  assert.deepEqual(input.payload[0], before);
  return overrides => run({ ...request.msg, statusCode: 200, responseUrl: request.msg.url,
    payload: activeBooking, ...overrides });
}

test('confirmed CREATE replays paid and free bookings only after an exact active read', () => {
  for (const amount of [0, 105000]) {
    const active = createReplay(amount)({});
    assert.equal(active.output, 4);
    assert.equal(active.msg.statusCode, 200);
    assert.equal(active.msg.payload.paymentUrl, amount ? checkoutUrl : null);
    assert.equal(active.msg.payload.toPayMinor, amount);
  }
});

test('CREATE replay patch rejects a drifted flow before building a candidate', () => {
  assert.throws(() => composeSplitCreateReplay(Buffer.from('[]')), /flow preimage drift/);
});

const createReplaySnapshot = process.env.LK1_CREATE_REPLAY_SNAPSHOT;
test('exact 147 graph reproduces the stale checkout and refuses it after the one-function change',
  { skip: !createReplaySnapshot }, () => {
    const bytes = fs.readFileSync(createReplaySnapshot);
    const before = JSON.parse(bytes);
    const { candidate, contract } = composeSplitCreateReplay(bytes);
    assert.deepEqual(contract.allowedChanges.map(({ id, fields }) => ({ id, fields })), [{ id: ROUTER_ID, fields: ['func'] }]);
    const originalRouter = before.find(node => node.id === ROUTER_ID).func;
    const finalizer = before.find(node => node.id === 'lk_subscription_booking_finalize_20260804').func;
    const prefix = originalRouter.slice(0, originalRouter.indexOf('\nconst ctx = isObj(msg._subscriptionBooking)'));
    const execute = (body, msg) => new Function('msg', 'node', 'env', 'global', 'context', body)(
      msg, { id: 'fixture-node', warn() {}, error() {} }, { get() {} },
      { get: key => key === 'vivacrm_access_token' ? 'fixture-admin' : undefined, set() {} },
      { get() {}, set() {} });
    const { lk1Fingerprint } = execute(prefix + '\nreturn { lk1Fingerprint };\n} finally {}', {});
    const input = () => createReplayInput(105000, lk1Fingerprint);
    const activeOutputs = outputs => outputs.flatMap((value, i) => value ? [i] : []);
    const old = execute(originalRouter, input());
    assert.deepEqual(activeOutputs(old), [4]);
    const stale = execute(finalizer, old[4])[1];
    assert.equal(stale.payload.paymentUrl, checkoutUrl);
    assert.equal(stale.payload.selectedPaymentMode, 'one_time');
    assert.equal(stale.payload.paymentRef, 'fixture-new-ref');

    const patchedRouter = candidate.find(node => node.id === ROUTER_ID).func;
    for (const isCancelled of [true, false]) {
      const request = execute(patchedRouter, input());
      assert.deepEqual(activeOutputs(request), [0]);
      assert.equal(request[0].method, 'GET');
      const result = execute(patchedRouter, { ...request[0], statusCode: 200, responseUrl: request[0].url,
        payload: { ...activeBooking, isCancelled } });
      assert.deepEqual(activeOutputs(result), [4]);
      const response = execute(finalizer, result[4])[1];
      assert.equal(response.statusCode, isCancelled ? 409 : 200);
      assert.equal(response.payload.paymentUrl, isCancelled ? undefined : checkoutUrl);
    }
  });

test('confirmed CREATE refuses cancelled booking evidence without emitting a checkout or write', () => {
  for (const payload of [
    { ...activeBooking, isCancelled: true },
    { ...activeBooking, cancelled: true },
    { ...activeBooking, bookingStatus: 'CANCELED' },
    { ...activeBooking, cancellationDate: '2029-12-15T10:25:00Z' },
  ]) {
    const out = createReplay()({ payload });
    assert.equal(out.output, 4);
    assert.equal(out.status, 409);
    assert.equal(out.details.code, 'LK1_CREATE_REPLAY_BOOKING_CANCELLED');
    assert.equal(out.paymentUrl, undefined);
  }
});

test('confirmed CREATE keeps unverified readbacks pending without emitting a checkout or write', () => {
  for (const response of [
    { payload: { id: activeBooking.id } },
    { payload: { ...activeBooking, bookingId: 'fixture-foreign-booking' } },
    { payload: { ...activeBooking, clientId: 'fixture-foreign-client' } },
    { payload: { ...activeBooking, exercise: { id: 'fixture-foreign-exercise' } } },
    { payload: { ...activeBooking, isArchived: true } },
    { statusCode: 404 }, { statusCode: 503 }, { error: { code: 'ETIMEDOUT' } },
    { method: 'POST' }, { url: 'https://fixture.invalid/unbound' },
    { responseUrl: 'https://fixture.invalid/unbound' },
  ]) {
    const out = createReplay()(response);
    assert.equal(out.output, 4);
    assert.equal(out.status, 202);
    assert.equal(out.details.code, 'LK1_CREATE_REPLAY_BOOKING_UNVERIFIED');
    assert.equal(out.paymentUrl, undefined);
  }
});
test('released ingress returns terminal successor without altering the old operation or making a write', () => {
  const {ctx,record} = fixture(); const before=structuredClone(record);
  const out=run({_subscriptionBooking:ctx,payload:[record]});
  assert.equal(out.output,4); assert.equal(out.status,409);
  assert.equal(out.details.code,'SUBSCRIPTION_BOOKING_RELEASED');
  assert.equal(out.details.nextOperationId,`${base}:rejoin:1`);
  assert.deepEqual(record,before);
});
test('new successor requires exact predecessor lookup then fresh validation, never reclaims history', () => {
  const {record}=fixture(); const {ctx}=fixture(`${base}:rejoin:1`);
  const out=run({_subscriptionBooking:ctx,payload:[]});
  assert.equal(out.output,1); assert.equal(out.msg._subscriptionBooking.step,'lk1_rejoin_predecessor_find');
  assert.deepEqual(out.msg.payload,{_id:record._id});
  const before=structuredClone(record);
  const next=run({...out.msg,payload:[record]});
  assert.equal(next.fresh,true); assert.equal(next.msg._subscriptionBooking.lk1IngressReplay,undefined);
  assert.equal(next.msg._subscriptionBooking.operationId,`${base}:rejoin:1`);
  assert.equal(next.msg._subscriptionBooking.lk1Rejoin.operationId,base);
  assert.deepEqual(record,before);
});
test('failed, pending, unproven releases and unsettled money never allow a new booking', () => {
  const mutations = [
    r=>{r.state='PENDING_CONFIRMATION';},r=>{r.state='FAILED';},r=>{delete r.releaseSource;},
    r=>{r.releaseSource='UNKNOWN';},r=>{delete r.releasedAt;},r=>{r.releasedAt='invalid';},
    r=>{delete r.releaseOperationId;},r=>{r.releaseBookingId='other';},r=>{r.releasedBookingIds=[];},
    r=>{r.bookingId='conflicting';},r=>{delete r.upstreamBookingId;},r=>{r.lk1.visitJob={};},
    ...['transactionAttemptedAt','transactionId','transactionIntent','checkout'].map(key=>r=>{r.lk1[key]={};}),
    r=>{r.actorClientId='other';},r=>{r.tenantKey='other';},r=>{r.clientSubscriptionId='other';},
    r=>{r.exerciseId='other';},r=>{r.operationId='other';},r=>{r.lk1.fingerprint='forged';},
  ];
  for (const mutate of mutations) {
    const {ctx}=fixture(`${base}:rejoin:1`);ctx.step='lk1_rejoin_predecessor_find';
    const {record}=fixture();mutate(record);
    const out=run({_subscriptionBooking:ctx,payload:[record]});
    assert.equal(out.output,4);assert.equal(out.state,'PENDING_CONFIRMATION');
    assert.equal(ctx.lk1Rejoin,undefined);
  }
});
test('missing or ambiguous predecessors, skipped generations and wrong action are blocked', () => {
  for (const payload of [[],[fixture().record,fixture().record],null]) {
    const {ctx}=fixture(`${base}:rejoin:1`);ctx.step='lk1_rejoin_predecessor_find';
    assert.equal(run({_subscriptionBooking:ctx,payload}).output,4);
  }
  const {ctx}=fixture(`${base}:rejoin:2`);ctx.step='lk1_rejoin_predecessor_find';
  assert.equal(run({_subscriptionBooking:ctx,payload:[fixture().record]}).output,4);
  for (const id of [`${base}:rejoin:01`,`${base}:rejoin:1001`]) {
    assert.equal(run({_subscriptionBooking:fixture(id).ctx,payload:[]}).status,409);
  }
  const create=fixture(`${base}:rejoin:1`).ctx;create.managedAction='CREATE_GAME';
  assert.equal(run({_subscriptionBooking:create,payload:[]}).status,409);
});
test('pending child keeps its identity; released child offers exactly one next generation', () => {
  const {ctx,record}=fixture(`${base}:rejoin:1`);record.state='PENDING_CONFIRMATION';
  assert.equal(run({_subscriptionBooking:ctx,payload:[record]}).state,'PENDING_CONFIRMATION');
  record.state='RELEASED';
  assert.equal(run({_subscriptionBooking:ctx,payload:[record]}).details.nextOperationId,`${base}:rejoin:2`);
  for (const id of [base,`${base}:rejoin:1`,`${base}:rejoin:999`,`${base}:rejoin:1000`,'invalid']) {
    assert.equal(helperValues.lk1RejoinNextId(id),nextSubscriptionRejoinId(id));
  }
});
test('late accept, confirm and failure cannot resurrect or replace a released LK1 operation', () => {
  const {ctx,record}=fixture();ctx.lk1=record.lk1;ctx.confirmedBookingId=record.upstreamBookingId;
  for(const step of ['operation_accept','operation_confirm','operation_fail']) {
    const query=helperValues.lk1FenceOperationUpdate(ctx,step,{_id:record._id,operationId:base});
    assert.ok(typeof query.state==='string' ? query.state!==record.state : !query.state.$in.includes(record.state));
    assert.ok(typeof query.state==='string' ? query.state==='PENDING_CONFIRMATION' : query.state.$in.includes('PENDING_CONFIRMATION'));
    if(step==='operation_confirm') {
      assert.deepEqual(query.upstreamBookingId.$in,['fixture-booking',null,'']);
      assert.ok(!query.upstreamBookingId.$in.includes('unrelated-booking'));
    }
  }
  const query={_id:'legacy'};
  assert.equal(helperValues.lk1FenceOperationUpdate({},'operation_confirm',query),query);
});

function expiredGameCheckout() {
  const { ctx, record } = fixture();
  for (const key of ['releaseBookingId', 'releaseOperationId', 'releaseSource', 'releasedBookingIds']) delete record[key];
  const bookingId = record.upstreamBookingId;
  const amount = 87500;
  const releasedAt = '2026-09-11T12:00:00.000Z';
  Object.assign(record, { bookingId, releasedAt, updatedAt: releasedAt, releaseReason: 'CONFIRMED_BOOKING_GONE',
    reconciliation: { source: 'hub_confirmed_replay_provider_readback', decision: 'SAFE_TO_RELEASE',
      reconciledAt: releasedAt, observedBookingId: bookingId } });
  Object.assign(record.lk1.target, { category: 'GAME', stationId: 'fixture-station' });
  record.lk1.fingerprint = helperValues.lk1Fingerprint(ctx, record.lk1);
  record.lk1.decision.benefit = { kind: 'PERCENT_DISCOUNT', finalPriceMinor: amount };
  Object.assign(record.lk1, { transactionId: 'fixture-transaction', transactionAttemptedAt: '2026-09-11T11:00:00.000Z',
    checkout: { transactionId: 'fixture-transaction', toPayMinor: amount, paymentUrl: 'https://fixture.invalid/checkout' },
    transactionIntent: { actorClientId: ctx.actorClientId, bookingId, studioId: 'fixture-station',
      productId: 'fixture-product', chargeMinor: amount } });
  const txn = { id: 'fixture-transaction', status: 'UNPAID', toPay: amount, clientId: ctx.actorClientId,
    products: [{ id: 'fixture-product', paymentBookingIds: [bookingId] }], paymentDate: null,
    cardPaymentInfo: { status: 'REJECTED', declineOutcome: 'EXPIRED' } };
  const page = { number: 0, last: true, totalElements: 1, content: [
    { id: bookingId, client: { id: ctx.actorClientId }, isCancelled: true, paymentType: 'ON_PLACE', clientSubscriptionId: null },
  ] };
  return { ctx, record, txn, page };
}

function replyToGet(out, payload, overrides = {}) {
  assert.equal(out.output, 0);
  assert.equal(out.msg.method, 'GET');
  return run({ ...out.msg, responseUrl: out.msg.url, statusCode: 200, payload, ...overrides });
}

const saved = { acknowledged: true, matchedCount: 1, modifiedCount: 1 };

test('expired game checkout is reconciled with fresh terminal payment after the booking read and one audited CAS before offering the same successor on replay', () => {
  const { ctx, record, txn, page } = expiredGameCheckout();
  const before = structuredClone(record);
  const transaction = run({ _subscriptionBooking: ctx, payload: [record] });
  assert.match(transaction.msg.url, /\/transactions\/fixture-transaction$/);
  const booking = replyToGet(transaction, txn);
  assert.match(booking.msg.url, /\/exercises\/fixture-exercise\/bookings\?showCancelled=true&page=0&size=200$/);
  const finalRead = replyToGet(booking, page);
  assert.match(finalRead.msg.url, /\/transactions\/fixture-transaction$/);
  const write = replyToGet(finalRead, txn);
  assert.equal(write.output, 3);
  const [query, change, options] = write.msg.payload;
  assert.deepEqual(query, { _id: record._id, $expr: { $eq: ['$$ROOT', { $literal: before }] } });
  assert.deepEqual(options, { writeConcern: { w: 'majority', j: true } });
  assert.deepEqual(Object.keys(change.$set), ['lk1.gameExpiredCheckout']);
  const proof = change.$set['lk1.gameExpiredCheckout'];
  assert.equal(proof.bookingState, 'CANCELLED');
  assert.equal(proof.transactionState, 'UNPAID_EXPIRED');
  assert.equal(proof.bookingId, record.bookingId);
  assert.equal(proof.transactionId, txn.id);
  assert.equal(proof.amountMinor, txn.toPay);
  assert.deepEqual(record, before);

  const readBack = run({ ...write.msg, payload: saved });
  assert.equal(readBack.output, 1);
  assert.deepEqual(readBack.msg.payload, { _id: record._id });
  const withProof = { ...record, lk1: { ...record.lk1, gameExpiredCheckout: proof } };
  const offered = run({ ...readBack.msg, payload: [withProof] });
  assert.equal(offered.status, 409);
  assert.equal(offered.details.code, 'SUBSCRIPTION_BOOKING_RELEASED');
  assert.equal(offered.details.nextOperationId, `${base}:rejoin:1`);
  assert.deepEqual(run({ _subscriptionBooking: { ...ctx }, payload: [withProof] }), offered);

  const child = { ...ctx, step: 'lk1_ingress_operation_find', operationId: offered.details.nextOperationId };
  const predecessor = run({ _subscriptionBooking: child, payload: [] });
  assert.equal(predecessor.output, 1);
  const accepted = run({ ...predecessor.msg, payload: [withProof] });
  assert.equal(accepted.fresh, true);
  assert.equal(accepted.msg._subscriptionBooking.lk1Rejoin.bookingId, record.bookingId);
  assert.equal(accepted.msg._subscriptionBooking.lk1, undefined);
});

test('an active, mismatched, paid or nonterminal checkout cannot authorize a game successor', () => {
  for (const changes of [
    { status: 'PAID' }, { status: 'REFUND' }, { cardPaymentInfo: { status: 'NEW' } },
    { cardPaymentInfo: { status: 'REJECTED', declineOutcome: 'OTHER' } },
    { id: 'other' }, { clientId: 'other' }, { toPay: 875 }, { deposit: 1 }, { possibleDoublePayment: true },
    { receipts: [{ status: 'paid' }] }, { receipts: [{ status: 'new', fiscalDocumentNumber: 'fixture' }] },
    { transactionRefunds: [{}] }, { receiptPending: true }, { paidAmountMinor: 87500 }, { paid: true },
    { paymentAttempts: [{ status: 'PAID' }] }, { cardPaymentStatus: { status: 'AUTHORIZED' } }, { currency: 'other' },
    { exerciseId: 'other' },
    { products: [{ id: 'fixture-product', paymentBookingIds: ['other'] }] },
    { products: [{ id: 'other-product', paymentBookingIds: ['fixture-booking'] }] },
  ]) {
    const { ctx, record, txn } = expiredGameCheckout();
    const out = replyToGet(run({ _subscriptionBooking: ctx, payload: [record] }), { ...txn, ...changes });
    assert.equal(out.details?.code, 'LK1_RELEASE_RECONCILIATION_REQUIRED', JSON.stringify(changes));
  }
  for (const changes of [{ responseUrl: undefined }, { method: 'POST' }, { statusCode: 503 }, { error: true }]) {
    const { ctx, record, txn } = expiredGameCheckout();
    assert.equal(replyToGet(run({ _subscriptionBooking: ctx, payload: [record] }), txn, changes).state, 'PENDING_CONFIRMATION');
  }
  const { ctx, record } = expiredGameCheckout();
  assert.equal(run({ _subscriptionBooking: ctx, payload: [record], noServiceToken: true }).status, 503);
});

test('an incomplete, active, unmatched or ambiguous booking list preserves the reconciliation block', () => {
  for (const mutate of [
    p => { p.last = false; }, p => { p.totalElements = 2; }, p => { p.number = 1; },
    p => { p.content[0].isCancelled = false; }, p => { p.content[0].client.id = 'other'; },
    p => { p.content[0].clientSubscriptionId = 'other'; }, p => { p.content[0].id = 'other'; },
    p => { p.content.push(p.content[0]); p.totalElements = 2; },
    p => { p.content.push({ ...p.content[0], id: 'new-booking', isCancelled: false }); p.totalElements = 2; },
  ]) {
    const { ctx, record, txn, page } = expiredGameCheckout();
    mutate(page);
    const booking = replyToGet(run({ _subscriptionBooking: ctx, payload: [record] }), txn);
    assert.equal(replyToGet(booking, page).details?.code, 'LK1_RELEASE_RECONCILIATION_REQUIRED');
  }
});

test('an unknown or lost proof write and a guessed successor cannot advance the game operation', () => {
  for (const ack of [{}, { ...saved, modifiedCount: 0, matchedCount: 0 }, { ...saved, writeConcernError: {} }]) {
    const { ctx, record, txn, page } = expiredGameCheckout();
    const booking = replyToGet(run({ _subscriptionBooking: ctx, payload: [record] }), txn);
    const write = replyToGet(replyToGet(booking, page), txn);
    assert.equal(run({ ...write.msg, payload: ack }).details?.code, 'LK1_RELEASE_RECONCILIATION_REQUIRED');
  }
  const { ctx, record } = expiredGameCheckout();
  ctx.operationId = `${base}:rejoin:1`;
  ctx.step = 'lk1_rejoin_predecessor_find';
  assert.equal(run({ _subscriptionBooking: ctx, payload: [record] }).details?.code, 'LK1_RELEASE_RECONCILIATION_REQUIRED');
  record.lk1.gameExpiredCheckout = { schemaVersion: 1, bookingId: record.bookingId,
    transactionId: 'different-transaction', amountMinor: record.lk1.checkout.toPayMinor, verifiedAt: record.releasedAt };
  assert.equal(run({ _subscriptionBooking: ctx, payload: [record] }).details?.code, 'LK1_RELEASE_RECONCILIATION_REQUIRED');
});

test('a later payment or active booking on a later page blocks the write', () => {
  const { ctx, record, txn, page } = expiredGameCheckout();
  const booking = replyToGet(run({ _subscriptionBooking: ctx, payload: [record] }), txn);
  const firstPage = { number: 0, last: false, totalElements: 201, content: [page.content[0],
    ...Array.from({ length: 199 }, (_, i) => ({ id: `other-${i}`, clientId: 'other', isCancelled: false })),
  ] };
  const page2 = replyToGet(booking, firstPage);
  assert.match(page2.msg.url, /page=1&size=200$/);
  const finalRead = replyToGet(page2, { number: 1, last: true, totalElements: 201,
    content: [{ id: 'other-200', clientId: 'other', isCancelled: false }],
  });
  assert.equal(replyToGet(finalRead, { ...txn, status: 'PAID' }).details?.code, 'LK1_RELEASE_RECONCILIATION_REQUIRED');

  const nextBooking = replyToGet(run({ _subscriptionBooking: { ...ctx, step: 'lk1_ingress_operation_find' }, payload: [record] }), txn);
  const anotherPage2 = replyToGet(nextBooking, firstPage);
  assert.equal(replyToGet(anotherPage2, { number: 1, last: true, totalElements: 201,
    content: [{ id: 'competing', clientId: ctx.actorClientId, isCancelled: false }],
  }).details?.code, 'LK1_RELEASE_RECONCILIATION_REQUIRED');
});

function completedGameLeave() {
  const fixture = expiredGameCheckout();
  const { ctx, record } = fixture;
  const gameId = 'fixture-game';
  const operationId = 'fixture-leave';
  delete record.releaseReason;
  delete record.reconciliation;
  Object.assign(record, { releaseSource: 'GAME_LEAVE', releaseOperationId: operationId,
    releaseBookingId: record.bookingId, releasedBookingIds: [record.bookingId] });
  const leave = {
    _id: gameId + ':' + operationId, gameId, operationId, tenantKey: record.tenantKey,
    actorClientId: record.actorClientId, targetClientId: record.actorClientId, exerciseId: record.exerciseId,
    mode: 'SELF', source: 'LK', reason: 'PLAYER_LEFT', state: 'DONE', outcome: 'REMOVED',
    vivaVerification: 'active_absent_history_cancelled', vivaConfirmedAt: '2026-09-11T11:59:59Z',
    lkAppliedAt: '2026-09-11T12:00:00.010Z', doneAt: '2026-09-11T12:00:00.015Z',
    dailyLimitReleaseOutcome: 'RELEASED', dailyLimitOperationKey: record._id,
    dailyLimitReleasedAt: '2026-09-11T12:00:00.009Z', bookingIds: [record.bookingId], subscriptionReturnState: null,
  };
  return { ...fixture, leave, message: { _subscriptionBooking: ctx, _splitCtx: { gameId }, payload: [record] } };
}

test('ordinary leave checks the exact completed leave before reconciling its expired checkout and opening one successor', () => {
  const { ctx, record, txn, page, leave, message } = completedGameLeave();
  const lookup = run(message);
  assert.equal(lookup.output, 7);
  assert.deepEqual(lookup.msg.payload, { _id: leave._id });

  const legacyLeave = { ...leave };
  delete legacyLeave.tenantKey;
  const firstTxnRead = run({ ...lookup.msg, payload: [legacyLeave] });
  assert.match(firstTxnRead.msg.url, /\/transactions\/fixture-transaction$/);
  const bookingRead = replyToGet(firstTxnRead, txn);
  const finalTxnRead = replyToGet(bookingRead, page);
  const write = replyToGet(finalTxnRead, txn);
  assert.equal(write.output, 3);
  const [filter, change, writeOptions] = write.msg.payload;
  const proof = change.$set['lk1.gameExpiredCheckout'];
  assert.equal(proof.schemaVersion, 2);
  assert.equal(proof.leaveOperationKey, leave._id);
  assert.equal(proof.bookingId, record.bookingId);
  assert.equal(proof.transactionId, txn.id);
  assert.deepEqual(filter, { _id: record._id, $expr: { $eq: ['$$ROOT', { $literal: record }] } });
  assert.deepEqual(writeOptions, { writeConcern: { w: 'majority', j: true } });

  const withProof = { ...record, lk1: { ...record.lk1, gameExpiredCheckout: proof } };
  const reread = run({ ...write.msg, payload: saved });
  const offered = run({ ...reread.msg, payload: [withProof] });
  assert.equal(offered.status, 409);
  assert.equal(offered.details.nextOperationId, base + ':rejoin:1');

  const childContext = () => ({ ...ctx, step: 'lk1_rejoin_predecessor_find', operationId: offered.details.nextOperationId });
  const child = run({ ...message, _subscriptionBooking: childContext(), payload: [withProof] });
  assert.equal(child.fresh, true);
  assert.equal(child.msg._subscriptionBooking.lk1Rejoin.bookingId, record.bookingId);
  const wrongGame = run({ ...message, _splitCtx: { gameId: 'other' },
    _subscriptionBooking: childContext(), payload: [withProof] });
  assert.equal(wrongGame.details.code, 'LK1_RELEASE_RECONCILIATION_REQUIRED');
  const unrelatedSchema = { ...withProof, lk1: { ...withProof.lk1, gameExpiredCheckout: { ...proof, schemaVersion: 1 } } };
  assert.equal(run({ ...message, _subscriptionBooking: childContext(), payload: [unrelatedSchema] }).status, 202);
});

test('missing, incomplete, unbound or superseded leave cannot start checkout reconciliation', () => {
  const mutations = [
    { mode: 'STAFF_TARGET' }, { state: 'STARTED' }, { outcome: 'REJOIN_PRESERVED' },
    { targetClientId: 'other' }, { actorClientId: 'other' }, { gameId: 'other' },
    { exerciseId: 'other' }, { tenantKey: 'other' }, { operationId: 'other' },
    { bookingIds: ['other'] }, { bookingIds: ['fixture-booking', 'other'] },
    { dailyLimitOperationKey: 'other' }, { dailyLimitReleaseOutcome: 'NOT_APPLICABLE' },
    { vivaVerification: 'unverified' }, { vivaConfirmedAt: null }, { doneAt: null },
    { subscriptionReturnState: 'RETURN_PENDING' },
  ];
  for (const change of mutations) {
    const { leave, message } = completedGameLeave();
    const lookup = run(message);
    const out = run({ ...lookup.msg, payload: [{ ...leave, ...change }] });
    assert.equal(out.details?.code, 'LK1_RELEASE_RECONCILIATION_REQUIRED', JSON.stringify(change));
  }
  for (const reply of [{ payload: [] }, { error: true, payload: [] }]) {
    const lookup = run(completedGameLeave().message);
    assert.equal(run({ ...lookup.msg, ...reply }).status, 202);
  }
  const { message } = completedGameLeave();
  assert.equal(run({ ...message, _splitCtx: undefined }).status, 202);
});

test('leave that recovered after its release ACK was lost must identify the same original release', () => {
  const { record, leave, message } = completedGameLeave();
  const lookup = run(message);
  const recovered = { ...leave, dailyLimitReleaseOutcome: 'ALREADY_RELEASED', dailyLimitReleasedAt: record.releasedAt };
  const transaction = run({ ...lookup.msg, payload: [recovered] });
  assert.equal(transaction.output, 0);
  assert.match(transaction.msg.url, /\/transactions\/fixture-transaction$/);

  const other = completedGameLeave();
  const otherLookup = run(other.message);
  const stale = { ...other.leave, dailyLimitReleaseOutcome: 'ALREADY_RELEASED' };
  const blocked = run({ ...otherLookup.msg, payload: [stale] });
  assert.equal(blocked.details.code, 'LK1_RELEASE_RECONCILIATION_REQUIRED');
});

test('a completed leave cannot override active booking, uncertain checkout or a paid final read', () => {
  const cases = [
    { stage: 'first', transaction: { cardPaymentInfo: { status: 'NEW' } } },
    { stage: 'booking', booking: { isCancelled: false } },
    { stage: 'booking', booking: { receipts: [{ status: 'paid' }] } },
    { stage: 'booking', booking: { amountDue: { paidKopecks: 2000 } } },
    { stage: 'booking', booking: { amountDue: { refundedKopecks: 2000 } } },
    { stage: 'booking', booking: { oneTimeRefundMethod: 'CURRENCY' } },
    { stage: 'booking', booking: { transactionId: 'other-transaction' } },
    { stage: 'booking', booking: { bookingSettlement: {} } },
    { stage: 'final', transaction: { status: 'PAID', paymentDate: '2026-09-11T13:00:00Z' } },
  ];
  for (const scenario of cases) {
    const { message, txn, page, leave } = completedGameLeave();
    const txnRead = run({ ...run(message).msg, payload: [leave] });
    const first = replyToGet(txnRead, { ...txn, ...(scenario.stage === 'first' && scenario.transaction) });
    let outcome = first;
    if (scenario.stage !== 'first') {
      if (scenario.stage === 'booking') Object.assign(page.content[0], scenario.booking);
      outcome = replyToGet(first, page);
      if (scenario.stage === 'final') outcome = replyToGet(outcome, { ...txn, ...scenario.transaction });
    }
    assert.equal(outcome.details.code, 'LK1_RELEASE_RECONCILIATION_REQUIRED', scenario.stage);
  }
});
