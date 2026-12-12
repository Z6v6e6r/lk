import { connectLevelServerOwners, createLevelServerRuntime } from '../lib/levelServerRuntime.mjs';
import { MongoClient } from 'mongodb';
import { createLevelWholeCourtRuntime } from '../lib/levelWholeCourtRuntime.mjs';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { gameCreateSlotId } from '../lib/gameCreateScheduleRead.mjs';
import { createLevelWholeCourtIssuedDraftReader } from '../lib/levelWholeCourtIssuedDraftRead.mjs';
import { listenLevelWholeCourtPrepare } from '../lk1_game_whole_court_prepare_service/server.mjs';

const path = '/lk/level/whole-court/prepare';
const day = '2030-12-06';
const startOfTest = Date.parse(day + 'T05:00:00+03:00');
const startsAt = new Date(Date.parse(day + 'T07:00:00+03:00')).toISOString();
const endsAt = new Date(Date.parse(startsAt) + 60 * 60000).toISOString();
const roomId = 'c0a52500-0000-4000-8000-000000000001';
const actor = { tenantId: 'fixture-tenant', tenantKey: 'iSkq6G', actorId: 'fixture-actor', providerClientId: 'fixture-viva-actor' };
const bearer = `Bearer ${randomUUID()}`;
const otherBearer = `Bearer ${randomUUID()}`;
const cupToken = 'fixture-cup-whole-court-token';
const hash = text => createHash('sha256').update(text).digest('hex');
const draft = { ...actor, draftId: 'fixture-draft', revision: 'fixture-revision', operationId: 'fixture-operation',
  startsAt, endsAt, roomId, expiresAt: startOfTest + 60_000, draftClaimId: 'draft-command:' + hash('fixture-issue'),
  levelRestriction: { schemaVersion: 1, minLevel: 3, maxLevel: 5.5 },
  stationId: '3656cbaa-6426-490f-a44f-915404cbdd2b', slotId: gameCreateSlotId(roomId, Date.parse(startsAt), Date.parse(endsAt)) };
const command = { draftId: draft.draftId, draftRevision: draft.revision, operationId: draft.operationId, acceptedAmountMinor: 400_000 };
const baseEvents = ['profile', 'actor', 'draft', 'issue'];
const headers = { authorization: bearer, 'content-type': 'application/json' };

function jsonAt(url, body, status = 200) {
  const response = Response.json(body, { status });
  Object.defineProperty(response, 'url', { value: url });
  return response;
}

test('loopback whole-court prepare is actor and revision bound, fresh, and effect free', async t => {
  const events = [];
  let activeDraft = draft;
  let issue = draft;
  let slots = [{ roomId, roomName: 'Корт', date: day, timeFrom: '07:00', timeTo: '08:00' }];
  let priceStatus = 200;
  let cupStatus = 200;
  let cupOverrides = {};
  let clock = startOfTest;
  const seenRequests = new Set();

  const cup = createServer(async (req, res) => {
    try {
      events.push('admission');
      assert.equal(req.method, 'POST');
      assert.equal(req.url, '/api/internal/game-eligibility/evaluate');
      assert.equal(req.headers.authorization, undefined);
      assert.equal(req.headers['x-cup-game-eligibility-token'], cupToken);
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      assert.match(input.requestId, /^[0-9a-f-]{36}$/);
      assert.ok(!seenRequests.has(input.requestId));
      seenRequests.add(input.requestId);
      assert.deepEqual(input, {
        requestId: input.requestId, activityId: draft.draftId, action: 'CREATE_GAME', tenantId: actor.tenantKey,
        clientId: actor.providerClientId, phone: '12025550100', minLevel: 3, maxLevel: 5.5,
        policyContract: 'level-game-range-expansion-v2',
        gameContext: { revision: draft.revision, individualRuleState: 'RESOLVED' },
      });
      const range = { minLevel: 3, maxLevel: 5.5 };
      res.writeHead(cupStatus, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        schemaVersion: 1, requestId: input.requestId, activityId: input.activityId, tenantId: input.tenantId,
        action: input.action, evaluatedAt: new Date(clock).toISOString(), decision: 'ALLOW', code: 'ELIGIBLE',
        retryable: false, clientId: input.clientId, policyContract: input.policyContract, policySource: 'SETTINGS',
        mode: 'ENFORCE', policyRevision: 3, gameContextRevision: input.gameContext.revision, individualRuleState: 'RESOLVED',
        enforced: true, shadow: false, anchor: null, player: null, individualRange: range, rule: range, effectiveRange: range,
        networkRange: { ...range, organizerLevel: null, clampedLower: false, clampedUpper: false }, corridorApplied: true,
        ...cupOverrides,
      }));
    } catch (error) {
      t.diagnostic(error.message);
      res.writeHead(500).end();
    }
  });
  const cupReady = once(cup, 'listening');
  cup.listen(0, '127.0.0.1');
  await cupReady;
  t.after(() => new Promise(resolve => cup.close(resolve)));

  const db = {
    collection(name) {
      if (name === 'lk_level_whole_court_drafts') return { async findOne(query, options) {
        events.push('draft');
        assert.equal(query._id, hash(JSON.stringify([actor.tenantId, actor.actorId, draft.draftId])));
        assert.deepEqual(query, { _id: query._id, ...actor, draftId: draft.draftId });
        assert.deepEqual(options.readConcern, { level: 'majority' });
        assert.equal(options.readPreference, 'primary');
        assert.equal(options.projection._id, 0);
        return activeDraft;
      } };
      if (name === 'lk_level_whole_court_claims') return { async findOne(query, options) {
        events.push('issue');
        assert.deepEqual(query, { _id: draft.draftClaimId });
        assert.deepEqual(options.readConcern, { level: 'majority' });
        assert.equal(options.readPreference, 'primary');
        return issue ? { draft: issue } : null;
      } };
      assert.fail('Unexpected collection: ' + name);
    },
  };
  const lookupActor = async (tenantKey, vivaActor) => {
    events.push('actor');
    assert.equal(tenantKey, actor.tenantKey);
    return vivaActor === actor.providerClientId ? actor : null;
  };
  const vivaFetch = async (target, options) => {
    const url = new URL(target);
    assert.equal(url.origin, 'https://api.vivacrm.ru');
    assert.equal(new Headers(options.headers).get('x-cup-game-eligibility-token'), null);
    assert.equal(options.redirect, 'error');
    const auth = new Headers(options.headers).get('authorization');
    if (url.pathname.endsWith('/profile')) {
      events.push('profile');
      assert.equal(options.method, 'GET');
      return jsonAt(url.href, { id: auth === bearer ? actor.providerClientId : 'foreign-viva-actor', phone: '+1 (202) 555-0100' });
    }
    assert.equal(auth, bearer);
    if (url.pathname.endsWith('/timeslots')) {
      events.push('slots');
      assert.equal(options.method, 'POST');
      assert.equal(JSON.parse(options.body).roomFormat, 'FULL_ROOM');
      return jsonAt(url.href, slots);
    }
    if (url.pathname.endsWith('/price')) {
      events.push('price');
      assert.equal(options.method, 'GET');
      assert.equal(url.searchParams.get('roomId'), roomId);
      assert.equal(url.searchParams.get('studioId'), draft.stationId);
      assert.equal(url.searchParams.get('fromTime'), '07:00');
      assert.equal(url.searchParams.get('toTime'), '08:00');
      return jsonAt(url.href, { [url.searchParams.get('subServiceIds')]: {
        calculation: { fixture: { basePrice: { valueFrom: 4000 }, impacts: [] } },
      } }, priceStatus);
    }
    assert.fail('Unexpected provider request: ' + options.method + ' ' + url.pathname);
  };

  const server = await listenLevelWholeCourtPrepare({
    lookupActor, readIssuedPaymentDraft: createLevelWholeCourtIssuedDraftReader(db), vivaFetch,
    cupFetch: fetch, cupOrigin: 'http://127.0.0.1:' + cup.address().port, cupToken, now: () => clock,
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  assert.equal(server.address().address, '127.0.0.1');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const call = (overrides = {}, supplied = headers) => fetch(origin + path, {
    method: 'POST', headers: supplied, body: JSON.stringify({ ...command, ...overrides }),
  });
  async function check(response, status, code, expectedEvents) {
    assert.equal(response.status, status);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { code });
    assert.deepEqual(events.splice(0), expectedEvents);
  }

  await t.test('OFF exposes no owner, including through the compatibility entry point', async () => {
    const off = { mode: 'off', get mongoClient() { throw Error('OFF must not connect'); } };
    assert.deepEqual(createLevelServerRuntime({ game: off, training: off }), {});
    assert.deepEqual(await connectLevelServerOwners({ game: off, training: off }), {});
    assert.equal((await fetch(origin + '/lk/level/whole-court/draft')).status, 404);
  });
  await t.test('host rejects a foreign internal tenant before querying drafts', async () => {
    const runtime = createLevelWholeCourtRuntime({ tenantId: randomUUID(), db, lookupActor, vivaFetch, cupFetch: fetch,
      cupOrigin: 'http://127.0.0.1:' + cup.address().port, cupToken, now: () => clock });
    assert.equal((await runtime.levelWholeCourtPrepareV1({ authorization: bearer, command })).status, 401);
    assert.deepEqual(events.splice(0), ['profile', 'actor']);
  });
  await t.test('transactional draft and authenticated HTTP repeat use the same claim and operation', async t => {
    const tenantId = randomUUID();
    const rows = new Map();
    const memory = { collection: name => ({
      async insertOne(row) {
        if (rows.has(row._id)) throw Object.assign(Error('duplicate'), { code: 11000 });
        rows.set(row._id, structuredClone(row));
      },
      async findOne(query) {
        const row = rows.get(query._id);
        if (!row || !Object.keys(query).every(k => row[k] === query[k])) return null;
        const copy = structuredClone(row);
        if (name.endsWith('_drafts')) delete copy._id;
        return copy;
      },
    }) };
    const port = process.env.LEVEL_TEST_LOCAL_REPLICA_PORT;
    if (port) assert.match(port, /^[1-9]\d{3,4}$/);
    const client = port ? await MongoClient.connect('mongodb://127.0.0.1:' + port + '/?directConnection=true&replicaSet=rs0')
      : { withSession: fn => fn({ withTransaction: cb => cb() }) };
    const store = port ? client.db('lk_level_test_' + randomUUID()) : memory;
    if (port) t.after(() => client.close());
    const runtime = await connectLevelServerOwners({ game: { mode: 'enforce', tenantId, db: store, mongoClient: client,
      lookupActor: async (...args) => { const match = await lookupActor(...args); return match && { ...match, tenantId }; },
      vivaFetch, cupFetch: fetch, cupOrigin: 'http://127.0.0.1:' + cup.address().port, cupToken, now: () => clock } });
    const host = await listenLevelWholeCourtPrepare({ runtime });
    t.after(() => new Promise(resolve => host.close(resolve)));
    const root = 'http://127.0.0.1:' + host.address().port + '/lk/level/whole-court/';
    const input = { stationId: draft.stationId, day, durationMinutes: 60, slotId: draft.slotId,
      nonce: randomUUID(), levelRestriction: draft.levelRestriction };
    const issue = (change = {}, authorization = bearer) => fetch(root + 'draft', { method: 'POST',
      headers: { ...headers, authorization }, body: JSON.stringify({ ...input, ...change }) });
    assert.equal((await issue({ actorId: actor.actorId })).status, 400);
    assert.equal((await issue({}, otherBearer)).status, 401);
    const responses = await Promise.all(Array.from({ length: 5 }, () => issue()));
    const issued = await Promise.all(responses.map(r => r.json()));
    assert.equal(issued[0].state, 'DRAFT_ISSUED', JSON.stringify(issued[0]));
    assert.equal(issued[0].amountMinor, 400000);
    assert.equal(issued[0].startsAt, startsAt);
    assert.ok(issued.every(d => JSON.stringify(d) === JSON.stringify(issued[0])));
    assert.deepEqual(await (await issue()).json(), issued[0]);
    assert.equal((await issue({ levelRestriction: null })).status, 409);
    assert.equal(Object.hasOwn(issued[0], 'actorId'), false);
    if (port) {
      for (const name of ['lk_level_whole_court_drafts', 'lk_level_whole_court_claims'])
        assert.equal(await store.collection(name).countDocuments(), 1);
    } else assert.equal(rows.size, 2);
    const { draftId, draftRevision, operationId } = issued[0];
    const changed = await fetch(root + 'prepare', { method: 'POST', headers,
      body: JSON.stringify({ draftId, draftRevision, operationId, acceptedAmountMinor: 399999 }) });
    assert.equal(changed.status, 409);
    assert.equal((await changed.json()).code, 'WHOLE_COURT_PRICE_CHANGED');
    assert.ok(!events.includes('admission'));
    events.length = 0;
  });
  await t.test('rejects other endpoints, methods, body sizes and asserted caller fields without reads', async () => {
    await check(await fetch(origin + '/lk/level/whole-court/pay'), 404, 'NOT_FOUND', []);
    await check(await fetch(origin + path + '?revision=fixture'), 404, 'NOT_FOUND', []);
    await check(await fetch(origin + path), 405, 'METHOD_NOT_ALLOWED', []);
    await check(await call({}, { 'content-type': 'application/json' }), 401, 'ACTOR_REQUIRED', []);
    await check(await call({}, { authorization: bearer }), 415, 'WHOLE_COURT_REQUEST_INVALID', []);
    await check(await call({ actorId: 'forged' }), 400, 'WHOLE_COURT_REQUEST_INVALID', []);
    await check(await call({ draftRevision: undefined }), 400, 'WHOLE_COURT_REQUEST_INVALID', []);
    await check(await call({ operationId: 'x'.repeat(1200) }), 413, 'WHOLE_COURT_REQUEST_INVALID', []);
  });
  await t.test('rejects foreign actor, absent issue, stale or mismatched immutable draft', async () => {
    await check(await call({}, { ...headers, authorization: otherBearer }), 401, 'ACTOR_REQUIRED', ['profile', 'actor']);
    issue = null;
    await check(await call(), 404, 'DRAFT_NOT_FOUND', baseEvents);
    issue = { ...draft, revision: 'other-issue' };
    await check(await call(), 404, 'DRAFT_NOT_FOUND', baseEvents);
    issue = draft;
    await check(await call({ draftRevision: 'old-revision' }), 409, 'WHOLE_COURT_DRAFT_UNVERIFIED', baseEvents);
    await check(await call({ operationId: randomUUID() }), 409, 'WHOLE_COURT_DRAFT_UNVERIFIED', baseEvents);
    issue = activeDraft = { ...draft, roomId: randomUUID() };
    await check(await call(), 409, 'WHOLE_COURT_DRAFT_UNVERIFIED', baseEvents);
    issue = activeDraft = { ...draft, expiresAt: startOfTest - 1 };
    await check(await call(), 409, 'WHOLE_COURT_DRAFT_EXPIRED', baseEvents);
    issue = activeDraft = draft;
  });
  await t.test('rejects lost slot and unavailable or changed accepted price before CUP', async () => {
    const currentSlots = slots;
    slots = [];
    await check(await call(), 409, 'WHOLE_COURT_SLOT_CHANGED', [...baseEvents, 'slots']);
    slots = currentSlots;
    priceStatus = 403;
    await check(await call(), 503, 'WHOLE_COURT_PREPARATION_UNAVAILABLE', [...baseEvents, 'slots', 'price']);
    priceStatus = 200;
    await check(await call({ acceptedAmountMinor: 399_999 }), 409, 'WHOLE_COURT_PRICE_CHANGED', [...baseEvents, 'slots', 'price']);
  });
  await t.test('rejects stale, foreign, denied and unavailable CUP responses', async () => {
    for (const overrides of [
      { gameContextRevision: 'old-revision' },
      { activityId: 'foreign-draft' },
      { requestId: 'previous-request' },
      { evaluatedAt: new Date(clock - 10_000).toISOString() },
      { code: 'OUT_OF_RANGE', decision: 'DENY' },
      { code: 'SOURCE_UNAVAILABLE', decision: 'DENY', retryable: true },
      { code: 'SOURCE_UNAVAILABLE', decision: 'DENY', retryable: true, mode: 'SHADOW', shadow: true, enforced: false },
    ]) {
      cupOverrides = overrides;
      await check(await call(), 503, 'WHOLE_COURT_PREPARATION_UNAVAILABLE', [...baseEvents, 'slots', 'price', 'admission']);
    }
    cupOverrides = {};
    cupStatus = 500;
    await check(await call(), 503, 'WHOLE_COURT_PREPARATION_UNAVAILABLE', [...baseEvents, 'slots', 'price', 'admission']);
    cupStatus = 200;
  });
  await t.test('returns nonbinding evidence only after the exact fresh owner and D04 checks', async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await call();
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await response.json(), {
        state: 'PREPARED_FOR_PAYMENT_ADMISSION', draftId: draft.draftId, draftRevision: draft.revision, operationId: draft.operationId,
        slotId: draft.slotId, stationId: draft.stationId, roomId, startsAt, endsAt, amountMinor: 400_000,
        currency: 'RUB', levelRestriction: draft.levelRestriction, expiresAt: clock + 10_000,
      });
      assert.deepEqual(events.splice(0), [...baseEvents, 'slots', 'price', 'admission']);
    }
  });
  await t.test('server proof binds the verified actor while the public result discloses no proof', async () => {
    const owner = createLevelWholeCourtRuntime({ db, lookupActor, vivaFetch, cupFetch: fetch,
      cupOrigin: 'http://127.0.0.1:' + cup.address().port, cupToken, now: () => clock });
    const data = { authorization: bearer, command };
    const external = await owner.levelWholeCourtPrepareV1(data);
    assert.deepEqual(Object.keys(external), ['status', 'body']);
    assert.equal(external.status, 200);
    const internal = await owner.levelWholeCourtAdmissionV1({ ...data, actor });
    assert.equal(internal.actorHash, 'sha256:' + hash(JSON.stringify(Object.values(actor))));
    assert.equal(internal.mode, 'ENFORCE');
    assert.deepEqual(internal.body, external.body);
    for (const key of Object.keys(actor)) {
      const wrong = await owner.levelWholeCourtAdmissionV1({ ...data, actor: { ...actor, [key]: 'other' } });
      assert.deepEqual(wrong, { status: 401 });
    }
    assert.equal(events.filter(x => x === 'admission').length, 2);
  });
});
