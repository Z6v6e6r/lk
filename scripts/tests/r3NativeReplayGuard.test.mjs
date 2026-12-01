import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { composeHistoryProof } from '../patch_r3_native_replay_guard.mjs';

const ids = {
  router: '9878400d518ebcbd',
  start: 'lk_split_leave_operation_start_build_20260801',
  confirmed: 'lk_split_leave_operation_viva_build_20260801',
  resume: 'lk_split_leave_operation_route_20260801',
  retry: 'lk_split_leave_retry_select_20260801',
  roster: 'lk_split_leave_game_update_build_20260801',
  hydrate: 'lk_split_leave_retry_hydrate_20260801',
  done: 'lk_split_leave_operation_done_build_20260801',
  release: 'organizer_handoff_20260913_release',
  projection: 'legacy_roster_bridge_build_20260816',
  patch: 'e0d7883bc1a9fa8c',
  dailyLimit: 'lk_split_leave_daily_limit_find_build_20260811',
};
const fixtureTime = '2026-12-01T08:00:00.000Z';
const actor = 'synthetic-actor';
const exercise = 'synthetic-exercise';
const booking = 'synthetic-original-booking';
const successor = 'synthetic-successor-booking';
const membershipId = 'synthetic-generation';
const gameId = 'synthetic-game';
const phone = '+12025550144';
const graphPath = process.env.R3_PRIVATE_PREIMAGE;
const mongoUrl = process.env.R3_TEST_MONGO;

const digest = value => createHash('sha256').update(value).digest('hex');
const readGraph = () => {
  const bytes = readFileSync(graphPath);
  const out = composeHistoryProof(bytes);
  return { before: JSON.parse(bytes), after: JSON.parse(out.result), changes: out.changes };
};

function run(graph, name, message) {
  const fn = graph.find(node => node.id === ids[name]);
  assert.ok(fn);
  const out = new Function('msg', 'global', 'node', 'env', fn.func)(
    message, { get: () => undefined }, { warn() {}, error() {}, status() {} }, { get: () => undefined });
  return out;
}

function freshProcess(name, message) {
  const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--invoke', name], {
    input: JSON.stringify(message), encoding: 'utf8', env: { ...process.env, R3_TEST_MONGO: '' },
  });
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout);
}

function fixture() {
  const game = {
    id: gameId, updatedAt: fixtureTime, revision: 1, participants: [{ id: actor, phone, membershipId }],
    waitlist: [], metadata: { splitPayment: { payments: [{
      clientId: actor, bookingId: booking, membershipId, verifiedBy: 'VIVA_PROVIDER_LOOKUP', status: 'LEFT',
    }] } },
  };
  const ctx = {
    mode: 'SELF', game, gameId, exerciseId: exercise, actorClientId: actor, targetClientId: actor,
    targetPhoneNorm: phone, claimToken: 'staging-claim', membershipVersion: 'staging-generation-hash',
    operationId: 'staging-operation', initialBookingIds: [], preOperationDiscovery: true, step: 'verify_active',
  };
  return { ctx, game };
}

function historyRow(overrides = {}) {
  return { id: booking, clientId: actor, exerciseId: exercise, status: 'CANCELLED', ...overrides };
}

function routerCheck(graph, ctx, history) {
  const active = run(graph, 'router', { _splitLeaveCtx: ctx, statusCode: 200, payload: [] })[0];
  assert.equal(active.method, 'GET');
  return run(graph, 'router', { ...active, statusCode: 200, payload: history });
}

function projectionMessage(game, bookingId, commandId) {
  return {
    payload: [game], _legacyRosterBridge: { gameId, command: 'CONFIRM_PAYMENT' },
    _legacyRosterProjectionDisposition: { state: 'CURRENT', observedAggregateRevision: 3 },
    _legacyRosterProjection: { legacyGameId: gameId, canonicalGameId: 'synthetic-owner-game', commandId,
      aggregateRevision: 3, relation: 'PARTICIPANT', player: { userId: actor, phoneE164: phone, displayName: 'Synthetic' } },
    _legacyPaymentEvidence: { operationType: 'SUBSCRIPTION_BOOKING', operationId: bookingId,
      bookingId, exerciseId: exercise, clientPhoneE164: phone, clientSubscriptionId: 'synthetic-subscription',
      subscriptionVisitCount: 1, verifiedAt: fixtureTime },
  };
}

function patchMessage(game, bookingId) {
  return {
    req: { method: 'PATCH', params: { gameId }, path: '/lk/games/' + gameId },
    _organizerGuardSnapshot: { updatedAt: game.updatedAt, organizer: game.organizer, privateGame: game },
    payload: { participants: [{ id: actor, phone }], expectedUpdatedAt: game.updatedAt,
      metadata: { splitPayment: { payments: [{ clientId: actor, bookingId, status: 'PAID', phone }] } } },
  };
}

if (process.argv[2] === '--invoke') {
  const { after } = readGraph();
  process.stdout.write(JSON.stringify(run(after, process.argv[3], JSON.parse(readFileSync(0, 'utf8')))));
} else {
  test('exact graph delta preserves node order, links and unrelated bodies', { skip: !graphPath }, () => {
    const { before, after, changes } = readGraph();
    const byId = new Map(changes.map(change => [change.id, change]));
    assert.equal(before.length, after.length);
    for (let index = 0; index < before.length; index += 1) {
      const original = before[index];
      const next = after[index];
      if (!byId.has(original.id)) assert.deepEqual(next, original);
      else {
        const { func, ...afterRest } = next;
        const { func: previous, ...beforeRest } = original;
        assert.deepEqual(afterRest, beforeRest);
        assert.equal(digest(previous), byId.get(original.id).before);
        assert.equal(digest(func), byId.get(original.id).after);
      }
    }
  });

  test('native history refuses a provider cancellation without a protected generation binding', { skip: !graphPath }, () => {
    const { after } = readGraph();
    const ambiguous = routerCheck(after, fixture().ctx, [historyRow()]);
    assert.ok(ambiguous.some(out => out?.statusCode === 202));
    assert.equal(ambiguous[0], null);
    assert.equal(ambiguous[1].statusCode, 202);
    assert.equal(ambiguous[3], null);
    assert.equal(ambiguous[4], null);
    const badPages = [
      { content: [historyRow()], hasNext: true },
      { items: [], data: { content: [historyRow()] } },
      [historyRow({ client: { id: 'different-actor' } })],
      [historyRow({ isCancelled: false })],
      [historyRow({ bookingStatus: 'CANCELLED', status: 'ACTIVE' })],
      [historyRow({ exercise: { id: 'different-exercise' } })],
      [historyRow(), historyRow()],
    ];
    for (const payload of badPages) {
      const result = routerCheck(after, fixture().ctx, payload);
      assert.ok(result.some(out => out?.statusCode === 422), JSON.stringify(payload));
    }
    const activeIncomplete = run(after, 'router', { _splitLeaveCtx: fixture().ctx,
      statusCode: 200, payload: { content: [], last: false } });
    assert.ok(activeIncomplete.some(out => out?.statusCode === 422));
  });

  test('bound booking proof survives process restart and lost roster ACK, fences stale JOIN and preserves successor',
    { skip: !graphPath || !mongoUrl }, async () => {
      const { MongoClient } = createRequire(path.join(process.env.R3_TEST_DEPS, 'package.json'))('mongodb');
      const client = new MongoClient(mongoUrl, { serverSelectionTimeoutMS: 5000 });
      const db = client.db('ecp13_' + randomUUID().replaceAll('-', ''));
      const games = db.collection('lk_games');
      const ops = db.collection('operations');
      try {
        const { after } = readGraph();
        const { ctx, game } = fixture();
        Object.assign(ctx, { vivaTargetMode: 'BOOKINGS', initialBookingIds: [booking] });
        const start = run(after, 'start', { _splitLeaveCtx: ctx })[0];
        await ops.updateOne(...start.payload);
        const op = await ops.findOne({ _id: start._splitLeaveCtx.operationKey });
        const resumed = freshProcess('resume', { _splitLeaveCtx: start._splitLeaveCtx, payload: [op] });
        const active = resumed[0];
        assert.equal(active._splitLeaveCtx.step, 'start_verify_active');
        assert.deepEqual(active._splitLeaveCtx.initialBookingIds, op.bookingIds);
        const history = run(after, 'router', { ...active, _splitLeaveCtx: {
          ...active._splitLeaveCtx, step: 'verify_history',
        }, statusCode: 200, payload: [historyRow()] });
        const apply = history.find(out => out?._splitLeaveCtx?.step === 'local_apply');
        assert.ok(apply);
        const confirmed = run(after, 'confirmed', apply)[0];
        assert.deepEqual(confirmed.payload[2], { writeConcern: { w: 'majority', j: true } });
        assert.equal((await ops.updateOne(...confirmed.payload)).matchedCount, 1);
        const saved = await ops.findOne({ _id: op._id });
        assert.equal(saved.state, 'VIVA_CONFIRMED');
        const retry = freshProcess('retry', { payload: [saved] })[0];
        assert.deepEqual(retry._splitLeaveCtx.initialBookingIds, [booking]);
        assert.equal(retry._splitLeaveCtx.vivaVerification, 'active_absent_history_cancelled');
        const restored = { ...apply._splitLeaveCtx, ...retry._splitLeaveCtx };
        const beforeLeave = { ...game, membershipMutation: { operationKey: op._id } };
        await games.insertOne(structuredClone(beforeLeave));
        const unresolvedLimit = run(after, 'dailyLimit', { _splitLeaveCtx: {
          ...restored, vivaTargetMode: 'NONE', initialBookingIds: [],
        } });
        assert.equal(unresolvedLimit[0], null);
        assert.equal(unresolvedLimit[1]._splitLeaveCtx.dailyLimitReleaseOutcome, 'NOT_APPLICABLE');

        const roster = run(after, 'roster', { _splitLeaveCtx: { ...restored, game: beforeLeave } })[0];
        assert.deepEqual(roster.payload[2], { writeConcern: { w: 'majority', j: true } });
        assert.equal((await games.updateOne(...roster.payload)).matchedCount, 1);
        const afterWrite = await games.findOne({ id: gameId });
        assert.deepEqual(afterWrite.canonicalRosterClosedBookingIds, [booking]);
        assert.deepEqual(afterWrite.participants, []);
        assert.equal((await games.updateOne(...roster.payload)).matchedCount, 0, 'lost ACK cannot apply roster CAS twice');

        const hydrate = freshProcess('hydrate', { _splitLeaveCtx: retry._splitLeaveCtx, payload: [afterWrite] });
        const afterLostRosterAck = hydrate.find(out => out?._splitLeaveCtx?.localAlreadyApplied);
        assert.ok(afterLostRosterAck);
        const done = run(after, 'done', afterLostRosterAck)[0];
        assert.equal((await ops.updateOne(...done.payload)).matchedCount, 1);
        assert.equal((await games.findOne({ id: gameId })).membershipMutation.operationKey, op._id);

        // Lose the DONE ACK and retry the native LEFT with a fresh request key.
        const terminal = await ops.findOne({ _id: op._id });
        assert.equal(terminal.state, 'DONE');
        const replay = freshProcess('resume', { _splitLeaveCtx: {
          ...ctx, step: 'find_absent_self_leave', operationId: randomUUID(), game: afterWrite,
        }, payload: [terminal] });
        assert.equal(replay[4].statusCode, 200);
        assert.equal(replay[4].payload.operationId, terminal.operationId);
        const release = run(after, 'release', replay[4])[0];
        assert.equal((await games.updateOne(...release.payload)).matchedCount, 1);
        const final = await games.findOne({ id: gameId });
        assert.equal(final.membershipMutation, undefined);
        const old = freshProcess('projection', projectionMessage(final, booking, randomUUID()));
        assert.equal(old[2].payload.code, 'LEGACY_ROSTER_PROJECTION_BOOKING_CLOSED');
        const nativeOld = freshProcess('patch', patchMessage(final, booking));
        assert.equal(nativeOld[1].payload.code, 'GAME_ROSTER_BOOKING_CLOSED');
        const nativeSuccessor = freshProcess('patch', patchMessage(final, successor));
        assert.ok(nativeSuccessor[0], JSON.stringify(nativeSuccessor[1]?.payload));
        const projected = run(after, 'projection', projectionMessage(final, successor, randomUUID()))[0];
        assert.equal((await games.updateOne(...projected.payload)).matchedCount, 1);
        const activeGame = await games.findOne({ id: gameId });
        assert.equal(activeGame.participants.length, 1);
        assert.equal(activeGame.metadata.splitPayment.payments.find(p => p.bookingId === successor).subscriptionVisitCount, 1);
      } finally {
        await db.dropDatabase();
        await client.close();
      }
    });
}
