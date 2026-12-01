import { isResidencyCandidate, RESIDENCY_CARRIER_PRODUCT_ID } from "../../residency/residencyCandidate.ts";
import type { Subscription } from "../../utils/apiClient";
import type { SubscriptionPricePreview } from "./subscriptionPricePreview.ts";

export type GameSubscription = Subscription & { residencyCandidate?: true };
const instanceId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function includeResidencyGameCandidates(
  eligible: Subscription[], owned: readonly Subscription[],
): GameSubscription[] {
  const ordinary = eligible.filter(subscription => !isResidencyCandidate(subscription));
  const used = new Set(ordinary.map(subscription => subscription.subscriptionId));
  const candidates: GameSubscription[] = [];
  for (const subscription of owned) {
    const id = subscription.subscriptionId;
    if (ordinary.length + candidates.length >= 20) break;
    if (!instanceId.test(id) || used.has(id) || !isResidencyCandidate(subscription)) continue;
    candidates.push({ ...subscription, name: "Резидентство ПадлхАБ", residencyCandidate: true });
    used.add(id);
  }
  return [...ordinary, ...candidates];
}

export function confirmedResidencyGameOptions<T extends { subscriptionId: string; residencyCandidate?: true }>(
  options: readonly T[], quotes: Record<string, SubscriptionPricePreview>,
): T[] {
  return options.filter(option => {
    if (!option.residencyCandidate) return true;
    const quote = quotes[option.subscriptionId];
    return quote?.state === "available" && quote.confirmedSubscriptionId === option.subscriptionId
      && quote.appliedSubscriptionProductId === RESIDENCY_CARRIER_PRODUCT_ID && quote.discounted;
  });
}
