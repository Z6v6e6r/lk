import { RESIDENCY_PRODUCT_ID } from "../../residency/residencyPurchase.ts";
import type { Subscription } from "../../utils/apiClient";

export type ResidencyDisplay =
  | { state: "checking" | "unknown" }
  | { state: "active"; from: string; to: string };

// Names only select candidates. Only CUP can establish ownership, product and payment.
export function needsResidencyCheck(sub: Subscription, fallback?: string) {
  const row = sub as Subscription & {
    productId?: string; subscriptionProductId?: string; product?: { id?: string }; isFrozen?: boolean;
  };
  if ((row.status !== "NEW" && row.status !== "ACTIVE") ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(row.subscriptionId)) return false;
  const ids = [row.productId, row.subscriptionProductId, row.product?.id].filter(Boolean);
  return ids.length ? ids.includes(RESIDENCY_PRODUCT_ID)
    : /(^|[^а-яё])резидентство([^а-яё]|$)/i.test(row.name?.trim() || fallback || "");
}

function instant(value: unknown): number {
  if (typeof value !== "string") return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value ? ms : NaN;
}

export function paidResidencyDisplay(id: string, value: unknown, now: number): ResidencyDisplay {
  const proof = value as Record<string, unknown> | null;
  if (proof?.state === "ACTIVE" && proof.productId === RESIDENCY_PRODUCT_ID && proof.clientSubscriptionId === id) {
    const checked = instant(proof.checkedAt);
    const start = instant(proof.activeFrom);
    const end = instant(proof.activeTo);
    if (Math.abs(now - checked) < 120000 && start <= checked && checked < end &&
      start <= now && now < end && end - start === 30 * 86400000) {
      return { state: "active", from: new Date(start).toISOString(), to: new Date(end).toISOString() };
    }
  }
  return { state: "unknown" };
}

export function subscriptionView(sub: Subscription, display?: ResidencyDisplay) {
  if ((sub.status === "NEW" || sub.status === "ACTIVE") && display) {
    if (display.state === "active" && !sub.holdUntil && !(sub as Subscription & { isFrozen?: boolean }).isFrozen) {
      // The shared validity formatter reads a calendar date. Use Moscow time for both fields.
      const expiration = new Date(Date.parse(display.to) + 3 * 3600000).toISOString().slice(0, 10);
      return { active: true, label: "Активен", activation: display.from, expiration };
    }
    return { active: false, label: display.state === "checking" ? "Проверяем скидку…" : "Скидка не подтверждена",
      activation: null, expiration: null };
  }
  const active = sub.status === "ACTIVE";
  return { active, label: active ? "Активен" : sub.activationDate == null ? "Не активирован" : "Истёк",
    activation: sub.activationDate, expiration: sub.expirationDate };
}
