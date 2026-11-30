export type CheckoutProduct = {
  name: string;
  id: string;
  amountMinor: number;
  durationDays: number;
};

export type ProductPurchase = {
  orderId: string;
  scope: string;
  targetKey: string;
  product: CheckoutProduct;
};

export type ProductPurchaseStatus = {
  orderId: string;
  scope: string;
  productId: string;
  paidAmountMinor: number | null;
} & (
  | { state: "pending" | "paid" | "closed" }
  | { state: "active"; activatedAt: number }
);

export type CheckoutEventQuote =
  | { scope: string; targetKey: string; sourceOrderId: string; status: "unavailable" }
  | {
    scope: string;
    targetKey: string;
    sourceOrderId: string;
    status: "available";
    amountMinor: number;
    quoteId: string;
    issuedAt: number;
    expiresAt: number;
  };

export function nextCheckoutStep(
  purchase: ProductPurchase,
  status: ProductPurchaseStatus | null,
  quote: CheckoutEventQuote | null,
  current: { scope: string; targetKey: string; now: number },
): "unverified" | "payment" | "activation" | "closed" | "refresh" | "unavailable" | "confirm" {
  if (purchase.scope !== current.scope || purchase.targetKey !== current.targetKey || !status
    || status.scope !== purchase.scope || status.orderId !== purchase.orderId
    || status.productId !== purchase.product.id) return "unverified";
  if (status.state === "closed") return "closed";
  if (status.state === "pending") return "payment";
  if (status.paidAmountMinor !== purchase.product.amountMinor) return "unverified";
  if (status.state === "paid") return "activation";
  if (status.state !== "active" || !Number.isSafeInteger(status.activatedAt)
    || status.activatedAt <= 0 || status.activatedAt > current.now) return "unverified";

  // This must be a new quote issued after activation for the original event.
  if (!quote || quote.scope !== purchase.scope || quote.targetKey !== purchase.targetKey
    || quote.sourceOrderId !== purchase.orderId) return "refresh";
  if (quote.status === "unavailable") return "unavailable";
  if (!quote.quoteId || !Number.isSafeInteger(quote.issuedAt)
    || quote.issuedAt < status.activatedAt || quote.issuedAt > current.now
    || !Number.isSafeInteger(quote.expiresAt) || quote.expiresAt <= current.now
    || !Number.isSafeInteger(quote.amountMinor) || quote.amountMinor < 0) return "refresh";

  return "confirm";
}
