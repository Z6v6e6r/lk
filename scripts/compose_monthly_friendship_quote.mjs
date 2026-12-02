import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { monthlyFriendshipApi } from './lib/monthlyFriendshipApi.mjs';
import { monthlyFriendshipApiSource } from './lib/monthlyFriendshipApiSource.mjs';
import { monthlyApiIds as ids } from './compose_monthly_friendship_api.mjs';
import { monthlyFriendshipIds } from './compose_monthly_friendship_custody.mjs';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

const prepareId = '91dded2dc8cfebe4';
const quotaFindId = 'be55f3f05435dd13';
const sourceSha = value => createHash('sha256').update(value).digest('hex');
const sourceMatches = (node, name) => node.func === readFileSync(
  new URL('./nodered_games_nodes/fn_tournament_subscription_' + name + '.js', import.meta.url), 'utf8',
);
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

export function composeMonthlyFriendshipQuote(sourceBytes, { sourceSha256, reviewId }) {
  if (sourceSha(sourceBytes) !== sourceSha256) throw Error('MONTHLY_QUOTE_BASELINE_DRIFT');
  const flow = JSON.parse(Buffer.from(sourceBytes).toString('utf8'));
  if (!Array.isArray(flow) || flow.some(n => !n || typeof n.id !== 'string' || !n.id)
    || new Set(flow.map(n => n.id)).size !== flow.length) throw Error('MONTHLY_QUOTE_GRAPH_INVALID');

  const nodes = new Map(flow.map(n => [n.id, n]));
  const prepare = nodes.get(prepareId);
  const limit = nodes.get(monthlyFriendshipIds.purchase_limit);
  const find = nodes.get(quotaFindId);
  const tab = nodes.get(prepare?.z);
  if (tab?.type !== 'tab' || tab.disabled === true || prepare.type !== 'function'
    || prepare.d === true || limit?.type !== 'function' || limit.z !== tab.id || limit.d === true
    || !sourceMatches(prepare, 'purchase_prepare') || !sourceMatches(limit, 'purchase_limit')
    || !same(prepare.wires?.[0], [quotaFindId]) || !same(find?.wires, [[limit.id]])) {
    throw Error('MONTHLY_QUOTE_QUOTA_PREIMAGE_DRIFT');
  }
  if (find.type !== 'mongodb4' || find.z !== tab.id || find.d === true || find.mode !== 'collection'
    || find.collection !== 'lk_tournament_subscription_sales' || find.operation !== 'find'
    || find.output !== 'toArray' || find.handleDocId !== false
    || nodes.get(find.clientNode)?.type !== 'mongodb4-client') {
    throw Error('MONTHLY_QUOTE_STORAGE_PREIMAGE_DRIFT');
  }
  const route = monthlyFriendshipApi.prefix + 'quote';
  const reserved = new Set(Object.values(ids));
  if (flow.some(n => reserved.has(n.id) || reserved.has(n.z)
    || (n.type === 'http in' && String(n.url).toLowerCase().startsWith(monthlyFriendshipApi.prefix))
    || [n.wires, n.links, n.scope].some(value =>
      Array.isArray(value) && value.flat().some(id => reserved.has(id))))) {
    throw Error('MONTHLY_QUOTE_ROUTE_COLLISION');
  }

  const z = tab.id;
  const func = monthlyFriendshipApiSource({ quoteOnly: true });
  const additions = [
    { id: ids.quote, type: 'http in', z, name: 'Private monthly quote', url: route,
      method: 'post', upload: false, wires: [[ids.router]] },
    { id: ids.router, type: 'function', z, name: 'Monthly actor-bound quote', func, outputs: 5,
      libs: [{ var: 'nodeCrypto', module: 'crypto' }, { var: 'nodeUrl', module: 'url' }], initialize: '', finalize: '',
      wires: [[ids.find], [], [], [ids.response], [ids.http]] },
    { id: ids.find, type: 'mongodb4', z, name: 'Read monthly quote quota', clientNode: find.clientNode,
      mode: 'collection', collection: find.collection, operation: 'find', output: 'toArray',
      maxTimeMS: '5000', handleDocId: false, wires: [[ids.router]] },
    { id: ids.http, type: 'http request', z, name: 'Monthly quote read transport', method: 'GET',
      ret: 'obj', url: '', paytoqs: 'ignore', requestTimeout: '10000', senderr: true,
      persist: false, authType: '', insecureHTTPParser: false, wires: [[ids.router]] },
    { id: ids.response, type: 'http response', z, name: 'Private monthly quote response',
      statusCode: '', headers: {}, wires: [] },
    { id: ids.catch, type: 'catch', z, name: 'Monthly quote read uncertainty',
      uncaught: false, scope: [ids.find, ids.http], wires: [[ids.router]] },
  ];
  const candidateBytes = Buffer.from(JSON.stringify([...flow, ...additions], null, 2) + '\n');
  const contract = buildExactGraphContract({
    liveBytes: sourceBytes,
    candidateBytes,
    deploymentId: reviewId,
    allowedChanges: [],
    allowedAdditionIds: additions.map(n => n.id),
  });
  validateReviewedFlowContract({ liveBytes: sourceBytes, candidateBytes, contract });
  return { candidateBytes, contract };
}
