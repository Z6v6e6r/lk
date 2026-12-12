import assert from 'node:assert/strict';
import test from 'node:test';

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
