import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { hubGatewaySource } from '../lib/eventPaymentSources.mjs';
import { patchLevelManagedBookingSource } from '../lib/levelGroupBookingSources.mjs';
import { extractSubscriptionPricePreviewSource } from '../lib/subscriptionPricePreviewSources.mjs';
import { trainingOwnerRouterSource } from '../patch_nodered_training_registration_owner.mjs';
import { Harness } from './helpers/trainingRegistrationOwnerHarness.mjs';
import { trialGroupNodes, TRIAL_BOOKING_ID } from '../prepare_trial_group_eligibility_candidate.mjs';
import { composeLevelGroupBookingCandidate, LEVEL_GROUP_ROUTE } from '../prepare_level_group_booking_candidate.mjs';

const read = path => fs.readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const sha = value => createHash('sha256').update(value).digest('hex');
const managedSource = read('nodered_subscription_booking_nodes/fn_subscription_booking_router.js');
const trialNodes = trialGroupNodes('test-tab', 'test-client');
const trial = trialNodes.find(node => node.id.endsWith('_router'));
const managedHttp = { id: 'lk_subscription_booking_http_20260804', type: 'http request',
  z: 'test-tab', senderr: true, wires: [[TRIAL_BOOKING_ID]] };
const source = [{ id: 'test-tab', type: 'tab' }, { id: 'test-client', type: 'mongodb4-client' },
  { id: TRIAL_BOOKING_ID, type: 'function', z: 'test-tab', func: managedSource,
    wires: [[managedHttp.id], [], [], [], [], [], []] }, managedHttp, ...trialNodes];
const pins = { managed: sha(managedSource), trial: sha(trial.func) };
const graph = composeLevelGroupBookingCandidate(source, pins);
const candidateOrdinary = graph.find(node => node.id === 'lk_level_group_local_v1_router').func;
const candidateManaged = graph.find(node => node.id === TRIAL_BOOKING_ID).func;
const env = { VIVA_TENANT_KEY: 'synthetic', LK_TRAINING_LEVEL_MODE: 'enforce',
  LK_TRAINING_LEVEL_CUP_ORIGIN: 'http://127.0.0.1:21001', LK_TRAINING_LEVEL_CUP_TOKEN: 'synthetic-unit-fixture-secret',
  LK_TRAINING_LEVEL_VIVA_TENANT: 'synthetic', LK_TRAINING_LEVEL_GROUP_TYPE_IDS: '605,1755',
  LK_TRAINING_LEVEL_VIVA_FIXTURE_ORIGIN: 'http://127.0.0.1:21002' };
const run = (body, localEnv = env) => {
  const fn = new Function('msg', 'global', 'node', 'env', body);
  return msg => fn(msg, { get() {}, set() {} }, { warn() {} }, { get: key => localEnv[key] });
};
const ordinary = run(candidateOrdinary);
const managed = run(candidateManaged);
const reply = (fn, msg, payload, statusCode = 200) => {
  msg.payload = payload;
  msg.statusCode = statusCode;
  msg.responseUrl = msg.url;
  return fn(msg);
};
const exercise = { id: 'synthetic-exercise', type: { id: 605 }, direction: { id: 3700 },
  studio: { id: 'synthetic-station' }, timeFrom: new Date(Date.now() + 86400000).toISOString(),
  timeTo: new Date(Date.now() + 90000000).toISOString() };
const actor = { id: 'synthetic-actor', phone: 'synthetic-profile-phone' };
const decision = (msg, patch = {}) => ({ schemaVersion: 2, requestId: msg.payload.requestId,
  tenantId: 'synthetic', typeId: 605, directionId: 3700, enforced: true, shadow: false,
  decision: 'ALLOW', code: 'ELIGIBLE', retryable: false, rule: { minLevel: 3, maxLevel: 5.5 },
  evaluatedAt: new Date().toISOString(), ...patch });
const command = (fields = {}) => ({ _msgid: 'synthetic-preview',
  req: { headers: { authorization: 'Bearer fixture' }, query: { operationId: 'synthetic-operation' } },
  payload: { exerciseId: exercise.id, productId: 'synthetic-product', source: 'one-time', ...fields } });

test('only LEVEL reads enter dedicated HTTP and return through its scoped catch', () => {
  const byId = new Map(graph.map(node => [node.id, node]));
  for (const router of [TRIAL_BOOKING_ID, trial.id, 'lk_level_group_local_v1_router']) {
    const routing = byId.get(byId.get(router).wires[0][0]);
    const send = run(routing.func, { LK_TRAINING_LEVEL_MODE: 'shadow' });
    const [separate, previous] = routing.wires.map(([id]) => byId.get(id));
    const privateRead = { _subscriptionBooking: { step: 'level_group_managed_evaluate' } };
    const providerWrite = { _subscriptionBooking: { step: 'booking_create' } };
    assert.deepEqual(send(privateRead), [privateRead, null]);
    assert.equal(privateRead.requestTimeout, 1200);
    assert.deepEqual(send(providerWrite), [null, providerWrite]);
    assert.equal(providerWrite.requestTimeout, undefined);
    assert.equal(previous.wires[0][0], router);
    assert.equal(separate.wires[0][0], router);
    assert.ok(graph.some(node => node.type === 'catch' && node.scope?.[0] === separate.id
      && node.wires?.[0]?.[0] === router));
  }
});

function prepareOrdinary(sourceName = 'one-time', promoCode = null, fields = {}, writer = ordinary,
  provider = 'http://127.0.0.1:21002', targetFields = {}) {
  const msg = command({ source: sourceName, promoCode });
  assert.ok(writer(msg)[0]);
  assert.equal(msg.url, provider + '/end-user/api/v1/synthetic/profile');
  assert.ok(reply(writer, msg, actor)[1]);
  assert.ok(reply(writer, msg, [])[1]);
  assert.ok(reply(writer, msg, [])[0]);
  assert.match(msg.url, /\/bookings\?size=1000$/);
  assert.ok(reply(writer, msg, { last: true, content: [], totalElements: 0 })[0]);
  const product = { id: 'synthetic-product', name: 'Synthetic product',
    type: sourceName === 'subscription' ? 'SUBSCRIPTION' : 'SERVICE', ...fields };
  const target = { ...exercise, availableClientOneTimes: [product], ...targetFields };
  assert.ok(reply(writer, msg, target)[0]);
  assert.match(msg.url, sourceName === 'subscription' ? /products\/subscriptions/ : /products\/one-times/);
  assert.ok(reply(writer, msg, [product])[0]);
  return { msg, target };
}

function prepareOrdinaryDecision(sourceName, promoCode, fields, writer = ordinary) {
  const { msg, target } = prepareOrdinary(sourceName, promoCode, fields, writer);
  assert.ok(reply(writer, msg, target)[0]);
  assert.match(msg.url, /internal\/training-eligibility\/evaluate$/);
  assert.equal(msg.payload.clientId, actor.id);
  assert.equal(msg.payload.vivaTypeId, 605);
  assert.equal(msg.headers.Authorization, undefined);
  return msg;
}

test('ordinary rebook binds a terminal transaction to a cancelled booking through provider readback', () => {
  const context = { ...env, LK_TRAINING_LEVEL_REBOOK_FIXTURE_ENABLED: 'true' };
  const writer = run(candidateOrdinary, context);
  const target = { ...exercise, availableClientOneTimes: [] };
  const offer = { id: 'synthetic-product', name: 'Synthetic offer', type: 'SERVICE' };
  const old = { _id: `trial-group-target-v2:${JSON.stringify(['synthetic', actor.id, exercise.id])}`,
    schemaVersion: 2, tenantKey: 'synthetic', actorClientId: actor.id, exerciseId: exercise.id,
    operationId: 'original-attempt', transactionId: 'original-payment', state: 'CREATED', generation: 1, revision: 2,
    fingerprint: JSON.stringify([exercise.id, offer.id, 'one-time', null]) };
  const cancelled = { id: 'cancelled-booking', exerciseId: exercise.id, clientId: actor.id, status: 'CANCELLED',
    transactionStatus: { transactionId: old.transactionId } };
  const evidence = { tenantKey: old.tenantKey, clientId: actor.id, exerciseId: exercise.id,
    transactionId: old.transactionId, transactionStatus: 'REFUNDED' };
  const bookingHistory = { number: 0, totalPages: 1, last: true, totalElements: 1, content: [cancelled] };
  const emptyActive = { number: 0, totalPages: 0, last: true, totalElements: 0, content: [] };
  const upsertAck = { acknowledged: true, matchedCount: 1, modifiedCount: 1, upsertedCount: 0 };
  const start = (operationId, saved = old) => {
    const msg = command();
    msg.req.query.operationId = operationId;
    assert.ok(writer(msg)[0]);
    assert.ok(reply(writer, msg, actor)[1]);
    const out = reply(writer, msg, [saved]);
    assert.ok(out[0]);
    return msg;
  };
  const request = (operationId, code = 'ELIGIBLE') => {
    const msg = start(operationId);
    assert.match(msg.url, /transactions\/original-payment\/status$/);
    assert.equal(msg.method, 'GET');
    const observedAt = msg._subscriptionBooking.levelGroupRebook.observedAt;
    assert.ok(reply(writer, msg, evidence)[0]);
    assert.match(msg.url, /bookings\/history\?includeCanceled=true&size=1000&page=0$/);
    assert.ok(reply(writer, msg, bookingHistory)[0]);
    assert.match(msg.url, /\/bookings\?size=1000$/);
    assert.ok(reply(writer, msg, emptyActive)[0]);
    assert.ok(reply(writer, msg, target)[0]);
    assert.ok(reply(writer, msg, [offer])[0]);
    assert.ok(reply(writer, msg, target)[0]);
    assert.match(msg.url, /internal\/training-eligibility\/evaluate$/);
    const out = reply(writer, msg, decision(msg, { code, decision: code === 'ELIGIBLE' ? 'ALLOW' : 'DENY' }));
    return { msg, out, observedAt };
  };

  const allowed = request('new-attempt');
  assert.ok(allowed.out[3]);
  const [filter, change, options] = structuredClone(allowed.msg.payload);
  assert.deepEqual(filter, old);
  assert.deepEqual(options, { writeConcern: { w: 'majority', j: true } });
  assert.deepEqual(change.$push.rebookHistory, { operationId: old.operationId, transactionId: old.transactionId,
    fingerprint: old.fingerprint, generation: 1, revision: 2, bookingId: cancelled.id,
    transactionState: 'REFUNDED', observedAt: allowed.observedAt });
  const saved = { ...old, ...change.$set, rebookHistory: [change.$push.rebookHistory] };
  assert.equal(saved.generation, 2);
  assert.equal(saved.revision, 3);
  assert.ok(reply(writer, allowed.msg, upsertAck)[0]);
  assert.equal(allowed.msg.method, 'POST');
  assert.match(allowed.msg.url, /\/transactions$/);
  assert.ok(reply(writer, allowed.msg, { id: 'new-payment' })[3]);
  assert.deepEqual(allowed.msg.payload[0], { _id: old._id, state: 'ATTEMPTING', fingerprint: old.fingerprint,
    operationId: 'new-attempt', generation: 2, revision: 3 });
  assert.equal(allowed.msg.payload[1].$set.revision, 4);
  const save = structuredClone(allowed.msg.payload);
  assert.ok(reply(writer, allowed.msg, upsertAck)[0]);
  assert.match(allowed.msg.url, /new-payment\/status$/);
  assert.ok(reply(writer, allowed.msg, { id: 'new-payment', clientId: actor.id, state: 'PAID' })[4]);
  assert.equal(allowed.msg.payload.id, 'new-payment');

  for (const [retryRow, label] of [[saved, 'winning generation'], [old, 'stale predecessor'], [null, 'missing row']]) {
    const lost = request('concurrent-attempt');
    assert.ok(lost.out[3]);
    assert.ok(reply(writer, lost.msg, { ...upsertAck, matchedCount: 0, modifiedCount: 0 })[1]);
    const out = reply(writer, lost.msg, retryRow ? [retryRow] : []);
    assert.ok(out[4], label);
    assert.equal(out[0], null, label);
    assert.equal(lost.msg.statusCode, 202, label);
  }
  const replay = start(old.operationId, saved);
  assert.match(replay.url, /original-payment\/status$/);
  assert.equal(replay.method, 'GET');
  assert.ok(reply(writer, replay, { id: old.transactionId, clientId: actor.id, state: 'REFUNDED' })[4]);
  assert.equal(replay.payload.id, old.transactionId);

  const denied = request('now-outside-range', 'OUT_OF_RANGE');
  assert.ok(denied.out[4]);
  assert.equal(denied.out[3], null);
  assert.equal(denied.msg.statusCode, 409);
  for (const change of [{ LK_TRAINING_LEVEL_MODE: 'off' }, { LK_TRAINING_LEVEL_VIVA_FIXTURE_ORIGIN: 'http://127.0.0.1:21003' }]) {
    const attempt = request('changed-before-ack');
    assert.ok(attempt.out[3]);
    const switched = run(candidateOrdinary, { ...context, ...change });
    const out = reply(switched, attempt.msg, upsertAck);
    assert.ok(out[4]);
    assert.equal(out[0], null);
    assert.equal(attempt.msg.statusCode, 202);
  }
  for (const transaction of [{ id: old.transactionId }, { id: 'new-payment', transactionId: 'conflicting-payment' }]) {
    const attempt = request('ambiguous-payment');
    assert.ok(attempt.out[3]);
    assert.ok(reply(writer, attempt.msg, upsertAck)[0]);
    const out = reply(writer, attempt.msg, transaction);
    assert.ok(out[4]);
    assert.equal(out[3], null);
    assert.equal(attempt.msg.statusCode, 202);
  }
  for (const patch of [
    { transactionId: 'other-payment' },
    { transactionId: undefined },
    { clientId: undefined },
    { playerId: 'foreign-actor' },
    { state: 'PAID' },
    { transactionStatus: 'REFUND' },
  ]) {
    const wrong = start('wrong-predecessor');
    const refused = reply(writer, wrong, { ...evidence, ...patch });
    assert.ok(refused[4]);
    assert.equal(wrong.statusCode, 202);
    assert.equal(refused[0], null);
  }
  for (const listing of [
    { content: [{ ...cancelled, status: 'CONFIRMED' }] },
    { content: [{ ...cancelled, state: 'ACTIVE' }] },
    { content: [{ ...cancelled, client: { id: 'foreign-actor' } }] },
    { content: [{ ...cancelled, client: { clientId: 'foreign-actor' } }] },
    { content: [{ ...cancelled, bookingStatus: 'ACTIVE' }] },
    { content: [{ ...cancelled, canceled: false }] },
    { content: [{ ...cancelled, transactionStatus: undefined }] },
    { content: [{ ...cancelled, transactionId: 'other-payment' }] },
    { content: [cancelled, { ...cancelled, id: 'duplicate-predecessor' }] },
    { content: [cancelled, { ...cancelled, id: 'other', exercise: { id: 'other-exercise' }, status: 'CONFIRMED' }] },
    { content: [cancelled], totalPages: 2 },
    { content: [cancelled], number: undefined },
  ]) {
    const active = start('still-booked');
    assert.ok(reply(writer, active, evidence)[0]);
    const out = reply(writer, active, { ...bookingHistory, totalElements: listing.content.length, ...listing });
    assert.ok(out[4]);
    assert.equal(out[0], null);
    assert.equal(active.statusCode, 202);
  }
  const active = start('booking-absent-from-history');
  assert.ok(reply(writer, active, evidence)[0]);
  assert.ok(reply(writer, active, bookingHistory)[0]);
  const retry = reply(writer, active, { ...emptyActive, totalPages: 1, totalElements: 1,
    content: [{ id: 'active-booking', exerciseId: exercise.id, state: 'ACTIVE' }] });
  assert.ok(retry[4]);
  assert.equal(retry[3], null);
  assert.equal(active.statusCode, 202);
  for (const [label, reads] of [
    ['status', []], ['history', [evidence]], ['active', [evidence, bookingHistory]],
  ]) {
    const partial = start('partial-' + label);
    for (const outcome of reads) assert.ok(reply(writer, partial, outcome)[0]);
    const payload = { status: evidence, history: bookingHistory, active: emptyActive }[label];
    const out = reply(writer, partial, payload, 206);
    assert.ok(out[4]);
    assert.equal(out[0], null);
    assert.equal(out[3], null);
  }
  const rightPurchase = command({ source: 'subscription' });
  assert.ok(writer(rightPurchase)[0]);
  assert.ok(reply(writer, rightPurchase, actor)[1]);
  const rightPurchaseResult = reply(writer, rightPurchase, [old]);
  assert.ok(rightPurchaseResult[4]);
  assert.equal(rightPurchaseResult[0], null);
  assert.equal(rightPurchase.statusCode, 202);
  const evidenceFile = process.env.LEVEL_FIXTURE_REBOOK_COMMANDS;
  if (evidenceFile) fs.writeFileSync(evidenceFile, JSON.stringify({ old, reserve: [filter, change, options], save }, null, 2) + '\n');
});

test('LEVEL graph pins existing owners and adds its own route with shared operation store', () => {
  assert.deepEqual(graph.filter(node => node.url === LEVEL_GROUP_ROUTE).map(node => node.method), ['post', 'options']);
  assert.throws(() => composeLevelGroupBookingCandidate(graph, pins), /pinned/);
  assert.throws(() => composeLevelGroupBookingCandidate(source, { ...pins, trial: 'wrong' }), /pinned/);
  assert.equal(graph.find(node => node.id === 'lk_level_group_local_v1_find').collection, 'lk_trial_group_checkout_ops');
  assert.match(hubGatewaySource(), /lk1_ingress_reclaim/);
});

test('preview returns the range and refusal without a booking or transaction branch', () => {
  const msg = command({ action: 'check' });
  assert.ok(ordinary(msg)[0]);
  assert.ok(reply(ordinary, msg, actor)[0]);
  assert.ok(reply(ordinary, msg, exercise)[0]);
  const response = reply(ordinary, msg, decision(msg, { decision: 'DENY', code: 'OUT_OF_RANGE' }));
  assert.ok(response[4]);
  assert.equal(msg.statusCode, 409);
  assert.deepEqual(msg.payload.range, { minLevel: 3, maxLevel: 5.5 });
  assert.equal(msg.payload.details.code, 'LEVEL_NOT_ALLOWED');
  assert.equal(response[2], null);
});

test('ordinary purchase, owned visit, pack and promo dispatch only after exact ALLOW and insert ACK', () => {
  for (const [sourceName, promo] of [['one-time', null], ['client-one-time', null], ['subscription', null], ['one-time', 'synthetic-promo']]) {
    const msg = prepareOrdinaryDecision(sourceName, promo, sourceName === 'subscription'
      ? { productId: 'synthetic-product', id: undefined, subscriptionId: 'synthetic-subscription' } : {});
    const insert = reply(ordinary, msg, decision(msg));
    assert.ok(insert[2]);
    assert.equal(insert[0], null);
    const row = msg.payload[0];
    assert.equal(row.levelAdmission.typeId, 605);
    assert.doesNotMatch(JSON.stringify(row), /Bearer|synthetic-profile-phone/);
    const send = reply(ordinary, msg, { acknowledged: true, insertedId: row._id });
    assert.ok(send[0]);
    assert.equal(msg.method, 'POST');
    assert.match(msg.url, /^http:\/\/127\.0\.0\.1:21002\/.*\/transactions$/);
    assert.equal(msg.payload.promoCode, promo);
    assert.equal(msg.payload.products[0].type, sourceName === 'subscription' ? 'SUBSCRIPTION' : 'SERVICE');
    assert.equal(msg.headers['x-cup-training-eligibility-token'], undefined);
    if (sourceName === 'subscription') {
      assert.equal(msg.payload.products[0].subscriptionId, 'synthetic-subscription');
      assert.equal(msg.payload.products[0].clientSubscriptionId, undefined);
    }
  }
});

test('ordinary T05 enforces distinct inclusive ranges for two directions of one Viva type', async t => {
  const directions = new Map([
    [3700, { minLevel: 2, maxLevel: 3 }],
    [3701, { minLevel: 4, maxLevel: 5 }],
  ]);
  for (const [directionId, level, allowed] of [[3700, 3, true], [3701, 3, false],
    [3700, 4, false], [3701, 4, true]]) {
    await t.test(`direction ${directionId}, player level ${level}`, () => {
      const { msg, target } = prepareOrdinary('one-time', null, {}, ordinary, undefined, {
        direction: { id: directionId },
      });
      const exerciseRead = reply(ordinary, msg, target);
      assert.ok(exerciseRead[0]);
      assert.equal(exerciseRead[2], null);
      assert.match(msg.url, /internal\/training-eligibility\/evaluate$/);
      assert.equal(msg.payload.vivaTypeId, 605);
      assert.equal(msg.payload.targetScope, 'DIRECTION');
      assert.equal(msg.payload.directionId, directionId);
      const rule = directions.get(msg.payload.directionId);
      const inRange = level >= rule.minLevel && level <= rule.maxLevel;
      const out = reply(ordinary, msg, decision(msg, { directionId, rule,
        decision: inRange ? 'ALLOW' : 'DENY', code: inRange ? 'ELIGIBLE' : 'OUT_OF_RANGE' }));
      assert.equal(Boolean(out[2]), allowed);
      assert.equal(out[0], null);
      if (allowed) {
        const [row] = msg.payload;
        assert.equal(row.levelAdmission.directionId, directionId);
        assert.ok(reply(ordinary, msg, { acknowledged: true, insertedId: row._id })[0]);
        assert.equal(msg.method, 'POST');
        assert.match(msg.url, /\/transactions$/);
      } else {
        assert.equal(msg.statusCode, 409);
        assert.deepEqual(msg.payload.range, rule);
      }
    });
  }
});

test('checkout rejects a caller-supplied direction before making a provider request', () => {
  const msg = command({ directionId: 3701 });
  const out = ordinary(msg);
  assert.ok(out[4]);
  assert.equal(out[0], null);
  assert.equal(out[2], null);
  assert.equal(msg.statusCode, 400);
});

test('T05 refuses admission when server direction is absent, invalid or ambiguous', () => {
  for (const patch of [{ direction: null }, { direction: { id: 0 } }, { directionId: 3701 }]) {
    const msg = command({ action: 'check' });
    assert.ok(ordinary(msg)[0]);
    assert.ok(reply(ordinary, msg, actor)[0]);
    const out = reply(ordinary, msg, { ...exercise, ...patch });
    assert.ok(out[4]);
    assert.equal(out[0], null);
    assert.equal(out[2], null);
    assert.ok([409, 503].includes(msg.statusCode));
  }
});

test('new provider writes are zero for missing level, malformed response, wrong binding or unavailable CUP', () => {
  for (const [patch, code, http] of [
    [{ decision: 'DENY', code: 'LEVEL_UNKNOWN' }, 'PLAYER_LEVEL_REQUIRED', 409],
    [{ decision: 'DENY', code: 'LEVEL_IDENTITY_CONFLICT' }, 'LEVEL_IDENTITY_CONFLICT', 409],
    [{ decision: 'DENY', code: 'SOURCE_UNAVAILABLE', retryable: true }, 'PARTICIPATION_LEVEL_UNAVAILABLE', 503],
    [{ typeId: 847 }, 'PARTICIPATION_LEVEL_UNAVAILABLE', 503],
    [{ directionId: 3701 }, 'PARTICIPATION_LEVEL_UNAVAILABLE', 503],
    [{ schemaVersion: 1 }, 'PARTICIPATION_LEVEL_UNAVAILABLE', 503],
    [{ requestId: 'unrelated' }, 'PARTICIPATION_LEVEL_UNAVAILABLE', 503],
    [{ code: 'GUARD_DISABLED', enforced: false }, 'PARTICIPATION_LEVEL_UNAVAILABLE', 503],
  ]) {
    const msg = prepareOrdinaryDecision();
    const response = reply(ordinary, msg, decision(msg, patch));
    assert.equal(response[0], null);
    assert.equal(response[2], null);
    assert.equal(msg.statusCode, http);
    assert.equal(msg.payload.details.code, code);
  }
});

test('ordinary LEVEL off keeps guarded checkout available without consulting CUP', () => {
  const writer = run(candidateOrdinary, { ...env, LK_TRAINING_LEVEL_MODE: 'off',
    LK_TRAINING_LEVEL_CUP_ORIGIN: undefined, LK_TRAINING_LEVEL_CUP_TOKEN: undefined });
  const { msg, target } = prepareOrdinary('one-time', null, {}, writer);
  const insert = reply(writer, msg, target);
  assert.ok(insert[2]);
  assert.equal(insert[0], null);
  const row = msg.payload[0];
  assert.equal(Object.hasOwn(row, 'levelAdmission'), false);
  assert.ok(reply(writer, msg, { acknowledged: true, insertedId: row._id })[0]);
  assert.equal(msg.method, 'POST');
  assert.match(msg.url, /\/transactions$/);

  const preview = command({ action: 'check' });
  assert.ok(writer(preview)[0]);
  assert.ok(reply(writer, preview, actor)[0]);
  assert.ok(reply(writer, preview, exercise)[4]);
  assert.deepEqual(preview.payload, { range: null, allowed: true });

  const other = command({ action: 'check' });
  assert.ok(writer(other)[0]);
  assert.ok(reply(writer, other, actor)[0]);
  const result = reply(writer, other, { ...exercise, type: { id: 840 } });
  assert.ok(result[4]);
  assert.equal(result[2], null);
  assert.notEqual(other.statusCode, 200);
});

test('ordinary shadow allows the existing transaction path after CUP outages and target errors', () => {
  const writer = run(candidateOrdinary, { ...env, LK_TRAINING_LEVEL_MODE: 'shadow' });
  for (const [status, patch] of [[503, {}], [200, { decision: 'DENY', code: 'SOURCE_UNAVAILABLE', retryable: true }]]) {
    const msg = prepareOrdinaryDecision('one-time', null, {}, writer);
    const output = reply(writer, msg, decision(msg, { enforced: false, shadow: true, ...patch }), status);
    assert.ok(output[2]);
    assert.equal(output[0], null);
    const row = msg.payload[0];
    assert.equal(row.levelAdmission.mode, 'shadow');
    assert.ok(reply(writer, msg, { acknowledged: true, insertedId: row._id })[0]);
    assert.match(msg.url, /\/transactions$/);
  }
});

test('ordinary SHADOW with unavailable evaluation preserves the OFF transaction payload', () => {
  const runCheckout = (mode, source) => {
    const writer = run(candidateOrdinary, { ...env, LK_TRAINING_LEVEL_MODE: mode,
      LK_TRAINING_LEVEL_CUP_TOKEN: '' });
    const { msg, target } = prepareOrdinary(source, 'same-promo', {}, writer);
    const out = reply(writer, msg, target);
    assert.ok(out[2]);
    assert.equal(out[0], null);
    const [row] = msg.payload;
    assert.equal(row.operationId, 'synthetic-operation');
    assert.ok(reply(writer, msg, { acknowledged: true, insertedId: row._id })[0]);
    assert.equal(msg.method, 'POST');
    return { url: msg.url, payload: msg.payload };
  };
  for (const source of ['one-time', 'client-one-time', 'subscription']) {
    assert.deepEqual(runCheckout('shadow', source), runCheckout('off', source));
  }
});

test('ordinary server writer pins Viva transport and sends payment returns to the group schedule', () => {
  const server = { ...env, LK_TRAINING_LEVEL_MODE: 'off', LK_TRAINING_LEVEL_SERVER_WRITER_ENABLED: 'true',
    LK_TRAINING_LEVEL_VIVA_FIXTURE_ORIGIN: undefined };
  const writer = run(candidateOrdinary, server);
  const { msg, target } = prepareOrdinary('one-time', 'fixture-promo', {}, writer, 'https://api.vivacrm.ru');
  assert.ok(reply(writer, msg, target)[2]);
  const [row] = msg.payload;
  assert.ok(reply(writer, msg, { acknowledged: true, insertedId: row._id })[0]);
  assert.equal(msg.url, 'https://api.vivacrm.ru/end-user/api/v2/synthetic/transactions');
  const success = new URL(msg.payload.successUrl);
  const failure = new URL(msg.payload.failUrl);
  assert.equal(success.origin + success.pathname, 'https://padlhub.ru/group');
  assert.equal(failure.origin + failure.pathname, 'https://padlhub.ru/group');
  assert.equal(success.searchParams.get('groupExerciseId'), exercise.id);
  assert.equal(success.searchParams.get('authMode'), 'viva');
  assert.equal(success.searchParams.get('groupPaymentSuccess'), 'true');
  assert.equal(failure.searchParams.get('groupPaymentFailed'), 'true');
  assert.equal(msg.payload.promoCode, 'fixture-promo');
  const unsafeReturn = command({ returnAuthMode: 'https://elsewhere.invalid' });
  assert.ok(writer(unsafeReturn)[4]);
  assert.equal(unsafeReturn.statusCode, 400);
  assert.equal(unsafeReturn.url, undefined);
  for (const fixture of ['http://127.0.0.1:21002', 'https://elsewhere.invalid']) {
    const conflicting = run(candidateOrdinary, { ...server, LK_TRAINING_LEVEL_VIVA_FIXTURE_ORIGIN: fixture });
    const blocked = command();
    assert.ok(conflicting(blocked)[4]);
    assert.equal(blocked.statusCode, 503);
    assert.equal(blocked.url, undefined);
  }
});

test('ordinary checkout preserves the original read-only recovery after a bearer refresh', () => {
  const expired = command();
  expired.req.headers.authorization = 'Bearer expired-fixture';
  assert.ok(ordinary(expired)[0]);
  const unauthorized = reply(ordinary, expired, {}, 401);
  assert.deepEqual(unauthorized.map(Boolean), [false, false, false, false, true, false, false]);
  assert.equal(expired.statusCode, 401);
  assert.equal(expired.payload.details.code, 'TRIAL_CHECKOUT_AUTH_REQUIRED');

  const msg = command();
  msg.req.headers.authorization = 'Bearer renewed-fixture';
  assert.ok(ordinary(msg)[0]);
  assert.ok(reply(ordinary, msg, actor)[1]);
  const ctx = msg._subscriptionBooking;
  assert.equal(ctx.operationId, expired.req.query.operationId);
  const original = {
    _id: ctx.targetKey, tenantKey: ctx.tenantKey, actorClientId: ctx.actorClientId, exerciseId: ctx.exerciseId,
    operationId: ctx.operationId, state: 'CREATED', fingerprint: ctx.fingerprint, transactionId: 'existing-transaction',
  };
  assert.ok(reply(ordinary, msg, [original])[0]);
  assert.equal(msg.method, 'GET');
  assert.match(msg.url, /transactions\/existing-transaction\/status$/);
  assert.ok(reply(ordinary, msg, { id: 'existing-transaction', clientId: actor.id })[4]);
});

test('ordinary rebook remains pending on a cancelled provider row without a correlated successor', () => {
  const msg = command();
  assert.ok(ordinary(msg)[0]);
  assert.ok(reply(ordinary, msg, actor)[1]);
  assert.ok(reply(ordinary, msg, [])[1]);
  assert.ok(reply(ordinary, msg, [])[0]);
  assert.match(msg.url, /\/bookings\?size=1000$/);
  const response = reply(ordinary, msg, { last: true, totalElements: 1, content: [
    { id: 'previous-booking', exerciseId: exercise.id, status: 'CANCELLED' },
  ] });
  assert.ok(response[4]);
  assert.equal(response[0], null);
  assert.equal(response[2], null);
  assert.equal(msg.statusCode, 202);
});

test('ordinary LEVEL entrypoint resolves a shared GROUP type to the exact exercise category', () => {
  for (const mode of ['off', 'enforce']) {
    const writer = run(candidateOrdinary, { ...env, LK_TRAINING_LEVEL_MODE: mode,
      LK_TRAINING_LEVEL_GROUP_TYPE_IDS: '605,2349' });
    for (const directionId of [6181, 6306, 6307]) {
      const msg = command({ action: 'check' });
      assert.ok(writer(msg)[0]);
      assert.ok(reply(writer, msg, actor)[0]);
      const out = reply(writer, msg, { ...exercise, type: { id: 2349 }, direction: { id: directionId } });
      if (directionId === 6307 && mode === 'enforce') {
        assert.ok(out[0]);
        assert.match(msg.url, /internal\/training-eligibility\/evaluate$/);
      } else {
        assert.ok(out[4]);
        assert.equal(msg.statusCode, directionId === 6307 ? 200 : 409);
      }
      assert.equal(out[2], null);
      if (directionId === 6307) continue;

      const checkout = command();
      assert.ok(writer(checkout)[0]);
      assert.ok(reply(writer, checkout, actor)[1]);
      assert.ok(reply(writer, checkout, [])[1]);
      assert.ok(reply(writer, checkout, [])[0]);
      assert.ok(reply(writer, checkout, { last: true, content: [], totalElements: 0 })[0]);
      const blocked = reply(writer, checkout, { ...exercise, type: { id: 2349 }, direction: { id: directionId } });
      assert.ok(blocked[4]);
      assert.equal(checkout.statusCode, 409);
      assert.ok(blocked.every((value, index) => index === 4 || value === null));
    }
  }
});

test('ordinary LEVEL OFF accepts a new training recognized by its server exercise and never calls CUP', () => {
  const writer = run(candidateOrdinary, { ...env, LK_TRAINING_LEVEL_MODE: 'off',
    LK_TRAINING_LEVEL_GROUP_TYPE_IDS: '7047' });
  const msg = command({ action: 'check' });
  assert.ok(writer(msg)[0]);
  assert.ok(reply(writer, msg, actor)[0]);
  const out = reply(writer, msg, { ...exercise, type: { id: 7047 }, direction: { id: 9020, name: 'Групповая тренировка' } });
  assert.ok(out[4]);
  assert.equal(msg.statusCode, 200);
  assert.equal(out[0], null);
});

test('legacy managed ingress must evaluate a fresh target before the first operation insert', () => {
  const msg = { payload: [], _subscriptionBooking: { step: 'operation_find', caller: 'http', action: 'book',
    tenantKey: 'synthetic', actorClientId: actor.id, actorPhone: actor.phone, authHeader: 'Bearer fixture',
    operationId: 'managed-attempt', operationKey: 'managed-key', clientSubscriptionId: 'synthetic-subscription',
    exerciseId: exercise.id, serviceDate: '2099-12-01', category: 'group_training',
    managedEnforcement: { enabled: false }, dailyLimitBookings: [], cancelledSubscriptionBookings: [] } };
  const read = managed(msg);
  assert.ok(read[0]);
  assert.equal(read[2], null);
  assert.match(msg.url, /exercises\/synthetic-exercise$/);
  assert.ok(reply(managed, msg, exercise)[0]);
  assert.match(msg.url, /internal\/training-eligibility\/evaluate$/);
  const deny = reply(managed, msg, decision(msg, { decision: 'DENY', code: 'OUT_OF_RANGE' }));
  assert.equal(deny[0], null);
  assert.equal(deny[2], null);
  assert.equal(msg.statusCode, 409);
});

test('managed SHADOW preserves OFF on target outage, missing evaluator, CUP denial and STOP', () => {
  const input = () => ({ payload: [], _subscriptionBooking: { step: 'operation_find', caller: 'http',
    action: 'book', tenantKey: 'synthetic', actorClientId: actor.id, actorPhone: actor.phone,
    authHeader: 'Bearer fixture', operationId: 'managed-attempt', operationKey: 'managed-key',
    clientSubscriptionId: 'synthetic-subscription', exerciseId: exercise.id, serviceDate: '2099-12-01',
    category: 'group_training', managedEnforcement: { enabled: false },
    dailyLimitBookings: [], cancelledSubscriptionBookings: [] } });
  const observe = (mode, scenario) => {
    const environment = { ...env, LK_TRAINING_LEVEL_MODE: mode,
      ...(scenario === 'config' ? { LK_TRAINING_LEVEL_CUP_TOKEN: '' } : {}) };
    const writer = run(candidateManaged, environment);
    const msg = input();
    let out = writer(msg);
    if (mode === 'shadow') {
      assert.ok(out[0]);
      assert.equal(out[2], null);
      assert.match(msg.url, /exercises\/synthetic-exercise$/);
      if (scenario === 'stop') environment.LK_TRAINING_LEVEL_MODE = 'off';
      out = scenario === 'target' ? reply(writer, msg, {}, 503) : reply(writer, msg, exercise);
      if (scenario === 'deny') {
        assert.ok(out[0]);
        assert.match(msg.url, /internal\/training-eligibility\/evaluate$/);
        out = reply(writer, msg, decision(msg, { enforced: false, shadow: true,
          decision: 'DENY', code: 'OUT_OF_RANGE' }));
      }
    }
    assert.ok(out[2]);
    assert.equal(out[0], null);
    const row = Array.isArray(msg.payload) ? msg.payload[0] : msg.payload;
    const { levelAdmission, createdAt, updatedAt, leaseUntil, ...commercial } = row;
    assert.equal(commercial.operationId, 'managed-attempt');
    assert.equal(updatedAt, createdAt);
    if (scenario === 'deny') assert.equal(levelAdmission.code, 'LEVEL_NOT_ALLOWED');
    return { ...commercial, leaseDurationMs: Date.parse(leaseUntil) - Date.parse(createdAt) };
  };
  const baseline = observe('off');
  for (const scenario of ['target', 'config', 'deny', 'stop']) {
    assert.deepEqual(observe('shadow', scenario), baseline);
  }
});


test('training configuration failure does not stop positively identified non-training managed bookings', () => {
  const malformed = run(candidateManaged, { ...env, LK_TRAINING_LEVEL_CUP_ORIGIN: 'invalid' });
  const msg = { payload: [], _subscriptionBooking: { step: 'operation_find', caller: 'http', action: 'book',
    tenantKey: 'synthetic', actorClientId: actor.id, actorPhone: actor.phone, authHeader: 'Bearer fixture',
    operationId: 'managed-attempt', operationKey: 'managed-key', clientSubscriptionId: 'synthetic-subscription',
    exerciseId: exercise.id, serviceDate: '2099-12-01', category: 'tournament',
    managedEnforcement: { enabled: false }, dailyLimitBookings: [], cancelledSubscriptionBookings: [] } };
  assert.ok(malformed(msg)[0]);
  const out = reply(malformed, msg, { ...exercise, type: { id: 840 }, name: 'Турнир', direction: null });
  assert.ok(out[2], JSON.stringify(msg.payload));
});

test('a type shared with a group class preserves the existing tournament and game writers', () => {
  const writer = run(candidateManaged, { ...env, LK_TRAINING_LEVEL_GROUP_TYPE_IDS: '605,2349' });
  for (const [directionId, category] of [[6306, 'tournament'], [6181, 'open_game'], [6307, 'group_training']]) {
    const msg = { payload: [], _subscriptionBooking: { step: 'operation_find', caller: 'http', action: 'book',
      tenantKey: 'synthetic', actorClientId: actor.id, actorPhone: actor.phone, authHeader: 'Bearer fixture',
      operationId: 'managed-attempt', operationKey: 'managed-key', clientSubscriptionId: 'synthetic-subscription',
      exerciseId: exercise.id, serviceDate: '2099-12-01', category,
      managedEnforcement: { enabled: false }, dailyLimitBookings: [], cancelledSubscriptionBookings: [] } };
    assert.ok(writer(msg)[0]);
    const out = reply(writer, msg, { ...exercise, type: { id: 2349 }, direction: { id: directionId } });
    if (category === 'group_training') {
      assert.ok(out[0]);
      assert.equal(out[2], null);
      assert.match(msg.url, /internal\/training-eligibility\/evaluate$/);
      assert.equal(msg.payload.directionId, directionId);
    } else {
      assert.ok(out[2], category);
      assert.equal(out[0], null);
      assert.equal(msg.payload.category, category);
    }
  }
});

test('fresh HUB daily reservation, takeover and retry pause before the existing Mongo update', () => {
  const anchor = 'if (ctx.managedCreateBinding !== undefined) {';
  assert.equal(managedSource.split(anchor).length, 2);
  // Inject only at the owner-emitted store boundary. The exact LEVEL composer handles the round trip.
  const fixture = '{\n' + managedSource.replace(anchor, 'if (ctx.step === "fixture_hub_daily_emit") {\n'
    + '  ctx.step = ctx.fixtureUpdateStep;\n  return emit(OUTPUT_MONGO_UPDATE);\n}\n' + anchor) + '\n}';
  const writer = run(patchLevelManagedBookingSource(fixture));
  for (const [step, update] of [
    ['lk1_daily_visit_claim', { $setOnInsert: { ownerOperationId: 'managed-attempt' } }],
    ['lk1_daily_visit_takeover', { $set: { ownerOperationId: 'managed-attempt' } }],
    ['lk1_daily_visit_retry_saved', { $set: { state: 'PREPARED' } }],
  ]) {
    for (const outcome of ['ALLOW', 'DENY', 'outage']) {
      const payload = [{ _id: 'managed-key' }, structuredClone(update), { writeConcern: { w: 'majority', j: true } }];
      const msg = { payload, _subscriptionBooking: { step: 'fixture_hub_daily_emit', fixtureUpdateStep: step,
        caller: 'http', action: 'book', tenantKey: 'synthetic', actorClientId: actor.id, actorPhone: actor.phone,
        authHeader: 'Bearer fixture', operationId: 'managed-attempt', operationKey: 'managed-key',
        clientSubscriptionId: 'synthetic-subscription', exerciseId: exercise.id, category: 'group_training' } };
      const read = writer(msg);
      assert.ok(read[0], step);
      assert.equal(read[3], null);
      assert.match(msg.url, /exercises\/synthetic-exercise$/);
      assert.ok(reply(writer, msg, exercise)[0]);
      assert.match(msg.url, /internal\/training-eligibility\/evaluate$/);
      const out = outcome === 'outage' ? reply(writer, msg, {}, 503)
        : reply(writer, msg, decision(msg, { decision: outcome, code: outcome === 'ALLOW' ? 'ELIGIBLE' : 'OUT_OF_RANGE' }));
      assert.equal(out[0], null);
      if (outcome !== 'ALLOW') {
        assert.ok(out[4]);
        assert.equal(out[3], null);
        assert.equal(msg.statusCode, outcome === 'DENY' ? 409 : 503);
      } else {
        assert.ok(out[3]);
        assert.equal(msg._subscriptionBooking.step, step);
        assert.deepEqual(msg.payload[0], { _id: 'managed-key' });
        assert.deepEqual(msg.payload[2], { writeConcern: { w: 'majority', j: true } });
        if (step === 'lk1_daily_visit_retry_saved') {
          assert.equal(msg.payload[1].$set.levelAdmission.typeId, 605);
        } else {
          assert.deepEqual(msg.payload[1], update);
        }
      }
    }
  }
});

test('TR-PREACCEPT-01 preserves the stored attempt after a category change and dispatches the unchanged control', () => {
  const { source: resolverSource } = extractSubscriptionPricePreviewSource({ source: managedSource,
    label: 'TR-PREACCEPT-01 owner', roots: ['resolveManagedEnforcementDecision', 'resolvePlanKey', 'eventDate'] });
  const resolver = new Function('global', resolverSource
    + '\nreturn { resolveManagedEnforcementDecision, resolvePlanKey, eventDate };')({ get() {} });
  const owner = new Function('msg', 'global', 'flow', 'node', 'env',
    patchLevelManagedBookingSource(trainingOwnerRouterSource()));
  const localEnv = { ...env, LK_TRAINING_LEVEL_GROUP_TYPE_IDS: '605,2349' };
  const writer = msg => owner(msg, { get: key => key === 'vivacrm_access_token' ? 'fixture-admin' : undefined },
    { get() {} }, { warn() {} }, { get: key => localEnv[key] });
  const subscriptionId = 'synthetic-subscription';
  const owned = [{ id: subscriptionId, productId: 'b2e6a9d4-53b5-4f79-87ec-3fb076381e9b',
    name: 'Friendship', purchaseDate: '2026-10-01' }];
  const fresh = directionId => ({ ...exercise, type: { id: 2349 }, direction: { id: directionId },
    availableClientSubscriptions: owned });
  const outputs = out => out.flatMap((message, index) => message ? [index] : []);
  const initialContext = { step: 'operation_find', caller: 'http', action: 'book', tenantKey: 'synthetic',
    actorClientId: actor.id, actorPhone: actor.phone, authHeader: 'Bearer fixture', operationId: 'managed-attempt',
    operationKey: 'managed-key', clientSubscriptionId: subscriptionId, exerciseId: exercise.id,
    serviceDate: resolver.eventDate(fresh(6307)), studioId: exercise.studio.id, category: 'group_training',
    managedEnforcement: resolver.resolveManagedEnforcementDecision(owned, subscriptionId),
    planKey: resolver.resolvePlanKey(owned), dailyLimitBookings: [], cancelledSubscriptionBookings: [] };

  for (const directionId of [6307, 6306]) {
    const msg = { payload: [], _subscriptionBooking: structuredClone(initialContext) };
    assert.ok(writer(msg)[0]);
    assert.ok(reply(writer, msg, fresh(6307))[0]);
    assert.ok(reply(writer, msg, decision(msg, { typeId: 2349, directionId: 6307 }))[2]);
    const prepared = structuredClone(msg.payload);
    assert.ok(reply(writer, msg, { acknowledged: true, insertedId: 'managed-key' })[3]);
    const [query, update] = msg.payload;
    assert.equal(query.state, 'PREPARED');
    assert.equal(query.operationId, prepared.operationId);
    assert.equal(update.$set.state, 'PENDING_CONFIRMATION');
    const stored = { ...prepared, ...update.$set };
    assert.ok(reply(writer, msg, { acknowledged: true, matchedCount: 1, modifiedCount: 1,
      upsertedCount: 0, upsertedId: null })[0]);
    assert.equal(msg._subscriptionBooking.step, 'exercise_recheck');

    const out = reply(writer, msg, fresh(directionId));
    if (directionId === 6307) {
      assert.deepEqual(outputs(out), [0]);
      assert.equal(msg._subscriptionBooking.step, 'booking_create');
      assert.equal(msg.method, 'POST');
      continue;
    }
    assert.deepEqual(outputs(out), [4]);
    assert.equal(msg.statusCode, 202);
    assert.equal(msg.payload.state, 'PENDING_CONFIRMATION');
    assert.equal(msg.payload.details.code, 'SUBSCRIPTION_ELIGIBILITY_CHANGED_BEFORE_WRITE');
    const replay = { payload: [stored], _subscriptionBooking: structuredClone(initialContext) };
    assert.deepEqual(outputs(writer(replay)), [4]);
    assert.equal(replay.statusCode, 202);
    assert.equal(replay.payload.operationId, stored.operationId);
  }
});

test('legacy managed preaccept is bound to the same decision before the first provider dispatch', () => {
  const fixture = new Function('msg', 'global', 'flow', 'node', 'env', candidateManaged);
  const writer = msg => fixture(msg, { get: key => key === 'vivacrm_access_token' ? 'fixture-admin' : undefined },
    { get() {} }, { warn() {} }, { get: key => env[key] });
  const msg = { payload: [], _subscriptionBooking: { step: 'operation_find', caller: 'http', action: 'book',
    tenantKey: 'synthetic', actorClientId: actor.id, actorPhone: actor.phone, authHeader: 'Bearer fixture',
    operationId: 'managed-attempt', operationKey: 'managed-key', clientSubscriptionId: 'synthetic-subscription',
    exerciseId: exercise.id, serviceDate: '2099-12-01', category: 'group_training',
    managedEnforcement: { enabled: false }, dailyLimitBookings: [], cancelledSubscriptionBookings: [] } };
  assert.ok(writer(msg)[0]);
  assert.ok(reply(writer, msg, exercise)[0]);
  const inserted = reply(writer, msg, decision(msg));
  assert.ok(inserted[2]);
  assert.equal(msg.payload.levelAdmission.typeId, 605);
  assert.ok(reply(writer, msg, { acknowledged: true, insertedId: 'managed-key' })[3]);
  assert.equal(msg._subscriptionBooking.levelGroupDispatch.operationId, 'managed-attempt');
  assert.ok(reply(writer, msg, { acknowledged: true, matchedCount: 1, modifiedCount: 1, upsertedCount: 0, upsertedId: null })[0]);
  assert.equal(msg.method, 'GET');
  assert.match(msg.url, /exercises\/synthetic-exercise$/);
});

test('private training keeps the signed owner and queries CUP before the canonical booking', () => {
  class PrivateFixture extends Harness {
    constructor(allow) {
      super({ env: { ...env, LK_TRAINING_LEVEL_VIVA_TENANT: 'iSkq6G' } });
      this.allow = allow;
      this.functions.canonical = this.compile(patchLevelManagedBookingSource(trainingOwnerRouterSource()));
    }
    http(msg) {
      if (!msg.url.endsWith('/internal/training-eligibility/evaluate')) return super.http(msg);
      assert.equal(msg._subscriptionBooking.trainingRegistration.recoveryOnly, false);
      assert.equal(msg.headers.Authorization, undefined);
      assert.equal(msg.headers['x-cup-training-eligibility-token'], env.LK_TRAINING_LEVEL_CUP_TOKEN);
      this.calls.push({ kind: 'cup', step: msg._subscriptionBooking.step });
      msg.responseUrl = msg.url;
      msg.statusCode = 200;
      msg.payload = decision(msg, { tenantId: 'iSkq6G', directionId: 1001,
        decision: this.allow ? 'ALLOW' : 'DENY', code: this.allow ? 'ELIGIBLE' : 'OUT_OF_RANGE' });
    }
  }
  for (const allow of [false, true]) {
    const fixture = new PrivateFixture(allow);
    const result = fixture.run();
    const cupRead = fixture.calls.findIndex(call => call.kind === 'cup');
    const providerWrite = fixture.calls.findIndex(call => call.method === 'POST' && call.url.startsWith('https://api.vivacrm.ru'));
    assert.ok(cupRead >= 0);
    if (allow) {
      assert.equal(result.payload.status, 'CONFIRMED', JSON.stringify(result.payload));
      assert.ok(providerWrite > cupRead);
    } else {
      assert.notEqual(result.payload.status, 'CONFIRMED');
      assert.equal(providerWrite, -1);
      assert.equal(fixture.calls.some(call => call.kind === 'insert' && call.step === 'operation_insert'), false);
    }
  }
});
