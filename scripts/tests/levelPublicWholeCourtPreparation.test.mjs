import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createLevelPublicWholeCourtPreparation, LEVEL_PUBLIC_WHOLE_COURT_PREPARE } from '../lib/levelPublicWholeCourtPreparation.mjs';

const authorization = `Bearer ${randomUUID()}`;
const actor = { tenantId: 'organization-1', tenantKey: 'synthetic', actorId: 'actor-1', providerClientId: 'client-1' };
const levelRestriction = { schemaVersion: 1, minLevel: 3.12501, maxLevel: 5.5 };
const bindings = { ...actor, draftId: 'draft-1', operationId: 'attempt-1' };
const slot = { slotId: 'slot-1', stationId: 'station-1', roomId: 'room-1',
  startsAt: '2099-12-03T16:00:00.000Z', endsAt: '2099-12-03T17:30:00.000Z' };
const now = Date.parse('2099-12-02T09:00:00Z');
const expiresAt = now + 60_000;
const body = { draftId: 'draft-1', operationId: 'attempt-1', acceptedAmountMinor: 240_000 };

async function prepare(changes = {}) {
  const calls = [];
  let time = now;
  const run = createLevelPublicWholeCourtPreparation({
    now: () => time,
    authenticate: credential => {
      calls.push('auth');
      assert.equal(credential, authorization);
      return changes.unauthenticated ? null : actor;
    },
    readDraft: (identity, draftId) => {
      calls.push('draft');
      assert.equal(identity, actor);
      assert.equal(draftId, body.draftId);
      return { ...bindings, ...slot, revision: 'r1', levelRestriction, ...changes.draft };
    },
    readQuote: (identity, draft) => {
      calls.push('quote');
      assert.equal(identity, actor);
      assert.equal(draft.roomId, slot.roomId);
      return { ...bindings, ...slot, quoteId: 'quote-1', draftRevision: 'r1', currency: 'RUB',
        amountMinor: body.acceptedAmountMinor, expiresAt, ...changes.quote };
    },
    readAdmission: (identity, draft, rule) => {
      calls.push('level');
      assert.equal(identity, actor);
      assert.deepEqual(rule, draft.levelRestriction);
      if (changes.expireDuringLevel) time = expiresAt;
      if (changes.startDuringLevel) time = Date.parse(draft.startsAt);
      return { ...bindings, draftRevision: 'r1', decision: 'ALLOW', expiresAt,
        levelRestriction: draft.levelRestriction, ...changes.admission };
    },
  });
  const request = new Request(`http://127.0.0.1${LEVEL_PUBLIC_WHOLE_COURT_PREPARE}`, {
    method: 'POST', headers: { authorization }, body: JSON.stringify({ ...body, ...changes.body }),
  });
  const response = await run(request);
  return { status: response.status, body: await response.json(), calls };
}

test('prepares an exact server quote and numeric range, including explicitly unrestricted drafts', async () => {
  for (const range of [levelRestriction, null]) {
    assert.deepEqual(await prepare({ draft: { levelRestriction: range } }), {
      status: 200, body: { state: 'PREPARED_FOR_PAYMENT_ADMISSION', draftId: body.draftId,
        operationId: body.operationId, amountMinor: body.acceptedAmountMinor, currency: 'RUB', levelRestriction: range },
      calls: ['auth', 'draft', 'quote', 'level'],
    });
  }
});

test('rejects missing actor, cross-actor/cross-organization draft, spoofed fields and malformed range', async () => {
  assert.deepEqual((await prepare({ unauthenticated: true })).calls, ['auth']);
  for (const changes of [{ draft: { actorId: 'other' } }, { draft: { tenantId: 'other' } },
    { draft: { providerClientId: 'other' } }, { draft: { operationId: 'other' } },
    { draft: { levelRestriction: { schemaVersion: 1, minLevel: 2 } } }, { draft: { levelRestriction: undefined } },
    { draft: { startsAt: '2099-12-03T20:00:00.000Z', endsAt: '2099-12-03T21:30:00.000Z' } },
    { body: { tenantId: 'other' } }, { body: { levelRestriction: null } }]) {
    const result = await prepare(changes);
    assert.ok([400, 404, 409].includes(result.status));
    assert.equal(result.calls.includes('quote'), false);
  }
});

test('refuses amount change, stale or foreign quote and any unbound or denied level decision', async () => {
  assert.deepEqual(await prepare({ quote: { amountMinor: 230_000 } }), {
    status: 409, body: { code: 'WHOLE_COURT_PRICE_CHANGED' }, calls: ['auth', 'draft', 'quote'],
  });
  for (const changes of [{ quote: { roomId: 'other' } }, { quote: { tenantKey: 'other' } },
    { quote: { draftRevision: 'r2' } }, { quote: { expiresAt: now } }, { expireDuringLevel: true },
    { admission: { levelRestriction: null } }, { admission: { actorId: 'other' } },
    { admission: { decision: 'SOURCE_UNAVAILABLE' } }]) {
    const result = await prepare(changes);
    assert.equal(result.status, 503);
    assert.equal(result.body.state, undefined);
  }
  assert.equal((await prepare({ admission: { decision: 'DENY' } })).body.code, 'WHOLE_COURT_LEVEL_DENIED');
  assert.equal((await prepare({ startDuringLevel: true,
    quote: { expiresAt: Date.parse(slot.endsAt) }, admission: { expiresAt: Date.parse(slot.endsAt) } })).status, 503);
});
