import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { beginVisitCheck, checkLeaveVisits, fullVisitReturn, leaveEvidence, routeVisitLookup } from '../lib/splitLeaveVisitGuard.mjs';
import { composeSplitLeaveVisitGuard } from '../lib/splitLeaveVisitRelease.mjs';

const context = extra => ({
  mode: 'SELF', actorClientId: 'player', targetClientId: 'player', exerciseId: 'session',
  operationId: 'attempt', gameId: 'game', operationKey: 'game:attempt', claimToken: 'first',
  initialBookingIds: ['seat'], membershipVersion: 'version', upstreamAuthHeader: 'fixture',
  step: 'start_cancel', bookingResults: [], ...extra,
});
const active = { id: 'seat', clientId: 'player', exerciseId: 'session', clientSubscriptionId: 'pass' };
const owner = { clientSubscriptionId: 'pass', visitsLeft: 0, bookings: [active] };
const service = { cancellationOptions: { subscription: { available: true } } };
const evidenceApi = {
  bookingId: r => r.id, instanceId: r => r.clientSubscriptionId, subscriptionId: r => r.clientSubscriptionId,
  cancelled: r => !!r.isCancelled, complete: Array.isArray, rows: v => v,
};
const graphPath = process.env.LK_SPLIT_LEAVE_VISIT_FLOW;
const graph = graphPath && JSON.parse(composeSplitLeaveVisitGuard(readFileSync(graphPath)).candidateBytes);
const compile = id => graph && new Function('msg', 'global', 'env', 'node', graph.find(n => n.id === id).func);
const start = compile('lk_split_leave_operation_start_build_20260801');
const route = compile('lk_split_leave_operation_route_20260801');
const provider = compile('9878400d518ebcbd');
const globals = { get: () => 'fixture' };

test('only an exact local replay skips the read-only admission path', () => {
  const ctx = context(), msg = {};
  assert.equal(beginVisitCheck(ctx, ['seat'], msg), 'lookup');
  assert.deepEqual(msg.payload, { _id: ctx.operationKey });
  assert.equal(routeVisitLookup(ctx, { payload: [{ ...ctx, _id: ctx.operationKey }] }), 'resume');
  for (const payload of [null, [{}], [{}, {}], [{ ...ctx, _id: ctx.operationKey, membershipVersion: 'old' }]]) {
    assert.equal(routeVisitLookup(ctx, { payload }), 'reject');
  }
  assert.equal(beginVisitCheck(context({ mode: 'ORGANIZER_TARGET' }), ['seat'], {}), 'continue');
  assert.equal(beginVisitCheck(context({ mode: 'STAFF_TARGET', requestedRefundMethod: 'NONE' }), ['seat'], {}), 'continue');
  assert.equal(beginVisitCheck(context({ vivaTargetMode: 'NONE' }), [], {}), 'continue');
  assert.equal(beginVisitCheck(context(), ['seat', 'SEAT'], {}), 'reject');
});

test('missing, zero, fractional, boolean and conflicting counts cannot authorize a return', () => {
  const e = leaveEvidence(context(), evidenceApi);
  assert.equal(e.count({}), null);
  for (const count of [false, true, 0, -1, 0.1, '1.0', '01', [], 2 ** 53]) assert.equal(e.count({ count }), false);
  assert.equal(e.count({ count: 1, visitCount: 2 }), false);
  assert.equal(e.count({ visitsCount: '2', count: 2 }), 2);
  assert.equal(e.validSubscription([owner], 'seat', 2, 'pass'), 'pass');
  for (const diff of [{ bookingId: 'other' }, { visitConfirmed: true }, { isFamilyBooking: true },
    { isGroupBooking: true }, { client: { id: 'other' } }, { exercise: { id: 'other' } },
    { isCancelled: true }, { count: 1 }, { clientSubId: 'other' }]) {
    assert.equal(e.validSubscription([{ ...owner, bookings: [{ ...active, ...diff }] }], 'seat', 2, 'pass'), null);
  }
  for (const diff of [{ clientId: 'other' }, { visitsLeft: null }, { subscriptionId: 'other' },
    { bookings: [active, active] }, { bookings: [] }]) {
    assert.equal(e.validSubscription([{ ...owner, ...diff }], 'seat', 2, 'pass'), null);
  }
});

function run(responses, extra = {}) {
  const ctx = context(extra), msg = { _splitLeaveCtx: ctx, req: { body: { subscriptionVisitCount: 1 } } };
  const entry = () => {
    if (graph) return start(msg);
    const result = beginVisitCheck(ctx, ctx.initialBookingIds, msg);
    if (result === 'lookup') return [null, null, msg];
    assert.equal(result, 'continue');
    return [msg];
  };
  assert.equal(entry()[2], msg);
  msg.payload = [];
  if (graph) assert.equal(route(msg)[5], msg);
  else assert.equal(routeVisitLookup(ctx, msg), 'check');
  const api = {
    ...evidenceApi, evidence: leaveEvidence(ctx, evidenceApi), activeUrl: '/active', historyUrl: '/history',
    optionsUrl: () => '/cancel', subscriptionsUrl: '/subscriptions', serviceHeader: () => 'fixture',
    clientId: r => r.clientId, exerciseId: r => r.exerciseId,
    resolveOptions: p => p === service ? { refundMethod: 'SERVICE' } : null,
    upstream: (c, method, url) => [Object.assign(msg, { method, url })],
    fail: (c, statusCode, state, message, code) => [null, Object.assign(msg, { statusCode, payload: { state, code } })],
  };
  const step = () => graph ? provider(msg, globals) : checkLeaveVisits(ctx, msg, api);
  let ports = step();
  for (const payload of responses) {
    assert.equal(ports[0], msg);
    assert.equal(msg.method, 'GET');
    assert.equal(msg.followRedirects, false);
    Object.assign(msg, { payload, statusCode: 200, responseUrl: msg.url });
    ports = step();
  }
  if (ports[1]) {
    assert.equal(ports[0], null);
    assert.equal(ports[6], undefined);
    assert.equal(msg.statusCode, 409);
    assert.ok(!msg.headers?.Authorization);
    return msg;
  }
  assert.equal(ports[6], msg);
  assert.equal(entry()[0], msg);
  assert.ok(!ctx.visitAdmission);
  return msg;
}

test('no STARTED, dispatch or roster lock if service quantity is unknown', () => {
  for (const extra of [{}, { mode: 'STAFF_TARGET', requestedRefundMethod: 'SERVICE' }]) {
    const msg = run([[active], service], extra);
    assert.equal(msg.payload.code, 'NEEDS_VISIT_COUNT');
    if (graph && extra.mode) assert.equal(msg.payload.visitAction, 'RETURN_VISIT');
  }
  for (const payload of [[active, active], [{ ...active, clientId: 'other' }], { content: [active], last: false }]) {
    assert.equal(run([payload]).statusCode, 409);
  }
  assert.equal(run([[], []]).statusCode, 409);
  assert.equal(run([[active], service], { subscriptionVisitCount: -1 }).statusCode, 409);
  assert.equal(run([[{ ...active, count: 1 }], service], { subscriptionVisitCount: 2 }).statusCode, 409);
  assert.equal(run([[active, { ...active, id: 'two' }], service], { initialBookingIds: ['seat', 'two'] }).statusCode, 409);
});

test('matching Viva or LK proof admits the exact booking once', () => {
  for (const local of [null, 2]) {
    const row = local ? active : { ...active, count: 2 };
    const msg = run([[row], service, [owner]], { subscriptionVisitCount: local });
    assert.equal(msg._splitLeaveCtx.subscriptionVisitCount, 2);
    assert.equal(msg._splitLeaveCtx.requestedRefundMethod, 'SERVICE');
    if (graph) assert.equal(msg.payload[1].$setOnInsert.subscriptionVisitCount, 2);
    assert.equal(run([[row], service, [{ ...owner, bookings: [{ ...active, count: 1 }] }]],
      { subscriptionVisitCount: local }).statusCode, 409);
  }
  run([[], [{ ...active, isCancelled: true }]]);
  const rows = [{ ...active, count: 2 }, { ...active, id: 'two', count: 2 }];
  const pass = [{ ...owner, bookings: rows }];
  run([rows, service, pass, service, pass], { initialBookingIds: ['seat', 'two'] });
  assert.equal(run([[rows[0], { ...active, id: 'two' }], service, pass, service],
    { initialBookingIds: ['seat', 'two'] }).payload.code, 'NEEDS_VISIT_COUNT');
  assert.equal(run([[{ ...active, visitConfirmed: true }], service]).payload.code, 'NEEDS_VISIT_COUNT');
});

test('the exact live graph keeps refund priority, excludes concurrent claims and rechecks before dispatch',
  { skip: !graph }, () => {
    for (const [option, expected] of [['money', 'CURRENCY'], ['deposit', 'DEPOSIT'], ['cancellationOnly', 'NONE']]) {
      const msg = run([[active], { cancellationOptions: { [option]: { available: true } } }]);
      assert.equal(msg.payload[1].$setOnInsert.requestedRefundMethod, expected);
    }
    const msg = run([[{ ...active, count: 2 }], service, [owner]]);
    const record = msg.payload[1].$setOnInsert;
    const competing = { _splitLeaveCtx: context({ claimToken: 'other', subscriptionVisitCount: 1 }), payload: [record] };
    assert.equal(route(competing)[2].statusCode, 202);
    msg.payload = [record];
    assert.equal(route(msg)[0], msg);
    assert.equal(provider(msg, globals)[0].method, 'GET');
    const reply = payload => provider({ ...msg, statusCode: 200, payload }, globals);
    assert.equal(reply([{ ...active, count: 2 }])[0].method, 'GET');
    const changed = structuredClone(msg);
    changed.payload = { cancellationOptions: { ...service.cancellationOptions, money: { available: true } } };
    changed.statusCode = 200;
    assert.equal(provider(changed, globals)[1].statusCode, 409);
    assert.equal(reply(service)[0].method, 'GET');
    for (const backgroundStartedRecovery of [true, false]) {
      const snapshot = structuredClone(msg);
      snapshot._splitLeaveCtx.backgroundStartedRecovery = backgroundStartedRecovery;
      snapshot.statusCode = 200;
      snapshot.payload = [{ ...owner, bookings: [{ ...active, count: 1 }] }];
      assert.equal(provider(snapshot, globals)[1].statusCode, 409);
    }
    assert.equal(reply([owner])[0].method, 'DELETE');
  });

test('two cancellations require two returns even if both saw the same balance', () => {
  const ctx = context({ initialBookingIds: ['one', 'two'], clientSubscriptionId: 'pass',
    requestedRefundMethod: 'SERVICE', step: 'verify_subscription_return' });
  const checks = ctx.initialBookingIds.map(bookingId => ({
    bookingId, visitsLeftBefore: 8, clientSubscriptionId: 'pass', expectedReturnCount: 1,
  }));
  for (const [proof, visitsLeft, expected] of [[checks, 9, false], [checks, 10, true],
    [checks.slice(1), 10, false], [[checks[0], checks[0]], 10, false]]) {
    assert.equal(fullVisitReturn(ctx, proof, visitsLeft), expected);
    if (graph) {
      const current = { ...ctx, subscriptionReturnChecks: proof };
      provider({ _splitLeaveCtx: current, statusCode: 200, payload: [{ ...owner, bookings: [], visitsLeft }] }, globals);
      assert.equal(current.subscriptionReturnState, expected ? 'RETURN_VERIFIED' : 'RETURN_PENDING');
    }
  }
});
