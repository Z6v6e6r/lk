import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { createPadelDayMutation } from "../lib/levelPadelDayOriginalMutation.mjs";
import { composePadelDayMutationOverlay } from "../lib/levelPadelDayMutationOverlay.mjs";

const actor = { tenantKey: "fixture-tenant", clientId: "fixture-actor", exerciseId: "fixture-slot",
  eventDate: "2026-07-29" };
const scope = { _id: "fixture-tenant:direction-5245:fixture-actor", ...actor,
  guardId: "fixture-guard", idempotencyKey: "fixture-key" };
const createdAt = new Date("2026-07-29T10:00:00Z");
const expiresAt = new Date("2026-07-29T10:05:00Z");
const original = { ...scope, status: "LOCKED", createdAt, updatedAt: createdAt, expiresAt,
  paymentUrl: "https://fixture.invalid/original" };
const observedAt = new Date("2026-07-29T10:15:00Z");
const pending = { scope, receiptId: "fixture-receipt", operationRef: "fixture-original-operation",
  state: "PAYMENT_PENDING", observedAt, locators: { transactionId: "original-transaction", bookingId: "original-booking" } };
const noEffect = { ...pending, state: "TERMINAL_NO_EFFECT", dispatch: "DISPATCHED_TERMINAL",
  dispatchClosed: true, payment: "NO_EFFECT", booking: "NO_EFFECT" };

const flowPath = process.env.LEVEL_T05_FA51_FLOW;
const modulesPath = process.env.LEVEL_T05_NODE_RED_MODULES;
const missingFixture = flowPath && modulesPath ? false : "requires exact private graph and Node-RED 4.0.9 modules";

test("rejects unpinned input and a different guard collection", async () => {
  assert.throws(() => composePadelDayMutationOverlay(Buffer.from("[]")), /Unreviewed/);
  assert.throws(() => createPadelDayMutation({
    tenantKey: actor.tenantKey, verifyOriginalActor: () => actor, lookupOriginal: () => pending,
    collection: { dbName: "other", collectionName: "lk_padel_day_transactions" },
  }), /guard collection/);
});

test("six exact Node-RED nodes preserve the original across ACK loss and late HTTP commands",
  { skip: missingFixture, timeout: 20000 }, async t => {
  const bytes = await readFile(flowPath);
  const source = JSON.parse(bytes);
  const { graph, mutationIds } = composePadelDayMutationOverlay(bytes);
  const mutationSet = new Set(mutationIds);
  assert.deepEqual(graph.map(node => node.id), source.map(node => node.id));
  const changed = graph.filter((node, i) => JSON.stringify(node) !== JSON.stringify(source[i]));
  assert.deepEqual(changed.map(node => node.id), mutationIds.slice(1, 5));
  assert.equal(graph.filter(node => node.type === "http in" && node.method === "post"
    && node.url === "/lk/padel-day/guard/:guardId/:action").length, 1);
  assert.ok(graph.every((node, i) => mutationSet.has(node.id)
    || JSON.stringify(node) === JSON.stringify(source[i])));

  const require = createRequire(import.meta.url);
  assert.equal(require(join(modulesPath, "node-red/package.json")).version, "4.0.9");
  const runtime = require(join(modulesPath, "node-red"));
  const app = require(join(modulesPath, "express"))();
  const server = createServer(app);
  const userDir = await mkdtemp(join(tmpdir(), "level-padeld-mutation-"));
  let started = false;
  t.after(async () => {
    if (started) await runtime.stop();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(userDir, { recursive: true, force: true });
  });

  let row = structuredClone(original);
  let proof = pending;
  let loseWriteAck = true;
  let reads = 0;
  let writes = 0;
  let configured = false;
  const mutate = createPadelDayMutation({
    tenantKey: actor.tenantKey,
    verifyOriginalActor: async context => {
      assert.deepEqual(Object.keys(context).sort(), ["authorization", "guardId", "idempotencyKey"]);
      return context.authorization === "Bearer fixture-verified" ? actor : null;
    },
    lookupOriginal: async received => {
      assert.deepEqual(received, scope);
      if (proof) assert.equal(proof.operationRef, pending.operationRef);
      return proof;
    },
    collection: {
      dbName: "games", collectionName: "lk_padel_day_transactions",
      async findOne(filter, options) {
        reads += 1;
        assert.deepEqual(filter, { _id: scope._id });
        assert.deepEqual(options, { readPreference: "primary", readConcern: { level: "majority" },
          collation: { locale: "simple" } });
        return row && structuredClone(row);
      },
      async updateOne(filter, update, options) {
        writes += 1;
        assert.equal(filter._id, scope._id);
        assert.ok(filter.$expr.$and.some(atom => atom.$eq[0] === "$idempotencyKey"
          && atom.$eq[1].$literal === scope.idempotencyKey));
        assert.deepEqual(options, { upsert: false, writeConcern: { w: "majority", j: true },
          collation: { locale: "simple" } });
        Object.assign(row, update.$set);
        if (loseWriteAck) throw new Error("fixture ACK lost after commit");
        return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
      },
    },
  });
  const tabId = graph.find(node => node.id === mutationIds[0]).z;
  const fixture = [{ id: tabId, type: "tab", label: "T05 isolated HTTP fixture" },
    ...graph.filter(node => mutationSet.has(node.id))];
  assert.equal(fixture.length, 7);
  const flowFile = join(userDir, "flows.json");
  await writeFile(flowFile, JSON.stringify(fixture), { mode: 0o600 });
  runtime.init(server, {
    userDir, flowFile, httpAdminRoot: false, httpNodeRoot: "/", disableEditor: true,
    functionGlobalContext: {
      get padelDayOriginalMutationV1() { return configured ? mutate : undefined; },
    },
    logging: { console: { level: "off", metrics: false, audit: false } },
  });
  app.use("/", runtime.httpNode);
  await runtime.start();
  started = true;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  for (let attempt = 0; attempt < 100 && !runtime.nodes.getNode(mutationIds[0]); attempt++) await delay(25);
  assert.ok(runtime.nodes.getNode(mutationIds[0]));
  const address = "http://127.0.0.1:" + server.address().port;
  const send = async (action, authorization, { guardId = scope.guardId, key = scope.idempotencyKey } = {}) => {
    const headers = { "content-type": "application/json" };
    if (authorization) headers.authorization = authorization;
    const http = await fetch(address + "/lk/padel-day/guard/" + guardId + "/" + action, {
      method: "POST", headers, signal: AbortSignal.timeout(3000),
      body: JSON.stringify({ idempotencyKey: key, transactionId: "untrusted", bookingId: "untrusted",
        paymentUrl: "https://fixture.invalid/untrusted", clientId: "untrusted", tenantKey: "untrusted" }),
    });
    assert.equal(http.headers.get("cache-control"), "no-store", "HTTP " + http.status);
    return [http.status, await http.json()];
  };
  const error = (code, suffix) => [code, { ok: false, code: "PADEL_DAY_ORIGINAL_" + suffix }];
  const ok = status => [200, { ok: true, status }];
  const auth = "Bearer fixture-verified";

  assert.deepEqual(await send("confirm", undefined), error(401, "AUTH_REQUIRED"));
  assert.deepEqual(await send("confirm", auth), error(503, "COMMIT_UNKNOWN"));
  configured = true;
  assert.deepEqual(await send("confirm", "Bearer fixture-unbound"), error(403, "UNBOUND"));
  assert.deepEqual([reads, writes], [0, 0]);

  assert.deepEqual(await send("confirm", auth), ok("PAYMENT_PENDING"));
  assert.deepEqual([reads, writes], [2, 1]);
  assert.deepEqual(row, { ...original, status: "PAYMENT_PENDING", updatedAt: observedAt, ...pending.locators });
  assert.deepEqual(await send("confirm", auth), ok("PAYMENT_PENDING"));
  assert.deepEqual([reads, writes], [4, 1]);
  assert.deepEqual(await send("release", auth), error(409, "HOLD"));
  assert.equal(writes, 1);

  proof = noEffect;
  loseWriteAck = false;
  assert.deepEqual(await send("release", auth), ok("RELEASED"));
  assert.equal(writes, 2);
  assert.deepEqual(row, { ...original, status: "RELEASED", updatedAt: new Date(+observedAt + 1), ...pending.locators });
  assert.deepEqual(await send("release", auth), ok("RELEASED"));
  proof = pending;
  assert.deepEqual(await send("confirm", auth), error(409, "HOLD"));
  assert.deepEqual(await send("confirm", auth, { guardId: "other-guard" }), error(409, "HOLD"));
  assert.deepEqual(await send("confirm", auth, { key: "other-key" }), error(409, "HOLD"));
  row = null;
  assert.deepEqual(await send("confirm", auth), error(409, "HOLD"));
  assert.equal(writes, 2);
});
