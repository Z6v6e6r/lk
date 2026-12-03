import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { composePaidJoinRouter } from '../patch_live_paid_join_recovery.mjs';
import { composeLevelIntegrationCandidate } from '../prepare_level_integration_candidate.mjs';
import { trialGroupNodes, TRIAL_BOOKING_ID } from '../prepare_trial_group_eligibility_candidate.mjs';
import { patchLevelGameCreate, patchLevelSplitCreatePrepare, patchLevelSplitRouter } from '../lib/levelGameBookingSources.mjs';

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
const anchor = { ratingNumeric: 6, scale: 'padel-rating-grade-v1', capturedAt: '2026-01-01T10:00:00.000Z' };
const gameContext = { revision: '2', organizerClientId: 'synthetic-organizer', anchor, individualRuleState: 'RESOLVED' };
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

function splitContext(action, paymentMode) {
  return {
    action, step: 'verify_room_studio', clientId: 'synthetic-actor', clientPhone: '79990000000',
    userAuthHeader: 'Bearer fixture', tenantKey: 'synthetic', levelGameTenant: 'synthetic',
    levelGameRange: { rule }, operationId: 'synthetic-operation', gameId: 'synthetic-game',
    ...(action === 'join' ? { levelGameJoinContext: gameContext } : {}),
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
  msg.payload = { id: 'synthetic-actor', phone: '79990000000' };
  const result = fn(msg);
  assert.ok(result[0]);
  assert.match(msg.url, /internal\/game-eligibility\/evaluate$/);
  assert.ok(!msg.headers.Authorization);
  const input = msg.payload;
  msg.responseUrl = msg.url;
  msg.statusCode = 200;
  msg.payload = { schemaVersion: 1, activityId: input.activityId, action: input.action, requestId: input.requestId,
    tenantId: input.tenantId, enforced: true, shadow: false,
    decision: code === 'ELIGIBLE' ? 'ALLOW' : 'DENY', code, retryable: code === 'SOURCE_UNAVAILABLE',
    rule: { minLevel: input.minLevel, maxLevel: input.maxLevel },
    ...(input.policyContract ? {
      policyContract: input.policyContract, policySource: 'SETTINGS', policyRevision: 4, mode: 'ENFORCE',
      gameContextRevision: input.gameContext.revision, clientId: input.clientId,
      anchor: { ...(input.gameContext.anchor ?? { ...anchor, capturedAt: new Date().toISOString() }),
        organizerClientId: input.gameContext.organizerClientId, source: 'CUP_CANONICAL' }, evaluatedAt: new Date().toISOString(),
      individualRuleState: input.gameContext.individualRuleState,
      individualRange: input.minLevel === null ? null : { minLevel: input.minLevel, maxLevel: input.maxLevel },
      corridorApplied: true, networkRange: { minLevel: 5.75, maxLevel: 6.25 }, rule: { minLevel: 5.75, maxLevel: 6.25 },
      player: { level: 6, grade: 'A' },
    } : {}),
    ...patch };
  return fn(msg);
}

test('split checks new organizer and new JOIN ahead of the provider or subscription dispatch', () => {
  const fn = testRuntime(patchLevelSplitRouter(source('fn_split_router')));
  for (const [action, pay] of [['create', 'one_time'], ['join', 'one_time'], ['join', 'subscription']]) {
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
  const historical = { levelGameRange: { rule: null }, levelGameJoinContext: { ...gameContext, anchor: null } };
  const enforce = splitFixture(writer, 'join', 'one_time', historical);
  const denied = splitDecision(writer, enforce, 'SOURCE_UNAVAILABLE', { reason: 'GAME_ANCHOR_UNRESOLVED',
    corridorApplied: false, anchor: null, networkRange: null, rule: null });
  assert.equal(denied[0], null);
  assert.equal(denied[1].statusCode, 503);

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
    { policyContract: undefined }, { policySource: 'SETTINGS_CACHED' }, { policyRevision: -1 },
    { evaluatedAt: '2026-01-01T00:00:00.000Z' }, { requestId: 'other-request' },
    { gameContextRevision: '3' }, { clientId: 'other-player' }, { corridorApplied: false },
    { anchor: { ...anchor, ratingNumeric: 7 } }, { rule: { minLevel: 5, maxLevel: 7 } },
    { rule: { minLevel: 5.8, maxLevel: 6 } }, { individualRuleState: 'UNRESOLVED' },
    { player: null }, { player: { level: 7, grade: 'A' } },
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
  const stopped = splitFixture(writer, 'create', 'one_time', nr);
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

test('D04 split context accepts only the organizer-bound canonical snapshot from the game row', () => {
  const resolve = new Function(read('nodered_level_game_nodes/rule.js') + '\n'
    + read('nodered_level_game_nodes/d04.js') + '\nreturn levelGameStoredJoinContext;')();
  const stored = { schemaVersion: 1, source: 'CUP_CANONICAL', organizerClientId: gameContext.organizerClientId, ...anchor };
  const game = { revision: 2, organizer: { id: gameContext.organizerClientId },
    settings: { levelAnchor: stored } };
  assert.deepEqual(resolve(game), gameContext);
  assert.deepEqual(resolve({ ...game, organizer: { id: 'later-owner' } }), gameContext);
  assert.deepEqual(resolve({ revision: 3, settings: { levelRestriction: { minLevel: 4 } } }),
    { revision: '3', organizerClientId: null, anchor: null, individualRuleState: 'UNRESOLVED' });
  for (const patch of [
    { source: 'VIVA' }, { organizerClientId: null }, { ratingNumeric: 7.000001 }, { capturedAt: '2026-02-31T10:00:00Z' },
  ]) {
    assert.deepEqual(resolve({ ...game, settings: { levelAnchor: { ...stored, ...patch } } }), { ...gameContext, anchor: null });
  }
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
  const flow = [{ id: 'synthetic-tab', type: 'tab' }, { id: 'synthetic-mongo', type: 'mongodb4-client' },
    { id: TRIAL_BOOKING_ID, type: 'function', func: managed }, ...trial, gameRead, operationRead,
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
  assert.throws(() => composeLevelIntegrationCandidate(flow, { ...pins,
    games: { ...pins.games, preview: { ...preview, operationFindId: gameRead.id } } }), /canonical/);
});
