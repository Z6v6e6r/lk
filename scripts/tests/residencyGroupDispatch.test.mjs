import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { MongoClient } from "mongodb";
import register from "../../node-red/custom-nodes/residency-lifecycle-api/residency-lifecycle-node.cjs";
import { createMongoResidencyLifecycleStore } from "../../node-red/custom-nodes/residency-lifecycle-api/lib/residency-lifecycle-store.mjs";
import { createResidencyGroupCheckout, groupCheckoutKey } from "../../node-red/custom-nodes/residency-lifecycle-api/lib/residency-group-checkout.mjs";
import { createGroupClaimFixtureLifecycle, groupClaimFixture } from "./fixtures/residencyGroupBookingClaim.mjs";
import { receiptBooking, receiptDigest, receiptId } from "./fixtures/residencyGroupBookingReceipt.mjs";

const uri = process.env.LK_C06_TEST_MONGO_URI;
const booking = "booking_create", invoice = "lk1_transaction_create";

async function setup(t, intercept = {}) {
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:\d+\/$/);
  const clients = [];
  let db;
  t.after(async () => {
    try { await db?.dropDatabase(); }
    finally { await Promise.all(clients.map(client => client.close())); }
  });
  const connect = async () => {
    const client = await new MongoClient(uri, { serverSelectionTimeoutMS: 3000 }).connect();
    clients.push(client);
    return client;
  };
  db = (await connect()).db("group_dispatch_" + randomUUID().replaceAll("-", ""));
  const nativeOps = (await connect()).db(db.databaseName).collection("operations");
  const orders = db.collection("orders"), operations = db.collection("operations");
  const sample = groupClaimFixture(31);
  const { order, scope, proof, quote } = sample;
  const { target } = scope;
  proof.quoteId = receiptId(27);
  proof.quoteSha256 = receiptDigest({ scope, quote });
  proof.sources = { policyVersion: 1, subscriptionInstanceId: receiptId(28), instanceRevision: 7,
    mappingRevision: 9, mappingId: receiptId(29), publicationId: receiptId(30) };
  proof.revision = receiptDigest(proof.sources);
  const store = createMongoResidencyLifecycleStore({ collection: orders });
  assert.equal((await store.insertOrder(order)).ok, true);
  const checkout = createResidencyGroupCheckout({ operations: intercept.loseClaimAck ? {
    findOne: (...args) => operations.findOne(...args),
    async insertOne(...args) { await operations.insertOne(...args); throw new Error("ACK lost"); },
  } : operations, orders, store });
  const native = createResidencyGroupCheckout({ operations: {
    updateOne: (...args) => intercept.update ? intercept.update(nativeOps, ...args) : nativeOps.updateOne(...args),
  } });
  const readOrder = () => store.getOrder(scope.tenantId, scope.userId, scope.orderId);
  const types = new Map();
  let gateway;
  register({ nodes: {
    createNode(node) { node.on = (event, handler) => { if (event === "input") node.input = handler; }; },
    registerType(name, Type) { types.set(name, Type); }, getNode: () => gateway,
  } });
  const Store = types.get("padlhub-residency-lifecycle-store");
  gateway = new Store({});
  gateway.groupWriterFenceEnabled = () => true;
  gateway.getRuntime = async () => ({ groupCheckout: native });
  gateway.beginGroupCheckout = (_req, source, revision) => checkout.begin(source, revision,
    overrides => createGroupClaimFixtureLifecycle({ sample, store: overrides.store }));
  gateway.advanceGroupCheckout = msg => {
    const ctx = msg._subscriptionBooking;
    return checkout.advance(msg._residencyGroupCheckout, ctx, ctx.step, async () => {
      const current = await readOrder();
      return { order: current, authority: { orderRevision: current.revision, scope,
        evidence: { validUntil: proof.cupValidUntil, context: { policyDigest: quote.policyDigest,
          policy: { policyVersion: 1 }, subscriptionInstanceId: proof.sources.subscriptionInstanceId,
          evidence: proof.sources } } } };
    });
  };
  const Stage = types.get("padlhub-residency-group-checkout");
  const claim = new Stage({ stage: "claim" }), dispatch = new Stage({ stage: "dispatch" });
  async function run(stage, msg) {
    const out = [];
    await stage.input(msg, result => out.push(result));
    assert.equal(out.length, 1);
    const [forward, reply] = out[0];
    assert.notEqual(Boolean(forward), Boolean(reply));
    return forward ? { forward } : { status: reply.statusCode, body: reply.payload };
  }
  const begin = () => run(claim, { _residencyGroupCheckoutQuote: { proof, orderRevision: order.revision } });
  const send = (step, data, changes = {}) => run(dispatch, {
    method: "POST", _residencyGroupCheckout: data,
    _subscriptionBooking: { caller: "http", category: "group_training", managedAction: "BOOK_GROUP_TRAINING",
      tenantKey: scope.tenantId, actorClientId: scope.providerClientId, exerciseId: target.exerciseId,
      clientSubscriptionId: scope.clientSubscriptionId, operationId: data?.operationId ?? "legacy-op", step,
      confirmedBookingId: receiptBooking, lk1: {
        target: { category: "GROUP_TRAINING", eventId: target.exerciseId, stationId: target.stationId,
          durationMinutes: target.durationMinutes, startsAt: target.startsAt, priceProductId: quote.productId, basePriceMinor: 550000 },
        decision: { subscriptionVisitCount: 0, benefit: { finalPriceMinor: 275000 } },
        transactionIntent: { bookingId: receiptBooking, chargeMinor: 275000 },
      }, ...changes },
  });
  return { begin, send, readOrder, operations, scope, checkout };
}

const mongo = (name, check) => test(name, { skip: !uri, timeout: 20000 }, check);
const excluded = { status: 409, body: { code: "RESIDENCY_GROUP_WRITER_EXCLUDED" } };

mongo("GROUP: delayed legacy dispatch loses to the C06 claim before either native POST", async t => {
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  const h = await setup(t, { async update(ops, ...args) {
    started.resolve();
    await resume.promise;
    return ops.updateOne(...args);
  } });
  const legacy = h.send(booking);
  await started.promise;
  const owned = (await h.begin()).forward?._residencyGroupCheckout;
  assert.ok(owned?.attemptId);
  const first = await h.send(booking, owned);
  assert.ok(first.forward);
  resume.resolve();
  assert.deepEqual(await legacy, excluded);
  assert.deepEqual(await h.send(invoice), excluded);
  assert.deepEqual(await h.send(booking, null, { actorClientId: h.scope.providerClientId.toUpperCase(),
    exerciseId: h.scope.target.exerciseId.toUpperCase(), clientSubscriptionId: receiptId(49) }), excluded);
  assert.equal((await h.send(booking, owned)).status, 202);
  const payments = await Promise.all([h.send(invoice, structuredClone(owned)), h.send(invoice, structuredClone(owned))]);
  assert.equal(payments.filter(x => x.forward).length, 1);
  assert.equal(payments.filter(x => x.status === 202).length, 1);
  const row = await h.readOrder();
  assert.equal(row.groupC06.transactionDispatch.bookingId, receiptBooking);
  assert.equal(row.groupC06.bookingDispatch.attemptId, owned.attemptId);
  assert.equal((await h.begin()).body.operationId, owned.operationId);
  assert.equal(await h.operations.countDocuments(), 1);
  for (const other of [{ actorClientId: receiptId(42) }, { tenantKey: "another" }, { exerciseId: receiptId(43) }]) {
    assert.ok((await h.send(booking, null, other)).forward);
  }
  assert.equal((await h.send(booking, null, { actorClientId: "" })).status, 503);
});

mongo("GROUP: native owns the occurrence even if its acknowledgement arrives after C06 starts", async t => {
  const inserted = Promise.withResolvers(), resume = Promise.withResolvers();
  const h = await setup(t, { async update(ops, ...args) {
    const ack = await ops.updateOne(...args);
    inserted.resolve();
    await resume.promise;
    return ack;
  } });
  const legacy = h.send(booking);
  await inserted.promise;
  assert.deepEqual(await h.begin(), excluded);
  resume.resolve();
  assert.ok((await legacy).forward);
  assert.ok((await h.send(invoice)).forward);
  assert.deepEqual(await h.begin(), excluded);
  assert.equal((await h.readOrder()).groupC06, undefined);
  assert.equal(await h.operations.countDocuments(), 1);
});

mongo("GROUP: a lost native ACK or an unknown owner never grants the other route", async t => {
  const h = await setup(t, { async update(ops, ...args) {
    await ops.updateOne(...args);
    throw new Error("ACK lost");
  } });
  assert.equal((await h.send(invoice)).status, 503);
  assert.deepEqual(await h.begin(), excluded);
  const { tenantId, providerClientId } = h.scope;
  const exerciseId = receiptId(88);
  await h.operations.insertOne({ _id: groupCheckoutKey(tenantId, providerClientId, exerciseId), kind: "UNKNOWN" });
  assert.deepEqual(await h.send(booking, null, { exerciseId }), excluded);
});

mongo("GROUP: simultaneous arrivals on separate clients have one route", async t => {
  const h = await setup(t);
  const [legacy, modern] = await Promise.all([h.send(booking), h.begin()]);
  assert.equal([legacy, modern].filter(x => x.forward).length, 1);
  assert.equal(await h.operations.countDocuments(), 1);
  if (modern.forward) assert.ok((await h.send(booking, modern.forward._residencyGroupCheckout)).forward);
  assert.deepEqual(legacy.forward ? modern : legacy, excluded);
});

test("GROUP admission needs the route guard, STOP keeps the guard active", t => {
  const keys = ["LK_RESIDENCY_GROUP_WRITER_FENCE_ENABLED", "LK_RESIDENCY_GROUP_CHECKOUT_ENABLED",
    "LK_RESIDENCY_LIFECYCLE_PREVIEW_ONLY"];
  for (const key of keys) {
    const saved = process.env[key];
    t.after(() => { if (saved === undefined) delete process.env[key]; else process.env[key] = saved; });
    delete process.env[key];
  }
  register({ nodes: { createNode(node) { node.on = () => {}; }, registerType() {} } });
  const store = new register.ResidencyLifecycleStoreNode({});
  process.env.LK_RESIDENCY_GROUP_CHECKOUT_ENABLED = "true";
  assert.equal(store.groupCheckoutEnabled(), false);
  process.env.LK_RESIDENCY_GROUP_WRITER_FENCE_ENABLED = "true";
  assert.equal(store.groupCheckoutEnabled(), true);
  process.env.LK_RESIDENCY_GROUP_CHECKOUT_ENABLED = "false";
  assert.equal(store.groupCheckoutEnabled(), false);
  assert.equal(store.groupWriterFenceEnabled(), true);
});

mongo("GROUP: losing the C06 insert ACK never opens legacy or a second checkout", async t => {
  const h = await setup(t, { loseClaimAck: true });
  assert.equal((await h.begin()).status, 202);
  assert.deepEqual(await h.send(booking), excluded);
  assert.deepEqual(await h.send(invoice), excluded);
  assert.equal((await h.begin()).status, 202);
  assert.equal(await h.operations.countDocuments(), 1);
  assert.equal((await h.readOrder()).groupC06, undefined);
});

mongo("GROUP: one exact SERVICE receipt survives re-entry, legacy cannot bill the same target", async t => {
  const h = await setup(t);
  const owned = (await h.begin()).forward._residencyGroupCheckout;
  assert.ok((await h.send(booking, owned)).forward);
  const ctx = (await h.send(invoice, owned)).forward._subscriptionBooking;
  const { operationId, tenantKey, actorClientId, exerciseId, clientSubscriptionId } = ctx;
  const bookingId = receiptBooking, transactionId = receiptId(75);
  const paymentUrl = "https://pay.vivacrm.ru/fixture", toPayMinor = 275000;
  const checkout = { transactionId, paymentUrl, toPayMinor };
  const operationKey = "lk1-product:" + JSON.stringify([tenantKey, actorClientId, operationId]);
  Object.assign(ctx, { immediateBookingId: bookingId, operationKey });
  Object.assign(ctx.lk1, { checkout, transactionId });
  await h.operations.insertOne({ _id: operationKey, state: "CONFIRMED", operationId, tenantKey, actorClientId,
    exerciseId, clientSubscriptionId, bookingId, upstreamBookingId: bookingId, lk1: { checkout, transactionId } });
  const targets = {
    readGroupBooking: async row => row.bookingId === bookingId && row.exerciseId === exerciseId,
    readGroupCheckoutPayment: async row => {
      assert.equal(row.transactionId, transactionId);
      assert.equal(row.bookingId, bookingId);
      assert.equal(row.amountMinor, toPayMinor);
      assert.equal(row.providerClientId, actorClientId);
      return checkout;
    },
  };
  const result = { ...checkout, state: "CONFIRMED", bookingId };
  assert.equal(await h.checkout.finish(owned, ctx, { ...result, toPayMinor: 1 }, targets), false);
  assert.deepEqual(await h.checkout.finish(owned, ctx, result, targets), checkout);
  const { binding, receipt } = (await h.readOrder()).groupC06;
  assert.deepEqual(await h.checkout.readPayment(binding, receipt, targets.readGroupCheckoutPayment), checkout);
  assert.deepEqual(await h.send(invoice), excluded);
  assert.equal((await h.begin()).body.operationId, operationId);
  assert.equal((await h.send(invoice, owned)).status, 202);
  assert.equal(await h.operations.countDocuments(), 2);
});
