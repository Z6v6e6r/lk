import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { ORBIT_PRODUCT_ID } from '../../src/consts/subscriptionProductIds.ts';
import { patchOrbitV7Evaluator } from '../patch_live_lk1_orbit_v7.mjs';
import { patchDailyVisitUsage, patchDailyVisitEvaluator, patchDailyVisitGateway,
  composeDailyVisitArtifacts } from '../patch_live_lk1_daily_visit.mjs';
import { composeDailyVisitPreDispatchRelease, patchDailyVisitPreDispatchFinalizer,
} from '../prepare_lk1_daily_visit_pre_dispatch_release.mjs';

const read = name => fs.readFileSync(new URL(name, import.meta.url), 'utf8');
const gateway = read('../nodered_lk1_hub_nodes/gateway.js');
const evaluator = patchDailyVisitEvaluator(read('../nodered_lk1_hub_nodes/evaluator.js'));
const guard = read('../nodered_lk1_hub_nodes/daily_visit_guard.js');
const preDispatch = read('../nodered_lk1_hub_nodes/daily_visit_pre_dispatch_release.js');
const product = 'b91e14d1-fe6e-4d0b-be39-3e45ad86b759';
const rule = { productId: product, maxActiveBookings: 8, freeGameMinutesPerDay: 60,
  gameOverageDiscountPercent: 30, groupTrainingDiscountPercent: 50, tournamentDiscountPercent: 50 };
const day = '2026-11-08';
const preacceptedAt = '2026-11-07T21:15:00.000Z';
const releasedAt = '2026-11-07T21:15:01.000Z';

function eventContext(category = 'group_training', operationId = 'lk-subscription-abc') {
  const ctx = { caller: 'http', action: 'book', category, tenantKey: 'fixture', actorClientId: 'actor',
    clientSubscriptionId: 'subscription-a', operationId, exerciseId: 'fixture-event',
    serviceDate: day, lk1DailyVisitOwned: true, lk1FreeGateCleared: true };
  ctx.operationKey = 'lk1-product:' + JSON.stringify([ctx.tenantKey, ctx.actorClientId, operationId]);
  ctx.managedAction = category === 'tournament' ? 'BOOK_TOURNAMENT' : 'BOOK_GROUP_TRAINING';
  const target = { category: category === 'tournament' ? 'TOURNAMENT' : 'GROUP_TRAINING',
    eventId: ctx.exerciseId, stationId: 'fixture-station', startsAt: '2026-11-07T22:30:00.000Z' };
  ctx.lk1 = { dailyVisitPolicyVersion: 1, rule, target,
    decision: { eligible: true, subscriptionVisitCount: 1, benefit: { finalPriceMinor: 0 } } };
  ctx.lk1.fingerprint = JSON.stringify({ tenantKey: ctx.tenantKey, actorClientId: ctx.actorClientId,
    clientSubscriptionId: ctx.clientSubscriptionId, action: ctx.managedAction, rule, target });
  return ctx;
}

function eventOperation(ctx, fields) {
  const { operationKey, category, tenantKey, actorClientId, clientSubscriptionId, operationId, exerciseId,
    serviceDate, lk1 } = ctx;
  return { _id: operationKey, category, tenantKey, actorClientId, clientSubscriptionId,
    operationId, exerciseId, serviceDate, lk1: structuredClone(lk1), ...fields };
}

function legacyPreDispatchOwner(ctx = eventContext('tournament')) {
  return eventOperation(ctx, {
    state: 'RELEASED', releaseReason: 'RECONCILE_HUNG_DAILY_CLAIM', releasedAt, updatedAt: releasedAt,
    reconciliation: { source: 'hung_claim_reconciler', decision: 'SAFE_TO_RELEASE',
      observedState: 'PREPARED', observedUpdatedAt: preacceptedAt, reconciledAt: releasedAt },
  });
}

const releaseHelpers = new Function(`
  const PENDING_CONFIRMATION_MS = 60_000;
  const lk1FreeServiceDate = value => new Date(Date.parse(value) + 10_800_000).toISOString().slice(0, 10);
  const prepareMongoUpdate = (_ctx, step, query, update) => ({step, query, update});
  ${preDispatch}
  return { lk1PreDispatchRelease, lk1PreDispatchReleaseId };
`)();

function resultingRelease(ctx, { $set }) {
  const { ['lk1.dailyVisitPreDispatchRelease']: evidence, ...fields } = $set;
  const record = eventOperation(ctx, { ...fields, upstreamAttemptedAt: evidence.preacceptedAt });
  record.lk1.dailyVisitPreDispatchRelease = evidence;
  return record;
}

test('only the exact locally acknowledged pre-dispatch failure makes the owner transferable', () => {
  const ctx = { ...eventContext(), lk1PreDispatchPreaccept: preacceptedAt, lk1PreDispatchPreacceptAck: true };
  const effect = releaseHelpers.lk1PreDispatchRelease(ctx);
  assert.equal(effect.step, 'lk1_pre_dispatch_release_saved');
  assert.equal(effect.query._id, ctx.operationKey);
  assert.equal(effect.query.state, 'PENDING_CONFIRMATION');
  assert.equal(effect.query.upstreamAttemptedAt, preacceptedAt);
  assert.equal(effect.query.updatedAt, preacceptedAt);
  assert.equal(effect.query.pendingUntil, '2026-11-07T21:16:00.000Z');
  assert.deepEqual(effect.query.bookingId, { $exists: false });
  assert.deepEqual(effect.query['lk1.transactionIntent'], { $exists: false });
  const owner = resultingRelease(ctx, effect.update);
  assert.equal(releaseHelpers.lk1PreDispatchReleaseId(owner), 'pre-dispatch:lk-subscription-abc');
  for (const fields of [
    { lk1PreDispatchPreacceptAck: false }, { caller: 'split' }, { lk1DailyVisitOwned: false },
    { tournamentAdmission: {} }, { tournamentDispatchGranted: true }, { managedEntitlementOperationId: 'ef' },
    { managedEnforcement: { enabled: true } }, { trainingRegistration: {} },
  ]) {
    assert.equal(releaseHelpers.lk1PreDispatchRelease({ ...ctx, ...fields }), null);
  }
  for (const fields of [
    { state: 'FAILED' }, { bookingId: 'booking' }, { acceptedAt: releasedAt }, { operationId: 'other' },
    { lk1: { ...owner.lk1, bookingAttemptedAt: preacceptedAt } }, { upstreamAttemptedAt: releasedAt },
    { failure: { statusCode: 503, rawCode: 'VIVA_UNAVAILABLE_AFTER_DISPATCH' } },
  ]) {
    assert.equal(releaseHelpers.lk1PreDispatchReleaseId({ ...owner, ...fields }), null);
  }
  const unproved = structuredClone(owner);
  delete unproved.lk1.dailyVisitPreDispatchRelease;
  assert.equal(releaseHelpers.lk1PreDispatchReleaseId(unproved), null,
    'a generic 503, including the same rawCode, never becomes proof');
});

test('only a bound legacy release of a never-dispatched PREPARED owner frees the day', () => {
  const owner = legacyPreDispatchOwner();
  assert.equal(releaseHelpers.lk1PreDispatchReleaseId(owner), 'reconciled-prepared:lk-subscription-abc');
  for (const fields of [
    { state: 'FAILED' }, { tenantKey: 'other' }, { bookingId: 'booking' }, { upstreamAttemptedAt: preacceptedAt },
    { managedJoinV2: {} }, { tournamentProviderPhase: 'DISPATCHING' },
    { reconciliation: { ...owner.reconciliation, observedState: 'PENDING_CONFIRMATION' } },
    { reconciliation: { ...owner.reconciliation, observedState: 'CONFIRMED' } },
    { reconciliation: { ...owner.reconciliation, observedBookingId: 'booking' } },
    { reconciliation: { ...owner.reconciliation, reconciledAt: preacceptedAt } },
    { reconciliation: { ...owner.reconciliation, source: 'different-reconciler' } },
    { lk1: { ...owner.lk1, transactionId: 'money' } },
  ]) {
    assert.equal(releaseHelpers.lk1PreDispatchReleaseId({ ...owner, ...fields }), null);
  }
});

test('finalizer only preserves a bound explicit retry hint', () => {
  const source = `const ctx = msg._subscriptionBooking, payload = msg.payload, responseStatus = msg.statusCode;
if (ctx?.lk1) {
  const capacity = ctx.lk1CapacityRefusal;
  msg.statusCode = 202;
}
return [null, msg];`;
  const finalize = new Function('msg', patchDailyVisitPreDispatchFinalizer(source));
  const ctx = { ...eventContext(), step: 'lk1_pre_dispatch_release_read' };
  const next = ctx.operationId + ':rejoin:1';
  ctx.lk1PreDispatchResponseBinding = JSON.stringify([ctx.tenantKey, ctx.actorClientId,
    ctx.clientSubscriptionId, ctx.exerciseId, ctx.operationId, next]);
  const details = { code: 'SUBSCRIPTION_BOOKING_RELEASED', operationId: ctx.operationId, nextOperationId: next };
  const run = (booking, payload = details) => finalize({ _subscriptionBooking: booking, statusCode: 409,
    payload: { details: payload } })[1].statusCode;
  assert.equal(run(ctx), 409);
  assert.equal(run({ ...ctx, step: 'operation_fail' }), 202);
  assert.equal(run({ ...ctx, clientSubscriptionId: 'other' }), 202);
  assert.equal(run({ ...ctx, lk1PreDispatchResponseBinding: undefined }), 202);
  assert.equal(run(ctx, { ...details, nextOperationId: ctx.operationId + ':rejoin:2' }), 202);
});

test('the exact 147 candidate releases an owner and lets a successor claim the day',
  { skip: !process.env.LK1_DAILY_VISIT_SOURCE_FLOW }, () => {
    const live = fs.readFileSync(process.env.LK1_DAILY_VISIT_SOURCE_FLOW);
    const { candidateBytes, contract } = composeDailyVisitPreDispatchRelease(live);
    const flow = JSON.parse(candidateBytes);
    const sourceFlow = JSON.parse(live);
    assert.equal(flow.length, sourceFlow.length);
    assert.ok(contract);
    const router = sourceFlow.find(node => node.id === 'lk_subscription_booking_router_20260804');
    const candidateRouter = flow.find(node => node.id === router.id);
    assert.equal(candidateRouter.outputs, router.outputs);
    assert.deepEqual(candidateRouter.wires, router.wires);
    router.wires.pop();
    assert.throws(() => composeDailyVisitPreDispatchRelease(Buffer.from(JSON.stringify(sourceFlow))), /preimage drift/);
    const source = id => flow.find(node => node.id === id).func;
    const createNode = id => new Function('msg', 'node', 'global', 'env', 'flow', 'context', 'RED', source(id));
    const gateway = createNode('lk_subscription_booking_router_20260804');
    const finalize = createNode('lk_subscription_booking_finalize_20260804');
    const stubs = [{ name: 'Route atomic subscription booking', warn() {}, error() {} },
      { get() {}, set() {} }, { get() {} }, { get() {} }, { get() {} }, {}];
    const run = (step, ctx, payload, extra) => {
      ctx.step = step;
      return gateway({ _subscriptionBooking: ctx, payload, ...extra }, ...stubs).find(Boolean);
    };
    const guardFor = owner => ({ _id: 'lk1-daily-visit:' + JSON.stringify([owner.tenantKey,
      owner.clientSubscriptionId, owner.serviceDate]), kind: 'LK1_DAILY_VISIT_V1', tenantKey: owner.tenantKey,
    clientSubscriptionId: owner.clientSubscriptionId, serviceDate: owner.serviceDate,
    ownerOperationKey: owner._id, ownerOperationId: owner.operationId });
    const ack = { acknowledged: true, matchedCount: 1, modifiedCount: 1, upsertedCount: 0, upsertedId: null };
    const ctx = eventContext();
    const preaccept = run('operation_insert', ctx, { acknowledged: true, insertedId: ctx.operationKey });
    assert.equal(ctx.step, 'operation_preaccept');
    assert.equal(preaccept.payload[1].$set.upstreamAttemptedAt, ctx.lk1PreDispatchPreaccept);
    const readExercise = run('operation_preaccept', ctx, ack);
    assert.equal(readExercise.method, 'GET');
    assert.equal(ctx.lk1PreDispatchPreacceptAck, true);
    ctx.lk1DailyVisitContinuation = 'booking';
    const guard = guardFor(eventOperation(ctx));
    const released = run('lk1_daily_visit_read', ctx, [guard]);
    assert.equal(ctx.step, 'lk1_pre_dispatch_release_saved');
    assert.equal(released.method, undefined, 'token failure emitted no Viva request');
    const owner = resultingRelease(ctx, released.payload[1]);
    const readback = run('lk1_pre_dispatch_release_saved', ctx, {}, { error: { message: 'lost ACK' } });
    assert.deepEqual(readback.payload, [{ _id: owner._id }, { readConcern: { level: 'majority' } }]);
    const unproved = run('lk1_pre_dispatch_release_read', ctx, []);
    assert.equal(unproved.statusCode, 202);
    const success = run('lk1_pre_dispatch_release_read', ctx, [owner]);
    const final = finalize(success, ...stubs)[1];
    assert.equal(final.statusCode, 409);
    assert.equal(final.payload.details.nextOperationId, ctx.operationId + ':rejoin:1');
    const old = eventContext();
    const replay = run('lk1_ingress_operation_find', old, [owner]);
    assert.equal(finalize(replay, ...stubs)[1].statusCode, 409);

    const afterDispatch = { ...eventContext(), lk1PreDispatchPreaccept: ctx.lk1PreDispatchPreaccept,
      lk1PreDispatchPreacceptAck: true };
    const unknown = run('booking_create', afterDispatch, { code: 'VIVA_SERVICE_TOKEN_UNAVAILABLE' }, { statusCode: 503 });
    assert.equal(unknown.statusCode, 202);
    assert.equal(afterDispatch.lk1PreDispatchProof, undefined);

    for (const terminal of [owner, legacyPreDispatchOwner()]) {
      const originalGuard = guardFor(terminal);
      const successor = eventContext(terminal.category, terminal.operationId + ':rejoin:1');
      const repricing = run('lk1_http_rejoin_predecessor_find', successor, [terminal]);
      assert.equal(successor.lk1Rejoin.operationId, terminal.operationId);
      assert.notEqual(repricing.method, 'POST');
      const claimant = eventContext('group_training', 'lk-subscription-new');
      claimant.lk1DailyVisitPrevious = originalGuard;
      const transfer = run('lk1_daily_visit_owner', claimant, [terminal]);
      assert.equal(claimant.step, 'lk1_daily_visit_takeover');
      assert.equal(transfer.payload[0].ownerOperationKey, terminal._id);
      assert.equal(transfer.payload[0].ownerOperationId, terminal.operationId);
      assert.equal(transfer.payload[1].$set.ownerOperationId, claimant.operationId);
      const raceLost = run('lk1_daily_visit_takeover', claimant, { ...ack, modifiedCount: 0 });
      assert.equal(claimant.step, 'lk1_daily_visit_read');
      assert.deepEqual(raceLost.payload, { _id: originalGuard._id });
    }

    const claimant = eventContext('tournament', 'lk-subscription-new');
    claimant.lk1DailyVisitPrevious = guardFor(owner);
    const failed = { ...owner, state: 'FAILED' };
    run('lk1_daily_visit_owner', claimant, [failed]);
    assert.equal(claimant.step, 'lk1_daily_visit_conflict_saved', 'raw provider-like 503 never frees the guard');
  });
const categoryOf = category => ({ GAME: 'open_game', GROUP_TRAINING: 'group_training', TOURNAMENT: 'tournament' })[category];
const operation = (category, changes = {}) => ({ _id: 'operation-old', tenantKey: 'fixture', actorClientId: 'actor',
  clientSubscriptionId: 'subscription-a', serviceDate: day, category: categoryOf(category), state: 'CONFIRMED',
  bookingId: 'booking-old', lk1: { rule, target: { category, directionId: 2680 },
    decision: { subscriptionVisitCount: 1,
      ...(category === 'GAME' ? { gameMinutes: { localDate: day, freeMinutes: 60 } } : {}) } }, ...changes });

function usage(category, operations = [], bookings = [], changes = {}) {
  const patched = patchDailyVisitUsage(gateway);
  const start = patched.indexOf('if (ctx.step === "lk1_usage_operations") {');
  const end = patched.indexOf('if (ctx.step === "lk1_policy_decision") {', start);
  const ctx = { step: 'lk1_usage_operations', tenantKey: 'fixture', actorClientId: 'actor',
    clientSubscriptionId: 'subscription-a', serviceDate: day, category: categoryOf(category),
    managedAction: { GAME: 'JOIN_GAME', GROUP_TRAINING: 'BOOK_GROUP_TRAINING', TOURNAMENT: 'BOOK_TOURNAMENT' }[category],
    lk1: { rule, bookings, activeBookings: bookings,
      target: { resolutionSource: 'SERVER', category, directionId: 2680, durationMinutes: 60,
        startsAt: '2026-11-08T09:00:00Z', basePriceMinor: 100000, priceSource: 'VIVA_EXISTING_TARIFF', currency: 'RUB' } },
    lk1ProductIdentity: { subscription: { visitsLeft: 20 } }, ...changes };
  const msg = { payload: operations };
  const helpers = {
    ctx, msg, isObj: value => value !== null && typeof value === 'object' && !Array.isArray(value),
    isValidDateKey: value => /^\d{4}-\d{2}-\d{2}$/.test(value), normalizeId: value => typeof value === 'string' ? value.toLowerCase() : null,
    isInactiveBooking: b => b.cancelled === true, eventDate: b => b.date, bookingId: b => b.id,
    bookingSubscriptionId: b => b.clientSubscriptionId, eventDurationMinutes: b => b.durationMinutes,
    resolveCategory: b => b.category, exerciseDirectionId: b => b.directionId,
    lk1OperationCategory: o => o.category,
    LK1_FREE_FIRST_EVENT_PRODUCTS: { [product]: ['group_training', 'tournament'] },
    LK1_FREE_FIRST_EVENT_DIRECTION_SCOPES: {}, lk1Fields: Object.keys(rule).filter(k => k !== 'productId'),
    lk1Stop: (_ctx, code) => { msg.errorCode = code; }, emit: () => msg, OUTPUT_MANAGED_POLICY: 6,
  };
  new Function(...Object.keys(helpers), patched.slice(start, end))(...Object.values(helpers));
  assert.equal(msg.errorCode, undefined);
  return msg._managedSubscriptionPolicyInput;
}
function decide(input) {
  const out = new Function('msg', evaluator)({ _managedSubscriptionPolicyInput: input });
  return (out[0] || out[1])._managedSubscriptionPolicyDecision;
}

test('one visit across every ordered pair of categories; later events keep discounts', () => {
  for (const first of ['GAME', 'GROUP_TRAINING', 'TOURNAMENT']) {
    for (const second of ['GAME', 'GROUP_TRAINING', 'TOURNAMENT']) {
      const initial = decide(usage(first));
      assert.equal(initial.eligible, true);
      assert.equal(initial.subscriptionVisitCount, 1, first);
      const nextInput = usage(second, [operation(first)]);
      assert.equal(nextInput.usage.usedOrReservedVisitsToday, 1);
      const next = decide(nextInput);
      assert.equal(next.eligible, true);
      assert.equal(next.subscriptionVisitCount, 0, `${first} -> ${second}`);
      assert.equal(next.benefit.finalPriceMinor, second === 'GAME' ? 70000 : 50000);
      if (second === 'GAME') assert.equal(next.gameMinutes.freeMinutes, 0);
    }
  }
});
test('only same-subscription same-day nonterminal reservations consume the visit', () => {
  for (const state of ['PREPARED', 'PENDING_CONFIRMATION', 'CONFIRMED']) {
    assert.equal(usage('GAME', [operation('GROUP_TRAINING', { state })]).usage.usedOrReservedVisitsToday, 1);
  }
  for (const changes of [{ state: 'FAILED' }, { state: 'RELEASED' },
    { clientSubscriptionId: 'subscription-b' }, { serviceDate: '2026-11-09' }]) {
    assert.equal(decide(usage('GAME', [operation('GROUP_TRAINING', changes)])).subscriptionVisitCount, 1);
  }
  const paid = operation('GROUP_TRAINING'); paid.lk1.decision.subscriptionVisitCount = 0;
  assert.equal(decide(usage('GAME', [paid])).subscriptionVisitCount, 1);
});
test('provider-only subscription bookings count once and cancelled bookings do not count', () => {
  const booking = { id: 'booking-old', clientSubscriptionId: 'subscription-a', paymentType: 'SUBSCRIPTION',
    date: day, category: 'group_training', durationMinutes: 60 };
  assert.equal(usage('GAME', [], [booking]).usage.usedOrReservedVisitsToday, 1);
  assert.equal(usage('GAME', [operation('GROUP_TRAINING')], [booking]).usage.usedOrReservedVisitsToday, 1);
  assert.equal(usage('GAME', [], [{ ...booking, cancelled: true }]).usage.usedOrReservedVisitsToday, 0);
  // An un-reconciled operation remains reserved; absence/cancellation in Viva is
  // not evidence that a debit was returned. No historical data is rewritten.
  assert.equal(usage('GAME', [operation('GROUP_TRAINING')], [{ ...booking, cancelled: true }])
    .usage.usedOrReservedVisitsToday, 1);
});
test('missing/corrupt usage fails closed, and the day is Moscow calendar time', () => {
  for (const value of [undefined, -1, 0.5, '0', null]) {
    const input = usage('GAME'); input.usage.usedOrReservedVisitsToday = value;
    assert.equal(decide(input).eligible, false);
  }
  const input = usage('GAME'); input.target.startsAt = '2026-11-07T21:30:00Z';
  assert.equal(decide(input).eligible, true, '00:30 Moscow belongs to Nov 8');
  input.usage.dailyBucketLocalDate = '2026-11-07';
  assert.equal(decide(input).eligible, false);
});
test('all special visit-capable evaluator branches respect the common day', () => {
  for (const [category, directionId] of [['GAME', 6180], ['GROUP_TRAINING', 6233]]) {
    const input = usage(category);
    input.lk1ProductBinding.policyProductId = input.lk1ProductBinding.ownedProductId = '14692232-12be-4218-9fa1-2d5b79b62035';
    input.target.directionId = directionId; input.target.hourlyCourtPriceMinor = 600000;
    input.usage.usedOrReservedVisitsToday = 1;
    const d = decide(input);
    assert.equal(d.eligible, true);
    assert.equal(d.subscriptionVisitCount, 0);
    assert.equal(d.gameMinutes?.freeMinutes || d.courtMinutes?.freeMinutes || 0, 0);
  }
});

const orbitEvaluator = new Function('msg', patchOrbitV7Evaluator(evaluator));
function orbitQuote(category, eventType, changes = {}) {
  const { duration = 90, used = 0, visitsToday = 0, visitsLeft = 30, active = 0, enabled = true, overage = 30 } = changes;
  const input = usage(category);
  input.target.externalEventTypeId = eventType;
  input.target.durationMinutes = duration;
  input.target.basePriceMinor = 400000;
  input.lk1Policy.gameOverageDiscountPercent = overage;
  input.lk1ProductBinding = { ...input.lk1ProductBinding, orbitV7: enabled,
    policyProductId: ORBIT_PRODUCT_ID, ownedProductId: ORBIT_PRODUCT_ID };
  Object.assign(input.usage, { usedOrReservedFreeMinutesToday: used, usedOrReservedVisitsToday: visitsToday,
    subscriptionVisitsLeft: visitsLeft, activeServices: active, freeFirstEvent: { covered: false } });
  const result = orbitEvaluator({ _managedSubscriptionPolicyInput: input });
  return (result[0] || result[1])._managedSubscriptionPolicyDecision;
}

test('Orbit v7 prices the remaining duration at the selected format discount', () => {
  for (const [category, type, charged] of [
    ['GAME', 'viva:direction:4588:type:1613', 93334],
    ['GROUP_TRAINING', 'viva:direction:2680:type:847', 66667],
    ['TOURNAMENT', 'viva:direction:5280:type:1013', 66667],
  ]) {
    const decision = orbitQuote(category, type);
    assert.equal(decision.eligible, true);
    assert.equal(decision.gameMinutes.freeMinutes, 60);
    assert.equal(decision.gameMinutes.paidOverageMinutes, 30);
    assert.equal(decision.subscriptionVisitCount, 1);
    assert.equal(decision.benefit.finalPriceMinor, charged);
    assert.equal(orbitQuote(category, type, { duration: 60 }).benefit.finalPriceMinor, 0);
  }
  assert.equal(orbitQuote('TOURNAMENT', 'viva:direction:2617:type:839', { duration: 240 }).benefit.finalPriceMinor, 150000);
});

test('Orbit v7 preserves the daily visit guard and discounts when free minutes are unavailable', () => {
  for (const scenario of [{ visitsToday: 1 }, { used: 60 }, { visitsLeft: 0 }, { visitsLeft: null }, { active: 8 }]) {
    const decision = orbitQuote('GROUP_TRAINING', 'viva:direction:3685:type:605', scenario);
    assert.equal(decision.eligible, true);
    assert.equal(decision.gameMinutes.freeMinutes, 0);
    assert.equal(decision.benefit.finalPriceMinor, 200000);
    assert.equal(decision.subscriptionVisitCount, 0);
  }
});

test('Orbit v7 rejects incorrect direction/type pairs and preserves the disabled policy', () => {
  for (const [category, type] of [
    ['GROUP_TRAINING', 'viva:direction:2468:type:605'],
    ['GROUP_TRAINING', 'viva:direction:3685:type:847'],
    ['TOURNAMENT', 'viva:direction:6306:type:2349'],
    ['GROUP_TRAINING', 'viva:direction:5280:type:1013'],
  ]) assert.equal(orbitQuote(category, type).eligible, false);
  assert.equal(orbitQuote('GAME', 'viva:direction:4588:type:1613', { overage: 40 }).eligible, false);
  const old = orbitQuote('GROUP_TRAINING', 'viva:direction:3685:type:605', { enabled: false });
  assert.equal(old.benefit.finalPriceMinor, 200000);
  assert.equal(old.subscriptionVisitCount, 0);
});

const context = (operationId, changes = {}) => ({ tenantKey: 'fixture', actorClientId: 'actor',
  clientSubscriptionId: 'subscription-a', serviceDate: day, operationId, operationKey: `op:${operationId}`,
  lk1: { dailyVisitPolicyVersion: 1, decision: { subscriptionVisitCount: 1 } }, ...changes });
function guardStep(ctx, payload, error) {
  const msg = { payload, error, _subscriptionBooking: ctx };
  const helpers = { ctx, msg, isValidDateKey: v => /^\d{4}-\d{2}-\d{2}$/.test(v),
    normalizeId: value => typeof value === 'string' ? value.trim().toLowerCase() : null,
    lk1Stop: (_ctx, code) => ({ type: 'pending', code }),
    emit: type => ({ type, payload: msg.payload, step: ctx.step }), OUTPUT_MONGO_UPDATE: 'mongoUpdate',
    preparePreaccept: () => ({ type: 'preaccept' }), prepareBookingCreate: () => ({ type: 'booking' }),
    prepareMongoUpdate: (_ctx, step, query, update) => { ctx.step = step; return { type: 'update', step, query, update }; },
    lk1Find: (_ctx, step, query) => { ctx.step = step; return { type: 'find', step, query }; },
    lk1MongoInserted: (p, id) => p?.acknowledged === true && p.insertedId === id,
    lk1MongoMatched: p => p?.acknowledged === true ? p.matchedCount : null,
    lk1ReplayIdentityMatches: (_ctx, op) => op.operationId === ctx.operationId && op.actorClientId === ctx.actorClientId,
    finishError: (_ctx, status, message, details) => ({ type: 'error', status, ...details }),
  };
  return new Function(...Object.keys(helpers), guard + '\nreturn lk1DailyVisitAcquire(ctx);')(...Object.values(helpers));
}
test('concurrent categories upsert one durable key; loser never reaches provider', () => {
  const first = context('first'), second = context('second');
  const a = guardStep(first), b = guardStep(second);
  assert.equal(a.type, 'mongoUpdate');
  assert.deepEqual(a.payload[0], b.payload[0]);
  assert.deepEqual(a.payload[2], { upsert: true, writeConcern: { w: 'majority', j: true } });
  const db = new Map();
  for (const [ctx, action] of [[first, a], [second, b]]) {
    const [query, update] = action.payload;
    if (!db.has(query._id)) db.set(query._id, { ...query, ...update.$setOnInsert });
    assert.equal(guardStep(ctx, { acknowledged: true }).type, 'find');
  }
  const stored = [...db.values()][0];
  assert.equal(guardStep(first, [stored]).type, 'preaccept');
  assert.equal(guardStep(second, [stored]).type, 'find');
  const owner = { ...operation('GAME', { state: 'PENDING_CONFIRMATION' }), _id: first.operationKey, operationId: first.operationId };
  const refused = guardStep(second, [owner]);
  assert.equal(refused.type, 'update'); assert.equal(refused.update.$set.state, 'FAILED');
  const response = guardStep(second, { acknowledged: true, matchedCount: 1, modifiedCount: 1 });
  assert.equal(response.status, 409); assert.equal(response.code, 'LK1_DAILY_VISIT_CHANGED');
  assert.equal(second.lk1DailyVisitOwned, undefined);
});
const claimRow = action => ({ ...action.payload[0], ...action.payload[1].$setOnInsert });
test('lost acknowledgements and same-owner replay read the durable guard', () => {
  const ctx = context('first'), inserted = claimRow(guardStep(ctx));
  assert.equal(guardStep(ctx, null, { code: 'NETWORK' }).type, 'find');
  assert.equal(guardStep(ctx, [inserted]).type, 'preaccept');
  const other = context('other', { serviceDate: '2026-11-09' });
  assert.notEqual(guardStep(other).payload[0]._id, inserted._id);
  const sibling = context('other', { clientSubscriptionId: 'subscription-b' });
  assert.notEqual(guardStep(sibling).payload[0]._id, inserted._id);
  const sameInstance = context('case-variant', { clientSubscriptionId: 'SUBSCRIPTION-A' });
  assert.equal(guardStep(sameInstance).payload[0]._id, inserted._id);
});
test('guard never expires; only proved terminal cancellation allows durable fenced takeover', () => {
  for (const state of ['PREPARED', 'PENDING_CONFIRMATION', 'CONFIRMED', 'FAILED', 'RELEASED']) {
    const ctx = context('new'), old = context('old'), claimed = claimRow(guardStep(old));
    guardStep(ctx); guardStep(ctx, {}); guardStep(ctx, [claimed]);
    const owner = { ...operation('GAME', { state }), _id: old.operationKey, operationId: old.operationId,
      ...(state === 'RELEASED' ? { releaseSource: 'GAME_LEAVE', releaseOperationId: 'fixture-leave',
        releasedAt: '2026-11-07T12:00:00Z', releaseBookingId: 'booking-old',
        releasedBookingIds: ['booking-old'] } : {}) };
    const result = guardStep(ctx, [owner]);
    assert.equal(result.step, state === 'RELEASED' ? 'lk1_daily_visit_takeover' : 'lk1_daily_visit_conflict_saved');
    if (state === 'RELEASED') {
      assert.equal(result.payload[0].ownerOperationKey, old.operationKey);
      assert.deepEqual(result.payload[2], { writeConcern: { w: 'majority', j: true } });
      assert.equal(guardStep(ctx, { acknowledged: true, matchedCount: 0, modifiedCount: 0 }).type, 'find');
    }
  }
});
test('pre-fix free decisions cannot acquire a new guard or reach a second debit', () => {
  const ctx = context('old-prepared'); delete ctx.lk1.dailyVisitPolicyVersion;
  const blocked = guardStep(ctx);
  assert.equal(blocked.step, 'lk1_daily_visit_conflict_saved');
  assert.equal(blocked.query.state, 'PREPARED');
  assert.deepEqual(blocked.query.upstreamAttemptedAt, { $exists: false });
  assert.equal(ctx.lk1DailyVisitOwned, undefined);
  assert.equal(guardStep(ctx, { acknowledged: true, matchedCount: 1, modifiedCount: 1 }).status, 409);
  // Old pending/provider-ambiguous records fail the CAS and remain pending.
  ctx.step = 'lk1_daily_visit_conflict_saved';
  assert.equal(guardStep(ctx, { acknowledged: true, matchedCount: 0, modifiedCount: 0 }).type, 'pending');
});
test('a pending new-generation booking resumes only after reading its owned guard', () => {
  const ctx = context('resume', { lk1DailyVisitContinuation: 'booking' });
  const row = claimRow(guardStep(ctx)); guardStep(ctx, {});
  assert.equal(guardStep(ctx, [row]).type, 'booking');
});
test('drift and repeated patching are refused; frozen generation does not accept arbitrary flow', () => {
  assert.throws(() => patchDailyVisitUsage(patchDailyVisitUsage(gateway)), /drift/);
  assert.throws(() => patchDailyVisitEvaluator(evaluator), /drift/);
  assert.throws(() => patchDailyVisitGateway('unreviewed source'), /drift/);
  assert.throws(() => composeDailyVisitArtifacts(Buffer.from('[]')), /preimage drift/);
});

// Never publish the private live flow as a fixture. This optional local check
// executes the complete frozen gateway and its actual Mongo output positions.
const liveFixture = process.env.LK1_DAILY_VISIT_FLOW;
test('frozen full gateway: Mongo route, old replay, fresh retry CAS and quote safety', {
  skip: !liveFixture && 'private frozen flow absent; set LK1_DAILY_VISIT_FLOW for local composition proof',
}, () => {
  const source = fs.readFileSync(liveFixture);
  const built = composeDailyVisitArtifacts(source);
  const flow = JSON.parse(built.candidateBytes);
  const gatewayNode = flow.find(n => n.id === 'lk_subscription_booking_router_20260804');
  const execute = new Function('msg', 'node', 'global', 'env', 'context', 'flow', 'RED', gatewayNode.func);
  const run = (ctx, payload, extra = {}) => {
    const msg = { _subscriptionBooking: ctx, payload, ...extra };
    const outputs = execute(msg, { send() {}, warn() {}, error() {}, status() {}, log() {} },
      { get: () => undefined }, { get: () => undefined }, {}, {}, {});
    return { msg, outputs };
  };
  const ack = { acknowledged: true, matchedCount: 1, modifiedCount: 1, upsertedCount: 0, upsertedId: null };
  const current = context('first', { step: 'operation_insert', caller: 'http', action: 'book' });
  let result = run(current, { acknowledged: true, insertedId: current.operationKey });
  assert.equal(current.step, 'lk1_daily_visit_claim');
  assert.ok(result.outputs[3]);
  const updateNode = flow.find(n => n.id === gatewayNode.wires[3][0]);
  assert.equal(updateNode.operation, 'updateOne');
  assert.ok(updateNode.wires[0].includes(gatewayNode.id));
  const held = claimRow({ payload: result.msg.payload });
  run(current, ack); assert.equal(current.step, 'lk1_daily_visit_read');
  result = run(current, [held]); assert.equal(current.step, 'operation_preaccept');
  assert.ok(result.outputs[3]);
  assert.equal(result.msg.payload[0].state, 'PREPARED');

  // A pre-fix saved free decision is refused before a provider can see it.
  const old = context('old', { step: 'operation_insert', caller: 'http', action: 'book' });
  delete old.lk1.dailyVisitPolicyVersion;
  result = run(old, { acknowledged: true, insertedId: old.operationKey });
  assert.equal(old.step, 'lk1_daily_visit_conflict_saved');
  result = run(old, ack); assert.equal(result.msg.statusCode, 409);

  const input = usage('GROUP_TRAINING', [operation('GAME')]);
  const paid = decide(input);
  const target = { ...input.target, eventId: 'fixture-event', stationId: 'fixture-studio', priceProductId: 'fixture-tariff' };
  const replay = context('replay', { step: 'lk1_operation_find', caller: 'http', action: 'book',
    category: 'group_training', exerciseId: target.eventId, studioId: target.stationId,
    managedAction: 'BOOK_GROUP_TRAINING', lk1: { rule, target } });
  replay.operationKey = `lk1-product:${JSON.stringify([replay.tenantKey, replay.actorClientId, replay.operationId])}`;
  const savedQuote = { rule, target, decision: { eligible: true, subscriptionVisitCount: 1,
    benefit: { kind: 'FREE_ENTITLEMENT', finalPriceMinor: 0 } } };
  savedQuote.fingerprint = JSON.stringify({ tenantKey: replay.tenantKey, actorClientId: replay.actorClientId,
    clientSubscriptionId: replay.clientSubscriptionId, action: replay.managedAction, rule, target });
  replay.lk1.fingerprint = savedQuote.fingerprint;
  const saved = { _id: replay.operationKey, tenantKey: replay.tenantKey, actorClientId: replay.actorClientId,
    clientSubscriptionId: replay.clientSubscriptionId, operationId: replay.operationId, exerciseId: target.eventId,
    lk1: savedQuote, state: 'PREPARED', category: 'group_training', serviceDate: day };
  result = run(replay, [saved]);
  assert.equal(replay.step, 'lk1_daily_visit_conflict_saved', 'actual old PREPARED replay is fenced');
  saved.state = 'FAILED'; saved.failure = { rawCode: 'LK1_DAILY_VISIT_CHANGED' };
  replay.step = 'lk1_operation_find';
  result = run(replay, [saved]);
  assert.equal(replay.step, 'active_bookings', 'same-ID retry starts fresh provider usage reads');
  assert.equal(replay.lk1DailyVisitRetry.fingerprint, savedQuote.fingerprint);
  const retry = context('retry', { step: 'lk1_policy_decision', caller: 'http', action: 'book',
    category: 'group_training', exerciseId: target.eventId, studioId: target.stationId,
    managedAction: 'BOOK_GROUP_TRAINING', lk1: { rule, target },
    lk1DailyVisitRetry: { fingerprint: 'old-fingerprint' },
    expectedGroupDiscount: { basePriceMinor: target.basePriceMinor, amountMinor: 0,
      discountPercent: 100, productId: target.priceProductId, startsAt: target.startsAt, durationMinutes: 60 } });
  result = run(retry, null, { _managedSubscriptionPolicyDecision: paid });
  assert.equal(result.msg.statusCode, 409, 'stale free quote never silently creates paid booking');
  retry.expectedGroupDiscount.amountMinor = 50000; retry.expectedGroupDiscount.discountPercent = 50;
  result = run(retry, null, { _managedSubscriptionPolicyDecision: paid });
  assert.equal(retry.step, 'lk1_daily_visit_retry_saved');
  assert.ok(result.outputs[3]);
  assert.equal(result.msg.payload[0]['failure.rawCode'], 'LK1_DAILY_VISIT_CHANGED');
  assert.equal(result.msg.payload[1].$set.lk1.decision.subscriptionVisitCount, 0);
  assert.equal(result.msg.payload[1].$set.lk1.dailyVisitPolicyVersion, 1);
  run(retry, ack); assert.equal(retry.step, 'operation_preaccept');
});
