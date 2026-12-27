import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { isBoundCapacity, capacityReply, capacityFinal } from '../patch_live_tournament_admission_full.mjs';

const url = 'https://owner.example/api/tournaments/event/subscription-admission';
const identity = { operationId: 'lk-subscription-abc', actorClientId: 'actor', exerciseId: 'event',
  clientSubscriptionId: 'sub', tenantKey: 'tenant', category: 'tournament', serviceDate: '2099-12-27' };
const refusal = { code: 'TOURNAMENT_FULL', schemaVersion: 1, requestOperationId: identity.operationId,
  actorClientId: 'actor', exerciseId: 'event', clientSubscriptionId: 'sub' };
const context = () => ({ ...identity, caller: 'http', action: 'book', managedAction: 'BOOK_TOURNAMENT',
  operationKey: 'key', step: 'tournament_admission', tournamentAdmissionRequestedUrl: url });

test('only an exact owner refusal is terminal', () => {
  assert.equal(isBoundCapacity(context(), 409, refusal), true);
  for (const k of Object.keys(refusal)) {
    assert.ok(!isBoundCapacity(context(), 409, { ...refusal, [k]: 'other' }));
  }
  for (const status of [200, 403, 429, 503]) assert.ok(!isBoundCapacity(context(), status, refusal));
  for (const field of ['tournamentAdmission','upstreamAttemptedAt','tournamentDispatchGranted','precreatedEntitlementReserved']) {
    assert.ok(!isBoundCapacity({ ...context(), [field]: true }, 409, refusal));
  }
});
test('finalizer requires a bound proof after guard readback', () => {
  const ctx = { ...context(), tournamentAdmissionRefusalCode: refusal.code };
  const finish = (_, status, error, details) => ({ status, error, details });
  assert.equal(capacityReply(ctx, refusal.code, finish), null);
  ctx.step = 'tournament_admission_guard_read';
  const reply = capacityReply(ctx, refusal.code, finish);
  assert.equal(reply.status, 409);
  assert.equal(reply.details.code, 'CAPACITY_FULL');
  assert.equal(capacityFinal(ctx, 409, reply), true);
  for (const field of ['operationKey','operationId','exerciseId','clientSubscriptionId','actorClientId','tenantKey','step','admissionFullProof']) {
    assert.equal(capacityFinal({ ...ctx, [field]: 'other' }, 409, reply), false);
  }
});

// Optional offline replay uses only two function bodies, no startup nodes or external calls.
if (process.env.ADMISSION_FIXTURE_FLOW) {
  const graph = JSON.parse(fs.readFileSync(process.env.ADMISSION_FIXTURE_FLOW));
  const run = name => {
    const fn = new Function('msg', 'global', 'node', 'flow', 'env', 'splitCreateTimingCrypto', 'tournamentOwnerUrl',
      (graph.flows || graph).find(n => n.id === 'lk_subscription_booking_' + name + '_20260804').func);
    return msg => fn(msg, { get() {}, set() {} }, {}, {}, { get() {} });
  };
  const router = run('router'), finalize = run('finalize');
  for (const daily of [true, false]) test('no provider dispatch, daily visit = ' + daily, () => {
    const ctx = { ...context(), ...(daily ? { lk1: { fingerprint: 'fp', decision: { subscriptionVisitCount: 1 } } } : {}) };
    const msg = { _subscriptionBooking: ctx, statusCode: 409, method: 'POST', url, responseUrl: url,
      followRedirects: false, maxRedirects: 0, payload: refusal };
    const step = (index, next) => {
      const out = router(msg);
      assert.equal(out.findIndex(Boolean), index, ctx.step);
      assert.equal(ctx.step, next);
    };
    step(3, 'tournament_admission_refusal_saved');
    assert.equal(msg.payload[0].state, 'PREPARED');
    assert.deepEqual(msg.payload[0].upstreamAttemptedAt, { $exists: false });
    for (const k of ['transactionId','visitJob','bookingAttemptedAt','confirmedAt','managedSubscriptionInstanceId']) {
      assert.deepEqual(msg.payload[0][k], { $exists: false });
      assert.deepEqual(msg.payload[0]['lk1.' + k], { $exists: false });
    }
    const row = { ...identity, _id: 'key', ...msg.payload[1].$set };
    assert.equal(row.state, 'FAILED');
    msg.payload = {}; msg.error = { message: 'lost ACK' };
    step(1, 'tournament_admission_refusal_read');
    for (const k of ['transactionId','visitJob','bookingAttemptedAt','confirmedAt','managedSubscriptionInstanceId']) {
      const raced = { _subscriptionBooking: { ...ctx }, payload: [{ ...row, [k]: 'set' }] };
      assert.equal(router(raced).findIndex(Boolean), 4);
      assert.equal(raced.statusCode, 202);
    }
    msg.payload = [row];
    step(1, 'tournament_admission_guard_read');
    const guard = { _id: msg.payload._id, kind: 'LK1_DAILY_VISIT_V1', ownerOperationKey: 'key', ownerOperationId: identity.operationId };
    if (daily) {
      msg.payload = [guard];
      step(3, 'tournament_admission_guard_saved');
      assert.equal(msg.payload[0].ownerOperationId, identity.operationId);
      Object.assign(guard, msg.payload[1].$set);
      step(1, 'tournament_admission_guard_read');
    }
    msg.payload = daily ? [guard] : [];
    step(4, 'tournament_admission_guard_read');
    const result = finalize(msg)[1];
    assert.equal(result.statusCode, 409);
    assert.equal(result.payload.details.code, 'CAPACITY_FULL');
    assert.equal(result.payload.error, 'Нет свободных мест');
  });
  test('a fresh submission requires a clean predecessor and an explicit successor ID', () => {
    const key = 'lk1-product:' + JSON.stringify(['tenant', 'actor', identity.operationId]);
    const ctx = { ...context(), operationKey: key, step: 'lk1_ingress_operation_find', lk1IngressReplay: true };
    const rule = { productId: 'product' };
    const target = { category: 'TOURNAMENT', eventId: 'event', startsAt: '2099-12-27T11:00:00+03:00' };
    const lk1 = { rule, target, fingerprint: JSON.stringify({ tenantKey: 'tenant', actorClientId: 'actor',
      clientSubscriptionId: 'sub', action: ctx.managedAction, rule, target }),
      decision: { eligible: true, subscriptionVisitCount: 1, benefit: { finalPriceMinor: 0 } } };
    const row = { ...identity, _id: key, state: 'FAILED', failedAt: new Date().toISOString(), lk1,
      failure: { rawCode: 'TOURNAMENT_ADMISSION_REJECTED', admissionCode: refusal.code } };
    const replay = { _subscriptionBooking: { ...ctx }, payload: [row] };
    assert.equal(router(replay).findIndex(Boolean), 1);
    replay.payload = [];
    assert.equal(router(replay).findIndex(Boolean), 4);
    const response = finalize(replay)[1];
    assert.equal(response.statusCode, 409);
    const operationId = identity.operationId + ':rejoin:1';
    assert.equal(response.payload.details.nextOperationId, operationId);
    for (const prior of [row, { ...row, transactionId: 'existing' }, { ...row, lk1: { ...lk1, visitJob: {} } }]) {
      const msg = { _subscriptionBooking: { ...ctx, operationId }, payload: [] };
      assert.equal(router(msg).findIndex(Boolean), 1);
      msg.payload = [prior];
      assert.equal(router(msg).findIndex(Boolean), prior === row ? 7 : 4);
      if (prior !== row) assert.equal(msg.statusCode, 202);
    }
  });
  test('ambiguous owner result, wrong URL and raced dispatch stay pending', () => {
    for (const changes of [{ payload: { ...refusal, state: 'ADMITTED', operationId: 'owner' } },
      { payload: { ...refusal, bookingId: 'booked' } }, { payload: { ...refusal, transactionId: 'tx' } },
      { payload: { ...refusal, state: 'PENDING_CONFIRMATION' } }, { payload: { code: 'TOURNAMENT_RULE_OR_CAPACITY_CHANGED' } }, { responseUrl: url + '/' },
      { statusCode: 503 }, { payload: [{ ...identity, _id: 'key', state: 'FAILED', upstreamAttemptedAt: 'set',
        failure: { rawCode: 'TOURNAMENT_ADMISSION_REJECTED', admissionCode: refusal.code } }],
        _subscriptionBooking: { ...context(), step: 'tournament_admission_refusal_read', tournamentAdmissionRefusalCode: refusal.code } }]) {
      const msg = { _subscriptionBooking: context(), statusCode: 409, method: 'POST', url, responseUrl: url,
        followRedirects: false, maxRedirects: 0, payload: refusal, ...changes };
      assert.equal(router(msg).findIndex(Boolean), 4);
      assert.equal(msg.statusCode, 202);
    }
  });
}
