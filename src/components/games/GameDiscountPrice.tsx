import { discountPercent } from "./schedule/priceLabels";
import type { SubscriptionPricePreview } from "./subscriptionPricePreview";

export function GameDiscountPrice({ name, quote, duration, ordinaryMinor, minimum }: {
  name: string;
  quote: SubscriptionPricePreview;
  duration: number;
  ordinaryMinor: number;
  minimum?: boolean;
}) {
  if (quote.state !== "available" || quote.amountMinor == null) return null;
  const ordinary = (ordinaryMinor / 100).toLocaleString("ru-RU") + " ₽";
  // A tariff rate cannot describe a comparison against a different promotional share.
  const rate = quote.basePriceMinor === ordinaryMinor ? discountPercent(quote, duration) : null;
  const percent = quote.amountMinor === 0 ? 100 : rate;
  return (
    <span className="game-discount-price">
      <strong>{percent ? `Ваша скидка ${percent}%` : "Ваша цена"}</strong>
      <span>{name}</span>
      <strong className="game-discount-amount">
        {minimum && "от "}{(quote.amountMinor / 100).toLocaleString("ru-RU")} ₽
      </strong>
      <del className="game-payment-choice-price--discounted" aria-label={`Обычная цена ${ordinary}`}>{ordinary}</del>
    </span>
  );
}
