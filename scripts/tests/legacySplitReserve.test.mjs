import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { withSplitSeat } from '../lib/legacySplitReserveSource.mjs';
import { composeGameQuarterRelease } from '../lib/gameQuarterRelease.mjs';
import { canonicalViewerId, liveReservations, heldByOthers, rosterViewer } from '../../src/utils/legacyRosterViewer.ts';

const flags = {
  PADLHUB_LEGACY_ROSTER_BRIDGE_ENABLED: 'true',
  PADLHUB_PLATFORM_INTERNAL_API_BASE_URL: 'http://127.0.0.1:3000/internal/api/v1',
  PADLHUB_PLATFORM_TENANT_KEY: 'test',
  PADLHUB_LEGACY_ROSTER_TOKEN: 'x'.repeat(40),
};
function handler(source, phase) {
  const fn = new Function('msg', 'env', withSplitSeat(source, phase));
  return msg => fn(msg, { get: key => flags[key] });
}
const prepare = handler(`
  msg._splitCtx = { action:'join', gameId:'game', exerciseId:'exercise', clientPhone:'7'.padEnd(11,'1'),
    clientId:'client', paymentRef:'ref' };
  msg.headers = { Accept:'application/json' };
  msg.url = 'https://example.invalid/profile';
  return [msg];`, 'prepare');
const router = handler('return [null,msg,msg];', 'router');
const reservationId = randomUUID();
const expiresAt = new Date(Date.now() + 180000).toISOString();
const req = { headers: { authorization: 'Bearer fixture' } };
function claim() {
  const [http] = prepare({ req, _splitJoinBody: { reservationId, deadlineAt: '2099-01-01' } });
  assert.equal(http.payload.command, 'SPLIT_CHECKOUT');
  assert.equal(http.payload.reservationId, reservationId);
  assert.equal(http.followRedirects, false);
  return { ...http, statusCode: 200, payload: { reservationId, expiresAt, stage: 'CLAIMED' } };
}

test('seat command cannot be forged via the public roster bridge', () => {
  const fn = new Function('msg', 'env', readFileSync('scripts/nodered_games_nodes/fn_legacy_roster_bridge_prepare.js', 'utf8'));
  const invoke = command => fn({ req: { params: { gameId: 'game' }, headers: {
    ...req.headers, 'idempotency-key': randomUUID(),
  } }, payload: { command } }, { get: key => flags[key] });
  assert.equal(invoke('SPLIT_CHECKOUT')[1].statusCode, 400);
  assert.equal(invoke('MY_ROSTER')[0].payload.command, 'MY_ROSTER');
});

test('missing, expired, wrong and unverified seats cannot start checkout', () => {
  assert.equal(prepare({ req, _splitJoinBody: {} })[1].statusCode, 409);
  for (const change of [{ reservationId: randomUUID() }, { expiresAt: '2000-01-01' }, { stage: 'BOUND' }]) {
    const m = claim();
    Object.assign(m.payload, change);
    assert.equal(router(m)[1].statusCode, 409);
  }
  assert.equal(router({ ...claim(), statusCode: 503 })[1].statusCode, 409);
});

for (const card of [false, true]) test('binds only the actual ' + (card ? 'card payment' : 'subscription visit'), () => {
  const [m] = router(claim());
  assert.equal(m._splitCtx.deadlineAt, expiresAt);
  assert.equal(m._splitCtx.operationId, reservationId);
  assert.deepEqual(m.headers, { Accept: 'application/json' });
  assert.equal(m.url, 'https://example.invalid/profile');
  m.payload = { paymentRef: 'ref', selectedPaymentMode: 'subscription', bookingId: 'booking',
    toPayMinor: card ? 20000 : 0, transactionId: card ? 'txn' : null,
    paymentUrl: card ? 'https://example.invalid/pay' : null };
  m.statusCode = 201;
  const [bind] = router(m);
  assert.equal(bind.payload.result.operationType, card ? 'TRANSACTION' : 'SUBSCRIPTION_BOOKING');
  assert.equal(bind.payload.result.operationId, card ? 'txn' : 'booking');
  assert.equal(router({ ...structuredClone(bind), statusCode: 409 })[1].statusCode, 409);
  const [, done] = router({ ...bind, statusCode: 200, payload: { reservationId, stage: 'BOUND', expiresAt } });
  assert.equal(done.statusCode, 201);
  assert.equal(done.payload.deadlineAt, expiresAt);
  assert.equal(done.headers['X-Phub-Legacy-Roster-Token'], undefined);
});

test('viewer identity never serializes and only live seats of other players count', () => {
  const game = { metadata: { canonicalRosterProjection: { reservations: { user: reservationId },
    reservationDeadlines: { user: expiresAt } } }, [rosterViewer]: { userId: 'user', clientId: 'viewer' } };
  assert.equal(canonicalViewerId({ ...game }, 'viewer'), 'user');
  assert.equal(canonicalViewerId(game, 'other'), null);
  assert.equal(JSON.stringify(game).includes('viewer'), false);
  assert.equal(heldByOthers(game, 'viewer'), 0);
  assert.equal(heldByOthers(game, 'other'), 1);
  assert.equal(liveReservations(game, Date.parse(expiresAt)).size, 0);
  game.metadata.splitPayment = { payments: [{ status: 'PAYMENT_PENDING', reservationId, deadlineAt: expiresAt }] };
  assert.equal(heldByOthers(game, 'other'), 0);
});

test('a different Node-RED graph is never accepted', () => {
  assert.throws(() => composeGameQuarterRelease(Buffer.from('[]')), /graph drift/);
});
test('rehearses the exact reviewed graph and changes functions only',
  { skip: !process.env.LK1_QUARTER_SNAPSHOT }, () => {
    const source = readFileSync(process.env.LK1_QUARTER_SNAPSHOT);
    const { candidateBytes, contract } = composeGameQuarterRelease(source);
    assert.equal(contract.allowedChanges.length, 8);
    const original = JSON.parse(source);
    const reverted = JSON.parse(candidateBytes);
    for (const { id, fields } of contract.allowedChanges) {
      assert.deepEqual(fields, ['func']);
      reverted.find(n => n.id === id).func = original.find(n => n.id === id).func;
    }
    assert.deepEqual(reverted, original);
  });

test('pending or copied error responses cannot bind or disclose upstream credentials', () => {
  for (const statusCode of [202, 409]) {
    const [m] = router(claim());
    m.headers = { Authorization: 'Bearer fixture' };
    m.statusCode = 200;
    m.payload = { bookingId: 'stale', transactionId: 'stale', toPayMinor: 1200 };
    const copy = handler('return [null,{...msg,statusCode:' + statusCode + ',payload:{code:"pending"}}];', 'router');
    const [dispatch, result] = copy(m);
    assert.equal(dispatch, null);
    assert.equal(result.statusCode, statusCode);
    assert.equal(result.headers.Authorization, undefined);
  }
});

test('verified viewer readback can recover a bound checkout without sharing it in game JSON', async () => {
  const { dispatchedSeat, parseDispatched } = await import('../../src/utils/legacyRosterViewer.ts');
  const fn = new Function('msg', 'env', readFileSync('scripts/nodered_games_nodes/fn_legacy_roster_bridge_response.js', 'utf8'));
  const checkout = { operationId: 'tx', bookingId: 'book', operationType: 'TRANSACTION' };
  const [, response] = fn({
    _legacyRosterBridge: { command: 'MY_ROSTER', gameId: 'g' }, statusCode: 200,
    payload: { legacyGameId: 'g', clientId: 'viva', userId: 'canonical', dispatched: {
      reservationId, expiresAt, checkout: { ...checkout, paymentUrl: 'https://example.invalid' },
    } },
  });
  assert.equal(response.headers['Cache-Control'], 'no-store');
  assert.deepEqual(response.payload.dispatched.checkout, checkout);
  const game = { [rosterViewer]: { ...response.payload, dispatched: parseDispatched(response.payload.dispatched) } };
  assert.deepEqual(dispatchedSeat(game, 'viva').checkout, checkout);
  assert.equal(dispatchedSeat(game, 'other'), null);
  assert.equal(JSON.stringify(game), '{}');
});

test('a different HUB operation cannot take precedence over the reserved seat', () => {
  const request = key => ({ req: { headers: { ...req.headers, 'idempotency-key': key },
    query: { operationId: reservationId } }, _splitJoinBody: { reservationId } });
  assert.equal(prepare(request(randomUUID()))[1].statusCode, 409);
  assert.equal(prepare(request(reservationId))[0].payload.reservationId, reservationId);
});

test('subscription requests without a HUB key stop before dispatch', () => {
  const run = handler(`msg._splitCtx = { action:'join', paymentMode:'subscription', gameId:'game',
    clientId:'client', clientPhone:'7'.padEnd(11,'1'), paymentRef:'ref', exerciseId:'exercise' };
    return [msg];`, 'prepare');
  assert.equal(run({ req, _splitJoinBody: { reservationId } })[1].statusCode, 409);
  assert.equal(run({ req: { ...req, query: { operationId: reservationId } },
    _splitJoinBody: { reservationId } })[0].payload.command, 'SPLIT_CHECKOUT');
});
