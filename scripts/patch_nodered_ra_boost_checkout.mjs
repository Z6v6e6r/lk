import fs from 'node:fs';
import {
  buildExactGraphContract,
  validateReviewedFlowContract,
} from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), 'utf8');
const prefix = '/lk/subscriptions/ra-boost';
const collection = 'lk_ra_boost_checkout_ops';
const storeAnchorId = 'lk_subscription_booking_find_20260804';
const ids = Object.fromEntries(
  [
    'tab',
    'purchase',
    'status',
    'purchaseOptions',
    'statusOptions',
    'prepare',
    'options',
    'router',
    'http',
    'find',
    'update',
    'insert',
    'catch',
    'response',
    'optionsResponse',
  ].map((key) => [key, 'lk_ra_boost_checkout_' + key + '_20261129']),
);
const routes = [prefix + '/purchase', prefix + '/status'];
const libs = [
  { var: 'nodeCrypto', module: 'crypto' },
  { var: 'nodeUrl', module: 'url' },
];

export function raBoostCheckoutSource(name) {
  if (!['prepare', 'router', 'options'].includes(name))
    throw new Error('RA_BOOST_CHECKOUT_NODE_UNKNOWN');
  const shared = read('./nodered_ra_boost_checkout_nodes/contract.js');
  if (name === 'options') {
    return shared + '\n' + read('./nodered_ra_boost_checkout_nodes/options.js');
  }
  return shared + '\n' + read('./nodered_subscription_price_preview_nodes/raBoost.js')
    + '\n' + read('./nodered_ra_boost_checkout_nodes/' + name + '.js');
}

export function composeRaBoostCheckout(liveBytes, deploymentId) {
  const source = JSON.parse(Buffer.from(liveBytes).toString('utf8'));
  const reserved = new Set(Object.values(ids));
  if (
    !Array.isArray(source) ||
    source.some(
      (node) =>
        !node ||
        typeof node.id !== 'string' ||
        !node.id ||
        reserved.has(node.id) ||
        reserved.has(node.z),
    ) ||
    new Set(source.map((node) => node.id)).size !== source.length
  )
    throw new Error('RA_BOOST_GRAPH_IDENTITY_INVALID');

  const overlaps = (url) => {
    const path = url.split(/[(:*?]/, 1)[0].replace(/\/+$/, '');
    return routes.some(
      (route) => route === path || route.startsWith(path + '/') || path.startsWith(prefix + '/') || path === prefix,
    );
  };
  if (
    source.some(
      (node) =>
        (node.type === 'http in' &&
          typeof node.url === 'string' &&
          ['post', 'all', 'options', 'get'].includes(node.method) &&
          overlaps(node.url)) ||
        node.collection === collection ||
        [node.wires, node.scope, node.links].some(
          (value) => Array.isArray(value) && value.flat().some((id) => reserved.has(id)),
        ),
    )
  )
    throw new Error('RA_BOOST_GRAPH_OVERLAP');

  const anchor = source.find((node) => node.id === storeAnchorId);
  if (
    anchor?.type !== 'mongodb4' ||
    anchor.collection !== 'lk_subscription_daily_booking_ops' ||
    anchor.operation !== 'find' ||
    !source.some((node) => node.id === anchor.clientNode && node.type === 'mongodb4-client')
  )
    throw new Error('RA_BOOST_STORE_ANCHOR_MISSING');

  const node = (key, type, properties) => ({
    id: ids[key],
    z: ids.tab,
    type,
    name: 'LK1 RA Boost checkout ' + key,
    ...properties,
  });
  const fn = (key, targets, libsUsed = libs) => {
    const func = raBoostCheckoutSource(key);
    new Function('msg', 'env', 'global', 'nodeCrypto', 'nodeUrl', func);
    return node(key, 'function', {
      func,
      initialize: '',
      finalize: '',
      libs: libsUsed,
      outputs: targets.length,
      wires: targets.map((target) => [ids[target]]),
    });
  };
  const mongo = (key, operation) =>
    node(key, 'mongodb4', {
      clientNode: anchor.clientNode,
      collection,
      mode: 'collection',
      operation,
      handleDocId: false,
      output: 'toArray',
      maxTimeMS: '5000',
      wires: [[ids.router]],
    });
  const added = [
    { id: ids.tab, type: 'tab', label: 'LK1 private RA Boost checkout' },
    node('purchase', 'http in', {
      method: 'post',
      url: routes[0],
      upload: false,
      wires: [[ids.prepare]],
    }),
    node('status', 'http in', {
      method: 'post',
      url: routes[1],
      upload: false,
      wires: [[ids.prepare]],
    }),
    node('purchaseOptions', 'http in', {
      method: 'options',
      url: routes[0],
      upload: false,
      wires: [[ids.options]],
    }),
    node('statusOptions', 'http in', {
      method: 'options',
      url: routes[1],
      upload: false,
      wires: [[ids.options]],
    }),
    // prepare admits the request and sets the initial _raBoost phase. The router's start
    // branch owns the first provider URL, method and authorization, while the HTTP node
    // has no configured URL, so prepare must enter the router before any transport.
    fn('prepare', ['router', 'response']),
    fn('options', ['optionsResponse']),
    fn('router', ['http', 'find', 'update', 'insert', 'response']),
    mongo('find', 'find'),
    mongo('update', 'updateOne'),
    mongo('insert', 'insertOne'),
    node('http', 'http request', {
      method: 'use',
      url: '',
      ret: 'obj',
      paytoqs: 'ignore',
      persist: false,
      authType: '',
      requestTimeout: '12000',
      insecureHTTPParser: false,
      senderr: true,
      followRedirects: false,
      wires: [[ids.router]],
    }),
    node('catch', 'catch', {
      scope: [ids.prepare, ids.router, ids.options, ids.http, ids.find, ids.update, ids.insert],
      uncaught: false,
      wires: [[ids.router]],
    }),
    node('response', 'http response', { headers: {}, statusCode: '', wires: [] }),
    node('optionsResponse', 'http response', { headers: {}, statusCode: '', wires: [] }),
  ];
  const candidate = [...source, ...added];
  const candidateBytes = Buffer.from(JSON.stringify(candidate, null, 2) + '\n');
  const contract = buildExactGraphContract({
    liveBytes,
    candidateBytes,
    deploymentId,
    allowedChanges: [],
    allowedAdditionIds: added.map((entry) => entry.id),
  });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidate, candidateBytes, contract };
}
