// Offline only. Preserve every other part of the installed, instrumented preview router.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
export function composeGroupStartRelease(liveBytes) {
  if (hash(liveBytes) !== '3c4a9a19782099a2e1a1c7f76b49c657bb85ca68e67605b549b241db2f38f0c8') {
    throw Error('Unexpected LK graph');
  }
  const graph = JSON.parse(liveBytes);
  const id = 'lk_subscription_price_preview_20260908_router';
  const router = graph.find(n => n.id === id);
  if (router?.type !== 'function' || router.d || router.disabled
    || hash(router.func) !== 'ac97c0d98396f83473bb7db60afc84ad0529b2f4bf3b6c19ed288663c2cd3a41') throw Error('Preview drift');
  const source = readFileSync(new URL('./nodered_subscription_price_preview_nodes/router.js', import.meta.url), 'utf8');
  const anchor = "    return stop(eventRoute.error + '_TARGET_UNRESOLVED');";
  const guard = source.split('\n').filter(line => line.includes("return stop('GROUP_TRAINING_ALREADY_STARTED', 409)"));
  if (guard.length !== 1 || router.func.split(anchor).length !== 2) throw Error('Group guard drift');
  router.func = router.func.replace(anchor, () => guard[0] + '\n' + anchor);
  new Function('msg', 'global', 'env', 'node', router.func);
  const candidateBytes = Buffer.from(JSON.stringify(graph, null, 2) + '\n');
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, allowedChanges: [{ id, fields: ['func'] }],
    allowedAdditionIds: [], deploymentId: 'group-training-started' });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract };
}
