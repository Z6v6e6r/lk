import { composeSplitSequentialC06 } from "./lib/splitSequentialC06Flow.mjs";
import { addResidencyCreateCheckout } from "./patch_nodered_residency_create_checkout.mjs";
import {
  addGroupExistingBookingCheck, composeResidencyGroupCheckoutArtifacts, GROUP_BOOKING_ROUTER_ID,
} from "./patch_nodered_residency_group_checkout.mjs";
import { addResidencyJoinCheckout } from "./patch_nodered_residency_join_checkout.mjs";
import { buildExactGraphContract, validateReviewedFlowContract } from "./nodered_reviewed_flow_deploy/runtime_contract.mjs";

export function composeResidencySequentialCheckout(sourceBytes) {
  const games = composeSplitSequentialC06(sourceBytes);
  const flow = JSON.parse(games.candidateBytes);
  const create = addResidencyCreateCheckout(flow);
  const join = addResidencyJoinCheckout(flow);
  const changes = new Map([
    ...games.contract.allowedChanges.map(({ id, fields }) => [id, new Set(fields)]),
    [create.resultId, new Set(["func"])],
  ]);
  const group = composeResidencyGroupCheckoutArtifacts(sourceBytes);
  const nodes = new Map(flow.map(node => [node.id, node]));
  const groupNodes = new Map(JSON.parse(group.candidateBytes).map(node => [node.id, node]));

  for (const { id, fields } of group.contract.allowedChanges) {
    const changed = changes.get(id) ?? new Set();
    for (const field of fields) {
      const node = nodes.get(id);
      // Apply the same GROUP check to the router that already has the game changes.
      if (id === GROUP_BOOKING_ROUTER_ID && field === "func") {
        node.func = addGroupExistingBookingCheck(node.func);
      } else {
        if (changed.has(field)) throw new Error(`Overlapping residency graph change: ${id}.${field}`);
        node[field] = groupNodes.get(id)[field];
      }
      changed.add(field);
    }
    changes.set(id, changed);
  }

  const additions = [
    ...create.nodes,
    ...join,
    ...group.contract.allowedAdditions.map(({ id }) => groupNodes.get(id)),
  ];
  const candidateBytes = Buffer.from(JSON.stringify(flow.concat(additions), null, 2) + "\n");
  const contract = buildExactGraphContract({
    liveBytes: sourceBytes,
    candidateBytes,
    deploymentId: "residency-sequential-checkout",
    allowedChanges: [...changes].map(([id, fields]) => ({ id, fields: [...fields] })),
    allowedAdditionIds: [...games.nodes, ...additions].map(node => node.id),
  });
  validateReviewedFlowContract({ liveBytes: sourceBytes, candidateBytes, contract });
  return { candidateBytes, contract };
}
