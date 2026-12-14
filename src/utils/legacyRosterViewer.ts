// The symbol survives in-memory object spreads but is never serialized to a
// public game, localStorage or a PATCH. Only MY_ROSTER supplies these two IDs.
export const rosterViewer = Symbol("rosterViewer");
export type RosterViewer = {
  userId: string;
  clientId: string;
  waiting?: boolean;
  full?: boolean;
  dispatched?: {
    review?: boolean;
    offer?: boolean;
    reservationId: string;
    expiresAt: string;
    checkout?: {
      operationId: string;
      operationType: "TRANSACTION" | "SUBSCRIPTION_BOOKING";
      bookingId: string;
    };
  };
};

type Game = {
  [rosterViewer]?: RosterViewer;
  metadata?: unknown;
};

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

export function canonicalViewerId(game: Game | null, clientId: unknown) {
  const viewer = game?.[rosterViewer];
  return viewer && viewer.clientId === String(clientId ?? "").trim() ? viewer.userId : null;
}

export function liveReservations(game: Game | null, now = Date.now()) {
  const projection = record(game?.metadata) ? game.metadata.canonicalRosterProjection : null;
  const active = new Map<string, string>();
  if (!record(projection) || !record(projection.reservations) || !record(projection.reservationDeadlines)) return active;
  for (const [userId, id] of Object.entries(projection.reservations)) {
    const until = projection.reservationDeadlines[userId];
    if (typeof id === "string" && id && typeof until === "string" && Date.parse(until) > now) {
      active.set(userId, id);
    }
  }
  return active;
}

export function heldByOthers(game: Game | null, clientId: unknown, now = Date.now()) {
  const active = liveReservations(game, now);
  const own = canonicalViewerId(game, clientId);
  if (own) active.delete(own);
  const split = record(game?.metadata) ? game.metadata.splitPayment : null;
  if (record(split) && Array.isArray(split.payments)) {
    for (const payment of split.payments) {
      if (!record(payment) || !["PAID", "PAYMENT_PENDING", "PENDING"].includes(String(payment.status))) continue;
      if (payment.status !== "PAID" && Date.parse(String(payment.deadlineAt)) <= now) continue;
      for (const [userId, reservationId] of active) {
        if (payment.reservationId === reservationId || payment.clientId === userId) active.delete(userId);
      }
    }
  }
  return active.size;
}

export function viewerQueue(game: Game | null, clientId: unknown) {
  return canonicalViewerId(game, clientId) ? game?.[rosterViewer] : undefined;
}

export function seatOffer(game: Game | null, clientId: unknown) {
  const seat = viewerQueue(game, clientId)?.dispatched;
  return seat?.offer && !seat.review && Date.parse(seat.expiresAt) > Date.now() ? seat : null;
}

export function dispatchedSeat(game: Game | null, clientId: unknown) {
  const dispatched = game?.[rosterViewer]?.dispatched;
  if (!dispatched || dispatched.offer || !canonicalViewerId(game, clientId)) return null;
  return Date.parse(dispatched.expiresAt) > Date.now() ? dispatched : { ...dispatched, review: true };
}

export function parseDispatched(value: unknown): RosterViewer["dispatched"] {
  if (!record(value) || typeof value.reservationId !== "string" || !value.reservationId
    || typeof value.expiresAt !== "string" || !Number.isFinite(Date.parse(value.expiresAt))) return undefined;
  const seat = { reservationId: value.reservationId, expiresAt: value.expiresAt,
    ...(value.review === true ? { review: true } : value.offer === true ? { offer: true } : {}) };
  const c = value.checkout;
  if (!record(c) || typeof c.operationId !== "string" || !c.operationId
    || typeof c.bookingId !== "string" || !c.bookingId
    || (c.operationType !== "TRANSACTION" && c.operationType !== "SUBSCRIPTION_BOOKING")) return seat;
  return { ...seat, checkout: { operationId: c.operationId, operationType: c.operationType, bookingId: c.bookingId } };
}
