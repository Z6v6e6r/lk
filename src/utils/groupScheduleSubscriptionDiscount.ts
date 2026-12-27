import {
  isGroupSubscriptionDiscountQuote,
  matchGroupSubscriptionDiscount,
  type GroupSubscriptionQuote,
} from "./groupSubscriptionDiscount.ts";
import {
  buildTournamentSubscriptionDiscountProduct,
  isTournamentSubscriptionDiscountQuote,
  matchTournamentSubscriptionDiscount,
  type TournamentSubscriptionDiscountQuote,
} from "./tournamentSubscriptionDiscount.ts";
import type { TournamentVivaProduct } from "./tournamentSignupApi.ts";

export type GroupScheduleSubscriptionQuote = GroupSubscriptionQuote | TournamentSubscriptionDiscountQuote;

/** Corporate events and the Time for Friends league share the schedule UI with group training. */
export function isGroupScheduleTournament(value: { directionId: number | null; typeId: number | null } | null): boolean {
  return (value?.directionId === 6306 && value.typeId === 2349)
    || (value?.directionId === 5278 && value.typeId === 839)
    || (value?.directionId === 5280 && value.typeId === 1013);
}

/** Compatibility name for the original corporate tournament predicate. */
export function isPatriotsTournament(value: { directionId: number | null; typeId: number | null } | null): boolean {
  return value?.directionId === 6306 && value.typeId === 2349;
}

export function isGroupScheduleSubscriptionQuote(
  value: unknown,
  tournament: boolean,
  exerciseId: string,
  actorClientId: string,
  now = Date.now(),
): value is GroupScheduleSubscriptionQuote {
  return tournament
    ? isTournamentSubscriptionDiscountQuote(value, exerciseId, actorClientId, now)
    : isGroupSubscriptionDiscountQuote(value, exerciseId, actorClientId, now);
}

export function matchGroupScheduleSubscriptionDiscount(
  quotes: GroupScheduleSubscriptionQuote[],
  product: { id: string; cost: number | null; source: string },
  tournament: boolean,
  directionId: number | null,
): GroupScheduleSubscriptionQuote | null {
  return tournament
    ? matchTournamentSubscriptionDiscount(quotes.filter((q): q is TournamentSubscriptionDiscountQuote =>
      q.kind === "TOURNAMENT_SUBSCRIPTION_DISCOUNT_V1" && q.discountPercent > 0
      && q.amountMinor !== null && q.amountMinor < q.basePriceMinor), product)
    : matchGroupSubscriptionDiscount(quotes.filter(q => q.kind !== "TOURNAMENT_SUBSCRIPTION_DISCOUNT_V1"), product, directionId);
}

export function buildGroupScheduleSubscriptionDiscountProduct(quote: GroupScheduleSubscriptionQuote): TournamentVivaProduct {
  if (quote.kind === "TOURNAMENT_SUBSCRIPTION_DISCOUNT_V1") return buildTournamentSubscriptionDiscountProduct(quote);
  return {
    id: quote.subscriptionId, name: quote.subscriptionName, source: "client-subscription", type: "SUBSCRIPTION",
    cost: quote.amountMinor, visitsTotal: null, raw: { clientSubscriptionId: quote.subscriptionId },
    lk1MoneyDiscountCandidate: true, groupDiscountQuote: quote,
  };
}

export function hasGroupTrainingStarted(timeFrom: string | null | undefined, now = Date.now()) {
  return Boolean(timeFrom && Date.parse(timeFrom) <= now);
}

export function isStartedGroupPreview(error: { status: number | null; raw?: unknown } | null | undefined) {
  const raw = error?.raw as { error?: { code?: string; details?: { reason?: string } } } | undefined;
  return (error?.status === 409 && raw?.error?.code === "GROUP_TRAINING_ALREADY_STARTED")
    || (error?.status === 503 && raw?.error?.code === "GROUP_DISCOUNT_TARGET_UNRESOLVED"
      && raw.error.details?.reason === "target_not_future");
}
