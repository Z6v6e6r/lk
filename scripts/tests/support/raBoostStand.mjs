/**
 * Isolated РАбуста stand: a real Node-RED process, a real (loopback, disposable)
 * MongoDB and a synthetic Viva provider.
 *
 * The RA Boost function nodes, http-in/http-out nodes, catch node and graph wiring
 * are the exact production composition. Only the two I/O leaves are replaced:
 *   - `http request` -> `stand-viva`: forwards the already validated request to the
 *     synthetic provider instead of the real api.vivacrm.ru;
 *   - `mongodb4`      -> `stand-find|insert|update`: performs the same operation
 *     against the isolated MongoDB (same filter/limit/ack semantics).
 * Nothing here talks to production, Viva or a shared database.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { composeRaBoostCheckout } from '../../patch_nodered_ra_boost_checkout.mjs';

/**
 * Resolve the node-red binary: explicit override, then a CI runtime prefix, then PATH.
 * A stand without a binary skips instead of hanging.
 */
function resolveNodeRed() {
  if (process.env.RA_BOOST_NODE_RED) return process.env.RA_BOOST_NODE_RED;
  const root = process.env.NODERED_RUNTIME_ROOT;
  if (root) {
    const candidate = path.join(root, 'node_modules', '.bin', 'node-red');
    if (fs.existsSync(candidate)) return candidate;
  }
  return 'node-red';
}
export const nodeRedBin = resolveNodeRed();
export const nodeRedAvailable = spawnSync(nodeRedBin, ['--version'], { stdio: 'ignore' }).status === 0;

export const tenant = 'iSkq6G';
export const productId = 'aa5f492e-17d1-4f02-be28-16dad1660f84';
export const amountMinor = 880000;
export const actorId = '22222222-2222-4222-8222-222222222222';
export const otherActor = '99999999-9999-4999-8999-999999999999';
export const baseProduct = 'b91e14d1-fe6e-4d0b-be39-3e45ad86b759';
export const stationId = '44444444-4444-4444-8444-444444444444';
export const scopeId = '55555555-5555-4555-8555-555555555555';
export const orderId = '66666666-6666-4666-8666-666666666666';
export const secondOrderId = '88888888-8888-4888-8888-888888888888';
export const payUrl = 'https://pay.vivacrm.ru/synthetic-ra-boost-stand';
export const returnUrl = 'https://padlhub.ru/lk-test';
export const serviceToken = 'synthetic-service-token';
// Kept short on purpose: the CI secret scan rejects a long literal Bearer value.
export const actorToken = 'Bearer stand-actor';
const prefix = '/lk/subscriptions/ra-boost';

const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');
const canonical = (value) => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
};

export const providerFacts = {
  activationDays: 1, type: 'GROUP', variant: 'BY_VISITS', appliesTo: 'BOOKING',
  hasStudioLimitation: false, hasDirectionLimitation: false, hasTypeLimitation: false,
  hasDayLimitation: false, hasTimeRangeLimitation: false, hasDayTimeLimitation: false,
  availableStudios: [], availableTypes: [], availableDirections: [],
};

export function termsFor(saleMode = 'STANDALONE') {
  const body = {
    tenantKey: tenant, state: 'PUBLISHED', currency: 'RUB', saleEnabled: true,
    validUntilMs: Date.now() + 3_600_000,
    productId, productAmountMinor: amountMinor, durationDays: 7, saleMode,
    baseProducts: saleMode === 'STANDALONE' ? {} : { [baseProduct]: 'ra' },
    scopes: [{ targetKind: 'NEW_GAME', stationId, scopeId }],
    benefitRules: {
      maxActiveBookings: 8, freeGameMinutesPerDay: 60, gameOverageDiscountPercent: 30,
      groupTrainingDiscountPercent: 50, tournamentDiscountPercent: 50, proDiscountPercent: 50,
      proFreeVisit: false, freeFirstGroupOrTournamentPerDay: true,
    },
    providerFacts,
  };
  return { ...body, publicationDigest: 'sha256:' + sha(JSON.stringify(canonical(body))) };
}

export const productCard = (over = {}) => ({
  ...providerFacts, id: productId, name: 'РАбуста', cost: amountMinor, validityDays: 7, ...over,
});

const iso = (offset) => new Date(Date.now() + offset).toISOString();

export const transaction = (over = {}) => ({
  id: orderId, clientId: actorId, client: { id: actorId },
  products: [{ id: productId, type: 'SUBSCRIPTION', count: 1, cost: amountMinor, discount: 0 }],
  sum: amountMinor, discount: 0, toPay: amountMinor, currency: 'RUB',
  status: 'UNPAID', createDate: iso(-1_000),
  cardPaymentInfo: { paymentUrl: payUrl, status: 'NEW' },
  transactionRefunds: [], ...over,
});

export const instance = (over = {}) => ({
  status: 'ACTIVE', clientId: actorId, productId, transactionId: orderId,
  activationDate: iso(-1_000), expirationDate: iso(7 * 86_400_000 - 1_000), ...over,
});

export const baseSubscription = (over = {}) => ({
  status: 'ACTIVE', clientId: actorId, productId: baseProduct,
  activationDate: iso(-10 * 86_400_000), expirationDate: iso(20 * 86_400_000), ...over,
});

function vivaState() {
  return {
    profile: { id: actorId, phone: '79990000000' },
    profileStatus: 200,
    product: productCard(),
    productStatus: 200,
    subscriptions: [],
    subscriptionsStatus: 200,
    transactions: new Map([[orderId, transaction()]]),
    orderIds: [orderId, secondOrderId],
    orderCursor: 0,
    createStatus: 200,
    instances: [],
    instancesStatus: 200,
    clientTransactions: null,
    calls: [],
    posts: [],
  };
}

async function startViva(state) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
      state.calls.push({ method: req.method, path: url.pathname, url: req.url, body });
      const send = (statusCode, payload) => {
        res.writeHead(statusCode, { 'content-type': 'application/json' });
        res.end(JSON.stringify(payload));
      };
      const user = '/end-user/api/v1/' + tenant;
      if (url.pathname === user + '/profile') return send(state.profileStatus, state.profile);
      if (url.pathname === user + '/products/subscriptions/' + productId) {
        return send(state.productStatus, { product: state.product });
      }
      if (url.pathname === user + '/subscriptions') {
        return send(state.subscriptionsStatus, { content: state.subscriptions });
      }
      if (url.pathname === user + '/transactions' && req.method === 'POST') {
        state.posts.push(body);
        const id = state.orderIds[state.orderCursor++];
        if (!state.transactions.has(id)) state.transactions.set(id, transaction({ id }));
        return send(state.createStatus, { id, toPay: amountMinor, paymentUrl: payUrl });
      }
      const found = url.pathname.match(/^\/api\/v1\/transactions\/([^/]+)$/);
      if (found) {
        const row = state.transactions.get(decodeURIComponent(found[1]));
        return row ? send(200, row) : send(404, { code: 'SYNTHETIC_TRANSACTION_NOT_FOUND' });
      }
      const instances = url.pathname.match(/^\/api\/v1\/clients\/([^/]+)\/subscriptions$/);
      if (instances) {
        const page = Number(url.searchParams.get('page'));
        const size = Number(url.searchParams.get('size'));
        const content = state.instances.slice(page * size, page * size + size);
        const totalPages = Math.max(1, Math.ceil(state.instances.length / size));
        return send(state.instancesStatus, {
          content, totalElements: state.instances.length, totalPages, number: page,
          numberOfElements: content.length, last: page === totalPages - 1,
        });
      }
      const clientTransactions = url.pathname.match(/^\/api\/v1\/clients\/([^/]+)\/transactions$/);
      if (clientTransactions) {
        const page = Number(url.searchParams.get('page'));
        const size = Number(url.searchParams.get('size'));
        const all = state.clientTransactions ?? [...state.transactions.values()];
        const content = all.slice(page * size, page * size + size);
        const totalPages = Math.max(1, Math.ceil(all.length / size));
        return send(200, {
          content, totalElements: all.length, totalPages, number: page,
          numberOfElements: content.length, last: page === totalPages - 1,
        });
      }
      return send(404, { code: 'SYNTHETIC_NOT_FOUND' });
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

const SETTINGS = `module.exports = {
  flowFile: 'flows.json',
  httpAdminRoot: false,
  httpNodeRoot: '/',
  logging: { console: { level: 'info' } },
  functionExternalModules: true,
  editorTheme: { projects: { enabled: false } },
};
`;

const STAND_NODE = `
const http = require('node:http');
const mongo = require('mongodb');

module.exports = function (RED) {
  let client = null;
  const db = async () => {
    if (!client) {
      client = new mongo.MongoClient(process.env.STAND_MONGO_URI, { directConnection: true });
      await client.connect();
    }
    return client.db(process.env.STAND_DB);
  };
  const register = (type, run) => {
    RED.nodes.registerType(type, function (config) {
      RED.nodes.createNode(this, config);
      const node = this;
      node.on('input', (msg, send, done) => {
        Promise.resolve(run(msg, config)).then((out) => { send(out); done(); },
          (error) => {
            console.error('STAND_NODE ' + type + ' ' + String(error && error.message));
            msg.error = { message: String(error && error.message), code: error && error.code };
            send(msg); done();
          });
      });
    });
  };

  register('stand-find', async (msg, config) => {
    const limit = Number(msg.limit) > 0 ? Number(msg.limit) : 0;
    const cursor = (await db()).collection(config.collection).find(msg.payload || {});
    const rows = await (limit ? cursor.limit(limit) : cursor).toArray();
    return { ...msg, payload: rows };
  });
  register('stand-insert', async (msg, config) => {
    const result = await (await db()).collection(config.collection).insertOne(msg.payload);
    return { ...msg, payload: result };
  });
  register('stand-update', async (msg, config) => {
    const [filter, change, options] = msg.payload;
    const result = await (await db()).collection(config.collection)
      .updateOne(filter, change, options && options.upsert ? { upsert: true } : {});
    return { ...msg, payload: result };
  });
  register('stand-inert', async (msg) => msg);

  RED.nodes.registerType('stand-viva', function (config) {
    RED.nodes.createNode(this, config);
    const node = this;
    node.on('input', (msg, send, done) => {
      const base = new URL(process.env.STAND_VIVA_BASE);
      const target = new URL(msg.url);
      const headers = { ...(msg.headers || {}) };
      delete headers.host;
      delete headers.Host;
      const payload = msg.payload === undefined || msg.payload === null ? null
        : Buffer.from(JSON.stringify(msg.payload));
      if (payload) headers['content-length'] = String(payload.length);
      const request = http.request({
        host: base.hostname, port: base.port, method: msg.method || 'GET',
        path: target.pathname + target.search, headers,
      }, (response) => {
        let data = '';
        response.on('data', (chunk) => { data += chunk; });
        response.on('end', () => {
          let parsed = null;
          try { parsed = data ? JSON.parse(data) : null; } catch { parsed = null; }
          send({ ...msg, statusCode: response.statusCode, payload: parsed, responseUrl: msg.url });
          done();
        });
      });
      request.setTimeout(12000, () => request.destroy(new Error('STAND_VIVA_TIMEOUT')));
      request.on('error', (error) => {
        send({ ...msg, error: { message: error.message }, responseUrl: msg.url });
        done();
      });
      if (payload) request.write(payload);
      request.end();
    });
  });
};
`;

function writeStand(dir) {
  fs.writeFileSync(path.join(dir, 'settings.js'), SETTINGS);
  const module = path.join(dir, 'node_modules', 'ra-boost-stand');
  fs.mkdirSync(module, { recursive: true });
  fs.writeFileSync(path.join(module, 'package.json'), JSON.stringify({
    name: 'ra-boost-stand', version: '1.0.0', private: true,
    'node-red': { nodes: { 'ra-boost-stand': 'stand-nodes.js' } },
  }));
  fs.writeFileSync(path.join(module, 'stand-nodes.js'), STAND_NODE);
  // Node-RED only loads modules declared in the user directory package.json.
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    name: 'ra-boost-stand-user', version: '1.0.0', private: true,
    dependencies: { 'ra-boost-stand': '1.0.0' },
  }));
  const driver = path.join(dir, 'node_modules', 'mongodb');
  const source = fileURLToPath(new URL('../../../node_modules/mongodb', import.meta.url));
  if (!fs.existsSync(driver)) fs.symlinkSync(source, driver, 'dir');
}

/** The exact production composition of the RA Boost checkout onto a live graph. */
export function composeStandGraph(mode = 'STANDALONE') {
  const base = [
    { id: 'stand_tab', type: 'tab', label: 'stand base' },
    { id: 'stand_mongo_client', type: 'mongodb4-client' },
    { id: 'lk_subscription_booking_find_20260804', z: 'stand_tab', type: 'mongodb4',
      collection: 'lk_subscription_daily_booking_ops', operation: 'find', clientNode: 'stand_mongo_client' },
  ];
  return composeRaBoostCheckout(Buffer.from(JSON.stringify(base)), 'stand-' + mode.toLowerCase());
}

/** Replace only the two I/O leaves; every business node keeps its production type and body. */
export function standFlow(candidate) {
  const operations = { find: 'stand-find', insertOne: 'stand-insert', updateOne: 'stand-update' };
  const nodes = candidate.map((node) => {
    if (node.collection === 'lk_ra_boost_checkout_ops') {
      if (!operations[node.operation]) throw new Error('STAND_UNKNOWN_MONGO_OPERATION:' + node.operation);
      return { ...node, type: operations[node.operation] };
    }
    if (node.type === 'http request') return { ...node, type: 'stand-viva' };
    if (node.type === 'mongodb4' || node.type === 'mongodb4-client') return { ...node, type: 'stand-inert' };
    return node;
  });
  const tabId = nodes.find((node) => node.id === 'lk_ra_boost_checkout_tab_20261129')?.id
    ?? nodes.find((node) => node.type === 'tab')?.id;
  if (!tabId) throw new Error('STAND_TAB_MISSING');
  // Diagnostics: persist every caught node error so a stand failure is explainable.
  const catcher = nodes.find((node) => node.type === 'catch');
  if (catcher) catcher.wires.push(['stand_error_fn']);
  nodes.push(
    { id: 'stand_error_fn', z: tabId, type: 'function', outputs: 1, wires: [['stand_error_insert']],
      func: 'return { payload: { _id: "err-" + Date.now() + "-" + Math.random().toString(16).slice(2), phase: msg._raBoost && msg._raBoost.phase, error: msg.error, stack: msg.error && msg.error.stack, message: msg.error && msg.error.message } };' },
    { id: 'stand_error_insert', z: tabId, type: 'stand-insert', collection: 'stand_errors', wires: [] },
  );
  nodes.push(
    { id: 'stand_probe_in', z: tabId, type: 'http in', url: '/stand-probe', method: 'post', wires: [['stand_probe_fn']] },
    { id: 'stand_probe_fn', z: tabId, type: 'function', outputs: 1, wires: [['stand_probe_out']],
      libs: [{ var: 'nodeCrypto', module: 'crypto' }, { var: 'nodeUrl', module: 'url' }],
      func: 'msg.payload = { ready: Boolean(global.get("vivacrm_access_token")),'
        + ' enabled: env.get("LK1_RA_BOOST_CHECKOUT_ENABLED"),'
        + ' newOrders: env.get("LK1_RA_BOOST_CHECKOUT_NEW_ORDERS_ENABLED") }; return msg;' },
    { id: 'stand_probe_out', z: tabId, type: 'http response', wires: [] },
  );
  nodes.push(
    { id: 'stand_seed', z: tabId, type: 'inject', once: true, onceDelay: 0.05, topic: '',
      payload: '', payloadType: 'date', wires: [['stand_seed_fn']] },
    { id: 'stand_seed_fn', z: tabId, type: 'function', outputs: 0, wires: [],
      func: 'global.set("vivacrm_access_token", env.get("STAND_SERVICE_TOKEN"));\n'
        + 'global.set("vivacrm_token_expires_at", Date.now() + 900000);\nreturn null;' },
  );
  return nodes;
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function startStand({
  mode = 'STANDALONE', mongoUri, dbName = 'ra_boost_stand',
  newOrders = true, terms: termsOverride = null, orderIds = null,
  flowNodes = null, enabled = true,
} = {}) {
  if (!mongoUri) throw new Error('STAND_MONGO_URI_REQUIRED');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-boost-stand-'));
  writeStand(dir);
  const flow = standFlow(flowNodes ?? composeStandGraph(mode).candidate);
  fs.writeFileSync(path.join(dir, 'flows.json'), JSON.stringify(flow));
  const state = vivaState();
  if (orderIds) { state.orderIds = orderIds; state.transactions.set(orderIds[0], transaction({ id: orderIds[0] })); }
  const viva = await startViva(state);
  const port = await freePort();
  const terms = termsOverride ?? termsFor(mode);
  const env = {
    ...process.env,
    STAND_MONGO_URI: mongoUri,
    STAND_DB: dbName,
    STAND_VIVA_BASE: 'http://127.0.0.1:' + viva.port,
    STAND_SERVICE_TOKEN: serviceToken,
    LK1_RA_BOOST_CHECKOUT_ENABLED: enabled ? 'true' : 'false',
    LK1_RA_BOOST_CHECKOUT_NEW_ORDERS_ENABLED: newOrders ? 'true' : 'false',
    LK1_RA_BOOST_CHECKOUT_TERMS: JSON.stringify(terms),
    LK1_RA_BOOST_CHECKOUT_RETURN_URL: returnUrl,
  };
  let child = null;
  let log = '';
  const boot = async () => {
    log = '';
    child = spawn(nodeRedBin, ['--userDir', dir, '--port', String(port)], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (chunk) => { log += chunk; });
    child.stderr.on('data', (chunk) => { log += chunk; });
    const started = Date.now();
    while (Date.now() - started < 40000) {
      try {
        const response = await fetch('http://127.0.0.1:' + port + '/stand-probe', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
        });
        // A 404 means the flow is not deployed yet; ready means the credential is seeded.
        if (response.ok) {
          const body = await response.json();
          if (body?.ready === true) return;
        } else { await response.text(); }
      } catch { /* not listening yet */ }
      await sleep(150);
    }
    throw new Error('STAND_NODE_RED_DID_NOT_START\n' + log.slice(-3000));
  };
  const stop = async () => {
    if (child && child.exitCode === null) {
      const exited = new Promise((resolve) => child.once('exit', resolve));
      child.kill('SIGTERM');
      await Promise.race([exited, sleep(5000)]);
      if (child.exitCode === null) child.kill('SIGKILL');
    }
    child = null;
  };
  try {
    await boot();
  } catch (error) {
    // A failed boot must not leave the synthetic provider listening: an open handle
    // keeps the test process alive and turns a failure into a hang.
    await stop();
    await viva.close();
    fs.rmSync(dir, { recursive: true, force: true });
    throw error;
  }

  const post = async (route, payload, { key = 'stand-operation-0001', token = actorToken } = {}) => {
    const headers = { 'content-type': 'application/json', 'x-correlation-id': crypto.randomUUID() };
    if (token) headers.authorization = token;
    if (key) headers['idempotency-key'] = key;
    const response = await fetch('http://127.0.0.1:' + port + prefix + route, {
      method: 'POST', headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(15000),
    });
    let body = null;
    try { body = await response.json(); } catch { body = null; }
    return { statusCode: response.status, payload: body };
  };

  return {
    state, terms, port, dir,
    get log() { return log; },
    purchase: (options = {}) => post('/purchase', { contractVersion: 1, action: 'PURCHASE' }, options),
    status: (id = orderId, options = {}) => post('/status', { contractVersion: 1, action: 'STATUS', orderId: id }, options),
    restart: async () => { await stop(); await boot(); },
    /** Change a process environment value; it takes effect on the next boot. */
    setEnv: (name, value) => { env[name] = value; },
    stop: async () => {
      await stop();
      await viva.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
