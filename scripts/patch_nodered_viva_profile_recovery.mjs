import { readFileSync } from 'node:fs';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

export const route = '/lk/integrations/v1/viva-profile-recovery-checks';
export const ids = Object.freeze(Object.fromEntries(
  ['tab','in','verify','read','error','result','out'].map(k => [k, 'lk1_viva_profile_recovery_' + k + '_v1']),
));
const source = name => readFileSync(new URL('./nodered_viva_profile_recovery_nodes/' + name + '.js', import.meta.url), 'utf8');

// Express also accepts non-strict, parameterized and wildcard routes. An opaque pattern blocks installation.
function overlaps(url) {
  if (typeof url !== 'string' || /[()+]|[^/]:|\?/.test(url.replace(/\/:[A-Za-z0-9_]+\??/g, '/param'))) return true;
  const pattern = ('/' + url.replace(/^\/+/, '')).replace(/\/+$/, '')
    .replace(/[.+?^$|{}()[\]\\]/g, '\\$&').replace(/\/:[^/]+\\\?/g, '(?:/[^/]+)?')
    .replace(/\/:[^/]+/g, '/[^/]+').replace(/\*/g, '.*');
  return new RegExp('^' + pattern + '/?$', 'i').test(route);
}

// Pure additive patch over the reviewed live preimage. Never imports or modifies existing nodes.
export function composeProfileRecovery(liveBytes, deploymentId) {
  const flow = JSON.parse(Buffer.from(liveBytes).toString('utf8'));
  const reserved = new Set(Object.values(ids));
  if (!Array.isArray(flow) || flow.some(n => !n || reserved.has(n.id) || reserved.has(n.z)
    || [n.wires, n.links, n.scope].some(edges => Array.isArray(edges) && edges.flat().some(id => reserved.has(id)))
    || (n.type === 'http in' && overlaps(n.url)))) throw Error('RECOVERY_GRAPH_COLLISION');
  const anchor = flow.find(n => n.id === '77859abc9f190e6b');
  if (anchor?.type !== 'mongodb4' || anchor.d || anchor.collection !== 'lk_games' || anchor.mode !== 'collection'
    || anchor.operation !== 'find' || anchor.clientNode !== '4e820638cc39c730'
    || !flow.some(n => n.id === anchor.clientNode && !n.d && n.type === 'mongodb4-client' && n.dbName === 'games'))
    throw Error('RECOVERY_SOURCE_MISSING');
  function fn(id, name, func, wires, libs = []) {
    new Function('msg', 'env', 'context', 'nodeCrypto', func);
    return { id, type: 'function', z: ids.tab, name, func, outputs: wires.length, wires, libs,
      initialize: '', finalize: '' };
  }
  const additions = [
    { id: ids.tab, type: 'tab', label: 'Viva profile recovery check (read only)', disabled: false },
    { id: ids.in, type: 'http in', z: ids.tab, name: 'Signed profile check', url: route,
      method: 'post', upload: false, wires: [[ids.verify]] },
    fn(ids.verify, 'Verify profile check', source('pipeline') + '\n' + source('verify'),
      [[ids.read], [ids.out]], [{ var: 'nodeCrypto', module: 'crypto' }]),
    { id: ids.read, type: 'mongodb4', z: ids.tab, name: 'Check roster locally', clientNode: anchor.clientNode,
      mode: 'collection', collection: 'lk_games', operation: 'aggregate', output: 'toArray',
      handleDocId: false, wires: [[ids.result]] },
    { id: ids.error, type: 'catch', z: ids.tab, name: 'Read failed', scope: [ids.read, ids.verify],
      uncaught: false, wires: [[ids.result]] },
    fn(ids.result, 'Return verdict only', source('response'), [[ids.out]]),
    { id: ids.out, type: 'http response', z: ids.tab, name: 'Profile check', headers: {}, statusCode: '', wires: [] },
  ];
  const candidate = [...flow, ...additions];
  const candidateBytes = Buffer.from(JSON.stringify(candidate, null, 2) + '\n');
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId,
    allowedChanges: [], allowedAdditionIds: Object.values(ids) });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidate, candidateBytes, contract };
}
