import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { composeLevelGameStopReview } from '../compose_level_game_stop_review.mjs';
import { createStoppedGameJoinReader } from '../lib/levelStoppedGameJoinRead.mjs';

const uid = (n) => '11111111-1111-4111-8111-' + String(n).padStart(12, '0');
const gameId = 'synthetic-game';
const operationId = 'original-join-lookup';
const tenantKey = 'fixture-tenant';
const issuer = 'https://identity.example.invalid/fixture';
const authorization = 'Bearer verified-fixture';
const refTime = '2026-12-05T07:00:00.000Z';
const stoppedAt = '2026-12-05T06:59:50.000Z';
const request = { method: 'GET', authorization, gameId, operationId };
const scope = {
  tenantKey, gameId, canonicalGameId: uid(1), mode: 'STOP', owner: 'LK1', epoch: 'fixture-epoch',
  stoppedAt, expiresAt: '2026-12-05T07:05:00.000Z',
};
const journalRow = {
  tenantKey, gameId, canonicalGameId: scope.canonicalGameId, actorClientId: uid(2), operationId,
  kind: 'WAITLIST_SPLIT', owner: scope.owner, epoch: scope.epoch, readConcern: 'majority',
  admittedAt: '2026-12-05T06:59:40.000Z', snapshotAt: '2026-12-05T06:59:45.000Z',
  reservationId: uid(3), waitlistEntryId: uid(4), eligibilityDecisionId: uid(5),
  ownerOperationId: 'original-accepted-owner-key',
};
const reservationReceipt = {
  reservationId: uid(3), waitlistEntryId: uid(4), eligibilityDecisionId: uid(5),
  ownerOperationId: journalRow.ownerOperationId, recoveryOnly: true, state: 'ACTIVE',
};

function setup({ original = journalRow, receipt = reservationReceipt, stopped = scope,
  actor = { clientId: uid(2), tenantKey, issuer }, now = () => Date.parse(refTime) } = {}) {
  const calls = [];
  const reader = createStoppedGameJoinReader({
    issuer, now,
    verifyActor: async (value) => {
      calls.push(['verify', value]);
      return value === authorization ? actor : null;
    },
    readStoppedScope: async (key) => {
      calls.push(['scope', key]);
      return typeof stopped === 'function' ? stopped() : stopped;
    },
    readOriginal: async (key) => {
      calls.push(['original', key]);
      return original;
    },
    readSplitWaitlistPayment: async (query) => {
      calls.push(['waitlist', query]);
      return receipt;
    },
  });
  return { reader, calls };
}

test('reads the accepted WAITLIST reservation with the server-owned locator and verified actor', async () => {
  const { reader, calls } = setup();
  const result = await reader({ ...request, tenantKey: 'foreign', actorClientId: uid(8),
    ownerOperationId: 'untrusted-owner-key', reservationId: uid(7) });
  assert.deepEqual(result, { statusCode: 200, body: {
    state: 'ORIGINAL_FOUND', operationId, reservationState: 'ACTIVE',
  } });
  assert.deepEqual(calls, [
    ['verify', authorization],
    ['scope', { tenantKey, gameId }],
    ['original', { tenantKey, gameId, actorClientId: uid(2), operationId }],
    ['waitlist', { tenantKey, gameId, authorization,
      body: { command: 'READ_SPLIT_WAITLIST_PAYMENT', ownerOperationId: journalRow.ownerOperationId } }],
    ['scope', { tenantKey, gameId }],
  ]);
});

test('rejects new JOIN and unverified callers without touching the original journal', async () => {
  const { reader, calls } = setup();
  assert.equal((await reader({ ...request, method: 'POST' })).statusCode, 405);
  assert.deepEqual(calls, []);
  assert.equal((await reader({ ...request, authorization: 'Bearer foreign-fixture' })).statusCode, 401);
  assert.deepEqual(calls, [['verify', 'Bearer foreign-fixture']]);
  const unconfigured = createStoppedGameJoinReader({ verifyActor: async () => ({ clientId: uid(2), tenantKey }) });
  assert.equal((await unconfigured(request)).statusCode, 503);
});

test('requires a pre-STOP majority original and the same exact owner epoch and queue decision', async () => {
  for (const original of [null, { ...journalRow, epoch: 'old-epoch' },
    { ...journalRow, actorClientId: uid(9) }, { ...journalRow, gameId: 'other-game' },
    { ...journalRow, snapshotAt: refTime }, { ...journalRow, readConcern: 'local' }]) {
    const { reader, calls } = setup({ original });
    assert.equal((await reader(request)).statusCode, 404);
    assert.ok(!calls.some(([kind]) => kind === 'waitlist'));
  }
  for (const receipt of [{ ...reservationReceipt, waitlistEntryId: uid(9) },
    { ...reservationReceipt, eligibilityDecisionId: uid(9) },
    { ...reservationReceipt, ownerOperationId: 'different-original' },
    { ...reservationReceipt, recoveryOnly: false }]) {
    const { reader } = setup({ receipt });
    assert.deepEqual(await reader(request), { statusCode: 404, body: { state: 'ORIGINAL_UNKNOWN' } });
  }
  const clockValues = [Date.parse(refTime), Date.parse(scope.expiresAt)];
  assert.equal((await setup({ now: () => clockValues.shift() }).reader(request)).statusCode, 503);
  const scopeValues = [scope, { ...scope, epoch: 'successor-epoch' }];
  const moved = setup({ stopped: () => scopeValues.shift() });
  assert.equal((await moved.reader(request)).statusCode, 503);
});

test('reads generic original JOIN state without entering the WAITLIST reader', async () => {
  const { reader, calls } = setup({ original: { ...journalRow, kind: 'SPLIT_JOIN', state: 'PENDING' } });
  assert.deepEqual(await reader(request), { statusCode: 200, body: {
    state: 'ORIGINAL_FOUND', operationId, originalState: 'PENDING',
  } });
  assert.ok(!calls.some(([kind]) => kind === 'waitlist'));
});

const paths = [process.env.LEVEL_STOP_STOCK, process.env.LEVEL_STOP_FORWARD, process.env.LEVEL_STOP_PARTIAL];

test('exact STOP holds initial, queued and routed JOIN and keeps an original-only GET', { skip: paths.some((path) => !path) }, async () => {
  const [stockBytes, forwardBytes, partialBytes] = paths.map((path) => readFileSync(path));
  const { stoppedBytes, evidence } = composeLevelGameStopReview({ stockBytes, forwardBytes, partialBytes });
  const forward = new Map(JSON.parse(forwardBytes).map((node) => [node.id, node]));
  const stopped = new Map(JSON.parse(stoppedBytes).map((node) => [node.id, node]));
  assert.equal(evidence.inverseSha256, evidence.forwardSha256);
  assert.equal(stopped.size, forward.size + 3);
  assert.deepEqual(stopped.get('ecp60_confirm_receipt_game_gate'), forward.get('ecp60_confirm_receipt_game_gate'));
  const fixtures = new Map();
  const globals = { get: (name) => fixtures.get(name) };
  const env = { get: () => undefined };
  const run = (id, msg) => new Function('msg', 'global', 'env', 'node', stopped.get(id).func)(msg, globals, env, {});
  const payload = { operationId, gameId };
  const inbound = { req: { method: 'POST', params: { gameId } }, payload };
  const joinIngress = run('a17820b033171104', structuredClone(inbound));
  assert.equal(joinIngress[0], null);
  assert.equal(joinIngress[1].statusCode, 503);
  const createIngress = run('f3f9a60354d394da', structuredClone(inbound));
  assert.equal(createIngress[0], null);
  assert.equal(createIngress[1].statusCode, 503);
  const queued = run('e92e68bf3f08a70c', structuredClone(inbound));
  assert.equal(queued[0], null);
  assert.equal(queued[1].statusCode, 503);
  const late = { ...inbound, _splitCtx: { action: 'join', step: 'create_booking', operationId } };
  const routed = run('8f7bd5b482fe9763', structuredClone(late));
  assert.equal(routed[0], null);
  assert.equal(routed[1].statusCode, 503);
  const hub = run('lk_subscription_booking_router_20260804',
    { ...structuredClone(late), headers: { 'x-private-fixture': 'must-not-cross' } });
  assert.deepEqual(hub.slice(0, 4), [null, null, null, null]);
  assert.equal(hub[4].statusCode, 503);
  assert.deepEqual(Object.keys(hub[4].headers).sort(), ['Cache-Control', 'Content-Type']);
  const [continueSplit, finalReply] = run('lk_subscription_booking_finalize_20260804', {
    ...hub[4], _subscriptionBooking: { caller: 'split', precreatedEntitlementReserved: true },
  });
  assert.equal(continueSplit, null);
  assert.equal(finalReply.statusCode, 503);
  assert.equal(finalReply.payload.code, 'SPLIT_JOIN_ORIGINAL_READBACK_REQUIRED');
  const direct = { req: { method: 'POST', headers: { authorization, 'idempotency-key': operationId } },
    payload: { clientSubscriptionId: uid(5), exerciseId: uid(6), operationId, lk2LegacyJoin: true } };
  const [directDispatch, directHeld] = run('lk_subscription_booking_prepare_20260804', structuredClone(direct));
  assert.equal(directDispatch, null);
  assert.equal(directHeld.statusCode, 503);
  const queuedDirect = run('lk_subscription_booking_router_20260804', {
    ...direct, _subscriptionBooking: { caller: 'http', managedAction: 'JOIN_GAME', step: 'profile' },
  });
  assert.deepEqual(queuedDirect.slice(0, 4), [null, null, null, null]);
  assert.equal(queuedDirect[4].statusCode, 503);
  const hubSource = stopped.get('lk_subscription_booking_router_20260804').func;
  const contextLine = 'const ctx = isObj(msg._subscriptionBooking) ? msg._subscriptionBooking : null;';
  assert.equal(hubSource.split(contextLine).length, 2);
  // Start at the output boundary after the fixture's trusted exercise classification.
  const testOutput = new Function('msg', 'global', 'env', 'node', hubSource.replace(contextLine,
    contextLine + '\nreturn emit(OUTPUT_MONGO_INSERT);'));
  const invokeEffect = (category) => testOutput({
    _subscriptionBooking: { caller: 'http', action: 'book', category },
    payload: { fixture: 'claim' },
  }, globals, env, {});
  const classifiedGame = invokeEffect('open_game');
  assert.equal(classifiedGame[2], null);
  assert.equal(classifiedGame[4].statusCode, 503);
  assert.deepEqual(invokeEffect('group_training')[2].payload, { fixture: 'claim' });

  const group = structuredClone(direct);
  delete group.payload.lk2LegacyJoin;
  const [groupDispatch] = run('lk_subscription_booking_prepare_20260804', group);
  assert.equal(groupDispatch._subscriptionBooking.step, 'profile');
  assert.equal(groupDispatch.method, 'GET');

  const readNode = stopped.get('level_game_stop_join_result_read_v1');
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const read = new AsyncFunction('msg', 'global', readNode.func);
  const get = { req: { method: 'GET', headers: { authorization }, params: { gameId }, query: { operationId } } };
  assert.deepEqual((await read(structuredClone(get), globals)).payload, { state: 'RECOVERY_UNAVAILABLE' });
  fixtures.set('levelStoppedGameJoinReadV1', setup().reader);
  const result = await read(structuredClone(get), globals);
  assert.deepEqual(result.payload, { state: 'ORIGINAL_FOUND', operationId, reservationState: 'ACTIVE' });
  assert.deepEqual(readNode.wires, [['level_game_stop_join_result_out_v1']]);
});
