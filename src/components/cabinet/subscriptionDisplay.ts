import type { Subscription } from "../../utils/apiClient";
import { RESIDENCY_PRODUCT_ID } from "../../residency/residencyPurchase.ts";

type DisplayRow = Pick<Subscription, "name" | "status" | "activationDate" | "holdUntil"> & {
  productId?: string;
  subscriptionProductId?: string;
  templateId?: string;
  product?: { id?: string; uuid?: string; productId?: string };
  isFrozen?: boolean;
  frozenUntil?: string;
};

// Presentation only. Never change the provider row used for quotes, passes or bookings.
export function cabinetSubscriptionDisplay(sub: DisplayRow, resolvedName: string) {
  const ids = [sub.productId, sub.subscriptionProductId, sub.templateId,
    sub.product?.id, sub.product?.uuid, sub.product?.productId].filter(id => id != null);
  const residency = ids.length > 0
    ? ids.every(id => typeof id === "string" && id.trim().toLowerCase() === RESIDENCY_PRODUCT_ID)
    : /^резидентство(?:\s+падлхаб)?$/iu.test(sub.name?.trim() || resolvedName.trim());
  const fromPurchase = residency && (sub.status === "NEW" || sub.status === "ACTIVE")
    && !sub.holdUntil && !sub.frozenUntil && !sub.isFrozen;
  const active = sub.status === "ACTIVE" || fromPurchase;
  return {
    active,
    fromPurchase,
    status: active ? "Активен" : sub.activationDate == null ? "Не активирован" : "Истёк",
  };
}
