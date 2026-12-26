import test from 'node:test';
import assert from 'node:assert/strict';
import { readCupPlayerLevels, initializeCupPlayerLevel } from '../lib/cupPlayerLevel.mjs';
import { replayPlayerRatingEvents } from '../../src/services/player-rating/ledger.ts';
import { planFprRatingReconciliation } from '../../src/services/player-rating/fprRatingReplay.ts';
const at = '2026-11-16T10:00:00.000Z';
const get = (row, key) => key.split('.').reduce((value, part) => value?.[part], row);
function matches(row, query) {
  return Object.entries(query).every(([key, value]) => {
    if (key === '$or') return value.some(clause => matches(row, clause));
    const actual = get(row, key);
    if (value && typeof value === 'object' && '$ne' in value) return actual !== value.$ne;
    if (value?.$in) return [actual].flat().some(item => value.$in.includes(item));
    return Array.isArray(actual) ? actual.includes(value) : actual === value;
  });
}
function database() {
  const collections = new Map();
  const db = { collection(name) {
    if (!collections.has(name)) collections.set(name, { docs: [],
      find(query) { let rows = this.docs.filter(row => matches(row, query)); return { limit(n) { rows = rows.slice(0, n); return this; }, async toArray() { return structuredClone(rows); } }; },
      async findOne(query) { return structuredClone(this.docs.find(row => matches(row, query)) || null); },
      async insertOne(row) { if (this.docs.some(old => old._id === row._id || row.idempotencyKey && old.idempotencyKey === row.idempotencyKey)) throw Error('duplicate'); this.docs.push(structuredClone(row)); },
    }); return collections.get(name);
  } };
  const client = { startSession() { return { async withTransaction(work) {
    const before = new Map([...collections].map(([key, value]) => [key, structuredClone(value.docs)]));
    try { await work(); } catch (error) { for (const [key, value] of collections) value.docs = before.get(key) || []; throw error; }
  }, async endSession() {} }; } };
  return { db, client };
}
const assign = (db, client, extra = {}) => initializeCupPlayerLevel(db, client, { clientId: 'synthetic-1', name: 'Synthetic Player', ratingNumeric: 3.12345, ...extra }, at);

test('new player remains unrated; numeric and letter provider fields are never a fallback', async () => {
  const { db } = database();
  const [row] = await readCupPlayerLevels(db, ['synthetic-1']);
  assert.deepEqual([row.status, row.ratingNumeric, row.rating], ['UNRATED', null, null]);
  assert.equal(db.collection('rating_events').docs.length, 0);
});
test('onboarding writes a single immutable baseline and canonical state; same result retries do not overwrite', async () => {
  const { db, client } = database(); const first = await assign(db, client);
  assert.equal(first.ratingNumeric, 3.12345); assert.equal(first.rating, 'C');
  assert.equal(db.collection('rating_events').docs.length, 1);
  assert.equal(replayPlayerRatingEvents(db.collection('rating_events').docs).ratingNumeric, first.ratingNumeric);
  assert.equal(planFprRatingReconciliation(db.collection('rating_events').docs), null);
  assert.equal(db.collection('rating_projection_outbox').docs.length, 0);
  assert.deepEqual(await assign(db, client), first);
  await assert.rejects(assign(db, client, { ratingNumeric: 4 }), /LEVEL_ALREADY_ASSIGNED/);
  assert.equal(db.collection('rating_events').docs.length, 1);
});
test('orphan client/phone history and ambiguous aliases block initial assignment', async () => {
  for (const row of [ { player: { clientId: 'synthetic-1' } }, { player: { key: 'phone:70000000000' } } ]) {
    const { db, client } = database(); db.collection('rating_events').docs.push(row);
    await assert.rejects(assign(db, client, { phone: '0000000000' }), /LEVEL_(REBUILD_REQUIRED|IDENTITY_CONFLICT)/);
    assert.equal(db.collection('player_rating_state').docs.length, 0);
  }
  const { db, client } = database();
  db.collection('player_rating_state').docs.push({ _id: 'other', playerKey: 'phone:70000000000' });
  await assert.rejects(assign(db, client, { phone: '0000000000' }), /IDENTITY_CONFLICT/);
  db.collection('player_rating_state').docs = [{ playerKey: 'client:a', clientId: 'a', identityAliases: { clientIds: ['synthetic-1'] } }, { playerKey: 'client:b', clientId: 'b', identityAliases: { clientIds: ['synthetic-1'] } }];
  await assert.rejects(readCupPlayerLevels(db, ['synthetic-1']), /IDENTITY_CONFLICT/);
});
test('invalid/out-of-range input and partial database failure leave no baseline', async () => {
  const { db, client } = database();
  for (const ratingNumeric of [null, 0, 7.1, NaN, Infinity, 3.123456]) await assert.rejects(assign(db, client, { ratingNumeric }), /LEVEL_ARGUMENTS/);
  db.collection('player_ratings').insertOne = async () => { throw Error('synthetic failure'); };
  await assert.rejects(assign(db, client), /synthetic failure/);
  assert.equal(db.collection('rating_events').docs.length, 0); assert.equal(db.collection('player_rating_state').docs.length, 0);
});
test('canonical read returns explicit aliases and opaque version without contacts or raw event IDs', async () => {
  const { db, client } = database(); await assign(db, client);
  db.collection('player_rating_state').docs[0].identityAliases.clientIds.push('synthetic-alias');
  const [row] = await readCupPlayerLevels(db, ['synthetic-alias']);
  assert.equal(row.clientId, 'synthetic-alias'); assert.match(row.version, /^v1-[a-f0-9]+$/);
  const batch = await readCupPlayerLevels(db, ['synthetic-1', 'synthetic-alias']);
  assert.equal(batch.length, 2); assert.equal(batch[0].ratingNumeric, batch[1].ratingNumeric);
  assert.equal('phoneNorm' in row, false); assert.equal('lastEventId' in row, false);
});
test('child authentication binds initialize after verification and cannot be bypassed by an empty snapshot', async () => {
  const { authorizeCupLevelInput } = await import('../lib/cupLevelAuth.mjs');
  let checks = 0;
  const verify = async token => { checks++; return token === 'Bearer synthetic-valid' ? 'player-a' : null; };
  await assert.rejects(authorizeCupLevelInput({ actorId: 'player-b', clientId: 'player-b', operation: 'initialize', authorization: 'Bearer synthetic-valid' }, verify), /LEVEL_FORBIDDEN/);
  await assert.rejects(authorizeCupLevelInput({ actorId: 'system:level', operation: 'verify', authorization: 'Bearer invalid' }, verify), /LEVEL_AUTH_REQUIRED/);
  await assert.rejects(authorizeCupLevelInput({ actorId: 'system:level', operation: 'verify', _verified: true }, verify), /LEVEL_AUTH_REQUIRED/);
  const out = await authorizeCupLevelInput({ actorId: 'system:level', operation: 'verify', authorization: 'Bearer synthetic-valid' }, verify);
  assert.equal(out.actorId, 'player-a'); assert.equal('authorization' in out, false); assert.equal(checks, 3);
});

test('100 requested identities require at most three snapshot queries and retain input order', async () => {
  const { db, client } = database();
  await assign(db, client);
  const state = db.collection('player_rating_state').docs[0];
  state.identityAliases.playerKeys.push('client:other');
  const ids = ['other', ...Array.from({ length: 98 }, (_, i) => 'missing-' + i), 'synthetic-1'];
  const session = {};
  const calls = [];
  for (const name of ['player_rating_state', 'rating_events', 'player_ratings']) {
    const col = db.collection(name);
    for (const method of ['find', 'findOne']) {
      const original = col[method];
      col[method] = (query, options) => {
        assert.equal(options.session, session);
        assert.equal(options.maxTimeMS, 5000);
        calls.push(name);
        return original.call(col, query);
      };
    }
  }
  const rows = await readCupPlayerLevels(db, ids, { session, maxTimeMS: 5000 });
  assert.deepEqual(calls, ['player_rating_state', 'rating_events', 'player_ratings']);
  assert.deepEqual(rows.map(row => row.clientId), ids);
  assert.equal(rows[0].version, rows.at(-1).version);
  assert.ok(rows.slice(1, -1).every(row => row.status === 'UNRATED' && row.rating === null));
  for (const invalid of [[], ids.concat('one-more'), ['a', 'a'], ['bad id']]) {
    await assert.rejects(readCupPlayerLevels(db, invalid), /LEVEL_ARGUMENTS/);
  }
  assert.equal(calls.length, 3);
});

test('ambiguous owner and orphan aliases reject the entire batch, even alongside unrated players', async () => {
  const { db, client } = database();
  await assign(db, client);
  const ids = ['synthetic-1', 'missing', 'unrelated'];
  const events = db.collection('rating_events').docs;
  events.push({ player: { key: 'client:missing' } });
  await assert.rejects(readCupPlayerLevels(db, ids), /LEVEL_REBUILD_REQUIRED/);
  events.pop();
  db.collection('player_ratings').docs.push({ identityAliases: { playerKeys: ['client:missing'] } });
  await assert.rejects(readCupPlayerLevels(db, ids), /LEVEL_REBUILD_REQUIRED/);
  db.collection('player_rating_state').docs.push({ playerKey: 'client:synthetic-1' });
  await assert.rejects(readCupPlayerLevels(db, ids), /LEVEL_IDENTITY_CONFLICT/);
});

test('multikey identity corruption cannot hide a second owner or produce an unrated player', async () => {
  for (const malformed of [
    { clientId: ['other'] }, { playerKey: ['client:other'] },
    { identityAliases: [{ clientIds: ['other'] }] },
    { identityAliases: { clientIds: [['other']] } },
    { identityAliases: { playerKeys: [['client:other']] } },
  ]) {
    const { db, client } = database();
    await assign(db, client);
    Object.assign(db.collection('player_rating_state').docs[0], malformed);
    await assert.rejects(readCupPlayerLevels(db, ['synthetic-1', 'other']), /LEVEL_INVALID_CANONICAL/);
  }
});

test('bearer verification uses CUP identity verify rather than the Viva profile', async () => {
  const { createCupLevelBearerVerifier } = await import('../lib/cupLevelAuth.mjs');
  const calls = [];
  const actor = { subject: 'keycloak-subject-1', phoneNorm: '79000000001', verified: true, source: 'cup-keycloak-jwt' };
  const verifier = createCupLevelBearerVerifier({
    apiBase: 'http://127.0.0.1:3000/api/', integrationToken: 'server-only-token',
    fetchImplementation: async (url, init) => {
      calls.push({ url: String(url), method: init?.method, headers: new Headers(init?.headers) });
      return new Response(JSON.stringify({ ok: true, actor }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      });
    },
  });
  assert.equal(await verifier('Bearer synthetic-valid'), 'keycloak-subject-1');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://127.0.0.1:3000/api/internal/lk/identity/verify');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].headers.get('authorization'), 'Bearer synthetic-valid');
  assert.equal(calls[0].headers.get('x-cup-integration-token'), 'server-only-token');
  assert.equal(calls[0].headers.get('accept'), 'application/json');
  assert.equal(JSON.stringify(calls).includes('vivacrm'), false);

  const clientActor = { ...actor, clientId: 'client-a' };
  const withClientId = createCupLevelBearerVerifier({ apiBase: 'http://cup/api', integrationToken: 't',
    fetchImplementation: async () => new Response(JSON.stringify({ ok: true, actor: clientActor }), { status: 200 }) });
  assert.equal(await withClientId('Bearer synthetic-valid'), 'client-a');

  for (const status of [401]) {
    const reject = createCupLevelBearerVerifier({ apiBase: 'http://cup/api', integrationToken: 't',
      fetchImplementation: async () => new Response('', { status }) });
    await assert.rejects(reject('Bearer synthetic-valid'), /LEVEL_AUTH_REQUIRED/);
  }
  for (const status of [403, 500, 503]) {
    const reject = createCupLevelBearerVerifier({ apiBase: 'http://cup/api', integrationToken: 't',
      fetchImplementation: async () => new Response('', { status }) });
    await assert.rejects(reject('Bearer synthetic-valid'), /LEVEL_UNAVAILABLE/);
  }
  const unverified = createCupLevelBearerVerifier({ apiBase: 'http://cup/api', integrationToken: 't',
    fetchImplementation: async () => new Response(JSON.stringify({ ok: true, actor: { ...actor, verified: false } }), { status: 200 }) });
  await assert.rejects(unverified('Bearer synthetic-valid'), /LEVEL_UNAVAILABLE/);
  assert.throws(() => createCupLevelBearerVerifier({ apiBase: '', integrationToken: '' }), /LEVEL_UNAVAILABLE/);
});
