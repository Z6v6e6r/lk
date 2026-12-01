import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(join(process.env.R3_TEST_DEPS, 'package.json'));
const RED = require('node-red');
const express = require('express');
const { MongoClient } = require('mongodb');
const source = JSON.parse(await readFile(process.env.R3_TEST_GRAPH));
const byId = new Map(source.map(node => [node.id, node]));
const roots = ['67ba0da85846345a', 'ecf32036257013bd', '7ad34f13c4b25d60', 'lk_r3_native_fence_recovery_tick'];
const allowed = new Set(['http in', 'http response', 'http request', 'function', 'mongodb4', 'delay', 'inject', 'debug']);
const omitted = new Set(['cup_level_snapshot_66930ded7a2eb836']);
const selected = new Set(roots);
for (const id of selected) {
  const node = byId.get(id);
  assert.ok(node, 'Unresolved ' + id);
  assert.ok(allowed.has(node.type), 'Unapproved fixture runtime type ' + node.type);
  assert.ok((node.libs ?? []).every(lib => ['crypto', 'url'].includes(lib.module)));
  for (const target of (node.wires ?? []).flat()) if (!omitted.has(target)) selected.add(target);
}
const tab = 'synthetic-ecp13';
const flow = [{ id: tab, type: 'tab', label: 'ECP 13 synthetic native HTTP' }];
const dbClient = new MongoClient(process.env.R3_TEST_MONGO, { serverSelectionTimeoutMS: 5000 });
const db = dbClient.db(process.env.R3_TEST_DB);
assert.match(db.databaseName, /^ecp13_fixture_[a-z0-9]+$/);
function note(event) { process.stdout.write(JSON.stringify(event) + '\n'); }
function adaptNode(original, fields) {
  return { id: original.id, z: tab, name: original.name, x: original.x || 120, y: original.y || 120, wires: original.wires, ...fields };
}
for (const id of selected) {
  const original = { ...byId.get(id) };
  original.wires = (original.wires ?? []).map(wire => wire.filter(target => selected.has(target)));
  if (original.type === 'mongodb4') {
    const { collection, operation } = original;
    assert.ok(['find', 'insertOne', 'updateOne', 'updateMany', 'deleteOne', 'aggregate'].includes(operation), operation);
    flow.push(adaptNode(original, { type: 'function', outputs: 1,
      func: `msg.payload = await global.get('fixtureMongo')(${JSON.stringify({ collection, operation, id })}, msg.payload); return msg;` }));
  } else if (original.type === 'http request') {
    const adapterId = `adaptor-${id}`;
    flow.push(adaptNode(original, { type: 'function', outputs: 1,
      func: 'msg.url = global.get("mapToFixture")(msg.url); msg.followRedirects = false; return msg;', wires: [[adapterId]] }));
    flow.push({ ...original, id: adapterId, z: tab, tls: '', proxy: '', persist: false });
  } else {
    flow.push({ ...original, z: tab });
  }
}
const workdir = await mkdtemp(join(process.env.R3_TEST_RUNTIME_DIR, 'node-red-'));
const flowFile = join(workdir, 'flow.json');
await writeFile(flowFile, JSON.stringify(flow), { mode: 0o600 });
const api = express();
const server = createServer(api);
const fixtureBase = new URL(process.env.R3_TEST_PROVIDER);
assert.equal(fixtureBase.hostname, '127.0.0.1');
const allowHosts = new Set(['api.vivacrm.ru', 'kc.vivacrm.ru', 'padlhub.su']);
RED.init(server, { userDir: workdir, flowFile, httpAdminRoot: false, httpNodeRoot: '/', functionExternalModules: true,
  functionGlobalContext: {
    vivacrm_access_token: 'fixture-service-token', vivacrm_token_expires_at: Date.now() + 3_600_000,
    fixtureMongo: async ({ collection, operation, id }, payload) => {
      const args = Array.isArray(payload) ? payload : [payload];
      const target = db.collection(collection);
      if (operation === 'find' || operation === 'aggregate') return target[operation](...args).toArray();
      const result = await target[operation](...args);
      if (process.env.R3_DROP_ACK_NODE === id && result.matchedCount === 1) {
        note({ crashAt: id, matched: result.matchedCount, modified: result.modifiedCount });
        process.kill(process.pid, 'SIGKILL');
      }
      if (id === 'lk_r3_native_fence_recovery_update') note({ recovered: result.matchedCount });
      return result;
    },
    mapToFixture: target => {
      const address = new URL(target);
      if (address.origin === fixtureBase.origin) return address.href;
      if (address.protocol !== 'https:' || !allowHosts.has(address.hostname)) throw new Error('Unapproved provider hostname');
      return `${fixtureBase.origin}/${address.hostname}${address.pathname}${address.search}`;
    },
  }, logging: { console: { level: 'error', metrics: false, audit: false } },
});
api.get('/__ready', (_req, res) => res.json({ ok: true, pid: process.pid, graphNodes: source.length, runtimeNodes: selected.size }));
api.use(RED.httpNode);
await dbClient.connect();
await RED.start();
server.listen(0, '127.0.0.1');
await once(server, 'listening');
note({ origin: `http://127.0.0.1:${server.address().port}`, pid: process.pid, graphNodes: source.length, runtimeNodes: selected.size });
process.once('SIGTERM', async () => {
  await RED.stop();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await dbClient.close();
  await rm(workdir, { recursive: true, force: true });
});
