import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import * as url from 'node:url';
import * as timing from 'node:perf_hooks';
import test from 'node:test';
import { orbitVivaScope, orbitVisitOffered } from '../lib/lk1OrbitViva.mjs';
import { patchDailyVisitEvaluator } from '../patch_live_lk1_daily_visit.mjs';
import { orbitVivaPins } from '../lk1_unpaid_cancel_service/orbit_viva_147.mjs';
import { ORBIT_PRODUCT_ID, ORBIT_STUDIOS } from '../patch_live_lk1_orbit.mjs';
import { composeOrbitVivaFlow, patchOrbitVivaEvaluator } from '../patch_live_lk1_orbit_viva.mjs';

const station = ORBIT_STUDIOS[0], id = 'fixture-orbit';
const trainers = [[2680, 847], [2744, 847], [3935, 847], [3685, 605], [3686, 605], [3687, 605]];
const events = [[5278, 839], [5280, 1013]];
const pairs = [...trainers, ...events, [4588, 1613]];
const sku = 'b91e14d1-fe6e-4d0b-be39-3e45ad86b759';
const terms = { maxActiveBookings: 8, freeGameMinutesPerDay: 60, gameOverageDiscountPercent: 30,
  groupTrainingDiscountPercent: 50, tournamentDiscountPercent: 50 };
const plan = { subscriptionId: id, productId: ORBIT_PRODUCT_ID, status: 'ACTIVE', visitsLeft: 30,
  activationDate: '2026-09-10', expirationDate: '2099-12-01', purchaseDate: '2026-09-10',
  hasStudioLimitation: true, availableStudios: ORBIT_STUDIOS.map(id => ({ id })),
  hasTypeLimitation: true, availableTypes: [605, 839, 847, 1013, 1613, 2349].map(id => ({ id })),
  hasDirectionLimitation: true, availableDirections: pairs.map(([id]) => ({ id })) };
const key = (direction, type) => `viva:direction:${direction}:type:${type}`;
const exercise = (direction, type) => ({ id: 'fixture-exercise', studio: { id: station },
  direction: { id: direction }, type: { id: type }, maxClientsCount: type === 1613 ? 4 : 12,
  availableClientSubscriptions: [{ subscriptionId: id }] });
const category = type => type === 1613 ? 'open_game' : type === 839 || type === 1013 ? 'tournament' : 'group_training';
const allowed = (d, t, props = {}, changes = {}) => orbitVivaScope({ ...plan, ...props }, id,
  { ...exercise(d, t), ...changes }, category(t), key(d, t), station);

test('Viva owned row governs directions and types independently of prior Orbit releases', () => {
  for (const [d, t] of pairs) assert.equal(allowed(d, t), null);
  const event = 'LK1_ORBIT_EVENT_UNAVAILABLE';
  for (const [d, t] of [[2617, 839], [5551, 605], [2680, 963], [9999, 605]]) assert.equal(allowed(d, t), event);
  assert.equal(allowed(9999, 605, { availableDirections: [{ id: '9999' }] }), null);
  assert.equal(allowed(9999, 605, { hasDirectionLimitation: false }), null);
  const first = { status: 'NEW', activationDate: null, expirationDate: null };
  assert.equal(allowed(2680, 847, first), null);
  assert.equal(allowed(2680, 847, first, { availableClientSubscriptions: [] }), event);
  for (const change of [{ isFrozen: true }, { status: 'EXPIRED' }, { visitsLeft: null }, { status: 'REFUNDED' },
    { availableDirections: [] }]) assert.equal(allowed(2680, 847, change), event);
  assert.equal(allowed(2680, 847, { hasTypeLimitation: undefined }), event);
  assert.equal(allowed(2680, 847, { availableTypes: [{ id: 847 }, null] }), event);
  assert.equal(allowed(2680, 847, {}, { directionId: 3685 }), event);
  assert.equal(allowed(2680, 847, {}, { typeId: 605 }), event);
  assert.equal(allowed(4588, 1613, {}, { maxClientsCount: 2 }), event);
  assert.equal(allowed(2680, 847, { hasDayLimitation: true }, { availableClientSubscriptions: [] }), event);
  assert.equal(allowed(2680, 847, { availableStudios: [] }), 'LK1_ORBIT_STATION_UNAVAILABLE');
  assert.equal(allowed(2680, 847, {}, { studioId: ORBIT_STUDIOS[1] }), 'LK1_ORBIT_STATION_UNAVAILABLE');
  assert.equal(allowed(2680, 847, { subscriptionId: 'other' }), 'LK1_ORBIT_IDENTITY_UNRESOLVED');
  assert.equal(orbitVisitOffered(exercise(2680, 847), id), true);
  for (const rows of [null, [], [{ id: 'other' }], [{ id }, { id }], [{ clientSubscriptionId: id, subscriptionId: 'other' }]]) {
    assert.equal(orbitVisitOffered({ availableClientSubscriptions: rows }, id), false);
  }
});

const evaluate = (source, input) => {
  const msg = { _managedSubscriptionPolicyInput: input };
  new Function('msg', 'global', 'node', 'env', source)(msg, { get() {} }, { warn() {} }, { get() {} });
  return msg._managedSubscriptionPolicyDecision;
};
const inputFor = (d, t) => ({
  evaluatedAt: '2027-01-01T10:00:00Z',
  action: { tournament: 'BOOK_TOURNAMENT', group_training: 'BOOK_GROUP_TRAINING', open_game: 'JOIN_GAME' }[category(t)],
  lk1Policy: { ...terms }, lk1ProductBinding: { policyProductId: ORBIT_PRODUCT_ID,
    ownedProductId: ORBIT_PRODUCT_ID, clientSubscriptionId: id },
  target: { resolutionSource: 'SERVER', category: category(t) === 'open_game' ? 'GAME' : category(t).toUpperCase(),
    directionId: d, externalEventTypeId: key(d, t), stationId: station, orbitVisitOffered: true, orbitHasVisits: true,
    priceSource: 'VIVA_EXISTING_TARIFF', basePriceMinor: 400000, currency: 'RUB',
    startsAt: '2099-09-21T07:00:00+03:00', durationMinutes: 90 },
  usage: { activeServiceScope: 'SUBSCRIPTION_BENEFIT_ONLY', activeServices: 0,
    dailyBucketLocalDate: '2099-09-21', usedOrReservedVisitsToday: 0, usedOrReservedFreeMinutesToday: 0,
    subscriptionVisitsLeft: 30 },
});
const common = fs.readFileSync(new URL('../nodered_lk1_hub_nodes/evaluator.js', import.meta.url), 'utf8');
const policy = patchOrbitVivaEvaluator(patchDailyVisitEvaluator(common));
test('same-day and active limits span all formats, proportional co-pay rounds in minor units', () => {
  for (const [d, t] of pairs) {
    const input = inputFor(d, t);
    const decision = evaluate(policy, input);
    assert.equal(decision.eligible, true);
    assert.equal(decision.benefit.finalPriceMinor, t === 1613 ? 93334 : 66667);
    assert.equal(decision.subscriptionVisitCount, 1);
    input.target.durationMinutes = 60;
    assert.equal(evaluate(policy, input).benefit.finalPriceMinor, 0);
    for (const override of [{ usedOrReservedVisitsToday: 1 }, { usedOrReservedFreeMinutesToday: 60 },
      { activeServices: 8 }, ...(t === 1613 ? [] : [{ subscriptionVisitsLeft: 0 }])]) {
      const result = evaluate(policy, { ...input, target: { ...input.target, orbitHasVisits: override.subscriptionVisitsLeft !== 0 },
        usage: { ...input.usage, ...override } });
      assert.equal(result.subscriptionVisitCount, 0);
      assert.equal(result.benefit.finalPriceMinor, t === 1613 ? 280000 : 200000);
    }
  }
});
test('no visit without confirmation, no benefit from a broken target, identity or daily snapshot', () => {
  for (const mutate of [q => { q.target.orbitVisitOffered = false; }, q => { q.target.directionId++; },
    q => { q.lk1ProductBinding.ownedProductId = sku; }, q => { q.usage.dailyBucketLocalDate = '2099-09-20'; },
    q => { q.usage.subscriptionVisitsLeft = 0; }, q => { q.target.orbitHasVisits = false; },
    q => { q.usage.usedOrReservedVisitsToday = null; }, q => { q.target.priceSource = 'CLIENT'; }]) {
    const input = inputFor(5278, 839);
    mutate(input);
    assert.equal(evaluate(policy, input).eligible, false);
  }
  const other = inputFor(3685, 605);
  other.lk1ProductBinding.ownedProductId = other.lk1ProductBinding.policyProductId = sku;
  delete other.target.orbitVisitOffered;
  assert.deepEqual(evaluate(policy, other), evaluate(patchDailyVisitEvaluator(common), other));
});

const reviewed = process.env.LK1_ORBIT_VIVA_REVIEWED_SOURCE;

// Start at the server-owned metadata and exercise boundaries. Never execute
// initialize, wire any outputs, or supply real HTTP / database integrations.
function exerciseChecks(sources) {
  const host = { get: name => name === 'subscriptions_lk1_plan_rules' ? {
    formatVersion: 1, rules: [{ ...terms, productId: sku, planKey: 'ra', enforceFrom: '2026-09-01' }],
  } : undefined };
  const exec = body => {
    const run = new Function('msg', 'global', 'node', 'env', 'flow', 'context', 'preview350Crypto',
      'splitCreateTimingCrypto', 'preview350Performance', 'tournamentOwnerUrl', body);
    return msg => run(msg, host, { warn() {}, error() {} }, { get() {} }, host, host, crypto, crypto, timing, url);
  };
  const preview = exec(sources[2]);
  const writers = sources.slice(0, 2).map(body => {
    const anchor = 'const ctx = isObj(msg._subscriptionBooking) ? msg._subscriptionBooking : null;';
    assert.equal(body.split(anchor).length, 2);
    return exec(body.replace(anchor, anchor + '\nreturn { lk1Quote, lk1EventPaymentQuoteBinding };'));
  });
  const actor = 'fixture-actor', tenantKey = 'fixture', roomId = 'room', priceProductId = 'tariff';
  const startsAt = '2099-09-21T07:00:00+03:00';
  for (const [d, t] of [...trainers, ...events, [9933, 605]]) {
    const owned = { ...plan, availableDirections: [{ id: d }] };
    const ex = { ...exercise(d, t), roomId, room: { id: roomId }, timeFrom: startsAt, timeTo: '2099-09-21T08:30:00+03:00' };
    const eventCategory = category(t).toUpperCase();
    const ctx = { step: 'metadata', actorClientId: actor, tenantKey, requestedIds: [id], subscriptions: { [id]: owned },
      eventCategory, exercise: ex, exerciseId: ex.id, target: { stationId: station, startsAt, durationMinutes: 90, roomId } };
    const metadata = [{ _id: JSON.stringify(['instance', tenantKey, actor, id]), kind: 'instance', tenantKey,
      actorClientId: actor, subscriptionId: id, productId: ORBIT_PRODUCT_ID }];
    const msg = { payload: metadata, _subscriptionPricePreview: ctx };
    preview(msg);
    assert.equal(ctx.step, 'catalog', ctx.error);
    assert.deepEqual(ctx.instanceErrors, {});
    Object.assign(ctx, { step: 'next', catalog: { [ORBIT_PRODUCT_ID]: 'Orbit' }, operations: [], quotes: [],
      pending: [id], bookings: [], activeBookings: [], basePriceMinor: 400000, priceProductId,
      cancellationSnapshot: { observedAt: Date.now(), active: [], history: [] } });
    preview(msg);
    assert.equal(ctx.step, 'evaluate', ctx.error || ctx.quotes[0]?.reasonCode);
    const input = msg._managedSubscriptionPolicyInput;
    msg._managedSubscriptionPolicyDecision = evaluate(sources[5], input);
    preview(msg);
    assert.equal(ctx.quotes[0]?.amountMinor, 66667, ctx.error);
    assert.equal(ctx.quotes[0].appliedSubscriptionProductId, ORBIT_PRODUCT_ID);
    assert.equal(ctx.quotes[0].freeMinutes, 60);
    assert.equal(ctx.quotes[0].paidMinutes, 30);
    for (const [index, writer] of writers.entries()) {
      const booking = { tenantKey, caller: 'http', actorClientId: actor, clientSubscriptionId: id,
        category: category(t), exerciseId: ex.id, managedAction: input.action, studioId: station,
        lk1ProductIdentity: { actorClientId: actor, tenantKey, subscriptionId: id, name: 'Orbit', productId: ORBIT_PRODUCT_ID,
          subscription: owned, purchaseDate: owned.purchaseDate },
        lk1MoneyOwnership: { subscription: owned, actorClientId: actor, exerciseId: ex.id, observedAt: Date.now() },
        lk1TariffProof: { kind: 'EVENT_ONE_TIME', productId: priceProductId, source: 'VIVA_EXISTING_TARIFF',
          stationId: station, roomId, durationMinutes: 90, startsAt, amountMinor: 400000, observedAt: Date.now() } };
      const api = writer({ _subscriptionBooking: booking });
      const quote = api.lk1Quote(booking, ex, [owned]);
      assert.equal(quote.code, undefined);
      assert.equal(quote.target.externalEventTypeId, input.target.externalEventTypeId);
      quote.decision = evaluate(sources[3 + index], { ...input, target: quote.target });
      assert.equal(api.lk1EventPaymentQuoteBinding(booking, quote)?.chargeMinor, ctx.quotes[0].amountMinor);
      const lost = api.lk1Quote(booking, { ...ex, availableClientSubscriptions: [] }, [owned]);
      assert.notEqual(lost.fingerprint, quote.fingerprint);
      const exhausted = { ...owned, visitsLeft: 0 };
      booking.lk1ProductIdentity.subscription = booking.lk1MoneyOwnership.subscription = exhausted;
      const afterDebit = api.lk1Quote(booking, ex, [exhausted]);
      assert.equal(afterDebit.target.orbitHasVisits, false);
      assert.notEqual(afterDebit.fingerprint, quote.fingerprint);
      booking.lk1ProductIdentity.subscription = owned;
      const revoked = { ...owned, availableDirections: [] };
      booking.lk1MoneyOwnership.subscription = revoked;
      assert.equal(api.lk1Quote(booking, ex, [revoked]).code, 'LK1_ORBIT_EVENT_UNAVAILABLE');
      booking.lk1MoneyOwnership.subscription = owned;
      booking.lk1ProductIdentity.subscription = revoked;
      assert.equal(api.lk1Quote(booking, ex, [owned]).code, 'LK1_ORBIT_EVENT_UNAVAILABLE');
    }
    const denied = { ...ctx, step: 'metadata', done: false, subscriptions: { [id]: { ...owned, availableTypes: [] } } };
    preview({ payload: metadata, _subscriptionPricePreview: denied });
    assert.equal(denied.instanceErrors[id], 'LK1_ORBIT_EVENT_UNAVAILABLE', denied.error);
  }
}
test('reviewed graph changes only six function bodies and all three evaluators agree', { skip: !reviewed }, () => {
  const liveBytes = fs.readFileSync(reviewed);
  const { candidateBytes, changes } = composeOrbitVivaFlow(liveBytes);
  const graph = JSON.parse(candidateBytes);
  assert.equal(changes.length, 6);
  assert.throws(() => composeOrbitVivaFlow(candidateBytes), /preimage drift/);
  const sources = changes.map(change => graph.find(node => node.id === change.id).func);
  const digest = value => crypto.createHash('sha256').update(value).digest('hex');
  assert.equal(digest(candidateBytes), orbitVivaPins.flow);
  assert.equal(digest(sources[0]), orbitVivaPins.gateway);
  exerciseChecks(sources);
  for (const [d, t] of pairs) {
    const input = inputFor(d, t);
    for (const source of sources.slice(3)) {
      const result = evaluate(source, input);
      assert.equal(result.eligible, true);
      assert.equal(result.benefit.finalPriceMinor, t === 1613 ? 93334 : 66667);
    }
  }
});
