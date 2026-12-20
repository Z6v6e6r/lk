import fs from 'node:fs';
import { buildExactGraphContract, validateReviewedFlowContract, sha256 } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

export const routerId = 'lk_subscription_booking_router_20260804';
export const cleanupId = 'organizer_handoff_20260913_cleanup_write_ack';
const joinId = 'e71d73fb91b0c3f0';
const sourceSha = 'aa6df8e4c9e8d628b2c8a21f2eaab0869ee5bccf86b740220debb23f157e5560';
const fragment = name => fs.readFileSync(new URL('./nodered_lk1_hub_nodes/' + name + '.js', import.meta.url), 'utf8');
function replace(source, anchor, replacement) {
  if (source.split(anchor).length !== 2) throw Error('Game seat release anchor drift');
  return source.replace(anchor, () => replacement);
}
export function patchGameSeatRouter(source) {
  const effects = 'const lk1FreeApplyEffect = (ctx, effect) => {';
  const recovery = 'const lk1SeatApplyEffect = (ctx, effect) => {';
  source = replace(source, 'reservationKey: ctx.operationKey, requestId: `lk-seat-release:',
    'reservationKey: ctx.operationKey, requestId: gameSeatKey(owner) || `lk-seat-release:');
  source = replace(source, recovery, recovery + `
  const retry = gameSeatRetry(ctx.lk1SeatRecovery, effect);
  if (retry) {
    ctx.lk1SeatRecovery = retry.state;
    return lk1SeatApplyEffect(ctx, retry.effect);
  }`);
  source = replace(source, effects, fragment('game_seat_attempt') + '\n' + effects + `
  if (ctx.gameSeatRelease) {
    const retry = gameSeatRetry(ctx.lk1FreeCancellation, effect);
    if (retry) {
      ctx.lk1FreeCancellation = retry.state;
      return lk1FreeApplyEffect(ctx, retry.effect);
    }
    if (effect.kind === 'reply') {
      delete ctx.lk1FreeCancellation;
      delete ctx.gameSeatRelease;
      return gameSeatFinish(effect.status === 200 && effect.payload.state === 'SEAT_RELEASED',
        effect.payload.details?.code || 'GAME_SEAT_RELEASE_PENDING');
    }
    if (!ctx.lk1FreeCancellation?.seatOnly || (effect.kind === 'http' && effect.method !== 'GET')) {
      return gameSeatFinish(false, 'GAME_SEAT_EFFECT_INVALID');
    }
  }`);
  const step = "if (ctx.step === 'lk1_free_cancel_effect') {";
  source = replace(source, step, fragment('game_seat_release') + '\n' + step);
  const verify = '&& lk1FreeNativeOperation(rows[0])) return lk1FreeStart(ctx, true);';
  return replace(source, verify, `&& lk1FreeNativeOperation(rows[0])) {
      const owner = rows[0];
      if (ctx.caller === 'http' && owner.category === 'open_game'
        && (owner.state === 'CONFIRMED' || lk1SeatReleasedOperation(owner))) return gameSeatStart(owner);
      return lk1FreeStart(ctx, true);
    }`);
}
export function patchCleanupAck(source) {
  return replace(source, 'return summary;', fragment('game_cleanup_release').trimEnd());
}
export function composeGameSeatRelease(liveBytes) {
  if (sha256(liveBytes) !== sourceSha) throw Error('Game seat release preimage drift');
  const candidate = JSON.parse(liveBytes);
  const node = id => candidate.find(row => row.id === id);
  const cleanup = node(cleanupId), router = node(routerId);
  if (cleanup.z !== router.z || node(joinId).z !== router.z || cleanup.wires[0][0] !== joinId
    || cleanup.outputs !== 1 || router.outputs !== 9) throw Error('Game seat wiring drift');
  for (const [target, patch, destination] of [[cleanup, patchCleanupAck, routerId], [router, patchGameSeatRouter, joinId]]) {
    target.func = patch(target.func);
    new Function('msg', 'node', 'env', 'global', 'context', target.func);
    target.outputs++;
    target.wires.push([destination]);
  }
  const candidateBytes = Buffer.from(JSON.stringify(candidate));
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: 'game-seat-release',
    allowedChanges: [cleanupId, routerId].map(id => ({ id, fields: ['func', 'outputs', 'wires'] })), allowedAdditionIds: [] });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract };
}
