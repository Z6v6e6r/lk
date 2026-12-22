import type { PadelGamePlayer, PadelGameRecord } from "../../utils/apiClient";
import { projectPartnerVivaRoster } from "../../utils/partnerRosterProjection.ts";

// Only the payment confirmation command can change a pending schedule game.
// A conflict refresh may return the same version as a new object.
export function backgroundRosterWriteKey(
  game: Pick<PadelGameRecord, "id" | "metadata" | "status" | "revision" | "updatedAt">,
): string | null {
  if (game.metadata?.schedulePaymentVersion === 1 && game.status === "PAYMENT_PENDING") return null;
  return JSON.stringify([game.id, game.status, game.revision, game.updatedAt]);
}

type ComparableRosterPlayer = Pick<PadelGamePlayer, "id" | "phone" | "name"> | null | undefined;

export type RosterSyncLeaveEvent = {
  playerId: string | null;
  playerPhone: string | null;
  leftAt: string;
  reason: string | null;
  byId: string | null;
  byPhone: string | null;
  byName: string | null;
  playerName: string | null;
};

export type RosterSyncReconcileResult = {
  canSync: boolean;
  mergedCandidates: PadelGamePlayer[];
  nextLeaveEvents: RosterSyncLeaveEvent[];
  staleLeaveEventsRemoved: number;
  filteredSourcePlayersCount: number;
  staleSourcePlayersRemoved: number;
};

function normalizePhone(value: string | null | undefined): string | null {
  const digits = String(value || "").replace(/\D/g, "");
  if (!digits) return null;
  if (digits.length === 10) return `7${digits}`;
  if (digits.length === 11 && digits.startsWith("8")) return `7${digits.slice(1)}`;
  return digits;
}

function normalizeComparableId(value: unknown): string | null {
  const normalized = String(value || "").trim();
  if (!normalized) return null;
  return normalized.toLowerCase();
}

function normalizeComparableName(value: unknown): string | null {
  const normalized = String(value || "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return normalized || null;
}

function isGenericComparableName(value: string | null | undefined): boolean {
  const normalized = normalizeComparableName(value);
  if (!normalized) return true;
  return [
    "игрок",
    "организатор",
    "участник",
    "player",
    "participant",
    "organizer",
  ].includes(normalized);
}

export function playersShareRosterIdentity(
  left: ComparableRosterPlayer,
  right: ComparableRosterPlayer,
): boolean {
  if (!left || !right) return false;

  const leftId = normalizeComparableId(left.id);
  const rightId = normalizeComparableId(right.id);
  if (leftId && rightId && leftId === rightId) return true;

  const leftPhone = normalizePhone(left.phone);
  const rightPhone = normalizePhone(right.phone);
  if (leftPhone && rightPhone && leftPhone === rightPhone) return true;

  const leftName = normalizeComparableName(left.name);
  const rightName = normalizeComparableName(right.name);
  if (!leftName || !rightName || leftName !== rightName) return false;
  if (isGenericComparableName(leftName) || isGenericComparableName(rightName)) return false;

  if (leftId && rightId && leftId !== rightId) return false;
  if (leftPhone && rightPhone && leftPhone !== rightPhone) return false;

  const leftHasStrongIdentity = Boolean(leftId || leftPhone);
  const rightHasStrongIdentity = Boolean(rightId || rightPhone);
  if (!leftHasStrongIdentity || !rightHasStrongIdentity) return true;

  return !leftId || !rightId || !leftPhone || !rightPhone;
}

export function excludePlayersAlreadyInRoster(
  players: PadelGamePlayer[],
  roster: PadelGamePlayer[],
): PadelGamePlayer[] {
  return players.filter((player) => !roster.some((item) => playersShareRosterIdentity(item, player)));
}

function mergePlayer(existing: PadelGamePlayer, incoming: PadelGamePlayer): PadelGamePlayer {
  const existingId = normalizeComparableId(existing.id);
  const incomingId = normalizeComparableId(incoming.id);
  const existingPhone = normalizePhone(existing.phone);
  const incomingPhone = normalizePhone(incoming.phone);
  const sameComparableId = Boolean(existingId && incomingId && existingId === incomingId);

  return {
    ...existing,
    membershipId: existing.membershipId ?? incoming.membershipId,
    vivaBookingId: existing.vivaBookingId ?? incoming.vivaBookingId,
    membershipGeneration: existing.membershipGeneration ?? incoming.membershipGeneration,
    id: existing.id || incoming.id || null,
    name: isGenericComparableName(existing.name) && !isGenericComparableName(incoming.name)
      ? incoming.name
      : (existing.name || incoming.name || "Игрок"),
    phone: (
      incomingPhone
      && (!existingPhone || sameComparableId || (!existingId && incomingId))
    ) ? incoming.phone : (existing.phone || incoming.phone || null),
    photo: existing.photo || incoming.photo || null,
    rating: existing.rating || incoming.rating || null,
    ratingNumeric: existing.ratingNumeric ?? incoming.ratingNumeric ?? null,
    source: existing.source || incoming.source,
    status: existing.status || incoming.status,
  };
}

function dedupePlayers(players: PadelGamePlayer[]): PadelGamePlayer[] {
  type PlayerAggregate = {
    player: PadelGamePlayer;
    ids: Set<string>;
    phones: Set<string>;
    names: Set<string>;
  };

  const byId = new Map<string, PlayerAggregate>();
  const byPhone = new Map<string, PlayerAggregate>();
  const byName = new Map<string, PlayerAggregate>();
  const out: PlayerAggregate[] = [];

  players.forEach((player) => {
    const id = normalizeComparableId(player.id);
    const phone = normalizePhone(player.phone);
    const name = normalizeComparableName(player.name);
    const hasStrongIdentity = Boolean(id || phone);

    let aggregate: PlayerAggregate | undefined;
    if (id) aggregate = byId.get(id);
    if (!aggregate && phone) {
      const byPhoneCandidate = byPhone.get(phone);
      const hasConflictingStrongId = Boolean(
        byPhoneCandidate
        && id
        && byPhoneCandidate.ids.size > 0
        && !byPhoneCandidate.ids.has(id),
      );
      if (!hasConflictingStrongId) {
        aggregate = byPhoneCandidate;
      }
    }
    if (!aggregate && name && !isGenericComparableName(name)) {
      const byNameCandidate = byName.get(name);
      if (byNameCandidate) {
        const candidateHasStrongIdentity = byNameCandidate.ids.size > 0 || byNameCandidate.phones.size > 0;
        if (!candidateHasStrongIdentity || !hasStrongIdentity) {
          aggregate = byNameCandidate;
        }
      }
    }
    if (!aggregate) {
      aggregate = out.find((candidate) => playersShareRosterIdentity(candidate.player, player));
    }

    if (!aggregate) {
      aggregate = {
        player,
        ids: new Set<string>(),
        phones: new Set<string>(),
        names: new Set<string>(),
      };
      out.push(aggregate);
    } else {
      aggregate.player = mergePlayer(aggregate.player, player);
    }

    if (id) {
      aggregate.ids.add(id);
      byId.set(id, aggregate);
    }
    if (phone) {
      aggregate.phones.add(phone);
      byPhone.set(phone, aggregate);
    }
    if (name && !isGenericComparableName(name)) {
      aggregate.names.add(name);
      byName.set(name, aggregate);
    }
  });

  return out.map((aggregate) => aggregate.player);
}

export function reconcileRosterWithViva(params: {
  sourceParticipants: PadelGamePlayer[];
  vivaParticipants: PadelGamePlayer[];
  leaveEvents: RosterSyncLeaveEvent[];
  organizerPlayer?: ComparableRosterPlayer;
  authoritative?: boolean;
}): RosterSyncReconcileResult {
  const projection = projectPartnerVivaRoster(
    Array.isArray(params.sourceParticipants) ? params.sourceParticipants : [],
    Array.isArray(params.vivaParticipants) ? params.vivaParticipants : [],
  );
  const { sourceParticipants, vivaParticipants } = projection;
  const leaveEvents = Array.isArray(params.leaveEvents)
    ? params.leaveEvents
    : [];
  const organizerPlayer = params.organizerPlayer;
  const authoritative = params.authoritative === true;

  const vivaIds = new Set(
    vivaParticipants
      .map((player) => normalizeComparableId(player.id))
      .filter((value): value is string => Boolean(value)),
  );
  const vivaPhones = new Set(
    vivaParticipants
      .map((player) => normalizePhone(player.phone))
      .filter((value): value is string => Boolean(value)),
  );

  const nextLeaveEvents = leaveEvents.filter((event) => {
    if (!authoritative) return true;
    const leftId = normalizeComparableId(event.playerId);
    if (leftId && vivaIds.has(leftId)) return false;
    const leftPhone = normalizePhone(event.playerPhone);
    if (leftPhone && vivaPhones.has(leftPhone)) return false;
    return true;
  });

  const staleLeaveEventsRemoved = Math.max(0, leaveEvents.length - nextLeaveEvents.length);
  const activeLeaveIds = new Set(
    nextLeaveEvents
      .map((event) => normalizeComparableId(event.playerId))
      .filter((value): value is string => Boolean(value)),
  );
  const activeLeavePhones = new Set(
    nextLeaveEvents
      .map((event) => normalizePhone(event.playerPhone))
      .filter((value): value is string => Boolean(value)),
  );

  const filteredSourceParticipants = sourceParticipants.filter((player) => {
    const playerId = normalizeComparableId(player.id);
    if (playerId && activeLeaveIds.has(playerId)) return false;
    const playerPhone = normalizePhone(player.phone);
    if (playerPhone && activeLeavePhones.has(playerPhone)) return false;
    return true;
  });
  const nextSourceParticipants = filteredSourceParticipants.filter((player) => {
    const presentInViva = vivaParticipants.some((vivaPlayer) => playersShareRosterIdentity(vivaPlayer, player));
    if (presentInViva) return true;

    const source = String(player.source || "").trim().toUpperCase();
    if (source === "ORGANIZER" && organizerPlayer) {
      return playersShareRosterIdentity(organizerPlayer, player);
    }
    // Absence is meaningful only when the caller proves this is a fresh provider read.
    // Cached/stale rosters must never remove or resurrect a member.
    if (!authoritative) return true;
    if (source === "ADMIN" || source === "INVITE_LINK" || source === "VIVA") return false;
    return true;
  });
  const staleSourcePlayersRemoved = projection.removedTechnicalDuplicates
    + Math.max(0, filteredSourceParticipants.length - nextSourceParticipants.length);

  return {
    canSync: projection.canSync,
    mergedCandidates: dedupePlayers([...nextSourceParticipants, ...vivaParticipants]),
    nextLeaveEvents,
    staleLeaveEventsRemoved,
    filteredSourcePlayersCount: Math.max(0, sourceParticipants.length - filteredSourceParticipants.length),
    staleSourcePlayersRemoved,
  };
}

// Viva creates an ON_PLACE seat before it emits a card invoice. Attendance
// (visitConfirmed) is independent of payment and cannot prove either outcome.
export function splitRosterBookings(rows: unknown[], split: boolean, source: PadelGamePlayer[]) {
  const holds: { id: string; bookingId: string }[] = [];
  if (!split) return { rows, holds };
  const eligible = rows.filter(value => {
    if (!value || typeof value !== "object") return true;
    const row = value as Record<string, unknown>;
    const due = row.amountDue as Record<string, unknown> | null;
    if (row.isCancelled || row.cancelled || row.canceled || row.cancellationDate || row.cancelledAt) return true;
    const rawHold = row.paymentType === "ON_PLACE" && row.detailedPaymentType === "ON_PLACE"
      && !row.clientSubscriptionId && !row.clientOneTimeId && !row.freeVisitId
      && due?.state === "UNPAID" && due.paidKopecks === 0 && !row.settled && !row.paid && !row.isPaid;
    if (row.seatReserved !== true && !rawHold) return true;
    const bookingId = normalizeComparableId(row.id ?? row.bookingId);
    if (bookingId && source.some(p => p.source === "PARTNER_API" && p.vivaBookingId === bookingId)) {
      // The named partner binding, not the technical client, owns this seat.
      return true;
    }
    const id = normalizeComparableId((row.client as { id?: unknown } | null)?.id ?? row.clientId);
    if (id && bookingId && !holds.some(h => h.id === id)) holds.push({ id, bookingId });
    return false;
  });
  return { rows: eligible, holds };
}

export type SplitInvoiceHolds = ReturnType<typeof splitRosterBookings>["holds"];

export function hasUnpaidRosterEntry(holds: SplitInvoiceHolds, player: PadelGamePlayer) {
  return player.source === "ADMIN" && !player.membershipId && holds.some(hold =>
    hold.id === normalizeComparableId(player.id) && (!player.vivaBookingId || player.vivaBookingId === hold.bookingId));
}

// A resume click may only open the same, still pending bill. It never falls
// through to the code that would request a new booking.
export function heldInvoiceUrl(holds: SplitInvoiceHolds, actor: unknown,
  original: Record<string, unknown> | null, fresh: Record<string, unknown> | null) {
  const id = normalizeComparableId(actor);
  if (!id || !original || !fresh || !holds.some(h => h.id === id && h.bookingId === normalizeComparableId(fresh.bookingId))
    || original.status !== "PAYMENT_PENDING" || fresh.status !== original.status
    || normalizeComparableId(fresh.clientId) !== id
    || [fresh.paymentRef, fresh.transactionId].some(value => typeof value !== "string" || !value.trim())
    || typeof fresh.amountMinor !== "number" || !Number.isSafeInteger(fresh.amountMinor) || fresh.amountMinor <= 0
    || ["clientId", "paymentRef", "bookingId", "transactionId", "paymentUrl", "amountMinor"].some(k => original[k] !== fresh[k])
    || typeof fresh.paymentUrl !== "string" || !/^https:\/\/pay\.vivacrm\.ru\/[A-Za-z0-9_/?=&.%~-]+$/.test(fresh.paymentUrl)) return null;
  return fresh.paymentUrl;
}
