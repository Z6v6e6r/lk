import type { SubscriptionPricePreview } from "./subscriptionPricePreview";
import { RESIDENCY_PRODUCT_ID } from "../../residency/residencyPurchase.ts";
import type { Subscription } from "../../utils/apiClient";

export type SplitGameSubscription = Subscription & { residencyGameCandidate?: true };

function declaredSplitProductIds(subscription: Subscription): Set<string> {
  const row = subscription as unknown as Record<string, unknown>;
  const records = [row, row.raw, row.subscription, row.clientSubscription, row.clientSub];
  const ids = records.flatMap(value => {
    if (!value || typeof value !== "object") return [];
    const record = value as Record<string, unknown>;
    const product = record.product as Record<string, unknown> | null | undefined;
    return [record.productId, record.subscriptionProductId, record.templateId, product?.id, product?.uuid, product?.productId];
  });
  return new Set(ids.filter((id): id is string => typeof id === "string" && Boolean(id.trim()))
    .map(id => id.trim().toLowerCase()));
}

export function excludeDeclaredResidencyFromVisitOptions(subscriptions: Subscription[]): Subscription[] {
  // A larger Viva page must not invalidate every option at the 20-id preview limit.
  return subscriptions.filter(subscription => !declaredSplitProductIds(subscription).has(RESIDENCY_PRODUCT_ID)).slice(0, 20);
}

/** Discover the money-discount option without changing the Viva visit filters. */
export async function includeResidencyGameSubscriptions(
  subscriptions: Subscription[],
  ordinary: Subscription[],
  resolveProductId: (id: string) => Promise<string | undefined>,
  isCurrent: () => boolean,
  { forJoin = false }: { forJoin?: boolean } = {},
): Promise<SplitGameSubscription[]> {
  const visitOptions = excludeDeclaredResidencyFromVisitOptions(ordinary);
  const ordinaryIds = new Set(visitOptions.map(subscription => subscription.subscriptionId));
  const extraCapacity = Math.max(0, 20 - ordinaryIds.size);
  const candidates = subscriptions.filter(subscription => {
    if (!extraCapacity && !ordinaryIds.has(subscription.subscriptionId)) return false;
    if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(subscription.subscriptionId)) return false;
    // NEW only requests a quote. CUP verifies the paid term again at checkout.
    const status = String(subscription.status || "").trim().toUpperCase();
    if (status !== "ACTIVE" && status !== "NEW") return false;
    if (forJoin && status === "NEW" && (subscription.activationDate != null
      || subscription.expirationDate != null || subscription.holdUntil)) return false;
    const ids = declaredSplitProductIds(subscription);
    return ids.size === 0 || (ids.size === 1 && ids.has(RESIDENCY_PRODUCT_ID));
  });
  const confirmed = new Map<string, SplitGameSubscription>();
  for (let offset = 0; offset < candidates.length && isCurrent(); offset += 4) {
    await Promise.all(candidates.slice(offset, offset + 4).map(async subscription => {
      const id = subscription.subscriptionId;
      try {
        // The authenticated lookup also seeds the server's instance-to-product mapping.
        if (await resolveProductId(id) === RESIDENCY_PRODUCT_ID) {
          confirmed.set(id, { ...subscription, name: subscription.name || "Резидентство ПадлхАБ", residencyGameCandidate: true });
        }
      } catch {
        // An unavailable discovery leaves the existing ordinary options usable.
      }
    }));
  }
  const existing = visitOptions.map(subscription => confirmed.get(subscription.subscriptionId) ?? subscription);
  const extra = candidates.flatMap(subscription => {
    const id = subscription.subscriptionId;
    const match = confirmed.get(id);
    if (!match || ordinaryIds.has(id)) return [];
    ordinaryIds.add(id);
    return [match];
  });
  // Preserve ordinary choices within the existing quote batch limit.
  return [...existing, ...extra.slice(0, extraCapacity)];
}

/** Only a complete server quote may distinguish overlapping purchases from an expired term. */
export function soleResidencyForGame(
  options: { subscriptionId: string; residencyGameCandidate?: boolean }[],
  quotes: Record<string, SubscriptionPricePreview>,
  share: number | null,
): string | null {
  if (!options.length || !share || !Number.isFinite(share)) return null;
  let selected: string | null = null;
  for (const { subscriptionId, residencyGameCandidate } of options) {
    const quote = quotes[subscriptionId];
    if (!residencyGameCandidate || !quote) return null;
    if (quote.state === "unavailable" && quote.outsideTerm) continue;
    if (options.length === 1 && (quote.appliedSubscriptionProductId !== RESIDENCY_PRODUCT_ID
      || quote.basePriceMinor !== Math.round(share * 100))) return null;
    if (selected || quote.state !== "available" || quote.confirmedSubscriptionId !== subscriptionId
      || (quote.appliedSubscriptionProductId != null && quote.appliedSubscriptionProductId !== RESIDENCY_PRODUCT_ID)
      || !quote.discounted || quote.amountMinor == null || quote.amountMinor <= 0
      || quote.amountMinor >= Math.round(share * 100)) return null;
    selected = subscriptionId;
  }
  return selected;
}
