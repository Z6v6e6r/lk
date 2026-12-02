import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { fprSha256 } from "./patch_live_fpr6x25.mjs";
import { addFprProtocolGeneration } from "./nodered_fpr_protocol_generation.mjs";

const routeUrl = "/lk/tournaments/fpr/cancel";
const id = name => "fpr_protocol_cancel_" + name;
const cancelSource = name => fs.readFileSync(new URL("./nodered_fpr_cancel_nodes/" + name + ".js", import.meta.url), "utf8");

export function patchFprProtocolCancellation(bytes, contract) {
  if (fprSha256(bytes) !== contract.flowSha256) throw Error("FPR_CANCEL_FLOW_PREIMAGE");
  const nodes = JSON.parse(bytes.toString("utf8"));
  if (!Array.isArray(nodes) || new Set(nodes.map(n => n.id)).size !== nodes.length
      || nodes.some(n => n.id.startsWith(id("")) || (n.type === "http in" && n.url === routeUrl))) {
    throw Error("FPR_CANCEL_FLOW_SHAPE");
  }
  const lookup = (key, type) => {
    const expected = contract[key];
    const node = nodes.find(n => n.id === expected?.id);
    if (!node || node.type !== type || fprSha256(JSON.stringify(node)) !== expected.sha256) {
      throw Error("FPR_CANCEL_NODE_PREIMAGE_" + key);
    }
    return node;
  };
  const prepare = lookup("prepare", "function");
  const recalculate = lookup("recalculate", "function");
  const resolve = lookup("resolve", "function");
  const upsert = lookup("upsert", "mongodb4");
  const historyGuard = lookup("historyGuard", "function");
  const broadcastRoute = lookup("broadcastRoute", "function");
  const broadcastDispatch = lookup("broadcastDispatch", "function");
  const broadcastPersist = lookup("broadcastPersist", "function");
  const z = prepare.z;
  if (!z || !nodes.some(n => n.id === z && n.type === "tab")
      || [recalculate, resolve, upsert, historyGuard, broadcastRoute, broadcastDispatch, broadcastPersist].some(n => n.z !== z)
      || !resolve.wires?.[0]?.includes(prepare.id) || upsert.collection !== "tournaments" || upsert.operation !== "updateOne"
      || !nodes.some(n => n.id === upsert.clientNode && n.type === "mongodb4-client")
      || !historyGuard.func.includes("lkTournamentHistoryResponseCache")) throw Error("FPR_CANCEL_GRAPH");

  for (const [node, kind] of [[prepare, "prepare"], [recalculate, "recalculate"]]) {
    node.func = addFprProtocolGeneration(node.func, kind);
  }
  const augment = (node, marker, addition) => {
    if (node.func.split(marker).length !== 2 || node.func.includes("fprProtocolGeneration")) throw Error("FPR_CANCEL_BROADCAST_SHAPE");
    node.func = node.func.replace(marker, () => marker + "\n" + addition);
  };
  augment(broadcastRoute, "  tournamentMongoId: tournament._id ?? null,",
    '  fprProtocolGeneration: tournament.tournamentType === "fpr_6x25" ? tournament.params?.fprProtocolGeneration : undefined,');
  augment(broadcastDispatch, "  const filter = { tournamentId: context.tournamentId };",
    '  if (context.fprProtocolGeneration) Object.assign(filter, { tournamentType: "fpr_6x25", "params.fprProtocolGeneration": context.fprProtocolGeneration });');
  augment(broadcastPersist, '  : { tournamentId: context.tournamentId };',
    'if (context.fprProtocolGeneration) Object.assign(filter, { tournamentType: "fpr_6x25", "params.fprProtocolGeneration": context.fprProtocolGeneration });');
  const marker = "  delete msg.statusCode;\n  return [msg, null];";
  if (resolve.func.split(marker).length !== 2 || resolve.func.includes("_verifiedFprOrganizerId")
      || !resolve.func.includes("if (ctx.create)") || !resolve.func.includes("const ctx = msg._fprStart;")) throw Error("FPR_CANCEL_RESOLVE_SHAPE");
  resolve.func = resolve.func.replace(marker, "  msg._verifiedFprOrganizerId = ctx.actorId;\n" + marker);

  const fn = (name, func, wires) => ({
    id: id(name), type: "function", z, name: "FPR cancel: " + name,
    func, outputs: wires.length, timeout: "", noerr: 0, initialize: "", finalize: "", libs: [], wires, x: 520, y: 3060,
  });
  const replyId = id("response");
  const added = [
    { id: id("post"), type: "http in", z, name: "Cancel empty FPR protocol", url: routeUrl, method: "post", upload: false, wires: [[id("request")]], x: 190, y: 3060 },
    { id: id("get"), type: "http in", z, name: "Read last cancelled FPR generation", url: routeUrl, method: "get", upload: false, wires: [[id("status")]], x: 190, y: 3180 },
    { id: id("options"), type: "http in", z, name: "Cancel FPR preflight", url: routeUrl, method: "options", upload: false, wires: [[id("cors")]], x: 190, y: 3120 },
    fn("request", cancelSource("request"), [[id("profile")], [replyId]]),
    { id: id("profile"), type: "http request", z, name: "Verify FPR cancellation organizer", method: "use", ret: "obj", paytoqs: "ignore", url: "", persist: false, requestTimeout: "10000", wires: [[id("cancel")]], x: 800, y: 3060 },
    fn("cancel", cancelSource("cancel"), [[id("update")], [replyId]]),
    { id: id("update"), type: "mongodb4", z, name: "Cancel only the verified empty FPR generation", clientNode: upsert.clientNode, mode: "collection", collection: "tournaments", operation: "updateOne", handleDocId: false, wires: [[id("ack")]], x: 1100, y: 3060 },
    fn("ack", cancelSource("ack"), [[replyId]]),
    fn("status", cancelSource("status"), [[id("find")], [replyId]]),
    { id: id("find"), type: "mongodb4", z, name: "Read FPR cancellation marker only", clientNode: upsert.clientNode, mode: "collection", collection: "tournaments", operation: "find", output: "toArray", maxTimeMS: "5000", handleDocId: false, wires: [[id("statusResponse")]], x: 1100, y: 3180 },
    fn("statusResponse", "msg.statusCode = 200; msg.payload = { generation: msg.payload?.[0]?.protocolCancellation?.generation ?? null }; return msg;", [[replyId]]),
    fn("error", 'msg.statusCode = 503; msg.payload = { error: "FPR_CANCEL_UNCONFIRMED", message: "Не удалось подтвердить состояние протокола. Обновите турнир." }; delete msg.headers; delete msg.error; return msg;', [[replyId]]),
    fn("cors", 'msg.statusCode = 204; msg.payload = ""; return msg;', [[replyId]]),
    { id: id("catch"), type: "catch", z, name: "Catch FPR cancellation errors", scope: ["request", "profile", "cancel", "update", "ack", "status", "find", "statusResponse"].map(id), uncaught: false, wires: [[id("error")]], x: 800, y: 3120 },
    { id: replyId, type: "http response", z, name: "FPR cancellation response", statusCode: "", headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Authorization, Content-Type", "Cache-Control": "no-store" }, wires: [], x: 1400, y: 3120 },
  ];
  const changed = [prepare, recalculate, resolve, broadcastRoute, broadcastDispatch, broadcastPersist];
  for (const node of [...changed, ...added.filter(n => n.type === "function")]) new Function("msg", node.func);
  const output = JSON.stringify([...nodes, ...added], null, 2) + "\n";
  return { output, report: { beforeSha256: contract.flowSha256, afterSha256: fprSha256(output),
    changedNodes: changed.map(n => n.id), addedNodes: added.map(n => n.id) } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.length !== 4 || new Set(args).size !== 4) throw Error("Usage: input.json contract.json NEW-candidate.json NEW-report.json");
  const [input, contract, output, report] = args;
  if (fs.existsSync(output) || fs.existsSync(report)) throw Error("Use new output paths");
  const result = patchFprProtocolCancellation(fs.readFileSync(input), JSON.parse(fs.readFileSync(contract, "utf8")));
  fs.writeFileSync(output, result.output, { flag: "wx", mode: 0o600 });
  fs.writeFileSync(report, JSON.stringify(result.report, null, 2) + "\n", { flag: "wx", mode: 0o600 });
}
