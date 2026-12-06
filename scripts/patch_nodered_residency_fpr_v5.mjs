import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";

export const FPR_BASE_FLOW_SHA256 = "3e4b7cf1e3003c87ccb26bc8588d5859f02019752d17f51ac9c20a08f1223592";
const ingressId = "lk_subscription_booking_post_20260804";
const legacyPrepareId = "lk_subscription_booking_prepare_20260804";
const gatewayId = "lk_residency_fpr_v5_gateway_20261205";
const responseId = "lk_residency_fpr_v5_response_20261205";
const gatewaySource = new URL("./nodered_residency_fpr_v5_nodes/gateway.js", import.meta.url);

export function patchFprV5Graph(baseBytes) {
  if (createHash("sha256").update(baseBytes).digest("hex") !== FPR_BASE_FLOW_SHA256) {
    throw new Error("FPR_GRAPH_PREIMAGE_MISMATCH");
  }
  const nodes = JSON.parse(baseBytes);
  const ids = new Set(nodes.map(node => node.id));
  const ingress = nodes.find(node => node.id === ingressId);
  if (nodes.length !== ids.size || !ingress || ingress.type !== "http in" || ingress.method !== "post"
    || ingress.url !== "/lk/subscription-bookings" || JSON.stringify(ingress.wires) !== JSON.stringify([[legacyPrepareId]])
    || !ids.has(legacyPrepareId) || ids.has(gatewayId) || ids.has(responseId)) throw new Error("FPR_GRAPH_INGRESS_CHANGED");
  const z = ingress.z;
  ingress.wires = [[gatewayId]];
  nodes.push(
    { id: gatewayId, type: "function", z, name: "LK1 FPR v5 checkout", func: readFileSync(gatewaySource, "utf8"),
      outputs: 2, noerr: 0, initialize: "", finalize: "",
      libs: [{ var: "fprHttps", module: "https" }, { var: "fprUrl", module: "url" }],
      x: 510, y: 120, wires: [[legacyPrepareId], [responseId]] },
    { id: responseId, type: "http response", z, name: "LK1 FPR v5 response", statusCode: "", headers: {},
      x: 800, y: 120, wires: [] },
  );
  return Buffer.from(JSON.stringify(nodes, null, 2) + "\n");
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [base, output] = process.argv.slice(2);
  if (!base || !output || !isAbsolute(base) || !isAbsolute(output)) throw new Error("Absolute input and fresh output required");
  writeFileSync(output, patchFprV5Graph(readFileSync(base)), { flag: "wx", mode: 0o600 });
}
