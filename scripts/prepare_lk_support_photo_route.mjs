import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";
import { buildExactGraphContract, sha256 } from "./nodered_reviewed_flow_deploy/runtime_contract.mjs";

export const photoRoute = "/lk/support/dialogs/photo-events";
export const authSubflow = "community-policy-verified-actor-v1";
export const photoAuthSubflow = "lk-admin-support-photo-profile-v1";
const legacyId = "abccacd291f24659";
const historyId = "1e85b25fe3068cca";
const historyPrepareId = "5a9da5699137937c";
const historyResponseId = "1a27d9a916e742a0";
const prefix = "lk-admin-support-photo-v1-";
const id = (name) => prefix + name;
const changedIds = [legacyId, historyPrepareId, historyResponseId];
const addedIds = ["post", "post-auth", "ingress", "request", "request-failure", "response", "history-gate", "history-auth", "history-filter", "legacy-gate"].map(id);

function clonePhotoAuth(flow) {
  const existing = flow.filter((node) => node.id === authSubflow || node.z === authSubflow);
  const budget = existing.find((node) => node.id === authSubflow + "-profile-budget");
  const key = "'communityProfileProviderBudgetV1'";
  if (existing.length !== 8 || typeof budget?.func !== "string" || budget.func.split(key).length !== 2) {
    throw new Error("Unexpected production profile verification preimage");
  }
  const copies = existing.map((node) => JSON.parse(JSON.stringify(node).replaceAll(authSubflow, photoAuthSubflow)));
  const definition = copies.find((node) => node.id === photoAuthSubflow);
  definition.name = "Verify LK1 photo session";
  const photoBudget = copies.find((node) => node.id === photoAuthSubflow + "-profile-budget");
  photoBudget.func = photoBudget.func.replace(key,
    "(msg._lkSupportPhotoRead ? 'lkSupportPhotoReadBudgetV1' : 'lkSupportPhotoWriteBudgetV1')");
  if (flow.some((node) => copies.some((copy) => copy.id === node.id))) throw new Error("Existing photo profile verifier");
  return copies;
}

function fn(name, tab, label, source, wires) {
  return { id: id(name), type: "function", z: tab, name: label, outputs: wires.length, wires,
    func: fs.readFileSync(new URL(`./nodered_support_nodes/${source}.js`, import.meta.url), "utf8") };
}

export function addLkSupportPhotoRoute(source) {
  const flow = structuredClone(source);
  const byId = new Map(flow.map((node) => [node.id, node]));
  const legacy = byId.get(legacyId);
  const history = byId.get(historyId);
  const historyPrepare = byId.get(historyPrepareId);
  const historyResponse = byId.get(historyResponseId);
  const tab = legacy?.z;

  if (!tab || byId.get(tab)?.type !== "tab" || byId.get(authSubflow)?.type !== "subflow"
    || addedIds.some((key) => byId.has(key))
    || flow.some((node) => node.type === "http in" && node.url === photoRoute)
    || legacy.type !== "http in" || legacy.method !== "post" || legacy.url !== "/lk/support/dialogs/events"
    || history?.type !== "http in" || history.method !== "get" || history.url !== "/lk/support/dialogs/:dialogId/messages"
    || [history, historyResponse, ...["support_photo_prepare", "support_photo_resolve", "9d2ab6d44c9ab611",
      "e2e7ac514b442d4a", "5a9da5699137937c"].map((key) => byId.get(key))].some((node) => node?.z !== tab)
    || !isDeepStrictEqual(legacy.wires, [["support_photo_prepare"]])
    || !isDeepStrictEqual(history.wires, [[historyPrepareId]])
    || !isDeepStrictEqual(historyPrepare.wires, [["cd44f9166232449b"], ["9d2ab6d44c9ab611"], ["ca7984daa2fe8824"]])
    || !isDeepStrictEqual(historyResponse.wires, [["support_photo_resolve"], ["support_photo_debug"]])) {
    throw new Error("Unexpected production support flow preimage");
  }

  legacy.wires = [[id("legacy-gate")]];
  historyPrepare.wires[2] = [];
  historyResponse.wires[0] = [id("history-gate")];

  flow.push(
    ...clonePhotoAuth(flow),
    { id: id("post"), type: "http in", z: tab, method: "post", url: photoRoute,
      upload: false, name: "Authenticated LK1 support photo", wires: [[id("post-auth")]] },
    { id: id("post-auth"), type: "subflow:" + photoAuthSubflow, z: tab,
      name: "Verify the LK1 photo sender", wires: [[id("ingress")]] },
    fn("ingress", tab, "Send verified support photo to CUP", "fn_lk_support_photo_ingress",
      [[id("request")], [id("response")]]),
    { id: id("request"), type: "http request", z: tab, name: "Resolve station or send to CUP",
      method: "use", ret: "obj", paytoqs: "ignore", url: "", senderr: true, persist: false,
      followRedirects: false, wires: [[id("ingress")]] },
    { id: id("request-failure"), type: "catch", z: tab, name: "Reject failed photo request safely",
      scope: [id("request")], uncaught: false, wires: [[id("ingress")]] },
    { id: id("response"), type: "http response", z: tab, headers: {}, wires: [] },
    fn("history-gate", tab, "Verify only requests with private photos", "fn_lk_support_photo_history_gate",
      [[id("history-auth")], [id("history-filter")]]),
    { id: id("history-auth"), type: "subflow:" + photoAuthSubflow, z: tab,
      name: "Verify optional LK1 photo reader", wires: [[id("history-filter")]] },
    fn("history-filter", tab, "Keep only the reader's private support photos", "fn_lk_support_photo_history",
      [["support_photo_resolve"]]),
    fn("legacy-gate", tab, "Keep the original ingress text-only", "fn_lk_support_legacy_text",
      [["support_photo_prepare"], ["e2e7ac514b442d4a"]]),
  );
  const bottom = Math.max(...source.filter((node) => node.z === tab).map((node) => Number(node.y) || 0));
  const positions = ["post", "post-auth", "ingress", "request", "request-failure", "response", "history-gate", "history-auth", "history-filter", "legacy-gate"];
  for (const [index, name] of positions.entries()) {
    const node = flow.find((item) => item.id === id(name));
    node.x = 180 + (index % 3) * 290;
    node.y = bottom + 80 + Math.floor(index / 3) * 80;
  }
  return flow;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [live, expected, outputDirectory, deploymentId] = process.argv.slice(2);
  if (!live || !/^[a-f0-9]{64}$/.test(expected ?? "") || !outputDirectory || !deploymentId) {
    throw new Error("Usage: <live flow> <expected live SHA-256> <new external output directory> <deployment ID>");
  }
  const output = path.resolve(outputDirectory);
  const repo = fs.realpathSync(new URL("..", import.meta.url));
  const parent = fs.realpathSync(path.dirname(output));
  const actualOutput = path.join(parent, path.basename(output));
  const input = fs.realpathSync(live);
  if (!path.isAbsolute(outputDirectory) || actualOutput.startsWith(repo + path.sep)
    || input.startsWith(repo + path.sep) || fs.existsSync(actualOutput)) {
    throw new Error("Use new private output and input outside the repository");
  }

  const liveBytes = fs.readFileSync(input);
  if (sha256(liveBytes) !== expected) throw new Error("Live snapshot SHA-256 changed");
  const source = JSON.parse(liveBytes);
  const updated = addLkSupportPhotoRoute(source);
  const additionIds = updated.slice(source.length).map((node) => node.id);
  const candidate = Buffer.from(JSON.stringify(updated, null, 2) + "\n");
  const contract = buildExactGraphContract({ liveBytes, candidateBytes: candidate, deploymentId,
    allowedChanges: changedIds.map((key) => ({ id: key, fields: ["wires"] })), allowedAdditionIds: additionIds });
  fs.mkdirSync(actualOutput, { mode: 0o700 });
  fs.writeFileSync(path.join(actualOutput, "flows.json"), candidate, { flag: "wx", mode: 0o600 });
  fs.writeFileSync(path.join(actualOutput, "contract.json"), JSON.stringify(contract, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  console.log(JSON.stringify({ candidateSha256: contract.candidateSha256, addedIds: additionIds, changedIds }));
}
