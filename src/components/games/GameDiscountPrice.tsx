import { discountPercent } from "./schedule/priceLabels";
import type { SubscriptionPricePreview } from "./subscriptionPricePreview";

export function GameDiscountPrice({ name, quote, duration, ordinary, minimum }: {
  name: string;
  quote: SubscriptionPricePreview;
  duration: number;
  ordinary: string;
  minimum?: boolean;
}) {
  if (quote.state !== "available" || quote.amountMinor == null) return null;
  const percent = quote.amountMinor === 0 ? 100 : discountPercent(quote, duration);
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
