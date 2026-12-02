import { sessionIdentityBinding } from "../utils/authSessionIdentity.ts";
import { isGroupSubscriptionDiscountQuote, type GroupSubscriptionDiscountQuote } from "../utils/groupSubscriptionDiscount.ts";
import { RESIDENCY_LIFECYCLE_PRODUCT_ID, type LifecycleOrder } from "./residencyLifecycleClient.ts";

const STORAGE_KEY = "padlhub_residency_training_sequence_v1";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const RESIDENCY_TRAINING_PRICE_MINOR = 79_000;
export const TRAINING_BANK_RETURN = "phResidencyLifecycleTrainingReturn";
export const TRAINING_BANK_TARGET = "lk1training";
export const RESIDENCY_TRAINING_RETURN = "phResidencyTraining";
export type TrainingTarget = { exerciseId: string; date: string; startsAt: number };
export type TrainingIntent = TrainingTarget & {
  id: string;
  owner: string;
  purchaseKey: string | null;
  orderId: string | null;
};

function validTarget(target: TrainingTarget): boolean {
  return typeof target.exerciseId === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(target.exerciseId)
    && !target.exerciseId.startsWith("demo-") && /^\d{4}-\d{2}-\d{2}$/.test(target.date)
    && Number.isSafeInteger(target.startsAt) && target.startsAt > 0;
}

export function readTrainingIntent(): TrainingIntent | null {
  try {
    const row = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || "null") as TrainingIntent | null;
    return row && UUID.test(row.id) && /^[a-f0-9]{64}$/.test(row.owner) && validTarget(row)
      && (row.purchaseKey === null || UUID.test(row.purchaseKey))
      && (row.orderId === null || (row.purchaseKey !== null && UUID.test(row.orderId))) ? row : null;
  } catch { return null; }
}

function persistTrainingIntent(intent: TrainingIntent): boolean {
  try {
    const raw = JSON.stringify(intent);
    sessionStorage.setItem(STORAGE_KEY, raw);
    return sessionStorage.getItem(STORAGE_KEY) === raw;
  } catch { return false; }
}

export function sameTraining(left: TrainingTarget, right: TrainingTarget): boolean {
  return left.exerciseId === right.exerciseId && left.date === right.date && left.startsAt === right.startsAt;
}

export async function ownsTrainingIntent(intent: TrainingIntent, readIdentity: () => string | null): Promise<boolean> {
  const identity = readIdentity();
  return Boolean(identity && await sessionIdentityBinding(intent.id, identity) === intent.owner
    && identity === readIdentity() && readTrainingIntent()?.id === intent.id);
}

export async function saveTrainingTarget(target: TrainingTarget, readIdentity: () => string | null): Promise<TrainingIntent | null> {
  const identity = readIdentity();
  if (!identity || !validTarget(target) || target.startsAt <= Date.now()) return null;
  const previous = readTrainingIntent();
  if (previous?.purchaseKey) {
    return await ownsTrainingIntent(previous, readIdentity) ? previous : null;
  }
  const id = crypto.randomUUID();
  const owner = await sessionIdentityBinding(id, identity);
  if (readIdentity() !== identity || readTrainingIntent()?.id !== previous?.id) return null;
  const intent = { ...target, id, owner, purchaseKey: null, orderId: null };
  return persistTrainingIntent(intent) ? intent : null;
}

export function claimTrainingPurchase(intent: TrainingIntent): TrainingIntent | null {
  const saved = readTrainingIntent();
  if (!saved || saved.id !== intent.id || saved.purchaseKey || saved.startsAt <= Date.now()) return null;
  const attempt = { ...saved, purchaseKey: crypto.randomUUID() };
  return persistTrainingIntent(attempt) ? attempt : null;
}

export function attachTrainingOrder(intent: TrainingIntent, orderId: string): TrainingIntent | null {
  const saved = readTrainingIntent();
  if (!saved?.purchaseKey || saved.id !== intent.id || saved.purchaseKey !== intent.purchaseKey
    || !UUID.test(orderId) || saved.orderId && saved.orderId !== orderId) return null;
  const bound = { ...saved, orderId };
  return persistTrainingIntent(bound) ? bound : null;
}

export function trainingOrderMatches(intent: TrainingIntent, order: LifecycleOrder): boolean {
  return (!intent.orderId || order.orderId === intent.orderId) && order.mode === "NEW"
    && order.product.productId === RESIDENCY_LIFECYCLE_PRODUCT_ID && order.product.termDays === 30
    && order.product.currency === "RUB" && order.pricing.currency === "RUB"
    && order.pricing.totalMinor === RESIDENCY_TRAINING_PRICE_MINOR
    && order.consent.productId === RESIDENCY_LIFECYCLE_PRODUCT_ID
    && order.consent.expectedTotalMinor === RESIDENCY_TRAINING_PRICE_MINOR;
}

export function activeTrainingOrder(intent: TrainingIntent, order: LifecycleOrder, now = Date.now()): boolean {
  const from = Date.parse(order.residency?.validFrom ?? "");
  const until = Date.parse(order.residency?.validUntil ?? "");
  const activated = Date.parse(order.updatedAt);
  return intent.orderId === order.orderId && trainingOrderMatches(intent, order) && !order.recovery.required
    && order.state === "ACTIVE" && order.payment.status === "PAID" && from <= now && now < until
    && activated >= from && activated <= now + 5_000 && intent.startsAt > now;
}

// #522 requires an event-bound quote issued after activation. In ordinary LK1 the
// subscription instance binds the quote to the purchase and the tariff ID to the event price.
export function matchReturnedTrainingQuote(
  rows: unknown, intent: TrainingIntent, order: LifecycleOrder, instanceId: string, actorClientId: string,
  tariffs: { id: string; cost: number | null; source: string }[], now = Date.now(),
): GroupSubscriptionDiscountQuote | null {
  if (!activeTrainingOrder(intent, order, now) || !Array.isArray(rows) || rows.length !== 1) return null;
  const quote: unknown = rows[0];
  const activationRead = Date.parse(order.updatedAt);
  return isGroupSubscriptionDiscountQuote(quote, intent.exerciseId, actorClientId, now)
    && quote.kind === "GROUP_TRAINING_SUBSCRIPTION_DISCOUNT_V1" && quote.discountPercent === 50
    && quote.subscriptionId === instanceId && Date.parse(quote.startsAt) === intent.startsAt
    && quote.evaluatedAt >= activationRead
    && quote.amountMinor === quote.basePriceMinor - Math.floor(quote.basePriceMinor / 2)
    && tariffs.some(tariff => tariff.source === "one-time" && tariff.id === quote.productId && tariff.cost === quote.basePriceMinor)
    ? quote : null;
}

export function trainingSequenceUrl(intent: TrainingIntent, destination: "purchase" | "group"): string {
  const query: Record<string, string> = destination === "purchase"
    ? { buyResidency: "lifecycle", [RESIDENCY_TRAINING_RETURN]: intent.id }
    : { exerciseId: intent.exerciseId, date: intent.date, [RESIDENCY_TRAINING_RETURN]: intent.id };
  return (destination === "purchase" ? "/lk_new?" : "/group?") + new URLSearchParams(query);
}
