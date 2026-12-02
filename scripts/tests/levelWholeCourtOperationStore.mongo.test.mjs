import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { gameCreateSlotId } from '../lib/gameCreateScheduleRead.mjs';
import { createIsolatedLevelPublicWholeCourtPayment, LEVEL_PUBLIC_WHOLE_COURT_PAY } from '../lib/levelPublicWholeCourtPreparation.mjs';
import {
  createLevelWholeCourtOperationStore, levelWholeCourtDraftKey,
  LEVEL_WHOLE_COURT_CLAIMS, LEVEL_WHOLE_COURT_DRAFTS, LEVEL_WHOLE_COURT_OPERATIONS,
} from '../lib/levelWholeCourtOperationStore.mjs';

const mongoUri = process.env.LEVEL_WHOLE_COURT_REPLICA_TEST_URI;
if (mongoUri && !/^mongodb:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(mongoUri)) {
  throw new Error('Whole-court test requires a disposable loopback Mongo replica');
}

test('whole-court route commits one overlap claim and keeps its original anchor through replay and a lost ACK', {
  skip: !mongoUri,
}, async (t) => {
  const { MongoClient } = await import('mongodb');
  const dbName = 'level_whole_court_test_' + randomUUID().replaceAll('-', '');
  const open = async () => {
    const client = new MongoClient(mongoUri, { directConnection: true, serverSelectionTimeoutMS: 5000 });
    try {
      const status = await client.db('admin').command({ hello: 1 });
      assert.equal(status.setName, 'levelcourt');
      assert.equal(status.isWritablePrimary, true);
      return client;
    } catch (error) {
      await client.close();
      throw error;
    }
  };
  let mongoClient = await open();
  let db = mongoClient.db(dbName);
  t.after(async () => {
    try {
      await db.dropDatabase();
    } finally {
      await mongoClient.close();
    }
  });

  const fakeNow = Date.parse('2099-12-01T10:00:00.000Z');
  const actor = (suffix, tenantKey = 'synthetic-tenant') => ({
    tenantId: tenantKey, tenantKey, actorId: 'fixture-actor-' + suffix, providerClientId: 'fixture-viva-' + suffix,
  });
  const a = actor('a');
  const b = actor('b');
  const c = actor('c');
  const altTenant = actor('other', 'different-tenant');
  const sessions = new Map([a, b, c, altTenant].map(identity => ['Bearer ' + randomUUID(), identity]));
  function draft(actor, suffix, startMinute, length = 60, roomId = 'synthetic-court') {
    const start = Date.parse('2099-12-01T12:00:00.000Z') + startMinute * 60_000;
    const end = start + length * 60_000;
    return {
      ...actor, draftId: 'draft-' + suffix, operationId: 'op-' + suffix, revision: 'r1',
      slotId: gameCreateSlotId(roomId, start, end), stationId: 'synthetic-station', roomId,
      startsAt: new Date(start).toISOString(), endsAt: new Date(end).toISOString(),
      levelRestriction: { schemaVersion: 1, minLevel: 3, maxLevel: 5.5 },
    };
  }
  const first = draft(a, 'a', 0);
  const overlapping = draft(b, 'b', 30);
  function binding(draft) {
    const { tenantId, tenantKey, actorId, providerClientId, draftId, operationId, revision } = draft;
    return { tenantId, tenantKey, actorId, providerClientId, draftId, operationId, draftRevision: revision };
  }
  function quote(draft) {
    const { slotId, stationId, roomId, startsAt, endsAt } = draft;
    return { ...binding(draft), slotId, stationId, roomId, startsAt, endsAt,
      quoteId: 'quote-' + draft.draftId, currency: 'RUB', amountMinor: 400000, expiresAt: fakeNow + 30_000 };
  }
  function admission(draft) {
    return { ...binding(draft), levelRestriction: draft.levelRestriction, decision: 'ALLOW', mode: 'ENFORCE',
      policyRevision: 7, expiresAt: fakeNow + 10_000, anchor: { schemaVersion: 1, source: 'CUP_CANONICAL',
        scale: 'padel-rating-grade-v1', organizerClientId: draft.providerClientId,
        ratingNumeric: 4.25, capturedAt: new Date(fakeNow).toISOString() } };
  }
  function seed(draft) {
    return db.collection(LEVEL_WHOLE_COURT_DRAFTS).insertOne({ _id: levelWholeCourtDraftKey(draft, draft.draftId), ...draft });
  }

  let store = createLevelWholeCourtOperationStore({ mongoClient, db, now: () => fakeNow });
  let quoteReads = 0;
  let admissionReads = 0;
  const reader = () => ({
    now: () => fakeNow,
    authenticate: async bearer => sessions.get(bearer),
    readDraft: store.readDraft,
    async readQuote(_actor, draft) {
      quoteReads += 1;
      return quote(draft);
    },
    async readAdmission(_actor, draft) {
      admissionReads += 1;
      return admission(draft);
    },
  });
  const call = (handler, actor, draft, override = {}) => handler(new Request('http://127.0.0.1' + LEVEL_PUBLIC_WHOLE_COURT_PAY, {
    method: 'POST',
    headers: { authorization: [...sessions].find(([, value]) => value === actor)[0] },
    body: JSON.stringify({ draftId: draft.draftId, operationId: draft.operationId, acceptedAmountMinor: 400000, ...override }),
  }));
  const counts = async () => ({
    operations: await db.collection(LEVEL_WHOLE_COURT_OPERATIONS).countDocuments(),
    claims: await db.collection(LEVEL_WHOLE_COURT_CLAIMS).countDocuments(),
    draftClaims: await db.collection(LEVEL_WHOLE_COURT_DRAFTS).countDocuments({ paymentOperationId: { $exists: true } }),
  });

  await seed(first);
  await seed(overlapping);
  assert.deepEqual(await store.readDraft(a, first.draftId), first);
  assert.equal(await store.readDraft(b, first.draftId), null);
  const changedDraft = { ...first, revision: 'r0' };
  const alteredRule = { ...first, levelRestriction: null };
  const invalidRule = { ...draft(a, 'invalid-rule', 0), levelRestriction: { schemaVersion: 1, minLevel: 8, maxLevel: 2 } };
  await seed(invalidRule);
  const invalidActor = { ...a, providerClientId: 'different-viva-actor' };
  const invalidActorDraft = { ...first, ...invalidActor };
  for (const [identity, snapshot, decision] of [
    [a, changedDraft, admission(changedDraft)],
    [a, alteredRule, admission(alteredRule)],
    [a, invalidRule, admission(invalidRule)],
    [a, first, { ...admission(first), expiresAt: fakeNow }],
    [a, first, { ...admission(first), anchor: admission(overlapping).anchor }],
    [invalidActor, invalidActorDraft, admission(invalidActorDraft)],
  ]) {
    assert.equal(await store.enqueue({ actor: identity, draft: snapshot, quote: quote(snapshot), admission: decision }), null);
  }
  assert.deepEqual(await counts(), { operations: 0, claims: 0, draftClaims: 0 });

  let handle = createIsolatedLevelPublicWholeCourtPayment(reader(), store);
  assert.equal((await call(handle, b, first)).status, 404);
  const contested = await Promise.all([[a, first], [b, overlapping]].map(([identity, draft]) => call(handle, identity, draft)));
  assert.deepEqual(contested.map(result => result.status).sort(), [202, 409]);
  const winner = contested[0].status === 202 ? first : overlapping;
  const [loserActor, loser] = winner === first ? [b, overlapping] : [a, first];
  assert.deepEqual(await counts(), { operations: 1, claims: 2, draftClaims: 1 });
  const winnerKey = levelWholeCourtDraftKey(winner, winner.draftId);
  const persistedWinner = () => db.collection(LEVEL_WHOLE_COURT_OPERATIONS).findOne({ _id: winnerKey });
  assert.deepEqual((await persistedWinner()).admission.anchor, admission(winner).anchor);

  for (const state of ['UNKNOWN', 'PENDING', 'PAID']) {
    await db.collection(LEVEL_WHOLE_COURT_OPERATIONS).updateOne({ _id: winnerKey }, { $set: { state } });
    assert.equal((await call(handle, loserActor, loser)).status, 409);
  }
  assert.deepEqual(await counts(), { operations: 1, claims: 2, draftClaims: 1 });

  const adjacent = draft(c, 'adjacent', winner === first ? 60 : 90);
  const reusedOperation = { ...draft(c, 'reused', 180), operationId: winner.operationId };
  const distinctTenant = draft(altTenant, 'other-tenant', 0);
  await seed(adjacent);
  await seed(reusedOperation);
  await seed(distinctTenant);
  assert.equal((await call(handle, c, adjacent)).status, 202);
  assert.equal((await call(handle, c, reusedOperation)).status, 409);
  assert.equal((await call(handle, altTenant, distinctTenant)).status, 202);
  assert.deepEqual(await counts(), { operations: 3, claims: 5, draftClaims: 3 });

  const lostAck = draft(c, 'lost-ack', 0, 60, 'different-court');
  await seed(lostAck);
  handle = createIsolatedLevelPublicWholeCourtPayment(reader(), {
    read: store.read,
    async enqueue(input, signal) {
      assert.equal((await store.enqueue(input, signal)).state, 'QUEUED');
      throw new Error('synthetic acknowledgement lost after commit');
    },
  });
  const unknown = await call(handle, c, lostAck);
  assert.equal(unknown.status, 202);
  assert.equal((await unknown.json()).state, 'UNKNOWN');
  const priorReads = [quoteReads, admissionReads];
  await mongoClient.close();
  mongoClient = await open();
  db = mongoClient.db(dbName);
  store = createLevelWholeCourtOperationStore({ mongoClient, db, now: () => fakeNow });
  await db.collection(LEVEL_WHOLE_COURT_DRAFTS).deleteOne({ _id: levelWholeCourtDraftKey(c, lostAck.draftId) });
  handle = createIsolatedLevelPublicWholeCourtPayment(reader(), store);
  const replay = await call(handle, c, lostAck);
  assert.equal(replay.status, 202);
  assert.deepEqual(await replay.json(), { state: 'QUEUED', draftId: lostAck.draftId, operationId: lostAck.operationId,
    amountMinor: 400000, currency: 'RUB' });
  assert.equal((await call(handle, c, lostAck, { acceptedAmountMinor: 400001 })).status, 409);
  assert.deepEqual([quoteReads, admissionReads], priorReads);
  assert.deepEqual(await counts(), { operations: 4, claims: 7, draftClaims: 3 });
  assert.deepEqual((await persistedWinner()).admission.anchor, admission(winner).anchor);
});
