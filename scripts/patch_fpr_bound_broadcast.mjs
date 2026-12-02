import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { bindFprBroadcast } from "./nodered_fpr_bound_broadcast.mjs";

const sha256 = value => crypto.createHash("sha256").update(value).digest("hex");
// Accepted cancellation-aware #580 broadcast fence candidate. Exact offline input only.
export const FPR_BOUND_GRAPH_BASE = "b0162bb7648d67dfc0d6be3b30edf3ced1b22cf2a98cb1c4fcbbe41cfea5558e";
const prefix = "lk_tournament_broadcast_";
const nodesByStep = {
  prepare: ["prepare_20260719", "cf6addbdda0d01cf01f4b4aa9f9ba0ae69f818031ddd2cb98baa82ed3b91fdf1",
    [["profile_20260719"], ["http_response_20260719"]]],
  route: ["route_20260719", "11f88056ed29abc79be6f08cba251b9fc3f8642078dd134ec02521ef86644f3a",
    [["dispatch_20260804"], ["http_response_20260719"], ["http_response_20260719"]]],
  dispatch: ["dispatch_20260804", "84fb1710093413a01cbff998b66ec1ab571f660e6a477431fca4bc16182f793a",
    [["claim_20260804"], ["device_20260719"], ["http_response_20260719"]]],
  aggregate: ["aggregate_20260804", "b5170956b11aeeb075e799c456f726d81e7bdff044d7c64ab1163cd016424ba9",
    [["persist_20260719"], ["device_20260719"], ["http_response_20260719"]]],
  persist: ["persist_20260719", "ebeffd0be08262779c12560fc3917c664b4e8300de8faecd7c3fb202d8994f89",
    [["update_20260719"], ["http_response_20260719"]]],
};

export function patchFprBoundBroadcast(bytes) {
  if (!Buffer.isBuffer(bytes) || sha256(bytes) !== FPR_BOUND_GRAPH_BASE) {
    throw Error("FPR_BOUND_FLOW_PREIMAGE");
  }
  const graph = JSON.parse(bytes.toString("utf8"));
  if (!Array.isArray(graph) || new Set(graph.map(node => node.id)).size !== graph.length) {
    throw Error("FPR_BOUND_FLOW_SHAPE");
  }
  const nodes = new Map(graph.map(node => [node.id, node]));
  const claim = nodes.get(prefix + "claim_20260804");
  const cancel = nodes.get("fpr_protocol_cancel_update");
  if (claim?.type !== "mongodb4" || claim.collection !== "tournaments" || claim.operation !== "updateOne"
      || claim.wires?.[0]?.[0] !== prefix + "dispatch_20260804"
      || cancel?.type !== "mongodb4" || cancel.collection !== claim.collection
      || cancel.clientNode !== claim.clientNode || cancel.operation !== "updateOne") {
    throw Error("FPR_BOUND_FLOW_SHAPE");
  }

  const changedNodes = Object.entries(nodesByStep).map(([step, [suffix, expectedHash, wires]]) => {
    const node = nodes.get(prefix + suffix);
    const expectedWires = wires.map(output => output.map(target => prefix + target));
    if (node?.type !== "function" || node.z !== claim.z || node.outputs !== wires.length
        || JSON.stringify(node.wires) !== JSON.stringify(expectedWires)
        || typeof node.func !== "string" || sha256(node.func) !== expectedHash) {
      throw Error("FPR_BOUND_FLOW_SHAPE_" + step);
    }
    const updated = bindFprBroadcast(node.func, step);
    new Function("msg", "env", updated);
    node.func = updated;
    return { id: node.id, beforeFuncSha256: expectedHash, afterFuncSha256: sha256(updated) };
  });
  const output = Buffer.from(JSON.stringify(graph, null, 2) + "\n");
  const inverse = Buffer.from(bytes);
  return { output, inverse, report: {
    scope: "offline-only",
    beforeSha256: FPR_BOUND_GRAPH_BASE,
    afterSha256: sha256(output),
    inverseSha256: sha256(inverse),
    nodes: graph.length,
    changedNodes,
  } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2).map(file => path.resolve(file));
  if (args.length !== 4 || new Set(args).size !== 4 || args.slice(1).some(file => fs.existsSync(file))) {
    throw Error("Usage: input.json NEW-candidate.json NEW-inverse.json NEW-report.json");
  }
  const [input, output, inverse, report] = args;
  const result = patchFprBoundBroadcast(fs.readFileSync(input));
  fs.writeFileSync(output, result.output, { flag: "wx", mode: 0o600 });
  fs.writeFileSync(inverse, result.inverse, { flag: "wx", mode: 0o600 });
  fs.writeFileSync(report, JSON.stringify(result.report, null, 2) + "\n", { flag: "wx", mode: 0o600 });
}
