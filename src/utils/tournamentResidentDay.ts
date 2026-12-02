import { RESIDENCY_PRODUCT_ID } from "../residency/residencyPurchase.ts";

export type ResidentDayQuote =
  | { state: "READY"; amountMinor: number; included: boolean }
  | { state: "PENDING_CONFIRMATION" };

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function exactId(values: unknown[], expected: string) {
  const present = values.filter(value => value != null);
  return present.length > 0 && present.every(value =>
    (typeof value === "number" || typeof value === "string") && String(value) === expected);
}

export function isExactResidentDayTournament(value: unknown): boolean {
  const exercise = record(value);
  return exercise !== null
    && exactId([record(exercise.direction)?.id, exercise.directionId], "7291")
    && exactId([record(exercise.type)?.id, exercise.typeId, exercise.exerciseTypeId], "839");
}

export function hasExactResidentDayProduct(value: unknown): boolean {
  const row = record(value);
  const product = record(row?.product);
  return row !== null && exactId(
    [row.productId, row.subscriptionProductId, row.templateId, product?.id, product?.productId]
      .map(value => typeof value === "string" ? value.toLowerCase() : value),
    RESIDENCY_PRODUCT_ID,
  );
}

export function normalizeResidentDayQuote(value: unknown): ResidentDayQuote {
  const quote = record(value);
  if (quote?.state === "READY" && typeof quote.amountMinor === "number"
    && Number.isSafeInteger(quote.amountMinor) && quote.amountMinor >= 0 && quote.amountMinor <= 1_000_000
    && quote.included === (quote.amountMinor === 0)) {
    return { state: "READY", amountMinor: quote.amountMinor, included: quote.included };
  }
  return { state: "PENDING_CONFIRMATION" };
}

export function isResidentDayQuoteChanged(value: unknown): boolean {
  const error = record(value);
  return (record(error?.details)?.code ?? error?.code) === "RESIDENCY_7291_QUOTE_CHANGED";
}

export function matchesResidentDayConfirmation(
  value: unknown,
  expected: { exerciseId: string; clientSubscriptionId: string; operationId: string; amountMinor: number },
): boolean {
  const response = record(value);
  return response?.state === "CONFIRMED"
    && response.exerciseId === expected.exerciseId && response.clientSubscriptionId === expected.clientSubscriptionId
    && response.operationId === expected.operationId && response.toPayMinor === expected.amountMinor
    && response.subscriptionVisitCount === 0
    && typeof response.bookingId === "string" && response.bookingId.trim() !== ""
    && typeof response.transactionId === "string" && response.transactionId.trim() !== ""
    && (response.paid === true
      ? response.residency7291Settlement === true && response.paymentUrl == null
      : response.paid === false && response.residency7291Settlement === undefined && expected.amountMinor > 0);
}
