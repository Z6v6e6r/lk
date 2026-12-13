import { bookingStorefrontPath } from "../components/booking-storefront/bookingStorefrontRoute.ts";
import { subscriptionPriceSelectionKey, type SubscriptionPriceTarget } from "../components/games/subscriptionPricePreview.ts";
import { sessionIdentityBinding } from "../utils/authSessionIdentity.ts";
import { isGroupSubscriptionDiscountQuote, type GroupSubscriptionDiscountQuote } from "../utils/groupSubscriptionDiscount.ts";
import { RESIDENCY_LIFECYCLE_PRODUCT_ID, type LifecycleOrder, type LifecycleTrainingSelection } from "./residencyLifecycleClient.ts";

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
export type TrainingIntent = TrainingTarget & Attempt & { game?: never };
export type GameIntent = Attempt & { game: SubscriptionPriceTarget; basePriceMinor: number; binding: string; startsAt: number };
export type SequentialIntent = TrainingIntent | GameIntent;
export const RESIDENCY_GAME_RETURN = "phResidencyGame";
export const RESIDENCY_CREATE_ORDER_RETURN = "phResidencyCreateOrder";
export const GAME_BANK_TARGET = "lk1game";
export const GAME_BANK_RETURN = "phResidencyLifecycleGameReturn";
export const RESIDENCY_JOIN_ORDER_RETURN = "phResidencyJoinOrder";

export function joinOrderReturnUrl(orderId: string, gameId: string): string {
  const ref = new URLSearchParams({ [RESIDENCY_JOIN_ORDER_RETURN]: orderId });
  // Only legacy game keys outside the storefront's eventId contract need the old route.
  if (!/^[a-z0-9_-]{1,128}$/i.test(gameId) || gameId.startsWith("demo-")) {
    ref.set("joinGame", gameId);
    return "/game_join?" + ref;
  }
  return bookingStorefrontPath("game-join", gameId) + "&" + ref;
}

function validGameTarget(game: SubscriptionPriceTarget, basePriceMinor: number) {
  const id = (value: unknown) => typeof value === "string" && /^[a-z\d._:-]{1,200}$/i.test(value) && !value.startsWith("demo-");
  return game && typeof game.startsAt === "string" && Number.isFinite(Date.parse(game.startsAt))
    && [60, 90, 120].includes(game.durationMinutes) && Number.isSafeInteger(basePriceMinor) && basePriceMinor > 0
    && (game.targetKind === "EXISTING_GAME" ? id(game.gameId) : game.targetKind === "NEW_GAME"
      && id(game.slotId) && [game.stationId, game.roomId, game.masterServiceId].every(value => UUID.test(value))
      && [2, 4].includes(game.shareCount) && Array.isArray(game.subServiceIds) && game.subServiceIds.length > 0
      && game.subServiceIds.every(value => UUID.test(value)));
}

export function sameResidencyGame(intent: Pick<GameIntent, "game" | "basePriceMinor">, game: SubscriptionPriceTarget, basePriceMinor: number) {
  const original = intent.game;
  if (original.targetKind === "NEW_GAME" && game.targetKind === "NEW_GAME" && original.slotId !== game.slotId) {
    // normalizeMasterServiceTimeslot generates a list index when Viva omits its ID.
    // Only that index can change when another court disappears from the list.
    const indexed = (slot: typeof game) => {
      const prefix = slot.roomId + "-" + slot.startsAt.slice(11, 16) + "-";
      return slot.slotId.startsWith(prefix) && /^[1-9]\d*$/.test(slot.slotId.slice(prefix.length));
    };
    if (!indexed(original) || !indexed(game)) return false;
  }
  const left = original.targetKind === "NEW_GAME" ? { ...original, slotId: "" } : original;
  const right = game.targetKind === "NEW_GAME" ? { ...game, slotId: "" } : game;
  return intent.basePriceMinor === basePriceMinor
    && subscriptionPriceSelectionKey(left) === subscriptionPriceSelectionKey(right);
}

export function sequentialBankTarget(intent: SequentialIntent) {
  return intent.game ? GAME_BANK_TARGET : TRAINING_BANK_TARGET;
}

function validTarget(target: TrainingTarget): boolean {
  return typeof target.exerciseId === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(target.exerciseId)
    && !target.exerciseId.startsWith("demo-") && /^\d{4}-\d{2}-\d{2}$/.test(target.date)
    && Number.isSafeInteger(target.startsAt) && target.startsAt > 0;
}

export function readSequentialIntent(): SequentialIntent | null {
  try {
    const row = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || "null") as SequentialIntent | null;
    return row && UUID.test(row.id) && /^[a-f0-9]{64}$/.test(row.owner) && (row.game ? validGameTarget(row.game, row.basePriceMinor) && row.startsAt === Date.parse(row.game.startsAt) && typeof row.binding === "string" && row.binding.length > 0 : validTarget(row))
      && (row.purchaseKey === null || UUID.test(row.purchaseKey))
      && (row.orderId === null || (row.purchaseKey !== null && UUID.test(row.orderId))) ? row : null;
  } catch { return null; }
}

export function readTrainingIntent(): TrainingIntent | null {
  const intent = readSequentialIntent();
  return intent && !intent.game ? intent : null;
}

function persistTrainingIntent(intent: SequentialIntent): boolean {
  try {
    const raw = JSON.stringify(intent);
    sessionStorage.setItem(STORAGE_KEY, raw);
    return sessionStorage.getItem(STORAGE_KEY) === raw;
  } catch { return false; }
}

export function sameTraining(left: TrainingTarget, right: TrainingTarget): boolean {
  return left.exerciseId === right.exerciseId && left.date === right.date && left.startsAt === right.startsAt;
}

export async function ownsTrainingIntent(intent: SequentialIntent, readIdentity: () => string | null): Promise<boolean> {
  const identity = readIdentity();
  return Boolean(identity && await sessionIdentityBinding(intent.id, identity) === intent.owner
    && identity === readIdentity() && readSequentialIntent()?.id === intent.id);
}

export async function saveTrainingTarget(target: TrainingTarget, readIdentity: () => string | null): Promise<TrainingIntent | null> {
  const identity = readIdentity();
  if (!identity || !validTarget(target) || target.startsAt <= Date.now()) return null;
  const previous = readSequentialIntent();
  if (previous?.purchaseKey) {
    return !previous.game && await ownsTrainingIntent(previous, readIdentity) ? previous : null;
  }
  const id = crypto.randomUUID();
  const owner = await sessionIdentityBinding(id, identity);
  if (readIdentity() !== identity || readSequentialIntent()?.id !== previous?.id) return null;
  const intent = { ...target, id, owner, purchaseKey: null, orderId: null };
  return persistTrainingIntent(intent) ? intent : null;
}

export async function saveGameTarget(game: SubscriptionPriceTarget, basePriceMinor: number, binding: string, readIdentity: () => string | null): Promise<GameIntent | null> {
  const identity = readIdentity();
  const startsAt = Date.parse(game.startsAt);
  if (!identity || !binding || !validGameTarget(game, basePriceMinor) || startsAt <= Date.now()) return null;
  const previous = readSequentialIntent();
  if (previous?.purchaseKey) {
    return previous.game && previous.binding === binding && sameResidencyGame(previous, game, basePriceMinor)
      && await ownsTrainingIntent(previous, readIdentity) ? previous : null;
  }
  const id = crypto.randomUUID();
  const owner = await sessionIdentityBinding(id, identity);
  if (identity !== readIdentity() || readSequentialIntent()?.id !== previous?.id) return null;
  const intent = { id, owner, game, startsAt, basePriceMinor, binding, purchaseKey: null, orderId: null };
  return persistTrainingIntent(intent) ? intent : null;
}

export function claimTrainingPurchase(intent: SequentialIntent): SequentialIntent | null {
  const saved = readSequentialIntent();
  if (!saved || saved.id !== intent.id || saved.purchaseKey || saved.startsAt <= Date.now()) return null;
  const attempt = { ...saved, purchaseKey: crypto.randomUUID() };
  return persistTrainingIntent(attempt) ? attempt : null;
}

export function attachTrainingOrder(intent: SequentialIntent, orderId: string): SequentialIntent | null {
  const saved = readSequentialIntent();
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

// #522 requires an event-bound quote issued after activation. In ordinary LK1 the
// subscription instance binds the quote to the purchase and the tariff ID to the event price.
export function matchReturnedTrainingQuote(
  rows: unknown, intent: TrainingTarget & { orderId: string | null }, order: LifecycleOrder, instanceId: string, actorClientId: string,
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

export function sequentialPurchaseUrl(intent: SequentialIntent, returning = false): string {
  if (!intent.game) return trainingSequenceUrl(intent, returning ? "group" : "purchase");
  const params = new URLSearchParams({ [RESIDENCY_GAME_RETURN]: intent.id });
  if (!returning) {
    params.set("buyResidency", "lifecycle");
    return `/lk_new?${params}`;
  }
  if (intent.game.targetKind === "NEW_GAME") {
    const ref = intent.orderId ? new URLSearchParams({ [RESIDENCY_CREATE_ORDER_RETURN]: intent.orderId }) : params;
    return bookingStorefrontPath("game-booking") + "&" + ref;
  }
  if (intent.orderId) return joinOrderReturnUrl(intent.orderId, intent.game.gameId);
  params.set("joinGame", intent.game.gameId);
  return `/game_join?${params}`;
}
