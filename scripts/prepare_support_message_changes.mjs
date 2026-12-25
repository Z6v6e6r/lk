import fs from 'node:fs';
import { MAX_OUTBOX_RESUME_TOPOLOGY, nodeSha256, sha256 } from './nodered_max_outbox_resume.mjs';
import { SUPPORT_PHOTO_PREIMAGE_IDS } from './prepare_support_photos.mjs';

const read = file => fs.readFileSync(new URL(file, import.meta.url), 'utf8');
const check = (condition, code) => { if (!condition) throw Error(code); };

// Offline only. The caller supplies reviewed hashes of the flow and all three
// functions plus any installed photo-history guards. Never replace senders, bot credentials, wiring, or authorization gates.
export function prepareSupportMessageChanges(bytes, pins) {
  check(sha256(bytes) === pins?.flowSha256, 'FLOW_PREIMAGE_DRIFT');
  const flow = JSON.parse(String(bytes));
  const nodes = new Map(flow.map(node => [node.id, node]));
  check(nodes.size === flow.length, 'DUPLICATE_NODE');
  const changedIds = [];
  function replace(id, file, outputs) {
    const node = nodes.get(id);
    check(node?.type === 'function' && node.d !== true && node.outputs === outputs &&
      nodeSha256(node) === pins.nodes?.[id], 'FUNCTION_PREIMAGE_DRIFT');
    node.func = read(file);
    changedIds.push(id);
  }
  for (const route of MAX_OUTBOX_RESUME_TOPOLOGY) {
    const sender = nodes.get(route.newSender);
    check(sender?.type === 'max-legacy-outbox-send' && sender.d !== true && sender.bot === route.bot &&
      sender.z === route.tab && nodes.get(route.ack)?.z === route.tab &&
      sender.wires?.[0]?.includes(route.ack), 'MAX_ACK_ROUTE_DRIFT');
    replace(route.ack, './nodered_max_nodes/fn_max_outbox_ack_prepare.js', 1);
  }
  const historyId = SUPPORT_PHOTO_PREIMAGE_IDS[1];
  const history = nodes.get(historyId);
  const resolver = nodes.get('support_photo_resolve');
  const prefix = 'lk-admin-support-photo-v1-history-';
  const [gate, auth, filter] = ['gate', 'auth', 'filter'].map(suffix => prefix + suffix);
  const guarded = nodes.has('lk-admin-support-photo-profile-v1') || flow.some(node => node.id?.startsWith(prefix));
  const same = (value, expected) => JSON.stringify(value) === JSON.stringify(expected);
  check(resolver?.type === 'function' && resolver.d !== true && resolver.z === history?.z &&
    same(history?.wires?.[0], [guarded ? gate : resolver.id]), 'HISTORY_ROUTE_DRIFT');
  if (guarded) {
    // Preserve both paths through the private-photo filter. Never shortcut
    // authentication or replace an unreviewed gate, subflow or filter.
    const debug = nodes.get('ca7984daa2fe8824');
    check(same(history.wires, [[gate], ['support_photo_debug']]) &&
      debug?.type === 'debug' && debug.active === false && debug.z === history.z &&
      nodes.get('lk-admin-support-photo-profile-v1')?.type === 'subflow', 'HISTORY_ROUTE_DRIFT');
    for (const [id, type, wires] of [
      ['support_photo_debug', 'function', [[debug.id]]],
      [gate, 'function', [[auth], [filter]]],
      [auth, 'subflow:lk-admin-support-photo-profile-v1', [[filter]]],
      [filter, 'function', [[resolver.id]]],
    ]) {
      const node = nodes.get(id);
      check(node?.type === type && node.d !== true && node.z === history.z &&
        (type !== 'function' || node.outputs === wires.length) && same(node.wires, wires),
        'HISTORY_ROUTE_DRIFT');
      check(nodeSha256(node) === pins.nodes?.[id], 'HISTORY_PREIMAGE_DRIFT');
    }
  }
  replace(historyId, './nodered_support_nodes/fn_support_dialog_messages_response.js', 2);
  const candidate = JSON.stringify(flow, null, 2) + '\n';
  return { changedIds, candidate, sha256: sha256(candidate) };
}
