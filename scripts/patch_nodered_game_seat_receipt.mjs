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
  if (sha256(liveBytes) !== '6461249185ce72cce9c60999a465e50c040871c375373cdf97c29d29eb62ea4d') {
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
  if (sha256(guardBytes) !== '21629c63f547dfe42ad8eb33e55ea8bbf962cd88794fd411b4f134c5ec447fd8'
    || sha256(candidateBytes) !== '66752a209e5d5edfe36150e1e5894a3ee44896893ef73f8963b295d58f50dfdb') {
    throw Error('Game seat receipt worker preimage drift');
  }
  const router = JSON.parse(candidateBytes).find(n => n.id === routerId);
  const forward = Buffer.from(guardBytes.toString()
    .replace('6461249185ce72cce9c60999a465e50c040871c375373cdf97c29d29eb62ea4d', sha256(candidateBytes))
    .replace('4edfcbfd082bf3a17936d13770df1e397014fdc234e9842eaf1ce7a226e22bfe', sha256(router.func)));
  if (sha256(forward) !== '1538e98bb89def9c0abe733d1597edd0aed5a33fb3d971ad6a20b4df229e962f') {
    throw Error('Game seat receipt worker pairing failed');
  }
  return { forward, rollback: guardBytes };
}
