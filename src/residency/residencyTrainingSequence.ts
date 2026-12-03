import { sessionIdentityBinding } from "../utils/authSessionIdentity.ts";
import { RESIDENCY_LIFECYCLE_PRODUCT_ID, type LifecycleActivityReturn, type LifecycleOrder, type LifecycleTrainingSelection } from "./residencyLifecycleClient.ts";

const STORAGE_KEY = "padlhub_residency_training_sequence_v1";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const RESIDENCY_TRAINING_PRICE_MINOR = 79_000;
export const RESIDENCY_ORDER_RETURN_PARAM = "phResidencyOrder";
export const TRAINING_BANK_RETURN = "phResidencyLifecycleTrainingReturn";
export const TRAINING_BANK_TARGET = "lk1training";
export const RESIDENCY_TRAINING_RETURN = "phResidencyTraining";
export type TrainingTarget = { exerciseId: string; date: string; startsAt: number };
type Attempt = {
  id: string;
  owner: string;
  purchaseKey: string | null;
  orderId: string | null;
};
export type TrainingIntent = TrainingTarget & Attempt;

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

export function trainingOrderMatches(intent: { orderId: string | null }, order: LifecycleOrder): boolean {
  return (!intent.orderId || order.orderId === intent.orderId) && order.mode === "NEW"
    && order.product.productId === RESIDENCY_LIFECYCLE_PRODUCT_ID && order.product.termDays === 30
    && order.product.currency === "RUB" && order.pricing.currency === "RUB"
    && order.pricing.totalMinor === RESIDENCY_TRAINING_PRICE_MINOR
    && order.consent.productId === RESIDENCY_LIFECYCLE_PRODUCT_ID
    && order.consent.expectedTotalMinor === RESIDENCY_TRAINING_PRICE_MINOR;
}

export function activeTrainingOrder(intent: { orderId: string | null; startsAt: number }, order: LifecycleOrder, now = Date.now()): boolean {
  const from = Date.parse(order.residency?.validFrom ?? "");
  const until = Date.parse(order.residency?.validUntil ?? "");
  const activated = Date.parse(order.updatedAt);
  return intent.orderId === order.orderId && trainingOrderMatches(intent, order) && !order.recovery.required
    && order.state === "ACTIVE" && order.payment.status === "PAID" && from <= now && now < until
    && activated >= from && activated <= now + 5_000 && intent.startsAt > now;
}

export function trainingSelection(target: TrainingTarget): LifecycleTrainingSelection {
  return { kind: "GROUP_TRAINING", exerciseId: target.exerciseId, startsAt: new Date(target.startsAt).toISOString() };
}

export function matchesTrainingSelection(target: TrainingTarget, selection: LifecycleTrainingSelection | null): boolean {
  return selection?.exerciseId === target.exerciseId && Date.parse(selection.startsAt) === target.startsAt;
}

export function trainingActivityReturnUrl(orderId: string, target: LifecycleTrainingSelection): string {
  const dateParts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date(target.startsAt));
  const values = Object.fromEntries(dateParts.map(part => [part.type, part.value]));
  const date = `${values.year}-${values.month}-${values.day}`;
  return `/group?${new URLSearchParams({ exerciseId: target.exerciseId, date, [RESIDENCY_TRAINING_RETURN]: orderId })}`;
}

export function validOrderReturnReference(value: string | undefined): value is string {
  return typeof value === "string" && UUID.test(value);
}

export function trainingSequenceUrl(intent: TrainingIntent, destination: "purchase" | "group"): string {
  const query: Record<string, string> = destination === "purchase"
    ? { buyResidency: "lifecycle", [RESIDENCY_TRAINING_RETURN]: intent.id }
    : { exerciseId: intent.exerciseId, date: intent.date, [RESIDENCY_TRAINING_RETURN]: intent.id };
  return (destination === "purchase" ? "/lk_new?" : "/group?") + new URLSearchParams(query);
}


type TrainingReturnAction =
  | { state: "receipt"; operationId: string }
  | { state: "quote" }
  | { state: "unavailable" };

export function resolveTrainingReturn(
  readback: LifecycleActivityReturn,
  { reference, exerciseId, target }: { reference: string; exerciseId: string; target: TrainingTarget | null },
  now = Date.now(),
): TrainingReturnAction {
  if (readback.order.orderId !== reference || readback.originalTarget.exerciseId !== exerciseId) {
    return { state: "unavailable" };
  }
  if (readback.groupOperationId) return { state: "receipt", operationId: readback.groupOperationId };
  if (target && readback.activeSubscriptionId && matchesTrainingSelection(target, readback.originalTarget)
    && activeTrainingOrder({ ...target, orderId: reference }, readback.order, now)) return { state: "quote" };
  return { state: "unavailable" };
}
