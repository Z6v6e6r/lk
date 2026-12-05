import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { composeLevelLk1PromotionBridge } from './patch_level_lk1_promotion_bridge.mjs';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

import {
  fenceLevelGameReceipt, levelPreEffectFences, levelRetryOwnerQuery, levelRetryOwnerVerify, levelWriterScopeSource as prefix,
} from './lib/levelLk1PreEffectFence.mjs';
const sha = (value) => createHash('sha256').update(value).digest('hex');
const owner = 'metadata.levelRosterOwner.phase';

function replace(source, anchor, replacement) {
  if (source.split(anchor).length !== 2) throw Error('LEVEL writer source anchor drift: ' + anchor);
  return source.replace(anchor, () => replacement);
}

const guardLegacy = `
const levelRequestGame = String(msg.req?.params?.gameId || "").trim();
if (levelEnv("PADLHUB_LEGACY_ROSTER_FENCE_ENABLED") === "true" && (!levelScope || levelGame(levelRequestGame))) {
  msg.statusCode = 409;
  msg.headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
  msg.payload = { code: "LEGACY_GAME_WRITER_HOLD", error: "Операция ожидает сверки владельца состава." };
  return [null, msg];
}
`;

const prepare = (source) => {
  const stockStart = 'const isObj =';
  const position = source.lastIndexOf(stockStart);
  if (position === -1) throw Error('LEVEL writer prepare preimage drift');
  const invitation = source.slice(0, position);
  const stock = replace(source.slice(position), 'if (!enabled) {', `if (msg._levelGameStop === true && !levelScope) {
  return respond(503, "LEGACY_GAME_WRITER_HOLD", "Сверка состава временно недоступна.");
}
if (levelScopeRaw
  ? (!levelScope || (levelEnv("PADLHUB_LEGACY_ROSTER_ADMISSION_ENABLED") !== "true"
    && levelEnv("PADLHUB_LEGACY_ROSTER_CONTINUATION_ENABLED") !== "true"))
  : !enabled) {`);
  const prepared = `if (levelScopeRaw && String(msg.payload?.command || "").trim().toUpperCase() === "CONFIRM_LEGACY_PERSONAL_INVITATION") {
  msg.statusCode = 503;
  msg.headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
  msg.payload = { code: "LEGACY_GAME_WRITER_HOLD" };
  return [null, msg];
}
` + invitation + replace(
    replace(stock, 'msg.method = "POST";', `if (levelScopeRaw) {
  const scopeGame = levelGame(gameId);
  const isRead = command === "READ_OWN_PROMOTION";
  msg._legacyRosterBridge.levelReadOnly = isRead && (msg._levelGameStop === true
    || levelEnv("PADLHUB_LEGACY_ROSTER_ADMISSION_ENABLED") !== "true");
  const allowed = isRead
    ? levelEnv("PADLHUB_LEGACY_ROSTER_CONTINUATION_ENABLED") === "true"
    : command === "JOIN_GAME" && !invitationId &&
      levelEnv("PADLHUB_LEGACY_ROSTER_FENCE_ENABLED") === "true" &&
      levelEnv("PADLHUB_LEGACY_ROSTER_ADMISSION_ENABLED") === "true";
  if (!scopeGame || !allowed || !levelTransport(baseUrl)) {
    return respond(503, "LEGACY_GAME_WRITER_HOLD", "Каноническая операция ожидает допуска.");
  }
  msg.followRedirects = false;
  msg._legacyRosterBridge.levelHandoff = levelScope.handoffId;
}
msg.method = "POST";`),
    '"X-Phub-Legacy-Roster-Token": integrationToken,',
    '"X-Phub-Legacy-Roster-Token": integrationToken,\n  ...(levelScope ? { "X-Phub-Legacy-Roster-Handoff": levelScope.handoffId } : {}),',
  );
  const send = 'return [msg, null];';
  const tail = prepared.trimEnd();
  if (!tail.endsWith(send)) throw Error('LEVEL writer prepare output drift');
  return tail.slice(0, -send.length) + `if (levelScope && command === "JOIN_GAME") {
  msg._levelAdmission = { headers: msg.headers, payload: msg.payload };
  delete msg.headers;
  msg.payload = { id: gameId, archived: { $ne: true }, ...levelMarker(gameId) };
  return [null, null, msg];
}
return [msg, null];`;

};

const paymentQuery = (source) => replace(
  replace(source, 'if (!enabled) {', `if (levelScopeRaw ? (!levelScope ||
  levelEnv("PADLHUB_LEGACY_ROSTER_CONTINUATION_ENABLED") !== "true") : !enabled) {`),
  'msg._legacyPaymentConfirm = {',
  `if (levelScopeRaw && (!levelGame(gameId)
  || !levelTransport(levelEnv("PADLHUB_PLATFORM_INTERNAL_API_BASE_URL")))) {
  return respond(503, "LEGACY_GAME_WRITER_HOLD", "Исходная операция вне допуска сверки.");
}
msg._legacyPaymentConfirm = {`,
);

const paymentForward = (source) => replace(replace(source, 'msg._legacyPaymentEvidence = evidence;', `if (levelScopeRaw) {
  if (!levelGame(ctx.gameId) || !levelTransport(baseUrl)
    || levelEnv("PADLHUB_LEGACY_ROSTER_CONTINUATION_ENABLED") !== "true") {
    return respond(503, "LEGACY_GAME_WRITER_HOLD", "Исходная операция вне допуска сверки.");
  }
  msg._legacyRosterBridge.levelHandoff = levelScope.handoffId;
}
msg.followRedirects = false;
msg._legacyPaymentEvidence = evidence;`),
  '"X-Phub-Legacy-Roster-Token": integrationToken,',
  '"X-Phub-Legacy-Roster-Token": integrationToken,\n  ...(levelScope ? { "X-Phub-Legacy-Roster-Handoff": levelScope.handoffId } : {}),',
);

const response = (source) => {
  const stockStart = source.lastIndexOf('const isObj =');
  const readRecovery = `const levelRecovery = msg._legacyRosterBridge;
if (msg._levelGameStop === true && !["READ_OWN_PROMOTION", "CONFIRM_PAYMENT"].includes(levelRecovery?.command)) {
  return respond(503, "LEGACY_GAME_WRITER_HOLD", "Каноническая операция ожидает допуска.");
}
const stoppedPromotion = levelRecovery?.command === "READ_OWN_PROMOTION"
  && (msg._levelGameStop === true || levelRecovery.levelReadOnly || (levelRecovery.levelHandoff
    && levelEnv("PADLHUB_LEGACY_ROSTER_ADMISSION_ENABLED") !== "true"));
if (stoppedPromotion) {
  const game = levelGame(levelRecovery.gameId);
  if (!game || levelRecovery.levelHandoff !== levelScope.handoffId
    || levelEnv("PADLHUB_LEGACY_ROSTER_CONTINUATION_ENABLED") !== "true"
    || statusCode !== 200 || payload?.recoveryOnly !== true || payload.projection !== undefined
    || payload.legacyGameId !== levelRecovery.gameId || payload.canonicalGameId !== game.canonicalId
    || payload.relation !== "PARTICIPANT" || !levelQueueUuid(payload.commandId)
    || !levelQueueUuid(payload.waitlistEntryId) || !levelQueueUuid(payload.canonicalUserId)
    || !Number.isSafeInteger(payload.aggregateRevision) || payload.aggregateRevision < 1) {
    return respond(503, "LEGACY_GAME_BRIDGE_RESPONSE_INVALID", "Сверка состава временно недоступна.");
  }
  levelRecovery.levelReadOnly = true;
  msg._legacyRosterProjection = {
    commandId: payload.commandId, legacyGameId: payload.legacyGameId,
    canonicalGameId: payload.canonicalGameId, aggregateRevision: payload.aggregateRevision,
    relation: payload.relation, waitlistEntryId: payload.waitlistEntryId,
    player: { userId: payload.canonicalUserId },
  };
  msg.payload = { id: levelRecovery.gameId, archived: { $ne: true }, ...levelMarker(levelRecovery.gameId) };
  delete msg.statusCode;
  return [msg, null];
}
`;
  return source.slice(0, stockStart) + replace(replace(replace(
    source.slice(stockStart), 'const projection = isObj(payload?.projection)',
    readRecovery + 'const projection = isObj(payload?.projection)'),
  '  || !canonicalGameId', `  || !canonicalGameId
  || ((levelScopeRaw || ctx?.levelHandoff) && (ctx?.levelHandoff !== levelScope?.handoffId
    || levelGame(ctx?.gameId)?.canonicalId !== canonicalGameId))`),
  'msg.payload = { id: legacyGameId, archived: { $ne: true } };',
  'msg.payload = { id: legacyGameId, archived: { $ne: true }, ...levelMarker(legacyGameId) };');
};

const build = (source) => replace(
  replace(replace(source,
    'if (queuePlan?.mode === "replay") return [null, response(), null];', `if (msg._levelGameStop === true
  && !promotionRead && ctx.command !== "CONFIRM_PAYMENT") {
  return fail(503, "LEGACY_GAME_WRITER_HOLD", "Каноническая операция ожидает допуска.");
}
if (promotionRead && (msg._levelGameStop === true || ctx.levelReadOnly
  || (ctx.levelHandoff && levelEnv("PADLHUB_LEGACY_ROSTER_ADMISSION_ENABLED") !== "true"))) {
  if (!ctx.levelReadOnly || levelEnv("PADLHUB_LEGACY_ROSTER_CONTINUATION_ENABLED") !== "true") {
    return fail(503, "LEGACY_GAME_WRITER_HOLD", "Сверка состава временно недоступна.");
  }
  if (queuePlan?.mode === "promote" || queuePlan?.mode === "replay") {
    const reply = response();
    const { player, ...publicProjection } = reply.payload.projection;
    reply.payload = { ...reply.payload, recoveryOnly: true, projection: publicProjection };
    return [null, reply, null];
  }
  msg.statusCode = 204;
  msg.headers = { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" };
  msg.payload = "";
  return [null, msg, null];
}
if (queuePlan?.mode === "replay") return [null, response(), null];`), 'const metadata =', `const ownerMarker = levelMarker(ctx.gameId);
if ((levelScopeRaw || ctx.levelHandoff) && (!ownerMarker || ctx.levelHandoff !== levelScope.handoffId ||
  levelGame(ctx.gameId).canonicalId !== projection.canonicalGameId ||
  Object.entries(ownerMarker).some(([path, value]) => game.metadata?.levelRosterOwner?.[path.split(".").at(-1)] !== value))) {
  return fail(409, "LEGACY_GAME_WRITER_HOLD", "Владелец состава изменился.");
}
const metadata =`),
  'const query = { id: ctx.gameId,',
  'const query = { ...ownerMarker, id: ctx.gameId,',
);

const ack = (source) => replace(
  source,
  'msg.payload = { id: ctx.gameId, archived: { $ne: true } };',
  `const marker = levelMarker(ctx.gameId);
  if ((levelScopeRaw || ctx.levelHandoff) && (!marker || ctx.levelHandoff !== levelScope.handoffId)) {
    const error = fail(409, "LEGACY_GAME_WRITER_HOLD", "Владелец состава изменился.");
    return [null, null, error, null];
  }
  msg.payload = { id: ctx.gameId, archived: { $ne: true }, ...marker };`,
);

const changes = new Map([
  ['legacy_roster_bridge_prepare_20260816', prepare],
  ['legacy_roster_bridge_response_20260816', response],
  ['legacy_roster_bridge_build_20260816', build],
  ['legacy_roster_bridge_ack_20260816', ack],
  ['legacy_payment_confirm_query_20260816', paymentQuery],
  ['legacy_payment_confirm_canonical_prepare_20260816', paymentForward],
  ['a17820b033171104', (source) => guardLegacy + source], // Primary split JOIN, before provider.
  ['7c280001a0c1e011', (source) => guardLegacy + source], // Primary split leave, before provider.
  ['organizer_handoff_20260913_auth', (source) => guardLegacy + source],
  ['cancellation_sync_20261114_auth', (source) => guardLegacy + source],
  ['e0d7883bc1a9fa8c', (source) => replace(
    guardLegacy + source,
    `const dbMsg = Object.assign({}, msg, {
  query: { id: gameId, archived: { $ne: true } },`,
    `if (isObj(setDoc.metadata)) delete setDoc.metadata.levelRosterOwner;
const dbMsg = Object.assign({}, msg, {
  query: { id: gameId, archived: { $ne: true }, "${owner}": { $nin: ["DRAIN", "CANONICAL"] } },`,
  )],
  ...levelPreEffectFences,
]);

export function composeLevelLk1WriterScope(liveBytes) {
  if (sha(liveBytes) !== '4886a34263f7e1d953d8c7a0773042df74e923c491759e20c85bb4770d63101f') {
    throw Error('LEVEL writer graph preimage drift');
  }
  const input = JSON.parse(liveBytes);
  const previous = JSON.parse(composeLevelLk1PromotionBridge(liveBytes, { withInvitation: true }).candidateBytes);
  const original = new Map(input.map((node) => [node.id, node]));
  const prepareId = 'legacy_roster_bridge_prepare_20260816';
  const readId = 'level_roster_authority_find_v1';
  const verifyId = 'level_roster_authority_verify_v1';
  const retryQueryId = 'level_retry_owner_query_v1';
  const retryFindId = 'level_retry_owner_find_v1';
  const retryVerifyId = 'level_retry_owner_verify_v1';
  const retrySelectId = 'lk_split_leave_retry_select_20260801';
  const retryOperationFindId = 'lk_split_leave_retry_operation_find_20260801';
  const candidate = previous.map((node) => {
    if (node.id === 'ecp60_confirm_receipt_game_gate') return { ...node, func: fenceLevelGameReceipt(node.func) };
    if (node.id === retryOperationFindId) return { ...node, wires: [[retryQueryId]] };
    const patch = changes.get(node.id);
    if (!patch) return node;
    const func = prefix + '\n' + patch(node.func);
    new Function('msg', 'env', 'global', 'node', func);
    if (node.id === prepareId) {
      return { ...node, func, outputs: 3, wires: [...node.wires, [readId]] };
    }
    return { ...node, func };
  });
  const reader = original.get('legacy_roster_bridge_find_20260816');
  candidate.push({ ...reader, id: readId, name: 'Read LEVEL writer authority', wires: [[verifyId]] });
  const verifyAuthority = prefix + `
const receipt = msg._levelAdmission;
const context = msg._legacyRosterBridge;
const marker = levelMarker(context?.gameId);
const records = Array.isArray(msg.payload) ? msg.payload : [];
const game = records[0];
if (!receipt || !marker || !levelScope || context.levelHandoff !== levelScope.handoffId ||
  records.length !== 1 || game?.id !== context.gameId ||
  Object.entries(marker).some(([path, value]) => game.metadata?.levelRosterOwner?.[path.split(".").at(-1)] !== value)) {
  msg.statusCode = 409;
  msg.headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
  msg.payload = { code: "LEGACY_GAME_WRITER_HOLD" };
  return [null, msg];
}
msg.headers = receipt.headers;
msg.payload = receipt.payload;
delete msg._levelAdmission;
return [msg, null];
`;
  new Function('msg', 'env', verifyAuthority);
  candidate.push({
    id: verifyId, type: 'function', z: reader.z, name: 'Verify LEVEL writer authority',
    outputs: 2, func: verifyAuthority, wires: [
      ['legacy_roster_bridge_http_20260816'], ['legacy_roster_bridge_http_response_20260816'],
    ],
  });
  const retryReader = original.get('lk_split_leave_retry_game_find_20260801');
  const retrySelect = original.get(retrySelectId);
  new Function('msg', 'env', levelRetryOwnerQuery);
  new Function('msg', 'env', levelRetryOwnerVerify);
  candidate.push({
    id: retryQueryId, type: 'function', z: retryReader.z, name: 'Select legacy retry owner readback batch',
    outputs: 2, func: levelRetryOwnerQuery, wires: [[retryFindId], retrySelect.wires[1]],
  }, {
    ...retryReader, id: retryFindId, name: 'Read legacy retry owner before claim', wires: [[retryVerifyId]],
  }, {
    id: retryVerifyId, type: 'function', z: retryReader.z, name: 'Verify legacy retry owner before claim',
    outputs: 3, func: levelRetryOwnerVerify, wires: [[retrySelectId], [retryQueryId], retrySelect.wires[1]],
  });
  const allowedChanges = candidate.flatMap((node) => {
    const before = original.get(node.id);
    if (!before) return [];
    const fields = ['func', 'senderr', 'outputs', 'wires'].filter((field) => !isDeepStrictEqual(before[field], node[field]));
    return fields.length ? [{ id: node.id, fields }] : [];
  });
  const candidateBytes = Buffer.from(JSON.stringify(candidate, null, 2) + '\n');
  const contract = buildExactGraphContract({
    liveBytes, candidateBytes, deploymentId: 'local-level-lk1-writer-scope', allowedChanges, allowedAdditionIds: [readId, verifyId, retryQueryId, retryFindId, retryVerifyId],
  });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract };
}

export const scopedWriterFunctions = { prepare, paymentQuery, paymentForward, response, build, ack };
export const scopedWriterPrefix = prefix;
