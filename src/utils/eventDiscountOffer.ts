import { RA_BOOST_PRODUCT_ID } from "../consts/subscriptionProductIds.ts";
import { TOURNAMENT_SUBSCRIPTION_PROMO_OFFERS } from "./tournamentSubscriptionCatalog.ts";
import type { SubscriptionResponse } from "./apiClient";
import { resolveExerciseCategoryFromValue } from "./exerciseCategory.ts";
import { isPartialSubscriptionEventDiscountQuote, type SubscriptionEventDiscountQuote } from "./groupSubscriptionDiscount.ts";
import { isProTraining } from "./proTrainingExclusion.ts";
import { resolveSubscriptionCategoryDailyLimitPlanKey, subscriptionPlanAllowsDailyLimitCategory } from "./subscriptionCategoryDailyLimit.ts";
import { isTopokratyExercise } from "./topokratyExclusion.ts";
import type { TournamentVivaCheckout } from "./tournamentSignupApi";

const finished = new Set(["EXPIRED", "FINISHED", "INACTIVE", "RETURNED", "CANCELLED", "CANCELED"]);

const raVariants = new Set<string>([
  RA_BOOST_PRODUCT_ID, TOURNAMENT_SUBSCRIPTION_PROMO_OFFERS["ra-promo"].productId,
  "d91d1ddb-6837-4c21-b28f-57da9dae6c26", // РА пробная неделя
]);

function isRa(item: { name: string | null; productId?: string; raw?: unknown }) {
  const raw = item.raw as { productId?: string; product?: { id?: string } } | undefined;
  return [item.productId, raw?.productId, raw?.product?.id].some(id => typeof id === "string" && raVariants.has(id.toLowerCase()))
    || resolveSubscriptionCategoryDailyLimitPlanKey(item) === "ra"
    || /(?:^|[^а-яёa-z])(?:ра|ra)(?:буст|boost|[^а-яёa-z]|$)/i.test(item.name || "");
}

// A filtered checkout cannot prove absence. Unknown states, including NEW,
// may represent a paid plan that is still being activated.
export function missingRa(page: SubscriptionResponse) {
  return page.last === true && page.first !== false && (page.number ?? 0) === 0
    && Array.isArray(page.content) && (page.totalElements ?? page.content.length) === page.content.length
    && page.content.every(item => item?.subscriptionId?.trim() && (finished.has(item.status)
      || (item.status === "ACTIVE" && item.name?.trim() && !isRa(item))));
}

// Display only. The caller supplies verified quotes and checks route-specific exclusions.
export function canCompareRa(checkout: TournamentVivaCheckout, quotes: SubscriptionEventDiscountQuote[]) {
  const category = resolveExerciseCategoryFromValue(checkout.exercise);
  if ((category !== "group_training" && category !== "tournament")
    || !subscriptionPlanAllowsDailyLimitCategory({ name: "РА" }, category)
    || isProTraining(checkout.exercise) || isTopokratyExercise(checkout.exercise)
    || !checkout.privateCatalogVerified || checkout.verifiedExerciseId !== checkout.exercise.id
    || checkout.customPricing || checkout.tariffErrors?.length || checkout.clientSubscriptions.some(isRa)
    || quotes.some(q => q.status !== "AVAILABLE" || q.amountMinor === 0 || isRa({ name: q.subscriptionName }))) return false;
  return quotes.some(q => q.kind === (category === "tournament"
    ? "TOURNAMENT_SUBSCRIPTION_DISCOUNT_V1" : "GROUP_TRAINING_SUBSCRIPTION_DISCOUNT_V1")
    && q.exerciseId === checkout.exercise.id && q.actorClientId === checkout.profile?.id
    && (q.discountPercent === 30 || q.discountPercent === 50) && !isPartialSubscriptionEventDiscountQuote(q)
    && q.amountMinor != null && q.amountMinor > 0 && q.amountMinor < q.basePriceMinor
    && checkout.oneTimes.some(product => product.id === q.productId && product.cost === q.basePriceMinor));
}
