import assert from "node:assert/strict";
import test from "node:test";
import {
  nextCheckoutStep,
  type CheckoutEventQuote,
  type ProductPurchase,
  type ProductPurchaseStatus,
} from "../../src/lk-pilot/checkoutSequence.ts";

const context = { scope: "session-1", targetKey: "event-1", now: 10_000 };
const purchase: ProductPurchase = {
  orderId: "product-order-1",
  scope: context.scope,
  targetKey: context.targetKey,
  product: { name: "РАбуста", id: "ra-boost", amountMinor: 880_000, durationDays: 7 },
};
const active: ProductPurchaseStatus = {
  orderId: purchase.orderId, productId: purchase.product.id, scope: purchase.scope,
  state: "active", paidAmountMinor: purchase.product.amountMinor, activatedAt: 7_000,
};
const quote: Extract<CheckoutEventQuote, { status: "available" }> = {
  scope: purchase.scope, targetKey: purchase.targetKey, sourceOrderId: purchase.orderId, status: "available",
  amountMinor: 0, quoteId: "event-quote-2", issuedAt: 8_000, expiresAt: 12_000,
};

test("requires payment and activation before using a new price", () => {
  assert.equal(nextCheckoutStep(purchase, null, quote, context), "unverified");
  assert.equal(nextCheckoutStep(purchase, { ...active, state: "pending", paidAmountMinor: null }, quote, context), "payment");
  assert.equal(nextCheckoutStep(purchase, { ...active, state: "paid" }, quote, context), "activation");
  assert.equal(nextCheckoutStep(purchase, { ...active, state: "closed" }, quote, context), "closed");
  assert.equal(nextCheckoutStep(purchase, { ...active, paidAmountMinor: null }, quote, context), "unverified");
  assert.equal(nextCheckoutStep(purchase, { ...active, paidAmountMinor: 879_999 }, quote, context), "unverified");
  assert.equal(nextCheckoutStep(purchase, { ...active, activatedAt: 11_000 }, quote, context), "unverified");
  assert.equal(nextCheckoutStep(purchase, active, null, context), "refresh");
  assert.equal(nextCheckoutStep(purchase, active, quote, context), "confirm");
});

test("uses only the same purchase, session and event, with a post-activation quote", () => {
  assert.equal(nextCheckoutStep(purchase, active, quote, { ...context, scope: "another-session" }), "unverified");
  assert.equal(nextCheckoutStep(purchase, active, quote, { ...context, targetKey: "another-event" }), "unverified");
  for (const status of [
    { ...active, orderId: "another-order" }, { ...active, productId: "another-product" }, { ...active, scope: "another-session" },
  ]) assert.equal(nextCheckoutStep(purchase, status, quote, context), "unverified");
  for (const stale of [
    { ...quote, scope: "another-session" }, { ...quote, targetKey: "another-event" },
    { ...quote, sourceOrderId: "another-order" }, { ...quote, expiresAt: context.now }, { ...quote, issuedAt: 6_999 },
    { ...quote, issuedAt: context.now + 1 }, { ...quote, amountMinor: -1 }, { ...quote, quoteId: "" },
  ]) assert.equal(nextCheckoutStep(purchase, active, stale, context), "refresh");
});

test("allows a changed quote for review and stops when the event fills", () => {
  assert.equal(nextCheckoutStep(purchase, active, { ...quote, amountMinor: 275_000 }, context), "confirm");
  assert.equal(nextCheckoutStep(purchase, active, {
    status: "unavailable", scope: quote.scope, targetKey: quote.targetKey, sourceOrderId: quote.sourceOrderId,
  }, context), "unavailable");
});
