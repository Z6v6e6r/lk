export const SPLIT_CASH_JOIN_GAME_QUERY_KEY = "splitCashJoinGame";

type SplitCashAttempt = { paymentRef: string; returnUrl: string | null };
const memory = new Map<string, SplitCashAttempt>();
const paymentRefPattern = /^[A-Za-z0-9._:-]{8,200}$/;

const keyForScope = (scope: readonly (string | null)[]) => `padlhub:split-cash:v1:${JSON.stringify(scope)}`;

export function findSplitCashAttempt(scope: readonly (string | null)[]): SplitCashAttempt | null {
  const key = keyForScope(scope);
  if (typeof window !== "undefined") {
    try {
      const stored = JSON.parse(window.localStorage.getItem(key) ?? "null") as SplitCashAttempt | null;
      if (stored && typeof stored.paymentRef === "string" && paymentRefPattern.test(stored.paymentRef)
        && (stored.returnUrl === null || typeof stored.returnUrl === "string")) return stored;
    } catch { /* Continue with the in-memory attempt when storage is unavailable. */ }
  }
  return memory.get(key) ?? null;
}

export function resolveSplitCashAttempt(
  scope: readonly (string | null)[],
  create: () => SplitCashAttempt,
): SplitCashAttempt {
  const existing = findSplitCashAttempt(scope);
  if (existing) return existing;
  const key = keyForScope(scope);
  const attempt = create();
  memory.set(key, attempt);
  if (typeof window !== "undefined") {
    try { window.localStorage.setItem(key, JSON.stringify(attempt)); } catch { /* Storage is optional. */ }
  }
  return attempt;
}

export function forgetSplitCashAttempt(scope: readonly (string | null)[], paymentRef: string): void {
  if (findSplitCashAttempt(scope)?.paymentRef !== paymentRef) return;
  const key = keyForScope(scope);
  memory.delete(key);
  if (typeof window !== "undefined") {
    try { window.localStorage.removeItem(key); } catch { /* Storage is optional. */ }
  }
}
