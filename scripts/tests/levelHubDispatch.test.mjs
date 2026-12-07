import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { patchLevelManagedBookingSource } from '../lib/levelGroupBookingSources.mjs';

const router = readFileSync(new URL('../nodered_subscription_booking_nodes/fn_subscription_booking_router.js', import.meta.url), 'utf8');
const context = 'const ctx = isObj(msg._subscriptionBooking) ? msg._subscriptionBooking : null;';
const continuation = 'if (ctx.managedCreateBinding !== undefined) {';
assert.equal(router.split(context).length, 2);
assert.equal(router.split(continuation).length, 2);
const source = router.replace(context, context + `
  if (ctx.step === 'fixture_owned_recheck') {
    ctx.step = 'exercise_recheck';
    ctx.fixtureOwnershipProved = true;
    msg.payload = ctx.fixtureExercise;
  }`).replace(continuation, `
  if (ctx.step === 'exercise_recheck' && ctx.fixtureExercise) {
    if (!ctx.fixtureOwnershipProved) return prepareUserGet(ctx, 'fixture_owned_recheck',
      '/end-user/api/v1/fixture/subscriptions?size=1000');
    return prepareHttp(ctx, 'booking_create', 'POST', 'https://api.vivacrm.ru/fixture/bookings',
      { exerciseId: ctx.exerciseId });
  }
` + continuation);
const execute = new Function('msg', 'global', 'flow', 'node', 'env', patchLevelManagedBookingSource(source));
const cup = 'http://127.0.0.1:21001/api/internal/training-eligibility/evaluate';
const config = {
  LK_TRAINING_LEVEL_MODE: 'enforce', LK_TRAINING_LEVEL_VIVA_TENANT: 'fixture',
  LK_TRAINING_LEVEL_GROUP_TYPE_IDS: '2349', LK_TRAINING_LEVEL_CUP_ORIGIN: new URL(cup).origin,
};
const code = 'x-cup-training-eligibility-token';
const invoke = (msg, cupToken, mode = 'enforce') => execute(msg, { get() {} }, { get() {} }, { warn() {} },
  { get: key => ({ ...config, LK_TRAINING_LEVEL_MODE: mode, LK_TRAINING_LEVEL_CUP_TOKEN: cupToken })[key] });
const reply = (msg, payload) => Object.assign(msg, { payload, statusCode: 200, responseUrl: msg.url });

test('native HUB keeps the exercise binding through an ownership continuation and fences the booking POST', async t => {
  const { randomUUID } = await import('node:crypto');
  const cupToken = randomUUID();
  const exercise = { id: 'fixture-exercise', type: { id: 2349 }, direction: { id: 6307 } };
  const make = () => {
    const binding = { tenantKey: 'fixture', actorClientId: 'fixture-actor', exerciseId: exercise.id,
      operationId: 'fixture-operation', category: 'group_training' };
    const proof = { ...binding, typeId: 2349, directionId: 6307, schemaVersion: 2, mode: 'enforce', readAt: Date.now(), url: cup };
    const url = 'https://api.vivacrm.ru/end-user/api/v1/fixture/exercises/' + exercise.id;
    return { _msgid: randomUUID(), method: 'GET', url, responseUrl: url, statusCode: 200, payload: exercise,
      followRedirects: false, maxRedirects: 0,
      _subscriptionBooking: { ...binding, step: 'exercise_recheck', action: 'book', caller: 'http',
        authHeader: 'Bearer fixture', actorPhone: '79990000000', fixtureExercise: exercise, levelGroupDispatch: proof,
        lk1: { target: { category: 'GROUP_TRAINING' } } } };
  };
  for (const scenario of ['allow', 'range changed', 'previous request', 'malformed timestamp']) {
    await t.test(scenario, () => {
      const msg = make();
      const ownership = invoke(msg, cupToken);
      assert.ok(ownership[0]);
      assert.match(msg.url, /subscriptions/);
      const dispatchCheck = invoke(reply(msg, []), cupToken);
      assert.ok(dispatchCheck[0]);
      assert.equal(msg.url, cup);
      assert.equal(msg.headers[code], cupToken);
      assert.notEqual(msg.payload.requestId, msg._subscriptionBooking.operationId);
      const allowed = scenario !== 'range changed';
      const response = {
        schemaVersion: 2, tenantId: 'fixture', requestId: scenario === 'previous request' ? 'fixture-operation' : msg.payload.requestId,
        typeId: 2349, directionId: 6307, enforced: true, shadow: false,
        rule: { minLevel: 3, maxLevel: allowed ? 5.5 : 3.5 }, decision: allowed ? 'ALLOW' : 'DENY',
        code: allowed ? 'ELIGIBLE' : 'OUT_OF_RANGE', retryable: false,
        evaluatedAt: scenario === 'malformed timestamp' ? { toString: null, valueOf: null } : new Date().toISOString(),
      };
      const next = invoke(reply(msg, response), cupToken);
      if (scenario === 'allow') {
        assert.ok(next[0]);
        assert.equal(msg.url, 'https://api.vivacrm.ru/fixture/bookings');
        assert.equal(msg.method, 'POST');
        assert.deepEqual(msg.payload, { exerciseId: exercise.id });
      } else {
        assert.ok(next[4]);
        assert.equal(next[0], null);
        assert.equal(msg.statusCode, 202);
        assert.equal(msg.payload.state, 'PENDING_CONFIRMATION');
      }
    });
  }

  await t.test('a preaccepted booking with type-wide proof remains pending before dispatch', () => {
    const msg = make();
    msg._subscriptionBooking.levelGroupDispatch.schemaVersion = 1;
    assert.ok(invoke(msg, 'fixture-token')[0]);
    const out = invoke(reply(msg, []), 'fixture-token');
    assert.ok(out[4]);
    assert.equal(out[0], null);
    assert.equal(msg.statusCode, 202);
    assert.equal(msg.payload.state, 'PENDING_CONFIRMATION');
  });

  await t.test('SHADOW resumes a preaccepted provider dispatch without fresh LEVEL proof', () => {
    const msg = make();
    delete msg._subscriptionBooking.levelGroupDispatch;
    assert.ok(invoke(msg, '', 'shadow')[0]);
    const dispatch = invoke(reply(msg, []), '', 'shadow');
    assert.ok(dispatch[0]);
    assert.equal(msg.url, 'https://api.vivacrm.ru/fixture/bookings');
    assert.deepEqual(msg.payload, { exerciseId: exercise.id });
  });
});
