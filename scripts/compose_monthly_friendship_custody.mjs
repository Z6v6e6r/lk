import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { monthlyOwnerInitializer } from './lib/monthlyFriendshipBootstrap.mjs';
import { monthlyFriendshipSource } from './lib/monthlyFriendshipSource.mjs';
import { DIRECT_RECOVERY_NODES, prepareSubHabOnOrbit } from './patch_direct_checkout_recovery.mjs';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';
export const monthlyFriendshipIds = Object.freeze({
  status_response: 'c165e43eba668c25', purchase_limit: 'f8679e53edadc39b', confirm_resolve: 'ca022fd14027a5b0',
  purchase_router: '566ae4b886c37ae5', atomic: 'piter_atomic_router_20260903', poll_admit: 'subscription_poll_admit_20260914',
  find: 'piter_ledger_find_20260903', update: 'piter_ledger_update_20260903', projection: 'piter_sale_update_20260903',
  http: 'fdc3f25f39199546', response: '10fe94a32b8adc35',
});
const hash = s => crypto.createHash('sha256').update(s).digest('hex');
// Exact source preimages from LK owner integration 046f29b6; refresh only after review.
export const monthlyFriendshipPrerequisites = Object.freeze({
  status_response: '82f691e6d2ca2d2af77ad7a372f67a2b1e5789a0143f4d34407c655cabffc9f7',
  purchase_limit: '0c3256af3a27ab76d0e5743b7c8dd9fc329793bf7cd0e9f5e792331521fe332e',
  confirm_resolve: '56acebba4d0b9dd5fc98467172ab96155316b7466170f44830648d6215873626',
  purchase_router: '917dd30375dab1602a311d61be3d6d024d4925d8ab21e642cce166f9a6983e91',
  atomic: '399e95cd6864c0d865a977be18773bef24b140d74c12b661682e01181769bb39',
  poll_admit: '933252ba6e34bf7433a8c72a5efb1b9fa93a3f7ab0ed1953f77f95d3bf16e9e1',
});
// Installed Orbit archive and annual atomic-router revision. The original
// monthly-only contract stays pinned to its own five-port source graph.
const installedOrbitPrerequisites = Object.freeze({
  ...monthlyFriendshipPrerequisites,
  confirm_resolve: 'd94ae18fed3e5bc3d71f411b6579d0ed4f72df611a75c28356ce2756b466546e',
  purchase_router: '0c0a3fb91b2ce0af7a88e9be86afb0b3376f2234518304305255e6809005c9d2',
  atomic: 'c9ba744276f719dd08c0d485aa00ab53ed3aeadd082e122fa9e397ceea379430',
});

// Pure exact-preimage composition. Does not import flows, create indexes, enable a
// binding, access Mongo or invoke any provider. Activation is a separate operation.
export function composeMonthlyFriendshipCustody(liveBytes, deploymentId) {
  return compose(liveBytes, deploymentId, false);
}

export function composeSubHabOnInstalledOrbit(liveBytes, deploymentId) {
  return compose(liveBytes, deploymentId, true);
}

function compose(liveBytes, deploymentId, installStorefrontClosure) {
  const flow = JSON.parse(Buffer.from(liveBytes).toString('utf8')), ids = monthlyFriendshipIds;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  if (!Array.isArray(flow) || flow.some(n => !n || typeof n.id !== 'string' || !n.id)
    || new Set(flow.map(n => n.id)).size !== flow.length) throw Error('MONTHLY_GRAPH_INVALID');
  const get = (id, type) => { const n = flow.find(n => n.id === id); if (n?.type !== type) throw Error('MONTHLY_GRAPH_PREREQUISITE:' + id); return n; };
  const atomic = get(ids.atomic, 'function'), z = atomic.z;
  const exact = (node, expected) => { if (node.z !== z || !Object.entries(expected).every(([k,v]) => same(node[k],v))) throw Error('MONTHLY_TOPOLOGY_DRIFT:' + node.id); };
  const http = get(ids.http, 'http request');
  exact(http, { method: 'use', ret: 'obj', url: '', senderr: true, authType: '', insecureHTTPParser: false, wires: [[ids.purchase_router]] });
  const find = get(ids.find, 'mongodb4');
  for (const [key, operation] of [['find','find'],['update','updateOne'],['projection','updateOne']]) {
    exact(get(ids[key], 'mongodb4'), { clientNode: find.clientNode, collection: 'lk_tournament_subscription_sales', operation,
      output: 'toArray', handleDocId: false, wires: [[ids.atomic]] });
  }
  if (!find.clientNode) throw Error('MONTHLY_STORAGE_BINDING_MISSING');
  exact(atomic, { outputs: 5, wires: [[ids.find],[ids.update],[ids.projection],[ids.response],[ids.http]] });
  const router = get(ids.purchase_router, 'function');
  if (router.outputs !== (installStorefrontClosure ? 6 : 5) || !same(router.wires?.[0], [ids.http])
    || !same(router.wires?.[4], [ids.atomic])) throw Error('MONTHLY_ROUTER_TOPOLOGY_DRIFT');
  const confirm = get(ids.confirm_resolve, 'function');
  if (confirm.outputs !== 5 || !same(confirm.wires?.[0], [ids.http]) || !same(confirm.wires?.[3], [ids.atomic]) || !same(confirm.wires?.[4], ['subscription_poll_admit_20260914'])) throw Error('MONTHLY_CONFIRM_TOPOLOGY_DRIFT');
  get(ids.response, 'http response');
  const pollCas = 'subscription_poll_cas_20260914', pollAck = 'subscription_poll_ack_20260914';
  exact(get(ids.poll_admit, 'function'), { outputs: 3, wires: [[pollCas],[ids.confirm_resolve],[ids.response]] });
  exact(get(pollCas, 'mongodb4'), {
    clientNode: find.clientNode, mode: 'collection', collection: find.collection,
    operation: 'findOneAndUpdate', wires: [[pollAck]],
  });
  const ack = get(pollAck, 'function');
  exact(ack, { outputs: 2, wires: [[ids.confirm_resolve],[ids.response]] });
  if (hash(ack.func) !== '8c3ad663e8851db695b3539528fcf2c5e6c84dda4e8a588180679afa8fbbde9a') {
    throw Error('MONTHLY_POLL_ACK_SOURCE_DRIFT');
  }
  exact(get('subscription_poll_catch_20260914', 'catch'), { scope: [pollCas], uncaught: false, wires: [[pollAck]] });
  const prerequisites = installStorefrontClosure ? installedOrbitPrerequisites : monthlyFriendshipPrerequisites;
  for (const [name, expected] of Object.entries(prerequisites)) {
    const node = get(ids[name], 'function');
    if (node.z !== z || node.d || node.disabled || typeof node.func !== 'string'
      || hash(node.func) !== expected) throw Error('MONTHLY_SOURCE_PREIMAGE_DRIFT:' + name);
  }
  const candidate = installStorefrontClosure ? prepareSubHabOnOrbit(flow) : flow;
  const byId = new Map(candidate.map(node => [node.id, node]));
  const allowedChanges = Object.keys(prerequisites).map(name => {
    const node = byId.get(ids[name]);
    node.func = monthlyFriendshipSource(name, installStorefrontClosure ? node.func : undefined);
    new Function('msg', 'env', 'global', 'node', 'flow', node.func);
    if (name === 'atomic' && installStorefrontClosure) {
      if (hash(node.initialize || '') !== '2d71afffc624a3d314d4daa834b7a7ee65a55f728b0330b0ccc65280ad2db9a5'
        || flow.some(n => n.id !== node.id && [n.func, n.initialize].some(s => s?.includes('monthly_friendship_custody_binding'))))
        throw Error('MONTHLY_OWNER_PREIMAGE_DRIFT');
      node.initialize += monthlyOwnerInitializer();
      new Function('env', 'global', node.initialize);
      return { id: node.id, fields: ['func', 'initialize'] };
    }
    return { id: node.id, fields: name === 'purchase_router' && installStorefrontClosure
      ? ['func', 'outputs', 'wires'] : ['func'] };
  });
  if (installStorefrontClosure) {
    allowedChanges.push(
      { id: DIRECT_RECOVERY_NODES.prepare.id, fields: ['func'] },
      { id: 'lk_orbit_checkout_archive_ack', fields: ['func'] },
    );
  }
  const allowedAdditionIds = installStorefrontClosure
    ? ['lk_storefront_owned_closure_write', 'lk_storefront_owned_closure_ack', 'lk_storefront_owned_closure_error'] : [];
  const candidateBytes = Buffer.from(JSON.stringify(candidate, null, 2) + '\n');
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId, allowedChanges, allowedAdditionIds });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidate, candidateBytes, contract };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [mode, workspaceArg, output, deploymentId, ...extra] = process.argv.slice(2);
  if (mode !== '--on-installed-orbit' || !workspaceArg || !output || !deploymentId || extra.length) {
    throw Error('Usage: --on-installed-orbit <verified live workspace> <new output directory> <reviewed deployment id>');
  }
  const { verifyWorkspace } = await import('./verify_nodered_source_origin.mjs');
  const { workspace } = verifyWorkspace(workspaceArg);
  const liveBytes = fs.readFileSync(path.join(workspace, 'input/source.flow.json'));
  const { candidateBytes, contract } = composeSubHabOnInstalledOrbit(liveBytes, deploymentId);
  fs.mkdirSync(output, { mode: 0o700 });
  fs.writeFileSync(path.join(output, 'flows.json'), candidateBytes, { mode: 0o600, flag: 'wx' });
  fs.writeFileSync(path.join(output, 'flow-contract.json'), JSON.stringify(contract, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
}
