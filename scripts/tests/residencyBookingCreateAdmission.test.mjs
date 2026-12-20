import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { RESIDENCY_PRODUCT_ID } from '../lib/residencyBookingContext.mjs';
import { composeResidencyCreateAdmission, FINALIZE_ID, ROUTER_ID } from '../patch_nodered_residency_create_admission.mjs';
import { composeResidencyCreateRecovery } from '../patch_nodered_residency_create_recovery.mjs';
import { composeResidencyCreateVerification } from '../patch_nodered_residency_create_verification.mjs';
import { residencyFixture } from './fixtures/residency-booking-context.mjs';

const refreshUrl = 'https://padlhub.su/api/internal/subscriptions/residency-booking-refresh';
const owner = 'fixture:client';
const selectedId = 'instance:fixture';
const station = '00000000-0000-4000-8000-000000000002';
const room = '00000000-0000-4000-8000-000000000003';
const operationId = 'operation:residency-create-fixture';
const handoffState = 'RESIDENCY_CREATE_REQUIRES_CUP_ADMISSION';
const moscowClock = instant => new Date(Date.parse(instant) + 3 * 3_600_000).toISOString();
const host = { warn() {}, error() {} };
const cas = modifiedCount => ({ acknowledged: true, matchedCount: 1, modifiedCount, upsertedCount: 0, upsertedId: null });
const enabled = {
  vivacrm_access_token: 'fixture-admin',
  vivacrm_token_expires_at: Date.now() + 60_000,
  subscriptions_residency_booking_enabled: true,
  subscriptions_runtime_environment: 'PROD',
  subscriptions_runtime_api_base_url: 'https://padlhub.su/api',
  subscriptions_runtime_context_integration_token: 'fixture-token-'.repeat(4),
};

function fixture(caller = 'split_create_readonly_preflight', paidNew = false) {
  const durationMinutes = paidNew ? 90 : 120;
  const basePriceMinor = paidNew ? 150_000 : 250_000;
  const now = Date.now();
  const cup = residencyFixture({ now });
  const localStart = moscowClock(cup.startsAt);
  const localEnd = moscowClock(new Date(Date.parse(cup.startsAt) + durationMinutes * 60_000).toISOString());
  const date = localStart.slice(0, 10);
  const fromTime = localStart.slice(11, 16);
  const toTime = localEnd.slice(11, 16);
  const target = {
    source: 'SPLIT_SERVER_CREATE_CONTEXT', directionId: 4588, typeId: 1613,
    studioId: station, roomId: room, maxClientsCount: 4, timeFrom: `${date}T${fromTime}+03:00`,
    timeTo: `${localEnd.slice(0, 10)}T${toTime}+03:00`,
  };
  const owned = {
    subscriptionId: selectedId, clientId: owner, productId: RESIDENCY_PRODUCT_ID,
    purchaseDate: cup.purchasedAt, status: paidNew ? 'NEW' : 'ACTIVE',
    activationDate: paidNew ? null : cup.context.instance.activeFrom,
    expirationDate: paidNew ? null : cup.context.instance.activeTo, visitsLeft: 0,
    hasStudioLimitation: false, hasTypeLimitation: true, availableTypes: [{ id: 839 }, { id: 2572 }],
    hasDirectionLimitation: true, availableDirections: [{ id: 7291 }],
  };
  const ctx = {
    step: 'prospective_subscriptions', caller, ...(caller === 'split' ? { action: 'book' } : {}),
    managedAction: 'CREATE_GAME',
    tenantKey: 'fixture', actorClientId: owner, clientSubscriptionId: selectedId,
    operationId, exerciseId: `preflight:${operationId}`, authHeader: 'Bearer fixture-user',
    lk1BeforeCreate: caller === 'split', lk1ApprovedActor: owner,
    lk1CreatePayload: { directionId: target.directionId, typeId: target.typeId,
      timeFrom: target.timeFrom, timeTo: target.timeTo, maxClientsCount: 4,
      roomId: room, trainers: [], requirements: [] },
    prospectiveTarget: target, subscriptionVisitCount: 2,
    lk1ProductIdentity: { tenantKey: 'fixture', actorClientId: owner, subscriptionId: selectedId,
      productId: RESIDENCY_PRODUCT_ID, name: 'Резидентство', purchaseDate: owned.purchaseDate },
    lk1TariffProof: { source: 'VIVA_EXISTING_TARIFF', amountMinor: basePriceMinor, stationId: station,
      roomId: room, durationMinutes, startsAt: target.timeFrom, observedAt: now },
  };
  delete cup.startsAt;
  return { ctx, target, owned, cup, msg: { _subscriptionBooking: ctx,
    req: { query: { operationId }, headers: { authorization: ctx.authHeader } },
    _splitCtx: { action: 'create', operationId, paymentRef: 'fixture:payment', date, fromTime, toTime,
      clientSubscriptionId: selectedId, roomId: room, studioId: station, maxClientsCount: 4,
      paymentMode: 'subscription', selectedPaymentMode: 'subscription', lk1TariffProof: ctx.lk1TariffProof },
    statusCode: 200, payload: { content: [owned], totalElements: 1 } } };
}

const helperSource = fs.readFileSync(new URL('../nodered_residency_booking_nodes/create-admission.js', import.meta.url), 'utf8');

test('Residency CREATE selects only the two server-owned stages for an open game', () => {
  const predicate = new Function('resolveCategory', 'residencyIdentity', `${helperSource}
return residencyCreateProspective;`)(
    target => target.directionId === 4588 ? 'open_game' : 'tournament',
    ctx => ctx.lk1ProductIdentity?.productId === RESIDENCY_PRODUCT_ID,
  );
  const { ctx, target } = fixture();
  assert.equal(predicate(ctx, target), true);
  for (const changes of [{ caller: 'http' }, { managedAction: 'JOIN_GAME' }, { action: 'release' }, { exerciseId: 'other' }]) {
    assert.equal(predicate({ ...ctx, ...changes }, target), false);
  }
  assert.equal(predicate(ctx, { ...target, source: 'CLIENT' }), false);
  assert.equal(predicate(ctx, { ...target, directionId: 7291 }), false);
  assert.equal(predicate({ ...ctx, caller: 'split', action: 'book', lk1BeforeCreate: true }, target), true);
  assert.equal(predicate({ ...ctx, caller: 'split', action: 'book', lk1BeforeCreate: false }, target), false);
  assert.throws(() => composeResidencyCreateAdmission([{ id: ROUTER_ID, type: 'function', func: 'return msg;' }]), /PREIMAGE_DRIFT/);
});

for (const paidNew of [false, true]) {
const snapshot = paidNew ? process.env.RESIDENCY_CREATE_RECOVERY_FIXTURE : process.env.RESIDENCY_CREATE_ADMISSION_FIXTURE;
test(`exact LK Games graph admits a CUP-priced CREATE with a Viva ${paidNew ? 'NEW' : 'ACTIVE'} subscription and no visit`, { skip: !snapshot }, () => {
  const original = JSON.parse(fs.readFileSync(snapshot));
  const { candidate } = paidNew
    ? composeResidencyCreateRecovery(fs.readFileSync(snapshot))
    : composeResidencyCreateAdmission(original);
  const changedNodes = [ROUTER_ID, paidNew ? 'lk_split_create_result_handler_20261113' : FINALIZE_ID];
  assert.deepEqual(candidate.filter((node, i) => node.func !== original[i].func).map(node => node.id).sort(),
    changedNodes.sort());
  const router = candidate.find(node => node.id === ROUTER_ID);
  const before = original.find(node => node.id === ROUTER_ID);
  for (const id of changedNodes) {
    const old = original.find(node => node.id === id);
    const current = candidate.find(node => node.id === id);
    assert.deepEqual({ ...current, func: old.func }, old);
  }
  const finalize = new Function('msg', 'node', 'global', candidate.find(node => node.id === FINALIZE_ID).func);
  const oldFinalize = new Function('msg', 'node', 'global', original.find(node => node.id === FINALIZE_ID).func);
  const split = new Function('msg', 'node', 'global', 'env', candidate.find(node => node.id === '8f7bd5b482fe9763').func);
  const run = new Function('msg', 'node', 'global', 'env', router.func);
  const unpatched = new Function('msg', 'node', 'global', 'env', before.func);
  const evaluator = new Function('msg', candidate.find(node => node.id === 'lk_subscription_managed_policy_20260820').func);
  const step = (msg, globals = enabled, fn = run) => {
    const outputs = fn(msg, host, { get: key => globals[key] }, { get: () => undefined });
    const index = outputs.findIndex(Boolean);
    assert.ok(index >= 0);
    return { index, msg: outputs[index] };
  };
  const reply = (msg, payload, statusCode = 200) => ({ ...msg, payload, statusCode, responseUrl: msg.url });

  if (paidNew) {
    const f = fixture('split', true);
    const key = 'lk-split-create-abcd012345abcd';
    f.ctx.operationId = f.msg._splitCtx.operationId = f.msg.req.query.operationId = key;
    f.ctx.exerciseId = `preflight:${key}`;
    let response = step(f.msg, enabled, unpatched);
    assert.equal(f.ctx.step, 'residency_context');
    response = step(reply(response.msg, f.cup), enabled, unpatched);
    assert.equal(f.ctx.step, 'lk1_money_owned_subscriptions');
    response = step(reply(response.msg, { content: [f.owned], totalElements: 1 }), enabled, unpatched);
    assert.equal(f.ctx.step, 'residency_context');
    response = step(reply(response.msg, f.cup), enabled, unpatched);
    assert.equal(response.index, 4);
    assert.equal(response.msg.statusCode, 202);
    assert.equal(response.msg.payload.details.code, 'LK1_MONEY_SUBSCRIPTION_VALIDITY_UNPROVEN');
    assert.equal(Buffer.byteLength(JSON.stringify(response.msg.payload)), 414);

    for (const defect of [
      { frozenAt: new Date().toISOString() },
      { status: 'HOLD' },
      { activationDate: new Date().toISOString() },
    ]) {
      const blocked = fixture('split', true);
      let output = step(blocked.msg);
      output = step(reply(output.msg, blocked.cup));
      Object.assign(blocked.owned, defect);
      output = step(reply(output.msg, { content: [blocked.owned], totalElements: 1 }));
      output = step(reply(output.msg, blocked.cup));
      assert.equal(output.index, 4);
      assert.equal(output.msg.statusCode, 409);
      assert.equal(output.msg.payload.details.code, 'RESIDENCY_CREATE_REJECTED_BEFORE_DISPATCH');
      assert.equal(blocked.ctx.operationKey, undefined);
    }
  } else {
    const refused = step(fixture().msg, enabled, unpatched);
    assert.equal(refused.index, 4);
    assert.equal(refused.msg.payload.details.code, 'SUBSCRIPTION_NOT_OWNED_OR_UNAVAILABLE');
  }

  const advisory = fixture('split_create_readonly_preflight', paidNew);
  const expectedCharge = paidNew ? 105_000 : 175_000;
  const handoff = step(advisory.msg);
  assert.equal(handoff.index, 4);
  assert.equal(handoff.msg.payload.state, handoffState);
  assert.equal(handoff.msg.method, undefined, 'the advisory pass must not emit a provider or CUP request');
  if (!paidNew) assert.equal(oldFinalize(structuredClone(handoff.msg), host, { get: () => undefined })[1].statusCode, 409);
  const forgedHandoff = structuredClone(handoff.msg);
  forgedHandoff.payload.operationId = 'other';
  assert.equal(finalize(forgedHandoff, host, { get: () => undefined })[1].statusCode, 409);
  const upperCase = structuredClone(handoff.msg);
  upperCase._subscriptionBooking.lk1ProductIdentity.productId = RESIDENCY_PRODUCT_ID.toUpperCase();
  assert.ok(finalize(upperCase, host, { get: () => undefined })[0]);
  const ready = finalize(handoff.msg, host, { get: () => undefined })[0];
  assert.equal(ready._splitCtx.lk1ReadOnlyApproval.actorClientId, owner);
  const redirected = split(ready, host, { get: key => enabled[key] }, { get: () => undefined });
  assert.equal(redirected[0], null, 'the handoff cannot send a Viva CREATE');
  assert.equal(redirected[3]?._subscriptionBooking?.lk1BeforeCreate, true, JSON.stringify(redirected[1]?.payload));
  assert.equal(redirected[3].method, 'GET');
  const noTariff = fixture();
  delete noTariff.ctx.lk1TariffProof;
  assert.equal(step(noTariff.msg).msg.payload.state, 'LK1_TARIFF_REQUIRED');

  {
    const { owned, cup } = advisory;
    let ctx = redirected[3]._subscriptionBooking;
    const profile = step(reply(redirected[3], { id: owner, phone: '79990000001' }));
    assert.equal(profile.index, 7, JSON.stringify(profile.msg.payload));
    ctx.step = 'lk1_product_identity_return';
    ctx.lk1ProductIdentity = { ...advisory.ctx.lk1ProductIdentity, tenantKey: ctx.tenantKey };
    const subscriptions = step(reply(profile.msg, {}));
    assert.equal(subscriptions.msg.method, 'GET');
    assert.equal(ctx.step, 'prospective_subscriptions');
    let output = step(reply(subscriptions.msg, { content: [owned], totalElements: 1 }));
    let cupReads = 0;
    for (let hop = 0; hop < 18; hop++) {
      const current = output.msg;
      if (output.index === 4 || ctx.step === 'operation_insert') break;
      switch (ctx.step) {
        case 'residency_context':
          assert.equal(output.index, 0);
          assert.equal(current.url, refreshUrl);
          assert.deepEqual(current.payload, { clientSubscriptionId: selectedId });
          cupReads++;
          output = step(reply(current, structuredClone(cup)));
          break;
        case 'lk1_money_owned_subscriptions':
          assert.equal(current.method, 'GET');
          output = step(reply(current, { content: [owned], totalElements: 1 }));
          break;
        case 'lk1_operation_find':
        case 'active_bookings':
        case 'history_bookings':
        case 'lk1_usage_operations':
          output = step(reply(current, []));
          break;
        case 'lk1_policy_decision':
          evaluator(current);
          assert.equal(current._managedSubscriptionPolicyDecision.subscriptionVisitCount, 0);
          assert.equal(current._managedSubscriptionPolicyDecision.benefit.finalPriceMinor, expectedCharge);
          output = step(current);
          break;
        default:
          assert.fail(`Unexpected CREATE step ${ctx.step} / ${output.index}`);
      }
    }
    assert.ok(cupReads > 0);
    assert.equal(ctx.step, 'operation_insert', JSON.stringify(output.msg.payload));
    assert.equal(output.index, 2);
    assert.equal(ctx.lk1.decision.benefit.finalPriceMinor, expectedCharge);
    assert.equal(ctx.subscriptionVisitCount, 0);

    const persisted = output.msg.payload[0];
    const inserted = step(reply(output.msg, { acknowledged: true, insertedId: persisted._id }));
    assert.equal(ctx.step, 'lk1_create_attempt_saved', JSON.stringify(inserted.msg.payload));
    assert.equal(inserted.index, 3);
    const lostCas = step(reply(structuredClone(inserted.msg), cas(0)));
    assert.equal(lostCas.msg.payload.details.code, 'LK1_CREATE_ATTEMPT_NOT_OWNED');
    const ack = step(reply(inserted.msg, cas(1)));
    assert.equal(ack.msg.payload.state, 'LK1_CREATE_ATTEMPT_BOUND', JSON.stringify(ack.msg.payload));
    const createContinuation = finalize(ack.msg, host, { get: () => undefined });
    assert.ok(createContinuation[0], JSON.stringify(createContinuation[1]?.payload));
    const create = split(createContinuation[0], host, { get: key => enabled[key] }, { get: () => undefined })[0];
    assert.equal(create?.method, 'POST');
    assert.match(create.url, /\/exercises$/);
    assert.deepEqual(create.payload, ctx.lk1CreatePayload);

    const createAttemptedAt = ctx.lk1.createAttemptedAt;
    const actualExercise = { ...ctx.prospectiveTarget, id: 'fixture:created-exercise', availableClientSubscriptions: [] };
    const afterCreate = split(reply(create, actualExercise, 201), host, { get: key => enabled[key] }, { get: () => undefined });
    assert.ok(afterCreate[3], JSON.stringify(afterCreate[1]?.payload));
    ctx = afterCreate[3]._subscriptionBooking;
    const profileAfterCreate = step(reply(afterCreate[3], { id: owner, phone: '79990000001' }));
    assert.equal(profileAfterCreate.index, 7, JSON.stringify(profileAfterCreate.msg.payload));
    ctx.step = 'lk1_product_identity_return';
    ctx.lk1ProductIdentity = { ...advisory.ctx.lk1ProductIdentity, tenantKey: ctx.tenantKey };
    output = step(reply(profileAfterCreate.msg, {}));
    assert.equal(ctx.step, 'exercise');
    for (let hop = 0; hop < 18 && ctx.step !== 'booking_create' && output.index !== 4; hop++) {
      const current = output.msg;
      switch (ctx.step) {
        case 'exercise':
        case 'exercise_recheck':
          output = step(reply(current, actualExercise));
          break;
        case 'lk1_operation_find':
          output = step(reply(current, [{ ...persisted, state: 'PENDING_CONFIRMATION',
            lk1: { ...persisted.lk1, createAttemptedAt } }]));
          break;
        case 'lk1_create_booking_bound':
          output = step(reply(current, cas(1)));
          break;
        case 'residency_context':
          output = step(reply(current, structuredClone(cup)));
          break;
        case 'product_owned_recheck':
        case 'lk1_money_owned_subscriptions':
          output = step(reply(current, { content: [owned], totalElements: 1 }));
          break;
        default:
          assert.fail(`Unexpected booking recheck step ${ctx.step} / ${output.index}`);
      }
    }
    assert.equal(ctx.step, 'booking_create', JSON.stringify(output.msg.payload));
    assert.equal(output.msg.method, 'POST');
    assert.equal(output.msg.payload.paymentType, 'ON_PLACE');
    assert.equal(output.msg.payload.clientSubscriptionId, undefined);
    assert.equal(output.msg.payload.count, undefined);

    const booking = { id: 'fixture:booking', exerciseId: actualExercise.id, exerciseDate: ctx.serviceDate,
      clientId: owner, paymentType: 'ON_PLACE' };
    output = step(reply(output.msg, booking, 201));
    assert.equal(ctx.step, 'operation_accept');
    output = step(reply(output.msg, cas(1)));
    assert.equal(ctx.step, 'confirmation_bookings');
    output = step(reply(output.msg, [booking]));
    assert.equal(ctx.step, 'operation_confirm', JSON.stringify(output.msg.payload));
    output = step(reply(output.msg, cas(1)));
    assert.equal(ctx.step, 'lk1_payment_products', JSON.stringify(output.msg.payload));
    const carrierId = 'fixture:service';
    output = step(reply(output.msg, [{ id: carrierId, cost: 1_000_000, type: 'SERVICE', productType: 'SERVICE' }]));
    const finalizer = finalize(output.msg, host, { get: () => undefined });
    const serialized = split(finalizer[0], host, { get: key => enabled[key] }, { get: () => undefined });
    assert.equal(serialized[0], null, 'payment cannot start before the persisted attempt');
    output = step(reply(serialized[3], { id: owner, phone: '79990000001' }));
    assert.equal(ctx.step, 'lk1_payment_attempt_saved', JSON.stringify(output.msg.payload));
    assert.equal(step(reply(structuredClone(output.msg), cas(0))).msg.payload.details.code, 'LK1_PAYMENT_ATTEMPT_NOT_OWNED');
    output = step(reply(output.msg, cas(1)));
    assert.equal(ctx.step, 'lk1_transaction_create');
    assert.match(output.msg.url, /\/transactions$/);
    assert.deepEqual(output.msg.payload.products, [{ id: carrierId, count: 1, customAmount: null,
      type: 'SERVICE', discount: 1_000_000 - expectedCharge, bookingIds: [booking.id] }]);
    output = step(reply(output.msg, { id: 'fixture:transaction' }, 201));
    output = step(reply(output.msg, cas(1)));
    assert.equal(output.msg.method, 'GET');
    output = step(reply(output.msg, { id: 'fixture:transaction', clientId: owner,
      bookingIds: [booking.id], toPayMinor: expectedCharge, currency: 'RUB', paymentUrl: 'https://checkout.invalid/fixture-only' }));
    output = step(reply(output.msg, cas(1)));
    const checkout = split(finalize(output.msg, host, { get: () => undefined })[0], host,
      { get: key => enabled[key] }, { get: () => undefined })[1];
    assert.equal(checkout.payload.toPayMinor, expectedCharge);
    assert.equal(checkout.payload.subscriptionVisitCount, 0);
    assert.equal(checkout.payload.paid, false);
  }

  for (const [label, change, expectCup] of [
    ['different product', f => { f.ctx.lk1ProductIdentity.productId = '00000000-0000-4000-8000-000000000004'; }, false],
    ['different owner', f => { f.owned.clientId = 'fixture:someone-else'; }, false],
    ['contradictory product', f => { f.owned.productId = '00000000-0000-4000-8000-000000000004'; }, false],
    ['incomplete provider page', f => { f.msg.payload.last = false; }, false],
    ['expired CUP decision', f => { f.cup.validUntil = '2000-01-01T00:00:00Z'; }, true],
    ['tuple omitted from policy', f => { f.target.directionId = 9999; }, true],
  ]) {
    const f = fixture(expectCup ? 'split' : 'split_create_readonly_preflight');
    change(f);
    let result = step(f.msg);
    if (expectCup) {
      assert.equal(result.msg.url, refreshUrl, label);
      result = step(reply(result.msg, f.cup));
    }
    assert.equal(result.index, 4, label);
    assert.notEqual(result.msg.statusCode, 200, label);
  }
  const disabled = step(fixture('split').msg, { ...enabled, subscriptions_residency_booking_enabled: false });
  assert.equal(disabled.index, 4);
  assert.equal(disabled.msg.payload.details.reasonCode ?? disabled.msg.payload.details.code, 'RESIDENCY_BOOKING_NOT_CONFIGURED');
});
}

const verificationSnapshot = process.env.RESIDENCY_CREATE_VERIFICATION_FIXTURE;
test('exact CREATE gateway classifies CUP 503 and term refusals before any booking dispatch', { skip: !verificationSnapshot }, () => {
  const { candidate } = composeResidencyCreateVerification(fs.readFileSync(verificationSnapshot));
  const run = new Function('msg', 'node', 'global', 'env', candidate.find(node => node.id === ROUTER_ID).func);
  const step = msg => run(msg, host, { get: key => enabled[key] }, { get: () => undefined });
  const replyToCup = (context, statusCode, payload, responseUrl = refreshUrl) => {
    const initial = step(context.msg);
    const outgoing = initial[0];
    assert.equal(outgoing?.url, refreshUrl);
    const outputs = step({ ...outgoing, statusCode, payload, responseUrl });
    assert.equal(outputs.filter(Boolean).length, 1);
    assert.equal(context.ctx.operationKey, undefined);
    assert.equal(outputs[4]?.statusCode, 409);
    assert.equal(outputs[4]?.payload.details.code, 'RESIDENCY_CREATE_REJECTED_BEFORE_DISPATCH');
    return outputs[4].payload.details.reasonCode;
  };

  const cupFailure = { error: { code: 'UPSTREAM_UNAVAILABLE', details: { domainCode: 'RESIDENCY_SYNC_ADMISSION_STOPPED' } } };
  assert.equal(replyToCup(fixture('split'), 503, cupFailure), 'RESIDENCY_BOOKING_CONTEXT_TEMPORARY');
  assert.equal(replyToCup(fixture('split'), 503, cupFailure, 'https://other.invalid'), 'RESIDENCY_BOOKING_CONTEXT_UNAVAILABLE');

  const expiredBeforeGameEnd = fixture('split');
  const end = Date.parse(expiredBeforeGameEnd.target.timeTo) - 60_000;
  const purchasedAt = new Date(end - 30 * 86_400_000).toISOString();
  Object.assign(expiredBeforeGameEnd.cup.context.instance, { activeFrom: purchasedAt, activeTo: new Date(end).toISOString() });
  expiredBeforeGameEnd.cup.purchasedAt = purchasedAt;
  assert.equal(replyToCup(expiredBeforeGameEnd, 200, expiredBeforeGameEnd.cup), 'SUBSCRIPTION_DATE_NOT_COVERED');
});
