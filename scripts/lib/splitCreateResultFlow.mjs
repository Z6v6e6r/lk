import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { FUTURE_VISIBILITY_CONTRACT as writer, FUTURE_VISIBILITY_NODE_IDS as writerNodes } from '../patch_live_game_future_visibility.mjs';
import { createSplitCreateResultProtocol } from './splitCreateResult.mjs';
import { addLegacySplitCreateProof } from './splitCreateLegacyProof.mjs';
import { instrumentSplitCreateTimings } from './splitCreateTiming.mjs';
import { buildExactGraphContract, validateReviewedFlowContract } from '../nodered_reviewed_flow_deploy/runtime_contract.mjs';

export const SPLIT_CREATE_RESULT_PATH = '/lk/games/split/create-result';
export const SPLIT_CREATE_RESULT_IDS = Object.fromEntries(['get', 'handler', 'http', 'find', 'catch', 'response']
  .map(name => [name, `lk_split_create_result_${name}_20261113`]));
export function splitCreateResultNode(msg, global, protocol) {
  const response = (status, body) => {
    msg.statusCode = status;
    msg.headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Referrer-Policy': 'no-referrer' };
    msg.payload = body;
    for (const key of ['_splitCreateResult', 'error', 'url', 'method', 'responseUrl', 'requestTimeout']) delete msg[key];
    return [null, null, msg];
  };
  const ctx = msg._splitCreateResult;
  let next;
  if (!ctx) {
    if (msg.req?.method === 'OPTIONS') return response(204, '');
    if (msg.req?.method !== 'GET' || (msg.req.originalUrl || msg.req.url || '').split('?')[0] !== '/lk/games/split/create-result') {
      return response(405, { code: 'SPLIT_CREATE_RESULT_METHOD_INVALID' });
    }
    const auth = msg.req.headers?.authorization;
    if (typeof auth !== 'string' || !/^Bearer [^\s]+$/.test(auth) || auth.length > 16384) {
      return response(401, { code: 'SPLIT_CREATE_RESULT_AUTH_REQUIRED' });
    }
    next = protocol.begin(msg.req.query, Date.now());
    msg._splitCreateResult = { actorAuth: auth, state: next.state };
  } else next = protocol.step(ctx.state, { body: msg.payload, status: Number(msg.statusCode), error: !!msg.error }, Date.now());
  if (next.effect.kind === 'reply') return response(next.effect.status, next.effect.body);
  msg._splitCreateResult.state = next.state;
  delete msg.error;
  delete msg.statusCode;
  if (next.effect.kind === 'find') {
    msg.payload = [next.effect.query, next.effect.options];
    return [null, msg, null];
  }
  if (next.effect.kind !== 'http' || next.effect.method !== 'GET') return response(503, { code: 'SPLIT_CREATE_RESULT_EFFECT_INVALID' });
  let auth = msg._splitCreateResult.actorAuth;
  if (next.effect.auth === 'service') {
    const token = global.get('vivacrm_access_token');
    const expires = global.get('vivacrm_token_expires_at');
    if (typeof token !== 'string' || !token || /\s/.test(token) || !Number.isFinite(Number(expires)) || Number(expires) <= Date.now() + 5000) {
      return response(202, { schemaVersion: 1, recovery: 'SPLIT_CREATE_RESULT_V1', state: 'PENDING_CONFIRMATION',
        operationId: next.state.binding.operationId, code: 'SPLIT_CREATE_RESULT_SERVICE_UNAVAILABLE' });
    }
    auth = `Bearer ${token}`;
  }
  msg.method = 'GET';
  msg.url = `https://api.vivacrm.ru${next.effect.path}`;
  msg.headers = { Authorization: auth, Accept: 'application/json', 'Cache-Control': 'no-store' };
  msg.payload = undefined;
  msg.requestTimeout = Math.min(4000, Math.max(1, next.state.deadline - Date.now()));
  msg.followRedirects = false;
  msg.maxRedirects = 0;
  return [msg, null, null];
}
export const splitCreateResultFunctionSource = (capabilities = {}) => `const protocol = (${createSplitCreateResultProtocol.toString()})(${JSON.stringify(capabilities)});\nreturn (${splitCreateResultNode.toString()})(msg, global, protocol);\n`;

export function buildSplitCreateResultNodes(tab, clientNode, capabilities = {}) {
  const i = SPLIT_CREATE_RESULT_IDS;
  return [
    ...['get'].map(method => ({ id: i[method], type: 'http in', z: tab, name: `${method.toUpperCase()} split create result`,
      url: SPLIT_CREATE_RESULT_PATH, method, upload: false, swaggerDoc: '', x: 200, y: method === 'get' ? 5400 : 5440, wires: [[i.handler]] })),
    { id: i.handler, type: 'function', z: tab, name: 'Read split create result', func: splitCreateResultFunctionSource(capabilities),
      outputs: 3, timeout: 0, noerr: 0, initialize: '', finalize: '', libs: [], x: 550, y: 5400, wires: [[i.http], [i.find], [i.response]] },
    { id: i.http, type: 'http request', z: tab, name: 'GET split create result evidence', method: 'use', ret: 'obj', paytoqs: 'ignore',
      url: '', tls: '', persist: false, proxy: '', insecureHTTPParser: false, authType: '', senderr: true,
      headers: [], x: 900, y: 5360, wires: [[i.handler]] },
    { id: i.find, type: 'mongodb4', z: tab, name: 'Read exact split create operation', collection: 'lk_subscription_daily_booking_ops',
      operation: 'find', clientNode, mode: 'collection', output: 'toArray', maxTimeMS: '2000', handleDocId: false,
      x: 900, y: 5420, wires: [[i.handler]] },
    { id: i.catch, type: 'catch', z: tab, name: 'Catch split create result reads', scope: [i.http, i.find], uncaught: false,
      x: 550, y: 5500, wires: [[i.handler]] },
    { id: i.response, type: 'http response', z: tab, name: 'Split create result', statusCode: '', headers: {}, x: 1250, y: 5460, wires: [] },
  ];
}

const sha = value => createHash('sha256').update(value).digest('hex');
const exactListId = '0485dea01865b2dd';
const exactListQueryId = '25a807ca124cd83e';
const gameFunctionSource = file => readFileSync(new URL(`../nodered_games_nodes/${file}`, import.meta.url), 'utf8');

function replaceExactListAnchors(source, replacements) {
  for (const [before, after] of replacements) {
    if (source.split(before).length !== 2) throw Error('Exact game lookup source drift');
    source = source.replace(before, after);
  }
  return source;
}

export function includeArchivedRecoveryMatches(source) {
  return replaceExactListAnchors(source, [
    ['const mongoQuery = {\n  archived: { $ne: true },\n};',
      'const recoveryExact = q.recoveryExact === "true" && (Boolean(paymentRef) !== (bookingIds.length === 1))\n'
      + '  && bookingIds.length <= 1 && includePast && !publicMode && !phone && !clientId && !needsResult;\n'
      + 'const mongoQuery = recoveryExact ? {} : { archived: { $ne: true } };'],
    ['msg._lkIncludePast = includePast;', 'msg._lkIncludePast = includePast;\nmsg._lkRecoveryExact = recoveryExact;'],
  ]);
}

export function addExactGameMatchCount(source) {
  return replaceExactListAnchors(source, [
    ['let exactRowsWithoutId = 0;', 'let exactRowsWithoutId = 0;\nlet exactRepeatedIds = 0;\nlet exactArchivedMatches = 0;'],
    ['  // Exact-reference lookups are used', '  if (msg._lkRecoveryExact && doc.archived === true) {\n'
      + '    exactArchivedMatches += 1;\n    return;\n  }\n\n  // Exact-reference lookups are used'],
    ['  const prev = byKey.get(dedupeKey);', '  const prev = byKey.get(dedupeKey);\n  if (msg._lkRecoveryExact && prev) exactRepeatedIds += 1;'],
    ['const total = games.length + exactRowsWithoutId;', 'const total = games.length + exactRowsWithoutId + exactRepeatedIds + exactArchivedMatches;'],
    ['  hasMore,\n  games:', '  hasMore,\n  ...(msg._lkRecoveryExact ? { exactDocumentCount: total } : {}),\n  games:'],
  ]);
}

function qualifiedExactGameLookup(byId) {
  const list = byId.get(exactListId), read = byId.get('77859abc9f190e6b'), query = byId.get(exactListQueryId);
  return query?.type === 'function' && query.func === gameFunctionSource('fn_list_query.js')
    && JSON.stringify(query.wires?.[0]) === JSON.stringify(['77859abc9f190e6b'])
    && read?.type === 'mongodb4' && !!read.clientNode && read.collection === 'lk_games'
    && JSON.stringify(read.wires) === JSON.stringify([[exactListId]])
    && list?.type === 'function' && list.func === gameFunctionSource('fn_list_normalize.js')
    && JSON.stringify(list.wires?.[0]) === JSON.stringify(['7b8f8065271f5b4c']);
}

function patchExactGameLookup(byId, changes) {
  const list = byId.get(exactListId), query = byId.get(exactListQueryId);
  list.func = addExactGameMatchCount(list.func);
  query.func = includeArchivedRecoveryMatches(query.func);
  changes.push(...[list, query].map(node => ({ id: node.id, fields: ['func'] })));
}

// A browser may publish under the original reference only when normal CREATE
// and recovery have the same canonical Viva identity and a verified readback.
function qualifiesLegacyPublication(flow, expectedWriterSha256) {
  const byId = new Map(flow.map(node => [node.id, node]));
  const create = byId.get(writer.createNodeId);
  const routes = ['/lk/games', '/lk/games/records', '/lk/games/drafts', '/lk/games/draft'];
  const links = [
    [writerNodes.authPrepare, 0, writerNodes.authRequest],
    [writerNodes.authRequest, 0, writerNodes.authResolve],
    [writerNodes.authResolve, 1, writer.createNodeId],
    [writer.createNodeId, 0, writerNodes.identityFind],
    [writerNodes.identityFind, 0, writerNodes.identityResolve],
    [writerNodes.identityResolve, 0, writer.upsertArgsNodeId],
    [writer.upsertArgsNodeId, 0, writer.mongoWriteNodeId],
    [writer.mongoWriteNodeId, 0, writerNodes.writeAck],
    [writerNodes.writeAck, 0, writerNodes.writeReadback],
    [writerNodes.writeAck, 1, writer.responseNodeId],
    [writerNodes.writeReadback, 0, writerNodes.writeAck],
  ];
  const stores = [writerNodes.identityFind, writer.mongoWriteNodeId, writerNodes.writeReadback].map(id => byId.get(id));
  const functions = [
    [writerNodes.authPrepare, 'fn_future_game_auth_prepare.js'],
    [writerNodes.authResolve, 'fn_future_game_auth_resolve.js'],
    [writerNodes.identityResolve, 'fn_future_game_identity_resolve.js'],
    [writer.upsertArgsNodeId, 'fn_future_game_upsert_args.js'],
    [writerNodes.writeAck, 'fn_future_game_write_ack.js'],
  ];
  if (expectedWriterSha256 === undefined) return false;
  if (!/^[a-f0-9]{64}$/.test(expectedWriterSha256) || create?.type !== 'function'
    || typeof create.func !== 'string' || sha(create.func) !== expectedWriterSha256
    || !create.func.includes('const persistenceIdentityKind = "dedupe";')
    || !create.func.includes('const persistentId = "lk_game_v1:"')
    || !routes.every(url => {
      const matches = flow.filter(n => n.type === 'http in' && n.method === 'post' && n.url === url);
      return matches.length === 1 && JSON.stringify(matches[0].wires) === JSON.stringify([[writerNodes.authPrepare]]);
    })
    || !links.every(([from, output, to]) => JSON.stringify(byId.get(from)?.wires?.[output]) === JSON.stringify([to]))
    || !stores[0]?.clientNode || !stores.every(n => n?.type === 'mongodb4'
      && n.collection === 'lk_games' && n.clientNode === stores[0].clientNode)
    || !functions.every(([id, file]) => byId.get(id)?.type === 'function' && byId.get(id).func === gameFunctionSource(file))
    || !qualifiedExactGameLookup(byId)
    || byId.get('77859abc9f190e6b').clientNode !== stores[0].clientNode) {
    throw Error('Canonical legacy game writer or exact lookup preimage is not verified');
  }
  return true;
}

export function composeSplitCreateResultFlow(liveBytes, expectedSha256, expectedWriterSha256) {
  if (!/^[a-f0-9]{64}$/.test(expectedSha256) || sha(liveBytes) !== expectedSha256) throw Error('Split result flow preimage mismatch');
  const flow = JSON.parse(liveBytes), ids = new Set(flow.map(n => n.id));
  if (ids.size !== flow.length || Object.values(SPLIT_CREATE_RESULT_IDS).some(id => ids.has(id))
    || flow.some(n => n.type === 'http in' && n.url === SPLIT_CREATE_RESULT_PATH)) throw Error('Split result graph collision');
  const route = flow.filter(n => n.type === 'http in' && n.method === 'post' && n.url === '/lk/games/split/create');
  const mongo = flow.find(n => n.id === 'lk_subscription_booking_find_20260804');
  if (route.length !== 1 || !flow.some(n => n.id === route[0].z && n.type === 'tab' && !n.disabled)
    || mongo?.type !== 'mongodb4' || !mongo.clientNode) throw Error('Split result owning graph unavailable');
  const byId = new Map(flow.map(node => [node.id, node]));
  const allowLegacyPublication = qualifiesLegacyPublication(flow, expectedWriterSha256);
  const allowLegacyLookup = qualifiedExactGameLookup(byId);
  const nodes = buildSplitCreateResultNodes(route[0].z, mongo.clientNode, { allowLegacyLookup, allowLegacyPublication });
  const allowedChanges = instrumentSplitCreateTimings(flow);
  if (allowLegacyLookup) patchExactGameLookup(byId, allowedChanges);
  const bookingRouter = flow.find(node => node.id === 'lk_subscription_booking_router_20260804');
  bookingRouter.func = addLegacySplitCreateProof(bookingRouter.func);
  new Function('msg', 'global', 'node', bookingRouter.func);
  const candidateBytes = Buffer.from(`${JSON.stringify([...flow, ...nodes], null, 2)}\n`);
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: 'split-create-result-20261113',
    allowedChanges, allowedAdditionIds: nodes.map(n => n.id) });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract, nodes };
}

// The installed GET reader already owns the route. Only replace its protocol
// after checking both the source preimage and the existing read-only graph.
export function updateSplitCreateResultReader(liveBytes, expectedSha256, expectedHandlerSha256, expectedBookingRouterSha256, expectedWriterSha256) {
  if (!/^[a-f0-9]{64}$/.test(expectedSha256) || sha(liveBytes) !== expectedSha256
    || !/^[a-f0-9]{64}$/.test(expectedHandlerSha256)) throw Error('Split result flow preimage mismatch');
  const flow = JSON.parse(liveBytes);
  const byId = new Map(flow.map(node => [node.id, node]));
  const handler = byId.get(SPLIT_CREATE_RESULT_IDS.handler);
  const ownerFind = byId.get('lk_subscription_booking_find_20260804');
  if (byId.size !== flow.length || handler?.type !== 'function' || typeof handler.func !== 'string' || sha(handler.func) !== expectedHandlerSha256
    || ownerFind?.type !== 'mongodb4' || !ownerFind.clientNode
    || byId.get(handler.z)?.type !== 'tab' || byId.get(handler.z)?.disabled) throw Error('Split result handler preimage mismatch');

  const routes = flow.filter(node => node.type === 'http in' && node.url === SPLIT_CREATE_RESULT_PATH && node.method === 'get');
  if (routes.length !== 1 || routes[0].id !== SPLIT_CREATE_RESULT_IDS.get) throw Error('Split result route collision');
  const fields = ['type', 'z', 'url', 'method', 'wires', 'scope', 'uncaught', 'outputs', 'ret', 'senderr',
    'clientNode', 'collection', 'operation', 'mode', 'output', 'handleDocId', 'maxTimeMS'];
  for (const expected of buildSplitCreateResultNodes(handler.z, ownerFind.clientNode)) {
    const current = byId.get(expected.id);
    if (!current || fields.some(key => JSON.stringify(current[key]) !== JSON.stringify(expected[key]))) {
      throw Error('Split result reader graph mismatch');
    }
  }

  const router = byId.get('lk_subscription_booking_router_20260804');
  if (!/^[a-f0-9]{64}$/.test(expectedBookingRouterSha256) || router?.type !== 'function'
    || typeof router.func !== 'string' || sha(router.func) !== expectedBookingRouterSha256) {
    throw Error('Legacy split CREATE proof router preimage mismatch');
  }
  router.func = addLegacySplitCreateProof(router.func);
  new Function('msg', 'global', 'node', router.func);
  const changes = [handler, router].map(node => ({ id: node.id, fields: ['func'] }));
  const allowLegacyPublication = qualifiesLegacyPublication(flow, expectedWriterSha256);
  const allowLegacyLookup = qualifiedExactGameLookup(byId);
  if (allowLegacyLookup) patchExactGameLookup(byId, changes);
  handler.func = splitCreateResultFunctionSource({ allowLegacyLookup, allowLegacyPublication });
  const candidateBytes = Buffer.from(JSON.stringify(flow, null, 2) + '\n');
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: 'split-create-result-recovery',
    allowedChanges: changes, allowedAdditionIds: [] });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract, nodes: [] };
}
