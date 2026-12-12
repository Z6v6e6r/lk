import { bindPadelDay } from './padelDaySource.mjs';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { composeLevelTrainingSignedOwner, trainingCanonicalId, trainingSignedOwnerParent } from '../compose_level_training_signed_owner.mjs';
import { managedTrainingPrepare, managedTrainingRouter } from '../lib/levelManagedTrainingSource.mjs';
import { buildExactGraphContract, sha256, validateReviewedFlowContract } from '../nodered_reviewed_flow_deploy/runtime_contract.mjs';

export const stock = 'd9fd7071169f75b7adc45336205e1dea8d01a9138eba401f888fafd515fb6631';
export const gateway = trainingCanonicalId('router');
const parents = {
  GAME: {
    forward: 'a84a3e8097260d932912b5af315aee07a9d68d60762eb81250c79cf02ad40061',
    stop: 'dbd9d0a0a16c372b815ad12c3aa50163378b6419c94d555c527ee9a57a247ca2',
  },
  TRAINING: { forward: trainingSignedOwnerParent, stop: trainingSignedOwnerParent },
};
const accepted = {
  forward: 'a1463fc266e0c5f0ef2de7c7da3432325920db11f93865ba3a2975289934d687',
  stop: '1b9ea7655167a51e4d87bf67aea87a8898cf93eae752a82e35604686ef6797e5',
};
export const workerSource = '1c8e3d5e04ab726f06985d0cc18a655659f85b8d2e45efe2e337a14c4e9e3da9';
export const serialize = rows => Buffer.from(JSON.stringify(rows, null, 4));
export function checked(bytes, digest) {
  if (!digest || sha256(bytes) !== digest) throw Error('LEVEL_INPUT_DRIFT');
  return bytes;
}
export function once(source, target, replacement) {
  if (source.split(target).length !== 2) throw Error('LEVEL_ANCHOR_DRIFT');
  return source.replace(target, () => replacement);
}

// Only the primary Moscow collection is scanned by this worker. Do not copy
// entitlement rules or change the independent pp_ tenant's booking router.
export function orbit(source) {
  const worker = readFileSync(new URL('../lib/lk1UnpaidBookingCancellation.mjs', import.meta.url));
  const parts = checked(worker, workerSource).toString().split(/^\/\/ (?:BEGIN|END) Orbit visit-return contract.*$/m);
  if (parts.length !== 3 || source.includes('lk1OrbitVisitReturnVerified')) throw Error('ORBIT_CONTRACT_DRIFT');
  const serviceDate = 'function lk1FreeServiceDate(startsAt) {';
  source = once(source, serviceDate, parts[1].replace(/^export /gm, '') + serviceDate);
  const release = '!lk1SeatReleasedOperation(owner) && !lk1ReconciledVerified(ctx, owner)';
  source = once(source, release, '!lk1OrbitVisitReturnVerified(owner) && ' + release);
  const replay = 'lk1FreeReturnedOperation(operation) || lk1SeatReleasedOperation(operation) || lk1LegacyVerified(ctx, operation)';
  source = once(source, replay, replay + ' || lk1OrbitVisitReturnVerified(operation)');
  const prior = 'previous.lk1.freeCancellationReturn?.jobKey || previous.lk1.seatRelease?.jobKey';
  source = once(source, prior, prior +
    ' || (lk1OrbitVisitReturnVerified(previous) ? "orbit-visit-return:" + previous.lk1.orbitVisitReturn.transactionId : null)');
  return once(source, `return lk1Find(ctx, 'lk1_free_cancel_booking_gate', { kind: 'LK1_FREE_CANCEL_JOB_V1',
    tenantKey: ctx.tenantKey, clientSubscriptionId: normalizeId(ctx.clientSubscriptionId),
    phase: { $in: lk1FreePending } });`, `return lk1Find(ctx, 'lk1_free_cancel_booking_gate', {
    tenantKey: ctx.tenantKey, clientSubscriptionId: normalizeId(ctx.clientSubscriptionId),
    $or: [{ kind: 'LK1_FREE_CANCEL_JOB_V1', phase: { $in: lk1FreePending } },
      { 'lk1.rule.productId': LK1_ORBIT_PRODUCT_ID, phase: 'ORBIT_VISIT_RETURN_ACTIVE' }],
  });`);
}

const gameIds = ['lk_split_create_result_handler_20261113', 'lk_whole_court_checkout_router_20261122',
  'lk_whole_court_checkout_verify_20261122', 'lk_level_whole_court_prepare_post', 'lk_level_whole_court_prepare'];
const trainingIds = ['lk_level_managed_training_post', 'lk_level_managed_training_verify', 'lk_level_cup_training_post', 'lk_level_cup_training_verify'];
const padelIds = ['adapt', 'mongo', 'prepare', 'response'].map(s => 'pd5245_mutation_' + s);

// Project only the accepted route-specific nodes. The shared router must
// originate in the selected single-route graph, never in the combined graph.
export function compose({ live, parent, combined, route, phase, padelDay = false }) {
  checked(live, stock);
  if (!Object.hasOwn(parents, route) || !Object.hasOwn(accepted, phase)
      || typeof padelDay !== 'boolean' || (padelDay && route !== 'TRAINING')) throw Error('LEVEL_PROFILE_INVALID');
  checked(parent, parents[route][phase]);
  const all = new Map(JSON.parse(checked(combined, accepted[phase])).map(n => [n.id, n]));
  const game = route === 'GAME';
  const base = game ? JSON.parse(parent) : composeLevelTrainingSignedOwner(parent, 'level-training-only').candidate;
  const nodes = new Map(base.map(n => [n.id, n]));
  const late = game && phase === 'stop' ? ['in', 'read', 'out'].map(k => 'level_game_stop_join_result_' + k + '_v1') : [];
  for (const id of late) nodes.delete(id);
  const ids = game ? gameIds : trainingIds.concat(padelDay ? padelIds : []);
  for (const id of ids) {
    if (!all.has(id)) throw Error('LEVEL_NODE_MISSING');
    nodes.set(id, all.get(id));
  }
  for (const id of late) nodes.set(id, base.find(n => n.id === id));
  if (!game) {
    // The combined STOP prepare/finalizer also block GAME. Build these from the
    // standalone owner so stopping TRAINING cannot intercept unrelated JOINs.
    const prepare = nodes.get(trainingCanonicalId('prepare'));
    prepare.func = managedTrainingPrepare(prepare.func);
    const finalize = nodes.get(trainingCanonicalId('finalize'));
    finalize.func = readFileSync(new URL('../nodered_training_registration_nodes/managed_finalize.js', import.meta.url), 'utf8')
      + '\n' + finalize.func;
    if (!padelDay) restorePadelDay(live, nodes);
    else {
      bindPadelDay(nodes, once, phase === 'stop');
      ids.push('pd5245_profile_resolve', 'pd5245_guard_prepare', 'pd5245_lock_response', 'pd5245_exercise_resolve', 'lk_level_group_local_v1_router');
    }
    const router = nodes.get(gateway);
    router.func = managedTrainingRouter(router.func, phase === 'stop');
  }
  return finish(nodes, ids);
}

function restorePadelDay(live, nodes) {
  for (const n of JSON.parse(live)) if (n.id.startsWith('pd5245_')) nodes.set(n.id, n);
  nodes.delete('pd5245_level_evaluate');
  nodes.delete('pd5245_level_evaluate_catch');
}

// The accepted two-route graph already owns the shared prepare, router and
// finalizer. Never layer one independent release over the other.
export function composeCombined({ live, combined, phase }) {
  checked(live, stock);
  if (!Object.hasOwn(accepted, phase)) throw Error('LEVEL_PROFILE_INVALID');
  const graph = JSON.parse(checked(combined, accepted[phase]));
  const nodes = new Map(graph.map(n => [n.id, n]));
  restorePadelDay(live, nodes);
  return finish(nodes, [...gameIds, ...trainingIds]);
}

function finish(nodes, ids) {
  const router = nodes.get(gateway);
  router.func = orbit(router.func);
  const graph = [...nodes.values()];
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  for (const n of graph) {
    if (n.wires?.flat().some(id => !nodes.has(id))) throw Error('LEVEL_WIRE_MISSING');
    if (n.type === 'function' && (ids.includes(n.id) || n.id === gateway))
      new AsyncFunction('msg', 'env', 'global', 'flow', 'node', ...(n.libs ?? []).map(lib => lib.var), n.func);
  }
  const bytes = serialize(graph);
  return { bytes, flow: sha256(bytes), gateway: sha256(router.func), count: graph.length };
}

// Both ends are pinned by the release inventory before a contract is emitted.
export function transition(liveBytes, candidateBytes, deploymentId, fromSha, toSha) {
  const before = JSON.parse(checked(liveBytes, fromSha));
  const after = JSON.parse(checked(candidateBytes, toSha));
  const allowedChanges = [];
  for (const [i, node] of before.entries()) {
    const next = after[i];
    if (node.id !== next?.id) throw Error('LEVEL_ORDER_DRIFT');
    const fields = [...new Set([...Object.keys(node), ...Object.keys(next)])]
      .filter(k => Object.hasOwn(node, k) !== Object.hasOwn(next, k) || !isDeepStrictEqual(node[k], next[k]));
    if (fields.length) allowedChanges.push({ id: node.id, fields });
  }
  const allowedAdditionIds = after.slice(before.length).map(n => n.id);
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId, allowedChanges, allowedAdditionIds });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  const changed = new Set(allowedChanges.map(n => n.id));
  const undo = after.slice(0, before.length).map((n, i) => changed.has(n.id) ? before[i] : n);
  if (!serialize(undo).equals(liveBytes)) throw Error('LEVEL_INVERSE_DRIFT');
  return contract;
}
