import { sha256 } from '../nodered_reviewed_flow_deploy/runtime_contract.mjs';
import { trainingFlow, trainingWarm, trainingReverse } from './training_t05.mjs';

const original = 'a005c01b889b2e236ff8d382807b23d1d9ea95d3b71c3a3c105f31acc436dce4';

// Called under the deployment lock after the inverse has been acknowledged.
// The runtime already has EXACTLY the source graph. Restore formatting only.
export function trainingOriginalBytes({ backup, disk, live }) {
  if (sha256(backup) !== original || sha256(disk) !== trainingReverse
    || JSON.stringify(JSON.parse(backup), null, 4) !== disk.toString()
    || JSON.stringify(live) !== JSON.stringify(JSON.parse(backup))) throw Error('T05_INVERSE_DRIFT');
  return backup;
}

// Keep the graph and editor session in the browser. The packet supplies only
// appended receivers or changed wires. Never send editor-serialized nodes.
export function trainingPacket({ source, warm, candidate }, action) {
  if (sha256(source) !== original || sha256(warm) !== trainingWarm
    || sha256(candidate) !== trainingFlow) throw Error('T05_PACKET_DRIFT');
  const graphs = [source, warm, candidate].map(bytes => JSON.parse(bytes));
  const pair = { load: [0, 1], activate: [1, 2], revert: [2, 1], unload: [1, 0] }[action];
  if (!Array.isArray(pair)) throw Error('T05_ACTION');
  const [before, after] = pair.map(i => graphs[i]);
  const wires = [];
  for (let i = 0; i < Math.min(before.length, after.length); i++) {
    if (JSON.stringify(before[i].wires) !== JSON.stringify(after[i].wires)) {
      wires.push({ i, id: before[i].id, wires: after[i].wires });
    }
  }
  return { action, from: sha256(JSON.stringify(before)), to: sha256(JSON.stringify(after)),
    length: after.length, append: after.slice(before.length), wires };
}

// Exactly one request per reserved step. The operator consumes its durable
// attempt BEFORE invoking commit. Any unknown result requires readback.
export async function trainingEditorStep({ packet, commit }) {
  const check = (v, code) => { if (!v) throw Error(code); };
  const editor = globalThis.RED;
  const digest = async data => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
    new TextEncoder().encode(JSON.stringify(data))))).map(v => v.toString(16).padStart(2, '0')).join('');
  check(globalThis.location.origin === 'http://127.0.0.1:18801' && !editor.settings.apiRootUrl && globalThis.location.pathname === '/' && editor.user.hasPermission('flows.write'), 'T05_EDITOR');
  const ready = () => editor.nodes.dirty() === false && editor.nodes.version() === packet.from;
  check(ready(), 'T05_EDITOR_PREIMAGE');
  const headers = { 'Node-RED-API-Version': 'v2', 'Node-RED-Deployment-Type': 'nodes' };
  const request = (options) => new Promise((resolve, reject) => {
    globalThis.jQuery.ajax({ url: 'flows', headers, dataType: 'json', timeout: 120000, ...options,
      success: (value, _, xhr) => xhr.status === 200 ? resolve(value) : reject(Error('T05_STATUS')),
      error: xhr => reject(Error('T05_HTTP_' + xhr.status)) });
  });
  const { flows, rev } = await request({ type: 'GET' });
  check(rev === packet.from && await digest(flows) === rev, 'T05_NATIVE_PREIMAGE');
  for (const { i, id, wires } of packet.wires) {
    check(flows[i].id === id, 'T05_WIRE_OWNER');
    flows[i].wires = wires;
  }
  flows.push(...packet.append);
  flows.length = packet.length;
  check(await digest(flows) === packet.to && ready(), 'T05_NATIVE_DRIFT');
  if (commit !== true) return { action: packet.action, dry: true, count: flows.length, to: packet.to };
  const ack = await request({ type: 'POST', contentType: 'application/json',
    processData: false, data: JSON.stringify({ flows, rev }) });
  check(ack.rev === packet.to, 'T05_ACK_UNKNOWN');
  return { action: packet.action, dry: false, count: flows.length, to: ack.rev };
}
