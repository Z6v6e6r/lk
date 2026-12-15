import fs from 'node:fs';
import { buildExactGraphContract, validateReviewedFlowContract, sha256 } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';
import { routerId } from './patch_nodered_game_seat_release.mjs';

// Upgrade the installed seat-only protocol without replaying its historical graph patch.
export function withGameSeatReceipt(source) {
  const fragment = fs.readFileSync(new URL('./nodered_lk1_hub_nodes/game_seat_receipt.js', import.meta.url), 'utf8');
  const anchor = "    if (code !== 'NOT_APPLICABLE' && payload.refundMethod === 'SERVICE') {";
  if (source.split(anchor).length !== 2 || source.includes('payload.gameSeatReceipt')) {
    throw Error('Game seat receipt anchor drift');
  }
  return source.replace(anchor, () => anchor + '\n' + fragment.trimEnd());
}

export function composeGameSeatReceipt(liveBytes) {
  if (sha256(liveBytes) !== 'f61d7b5d718566d96d02e3a753f1935cb8b138703799e3ccabe3a7dc50612098') {
    throw Error('Game seat receipt preimage drift');
  }
  const graph = JSON.parse(liveBytes);
  const target = graph.find(n => n.id === routerId);
  const before = JSON.stringify(target.func);
  target.func = withGameSeatReceipt(target.func);
  new Function('msg', 'node', 'env', 'global', 'context', target.func);
  // Keep the installed serialization, including the native node order.
  const source = liveBytes.toString('utf8');
  if (source.split(before).length !== 2) throw Error('Game seat receipt serialization drift');
  const candidateBytes = Buffer.from(source.replace(before, () => JSON.stringify(target.func)));
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: 'game-seat-receipt',
    allowedChanges: [{ id: routerId, fields: ['func'] }], allowedAdditionIds: [] });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract };
}

// Offline only. If Node-RED would serialize different disk bytes, stop and
// requalify the pair rather than admitting a second digest to the guard.
export function prepareGameSeatReceiptGuard(guardBytes, candidateBytes) {
  if (sha256(guardBytes) !== '26f4ef3a793477c1684d3c06bbd0b8ef6bebdc66bf2ce26bc9c715cef5b14477'
    || sha256(candidateBytes) !== '6f3ddf5eb7d0b4b4659d9a4e7a3b990f56beb49a6e42a280d5fb9b74eaad91ba') {
    throw Error('Game seat receipt worker preimage drift');
  }
  const router = JSON.parse(candidateBytes).find(n => n.id === routerId);
  const forward = Buffer.from(guardBytes.toString()
    .replace('f61d7b5d718566d96d02e3a753f1935cb8b138703799e3ccabe3a7dc50612098', sha256(candidateBytes))
    .replace('647b3fc78f92f59ae90f38ba45fa67f4eb4ff5999fb5d646892f5c8f8958817e', sha256(router.func)));
  if (sha256(forward) !== 'bb08e993700d59b690c73f14454251b226b2a0c71313b78465072224eb954892') {
    throw Error('Game seat receipt worker pairing failed');
  }
  return { forward, rollback: guardBytes };
}
