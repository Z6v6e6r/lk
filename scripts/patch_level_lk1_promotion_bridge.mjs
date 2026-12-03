import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { composeLevelLk1InvitationBridge } from './patch_level_lk1_invitation_bridge.mjs';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

const raw = '339b1cb39b9245d984a2c0ba57c766aaa2b39dbdc3b4649bfd832d33d263f03c';
const b3 = '062d7b8864b1524d825b6e1c830b5fe1f40d0930413a8080bc224ab688f48a3e';
const currentRaw = '4886a34263f7e1d953d8c7a0773042df74e923c491759e20c85bb4770d63101f';
const currentB3 = '7212cbe192a410d080a50dc7548a21740505019dfd399f9cc962133526eb3be2';
const ids = {
  post: 'legacy_roster_bridge_post_20260816',
  prepare: 'legacy_roster_bridge_prepare_20260816',
  request: 'legacy_roster_bridge_http_20260816',
  response: 'legacy_roster_bridge_response_20260816',
  find: 'legacy_roster_bridge_find_20260816',
  build: 'legacy_roster_bridge_build_20260816',
  update: 'legacy_roster_bridge_update_20260816',
  ack: 'legacy_roster_bridge_ack_20260816',
};
const pins = {
  post: 'd2241c79ddc42252b310991838f9fbff2c2e65e0b74e1750832b98847790730a',
  prepare: 'dc22744c2dded547d42bb916d5e684593f21e18eb7f3e0e9206ad5468ca9188e',
  request: '1a1dead652c8699f2f996f3f1e81099b24ed1a3b0f06ce85b881509ee73b9f1b',
  response: 'fa8f6f5a9d59e2783824cd9b0502309dab2c9bc331a25f05f0f6aa906d6c9325',
  find: '6b3db8b2cc8fd3faa162c532b5b25434f877ff35ecf9d6d9fb39a059e3973436',
  build: '3a05cf6f41aecb9ff3839f9abfe542a8c5aa83b9b77cadba6b6c4be4c62a42d6',
  update: 'bb7edbb7f256f91a2ef792e78e9c3a1103d30f741a0fa23b04a0be43e55a612b',
  ack: 'e11d9c892a4d2a807b14e9b5791b230b142f7ccf3bf001627b40ccfecdb32cce',
};
const sha = value => createHash('sha256').update(value).digest('hex');
const rules = readFileSync(new URL('./nodered_games_nodes/fn_level_lk1_promotion_rules.js', import.meta.url), 'utf8');

function splice(source, anchor, next) {
  const parts = source.split(anchor);
  if (parts.length !== 2) throw Error('LEVEL LK1 promotion source anchor drift');
  return parts[0] + next + parts[1];
}

function prepare(source) {
  const allow = '!["JOIN_GAME", "JOIN_WAITLIST"].includes(command)';
  source = splice(source, allow, '!["JOIN_GAME", "JOIN_WAITLIST", "READ_OWN_PROMOTION"].includes(command)');
  const invite = 'const invitationId = toStr(body.invitationId);';
  source = splice(source, invite, String.raw`${invite}
if (command === "READ_OWN_PROMOTION" && Object.hasOwn(body, "invitationId")) {
  return respond(400, "LEGACY_GAME_COMMAND_INVALID", "Некорректная команда сверки состава");
}
if (command === "READ_OWN_PROMOTION" || command === "JOIN_WAITLIST") {
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/internal\/api\/v1$/.test(baseUrl)) {
    return respond(503, "LEGACY_PROMOTION_TRANSPORT_UNAVAILABLE", "Каноническая запись временно недоступна");
  }
  msg.followRedirects = false;
  msg.requestTimeout = 5000;
}`);
  return source;
}

function response(source) {
  const beforeStatus = 'const statusCode = Number(msg.statusCode);';
  source = splice(source, beforeStatus, `${beforeStatus}
if (statusCode === 204 && msg._legacyRosterBridge?.command === "READ_OWN_PROMOTION") {
  msg.headers = { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" };
  msg.payload = "";
  return [null, msg];
}`);
  const context = 'const ctx = isObj(msg._legacyRosterBridge) ? msg._legacyRosterBridge : null;';
  source = splice(source, context, `${context}
const waitlistJoin = ctx?.command === "JOIN_WAITLIST";
const promotion = ctx?.command === "READ_OWN_PROMOTION";
const queueCommand = waitlistJoin || promotion;
const waitlistEntryId = projection?.waitlistEntryId;
const legacyQueueClientId = player?.legacyClientId;`);
  const relation = '  || !["SEAT_RESERVED", "PARTICIPANT", "WAITLISTED"].includes(relation || "")';
  source = splice(source, relation, `${relation}
  || (queueCommand && (statusCode !== 200 || reservationId || !levelQueueUuid(waitlistEntryId)
    || !levelQueueUuid(userId) || !levelQueueUuid(canonicalGameId)
    || relation !== (promotion ? "PARTICIPANT" : "WAITLISTED")
    || (legacyQueueClientId !== undefined && (typeof legacyQueueClientId !== "string"
      || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(legacyQueueClientId)))))`);
  const playerOutput = '  player: { userId, displayName, phoneE164, levelLabel, levelValue },';
  source = splice(source, playerOutput, `  ...(queueCommand ? { waitlistEntryId } : {}),
  player: { userId, displayName, phoneE164, levelLabel, levelValue,
    ...(queueCommand && legacyQueueClientId ? { legacyClientId: legacyQueueClientId } : {}) },`);
  return rules + '\n' + source;
}

function build(source) {
  const payment = 'if (ctx.command === "CONFIRM_PAYMENT") {';
  source = splice(source, payment, `const promotionRead = ctx.command === "READ_OWN_PROMOTION";
const queueJoin = ctx.command === "JOIN_WAITLIST";
const queueCommand = promotionRead || queueJoin;
if (queueCommand && asArray(msg.payload).filter((item) => isObj(item) && item.id === ctx.gameId).length !== 1) {
  return fail(409, "LEGACY_ROSTER_PROJECTION_CONTEXT_INVALID", "Не удалось подтвердить одну legacy-игру");
}
const queuePlan = queueCommand ? levelQueuePlan(game, bridgeMetadata, projection) : null;
${payment}`);
  const replay = 'if (commandIds.includes(projection.commandId)) return [null, response(), null];';
  source = splice(source, replay, `if (queuePlan?.mode === "replay") return [null, response(), null];
if (queuePlan?.mode === "no_op") {
  msg.statusCode = 204;
  msg.headers = { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" };
  msg.payload = "";
  return [null, msg, null];
}
if (queuePlan?.mode === "hold") {
  return fail(409, "LEGACY_WAITLIST_PROJECTION_UNCONFIRMED", "Не удалось подтвердить актуальную запись в листе ожидания");
}
${replay}`);
  const samePlayer = 'const samePlayer = (member) => {';
  source = splice(source, samePlayer, `${samePlayer}
  if (queueJoin) return false;
  if (promotionRead) return member === queuePlan.row;`);
  const player = '  id: projection.player.userId,\n  userId: projection.player.userId,';
  source = splice(source, player, `  id: queueCommand ? (projection.player.legacyClientId || projection.player.userId) : projection.player.userId,
  ...(queueCommand ? { waitlistEntryId: projection.waitlistEntryId } : {}),
  userId: projection.player.userId,`);
  const revision = '  aggregateRevision: projection.aggregateRevision,\n  relation: projection.relation,\n  reservations,';
  source = splice(source, revision, `  aggregateRevision: queueCommand
    ? Math.max(Number(bridgeMetadata.aggregateRevision) || 0, projection.aggregateRevision)
    : projection.aggregateRevision,
  ...(queueCommand ? { playerRevisions: { ...(isObj(bridgeMetadata.playerRevisions) ? bridgeMetadata.playerRevisions : {}),
    [projection.player.userId]: projection.aggregateRevision } }
    : isObj(bridgeMetadata.playerRevisions) ? { playerRevisions: bridgeMetadata.playerRevisions } : {}),
  relation: projection.relation,
  reservations,`);
  const query = 'const query = { id: ctx.gameId, archived: { $ne: true }, membershipMutation: { $exists: false } };';
  source = splice(source, query, `${query}
if (queueCommand) {
  // Preserve the exact observed arrays even if a legacy writer does not advance its revision.
  query.status = game.status;
  query.participants = Object.hasOwn(game, "participants") ? game.participants : { $exists: false };
  query.waitlist = Object.hasOwn(game, "waitlist") ? game.waitlist : { $exists: false };
}
if (promotionRead) {
  query["metadata.canonicalRosterProjection.canonicalGameId"] = projection.canonicalGameId;
  query["metadata.canonicalRosterProjection.playerRevisions." + projection.player.userId]
    = bridgeMetadata.playerRevisions[projection.player.userId];
}`);
  return rules + '\n' + source;
}

export function composeLevelLk1PromotionBridge(liveBytes, { withInvitation = false } = {}) {
  const sourceSha256 = sha(liveBytes);
  if (![raw, b3, currentRaw, currentB3].includes(sourceSha256)) throw Error('LEVEL LK1 promotion graph preimage drift');
  const source = JSON.parse(liveBytes);
  const original = new Map(source.map(node => [node.id, node]));
  for (const [role, id] of Object.entries(ids)) {
    const node = original.get(id);
    if (!node || sha(JSON.stringify(node)) !== pins[role]) throw Error('LEVEL LK1 promotion node preimage drift: ' + role);
  }
  const base = withInvitation ? JSON.parse(composeLevelLk1InvitationBridge(liveBytes).candidateBytes) : source;
  const delta = new Map([[ids.prepare, prepare], [ids.response, response], [ids.build, build]]);
  const candidate = base.map(node => {
    const patch = delta.get(node.id);
    if (patch) {
      // Invitation overlay wraps the current source for one command, then keeps the exact stock
      // function. Patch only the tail stock function, so the two independent paths cannot overlap.
      const stock = original.get(node.id).func;
      if (!node.func.endsWith(stock)) throw Error('LEVEL LK1 promotion stock preimage drift: ' + node.id);
      const func = node.func.slice(0, node.func.length - stock.length) + patch(stock);
      new Function('msg', 'env', 'global', func);
      return { ...node, func };
    }
    return node.id === ids.request ? { ...node, senderr: false } : node;
  });
  const candidateBytes = Buffer.from(JSON.stringify(candidate, null, 2) + '\n');
  const allowedChanges = [...delta.keys()].map(id => ({ id, fields: ['func'] }));
  allowedChanges.push({ id: ids.request, fields: ['senderr'] });
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: 'local-level-lk1-promotion-bridge',
    allowedChanges, allowedAdditionIds: [] });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  const changed = new Set(allowedChanges.map(change => change.id));
  const sourceGraphSha256 = sha(JSON.stringify(source));
  const inverseGraphSha256 = sha(JSON.stringify(candidate.map(node => changed.has(node.id) ? original.get(node.id) : node)));
  if (inverseGraphSha256 !== sourceGraphSha256) throw Error('LEVEL LK1 promotion inverse graph drift');
  return { candidateBytes, report: { sourceSha256, rollbackFileSha256: sourceSha256,
    sourceGraphSha256, inverseGraphSha256, contract, liveMutationAuthorized: false } };
}
