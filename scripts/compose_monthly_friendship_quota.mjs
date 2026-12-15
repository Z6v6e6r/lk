import { monthlyFriendshipIds } from './compose_monthly_friendship_custody.mjs';
import { withMonthlyFriendshipQuota } from './lib/monthlyFriendshipQuota.mjs';
import { buildExactGraphContract, sha256, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

// Installed graph includes the closed-owner bootstrap and majority-write router.
// Re-review any new graph before composition, including the paired worker guard.
export function composeMonthlyFriendshipQuota(liveBytes, deploymentId, openingDigest) {
  if (sha256(liveBytes) !== '445bcbee7ff883190789dabad826336c1309eb626abdd93dff5ccb7a470c079c') {
    throw Error('MONTHLY_QUOTA_GRAPH_DRIFT');
  }
  const candidate = JSON.parse(liveBytes.toString('utf8'));
  const allowedChanges = ['status_response','purchase_limit','atomic'].map(name => {
    const node = candidate.find(n => n.id === monthlyFriendshipIds[name]);
    node.func = withMonthlyFriendshipQuota(name, node.func, openingDigest);
    new Function('msg', 'global', 'env', 'node', 'flow', node.func);
    return { id: node.id, fields: ['func'] };
  });
  const candidateBytes = Buffer.from(JSON.stringify(candidate, null, 2) + '\n');
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId, allowedChanges });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract };
}
