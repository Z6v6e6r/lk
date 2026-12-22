import fs from 'node:fs';
import { MAX_OUTBOX_RESUME_TOPOLOGY, nodeSha256, sha256 } from './nodered_max_outbox_resume.mjs';
import { SUPPORT_PHOTO_PREIMAGE_IDS } from './prepare_support_photos.mjs';

const read = file => fs.readFileSync(new URL(file, import.meta.url), 'utf8');
const check = (condition, code) => { if (!condition) throw Error(code); };

// Offline only. The caller supplies reviewed hashes of the flow and all three
// functions. Never replace senders, bot credentials, wiring, or authorization gates.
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
  check(nodes.get(historyId)?.wires?.[0]?.length === 1 &&
    nodes.get(historyId).wires[0][0] === 'support_photo_resolve' &&
    nodes.get('support_photo_resolve')?.type === 'function', 'HISTORY_ROUTE_DRIFT');
  replace(historyId, './nodered_support_nodes/fn_support_dialog_messages_response.js', 2);
  const candidate = JSON.stringify(flow, null, 2) + '\n';
  return { changedIds, candidate, sha256: sha256(candidate) };
}
