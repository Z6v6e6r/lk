import assert from 'node:assert/strict';
import test from 'node:test';
import { lk1FreeSubscription, lk1FreeBegin, lk1FreeBinding, lk1FreeJobKey, lk1FreeReturnedOperation, lk1FreeStep, lk1SeatCandidate } from '../lib/lk1FreeCancellation.mjs';
import { runLk1FreeCancellationJob, createLk1FreeCancellationProvider } from '../lib/lk1FreeCancellationWorker.mjs';
import { pollNativeSubscriptionCancellation, nativeSubscriptionCancellationVerified } from '../../src/utils/nativeSubscriptionCancellation.ts';

import {fixture,drive,jobOf,instant,requestId,exhaustedPrepared} from './fixtures/lk1FreeCancellationFixtures.mjs';

test('server-owned native cancellation returns one visit, retains original evidence and needs no guard deletion', async () => {
  const f = fixture(), before = structuredClone(f.op);
  assert.equal((await drive(f)).payload.state, 'RELEASED');
  const op = f.db.rows.get(f.op._id);
  assert.ok(lk1FreeReturnedOperation(op)); assert.equal(f.sub.visitsLeft, 29);
  assert.deepEqual(op.lk1.decision, before.lk1.decision); assert.deepEqual(op.lk1.rule, before.lk1.rule);
  assert.equal(op.lk1.fingerprint, before.lk1.fingerprint); assert.equal(jobOf(f).phase, 'DONE');
  assert.equal(f.provider.calls.filter(c => c.method === 'PUT').length, 1);
  assert.ok(f.db.writes.every(w => !String(w.query._id).startsWith('lk1-daily-visit:')));
  assert.equal((await drive(f)).payload.state, 'RELEASED');
  assert.equal(f.provider.calls.filter(c => c.method === 'PUT').length, 1);
});
test('only the exact native zero-money operation is eligible; foreign or ambiguous ownership never falls back', async () => {
  for (const change of [f => { f.b.clientId = 'other'; }, f => { f.op.lk1.decision = undefined; },
    f => { f.op.lk1.visitJob = {}; }, f => { f.op.managedEntitlementOperationId = 'cup-operation'; },
    f => { f.db.rows.set('duplicate', { ...f.op, _id: 'duplicate' }); }]) {
    const f = fixture(); change(f); f.db.rows.set(f.op._id, structuredClone(f.op));
    assert.notEqual((await drive(f)).payload.state, 'NOT_MANAGED');
    assert.equal(f.provider.calls.filter(c => c.method === 'PUT').length, 0);
  }
  const outside = fixture(); outside.b.paymentType = 'ON_PLACE';
  assert.equal((await drive(outside)).payload.state, 'NOT_MANAGED');
});
test('missing, incomplete or conflicting consumption baselines cannot authorize SERVICE', async () => {
  for (const change of [f => { f.sub.visitsTotal++; }, f => { f.sub.bookings.pop(); },
    f => { f.sub.bookings[1].id = 'booking'; }, f => { f.sub.product.id = 'other'; },
    f => { f.b.cancelled = true; }, f => { f.b.clientSubscriptionId = 'other'; }]) {
    const f = fixture(); change(f);
    assert.notEqual((await drive(f)).payload.state, 'RELEASED');
    assert.equal(f.provider.calls.filter(c => c.method === 'PUT').length, 0);
    assert.equal(f.db.rows.get(f.op._id).state, 'CONFIRMED');
  }
});
test('SERVICE unavailable and an in-flight debit decline before dispatch, without a deadlock', async () => {
  const f = fixture();
  f.db.rows.set('pending', { ...f.op, _id: 'pending', bookingId: 'pending-booking', state: 'PREPARED' });
  assert.equal((await drive(f)).payload.details.code, 'LK1_FREE_CANCEL_VISIT_IN_FLIGHT');
  assert.equal(jobOf(f).phase, 'DECLINED'); assert.equal(f.provider.calls.filter(c => c.method === 'PUT').length, 0);
  f.db.rows.get('pending').state = 'CONFIRMED';
  assert.equal((await drive(f, lk1FreeBegin({tenantKey:'fixture',actorClientId:'actor',bookingId:'booking',requestId:'next-cancel-request'}))).payload.state, 'RELEASED', 'a later explicit submission uses a new immutable job');
  assert.equal(jobOf(f).phase, 'DECLINED', 'a terminal decline is never restarted under a stale lock');
});
test('closing exhausted local attempts lets one explicit cancellation continue with the same provider checks', async () => {
  const f = fixture(), exhausted = [exhaustedPrepared(f.op), exhaustedPrepared(f.op, 'older')];
  for (const row of exhausted) f.db.rows.set(row._id, structuredClone(row));
  const data = structuredClone(f.sub);
  const stages = [];
  f.db.afterWrite = (q, change) => {
    const code = change.$set?.failure?.rawCode;
    if (code) {
      stages.push(code);
      assert.equal(q.$expr.$eq[1].$literal.state, 'PREPARED');
      assert.equal(f.provider.calls.some(call => call.method === 'PUT'), false);
      assert.deepEqual(f.sub, data);
    } else if (change.$set?.phase === 'CANCEL_INTENT') stages.push('CANCEL_INTENT');
  };
  const result = await drive(f);
  assert.equal(result.payload.state, 'RELEASED');
  assert.deepEqual(stages, ['LK1_PREPARED_ATTEMPTS_EXHAUSTED', 'LK1_PREPARED_ATTEMPTS_EXHAUSTED', 'CANCEL_INTENT']);
  for (const row of exhausted) {
    const { failure, failedAt, ...fixed } = f.db.rows.get(row._id);
    assert.deepEqual(fixed, { ...row, state: 'FAILED', updatedAt: instant });
    assert.equal(failedAt, instant);
    assert.equal(failure.rawCode, 'LK1_PREPARED_ATTEMPTS_EXHAUSTED');
    assert.equal(lk1SeatCandidate(f.db.rows.get(row._id)), false, 'cannot become a Released predecessor for another booking');
  }
  assert.equal(f.sub.visitsLeft, data.visitsLeft + 1);
  assert.equal(f.provider.calls.filter(c => c.method === 'PUT').length, 1);
});
test('a fresh or ambiguous attempt, provider evidence, and foreign ownership keep the cancellation gate closed', async () => {
  for (const change of [
    o => { o.attempts = o.reclaimCount = 4; },
    o => { o.reclaimCount = 3; },
    o => { o.updatedAt = o.reclaimedAt = '2099-11-11T11:45:00.000Z'; },
    o => { o.updatedAt = o.reclaimedAt = 'malformed'; },
    o => { o.previousFailure = { statusCode: 409 }; },
    o => { o.leaseUntil = '2099-11-11T11:45:00.000Z'; },
    o => { o.upstreamAttemptedAt = instant; },
    o => { o.acceptedAt = instant; },
    o => { o.bookingId = 'already-sent'; },
    o => { o.lk1.visitJob = { phase: 'DEBIT_PENDING' }; },
    o => { o.lk1.transactionAttemptedAt = instant; },
    o => { o.lk1.decision.benefit.finalPriceMinor = 1; },
    o => { o.actorClientId = 'other'; o._id = 'lk1-product:["fixture","other","lk-subscription-old"]'; },
  ]) {
    const f = fixture(), old = exhaustedPrepared(f.op);
    change(old);
    f.db.rows.set(old._id, structuredClone(old));
    assert.equal((await drive(f)).payload.details.code, 'LK1_FREE_CANCEL_VISIT_IN_FLIGHT');
    assert.deepEqual(f.db.rows.get(old._id), old);
    assert.ok(f.provider.calls.every(c => c.method === 'GET' && !c.path.endsWith('/cancel')));
  }
});
test('an owned daily guard and the booking-side seat recovery cannot retire a sibling', async () => {
  const f = fixture(), old = exhaustedPrepared(f.op);
  f.db.rows.set(old._id, old);
  const key = 'lk1-daily-visit:["fixture","subscription","2099-11-13"]';
  f.db.rows.set(key, { _id: key, ownerOperationKey: old._id, kind: 'LK1_DAILY_VISIT_V1' });
  assert.equal((await drive(f)).payload.details.code, 'LK1_FREE_CANCEL_VISIT_IN_FLIGHT');
  assert.equal(f.db.rows.get(old._id).state, 'PREPARED');
  const effect = lk1FreeStep({ stage: 'pending_operations', seatOnly: true, op: f.op, job: { phase: 'QUEUED' } }, { payload: [old] }, instant);
  assert.equal(effect.change.$set.phase, 'DECLINED');
  assert.equal(effect.change.$set.reason, 'LK1_FREE_CANCEL_VISIT_IN_FLIGHT');
});
test('a competing preaccept defeats the full-root recovery CAS without authorizing SERVICE', async () => {
  const f = fixture(), old = exhaustedPrepared(f.op);
  f.db.rows.set(old._id, old);
  const write = f.db.updateOne.bind(f.db);
  f.db.updateOne = (q, change, options) => {
    if (q._id === old._id) {
      old.state = 'PENDING_CONFIRMATION';
      old.attempts++;
      old.upstreamAttemptedAt = instant;
    }
    return write(q, change, options);
  };
  assert.equal((await drive(f)).status, 202);
  assert.equal(jobOf(f).phase, 'QUEUED');
  assert.equal(old.state, 'PENDING_CONFIRMATION');
  assert.ok(f.provider.calls.every(c => c.method === 'GET' && !c.path.endsWith('/cancel')));
});
test('lost recovery ACK stays pending and worker resumption re-reads before sending exactly one cancellation', async () => {
  const f = fixture(), old = exhaustedPrepared(f.op);
  f.db.rows.set(old._id, old);
  f.db.afterWrite = (_q, change, ack) => change.$set?.failure ? { ...ack, acknowledged: false } : ack;
  assert.equal((await drive(f)).status, 202);
  assert.equal(jobOf(f).phase, 'QUEUED');
  assert.equal(old.state, 'FAILED');
  assert.ok(f.provider.calls.every(c => c.method === 'GET' && !c.path.endsWith('/cancel')));
  f.db.afterWrite = null;
  const result = await runLk1FreeCancellationJob({ job: structuredClone(jobOf(f)), operations: f.db, provider: f.provider, now: () => instant });
  assert.equal(result.state, 'RELEASED');
  assert.equal(f.provider.calls.filter(c => c.method === 'PUT').length, 1);
});
test('different concurrent consumption changes or top-ups keep the reservation until verified', async () => {
  for (const change of [f => { f.sub.visitsTotal++; f.sub.visitsLeft++; },
    f => { f.sub.bookings.push({ ...f.b, id: 'new-booking' }); f.sub.visitsLeft--; },
    f => { f.sub.bookings = []; f.sub.visitsLeft++; },
    f => { f.sub.visitsLeft--; }, f => { f.sub.bookings[0].exerciseId = 'changed'; }]) {
    const f = fixture(); f.provider.afterPut = () => change(f);
    assert.equal((await drive(f)).payload.details.code, 'LK1_FREE_CANCEL_RETURN_UNVERIFIED');
    assert.equal(f.db.rows.get(f.op._id).state, 'CONFIRMED');
    const count = f.provider.calls.length;
    const result = await runLk1FreeCancellationJob({ job: structuredClone(jobOf(f)), operations: f.db, provider: f.provider, now: () => instant });
    assert.notEqual(result.state, 'RELEASED');
    assert.ok(f.provider.calls.slice(count).every(c => c.method === 'GET'));
  }
});
test('lost provider reply is reconciled after browser closure without another cancellation', async () => {
  const f = fixture(); f.provider.putMode = 'LOST_ACK';
  assert.equal((await drive(f)).status, 202); assert.equal(jobOf(f).phase, 'CANCEL_INTENT');
  assert.equal((await runLk1FreeCancellationJob({ job: structuredClone(jobOf(f)), operations: f.db,
    provider: f.provider, now: () => instant })).state, 'RELEASED');
  assert.equal(f.provider.calls.filter(c => c.method === 'PUT').length, 1);
  assert.ok(lk1FreeReturnedOperation(f.db.rows.get(f.op._id)));
});
test('lost intent ACK never dispatches or repeats PUT, even when the row was committed', async () => {
  const f = fixture(); f.db.afterWrite = (_query, change, ack) => change.$set?.phase === 'CANCEL_INTENT' ? { acknowledged: false } : ack;
  assert.equal((await drive(f)).payload.details.code, 'LK1_FREE_CANCEL_INTENT_ACK_UNKNOWN');
  f.db.afterWrite = null;
  await runLk1FreeCancellationJob({ job: structuredClone(jobOf(f)), operations: f.db, provider: f.provider, now: () => instant });
  assert.equal(f.provider.calls.filter(c => c.method === 'PUT').length, 0);
  assert.equal(f.db.rows.get(f.op._id).state, 'CONFIRMED');
});
test('parallel server and worker contenders have one intent winner and one provider PUT', async () => {
  const f = fixture();
  const [a, b] = await Promise.all([drive(f), drive(f)]);
  assert.ok([a.payload.state, b.payload.state].includes('RELEASED'));
  assert.equal(f.provider.calls.filter(c => c.method === 'PUT').length, 1);
  assert.equal((await drive(f)).payload.state, 'RELEASED');
});
test('release CAS drift does not overwrite the operation or manufacture a return proof', async () => {
  const f = fixture(); f.provider.afterPut = () => { f.db.rows.get(f.op._id).updatedAt = '2099-11-11T11:59:00Z'; };
  assert.equal((await drive(f)).payload.details.code, 'LK1_FREE_CANCEL_RELEASE_UNVERIFIED');
  assert.equal(f.db.rows.get(f.op._id).state, 'CONFIRMED');
});
test('a stop after durable intent leaves recoverable evidence and never writes during shutdown', async () => {
  const f = fixture(), binding = lk1FreeBinding(f.op);
  f.db.rows.set(lk1FreeJobKey(binding, requestId), { _id: lk1FreeJobKey(binding, requestId), kind: 'LK1_FREE_CANCEL_JOB_V1',
    tenantKey: 'fixture', clientSubscriptionId: 'subscription', requestId, binding, phase: 'QUEUED', method: 'SERVICE', updatedAt: instant });
  let stopped = false; f.db.afterWrite = (_q, change, ack) => { if (change.$set?.phase === 'CANCEL_INTENT') stopped = true; return ack; };
  assert.equal((await runLk1FreeCancellationJob({ job: structuredClone(jobOf(f)), operations: f.db,
    provider: f.provider, shouldStop: () => stopped, now: () => instant })).state, 'STOPPED');
  assert.equal(f.provider.calls.filter(c => c.method === 'PUT').length, 0);
});
test('native client waits for verified release, binds the booking and never falls back on an uncertain response', async () => {
  let calls = 0;
  const result = await pollNativeSubscriptionCancellation('native-client', async () => ++calls < 3
    ? { data: { state: 'PENDING_CONFIRMATION', accepted:true, bookingId: 'native-client' }, status: 202, error: null }
    : { data: { state: 'RELEASED', bookingId: 'native-client', operationId: 'original' }, status: 200, error: null },
  { attempts: 3, wait: async () => {},session:()=> 'session-a' });
  assert.equal(result.status, 200); assert.ok(nativeSubscriptionCancellationVerified('native-client','session-a'));
  for (const status of [400, 401, 404, 500]) {
    const r = await pollNativeSubscriptionCancellation('unknown-client', async () => ({ data: null,
      status, error: { status, message: 'unavailable' } }), { attempts: 1 });
    assert.ok(r.error); assert.equal(nativeSubscriptionCancellationVerified('unknown-client','session-a'), null);
  }
  const r = await pollNativeSubscriptionCancellation('pending-client', async () => ({ data: {
    state: 'PENDING_CONFIRMATION', accepted:true, bookingId: 'pending-client' }, error: null, status: 202 }), { attempts: 1 });
  assert.equal(r.status, 202); assert.ok(r.error); assert.equal(nativeSubscriptionCancellationVerified('pending-client','session-a'), null);
});
test('provider adapter refuses non-Viva origins and honours stop after acquiring credentials', async () => {
  assert.throws(() => createLk1FreeCancellationProvider({ token: async () => 'fixture', baseUrl: 'https://other.invalid' }));
  let stopped = false, sends = 0;
  const provider = createLk1FreeCancellationProvider({ token: async () => { stopped = true; return 'fixture'; },
    fetchImpl: async () => { sends++; throw Error('must not send'); } });
  await provider.request({ method: 'PUT', path: '/api/v1/clients/a/bookings/b/cancel' }, () => stopped);
  assert.equal(sends, 0);
});

test('async timestamps complete the inline job using the exact persisted intent timestamp', async () => {
  const f = fixture(); let clock = Date.parse(instant);
  assert.equal((await drive(f, undefined, () => new Date(clock += 17).toISOString())).payload.state, 'RELEASED');
  assert.equal(jobOf(f).phase, 'DONE');
});
test('prequeue failures and missing durable ACK never promise accepted background work', async () => {
  const f = fixture(); f.provider.request = async () => { throw Error('unavailable'); };
  const first = await drive(f); assert.equal(first.status, 503); assert.equal(first.payload.accepted, false);
  const g = fixture(); g.db.afterWrite = (_q, change, ack) => change.$inc?.durableReadbacks ? { acknowledged: false } : ack;
  const unconfirmed = await drive(g); assert.equal(unconfirmed.status, 503); assert.equal(unconfirmed.payload.accepted, false);
  assert.equal(g.provider.calls.filter(c => c.method === 'PUT').length, 0);
});
test('new explicit request after a lost reply attaches to the same immutable pending job', async () => {
  const f = fixture(); f.provider.putMode = 'LOST_ACK';
  assert.equal((await drive(f)).status, 202);
  const later = lk1FreeBegin({tenantKey:'fixture',actorClientId:'actor',bookingId:'booking',requestId:'another-explicit-request'});
  assert.equal((await drive(f, later)).payload.state, 'RELEASED');
  assert.equal(f.provider.calls.filter(c => c.method === 'PUT').length, 1);
  assert.equal([...f.db.rows.values()].filter(r => r.kind === 'LK1_FREE_CANCEL_JOB_V1').length, 1);
});
test('DECLINED is immutable and a delayed old request never resets it or dispatches', async () => {
  const f = fixture(); f.db.rows.set('pending', {...f.op,_id:'pending',bookingId:'other',state:'PREPARED'});
  assert.equal((await drive(f)).payload.state,'DECLINED');const frozen=structuredClone(jobOf(f));
  f.db.rows.get('pending').state='CONFIRMED';
  assert.equal((await drive(f)).payload.state,'DECLINED');
  assert.equal(jobOf(f).phase,frozen.phase);assert.equal(f.provider.calls.filter(c=>c.method==='PUT').length,0);
});
test('session switch and logout invalidate native cancellation confirmations', async () => {
  let session='owner-a';
  const send=async()=>({data:{state:'RELEASED',bookingId:'session-booking',operationId:'original'},status:200,error:null});
  await pollNativeSubscriptionCancellation('session-booking',send,{session:()=>session});
  assert.ok(nativeSubscriptionCancellationVerified('session-booking',session));
  assert.equal(nativeSubscriptionCancellationVerified('session-booking','owner-b'),null);
  assert.equal(nativeSubscriptionCancellationVerified('session-booking',null),null);
  const result=await pollNativeSubscriptionCancellation('session-booking',async()=>{session='owner-b';return send();},{session:()=>session});
  assert.equal(result.status,409);assert.equal(nativeSubscriptionCancellationVerified('session-booking',session),null);
});
test('Moscow service date is bound to the event, including a UTC previous-day start', async () => {
  const f=fixture();f.op.lk1.target.startsAt='2099-11-12T21:30:00Z';f.db.rows.set(f.op._id,structuredClone(f.op));
  assert.equal((await drive(f)).payload.state,'RELEASED');
  const g=fixture();g.op.serviceDate='2099-11-12';g.db.rows.set(g.op._id,structuredClone(g.op));
  assert.notEqual((await drive(g)).payload.state,'RELEASED');
  assert.equal(g.provider.calls.filter(c=>c.method==='PUT').length,0);
});

const puts = f => f.provider.calls.filter(c => c.method === 'PUT').length;
function priorDay(f, attempts = 1) {
  const old = exhaustedPrepared(f.op);
  old.lk1.dailyVisitPolicyVersion = 1;
  old.serviceDate = '2099-11-09';
  old.lk1.target.startsAt = '2099-11-09T15:00:00Z';
  old.attempts = old.reclaimCount = attempts;
  if (!attempts) {
    for (const key of ['reclaimCount', 'reclaimedAt', 'previousFailure', 'previousFailureAt']) delete old[key];
    old.updatedAt = old.createdAt;
    old.leaseUntil = '2099-11-01T11:02:00.000Z';
  }
  const guard = { _id: 'lk1-daily-visit:["fixture","subscription","2099-11-09"]',
    kind: 'LK1_DAILY_VISIT_V1', tenantKey: old.tenantKey, clientSubscriptionId: old.clientSubscriptionId,
    serviceDate: old.serviceDate, ownerOperationKey: old._id, ownerOperationId: old.operationId };
  f.db.rows.set(old._id, old);
  f.db.rows.set(guard._id, guard);
  return { old, guard };
}
function tokenFailure(f) {
  const { old } = priorDay(f);
  for (const k of ['reclaimCount', 'reclaimedAt', 'previousFailure', 'previousFailureAt']) delete old[k];
  Object.assign(old, { state: 'FAILED', upstreamAttemptedAt: old.createdAt, failedAt: old.updatedAt,
    failure: { statusCode: 503, rawCode: 'VIVA_SERVICE_TOKEN_UNAVAILABLE',
      message: 'Сервисный токен Viva временно недоступен' } });
  return old;
}
function withGap(gap = 1) {
  const f = fixture();
  f.sub.visitsLeft -= gap;
  Object.assign(f.sub, { status: 'ACTIVE', variant: 'BY_VISITS' });
  for (const b of f.sub.bookings) b.client = { id: f.op.actorClientId };
  const request = f.provider.request.bind(f.provider);
  let reads = 0;
  f.provider.request = async effect => {
    const input = await request(effect);
    if (effect.path.includes('/subscriptions?')) {
      Object.assign(input.payload, { first: true, number: 0, totalPages: 1 });
      f.onSnapshot?.(input.payload, ++reads);
    }
    return input;
  };
  return f;
}

test('expired tournament closes by full CAS, preserving day owner and unrelated consumption', async () => {
  for (const n of [0, 1, 3]) {
    const f = withGap(2), { old, guard } = priorDay(f, n);
    const original = structuredClone(guard);
    assert.equal((await drive(f)).payload.state, 'RELEASED');
    const write = f.db.writes.find(x => x.query._id === old._id);
    assert.equal(write.query.$expr.$eq[1].$literal.state, 'PREPARED');
    assert.equal(old.failure.rawCode, 'LK1_PAST_TOURNAMENT_NOT_DISPATCHED');
    assert.equal(lk1SeatCandidate(old), false);
    assert.deepEqual(f.db.rows.get(guard._id), original);
    assert.equal(puts(f), 1);
    const op = f.db.rows.get(f.op._id);
    assert.equal(op.lk1.freeCancellationReturn.before.gap, 2);
    assert.equal(op.lk1.freeCancellationReturn.after.gap, 2);
    assert.ok(lk1FreeReturnedOperation(op));
    op.lk1.freeCancellationReturn.after.gap = 1;
    assert.equal(lk1FreeReturnedOperation(op), false);
  }
});
test('unknown ownership, fresh, same day, admission and ambiguous effects block before intent', async () => {
  for (const change of [
    (x, g) => { g.ownerOperationId = 'different'; }, (x, g) => { g.recovery = {}; },
    (x, g, f) => f.db.rows.delete(g._id), x => { x.tournamentAdmission = {}; },
    x => { x.tournamentAbort = {}; }, x => { x.lk1.bookingAttemptedAt = instant; },
    x => { x.previousFailure = { statusCode: 503 }; }, x => { x.upstreamAttemptedAt = instant; },
    x => { x.leaseUntil = instant; }, x => { x.lk1.rule.productId = 'foreign'; },
    x => { x.reclaimedAt = x.updatedAt = instant; }, x => { x.lk1.visitJob = {}; },
    x => { x.serviceDate = '2099-11-11'; x.lk1.target.startsAt = '2099-11-10T21:15:00Z'; },
    x => { x.state = 'PENDING_CONFIRMATION'; },
  ]) {
    const f = fixture(), { old, guard } = priorDay(f);
    change(old, guard, f);
    const before = structuredClone(old);
    assert.equal((await drive(f)).payload.details.code, 'LK1_FREE_CANCEL_VISIT_IN_FLIGHT', String(change));
    assert.deepEqual(old, before); assert.equal(puts(f), 0);
  }
});
test('a late admission defeats the snapshot CAS and never allows SERVICE', async () => {
  const f = fixture(), { old } = priorDay(f);
  const write = f.db.updateOne.bind(f.db);
  f.db.updateOne = (q, ...args) => {
    if (q._id === old._id) old.tournamentAdmission = { state: 'GRANTED' };
    return write(q, ...args);
  };
  assert.equal((await drive(f)).status, 202);
  assert.equal(old.state, 'PREPARED'); assert.equal(puts(f), 0);
});
test('only the exact legacy local token rejection is inert, other 503s remain unknown', async () => {
  const f = fixture(), failed = tokenFailure(f), before = structuredClone(failed);
  assert.equal((await drive(f)).payload.state, 'RELEASED');
  assert.deepEqual(failed, before); assert.equal(puts(f), 1);
  for (const change of [x => { x.failure.rawCode = 'UPSTREAM_UNAVAILABLE'; },
    x => { x.failure.message = 'unknown'; }, x => { x.tournamentAdmission = {}; },
    x => { x.correlationId = 'unknown'; }, x => { x.lk1.visitJob = {}; }, x => { x.attempts++; },
    x => { x.actorClientId = 'different'; }, x => { x.state = 'PENDING_CONFIRMATION'; }]) {
    const other = fixture(); change(tokenFailure(other));
    assert.equal((await drive(other)).status, 409); assert.equal(puts(other), 0);
  }
});

function admission(o) {
  return { schemaVersion: 1, state: 'ADMITTED', operationId: 'owner-' + o.operationId,
    actorClientId: o.actorClientId, exerciseId: o.exerciseId, requestOperationId: o.operationId,
    clientSubscriptionId: o.clientSubscriptionId };
}

function consumedPending(f, game = false, suffix = 'other') {
  const { old } = priorDay(f);
  f.db.rows.delete(old._id);
  for (const key of ['reclaimCount', 'reclaimedAt', 'previousFailure', 'previousFailureAt']) delete old[key];
  const visit = f.sub.bookings[1];
  old.exerciseId = old.lk1.target.eventId = suffix + '-exercise';
  old.operationId = 'subscription-' + suffix;
  old._id = 'lk1-product:' + JSON.stringify([old.tenantKey, old.actorClientId, old.operationId]);
  f.sub.bookings[0].exerciseDate = f.op.lk1.target.startsAt;
  const sibling = { ...visit, id: suffix + '-booking', exerciseId: old.exerciseId,
    exerciseDate: old.lk1.target.startsAt, visitConfirmed: game, cancelledBy: { id: 'staff' } };
  if (suffix === 'other') f.sub.bookings[1] = sibling;
  else { f.sub.bookings.push(sibling); f.sub.visitsLeft--; }
  Object.assign(old, { state: 'PENDING_CONFIRMATION', acceptedAt: old.updatedAt, correlationId: null,
    upstreamBookingId: sibling.id });
  if (game) {
    old.category = 'open_game'; old.lk1.target.category = 'GAME';
    delete old.lk1.dailyVisitPolicyVersion;
    old.lk1.decision.benefit.finalPriceMinor = 100;
    Object.assign(old.lk1, { createAttemptedAt: old.createdAt, bookingAttemptedAt: old.createdAt, createPayload: {} });
  } else {
    Object.assign(old, { upstreamAttemptedAt: old.createdAt, pendingUntil: '2099-11-01T11:15:00.000Z',
      tournamentAdmission: admission(old), tournamentProviderPhase: 'DISPATCHING' });
  }
  f.db.rows.set(old._id, old);
  return old;
}

test('only an exact local token failure with an admitted pre-dispatch tournament is inert', async () => {
  for (const mutate of [null, o => { o.tournamentProviderPhase = 'DISPATCHING'; },
    o => { o.tournamentAdmission.actorClientId = 'foreign'; }, o => { o.tournamentAdmission.schemaVersion++; },
    o => { o.tournamentAdmission.requestOperationId = 'other'; }, o => { o.acceptedAt = instant; },
    o => { o.tournamentAdmission.state = 'ABORTED'; }, o => { o.tournamentAdmission.extra = true; },
    o => { o.tournamentAdmission.operationId = ''; }, o => { o.failure.rawCode = 'UPSTREAM_UNAVAILABLE'; }]) {
    const f = withGap(), o = tokenFailure(f);
    Object.assign(o, { tournamentAdmission: admission(o), tournamentProviderPhase: 'PRE_DISPATCH' });
    mutate?.(o);
    const before = structuredClone(o);
    assert.equal((await drive(f)).status, mutate ? 409 : 200);
    assert.equal(puts(f), mutate ? 0 : 1);
    assert.deepEqual(o, before);
  }
});

test('one target return preserves an accepted tournament or two attended legacy game visits and their operations', async () => {
  for (const game of [false, true]) {
    const f = withGap(game ? 0 : 1);
    const siblings = [consumedPending(f, game)];
    if (game) siblings.push(consumedPending(f, true, 'second'));
    const before = structuredClone(siblings);
    const result = await drive(f);
    assert.equal(result.payload.state, 'RELEASED');
    assert.equal(puts(f), 1);
    assert.equal(f.provider.calls.filter(c => c.path.includes('/subscriptions?')).length, 3);
    assert.ok(lk1FreeReturnedOperation(f.db.rows.get(f.op._id)));
    assert.equal(f.sub.visitsLeft, 28);
    assert.deepEqual(f.sub.bookings.map(b => b.id), siblings.map(o => o.upstreamBookingId));
    assert.deepEqual(siblings.map(o => f.db.rows.get(o._id)), before);
    assert.ok(!f.db.writes.some(w => siblings.some(o => o._id === w.query._id)));
  }
});

test('a stale clock or provider booking ID alone never clears a competing visit', async () => {
  for (const mutate of [
    o => { o.pendingUntil = instant; }, o => { o.tournamentProviderPhase = 'PRE_DISPATCH'; },
    o => { o.tournamentAdmission.clientSubscriptionId = 'another'; }, o => { o.actorClientId = 'other'; },
    o => { o.lk1.transactionIntent = {}; }, o => { o.lk1.visitJob = { phase: 'DEBIT_PENDING' }; },
    o => { o.lk1.decision.benefit.finalPriceMinor = 1; }, o => { o.extra = 'unknown'; },
    o => { o.acceptedAt = o.updatedAt = instant; },
    o => { o.correlationId = 'other'; }, o => { o.lk1.rule.productId = 'other'; },
    (o, f) => { f.db.rows.set('dup', { ...o, _id: 'dup', state: 'CONFIRMED' }); },
    (o, f) => { f.db.rows.set('new', { ...o, _id: 'new', state: 'PREPARED' }); },
    (o, f) => { f.onSnapshot = (_, i) => { if (i === 2) o.lk1.transactionId = 'money'; }; },
    (o, f) => { f.onSnapshot = (_, i) => { if (i === 2) f.db.rows.get(f.op._id).state = 'RELEASED'; }; },
  ]) {
    const f = withGap(0), o = consumedPending(f);
    mutate(o, f);
    assert.equal((await drive(f)).status, 409, String(mutate)); assert.equal(puts(f), 0);
  }
});

test('a sibling claiming the target booking fails the earlier ownership lookup', async () => {
  const f = withGap(0); consumedPending(f).upstreamBookingId = 'booking';
  const r = await drive(f);
  assert.equal(r.status, 503); assert.equal(r.payload.details.code, 'LK1_FREE_CANCEL_OPERATION_AMBIGUOUS');
  assert.equal(puts(f), 0);
});

test('both reads must prove the same active consumption, event, attendance and owner', async () => {
  for (const mutate of [
    b => { b.visitConfirmed = false; }, b => { b.client.id = 'foreign'; },
    b => { b.subscriptionId = 'foreign'; }, b => { b.exerciseDate = instant; },
    b => { b.isCancelled = true; }, b => { b.cancelledAt = instant; }, b => { b.refundFailedBookingCancelled = true; },
    b => { b.isCanceled = true; }, b => { b.exerciseId = 'different'; }, b => { b.id = 'different'; },
    (b, p) => { p.totalPages++; }, (b, p) => { p.content.unshift(null); p.totalElements++; },
    (b, p) => { p.content[0].bookings.pop(); p.content[0].visitsLeft++; },
  ]) {
    const f = withGap(0); consumedPending(f, true);
    f.onSnapshot = (p, i) => { if (i === 2) mutate(p.content[0].bookings[1], p); };
    assert.equal((await drive(f)).status, 409, String(mutate)); assert.equal(puts(f), 0);
  }
});

test('after dispatch a changed sibling holds verification, worker only rereads and never retries SERVICE', async () => {
  const f = withGap(0); consumedPending(f, true);
  f.provider.putMode = 'LOST_ACK';
  f.provider.afterPut = () => { f.sub.bookings[0].visitConfirmed = false; };
  assert.equal((await drive(f)).status, 202);
  const retry = () => runLk1FreeCancellationJob({ job: structuredClone(jobOf(f)), operations: f.db,
    provider: f.provider, now: () => instant });
  assert.equal((await retry()).state, 'PENDING_CONFIRMATION');
  f.sub.bookings[0].visitConfirmed = true;
  assert.equal((await retry()).state, 'RELEASED');
  assert.equal(puts(f), 1);
});

test('missing history never expands the strict non-native reader or authorizes inconsistent evidence', async () => {
  for (const change of [
    p => { p.first = false; }, p => { p.totalPages = 2; }, p => { p.totalElements++; },
    (p, r) => { r.bookings[0].paymentMethod = 'CARD'; }, (p, r) => { r.bookings[1].status = 'CANCELLED'; },
    (p, r) => { r.variant = 'UNKNOWN'; }, (p, r) => { r.status = 'EXPIRED'; },
    (p, r) => { r.visitsLeft = r.visitsTotal; }, (p, r) => { r.bookings[1].id = 'booking'; },
    (p, r) => { r.bookings[0].exerciseId = 'wrong'; }, (p, r) => { r.bookings[0].client.id = 'foreign'; },
    (p, r) => { r.bookings[1].clientSubscriptionId = 'foreign'; }, (p, r) => { r.bookings[1].cancelled = true; },
    (p, r, n) => { if (n === 2) r.visitsLeft--; }, (p, r, n) => { if (n === 2) r.bookings[1].id = 'other'; },
  ]) {
    const f = withGap();
    f.onSnapshot = (p, n) => {
      assert.equal(lk1FreeSubscription(p, lk1FreeBinding(f.op), 'product'), null);
      change(p, p.content[0], n);
    };
    assert.equal((await drive(f)).payload.details.code, 'LK1_FREE_CANCEL_BASELINE_UNAVAILABLE', String(change));
    assert.equal(puts(f), 0);
  }
});
test('restart after lost ACK verifies only the original credit, never fills gaps or repeats PUT', async () => {
  for (const changed of [false, true]) {
    const f = withGap(3);
    f.provider.putMode = 'LOST_ACK';
    assert.equal((await drive(f)).status, 202);
    if (changed) f.sub.visitsLeft++;
    const result = await runLk1FreeCancellationJob({ job: structuredClone(jobOf(f)), operations: f.db,
      provider: f.provider, now: () => instant });
    assert.equal(result.state, changed ? 'PENDING_CONFIRMATION' : 'RELEASED');
    assert.equal(puts(f), 1);
    assert.equal(f.db.rows.get(f.op._id).state, changed ? 'CONFIRMED' : 'RELEASED');
  }
});
test('conflicting payment or cancellation metadata after dispatch prevents release without a second PUT', async () => {
  for (const change of [{ bookingStatus: 'CANCELLED' }, { state: 'CANCELED' }, { paymentMethod: 'CARD' }]) {
    const f = withGap();
    f.provider.afterPut = () => Object.assign(f.sub.bookings[0], change);
    assert.equal((await drive(f)).status, 202);
    assert.equal((await drive(f)).status, 202);
    assert.equal(f.db.rows.get(f.op._id).state, 'CONFIRMED');
    assert.equal(puts(f), 1);
  }
});
