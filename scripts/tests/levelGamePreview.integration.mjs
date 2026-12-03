import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { MongoClient } from 'mongodb';
import { composeLevelGamePreviewCandidate, LEVEL_GAME_PREVIEW_ROUTE } from '../prepare_level_game_preview_candidate.mjs';

const [lab, redPackage, mongoNodePackage, cupRoot, mongoPort] = process.argv.slice(2);
assert.ok([lab, redPackage, mongoNodePackage, cupRoot].every(value => value && path.isAbsolute(value)));
assert.match(mongoPort ?? '', /^\d{2,5}$/);
assert.ok(process.env.LK_PREVIEW_FIXTURE_MONGO_ADMIN_PASSWORD);
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const cupRequire = createRequire(path.join(cupRoot, 'package.json'));
const cupManifest = cupRequire('./MANIFEST.json');
assert.equal(cupManifest.candidate.sha, '26fd1fa77ac2ff1ded418c1a33d8d1b3801b3161');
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
  name, { id: name, phone: '7999000000' + (index + 1), token: randomUUID(), level: [4, 3.5, 4.7, 5, 4, 4][index] },
]));
const games = 'lk_games';
const operations = 'lk_subscription_daily_booking_ops';
const settings = 'cup_fixture_settings';
const ratings = 'cup_fixture_ratings';
const anchorTime = '2026-01-03T10:00:00.000Z';
const organizer = 'original-organizer';
const individual = { schemaVersion: 1, minLevel: 3.5, maxLevel: 4.7 };
const slot = { studioId: 'studio', roomId: 'room', startTs: Date.parse('2026-01-04T10:00:00.000Z'),
  endTs: Date.parse('2026-01-04T11:00:00.000Z') };

function fixtureGame(gameId, isPrivate, options = {}) {
  const paymentRef = 'pay-' + gameId;
  const exerciseId = 'exercise-' + gameId;
  const bookingId = 'booking-' + gameId;
  const transactionId = 'transaction-' + gameId;
  const operationId = 'op-' + gameId;
  const startsAt = new Date(slot.startTs).toISOString();
  const endsAt = new Date(slot.endTs).toISOString();
  const phone = actors.invitee.phone;
  const invitePhone = '8 (' + phone.slice(1, 4) + ') ' + phone.slice(4, 7) + '-' + phone.slice(7, 9) + '-' + phone.slice(9);
  const saved = { schemaVersion: 1, organizerClientId: organizer, source: 'CUP_CANONICAL', ratingNumeric: 4,
    scale: 'padel-rating-grade-v1', capturedAt: anchorTime };
  const anchorFields = { levelAnchor: { ...saved, ...(options.anchorPatch ?? {}) },
    levelAnchorOrigin: 'LK1_HUB_VERIFIED_PAYMENT_V1',
    levelAnchorBinding: digest([tenantKey, organizer, paymentRef, exerciseId, bookingId, transactionId, slot.studioId,
      slot.roomId, startsAt, endsAt, individual.minLevel, individual.maxLevel]) };
  return {
    game: { id: gameId, tenantKey: options.tenant ?? tenantKey, status: 'PAID',
      ...(options.historical ? { updatedAt: anchorTime } : { revision: 3 }),
      organizer: { id: 'current-organizer' }, booking: { ...slot, exerciseId, vivaExerciseId: exerciseId, bookingIds: [bookingId] },
      settings: { isPrivate, levelRestriction: individual, ...(options.historical ? {} : anchorFields) },
      invitedPhones: isPrivate ? [invitePhone] : [],
      allRelatedPhones: [actors.outsider.phone], payment: { paid: true, paymentRef, paymentUrl: 'fixture-private-value' } },
    receipt: { _id: 'lk1-product:' + JSON.stringify([tenantKey, organizer, operationId]), tenantKey, actorClientId: organizer,
      operationId, bookingId, exerciseId, state: 'CONFIRMED', category: 'open_game',
      lk1: { transactionId, target: { category: 'GAME', eventId: exerciseId, stationId: slot.studioId, roomId: slot.roomId,
        startsAt, durationMinutes: 60 } },
      levelCreateAdmission: { schemaVersion: 1, mode: 'ENFORCE', policyRevision: 1, evaluatedAt: anchorTime,
        operationId, paymentRef, tenantKey, actorClientId: organizer, stationId: slot.studioId, roomId: slot.roomId,
        startsAt, endsAt, levelRestriction: individual, anchor: saved } },
  };
}

Object.assign(process.env, {
  PADLHUB_PLATFORM_TENANT_KEY: tenantKey, LK_GAME_LEVEL_VIVA_TENANT: tenantId, VIVA_TENANT_ID: tenantId, VIVA_TENANT_KEY: tenantId,
  LK_GAME_LEVEL_PREVIEW_ACL_AUTHORITY: 'lk-games-verified-writers-v1',
  LK_GAME_LEVEL_CUP_TOKEN: adapterToken, GAME_ELIGIBILITY_INTEGRATION_TOKEN: adapterToken,
});
const profilePath = '/end-user/api/v1/' + tenantId + '/profile';
const evaluatePath = '/api/internal/game-eligibility/evaluate';
const profileCalls = [];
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
  await Promise.all([admin.connect(), listen(profile), listen(lk)]);
  const fixtures = [fixtureGame('public', false), fixtureGame('private', true),
    fixtureGame('history', false, { historical: true }), fixtureGame('tampered-anchor', false, { anchorPatch: { ratingNumeric: 6 } }),
    fixtureGame('foreign', false, { tenant: 'another-organization' }), fixtureGame('disjoint', false),
    fixtureGame('invalid-rule', false), fixtureGame('invalid-visibility', true)];
  fixtures.find(item => item.game.id === 'disjoint').game.settings.levelRestriction = { schemaVersion: 1, minLevel: 5.5, maxLevel: 6 };
  fixtures.find(item => item.game.id === 'invalid-rule').game.settings.levelRestriction = { minLevel: 4 };
  fixtures.find(item => item.game.id === 'invalid-visibility').game.settings = 'invalid';
  await db.collection(games).insertMany(fixtures.map(x => x.game));
  await db.collection(operations).insertMany(fixtures.filter(x => x.game.id !== 'history').map(x => x.receipt));
  await db.collection(ratings).insertMany(Object.values(actors).map(({ id, phone, level }) => ({ id, phone, ratingNumeric: level })));
  await setPolicy('ENFORCE', 1);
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
  const unavailable = { status: 503, code: 'PARTICIPATION_LEVEL_UNAVAILABLE', expectCup: false };
  const preflight = await fetch(origin(lk) + LEVEL_GAME_PREVIEW_ROUTE.replace(':gameId', 'public'),
    { method: 'OPTIONS', headers: { Origin: 'https://fixture-client.invalid', 'Access-Control-Request-Method': 'GET',
      'Access-Control-Request-Headers': 'Authorization' } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-headers'), 'Authorization');
  delete process.env.LK_GAME_LEVEL_PREVIEW_ACL_AUTHORITY;
  await check('Unqualified ACL writers fail closed', unavailable);
  assert.equal(profileCalls.length, 0);
  process.env.LK_GAME_LEVEL_PREVIEW_ACL_AUTHORITY = 'lk-games-verified-writers-v1';
  await check('Public with a verified tenant session', { ...eligible, revision: 1, range: { minLevel: 3.5, maxLevel: 4.7 } });
  await check('Lower boundary inclusive', { ...eligible, actor: 'lower' });
  await check('Upper boundary inclusive', { ...eligible, actor: 'upper' });
  await check('Outside effective range', { actor: 'outside', decision: 'DENY', code: 'OUT_OF_RANGE', blocks: true });
  await check('Private persisted invite matched to verified phone', { ...eligible, gameId: 'private', actor: 'invitee' });
  await check('Private without invite, despite a broad legacy phone index', { ...hidden, gameId: 'private', actor: 'outsider' });
  await check('Foreign tenant game', { ...hidden, gameId: 'foreign' });
  await check('Malformed visibility does not grant public access', { ...hidden, gameId: 'invalid-visibility' });
  await check('Unauthenticated', { auth: false, status: 401, code: 'GAME_AUTH_REQUIRED', expectCup: false });
  await check('Rejected session', { actor: 'unknown', status: 401, code: 'GAME_AUTH_REQUIRED', expectCup: false });
  await check('Client identity, organizer and range input is ignored', { actor: 'outside',
    query: '?clientId=inside&organizerClientId=inside&anchor=5&minLevel=1&maxLevel=7&tenantId=foreign&callback=fixture',
    decision: 'DENY', code: 'OUT_OF_RANGE', blocks: true });
  const transmitted = cupCalls.at(-1).input;
  assert.equal(transmitted.clientId, 'outside');
  assert.equal(transmitted.tenantId, tenantId);
  assert.equal(transmitted.gameContext.organizerClientId, organizer);
  assert.equal(transmitted.gameContext.anchor.ratingNumeric, 4);
  assert.equal(transmitted.maxLevel, 4.7);
  for (const gameId of ['history', 'tampered-anchor']) {
    await check('Unresolved anchor ' + gameId, { gameId, status: 503, decision: 'UNAVAILABLE',
      code: 'SOURCE_UNAVAILABLE', blocks: true, reason: 'GAME_ANCHOR_UNRESOLVED', range: null });
    assert.equal(cupCalls.at(-1).input.gameContext.anchor, null);
  }
  await check('Unreadable stored rule remains unresolved', { gameId: 'invalid-rule', status: 503, decision: 'UNAVAILABLE',
    code: 'SOURCE_UNAVAILABLE', blocks: true, reason: 'GAME_CONTEXT_UNRESOLVED', range: null });
  assert.equal(cupCalls.at(-1).input.gameContext.individualRuleState, 'UNRESOLVED');
  await check('Disjoint authoritative range is a denial', { gameId: 'disjoint', decision: 'DENY',
    code: 'OUT_OF_RANGE', blocks: true, reason: 'EMPTY_INTERSECTION', range: null });
  await check('Repeated lookup leaves state intact', eligible);
  await check('Second repeated lookup leaves state intact', eligible);
  await setPolicy('ENFORCE', 2, 0.25, 0.25);
  baseline = await profileDbHash();
  await check('Next request uses the new CUP corridor', { actor: 'upper', decision: 'DENY', code: 'OUT_OF_RANGE',
    blocks: true, revision: 2, range: { minLevel: 3.75, maxLevel: 4.25 } });
  await setPolicy('SHADOW', 3, 0.25, 0.25);
  baseline = await profileDbHash();
  await check('SHADOW would deny with no level veto', { actor: 'upper', decision: 'DENY', code: 'OUT_OF_RANGE', blocks: false, revision: 3 });
  await check('SHADOW unresolved has no level veto', { gameId: 'history', decision: 'UNAVAILABLE',
    code: 'SOURCE_UNAVAILABLE', blocks: false, revision: 3 });
  await setPolicy('OFF', 4);
  baseline = await profileDbHash();
  const beforeOff = ratingCalls.length;
  await check('OFF uses fresh settings and no rating lookup', { gameId: 'history', decision: 'ALLOW',
    code: 'GUARD_DISABLED', blocks: false, revision: 4, range: null });
  assert.equal(ratingCalls.length, beforeOff);
  await cup.close();
  cupClosed = true;
  await check('CUP is unreachable after a fresh OFF', unavailable);

  const profileLog = await db.collection('system.profile').find({ appName: {
    $in: ['preview-nodered-fixture', 'preview-cup-fixture'],
  } }, { projection: { op: 1, ns: 1, appName: 1, _id: 0 } }).toArray();
  assert.ok(profileLog.some(item => item.appName === 'preview-nodered-fixture' && item.ns.endsWith('.lk_games')));
  assert.ok(profileLog.some(item => item.appName === 'preview-nodered-fixture' && item.ns.endsWith('.' + operations)));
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
  const report = { cupSha: cupManifest.candidate.sha, node: process.version, nodeRed: require('./package.json').version,
    mongoNode: JSON.parse(readFileSync(path.join(mongoNodePackage, 'package.json'), 'utf8')).version,
    candidateGraphHash: digest(resultGraph),
    route: LEVEL_GAME_PREVIEW_ROUTE, cases, policyChanges, profileCalls, cupCalls, ratingCalls, profileLog,
    storageWritesFromReaders: 0, vivaWrites: 0, bookingAndPaymentCalls: 0, readerDbHashUnchangedPerRequest: true };
  for (const [name, content] of Object.entries({ 'result.json': report,
    'fixture-base.flow.json': redactGraph(base), 'fixture-candidate.flow.json': resultGraph })) {
    await writeFile(path.join(lab, name), JSON.stringify(content, null, 2) + '\n', { mode: 0o600 });
  }
  console.log(JSON.stringify({ cases: cases.length, profileReads: profileCalls.length, evaluatorReads: cupCalls.length,
    mongoReads: profileLog.length, businessWrites: 0, bookingAndPaymentCalls: 0 }));
} finally {
  if (redStarted) await red.stop();
  await Promise.allSettled([close(lk), close(profile), cup && !cupClosed ? cup.close() : null, reader.close()]);
  if (dbName.startsWith('lk_preview_')) await db.dropDatabase().catch(() => undefined);
  await admin.close();
}
