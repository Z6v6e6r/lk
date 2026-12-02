import { readFileSync } from 'node:fs';
import { levelGameAnchorSecuritySource } from './levelGameBookingSources.mjs';
import { PAYMENT_NODE_IDS } from '../patch_live_game_payment_confirmation.mjs';
import { TRIAL_BOOKING_ID } from '../prepare_trial_group_eligibility_candidate.mjs';

const prefix = 'lk_level_create_anchor_v1_';
const ids = Object.fromEntries(['prepare', 'find', 'attach', 'catch'].map(key => [key, prefix + key]));
const gameWriteArgs = readFileSync(new URL('../nodered_games_nodes/fn_game_upsert_args.js', import.meta.url), 'utf8');
const confirmAckSource = readFileSync(new URL('../nodered_games_nodes/fn_game_confirm_write_ack.js', import.meta.url), 'utf8');
const revisionAckSource = readFileSync(new URL('../nodered_legacy_command_prerequisite_nodes/fn_create_revision_ack.js', import.meta.url), 'utf8');
const prepare = `
const binding = msg._levelCreatePublish;
delete msg._levelCreatePublish;
if (!binding || ![binding.tenantKey, binding.actorClientId, binding.paymentRef, binding.exerciseId,
  binding.bookingId, binding.transactionId, binding.stationId, binding.roomId].every(value =>
  typeof value === 'string' && /^[A-Za-z0-9._:-]{1,200}$/.test(value))) return [null, msg];
msg._levelAnchorWrite = { binding, payload: msg.payload };
msg.payload = [{ tenantKey: binding.tenantKey, actorClientId: binding.actorClientId,
  state: 'CONFIRMED', exerciseId: binding.exerciseId, bookingId: binding.bookingId,
  'lk1.transactionId': binding.transactionId, 'levelCreateAdmission.paymentRef': binding.paymentRef }, { limit: 2 }];
return [msg, null];`;
const attach = levelGameAnchorSecuritySource() + `
const write = msg._levelAnchorWrite;
if (!write) return null;
const anchor = !msg.error && Array.isArray(msg.payload) && msg.payload.length === 1
  ? levelGamePublicationAnchor(write.binding, msg.payload[0]) : null;
msg.payload = write.payload;
delete msg._levelAnchorWrite;
delete msg.error;
if (anchor) {
  const origin = 'LK1_HUB_VERIFIED_PAYMENT_V1';
  const { tenantKey, actorClientId, paymentRef, exerciseId, bookingId, transactionId,
    stationId, roomId, startsAt, endsAt, levelRestriction } = write.binding;
  const bindingHash = anchorBindingCrypto.createHash('sha256').update(JSON.stringify([
    tenantKey, actorClientId, paymentRef, exerciseId, bookingId, transactionId,
    stationId, roomId, startsAt, endsAt, levelRestriction?.minLevel ?? null, levelRestriction?.maxLevel ?? null,
  ])).digest('hex');
  const projection = { 'settings.levelAnchor': anchor, 'settings.levelAnchorOrigin': origin,
    'settings.levelAnchorBinding': bindingHash };
  if (write.binding.storedPaidStatus) {
    // Repair a prior verified confirmation without rewriting payment data.
    msg.query.status = write.binding.storedPaidStatus;
    msg.query['settings.levelAnchor'] = { $exists: false };
    msg.payload = { $set: projection, $inc: { revision: 1 } };
  } else {
    Object.assign(msg.payload.$set, projection);
  }
  msg._recordForResponse.settings.levelAnchor = anchor;
  msg._recordForResponse.settings.levelAnchorOrigin = origin;
  msg._recordForResponse.settings.levelAnchorBinding = bindingHash;
}
return msg;`;

function preservesConfirmAck(flow, gameWrite) {
  const ackEdge = gameWrite?.wires?.[0];
  if (gameWrite?.wires?.length !== 1 || ackEdge?.length !== 1) return false;
  const confirm = flow.find(node => node.id === PAYMENT_NODE_IDS.confirmWriteAck);
  if (confirm?.type !== 'function' || confirm.func !== confirmAckSource) return false;
  if (ackEdge[0] === confirm.id) return true;
  const revision = flow.find(node => node.id === ackEdge[0]);
  return revision?.type === 'function' && revision.func === revisionAckSource
    && revision.outputs === 4 && revision.wires?.length === 4
    && JSON.stringify(revision.wires[3]) === JSON.stringify([confirm.id]);
}

export function composeLevelGameAnchorPublication(flow, createId, { operationInsertId, gameWriteArgsId }) {
  const create = flow.find(node => node.id === createId);
  const hub = flow.find(node => node.id === TRIAL_BOOKING_ID);
  const operationInsert = flow.find(node => node.id === operationInsertId);
  const args = flow.find(node => node.id === gameWriteArgsId);
  const gameWrite = flow.find(node => node.id === args?.wires?.[0]?.[0]);
  if (flow.some(node => node.id.startsWith(prefix))
    || !hub?.func.includes('LK1_CREATE_LEVEL_ADMISSION_NOT_OWNED')
    || JSON.stringify(hub.wires?.[2]) !== JSON.stringify([operationInsertId])
    || JSON.stringify(create?.wires?.[0]) !== JSON.stringify([gameWriteArgsId])
    || !operationInsert || operationInsert.type !== 'mongodb4' || operationInsert.mode !== 'collection'
    || operationInsert.collection !== 'lk_subscription_daily_booking_ops' || operationInsert.operation !== 'insertOne'
    || args?.type !== 'function' || args.func !== gameWriteArgs
    || JSON.stringify(args.wires) !== JSON.stringify([[gameWrite?.id]])
    || gameWrite?.type !== 'mongodb4' || gameWrite.operation !== 'updateOne' || gameWrite.collection !== 'lk_games'
    || !preservesConfirmAck(flow, gameWrite)
    || !flow.some(node => node.id === operationInsert.clientNode && node.type === 'mongodb4-client')) {
    throw new Error('LEVEL game anchor publication graph drift');
  }
  const tab = create.z;
  const nodes = [
    { id: ids.prepare, z: tab, type: 'function', name: 'Resolve saved CREATE anchor', func: prepare,
      outputs: 2, wires: [[ids.find], [gameWriteArgsId]] },
    { id: ids.find, z: tab, type: 'mongodb4', name: 'Find confirmed CREATE receipt',
      clientNode: operationInsert.clientNode, mode: 'collection', collection: operationInsert.collection,
      operation: 'find', output: 'toArray', maxTimeMS: '2000', handleDocId: false, wires: [[ids.attach]] },
    { id: ids.attach, z: tab, type: 'function', name: 'Attach immutable CREATE anchor', func: attach,
      libs: [{ var: 'anchorBindingCrypto', module: 'crypto' }],
      outputs: 1, wires: [[gameWriteArgsId]] },
    { id: ids.catch, z: tab, type: 'catch', name: 'Preserve confirmed payment on anchor lookup error',
      scope: [ids.find], uncaught: false, wires: [[ids.attach]] },
  ];
  new Function('msg', prepare);
  new Function('msg', 'anchorBindingCrypto', attach);
  return flow.map(node => node === create ? { ...node, wires: [[ids.prepare], ...node.wires.slice(1)] } : node).concat(nodes);
}
