import { resolveSubscriptionCategoryDailyLimitPlanKey } from "./subscriptionCategoryDailyLimit.ts";
import type { SubscriptionEventDiscountQuote } from "./groupSubscriptionDiscount.ts";
import type { TournamentVivaProduct } from "./tournamentSignupApi.ts";

const RA_TRIAL_WEEK_PRODUCT_ID = "d91d1ddb-6837-4c21-b28f-57da9dae6c26";

type OfferSubscription = {
  status: string;
  name: string | null;
  productId?: string | null;
  raw?: unknown;
};

function isTrialWeek(subscription: OfferSubscription) {
  const raw = subscription.raw as { productId?: string; product?: { id?: string; name?: string } } | undefined;
  return [subscription.productId, raw?.productId, raw?.product?.id].includes(RA_TRIAL_WEEK_PRODUCT_ID)
    || [subscription.name, raw?.product?.name].some(name => typeof name === "string"
      && /^(?:ра|ra)\s+пробная\s+неделя$/i.test(name.trim()));
}

/** Marketing visibility only; booking prices and eligibility remain server-owned. */
export function hasGroupTrainingSubscription(subscriptions: OfferSubscription[]): boolean {
  return subscriptions.some(subscription => {
    const plan = resolveSubscriptionCategoryDailyLimitPlanKey(subscription);
    return subscription.status === "ACTIVE" && (plan === "ra" || plan === "academy" || isTrialWeek(subscription));
  });
}

/** Checkout availability and validated quotes can identify a plan missing from the profile list. */
export function hasGroupTrainingSubscriptionEvidence(
  products: TournamentVivaProduct[],
  quotes: SubscriptionEventDiscountQuote[],
): boolean {
  return hasGroupTrainingSubscription([
    ...products.filter(product => product.source === "client-subscription")
      .map(product => ({ ...product, status: "ACTIVE" })),
    ...quotes.filter(quote => quote.status === "AVAILABLE")
      .map(quote => ({ name: quote.subscriptionName, productId: quote.productId, status: "ACTIVE" })),
  ]);
}
