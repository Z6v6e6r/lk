import { composeSplitSequentialC06 } from "./lib/splitSequentialC06Flow.mjs";
import { createSplitCreateResultProtocol } from "./lib/splitCreateResult.mjs";
import { buildExactGraphContract, validateReviewedFlowContract } from "./nodered_reviewed_flow_deploy/runtime_contract.mjs";

function replaceOnce(source, anchor, replacement) {
  if (source.split(anchor).length !== 2) throw new Error("CREATE residency preflight preimage changed");
  return source.replace(anchor, replacement);
}

export function composeResidencyCreateCheckout(sourceBytes) {
  const split = composeSplitSequentialC06(sourceBytes);
  const flow = JSON.parse(split.candidateBytes);
  const { nodes, resultId } = addResidencyCreateCheckout(flow);
  const candidateBytes = Buffer.from(JSON.stringify(flow.concat(nodes), null, 2) + "\n");
  const changes = [...split.contract.allowedChanges, { id: resultId, fields: ["func"] }];
  const contract = buildExactGraphContract({
    liveBytes: sourceBytes, candidateBytes, deploymentId: "residency-create-checkout",
    allowedChanges: changes, allowedAdditionIds: [...split.nodes, ...nodes].map(node => node.id),
  });
  validateReviewedFlowContract({ liveBytes: sourceBytes, candidateBytes, contract });
  return { candidateBytes, contract };
}

export function addResidencyCreateCheckout(flow) {
  const find = id => flow.find(node => node.id === id);
  const route = find("lk_c06_sequential_split_create_20261202");
  const marker = find("lk_c06_sequential_split_create_20261202_marker");
  const store = find("lk_residency_lifecycle_store_20261118");
  const gateway = find("lk_subscription_booking_router_20260804");
  const result = find("lk_split_create_result_handler_20261113");
  const ownerId = "lk_residency_c06_create_owner_20261203";
  const responseId = ownerId + "_response";
  if (route?.type !== "http in" || route.method !== "post" || route.url !== "/lk/games/split/sequential-create"
    || !marker || !store || gateway?.type !== "function" || result?.type !== "function"
    || JSON.stringify(route.wires) !== JSON.stringify([[marker.id]]) || find(ownerId) || find(responseId)) {
    throw new Error("CREATE requires the reviewed C06 ingress");
  }
  const protocolStart = "const protocol = (function createSplitCreateResultProtocol() {";
  const handlerStart = "\nreturn (function splitCreateResultNode(";
  const protocolEnd = result.func.indexOf(handlerStart);
  const start = result.func.indexOf(protocolStart);
  if (start < 0 || protocolEnd <= start || result.func.lastIndexOf(protocolStart) !== start) throw new Error("CREATE result handler changed");
  result.func = result.func.slice(0, start) + "const protocol = (" + createSplitCreateResultProtocol.toString() + ")();" + result.func.slice(protocolEnd);
  // The ordinary gateway refreshes CUP before a write. Prospective CREATE only
  // reads CUP, without issuing a refresh or granting an exercise/booking effect.
  const readOnly = '  return value.method === "POST" && context?.step === "managed_runtime_context"';
  gateway.func = replaceOnce(gateway.func, readOnly,
    `  if (value.method === "POST" && context?.caller === "split_create_readonly_preflight"
    && context.sequentialQuote !== undefined && context.step === "residency_context"
    && value.url === "https://padlhub.su/api/internal/subscriptions/residency-booking-context"
    && isObj(value.payload) && Object.keys(value.payload).length === 1
    && UUID_PATTERN.test(value.payload.clientSubscriptionId || "")
    && value.payload.clientSubscriptionId === context.clientSubscriptionId) return true;
${readOnly}`);
  const request = "  ctx.residencyRequestUrl=config.url;";
  gateway.func = replaceOnce(gateway.func, request,
    `  const readOnlyCreate = ctx.caller === "split_create_readonly_preflight" && ctx.sequentialQuote !== undefined;
  ctx.residencyRequestUrl=readOnlyCreate ? "https://padlhub.su/api/internal/subscriptions/residency-booking-context" : config.url;`);
  gateway.func = replaceOnce(gateway.func,
    "  return prepareManagedHttp(ctx,'residency_context','POST',config.url,",
    "  return prepareManagedHttp(ctx,'residency_context','POST',ctx.residencyRequestUrl,");
  new Function("msg", "global", "node", "env", gateway.func);
  route.wires = [[ownerId]];
  const nodes = [
    { id: ownerId, z: route.z, type: "padlhub-residency-create-owner", name: "Original CREATE order",
      store: store.id, x: (marker.x + route.x) / 2, y: route.y + 40, wires: [[marker.id], [responseId]] },
    { id: responseId, z: route.z, type: "http response", name: "CREATE order decision", x: marker.x + 150,
      y: route.y + 40, wires: [] },
  ];
  return { nodes, resultId: result.id };
}
