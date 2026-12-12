import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import vm from 'node:vm';
import { addCommunityPolicyAuth, COMMUNITY_AUTH_SUBFLOW } from './communityPolicyAuth.mjs';
import { addTypedCommunityResponseRedaction } from './communityResponseRedaction.mjs';
import { protectStationCreate } from './stationMembershipCreateGuard.mjs';
import { patchStationMessageHistory } from './stationMessageHistorySource.mjs';
import { composeStationMessageOwner } from './stationMessageOwnerSource.mjs';

const tab = 'f7982bef49db88f7';
const mongoClientId = '4e820638cc39c730';
const createIds = {
  createWrite: 'lk147-station-create-write-v1',
  createAck: 'lk147-station-create-ack-v1',
  createCatch: 'lk147-station-create-catch-v1',
};
const autojoin = {
  prepare: '9756d9125563753f',
  find: 'ce224a53446e9a79',
  snapshot: 'cup_level_snapshot_66930ded7a2eb836',
  apply: '66930ded7a2eb836',
  args: 'db55cbd9b66b9009',
  store: 'c031d81cb06bdc18',
  event: '2b6a41011ad0f494',
};
const snapshotHash = '4b5e763c6bb0a2047139ea4fd00e3ab715ba6929caa8de6f10d79f8ac286d4ad';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const wiresOf = node => (node.wires ?? []).flat();
const references = (node, id) => wiresOf(node).includes(id) || node.links?.includes(id) || node.scope?.includes(id);

function requireMatch(condition, error) {
  if (!condition) throw new Error(error);
}

function requireFunction(node, digest, error) {
  requireMatch(node?.type === 'function' && typeof node.func === 'string' && sha256(node.func) === digest, error);
}

// The live Prepare already defers membership to the persisted-event worker. Close
// the obsolete branch only after proving that no alternate sender reaches it.
function closeDormantAutojoin(flow, index, active) {
  const { prepare, find, snapshot, apply, args, store, event } = autojoin;
  requireFunction(index.get(prepare), '0769b50b86c6b852c5d7764f56e7913473b4beaf161c722818b2d673b9381783', 'LK147_AUTOJOIN_PREPARE_DRIFT');
  requireFunction(index.get(snapshot), snapshotHash, 'LK147_AUTOJOIN_SNAPSHOT_DRIFT');
  requireFunction(index.get(apply), '8e388673667f966fb0bc9727cb85a371e0a40ab47a267e3254ec7d5172686fcf', 'LK147_AUTOJOIN_APPLY_DRIFT');
  requireFunction(index.get(args), 'e0e1e7bd925ccdfda7cf02b8582885822a889a4e82adeda7d7aa4cda68ead6f0', 'LK147_AUTOJOIN_ARGS_DRIFT');
  requireMatch(isDeepStrictEqual(index.get(prepare).wires?.[0], [find]), 'LK147_AUTOJOIN_DEFERRAL_DRIFT');
  const requiredEdges = [[prepare, find], [find, snapshot], [snapshot, apply], [apply, args], [args, store], [apply, event]];
  for (const [from, to] of requiredEdges) {
    requireMatch(index.has(from) && index.has(to) && wiresOf(index.get(from)).includes(to) &&
      flow.filter(node => references(node, to)).every(node => node.id === from),
    'LK147_AUTOJOIN_ALTERNATE_INGRESS');
  }
  const owned = new Set(['lk_communities', 'lk_community_chat_messages', 'lk_community_events']);
  const reads = new Set(['find', 'findOne', 'aggregate', 'countDocuments']);
  const outside = flow.filter(node => active(node) && node.z !== tab && owned.has(node.collection) && !reads.has(node.operation));
  requireMatch(isDeepStrictEqual(outside.map(node => node.id).sort(), [store, event].sort()), 'LK147_EXTERNAL_COMMUNITY_WRITER');
  for (const [id, collection, operation] of [[store, 'lk_communities', 'updateOne'], [event, 'lk_community_events', 'insertOne']]) {
    const node = index.get(id);
    requireMatch(node?.type === 'mongodb4' && node.clientNode === mongoClientId && node.collection === collection &&
      node.operation === operation && wiresOf(node).length === 0, 'LK147_AUTOJOIN_STORE_DRIFT');
  }
  return { ...index.get(apply), d: true };
}

function composeRoot(flow, index, active) {
  const keep = new Set(flow.filter(node => node.id === tab || node.z === tab ||
    node.id === mongoClientId || node.id === COMMUNITY_AUTH_SUBFLOW || node.z === COMMUNITY_AUTH_SUBFLOW).map(node => node.id));
  const bridgedIngress = new Map();
  for (const ingress of flow.filter(node => node.z === tab && node.type === 'http in' && active(node))) {
    const wrapper = index.get(ingress.wires?.[0]?.[0]);
    if (wrapper?.name !== 'Refresh CUP community member levels') continue;
    requireFunction(wrapper, snapshotHash, 'LK147_CUP_SNAPSHOT_DRIFT');
    const [pass, fallback] = wrapper.wires;
    requireMatch(wrapper.z === tab && ingress.wires.length === 1 && ingress.wires[0].length === 1 &&
      wrapper.wires.length === 2 && pass?.length === 1 && fallback?.length === 1 &&
      active(wrapper) && index.get(pass[0])?.type === 'subflow:' + COMMUNITY_AUTH_SUBFLOW &&
      index.get(fallback[0])?.type === 'http response' &&
      flow.filter(node => references(node, wrapper.id)).every(node => node.id === ingress.id),
    'LK147_CUP_SNAPSHOT_WIRES_DRIFT');
    bridgedIngress.set(ingress.id, pass);
    keep.add(fallback[0]);
  }
  requireMatch(bridgedIngress.size === 6, 'LK147_CUP_SNAPSHOT_COUNT');
  const project = structuredClone(flow.filter(node => keep.has(node.id)));
  const root = new Map(project.map(node => [node.id, node]));
  // Compile against a view of the exact auth subflow. Restore the CUP bridges
  // before returning a candidate so neither live handler nor fallback changes.
  for (const [id, pass] of bridgedIngress) root.get(id).wires = [pass];
  requireMatch(isDeepStrictEqual(addCommunityPolicyAuth(project), project), 'LK147_COMMUNITY_AUTH_DRIFT');
  addTypedCommunityResponseRedaction(project, { validateExistingOnly: true });

  const create = root.get('8e13bf2d7b21653e');
  const adapter = root.get('289e6818abab6cc1');
  const store = root.get('72068a1c73f1836a');
  requireFunction(adapter, 'b0d21fdbd8b5e1d4c6004f1e4bce6ba2fc74a9bbf62a49937775ed301604ce06', 'LK147_CREATE_ARGS_DRIFT');
  requireMatch(isDeepStrictEqual(create?.wires?.[0], [adapter.id]) &&
    isDeepStrictEqual(adapter.wires, [[store?.id]]) &&
    flow.filter(node => references(node, adapter.id)).every(node => node.id === create.id) &&
    flow.filter(node => references(node, store.id)).every(node => node.id === adapter.id) &&
    Object.values(createIds).every(id => !index.has(id)), 'LK147_CREATE_WIRES_DRIFT');
  const originalAdapterWires = adapter.wires;
  create.wires[0] = [store.id];
  adapter.wires = [[]];
  protectStationCreate(project, createIds, mongoClientId);
  adapter.wires = originalAdapterWires;

  const render = project.find(node => node.name === 'Build community chat response');
  requireFunction(render, '970f29d2d7dc87c560ecaead2c0e91974531e6109e11eb6eee42928b95e3fe00', 'LK147_LEGACY_CHAT_RENDER_DRIFT');
  const oldFilter = '.filter((item) => item && item.archived !== true)';
  const newFilter = ".filter((item) => item && item.archived !== true && (item.stationMessageOwner !== 1 || item.state === 'COMMITTED'))";
  const last = render.func.lastIndexOf(oldFilter);
  requireMatch(last >= 0, 'LK147_LEGACY_CHAT_FILTER_DRIFT');
  render.func = render.func.slice(0,last) + newFilter + render.func.slice(last + oldFilter.length);

  const bytes = JSON.stringify(project);
  const history = patchStationMessageHistory(bytes, { expectedFlowSha256: sha256(bytes), mongoClientId });
  const composed = composeStationMessageOwner(history, { mongoClientId, stationPhotos: true, routeFlow: flow.filter(active) });
  for (const node of composed) {
    if (bridgedIngress.has(node.id)) node.wires = structuredClone(index.get(node.id).wires);
  }
  return composed;
}

// Pure compiler for the observed 147 lineage. It has no runtime or deploy I/O.
export function buildLk147StationChatPhotos(bytes, { expectedFlowSha256 }) {
  requireMatch(/^[a-f0-9]{64}$/.test(expectedFlowSha256) && sha256(bytes) === expectedFlowSha256, 'LK147_PREIMAGE_DRIFT');
  const flow = JSON.parse(bytes);
  requireMatch(Array.isArray(flow) && flow.every(node => node && typeof node.id === 'string'), 'LK147_GRAPH_INVALID');
  const index = new Map(flow.map(node => [node.id, node]));
  requireMatch(index.size === flow.length && index.get(tab)?.type === 'tab' &&
    index.get(mongoClientId)?.type === 'mongodb4-client', 'LK147_GRAPH_INVALID');
  const active = node => node.d !== true && index.get(node.z)?.disabled !== true;
  requireMatch(index.get(tab).disabled !== true, 'LK147_COMMUNITY_TAB_DISABLED');
  const dormant = closeDormantAutojoin(flow, index, active);
  const composed = composeRoot(flow, index, active);
  const changed = [];
  const added = [];
  for (const node of composed) {
    const previous = index.get(node.id);
    if (previous && isDeepStrictEqual(previous, node)) continue;
    requireMatch(node.z === tab, 'LK147_ROOT_SCOPE_DRIFT');
    if (previous) changed.push(node);
    else added.push(node);
  }
  const allowedChanges = new Set(['Build community create docs', 'Prepare chat messages request',
    'Build community chat query', 'Build community chat response', 'Prepare community chat message', 'Build community chat docs']);
  requireMatch(changed.length === allowedChanges.size && changed.every(node => allowedChanges.delete(node.name)), 'LK147_DELTA_DRIFT');
  requireMatch(added.length === 51 && new Set(added.map(node => node.id)).size === added.length, 'LK147_NEW_NODES_DRIFT');
  for (const node of [...changed, ...added]) {
    requireMatch(!flow.some(consumer => consumer.z !== tab && references(consumer,node.id)),
      'LK147_EXTERNAL_REFERENCE');
    if (node.type === 'function') new vm.Script('(function(msg,env,global,node){\n' + node.func + '\n})');
  }
  const changedById = new Map([...changed, dormant].map(node => [node.id, node]));
  const candidate = [...flow.map(node => changedById.get(node.id) ?? node), ...added];
  const ids = new Set(candidate.map(node=>node.id));
  for (const node of [...changed, ...added]) {
    requireMatch(wiresOf(node).every(id => ids.has(id)) && (node.scope ?? []).every(id => ids.has(id)), 'LK147_NEW_WIRE_DRIFT');
  }
  return { flow: candidate, changedIds: [...changedById.keys()], addedIds: added.map(node => node.id) };
}
