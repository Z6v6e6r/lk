import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { organizerOwner, organizerSnapshot, organizerBooking, organizerCurrent, planLegacyAdmission, organizerRouter } from '../nodered_organizer_handoff_nodes/organizer_return.mjs';
import { composeOrganizerReturn, pairOrganizerWorker } from '../patch_nodered_organizer_return.mjs';

const game = { id: 'game', updatedAt: '2026-01-01T10:00:00Z', organizer: { id: 'actor' },
  participants: [{ id: 'actor' }, { id: 'member', status: 'CONFIRMED' }],
  booking: { vivaExerciseId: 'event' }, metadata: { splitPayment: { vivaExerciseId: 'event', payments: [] } } };
const booking = { id: 'current', client: { id: 'member' }, exerciseId: 'event', clientSubscriptionId: 'pass',
  paymentType: 'SUBSCRIPTION', isCancelled: false, cancelled: false };
const other = { ...booking, id: 'other', exerciseId: 'other-event' };
const op = { _id: 'owner', operationId: 'original', actorClientId: 'member', bookingId: 'current', upstreamBookingId: 'current',
  state: 'CONFIRMED', confirmedAt: game.updatedAt, category: 'open_game', tenantKey: 'iSkq6G', exerciseId: 'event',
  planKey: 'friendship', limitMode: 'shared_day', clientSubscriptionId: 'pass' };
const page = (...content) => ({ content, totalElements: content.length, last: true });
const before = () => page({ product: { id: 'product' }, subscriptionId: 'pass', variant: 'BY_VISITS', visitsTotal: 7, visitsLeft: 5,
  status: 'ACTIVE', bookings: structuredClone([booking, other]) });
const after = () => page({ ...before().content[0], visitsLeft: 6, bookings: [other] });
const ctx = { mode: 'ORGANIZER_TARGET', initialBookingIds: ['current'], actorClientId: 'actor',
  targetClientId: 'member', gameId: 'game', exerciseId: 'event' };
ctx.organizerAdmission = { updatedAt: game.updatedAt, owner: organizerOwner(ctx, [op]), discovered: true };

test('only an exact confirmed booking can supply the missing subscription count', () => {
  assert.equal(ctx.organizerAdmission.owner.subscription, 'pass');
  assert.equal(organizerOwner(ctx, [op, op]), null);
  for (const change of [{ actorClientId: 'foreign' }, { exerciseId: 'other' }, { state: 'RELEASED' },
    { planKey: 'unknown' }, { upstreamBookingId: 'different' }, { lk1: { decision: { subscriptionVisitCount: 0 } } },
    { transactionId: 'payment' }, { managedEntitlementOperationId: 'managed' }, { visitJob: {} },
    { lk1: { decision: { subscriptionVisitCount: 1, benefit: { finalPriceMinor: 500 } } } }]) {
    assert.equal(organizerOwner(ctx, [{ ...op, ...change }]), null);
  }
  assert.ok(organizerCurrent(ctx, game));
  assert.ok(!organizerCurrent(ctx, { ...game, organizer: { id: 'other' } }));
  assert.ok(!organizerCurrent(ctx, { ...game, updatedAt: 'different' }));
  assert.ok(!organizerBooking({ ...booking, clientId: 'other' }, ctx, false));
  assert.ok(!organizerBooking({ ...booking, cancelled: true }, ctx, false));
});

test('one visit requires a complete balanced ledger and no competing usage', () => {
  const prior = organizerSnapshot(before(), ctx, false);
  assert.equal(prior.left, 5);
  assert.deepEqual(organizerSnapshot(after(), ctx, true), { ...prior, left: 6 });
  for (const alter of [s => s.visitsLeft--, s => s.bookings.pop(), s => s.bookings[1].id = 'current',
    s => s.bookings[0].count = 2, s => s.bookings[0].client.id = 'foreign', s => s.bookings[0].isFamilyBooking = true,
    s => s.bookings[0].freeVisitId = 'free', s => s.bookings[0].clientSubscriptionId = 'other',
    s => s.bookings[1].exerciseId = 'event', s => s.variant = 'UNLIMITED']) {
    const p = before(); alter(p.content[0]); assert.equal(organizerSnapshot(p, ctx, false), null);
  }
  assert.equal(organizerSnapshot({ ...before(), last: false }, ctx, false), null);
  assert.equal(organizerSnapshot(before(), ctx, true), null);
  assert.throws(() => composeOrganizerReturn(Buffer.from('[]')), /drift/);
});

const input = process.env.ORGANIZER_RETURN_SOURCE;
const graph = input && JSON.parse(composeOrganizerReturn(fs.readFileSync(input)).candidateBytes);
const leave = key => 'lk_split_leave_' + key + '_20260801';
const router = '9878400d518ebcbd';
function call(id, m) {
  const fn = graph.find(n => n.id === id || n.id === leave(id));
  return new Function('msg', 'global', 'node', fn.func)(m, { get: () => 'fixture' }, { warn() {} });
}
const ack = () => ({ acknowledged: true, matchedCount: 1, modifiedCount: 1 });
function send(m, payload, status = 200) {
  Object.assign(m, { payload, statusCode: status, responseUrl: m.url });
  return call(router, m);
}
function prepare() {
  const m = { _splitLeaveCtx: { step: 'authorize_leave', mode: 'ORGANIZER_TARGET', gameId: 'game',
    actorClientId: 'actor', legacyRequestedClientId: 'member', legacyRequestedBookingIds: ['untrusted'],
    claimToken: 'claim', operationId: 'input' }, payload: [structuredClone(game)] };
  assert.ok(call('7c280001a0c1e015', m)[3]);
  assert.ok(call(router, m)[0]);
  assert.ok(send(m, page(booking))[4]);
  const start = () => {
    call('cancellation_sync_20261114_count_prepare', m);
    m.payload = [op]; call('cancellation_sync_20261114_count_resolve', m);
    assert.ok(call('operation_start_build', m)[0]);
    return m.payload;
  };
  const doc = structuredClone(start()[1].$setOnInsert);
  assert.equal(doc.organizerAdmission.owner.subscription, 'pass');
  m.payload = [doc]; assert.ok(call('operation_route', m)[0]);
  assert.ok(call('organizer_handoff_20260913_provider', m)[1]);
  assert.ok(call(router, m)[0]);
  assert.ok(send(m, page({ ...booking, exerciseId: undefined }))[0]);
  assert.equal(m.method, 'GET');
  assert.ok(send(m, { bookingId: 'current', cancellationOptions: { subscription: { available: true } } })[0]);
  assert.ok(send(m, before())[4]);
  const [filter, patch, options] = start();
  assert.equal(filter.claimToken, doc.claimToken);
  assert.deepEqual(filter.organizerIntent, { $exists: false });
  assert.equal(options.writeConcern.w, 'majority');
  Object.assign(doc, structuredClone(patch.$set));
  return { m, doc };
}
function dispatch(m, doc) {
  m.payload = ack(); assert.ok(call('operation_find_build', m)[0]);
  m.payload = [structuredClone(doc)]; assert.ok(call('operation_route', m)[0]);
  call('organizer_handoff_20260913_provider', m);
  m.payload = [structuredClone(m._splitLeaveCtx.game)];
  assert.ok(call('organizer_handoff_20260913_provider_build', m)[0]);
  m.payload = ack(); call('organizer_handoff_20260913_provider_ack', m);
  assert.ok(call(router, m)[0]);
  assert.equal(m.method, 'PUT');
  assert.deepEqual(m.payload, { refundMethod: 'SERVICE', cancelExercise: false });
  assert.match(m.url, /clients\/member\/bookings\/current\/cancel$/);
}
function verify(m, balance) {
  assert.equal(m.method, 'GET');
  assert.ok(send(m, page())[0]);
  assert.equal(m.method, 'GET');
  assert.ok(send(m, page({ ...booking, isCancelled: true, cancelled: true }))[0]);
  assert.equal(m.method, 'GET');
  return send(m, balance);
}

test('pinned production functions go from discovery to a single CAS and exact credit before roster removal', { skip: !input }, () => {
  const { m, doc } = prepare(); dispatch(m, doc);
  assert.ok(send(m, {}, 504)[0]);
  assert.ok(verify(m, after())[3]);
  assert.equal(m._splitLeaveCtx.subscriptionReturnState, 'RETURN_VERIFIED');
  call('operation_viva_build', m);
  assert.deepEqual(m.payload[0].organizerIntent, doc.organizerIntent);
  m.payload = ack(); assert.ok(call('operation_viva_ack', m)[0]);
  m.payload = [op]; assert.ok(call('lk_split_leave_daily_limit_route_20260811', m)[0]);
  assert.equal(m.payload[0].bookingId, 'current');
  m.payload = ack(); call('lk_split_leave_daily_limit_ack_20260811', m);
  assert.ok(call('game_update_build', m)[0]);
  assert.deepEqual(m.payload[1].$set.participants, [game.participants[0]]);
  assert.equal(m.payload[0]['membershipMutation.operationKey'], doc._id);
  m.payload = ack(); call('game_ack', m);
  m.payload = [{ ...game, participants: [game.participants[0]] }]; call('generation_fence', m);
  call('operation_done_build', m);
  assert.equal(m.payload[1].$set.state, 'DONE');
});

test('no effect after lost CAS or altered receipt. A restart can only read the original result', { skip: !input }, () => {
  const { doc, m } = prepare();
  for (const payload of [{ ...ack(), modifiedCount: 0 }, { ...ack(), acknowledged: false }]) {
    const copy = structuredClone(m); copy.payload = payload;
    assert.equal(call('operation_find_build', copy)[0], null);
  }
  const changed = structuredClone(m); changed.payload = ack(); call('operation_find_build', changed);
  changed.payload = [{ ...doc, claimToken: 'lost' }];
  assert.equal(call('operation_route', changed)[0], null);
  dispatch(m, doc);
  send(m, {}, 200);
  assert.ok(verify(m, before())[1]); assert.equal(m.payload.state, 'IN_PROGRESS'); assert.equal(m.payload.ok, true);
  const retry = { payload: [doc] };
  assert.ok(call('retry_select', retry)[0]);
  assert.deepEqual(retry.payload[0].organizerIntent, doc.organizerIntent);
  retry.payload = [{ ...game, membershipMutation: { operationKey: doc._id } }];
  assert.ok(call('retry_hydrate', retry)[1]);
  assert.ok(call(router, retry)[0]);
  const stale = structuredClone(retry);
  assert.equal(send(stale, page(booking))[0], null);
  assert.notEqual(stale.method, 'PUT');
  assert.ok(verify(retry, after())[3]);
  const changedUse = after(); changedUse.content[0].bookings = [{ ...other, id: 'replaced' }];
  const again = structuredClone(retry);
  again._splitLeaveCtx.step = 'organizer_after';
  assert.equal(send(again, changedUse)[3], null);
  const old = { ...doc, recoveryAttempts: 20 };
  delete old.organizerIntent; delete old.organizerAdmission;
  const replay = { _splitLeaveCtx: { ...ctx, operationId: old.operationId, operationKey: old._id,
    membershipVersion: old.membershipVersion }, payload: [old] };
  assert.ok(call('operation_route', replay)[2]); assert.equal(replay.statusCode, 409);
  const query = {}; call('retry_query', query); assert.ok(query.payload.$nor.some(rule => rule.organizerChecks?.$gte === 3));
});

test('legacy recovery never guesses non-dispatch or resets the old retry count', () => {
  const operationId = 'organizer-leave:game:actor:member:v1';
  const operation = { ...ctx, operationId, _id: 'game:' + operationId, membershipVersion: 'v1', claimToken: 'stale',
    claimLeaseUntil: '2026-01-02T00:00:00Z', recoveryAttempts: 20, state: 'STARTED', reason: 'REMOVED_BY_ORGANIZER',
    vivaTargetMode: 'BOOKINGS', bookingIds: ['current'], subscriptionReturnChecks: [], transitions: [{ state: 'STARTED' }] };
  delete operation.organizerAdmission;
  const args = { operation, owners: [op], game: { ...game, membershipMutation: { kind: 'LEAVE', operationKey: operation._id,
    targetId: 'member' } }, active: page(booking), subscriptions: before(), now: Date.parse('2026-01-03T00:00:00Z'),
    options: { bookingId: booking.id, cancellationOptions: { subscription: { available: true } } } };
  assert.throws(() => planLegacyAdmission(args), /reconciliation/);
  args.noDispatch = { operationKey: operation._id, bookingId: booking.id, claimToken: 'stale', verified: true };
  for (const change of [{ claimToken: 'other' }, { state: 'DONE' }, { organizerIntent: {} }, { vivaVerifiedAt: game.updatedAt }]) {
    assert.throws(() => planLegacyAdmission({ ...args, operation: { ...operation, ...change } }), /reconciliation/);
  }
  const [filter, patch, opts] = planLegacyAdmission(args);
  assert.equal(filter._id, operation._id); assert.equal(filter.recoveryAttempts, 20);
  assert.deepEqual(Object.keys(patch.$set), ['organizerAdmission', 'organizerChecks']);
  assert.equal(opts.upsert, false);
});

test('missing owner, exhausted reads, missing credit and NONE do not authorize any PUT', () => {
  const c = { ...ctx, operationState: 'STARTED', game, step: 'cancel_probe', requestedRefundMethod: 'NONE' };
  const msg = { payload: { cancellationOptions: { subscription: { available: true }, cancellationOnly: { available: true } } } };
  const api = { fail: (_, code) => code, upstream: () => assert.fail('Unexpected provider write') };
  assert.equal(organizerRouter(c, msg, api), 409);
  assert.equal(organizerRouter({ ...c, organizerAdmission: null }, msg, api), 409);
  const intent = { count: 1, subscription: 'pass', bookingId: 'current', before: organizerSnapshot(before(), c, false) };
  Object.assign(c, { organizerIntent: intent, requestedRefundMethod: null, step: 'organizer_after', organizerChecks: 3 });
  assert.equal(organizerRouter(c, msg, api), 409);
  Object.assign(c, { step: 'organizer_send', organizerWon: true, organizerLease: game.updatedAt });
  assert.equal(organizerRouter(c, msg, api), 409);
});

test('preflight leaves roster unlocked and recovery has no path to another dispatch', { skip: !input }, () => {
  const { m, doc } = prepare();
  const pre = structuredClone(m); pre._splitLeaveCtx.step = 'start_verify_active';
  assert.ok(call('organizer_handoff_20260913_provider', pre)[1]);
  const exhausted = { payload: [{ ...doc, organizerChecks: 3 }] };
  assert.equal(call('retry_select', exhausted)[0], null);
  const read = { payload: [doc] }; call('retry_select', read);
  assert.equal(read.payload[0].recoveryAttempts, undefined);
  assert.equal(read.payload[0].organizerChecks.$not.$gte, 3);
  assert.equal(read.payload[1].$inc.organizerChecks, 1);
  const wrong = { payload: [{ ...game, organizer: { id: 'foreign' } }], _splitLeaveCtx: read._splitLeaveCtx };
  assert.equal(call('retry_hydrate', wrong)[1], null);
});

test('non-subscription discovery keeps NONE and never acquires a background refund authority', { skip: !input }, () => {
  const m = { _splitLeaveCtx: { step: 'authorize_leave', mode: ctx.mode, gameId: game.id, actorClientId: 'actor',
    legacyRequestedClientId: 'member', legacyRequestedBookingIds: ['untrusted'], claimToken: 'claim' },
    payload: [structuredClone(game)] };
  const once = { ...booking, paymentType: 'ONE_TIME', clientSubscriptionId: null };
  call('7c280001a0c1e015', m); call(router, m);
  assert.ok(send(m, page(once))[4]);
  call('cancellation_sync_20261114_count_prepare', m);
  m.payload = []; call('cancellation_sync_20261114_count_resolve', m);
  call('operation_start_build', m);
  const doc = structuredClone(m.payload[1].$setOnInsert);
  assert.equal(doc.organizerDiscovered, true);
  assert.equal(call('retry_select', { payload: [doc] })[0], null);
  m.payload = [doc]; assert.ok(call('operation_route', m)[0]);
  assert.ok(call('organizer_handoff_20260913_provider', m)[1]);
  call(router, m); assert.ok(send(m, page(once))[0]);
  assert.ok(send(m, { cancellationOptions: { cancellationOnly: { available: true } } })[4]);
  assert.notEqual(m.method, 'PUT');
  call('cancellation_sync_20261114_count_prepare', m);
  m.payload = []; call('cancellation_sync_20261114_count_resolve', m);
  call('operation_start_build', m); m.payload = ack(); call('operation_find_build', m);
  m.payload = [doc]; assert.ok(call('operation_route', m)[0]);
  assert.ok(call('organizer_handoff_20260913_provider', m)[0]);
  m.payload = [game]; assert.ok(call('organizer_handoff_20260913_provider_build', m)[0]);
  m.payload = ack(); call('organizer_handoff_20260913_provider_ack', m);
  assert.ok(call(router, m)[0]);
  assert.deepEqual(m.payload, { refundMethod: 'NONE', cancelExercise: false });
});

test('lookup failure for a linked booking cannot enable a later background first write', { skip: !input }, () => {
  const m = { _splitLeaveCtx: { ...ctx, game, membershipVersion: 'v', operationId: 'original',
    claimToken: 'claim', organizerLookupFailed: true, organizerBookingDiscovery: false } };
  call('operation_start_build', m);
  const doc = m.payload[1].$setOnInsert;
  assert.equal(doc.organizerForeground, true);
  assert.equal(doc.organizerDiscovered, false);
  assert.equal(call('retry_select', { payload: [doc] })[0], null);
  const q = {}; call('retry_query', q);
  assert.ok(q.payload.$nor.some(x => x.organizerForeground && x.organizerIntent.$exists === false));
});

test('credit requires exact +1 and unchanged remaining usage', () => {
  const c = { ...ctx, operationState: 'STARTED', game, step: 'organizer_after', organizerIntent: {
    count: 1, subscription: 'pass', bookingId: 'current', before: organizerSnapshot(before(), ctx, false) } };
  const msg = { payload: after(), statusCode: 200, url: 'https://fixture/subscriptions', responseUrl: 'https://fixture/subscriptions' };
  const api = { ADMIN_API: 'https://fixture', toLocalApply: () => 'verified', fail: (_, code) => code };
  for (const change of [s => s.visitsLeft++, s => s.visitsLeft--, s => s.product.id = 'other',
    s => s.bookings = [{ ...other, id: 'foreign' }], s => s.subscriptionId = 'other']) {
    const proposal = structuredClone(msg);
    change(proposal.payload.content[0]);
    assert.equal(organizerRouter(c, proposal, api), 202);
    assert.equal(c.subscriptionReturnState, undefined);
  }
  assert.equal(organizerRouter(c, msg, api), 'verified');
  assert.equal(c.subscriptionReturnState, 'RETURN_VERIFIED');
  assert.equal(c.subscriptionReturnChecks[0].visitsLeftAfter, 6);
});

test('worker pin is reversible and refuses cross-version inputs', { skip: !input || !process.env.ORGANIZER_RETURN_GUARD }, () => {
  const bytes = fs.readFileSync(input);
  const guard = fs.readFileSync(process.env.ORGANIZER_RETURN_GUARD);
  const { candidateBytes, contract } = composeOrganizerReturn(bytes);
  const { forward, rollback } = pairOrganizerWorker(guard, candidateBytes);
  assert.deepEqual(rollback, guard);
  assert.ok(forward.includes(contract.candidateSha256));
  assert.ok(!forward.includes(contract.sourceSha256));
  assert.throws(() => pairOrganizerWorker(forward, candidateBytes), /drift/);
  assert.throws(() => pairOrganizerWorker(guard, bytes), /drift/);
});

test('a different membership lock stops organizer removal before journal upsert', { skip: !input }, () => {
  const m = { _splitLeaveCtx: { ...ctx, game: { ...game, membershipMutation: { operationKey: 'earlier' } },
    operationId: 'second', membershipVersion: 'v', claimToken: 'claim' } };
  assert.equal(call('operation_start_build', m)[0], null);
  assert.equal(m.statusCode, 409);
  assert.equal(m.payload.state, 'CONFLICT');
});
