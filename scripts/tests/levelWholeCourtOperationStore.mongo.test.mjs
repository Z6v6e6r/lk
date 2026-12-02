import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { gameCreateSlotId } from '../lib/gameCreateScheduleRead.mjs';
import { createIsolatedLevelPublicWholeCourtPayment, LEVEL_PUBLIC_WHOLE_COURT_DRAFT, LEVEL_PUBLIC_WHOLE_COURT_PAY,
  LEVEL_PUBLIC_WHOLE_COURT_PREPARE } from '../lib/levelPublicWholeCourtPreparation.mjs';
import { createIsolatedLevelPublicWholeCourtOwnerRoutes } from '../lib/levelPublicWholeCourtOwners.mjs';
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

test('local HTTP issues one authoritative draft per command and pays only its current binding', {
  skip: !mongoUri,
}, async t => {
  const { MongoClient } = await import('mongodb');
  const mongoClient = new MongoClient(mongoUri, { directConnection: true, serverSelectionTimeoutMS: 5000 });
  const db = mongoClient.db('level_whole_court_draft_test_' + randomUUID().replaceAll('-', ''));
  let replicaVerified = false;
  t.after(async () => {
    try {
      if (replicaVerified) await db.dropDatabase();
    } finally {
      await mongoClient.close();
    }
  });
  const hello = await mongoClient.db('admin').command({ hello: 1 });
  assert.equal(hello.setName, 'levelcourt');
  assert.equal(hello.isWritablePrimary, true);
  replicaVerified = true;

  const day = '2026-12-06';
  let clock = Date.parse(day + 'T05:00:00+03:00');
  const now = () => clock;
  const stationId = '3656cbaa-6426-490f-a44f-915404cbdd2b';
  const roomId = randomUUID();
  const slot = hour => {
    const start = Date.parse(day + 'T0' + hour + ':00:00+03:00');
    return gameCreateSlotId(roomId, start, start + 3_600_000);
  };
  const tenantId = randomUUID();
  const actor = { tenantId, tenantKey: 'iSkq6G', actorId: randomUUID(), providerClientId: randomUUID() };
  const other = { ...actor, actorId: randomUUID(), providerClientId: randomUUID() };
  const bearer = 'Bearer ' + randomUUID();
  const otherBearer = 'Bearer ' + randomUUID();
  const cupToken = randomUUID();
  const reads = [];
  let conflictingProfile = false;
  let majorPrice = 4000;
  let loseDraftAck = false;
  const responseAt = (body, url) => Object.defineProperty(Response.json(body), 'url', { value: url });
  const owners = {
    now,
    cupOrigin: 'http://127.0.0.1:21003',
    cupToken,
    async lookupActor(tenantKey, clientId) {
      assert.equal(tenantKey, actor.tenantKey);
      return [actor, other].find(entry => entry.providerClientId === clientId);
    },
    async vivaFetch(raw, options) {
      const url = new URL(raw);
      const authorization = new Headers(options.headers).get('authorization');
      assert.equal(url.origin, 'https://api.vivacrm.ru');
      assert.equal(options.redirect, 'error');
      assert.ok([bearer, otherBearer].includes(authorization));
      if (url.pathname === '/end-user/api/v1/iSkq6G/profile') {
        assert.equal(options.method, 'GET');
        reads.push('profile');
        const id = (authorization === bearer ? actor : other).providerClientId;
        return responseAt({ id, ...(conflictingProfile ? { clientId: other.providerClientId } : {}) }, raw);
      }
      if (url.pathname.endsWith('/timeslots')) {
        reads.push('slots');
        assert.equal(options.method, 'POST');
        assert.equal(JSON.parse(options.body).roomFormat, 'FULL_ROOM');
        assert.equal(JSON.parse(options.body).date, day);
        return Response.json([
          { roomId, roomName: 'Корт', date: day, timeFrom: '07:00', timeTo: '08:00' },
          { roomId, roomName: 'Корт', date: day, timeFrom: '08:00', timeTo: '09:00' },
        ]);
      }
      assert.equal(options.method, 'GET');
      assert.ok(url.pathname.endsWith('/price'));
      assert.equal(url.searchParams.get('roomId'), roomId);
      assert.equal(url.searchParams.get('studioId'), stationId);
      reads.push('price');
      return Response.json({ [url.searchParams.get('subServiceIds')]: {
        calculation: { fixture: { basePrice: { valueFrom: majorPrice }, impacts: [] } },
      } });
    },
    async cupFetch(raw, options) {
      assert.equal(raw, 'http://127.0.0.1:21003/api/internal/game-eligibility/evaluate');
      assert.equal(options.headers['x-cup-game-eligibility-token'], cupToken);
      const input = JSON.parse(options.body);
      const { requestId, activityId, tenantId, action, clientId } = input;
      assert.equal(clientId, actor.providerClientId);
      assert.equal(input.gameContext.organizerClientId, clientId);
      assert.equal(input.gameContext.anchor, null);
      reads.push('admission');
      const evaluatedAt = new Date(clock).toISOString();
      return responseAt({ schemaVersion: 1, requestId, activityId, tenantId, action, clientId, evaluatedAt,
        decision: 'ALLOW', code: 'ELIGIBLE', retryable: false, policyContract: input.policyContract,
        policySource: 'SETTINGS', mode: 'ENFORCE', policyRevision: 7, gameContextRevision: input.gameContext.revision,
        individualRuleState: 'RESOLVED', enforced: true, shadow: false,
        anchor: { organizerClientId: clientId, ratingNumeric: 4, scale: 'padel-rating-grade-v1',
          capturedAt: evaluatedAt, source: 'CUP_CANONICAL' },
        player: { level: 4, grade: 'B' }, individualRange: { minLevel: 3, maxLevel: 5.5 },
        networkRange: { minLevel: 3.5, maxLevel: 4.5 }, corridorApplied: true,
        rule: { minLevel: 3.5, maxLevel: 4.5 } }, raw);
    },
  };
  const store = createLevelWholeCourtOperationStore({ mongoClient, db, now });
  const makeRoutes = () => createIsolatedLevelPublicWholeCourtOwnerRoutes(owners, {
    ...store,
    async issueDraft(...args) {
      const result = await store.issueDraft(...args);
      if (loseDraftAck) {
        loseDraftAck = false;
        throw new Error('fixture lost the draft acknowledgement after commit');
      }
      return result;
    },
  });
  let handle = makeRoutes();
  const server = createServer(async (req, res) => {
    const parts = [];
    for await (const part of req) parts.push(part);
    const response = await handle(new Request('http://127.0.0.1' + req.url, {
      method: req.method, headers: req.headers, ...(req.method === 'POST' ? { body: Buffer.concat(parts) } : {}),
    }));
    res.writeHead(response.status, Object.fromEntries(response.headers)).end(await response.text());
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));

  const call = (path, body, authorization = bearer) => fetch('http://127.0.0.1:' + server.address().port + path, {
    method: 'POST', headers: { authorization }, body: JSON.stringify(body),
  });
  const command = { nonce: randomUUID(), stationId, day, durationMinutes: 60, slotId: slot(7),
    levelRestriction: { schemaVersion: 1, minLevel: 3, maxLevel: 5.5 } };
  const drafts = db.collection(LEVEL_WHOLE_COURT_DRAFTS);
  const claims = db.collection(LEVEL_WHOLE_COURT_CLAIMS);
  const ops = db.collection(LEVEL_WHOLE_COURT_OPERATIONS);
  assert.equal((await handle(new Request('http://different.example' + LEVEL_PUBLIC_WHOLE_COURT_DRAFT))).status, 404);
  assert.equal((await call(LEVEL_PUBLIC_WHOLE_COURT_DRAFT, { ...command, roomId })).status, 400);
  assert.equal((await call(LEVEL_PUBLIC_WHOLE_COURT_DRAFT, { ...command, actorId: actor.actorId })).status, 400);
  assert.equal((await call(LEVEL_PUBLIC_WHOLE_COURT_DRAFT, { ...command, slotId: '0'.repeat(64) })).status, 409);
  conflictingProfile = true;
  assert.equal((await call(LEVEL_PUBLIC_WHOLE_COURT_DRAFT, command)).status, 401);
  conflictingProfile = false;
  assert.equal(await drafts.countDocuments(), 0);
  assert.equal(await claims.countDocuments(), 0);

  const raced = await Promise.all([call(LEVEL_PUBLIC_WHOLE_COURT_DRAFT, command), call(LEVEL_PUBLIC_WHOLE_COURT_DRAFT, command)]);
  assert.deepEqual(raced.map(response => response.status), [200, 200]);
  const [issued, duplicate] = await Promise.all(raced.map(response => response.json()));
  assert.deepEqual(duplicate, issued);
  assert.equal(issued.state, 'DRAFT_ISSUED');
  assert.equal(issued.roomId, roomId);
  assert.equal(issued.amountMinor, 400000);
  assert.equal(issued.startsAt, '2026-12-06T04:00:00.000Z');
  assert.equal(issued.expiresAt, clock + 600_000);
  assert.ok([issued.draftId, issued.operationId, issued.draftRevision].every(value => value !== command.nonce));
  assert.equal(await drafts.countDocuments(), 1);
  assert.equal(await claims.countDocuments(), 1);
  reads.length = 0;
  assert.equal((await call(LEVEL_PUBLIC_WHOLE_COURT_DRAFT, { ...command, slotId: slot(8) })).status, 409);
  assert.equal((await call(LEVEL_PUBLIC_WHOLE_COURT_DRAFT, { ...command, levelRestriction: null })).status, 409);
  assert.deepEqual(reads, ['profile', 'profile']);

  const binding = { draftId: issued.draftId, operationId: issued.operationId, draftRevision: issued.draftRevision,
    acceptedAmountMinor: issued.amountMinor };
  reads.length = 0;
  assert.equal((await call(LEVEL_PUBLIC_WHOLE_COURT_PREPARE, binding, otherBearer)).status, 404);
  assert.equal((await call(LEVEL_PUBLIC_WHOLE_COURT_PAY, { ...binding, draftRevision: randomUUID() })).status, 409);
  assert.equal((await call(LEVEL_PUBLIC_WHOLE_COURT_PAY, { ...binding, operationId: randomUUID() })).status, 409);
  assert.deepEqual(reads, ['profile', 'profile', 'profile']);
  assert.equal(await ops.countDocuments(), 0);

  const draftKey = levelWholeCourtDraftKey(actor, issued.draftId);
  await drafts.updateOne({ _id: draftKey }, { $set: { levelRestriction: null } });
  assert.equal((await call(LEVEL_PUBLIC_WHOLE_COURT_PREPARE, binding)).status, 404);
  assert.equal((await call(LEVEL_PUBLIC_WHOLE_COURT_DRAFT, command)).status, 409);
  await drafts.updateOne({ _id: draftKey }, { $set: { levelRestriction: command.levelRestriction } });

  majorPrice = 4100;
  reads.length = 0;
  assert.equal((await call(LEVEL_PUBLIC_WHOLE_COURT_PREPARE, binding)).status, 409);
  assert.deepEqual(reads, ['profile', 'slots', 'price']);
  assert.equal(await ops.countDocuments(), 0);
  majorPrice = 4000;
  const prepared = await call(LEVEL_PUBLIC_WHOLE_COURT_PREPARE, binding);
  assert.equal(prepared.status, 200);
  assert.equal((await prepared.json()).state, 'PREPARED_FOR_PAYMENT_ADMISSION');
  assert.equal(await ops.countDocuments(), 0);

  const queued = await call(LEVEL_PUBLIC_WHOLE_COURT_PAY, binding);
  assert.equal(queued.status, 202);
  assert.equal((await queued.json()).state, 'QUEUED');
  const operation = await ops.findOne({ _id: draftKey });
  assert.equal(operation.operationId, issued.operationId);
  assert.equal(operation.revision, issued.draftRevision);
  assert.equal(operation.admission.anchor.organizerClientId, actor.providerClientId);
  reads.length = 0;
  assert.equal((await call(LEVEL_PUBLIC_WHOLE_COURT_PAY, binding)).status, 202);
  assert.equal((await call(LEVEL_PUBLIC_WHOLE_COURT_PAY, { ...binding, draftRevision: randomUUID() })).status, 409);
  assert.deepEqual(reads, ['profile', 'profile']);
  assert.equal(await ops.countDocuments(), 1);

  const second = { ...command, nonce: randomUUID(), slotId: slot(8) };
  loseDraftAck = true;
  assert.equal((await call(LEVEL_PUBLIC_WHOLE_COURT_DRAFT, second)).status, 503);
  assert.equal(await drafts.countDocuments(), 2);
  clock += 600_000;
  reads.length = 0;
  handle = makeRoutes();
  const recovered = await call(LEVEL_PUBLIC_WHOLE_COURT_DRAFT, second);
  assert.equal(recovered.status, 200);
  const old = await recovered.json();
  assert.equal(old.expiresAt, clock);
  assert.equal((await call(LEVEL_PUBLIC_WHOLE_COURT_PAY, { draftId: old.draftId, draftRevision: old.draftRevision,
    operationId: old.operationId, acceptedAmountMinor: old.amountMinor })).status, 409);
  assert.equal((await call(LEVEL_PUBLIC_WHOLE_COURT_PAY, binding)).status, 202);
  assert.deepEqual(reads, ['profile', 'profile', 'profile']);
  assert.equal(await drafts.countDocuments(), 2);
  assert.equal(await ops.countDocuments(), 1);
});
