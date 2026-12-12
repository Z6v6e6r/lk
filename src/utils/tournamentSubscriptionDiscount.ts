import { isSubscriptionEventDiscountQuote, matchSubscriptionEventDiscount, type SubscriptionEventDiscountQuote } from "./groupSubscriptionDiscount.ts";
import type { TournamentVivaProduct } from "./tournamentSignupApi.ts";

export function isChildTournamentExercise(exercise: Record<string, unknown> | null | undefined): boolean {
  const direction = exercise?.direction ?? exercise?.exerciseDirection;
  const nested = direction && typeof direction === "object" ? direction as Record<string, unknown> : null;
  const value = nested ? nested.id ?? nested.directionId : direction;
  const directionId = value ?? exercise?.directionId ?? exercise?.exerciseDirectionId;
  return directionId === 7108 || directionId === "7108";
}

export function hasTournamentExerciseStarted(exercise: Record<string, unknown>, now = Date.now()): boolean {
  for (const value of [exercise.timeFrom, exercise.startsAt, exercise.startAt, exercise.fromTime]) {
    if (value == null) continue;
    if (typeof value !== "string") return false;
    const startsAt = Date.parse(value);
    if (!Number.isFinite(startsAt)) continue;
    // The preview uses the first parseable alias. Leave timestamps without an explicit
    // offset to the server so a browser in another time zone cannot close them early.
    return /T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(value.trim()) && startsAt <= now;
  }
  return false;
}

export interface TournamentSubscriptionDiscountQuote extends SubscriptionEventDiscountQuote {
  kind: "TOURNAMENT_SUBSCRIPTION_DISCOUNT_V1";
}

export function isTournamentSubscriptionDiscountQuote(
  value: unknown,
  exerciseId: string,
  actorClientId: string,
  now = Date.now(),
): value is TournamentSubscriptionDiscountQuote {
  return isSubscriptionEventDiscountQuote(value, "TOURNAMENT_SUBSCRIPTION_DISCOUNT_V1", exerciseId, actorClientId, now);
}

export function matchTournamentSubscriptionDiscount(
  quotes: TournamentSubscriptionDiscountQuote[],
  product: { id: string; cost: number | null; source: string },
): TournamentSubscriptionDiscountQuote | null {
  return matchSubscriptionEventDiscount(quotes, "TOURNAMENT_SUBSCRIPTION_DISCOUNT_V1", product);
}

export function buildTournamentSubscriptionDiscountProduct(
  quote: TournamentSubscriptionDiscountQuote,
): TournamentVivaProduct {
  return {
    id: quote.subscriptionId, name: quote.subscriptionName, source: "client-subscription", type: "SUBSCRIPTION",
    cost: quote.amountMinor, visitsTotal: null, raw: { clientSubscriptionId: quote.subscriptionId },
    lk1MoneyDiscountCandidate: true, tournamentDiscountQuote: quote,
  };
}
