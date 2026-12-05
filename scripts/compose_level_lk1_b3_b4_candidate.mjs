import { isDeepStrictEqual } from 'node:util';

import { levelWriterScopeSource } from './lib/levelLk1PreEffectFence.mjs';
import { composeLevelLk1WriterScope } from './patch_level_lk1_writer_scope.mjs';
import {
  buildEcp60FutureVisibilityCandidate, ECP60_FUTURE_VISIBILITY_CONTRACT as futureContract,
} from './patch_live_game_future_visibility.mjs';
import {
  buildExactGraphContract, buildFunctionOnlyContract, sha256, validateReviewedFlowContract,
} from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

const bridgePrepareId = 'legacy_roster_bridge_prepare_20260816';
const bridgeVerifyId = 'level_roster_authority_verify_v1';
const bridgeProjectionIds = ['legacy_roster_bridge_response_20260816', 'legacy_roster_bridge_build_20260816'];
const stopNodes = [futureContract.nodes.persist, bridgePrepareId, bridgeVerifyId, ...bridgeProjectionIds];
const encode = (flow) => Buffer.from(JSON.stringify(flow, null, 2) + '\n');
const index = (flow) => new Map(flow.map((node) => [node.id, node]));

function replaceOnce(source, anchor, replacement) {
  if (source.split(anchor).length !== 2) throw Error('LEVEL combined graph source anchor drift: ' + anchor);
  return source.replace(anchor, () => replacement);
}

function ordinaryPersist(node, stopped) {
  let func = replaceOnce(node.func,
    '  if (!ctx.active) return fail(503, "GAME_FUTURE_WRITE_NOT_ACTIVE");',
    `  if (levelLegacyWriterHeld(expected.id)) return fail(409, "LEGACY_GAME_WRITER_HOLD");
  if (!ctx.active) return fail(503, "GAME_FUTURE_WRITE_NOT_ACTIVE");`);
  func = replaceOnce(func, 'const autojoin = fresh && ctx.mode === "create"',
    'const autojoin = FUTURE_GAME_ALLOW_NEW_WRITES && fresh && ctx.mode === "create" && !levelLegacyWriterHeld(expected.id, record)');
  const mode = `const FUTURE_GAME_ALLOW_NEW_WRITES = ${!stopped};`;
  if (!func.startsWith(mode + '\n')) throw Error('LEVEL ordinary persist mode drift');
  return { ...node, func: levelWriterScopeSource + func };
}

const stopResponse = `msg.statusCode = 503;
msg.headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
msg.payload = { code: "LEGACY_GAME_WRITER_HOLD" };
return [null, msg];`;

function stopBridgePrepare(node) {
  return {
    ...node,
    func: `if (String(msg.payload?.command || "").trim().toUpperCase() !== "READ_OWN_PROMOTION") {
  ${stopResponse}
}
msg._levelGameStop = true;
` + node.func,
  };
}

function checkLinks(flow, allowed) {
  const ids = index(flow);
  for (const id of allowed) {
    const node = ids.get(id);
    if (!node) throw Error('LEVEL combined graph missing changed node: ' + id);
    const targets = [
      ...(node.wires ?? []).flat(),
      ...(node.links ?? []),
      ...(Array.isArray(node.scope) ? node.scope : []),
      node.z,
      node.clientNode,
    ].filter(Boolean);
    if (targets.some((target) => !ids.has(target))) {
      throw Error('LEVEL combined graph found broken reference: ' + id);
    }
    if (node.type === 'function') new Function('msg', 'env', 'global', 'node', node.func);
  }
}

// Both reviewed composers must consume the same bytes. Only the B3 receipt
// gate may take precedence, as its function already includes the B4 fence.
export function composeLevelLk1B3B4(liveBytes, { notBefore } = {}) {
  const future = buildEcp60FutureVisibilityCandidate(liveBytes, { notBefore });
  const writer = composeLevelLk1WriterScope(liveBytes);
  const source = JSON.parse(liveBytes);
  const writerById = index(JSON.parse(writer.candidateBytes));
  const b3ById = index(future.candidate);
  const allowedB3Changes = [
    ...Object.keys(futureContract.ordinaryRoutes).map((id) => ({ id, fields: ['wires'] })),
    ...[futureContract.receiptGateId, futureContract.listNormalizeId, futureContract.detailResponseId]
      .map((id) => ({ id, fields: ['func'] })),
  ];
  const b3Additions = future.report.addedFutureNodeIds;
  buildExactGraphContract({
    liveBytes, candidateBytes: encode(future.candidate), deploymentId: 'local-level-b3-component',
    allowedChanges: allowedB3Changes, allowedAdditionIds: b3Additions,
  });

  const b3Changed = new Set(allowedB3Changes.map(({ id }) => id));
  const overlap = writer.contract.allowedChanges.filter(({ id }) => b3Changed.has(id));
  if (overlap.length !== 1 || overlap[0].id !== futureContract.receiptGateId
    || !isDeepStrictEqual(overlap[0].fields, ['func'])
    || !b3ById.get(futureContract.receiptGateId).func.startsWith(levelWriterScopeSource)
    || !writerById.get(futureContract.receiptGateId).func.startsWith(levelWriterScopeSource)) {
    throw Error('LEVEL B3/B4 dependency or shared receipt gate drift');
  }
  const b4Additions = [...writerById.values()].slice(source.length).map(({ id }) => id);
  if (b4Additions.some((id) => b3Additions.includes(id))) throw Error('LEVEL B3/B4 added-node collision');

  const candidate = source.map((node) => b3Changed.has(node.id) ? b3ById.get(node.id) : writerById.get(node.id));
  for (const id of b3Additions) {
    const node = b3ById.get(id);
    candidate.push(id === futureContract.nodes.persist ? ordinaryPersist(node, false) : node);
  }
  candidate.push(...b4Additions.map((id) => writerById.get(id)));
  const allowedAdditions = [...b3Additions, ...b4Additions];
  const allowedChanges = [
    ...allowedB3Changes,
    ...writer.contract.allowedChanges.filter(({ id }) => !b3Changed.has(id)).map(({ id, fields }) => ({ id, fields })),
  ];
  const candidateBytes = encode(candidate);
  const contract = buildExactGraphContract({
    liveBytes, candidateBytes, deploymentId: 'local-level-lk1-b3-b4', allowedChanges, allowedAdditionIds: allowedAdditions,
  });
  checkLinks(candidate, [...allowedChanges.map(({ id }) => id), ...allowedAdditions]);

  const futureRecovery = index(future.recovery);
  const stop = candidate.map((node) => {
    if (node.id === futureContract.nodes.persist) return ordinaryPersist(futureRecovery.get(node.id), true);
    if (node.id === bridgePrepareId) return stopBridgePrepare(node);
    if (node.id === bridgeVerifyId) return { ...node, func: stopResponse };
    if (bridgeProjectionIds.includes(node.id)) return { ...node, func: 'msg._levelGameStop = true;\n' + node.func };
    return node;
  });
  const stopBytes = encode(stop);
  const stopContract = buildFunctionOnlyContract({
    liveBytes: candidateBytes, candidateBytes: stopBytes,
    deploymentId: 'local-level-lk1-b3-b4-stop', allowedNodeIds: stopNodes,
  });
  checkLinks(stop, stopNodes);
  const inverse = verifyLevelLk1StructuralInverse({ liveBytes, candidateBytes, contract, stopBytes, stopContract });
  return { candidateBytes, contract, stopBytes, stopContract, inverse };
}

// This verifies the structural reverse in memory. It provides no deployment
// step and does not authorize restoring broad writers after work was admitted.
export function verifyLevelLk1StructuralInverse({ liveBytes, candidateBytes, contract, stopBytes, stopContract }) {
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  validateReviewedFlowContract({ liveBytes: candidateBytes, candidateBytes: stopBytes, contract: stopContract });
  const forward = index(JSON.parse(candidateBytes));
  const source = JSON.parse(liveBytes);
  const original = index(source);
  const stopFields = new Set(stopContract.allowedChanges.map(({ id }) => id));
  const restoredForward = JSON.parse(stopBytes).map((node) => stopFields.has(node.id)
    ? { ...node, func: forward.get(node.id).func } : node);
  if (!encode(restoredForward).equals(candidateBytes)) throw Error('LEVEL STOP structural inverse drift');

  const additions = new Set(contract.allowedAdditions.map(({ id }) => id));
  const changes = new Map(contract.allowedChanges.map(({ id, fields }) => [id, fields]));
  const restoredSource = restoredForward.filter(({ id }) => !additions.has(id)).map((node) => {
    if (!changes.has(node.id)) return node;
    const before = original.get(node.id);
    const reverted = { ...node };
    for (const field of changes.get(node.id)) {
      if (Object.hasOwn(before, field)) reverted[field] = before[field];
      else delete reverted[field];
    }
    return reverted;
  });
  if (!isDeepStrictEqual(restoredSource, source)) throw Error('LEVEL source structural inverse drift');
  return {
    stopSha256: sha256(stopBytes),
    restoredForwardSha256: sha256(encode(restoredForward)),
    livePreimageSha256: sha256(liveBytes),
    restoredSourceNodeCount: restoredSource.length,
    restoredSourceOrder: true,
  };
}
