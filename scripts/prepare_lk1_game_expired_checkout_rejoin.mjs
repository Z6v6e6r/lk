import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { patchGameExpiredCheckoutRejoin, replaceInstalledGameExpiredCheckoutRejoin } from './lib/gameExpiredCheckoutRejoinSource.mjs';
import { verifyWorkspace } from './verify_nodered_source_origin.mjs';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

const routerId = 'lk_subscription_booking_router_20260804';
const routerPreimage = '969c59fd617f1728a1d317673a5c81934956830bccc1070315ef4d0ba0d76178';
const installedRouterPreimage = 'e544955ea5927a5f495c59431deaf7a1106719299fa370bdcc6e3a63693741bc';
const bookingFindId = 'lk_subscription_booking_find_20260804';
const leaveFindId = 'lk_game_unpaid_rejoin_leave_find';
const leaveCatchId = 'lk_game_unpaid_rejoin_leave_catch';
const sha = value => createHash('sha256').update(value).digest('hex');

export function composeGameExpiredCheckoutRejoin(liveBytes) {
  const flow = JSON.parse(liveBytes);
  if (!Array.isArray(flow)) throw Error('Expected a Node-RED flow array');
  const routers = flow.filter(n => n.id === routerId);
  const router = routers[0];
  if (routers.length !== 1 || router.type !== 'function' || router.outputs !== 8 || router.d || router.disabled
    || !Array.isArray(router.wires) || router.wires.length !== 8
    || typeof router.func !== 'string') throw Error('Expired checkout router preimage drift');
  const routerSha = sha(router.func);
  if (routerSha !== routerPreimage && routerSha !== installedRouterPreimage) {
    throw Error('Expired checkout router preimage drift');
  }
  const allowedChanges = [{ id: routerId, fields: ['func'] }];
  const allowedAdditionIds = [];
  const existingLeaveId = router.wires[7].length === 1 ? router.wires[7][0] : null;
  const existingLeave = flow.find(n => n.id === existingLeaveId);
  const usesExistingLeaveFind = existingLeave?.type === 'mongodb4'
    && existingLeave.collection === 'lk_game_leave_operations';
  if (usesExistingLeaveFind) {
    if (existingLeave.z !== router.z || existingLeave.d || existingLeave.disabled
      || existingLeave.operation !== 'find' || existingLeave.output !== 'toArray'
      || JSON.stringify(existingLeave.wires) !== JSON.stringify([[routerId]])) {
      throw Error('Expired checkout existing leave reader topology drift');
    }
  } else {
    const sourceFind = flow.find(n => n.id === bookingFindId);
    if (existingLeaveId !== 'lk_subscription_product_router_20260907' || existingLeave?.z !== router.z
      || existingLeave.type !== 'function'
      || JSON.stringify(router.wires[1]) !== JSON.stringify([bookingFindId])
      || sourceFind?.type !== 'mongodb4' || sourceFind.z !== router.z || sourceFind.d || sourceFind.disabled
      || !sourceFind.clientNode || sourceFind.collection !== 'lk_subscription_daily_booking_ops'
      || sourceFind.operation !== 'find' || sourceFind.output !== 'toArray'
      || JSON.stringify(sourceFind.wires) !== JSON.stringify([[routerId]])
      || flow.some(n => [leaveFindId, leaveCatchId].includes(n.id))) {
      throw Error('Expired checkout leave reader topology drift');
    }
    router.outputs = 9;
    router.wires.push([leaveFindId]);
    allowedChanges[0].fields.push('outputs', 'wires');
    allowedAdditionIds.push(leaveFindId, leaveCatchId);
    flow.push(
      { ...sourceFind, id: leaveFindId, name: 'Read completed leave for game rejoin',
        collection: 'lk_game_leave_operations', y: 5290 },
      { id: leaveCatchId, type: 'catch', z: router.z, name: 'Fail closed on game rejoin leave read',
        scope: [leaveFindId], uncaught: false, x: 1390, y: 5340, wires: [[routerId]] },
    );
  }
  const leaveOutput = usesExistingLeaveFind ? 7 : 8;
  router.func = routerSha === installedRouterPreimage
    ? replaceInstalledGameExpiredCheckoutRejoin(router.func, leaveOutput)
    : patchGameExpiredCheckoutRejoin(router.func, leaveOutput);
  new Function('msg', 'node', 'global', 'env', 'flow', router.func);
  const candidateBytes = Buffer.from(JSON.stringify(flow, null, 2) + '\n');
  const contract = buildExactGraphContract({ liveBytes, candidateBytes,
    deploymentId: 'lk1-game-expired-checkout-rejoin', allowedChanges, allowedAdditionIds });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract, gatewaySha256: sha(router.func) };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  if (process.argv.length !== 3) throw Error('Expected one verified private live-flow workspace');
  const verified = verifyWorkspace(process.argv[2], { quiet: true });
  const liveBytes = fs.readFileSync(verified.sourcePath);
  if (sha(liveBytes) !== verified.sourceSha256) throw Error('Verified flow bytes drifted');
  const built = composeGameExpiredCheckoutRejoin(liveBytes);
  for (const [name, bytes] of [['game-expired-checkout-rejoin-candidate.json', built.candidateBytes],
    ['game-expired-checkout-rejoin-contract.json', JSON.stringify(built.contract, null, 2) + '\n']]) {
    fs.writeFileSync(path.join(verified.workspace, name), bytes, { mode: 0o600, flag: 'wx' });
  }
  console.log(JSON.stringify({ candidateSha256: sha(built.candidateBytes), gatewaySha256: built.gatewaySha256 }));
}
