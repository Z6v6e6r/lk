import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';

import { levelPreEffectFences, levelWriterScopeSource } from '../lib/levelLk1PreEffectFence.mjs';
import { composeLevelLk1WriterScope } from '../patch_level_lk1_writer_scope.mjs';
import { buildEcp60FutureVisibilityCandidate } from '../patch_live_game_future_visibility.mjs';

const gameId = 'synthetic-game';
const otherId = 'legacy-other';
const tenantKey = 'local-padel';
const canonicalId = '11111111-1111-4111-8111-000000000001';
const handoffId = 'synthetic-handoff-1';
const owner = (phase) => ({ phase, canonicalId, tenantKey, handoffId });
const settings = {
  PADLHUB_PLATFORM_TENANT_KEY: tenantKey,
  PADLHUB_LEGACY_ROSTER_FENCE_ENABLED: 'true',
  PADLHUB_LEGACY_ROSTER_WRITER_SCOPE: JSON.stringify({ tenantKey, handoffId, games: [{ legacyId: gameId, canonicalId }] }),
};
const dormant = { PADLHUB_PLATFORM_TENANT_KEY: tenantKey };
const asEnv = (values) => ({ get: (name) => values[name] });
const snapshot = (id, marker) => ({
  _id: 'synthetic-row-' + id, id, tenantKey, status: 'PAYMENT_PENDING',
  updatedAt: '2026-12-03T19:00:00.000Z',
  ...(marker === undefined ? {} : { metadata: { levelRosterOwner: marker } }),
});

test('legacy fence distinguishes dormant rows, scoped IDs, stale configuration and exact owner snapshots', () => {
  const run = new Function('env', levelWriterScopeSource + 'return { levelLegacyWriterHeld, levelOwnerSnapshot };');
  const idle = run(asEnv(dormant));
  assert.equal(idle.levelLegacyWriterHeld(gameId, snapshot(gameId)), false);
  assert.equal(idle.levelLegacyWriterHeld(gameId, snapshot(gameId, owner('CANONICAL'))), true);
  assert.equal(idle.levelLegacyWriterHeld(gameId, snapshot(gameId, owner('DRAIN'))), true);
  assert.equal(run(asEnv(settings)).levelLegacyWriterHeld(gameId, snapshot(gameId)), true);
  assert.equal(run(asEnv(settings)).levelLegacyWriterHeld(otherId, snapshot(otherId)), false);
  const { tenantKey: ignoredTenant, ...withoutTenant } = JSON.parse(settings.PADLHUB_LEGACY_ROSTER_WRITER_SCOPE);
  assert.equal(run(asEnv({
    ...settings, PADLHUB_PLATFORM_TENANT_KEY: undefined, PADLHUB_LEGACY_ROSTER_WRITER_SCOPE: JSON.stringify(withoutTenant),
  })).levelLegacyWriterHeld(otherId, snapshot(otherId)), true);
  assert.equal(ignoredTenant, tenantKey);
  const numberId = JSON.stringify({ tenantKey, handoffId, games: [{ legacyId: 123, canonicalId }] });
  assert.equal(run(asEnv({ ...settings, PADLHUB_LEGACY_ROSTER_WRITER_SCOPE: numberId }))
    .levelLegacyWriterHeld('123', snapshot('123')), true);
  assert.equal(run(asEnv({ ...settings, PADLHUB_LEGACY_ROSTER_WRITER_SCOPE: 'bad' }))
    .levelLegacyWriterHeld(otherId, snapshot(otherId)), true);
  assert.deepEqual(idle.levelOwnerSnapshot(snapshot(otherId)), { $exists: false });
  assert.deepEqual(idle.levelOwnerSnapshot(snapshot(otherId, null)), { $type: 'null' });
  assert.deepEqual(idle.levelOwnerSnapshot(snapshot(otherId, owner('LEGACY'))), { $eq: owner('LEGACY') });
});

const fixture = process.env.LEVEL_LK1_WRITER_GRAPH;
const graph = (nodes) => new Map(nodes.map((node) => [node.id, node]));
const invoke = (nodes, id, msg, envValues = settings) => {
  const source = nodes.get(id).func;
  const store = new Map();
  const context = {
    get: (key) => key === 'vivacrm_access_token' ? 'synthetic-service' : store.get(key),
    set: (key, value) => store.set(key, value),
  };
  const fs = {
    constants: { O_RDONLY: 0, O_NOFOLLOW: 0, O_NONBLOCK: 0 },
    openSync: () => 1,
    fstatSync: () => ({ isFile: () => true, nlink: 1, uid: 0, mode: 0o600, size: 4 }),
    readFileSync: () => 'run\n',
    closeSync: () => {},
  };
  return new Function('msg', 'env', 'global', 'node', 'crypto', 'fs', source)(
    structuredClone(msg), asEnv({ LK_CONFIRM_RECEIPT_CONTROL_FILE: '/fixture', ...envValues }), context, {}, crypto, fs,
  );
};
const isHold = (message) => assert.equal(message.payload.code, 'LEGACY_GAME_WRITER_HOLD');

test('new SPLIT JOIN checks the bound Mongo row even when the scope no longer contains the game', () => {
  const stock = readFileSync(new URL('../nodered_games_nodes/fn_split_join_prepare.js', import.meta.url), 'utf8');
  const fence = levelPreEffectFences.get('e92e68bf3f08a70c');
  const compile = (source) => new Function('msg', 'env', 'global', source);
  const prepared = compile(levelWriterScopeSource + fence(stock));
  const stale = {
    ...settings,
    PADLHUB_LEGACY_ROSTER_WRITER_SCOPE: JSON.stringify({
      tenantKey, handoffId: 'stale-handoff-02', games: [{ legacyId: otherId, canonicalId }],
    }),
  };
  const row = {
    id: gameId, tenantKey,
    booking: { studioId: 'fixture-studio', date: '2026-12-05', timeFrom: '12:00', timeTo: '14:00' },
    metadata: { vivaExerciseId: 'fixture-exercise' },
  };
  const normal = {
    _splitJoinGameId: gameId,
    _splitJoinBody: {
      clientPhone: '79990000001', paymentMode: 'subscription',
      clientSubscriptionId: 'fixture-subscription', paymentRef: 'fixture-original-reference',
      canonicalReservationId: 'fixture-claimed-reservation', levelRosterOwner: owner('DRAIN'),
    },
    req: { params: { gameId }, query: { operationId: 'fixture-original-operation' } },
    payload: [row],
  };
  const marked = (marker) => ({ ...row, metadata: { ...row.metadata, levelRosterOwner: marker } });
  const assertHeld = (message, environment) => {
    const [http, response, debug, next] = prepared(structuredClone(message), asEnv(environment), {
      get: () => { throw Error('SPLIT JOIN reached the token or pricing stage'); },
      set: () => assert.fail('Unexpected global write'),
    });
    assert.deepEqual([http, debug, next], [null, null, null]);
    assert.equal(response.statusCode, 409);
    isHold(response);
    assert.equal(response._splitCtx, undefined);
  };
  for (const phase of ['DRAIN', 'CANONICAL']) {
    assertHeld({ ...normal, payload: [marked(owner(phase))] }, stale);
    assertHeld({ ...normal, payload: [marked(owner(phase))] }, dormant);
  }
  const historicalOwner = { phase: 'LEGACY', tenantKey, handoffId: 'proven-owner' };
  assertHeld({
    ...normal, _splitJoinBody: { ...normal._splitJoinBody, levelRosterOwner: historicalOwner },
    payload: [marked(owner('DRAIN'))],
  }, dormant);
  assertHeld({ ...normal, payload: [marked(null)] }, dormant);
  assertHeld({ ...normal, payload: [marked({ phase: 'UNKNOWN' })] }, dormant);
  for (const marker of [
    { ...historicalOwner, tenantKey: 'foreign-tenant' },
    { ...historicalOwner, tenantKey: undefined },
    { ...historicalOwner, handoffId: undefined },
    { ...historicalOwner, handoffId: 'not an epoch' },
    { ...historicalOwner, canonicalId: 'not a canonical id' },
  ]) {
    assertHeld({ ...normal, payload: [marked(marker)] }, dormant);
  }
  assertHeld({ ...normal, payload: [{ ...marked(historicalOwner), tenantKey: undefined }] }, dormant);
  assertHeld({ ...normal, payload: [marked(historicalOwner)] }, {});
  const malformedTenant = 'not a tenant';
  assertHeld({
    ...normal, payload: [{ ...marked({ ...historicalOwner, tenantKey: malformedTenant }), tenantKey: malformedTenant }],
  }, { PADLHUB_PLATFORM_TENANT_KEY: malformedTenant });
  assertHeld({ ...normal, payload: [marked(historicalOwner)] }, settings);
  assertHeld({ ...normal, payload: [{ ...row, id: otherId }] }, dormant);
  assertHeld({ ...normal, payload: [{ ...row, tenantKey: 'foreign-tenant' }] }, dormant);
  assertHeld({ ...normal, payload: [row, row] }, dormant);
  assertHeld({ ...normal, _splitJoinGameId: undefined }, dormant);
  assertHeld({ ...normal, error: { message: 'fixture read failed' } }, dormant);
  assertHeld(normal, settings);

  const mockCache = {
    get: (name) => ({
      vivacrm_access_token: 'fixture-service',
      vivacrm_token_expires_at: Date.now() + 120_000,
    })[name],
    set: () => assert.fail('Unexpected global write'),
  };
  const ordinary = prepared(structuredClone(normal), asEnv(dormant), mockCache);
  assert.equal(ordinary[3]._splitCtx.action, 'join');
  assert.equal(ordinary[3]._splitCtx.operationId, 'fixture-original-operation');
  for (const [marker, environment] of [[historicalOwner, dormant], [historicalOwner, stale], [owner('LEGACY'), stale]]) {
    const restored = prepared(structuredClone({ ...normal, payload: [marked(marker)] }), asEnv(environment), mockCache);
    assert.ok(restored[3], restored[1]?.payload?.code);
    assert.equal(restored[3]._splitCtx.action, 'join');
    assert.equal(restored[3]._splitCtx.operationId, normal.req.query.operationId);
  }

  const original = {
    _legacyPaymentConfirmTrusted: true,
    _legacyPaymentConfirm: {
      gameId, operationId: 'fixture-admitted-original', operationType: 'SUBSCRIPTION_BOOKING',
      reservationId: 'fixture-original-reservation', bookingId: 'fixture-original-booking',
      clientId: 'fixture-original-actor',
    },
    payload: [marked(owner('CANONICAL'))],
  };
  const run = (fn) => fn(structuredClone(original), asEnv(stale), mockCache);
  const continued = run(prepared);
  assert.deepEqual(continued, run(compile(stock)));
  assert.equal(continued[3]._splitCtx.operationId, 'fixture-admitted-original');
});

test('retained LK1 graph fences cleanup, staff and retries before their first effects', { skip: !fixture }, () => {
  const { candidateBytes } = composeLevelLk1WriterScope(readFileSync(fixture));
  const nodes = graph(JSON.parse(candidateBytes));
  const run = (id, msg, options) => invoke(nodes, id, msg, options);
  const cleanupQuery = 'dcd649158bd8df8e';
  const cleanupRouter = 'bcc3dccf8d64f9bb';
  const authorization = { verified: true, actorClientId: 'original-actor' };
  const http = { _splitCleanupAuth: authorization, payload: { gameId } };
  isHold(run(cleanupQuery, http)[1]);
  const beforeRead = run(cleanupQuery, http, dormant)[0];
  assert.equal(beforeRead.payload.id, gameId);
  isHold(run('9508f8e0ae8d282a', { ...beforeRead, payload: [snapshot(gameId, owner('CANONICAL'))] }, dormant)[1]);
  const cron = run(cleanupQuery, { _splitCleanupInternal: { source: 'scheduler' } }, {
    ...settings, SPLIT_LIFECYCLE_V2_MODE: 'ENFORCE_NEW', SPLIT_LIFECYCLE_V2_ENFORCE_FROM: '2026-12-03T00:00:00.000Z',
  })[0];
  assert.deepEqual(cron.payload.id, { $nin: [gameId] });
  assert.deepEqual(cron.payload['metadata.levelRosterOwner.phase'], { $nin: ['DRAIN', 'CANONICAL'] });
  const task = { gameId, mode: 'PARTICIPANT_TIMEOUT', bookingIds: ['original-booking'] };
  const stopped = run(cleanupRouter, { payload: task });
  assert.equal(stopped[0], null);
  assert.equal(stopped[1], null);
  assert.equal(stopped[3].payload.blockReason, 'LEGACY_GAME_WRITER_HOLD');

  const ctx = { gameId, operationId: 'original-operation', operationKey: 'original-operation-key', backgroundRetry: true };
  const staffAuth = 'lk_staff_player_leave_authorize_20260812';
  isHold(run(staffAuth, { _staffLeaveCtx: { gameId }, payload: [snapshot(gameId, owner('CANONICAL'))] }, dormant)[1]);
  isHold(run(staffAuth, { _staffLeaveCtx: { gameId }, payload: [snapshot(gameId)] })[1]);
  for (const id of ['lk_split_leave_operation_start_build_20260801', 'lk_split_leave_operation_claim_build_20260801']) {
    const held = run(id, { _splitLeaveCtx: ctx })[1];
    isHold(held);
    assert.equal(held.payload.operationId, ctx.operationId);
  }
  assert.deepEqual(run('lk_split_leave_retry_query_20260801', {}).payload.gameId.$nin, [gameId]);
  isHold(run('lk_split_leave_retry_select_20260801', {
    payload: [{ _id: ctx.operationKey, gameId, operationId: ctx.operationId }],
  })[1]);
  const retrySelect = 'lk_split_leave_retry_select_20260801';
  const [retryQuery] = nodes.get('lk_split_leave_retry_operation_find_20260801').wires[0];
  const [reader] = nodes.get(retryQuery).wires[0];
  const [retryVerifier] = nodes.get(reader).wires[0];
  const original = { _id: ctx.operationKey, gameId, operationId: ctx.operationId, state: 'STARTED' };
  const eligible = { ...original, _id: 'legacy-other-key', gameId: otherId, operationId: 'legacy-other-operation' };
  const retryRead = run(retryQuery, { payload: [original, eligible] }, dormant)[0];
  assert.deepEqual(retryRead.payload.id.$in, [gameId, otherId]);
  const protectedRetry = run(retryVerifier, {
    ...retryRead, payload: [snapshot(gameId, owner('DRAIN')), snapshot(otherId)],
  }, dormant);
  assert.deepEqual(protectedRetry[0].payload, [eligible]);
  const legacyRetry = run(retrySelect, protectedRetry[0], dormant)[0];
  assert.equal(legacyRetry._splitLeaveCtx.operationId, eligible.operationId);
  assert.equal(legacyRetry.payload[0]._id, eligible._id);
  const firstBatch = run(retryQuery, { payload: [...Array(100).fill(original), eligible] }, dormant)[0];
  const nextBatch = run(retryVerifier, { ...firstBatch, payload: [] }, dormant)[1];
  assert.deepEqual(nextBatch.payload, [eligible]);
  const protectedOnly = run(retryQuery, { payload: [original] }, dormant)[0];
  const onlyHeld = run(retryVerifier, { ...protectedOnly, payload: [snapshot(gameId, owner('CANONICAL'))] }, dormant);
  assert.equal(onlyHeld[0], null);
  isHold(onlyHeld[2]);
  assert.equal(onlyHeld[2].payload.operationId, original.operationId);

  isHold(run('lk_split_leave_retry_hydrate_20260801', {
    _splitLeaveCtx: ctx, payload: [snapshot(gameId, owner('DRAIN'))],
  }, dormant)[2]);
  for (const id of ['organizer_handoff_20260913_provider_build', 'organizer_handoff_20260913_local_build',
    'organizer_handoff_20260913_daily_build']) {
    isHold(run(id, { _splitLeaveCtx: { ...ctx, localAlreadyApplied: true }, payload: [snapshot(gameId)] })[1]);
  }
  isHold(run('9878400d518ebcbd', { _splitLeaveCtx: {
    ...ctx, step: 'start_verify_active', exerciseId: 'original-exercise',
  } })[2]);
  const originalAck = { statusCode: 200, payload: { operationId: ctx.operationId, state: 'DONE' } };
  const [releaseWrite, replay] = run('organizer_handoff_20260913_release', { ...originalAck, _splitLeaveCtx: ctx });
  assert.equal(releaseWrite, null);
  assert.deepEqual(replay.payload, originalAck.payload);
  const legacy = snapshot(otherId, null);
  const ordinary = { ...ctx, gameId: otherId, game: legacy, targetClientId: 'original-actor' };
  const apply = run('lk_split_leave_game_update_build_20260801', { _splitLeaveCtx: ordinary }, dormant)[0];
  assert.deepEqual(apply.payload[0]['metadata.levelRosterOwner'], { $type: 'null' });
  assert.equal(apply.payload[0].updatedAt, legacy.updatedAt);
});

test('both ECP60 routes preserve claim identity and original readback under the ownership fence', { skip: !fixture }, () => {
  const input = readFileSync(fixture);
  const writer = composeLevelLk1WriterScope(input);
  const future = buildEcp60FutureVisibilityCandidate(input, { notBefore: '2026-12-03T19:00:00.000Z' });
  const originalRef = 'synthetic-original-payment-ref';
  for (const nodes of [graph(JSON.parse(writer.candidateBytes)), graph(future.candidate)]) {
    const gate = 'ecp60_confirm_receipt_game_gate';
    const create = 'e656cff36a8cd210';
    let originalReceiptId;
    for (const path of ['/lk/games/payment/confirm', '/lk/games/confirm']) {
      const http = [...nodes.values()].find((node) => node.type === 'http in' && node.url === path);
      assert.deepEqual(http.wires, [[create]]);
      const callback = invoke(nodes, create, { req: { path, query: {} }, payload: {
        id: gameId, tenantKey, action: 'confirm', status: 'PAID', payment: { paymentRef: originalRef, amount: 12, paid: true },
        booking: { studioId: 'synthetic-studio', roomId: 'synthetic-room', date: '2099-12-01',
          timeFrom: '18:00', timeTo: '19:30', vivaExerciseId: 'synthetic-exercise' },
        organizer: { id: 'legacy-organizer' }, metadata: { levelRosterOwner: owner('CANONICAL') },
      } }, dormant)[4];
      assert.equal(callback._confirmReceiptPlan.operationKey, originalRef);
      const bind = invoke(nodes, gate, callback, dormant)[2];
      assert.equal(bind.payload[1].projection['metadata.levelRosterOwner'], 1);
      const pending = { ...snapshot(gameId), payment: { paymentRef: originalRef } };
      for (const phase of ['DRAIN', 'CANONICAL']) {
        const protectedGame = { ...pending, metadata: { levelRosterOwner: owner(phase) } };
        const blocked = invoke(nodes, gate, { ...bind, payload: [protectedGame] }, dormant);
        assert.equal(blocked[0], null);
        assert.equal(blocked[1], null);
        const lookup = blocked[4];
        const state = lookup._confirmReceipt;
        originalReceiptId ??= state.id;
        assert.equal(state.id, originalReceiptId);
        assert.equal(state.recoveryOnly, true);
        const acked = invoke(nodes, gate, { ...lookup, payload: {
          _id: state.id, state: 'ACKED', intentHash: state.intentHash, targetHash: state.targetHash, operation: 'write',
        } }, dormant);
        assert.equal(acked[1], null);
        assert.equal(acked[5].payload.code, 'LK_CONFIRM_RECEIPT_ACKED');
        assert.equal(acked[5].headers['X-LK-Operation-Receipt'], originalReceiptId);
      }
      const claim = invoke(nodes, gate, { ...bind, payload: [pending] }, dormant)[0];
      assert.equal(claim._confirmReceipt.id, originalReceiptId);
      const acknowledged = { ...claim, payload: { acknowledged: true, upsertedCount: 1, upsertedId: originalReceiptId } };
      const parked = invoke(nodes, gate, acknowledged, settings);
      assert.equal(parked[1], null);
      assert.equal(parked[4]._confirmReceipt.id, originalReceiptId);
      const write = invoke(nodes, gate, acknowledged, dormant)[1];
      assert.deepEqual(write.payload[0]['metadata.levelRosterOwner'], { $exists: false });
      assert.equal(Object.hasOwn(write.payload[1].$set.metadata, 'levelRosterOwner'), false);

      if (nodes.has('lk_game_future_ecp60_insert')) {
        const exerciseId = 'synthetic-exercise';
        const dedupeKey = 'viva:' + exerciseId;
        const futureRow = {
          ...pending, _id: 'lk_game_v1:' + tenantKey.length + ':' + tenantKey + ':dedupe:' + dedupeKey.length + ':' + dedupeKey,
          dedupeKey, createdByFlow: true, settings: { levelRestriction: null }, organizer: { id: 'legacy-organizer' },
          booking: { exerciseId, vivaExerciseId: exerciseId, startTs: 1, endTs: 2 },
          metadata: { exerciseId, vivaExerciseId: exerciseId, levelRosterOwner: owner('CANONICAL') }, resultRosterSnapshot: {},
          futureVisibilityWrite: { version: 1, operationKind: 'paymentRef', operationId: originalRef,
            attemptId: 'synthetic-original-attempt', intentHash: 'a'.repeat(64) },
        };
        const guardedFuture = invoke(nodes, gate, { ...bind, payload: [futureRow] }, dormant);
        assert.equal(guardedFuture[0], null);
        assert.equal(guardedFuture[4]._confirmReceipt.id, originalReceiptId);
      }
    }
  }
});
