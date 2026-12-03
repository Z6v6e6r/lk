import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { MongoClient } from 'mongodb';
import { patchLevelSplitRouter } from '../lib/levelGameBookingSources.mjs';
import { composeLevelGamePreviewCandidate, LEVEL_GAME_PREVIEW_ROUTE } from '../prepare_level_game_preview_candidate.mjs';

const [lab, redPackage, mongoNodePackage, cupRoot, mongoPort, expectedCupSha] = process.argv.slice(2);
assert.ok([lab, redPackage, mongoNodePackage, cupRoot].every(value => value && path.isAbsolute(value)));
assert.match(mongoPort ?? '', /^\d{2,5}$/);
assert.ok(process.env.LK_PREVIEW_FIXTURE_MONGO_ADMIN_PASSWORD);
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const cupRequire = createRequire(path.join(cupRoot, 'package.json'));
assert.match(expectedCupSha ?? '', /^[a-f0-9]{40}$/);
const commitAt = cwd => execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
const cupSha = commitAt(cupRoot);
assert.equal(cupSha, expectedCupSha);
const require = createRequire(path.join(redPackage, 'package.json'));
const red = require(redPackage);
const express = require('express');
cupRequire('reflect-metadata');
const { Module, ValidationPipe } = cupRequire('@nestjs/common');
const { NestFactory } = cupRequire('@nestjs/core');
const { GameEligibilityController } = cupRequire('./dist/training-restrictions/game-eligibility.controller');
const { GameRestrictionsService } = cupRequire('./dist/game-restrictions/game-restrictions.service');
const { GAME_RESTRICTIONS_SETTINGS_ID } = cupRequire('./dist/game-restrictions/game-restrictions.types');
const { PlayerRatingsService } = cupRequire('./dist/player-ratings/player-ratings.service');

const suffix = randomUUID().replaceAll('-', '');
const dbName = 'lk_preview_' + suffix;
const tenantKey = 'synthetic-platform';
const tenantId = 'synthetic-viva';
const adapterToken = randomUUID();
const rosterToken = randomUUID();
const inviteId = randomUUID();
const expiredInviteId = randomUUID();
const acceptedSeat = randomUUID();
const password = randomUUID();
const readUser = 'preview-reader';
const host = '127.0.0.1:' + mongoPort;
const readerUri = 'mongodb://' + readUser + ':' + password + '@' + host + '/' + dbName + '?directConnection=true';
const admin = new MongoClient('mongodb://fixtureRoot:' + encodeURIComponent(process.env.LK_PREVIEW_FIXTURE_MONGO_ADMIN_PASSWORD)
  + '@' + host + '/admin?directConnection=true&serverSelectionTimeoutMS=5000');
const reader = new MongoClient(readerUri, { appName: 'preview-cup-fixture', serverSelectionTimeoutMS: 5000 });
const db = admin.db(dbName);
const reads = reader.db(dbName);
const actors = Object.fromEntries(['inside', 'lower', 'upper', 'outside', 'invitee', 'outsider'].map((name, index) => [
  name, { id: name, phone: '7999000000' + (index + 1), token: randomUUID(), level: [2, 1.25, 2.75, 2.75001, 2, 2][index] },
]));
const games = 'lk_games';
const operations = 'lk_subscription_daily_booking_ops';
const settings = 'cup_fixture_settings';
const ratings = 'cup_fixture_ratings';
const organizer = 'original-organizer';
const individual = { schemaVersion: 1, minLevel: 1.5, maxLevel: 2.5 };

function fixtureGame(gameId, isPrivate, options = {}) {
  const settings = options.historical ? { minRating: '1.5', maxRating: '2.5' }
    : { levelRestriction: individual };
  return { id: gameId, tenantKey, status: 'PAID', ...(options.historical ? {} : { revision: 3 }),
    organizer: { id: organizer, ratingNumeric: 6 },
    settings: { ...settings, isPrivate }, invitedPhones: isPrivate ? [actors.invitee.phone] : [],
    participants: [{ id: 'existing-player', status: 'CONFIRMED' }],
    booking: { exerciseId: 'fixture-exercise', studioId: 'fixture-studio', roomId: 'fixture-room' },
    payment: { paid: true } };
}

Object.assign(process.env, {
  PADLHUB_PLATFORM_TENANT_KEY: tenantKey, LK_GAME_LEVEL_VIVA_TENANT: tenantId, VIVA_TENANT_ID: tenantId, VIVA_TENANT_KEY: tenantId,
  LK_GAME_LEVEL_PREVIEW_ACL_AUTHORITY: 'lk-games-verified-writers-v1',
  LK_GAME_LEVEL_CUP_TOKEN: adapterToken, GAME_ELIGIBILITY_INTEGRATION_TOKEN: adapterToken,
});
const profilePath = '/end-user/api/v1/' + tenantId + '/profile';
const evaluatePath = '/api/internal/game-eligibility/evaluate';
const profileCalls = [];
const admissionCalls = [];
const cupCalls = [];
const ratingCalls = [];
const policyChanges = [];
const profile = createServer((req, res) => {
  profileCalls.push({ method: req.method, path: req.url, cupToken: Boolean(req.headers['x-cup-game-eligibility-token']),
    cookie: Boolean(req.headers.cookie) });
  const actor = Object.values(actors).find(value => 'Bearer ' + value.token === req.headers.authorization);
  const status = req.method !== 'GET' || req.url !== profilePath ? 405 : actor ? 200 : 401;
  res.writeHead(status, { 'Content-Type': 'application/json', 'Set-Cookie': 'fixture-profile=unforwarded' });
  res.end(JSON.stringify(actor && status === 200 ? { data: { id: actor.id, phone: actor.phone } } : {}));
});
const roster = createServer(async (req, res) => {
  const raw = [];
  for await (const chunk of req) raw.push(chunk);
  const command = JSON.parse(Buffer.concat(raw));
  const actor = Object.values(actors).find(value => 'Bearer ' + value.token === req.headers.authorization);
  const match = /^\/internal\/api\/v1\/synthetic-platform\/legacy-games\/([a-z]+)\/roster-commands$/.exec(req.url);
  if (!actor || !match || req.method !== 'POST' || req.headers['x-phub-legacy-roster-token'] !== rosterToken
    || command.command !== 'READ_OWN_GAME_ADMISSION' || command.clientId !== actor.id || req.headers.cookie) {
    res.writeHead(403).end('{}');
    return;
  }
  admissionCalls.push({ command: command.command, kind: command.reservationId ? 'reservation' : 'invitation' });
  const valid = actor.id === 'outside' && match[1] === 'public'
    && (command.reservationId ? command.reservationId === acceptedSeat : command.invitationId === inviteId);
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ valid, clientId: actor.id, legacyGameId: match[1], tenantKey,
    invitationId: command.invitationId ?? null, reservationId: command.reservationId ?? null }));
});
const web = express();
const lk = createServer(web);
let cup;
let redStarted = false;
let cupClosed = false;
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const close = server => new Promise(resolve => server.close(resolve));
const origin = server => 'http://127.0.0.1:' + server.address().port;

function setPolicy(mode, revision, lowerOffset = 1, upperOffset = 1) {
  policyChanges.push({ mode, revision, lowerOffset, upperOffset, owner: 'fixture-admin' });
  return db.collection(settings).replaceOne({ _id: GAME_RESTRICTIONS_SETTINGS_ID },
    { _id: GAME_RESTRICTIONS_SETTINGS_ID, schemaVersion: 1, mode, revision, corridor: { lowerOffset, upperOffset } },
    { upsert: true });
}

try {
  await Promise.all([admin.connect(), listen(profile), listen(roster), listen(lk)]);
  const fixtures = [fixtureGame('public', false), fixtureGame('private', true),
    fixtureGame('history', false, { historical: true }),
    { ...fixtureGame('unrestricted', false), settings: { levelRestriction: null } },
    { ...fixtureGame('invalid-rule', false), settings: { levelRestriction: { minLevel: 4 } } }];
  await db.collection(games).insertMany(fixtures);
  await db.collection(operations).insertOne({ state: 'CONFIRMED', operationId: 'original-accepted' });
  await db.collection(ratings).insertMany(Object.values(actors).map(({ id, phone, level }) => ({ id, phone, ratingNumeric: level })));
  await setPolicy('ENFORCE', 1, 0.25, 0.25);
  await db.command({ createUser: readUser, pwd: password, roles: [{ role: 'read', db: dbName }] });
  await db.command({ profile: 2 });
  await reader.connect();
  assert.equal((await reads.collection(games).findOne({ id: 'public' })).revision, 3);

  const restrictionService = new GameRestrictionsService({
    connect: () => reader.connect(),
    getSettings: () => reads.collection(settings).findOne({ _id: GAME_RESTRICTIONS_SETTINGS_ID }),
  });
  const ratingsPort = { resolveCanonicalLevelByIdentity: ({ clientId, phone }) => {
    ratingCalls.push({ clientId, profileBound: actors[clientId]?.phone === phone });
    return reads.collection(ratings).findOne({ id: clientId, phone });
  } };
  class FixtureModule {}
  Module({ controllers: [GameEligibilityController], providers: [
    { provide: GameRestrictionsService, useValue: restrictionService },
    { provide: PlayerRatingsService, useValue: ratingsPort },
  ] })(FixtureModule);
  cup = await NestFactory.create(FixtureModule, { logger: false, abortOnError: false });
  cup.use((req, res, next) => {
    res.on('finish', () => cupCalls.push({ method: req.method, path: req.path, status: res.statusCode,
      adapterAuthenticated: req.headers['x-cup-game-eligibility-token'] === adapterToken,
      incomingCredentials: Boolean(req.headers.authorization || req.headers.cookie), keys: Object.keys(req.body ?? {}).sort(),
      input: { ...req.body, phone: undefined } }));
    next();
  });
  cup.setGlobalPrefix('api');
  cup.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  await cup.listen(0, '127.0.0.1');
  process.env.LK_GAME_LEVEL_CUP_ORIGIN = origin(cup.getHttpServer());
  process.env.LK_GAME_LEVEL_VIVA_FIXTURE_ORIGIN = origin(profile);
  process.env.PADLHUB_PLATFORM_INTERNAL_API_BASE_URL = origin(roster) + '/internal/api/v1';
  process.env.PADLHUB_LEGACY_ROSTER_TOKEN = rosterToken;

  const base = [{ id: 'canonical-tab', type: 'tab', label: 'Fixture inputs', disabled: false },
    { id: 'fixture-db', type: 'mongodb4-client', name: 'Disposable read-only DB',
      uriTabActive: 'tab-uri-advanced', uri: readerUri, dbName, appName: 'preview-nodered-fixture', connectTimeoutMS: '2000' },
    ...[[games, 'canonical-game-read'], [operations, 'canonical-op-read']].map(([collection, id]) => ({
      id, collection, type: 'mongodb4', z: 'canonical-tab', clientNode: 'fixture-db',
      mode: 'collection', operation: 'find', output: 'toArray', wires: [[]],
    }))];
  const pins = { graphSha256: digest(base), gameFindId: 'canonical-game-read', operationFindId: 'canonical-op-read' };
  const full = composeLevelGamePreviewCandidate(base, pins);
  assert.deepEqual(full.slice(0, base.length), base);
  assert.throws(() => composeLevelGamePreviewCandidate(full, pins), /graph drift/);
  const graph = [base[1], ...full.slice(base.length)];
  assert.ok(graph.filter(node => node.type === 'mongodb4').every(node => node.operation === 'find'));
  assert.ok(graph.every(node => !['inject', 'debug', 'link out'].includes(node.type)));
  const userDir = path.join(lab, 'red-' + suffix);
  await mkdir(path.join(userDir, 'node_modules'), { recursive: true, mode: 0o700 });
  await symlink(mongoNodePackage, path.join(userDir, 'node_modules', 'node-red-contrib-mongodb4'));
  const flowFile = path.join(userDir, 'flows.json');
  await writeFile(flowFile, JSON.stringify(graph), { mode: 0o600 });
  // Deliberately enable a failing ambient proxy so an unintended proxy hop fails the fixture.
  red.init(lk, { userDir, flowFile, httpAdminRoot: false, httpNodeRoot: '/', disableEditor: true,
    httpNodeCors: { origin: 'https://fixture-client.invalid', methods: 'GET', allowedHeaders: 'Authorization' },
    proxyOptions: { env: { http_proxy: 'http://127.0.0.1:1', https_proxy: 'http://127.0.0.1:1' } },
    logging: { console: { level: 'warn', metrics: false, audit: false } } });
  web.use('/', red.httpNode);
  await red.start();
  redStarted = true;
  const ingress = graph.find(node => node.type === 'http in' && node.url === LEVEL_GAME_PREVIEW_ROUTE);
  for (let tick = 0; tick < 100 && !red.nodes.getNode(ingress.id); tick++) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.ok(red.nodes.getNode(ingress.id));

  const profileDbHash = async () => (await db.command({ dbHash: 1, collections: [games, operations, settings, ratings] })).collections;
  let baseline = await profileDbHash();
  const cases = [];
  async function check(name, { gameId = 'public', actor = 'inside', status = 200, decision, code, blocks, query = '',
    revision, range, expectCup = true, auth = true, reason } = {}) {
    const callsBefore = cupCalls.length;
    const route = LEVEL_GAME_PREVIEW_ROUTE.replace(':gameId', gameId);
    const res = await fetch(origin(lk) + route + query, {
      headers: auth ? { Authorization: 'Bearer ' + (actors[actor]?.token ?? 'invalid-fixture-token'), Cookie: 'untrusted=1' } : {},
      redirect: 'error', signal: AbortSignal.timeout(7000),
    });
    const value = await res.json();
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.match(res.headers.get('content-type'), /^application\/json/);
    assert.equal(res.headers.get('set-cookie'), null);
    assert.equal(res.status, status, name + ' ' + JSON.stringify({
      value, latestProfile: profileCalls.at(-1), latestEvaluator: cupCalls.at(-1),
    }));
    if (decision) assert.equal(value.eligibility?.decision, decision, name);
    assert.equal(value.eligibility?.code ?? value.code, code, name);
    if (blocks !== undefined) assert.equal(value.eligibility?.blocksByLevel, blocks, name);
    if (revision !== undefined) assert.equal(value.eligibility?.policyRevision, revision, name);
    if (reason !== undefined) assert.equal(value.eligibility?.reason, reason, name);
    if (range !== undefined) assert.deepEqual(value.eligibility?.effectiveRange, range, name);
    if (value.eligibility) {
      assert.deepEqual(Object.keys(value).sort(), ['eligibility', 'gameId']);
      assert.equal(value.gameId, gameId);
      assert.equal(value.eligibility.previewOnly, true);
    }
    assert.equal(cupCalls.length - callsBefore, Number(expectCup), name);
    assert.deepEqual(await profileDbHash(), baseline, name + ' changed business state');
    cases.push({ name, status: res.status, response: value, cupCalls: Number(expectCup) });
  }
  const eligible = { decision: 'ALLOW', code: 'ELIGIBLE', blocks: false };
  const hidden = { status: 404, code: 'GAME_NOT_FOUND', expectCup: false };
  const writer = new Function('msg', 'global', 'flow', 'node', 'env',
    patchLevelSplitRouter(readFileSync(new URL('../nodered_games_nodes/fn_split_router.js', import.meta.url), 'utf8')));
  const providerSink = [];
  async function checkJoin(gameId, actor, expected, reservationId, action = 'join') {
    const game = await reads.collection(games).findOne({ id: gameId });
    const range = game.settings.levelRestriction ?? (game.settings.minRating ? individual : null);
    const msg = { _msgid: randomUUID(), statusCode: 200, payload: { id: game.booking.roomId, studioId: game.booking.studioId },
      req: { headers: { authorization: 'Bearer ' + actors[actor].token } },
      _splitCtx: { action, step: 'verify_room_studio', clientId: actors[actor].id,
        clientPhone: actors[actor].phone, userAuthHeader: 'Bearer ' + actors[actor].token,
        tenantKey: tenantId, levelGameTenant: tenantKey, gameId, levelGameAccess: game,
        levelGameRange: { rule: range }, levelGameJoinContext: {
          revision: game.revision?.toString() ?? 'legacy:1.5:2.5', individualRuleState: 'RESOLVED',
        }, operationId: 'attempt-' + actor, date: '2099-12-01',
        fromTime: '12:00', toTime: '13:00', roomId: game.booking.roomId, studioId: game.booking.studioId,
        exerciseId: game.booking.exerciseId, token: 'fixture-provider-value',
        exactCourtPriceVerified: true, paymentMode: 'one_time', levelGameReservationId: reservationId },
    };
    const run = () => writer(msg, { get() {} }, { get() {} }, { warn() {} }, { get: key => process.env[key] });
    for (const destination of [origin(profile), reservationId ? origin(roster) : origin(cup.getHttpServer())]) {
      const [next, refusal] = run();
      if (refusal) {
        assert.equal(refusal.statusCode, expected);
        return;
      }
      assert.equal(new URL(next.url).origin, destination);
      const response = await fetch(next.url, { method: next.method, headers: next.headers,
        ...(next.method === 'POST' ? { body: JSON.stringify(next.payload) } : {}), redirect: 'error' });
      msg.statusCode = response.status;
      msg.responseUrl = response.url;
      msg.payload = await response.json();
    }
    const [next, refusal] = run();
    if (expected !== 201) {
      assert.equal(refusal?.statusCode, expected);
      assert.equal(next, null);
      return;
    }
    assert.ok(next, JSON.stringify({ status: refusal?.statusCode, payload: refusal?.payload, evaluator: cupCalls.at(-1) }));
    assert.equal(next.method, 'POST');
    assert.match(next.url, action === 'join' ? /\/exercises\/fixture-exercise\/bookings$/ : /\/exercises$/);
    providerSink.push({ action, gameId, actor });
  }

  const effective = { minLevel: 1.25, maxLevel: 2.75 };
  for (const actor of ['inside', 'lower', 'upper', 'outside']) {
    const allowed = actor !== 'outside';
    await check('Expanded range ' + actor, { actor, range: effective,
      ...(allowed ? eligible : { decision: 'DENY', code: 'OUT_OF_RANGE', blocks: true }) });
    await checkJoin('public', actor, allowed ? 201 : 409);
  }
  const denied = { decision: 'DENY', code: 'OUT_OF_RANGE', blocks: true, range: effective };
  const readsBeforeInvite = ratingCalls.length;
  await check('Addressed invitation allows an out-of-range JOIN', { actor: 'outside',
    query: '?invitationId=' + inviteId, decision: 'ALLOW', code: 'PERSONAL_INVITE_BYPASS', blocks: false, range: effective });
  assert.equal(ratingCalls.length, readsBeforeInvite, 'CUP must honor proved D05 admission without reading the participant level');
  await check('A grant for another game does not bypass LEVEL', { ...denied, gameId: 'history', actor: 'outside',
    query: '?invitationId=' + inviteId });
  await check('An expired personal invitation does not bypass LEVEL', { ...denied, actor: 'outside',
    query: '?invitationId=' + expiredInviteId });
  await check('A personal invitation does not bypass LEVEL at waitlist entry', { ...denied, actor: 'outside',
    query: '?intent=waitlist&invitationId=' + inviteId });
  await checkJoin('public', 'outside', 201, acceptedSeat);
  await checkJoin('public', 'outside', 503, randomUUID());
  await checkJoin('public', 'outsider', 503, acceptedSeat);
  await checkJoin('public', 'inside', 201, null, 'create');
  await checkJoin('public', 'outside', 409, null, 'create');
  await check('Historical saved range, no revision or anchor', { ...eligible, gameId: 'history', range: effective });
  await checkJoin('history', 'inside', 201);
  await check('Private persisted invite', { ...eligible, gameId: 'private', actor: 'invitee' });
  await checkJoin('private', 'invitee', 201);
  await check('Private without its invite', { ...hidden, gameId: 'private', actor: 'outsider' });
  await checkJoin('private', 'outsider', 404);
  await check('G02 genuinely absent range', { gameId: 'unrestricted', decision: 'ALLOW',
    code: 'UNRESTRICTED', range: null, blocks: false });
  await check('Unreadable stored rule remains unresolved', { gameId: 'invalid-rule', status: 503,
    decision: 'UNAVAILABLE', code: 'SOURCE_UNAVAILABLE', blocks: true, reason: 'GAME_RANGE_UNRESOLVED', range: null });

  await db.collection(games).updateOne({ id: 'history' }, { $set: { 'organizer.ratingNumeric': 1 } });
  baseline = await profileDbHash();
  await check('Organizer rating change has no effect', { ...eligible, gameId: 'history', range: effective });
  await db.collection(ratings).updateOne({ id: 'inside' }, { $set: { ratingNumeric: 5 } });
  baseline = await profileDbHash();
  await checkJoin('history', 'inside', 409);
  assert.deepEqual(await profileDbHash(), baseline);
  assert.equal((await reads.collection(games).findOne({ id: 'history' })).participants[0].status, 'CONFIRMED');
  assert.equal((await reads.collection(operations).findOne({ operationId: 'original-accepted' })).state, 'CONFIRMED');

  await setPolicy('OFF', 2);
  baseline = await profileDbHash();
  const beforeOff = ratingCalls.length;
  await check('Fresh OFF with no rating lookup', { gameId: 'history', decision: 'ALLOW',
    code: 'GUARD_DISABLED', blocks: false, revision: 2, range: null });
  await checkJoin('history', 'inside', 201);
  await checkJoin('private', 'outsider', 404);
  assert.equal(ratingCalls.length, beforeOff);
  assert.deepEqual(await profileDbHash(), baseline);
  assert.equal(providerSink.length, 8);

  const profileLog = await db.collection('system.profile').find({ appName: {
    $in: ['preview-nodered-fixture', 'preview-cup-fixture'],
  } }, { projection: { op: 1, ns: 1, appName: 1, _id: 0 } }).toArray();
  assert.ok(profileLog.some(item => item.appName === 'preview-nodered-fixture' && item.ns.endsWith('.lk_games')));
  assert.equal(profileLog.some(item => item.appName === 'preview-nodered-fixture' && item.ns.endsWith('.' + operations)), false);
  assert.ok(profileLog.some(item => item.appName === 'preview-cup-fixture' && item.ns.endsWith('.' + ratings)));
  assert.ok(profileLog.every(item => item.op === 'query' && [games, operations, settings, ratings]
    .includes(item.ns.split('.').at(-1))), JSON.stringify(profileLog));
  assert.ok(profileCalls.every(item => item.method === 'GET' && item.path === profilePath && !item.cupToken && !item.cookie));
  assert.ok(cupCalls.every(item => item.method === 'POST' && item.path === evaluatePath && item.status === 200
    && item.input.action === 'JOIN_GAME' && item.adapterAuthenticated && !item.incomingCredentials
    && !item.keys.some(key => /claim|operationId/i.test(key))));
  assert.ok(ratingCalls.every(item => item.profileBound));
  const redactGraph = input => input.map(node => node.id === 'fixture-db' ? { ...node, uri: 'fixture-read-user-redacted' } : node);
  const resultGraph = redactGraph(full);
  const report = { cupSha, node: process.version, nodeRed: require('./package.json').version,
    mongoNode: JSON.parse(readFileSync(path.join(mongoNodePackage, 'package.json'), 'utf8')).version,
    candidateGraphHash: digest(resultGraph), providerSink,
    route: LEVEL_GAME_PREVIEW_ROUTE, cases, policyChanges, profileCalls, cupCalls, ratingCalls, admissionCalls, profileLog,
    storageWritesFromReaders: 0, vivaWrites: 0, bookingAndPaymentCalls: 0, readerDbHashUnchangedPerRequest: true };
  for (const [name, content] of Object.entries({ 'result.json': report,
    'fixture-base.flow.json': redactGraph(base), 'fixture-candidate.flow.json': resultGraph })) {
    await writeFile(path.join(lab, name), JSON.stringify(content, null, 2) + '\n', { mode: 0o600 });
  }
  console.log(JSON.stringify({ cases: cases.length, profileReads: profileCalls.length, evaluatorReads: cupCalls.length,
    mongoReads: profileLog.length, businessWrites: 0, providerSink: providerSink.length, bookingAndPaymentCalls: 0 }));
} finally {
  if (redStarted) await red.stop();
  await Promise.allSettled([close(lk), close(profile), close(roster), cup && !cupClosed ? cup.close() : null, reader.close()]);
  if (dbName.startsWith('lk_preview_')) await db.dropDatabase().catch(() => undefined);
  await admin.close();
}
