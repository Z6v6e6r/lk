import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';

import {
  composeLevelLk1B3B4, verifyLevelLk1StructuralInverse,
} from '../compose_level_lk1_b3_b4_candidate.mjs';
import {
  ECP60_FUTURE_VISIBILITY_CONTRACT as futureContract, FUTURE_VISIBILITY_CONTRACT,
} from '../patch_live_game_future_visibility.mjs';
import { validateReviewedFlowContract } from '../nodered_reviewed_flow_deploy/runtime_contract.mjs';

const fixture = process.env.LEVEL_LK1_B3_B4_GRAPH;
const index = (flow) => new Map(JSON.parse(flow).map((node) => [node.id, node]));
const cutoff = '2026-12-03T19:50:00.000Z';
let retained;
function graphs() {
  if (!retained) {
    const liveBytes = readFileSync(fixture);
    const pack = composeLevelLk1B3B4(liveBytes, { notBefore: cutoff });
    retained = { liveBytes, ...pack, source: index(liveBytes), candidate: index(pack.candidateBytes), stop: index(pack.stopBytes) };
  }
  return retained;
}
const callbackAliases = ['/lk/games/payment/confirm', '/lk/games/confirm'];
const bridgePrepare = 'legacy_roster_bridge_prepare_20260816';
const bridgeVerify = 'level_roster_authority_verify_v1';
const gameId = 'synthetic-game';
const paymentRef = 'synthetic-original-payment';
const exercise = 'synthetic-exercise';
const tenantKey = 'local-padel';
const canonicalId = '11111111-1111-4111-8111-000000000001';
const handoffId = 'synthetic-handoff-1';
const scopedFlags = {
  LK_CONFIRM_RECEIPT_CONTROL_FILE: '/fixture',
  PADLHUB_PLATFORM_TENANT_KEY: tenantKey,
  PADLHUB_PLATFORM_INTERNAL_API_BASE_URL: 'http://127.0.0.1:19000/internal/api/v1',
  PADLHUB_LEGACY_ROSTER_TOKEN: 'synthetic-bridge-fixture-token-value',
  PADLHUB_LEGACY_ROSTER_FENCE_ENABLED: 'true',
  PADLHUB_LEGACY_ROSTER_ADMISSION_ENABLED: 'true',
  PADLHUB_LEGACY_ROSTER_CONTINUATION_ENABLED: 'true',
  PADLHUB_LEGACY_ROSTER_WRITER_SCOPE: JSON.stringify({ tenantKey, handoffId, games: [{ legacyId: gameId, canonicalId }] }),
};
const dormant = { LK_CONFIRM_RECEIPT_CONTROL_FILE: '/fixture', PADLHUB_PLATFORM_TENANT_KEY: tenantKey };
const marker = (phase) => ({ phase, canonicalId, tenantKey, handoffId });
function fixtureRunner(nodes, { mode = 'run', flags = scopedFlags } = {}) {
  const values = new Map();
  const env = { get: (name) => flags[name] };
  const globals = { get: (key) => values.get(key), set: (key, value) => values.set(key, value) };
  const fixtureFs = {
    constants: { O_RDONLY: 0, O_NOFOLLOW: 0, O_NONBLOCK: 0 },
    openSync: () => 1,
    fstatSync: () => ({ isFile: () => true, nlink: 1, uid: 0, mode: 0o600, size: mode.length + 1 }),
    readFileSync: () => mode + '\n',
    closeSync: () => {},
  };
  return (id, msg) => new Function('msg', 'env', 'global', 'node', 'crypto', 'fs', nodes.get(id).func)(
    structuredClone(msg), env, globals, {}, crypto, fixtureFs,
  );
}

function canReach(nodes, start, target) {
  const seen = new Set([start]);
  const todo = [start];
  while (todo.length) {
    const id = todo.pop();
    if (id === target) return true;
    const node = nodes.get(id);
    for (const next of (node?.wires ?? []).flat()) {
      if (!seen.has(next)) { seen.add(next); todo.push(next); }
    }
  }
  return false;
}

test('joint graph keeps ECP60 five outputs and removes broad ordinary upsert reachability', { skip: !fixture }, () => {
  const { source, candidate, stop, contract } = graphs();
  assert.equal(contract.sourceNodeCount, 5868);
  assert.equal(contract.candidateNodeCount, 5886);
  assert.equal(contract.httpInputCount, 349);
  assert.equal(contract.allowedChanges.length, 39);
  assert.deepEqual(contract.allowedChanges.find(({ id }) => id === 'e92e68bf3f08a70c').fields, ['func']);
  assert.equal(contract.allowedAdditions.length, 18);
  const oldCreateId = FUTURE_VISIBILITY_CONTRACT.createNodeId;
  assert.equal(source.get(oldCreateId).outputs, 5);
  for (const nodes of [candidate, stop]) {
    assert.deepEqual([...nodes.keys()].slice(0, source.size), [...source.keys()]);
    assert.deepEqual(nodes.get(oldCreateId), source.get(oldCreateId));
    assert.deepEqual(nodes.get(oldCreateId).wires[4], [futureContract.receiptGateId]);
    assert.deepEqual(nodes.get(futureContract.receiptGateId).wires, source.get(futureContract.receiptGateId).wires);
    for (const url of callbackAliases) {
      const route = [...source.values()].find((node) => node.type === 'http in' && node.url === url);
      assert.deepEqual(nodes.get(route.id), route);
      assert.deepEqual(route.wires, [[oldCreateId]]);
    }
    for (const id of Object.keys(futureContract.ordinaryRoutes)) {
      assert.equal(canReach(nodes, id, futureContract.nodes.insert), true);
      assert.equal(canReach(nodes, id, FUTURE_VISIBILITY_CONTRACT.mongoWriteNodeId), false);
    }
    assert.equal(nodes.get(futureContract.nodes.insert).operation, 'insertOne');
    for (const node of source.values()) {
      if (node.type === 'http in' && /subscription-bookings|trial-group-bookings|padel-day/i.test(node.url)) {
        assert.deepEqual(nodes.get(node.id), node);
      }
    }
  }
  assert.equal(candidate.get(futureContract.receiptGateId).func, stop.get(futureContract.receiptGateId).func);
});

test('inverse verifies exact STOP and source order, refuses either altered graph or preimage', { skip: !fixture }, () => {
  const pack = graphs();
  const { liveBytes, candidateBytes, stopBytes, contract, stopContract, inverse } = pack;
  assert.deepEqual(stopContract.allowedChanges.map(({ id }) => id), [bridgePrepare, bridgeVerify, futureContract.nodes.persist]);
  assert.equal(inverse.restoredForwardSha256, contract.candidateSha256);
  assert.equal(inverse.livePreimageSha256, contract.sourceSha256);
  assert.equal(inverse.restoredSourceNodeCount, contract.sourceNodeCount);
  assert.equal(inverse.restoredSourceOrder, true);
  assert.throws(() => composeLevelLk1B3B4(Buffer.concat([liveBytes, Buffer.from(' ')]), { notBefore: cutoff }), /SHA mismatch/);
  const changed = Buffer.concat([candidateBytes, Buffer.from(' ')]);
  assert.throws(() => verifyLevelLk1StructuralInverse({ ...pack, candidateBytes: changed }), /digest differs/);
  assert.throws(() => verifyLevelLk1StructuralInverse({ ...pack, stopBytes: candidateBytes }), /digest differs/);
  assert.throws(() => validateReviewedFlowContract({
    liveBytes, candidateBytes: stopBytes, contract,
  }), /digest differs/);
});

function document(id = gameId, phase = 'CANONICAL') {
  const dedupeKey = 'viva:' + exercise;
  return {
    id, tenantKey, dedupeKey, createdByFlow: true, settings: { levelRestriction: null }, revision: 1,
    organizer: { id: 'legacy-organizer' }, booking: { exerciseId: exercise, vivaExerciseId: exercise, startTs: 1, endTs: 2 },
    _id: 'lk_game_v1:' + tenantKey.length + ':' + tenantKey + ':dedupe:' + dedupeKey.length + ':' + dedupeKey,
    status: 'PAYMENT_PENDING', updatedAt: '2026-12-03T21:00:00.000Z', payment: { paymentRef },
    metadata: { paymentRef, exerciseId: exercise, vivaExerciseId: exercise, levelRosterOwner: marker(phase) },
    resultRosterSnapshot: {},
    futureVisibilityWrite: { version: 1, operationKind: 'paymentRef', operationId: paymentRef,
      attemptId: 'original-attempt', intentHash: 'a'.repeat(64) },
  };
}

test('forward rejects a scoped ordinary insert; STOP reads original work and suppresses queued autojoin', { skip: !fixture }, () => {
  const { candidate, stop } = graphs();
  const run = fixtureRunner(candidate);
  const stopped = fixtureRunner(stop);
  const persist = futureContract.nodes.persist;
  const scoped = { step: 'identity', document: document(), mode: 'create', active: true, canInsert: true };
  const original = { ...scoped, document: document('unmapped-legacy-game', 'LEGACY') };
  const blocked = run(persist, { _futureGameOrdinaryWrite: scoped, payload: [] });
  assert.equal(blocked[0], null);
  assert.equal(blocked[2].payload.code, 'LEGACY_GAME_WRITER_HOLD');
  assert.equal(run(persist, { _futureGameOrdinaryWrite: original, payload: [] })[0].payload[0]._id, original.document._id);
  const held = stopped(persist, { _futureGameOrdinaryWrite: original, payload: [] });
  assert.equal(held[0], null);
  assert.equal(held[2].payload.code, 'GAME_FUTURE_WRITE_READBACK_ONLY');
  const replay = stopped(persist, { _futureGameOrdinaryWrite: scoped, payload: [scoped.document] });
  assert.equal(replay[2].payload.id, scoped.document.id);
  assert.equal(replay[4], null);
  const postInsert = stopped(persist, { _futureGameOrdinaryWrite: { ...original, step: 'insert' },
    payload: { acknowledged: true, insertedId: original.document._id },
  });
  assert.equal(postInsert[1].payload[0]._id, original.document._id);
  const readback = stopped(persist, { ...postInsert[1], payload: [original.document] });
  assert.equal(readback[2].statusCode, 200);
  assert.equal(readback[4], null);
});

test('STOP closes B4 admission at ingress and queued authority check, keeping continuation', { skip: !fixture }, () => {
  const { candidate, stop } = graphs();
  const run = fixtureRunner(candidate);
  const stopped = fixtureRunner(stop);
  const inbound = (command) => ({
    req: { params: { gameId }, headers: { authorization: 'Bearer fixture', 'idempotency-key': 'synthetic-original-bridge-key' } },
    payload: { command },
  });
  const forward = run(bridgePrepare, inbound('JOIN_GAME'));
  assert.ok(forward[2], forward[1]?.payload?.code);
  const queued = forward[2];
  for (const command of ['JOIN_GAME', 'JOIN_WAITLIST', 'CONFIRM_LEGACY_PERSONAL_INVITATION']) {
    assert.equal(stopped(bridgePrepare, inbound(command))[1].payload.code, 'LEGACY_GAME_WRITER_HOLD');
  }
  assert.equal(stopped(bridgeVerify, queued)[1].payload.code, 'LEGACY_GAME_WRITER_HOLD');
  const read = stopped(bridgePrepare, inbound('READ_OWN_PROMOTION'))[0];
  assert.equal(read.payload.command, 'READ_OWN_PROMOTION');
  assert.equal(read.headers['Idempotency-Key'], 'synthetic-original-bridge-key');
  assert.equal(read.headers['X-Phub-Legacy-Roster-Handoff'], handoffId);
  const receiptQuery = 'legacy_payment_confirm_query_20260816';
  const payment = { ...inbound('CONFIRM_PAYMENT'), payload: {
    reservationId: '11111111-1111-4111-8111-000000000002', operationType: 'TRANSACTION',
    operationId: 'original-operation', bookingId: 'original-booking', clientId: 'original-actor',
  } };
  const [continuePayment] = stopped(receiptQuery, payment);
  assert.equal(continuePayment._legacyPaymentConfirm.operationId, 'original-operation');
  assert.equal(continuePayment._legacyPaymentConfirm.idempotencyKey, 'synthetic-original-bridge-key');
});

function callback(path) {
  return { req: { path, query: {} }, payload: {
    action: 'confirm', id: gameId, tenantKey, status: 'PAID', payment: { paymentRef, amount: 12, paid: true },
    booking: { studioId: 'synthetic-studio', roomId: 'synthetic-room', date: '2099-12-01',
      timeFrom: '18:00', timeTo: '19:30', vivaExerciseId: exercise },
    organizer: { id: 'untrusted-organizer' }, metadata: { levelRosterOwner: marker('LEGACY') },
  } };
}
const httpReceiptHeader = (message) => message.headers['X-LK-Operation-Receipt'];
const ack = { acknowledged: true, matchedCount: 1, modifiedCount: 1 };

test('combined candidate and STOP preserve original ECP60 ids and recover ACCEPTED with exact readback', { skip: !fixture }, () => {
  const { candidate, stop } = graphs();
  const gate = futureContract.receiptGateId;
  let originalId;
  for (const graph of [candidate, stop]) {
    for (const path of callbackAliases) {
      for (const mode of ['run', 'drain']) {
        const run = fixtureRunner(graph, { mode, flags: dormant });
        const incoming = run(FUTURE_VISIBILITY_CONTRACT.createNodeId, callback(path))[4];
        assert.equal(incoming._confirmReceiptPlan.operationKey, paymentRef);
        const binding = run(gate, incoming)[2];
        const blocked = run(gate, { ...binding, payload: [document()] });
        assert.equal(blocked[0], null);
        assert.equal(blocked[1], null);
        const lookup = blocked[4];
        const receipt = lookup._confirmReceipt;
        originalId ??= receipt.id;
        assert.equal(receipt.id, originalId);
        assert.equal(run(gate, { ...lookup, payload: null })[5].payload.code, 'LK_CONFIRM_DRAINING');
        const matched = { _id: receipt.id, intentHash: receipt.intentHash, targetHash: receipt.targetHash, operation: 'write' };
        const confirmed = run(gate, { ...lookup, payload: { ...matched, state: 'ACKED' } })[5];
        assert.equal(confirmed.payload.code, 'LK_CONFIRM_RECEIPT_ACKED');
        assert.equal(httpReceiptHeader(confirmed), originalId);
        const accepted = run(gate, { ...lookup, payload: { ...matched, state: 'ACCEPTED', auditEventId: 'original-audit' } })[2];
        assert.equal(accepted.payload[0]['audit.events.id'], 'original-audit');
        assert.equal(accepted.payload[0]._id, document()._id);
        assert.equal(run(gate, { ...accepted, payload: [] })[5].payload.code, 'LK_CONFIRM_RECEIPT_PENDING');
        const finish = run(gate, { ...accepted, payload: [{ _id: document()._id }] })[3];
        assert.equal(finish.payload[0]._id, originalId);
        const recovered = run(gate, { ...finish, payload: ack })[5];
        assert.equal(recovered.payload.code, 'LK_CONFIRM_RECEIPT_ACKED');
        assert.equal(httpReceiptHeader(recovered), originalId);
      }
    }
  }
});

test('existing unscoped ECP60 write stays with the original legacy owner in RUN', { skip: !fixture }, () => {
  const { candidate, stop } = graphs();
  const gate = futureContract.receiptGateId;
  const legacy = document('existing-unscoped-game', 'LEGACY');
  for (const graph of [candidate, stop]) {
    const run = fixtureRunner(graph);
    const original = callback(callbackAliases[0]);
    original.payload.id = legacy.id;
    const incoming = run(FUTURE_VISIBILITY_CONTRACT.createNodeId, original)[4];
    const binding = run(gate, incoming)[2];
    const claimed = run(gate, { ...binding, payload: [legacy] })[0];
    const receiptId = claimed._confirmReceipt.id;
    const write = run(gate, { ...claimed, payload: {
      acknowledged: true, upsertedCount: 1, upsertedId: receiptId,
    } })[1];
    assert.equal(write.payload[0]._id, legacy._id);
    assert.deepEqual(write.payload[0]['metadata.levelRosterOwner'], { $eq: legacy.metadata.levelRosterOwner });
    assert.equal(write.payload[2].upsert, false);
  }
});

test('stopped promotion is bound to the exact accepted queue and cannot write projection', { skip: !fixture }, () => {
  const { stop } = graphs();
  const stopped = fixtureRunner(stop, { flags: {
    ...scopedFlags, PADLHUB_LEGACY_ROSTER_ADMISSION_ENABLED: 'false',
  } });
  const responseId = 'legacy_roster_bridge_response_20260816';
  const buildId = 'legacy_roster_bridge_build_20260816';
  const userId = '11111111-1111-4111-8111-000000000002';
  const entryId = '11111111-1111-4111-8111-000000000003';
  const promotionId = '11111111-1111-4111-8111-000000000004';
  const request = { req: { params: { gameId }, headers: {
    authorization: 'Bearer fixture', 'idempotency-key': 'isolated-stop-recovery-key',
  } }, payload: { command: 'READ_OWN_PROMOTION' } };
  const brokenAuthorization = structuredClone(request);
  delete brokenAuthorization.req.headers.authorization;
  assert.equal(stopped(bridgePrepare, brokenAuthorization)[1].statusCode, 401);

  const stopWithStaleFlags = fixtureRunner(stop);
  const unsafelyUnscoped = fixtureRunner(stop, { flags: {
    ...scopedFlags, PADLHUB_LEGACY_ROSTER_WRITER_SCOPE: undefined, PADLHUB_LEGACY_ROSTER_BRIDGE_ENABLED: 'true',
  } });
  assert.equal(unsafelyUnscoped(bridgePrepare, request)[1].statusCode, 503);
  const [dispatched] = stopWithStaleFlags(bridgePrepare, request);
  assert.equal(dispatched._legacyRosterBridge.levelReadOnly, true);
  assert.equal(dispatched.followRedirects, false);
  assert.equal(dispatched.headers['X-Phub-Legacy-Roster-Handoff'], handoffId);
  const promotion = { recoveryOnly: true, canonicalUserId: userId, legacyGameId: gameId,
    canonicalGameId: canonicalId, commandId: promotionId, relation: 'PARTICIPANT',
    waitlistEntryId: entryId, aggregateRevision: 5 };
  const oldShape = { commandId: promotionId, projection: {
    legacyGameId: gameId, canonicalGameId: canonicalId, relation: 'PARTICIPANT',
  } };
  for (const payload of [oldShape, { ...promotion, canonicalGameId: userId }]) {
    const [dbRead, failed] = stopped(responseId, { ...dispatched, statusCode: 200, payload });
    assert.equal(dbRead, null);
    assert.equal(failed.statusCode, 503);
  }
  const [query] = stopped(responseId, { ...dispatched, statusCode: 200, payload: promotion });
  assert.equal(query.payload['metadata.levelRosterOwner.handoffId'], handoffId);
  const game = {
    id: gameId, revision: 3, status: 'PAID',
    metadata: {
      levelRosterOwner: marker('CANONICAL'),
      canonicalRosterProjection: { canonicalGameId: canonicalId, playerRevisions: { [userId]: 4 } },
    },
    waitlist: [{ waitlistEntryId: entryId, canonicalUserId: userId, userId,
      source: 'CANONICAL_ROSTER', status: 'WAITLIST' }],
    participants: [],
  };
  const [write, readback] = stopped(buildId, { ...query, payload: [game] });
  assert.equal(write, null);
  assert.equal(readback.statusCode, 200);
  assert.equal(readback.payload.recoveryOnly, true);
  assert.equal(readback.payload.projection.waitlistEntryId, entryId);
  assert.equal(readback.payload.projection.player, undefined);
  const wrongEntry = { ...game, waitlist: [{ ...game.waitlist[0], waitlistEntryId: promotionId }] };
  const [foreignWrite, absent] = stopped(buildId, { ...query, payload: [wrongEntry] });
  assert.equal(foreignWrite, null);
  assert.equal(absent.statusCode, 204);

  const unstoppedContext = { ...query._legacyRosterBridge, levelReadOnly: false };
  const [staleRead, heldResponse] = stopWithStaleFlags(responseId,
    { ...dispatched, _legacyRosterBridge: unstoppedContext, statusCode: 200, payload: oldShape });
  assert.equal(staleRead, null);
  assert.equal(heldResponse.statusCode, 503);
  const [staleWrite, , heldBuild] = stopWithStaleFlags(buildId,
    { ...query, _legacyRosterBridge: unstoppedContext, payload: [game] });
  assert.equal(staleWrite, null);
  assert.equal(heldBuild.statusCode, 503);
});
