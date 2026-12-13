import type { BookingMethod } from "./BookingChoices";
import type { SubscriptionPricePreview } from "../games/subscriptionPricePreview";

export function money(minor: number) {
  return `${(minor / 100).toLocaleString("ru-RU", { maximumFractionDigits: 2 })} ₽`;
}

export function gameMethods(options: { subscriptionId: string; name: string; balanceLabel: string }[],
  prices: Record<string, SubscriptionPricePreview>, disabled: boolean, onJoin: (id: string) => void,
): BookingMethod[] {
  return options.map(option => {
    const price = prices[option.subscriptionId];
    const amount = price?.state === "available" && price.amountMinor !== null
      && Number.isSafeInteger(price.amountMinor) && price.amountMinor >= 0
      && (!price.confirmedSubscriptionId || price.confirmedSubscriptionId === option.subscriptionId)
      ? price.amountMinor : null;
    return {
      id: "subscription-" + option.subscriptionId,
      title: option.name,
      detail: [price?.detail, option.balanceLabel].filter(Boolean).join(" · "),
      value: amount === null ? price?.label || "Нужен расчёт" : amount === 0 ? "Бесплатно" : money(amount),
      original: amount !== null && price.basePriceMinor != null && price.basePriceMinor > amount
        ? money(price.basePriceMinor) : undefined,
      confirm: amount === null ? undefined : amount === 0 ? "Записаться бесплатно" : `Записаться за ${money(amount)}`,
      disabled: disabled || amount === null,
      run: () => onJoin(option.subscriptionId),
    };
  });
}

// These cards only open the existing storefront. An illustration is never a
// checkout quote and is never passed to a registration or payment callback.
export function storefrontMethods(service: "training" | "tournament" | "game", disabled: boolean,
  open: (url: string) => void, subscriptionUrl: string, residency: boolean, trainingBaseMinor?: number | null,
): BookingMethod[] {
  const offers: BookingMethod[] = [];
  if (residency) {
    const example = service === "training" && trainingBaseMinor && Number.isSafeInteger(trainingBaseMinor)
      && trainingBaseMinor > 0 && trainingBaseMinor % 2 === 0 ? money(trainingBaseMinor / 2) : null;
    offers.push({
      id: "offer-residency", offer: true, title: "С Резидентством", disabled,
      detail: service === "game" ? "Скидка на открытые игры" : "Скидка 50% при оформлении Резидентства",
      value: example ? example : service === "game" ? "−30%" : "−50%",
      confirm: "Посмотреть условия Резидентства", run: () => open("https://padlhub.ru/sub_hab"),
    });
  }
  offers.push({
    id: "offer-subscription", offer: true, disabled,
    title: service === "training" ? "Запись с подпиской от 0 ₽" : "Запись с подпиской",
    detail: service === "training" ? "РА" : service === "game" ? "Дружба · Дружба 2.0 · РА" : "РА",
    value: service === "training" ? "0 ₽" : "Тарифы",
    confirm: "Выбрать подписку", run: () => open(subscriptionUrl),
  });
  return offers;
}
