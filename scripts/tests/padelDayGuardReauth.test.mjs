import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const source = readFileSync(new URL('../../src/utils/padelDayApi.ts', import.meta.url), 'utf8');
const body = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const snippet = body.slice(body.indexOf('export const PADEL_DAY_TARGET_DATE')).replace(/^export /gm, '');
const createApi = new Function('request', 'globalThis', 'getServ2Origin', 'crypto', 'TENANT_KEY',
  'IS_DEV_RELEASE_CHANNEL', 'PADEL_DAY_PROD_DATE', snippet + '\nreturn apiAcquirePadelDayGuard;');

const exerciseId = 'c6ac2b6d-e198-4ddb-b499-5503f42e1395';
const input = { actorId: 'original-actor', exerciseId, eventDate: '2026-07-26' };

function harness({ blockedStorage = false } = {}) {
  const rows = new Map();
  const storage = blockedStorage ? {
    getItem() { throw new Error('unavailable'); },
    setItem() { throw new Error('unavailable'); },
    removeItem() { throw new Error('unavailable'); },
  } : {
    getItem: key => rows.get(key) ?? null,
    setItem: (key, value) => rows.set(key, value),
    removeItem: key => rows.delete(key),
  };
  const calls = [];
  const responses = [];
  let nextId = 0;
  const request = async (url, options) => {
    calls.push({ url, ...options, body: JSON.parse(options.body) });
    const status = responses.shift();
    return status === 201 ? { status, error: null, data: { guardId: 'server-guard' } }
      : { status, error: { status }, data: null };
  };
  const open = () => createApi(request, { sessionStorage: storage }, () => 'https://padlhub.ru/seliger',
    { randomUUID: () => 'fixture-' + ++nextId }, 'fixture-tenant', false, input.eventDate);
  return { calls, responses, rows, open };
}

test('only a pre-write 401 retains the guard operation for the same actor after reauthentication', async () => {
  const h = harness();
  h.responses.push(401, 201, 201, 202);
  const rejected = await h.open()(input);
  assert.equal(rejected.status, 401);
  assert.equal(h.rows.size, 1);
  const differentActor = await h.open()({ ...input, actorId: 'another-actor' });
  assert.notEqual(differentActor.idempotencyKey, rejected.idempotencyKey);
  const resumed = await h.open()(input);
  assert.equal(resumed.idempotencyKey, rejected.idempotencyKey);
  assert.equal(resumed.data.guardId, 'server-guard');
  assert.equal(h.rows.size, 0);
  const unknown = await h.open()(input);
  assert.equal(unknown.status, 202);
  assert.equal(h.rows.size, 0);
  assert.equal(h.calls.length, 4);
  for (const call of h.calls) {
    assert.equal(call.url, 'https://padlhub.ru/seliger/lk/padel-day/guard');
    assert.equal(call.method, 'POST');
    assert.equal(call.retries, 0);
    assert.equal(call.auth, true);
    assert.deepEqual(Object.keys(call.body), ['exerciseId', 'eventDate', 'idempotencyKey']);
  }
});

test('an open Padel Day page preserves its pre-write retry when sessionStorage is blocked', async () => {
  const h = harness({ blockedStorage: true });
  h.responses.push(401, 201);
  const acquire = h.open();
  const rejected = await acquire(input);
  const resumed = await acquire(input);
  assert.equal(resumed.idempotencyKey, rejected.idempotencyKey);
  assert.equal(h.calls.length, 2);
});
