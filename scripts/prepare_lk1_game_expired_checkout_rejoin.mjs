import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { patchGameExpiredCheckoutRejoin } from './lib/gameExpiredCheckoutRejoinSource.mjs';
import { verifyWorkspace } from './verify_nodered_source_origin.mjs';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

const routerId = 'lk_subscription_booking_router_20260804';
const routerPreimage = '969c59fd617f1728a1d317673a5c81934956830bccc1070315ef4d0ba0d76178';
const sha = value => createHash('sha256').update(value).digest('hex');

export function composeGameExpiredCheckoutRejoin(liveBytes) {
  const flow = JSON.parse(liveBytes);
  if (!Array.isArray(flow)) throw Error('Expected a Node-RED flow array');
  const routers = flow.filter(n => n.id === routerId);
  const router = routers[0];
  if (routers.length !== 1 || router.type !== 'function' || router.outputs !== 8 || router.d || router.disabled
    || typeof router.func !== 'string' || sha(router.func) !== routerPreimage) throw Error('Expired checkout router preimage drift');

  router.func = patchGameExpiredCheckoutRejoin(router.func);
  new Function('msg', 'node', 'global', 'env', 'flow', router.func);
  const candidateBytes = Buffer.from(JSON.stringify(flow, null, 2) + '\n');
  const contract = buildExactGraphContract({ liveBytes, candidateBytes,
    deploymentId: 'lk1-game-expired-checkout-rejoin', allowedChanges: [{ id: routerId, fields: ['func'] }], allowedAdditionIds: [] });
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
