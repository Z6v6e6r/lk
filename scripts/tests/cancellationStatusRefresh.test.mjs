import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { gameCancellationBegin, gameCancellationStep } from '../lib/gameCancellationReconciliation.mjs';

const route = new Function('gameCancellationStep', 'msg', 'global', 'env',
  readFileSync('scripts/nodered_organizer_handoff_nodes/fn_cancellation_status_route.js', 'utf8'));
const auth = 'https://kc.vivacrm.ru/realms/prod/protocol/openid-connect/token';
const token = (seconds = 300) => 'fixture.' + Buffer.from(JSON.stringify({
  exp: Math.floor(Date.now() / 1000) + seconds,
})).toString('base64url') + '.fixture';
const key = 'vivacrm_access_token';
const lock = 'vivacrm_token_refresh_owner';
function fixture(actorClientId = 'owner') {
  const values = new Map();
  const env = new Map(Object.entries({ VIVA_SERVICE_TOKEN_URL: auth, VIVA_SERVICE_CLIENT_ID: 'fixture',
    VIVA_SERVICE_USERNAME: 'example', VIVA_SERVICE_PASSWORD: 'synthetic-only' }));
  const msg = { _msgid: 'request', _gameCancellationStatus: gameCancellationBegin({ gameId: 'game', actorClientId }).state,
    payload: [{ id: 'game', status: 'PAID', organizer: { id: 'owner' }, booking: { bookingIds: ['booking'], vivaExerciseId: 'event' } }] };
  const run = () => route(gameCancellationStep, msg, values, env);
  const respond = (payload, extra = {}) => {
    Object.assign(msg, { statusCode: 200, responseUrl: msg.url, payload }, extra);
    return run();
  };
  return { values, env, msg, run, respond };
}

test('cold cache authenticates once, resumes the exact read and preserves another player', () => {
  const { values, msg, run, respond } = fixture();
  assert.equal(run()[0], msg);
  assert.equal(msg.url, auth);
  assert.equal(msg.method, 'POST');
  assert.equal(msg.followRedirects, false);
  const started = msg._gameCancellationStatus.startedAt;
  const fresh = token();
  assert.equal(respond({ access_token: fresh, expires_in: 300 })[0], msg);
  assert.equal(msg.method, 'GET');
  assert.equal(msg.url, 'https://api.vivacrm.ru/api/v1/clients/owner/bookings/booking');
  assert.equal(msg.payload, undefined);
  assert.equal(msg._gameCancellationStatus.startedAt, started);
  assert.equal(values.get(key), fresh);
  assert.equal(values.get(lock), null);
  const booking = { id: 'booking', clientId: 'owner', exerciseId: 'event', isCancelled: true };
  assert.equal(respond(booking)[0], msg);
  assert.equal(msg.method, 'GET');
  assert.match(msg.url, /exercises\/event\/bookings\?showCancelled=true/);
  const ports = respond({ content: [booking, { id: 'other', isCancelled: false }], last: true, totalElements: 2 });
  assert.equal(ports[1], null);
  assert.equal(ports[2].statusCode, 200);
  assert.equal(msg.payload.state, 'ACTIVE_REPLACEMENT');
});
test('fresh token bypasses OAuth, expired credentials and short cache deadlines refresh', () => {
  for (const [jwt, ttl, method] of [[token(), 300, 'GET'], [token(30), 300, 'POST'], [token(), 20, 'POST']]) {
    const { values, run } = fixture();
    values.set(key, jwt);
    values.set('vivacrm_token_expires_at', Date.now() + ttl * 1000);
    assert.equal(run()[0].method, method);
  }
  const denied = fixture('stranger');
  assert.equal(denied.run()[2].statusCode, 403);
  assert.equal(denied.values.size, 0);
});
test('auth failures cannot reach storage or expose credentials or release a foreign lock', () => {
  for (const scenario of ['redirect', 'stale', 'malformed', 'error', 'expired', 'short']) {
    const { values, run, respond } = fixture();
    run();
    if (scenario === 'stale') values.set(lock, 'other');
    const ports = respond({ access_token: scenario === 'malformed' ? token() + '\r\n' : token(scenario === 'expired' ? -1 : 300),
      expires_in: scenario === 'short' ? 5 : 300 }, { responseUrl: scenario === 'redirect' ? 'https://invalid.example/' : auth,
      statusCode: scenario === 'error' ? 500 : 200 });
    assert.equal(ports.filter(Boolean).length, 1);
    assert.equal(ports[2].statusCode, 503);
    assert.equal(ports[2].payload.state, 'UNVERIFIED');
    assert.doesNotMatch(JSON.stringify(ports), /fixture|synthetic-only/);
    assert.equal(values.get(key), undefined);
    assert.equal(values.get(lock), scenario === 'stale' ? 'other' : null);
  }
  const busy = fixture();
  busy.values.set('vivacrm_token_refresh_lock_until', Date.now() + 10000);
  assert.equal(busy.run()[2].payload.code, 'VIVA_SERVICE_TOKEN_REFRESH_IN_PROGRESS');
  const unsafe = fixture();
  unsafe.env.set('VIVA_SERVICE_TOKEN_URL', 'https://invalid.example/');
  assert.equal(unsafe.run()[2].payload.code, 'VIVA_SERVICE_AUTH_NOT_CONFIGURED');
});
test('status POST retries once only on bound transient failure in the same session', async () => {
  const source = readFileSync('src/utils/apiClient.ts', 'utf8');
  const body = source.slice(source.indexOf('export async function apiReconcilePadelGameCancellation'),
    source.indexOf('export async function apiLeavePadelGameAsCurrentUser'));
  const load = new Function('request', 'readAuthToken', 'getServ2Origin', 'setTimeout',
    stripTypeScriptTypes(body).replace(/^export /, '') + ';return apiReconcilePadelGameCancellation;');
  for (const [code, id, changed, expected] of [['CANCELLATION_READ_UNAVAILABLE', 'game', false, 2],
    ['VIVA_SERVICE_TOKEN_REFRESH_IN_PROGRESS', 'game', true, 1], ['GAME_CHANGED', 'game', false, 1],
    ['VIVA_SERVICE_AUTH_UNAVAILABLE', 'other', false, 1]]) {
    let calls = 0, session = 'first';
    const check = load(async (url, opts) => {
      assert.equal(url, '/lk/games/game/cancellation/status');
      assert.equal(opts.retries, 0);
      calls++;
      return { status: 503, error: { raw: { gameId: id, code, state: 'UNVERIFIED' } } };
    }, () => session, () => '', resolve => { if (changed) session = 'second'; resolve(); });
    await check('game');
    assert.equal(calls, expected);
  }
});
