import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { composeLevelPadelDayGuard } from '../lib/levelPadelDayBookingSources.mjs';

const temp = mkdtempSync(join(tmpdir(), 'lk1-padel-day-level-'));
const fixturePath = join(temp, 'source.json');
let stock;
try {
  writeFileSync(fixturePath, JSON.stringify([{ id: 'mongo', type: 'mongodb4-client' }]));
  execFileSync(process.execPath, [fileURLToPath(new URL('../patch_nodered_padel_day_flow.mjs', import.meta.url))], {
    env: { ...process.env, NODERED_SOURCE_PATH: fixturePath,
      PADEL_DAY_IMPORT_PATH: join(temp, 'import.json'), PADEL_DAY_NODES_IMPORT_PATH: join(temp, 'nodes.json') },
  });
  stock = JSON.parse(readFileSync(fixturePath));
} finally {
  rmSync(temp, { recursive: true, force: true });
}
const candidate = composeLevelPadelDayGuard(stock);
const resolver = (flow, name) => new Function('msg', 'global', 'node', 'env',
  flow.find(node => node.id === 'pd5245_' + name).func);
const fixture = { mode: 'shadow', tenant: 'iSkq6G', token: 'synthetic-only-evaluator-credential',
  phone: '79990000000', clientId: 'fixture-player-1', browserBearer: 'Bearer fixture-user' };
const exercise = { id: 'c6ac2b6d-e198-4ddb-b499-5503f42e1395', direction: { id: 5245 }, type: { id: 1279 },
  timeFrom: '2026-07-26T17:00:00+03:00', clientsCount: 1, maxClientsCount: 4 };
const operationId = 'padel-day:' + exercise.id + ':1fb05a2a-a029-4af4-844a-4ce781253f99';
const profileUrl = 'https://api.vivacrm.ru/end-user/api/v1/iSkq6G/profile';
const exerciseUrl = 'https://api.vivacrm.ru/end-user/api/v1/iSkq6G/exercises/' + exercise.id;

function harness(mode, overrides = {}) {
  const audit = [];
  const env = { LK_TRAINING_LEVEL_MODE: mode, LK_TRAINING_LEVEL_CUP_ORIGIN: 'http://127.0.0.1:21001',
    LK_TRAINING_LEVEL_CUP_TOKEN: fixture.token, LK_TRAINING_LEVEL_GROUP_TYPE_IDS: '1279,1755',
    LK_TRAINING_LEVEL_VIVA_TENANT: fixture.tenant, ...overrides };
  const run = (flow, name, msg) => resolver(flow, name)(msg, {}, { warn: data => audit.push(data) },
    { get: key => env[key] });
  return { mode, audit, run, env };
}
function fixtureMessage() {
  return { _msgid: 'server-node-id-1', req: { headers: { authorization: fixture.browserBearer } },
    payload: { exerciseId: exercise.id, eventDate: '2026-07-26', idempotencyKey: operationId,
      clientId: 'claimed-by-browser', phone: 'claimed-by-browser' } };
}
function receive(msg, url, payload, patch = {}) {
  return Object.assign(msg, { statusCode: 200, responseUrl: url, redirectList: [], payload }, patch);
}
function beforeExercise(h, options = {}) {
  const msg = fixtureMessage();
  assert.ok(h.run(candidate, 'guard_prepare', msg)[0]);
  assert.equal(msg.url, profileUrl);
  receive(msg, profileUrl, { id: fixture.clientId, phone: fixture.phone, ...options.profile }, options.profileTransport);
  assert.ok(h.run(candidate, 'profile_resolve', msg)[0]);
  receive(msg, msg.url, { content: [] });
  assert.ok(h.run(candidate, 'bookings_resolve', msg)[0]);
  assert.equal(msg.url, exerciseUrl);
  return receive(msg, exerciseUrl, { ...exercise, ...options.exercise }, options.exerciseTransport);
}
function cupReply(msg, mode, patch = {}) {
  return receive(msg, msg.url, { schemaVersion: 2, requestId: msg.payload.requestId, tenantId: fixture.tenant,
    typeId: 1279, directionId: 5245, enforced: mode === 'enforce', shadow: mode === 'shadow',
    rule: { minLevel: 3, maxLevel: 4 }, decision: 'ALLOW', code: 'ELIGIBLE',
    retryable: false, evaluatedAt: '2026-07-26T13:00:00.000Z', ...patch });
}
function lockArgs(h, msg) {
  const adapted = h.run(candidate, 'lock_adapt', msg);
  const [query, update, options] = adapted.payload;
  assert.deepEqual(options, { upsert: true });
  const { guardId, expiresAt, updatedAt, ...stable } = update.$set;
  assert.match(guardId, /.+/);
  assert.equal(new Date(expiresAt).getTime() - updatedAt.getTime(), 5 * 60 * 1000);
  assert.equal(update.$setOnInsert.createdAt.getTime(), updatedAt.getTime());
  assert.equal(stable.idempotencyKey, operationId);
  assert.equal(stable.clientId, fixture.clientId);
  assert.equal(stable.status, 'LOCKED');
  assert.equal(stable.exerciseId, exercise.id);
  assert.deepEqual(query.$or.at(-1), { idempotencyKey: operationId });
  assert.equal(msg._levelPadelDayActor, undefined);
  assert.equal(msg._levelPadelDayRead, undefined);
  assert.doesNotMatch(JSON.stringify(adapted.payload), /token|phone|Bearer|claimed-by-browser/i);
  return { ...stable, lockId: query._id };
}

test('Padel Day composition changes the two checked guard nodes and preserves confirm and release', () => {
  const changed = stock.filter(node => candidate.find(row => row.id === node.id) !== node).map(node => node.id);
  assert.deepEqual(changed, ['pd5245_profile_resolve', 'pd5245_exercise_resolve']);
  const added = candidate.filter(node => !stock.some(row => row.id === node.id));
  assert.deepEqual(added.map(node => node.id), ['pd5245_level_evaluate', 'pd5245_level_evaluate_catch']);
  assert.deepEqual(added[1].scope, [added[0].id]);
  assert.equal(added[0].senderr, true);
  const bypass = [...stock, { id: 'unexpected', wires: [['pd5245_lock_mongo']] }];
  assert.throws(() => composeLevelPadelDayGuard(bypass), /guard ingress drift/);
  assert.throws(() => composeLevelPadelDayGuard(stock.map(node => node.id === 'pd5245_profile_resolve'
    ? { ...node, func: node.func + '\nreturn msg;' } : node)), /guard drift/);
});

test('Padel Day evaluates before LOCKED using provider actor, exact target and server-only authorization', () => {
  const h = harness('enforce');
  const msg = beforeExercise(h);
  assert.deepEqual(h.run(candidate, 'exercise_resolve', msg).map(Boolean), [false, false, true]);
  assert.deepEqual(msg.payload, { targetScope: 'DIRECTION', vivaTypeId: 1279, directionId: 5245, clientId: fixture.clientId,
    phone: fixture.phone, requestId: 'padel-day:server-node-id-1' });
  assert.deepEqual(msg.headers, { 'Content-Type': 'application/json',
    'x-cup-training-eligibility-token': fixture.token });
  assert.equal(msg.followRedirects, false);
  assert.equal(msg.maxRedirects, 0);
  assert.equal(msg.query, undefined);
  assert.equal(msg._levelPadelDayRead.operationId, operationId);
  assert.equal(msg.padelDay.authHeader, undefined);
  const out = h.run(candidate, 'exercise_resolve', cupReply(msg, 'enforce'));
  assert.deepEqual(out.map(Boolean), [true, false]);
  assert.equal(msg.headers, undefined);
  lockArgs(h, msg);
});

test('Padel Day SHADOW keeps OFF lock result on denial, process timeout and unavailable auth config', () => {
  const off = harness('off');
  const baseline = beforeExercise(off);
  assert.ok(off.run(stock, 'exercise_resolve', baseline)[0]);
  const expected = lockArgs(off, baseline);
  for (const scenario of ['deny', 'timeout', 'config', 'profile']) {
    const h = harness('shadow', scenario === 'config' ? { LK_TRAINING_LEVEL_CUP_TOKEN: '' } : {});
    const msg = beforeExercise(h, scenario === 'profile' ? { profile: { phone: undefined } } : {});
    let result = h.run(candidate, 'exercise_resolve', msg);
    if (scenario === 'deny' || scenario === 'timeout') {
      assert.deepEqual(result.map(Boolean), [false, false, true]);
      if (scenario === 'deny') cupReply(msg, 'shadow', { decision: 'DENY', code: 'OUT_OF_RANGE' });
      else msg.error = { message: 'fixture timeout', source: { id: 'pd5245_level_evaluate' } };
      result = h.run(candidate, 'exercise_resolve', msg);
    }
    assert.ok(result[0], scenario);
    assert.deepEqual(lockArgs(h, msg), expected);
    assert.equal(h.audit.length, 1);
    assert.doesNotMatch(JSON.stringify(h.audit), /token|phone|Bearer|fixture-player/i);
  }
});

test('Padel Day retains existing rejections and fences unproved actors and mismatched continuations', () => {
  const h = harness('enforce');
  const expired = fixtureMessage();
  assert.ok(h.run(candidate, 'guard_prepare', expired)[0]);
  assert.ok(h.run(candidate, 'profile_resolve', receive(expired, profileUrl, {}, { statusCode: 401 }))[1]);
  assert.equal(expired.statusCode, 401);
  for (const [options, code] of [
    [{ exercise: { clientsCount: 4 } }, 'PADEL_DAY_SLOT_FULL'],
    [{ profileTransport: { responseUrl: profileUrl + '?redirected=1' } }, 'PARTICIPATION_LEVEL_UNAVAILABLE'],
    [{ exerciseTransport: { redirectList: [{}] } }, 'PARTICIPATION_LEVEL_UNAVAILABLE'],
  ]) {
    const msg = beforeExercise(h, options);
    const out = h.run(candidate, 'exercise_resolve', msg);
    assert.deepEqual(out.slice(0, 3).map(Boolean), out.length === 2 ? [false, true] : [false, true, false]);
    assert.equal(msg.payload.code, code);
    assert.equal(msg.query, undefined);
  }
  for (const scenario of ['operation', 'actor', 'cup-redirect', 'denied']) {
    const msg = beforeExercise(h);
    assert.ok(h.run(candidate, 'exercise_resolve', msg)[2]);
    if (scenario === 'operation') msg.padelDay.idempotencyKey = 'wrong-operation';
    if (scenario === 'actor') msg.padelDay.clientId = 'wrong-player';
    cupReply(msg, 'enforce', scenario === 'denied' ? { decision: 'DENY', code: 'OUT_OF_RANGE' } : {});
    if (scenario === 'cup-redirect') msg.responseUrl = msg.url + '/wrong-location';
    assert.deepEqual(h.run(candidate, 'exercise_resolve', msg).map(Boolean), [false, true, false]);
    assert.equal(msg.statusCode, scenario === 'denied' ? 409 : 503);
    assert.equal(msg.query, undefined);
  }
});

test('Padel Day candidate pins the retained 147 writer and preserves all other existing nodes',
  { skip: !process.env.LK_LEVEL_PADEL_DAY_DISK_CAPTURE }, () => {
    const bytes = readFileSync(process.env.LK_LEVEL_PADEL_DAY_DISK_CAPTURE);
    assert.equal(createHash('sha256').update(bytes).digest('hex'),
      '4886a34263f7e1d953d8c7a0773042df74e923c491759e20c85bb4770d63101f');
    const source = JSON.parse(bytes);
    const result = composeLevelPadelDayGuard(source);
    assert.equal(result.length, 5870);
    const affected = new Set(['pd5245_profile_resolve', 'pd5245_exercise_resolve']);
    assert.deepEqual(result.slice(0, source.length).filter((node, at) => node !== source[at]).map(node => node.id),
      [...affected]);
  });
