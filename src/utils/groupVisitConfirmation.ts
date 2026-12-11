import { isTournamentVivaBookingForExercise, isTournamentVivaBookingInactive } from "./tournamentVivaBookingIdentity.ts";

export type GroupVisit = { clientId: string; exerciseId: string; subscriptionId: string };

// A marker only suppresses repeat submissions. It never proves a booking or a payment.
const pending = new Map<string, string>();
const submitting = new Set<string>();

export function beginGroupVisit(clientId: string, exerciseId: string) {
  const key = visitKey(clientId, exerciseId);
  if (submitting.has(key)) return false;
  submitting.add(key);
  return true;
}

export function endGroupVisit(clientId: string, exerciseId: string) {
  submitting.delete(visitKey(clientId, exerciseId));
}

function visitKey(clientId: string, exerciseId: string) {
  return JSON.stringify(["lk-group-visit", clientId, exerciseId]);
}

export function rememberGroupVisit(visit: GroupVisit) {
  const key = visitKey(visit.clientId, visit.exerciseId);
  pending.set(key, visit.subscriptionId);
  try { sessionStorage.setItem(key, visit.subscriptionId); } catch { /* Embedded storage may be disabled. */ }
}

export function pendingGroupVisit(clientId: string, exerciseId: string): GroupVisit | null {
  const key = visitKey(clientId, exerciseId);
  let subscriptionId = pending.get(key);
  try { subscriptionId ||= sessionStorage.getItem(key) || undefined; } catch { /* Use memory. */ }
  return subscriptionId ? { clientId, exerciseId, subscriptionId } : null;
}

export function forgetGroupVisit(visit: GroupVisit) {
  const key = visitKey(visit.clientId, visit.exerciseId);
  if (pendingGroupVisit(visit.clientId, visit.exerciseId)?.subscriptionId !== visit.subscriptionId) return;
  pending.delete(key);
  try { sessionStorage.removeItem(key); } catch { /* Use memory. */ }
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

// Only call with the authenticated client's own current bookings after verifying the profile.
// Viva may omit the client on this endpoint. Any explicit identity must agree.
export function matchGroupVisit(rows: unknown[], visit: GroupVisit) {
  const matches = rows.filter(row => isTournamentVivaBookingForExercise(row, visit.exerciseId)
    && !isTournamentVivaBookingInactive(row));
  if (matches.length !== 1) return null;
  const row = record(matches[0]);
  const client = record(row.client);
  const exercise = record(row.exercise);
  const subscriptionIds = [row.clientSubscriptionId, row.subscriptionId, row.clientSubId,
    ...[row.clientSubscription, row.subscription, row.clientSub].flatMap(value => {
      const sub = record(value);
      return [sub.clientSubscriptionId, sub.subscriptionId, sub.id, sub.uuid];
    })].filter(id => id != null);
  if (!subscriptionIds.length || subscriptionIds.some(id => id !== visit.subscriptionId)
    || (row.id != null && row.bookingId != null && row.id !== row.bookingId)
    || [row, exercise].some(item => item.archived || item.cancellationDate || item.cancelledAt || item.canceledAt || item.isCanceled)
    || [row.clientId, client.id, client.clientId, row.playerId, row.userId].some(id => id != null && id !== visit.clientId)
    || [row.exerciseId, row.vivaExerciseId, exercise.id, exercise.uuid, exercise.exerciseId]
      .some(id => id != null && id !== visit.exerciseId)
    || row.inWaitlist || row.isWaitlist
    || row.paymentPending || row.paid === false || row.settled === false || row.inReserve
    || (row.toPayMinor != null && row.toPayMinor !== 0) || (row.toPay != null && row.toPay !== 0)
    || (row.paymentType && row.paymentType !== "SUBSCRIPTION")
    || [row.status, row.state, row.bookingStatus].some(status => status != null
      && !["ACTIVE", "BOOKED", "REGISTERED", "CONFIRMED", "PAID", "SUCCESS"].includes(String(status).toUpperCase()))
    || isTournamentVivaBookingInactive(exercise)) return null;
  const id = row.bookingId ?? row.id;
  return typeof id === "string" && id.trim() ? row : null;
}
