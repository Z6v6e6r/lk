import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { buildExactGraphContract, validateReviewedFlowContract } from '../nodered_reviewed_flow_deploy/runtime_contract.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const live = '25f797847160325420dbae438a94af3a87cf302b6050a4c8bbb94c19b1abca95';
const target = 'fbccb47f79e9c0f7ceec8caf2c19e784a15eeb3c7240f3c2145c1660a8308666';
const guard = 'lib/lk1LiveGatewayGuard.mjs';

// Keep the game-seat router and worker protocol. Only the complete graph digest changes.
export function bindSubhubWorker(payload, files) {
  const prior = payload.get(guard);
  if (!prior || sha(prior) !== '9cfec7516152651428da8a20fa1f5707e53fb6838ff0df1c9f4e33b1a6b90994') {
    throw Error('SUBHUB_WORKER_PREIMAGE');
  }
  const next = Buffer.from(prior.toString().replace(live, target));
  if (sha(next) !== '2883bf40894688225a8519246bcf531ae8b8690790f8b5e1c68a4bdff29fb3b9') {
    throw Error('SUBHUB_WORKER_DRIFT');
  }
  payload.set(guard, next);
  files[guard] = sha(next);
}

// Inputs stay in a private release workspace. Reuse only the approved node delta.
export function composeSubhub147(liveBytes, selector, approvedBytes, contractBytes) {
  if (sha(liveBytes) !== live) throw Error('SUBHUB_GRAPH_PREIMAGE');
  if (sha(selector) !== '7d656e51d259efd0439368baa9dd5440ad10b65401a2c3822ea59657e95b76b1') {
    throw Error('SUBHUB_SELECTOR_PREIMAGE');
  }
  if (sha(contractBytes) !== '67fac6e5ab98a5895c6ed7c5b8229f5286ddeb29e3084450899fef1b1dc13834') {
    throw Error('SUBHUB_CONTRACT_PREIMAGE');
  }
  const approved = JSON.parse(contractBytes);
  if (sha(approvedBytes) !== approved.candidateSha256) throw Error('SUBHUB_SOURCE_DRIFT');
  const current = new Map(JSON.parse(liveBytes).map(node => [node.id, node]));
  const { deploymentId, allowedChanges, allowedAdditions } = approved;
  const allowedAdditionIds = allowedAdditions.map(row => row.id);
  const delta = new Set([...allowedChanges.map(row => row.id), ...allowedAdditionIds]);
  const nodes = JSON.parse(approvedBytes).map(node => delta.has(node.id) ? node : current.get(node.id));
  const candidateBytes = Buffer.from(JSON.stringify(nodes, null, 4));
  if (sha(candidateBytes) !== target) throw Error('SUBHUB_TARGET_DRIFT');
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId, allowedChanges, allowedAdditionIds });
  if (!isDeepStrictEqual(contract, { ...approved, sourceSha256: live, candidateSha256: target })) {
    throw Error('SUBHUB_DELTA_DRIFT');
  }
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  const anchor = 'digest === "' + live + '"';
  const forward = Buffer.from(selector.toString().replace(anchor, anchor + ' || digest === "' + target + '"'));
  if (sha(forward) !== 'd4665230a467ae08d2bf93f4c79ef8c5bcd90b4cab552240081e9dfc851d2461') {
    throw Error('SUBHUB_SELECTOR_DRIFT');
  }
  return { candidateBytes, contract, forward };
}
