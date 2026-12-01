import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import readline from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const require = createRequire(join(process.env.R3_TEST_DEPS, 'package.json'));
const { MongoClient } = require('mongodb');
assert.equal(new URL(process.env.R3_TEST_MONGO).hostname, '127.0.0.1');
const scratch = await mkdtemp(join(tmpdir(), 'ecp13-rehearsal-'));
const graphSha256 = createHash('sha256').update(await readFile(process.env.R3_TEST_GRAPH)).digest('hex');
const mongo = new MongoClient(process.env.R3_TEST_MONGO, { serverSelectionTimeoutMS: 5000 });
const db = mongo.db('ecp13_fixture_' + randomUUID().replaceAll('-', ''));
const games = db.collection('lk_games');
const operations = db.collection('lk_game_leave_operations');
const actor = '41111111-1111-4111-8111-111111111111';
const exercise = '42222222-2222-4222-8222-222222222222';
const originalBooking = '43333333-3333-4333-8333-333333333333';
const successorBooking = '44444444-4444-4444-8444-444444444444';
const subscription = '45555555-5555-4555-8555-555555555555';
const productId = '46666666-6666-4666-8666-666666666666';
const studioId = '47777777-7777-4777-8777-777777777777';
const roomId = '48888888-8888-4888-8888-888888888888';
const exerciseDetail = { id: exercise, timeFrom: '2027-01-21T19:00:00+03:00', timeTo: '2027-01-21T20:00:00+03:00',
  direction: { id: 4588 }, type: { id: 1613 }, studio: { id: studioId }, studioId, room: { id: roomId }, status: 'ACTIVE', cost: 120000 };
const gameId = 'synthetic-game';
const phone = '+12025550144';
const providerEvents = [];
const spawned = new Set();
const runtimeEvents = [];
let bookings = [{ id: originalBooking, clientId: actor, exerciseId: exercise, status: 'ACTIVE' }];
let debits = 0;
let cancellations = 0;
const provider = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const method = req.method;
  const path = url.pathname;
  providerEvents.push({ path, method });
  function respond(code, data) {
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  }
  if (path.endsWith('/profile')) {
    if (req.headers.authorization !== 'Bearer fixture-actor-token') return respond(401, {});
    return respond(200, { id: actor, phone, firstName: 'Synthetic' });
  }
  if (path.endsWith('/bookings/history')) return respond(200, bookings.filter(b => b.status === 'CANCELLED'));
  if (path.endsWith('/bookings') && method === 'GET') {
    const history = url.searchParams.get('showCancelled') === 'true';
    return respond(200, bookings.filter(b => history || b.status === 'ACTIVE'));
  }
  if (path.endsWith('/' + originalBooking + '/cancel') && method === 'GET') {
    return respond(200, { cancellationOptions: { cancellationOnly: { available: true } } });
  }
  if (path.endsWith('/' + originalBooking) && method === 'DELETE') {
    if (bookings[0].status === 'ACTIVE') {
      bookings[0].status = 'CANCELLED';
      cancellations++;
    }
    return respond(200, bookings[0]);
  }
  const owned = { clientSubscriptionId: subscription, id: subscription, subscriptionId: subscription,
    clientId: actor, productId, product: { id: productId, name: 'Synthetic ordinary pass' },
    visitsLeft: 5 - debits, active: true, status: 'ACTIVE', bookings: [],
    purchaseDate: '2026-01-01', activationDate: '2026-01-01', expirationDate: '2027-12-01' };
  if (path.endsWith('/subscriptions') && method === 'GET') {
    return respond(200, { content: [owned], totalElements: 1, totalPages: 1, number: 0, last: true });
  }
  if (path.endsWith('/subscriptions/' + subscription) && method === 'GET') return respond(200, owned);
  if (path.endsWith('/exercises/' + exercise) && method === 'GET') {
    return respond(200, { ...exerciseDetail, availableClientSubscriptions: [owned] });
  }
  if (path.endsWith('/exercises/' + exercise + '/bookings') && method === 'POST') {
    const body = JSON.parse((await new Promise(resolve => {
      let body = ''; req.on('data', chunk => body += chunk); req.on('end', () => resolve(body));
    })) || '{}');
    bookings.push({ id: successorBooking, clientId: actor, exerciseId: exercise, status: 'ACTIVE',
      clientSubscriptionId: subscription, count: body.count || 1, spot: 2, paymentType: 'SUBSCRIPTION',
      client: { id: actor, phone }, exercise: exerciseDetail, timeFrom: exerciseDetail.timeFrom, timeTo: exerciseDetail.timeTo,
      direction: exerciseDetail.direction, type: exerciseDetail.type });
    debits++;
    return respond(200, bookings.at(-1));
  }
  if (path.endsWith('/split-payment-promo')) return respond(200, { enabled: false });
  return respond(404, { code: 'UNCONFIGURED_SYNTHETIC_ROUTE' });
});
provider.listen(0, '127.0.0.1');
await once(provider, 'listening');
const providerOrigin = `http://127.0.0.1:${provider.address().port}`;

async function start(dropAck) {
  const child = spawn(process.execPath, [fileURLToPath(new URL('./r3NativeHttpRuntime.mjs', import.meta.url))], { env: {
    ...process.env, R3_TEST_PROVIDER: providerOrigin, R3_TEST_DB: db.databaseName, R3_TEST_RUNTIME_DIR: scratch, R3_DROP_ACK_NODE: dropAck || '',
  }, stdio: ['ignore', 'pipe', 'pipe'] });
  const done = once(child, 'close');
  spawned.add(child);
  child.on('close', () => spawned.delete(child));
  child.stderr.on('data', value => { runtimeEvents.push({ stderr: String(value).slice(0, 1000) }); });
  let ready;
  const seen = new Promise(resolve => { ready = resolve; });
  for (const stream of [child.stdout]) {
    readline.createInterface({ input: stream }).on('line', line => {
      try {
        const info = JSON.parse(line);
        runtimeEvents.push(info);
        if (info.origin) ready(info);
      } catch {
        runtimeEvents.push({ runtime: line.slice(0, 1000) });
      }
    });
  }
  const info = await Promise.race([seen, done.then(status => { throw Error('Node-RED failed before readiness ' + status.join('/')); }),
    sleep(12000, null, { ref: false }).then(() => { throw Error('Node-RED startup timed out'); })]);
  for (let attempt = 0; attempt < 50; attempt++) {
    const response = await fetch(info.origin + '/lk/games/readiness/split/leave', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(1000),
    });
    const body = await response.text();
    if (response.status === 401) return { ...info, child, done };
    if (response.status !== 404) throw Error(`Readiness HTTP ${response.status} ${body}`);
    await sleep(100);
  }
  throw Error('Native LEFT HTTP did not register');
}

const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer fixture-actor-token' };
function call(origin, suffix, body, key, method = 'POST') {
  return fetch(`${origin}/lk/games/${gameId}${suffix}`, { method,
    headers: { ...headers, 'Idempotency-Key': key }, body: JSON.stringify(body), signal: AbortSignal.timeout(6000) });
}

try {
  await games.insertOne({ id: gameId, revision: 1, updatedAt: new Date().toISOString(), status: 'PAID',
    organizer: { id: 'synthetic-organizer' }, participants: [{ id: actor, phone, membershipId: 'original-generation' }], waitlist: [],
    booking: { exerciseId: exercise, date: '2027-01-21', timeFrom: '19:00', timeTo: '20:00',
      studioId, roomId, masterServiceId: 'synthetic-master', subServiceIds: ['synthetic-service'] },
    metadata: { splitPayment: { enabled: true, vivaExerciseId: exercise, shareAmount: 1200, payments: [] } } });
  const first = await start('lk_split_leave_operation_done_update_20260801');
  await assert.rejects(async () => {
    const firstResponse = await call(first.origin, '/split/leave', { refundMethod: 'NONE' }, 'original-left-key');
    throw new Error('Unexpected HTTP ' + firstResponse.status + ' ' + await firstResponse.text());
  }, error => !String(error.message).startsWith('Unexpected HTTP'));
  const killed = await first.done;
  assert.equal(killed[1], 'SIGKILL');
  const terminal = await operations.findOne({ state: 'DONE' });
  assert.ok(terminal);
  assert.equal(terminal.nativeHistoryBinding.bookingId, originalBooking);
  assert.equal((await games.findOne({ id: gameId })).membershipMutation.operationKey, terminal._id);
  assert.equal(cancellations, 1);

  const second = await start();
  assert.notEqual(first.pid, second.pid);
  const joinBody = { exerciseId: exercise, clientPhone: phone, clientId: actor, clientSubscriptionId: subscription,
    paymentMode: 'subscription', paymentRef: 'native-successor-join', operationId: 'native-successor-join' };
  const effectsBefore = providerEvents.length;
  const pending = await call(second.origin, '/split/join', joinBody, 'native-successor-join');
  assert.equal(pending.status, 409, await pending.text());
  assert.equal(providerEvents.length, effectsBefore);
  let game;
  for (let attempt = 0; attempt < 120; attempt++) {
    game = await games.findOne({ id: gameId });
    if (!game.membershipMutation) break;
    await sleep(100);
  }
  assert.equal(game.membershipMutation, undefined, 'automatic fence recovery must finish before foreground LEFT');
  assert.deepEqual(game.participants, []);
  assert.deepEqual(game.canonicalRosterClosedBookingIds, [originalBooking]);
  const replay = await call(second.origin, '/split/leave', { refundMethod: 'NONE' }, 'new-left-key');
  const replayBody = await replay.json();
  assert.equal(replay.status, 200, JSON.stringify(replayBody));
  assert.equal(replayBody.operationId, terminal.operationId);
  assert.equal(cancellations, 1);
  const stale = await call(second.origin, '', { expectedUpdatedAt: game.updatedAt,
    participants: [{ id: actor, phone }], metadata: { splitPayment: { payments: [{ clientId: actor, bookingId: originalBooking, status: 'PAID' }] } },
  }, 'old-join-key', 'PATCH');
  assert.equal(stale.status, 409, await stale.text());

  const joined = await call(second.origin, '/split/join', joinBody, 'native-successor-join');
  const body = await joined.json();
  assert.equal(joined.status, 201, JSON.stringify(body));
  assert.equal(debits, 1);
  assert.equal(body.bookingId, successorBooking);
  assert.equal(body.subscriptionVisitCount, 1);
  const joinReplay = await call(second.origin, '/split/join', joinBody, 'native-successor-join');
  const replayed = await joinReplay.json();
  assert.ok([200, 201].includes(joinReplay.status), JSON.stringify(replayed));
  assert.equal(replayed.bookingId, successorBooking);
  assert.equal(debits, 1);
  assert.equal(cancellations, 1);
  const admitted = await call(second.origin, '', { expectedUpdatedAt: game.updatedAt,
    participants: [{ id: actor, phone, membershipId: 'successor-generation' }],
    metadata: { splitPayment: { payments: [{ clientId: actor, bookingId: successorBooking,
      clientSubscriptionId: subscription, subscriptionVisitCount: 1, status: 'PAID' }] } },
  }, 'successor-roster-key', 'PATCH');
  assert.equal(admitted.status, 200, await admitted.text());
  const finalGame = await games.findOne({ id: gameId });
  assert.equal(finalGame.participants.length, 1);
  assert.equal(finalGame.metadata.splitPayment.payments[0].bookingId, successorBooking);
  assert.deepEqual(finalGame.canonicalRosterClosedBookingIds, [originalBooking]);
  console.log(JSON.stringify({ verdict: 'PASS', graphSha256, nodeRed: require('node-red/package.json').version,
    osProcessRestart: first.pid !== second.pid, lostDoneAck: true, noForegroundLeaveBeforeRecovery: true,
    pendingJoinHttp: pending.status, replayLeftHttp: replay.status, staleRosterHttp: stale.status,
    successorJoinHttp: joined.status, successorJoinReplayHttp: joinReplay.status, successorRosterHttp: admitted.status,
    cancellations, subscriptionDebits: debits, runtimeEvents, providerEvents }, null, 2));
} catch (error) {
  console.error(JSON.stringify({ runtimeEvents, providerEvents, cancellations, debits }, null, 2));
  throw error;
} finally {
  for (const child of spawned) child.kill('SIGTERM');
  await Promise.all([...spawned].map(child => once(child, 'close')));
  await db.dropDatabase();
  await mongo.close();
  provider.closeAllConnections();
  await new Promise(resolve => provider.close(resolve));
  await rm(scratch, { recursive: true, force: true });
}
