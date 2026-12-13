// Shared, route-independent contract for the BOOKING V2 checkout adapters.
// Adapters only reshape data that the existing server handlers already own.
// They never calculate a discount, price, LEVEL decision or entitlement.

export type BookingRoute = "create" | "join" | "group" | "tournament";

export type BookingMethodKind = "one_time" | "subscription" | "pass";

export type BookingLevelStatus = "allowed" | "denied" | "unknown";

export interface BookingLevelDecision {
  status: BookingLevelStatus;
  reason: string | null;
}

export const UNKNOWN_LEVEL: BookingLevelDecision = { status: "unknown", reason: null };

export interface BookingMethod<TProduct> {
  key: string;
  route: BookingRoute;
  kind: BookingMethodKind;
  title: string;
  description: string;
  /** Integer minor units (kopecks) when the server returned a price. */
  amountMinor: number | null;
  /** Server-provided label, or a safe formatting of amountMinor. */
  amountLabel: string | null;
  selectable: boolean;
  unavailableReason: string | null;
  product: TProduct | null;
  level: BookingLevelDecision;
}

export function normalizeLevelDecision(level?: Partial<BookingLevelDecision> | null): BookingLevelDecision {
  const status = level?.status;
  if (status !== "allowed" && status !== "denied" && status !== "unknown") return UNKNOWN_LEVEL;
  const reason = typeof level?.reason === "string" && level.reason.trim() ? level.reason.trim() : null;
  return { status, reason: status === "denied" ? reason || "Запись недоступна по уровню." : null };
}

export function withLevel<TProduct>(method: BookingMethod<TProduct>, level: BookingLevelDecision): BookingMethod<TProduct> {
  if (level.status !== "denied") return { ...method, level };
  return {
    ...method,
    level,
    selectable: false,
    unavailableReason: level.reason || method.unavailableReason || "Запись недоступна по уровню.",
  };
}

export function stableMethodKey(parts: Array<string | number | null | undefined>): string {
  return parts.map(part => String(part ?? "")).join(":");
}

export function methodSignature<TProduct>(methods: BookingMethod<TProduct>[]): string {
  return methods.map(method => `${method.key}:${method.selectable ? "1" : "0"}:${method.amountMinor ?? ""}`).join("|");
}