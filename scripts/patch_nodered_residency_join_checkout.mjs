import { composeSplitSequentialC06 } from "./lib/splitSequentialC06Flow.mjs";
import { buildExactGraphContract, validateReviewedFlowContract } from "./nodered_reviewed_flow_deploy/runtime_contract.mjs";

export function composeResidencyJoinCheckout(sourceBytes) {
  const split = composeSplitSequentialC06(sourceBytes);
  const flow = JSON.parse(split.candidateBytes);
  const nodes = addResidencyJoinCheckout(flow);
  const candidateBytes = Buffer.from(JSON.stringify(flow.concat(nodes), null, 2) + "\n");
  const contract = buildExactGraphContract({
    liveBytes: sourceBytes, candidateBytes, deploymentId: "residency-join-checkout",
    allowedChanges: split.contract.allowedChanges, allowedAdditionIds: [...split.nodes, ...nodes].map(node => node.id),
  });
  validateReviewedFlowContract({ liveBytes: sourceBytes, candidateBytes, contract });
  return { candidateBytes, contract };
}

export function addResidencyJoinCheckout(flow) {
  const find = id => flow.find(node => node.id === id);
  const route = find("lk_c06_sequential_split_join_20261202");
  const marker = find("lk_c06_sequential_split_join_20261202_marker");
  const store = find("lk_residency_lifecycle_store_20261118");
  const router = find("lk_subscription_booking_router_20260804");
  const ownerId = "lk_residency_c06_join_owner_20261203";
  const responseId = ownerId + "_response";
  if (route?.type !== "http in" || route.method !== "post" || route.url !== "/lk/games/:gameId/split/sequential-join"
    || !marker || !store || !router || JSON.stringify(route.wires) !== JSON.stringify([[marker.id]]) || find(ownerId) || find(responseId)) {
    throw new Error("JOIN requires the reviewed C06 ingress");
  }
  const anchor = "    ...(c06JoinReceipt ? { joinReceipt: c06JoinReceipt } : {}),";
  const receiptCheck = "      if (!c06JoinReceipt) return finishError";
  if (router.func.split(anchor).length !== 2 || router.func.split(receiptCheck).length !== 2) throw new Error("C06 join receipt anchor drift");
  router.func = router.func.replace(receiptCheck, () => `      const owner = msg._residencyJoinCustody;
      if (!owner || (owner.operationId !== ctx.operationId || owner.providerClientId !== ctx.actorClientId
        || owner.exerciseId !== ctx.exerciseId || owner.gameId !== c06JoinReceipt?.gameId
        || owner.paymentRef !== c06JoinReceipt?.paymentRef || owner.clientSubscriptionId !== ctx.clientSubscriptionId)) {
        return finishError(ctx, 409, "Исходная игра или право изменились", {code: "RESIDENCY_JOIN_TARGET_CHANGED"});
      }
` + receiptCheck).replace(anchor, () => anchor + '\n    ...(c06JoinReceipt && msg._residencyJoinCustody ? { residencyJoinCustody: msg._residencyJoinCustody } : {}),');
  new Function("msg", "global", "node", "env", router.func);
  route.wires = [[ownerId]];
  return [
    { id: ownerId, z: route.z, type: "padlhub-residency-join-owner", name: "Original JOIN order",
      store: store.id, x: (marker.x + route.x) / 2, y: route.y + 40, wires: [[marker.id], [responseId]] },
    { id: responseId, z: route.z, type: "http response", name: "JOIN order decision", x: marker.x + 150,
      y: route.y + 40, wires: [] },
  ];
}
