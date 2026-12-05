import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { composeLevelLk1B3B4 } from './compose_level_lk1_b3_b4_candidate.mjs';
import { patchSplitCreateBusinessSource } from './lib/splitCreateTiming.mjs';

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const bytes = (graph) => Buffer.from(JSON.stringify(graph, null, 2) + '\n');
const ids = {
  bridgePrepare: 'legacy_roster_bridge_prepare_20260816',
  bridgeResponse: 'legacy_roster_bridge_response_20260816',
  bridgeBuild: 'legacy_roster_bridge_build_20260816',
  joinQuery: 'a17820b033171104',
  joinPrepare: 'e92e68bf3f08a70c',
  splitRouter: '8f7bd5b482fe9763',
  hubPrepare: 'lk_subscription_booking_prepare_20260804',
  hubRouter: 'lk_subscription_booking_router_20260804',
  hubFinalize: 'lk_subscription_booking_finalize_20260804',
  resultIn: 'level_game_stop_join_result_in_v1',
  resultRead: 'level_game_stop_join_result_read_v1',
  resultOut: 'level_game_stop_join_result_out_v1',
};
const archive = {
  forward: 'c28f705ffd97a8f429daf6bb0bd5c1cc8113f048487ba9ae9622374d78329201',
  partial: '6895ece5b3451d00c9695e74961c3d3f31ceea75adff7b9a781df6df25aecbaa',
};
const refusal = `
msg.statusCode = 503;
msg.headers = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
msg.payload = { code: "SPLIT_JOIN_ORIGINAL_READBACK_REQUIRED" };
return [null, msg];
`;
const read = `
const source = global.get("levelStoppedGameJoinReadV1");
const gameId = msg.req?.params?.gameId;
const operationId = msg.req?.query?.operationId;
let result;
try {
  if (typeof source === "function") {
    result = await source({ method: msg.req?.method, authorization: msg.req?.headers?.authorization,
      gameId, operationId });
  }
} catch {}
msg.headers = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
const safeStates = { 401: "AUTH_REQUIRED", 404: "ORIGINAL_UNKNOWN", 405: "METHOD_NOT_ALLOWED" };
const status = result?.statusCode;
if (status === 200 && result?.body?.state === "ORIGINAL_FOUND" && result.body.operationId === operationId) {
  const { originalState, reservationState } = result.body;
  if (["PENDING", "RECORDED"].includes(originalState) && reservationState === undefined) {
    msg.statusCode = 200;
    msg.payload = { state: "ORIGINAL_FOUND", operationId, originalState };
    return msg;
  }
  if (["ACTIVE", "CONFIRMED", "CANCELLED", "EXPIRED"].includes(reservationState) && originalState === undefined) {
    msg.statusCode = 200;
    msg.payload = { state: "ORIGINAL_FOUND", operationId, reservationState };
    return msg;
  }
}
msg.statusCode = Object.hasOwn(safeStates, status) ? status : 503;
msg.payload = { state: safeStates[msg.statusCode] ?? "RECOVERY_UNAVAILABLE" };
return msg;
`;

function addGate(source, anchor, code) {
  if (source.split(anchor).length !== 2) throw Error('GAME STOP source anchor drift');
  return source.replace(anchor, () => code + '\n' + anchor);
}

function resultRoute(tab) {
  return [
    { id: ids.resultIn, z: tab, type: 'http in', method: 'get',
      name: 'Isolated original SPLIT JOIN status', url: '/lk/games/:gameId/split/join-result',
      upload: false, swaggerDoc: '', x: 180, y: 120, wires: [[ids.resultRead]] },
    { id: ids.resultRead, z: tab, type: 'function', name: 'Read original SPLIT JOIN only',
      func: read, outputs: 1, timeout: 0, noerr: 0, initialize: '', finalize: '', libs: [],
      x: 430, y: 120, wires: [[ids.resultOut]] },
    { id: ids.resultOut, z: tab, type: 'http response', name: 'Send original JOIN status',
      statusCode: '', headers: {}, x: 650, y: 120, wires: [] },
  ];
}

// Exact isolated rehearsal, with the retained partial CREATE STOP as input.
// Existing callback/receipt paths and their owners stay separate from the
// new read route. This graph has no deployment contract.
export function composeLevelGameStopReview({ stockBytes, forwardBytes, partialBytes }) {
  if (sha(forwardBytes) !== archive.forward || sha(partialBytes) !== archive.partial) {
    throw Error('GAME STOP requires the retained exact forward and partial graphs');
  }
  const splitJoinHeld = `if (msg._splitCtx?.action === "join") {${refusal}}`;
  const refuseHub = `
const levelStopHubReply = (value) => {
  value.statusCode = 503;
  value.headers = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
  value.payload = { code: "SPLIT_JOIN_ORIGINAL_READBACK_REQUIRED" };
  value._levelGameStopJoinHeld = true;
  return [null, null, null, null, value];
};
const stoppedJoin = msg._subscriptionBooking;
if (msg._splitCtx?.action === "join"
  || (["http", "split"].includes(stoppedJoin?.caller)
    && (stoppedJoin.managedAction === "JOIN_GAME" || stoppedJoin.lk2LegacyJoin === true))) {
  return levelStopHubReply(msg);
}
`;
  const stopHubRouter = (business) => addGate(business, 'const emit = (index, value = msg) => {',
    refuseHub).replace('const emit = (index, value = msg) => {', `const emit = (index, value = msg) => {
  if (ctx?.caller === "http" && ctx.action === "book" && ctx.category === "open_game"
    && index !== OUTPUT_FINAL && index !== OUTPUT_MONGO_FIND && index !== OUTPUT_DEBUG) {
    return levelStopHubReply(value);
  }`);
  const stopDirectHub = (source) => addGate(source, 'msg._subscriptionBooking = {\n  caller: "http",', `
if (managedJoinV2 || body.lk2LegacyJoin === true) {
  return finish(503, "Исходная запись в игру требует сверки.", { code: "SPLIT_JOIN_ORIGINAL_READBACK_REQUIRED" });
}`);
  const exact = JSON.parse(forwardBytes);
  const partial = JSON.parse(partialBytes);
  const sameNodes = new Map(exact.map((node) => [node.id, node]));
  const updatedBridge = new Map(JSON.parse(composeLevelLk1B3B4(stockBytes,
    { notBefore: '2026-12-03T19:50:00.000Z' }).stopBytes).map((node) => [node.id, node]));
  const bridgeIds = [ids.bridgePrepare, ids.bridgeResponse, ids.bridgeBuild];
  const patches = new Map([
    [ids.joinQuery, () => refusal],
    [ids.joinPrepare, () => refusal],
    [ids.splitRouter, (source) => patchSplitCreateBusinessSource(source, (business) =>
      addGate(business, 'const ctx = msg._splitCtx && typeof msg._splitCtx === "object" ? msg._splitCtx : null;',
        splitJoinHeld))],
    [ids.hubPrepare, stopDirectHub],
    [ids.hubRouter, (source) => patchSplitCreateBusinessSource(source, stopHubRouter)],
    [ids.hubFinalize, (source) => patchSplitCreateBusinessSource(source, (business) => `
if (msg._levelGameStopJoinHeld === true) {
  delete msg._levelGameStopJoinHeld;
  msg.headers = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*" };
  return [null, msg];
}
` + business)],
    ...bridgeIds.map((id) => [id, () => updatedBridge.get(id).func]),
  ]);
  const stopped = partial.map((node) => patches.has(node.id) ? { ...node, func: patches.get(node.id)(node.func) } : node);
  const changed = stopped.filter((node) => node.func !== sameNodes.get(node.id).func);
  if (!isDeepStrictEqual(stopped.map((node) => node.id), exact.map((node) => node.id))
    || changed.some((node) => !isDeepStrictEqual({ ...node, func: sameNodes.get(node.id).func }, sameNodes.get(node.id)))) {
    throw Error('GAME STOP changed a retained node field outside function source');
  }
  const existing = new Set(sameNodes.keys());
  const additions = resultRoute(sameNodes.get(ids.joinQuery).z);
  if (additions.some((node) => existing.has(node.id)) || exact.some((node) => node.type === 'http in'
    && node.method === 'get' && node.url === additions[0].url)) throw Error('GAME STOP status route already exists');
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  for (const node of [...changed, additions[1]]) new AsyncFunction('msg', '__send__', '__done__', node.func);
  const stoppedBytes = bytes(stopped.concat(additions));
  const inverse = stopped.map((node) => sameNodes.get(node.id));
  if (!bytes(inverse).equals(forwardBytes)) throw Error('GAME STOP structural inverse drift');

  return { stoppedBytes, evidence: { forwardSha256: sha(forwardBytes), partialSha256: sha(partialBytes),
    stoppedSha256: sha(stoppedBytes), inverseSha256: sha(bytes(inverse)),
    changedFunctionIds: changed.map((node) => node.id), addedRouteNodeIds: additions.map((node) => node.id),
    scopedRehearsalOnly: true },
  };
}
