import assert from 'node:assert/strict';
import test from 'node:test';
import { validateResidencyBookingContext } from '../lib/residencyBookingContext.mjs';
import { composeResidencyPaidGroup, withPaidGroupWindow } from '../patch_nodered_residency_paid_group.mjs';
import { residencyFixture } from './fixtures/residency-booking-context.mjs';

test('paid NEW applies only to the exact HTTP group, on both fresh ownership checks', () => {
  const source = withPaidGroupWindow(`
    const residencyNewGameWindow = (ctx, row, exercise) => { return 'existing split'; };
    const accepted = (ctx, row, exercise) => !residencyNewGameWindow(ctx, row, exercise) ? false : true;
    const read = (ctx, subscription, exercise) => {
      const residencyPurchaseWindow = residencyNewGameWindow(ctx, subscription, exercise);
      return residencyPurchaseWindow;
    };
    return {accepted, read};
  `);
  const { accepted, read } = new Function('residencyIdentity', 'resolveCategory', 'residencyTarget',
    'validateResidencyBookingContext', source)(ctx => ctx.resident, e => e.kind, (_, e) => e, validateResidencyBookingContext);
  const proof = residencyFixture();
  const ctx = { step: 'lk1_money_owned_subscriptions', caller: 'http', action: 'book', exerciseId: 'exercise',
    resident: true, clientSubscriptionId: proof.context.clientSubscriptionId, residencyContext: proof };
  const event = { id: ctx.exerciseId, kind: 'group_training', stationId: 'station:fixture', resolutionSource: 'SERVER',
    category: 'GROUP_TRAINING', externalEventTypeId: 'viva:direction:6307:type:2349', durationMinutes: 60, startsAt: proof.startsAt };
  const row = { status: 'NEW', activationDate: null, expirationDate: null };
  assert.equal(accepted(ctx, row, event), true);
  assert.equal(read({ ...ctx, managedAction: 'BOOK_GROUP_TRAINING' }, row, event).activeTo, proof.context.instance.activeTo);
  assert.equal(read({ ...ctx, caller: 'split' }, row, event), 'existing split');
  for (const change of [{ action: 'release' }, { step: 'exercise' }, { managedAction: 'BOOK_TOURNAMENT' },
    { resident: false }, { trainingRegistration: {} }, { managedJoinV2: {} }, { managedCreateBinding: {} },
    { clientSubscriptionId: 'other' }, { exerciseId: 'other' }, { residencyContext: null },
    { residencyContext: { ...proof, validUntil: new Date(0).toISOString() } }]) {
    assert.equal(accepted({ ...ctx, ...change }, row, event), false);
  }
  for (const change of [{ status: 'CANCELLED' }, { activationDate: proof.purchasedAt }, { expirationDate: proof.startsAt },
    { holdUntil: proof.startsAt }, { frozenAt: proof.purchasedAt }, { frozenUntil: proof.startsAt },
    { isFrozen: true }, { isFrozen: 'true' }, { cancelled: true }, { canceledAt: proof.purchasedAt },
    { cancellationDate: proof.purchasedAt }, { state: 'VOID' }, { processingStatus: 'REVOKED' },
    { refundedAt: proof.purchasedAt }, { refundSum: 1 }, { refundSum: 'bad' }, { refunded: true },
    { refundStatus: 'PARTIAL' }, { transactionRefunds: [{ status: 'PENDING' }] }, { client: { uuid: 'other' } }]) {
    assert.equal(read(ctx, { ...row, ...change }, event), null);
  }
  for (const change of [{ kind: 'tournament' }, { externalEventTypeId: 'other' }, { durationMinutes: 45 },
    { startsAt: new Date(Date.parse(proof.context.instance.activeTo) - 59 * 60000).toISOString() }]) {
    assert.equal(read(ctx, row, { ...event, ...change }), null);
  }
  assert.throws(() => withPaidGroupWindow(source), /anchor drift/);
  assert.throws(() => composeResidencyPaidGroup(Buffer.from('[]')), /PREIMAGE_DRIFT/);
});

// Drive only the reviewed functions. Every HTTP/DB port is intercepted locally.
export function checkGroupBooking(graph, { settings, reads, exercise, owned, evidence, discount, tenantKey }) {
  const fn = id => new Function('msg', 'node', 'env', 'global', graph.find(n => n.id === id).func);
  const route = fn('lk_subscription_booking_router_20260804');
  const evaluate = fn('lk_subscription_managed_policy_20260820');
  const config = { ...settings, subscriptions_residency_booking_enabled: true, vivacrm_access_token: 'fixture-admin' };
  const runtime = { get: key => config[key] };
  const actorClientId = owned.clientId, clientSubscriptionId = owned.subscriptionId;
  const initial = { step: 'exercise', caller: 'http', action: 'book', tenantKey, actorClientId, clientSubscriptionId,
    operationId: 'operation:group-fixture', exerciseId: exercise.id, authHeader: 'Bearer fixture',
    lk1ProductIdentity: { tenantKey, actorClientId, subscriptionId: clientSubscriptionId,
      productId: owned.product.id, name: 'Резидентство', purchaseDate: owned.purchaseDate, subscription: owned },
    expectedGroupDiscount: { basePriceMinor: 550000, amountMinor: discount.amountMinor, productId: reads.groupTariff[0].id,
      startsAt: exercise.timeFrom, durationMinutes: 60, discountPercent: discount.discountPercent } };

  function drive(start, change = () => {}) {
    const state = structuredClone(start), fresh = structuredClone(owned), proof = structuredClone(evidence);
    const tariff = structuredClone(reads.groupTariff);
    change({ state, fresh, proof, tariff });
    let msg = { _subscriptionBooking: state, payload: structuredClone(exercise), statusCode: 200 };
    for (let hop = 0; hop < 30; hop++) {
      const outputs = route(msg, { warn() {}, error() {} }, { get() {} }, runtime);
      const port = outputs.findIndex(Boolean);
      msg = outputs[port];
      if (port === 4) return { stopped: msg.payload.details?.code || 'refused' };
      if (state.step === 'operation_insert' || state.step === 'booking_create') return { state, msg };
      if (state.step === 'lk1_policy_decision') { evaluate(msg); continue; }
      if (['lk1_operation_find', 'lk1_usage_operations'].includes(state.step)) { msg.payload = []; continue; }
      const responses = { residency_context: proof, lk1_event_tariff: tariff,
        product_owned_recheck: { content: [fresh], totalElements: 1 },
        lk1_money_owned_subscriptions: { content: [fresh], totalElements: 1 },
        active_bookings: { content: [], totalElements: 0 }, history_bookings: { content: [], totalElements: 0 } };
      assert.ok(Object.hasOwn(responses, state.step), 'unexpected step ' + state.step);
      assert.equal(msg.method, state.step === 'residency_context' ? 'POST' : 'GET');
      msg = { ...msg, payload: responses[state.step], statusCode: 200, responseUrl: msg.url };
    }
    assert.fail('group booking did not reach a decision');
  }

  const prepared = drive(initial);
  assert.equal(prepared.stopped, undefined);
  assert.equal(prepared.state.step, 'operation_insert');
  assert.equal(prepared.state.lk1.decision.subscriptionVisitCount, 0);
  assert.equal(prepared.state.lk1.decision.benefit.finalPriceMinor, discount.amountMinor);
  const recheck = { ...prepared.state, step: 'exercise_recheck' };
  const result = drive(recheck);
  assert.equal(result.stopped, undefined);
  assert.equal(result.state.step, 'booking_create');
  assert.equal(result.msg.method, 'POST');
  assert.equal(result.msg.payload.paymentType, 'ON_PLACE');
  assert.equal(result.msg.payload.clientSubscriptionId, undefined);
  assert.equal(drive(initial, ({ state }) => { state.expectedGroupDiscount.amountMinor++; }).stopped,
    'GROUP_DISCOUNT_QUOTE_CHANGED');
  for (const change of [
    ({ fresh }) => { fresh.clientId = 'other'; },
    ({ fresh }) => { fresh.product.id = 'other'; },
    ({ fresh }) => { fresh.subscriptionId = 'other'; },
    ({ fresh }) => { fresh.refundedAt = evidence.purchasedAt; },
    ({ fresh }) => { fresh.isFrozen = true; },
    ({ fresh }) => { fresh.status = 'CANCELLED'; },
    ({ fresh }) => { fresh.transactionRefunds = [{ status: 'PENDING' }]; },
    ({ proof }) => { proof.context.policyDigest = 'sha256:' + 'b'.repeat(64); },
    ({ proof }) => { proof.context.clientSubscriptionId = 'other'; },
    ({ proof }) => { proof.context.instance.state = 'FROZEN'; },
    ({ proof }) => { proof.validUntil = new Date(0).toISOString(); },
    ({ tariff }) => { tariff[0].cost++; },
  ]) assert.ok(drive(recheck, change).stopped, String(change));
}
