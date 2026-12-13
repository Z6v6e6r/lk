import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { MongoClient } from "mongodb";
import { createResidencyLifecycle, RESIDENCY_PRODUCT_ID } from "../../node-red/custom-nodes/residency-lifecycle-api/lib/residency-lifecycle.mjs";
import { createResidencyLifecycleApi } from "../../node-red/custom-nodes/residency-lifecycle-api/lib/residency-lifecycle-http.mjs";
import { createMongoResidencyLifecycleStore, RESIDENCY_LIFECYCLE_INDEXES } from "../../node-red/custom-nodes/residency-lifecycle-api/lib/residency-lifecycle-store.mjs";
import { createVivaCupResidencyPorts } from "../../node-red/custom-nodes/residency-lifecycle-api/lib/residency-lifecycle-provider.mjs";

const uuid = n => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const selection = { targetKind: "NEW_GAME", slotId: "fixture-slot", stationId: uuid(4), roomId: uuid(5),
  masterServiceId: uuid(6), subServiceIds: [uuid(7)], startsAt: "2030-12-03T14:00:00+03:00", durationMinutes: 60, shareCount: 4 };
const buyer = { tenantId: "fixture-tenant", userId: "fixture-buyer" };
const time = "2030-12-02T09:00:00.000Z";
const bankReturn = "https://bank-return.example.invalid/lk_new?phResidencyLifecycleReturn=1&phResidencyLifecycleGameReturn=1";
const purchase = { mode: "NEW", expectedTotalMinor: 79000, expectedProductId: RESIDENCY_PRODUCT_ID, selection };
const purchaseKey = "fixture-residency-create-key";
const orderPath = "/lk/residency/orders";
const uri = process.env.LK_C06_TEST_MONGO_URI;
const sha256 = value => createHash("sha256").update(value).digest("hex");
const success = { state: "ACTIVE", validFrom: time, validUntil: "2031-01-01T09:00:00.000Z" };

function dbClient() {
  assert.match(uri ?? "", /^mongodb:\/\/127\.0\.0\.1:\d+\/$/);
  return new MongoClient(uri, { readConcern: { level: "majority" }, writeConcern: { w: "majority", j: true },
    serverSelectionTimeoutMS: 3000 });
}

async function serve(database) {
  const client = dbClient();
  await client.connect();
  const db = client.db(database), orders = db.collection("orders"), provider = db.collection("fixture_effects");
  const settings = db.collection("fixture_settings");
  const state = () => settings.findOne({ _id: "control" });
  const api = createResidencyLifecycleApi({
    sequentialGames: true,
    sequentialCreateReturn: true,
    createPolicy: async () => ({ allowed: true }),
    createLifecycle: actor => {
      let clockNow = Date.parse(time);
      const store = createMongoResidencyLifecycleStore({ collection: orders });
      return createResidencyLifecycle({
        clock: { now: () => clockNow },
        ids: { orderId: () => randomUUID(), eventId: () => randomUUID() }, sha256,
        store: { ...store, async insertOrder(order) {
          const inserted = await store.insertOrder(order);
          if ((await state())?.cutoffDuringInsert) clockNow = Date.parse(selection.startsAt) - 30 * 60000 + 1;
          return inserted;
        } },
        config: { createOriginalTarget: true, requireOriginalForSequentialReturn: true,
          returnTargets: { lk1game: { successUrl: bankReturn, failUrl: bankReturn } } },
        catalog: { read: async () => ({ productId: RESIDENCY_PRODUCT_ID, title: "Test", termDays: 30, currency: "RUB",
          priceMinor: 79000, checkedAt: time }) },
        status: { read: async () => ({ state: "NONE" }) },
        discounts: { quote: async () => ({ discountLines: [], totalMinor: 79000 }) },
        targets: {
          owns: async clientId => clientId === actor.providerClientId,
          resolveGameCreate: async () => {
            const current = await state();
            return { ...selection, ...(current?.otherRoom ? { roomId: uuid(9) } : {}),
              providerClientId: current?.foreignResolverOwner ? uuid(2) : actor.providerClientId };
          },
        },
        payments: {
          async create({ orderId, successUrl, failUrl, requireCausalPayment, dispatchBeforeMs }) {
            const row = await orders.findOne({ orderId });
            assert.ok(row?.originalTarget?.targetDigest);
            assert.equal(requireCausalPayment, true);
            assert.equal(dispatchBeforeMs, Date.parse(selection.startsAt) - 30 * 60000 + 1);
            for (const candidate of [successUrl, failUrl]) {
              const url = new URL(candidate);
              assert.equal(url.searchParams.get("phResidencyOrder"), orderId);
              assert.ok(!url.search.includes(selection.slotId));
            }
            // This fixture never deduplicates provider calls.
            const effect = { orderId, buyer: actor.userId, providerTransactionId: uuid(8), successUrl };
            await provider.insertOne(effect);
            if ((await state())?.loseAck) return { status: "UNCONFIRMED", providerTransactionId: effect.providerTransactionId };
            return { status: "PENDING", providerTransactionId: effect.providerTransactionId, amountMinor: 79000,
              expiresAt: "2030-12-02T09:20:00.000Z", paymentUrl: "https://bank.example.invalid/checkout" };
          },
          async read({ providerTransactionId, requireCausalPayment }) {
            assert.equal(requireCausalPayment, true);
            const found = await provider.findOne({ providerTransactionId, buyer: actor.userId });
            if (!found || !(await state())?.paid) return null;
            return { status: "PAID", amountMinor: 79000, paidAt: time, providerTransactionId };
          },
        },
        activation: {
          findInstance: async ({ providerTransactionId }) => (await state())?.instance === true && providerTransactionId === uuid(8)
            ? { clientSubscriptionId: uuid(3), purchasedAt: time } : null,
          readPaidRight: async () => (await state())?.expiredRight ? { state: "NOT_ACTIVE" }
            : { ...success, proofExpiresAt: new Date(clockNow + 30000).toISOString() },
        },
      });
    },
  });
  const server = createServer(async (req, res) => {
    try {
      const owner = req.headers.authorization === "Bearer fixture-buyer" ? { ...buyer, providerClientId: uuid(1) }
        : req.headers.authorization === "Bearer test-other-viva" ? { ...buyer, providerClientId: uuid(2) }
          : req.headers.authorization === "Bearer test-other-lk" ? { ...buyer, userId: "foreign", providerClientId: uuid(2) } : null;
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const result = await api.handle({ actor: owner, method: req.method, path: req.url, headers: req.headers, body: Buffer.concat(chunks) });
      res.writeHead(result.statusCode, result.headers).end(JSON.stringify(result.body));
    } catch { res.writeHead(500).end(); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  console.log(JSON.stringify({ port: server.address().port, pid: process.pid }));
  process.stdin.once("end", () => server.close(async () => { await client.close(); }));
  process.stdin.resume();
}

if (process.argv[2] === "--serve") {
  await serve(process.argv[3]);
} else {
  test("CREATE purchase adapter rechecks cutoff after loading the provider profile without POST", async () => {
    const cutoff = Date.parse(selection.startsAt);
    let clock = cutoff - 1;
    const calls = [];
    const { payments } = createVivaCupResidencyPorts({
      config: { vivaBaseUrl: "https://viva.example.invalid", cupBaseUrl: "https://cup.example.invalid",
        tenantKey: buyer.tenantId, cupIntegrationToken: "fixture-token-value-not-for-real-usage",
        successUrl: "https://bank-return.example.invalid/lk_new", failUrl: "https://bank-return.example.invalid/lk_new" },
      actorToken: "fixture-actor", getAdminToken: () => "fixture-admin", now: () => new Date(clock),
      fetch: async (url, options) => {
        calls.push([options.method, new URL(url).pathname]);
        clock = cutoff;
        return { status: 200, headers: { get: () => "application/json" },
          text: async () => JSON.stringify({ id: uuid(1), phone: "+15550000000" }) };
      },
    });
    await assert.rejects(() => payments.create({ amountMinor: 79000, dispatchBeforeMs: cutoff }),
      { code: "RESIDENCY_ORIGINAL_TARGET_EXPIRED", outcome: "REJECTED" });
    assert.deepEqual(calls, [["GET", "/end-user/api/v1/" + buyer.tenantId + "/profile"]]);
  });

  test("CREATE purchase HTTP persists the same owner, slot and purchase ACK across process restart", async t => {
    const client = dbClient();
    await client.connect();
    const database = "res4_fixture_" + randomUUID().replaceAll("-", "");
    const db = client.db(database), orders = db.collection("orders"), provider = db.collection("fixture_effects");
    const settings = db.collection("fixture_settings");
    let child;
    async function stop() {
      if (!child || child.exitCode !== null) return;
      const ended = once(child, "exit");
      child.stdin.end();
      assert.deepEqual(await ended, [0, null]);
    }
    t.after(async () => {
      try { await stop(); } finally { try { await db.dropDatabase(); } finally { await client.close(); } }
    });
    for (const { keys, options } of RESIDENCY_LIFECYCLE_INDEXES) await orders.createIndex(keys, options);
    await settings.insertOne({ _id: "control", loseAck: true });
    async function start() {
      child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--serve", database], { stdio: ["pipe", "pipe", "inherit"] });
      const ready = createInterface({ input: child.stdout });
      try {
        const [address] = await Promise.race([once(ready, "line"), once(child, "exit").then(() => assert.fail("HTTP fixture exited"))]);
        return JSON.parse(address);
      } finally { ready.close(); }
    }
    let address = await start();
    const call = (path, method = "GET", data, token = "fixture-buyer", key = purchaseKey) => fetch("http://127.0.0.1:" + address.port + path, {
      method, headers: { authorization: "Bearer " + token, "x-residency-return-target": "lk1game",
        "idempotency-key": key, "content-type": "application/json" }, body: data ? JSON.stringify(data) : undefined,
    });
    for (const invalid of [{ ...selection, roomId: uuid(9) }, { ...selection, providerClientId: uuid(1) }]) {
      assert.ok([400, 409].includes((await call(orderPath, "POST", { ...purchase, selection: invalid })).status));
    }
    await settings.updateOne({ _id: "control" }, { $set: { foreignResolverOwner: true } });
    assert.equal((await call(orderPath, "POST", purchase)).status, 409);
    assert.equal(await provider.countDocuments(), 0);
    assert.equal(await orders.countDocuments(), 0);
    await settings.updateOne({ _id: "control" }, { $set: { foreignResolverOwner: false, cutoffDuringInsert: true } });
    const cutoff = await (await call(orderPath, "POST", purchase, "fixture-buyer", "fixture-cutoff-purchase-key")).json();
    assert.equal(cutoff.order.state, "PAYMENT_FAILED");
    assert.equal(cutoff.order.payment.paymentUrl, null);
    assert.equal(await provider.countDocuments(), 0);
    await settings.updateOne({ _id: "control" }, { $unset: { cutoffDuringInsert: "" } });
    const original = await (await call(orderPath, "POST", purchase)).json();
    assert.equal(original.order.payment.status, "UNKNOWN");
    const orderId = original.order.orderId;
    const stored = await orders.findOne({ orderId });
    assert.equal(stored.originalTarget.providerClientId, uuid(1));
    const effect = await provider.findOne({ orderId });
    const before = address;
    await stop();
    address = await start();
    assert.notEqual(before.pid, address.pid);
    t.diagnostic("HTTP Node process PID " + before.pid + " -> " + address.pid);
    const instancePath = orderPath + "/" + orderId;
    assert.equal((await call(instancePath, "GET", null, "unrecognized")).status, 401);
    assert.equal((await call(instancePath, "GET", null, "test-other-lk")).status, 404);
    assert.equal((await call(instancePath, "GET", null, "test-other-viva")).status, 404);
    const attempt = await (await call(orderPath + "?state=attempt")).json();
    assert.equal(attempt.orderId, orderId);
    assert.deepEqual(attempt.originalTarget, selection);
    assert.equal(attempt.activeSubscriptionId, null);
    assert.equal((await call(orderPath, "POST", { ...purchase, selection: { ...selection, shareCount: 2 } })).status, 409);
    const replay = await (await call(orderPath, "POST", purchase)).json();
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.order.orderId, orderId);
    const recovery = await (await call(instancePath + "/reconcile", "POST", {}, "fixture-buyer", "readback-fixture-key")).json();
    assert.equal(recovery.order.payment.status, "UNKNOWN");
    assert.equal(await provider.countDocuments(), 1);
    await settings.updateOne({ _id: "control" }, { $set: { paid: true, instance: true } });
    const active = await (await call(instancePath + "/reconcile", "POST", {}, "fixture-buyer", "readback-active-key")).json();
    assert.equal(active.order.state, "ACTIVE");
    const returned = await (await call(instancePath, "GET")).json();
    assert.deepEqual(returned.originalTarget, selection);
    assert.equal(returned.activeSubscriptionId, uuid(3));
    assert.equal(new URL(effect.successUrl).searchParams.get("phResidencyOrder"), orderId);
    await settings.updateOne({ _id: "control" }, { $set: { otherRoom: true } });
    assert.equal((await (await call(instancePath)).json()).activeSubscriptionId, null);
    const final = await orders.findOne({ orderId });
    assert.deepEqual(final.originalTarget, stored.originalTarget);
    assert.equal(final.payment.providerTransactionId, effect.providerTransactionId);
    assert.equal(await provider.countDocuments(), 1);
    await stop();
  });
}
