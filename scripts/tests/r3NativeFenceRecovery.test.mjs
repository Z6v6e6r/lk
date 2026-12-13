import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { composeNativeFenceRecovery, nativeFenceQuery, nativeFenceRelease } from '../patch_r3_native_fence_recovery.mjs';

const gameId = 'synthetic-game';
const actor = 'synthetic-actor';
const generation = 'generation-1';
const exercise = 'synthetic-exercise';
const operationId = `self-leave:${gameId}:${actor}:${generation}`;
const operationKey = `${gameId}:${operationId}`;
const startedAt = '2026-01-01T10:00:00.000Z';
const doneAt = '2026-01-01T10:01:00.000Z';

function fixture() {
  return {
    _id: gameId, id: gameId, membershipMutation: { kind: 'LEAVE', operationKey, targetId: actor, startedAt },
    terminal: { _id: operationKey, gameId, mode: 'SELF', state: 'DONE', tenantKey: 'iSkq6G', outcome: 'REMOVED',
      operationId, membershipVersion: generation, actorClientId: actor, targetClientId: actor, exerciseId: exercise,
      lkAppliedAt: doneAt, doneAt },
  };
}

test('native DONE recovery refuses mismatched or unfinished leave receipts and never touches roster data', () => {
  const row = fixture();
  const [filter, update, options] = nativeFenceRelease(row);
  assert.deepEqual(filter, { _id: gameId, id: gameId, 'membershipMutation.kind': 'LEAVE',
    'membershipMutation.operationKey': operationKey, 'membershipMutation.targetId': actor,
    'membershipMutation.startedAt': startedAt });
  assert.deepEqual(update, { $unset: { membershipMutation: '' } });
  assert.deepEqual(options, { writeConcern: { w: 'majority', j: true } });
  for (const change of [{ state: 'VIVA_CONFIRMED' }, { state: 'RETURN_PENDING' }, { tenantKey: undefined },
    { doneAt: 'unverified' }, { lkAppliedAt: undefined }, { exerciseId: undefined }, { mode: 'ORGANIZER_TARGET' },
    { actorClientId: 'other' }, { gameId: 'other' }, { membershipVersion: 'other' }, { outcome: 'UNKNOWN' }]) {
    assert.equal(nativeFenceRelease({ ...row, terminal: { ...row.terminal, ...change } }), null);
  }
  for (const change of [{ kind: 'TRANSFER' }, { startedAt: '2026-01-01T10:02:00.000Z' },
    { operationKey: 'newer' }, { targetId: 'different-player' }]) {
    assert.equal(nativeFenceRelease({ ...row, membershipMutation: { ...row.membershipMutation, ...change } }), null);
  }
});

const graphPath = process.env.R3_PRIVATE_PREIMAGE;
const mongoUrl = process.env.R3_TEST_MONGO;
if (process.env.R3_TEST_MONGO_REQUIRED === '1') assert.ok(mongoUrl, 'R3_TEST_MONGO is required');
test('exact Mongo sweep selects the DONE fence and leaves a concurrent successor fence intact',
  { skip: !mongoUrl }, async () => {
    const dependencyRoot = process.env.R3_TEST_DEPS;
    const { MongoClient } = createRequire(dependencyRoot ? join(dependencyRoot, 'package.json') : import.meta.url)('mongodb');
    const client = new MongoClient(mongoUrl, { serverSelectionTimeoutMS: 5000 });
    const db = client.db('ecp13_fence_' + randomUUID().replaceAll('-', ''));
    const games = db.collection('lk_games');
    const operations = db.collection('lk_game_leave_operations');
    const row = fixture();
    const { terminal, ...game } = row;
    try {
      if (graphPath) {
        const { result, added } = composeNativeFenceRecovery(readFileSync(graphPath));
        assert.equal(added.length, 5);
        assert.equal(JSON.parse(result).length, 5830);
      }
      await games.insertOne({ ...game, participants: [{ id: 'preserved-successor' }] });
      await operations.insertOne({ ...terminal, state: 'VIVA_CONFIRMED' });
      assert.deepEqual(await games.aggregate(...nativeFenceQuery()).toArray(), []);
      await operations.updateOne({ _id: terminal._id }, { $set: { state: 'DONE' } });
      const candidates = await games.aggregate(...nativeFenceQuery()).toArray();
      assert.equal(candidates.length, 1);
      const release = nativeFenceRelease(candidates[0]);
      assert.ok(release);
      await games.updateOne({ _id: gameId }, { $set: { 'membershipMutation.startedAt': doneAt } });
      assert.equal((await games.updateOne(...release)).matchedCount, 0);
      await games.updateOne({ _id: gameId }, { $set: { membershipMutation: game.membershipMutation } });
      assert.equal((await games.updateOne(...release)).matchedCount, 1);
      assert.equal((await games.updateOne(...release)).matchedCount, 0);
      assert.deepEqual((await games.findOne({ _id: gameId })).participants, [{ id: 'preserved-successor' }]);
    } finally {
      await db.dropDatabase();
      await client.close();
    }
  });
