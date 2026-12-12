import { isSubscriptionEventDiscountQuote, matchSubscriptionEventDiscount, type SubscriptionEventDiscountQuote } from "./groupSubscriptionDiscount.ts";
import type { TournamentVivaProduct } from "./tournamentSignupApi.ts";

// Viva sends the direction on the exercise. CUP can also carry it in a snapshot or gameId.
export function oneTimeTournamentDirection(exercise: unknown, tournament?: unknown): 7108 | 7583 | null {
  const record = (value: unknown) => value && typeof value === "object"
    ? value as Record<string, unknown> : null;
  const summary = record(tournament);
  for (const row of [record(record(exercise)?.exercise), record(exercise), record(summary?.exercise), record(summary?.sourceTournamentSnapshot),
    record(record(summary?.details)?.exercise), summary]) {
    if (!row) continue;
    const direction = row.direction ?? row.exerciseDirection;
    const nested = record(direction);
    const ids = [nested ? nested.id ?? nested.uuid ?? nested.value ?? nested.directionId : direction,
      row.directionId, row.exerciseDirectionId, row.vivaDirectionId,
      String(row.exerciseTypeId) === "839" ? row.gameId : null];
    for (const id of ids) {
      if (typeof id !== "string" && typeof id !== "number") continue;
      const value = String(id).trim();
      if (value === "7583") return 7583;
      if (value === "7108") return 7108;
      if (/^[1-9]\d*$/.test(value)) return null;
    }
  }
  return null;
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
