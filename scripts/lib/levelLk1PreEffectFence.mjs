import { readFileSync } from 'node:fs';

export const levelWriterScopeSource = readFileSync(
  new URL('../nodered_games_nodes/legacy_roster_writer_scope.js', import.meta.url),
  'utf8',
) + '\n';

function replace(source, anchor, replacement) {
  if (source.split(anchor).length !== 2) throw Error('LEVEL effect fence source anchor drift: ' + anchor);
  return source.replace(anchor, () => replacement);
}

const before = (source, anchor, addition) => replace(source, anchor, addition + '\n' + anchor);
const after = (source, anchor, addition) => replace(source, anchor, anchor + '\n' + addition);

export function fenceLevelGameReceipt(source) {
  // Both primary confirmation aliases share this receipt node. A hold uses
  // the existing original-operation lookup, including admitted ACK recovery.
  const ownerProjection = '"metadata.levelRosterOwner": 1';
  const projected = source.includes(ownerProjection) ? source : replace(source,
    '"payment.paymentRef": 1, "metadata.paymentRef": 1 } }];',
    '"payment.paymentRef": 1, "metadata.paymentRef": 1, ' + ownerProjection + ' } }];');
  const bound = before(projected, '  return claim(row._id);', `  if (context.receipt.namespace === "padlhub") {
    context.levelLegacyOwnerBound = true;
    context.recoveryOnly ||= levelLegacyWriterHeld(row.id, row);
    context.business[0][levelOwnerPath] = levelOwnerSnapshot(row);
    for (const metadata of [context.business[1].$set.metadata, context.response.payload?.metadata]) {
      if (!metadata || typeof metadata !== "object") continue;
      if (Object.hasOwn(row.metadata ?? {}, "levelRosterOwner")) metadata.levelRosterOwner = row.metadata.levelRosterOwner;
      else delete metadata.levelRosterOwner;
    }
  }`);
  return levelWriterScopeSource + before(bound,
    '  if (context.noWriteRead) return businessRead("read", context.noWriteRead);',
    `  if (context.game && context.receipt.namespace === "padlhub" &&
      (!context.levelLegacyOwnerBound || context.recoveryOnly || levelLegacyWriterHeld(context.game.id))) {
    return lookupReceipt();
  }`);
}

const cleanupQuery = (source) => before(before(source,
  'const SCHEDULER_LEASE_KEY = "lk_split_cleanup_scheduler_lease_until";',
  `const levelRequestedGame = toStr(query.gameId ?? body.gameId);
if ((levelRequestedGame || (levelFenceEnabled && !levelScope)) && levelLegacyWriterHeld(levelRequestedGame)) {
  const held = levelWriterHold(msg, levelRequestedGame);
  return internalScheduler ? [null, null, held] : [null, held, null];
}`),
  'msg._splitCleanupRequest = {',
  `if (!gameId) mongoQuery[levelOwnerPhase] = { $nin: levelProtectedPhases };
if (levelFenceEnabled && !gameId) mongoQuery.id = { $nin: levelScope.games.map((game) => game.legacyId) };`);

const cleanupPrepare = (source) => {
  const guarded = before(
    after(before(source, 'rows.forEach((game) => {', 'let levelHeldCleanupGame = null;'),
      '  if (!gameId) return;', `  if (levelLegacyWriterHeld(gameId, game)) {
    if (requestGameId === gameId && !internalScheduler) levelHeldCleanupGame = gameId;
    return;
  }`), 'if (authorizationFailure) {',
    'if (levelHeldCleanupGame) return [null, levelWriterHold(msg, levelHeldCleanupGame), null];');
  const participant = after(guarded, '      mode: "PARTICIPANT_TIMEOUT",',
    '      levelCleanupOwner: levelOwnerSnapshot(game),\n      levelCleanupUpdatedAt: game.updatedAt ?? { $exists: false },');
  return after(participant, '    mode: "GAME_CLEANUP",',
    '    levelCleanupOwner: levelOwnerSnapshot(game),\n    levelCleanupUpdatedAt: game.updatedAt ?? { $exists: false },');
};

const cleanupRouter = (source) => {
  const saveSnapshot = after(source, '    gameId,\n    reason: toStr(payload.reason) || "PAYMENT_TIMEOUT",',
    '    levelCleanupOwner: payload.levelCleanupOwner,\n    levelCleanupUpdatedAt: payload.levelCleanupUpdatedAt,');
  const preEffect = before(saveSnapshot, '  return requestToken(initialCtx);', `  if (levelLegacyWriterHeld(gameId) || (levelFenceEnabled && !initialCtx.levelCleanupOwner)) {
    initialCtx.blockLocalMutation = true;
    initialCtx.blockReason = "LEGACY_GAME_WRITER_HOLD";
    return finalizeTask(initialCtx);
  }`);
  const hold = `  if (levelLegacyWriterHeld(ctx.gameId) || (levelFenceEnabled && !ctx.levelCleanupOwner)) {
    ctx.blockLocalMutation = true;
    ctx.blockReason = "LEGACY_GAME_WRITER_HOLD";
    return finalizeTask(ctx);
  }`;
  // Allow the already-arrived response to be classified in memory. Guard
  // every subsequent provider send and any local roster write independently.
  const admin = after(preEffect, 'const adminRequest = (ctx, method, path, payload) => {', hold);
  const endUser = after(admin, 'const endUserRequest = (ctx, method, path, payload) => {', hold);
  const finish = after(endUser, 'const finalizeTask = (ctx) => {', `  if (levelLegacyWriterHeld(ctx.gameId)) {
    ctx.blockLocalMutation = true;
    ctx.blockReason = "LEGACY_GAME_WRITER_HOLD";
  }`);
  return before(finish, '  dbMsg._organizerCleanupSummary = summaryMsg;', `  dbMsg.query[levelOwnerPath] = ctx.levelCleanupOwner ?? { $exists: false };
  if (ctx.levelCleanupUpdatedAt !== undefined) dbMsg.query.updatedAt = ctx.levelCleanupUpdatedAt;`);
};

const cleanupLock = (source) => before(before(source, 'const id = value => String(value || "").trim().toLowerCase();',
  `if (task && (levelLegacyWriterHeld(task.gameId, game) || (levelFenceEnabled && !task.levelCleanupOwner)
  || (task.levelCleanupOwner && JSON.stringify(task.levelCleanupOwner) !== JSON.stringify(levelOwnerSnapshot(game))))) {
  return [null, levelWriterHold(msg, task.gameId)];
}`),
  'const executorToken =', 'query[levelOwnerPath] = levelOwnerSnapshot(game);');

// This pause only releases the original executor's lock. A fenced row keeps
// that state available for the original owner's reconciliation.
const cleanupPause = (source) => before(
  after(source, 'if (!msg._organizerCleanupKey) return [null,msg];',
    'if (levelLegacyWriterHeld(msg.payload?.gameId)) return [null, msg];'),
  'return [msg,null];',
  'msg.payload[0][levelOwnerPath] = msg._organizerCleanupTask?.levelCleanupOwner ?? { $exists: false };');

const leaveHold = (source, anchor, port = '[null, held]') => before(source, anchor, `if (ctx && levelLegacyWriterHeld(ctx.gameId, ctx.game)) {
  const held = levelWriterHold(msg, ctx.gameId, ctx.operationId);
  return ${port};
}`);

const leaveLock = (source) => before(before(source, 'const organizerIds =',
  'if (levelLegacyWriterHeld(ctx.gameId, game)) return [null, levelWriterHold(msg, ctx.gameId, ctx.operationId)];'),
  'msg.payload = [query,', 'query[levelOwnerPath] = levelOwnerSnapshot(game);');

export const levelRetryOwnerQuery = levelWriterScopeSource + `
const candidates = (Array.isArray(msg.payload) ? msg.payload : []).filter((operation) =>
  typeof operation?.gameId === "string" && operation.gameId && !levelLegacyWriterHeld(operation.gameId)
);
if (candidates.length === 0) return [null, msg];
const batch = candidates.slice(0, 100);
msg._levelRetryBatch = { batch, remaining: candidates.slice(100) };
msg.payload = { id: { $in: [...new Set(batch.map((operation) => operation.gameId))] }, archived: { $ne: true } };
return [msg, null];
`;

export const levelRetryOwnerVerify = levelWriterScopeSource + `
const state = msg._levelRetryBatch;
delete msg._levelRetryBatch;
if (msg.error || !state || !Array.isArray(msg.payload)) {
  return [null, null, levelWriterHold(msg)];
}
const games = new Map();
for (const row of msg.payload) {
  if (typeof row?.id !== "string") continue;
  games.set(row.id, games.has(row.id) ? null : row);
}
const admitted = state.batch.find((operation) => {
  const game = games.get(operation.gameId);
  return game && !levelLegacyWriterHeld(operation.gameId, game);
});
if (admitted) {
  msg.payload = [admitted];
  return [msg, null, null];
}
if (state.remaining.length) {
  msg.payload = state.remaining;
  return [null, msg, null];
}
const first = state.batch[0];
return [null, null, levelWriterHold(msg, first?.gameId, first?.operationId)];
`;

const retryQuery = (source) => replace(source, '  $or: candidates,', `  $or: candidates,
  ...(levelFenceEnabled ? { gameId: levelScope
    ? { $type: "string", $ne: "", $nin: levelScope.games.map((game) => game.legacyId) }
    : { $in: [] } } : {}),`);

// This anchor is in the new JOIN branch after the trusted original confirmation returns.
const splitJoinOwnerFence = (source) => before(source,
  'const body = msg._splitJoinBody && typeof msg._splitJoinBody === "object" ? msg._splitJoinBody : {};',
  `const levelJoinGameId = msg._splitJoinGameId;
const levelJoinTenant = levelEnv("PADLHUB_PLATFORM_TENANT_KEY");
const levelJoinOwner = game.metadata?.levelRosterOwner;
// Older LEGACY markers pin a tenant and handoff without a canonical mapping.
const levelJoinLegacyOwner = typeof levelJoinTenant === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(levelJoinTenant)
  && game.tenantKey === levelJoinTenant
  && levelJoinOwner && typeof levelJoinOwner === "object" && !Array.isArray(levelJoinOwner)
  && levelJoinOwner.phase === "LEGACY" && levelJoinOwner.tenantKey === levelJoinTenant
  && typeof levelJoinOwner.handoffId === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(levelJoinOwner.handoffId)
  && (!Object.hasOwn(levelJoinOwner, "canonicalId")
    || (typeof levelJoinOwner.canonicalId === "string"
      && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(levelJoinOwner.canonicalId)));
if (msg.error || rows.length !== 1 || typeof levelJoinGameId !== "string" || !levelJoinGameId
    || game.id !== levelJoinGameId || game.archived === true
    || (levelJoinTenant && game.tenantKey != null && game.tenantKey !== levelJoinTenant)
    || levelLegacyWriterHeld(levelJoinGameId, game)
    || (Object.hasOwn(game.metadata ?? {}, "levelRosterOwner") && !levelJoinLegacyOwner)) {
  return [null, levelWriterHold(msg, levelJoinGameId), null, null];
}`);

export const levelPreEffectFences = new Map([
  ['e92e68bf3f08a70c', splitJoinOwnerFence],
  ['dcd649158bd8df8e', cleanupQuery],
  ['9508f8e0ae8d282a', cleanupPrepare],
  ['bcc3dccf8d64f9bb', cleanupRouter],
  ['organizer_handoff_20260913_cleanup_build', cleanupLock],
  ['organizer_handoff_20260913_cleanup_pause', cleanupPause],
  ['lk_staff_player_leave_authorize_20260812', (source) => after(source,
    'if (!game) return respond(404, "GAME_NOT_FOUND", "Game not found", input);',
    'if (levelLegacyWriterHeld(input.gameId, game)) return [null, levelWriterHold(msg, input.gameId)];')],
  ['lk_split_leave_operation_start_build_20260801', (source) => leaveHold(source, 'const bookingIds =')],
  ['lk_split_leave_operation_claim_build_20260801', (source) => leaveHold(source, 'if (!ctx || !ctx.operationKey')],
  ['lk_split_leave_retry_query_20260801', retryQuery],
  ['lk_split_leave_retry_select_20260801', (source) => after(source, 'if (!operation) return [null, msg];',
    'if (levelLegacyWriterHeld(operation.gameId)) return [null, levelWriterHold(msg, operation.gameId, operation.operationId)];')],
  ['lk_split_leave_retry_hydrate_20260801', (source) => after(source, 'if (!ctx || !game) return [null, null, msg, null];',
    'if (levelLegacyWriterHeld(ctx.gameId, game)) return [null, null, levelWriterHold(msg, ctx.gameId, ctx.operationId), null];')],
  ['organizer_handoff_20260913_provider_build', leaveLock],
  ['organizer_handoff_20260913_local_build', leaveLock],
  ['organizer_handoff_20260913_daily_build', leaveLock],
  ['organizer_handoff_20260913_release', (source) => before(
    after(source, 'if (!ctx?.operationKey) return [null, msg];',
      'if (levelLegacyWriterHeld(ctx.gameId, ctx.game)) return [null, msg];'),
    'return [msg, null];',
    'msg.payload[0][levelOwnerPath] = levelOwnerSnapshot(ctx.game);')],
  ['9878400d518ebcbd', (source) => after(source,
    'const upstream = (ctx, method, url, payload, authHeader = ctx.upstreamAuthHeader) => {',
    `  if (levelLegacyWriterHeld(ctx.gameId, ctx.game)) {
    const held = levelWriterHold(msg, ctx.gameId, ctx.operationId);
    return ctx.backgroundRetry ? [null, null, held] : [null, held];
  }`)],
  ['lk_split_leave_daily_limit_route_20260811', (source) => leaveHold(source,
    'if (!ctx) return retry(ctx, "context_missing");', '[null, null, null, held]')],
  ['lk_split_leave_game_update_build_20260801', (source) => before(
    leaveHold(source, 'if (!ctx || !isObj(ctx.game))', '[null, null, held]'),
    'if (game.updatedAt !== undefined)', 'query[levelOwnerPath] = levelOwnerSnapshot(game);')],
]);
