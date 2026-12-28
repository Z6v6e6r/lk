import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

export const CONTRACT_FORMAT_VERSION = 1;
export const EXACT_GRAPH_CONTRACT_FORMAT_VERSION = 2;
export const EXACT_GRAPH_CONTRACT_KIND = "exact-graph";
export const EDITOR_MODIFIED_CONTRACT_FORMAT_VERSION = 1;
export const EDITOR_MODIFIED_CONTRACT_KIND = "editor-pause-injects";
export const EDITOR_PAUSE_INJECT_IDS = Object.freeze(["e75785ffa19c2e20", "c1ecd06ce451751b"]);

export const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

// Node-RED returns JSON whose object-key order is an implementation detail.  The
// editor lease therefore pins a stable, UTF-8 JSON representation, while arrays
// (including node order) remain meaningful and are deliberately not sorted.
const canonicalize = (value) => {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") return Object.fromEntries(
    Object.keys(value).sort().map((key) => [key, canonicalize(value[key])]),
  );
  return value;
};

export const canonicalFlowJson = (flow) => {
  if (!Array.isArray(flow)) throw new Error("Node-RED flow must be an array");
  const ids = new Set();
  for (const node of flow) {
    if (!node || typeof node !== "object" || Array.isArray(node) || typeof node.id !== "string" || !node.id || ids.has(node.id)) {
      throw new Error("Node-RED flow contains a missing or duplicate node ID");
    }
    ids.add(node.id);
  }
  return JSON.stringify([...flow].sort((left, right) => left.id.localeCompare(right.id)).map(canonicalize));
};

export const canonicalFlowSha256 = (flow) => sha256(Buffer.from(canonicalFlowJson(flow), "utf8"));

const exactNodeMap = (flow, label) => {
  if (!Array.isArray(flow)) throw new Error(`${label} must be a Node-RED flow array`);
  const result = new Map();
  for (const node of flow) {
    if (!node || typeof node !== "object" || Array.isArray(node)) {
      throw new Error(`${label} contains a non-object node`);
    }
    const id = typeof node.id === "string" ? node.id.trim() : "";
    if (!id || result.has(id)) throw new Error(`${label} contains a missing or duplicate node ID`);
    result.set(id, node);
  }
  return result;
};

const ONBOARDING_TAB = "663132fb1de44b8d";
const GAMES_TAB = "4b91e2a2413688db";
const LEVEL_ONBOARDING_ROUTE = "ad36d8dd848c89dd";
const LEVEL_AUTHORIZE = "cup_level_authorize";
const LEVEL_AUTHORIZE_OUTPUTS = [["cup_level_dispatch"], ["cup_level_response"]];
const LEVEL_ONBOARDING_HANDLER = [
  ["cup_level_initial", "function", [["cup_level_prepare"]]],
  ["cup_level_prepare", "function", [["cup_level_profile"], ["cup_level_response"]]],
  ["cup_level_profile", "http request", [[LEVEL_AUTHORIZE]]],
  ["cup_level_dispatch", "function", [["cup_level_response"]]],
  ["cup_level_response", "http response", []],
];
const LEVEL_LINKS = [
  {
    name: "LK1 onboarding level", source: LEVEL_ONBOARDING_ROUTE, sourceTab: ONBOARDING_TAB, port: 0,
    target: "cup_level_initial", targetTab: GAMES_TAB, out: "d1b5c925181f4fc6", in: "7b28fdd355a3e75b",
  },
  {
    name: "Authorized FPR level mirror", source: LEVEL_AUTHORIZE, sourceTab: GAMES_TAB, port: 2,
    target: "c831f19741603796", targetTab: ONBOARDING_TAB, out: "8f9320fedca152f9", in: "57723ca8e1b10e81",
  },
];

const assertLevelOnboardingEndpoints = (nodes) => {
  const route = nodes.get(LEVEL_ONBOARDING_ROUTE);
  const authorize = nodes.get(LEVEL_AUTHORIZE);
  if ([ONBOARDING_TAB, GAMES_TAB].some((id) => nodes.get(id)?.type !== "tab" || nodes.get(id).disabled === true)
    || route?.type !== "http in" || route.method !== "post" || route.url !== "/lk/onboarding/level"
    || authorize?.type !== "function" || authorize.outputs !== 3
    || !isDeepStrictEqual(authorize.wires?.slice(0, 2), LEVEL_AUTHORIZE_OUTPUTS)) {
    throw new Error("LK1 level onboarding endpoints or authorization outputs changed");
  }
  for (const { source, sourceTab, target, targetTab } of LEVEL_LINKS) {
    const from = nodes.get(source);
    const to = nodes.get(target);
    if (from?.z !== sourceTab || from.d === true || to?.type !== "function" || to.z !== targetTab || to.d === true) {
      throw new Error("LK1 level onboarding endpoint is missing, moved or disabled");
    }
  }
  for (const [id, type, wires] of LEVEL_ONBOARDING_HANDLER) {
    const node = nodes.get(id);
    if (node?.type !== type || node.z !== GAMES_TAB || node.d === true || !isDeepStrictEqual(node.wires, wires)) {
      throw new Error(`LK1 level onboarding handler connection changed: ${id}`);
    }
  }
};

const assertLevelBridgeWires = (nodes, pair) => {
  const outbound = nodes.get(pair.out);
  const inbound = nodes.get(pair.in);
  const source = nodes.get(pair.source);
  if (!isDeepStrictEqual(source.wires?.[pair.port], [pair.out])
    || source.wires.length !== (pair.port === 0 ? 1 : 3)
    || outbound?.type !== "link out" || outbound.mode !== "link" || outbound.z !== pair.sourceTab
    || outbound.d === true || !isDeepStrictEqual(outbound.links, [pair.in]) || !isDeepStrictEqual(outbound.wires, [])
    || inbound?.type !== "link in" || inbound.z !== pair.targetTab || inbound.d === true
    || !isDeepStrictEqual(inbound.links, [pair.out]) || !isDeepStrictEqual(inbound.wires, [[pair.target]])) {
    throw new Error(`LK1 level onboarding requires a reciprocal native link: ${pair.name}`);
  }
  for (const node of nodes.values()) {
    // The runtime accepts a link reference from either end. Neither pair may be
    // shared, and there is no second entry into the authorized mirror.
    const links = node.type === "link call" && typeof node.links === "string" ? [node.links] : node.links;
    if ((Array.isArray(links) && links.some((id) =>
      (id === pair.out && node.id !== pair.in) || (id === pair.in && node.id !== pair.out) || id === pair.target))
      || (Array.isArray(node.wires) && node.wires.some((wire, port) => Array.isArray(wire)
        && wire.some((id) => id === pair.in
          || (id === pair.out && (node.id !== pair.source || port !== pair.port))
          || (id === pair.target && (node.id !== pair.in || port !== 0)))))) {
      throw new Error(`Unexpected connection to LK1 level onboarding link: ${pair.name}`);
    }
  }
};

export function assertLevelOnboardingReleaseLinks({ liveBytes, candidateBytes }) {
  const candidate = exactNodeMap(JSON.parse(candidateBytes.toString("utf8")), "Candidate flow");
  const source = exactNodeMap(JSON.parse(liveBytes.toString("utf8")), "Live flow");
  const protectedIds = ["cup_level_initial", LEVEL_AUTHORIZE, ...LEVEL_LINKS.flatMap(({ out, in: inbound }) => [out, inbound])];
  if (!protectedIds.some((id) => source.has(id) || candidate.has(id))) return;
  assertLevelOnboardingEndpoints(candidate);
  for (const pair of LEVEL_LINKS) assertLevelBridgeWires(candidate, pair);
}

export function buildLevelOnboardingLinkCandidate(liveBytes) {
  const flow = JSON.parse(liveBytes.toString("utf8"));
  const nodes = exactNodeMap(flow, "Live flow");
  assertLevelOnboardingEndpoints(nodes);
  const allowedChanges = [];
  const allowedAdditionIds = [];
  for (const pair of LEVEL_LINKS) {
    const source = nodes.get(pair.source);
    const target = nodes.get(pair.target);
    if (!isDeepStrictEqual(source.wires?.[pair.port], [pair.target])
      || source.wires.length !== (pair.port === 0 ? 1 : 3)
      || nodes.has(pair.out) || nodes.has(pair.in)) {
      throw new Error(`Unexpected LK1 level onboarding link preimage: ${pair.name}`);
    }
    source.wires[pair.port] = [pair.out];
    flow.push(
      { id: pair.out, type: "link out", z: pair.sourceTab, name: pair.name, mode: "link", links: [pair.in], wires: [],
        x: source.x + 180, y: source.y + 40 },
      { id: pair.in, type: "link in", z: pair.targetTab, name: pair.name, links: [pair.out], wires: [[pair.target]],
        x: Math.max(target.x - 150, 40), y: target.y + 40 },
    );
    allowedChanges.push({ id: pair.source, fields: ["wires"] });
    allowedAdditionIds.push(pair.out, pair.in);
  }
  const candidateBytes = Buffer.from(`${JSON.stringify(flow, null, 2)}\n`, "utf8");
  assertLevelOnboardingReleaseLinks({ liveBytes, candidateBytes });
  return { candidateBytes, allowedChanges, allowedAdditionIds };
}

const changedFields = (before, after) => [...new Set([
  ...Object.keys(before),
  ...Object.keys(after),
])].filter((key) => !isDeepStrictEqual(before[key], after[key])).sort();

const nodeSha256 = (node) => sha256(Buffer.from(JSON.stringify(node), "utf8"));

const withoutWires = (node) => {
  const result = { ...node };
  delete result.wires;
  return result;
};

const assertHttpInputsPreservedExceptWires = (liveFlow, candidateFlow, allowedAdditionIds = []) => {
  const liveRoutes = liveFlow.filter((node) => node.type === "http in");
  const candidateRoutes = candidateFlow.filter((node) => node.type === "http in");
  const liveById = new Map(liveRoutes.map((node) => [node.id, node]));
  const candidateById = new Map(candidateRoutes.map((node) => [node.id, node]));
  const liveIds = [...liveById.keys()].sort();
  const addedRouteIds = [...candidateById.keys()].filter((id) => !liveById.has(id)).sort();
  const allowedAddedRouteIds = [...allowedAdditionIds]
    .filter((id) => candidateById.get(id)?.type === "http in")
    .sort();
  if (!isDeepStrictEqual(addedRouteIds, allowedAddedRouteIds)) {
    throw new Error("Candidate added unpinned HTTP routes");
  }
  if (liveIds.some((id) => !candidateById.has(id))) throw new Error("Candidate removed HTTP routes");
  for (const id of liveIds) {
    if (!isDeepStrictEqual(withoutWires(liveById.get(id)), withoutWires(candidateById.get(id)))) {
      throw new Error(`Candidate changed HTTP route identity or configuration: ${id}`);
    }
  }
  return candidateRoutes.length;
};

const assertDigest = (value, label) => {
  if (!/^[a-f0-9]{64}$/.test(String(value || ""))) throw new Error(`${label} is invalid`);
  return value;
};

export function buildEditorPauseInjectsContract({ liveBytes, candidateBytes, deploymentId }) {
  const normalizedDeploymentId = assertDeploymentId(deploymentId);
  const liveFlow = JSON.parse(Buffer.from(liveBytes).toString("utf8"));
  const candidateFlow = JSON.parse(Buffer.from(candidateBytes).toString("utf8"));
  const liveById = exactNodeMap(liveFlow, "Live flow");
  const candidateById = exactNodeMap(candidateFlow, "Candidate flow");
  if (liveFlow.length !== 4857 || candidateFlow.length !== 4857) {
    throw new Error("Editor pause contract requires exactly 4857 nodes");
  }
  if (liveById.size !== candidateById.size) throw new Error("Editor pause contract changed node identity");
  const changed = [];
  for (const [id, before] of liveById) {
    const after = candidateById.get(id);
    if (!after) throw new Error("Editor pause contract removed a node");
    const fields = changedFields(before, after);
    if (fields.length) changed.push({ id, fields });
  }
  const expected = [...EDITOR_PAUSE_INJECT_IDS].sort();
  if (!isDeepStrictEqual(changed.map(({ id }) => id).sort(), expected)) {
    throw new Error("Editor pause contract changed-node set mismatch");
  }
  for (const id of EDITOR_PAUSE_INJECT_IDS) {
    const before = liveById.get(id);
    const after = candidateById.get(id);
    if (!before || !after || before.type !== "inject" || after.type !== "inject") {
      throw new Error(`Editor pause contract inject is missing or invalid: ${id}`);
    }
    if (!isDeepStrictEqual(changedFields(before, after), ["d"]) || (before.d !== undefined && before.d !== false) || after.d !== true) {
      throw new Error(`Editor pause contract allows only d:true: ${id}`);
    }
  }
  return {
    formatVersion: EDITOR_MODIFIED_CONTRACT_FORMAT_VERSION,
    contractKind: EDITOR_MODIFIED_CONTRACT_KIND,
    deploymentId: normalizedDeploymentId,
    sourceSha256: sha256(liveBytes),
    candidateSha256: sha256(candidateBytes),
    sourceCanonicalSha256: canonicalFlowSha256(liveFlow),
    candidateCanonicalSha256: canonicalFlowSha256(candidateFlow),
    nodeCount: 4857,
    pausedInjectIds: [...EDITOR_PAUSE_INJECT_IDS],
  };
}

export function validateEditorPauseInjectsContract({ liveBytes, candidateBytes, contract }) {
  if (!contract || typeof contract !== "object" || Array.isArray(contract)) throw new Error("Editor pause contract must be an object");
  if (contract.formatVersion !== EDITOR_MODIFIED_CONTRACT_FORMAT_VERSION || contract.contractKind !== EDITOR_MODIFIED_CONTRACT_KIND) {
    throw new Error("Editor pause contract version mismatch");
  }
  const rebuilt = buildEditorPauseInjectsContract({ liveBytes, candidateBytes, deploymentId: contract.deploymentId });
  if (!isDeepStrictEqual(rebuilt, contract)) throw new Error("Editor pause contract content mismatch");
  return rebuilt;
}

const assertDeploymentId = (value) => {
  const normalized = String(value || "");
  if (!/^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$/.test(normalized)) {
    throw new Error("Deployment ID must be a lowercase kebab-case identifier");
  }
  return normalized;
};

const normalizeActivationBoundary = (
  value,
  liveById,
  candidateById,
  allowedChangeIds,
  allowedAdditionIds,
) => {
  if (value === null || value === undefined) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Activation boundary must be an object");
  }
  const nodeId = String(value.nodeId || "").trim();
  const notBefore = String(value.notBefore || "").trim();
  const parsed = Date.parse(notBefore);
  if (!nodeId || !candidateById.has(nodeId)) throw new Error("Activation boundary node is missing from candidate");
  if (!allowedChangeIds.has(nodeId) && !allowedAdditionIds.has(nodeId)) {
    throw new Error("Activation boundary node must be part of the exact reviewed change");
  }
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(notBefore)
    || !Number.isFinite(parsed)
    || new Date(parsed).toISOString() !== notBefore
  ) throw new Error("Activation boundary must use a canonical UTC timestamp");
  const node = candidateById.get(nodeId);
  if (node.type !== "function") throw new Error("Activation boundary node must be a function");
  const marker = `const FUTURE_GAME_WRITES_NOT_BEFORE = "${notBefore}";`;
  const source = String(node.func || "");
  if (source.split(marker).length !== 2) {
    throw new Error("Activation boundary literal is not pinned exactly once in candidate function");
  }
  if (String(liveById.get(nodeId)?.func || "").includes(marker)) {
    throw new Error("Activation boundary literal is already present in the reviewed source");
  }
  if (
    (value.formatVersion !== undefined && value.formatVersion !== 1)
    || (
      value.rollbackPolicy !== undefined
      && value.rollbackPolicy !== "forbid-source-before-runtime-cutover"
    )
  ) throw new Error("Activation boundary contract content mismatch");
  return {
    formatVersion: 1,
    nodeId,
    notBefore,
    rollbackPolicy: "forbid-source-before-runtime-cutover",
  };
};

export function buildFunctionOnlyContract({ liveBytes, candidateBytes, deploymentId, allowedNodeIds }) {
  const normalizedDeploymentId = assertDeploymentId(deploymentId);
  const allowed = [...new Set((allowedNodeIds || []).map((value) => String(value || "").trim()))];
  if (!allowed.length || allowed.some((id) => !id) || allowed.length !== (allowedNodeIds || []).length) {
    throw new Error("Allowed node IDs must be a non-empty unique list");
  }
  const liveFlow = JSON.parse(Buffer.from(liveBytes).toString("utf8"));
  const candidateFlow = JSON.parse(Buffer.from(candidateBytes).toString("utf8"));
  const liveById = exactNodeMap(liveFlow, "Live flow");
  const candidateById = exactNodeMap(candidateFlow, "Candidate flow");
  if (liveFlow.length !== candidateFlow.length || liveById.size !== candidateById.size) {
    throw new Error("Function-only candidate cannot add or remove nodes");
  }
  for (const id of liveById.keys()) {
    if (!candidateById.has(id)) throw new Error(`Function-only candidate changed node identity: ${id}`);
  }
  const actualChanged = [];
  for (const [id, before] of liveById) {
    const fields = changedFields(before, candidateById.get(id));
    if (fields.length) actualChanged.push({ id, fields });
  }
  const actualIds = actualChanged.map(({ id }) => id).sort();
  const expectedIds = [...allowed].sort();
  if (!isDeepStrictEqual(actualIds, expectedIds)) {
    throw new Error(`Candidate changed-node set mismatch: ${actualIds.join(",")}`);
  }
  for (const change of actualChanged) {
    if (!isDeepStrictEqual(change.fields, ["func"])) {
      throw new Error(`Function-only candidate changed forbidden fields for ${change.id}: ${change.fields.join(",")}`);
    }
    const before = liveById.get(change.id);
    const after = candidateById.get(change.id);
    if (before.type !== "function" || after.type !== "function") {
      throw new Error(`Allowed node is not a function: ${change.id}`);
    }
  }
  const liveRoutes = liveFlow.filter((node) => node.type === "http in");
  const candidateRoutes = candidateFlow.filter((node) => node.type === "http in");
  if (!isDeepStrictEqual(liveRoutes, candidateRoutes)) throw new Error("Candidate changed HTTP routes");

  return {
    formatVersion: CONTRACT_FORMAT_VERSION,
    deploymentId: normalizedDeploymentId,
    sourceSha256: sha256(liveBytes),
    candidateSha256: sha256(candidateBytes),
    nodeCount: liveFlow.length,
    httpInputCount: liveRoutes.length,
    allowedChanges: actualChanged
      .sort((left, right) => left.id.localeCompare(right.id))
      .map(({ id }) => ({
        id,
        fields: ["func"],
        sourceFuncSha256: sha256(Buffer.from(String(liveById.get(id).func || ""), "utf8")),
        candidateFuncSha256: sha256(Buffer.from(String(candidateById.get(id).func || ""), "utf8")),
      })),
  };
}

export function buildExactGraphContract({
  liveBytes,
  candidateBytes,
  deploymentId,
  allowedChanges,
  allowedAdditionIds,
  activationBoundary = null,
}) {
  const normalizedDeploymentId = assertDeploymentId(deploymentId);
  const normalizedChanges = (allowedChanges || []).map((change) => ({
    id: String(change?.id || "").trim(),
    fields: [...new Set((change?.fields || []).map((field) => String(field || "").trim()))].sort(),
  }));
  const normalizedAdditionIds = [...new Set(
    (allowedAdditionIds || []).map((id) => String(id || "").trim()),
  )].sort();
  if (
    (!normalizedChanges.length && !normalizedAdditionIds.length)
    || normalizedChanges.some((change) => !change.id || !change.fields.length || change.fields.some((field) => !field))
    || new Set(normalizedChanges.map((change) => change.id)).size !== normalizedChanges.length
    || normalizedAdditionIds.some((id) => !id)
    || normalizedAdditionIds.length !== (allowedAdditionIds || []).length
    || normalizedChanges.some((change) => normalizedAdditionIds.includes(change.id))
  ) throw new Error("Exact-graph allowance must contain unique changed and added node contracts");

  const liveFlow = JSON.parse(Buffer.from(liveBytes).toString("utf8"));
  const candidateFlow = JSON.parse(Buffer.from(candidateBytes).toString("utf8"));
  const liveById = exactNodeMap(liveFlow, "Live flow");
  const candidateById = exactNodeMap(candidateFlow, "Candidate flow");
  for (const id of liveById.keys()) {
    if (!candidateById.has(id)) throw new Error(`Exact-graph candidate removed live node: ${id}`);
  }

  const actualChanges = [];
  for (const [id, before] of liveById) {
    const fields = changedFields(before, candidateById.get(id));
    if (fields.length) actualChanges.push({ id, fields });
  }
  actualChanges.sort((left, right) => left.id.localeCompare(right.id));
  normalizedChanges.sort((left, right) => left.id.localeCompare(right.id));
  if (!isDeepStrictEqual(actualChanges, normalizedChanges)) {
    throw new Error(`Exact-graph changed-node contract mismatch: ${actualChanges.map(({ id }) => id).join(",")}`);
  }

  const actualAdditionIds = [...candidateById.keys()]
    .filter((id) => !liveById.has(id))
    .sort();
  if (!isDeepStrictEqual(actualAdditionIds, normalizedAdditionIds)) {
    throw new Error(`Exact-graph added-node contract mismatch: ${actualAdditionIds.join(",")}`);
  }
  const additionIdSet = new Set(normalizedAdditionIds);
  const candidateLiveNodeIds = candidateFlow
    .filter((node) => !additionIdSet.has(String(node.id || "").trim()))
    .map((node) => String(node.id || "").trim());
  const liveNodeIds = liveFlow.map((node) => String(node.id || "").trim());
  if (!isDeepStrictEqual(candidateLiveNodeIds, liveNodeIds)) {
    throw new Error("Exact-graph candidate reordered live nodes");
  }
  if (candidateFlow.slice(0, liveFlow.length).some((node) => (
    additionIdSet.has(String(node.id || "").trim())
  ))) {
    throw new Error("Exact-graph additions must be one appended suffix");
  }
  const httpInputCount = assertHttpInputsPreservedExceptWires(
    liveFlow,
    candidateFlow,
    normalizedAdditionIds,
  );
  const normalizedActivationBoundary = normalizeActivationBoundary(
    activationBoundary,
    liveById,
    candidateById,
    new Set(normalizedChanges.map(({ id }) => id)),
    new Set(normalizedAdditionIds),
  );

  return {
    formatVersion: EXACT_GRAPH_CONTRACT_FORMAT_VERSION,
    contractKind: EXACT_GRAPH_CONTRACT_KIND,
    deploymentId: normalizedDeploymentId,
    sourceSha256: sha256(liveBytes),
    candidateSha256: sha256(candidateBytes),
    sourceNodeCount: liveFlow.length,
    candidateNodeCount: candidateFlow.length,
    httpInputCount,
    allowedChanges: actualChanges.map(({ id, fields }) => ({
      id,
      fields,
      sourceNodeSha256: nodeSha256(liveById.get(id)),
      candidateNodeSha256: nodeSha256(candidateById.get(id)),
    })),
    allowedAdditions: actualAdditionIds.map((id) => ({
      id,
      type: candidateById.get(id).type,
      candidateNodeSha256: nodeSha256(candidateById.get(id)),
    })),
    ...(normalizedActivationBoundary ? { activationBoundary: normalizedActivationBoundary } : {}),
  };
}

export function validateFunctionOnlyContract({ liveBytes, candidateBytes, contract }) {
  if (!contract || typeof contract !== "object" || Array.isArray(contract)) {
    throw new Error("Reviewed-flow contract must be an object");
  }
  if (contract.formatVersion !== CONTRACT_FORMAT_VERSION) throw new Error("Reviewed-flow contract version mismatch");
  assertDeploymentId(contract.deploymentId);
  assertDigest(contract.sourceSha256, "Source digest");
  assertDigest(contract.candidateSha256, "Candidate digest");
  if (sha256(liveBytes) !== contract.sourceSha256) throw new Error("Live flow digest differs from reviewed contract");
  if (sha256(candidateBytes) !== contract.candidateSha256) throw new Error("Candidate digest differs from reviewed contract");
  const allowedChanges = Array.isArray(contract.allowedChanges) ? contract.allowedChanges : [];
  const rebuilt = buildFunctionOnlyContract({
    liveBytes,
    candidateBytes,
    deploymentId: contract.deploymentId,
    allowedNodeIds: allowedChanges.map((change) => change?.id),
  });
  if (!isDeepStrictEqual(rebuilt, contract)) throw new Error("Reviewed-flow contract content mismatch");
  return rebuilt;
}

export function validateExactGraphContract({ liveBytes, candidateBytes, contract }) {
  if (!contract || typeof contract !== "object" || Array.isArray(contract)) {
    throw new Error("Reviewed-flow contract must be an object");
  }
  if (
    contract.formatVersion !== EXACT_GRAPH_CONTRACT_FORMAT_VERSION
    || contract.contractKind !== EXACT_GRAPH_CONTRACT_KIND
  ) throw new Error("Exact-graph contract version mismatch");
  assertDeploymentId(contract.deploymentId);
  assertDigest(contract.sourceSha256, "Source digest");
  assertDigest(contract.candidateSha256, "Candidate digest");
  if (sha256(liveBytes) !== contract.sourceSha256) throw new Error("Live flow digest differs from reviewed contract");
  if (sha256(candidateBytes) !== contract.candidateSha256) throw new Error("Candidate digest differs from reviewed contract");
  const allowedChanges = Array.isArray(contract.allowedChanges) ? contract.allowedChanges : [];
  const allowedAdditions = Array.isArray(contract.allowedAdditions) ? contract.allowedAdditions : [];
  const rebuilt = buildExactGraphContract({
    liveBytes,
    candidateBytes,
    deploymentId: contract.deploymentId,
    allowedChanges: allowedChanges.map((change) => ({ id: change?.id, fields: change?.fields })),
    allowedAdditionIds: allowedAdditions.map((addition) => addition?.id),
    activationBoundary: contract.activationBoundary ?? null,
  });
  if (!isDeepStrictEqual(rebuilt, contract)) throw new Error("Exact-graph contract content mismatch");
  return rebuilt;
}

export function validateReviewedFlowContract(options) {
  if (options?.contract?.formatVersion === CONTRACT_FORMAT_VERSION) {
    return validateFunctionOnlyContract(options);
  }
  if (options?.contract?.formatVersion === EXACT_GRAPH_CONTRACT_FORMAT_VERSION) {
    return validateExactGraphContract(options);
  }
  throw new Error("Reviewed-flow contract version mismatch");
}

export function assertProtectedFileModes(
  filePath,
  { uid = 0, gid = 0, modes = [0o600] } = {},
) {
  const stat = fs.lstatSync(filePath);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.uid !== uid || stat.gid !== gid) {
    throw new Error(`Protected file contract mismatch: ${filePath}`);
  }
  const actualMode = stat.mode & 0o777;
  if (!modes.includes(actualMode)) throw new Error(`Protected file mode mismatch: ${filePath}`);
  return stat;
}

export function assertProtectedFile(filePath, { uid = 0, gid = 0, mode = 0o600 } = {}) {
  return assertProtectedFileModes(filePath, { uid, gid, modes: [mode] });
}

export function syncDirectory(directory) {
  const descriptor = fs.openSync(directory, fs.constants.O_RDONLY);
  try {
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
}

export function writeFileExclusiveDurable(
  filePath,
  bytes,
  { uid = 0, gid = 0, mode = 0o600 } = {},
) {
  const descriptor = fs.openSync(
    filePath,
    fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL,
    mode,
  );
  try {
    fs.fchownSync(descriptor, uid, gid);
    fs.fchmodSync(descriptor, mode);
    fs.writeFileSync(descriptor, bytes);
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
  syncDirectory(path.dirname(filePath));
}

const atomicExclusiveTemporaryPattern = (filePath) => (
  new RegExp(`^\\.${path.basename(filePath).replace(/[.*+?^${}()|[\\]\\]/g, "\\$&")}\\.[^.]+\\.[^.]+\\.tmp$`)
);

export function recoverAtomicExclusivePublication(
  filePath,
  { uid = 0, gid = 0, mode = 0o600 } = {},
) {
  if (!fs.existsSync(filePath)) return false;
  const destination = fs.lstatSync(filePath);
  if (destination.nlink === 1) return false;
  if (
    !destination.isFile()
    || destination.isSymbolicLink()
    || destination.nlink !== 2
    || destination.uid !== uid
    || destination.gid !== gid
    || (destination.mode & 0o777) !== mode
  ) throw new Error(`Atomic exclusive publication contract mismatch: ${filePath}`);
  const directory = path.dirname(filePath);
  const pattern = atomicExclusiveTemporaryPattern(filePath);
  const aliases = fs.readdirSync(directory)
    .filter((name) => pattern.test(name))
    .map((name) => path.join(directory, name))
    .filter((candidate) => {
      const stat = fs.lstatSync(candidate);
      return stat.dev === destination.dev && stat.ino === destination.ino;
    });
  if (aliases.length !== 1) throw new Error(`Atomic exclusive publication alias mismatch: ${filePath}`);
  const alias = fs.lstatSync(aliases[0]);
  if (
    !alias.isFile()
    || alias.isSymbolicLink()
    || alias.nlink !== 2
    || alias.uid !== uid
    || alias.gid !== gid
    || (alias.mode & 0o777) !== mode
  ) throw new Error(`Atomic exclusive publication alias contract mismatch: ${filePath}`);
  fs.unlinkSync(aliases[0]);
  syncDirectory(directory);
  return true;
}

export function writeFileExclusiveAtomicDurable(
  filePath,
  bytes,
  { uid = 0, gid = 0, mode = 0o600, onTransition = () => {} } = {},
) {
  const directory = path.dirname(filePath);
  const temporary = path.join(
    directory,
    `.${path.basename(filePath)}.${process.pid}.${crypto.randomUUID()}.tmp`,
  );
  let descriptor;
  let linked = false;
  try {
    descriptor = fs.openSync(
      temporary,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL,
      mode,
    );
    fs.fchownSync(descriptor, uid, gid);
    fs.fchmodSync(descriptor, mode);
    fs.writeFileSync(descriptor, bytes);
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
    onTransition("temporary-synced");
    fs.linkSync(temporary, filePath);
    linked = true;
    onTransition("destination-linked-before-directory-sync");
    syncDirectory(directory);
    onTransition("destination-linked");
    fs.unlinkSync(temporary);
    onTransition("temporary-unlinked-before-directory-sync");
    syncDirectory(directory);
    onTransition("publication-directory-synced");
    assertProtectedFile(filePath, { uid, gid, mode });
  } catch (error) {
    if (linked) {
      try {
        recoverAtomicExclusivePublication(filePath, { uid, gid, mode });
        assertProtectedFile(filePath, { uid, gid, mode });
        if (!fs.readFileSync(filePath).equals(Buffer.from(bytes))) {
          throw new Error(`Atomic exclusive publication content mismatch: ${filePath}`);
        }
        syncDirectory(directory);
        return;
      } catch (reconciliationError) {
        try {
          if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
          if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
          syncDirectory(directory);
          if (fs.existsSync(filePath)) throw new Error(`Atomic exclusive publication cleanup failed: ${filePath}`);
        } catch (cleanupError) {
          const failure = new Error(`Atomic exclusive publication outcome is unknown: ${filePath}`);
          failure.publicationOutcome = "UNKNOWN";
          failure.publicationPath = filePath;
          failure.cause = new AggregateError([error, reconciliationError, cleanupError]);
          throw failure;
        }
        throw error;
      }
    }
    throw error;
  } finally {
    if (descriptor !== undefined) {
      try { fs.closeSync(descriptor); } catch { /* already closed */ }
    }
    if (!linked) {
      try { fs.unlinkSync(temporary); } catch { /* absent or retained by a terminated process */ }
    }
  }
}

export function atomicWrite(destination, bytes, { uid = 0, gid = 0 } = {}) {
  const directory = path.dirname(destination);
  const temporary = path.join(
    directory,
    `.${path.basename(destination)}.${process.pid}.${crypto.randomUUID()}.tmp`,
  );
  let descriptor;
  try {
    descriptor = fs.openSync(
      temporary,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL,
      0o600,
    );
    fs.fchownSync(descriptor, uid, gid);
    fs.fchmodSync(descriptor, 0o600);
    fs.writeFileSync(descriptor, bytes);
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
    fs.renameSync(temporary, destination);
    syncDirectory(directory);
  } finally {
    if (descriptor !== undefined) {
      try { fs.closeSync(descriptor); } catch { /* already closed */ }
    }
    try { fs.unlinkSync(temporary); } catch { /* already renamed or absent */ }
  }
}
