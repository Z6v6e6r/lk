import { createHash } from 'node:crypto';
import { stationLifetimeRuntimeSource } from './stationMembershipReceiverSource.mjs';
// Typed membership mutations must commit before their response/derived writes.
const names = new Set(['Apply community join', 'Apply invite join', 'Apply member management']);
export function addCommunityRosterWrites(input) {
  const flow = structuredClone(input), byId = new Map(flow.map(node => [node.id, node]));
  for (const node of [...flow]) {
    if (node.type !== 'function' || !names.has(node.name)) continue;
    // Existing exact V2 barriers are upgraded through one pinned insertion, not graph regeneration.
    if (node.func.includes('EVENT_REGISTRATION_COMMIT_V2') && !node.func.includes('STATION_LIFETIME_ROSTER_V1')) {
      const anchor = "write._communityRosterDeferred = outcome.slice(1);";
      if (node.func.split(anchor).length !== 2) throw new Error('STATION_ROSTER_BARRIER_DRIFT');
      node.func = node.func.replace(anchor, STATION_BARRIER + '\n' + anchor);
    }
    if (node.func.includes('COMMUNITY_ROSTER_COMMIT_BARRIER')) {
      if (!node.func.includes('EVENT_REGISTRATION_COMMIT_V2')) {
        if (node.func.includes(LEGACY_BARRIER)) node.func = node.func.replace(LEGACY_BARRIER, EVENT_BARRIER);
        else {
          const begin = node.func.lastIndexOf('const preimage = msg._communityPolicyPreimage;');
          const end = node.func.startsWith('// COMMUNITY_TYPED_RESPONSE_REDACTION') ? node.func.lastIndexOf('\n}).call(this);') : node.func.length;
          if (begin < 0 || end <= begin || createHash('sha256').update(node.func.slice(begin,end).trim()).digest('hex') !== 'f6661afebf760ac9fd33e33425573664bcc9a5c41d1e2e0848ed124c5b57f787') throw new Error('EVENT_ROSTER_BARRIER_DRIFT');
          node.func = node.func.slice(0,begin) + EVENT_BARRIER + node.func.slice(end);
        }
      }
      const ack = byId.get(node.id + '-typed-roster-ack');
      if (!ack || ack.type !== 'function') throw new Error('COMMUNITY_ROSTER_ACK_MISSING');
      const marker = 'const output = (function() {\n', suffix = '\n}).call(this);';
      const begin = ack.func.includes('// COMMUNITY_TYPED_RESPONSE_REDACTION') ? ack.func.indexOf(marker) + marker.length : 0;
      const end = begin ? ack.func.lastIndexOf(suffix) : ack.func.length;
      const raw = ack.func.slice(begin,end);
      if (raw.trim() !== ROSTER_ACK.trim() && !LEGACY_ACK_HASHES.includes(createHash('sha256').update(raw.trim()).digest('hex'))) throw new Error('COMMUNITY_ROSTER_ACK_DRIFT');
      ack.func = ack.func.slice(0,begin) + ROSTER_ACK + ack.func.slice(end);
      continue;
    }
    const originalWires = structuredClone(node.wires || []);
    if (Number(node.outputs) !== 6 || originalWires.length !== 6 || originalWires[0].length !== 1) throw new Error('COMMUNITY_ROSTER_MUTATION_SHAPE_DRIFT');
    let write = byId.get(originalWires[0][0]);
    if (write?.type === 'function' && write.wires?.[0]?.length === 1) write = byId.get(write.wires[0][0]);
    if (!write || write.collection !== 'lk_communities' || !['update', 'updateOne'].includes(write.operation) || !['mongodb out', 'mongodb4'].includes(write.type)) throw new Error('COMMUNITY_ROSTER_WRITE_NOT_PROVEN');
    if (write.wires?.some(group => group.length)) throw new Error('COMMUNITY_ROSTER_WRITE_ACK_DRIFT');
    const ackId = node.id + '-typed-roster-ack';
    if (byId.has(ackId)) throw new Error('COMMUNITY_ROSTER_ACK_ID_COLLISION');
    node.func = `// COMMUNITY_ROSTER_COMMIT_BARRIER\nconst outcome = (function() {\n${node.func}\n}).call(this);\n` + EVENT_BARRIER;
    const ack = { id: ackId, type: 'function', z: node.z, name: 'Confirm typed community roster commit', outputs: 5, wires: originalWires.slice(1), func: ROSTER_ACK, x: (write.x || 0) + 200, y: write.y || 0 };
    write.wires = [[ackId]]; flow.push(ack); byId.set(ackId, ack);
  }
  return flow;
}

const STATION_BARRIER = `
// STATION_LIFETIME_ROSTER_V1
if (preimage.stationMembershipLifetime?.chatType || preimage.communityType === 'STATION' && (preimage.stationMembershipLifetime !== undefined || (typeof env !== 'undefined' && env.get('LK_STATION_MEMBERSHIP_LIFETIME_ENABLED') === 'true'))) {
  const owner = (() => { ${stationLifetimeRuntimeSource()}\nreturn {smFence,smRosterTransition,smIdentity}; })();
  const ctx = msg._communityMemberManage;
  // Legacy target resolution also accepts normalized phone. Bind the epoch to the
  // actual removed roster row, never to the possibly conflicting request identity.
  let targetId = null;
  if (ctx && ['REMOVE', 'BAN'].includes(ctx.action)) {
    const nextIds = new Set((Array.isArray(write.payload.$set.members) ? write.payload.$set.members : []).map(owner.smIdentity));
    const removed = (Array.isArray(preimage.members) ? preimage.members : []).filter(row => !nextIds.has(owner.smIdentity(row)));
    if (removed.length !== 1 || !owner.smIdentity(removed[0])) throw new Error('STATION_REMOVED_TARGET_AMBIGUOUS');
    targetId = owner.smIdentity(removed[0]);
  }
  if (ctx && ['UNBAN', 'APPROVE'].includes(ctx.action)) {
    const field = ctx.action === 'UNBAN' ? 'bannedMembers' : 'pendingMembers';
    const remaining = new Set((write.payload.$set[field] ?? []).map(owner.smIdentity));
    const removed = (preimage[field] ?? []).filter(row => !remaining.has(owner.smIdentity(row)));
    if (removed.length !== 1 || !owner.smIdentity(removed[0])) throw new Error('STATION_RESTORED_TARGET_AMBIGUOUS');
    targetId = owner.smIdentity(removed[0]);
  }
  const next = owner.smRosterTransition(preimage, write.payload.$set.members, ctx?.action,
    targetId, msg._verifiedCommunityActor?.id);
  Object.assign(write.query, owner.smFence(preimage));
  if (next !== undefined) write.payload.$set.stationMembershipLifetime = next;
}
`;
export const EVENT_BARRIER = String.raw`
const preimage = msg._communityPolicyPreimage;
if (!preimage || !Array.isArray(outcome) || (!outcome[0] && !(preimage.communityType === 'EVENT' && msg._eventEntry && outcome[4]?.statusCode === 200))) return outcome;
// EVENT_REGISTRATION_COMMIT_V2
if (preimage.communityType === 'EVENT') {
  outcome[5] = null;
  if (msg._eventEntry) {
    if (!outcome[0] && outcome[4]?.statusCode === 200) outcome[0] = Object.assign({}, msg, {query: {id: preimage.id}, payload: {$set: {updatedAt: new Date().toISOString()}}});
    if (outcome[0]) {
      outcome[0].payload.$set.eventEntries = [...(Array.isArray(preimage.eventEntries) ? preimage.eventEntries : []).filter(item => item.playerId !== msg._eventEntry.playerId), msg._eventEntry];
      if (preimage.eventEntriesRevision !== undefined && (!Number.isSafeInteger(preimage.eventEntriesRevision) || preimage.eventEntriesRevision < 0 || preimage.eventEntriesRevision >= Number.MAX_SAFE_INTEGER)) throw new Error('EVENT_REVISION_INVALID');
      outcome[0].query.eventEntriesRevision = Object.prototype.hasOwnProperty.call(preimage, 'eventEntriesRevision') ? preimage.eventEntriesRevision : {$exists:false};
      outcome[0].payload.$set.eventEntriesRevision = (Number(preimage.eventEntriesRevision) || 0) + 1;
    }
  }
}
const write = outcome[0];
if (!write.payload?.$set || !write.query || !write.query.id || write.query.id !== preimage.id) throw new Error('COMMUNITY_ROSTER_PREIMAGE_REQUIRED');
if (preimage.stationMembershipLifetime === undefined) write.query.stationMembershipLifetime = { $exists: false };
if (preimage.communityType === 'EVENT') {
  if (preimage.eventRosterRevision !== undefined && (!Number.isSafeInteger(preimage.eventRosterRevision) || preimage.eventRosterRevision < 0 || preimage.eventRosterRevision >= Number.MAX_SAFE_INTEGER)) throw new Error('EVENT_ROSTER_REVISION_INVALID');
  // Every EVENT roster writer (LK + CUP) increments this numeric fence.
  for (const field of ['members','pendingMembers','bannedMembers']) delete write.query[field];
  write.query.eventRosterRevision = Object.prototype.hasOwnProperty.call(preimage,'eventRosterRevision') ? preimage.eventRosterRevision : {$exists:false};
  write.payload.$set.eventRosterRevision = (preimage.eventRosterRevision || 0) + 1;
} else for (const field of ['members','pendingMembers','bannedMembers']) write.query[field] = Object.prototype.hasOwnProperty.call(preimage, field) ? preimage[field] : { $exists: false };
write.query.communityType = preimage.communityType === undefined ? {$exists:false} : preimage.communityType;
write.query.typeSettingsRevision = preimage.typeSettingsRevision === undefined ? {$exists:false} : preimage.typeSettingsRevision;
const allowed = ['members','pendingMembers','bannedMembers','memberCount','membersCount','pendingCount','updatedAt'];
if (preimage.communityType === 'EVENT') allowed.push('eventEntries', 'eventEntriesRevision', 'eventRosterRevision');
if (Object.keys(write.payload.$set).some(key => !allowed.includes(key))) throw new Error('COMMUNITY_ROSTER_WRITE_SCOPE_DRIFT');
` + STATION_BARRIER + String.raw`
write._communityRosterDeferred = outcome.slice(1);
return [write, null, null, null, null, null];
`;

const LEGACY_BARRIER = "const preimage = msg._communityPolicyPreimage;\nif (!Array.isArray(outcome) || !outcome[0] || !['STATION','CORPORATE','LEAGUE','EVENT'].includes(preimage?.communityType)) return outcome;\nconst write = outcome[0];\nif (!write.payload?.$set || !write.query || !write.query.id || write.query.id !== preimage.id) throw new Error('COMMUNITY_ROSTER_PREIMAGE_REQUIRED');\nfor (const field of ['members','pendingMembers','bannedMembers']) write.query[field] = Object.prototype.hasOwnProperty.call(preimage, field) ? preimage[field] : { $exists: false };\nwrite.query.communityType = preimage.communityType;\nwrite.query.typeSettingsRevision = preimage.typeSettingsRevision;\nconst allowed = ['members','pendingMembers','bannedMembers','memberCount','membersCount','pendingCount','updatedAt'];\nif (Object.keys(write.payload.$set).some(key => !allowed.includes(key))) throw new Error('COMMUNITY_ROSTER_WRITE_SCOPE_DRIFT');\nwrite._communityRosterDeferred = outcome.slice(1);\nreturn [write, null, null, null, null, null];";

const LEGACY_ACK_HASHES = ["b1dca6825982d08793acdb3aaf12062433e110813d26178543732d7edac0fa9c", "7a7623dfb27800b2cab46de9a5e9b74717b2e042d865a2169370c9957a3dddf5"];
const ROSTER_ACK = String.raw`
const deferred = msg._communityRosterDeferred;
if (!deferred) return null;
delete msg._communityRosterDeferred;
if (msg.payload?.acknowledged !== true || msg.payload.matchedCount !== 1 || msg.payload.modifiedCount !== 1) {
  const denied = Object.assign({}, msg, { statusCode: 409, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, payload: { error: 'COMMUNITY_MEMBERS_CHANGED' } });
  return [null, null, null, denied, denied];
}
for (const message of deferred) if (message) { delete message._communityRosterDeferred; delete message._communityPolicyPreimage; delete message._eventEntry; if (message._communityJoin?.community?.communityType === 'EVENT') delete message._communityJoin; }
return deferred;
`;
