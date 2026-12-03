// Contract shared with a future GROUP writer. Readers never attach or repair a receipt.
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const isUuid = value => typeof value === "string" && UUID.test(value);
const isDigest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const isTransactionId = value => typeof value === "string" && value.length > 0 && value.length <= 128
  && value.trim() === value && !Array.from(value).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127);
const millis = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value ? Date.parse(value) : NaN;
const hasKeys = (value, names) => value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).sort().join(",") === names;
export const validGroupOperationId = value => typeof value === "string" && /^lk-subscription-[a-z0-9]{2,14}$/.test(value);

export function readGroupBookingBinding(order, now, digest) {
  const b = order.groupC06?.binding;
  const target = order.originalTarget;
  if (!hasKeys(b, "claimedAt,clientSubscriptionId,operationId,orderId,orderRequestHash,providerClientId,purchaseTransactionId,quote,schemaVersion,target,tenantId,userId")
    || b.schemaVersion !== 1 || !validGroupOperationId(b.operationId)
    || b.tenantId !== order.tenantId || b.userId !== order.userId || b.orderId !== order.orderId
    || !isDigest(b.orderRequestHash) || b.orderRequestHash !== order.requestHash
    || b.providerClientId !== target.providerClientId
    || !hasKeys(b.target, "directionId,durationMinutes,exerciseId,kind,providerClientId,roomId,startsAt,stationId,typeId")
    || digest(b.target) !== digest(target)
    || order.state !== "ACTIVE" || order.payment.status !== "PAID" || order.activation.state !== "ACTIVE"
    || !isUuid(b.clientSubscriptionId) || b.clientSubscriptionId !== order.activation.clientSubscriptionId
    || !isTransactionId(b.purchaseTransactionId) || b.purchaseTransactionId !== order.payment.providerTransactionId) return null;

  const q = b.quote;
  if (!hasKeys(q, "amountMinor,basePriceMinor,currency,discountPercent,evaluatedAt,expiresAt,kind,policyDigest,productId")
    || q.kind !== "GROUP_TRAINING_SUBSCRIPTION_DISCOUNT_V1" || q.currency !== "RUB" || q.discountPercent !== 50
    || !isUuid(q.productId) || typeof q.policyDigest !== "string" || !/^sha256:[a-f0-9]{64}$/.test(q.policyDigest)
    || !Number.isSafeInteger(q.basePriceMinor) || q.basePriceMinor <= 0 || q.basePriceMinor > 1_000_000
    || q.amountMinor !== q.basePriceMinor - Math.floor(q.basePriceMinor / 2)) return null;

  const claimed = millis(b.claimedAt), start = millis(target.startsAt), paid = millis(order.payment.paidAt);
  const from = millis(order.residency?.validFrom), until = millis(order.residency?.validUntil);
  const evaluated = millis(q.evaluatedAt), expires = millis(q.expiresAt);
  const activated = millis(order.residency?.observedAt);
  if (!(order.residency?.state === "ACTIVE" && paid >= millis(order.createdAt) && from === paid
    && paid <= activated && activated <= evaluated && evaluated <= claimed
    && claimed <= now && claimed < start && claimed < expires && expires - evaluated <= 30_000
    && expires <= until && start + target.durationMinutes * 60_000 <= until)) return null;
  return { binding: b, bindingSha256: digest(b) };
}

export function readGroupBookingAck(order, bound, now) {
  const receipt = order.groupC06?.receipt;
  if (!hasKeys(receipt, "bindingSha256,bookingId,observedAt,operationId,schemaVersion")
    || receipt.schemaVersion !== 1 || receipt.bindingSha256 !== bound.bindingSha256
    || receipt.operationId !== bound.binding.operationId || !isUuid(receipt.bookingId)
    || !(millis(receipt.observedAt) >= millis(bound.binding.claimedAt) && millis(receipt.observedAt) <= now)) return null;
  return receipt;
}
