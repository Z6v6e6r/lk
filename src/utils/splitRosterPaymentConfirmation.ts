import { LEGACY_ROSTER_BRIDGE_ENABLED, MANAGED_GAME_LEVEL_ENABLED } from "../consts/legacyRosterBridge.ts";

const STORAGE_KEY = "padlhub.split-roster-payment-confirmations.v1";
const LEGACY_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const PAYMENT_REF_QUERY_KEY = "phPaymentRef";
export const SPLIT_JOIN_QUERY_KEY = "splitJoin";
export const SPLIT_ROSTER_PAYMENT_REF_QUERY_KEY = "phSplitRosterPaymentRef";
export const SPLIT_ROSTER_PAYMENT_HOLD_MESSAGE =
  "Статус исходной оплаты требует сверки. Повторно оплачивать участие не нужно.";

export interface PendingSplitRosterPaymentConfirmation {
  gameId: string;
  paymentRef: string;
  reservationId: string;
  operationType: "TRANSACTION" | "SUBSCRIPTION_BOOKING";
  operationId: string;
  bookingId: string;
  clientId: string | null;
  createdAt: string;
  idempotencyKey?: string;
}

function readAll(): Record<string, unknown> {
  if (typeof window === "undefined") return {};
  try {
    const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as Record<string, unknown>;
  } catch {
    return {};
  }
}

function writeAll(value: Record<string, unknown>): boolean {
  if (typeof window === "undefined") return false;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
    return true;
  } catch {
    // A blocked storage backend leaves the caller on the fail-closed recovery path.
    return false;
  }
}

export function savePendingSplitRosterPaymentConfirmation(
  value: PendingSplitRosterPaymentConfirmation,
): boolean {
  const paymentRef = value.paymentRef.trim();
  if (!paymentRef) return false;
  const records = readAll();
  if (Object.hasOwn(records, paymentRef)) return false;
  return writeAll({ ...records, [paymentRef]: { ...value, paymentRef } });
}

export function getPendingSplitRosterPaymentConfirmation(
  paymentRefRaw: string,
): PendingSplitRosterPaymentConfirmation | null {
  const paymentRef = paymentRefRaw.trim();
  if (!paymentRef) return null;
  const records = readAll();
  if (!Object.hasOwn(records, paymentRef)) return null;
  const value = records[paymentRef] as Partial<PendingSplitRosterPaymentConfirmation> | null;
  if (
    !value
    || typeof value.gameId !== "string"
    || value.paymentRef !== paymentRef
    || typeof value.reservationId !== "string"
    || !["TRANSACTION", "SUBSCRIPTION_BOOKING"].includes(String(value.operationType))
    || typeof value.operationId !== "string"
    || typeof value.bookingId !== "string"
    || !value.createdAt
    || !Number.isFinite(Date.parse(value.createdAt))
    || (!MANAGED_GAME_LEVEL_ENABLED && Date.now() - Date.parse(value.createdAt) > LEGACY_MAX_AGE_MS)
    || (value.idempotencyKey !== undefined && typeof value.idempotencyKey !== "string")
  ) return null;
  return value as PendingSplitRosterPaymentConfirmation;
}

// A return URL or a saved browser entry can only hold this reference away from
// payment writers. Neither proves admission or authorizes a confirmation.
function readLegacySplitJoinReturnRef(search: URLSearchParams): string | null {
  if (!LEGACY_ROSTER_BRIDGE_ENABLED || search.get(SPLIT_JOIN_QUERY_KEY) !== "paid") return null;
  return search.get(PAYMENT_REF_QUERY_KEY)?.trim() || null;
}

export function hasSavedSplitRosterPaymentRef(paymentRef: string): boolean {
  return Object.hasOwn(readAll(), paymentRef);
}

export function isRosterPaymentReturn(
  search = new URLSearchParams(typeof window === "undefined" ? "" : window.location.search),
): boolean {
  const paymentRef = search.get(PAYMENT_REF_QUERY_KEY)?.trim() || "";
  return search.has(SPLIT_ROSTER_PAYMENT_REF_QUERY_KEY)
    || Boolean(readLegacySplitJoinReturnRef(search))
    || (paymentRef !== "" && hasSavedSplitRosterPaymentRef(paymentRef));
}

export function shouldHoldSplitRosterPaymentReturn(
  search = new URLSearchParams(typeof window === "undefined" ? "" : window.location.search),
): boolean {
  return search.has(SPLIT_ROSTER_PAYMENT_REF_QUERY_KEY)
    || (MANAGED_GAME_LEVEL_ENABLED && isRosterPaymentReturn(search));
}

export function shouldHoldSplitRosterPaymentRef(paymentRefRaw: string): boolean {
  const paymentRef = paymentRefRaw.trim();
  if (!paymentRef) return false;
  const search = new URLSearchParams(typeof window === "undefined" ? "" : window.location?.search);
  return search.get(SPLIT_ROSTER_PAYMENT_REF_QUERY_KEY)?.trim() === paymentRef
    || readLegacySplitJoinReturnRef(search) === paymentRef
    || hasSavedSplitRosterPaymentRef(paymentRef);
}

export function setSplitRosterPaymentReturnRef(search: URLSearchParams, paymentRef: string): void {
  search.delete(PAYMENT_REF_QUERY_KEY);
  search.set(SPLIT_ROSTER_PAYMENT_REF_QUERY_KEY, paymentRef);
}

export function readCurrentGenericGamePaymentReturn(paymentRef: string): URL | null {
  if (typeof window === "undefined") return null;
  const url = new URL(window.location.href);
  return url.searchParams.get(PAYMENT_REF_QUERY_KEY)?.trim() === paymentRef
    && !isRosterPaymentReturn(url.searchParams) ? url : null;
}

export function removePendingSplitRosterPaymentConfirmation(paymentRefRaw: string): void {
  const paymentRef = paymentRefRaw.trim();
  if (!paymentRef) return;
  const records = readAll();
  if (!Object.hasOwn(records, paymentRef)) return;
  delete records[paymentRef];
  writeAll(records);
}
