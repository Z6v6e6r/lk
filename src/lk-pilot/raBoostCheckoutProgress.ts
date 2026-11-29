import type { CheckoutEventQuote, ProductPurchase, ProductPurchaseStatus } from "./checkoutSequence";

export type CheckoutReviewProgress = {
  purchase: ProductPurchase;
  status: ProductPurchaseStatus | null;
  quote: CheckoutEventQuote | null;
  now: number;
};

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const time = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0;

export function readRaBoostOrderProgress(
  payload: unknown, purchase: ProductPurchase, clientNow: number, elapsedMs: number,
): CheckoutReviewProgress | null {
  const body = record(payload);
  const order = record(body?.pilotCheckout);
  const serverNow = body?.serverTimeMs;
  if (!order || order.orderId !== purchase.orderId || order.productId !== purchase.product.id
    || order.targetKey !== purchase.targetKey || !time(serverNow) || !time(clientNow)
    || !Number.isFinite(elapsedMs) || elapsedMs < 0) return null;
  const base = { orderId: purchase.orderId, productId: purchase.product.id, scope: purchase.scope };
  if (order.state === "pending" || order.state === "closed") {
    return order.paidAmountMinor === null && order.quote === undefined
      ? { purchase, status: { ...base, state: order.state, paidAmountMinor: null }, quote: null, now: clientNow } : null;
  }
  if (order.paidAmountMinor !== purchase.product.amountMinor) return null;
  const paid = { ...base, paidAmountMinor: purchase.product.amountMinor };
  if (order.state === "paid") {
    return order.quote === undefined ? { purchase, status: { ...paid, state: "paid" }, quote: null, now: clientNow } : null;
  }
  if (order.state !== "active" || !time(order.activatedAt) || order.activatedAt > serverNow) return null;
  const delta = clientNow - serverNow;
  const status = { ...paid, state: "active" as const, activatedAt: order.activatedAt + delta };
  const raw = record(order.quote);
  const quote = raw && typeof raw.quoteId === "string" && raw.quoteId.length > 0
    && time(raw.issuedAt) && raw.issuedAt >= order.activatedAt && raw.issuedAt <= serverNow
    && time(raw.expiresAt) && raw.expiresAt > serverNow + elapsedMs && raw.expiresAt <= serverNow + 30_000
    && typeof raw.amountMinor === "number" && Number.isSafeInteger(raw.amountMinor) && raw.amountMinor >= 0
    ? { scope: purchase.scope, targetKey: purchase.targetKey, sourceOrderId: purchase.orderId, status: "available" as const,
      quoteId: raw.quoteId, amountMinor: raw.amountMinor, issuedAt: raw.issuedAt + delta,
      expiresAt: raw.expiresAt + delta - Math.ceil(elapsedMs) } : null;
  return { purchase, status, quote, now: clientNow };
}
