import type { SubscriptionPricePreview } from "../subscriptionPricePreview";

export function discountPercent(quote: SubscriptionPricePreview, duration: number) {
  const { basePriceMinor, amountMinor, paidMinutes } = quote;
  if (quote.state !== "available" || !quote.discounted || !basePriceMinor || !amountMinor
    || paidMinutes <= 0 || paidMinutes > duration) return null;

  // Included minutes aren't a percentage discount. Compare only the paid part of the slot.
  const paidBase = Math.floor(basePriceMinor * paidMinutes / duration);
  if (paidBase <= amountMinor) return null;
  const percent = Math.round((paidBase - amountMinor) * 100 / paidBase);
  return percent > 0 && percent < 100 && Math.floor(paidBase * percent / 100) === paidBase - amountMinor
    ? percent
    : null;
}

export function schedulePriceLabels(quotes: Record<string, SubscriptionPricePreview>, duration: number) {
  return Object.fromEntries(Object.entries(quotes).map(([id, quote]) => {
    const percent = discountPercent(quote, duration);
    const detail = percent ? `Скидка по подписке ${percent}%` : null;
    return [id, { ...quote, detail }];
  }));
}

export function hasScheduleDiscount(
  share: number | null,
  options: { subscriptionId: string }[],
  previews: Record<string, SubscriptionPricePreview>,
) {
  return share != null && options.some(({ subscriptionId }) => {
    const quote = previews[subscriptionId];
    return quote?.state === "available" && quote.discounted
      && quote.amountMinor != null && quote.amountMinor < Math.round(share * 100);
  });
}
