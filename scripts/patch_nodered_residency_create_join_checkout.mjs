import { createHash } from 'node:crypto';
import { composeSplitSequentialC06, GAME30_C06_GRAPH_PREIMAGE } from './lib/splitSequentialC06Flow.mjs';
import { addResidencyCreateCheckout } from './patch_nodered_residency_create_checkout.mjs';
import { addResidencyJoinCheckout } from './patch_nodered_residency_join_checkout.mjs';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

export function composeResidencyCreateJoinCheckout(liveBytes) {
  if (createHash('sha256').update(liveBytes).digest('hex') !== GAME30_C06_GRAPH_PREIMAGE) {
    throw new Error('CREATE/JOIN requires the exact reviewed GAME30 graph');
  }
  const split = composeSplitSequentialC06(liveBytes);
  const flow = JSON.parse(split.candidateBytes);
  const create = addResidencyCreateCheckout(flow);
  const join = addResidencyJoinCheckout(flow);
  const installedStore = flow.find(node => node.id === 'lk_residency_lifecycle_store_20261118');
  const dedicatedStoreId = 'lk_residency_c06_store_20261203';
  if (installedStore?.type !== 'padlhub-residency-lifecycle-store'
    || flow.some(node => node.id === dedicatedStoreId)) throw new Error('C06 lifecycle store preimage changed');
  const dedicatedStore = {
    ...installedStore, id: dedicatedStoreId, type: 'padlhub-residency-c06-store', name: 'Sequential game order store',
  };
  const owners = [...create.nodes, ...join].map(node => node.store === installedStore.id
    ? { ...node, store: dedicatedStore.id } : node);
  const added = [...owners, dedicatedStore];
  const candidateBytes = Buffer.from(JSON.stringify(flow.concat(added), null, 2) + '\n');
  const contract = buildExactGraphContract({
    liveBytes,
    candidateBytes,
    deploymentId: 'residency-create-join-game30-20261203',
    allowedChanges: [...split.contract.allowedChanges, { id: create.resultId, fields: ['func'] }],
    allowedAdditionIds: [...split.nodes, ...added].map(node => node.id),
  });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract };
}
