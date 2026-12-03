import type { SplitSequentialQuote } from "../../utils/apiClient.ts";
import { RESIDENCY_LIFECYCLE_PRODUCT_ID, type LifecycleOrder } from "../../residency/residencyLifecycleClient.ts";
import { activeTrainingOrder, sameResidencyGame, type GameIntent } from "../../residency/residencyTrainingSequence.ts";
import { subscriptionPricePreview, subscriptionPriceSelectionKey, type SubscriptionPriceQuote, type SubscriptionPriceTarget } from "./subscriptionPricePreview.ts";
import type { LifecycleJoinSelection } from "../../residency/residencyLifecycleClient.ts";

type RestoredJoin = Pick<GameIntent, "id" | "orderId" | "startsAt" | "basePriceMinor"> & { game: LifecycleJoinSelection; binding: null };
type RestoredGameIntent = Pick<GameIntent, "game" | "binding" | "basePriceMinor" | "orderId" | "startsAt" | "id">;
export type VerifiedGamePurchase = { intent: GameIntent | RestoredGameIntent | RestoredJoin; order: LifecycleOrder;
  activeSubscriptionId: string; restoredIdentity?: string };

export function verifiedGamePurchase(intent: GameIntent | RestoredGameIntent | RestoredJoin, reference: string, read: {
  order: LifecycleOrder; activeSubscriptionId: string | null;
}, now = Date.now()): VerifiedGamePurchase | null {
  return intent.id === reference && read.activeSubscriptionId && activeTrainingOrder(intent, read.order, now)
    ? { intent, order: read.order, activeSubscriptionId: read.activeSubscriptionId } : null;
}

export function returnedGameQuote(purchase: VerifiedGamePurchase, target: SubscriptionPriceTarget, basePriceMinor: number,
  response: { quotes: SubscriptionPriceQuote[]; serverTimeMs: number }, elapsedMs: number) {
  const { intent, order, activeSubscriptionId } = purchase;
  if ((intent.binding !== null && !sameResidencyGame(intent, target, basePriceMinor))
    || (intent.binding === null && (basePriceMinor !== intent.basePriceMinor
      || subscriptionPriceSelectionKey(intent.game) !== subscriptionPriceSelectionKey(target)))
    || !Array.isArray(response.quotes)
    || response.quotes.length !== 1 || !Number.isSafeInteger(response.serverTimeMs) || response.serverTimeMs <= 0
    || !Number.isFinite(elapsedMs) || elapsedMs < 0) return null;
  const quote = response.quotes[0];
  if (!quote || quote.evaluatedAt < Date.parse(order.updatedAt) || quote.evaluatedAt > response.serverTimeMs + 5000
    || !Number.isSafeInteger(basePriceMinor) || basePriceMinor <= 0
    || quote.basePriceMinor !== basePriceMinor
    || (quote.appliedSubscriptionProductId && quote.appliedSubscriptionProductId !== RESIDENCY_LIFECYCLE_PRODUCT_ID)
    || quote.amountMinor !== basePriceMinor - Math.floor(basePriceMinor * 30 / 100)) return null;
  const preview = subscriptionPricePreview({
    quotes: [quote], now: response.serverTimeMs + elapsedMs, loading: false,
    selectionKey: subscriptionPriceSelectionKey(target), durationMinutes: target.durationMinutes,
    subscriptionIds: [activeSubscriptionId],
  });
  return preview.state === "available" ? quote : null;
}

export function splitSequentialQuote(quote: SubscriptionPriceQuote, target: SubscriptionPriceTarget): SplitSequentialQuote | null {
  if (quote.selectionKey !== subscriptionPriceSelectionKey(target)
    || quote.amountMinor === null || !Number.isSafeInteger(quote.amountMinor)) return null;
  return { amountMinor: quote.amountMinor, basePriceMinor: quote.basePriceMinor,
    startsAt: target.startsAt, durationMinutes: target.durationMinutes };
}

/** The native game quote divides the exact court price before rounding to minor units. */
export function gameShareMinor(totalRubles: number | null, shareCount: number): number | null {
  const amount = totalRubles === null ? 0 : Math.round(totalRubles / shareCount * 100);
  return Number.isSafeInteger(amount) && amount > 0 && amount <= 1_000_000 ? amount : null;
}

/** Supported subset of the provider price contract with a single selected service. */
export function readExactSelectedServicePrice(payload: unknown, serviceIds: string[]): number | null {
  if (serviceIds.length !== 1 || !payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const row = payload as Record<string, unknown>;
  for (const key of ["data", "payload", "result", "pricing"]) {
    if (row[key] !== undefined) return readExactSelectedServicePrice(row[key], serviceIds);
  }
  const item = row[serviceIds[0]] ?? row;
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  const fields = ["appliedValueFrom", "appliedValue", "appliedAmount", "price", "cost", "amount", "fullPrice", "total", "value", "finalPrice", "from", "valueFrom"];
  const amounts = fields.flatMap(key => {
    const value = (item as Record<string, unknown>)[key];
    if (typeof value !== "number" && typeof value !== "string") return [];
    const amount = typeof value === "string" && value.trim() ? Number(value) : value;
    return typeof amount === "number" && Number.isFinite(amount) ? [amount] : [];
  });
  return amounts.length > 0 && amounts[0] > 0 && amounts.every(amount => amount === amounts[0]) ? amounts[0] : null;
}
