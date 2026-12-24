import { RA_BOOST_PRODUCT_ID } from "../consts/subscriptionProductIds.ts";
import { TOURNAMENT_SUBSCRIPTION_DIRECT_PRODUCT_IDS, TOURNAMENT_SUBSCRIPTION_PROMO_OFFERS } from "./tournamentSubscriptionCatalog.ts";
import type { SubscriptionResponse } from "./apiClient";
import { resolveExerciseCategoryFromValue } from "./exerciseCategory.ts";
import { isPartialSubscriptionEventDiscountQuote, type SubscriptionEventDiscountQuote } from "./groupSubscriptionDiscount.ts";
import { isExpertTraining } from "./proTrainingExclusion.ts";
import { resolveSubscriptionCategoryDailyLimitPlanKey, subscriptionPlanAllowsDailyLimitCategory } from "./subscriptionCategoryDailyLimit.ts";
import { isTopokratyExercise } from "./topokratyExclusion.ts";
import type { TournamentVivaCheckout } from "./tournamentSignupApi";

const finished = new Set(["EXPIRED", "FINISHED", "INACTIVE", "RETURNED", "CANCELLED", "CANCELED"]);

const raVariants = new Set<string>([
  TOURNAMENT_SUBSCRIPTION_DIRECT_PRODUCT_IDS.ra, RA_BOOST_PRODUCT_ID, TOURNAMENT_SUBSCRIPTION_PROMO_OFFERS["ra-promo"].productId,
  "d91d1ddb-6837-4c21-b28f-57da9dae6c26", // РА пробная неделя
]);

type Plan = { name: string | null; raw?: unknown };

function isRa(item: Plan) {
  const hasRaId = (value: unknown) => {
    const row = value as { productId?: unknown; templateId?: unknown; subscriptionProductId?: unknown;
      product?: { id?: unknown; uuid?: unknown; productId?: unknown } } | undefined;
    return [row?.productId, row?.templateId, row?.subscriptionProductId,
      row?.product?.id, row?.product?.uuid, row?.product?.productId]
      .some(id => typeof id === "string" && raVariants.has(id.trim().toLowerCase()));
  };
  return hasRaId(item) || hasRaId(item.raw)
    || resolveSubscriptionCategoryDailyLimitPlanKey(item) === "ra"
    || /(?:^|[^а-яёa-z])(?:ра|ra)(?:буст|boost|[^а-яёa-z]|$)/i.test(item.name || "");
}

export function isRaName(name: string) {
  return isRa({ name });
}

// null means RA is owned or the inventory is unsafe to use. Only unmatched
// instance IDs need a name lookup, never the entire profile.
export function unresolvedPlanIds(page: SubscriptionResponse): string[] | null {
  if (page.last !== true || page.first === false || (page.number ?? 0) !== 0
    || !Array.isArray(page.content) || (page.totalElements ?? page.content.length) !== page.content.length) return null;
  const unresolved: string[] = [];
  for (const item of page.content) {
    if (!item?.subscriptionId?.trim()) return null;
    if (finished.has(item.status)) continue;
    if (isRa(item)) return null;
    if (!item.name?.trim() && !resolveSubscriptionCategoryDailyLimitPlanKey(item)) unresolved.push(item.subscriptionId);
  }
  return unresolved;
}

// A validated event quote identifies the exact subscription even when Viva
// omits its display name. The quote productId is the event tariff, not the plan.
export function remainingPlanIds(unresolved: string[] | null, verified: SubscriptionEventDiscountQuote[]) {
  if (unresolved === null || verified.some(q => isRaName(q.subscriptionName))) return null;
  return unresolved.filter(id => !verified.some(q => q.status === "AVAILABLE"
    && q.subscriptionId === id && q.subscriptionName?.trim()));
}

// Display only. The caller supplies verified quotes and checks route-specific exclusions.
export function canCompareRa(checkout: TournamentVivaCheckout, quotes: SubscriptionEventDiscountQuote[]) {
  const category = resolveExerciseCategoryFromValue(checkout.exercise);
  if ((category !== "group_training" && category !== "tournament")
    || !subscriptionPlanAllowsDailyLimitCategory({ name: "РА" }, category)
    || isExpertTraining(checkout.exercise) || isTopokratyExercise(checkout.exercise)
    || !checkout.privateCatalogVerified || checkout.verifiedExerciseId !== checkout.exercise.id
    || checkout.customPricing || checkout.tariffErrors?.length || checkout.clientSubscriptions.some(isRa)
    || quotes.some(q => !["AVAILABLE", "LIMIT_USED", "UNAVAILABLE"].includes(q.status)
      || (q.status === "AVAILABLE" && q.amountMinor === 0) || isRa({ name: q.subscriptionName }))) return false;
  return quotes.some(q => q.status === "AVAILABLE" && q.kind === (category === "tournament"
    ? "TOURNAMENT_SUBSCRIPTION_DISCOUNT_V1" : "GROUP_TRAINING_SUBSCRIPTION_DISCOUNT_V1")
    && q.exerciseId === checkout.exercise.id && q.actorClientId === checkout.profile?.id
    && (q.discountPercent === 30 || q.discountPercent === 50) && !isPartialSubscriptionEventDiscountQuote(q)
    && q.amountMinor != null && q.amountMinor > 0 && q.amountMinor < q.basePriceMinor
    && checkout.oneTimes.some(product => product.id === q.productId && product.cost === q.basePriceMinor));
}
