// A missing receipt is not a rejection. Keep the event blocked across a
// remount in this tab, including a switch to the ordinary checkout.
const pending = new Set<string>();
const key = (owner: string, exercise: string) => JSON.stringify(["lk-booking-attempt", owner, exercise]);

export function unresolvedBooking(owner: string, exercise: string) {
  const id = key(owner, exercise);
  if (pending.has(id)) return true;
  try { return sessionStorage.getItem(id) === "1"; } catch { return false; }
}

export function markBooking(owner: string, exercise: string, uncertain: boolean) {
  const id = key(owner, exercise);
  if (uncertain) pending.add(id);
  else pending.delete(id);
  try {
    if (uncertain) sessionStorage.setItem(id, "1");
    else sessionStorage.removeItem(id);
  } catch { /* The in-memory guard remains active. */ }
}

export function uncertainBooking(result: {data?: unknown; error?: {raw?: unknown} | null; status?: number | null; pendingVisit?: unknown}) {
  if (result.pendingVisit) return false; // The existing visit reconciler owns this attempt.
  const raw = result.error?.raw;
  if (raw && typeof raw === "object" && "outcome" in raw && raw.outcome === "UNKNOWN") return true;
  return !result.data && (!result.status || result.status >= 500 || result.status === 202 || result.status === 408);
}
