import type { Subscription } from "../utils/apiClient";

export interface ActiveResidencyStatus {
  clientSubscriptionId: string;
  activeFrom: string;
  activeTo: string;
  checkedAt: string;
  validUntil: string;
}

function instant(value: unknown): number {
  if (typeof value !== "string") return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value ? time : NaN;
}

export function parseActiveResidencyStatus(value: unknown, subscriptionId: string, now = Date.now()): ActiveResidencyStatus | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const result = value as Partial<ActiveResidencyStatus>;
  const from = instant(result.activeFrom);
  const to = instant(result.activeTo);
  const checked = instant(result.checkedAt);
  const until = instant(result.validUntil);
  if (result.clientSubscriptionId !== subscriptionId || ![from, to, checked, until].every(Number.isFinite)
    || from > checked || checked >= until || until <= now || checked > now + 5_000 || until > to || until - checked > 30_000
    || ![30 * 86_400_000, 30 * 86_400_000 - 1].includes(to - from)) return null;
  return { clientSubscriptionId: subscriptionId,
    activeFrom: new Date(from).toISOString(), activeTo: new Date(to).toISOString(),
    checkedAt: new Date(checked).toISOString(), validUntil: new Date(until).toISOString() };
}

/** Overlay for the cards and their detail dialog only. The Viva record remains unchanged. */
export function residencyDisplaySubscription(
  subscription: Subscription, proof: ActiveResidencyStatus | undefined,
): Subscription {
  if (subscription.status !== "NEW" || !proof || proof.clientSubscriptionId !== subscription.subscriptionId) return subscription;
  return { ...subscription, name: "Резидентство ПадлхАБ", status: "ACTIVE",
    purchaseDate: proof.activeFrom, activationDate: proof.activeFrom, expirationDate: proof.activeTo };
}
