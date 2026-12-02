import { createHash } from "node:crypto";
import { RESIDENCY_LIFECYCLE_CONTRACT, RESIDENCY_PRODUCT_ID } from "../../../node-red/custom-nodes/residency-lifecycle-api/lib/residency-lifecycle.mjs";

export const receiptId = n => "b1000000-0000-4000-8000-" + String(n).padStart(12, "0");
export const receiptActor = { tenantId: "fixture-group", userId: "fixture-group-owner" };
export const receiptOperation = "lk-subscription-abc123def456";
export const receiptExercise = receiptId(11);
export const receiptHolder = receiptId(12);
export const receiptBooking = receiptId(13);
const productId = receiptId(14);
const instanceId = receiptId(15);
const transactionId = "fixture-viva-paid-transaction";
export const sha = value => createHash("sha256").update(value).digest("hex");
function sort(value) {
  if (Array.isArray(value)) return value.map(sort);
  return value && typeof value === "object"
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sort(value[key])]))
    : value;
}
export const receiptDigest = value => sha(JSON.stringify(sort(value)));

export function groupReceiptOrder(n, now = Date.now(), startsInMs = -120_000) {
  const iso = offset => new Date(now + offset).toISOString();
  const orderId = receiptId(n);
  const started = iso(-2 * 3600000);
  const paidAt = iso(-3600000);
  const validUntil = iso(29 * 86400000);
  const selection = { kind: "GROUP_TRAINING", exerciseId: receiptExercise, startsAt: iso(startsInMs) };
  const order = {
    orderId, ...receiptActor, mode: "NEW", state: "ACTIVE", returnTarget: "lk1training",
    originalTarget: { ...selection, stationId: receiptId(17), roomId: receiptId(18), directionId: 6233, typeId: 605,
      durationMinutes: 60, providerClientId: receiptHolder },
    idempotencyKeyHash: sha("fixture-order-" + n),
    requestHash: receiptDigest({ contract: RESIDENCY_LIFECYCLE_CONTRACT, productId: RESIDENCY_PRODUCT_ID, mode: "NEW",
      expectedTotalMinor: 79000, expectedProductId: RESIDENCY_PRODUCT_ID, returnTarget: "lk1training", selection }),
    product: { productId: RESIDENCY_PRODUCT_ID, title: "Тестовое резидентство", termDays: 30, currency: "RUB" },
    pricing: { baseAmountMinor: 79000, totalMinor: 79000, discountLines: [], currency: "RUB" },
    consent: { productId: RESIDENCY_PRODUCT_ID, expectedTotalMinor: 79000, acceptedAt: started },
    payment: { status: "PAID", providerTransactionId: transactionId, paidAt, lastCheckedAt: paidAt },
    activation: { state: "ACTIVE", clientSubscriptionId: instanceId, attempts: 0 },
    residency: { state: "ACTIVE", validFrom: paidAt, validUntil, observedAt: iso(-3_000_000) }, events: [], activeSlot: null,
    revision: 4, createdAt: started, updatedAt: paidAt,
  };
  const binding = {
    schemaVersion: 1, ...receiptActor, orderId, orderRequestHash: order.requestHash, providerClientId: receiptHolder,
    target: order.originalTarget, clientSubscriptionId: instanceId, purchaseTransactionId: transactionId,
    operationId: receiptOperation, claimedAt: iso(-240_000),
    quote: { kind: "GROUP_TRAINING_SUBSCRIPTION_DISCOUNT_V1", productId, currency: "RUB", discountPercent: 50,
      basePriceMinor: 550001, amountMinor: 275001, policyDigest: "sha256:" + "a".repeat(64),
      evaluatedAt: iso(-250_000), expiresAt: iso(-220_000) },
  };
  const receipt = { schemaVersion: 1, bindingSha256: receiptDigest(binding), bookingId: receiptBooking,
    operationId: receiptOperation, observedAt: iso(-230_000) };
  return { order, binding, receipt };
}
