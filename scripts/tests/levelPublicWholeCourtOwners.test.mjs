import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { gameCreateSlotId } from '../lib/gameCreateScheduleRead.mjs';
import { createIsolatedLevelPublicWholeCourtOwnerPayment,
  createLevelPublicWholeCourtOwnerPreparation } from '../lib/levelPublicWholeCourtOwners.mjs';

test('whole-court prepare and pay bind the quote and D04 verdict, including replay after a lost enqueue ACK', async t => {
  const day = '2026-12-06';
  const clock = Date.parse(day + 'T05:00:00+03:00');
  const startsAt = new Date(Date.parse(day + 'T07:00:00+03:00')).toISOString();
  const endsAt = new Date(Date.parse(startsAt) + 60 * 60 * 1000).toISOString();
  const roomId = randomUUID();
  const actor = { tenantId: randomUUID(), tenantKey: 'iSkq6G', actorId: randomUUID(), providerClientId: randomUUID(), providerPhone: '79990000000' };
  const draft = { ...actor, draftId: 'draft-fixture', revision: 'r1', operationId: 'op-fixture', startsAt, endsAt, roomId,
    stationId: '3656cbaa-6426-490f-a44f-915404cbdd2b', levelRestriction: { schemaVersion: 1, minLevel: 3, maxLevel: 5.5 },
    slotId: gameCreateSlotId(roomId, Date.parse(startsAt), Date.parse(endsAt)) };
  const bearer = 'Bearer ' + randomUUID();
  const cupToken = randomUUID();
  const events = [];
  const evaluatedAt = new Date(clock).toISOString();
  const anchor = { organizerClientId: actor.providerClientId, ratingNumeric: 4, scale: 'padel-rating-grade-v1',
    capturedAt: evaluatedAt, source: 'CUP_CANONICAL' };
  let activeDraft = draft;
  let resultOverrides = {};
  let priceStatus = 200;
  let previousRequestId;
  const seenRequestIds = new Set();

  const cup = createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST');
      assert.equal(req.url, '/api/internal/game-eligibility/evaluate');
      assert.equal(req.headers.authorization, undefined);
      assert.equal(req.headers['x-cup-game-eligibility-token'], cupToken);
      const parts = [];
      for await (const part of req) parts.push(part);
      const command = JSON.parse(Buffer.concat(parts));
      const { requestId, activityId, tenantId, action } = command;
      assert.match(requestId, /^[0-9a-f-]{36}$/);
      assert.equal(seenRequestIds.has(requestId), false);
      seenRequestIds.add(requestId);
      assert.deepEqual(command, {
        requestId, activityId: draft.draftId, tenantId: actor.tenantKey,
        action: 'CREATE_GAME', clientId: actor.providerClientId, phone: actor.providerPhone, minLevel: 3, maxLevel: 5.5,
        policyContract: 'level-game-corridor-v1',
        gameContext: { revision: draft.revision, organizerClientId: actor.providerClientId, anchor: null,
          individualRuleState: 'RESOLVED' },
      });
      events.push('admission');
      res.writeHead(200, { 'content-type': 'application/json' });
      const oldRequestId = previousRequestId;
      previousRequestId = requestId;
      res.end(JSON.stringify({ schemaVersion: 1, requestId, activityId, tenantId, action,
        evaluatedAt, decision: 'ALLOW', code: 'ELIGIBLE', retryable: false, clientId: actor.providerClientId,
        policyContract: command.policyContract, policySource: 'SETTINGS', mode: 'ENFORCE', policyRevision: 3,
        gameContextRevision: command.gameContext.revision, individualRuleState: 'RESOLVED',
        enforced: true, shadow: false, anchor, player: { level: 4, grade: 'B' },
        individualRange: { minLevel: 3, maxLevel: 5.5 }, networkRange: { minLevel: 3.5, maxLevel: 4.5 },
        corridorApplied: true, rule: { minLevel: 3.5, maxLevel: 4.5 }, ...resultOverrides,
        ...(resultOverrides.requestId === 'previous' ? { requestId: oldRequestId } : {}) }));
    } catch (error) {
      res.writeHead(500).end();
      t.diagnostic(error.message);
    }
  });
  cup.listen(0, '127.0.0.1');
  await once(cup, 'listening');
  t.after(() => new Promise(resolve => cup.close(resolve)));

  const owners = {
    authenticateVivaBearer: async supplied => supplied === bearer ? actor : null,
    readDraft: async (resolved, id) => {
      assert.equal(resolved, actor);
      assert.equal(id, draft.draftId);
      return activeDraft;
    },
    cupOrigin: 'http://127.0.0.1:' + cup.address().port, cupToken, now: () => clock,
    vivaFetch: async (raw, options) => {
      const url = new URL(raw);
      assert.equal(url.origin, 'https://api.vivacrm.ru');
      assert.equal(new Headers(options.headers).get('authorization'), bearer);
      assert.equal(new Headers(options.headers).get('x-cup-game-eligibility-token'), null);
      assert.equal(options.redirect, 'error');
      if (url.pathname.endsWith('/timeslots')) {
        events.push('slots');
        assert.equal(options.method, 'POST');
        assert.equal(JSON.parse(options.body).roomFormat, 'FULL_ROOM');
        return Response.json([{ roomId, roomName: 'Корт', date: day, timeFrom: '07:00', timeTo: '08:00' }]);
      }
      assert.equal(options.method, 'GET');
      assert.ok(url.pathname.endsWith('/price'));
      assert.equal(url.searchParams.get('roomId'), roomId);
      events.push('price');
      return Response.json({ [url.searchParams.get('subServiceIds')]: {
        calculation: { fixture: { basePrice: { valueFrom: 4000 }, impacts: [] } },
      } }, { status: priceStatus });
    },
  };
  const prepare = createLevelPublicWholeCourtOwnerPreparation(owners);
  const call = (acceptedAmountMinor, authorization = bearer) => prepare(new Request('http://127.0.0.1/lk/level/whole-court/prepare', {
    method: 'POST', headers: { authorization }, body: JSON.stringify({
      draftId: draft.draftId, operationId: draft.operationId, acceptedAmountMinor,
    }),
  }));
  assert.equal((await call(400000, 'Bearer ' + randomUUID())).status, 401);
  assert.deepEqual(events, []);
  activeDraft = { ...draft, roomId: randomUUID() };
  assert.equal((await call(400000)).status, 503);
  assert.deepEqual(events, []);
  activeDraft = draft;
  assert.equal((await call(399999)).status, 409);
  assert.deepEqual(events.splice(0), ['slots', 'price']);
  priceStatus = 403;
  assert.equal((await call(400000)).status, 503);
  assert.deepEqual(events.splice(0), ['slots', 'price']);
  priceStatus = 200;
  for (const [overrides, status] of [
    [{ activityId: 'other-draft' }, 503],
    [{ requestId: 'previous' }, 503],
    [{ evaluatedAt: new Date(clock - 10000).toISOString() }, 503],
    [{ enforced: false, shadow: true }, 503],
    [{ policyContract: undefined }, 503],
    [{ gameContextRevision: 'old-revision' }, 503],
    [{ anchor: { ...anchor, organizerClientId: 'other-organizer' } }, 503],
    [{ anchor: { ...anchor, capturedAt: new Date(clock - 2000).toISOString() } }, 503],
    [{ anchor: { ...anchor, ratingNumeric: 4.25 } }, 503],
    [{ code: 'SOURCE_UNAVAILABLE', decision: 'DENY', retryable: true }, 503],
    [{ code: 'OUT_OF_RANGE', decision: 'DENY' }, 409],
    [{ mode: 'SHADOW', enforced: false, shadow: true, code: 'SOURCE_UNAVAILABLE', decision: 'DENY',
      retryable: true, anchor: null, player: null, corridorApplied: false, networkRange: null, rule: null }, 200],
    [{ mode: 'OFF', enforced: false, code: 'GUARD_DISABLED', anchor: null, player: null,
      corridorApplied: false, networkRange: null, rule: null }, 200],
    [{}, 200],
  ]) {
    resultOverrides = overrides;
    const response = await call(400000);
    assert.equal(response.status, status);
    assert.deepEqual(events.splice(0), ['slots', 'price', 'admission']);
    if (status === 200) assert.deepEqual(await response.json(), {
      state: 'PREPARED_FOR_PAYMENT_ADMISSION', draftId: draft.draftId,
      operationId: draft.operationId, amountMinor: 400000, currency: 'RUB', levelRestriction: draft.levelRestriction,
    });
  }

  const dir = mkdtempSync(join(tmpdir(), 'level-whole-court-'));
  const database = join(dir, 'payments.sqlite');
  let ledger = new DatabaseSync(database);
  t.after(() => {
    ledger.close();
    rmSync(dir, { recursive: true, force: true });
  });
  ledger.exec(`CREATE TABLE payment (draft_id TEXT PRIMARY KEY, slot_id TEXT UNIQUE, binding TEXT NOT NULL)`);
  const read = (_, draftId) => {
    const row = ledger.prepare('SELECT binding FROM payment WHERE draft_id = ?').get(draftId);
    return row ? JSON.parse(row.binding) : null;
  };
  let loseEnqueueAck = false;
  const pay = createIsolatedLevelPublicWholeCourtOwnerPayment(owners, {
    read,
    enqueue: ({ actor: identity, draft: snapshot, quote, admission }) => {
      if (snapshot.revision !== activeDraft?.revision) return null;
      const current = read(identity, snapshot.draftId);
      if (current) return current;
      const record = { ...identity, draftId: snapshot.draftId, operationId: snapshot.operationId, state: 'QUEUED',
        amountMinor: quote.amountMinor, currency: quote.currency, anchor: admission.anchor,
        policyRevision: admission.policyRevision };
      ledger.prepare('INSERT INTO payment VALUES (?, ?, ?)').run(snapshot.draftId, snapshot.slotId, JSON.stringify(record));
      if (loseEnqueueAck) throw new Error('synthetic acknowledgement lost');
      return record;
    },
  });
  const paymentHttp = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const response = await pay(new Request(`http://127.0.0.1${req.url}`, {
      method: req.method, headers: req.headers, ...(req.method === 'POST' ? { body: Buffer.concat(chunks) } : {}),
    }));
    res.writeHead(response.status, Object.fromEntries(response.headers)).end(await response.text());
  });
  paymentHttp.listen(0, '127.0.0.1');
  await once(paymentHttp, 'listening');
  t.after(() => new Promise(resolve => paymentHttp.close(resolve)));
  const payCall = (fields = {}, auth = bearer) => fetch(`http://127.0.0.1:${paymentHttp.address().port}/lk/level/whole-court/pay`, {
    method: 'POST', headers: { authorization: auth }, body: JSON.stringify({ draftId: draft.draftId, operationId: draft.operationId,
      acceptedAmountMinor: 400000, ...fields }),
  });
  const paymentCount = () => ledger.prepare('SELECT count(*) AS count FROM payment').get().count;
  assert.equal((await payCall({}, 'Bearer ' + randomUUID())).status, 401);
  assert.equal((await payCall({ anchor })).status, 400);
  assert.equal((await payCall({ acceptedAmountMinor: 1 })).status, 409);
  for (const [overrides, status] of [[{ code: 'OUT_OF_RANGE', decision: 'DENY' }, 409], [{ policySource: undefined }, 503]]) {
    resultOverrides = overrides;
    assert.equal((await payCall()).status, status);
    assert.equal(paymentCount(), 0);
  }
  resultOverrides = { anchor: { ...anchor, schemaVersion: 2, extraField: 'ignored' } };
  loseEnqueueAck = true;
  const simultaneous = await Promise.all([payCall(), payCall()]);
  assert.deepEqual(simultaneous.map(result => result.status), [202, 202]);
  const responses = await Promise.all(simultaneous.map(result => result.json()));
  assert.deepEqual(responses.map(result => result.state).sort(), ['QUEUED', 'UNKNOWN']);
  assert.equal(paymentCount(), 1);
  assert.deepEqual(read(actor, draft.draftId).anchor, { schemaVersion: 1, ...anchor });
  assert.equal(read(actor, draft.draftId).policyRevision, 3);

  ledger.close();
  ledger = new DatabaseSync(database);
  activeDraft = null;
  events.length = 0;
  assert.equal((await payCall({ operationId: 'fresh-key' })).status, 409);
  for (const state of ['UNKNOWN', 'PENDING', 'PAID']) {
    const record = { ...read(actor, draft.draftId), state, ...(state === 'PAID' ? { settlementId: 'receipt-fixture' } : {}) };
    ledger.prepare('UPDATE payment SET binding = ? WHERE draft_id = ?').run(JSON.stringify(record), draft.draftId);
    const response = await payCall();
    assert.equal(response.status, state === 'PAID' ? 200 : 202);
    assert.deepEqual(await response.json(), { state, draftId: draft.draftId, operationId: draft.operationId,
      amountMinor: 400000, currency: 'RUB' });
  }

  const checkout = { provider: 'VIVA', transactionId: 'original-transaction',
    url: 'https://pay.vivacrm.ru/isolated-fixture', expiresAt: clock + 15_000 };
  const original = { ...read(actor, draft.draftId), state: 'PENDING', providerTransactionId: checkout.transactionId };
  const updatePayment = record =>
    ledger.prepare('UPDATE payment SET binding = ? WHERE draft_id = ?').run(JSON.stringify(record), draft.draftId);
  updatePayment({ ...original, checkout });
  const replay = await payCall();
  assert.equal(replay.headers.get('cache-control'), 'no-store');
  assert.deepEqual((await replay.json()).checkout, { url: checkout.url, expiresAt: checkout.expiresAt });
  assert.equal((await payCall({ checkout })).status, 400);
  const withUserInfo = new URL(checkout.url);
  withUserInfo.username = 'synthetic';
  for (const stored of [
    { ...original, checkout: { ...checkout, transactionId: 'different-transaction' } },
    { ...original, checkout: { ...checkout, url: 'https://different.example/isolated-fixture' } },
    { ...original, checkout: { ...checkout, url: withUserInfo.href } },
    { ...original, checkout: { ...checkout, expiresAt: clock } },
    { ...original, checkout, state: 'UNKNOWN' },
  ]) {
    updatePayment(stored);
    const response = await payCall();
    assert.equal(response.status, 202);
    assert.equal((await response.json()).checkout, undefined);
  }
  updatePayment({ ...original, checkout, actorId: randomUUID() });
  assert.equal((await payCall()).status, 503);
  assert.deepEqual(events, []);
  assert.equal(paymentCount(), 1);
});
