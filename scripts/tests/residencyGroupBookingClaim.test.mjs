import assert from "node:assert/strict";
import test from "node:test";
import { createMongoResidencyLifecycleStore } from "../../node-red/custom-nodes/residency-lifecycle-api/lib/residency-lifecycle-store.mjs";
import { createResidencyGroupCheckout } from "../../node-red/custom-nodes/residency-lifecycle-api/lib/residency-group-checkout.mjs";
import { createGroupClaimFixtureLifecycle, groupClaimFixture } from "./fixtures/residencyGroupBookingClaim.mjs";
import { receiptDigest } from "./fixtures/residencyGroupBookingReceipt.mjs";

const now = Date.parse("2030-01-02T03:04:05.000Z");
const competingOperation = "lk-subscription-abc123def457";

test("GROUP keeps a prior invoice attempt pending even when its booking was confirmed", async () => {
  const { order, proof, scope } = groupClaimFixture(31, now);
  const checkout = createResidencyGroupCheckout({ now: () => now, store: { async getOrder() { return order; } },
    operations: {
      async findOne(query) {
        assert.deepEqual(query, {
          tenantKey: scope.tenantId, actorClientId: scope.providerClientId, exerciseId: scope.target.exerciseId,
          $or: [
            { state: { $nin: ["CONFIRMED", "FAILED", "RELEASED"] } },
            { state: "CONFIRMED", "lk1.transactionAttemptedAt": { $exists: true },
              "lk1.checkout.transactionId": { $in: [null, ""] } },
          ],
        });
        return { state: "CONFIRMED", lk1: { transactionAttemptedAt: new Date(now).toISOString() } };
      },
      insertOne() { assert.fail("An unresolved legacy effect must not admit another attempt"); },
    },
  });
  assert.equal(await checkout.begin(proof, order.revision), null);
});

function harness(sample, { serverNow = now, ...lifecycle } = {}) {
  const observed = [];
  let order = structuredClone(sample.order);
  let updates = 0;
  let loseAck = false;
  const store = createMongoResidencyLifecycleStore({ collection: {
    async findOne(filter, options) {
      assert.deepEqual(options, { readConcern: { level: "majority" }, maxTimeMS: 2000 });
      if (Object.entries(filter).every(([key, value]) => order[key] === value)) return structuredClone(order);
      return null;
    },
    async updateOne(filter, change, options) {
      updates += 1;
      assert.deepEqual(options, { writeConcern: { w: "majority", j: true, wtimeoutMS: 5000 } });
      assert.deepEqual(filter.groupC06, { $exists: false });
      assert.deepEqual(change.$inc, { revision: 1 });
      const { $and: [{ $gte: [now1, start] }, { $lt: [now2, deadline] }] } = filter.$expr;
      assert.equal(now1, "$$NOW");
      assert.equal(now2, "$$NOW");
      if (order.revision !== filter.revision || Object.hasOwn(order, "groupC06")
        || serverNow < start.valueOf() || serverNow >= deadline.valueOf()) return { acknowledged: true, modifiedCount: 0 };
      order = { ...order, revision: order.revision + 1, groupC06: { binding: change.$set["groupC06.binding"] } };
      if (loseAck) throw new Error("Fixture suppressed write acknowledgement");
      return { acknowledged: true, modifiedCount: 1 };
    },
    insertOne() { assert.fail("claim must not insert"); },
    find() { assert.fail("claim must use owned point reads"); },
  } });
  const engine = createGroupClaimFixtureLifecycle({ sample, store, clock: () => now,
    onCall: value => observed.push(value), ...lifecycle });
  return { engine, observed, order: () => order, casCount: () => updates, loseAck: () => { loseAck = true; },
    advanceRevision: () => { order.revision += 1; } };
}

test("GROUP claim persists one original binding and routes concurrent/lost ACK recovery to a majority locator", async () => {
  const sample = groupClaimFixture(31, now);
  const { engine, observed, order, casCount, loseAck } = harness(sample);
  loseAck();
  const [first, concurrent] = await Promise.all([
    engine.claimGroupBooking(sample.query),
    engine.claimGroupBooking({ ...sample.query, operationId: competingOperation }),
  ]);
  const binding = order().groupC06.binding;
  assert.deepEqual(binding.quote, sample.quote);
  assert.deepEqual(binding.target, sample.order.originalTarget);
  assert.equal(binding.clientSubscriptionId, sample.order.activation.clientSubscriptionId);
  assert.equal(order().revision, sample.order.revision + 1);
  const expected = { schemaVersion: 1, state: "UNKNOWN", orderId: sample.order.orderId, operationId: binding.operationId };
  assert.deepEqual(first, expected);
  assert.deepEqual(concurrent, expected);
  observed.length = 0;
  assert.deepEqual(await engine.claimGroupBooking(sample.query), expected);
  assert.deepEqual(await engine.getGroupBookingResult({ ...sample.query, operationId: binding.operationId }), expected);
  assert.equal(casCount(), 2);
  assert.deepEqual(observed, []);
});

test("GROUP claim rejects stale, changed, wrong holder and unconfirmed authority without writing", async () => {
  const sample = groupClaimFixture(32, now);
  const code = expected => error => error.code === expected;
  for (const proof of [
    { ...sample.proof, noPriorOperation: undefined },
    { ...sample.proof, scope: undefined },
    { ...sample.proof, scope: { ...sample.scope, clientSubscriptionId: "other-issued-instance" } },
    { ...sample.proof, quote: { ...sample.quote, amountMinor: 275001 } },
    { ...sample.proof, quote: { ...sample.quote, expiresAt: new Date(now).toISOString() } },
    { ...sample.proof, cupValidUntil: new Date(now + 250).toISOString() },
    { ...sample.proof, cutoffAt: new Date(now - 1).toISOString() },
  ]) {
    const writer = harness(sample, { lookupQuote: async () => proof });
    await assert.rejects(() => writer.engine.claimGroupBooking({
      ...sample.query, quoteSha256: receiptDigest({ scope: proof.scope, quote: proof.quote }),
    }), code("RESIDENCY_GROUP_QUOTE_UNCONFIRMED"));
    assert.equal(writer.casCount(), 0);
    assert.ok(!writer.observed.includes("effect"));
  }
  const wrongQuote = harness(sample);
  await assert.rejects(() => wrongQuote.engine.claimGroupBooking({ ...sample.query, quoteSha256: "f".repeat(64) }),
    code("RESIDENCY_GROUP_QUOTE_UNCONFIRMED"));
  const otherOrder = groupClaimFixture(34, now);
  assert.deepEqual(otherOrder.quote, sample.quote);
  await assert.rejects(() => wrongQuote.engine.claimGroupBooking({ ...sample.query, quoteSha256: otherOrder.query.quoteSha256 }),
    code("RESIDENCY_GROUP_QUOTE_UNCONFIRMED"));
  await assert.rejects(() => wrongQuote.engine.claimGroupBooking({ ...sample.query, userId: "another-fixture-user" }),
    code("RESIDENCY_ORDER_NOT_FOUND"));
  const wrongHolder = harness(sample, { targetPorts: { owns: async () => false } });
  await assert.rejects(() => wrongHolder.engine.claimGroupBooking(sample.query), code("RESIDENCY_ORDER_NOT_FOUND"));
  const moved = harness(sample, { targetPorts: { owns: async () => true,
    resolveTraining: async () => ({ ...sample.order.originalTarget, roomId: "different-room" }) } });
  await assert.rejects(() => moved.engine.claimGroupBooking(sample.query), code("RESIDENCY_GROUP_RIGHT_UNCONFIRMED"));
  const absent = harness(sample, { lookupQuote: null });
  await assert.rejects(() => absent.engine.claimGroupBooking(sample.query), code("RESIDENCY_GROUP_CLAIM_UNAVAILABLE"));
  for (const writer of [wrongQuote, wrongHolder, moved, absent]) assert.equal(writer.casCount(), 0);
});

test("GROUP claim protects incomplete rows, Mongo expiry and lifecycle revision drift", async () => {
  const sample = groupClaimFixture(33, now);
  const expected = { schemaVersion: 1, state: "UNKNOWN", orderId: sample.order.orderId, operationId: null };
  const incomplete = harness({ ...sample, order: { ...sample.order, groupC06: { binding: null } } });
  assert.deepEqual(await incomplete.engine.claimGroupBooking(sample.query), expected);
  assert.deepEqual(incomplete.observed, []);
  assert.equal(incomplete.casCount(), 0);
  const expiredAtMongo = harness(sample, { serverNow: Date.parse(sample.quote.expiresAt) });
  assert.deepEqual(await expiredAtMongo.engine.claimGroupBooking(sample.query), expected);
  assert.equal(expiredAtMongo.casCount(), 1);
  assert.equal(expiredAtMongo.order().groupC06, undefined);
  const drift = harness(sample, { async lookupQuote() {
    drift.advanceRevision();
    return sample.proof;
  } });
  assert.deepEqual(await drift.engine.claimGroupBooking(sample.query), expected);
  assert.equal(drift.casCount(), 1);
  assert.equal(drift.order().groupC06, undefined);
});
