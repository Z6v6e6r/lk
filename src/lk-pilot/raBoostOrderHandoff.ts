import type { CheckoutProduct } from "./checkoutSequence";

const key = "lk-pilot-ra-boost-order";
const maxAgeMs = 30 * 60_000;
export const isRaBoostOrderId = (value: unknown): value is string => typeof value === "string"
  && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[a-f0-9]{12}$/i.test(value);

type Intent = { scope: string; targetKey: string; product: CheckoutProduct };
type Handoff = Intent & { startedAt: number; orderId?: string };

function readHandoff(): Handoff | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? "null");
    const age = Date.now() - value?.startedAt;
    return Number.isSafeInteger(value?.startedAt) && age >= 0 && age < maxAgeMs ? value : null;
  } catch { return null; }
}

function matches(saved: Handoff | null, intent: Intent) {
  return saved?.scope === intent.scope && saved?.targetKey === intent.targetKey
    && saved?.product?.id === intent.product.id && saved.product.amountMinor === intent.product.amountMinor
    && saved.product.durationDays === intent.product.durationDays;
}

export function resumeRaBoostOrder(scope: string, targetKey: string): Intent | null {
  const saved = readHandoff();
  return saved?.scope === scope && saved?.targetKey === targetKey && isRaBoostOrderId(saved.orderId)
    && isRaBoostOrderId(saved.product?.id)
    && Number.isSafeInteger(saved.product.amountMinor) && saved.product.amountMinor > 0
    && Number.isSafeInteger(saved.product.durationDays) && saved.product.durationDays > 0
    ? { scope, targetKey, product: { ...saved.product, name: "РАбуста" } } : null;
}

export function readRaBoostOrderId(intent: Intent): string | null {
  const saved = readHandoff();
  return saved && matches(saved, intent) && isRaBoostOrderId(saved.orderId) ? saved.orderId : null;
}

export function attachRaBoostVivaOrder(intent: Intent, orderId: string): boolean {
  if (!isRaBoostOrderId(orderId)) return false;
  try {
    const saved = readHandoff();
    if (matches(saved, intent) && saved?.orderId && saved.orderId !== orderId) return false;
    sessionStorage.setItem(key, JSON.stringify({ ...intent, orderId, startedAt: Date.now() }));
    return readRaBoostOrderId(intent) === orderId;
  } catch { return false; }
}

export function forgetRaBoostVivaOrder(intent: Intent) {
  try {
    if (matches(readHandoff(), intent)) sessionStorage.removeItem(key);
  } catch { /* Recording another order still requires usable session storage. */ }
}
