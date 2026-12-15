import { attachLevelCheckout } from './gameLevelCheckout.mjs';
import { readFileSync } from 'node:fs';

// Inputs are private, preimage-checked GAME-only projections. Never run a
// combined TRAINING graph through this overlay.
function replaceOnce(node, anchor, next) {
  if (node.func.split(anchor).length !== 2) throw Error('GAME_SOURCE_DRIFT:' + node.id);
  node.func = node.func.replace(anchor, () => next);
}

export function hardenGameProjection(nodes, phase) {
  if (!['forward', 'stop'].includes(phase)) throw Error('GAME_PHASE');
  const get = id => nodes.find(x => x.id === id);
  const patch = get('e0d7883bc1a9fa8c');
  // Do not let a caller synthesize authority, clear a range or replace a
  // protected roster through the generic patch. Keep the existing error path.
  const start = patch.func.indexOf('const canonicalRosterBridgeEnabled = (() => {');
  const end = patch.func.indexOf('&& (Object.prototype.hasOwnProperty.call(body, "participants")', start);
  if (start < 0 || end < 0 || end - start > 540) throw Error('GAME_PATCH_DRIFT');
  replaceOnce(patch, patch.func.slice(start, end + 3), 'if (');
  replaceOnce(patch, 'if (isObj(setDoc.metadata)) delete setDoc.metadata.levelRosterOwner;', `
if (isObj(setDoc.metadata)) {
  delete setDoc.metadata.levelRosterOwner;
  const marker = msg._organizerGuardSnapshot?.privateGame?.metadata?.levelRosterOwner;
  if (marker) setDoc.metadata.levelRosterOwner = marker;
}`);
  replaceOnce(patch, '"metadata.levelRosterOwner.phase": { $nin: ["DRAIN", "CANONICAL"] }',
    '"metadata.levelRosterOwner": levelOwnerSnapshot(msg._organizerGuardSnapshot?.privateGame), "metadata.levelRosterOwner.phase": { $nin: ["DRAIN", "CANONICAL"] }');
  const split = get('8f7bd5b482fe9763');
  if (split.outputs !== 7 || split.wires[5][0] !== 'lk_level_cash_split_create_write_v1'
      || split.wires[6][0] !== 'paid_split_join_db_dispatch_v1' || !get('lk_create_card_v1')) throw Error('GAME_OUTPUT_DRIFT');
  // Output 6 belongs to CASH, 7 to the JOIN journal. Preserve the newer fast
  // CREATE card on its own output. No receipt or write may go to another sink.
  split.outputs++;
  split.wires.push(['lk_create_card_v1']);
  replaceOnce(split, 'return [null, null, null, null, null, { req: msg.req, res: msg.res,',
    'return [null, null, null, null, null, null, null, { req: msg.req, res: msg.res,');
  replaceOnce(split, 'if (record) record.resultRosterSnapshot = write.payload.$set.resultRosterSnapshot;', `
    if (record) {
      if (!body.tenantKey || record.tenantKey !== body.tenantKey || body.tenantKey !== subscription.tenantKey)
        return fail(202, 'LK1 CREATE card unavailable');
      record.resultRosterSnapshot = write.payload.$set.resultRosterSnapshot;
      if (Object.hasOwn(body.settings, 'levelRestriction')) record.settings.levelRestriction = body.settings.levelRestriction;
    }`);
  const booking = get('lk_subscription_booking_router_20260804');
  replaceOnce(booking, 'record.createReceipt.card = card;', `
      if (!ctx.levelCreateAdmission || ctx.levelCreateAdmission.tenantKey !== ctx.tenantKey)
        return lk1Stop(ctx, "LK1_CREATE_LEVEL_ADMISSION_UNAVAILABLE");
      card.settings.levelRestriction = ctx.levelCreateAdmission.levelRestriction;
      record.createReceipt.card = card;`);
  const create = get('lk_game_future_ecp60_create');
  replaceOnce(create, 'record.tenantKey = tenantKey;', `
if (waitlist.length || participants.some(p => !p.id || p.id !== auth.actorClientId) || participants.length > 1)
  return fail(403, 'GAME_ROSTER_COMMAND_REQUIRED');
if (!originalOperationId) {
  if (${phase === 'stop'} || env.get('LK_GAME_LEVEL_STOP_NEW') !== 'false'
    || env.get('LK_GAME_LEVEL_MODE') !== 'enforce') return fail(503, 'GAME_ADMISSION_STOPPED');
  try {
    const decision = await global.get('gameAdmissionV2')({
      action: 'CREATE_GAME', gameId,
      draft: { verified: true, takesSeat: participants.length === 1,
        actor: { clientId: auth.actorClientId, tenantKey, phone: auth.actorPhoneNorm },
        game: { id: gameId, tenantKey, settings: { levelRestriction: range.rule } } },
    });
    if (decision?.allow !== true) return fail(403, 'GAME_LEVEL_DENIED');
  } catch { return fail(503, 'GAME_LEVEL_UNAVAILABLE'); }
}
record.tenantKey = tenantKey;`);
  const bridge = get('legacy_roster_bridge_prepare_20260816');
  replaceOnce(get('lk_create_card_v1'), "'settings.ratingGame': record.settings.ratingGame,", `
      ...(Object.hasOwn(record.settings, 'levelRestriction')
        ? { 'settings.levelRestriction': { $exists: true, $eq: record.settings.levelRestriction } }
        : { 'settings.levelRestriction': { $exists: false } }),
      'settings.ratingGame': record.settings.ratingGame,`);
  if (phase === 'forward') {
    const join = get('e92e68bf3f08a70c');
    const body = 'const body = msg._splitJoinBody && typeof msg._splitJoinBody === "object" ? msg._splitJoinBody : {};';
    replaceOnce(join, body, body + `
  if (body.reservationId != null && (!levelGameInvitationId(body.reservationId)
    || (body.canonicalReservationId != null && body.canonicalReservationId !== body.reservationId))) {
    return fail(409, "Не удалось подтвердить резерв");
  }`);
    replaceOnce(join, 'levelGameReservationId: levelGameInvitationId(body.canonicalReservationId)',
      'levelGameReservationId: levelGameInvitationId(body.canonicalReservationId ?? body.reservationId)');
  }
  const source = name => readFileSync(new URL('../nodered_games_nodes/fn_legacy_roster_bridge_' + name + '.js', import.meta.url), 'utf8');
  const response = get('legacy_roster_bridge_response_20260816');
  const currentResponse = source('response');
  const endResponse = currentResponse.indexOf('const projection = isObj(payload?.projection)');
  if (endResponse < 0) throw Error('GAME_ROSTER_RESPONSE_DRIFT');
  response.func = `if (["MY_ROSTER", "DECLINE_OFFER"].includes(msg._legacyRosterBridge?.command)) {
    ${currentResponse.slice(0, endResponse)}
    return [null, null];
  }\n` + response.func;
  // Leave the stop/read-only copy of the #658 owner intact.
  if (phase === 'forward') {
    const allow = ': command === "JOIN_GAME" && !invitationId &&';
    const bind = 'if (levelScope && command === "JOIN_GAME")';
    for (const [anchor, next] of [[allow, ': ["JOIN_GAME", "JOIN_WAITLIST"].includes(command) &&'],
      [bind, 'if (levelScope && ["JOIN_GAME", "JOIN_WAITLIST"].includes(command))']]) {
      const index = bridge.func.lastIndexOf(anchor);
      if (index < 0 || bridge.func.split(anchor).length !== 3) throw Error('GAME_HANDOFF_DRIFT');
      bridge.func = bridge.func.slice(0, index) + next + bridge.func.slice(index + anchor.length);
    }
    const authority = get('level_roster_authority_verify_v1');
    replaceOnce(authority, 'if (!receipt || !marker', `
const decision = msg._gameAdmissionV2;
const revision = Number.isSafeInteger(game?.revision) ? String(game.revision) : game?.updatedAt;
if (!decision?.allow || !Number.isSafeInteger(decision.issuedAt) || !/^[a-f0-9]{64}$/.test(decision.ticket || '')
  || decision.gameId !== game?.id || decision.gameRevision !== revision
  || game.tenantKey !== levelScope?.tenantKey || game.status !== 'PAID'
  || String(decision.revision) !== env.get('LK_GAME_LEVEL_POLICY_REVISION')
  || !receipt || !marker`);
    replaceOnce(authority, 'msg.headers = receipt.headers;', `msg.headers = { ...receipt.headers,
      "X-Phub-Game-Revision": decision.gameRevision,
      "X-Phub-Game-Policy-Revision": String(decision.revision),
      "X-Phub-Game-Request": decision.requestId,
      "X-Phub-Game-Time": String(decision.issuedAt),
      "X-Phub-Game-Ticket": decision.ticket,
      "X-Phub-Game-Actor": decision.clientId };`);
  }
  bridge.func = String.raw`
const gameRequest = msg.payload;
const gameCommand = String(gameRequest?.command || '').trim().toUpperCase();
if (['MY_ROSTER', 'DECLINE_OFFER'].includes(gameCommand)) {
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/internal\/api\/v1$/.test(env.get('PADLHUB_PLATFORM_INTERNAL_API_BASE_URL'))
    || (gameCommand === 'DECLINE_OFFER' && (${phase === 'stop'} || env.get('LK_GAME_LEVEL_STOP_NEW') !== 'false'))) {
    return [null, { req: msg.req, res: msg.res, statusCode: 503, payload: { code: 'GAME_ROSTER_HOLD' } }];
  }
  msg.followRedirects = false;
  ${source('prepare')}
}
if (['JOIN_GAME', 'JOIN_WAITLIST'].includes(gameCommand)) {
  const deny = (statusCode, code) => [null, {
    req: msg.req, res: msg.res, statusCode, headers: { 'Cache-Control': 'no-store' }, payload: { code }
  }];
  if (${phase === 'stop'} || env.get('LK_GAME_LEVEL_STOP_NEW') !== 'false'
    || env.get('LK_GAME_LEVEL_MODE') !== 'enforce') return deny(503, 'GAME_ADMISSION_STOPPED');
  try {
    const authorization = msg.req?.headers?.authorization;
    const decision = await global.get('gameAdmissionV2')({
      gameId: msg.req?.params?.gameId, authorization,
      idempotencyKey: msg.req?.headers?.['idempotency-key'],
      action: gameCommand, invitationId: gameCommand === 'JOIN_GAME' ? gameRequest.invitationId : null
    });
    if (decision?.allow !== true) return deny(403, decision?.code || 'GAME_LEVEL_DENIED');
    if (!env.get('PADLHUB_LEGACY_ROSTER_WRITER_SCOPE')) return deny(503, 'GAME_OWNER_REQUIRED');
    msg._gameAdmissionV2 = decision;
  } catch { return deny(503, 'GAME_LEVEL_UNAVAILABLE'); }
}
` + bridge.func;
  if (phase === 'forward') {
    // The pinned owner must also re-validate actor and revision atomically.
    replaceOnce(booking, "return target !== null && proof?.resume === 'create'",
      "return env.get('LK_GAME_LEVEL_STOP_NEW') === 'false' && proof?.mode === 'ENFORCE' && target !== null && proof?.resume === 'create'");
    replaceOnce(split, 'if (!tenantId || (create && tenantId !== gameTenant)', 'if (!tenantId || tenantId !== gameTenant');
    for (const [node, anchor, failure] of [
      [get('lk_level_game_preview_v1_router'), 'const verdict = levelGameD04Result(msg.payload,', 'return previewUnavailable();'],
      [split, 'const verdict = levelGameD04Result(response,', 'return levelGameSplitFailure();'],
    ]) {
      const result = node === split ? 'response' : 'msg.payload';
      replaceOnce(node, anchor, `if (${result}?.mode !== 'ENFORCE' || String(${result}.policyRevision) !== env.get('LK_GAME_LEVEL_POLICY_REVISION')) ${failure}\n  ${anchor}`);
    }
  }
  if (phase === "forward") attachLevelCheckout(get, replaceOnce);
  return nodes;
}
