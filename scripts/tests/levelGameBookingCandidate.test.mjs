import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { composePaidJoinRouter } from '../patch_live_paid_join_recovery.mjs';
import { composeLevelIntegrationCandidate } from '../prepare_level_integration_candidate.mjs';
import { trialGroupNodes, TRIAL_BOOKING_ID } from '../prepare_trial_group_eligibility_candidate.mjs';
import { patchLevelGameCreate, patchLevelSplitCreatePrepare, patchLevelSplitRouter } from '../lib/levelGameBookingSources.mjs';
import { readSplitCreateBusinessSource } from '../lib/splitCreateTiming.mjs';
import { buildExactGraphContract, validateReviewedFlowContract } from '../nodered_reviewed_flow_deploy/runtime_contract.mjs';

const read = name => fs.readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const source = name => read('nodered_games_nodes/' + name + '.js');
const sha = value => createHash('sha256').update(value).digest('hex');
const gameEnv = {
  VIVA_TENANT_KEY: 'synthetic', PADLHUB_PLATFORM_TENANT_KEY: 'synthetic', LK_GAME_LEVEL_MODE: 'enforce',
  LK_GAME_LEVEL_VIVA_TENANT: 'synthetic', LK_GAME_LEVEL_CUP_ORIGIN: 'http://127.0.0.1:21003',
  LK_GAME_LEVEL_VIVA_FIXTURE_ORIGIN: 'http://127.0.0.1:21002', LK_GAME_LEVEL_CUP_TOKEN: 'synthetic-game-token-example',
};
const testRuntime = (body, config = gameEnv) => {
  const fn = new Function('msg', 'global', 'flow', 'node', 'env', body);
  return msg => fn(msg, { get() {}, set() {} }, { get() {} }, { warn() {} }, { get: key => config[key] });
};
const rule = { schemaVersion: 1, minLevel: 5.5, maxLevel: 7 };
const gameContext = { revision: '2', individualRuleState: 'RESOLVED' };
const future = new Date(Date.now() + 86400000 * 10).toISOString().slice(0, 10);

test('the v1.1 parser handles explicit null, historical exact numeric and inclusive coarse bounds', () => {
  const parse = new Function(read('nodered_level_game_nodes/rule.js') + '\nreturn levelGameReadRule;')();
  assert.deepEqual(parse({ minRating: 'C', maxRating: 'C' }), { rule: { schemaVersion: 1, minLevel: 3, maxLevel: 3.5 } });
  assert.deepEqual(parse({ minRating: '5.5', maxRating: '6.3' }), { rule: { ...rule, maxLevel: 6.3 } });
  assert.deepEqual(parse({ minRating: 'A', maxRating: 'A' }), { rule });
  assert.deepEqual(parse({ levelRestriction: null, minRating: 'A', maxRating: 'A' }), { rule: null });
  assert.deepEqual(parse(undefined), { rule: null });
  for (const settings of [{ minRating: 'C' }, { minRating: 'D0', maxRating: 'D4' },
    { minRating: 'B', maxRating: 'C' }, { levelRestriction: { ...rule, maxLevel: 7.000001 } },
    { levelRestriction: { ...rule, minLevel: '5.5' } }]) assert.equal(parse(settings), null);
});

test('direct CREATE accepts canonical v1, rejects malformed before Mongo, and writes an immutable insert field', () => {
  const create = testRuntime(patchLevelGameCreate(source('fn_create')));
  const payload = {
    id: 'synthetic-game', status: 'PAYMENT_PENDING',
    organizer: { id: 'synthetic-actor', phone: '79990000000', name: 'Synthetic' },
    booking: { studioId: 'synthetic-studio', roomId: 'synthetic-court', date: future, timeFrom: '12:00', timeTo: '13:00' },
    payment: { paid: false, paymentRef: 'synthetic-creation', amount: 100 },
    settings: { levelRestriction: rule, isPrivate: true },
  };
  const msg = { payload, req: { path: '/lk/games/drafts', query: {} } };
  const saved = create(structuredClone(msg));
  assert.deepEqual(saved[0]?.payload.$setOnInsert['settings.levelRestriction'], rule);
  assert.equal(saved[0]?.payload.$set['settings.isPrivate'], true);
  assert.equal(saved[0]?.payload.$set.settings, undefined);
  const bad = create({ ...msg, payload: { ...payload, settings: { levelRestriction: { minLevel: 6 } } } });
  assert.equal(bad[0], null);
  assert.equal(bad[1]?.payload.details.code, 'LEVEL_RULE_INVALID');
  const callback = create({ ...msg, req: { path: '/lk/games/confirm', query: {} } });
  assert.equal(callback[0], null);
  assert.equal(callback[1]?.payload.code, 'GAME_PAYMENT_EVIDENCE_REQUIRED');
});

test('split CREATE rejects malformed range before pricing reads', () => {
  const create = testRuntime(patchLevelSplitCreatePrepare(source('fn_split_create_prepare')));
  for (const settings of [{ levelRestriction: { ...rule, minLevel: 7.1 } }, { minRating: 'C' }]) {
    const result = create({ payload: { settings } });
    assert.equal(result[0], null);
    assert.equal(result[1].payload.details.code, 'LEVEL_RULE_INVALID');
  }
  const mismatched = create({ req: { query: { operationId: 'original-operation' },
    headers: { 'idempotency-key': 'different-operation' } }, payload: {} });
  assert.equal(mismatched[0], null);
  assert.equal(mismatched[1].payload.details.code, 'LEVEL_OPERATION_MISMATCH');
});

test('a cash CREATE dispatches only after the majority insert of its exact range and operation', () => {
  const ids = ['actor', 'station', 'room'].map((_, index) =>
    `11111111-1111-4111-8111-00000000000${index + 1}`);
  const [actor, station, room] = ids;
  const run = testRuntime(patchLevelSplitRouter(source('fn_split_router'), 5));
  const ctx = { ...splitContext('create', 'one_time'), step: 'managed_create_preflight_complete',
    managedCreatePreflightDone: true, verifiedStudioId: station, verifiedRoomId: room, studioId: station, roomId: room,
    clientId: actor, operationId: 'lk-split-create-claim', paymentRef: 'fixture-original-ref' };
  ctx.levelGameProof = { resume: 'create', tenantId: ctx.levelGameTenant, clientId: actor,
    operationId: ctx.operationId, evaluatedAt: Date.now(),
    createTarget: JSON.stringify([station, room, ctx.date, ctx.fromTime, ctx.toTime, rule]) };
  const claim = run({ _splitCtx: ctx, statusCode: 200, payload: {} });
  assert.equal(claim[0], null);
  const write = claim[5];
  assert.deepEqual(write.payload[1].$setOnInsert.levelRestriction, rule);
  assert.equal(write.payload[2].writeConcern.w, 'majority');
  const key = write.payload[0]._id;
  const replay = run({ ...structuredClone(write), payload: { acknowledged: true, upsertedCount: 0, matchedCount: 1 } });
  assert.equal(replay[0], null);
  assert.equal(replay[1].statusCode, 202);
  const ack = run({ ...write, payload: { acknowledged: true, upsertedCount: 1, matchedCount: 0, upsertedId: key } });
  assert.equal(ack[0].method, 'POST');
  assert.match(ack[0].url, /\/exercises$/);
});

function splitContext(action, paymentMode) {
  return {
    action, step: 'verify_room_studio', clientId: 'synthetic-actor', clientPhone: '79990000000',
    userAuthHeader: 'Bearer fixture', tenantKey: 'synthetic', levelGameTenant: 'synthetic',
    levelGameRange: { rule }, operationId: 'synthetic-operation', gameId: 'synthetic-game',
    ...(action === 'join' ? { levelGameJoinContext: gameContext, levelGameAccess: { id: 'synthetic-game', settings: {} } } : {}),
    studioId: 'synthetic-studio', roomId: 'synthetic-court', date: future, fromTime: '12:00', toTime: '13:00',
    exerciseId: 'synthetic-exercise', token: 'fixture-admin', shareCount: 4, maxClientsCount: 4, shareAmount: 100,
    exactCourtPriceVerified: true, paymentMode,
    ...(paymentMode === 'subscription' ? { clientSubscriptionId: 'synthetic-subscription' } : {}),
  };
}
function splitFixture(fn, action, paymentMode, patch = {}) {
  const ctx = { ...splitContext(action, paymentMode), ...patch };
  const msg = { _msgid: 'synthetic-request', _splitCtx: ctx, statusCode: 200, payload: { id: ctx.roomId, studioId: ctx.studioId },
    req: { headers: { authorization: 'Bearer fixture' }, query: { operationId: ctx.operationId } } };
  assert.ok(fn(msg)[0]);
  assert.match(msg.url, /^http:\/\/127\.0\.0\.1:21002\/.*\/profile$/);
  return msg;
}
function splitDecision(fn, msg, code, patch = {}) {
  msg.responseUrl = msg.url;
  msg.statusCode = 200;
  msg.payload = { id: msg._splitCtx.clientId, phone: '79990000000' };
  const result = fn(msg);
  assert.ok(result[0]);
  assert.match(msg.url, /internal\/game-eligibility\/evaluate$/);
  assert.ok(!msg.headers.Authorization);
  const input = msg.payload;
  msg.responseUrl = msg.url;
  msg.statusCode = 200;
  const saved = input.minLevel === null ? null : { minLevel: input.minLevel, maxLevel: input.maxLevel };
  const effective = saved && ['ELIGIBLE', 'OUT_OF_RANGE'].includes(code)
    ? { minLevel: 5.25, maxLevel: 7 } : null;
  msg.payload = { schemaVersion: 1, activityId: input.activityId, action: input.action, requestId: input.requestId,
    tenantId: input.tenantId, enforced: true, shadow: false,
    decision: ['ELIGIBLE', 'UNRESTRICTED'].includes(code) ? 'ALLOW' : 'DENY',
    code, retryable: code === 'SOURCE_UNAVAILABLE', policyContract: input.policyContract,
    policySource: 'SETTINGS', policyRevision: 4, mode: 'ENFORCE',
    gameContextRevision: input.gameContext.revision, clientId: input.clientId,
    evaluatedAt: new Date().toISOString(), individualRuleState: input.gameContext.individualRuleState,
    individualRange: saved, anchor: null,
    networkRange: effective ? { ...effective, organizerLevel: null, clampedLower: false, clampedUpper: false } : null,
    player: input.action === 'CREATE_GAME' || !effective ? null : { level: code === 'OUT_OF_RANGE' ? 5 : 6 },
    corridorApplied: Boolean(effective),
    rule: effective, effectiveRange: effective, ...patch };
  return fn(msg);
}

test('split checks a new JOIN before provider or subscription dispatch', () => {
  const fn = testRuntime(patchLevelSplitRouter(source('fn_split_router')));
  for (const [action, pay] of [['join', 'one_time'], ['join', 'subscription']]) {
    const denied = splitFixture(fn, action, pay);
    const stop = splitDecision(fn, denied, 'OUT_OF_RANGE');
    assert.equal(stop[0], null);
    assert.equal(stop[1].payload.details.code, 'LEVEL_NOT_ALLOWED');
    const unavailable = splitFixture(fn, action, pay);
    assert.equal(splitDecision(fn, unavailable, 'SOURCE_UNAVAILABLE')[1].statusCode, 503);
    const wrongGame = splitFixture(fn, action, pay);
    assert.equal(splitDecision(fn, wrongGame, 'ELIGIBLE', { activityId: 'other-game' })[1].statusCode, 503);
    const allowed = splitFixture(fn, action, pay);
    const written = splitDecision(fn, allowed, 'ELIGIBLE');
    if (pay === 'subscription') {
      assert.ok(written.some(row => row?._subscriptionBooking?.managedAction === 'JOIN_GAME'));
    } else {
      assert.ok(written[0]);
      assert.equal(allowed.method, 'POST');
      assert.match(allowed.url, action === 'create' ? /exercises$/ : /exercises\/synthetic-exercise\/bookings$/);
    }
  }
});

test('D04 split JOIN obtains the CUP mode even without an individual range and binds the verdict', () => {
  const body = patchLevelSplitRouter(source('fn_split_router'));
  const writer = testRuntime(body, { ...gameEnv, LK_GAME_LEVEL_MODE: 'off' });
  const historical = { levelGameRange: { rule: null }, levelGameJoinContext: gameContext };
  const enforce = splitFixture(writer, 'join', 'one_time', historical);
  assert.match(splitDecision(writer, enforce, 'UNRESTRICTED')[0].url, /\/bookings$/);

  const locallyEnforced = testRuntime(body, { ...gameEnv, LK_GAME_LEVEL_MODE: 'enforce' });
  const off = splitFixture(locallyEnforced, 'join', 'one_time', historical);
  const continued = splitDecision(locallyEnforced, off, 'GUARD_DISABLED', { decision: 'ALLOW', enforced: false, mode: 'OFF',
    rule: null, corridorApplied: false, anchor: null, networkRange: null });
  assert.ok(continued[0]);
  assert.equal(off.method, 'POST');
  assert.match(off.url, /exercises\/synthetic-exercise\/bookings$/);

  const unresolved = { levelGameRange: null, levelGameJoinContext: { revision: '3', anchor: null,
    organizerClientId: null, individualRuleState: 'UNRESOLVED' } };
  const offUnresolved = splitFixture(locallyEnforced, 'join', 'one_time', unresolved);
  assert.ok(splitDecision(locallyEnforced, offUnresolved, 'GUARD_DISABLED', { decision: 'ALLOW', enforced: false, mode: 'OFF',
    rule: null, corridorApplied: false, anchor: null, networkRange: null })[0]);
  const heldUnresolved = splitFixture(writer, 'join', 'one_time', unresolved);
  const held = splitDecision(writer, heldUnresolved, 'SOURCE_UNAVAILABLE', { reason: 'GAME_CONTEXT_UNRESOLVED',
    corridorApplied: false, anchor: null, networkRange: null, rule: null });
  assert.equal(held[0], null);
  assert.equal(held[1].statusCode, 503);

  const shadow = splitFixture(writer, 'join', 'one_time', historical);
  assert.ok(splitDecision(writer, shadow, 'SOURCE_UNAVAILABLE', { enforced: false, shadow: true, mode: 'SHADOW',
    corridorApplied: false, anchor: null, networkRange: null, rule: null })[0]);

  for (const patch of [
    { policyContract: undefined }, { policyContract: 'level-game-corridor-v2' }, { policySource: 'SETTINGS_CACHED' }, { policyRevision: -1 },
    { evaluatedAt: '2026-01-01T00:00:00.000Z' }, { requestId: 'other-request' },
    { gameContextRevision: '3' }, { clientId: 'other-player' }, { corridorApplied: false },
    { anchor: { ratingNumeric: 7 } }, { rule: { minLevel: 5, maxLevel: 7 } },
    { rule: { minLevel: 5.8, maxLevel: 6 } }, { individualRuleState: 'UNRESOLVED' },
  ]) {
    const msg = splitFixture(writer, 'join', 'one_time');
    const out = splitDecision(writer, msg, 'ELIGIBLE', patch);
    assert.equal(out[0], null);
    assert.equal(out[1].statusCode, 503);
  }
});

test('D04 split CREATE uses persisted CUP mode and the verified operation and slot before starting payment', () => {
  const body = patchLevelSplitRouter(source('fn_split_router'));
  const writer = testRuntime(body, { ...gameEnv, LK_GAME_LEVEL_MODE: 'off' });
  const nr = { levelGameRange: { rule: null } };
  const stopped = splitFixture(writer, 'create', 'one_time');
  assert.equal(splitDecision(writer, stopped, 'OUT_OF_RANGE')[1].statusCode, 409);

  const off = splitFixture(testRuntime(body), 'create', 'one_time', nr);
  const continued = splitDecision(testRuntime(body), off, 'GUARD_DISABLED', { decision: 'ALLOW', enforced: false,
    mode: 'OFF', rule: null, corridorApplied: false, anchor: null, networkRange: null });
  assert.ok(continued[0]);
  assert.equal(off.method, 'POST');
  assert.match(off.url, /\/exercises$/);

  for (const mutator of [
    msg => { msg._splitCtx.operationId = 'different-operation'; },
    msg => { msg._splitCtx.verifiedRoomId = 'different-room'; },
    msg => { msg._splitCtx.fromTime = '11:00'; },
    msg => { msg._splitCtx.levelGameRange = { rule }; },
  ]) {
    const msg = splitFixture(writer, 'create', 'one_time', nr);
    mutator(msg);
    msg.statusCode = 200;
    msg.responseUrl = msg.url;
    msg.payload = { id: 'synthetic-actor', phone: '79990000000' };
    assert.equal(writer(msg)[1].payload.details.code, 'PARTICIPATION_LEVEL_UNAVAILABLE');
  }
  const wrongRevision = splitFixture(writer, 'create', 'one_time', nr);
  assert.equal(splitDecision(writer, wrongRevision, 'ELIGIBLE', { gameContextRevision: 'other-operation' })[1].statusCode, 503);
  const wrongProfile = splitFixture(writer, 'create', 'one_time', nr);
  wrongProfile.payload = { id: 'different-actor', phone: '79990000000' };
  wrongProfile.statusCode = 200;
  assert.equal(writer(wrongProfile)[1].payload.details.code, 'LEVEL_PLAYER_IDENTITY_UNVERIFIED');
});

test('a delayed first HUB dispatch ACK cannot use an expired split CREATE verdict', () => {
  const withHubAck = 'const lk1CreateDispatchBound = () => msg.payload.state === "LK1_CREATE_ATTEMPT_BOUND";\n'
    + source('fn_split_router').replace('    ctx.step = "create_exercise";', `
    if (ctx.lk1ReadOnlyApproval) {
      if (!ctx.lk1CreateBinding) return [null, msg, null];
      if (!lk1CreateDispatchBound(ctx)) return fail(409, "HUB CREATE requires durable confirmation");
    }
    ctx.step = "create_exercise";`);
  const writer = testRuntime(patchLevelSplitRouter(withHubAck));
  for (const expired of [false, true]) {
    const msg = splitFixture(writer, 'create', 'one_time', { lk1ReadOnlyApproval: true });
    assert.equal(splitDecision(writer, msg, 'ELIGIBLE')[0], null);
    const ctx = msg._splitCtx;
    if (expired) ctx.levelGameProof.evaluatedAt -= 11_000;
    Object.assign(ctx, { lk1CreateBinding: { synthetic: true }, step: 'managed_create_preflight_complete',
      managedCreatePreflightDone: true });
    const ack = { ...msg, statusCode: 200, payload: { state: 'LK1_CREATE_ATTEMPT_BOUND' } };
    const outputs = writer(ack);
    if (expired) {
      assert.equal(outputs[0], null);
      assert.equal(outputs[1].statusCode, 202);
      assert.equal(outputs[1].payload.details.code, 'HUB_CREATE_LEVEL_CONFIRMATION_PENDING');
    } else {
      assert.equal(outputs[0].method, 'POST');
      assert.match(outputs[0].url, /\/exercises$/);
    }
  }
});

test('D04 split context uses the persisted game revision and no organizer data', () => {
  const resolve = new Function(read('nodered_level_game_nodes/rule.js') + '\n'
    + read('nodered_level_game_nodes/d04.js') + '\nreturn levelGameStoredJoinContext;')();
  const game = { revision: 2, organizer: { id: 'original', ratingNumeric: 6 },
    settings: { levelRestriction: rule } };
  assert.deepEqual(resolve(game), gameContext);
  assert.deepEqual(resolve({ ...game, organizer: { id: 'later-owner', ratingNumeric: 1.5 } }), gameContext);
  assert.deepEqual(resolve({ settings: { minRating: '1.5', maxRating: '2.5' } }),
    { revision: 'legacy:1.5:2.5', individualRuleState: 'RESOLVED' });
  assert.deepEqual(resolve({ revision: 3, settings: { levelRestriction: { minLevel: 4 } } }),
    { revision: '3', individualRuleState: 'UNRESOLVED' });
});

test('D04 split JOIN resumes the original lost-ACK reconciliation with CUP unavailable', () => {
  const writer = testRuntime(patchLevelSplitRouter(composePaidJoinRouter(source('fn_split_router'), 5)),
    { ...gameEnv, LK_GAME_LEVEL_CUP_ORIGIN: undefined, LK_GAME_LEVEL_CUP_TOKEN: undefined });
  const ctx = { ...splitContext('join', 'one_time'), step: 'paid_join_journal', paidJoin: true,
    paidJoinTenant: 'synthetic', levelGameJoinContext: null };
  const msg = { _splitCtx: ctx, payload: { _id: JSON.stringify(['synthetic', ctx.gameId, ctx.exerciseId, ctx.clientId]),
    tenant: 'synthetic', gameId: ctx.gameId, exerciseId: ctx.exerciseId, clientId: ctx.clientId,
    attempt: 'accepted-payment-ref', state: 'TRANSACTION_REQUESTED', bookingId: 'original-booking',
    expectedProductId: 'original-product', expectedDiscountMinor: 125, expectedAmountMinor: 250 } };
  assert.ok(writer(msg)[0]);
  assert.equal(msg.method, 'GET');
  assert.match(msg.url, /\/clients\/synthetic-actor\/transactions\?size=100&page=0$/);
  assert.equal(ctx.paidJoinAttempt, 'accepted-payment-ref');
});

test('D04 split JOIN holds a durable paid claim if admission expired or the binding changed before dispatch', () => {
  const writer = testRuntime(patchLevelSplitRouter(composePaidJoinRouter(source('fn_split_router'), 5)));
  for (const patch of [{ evaluatedAt: Date.now() - 10001 }, { revision: 'later-revision' }, {}]) {
    const ctx = { ...splitContext('join', 'one_time'), step: 'paid_join_claim_insert', paidJoin: true,
      paidJoinTenant: 'synthetic', paidJoinBookingPayload: { synthetic: true } };
    ctx.levelGameProof = { resume: 'join', evaluatedAt: Date.now(), tenantId: 'synthetic',
      clientId: ctx.clientId, gameId: ctx.gameId, revision: ctx.levelGameJoinContext.revision, operationId: ctx.operationId,
      ...patch };
    const msg = { _splitCtx: ctx, payload: { acknowledged: true,
      insertedId: JSON.stringify(['synthetic', ctx.gameId, ctx.exerciseId, ctx.clientId]) } };
    const out = writer(msg);
    if (Object.keys(patch).length) {
      assert.equal(out[0], null);
      assert.equal(out[1].payload.details.code, 'SPLIT_JOIN_CHECKOUT_PENDING');
    } else {
      assert.ok(out[0]);
      assert.equal(msg.method, 'POST');
      assert.match(msg.url, /\/exercises\/synthetic-exercise\/bookings$/);
    }
  }
});

test('the combined candidate pins game, group and paid recovery source without using an R3 preimage', () => {
  const gameSources = { create: source('fn_create'), patch: source('fn_patch'), splitCreate: source('fn_split_create_prepare'),
    splitJoin: source('fn_split_join_prepare'), splitRouter: composePaidJoinRouter(source('fn_split_router'), 5) };
  const managed = read('nodered_subscription_booking_nodes/fn_subscription_booking_router.js');
  const trial = trialGroupNodes('synthetic-tab', 'synthetic-mongo');
  const gameRead = { id: 'game-read', type: 'mongodb4', collection: 'lk_games', operation: 'find',
    mode: 'collection', clientNode: 'synthetic-mongo' };
  const operationRead = { ...gameRead, id: 'operation-read', collection: 'lk_subscription_daily_booking_ops' };
  const managedHttp = { id: 'lk_subscription_booking_http_20260804', type: 'http request',
    z: 'synthetic-tab', senderr: true, wires: [[TRIAL_BOOKING_ID]] };
  const flow = [{ id: 'synthetic-tab', type: 'tab' }, { id: 'synthetic-mongo', type: 'mongodb4-client' },
    { id: TRIAL_BOOKING_ID, type: 'function', z: 'synthetic-tab', func: managed, wires: [[managedHttp.id]] },
    managedHttp, ...trial, gameRead, operationRead,
    ...Object.entries(gameSources).map(([id, func]) => ({ id, type: 'function', func }))];
  const pins = { graphSha256: sha(JSON.stringify(flow)), training: { managed: sha(managed),
    trial: sha(trial.find(node => node.id.endsWith('_router')).func) },
  games: Object.fromEntries(Object.entries(gameSources).map(([id, func]) => [id, { id, sha256: sha(func) }])) };
  const result = composeLevelIntegrationCandidate(flow, pins);
  assert.ok(result.some(node => node.url === '/lk/level-group-bookings'));
  assert.match(result.find(node => node.id === 'splitRouter').func, /paid_join_readmit/);
  assert.match(result.find(node => node.id === 'splitRouter').func, /levelGameSplitGate/);
  assert.throws(() => composeLevelIntegrationCandidate(result, pins), /graph drift/);
  const preview = { gameFindId: gameRead.id, operationFindId: operationRead.id };
  const withPreview = composeLevelIntegrationCandidate(flow, { ...pins, games: { ...pins.games, preview } });
  assert.deepEqual(withPreview.slice(0, result.length), result);
  assert.equal(withPreview.find(node => node.url === '/lk/games/:gameId/level-eligibility').method, 'get');
  const gameOnly = composeLevelIntegrationCandidate(flow, {
    graphSha256: pins.graphSha256, games: { ...pins.games, preview },
  }, { includeTraining: false });
  assert.equal(gameOnly.find(node => node.url === '/lk/games/:gameId/level-eligibility').method, 'get');
  assert.equal(gameOnly.some(node => node.url === '/lk/level-group-bookings'), false);
  for (const original of [managedHttp, ...trial]) {
    assert.deepEqual(gameOnly.find(node => node.id === original.id), original);
  }
  assert.deepEqual(gameOnly.find(node => node.id === TRIAL_BOOKING_ID).wires,
    flow.find(node => node.id === TRIAL_BOOKING_ID).wires);
  assert.equal(gameOnly.find(node => node.id === TRIAL_BOOKING_ID).func, managed);
  assert.match(gameOnly.find(node => node.id === 'splitRouter').func, /levelGameSplitGate/);
  assert.throws(() => composeLevelIntegrationCandidate(flow, { ...pins,
    games: { ...pins.games, preview: { ...preview, gameFindId: operationRead.id } } }), /canonical/);
});

const diskCapture = process.env.LK_LEVEL_147_DISK_CAPTURE;
const reviewedDiskCaptures = new Map([
  ['339b1cb39b9245d984a2c0ba57c766aaa2b39dbdc3b4649bfd832d33d263f03c', {
    graph: 'a22cb2cf7daa0390a76ea8af7bcecbe8788927996d7e7a94b20f4cf5b4e12745',
    splitRouter: '3ae07c4d384cefb089c0ce03abf9c47ab55542f4a67fb2277e662da54f27dd1e',
    managed: '3cc9084d248b071214701a4ee7011ffe34895f479d9ac04959a1c1e25dc51765',
  }],
  ['4886a34263f7e1d953d8c7a0773042df74e923c491759e20c85bb4770d63101f', {
    graph: '1545fccb6be98d8032b0842303fef57ce2517586c946f500d9d3ae5f22649daf',
    splitRouter: 'b429fdba66a29a32fd30a8ea9a5aa5adaedd851b4a164e9ceebf04f451aa2ca8',
    managed: '8842904e2976d700981506ab17e001b9a26bc8797fbfb5f0dced6262ca7ebf14',
    orbit: true,
  }],
]);

test('captured 147 graph composes with the existing residency and SPLIT CREATE owners', { skip: !diskCapture }, () => {
  const liveBytes = fs.readFileSync(diskCapture);
  const capture = reviewedDiskCaptures.get(sha(liveBytes));
  assert.ok(capture, 'Unknown disk graph fixture');
  const input = JSON.parse(liveBytes);
  const expected = {
    graphSha256: capture.graph,
    games: {
      create: { id: 'e656cff36a8cd210', sha256: '04fe048cc48ffb7034f3c4f0eac56fb68ccf8e1d7a3f7fafcef6074301ffed0a' },
      patch: { id: 'e0d7883bc1a9fa8c', sha256: 'c35d0d3c92e85cacd8b2eed3cb71a1f18adad31943571b923080677593824f21' },
      splitCreate: { id: 'f3f9a60354d394da', sha256: 'c30cd6a761c258331b36a59d287c3170b916b534bf0326aa28d0783c981a7a33' },
      splitJoin: { id: 'e92e68bf3f08a70c', sha256: '8b312b97a75112d8e10d13642be649cd795f77a506c4925152338b6854c2b074' },
      splitRouter: { id: '8f7bd5b482fe9763', sha256: capture.splitRouter },
      preview: { gameFindId: '8b64bb43086a39e1', operationFindId: 'lk_split_create_result_find_20261113' },
    },
    training: { managed: capture.managed,
      trial: '0023725f5fb81f3ca60baae9df94906fd8a55059318cba7780bae4f166781378' },
  };
  const candidate = composeLevelIntegrationCandidate(input, expected);
  const original = new Map(input.map(n => [n.id, n]));
  const composed = new Map(candidate.map(n => [n.id, n]));
  const gameOnly = composeLevelIntegrationCandidate(input, expected, { includeTraining: false });
  const gameOnlyChanged = new Set([
    ...Object.values(expected.games).flatMap(rule => rule.id ? [rule.id] : []),
    TRIAL_BOOKING_ID, 'lk_split_create_result_handler_20261113',
  ]);
  assert.equal(gameOnly.some(node => node.url === '/lk/level-group-bookings'), false);
  assert.equal(gameOnly.find(node => node.url === '/lk/games/:gameId/level-eligibility').method, 'get');
  for (const node of gameOnly) {
    if (!original.has(node.id)) {
      assert.match(node.id, /^lk_level_(?:cash_split_create|game_preview)_/);
    } else if (!gameOnlyChanged.has(node.id)) {
      assert.deepEqual(node, original.get(node.id), node.id);
    }
  }
  const gameOnlyHub = readSplitCreateBusinessSource(gameOnly.find(node => node.id === TRIAL_BOOKING_ID).func);
  assert.match(gameOnlyHub, /levelCreateAdmission/);
  const hasPadelDay = original.has('pd5245_guard_in');
  const allowedChanges = [
    ...Object.entries(expected.games).filter(([role]) => role !== 'preview')
      .map(([role, { id }]) => ({ id, fields: role === 'splitRouter' ? ['func', 'outputs', 'wires'] : ['func'] })),
    ...[TRIAL_BOOKING_ID, 'lk_trial_group_20261002_router'].map(id => ({ id, fields: ['func', 'wires'] })),
    { id: 'lk_split_create_result_handler_20261113', fields: ['func'] },
    ...(hasPadelDay ? [{ id: 'pd5245_profile_resolve', fields: ['func'] },
      { id: 'pd5245_exercise_resolve', fields: ['func', 'outputs', 'wires'] }] : []),
  ];
  const added = candidate.filter(n => !original.has(n.id));
  assert.equal(added.length, 30 + (hasPadelDay ? 2 : 0));
  assert.ok(added.every(n => /^lk_level_(?:group_local|cash_split_create|game_preview)_/.test(n.id)
    || /^lk_(?:subscription_booking_router_20260804|trial_group_20261002_router)_training_observe(?:_request|_catch)?$/.test(n.id)
    || /^pd5245_level_evaluate(?:_catch)?$/.test(n.id)));
  const candidateBytes = Buffer.from(JSON.stringify(candidate, null, 2) + '\n');
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: 'local-level-b3-20261203',
    allowedChanges, allowedAdditionIds: added.map(n => n.id) });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  const restore = new Set(allowedChanges.map(n => n.id));
  const reverse = candidate.filter(n => original.has(n.id)).map(n => restore.has(n.id) ? original.get(n.id) : n);
  assert.equal(sha(JSON.stringify(reverse)), expected.graphSha256);
  assert.throws(() => composeLevelIntegrationCandidate([...input].reverse(), expected), /base graph drift/);

  const hub = composed.get(TRIAL_BOOKING_ID).func;
  const hubSource = readSplitCreateBusinessSource(hub);
  const originalHub = readSplitCreateBusinessSource(original.get(TRIAL_BOOKING_ID).func);
  for (const [start, end] of [
    ['// SPLIT_CREATE_RECEIPT_V1_BEGIN', '// SPLIT_CREATE_RECEIPT_V1_END'],
    ["if (ctx.step==='residency_context') {", '// Read-only payment recovery for a Friendship'],
  ]) {
    const a = originalHub.indexOf(start), b = originalHub.indexOf(end, a + 1);
    assert.ok(a >= 0 && b > a, start);
    assert.ok(hubSource.includes(originalHub.slice(a, b + end.length)), start);
  }
  if (capture.orbit) {
    const start = originalHub.indexOf('const lk1OrbitExerciseRefusal =');
    const end = originalHub.indexOf('const lk1Quote =', start);
    assert.ok(start >= 0 && end > start);
    assert.ok(hubSource.includes(originalHub.slice(start, end)));
    const previewId = 'lk_subscription_price_preview_20260908_router';
    assert.deepEqual(composed.get(previewId), original.get(previewId));
  }
  assert.throws(() => readSplitCreateBusinessSource(hub.replace('finally', 'catch (err)')), /timing source drift/);

  const prepare = testRuntime(composed.get(expected.games.splitCreate.id).func);
  const mismatch = prepare({ req: { query: { operationId: 'lk-split-create-aaa' },
    headers: { 'idempotency-key': 'lk-split-create-bbb' } }, payload: {} });
  assert.equal(mismatch[1].payload.details.code, 'LEVEL_OPERATION_MISMATCH');
  const malformed = prepare({ payload: { settings: { levelRestriction: { minLevel: 6 } } } });
  assert.equal(malformed[1].payload.details.code, 'LEVEL_RULE_INVALID');

  const router = composed.get(expected.games.splitRouter.id);
  const run = testRuntime(router.func);
  const [actor, station, room] = [1, 2, 3].map(n => `11111111-1111-4111-8111-00000000000${n}`);
  const binding = { clientId: actor, studioId: station, roomId: room, operationId: 'lk-split-create-captured',
    paymentRef: 'fixture-captured-payment', totalAmount: 400 };
  const denied = splitFixture(run, 'create', 'one_time', binding);
  assert.equal(splitDecision(run, denied, 'OUT_OF_RANGE')[1].payload.details.code, 'LEVEL_NOT_ALLOWED');
  const unavailable = splitFixture(run, 'create', 'one_time', binding);
  assert.equal(splitDecision(run, unavailable, 'SOURCE_UNAVAILABLE')[1].statusCode, 503);

  const cash = splitFixture(run, 'create', 'one_time', binding);
  const claim = splitDecision(run, cash, 'ELIGIBLE');
  assert.equal(claim[0], null);
  const journalOutput = original.get(expected.games.splitRouter.id).outputs;
  const write = claim[journalOutput];
  assert.equal(write.payload[2].writeConcern.w, 'majority');
  assert.deepEqual(write.payload[1].$setOnInsert.levelRestriction, rule);
  const duplicate = run({ ...structuredClone(write), payload: { acknowledged: true, upsertedCount: 0, matchedCount: 1 } });
  assert.equal(duplicate[1].statusCode, 202);
  assert.equal(duplicate[0], null);
  const ack = run({ ...write, payload: { acknowledged: true, upsertedCount: 1, matchedCount: 0, upsertedId: write.payload[0]._id } });
  assert.equal(ack[0].method, 'POST');
  assert.match(ack[0].url, /\/exercises$/);

  const subscription = splitFixture(run, 'create', 'subscription', binding);
  const routed = splitDecision(run, subscription, 'ELIGIBLE');
  assert.equal(routed[0], null);
  assert.equal(routed[3]._subscriptionBooking.caller, 'split_create_readonly_preflight');
  assert.equal(routed[3]._subscriptionBooking.operationId, binding.operationId);
  assert.equal(routed[3]._subscriptionBooking.exerciseId, 'preflight:' + binding.operationId);
  if (capture.orbit) assert.equal(routed[3]._subscriptionBooking.prospectiveTarget.maxClientsCount, 4);
});
