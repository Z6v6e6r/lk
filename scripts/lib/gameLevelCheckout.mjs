import { readFileSync } from 'node:fs';
import { withSplitSeat } from './legacySplitReserveSource.mjs';
import { visitLifecycleRuntimeSource } from './subscriptionVisitRuntimeSource.mjs';

const source = name => readFileSync(new URL('../nodered_games_nodes/fn_' + name + '.js', import.meta.url), 'utf8');

// Adapt only the reviewed checkout/receipt fragments. The old LK1 journal
// remains the exclusive owner outside the canonical handoff.
export function attachLevelCheckout(get, replaceOnce) {
  const query = get('a17820b033171104');
  const held = 'if (levelEnv("PADLHUB_LEGACY_ROSTER_FENCE_ENABLED") === "true" && (!levelScope || levelGame(levelRequestGame))) {';
  // This output only reads the scoped game. The stored marker and the
  // authenticated reservation are independent checks downstream.
  replaceOnce(query, held, String.raw`
const requestedSeat = msg.payload?.reservationId;
const oldSeat = msg.payload?.canonicalReservationId;
const seatRead = !!levelGame(levelRequestGame) && levelFenceEnabled
  && levelEnv('PADLHUB_LEGACY_ROSTER_ADMISSION_ENABLED') === 'true'
  && levelEnv('PADLHUB_LEGACY_ROSTER_CONTINUATION_ENABLED') === 'true'
  && levelEnv('PADLHUB_LEGACY_ROSTER_BRIDGE_ENABLED') === 'true'
  && levelEnv('LK_GAME_LEVEL_STOP_NEW') === 'false' && levelEnv('LK_GAME_LEVEL_MODE') === 'enforce'
  && levelEnv('LK_PAID_SPLIT_JOIN_RECOVERY_ENABLED') !== '1'
  && /^Bearer \S+$/i.test(msg.req?.headers?.authorization ?? '')
  && (oldSeat == null || oldSeat === requestedSeat) && typeof requestedSeat === 'string'
  && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(requestedSeat);
msg._levelSeatRead = seatRead;
if (!seatRead && ((levelFenceEnabled && !levelScope) || levelGame(levelRequestGame) || requestedSeat != null || oldSeat != null)) {`);
  replaceOnce(query, 'msg.payload = { id: gameId, archived: { $ne: true } };',
    'msg.payload = { id: gameId, archived: { $ne: true }, ...(seatRead ? { tenantKey: levelScope.tenantKey, ...levelMarker(gameId) } : {}) };');
  const prepare = get('e92e68bf3f08a70c');
  const router = get('8f7bd5b482fe9763');
  const finalize = get('lk_subscription_booking_finalize_20260804');
  const gateway = get('lk_subscription_booking_router_20260804');
  const canonical = get('legacy_payment_confirm_canonical_prepare_20260816');
  const owned = `
const canonicalSeatOwner = (game, id) => {
  const marker = levelMarker(id);
  return !!marker && levelFenceEnabled && game?.tenantKey === levelScope.tenantKey
    && game.status === 'PAID' && game.archived !== true && game.metadata?.splitPayment?.enabled === true
    && levelTransport(levelEnv('PADLHUB_PLATFORM_INTERNAL_API_BASE_URL'))
    && levelEnv('PADLHUB_LEGACY_ROSTER_BRIDGE_ENABLED') === 'true'
    && levelEnv('PADLHUB_LEGACY_ROSTER_CONTINUATION_ENABLED') === 'true'
    && Object.entries(marker).every(([path, value]) => game.metadata?.levelRosterOwner?.[path.split('.').at(-1)] === value);
};
`;
  replaceOnce(prepare, '  const confirmRows = Array.isArray(msg.payload)', owned + '  const confirmRows = Array.isArray(msg.payload)');
  replaceOnce(prepare, '  const confirmMetadata = confirmGame.metadata', `
  if (levelScopeRaw && (confirmRows.length !== 1 || !canonicalSeatOwner(confirmGame, confirmCtx.gameId)))
    return [null, levelWriterHold(msg, confirmCtx.gameId), null, null];
  const confirmMetadata = confirmGame.metadata`);
  const start = 'const levelJoinGameId = msg._splitJoinGameId;';
  replaceOnce(prepare, start, owned + start + `
const reservation = msg._splitJoinBody?.reservationId;
const seatCheckout = msg._levelSeatRead === true && canonicalSeatOwner(game, levelJoinGameId)
  && levelEnv('LK_GAME_LEVEL_STOP_NEW') === 'false' && levelEnv('LK_GAME_LEVEL_MODE') === 'enforce'
  && levelEnv('PADLHUB_LEGACY_ROSTER_ADMISSION_ENABLED') === 'true'
  && levelGameInvitationId(reservation) === reservation && typeof reservation === 'string'
  && levelEnv('LK_PAID_SPLIT_JOIN_RECOVERY_ENABLED') !== '1';
if ((msg._levelSeatRead || levelGame(levelJoinGameId)) && !seatCheckout) return [null, levelWriterHold(msg, levelJoinGameId), null, null];
`);
  replaceOnce(prepare, `    || levelLegacyWriterHeld(levelJoinGameId, game)
    || (Object.hasOwn(game.metadata ?? {}, "levelRosterOwner") && !levelJoinLegacyOwner))`,
  `    || (!seatCheckout && (levelLegacyWriterHeld(levelJoinGameId, game)
    || (Object.hasOwn(game.metadata ?? {}, "levelRosterOwner") && !levelJoinLegacyOwner))))`);
  // STOP_NEW keeps the private read of an existing BOUND result available.
  // Never send a provider request for an unbound reservation.
  replaceOnce(prepare, "if (env.get('LK_GAME_LEVEL_STOP_NEW') === 'true') {",
    "if (env.get('LK_GAME_LEVEL_STOP_NEW') === 'true' && !(msg._legacyPaymentConfirmTrusted === true && levelCanReadOriginal())) {");
  prepare.func = `const levelCanReadOriginal = () => env.get('PADLHUB_LEGACY_ROSTER_CONTINUATION_ENABLED') === 'true'
    && env.get('PADLHUB_LEGACY_ROSTER_BRIDGE_ENABLED') === 'true'
    && !!env.get('PADLHUB_LEGACY_ROSTER_WRITER_SCOPE');\n` + withSplitSeat(prepare.func, 'prepare', true);
  replaceOnce(prepare, "ctx.operationType === 'TRANSACTION' && (output[0] || output[3])",
    "['TRANSACTION', 'SUBSCRIPTION_BOOKING'].includes(ctx.operationType) && (output[0] || output[3])");

  // Retain original operation, receipt, debit time and mixed-visit evidence.
  const from = 'if (ctx.step === "confirm_transaction_lookup") {';
  const until = 'if (ctx.step === "legacy_pricing_booking") {';
  const proof = text => {
    const i = text.indexOf(from), j = text.indexOf(until, i);
    if (i < 0 || j < 0 || text.lastIndexOf(from) !== i) throw Error('GAME_CHECKOUT_PROOF_DRIFT');
    return text.slice(i, j);
  };
  replaceOnce(router, proof(router.func), proof(source('split_router')));
  router.func = withSplitSeat(router.func, 'router', true);
  replaceOnce(router, "seat.checkout.operationType !== 'TRANSACTION'", 'seat.checkout.operationType !== ctx.operationType');
  finalize.func = withSplitSeat(finalize.func, 'finalize', true);
  gateway.func = 'if (msg._legacyPaymentConfirmTrusted && msg._splitCtx?.cardProof) {\n'
    + visitLifecycleRuntimeSource() + source('legacy_mixed_visit') + '\n}\n' + gateway.func;
  const marker = '    verifiedAt: evidence.verifiedAt,';
  replaceOnce(canonical, marker, marker + `
    ...(evidence.paidAt ? { paidAt: evidence.paidAt } : {}),
    ...(evidence.visit ? { visit: evidence.visit } : {}),`);
}
