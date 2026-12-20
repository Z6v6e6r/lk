import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { bindGameSeatWorker, prepareGameSeatProfiles } from '../lk1_unpaid_cancel_service/game_seat_147.mjs';
import { bindGroupTrainingWorker } from '../lk1_unpaid_cancel_service/group_training_147.mjs';
import { fixture } from './fixtures/lk1FreeCancellationFixtures.mjs';
import { lk1SeatReleasedOperation } from '../lib/lk1FreeCancellation.mjs';
import { composeGameSeatRelease, patchCleanupAck, patchGameSeatRouter, cleanupId, routerId } from '../patch_nodered_game_seat_release.mjs';

const read = file => fs.readFileSync(new URL(file, import.meta.url), 'utf8');
const compile = code => new Function('msg', 'node', 'global', 'env', 'flow', code);
const ack = compile(patchCleanupAck(read('../nodered_organizer_handoff_nodes/fn_cleanup_write_ack.js')));
const base = `
const ctx = msg._subscriptionBooking;
const toStr = String, normalizeId = String, readGlobal = key => global.get(key);
const OUTPUT_MONGO_UPDATE = 3, VIVA_API_BASE = 'https://api.invalid';
const emit = (i, m = msg) => { const out = []; out[i] = m; return out; };
const lk1Find = (ctx, step, query) => { ctx.step = step; msg.payload = query; return emit(1); };
const prepareHttp = (ctx, step, method, url) => { ctx.step = step; msg.method = method; msg.url = url; return emit(0); };
const finishReleased = (ctx, details) => emit(4, {payload:{state:'RELEASED',details}});
const finishPending = () => emit(4, {payload:{state:'PENDING_CONFIRMATION'}});
` + read('../lib/lk1FreeCancellation.mjs').replace(/^export /gm, '')
  + read('../nodered_lk1_hub_nodes/free_cancel.js') + `
const rows = msg.payload;
if (ctx.action === 'release' && rows.length === 1 && lk1FreeNativeOperation(rows[0])) return lk1FreeStart(ctx, true);
`;
const route = compile(patchGameSeatRouter(base));
const globals = { get: key => key === 'vivacrm_access_token'
  ? 'fixture.' + Buffer.from(JSON.stringify({ exp: Date.now() / 1000 + 300 })).toString('base64url') + '.fixture' : undefined };
const host = { get() {}, warn() {} };

function scenario() {
  const f = fixture();
  const op = f.op;
  Object.assign(op, { tenantKey: 'iSkq6G', category: 'open_game' });
  op._id = 'lk1-product:' + JSON.stringify([op.tenantKey, op.actorClientId, op.operationId]);
  op.lk1.target.category = 'GAME';
  f.db.rows.clear();
  f.db.rows.set(op._id, structuredClone(op));
  f.b.isCancelled = f.b.cancelled = true;
  Object.assign(f.sub, { status: 'ACTIVE', variant: 'BY_VISITS', visitsLeft: 29,
    bookings: [{ ...f.sub.bookings[1], exerciseDate: '2099-11-10T09:00:00Z' }] });
  const result = { gameId: 'game', cancelledInLk: true, bookingIds: [op.bookingId], exerciseId: op.exerciseId,
    mode: 'GAME_CLEANUP', exerciseCancelled: true, withVivaErrors: false, blockLocalMutation: false,
    bookingSuccessCount: 1, bookingFailedCount: 0 };
  const msg = { payload: { acknowledged: true, matchedCount: 1 },
    _organizerCleanupKey: 'cancel:game:actor', _organizerCleanupExecutor: 'executor',
    _splitCleanupRequest: { intent: 'cancel_game', internalScheduler: false, dryRun: false, gameId: 'game',
      actorClientId: op.actorClientId, actorBookingId: op.bookingId },
    _organizerCleanupSummary: { payload: result, parts: { id: 'group', index: 0, count: 1 } } };
  const http = () => ({ _subscriptionBooking: { caller: 'http', action: 'release', step: 'operation_find',
    tenantKey: op.tenantKey, actorClientId: op.actorClientId, exerciseId: op.exerciseId,
    clientSubscriptionId: op.clientSubscriptionId, serviceDate: op.serviceDate,
    releaseBookingId: op.bookingId, operationId: 'release-request' }, payload: [structuredClone(f.db.rows.get(op._id))] });
  return { ...f, msg, result, http };
}

async function drive(f, m, router = route) {
  for (let i = 0; i < 80; i++) {
    const out = router(m, host, globals, host, host);
    const port = out.findIndex(Boolean);
    m = out[port];
    if (port === 4 || port === 9 || m._subscriptionBooking?.step === 'lk1_daily_visit_takeover') return { port, ...m };
    if (port === 1) m.payload = await f.db.find(m.payload).limit(1001).toArray();
    else if (port === 3) m.payload = await f.db.updateOne(...m.payload);
    else if (port === 0) {
      assert.equal(m.method, 'GET');
      const u = new URL(m.url);
      const r = await f.provider.request({ method: m.method, path: u.pathname + u.search });
      m.payload = r.payload; m.statusCode = r.status; m.responseUrl = m.url;
    } else assert.fail('Unexpected port ' + port);
  }
  assert.fail('Hop limit');
}

test('archive ACK releases the exact game before responding, no client follow-up needed', async () => {
  const f = scenario();
  const other = { ...structuredClone(f.op), _id: 'other', bookingId: 'another', clientSubscriptionId: 'another' };
  f.db.rows.set(other._id, structuredClone(other));
  f.result.refundMethod = 'SERVICE';
  const result = await drive(f, ack(f.msg)[1]);
  assert.match(result.payload.refundMessage, /лимит освобождён.*отдельно/);
  assert.equal(result.port, 9);
  assert.deepEqual(result.payload, f.result);
  assert.deepEqual(result.parts, f.msg._organizerCleanupSummary.parts);
  assert.ok(!result.headers && !result._subscriptionBooking);
  assert.ok(lk1SeatReleasedOperation(f.db.rows.get(f.op._id)));
  assert.deepEqual(f.db.rows.get(other._id), other);
  const writes = f.db.writes.length;
  const replay = await drive(f, f.http());
  assert.equal(replay.payload.state, 'RELEASED');
  assert.equal(replay.payload.details.visitReturnVerified, false);
  assert.equal(f.db.writes.length, writes);
});

test('release request alone recovers a cancelled game, without requiring a native return job', async () => {
  const f = scenario();
  assert.equal((await drive(f, f.http())).payload.state, 'RELEASED');
  assert.ok(lk1SeatReleasedOperation(f.db.rows.get(f.op._id)));
});
test('no work for failed archive, unfenced, unrelated or ambiguous cleanup', () => {
  for (const change of [f => { f.msg.payload.matchedCount = 0; }, f => { f.msg.error = {}; },
    f => { f.msg._splitCleanupRequest.dryRun = true; }, f => { f.msg._splitCleanupRequest.intent = 'participant_timeout'; },
    f => { f.msg._organizerCleanupKey = 'another'; }, f => { f.msg._splitCleanupRequest.actorBookingId = 'other'; },
    f => { f.result.withVivaErrors = true; }, f => { f.result.exerciseCancelled = false; },
    f => { f.result.bookingFailedCount = 1; }, f => { f.result.cancelledInLk = false; }]) {
    const f = scenario(); change(f);
    assert.equal(ack(f.msg), f.msg._organizerCleanupSummary);
  }
});
test('active or contradictory evidence, no balance, other usage or a pending return keep the reservation', async () => {
  for (const change of [f => { f.b.isCancelled = f.b.cancelled = false; }, f => { f.b.isCancelled = false; },
    f => { f.b.clientId = 'another'; }, f => { f.b.clientSubscriptionId = 'another'; },
    f => { f.b.exerciseId = 'other'; }, f => { f.sub.visitsLeft = 0; },
    f => { f.sub.bookings[0].exerciseDate = f.op.lk1.target.startsAt; },
    f => { f.db.rows.get(f.op._id).managedJoinV2 = true; },
    f => { f.db.rows.get(f.op._id).lk1.transactionId = 'money'; },
    f => { f.db.rows.set('dup', { ...f.op, _id: 'dup' }); },
    f => { f.provider.request = async () => ({ status: 503 }); },
    f => { f.db.rows.set('pending', { kind: 'LK1_FREE_CANCEL_JOB_V1', tenantKey: f.op.tenantKey,
      phase: 'RETURN_PENDING', binding: { actorClientId: 'actor', bookingId: 'booking' } }); }]) {
    const f = scenario(); change(f);
    const result = await drive(f, ack(f.msg)[1]);
    assert.equal(result.port, 9);
    assert.equal(f.db.rows.get(f.op._id).state, 'CONFIRMED');
  }
});
test('a concurrent ownership change defeats the release CAS', async () => {
  const f = scenario();
  f.db.afterWrite = (_, change) => {
    if (change.$set?.phase === 'SEAT_INTENT') f.db.rows.get(f.op._id).bookingId = 'replacement';
  };
  assert.equal((await drive(f, f.http())).payload.state, 'PENDING_CONFIRMATION');
  assert.equal(f.db.rows.get(f.op._id).state, 'CONFIRMED');
});
test('stale usage can be retried after propagation without reviving the declined job', async () => {
  const f = scenario();
  f.sub.bookings.push({ ...f.b, exerciseDate: f.op.lk1.target.startsAt });
  await drive(f, ack(f.msg)[1]);
  const declined = structuredClone([...f.db.rows.values()].find(row => row.phase === 'DECLINED'));
  assert.equal(declined.reason, 'LK1_SEAT_USAGE_UNVERIFIED');
  f.sub.bookings.pop();
  assert.equal((await drive(f, f.http())).payload.state, 'RELEASED');
  assert.deepEqual(f.db.rows.get(declined._id), declined);
  assert.ok(lk1SeatReleasedOperation(f.db.rows.get(f.op._id)));
});
test('parallel release calls converge on one job without a pending duplicate', async () => {
  const f = scenario();
  await Promise.all([drive(f, ack(f.msg)[1]), drive(f, f.http())]);
  assert.ok(lk1SeatReleasedOperation(f.db.rows.get(f.op._id)));
  assert.deepEqual([...f.db.rows.values()].filter(r => r.mode === 'SEAT_ONLY').map(r => r.phase), ['DONE']);
});
test('worker derives the game profile only from the installed group-training generation', () => {
  const file = 'lib/lk1LiveGatewayGuard.mjs';
  const guard = Buffer.from(read('../' + file)
    .replace(/(LK1_UNPAID_FLOW_SHA256 = ')[a-f0-9]{64}/, '$1' + '250d63a1337b7c155c277cad6580f8c57527473c4fb47ad1201ea35cbb79f494')
    .replace(/(LK1_UNPAID_GATEWAY_SHA256 = ')[a-f0-9]{64}/, '$1' + '5aac02758bff01087d634e0126604e17670d143f0dfe7f0cd6fb549542fc434c'));
  const payload = new Map([[file, guard]]), files = {};
  assert.throws(() => bindGameSeatWorker(payload, files), /PREIMAGE/);
  bindGroupTrainingWorker(payload, files);
  bindGameSeatWorker(payload, files);
  assert.throws(() => bindGameSeatWorker(payload, files), /PREIMAGE/);
  assert.throws(() => prepareGameSeatProfiles(Buffer.from('drift'), Buffer.from('[]')), /PREIMAGE/);
});
const input = process.env.GAME_SEAT_SOURCE;
test('exact private graph reproduces original failure and both fixed entry points', { skip: !input }, async () => {
  const liveBytes = fs.readFileSync(input);
  const original = JSON.parse(liveBytes);
  const originalRouter = compile(original.find(n => n.id === routerId).func);
  const before = scenario();
  assert.equal((await drive(before, before.http(), originalRouter)).payload.details.code, 'LK1_FREE_CANCEL_BASELINE_MISSING');
  const { candidateBytes } = composeGameSeatRelease(liveBytes);
  assert.throws(() => composeGameSeatRelease(candidateBytes), /preimage drift/);
  if (process.env.GAME_SEAT_SELECTOR) {
    const selector = fs.readFileSync(process.env.GAME_SEAT_SELECTOR);
    const { forward, rollback } = prepareGameSeatProfiles(selector, candidateBytes);
    new Function(forward.toString());
    assert.deepEqual(rollback, selector);
    assert.throws(() => prepareGameSeatProfiles(selector, liveBytes), /GRAPH_DRIFT/);
  }
  const flow = JSON.parse(candidateBytes);
  const router = compile(flow.find(n => n.id === routerId).func);
  const cleanup = compile(flow.find(n => n.id === cleanupId).func);
  for (const fromAck of [true, false]) {
    const f = scenario();
    const res = await drive(f, fromAck ? cleanup(f.msg)[1] : f.http(), router);
    assert.equal(res.port, fromAck ? 9 : 4);
    assert.ok(lk1SeatReleasedOperation(f.db.rows.get(f.op._id)));
    assert.equal((await drive(f, f.http(), router)).payload.state, 'RELEASED');
    const guard = { _id: 'lk1-daily-visit:' + JSON.stringify([f.op.tenantKey, f.op.clientSubscriptionId, f.op.serviceDate]),
      kind: 'LK1_DAILY_VISIT_V1', tenantKey: f.op.tenantKey, clientSubscriptionId: f.op.clientSubscriptionId,
      serviceDate: f.op.serviceDate, ownerOperationKey: f.op._id, ownerOperationId: f.op.operationId };
    const takeover = router({ _subscriptionBooking: { ...f.op, action: 'book', caller: 'http',
      operationKey: 'replacement', operationId: 'new-booking', step: 'lk1_daily_visit_owner',
      exerciseId: 'new-exercise', lk1DailyVisitPrevious: guard }, payload: [f.db.rows.get(f.op._id)] },
      host, globals, host, host)[3];
    assert.equal(takeover._subscriptionBooking.step, 'lk1_daily_visit_takeover');
    assert.equal(takeover.payload[0].ownerOperationKey, f.op._id);
    assert.equal(takeover.payload[1].$set.ownerOperationKey, 'replacement');

    const race = scenario();
    race.db.rows.set(guard._id, guard);
    if (fromAck) {
      race.sub.bookings.push({ ...race.b, exerciseDate: race.op.lk1.target.startsAt });
      await drive(race, cleanup(race.msg)[1], router);
      race.sub.bookings.pop();
    }
    const concurrent = { _subscriptionBooking: { ...race.op, action: 'book', caller: 'http',
      operationKey: 'replacement', operationId: 'new-booking', step: 'lk1_daily_visit_owner',
      exerciseId: 'new-exercise', lk1DailyVisitPrevious: guard }, payload: [structuredClone(race.op)] };
    await Promise.all([drive(race, fromAck ? race.http() : cleanup(race.msg)[1], router),
      drive(race, concurrent, router)]);
    assert.ok(lk1SeatReleasedOperation(race.db.rows.get(race.op._id)));
    assert.deepEqual([...race.db.rows.values()].filter(r => r.mode === 'SEAT_ONLY').map(r => r.phase),
      fromAck ? ['DECLINED', 'DONE'] : ['DONE']);
  }
});

test('cleanup only attests the exact seat, never a visit credit', async () => {
  const { withGameSeatReceipt, composeGameSeatReceipt, prepareGameSeatReceiptGuard } = await import('../patch_nodered_game_seat_receipt.mjs');
  const patched = withGameSeatReceipt(patchGameSeatRouter(base));
  assert.throws(() => withGameSeatReceipt(patched), /anchor drift/);
  assert.throws(() => composeGameSeatReceipt(Buffer.from('[]')), /preimage drift/);
  const routes = [compile(patched)];
  if (process.env.GAME_SEAT_RECEIPT_SOURCE) {
    const { candidateBytes } = composeGameSeatReceipt(fs.readFileSync(process.env.GAME_SEAT_RECEIPT_SOURCE));
    routes.push(compile(JSON.parse(candidateBytes).find(n => n.id === routerId).func));
    if (process.env.GAME_SEAT_RECEIPT_GUARD) {
      const guard = fs.readFileSync(process.env.GAME_SEAT_RECEIPT_GUARD);
      const { forward, rollback } = prepareGameSeatReceiptGuard(guard, candidateBytes);
      assert.deepEqual(rollback, guard);
      assert.throws(() => prepareGameSeatReceiptGuard(forward, candidateBytes), /preimage drift/);
      assert.throws(() => prepareGameSeatReceiptGuard(guard, Buffer.concat([candidateBytes, Buffer.from(' ')])), /drift/);
    }
  }
  for (const router of routes) {
    for (const variant of ['ok', 'active', 'conflict', 'multiple', 'other', 'missing-credit']) {
      const f = scenario();
      f.result.refundMethod = variant === 'other' ? 'NONE' : 'SERVICE';
      if (variant === 'active') f.b.isCancelled = f.b.cancelled = false;
      if (variant === 'missing-credit') f.sub.visitsLeft--;
      if (variant === 'conflict') f.db.afterWrite = (_, change) => {
        if (change.$set?.phase === 'SEAT_INTENT') f.db.rows.get(f.op._id).bookingId = 'replacement';
      };
      if (variant === 'multiple') {
        f.result.bookingIds.push('another');
        f.result.bookingSuccessCount++;
      }
      const result = await drive(f, ack(f.msg)[1], router);
      assert.equal(result.port, 9);
      assert.equal(f.provider.calls.some(c => c.method !== 'GET'), false);
      if (variant === 'ok' || variant === 'missing-credit') {
        assert.deepEqual(result.payload.gameSeatReceipt, {
          state: 'RELEASED', bookingId: f.op.bookingId, visitReturnVerified: false,
        });
        assert.equal(f.db.rows.get(f.op._id).lk1.seatRelease.creditRecoveryRequired, variant === 'missing-credit');
      } else assert.equal(result.payload.gameSeatReceipt, undefined, variant);
    }
  }
});
