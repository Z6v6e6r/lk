import { isSubscriptionEventDiscountQuote, matchSubscriptionEventDiscount, type SubscriptionEventDiscountQuote } from "./groupSubscriptionDiscount.ts";
import type { TournamentVivaProduct } from "./tournamentSignupApi.ts";

export function isChildTournamentExercise(exercise: Record<string, unknown> | null | undefined): boolean {
  const direction = exercise?.direction ?? exercise?.exerciseDirection;
  const nested = direction && typeof direction === "object" ? direction as Record<string, unknown> : null;
  const value = nested ? nested.id ?? nested.directionId : direction;
  const directionId = value ?? exercise?.directionId ?? exercise?.exerciseDirectionId;
  return directionId === 7108 || directionId === "7108";
}

export interface TournamentSubscriptionDiscountQuote extends SubscriptionEventDiscountQuote {
  kind: "TOURNAMENT_SUBSCRIPTION_DISCOUNT_V1";
  fprV5QuoteDigest?: string;
  fprV5OperationId?: string;
}

export function isTournamentSubscriptionDiscountQuote(
  value: unknown,
  exerciseId: string,
  actorClientId: string,
  now = Date.now(),
): value is TournamentSubscriptionDiscountQuote {
  if (!isSubscriptionEventDiscountQuote(value, "TOURNAMENT_SUBSCRIPTION_DISCOUNT_V1", exerciseId, actorClientId, now)) return false;
  const quote = value as TournamentSubscriptionDiscountQuote;
  if (quote.fprV5OperationId !== undefined && (typeof quote.fprV5OperationId !== "string"
    || !/^[A-Za-z0-9._:-]{1,200}$/.test(quote.fprV5OperationId) || !quote.fprV5QuoteDigest)) return false;
  return quote.fprV5QuoteDigest === undefined || (quote.discountPercent === 50
    && typeof quote.fprV5QuoteDigest === "string" && /^sha256:[a-f0-9]{64}$/.test(quote.fprV5QuoteDigest));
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
