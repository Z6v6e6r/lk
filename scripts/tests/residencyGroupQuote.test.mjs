import assert from "node:assert/strict";
import test from "node:test";
import { createResidencyGroupQuoteStore, groupQuoteSelector } from "../../node-red/custom-nodes/residency-lifecycle-api/lib/residency-group-quote.mjs";
import { groupClaimFixture } from "./fixtures/residencyGroupBookingClaim.mjs";
import { receiptDigest, receiptId } from "./fixtures/residencyGroupBookingReceipt.mjs";
import { residencyFixture } from "./fixtures/residency-booking-context.mjs";

const now = Date.parse("2030-01-02T03:04:05.000Z");
const iso = value => new Date(value).toISOString();
const errorCode = code => error => error.code === code;

function harness() {
  const { scope, order, quote } = groupClaimFixture(31, now);
  const evidence = residencyFixture({ now, clientSubscriptionId: scope.clientSubscriptionId });
  evidence.validUntil = iso(now + 12_000);
  const authority = {
    scope, orderRevision: order.revision, cutoffAt: scope.target.startsAt,
    activationObservedAt: order.residency.observedAt, rightUntil: order.residency.validUntil, evidence,
  };
  const target = scope.target;
  const ctx = { done: true, statusCode: 200,
    exercise: { id: target.exerciseId, timeFrom: target.startsAt, roomId: target.roomId, studioId: target.stationId,
      directionId: target.directionId, typeId: target.typeId,
      timeTo: iso(Date.parse(target.startsAt) + target.durationMinutes * 60_000) },
    quotes: [{ ...quote, status: "AVAILABLE", subscriptionId: scope.clientSubscriptionId, exerciseId: target.exerciseId,
      actorClientId: target.providerClientId, startsAt: target.startsAt, durationMinutes: target.durationMinutes,
      evaluatedAt: now, expiresAt: now + 30_000, freeMinutes: 0 }],
    residencyGroupTariff: { productId: quote.productId, basePriceMinor: quote.basePriceMinor, productTypes: ["SERVICE"], revision: 1 },
  };
  let time = now, writes = 0, persisted;
  const store = createResidencyGroupQuoteStore({ now: () => time, collection: {
    async findOne(filter, options) {
      assert.deepEqual(options, { readConcern: { level: "majority" }, maxTimeMS: 2000 });
      return persisted?._id === filter._id && persisted.quoteId === filter.quoteId ? structuredClone(persisted) : null;
    },
    async replaceOne(filter, row, options) {
      assert.deepEqual(options, { writeConcern: { w: "majority", j: true, wtimeoutMS: 5000 }, upsert: true });
      assert.equal(filter._id, row._id);
      assert.equal(filter["quote.evaluatedAt"].$lt, row.quote.evaluatedAt);
      if (persisted && persisted.quote.evaluatedAt >= row.quote.evaluatedAt) {
        throw Object.assign(new Error("Fixture competing issuance"), { code: 11000 });
      }
      writes += 1;
      persisted = structuredClone(row);
      return { acknowledged: true, upsertedCount: 1, modifiedCount: 0 };
    },
  } });
  return { authority, ctx, store, row: () => persisted, writes: () => writes, at: value => { time = value; } };
}

test("C06 selector uses only opaque order and quote locators", () => {
  assert.equal(groupQuoteSelector({ target: { targetKind: "GROUP_TRAINING" } }), null);
  assert.deepEqual(groupQuoteSelector({ residencyOrderId: receiptId(31), quoteId: receiptId(32) }),
    { orderId: receiptId(31), quoteId: receiptId(32) });
  assert.throws(() => groupQuoteSelector({ residencyOrderId: receiptId(31), amountMinor: 275000 }),
    errorCode("RESIDENCY_GROUP_QUOTE_REQUEST_INVALID"));
});

test("C06 persists one scoped quote and reads the same proof until price, policy, order or expiry changes", async () => {
  const { authority, ctx, store, row, writes, at } = harness();
  const issued = await store.complete(authority, ctx, null);
  assert.equal(issued.quote.basePriceMinor, 550000);
  assert.equal(issued.quote.amountMinor, 275000);
  assert.equal(issued.quote.expiresAt, authority.evidence.validUntil);
  assert.equal(issued.quoteSha256, receiptDigest({ scope: authority.scope, quote: issued.quote }));
  assert.equal(row().sources.tariff.source, "VIVA_GROUP_ONE_TIME");
  assert.equal(row().sources.policySource, "CUP_RESIDENCY_BOOKING_CONTEXT");
  assert.equal(issued.cupValidUntil, authority.evidence.validUntil);
  assert.equal(issued.cutoffAt, authority.cutoffAt);
  assert.deepEqual(await store.complete(authority, ctx, issued.quoteId), issued);
  await assert.rejects(() => store.complete(authority, ctx, null), errorCode("RESIDENCY_GROUP_QUOTE_UNCONFIRMED"));
  const changedEvidence = structuredClone(authority);
  changedEvidence.evidence.context.evidence.mappingRevision += 1;
  await assert.rejects(() => store.complete(changedEvidence, ctx, issued.quoteId),
    errorCode("RESIDENCY_GROUP_QUOTE_UNCONFIRMED"));
  const changedTariff = structuredClone(ctx);
  changedTariff.residencyGroupTariff.revision += 1;
  await assert.rejects(() => store.complete(authority, changedTariff, issued.quoteId),
    errorCode("RESIDENCY_GROUP_QUOTE_UNCONFIRMED"));
  await assert.rejects(() => store.complete({ ...authority, orderRevision: authority.orderRevision + 1 }, ctx, issued.quoteId),
    errorCode("RESIDENCY_GROUP_QUOTE_UNCONFIRMED"));
  const differentOrder = { ...authority, scope: { ...authority.scope, orderId: receiptId(32) } };
  await assert.rejects(() => store.complete(differentOrder, ctx, issued.quoteId),
    errorCode("RESIDENCY_GROUP_QUOTE_NOT_FOUND"));
  at(Date.parse(issued.quote.expiresAt));
  await assert.rejects(() => store.readForScope(authority, issued.quoteId),
    errorCode("RESIDENCY_GROUP_QUOTE_UNCONFIRMED"));
  assert.equal(writes(), 1);
});
