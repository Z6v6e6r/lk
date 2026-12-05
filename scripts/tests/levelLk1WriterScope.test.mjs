import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  composeLevelLk1WriterScope,
  scopedWriterFunctions,
  scopedWriterPrefix,
} from '../patch_level_lk1_writer_scope.mjs';

const gameId = 'pay_original';
const canonicalId = '6418f90b-0fa6-4c04-a3da-57707e2f0ae2';
const handoffId = 'original-handoff-1';
const reservationId = '05d8cc21-9ab9-4ec2-a966-cb52ef13dd29';
const env = {
  PADLHUB_LEGACY_ROSTER_BRIDGE_ENABLED: 'false',
  PADLHUB_LEGACY_ROSTER_CONTINUATION_ENABLED: 'true',
  PADLHUB_PLATFORM_INTERNAL_API_BASE_URL: 'http://127.0.0.1:39047/internal/api/v1',
  PADLHUB_PLATFORM_TENANT_KEY: 'local-padel',
  PADLHUB_LEGACY_ROSTER_TOKEN: 'synthetic-timeweb-roster-service-test',
  PADLHUB_LEGACY_ROSTER_WRITER_SCOPE: JSON.stringify({
    tenantKey: 'local-padel', handoffId, games: [{ legacyId: gameId, canonicalId }],
  }),
};

function run(role, file, msg, environment = env) {
  const stock = readFileSync(new URL('../nodered_games_nodes/' + file, import.meta.url), 'utf8');
  const func = new Function('msg', 'env', 'global', scopedWriterPrefix + scopedWriterFunctions[role](stock));
  return func(msg, { get: (name) => environment[name] }, { get: () => undefined });
}

const originalIds = {
  reservationId,
  operationType: 'TRANSACTION',
  operationId: 'original-transaction',
  bookingId: 'original-booking',
  clientId: 'original-client',
};
const request = {
  params: { gameId },
  headers: {
    authorization: 'Bearer fixture',
    'idempotency-key': 'original-idempotency-key',
    'x-phub-legacy-roster-handoff': 'untrusted-header',
  },
};

test('late canonical callback uses its original locator with admissions stopped', () => {
  const [msg] = run('paymentQuery', 'fn_legacy_payment_confirm_query.js', {
    req: request, payload: originalIds,
  });
  assert.equal(msg._legacyPaymentConfirm.operationId, originalIds.operationId);
  assert.equal(msg._legacyPaymentConfirm.reservationId, reservationId);
  assert.equal(msg._legacyPaymentConfirm.idempotencyKey, request.headers['idempotency-key']);
  msg._legacyPaymentConfirm.expectedExerciseId = 'original-exercise';
  msg._verifiedPaymentEvidence = {
    ...originalIds,
    exerciseId: 'original-exercise',
    clientPhoneE164: '+12025550123',
    verifiedAt: '2026-12-03T17:00:00Z',
  };
  const [forward] = run('paymentForward', 'fn_legacy_payment_confirm_to_canonical.js', msg);
  assert.equal(forward.payload.reservationId, reservationId);
  assert.equal(forward.payload.evidence.operationId, originalIds.operationId);
  assert.equal(forward.headers['Idempotency-Key'], request.headers['idempotency-key']);
  assert.equal(forward.headers['X-Phub-Legacy-Roster-Handoff'], handoffId);
  assert.equal(forward.followRedirects, false);
});

test('scoped admission cannot submit to PostgreSQL before the Mongo authority read', () => {
  const stopped = run('prepare', 'fn_legacy_roster_bridge_prepare.js', {
    req: request, payload: { command: 'JOIN_GAME' },
  });
  assert.equal(stopped[1].payload.code, 'LEGACY_GAME_WRITER_HOLD');
  const [, missingFence] = run('prepare', 'fn_legacy_roster_bridge_prepare.js', {
    req: request, payload: { command: 'JOIN_GAME' },
  }, { ...env, PADLHUB_LEGACY_ROSTER_ADMISSION_ENABLED: 'true' });
  assert.equal(missingFence.payload.code, 'LEGACY_GAME_WRITER_HOLD');
  const candidate = run('prepare', 'fn_legacy_roster_bridge_prepare.js', {
    req: request, payload: { command: 'JOIN_GAME' },
  }, { ...env, PADLHUB_LEGACY_ROSTER_FENCE_ENABLED: 'true', PADLHUB_LEGACY_ROSTER_ADMISSION_ENABLED: 'true' });
  assert.equal(candidate[0], null);
  assert.equal(candidate[1], null);
  assert.deepEqual(candidate[2].payload, {
    id: gameId, archived: { $ne: true },
    'metadata.levelRosterOwner.tenantKey': 'local-padel',
    'metadata.levelRosterOwner.canonicalId': canonicalId,
    'metadata.levelRosterOwner.handoffId': handoffId,
    'metadata.levelRosterOwner.phase': 'CANONICAL',
  });
});

test('scope mismatch or a disabled continuation stops before reaching the provider', () => {
  const [forward, wrongGame] = run('paymentQuery', 'fn_legacy_payment_confirm_query.js', {
    req: { ...request, params: { gameId: 'not-this-game' } }, payload: originalIds,
  });
  assert.equal(forward, null);
  assert.equal(wrongGame.payload.code, 'LEGACY_GAME_WRITER_HOLD');
  const [, stopped] = run('paymentQuery', 'fn_legacy_payment_confirm_query.js', {
    req: request, payload: originalIds,
  }, { ...env, PADLHUB_LEGACY_ROSTER_CONTINUATION_ENABLED: 'false' });
  assert.equal(stopped.statusCode, 503);
});

test('pinned graph requires the matching authority marker before forwarding', {
  skip: !process.env.LEVEL_LK1_WRITER_GRAPH,
}, () => {
  const preimage = readFileSync(process.env.LEVEL_LK1_WRITER_GRAPH);
  const { candidateBytes } = composeLevelLk1WriterScope(preimage);
  const graph = JSON.parse(candidateBytes);
  const verify = graph.find((node) => node.id === 'level_roster_authority_verify_v1');
  const runVerify = new Function('msg', 'env', verify.func);
  const base = {
    _levelAdmission: { headers: { 'Idempotency-Key': 'original-idempotency-key' }, payload: { command: 'JOIN_GAME' } },
    _legacyRosterBridge: { gameId, levelHandoff: handoffId },
  };
  const marker = { tenantKey: 'local-padel', handoffId, phase: 'CANONICAL', canonicalId };
  const observed = (levelRosterOwner) => ({ id: gameId, metadata: { levelRosterOwner } });
  for (const payload of [[], [observed({ ...marker, phase: 'DRAIN' })], [observed(marker), observed(marker)]]) {
    const [forward, hold] = runVerify({ ...base, payload }, { get: (name) => env[name] });
    assert.equal(forward, null);
    assert.equal(hold.payload.code, 'LEGACY_GAME_WRITER_HOLD');
  }
  const [forward] = runVerify({ ...base, payload: [observed(marker)] }, { get: (name) => env[name] });
  assert.equal(forward.payload.command, 'JOIN_GAME');
  assert.equal(forward.headers['Idempotency-Key'], 'original-idempotency-key');
});
