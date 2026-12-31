import { gameSubscriptions, privateGameNotice, restrictPrivateJoin } from "./privateGameAccess";
import { listenForResidency } from "../../residency/activationRefresh";
import { membershipLevel } from "./membershipLevel";
import { zavidovoPeriod, ZAVIDOVO_NOTICE, ZAVIDOVO_UNCONFIRMED, ZAVIDOVO_CLOSED } from "../../utils/zavidovoBooking";
import { SplitSeatRecovery, SplitOffer } from "./SplitSeatRecovery";
import { canonicalViewerId, heldByOthers, liveReservations, dispatchedSeat, seatOffer, viewerQueue } from "../../utils/legacyRosterViewer";
import { resolveSplitPaymentOccupancy } from "./splitPaymentOccupancy";
import type { OfferCheck } from "./GamePaymentMatrix";
import { JoinPaymentMatrix } from "./JoinPaymentMatrix";
import joinSkin from "./booking-join.css?inline";
import { EventAllowedLevel } from "../UI/EventAllowedLevel";
import { useLevelOnboardingGate } from "../onboarding/useLevelOnboardingGate";
import { createJoinSubscriptionPriceTarget } from "./subscriptionPricePreview";
import { useSubscriptionPricePreview } from "./useSubscriptionPricePreview";
import { JoinSubscriptionOptions } from "./JoinSubscriptionOptions";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  apiCreatePadelSplitParticipantPayment,
  apiCommandPadelGameRoster,
  apiConfirmPadelGameRosterPayment,
  apiLeavePadelGameAsCurrentUser,
  apiFetchPadelGameRecord,
  apiFetchPadelSplitPaymentPromoConfig,
  apiFetchTournamentParticipants,
  apiFetchProfile,
  apiFetchSubscriptioName,
  apiUpdatePadelGameRecord,
  type PadelGamePlayer,
  type PadelGameRecord,
  type PadelSplitPaymentPromoConfig,
  type Subscription,
  type UserProfileType,
} from "../../utils/apiClient";
import { CABINET_URL, CLUB_ON_SITE_BOOKING, LEGACY_ROSTER_BRIDGE_ENABLED } from "../../consts/api_config";
import { JOIN_CHANGED, newSplitJoinError } from "./splitJoinPayment";
import {
  excludePlayersAlreadyInRoster,
  playersShareRosterIdentity,
  backgroundRosterWriteKey,
  reconcileRosterWithViva,
  splitRosterBookings,
  hasUnpaidRosterEntry,
  heldInvoiceUrl,
  type SplitInvoiceHolds,
  type RosterSyncLeaveEvent,
} from "./rosterSyncReconcile";
import {
  CUSTOM_FIELD_IDS,
  getCustomFieldValue,
  getLetterGrade,
  parseNumericLevel,
} from "../../utils/customFields";
import { PAYMENT_REF_QUERY_KEY } from "../../utils/paymentSync";
import {
  getPendingSplitRosterPaymentConfirmation,
  removePendingSplitRosterPaymentConfirmation,
  savePendingSplitRosterPaymentConfirmation,
} from "../../utils/splitRosterPaymentConfirmation";
import { appendCurrentAuthModeToNavigableUrl } from "../../utils/authMode";
import { readAuthToken } from "../../utils/authTokenStorage";
import { pushCabinetFlashNotice } from "../../utils/cabinetFlashNotice";
import {
  formatSubscriptionDecisionPresentation,
  resolveSubscriptionDecisionPresentation,
} from "../../utils/subscriptionDecisionUi";
import {
  buildSplitComparableIdSet,
  filterSplitCategoryCompatibleSubscriptions,
} from "./splitSubscriptionAvailability";
import { excludeDeclaredResidencyFromVisitOptions } from "./residencyGameDiscovery";
import { discoverResidencyGameSubscriptions, fetchJoinSubscriptions } from "./residencyGameSubscriptions";
import { shouldSkipRecentSplitGameRosterSync } from "./recentPaidGameStability";
import {
  resolveSubscriptionCategoryDailyLimitErrorMessage,
} from "../../utils/subscriptionCategoryDailyLimit";
import { resolveSplitPromoShareAmount } from "./splitPromoPricing";
import {
  hasCanonicalSplitSharePrice,
  resolveSplitDisplayShareAmount,
  resolveSplitJoinShareCount,
} from "./splitOrdinaryPricing";
import { useSplitOrdinaryPrice } from "./useSplitOrdinaryPrice";
import { createLocalMembershipId } from "./localMembershipGeneration";
import {
  SubscriptionUsageShadowPanel,
  useSubscriptionUsageShadow,
} from "../subscriptions/SubscriptionUsageShadowPanel";

type JoinDecision = "JOINED" | "WAITLIST" | "DECLINED" | "NONE";

interface GameJoinPageProps {
  gameId: string;
  cabinetUrl?: string | null;
}

const DEFAULT_CABINET_URL = CABINET_URL;
const DEFAULT_MAX_PLAYERS = 4;
const DEFAULT_SINGLES_MAX_PLAYERS = 2;
const SPLIT_PARTICIPANT_PAYMENT_DEADLINE_MINUTES = 20;
const SPLIT_OPEN_GAME_EXERCISE_TYPE_ID = 1613;
const SPLIT_OPEN_GAME_DIRECTION_ID = 4588;
const OPEN_GAME_QUERY_KEY = "openGameId";
const SPLIT_JOIN_QUERY_KEY = "splitJoin";
const SPLIT_PAYMENT_MODE_QUERY_KEY = "splitPaymentMode";
const SELF_REMOVE_SUCCESS_NOTICE = "Вы вышли из игры. 1 посещение вернули в абонемент.";
const SELF_REMOVE_PENDING_NOTICE =
  "Бронирование отменено, обновляем состав игры. Это может занять несколько минут.";

type SplitJoinSubscriptionOption = {
  subscriptionId: string;
  name: string;
  balanceLabel: string;
  residencyGameCandidate?: boolean;
};

function formatSplitJoinSubscriptionBalance(subscription: Subscription): string {
  const parts: string[] = [];
  if (Number.isFinite(subscription.visitsLeft)) {
    parts.push(`Осталось ${Math.max(0, Math.floor(subscription.visitsLeft as number))} занятий`);
  } else if (Number.isFinite(subscription.availableMinutes)) {
    parts.push(`Осталось ${Math.max(0, Math.floor(subscription.availableMinutes as number))} минут`);
  }
  const expirationDate = String(subscription.expirationDate || "").trim();
  if (expirationDate) {
    const parsed = new Date(`${expirationDate.slice(0, 10)}T00:00:00`);
    if (!Number.isNaN(parsed.getTime())) {
      parts.push(`до ${parsed.toLocaleDateString("ru-RU")}`);
    }
  }
  return parts.join(" · ") || "срок и остаток уточняются";
}

function parseSplitPaymentMode(
  value: string | null | undefined,
): "subscription" | "one_time" | null {
  const normalized = String(value || "").trim().toLowerCase();
  if (normalized === "subscription") return "subscription";
  if (normalized === "one_time") return "one_time";
  return null;
}

function normalizePhone(value: string | null | undefined): string | null {
  const digits = String(value || "").replace(/\D/g, "");
  if (!digits) return null;
  if (digits.length === 10) return `7${digits}`;
  if (digits.length === 11 && digits.startsWith("8")) return `7${digits.slice(1)}`;
  return digits;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Number(value.trim().replace(",", "."));
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function normalizeComparableId(value: unknown): string | null {
  if (typeof value === "string") {
    const normalized = value.trim();
    return normalized || null;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(Math.trunc(value));
  }
  return null;
}

function parseBookingIdsFromUnknown(value: unknown): string[] {
  if (Array.isArray(value)) {
    return Array.from(new Set(
      value
        .map((item) => normalizeComparableId(item))
        .filter((item): item is string => Boolean(item)),
    ));
  }
  if (typeof value === "string") {
    return Array.from(new Set(
      value
        .split(",")
        .map((item) => normalizeComparableId(item))
        .filter((item): item is string => Boolean(item)),
    ));
  }
  return [];
}

function isSinglesFormat(value: unknown): boolean {
  const normalized = String(value || "").trim().toLowerCase();
  return normalized === "singles"
    || normalized.includes("1x1")
    || normalized.includes("1х1")
    || normalized.includes("1 на 1");
}

function isSinglesCourtName(value: unknown): boolean {
  return /сингл|single|1\s*[xх]\s*1|1\s*на\s*1/i.test(String(value || ""));
}

function isSinglesGame(game: PadelGameRecord): boolean {
  const metadata = isRecord(game.metadata) ? game.metadata : null;
  if (isSinglesFormat(metadata?.gameFormat ?? metadata?.format)) return true;
  const splitPayment = resolveSplitPaymentMetadata(game);
  const splitShareCount = toFiniteNumber(splitPayment?.shareCount);
  if (splitShareCount === 2) return true;
  return [
    game.booking?.roomName,
    metadata?.roomName,
    metadata?.courtName,
    metadata?.courtTitle,
  ].some((value) => isSinglesCourtName(value));
}

function isSplitPaymentInactiveStatus(statusRaw: unknown): boolean {
  const status = String(statusRaw || "").trim().toUpperCase();
  if (!status) return false;
  const inactiveMarkers = [
    "CANCEL",
    "DECLIN",
    "FAIL",
    "ERROR",
    "EXPIRE",
    "REFUND",
    "REJECT",
    "VOID",
    "CLOSE",
    "ARCHIVE",
  ];
  return inactiveMarkers.some((marker) => status.includes(marker));
}

function parseIsoTimestamp(value: unknown): number | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const ts = Date.parse(value);
  return Number.isFinite(ts) ? ts : null;
}

function resolveSplitPaymentItemDeadlineAt(
  item: Record<string, unknown>,
  splitPayment: Record<string, unknown> | null,
): string | null {
  const directDeadline = typeof item.deadlineAt === "string" ? item.deadlineAt : null;
  if (directDeadline && directDeadline.trim()) return directDeadline.trim();
  const directExpires = typeof item.expiresAt === "string" ? item.expiresAt : null;
  if (directExpires && directExpires.trim()) return directExpires.trim();
  const splitDeadline = typeof splitPayment?.deadlineAt === "string" ? splitPayment.deadlineAt : null;
  if (splitDeadline && splitDeadline.trim()) return splitDeadline.trim();
  return null;
}

function isSplitPaymentPendingExpired(
  item: Record<string, unknown>,
  splitPayment: Record<string, unknown> | null,
  nowTs = Date.now(),
): boolean {
  const status = String(item.status || "").trim().toUpperCase();
  if (status !== "PAYMENT_PENDING") return false;
  const deadlineTs = parseIsoTimestamp(resolveSplitPaymentItemDeadlineAt(item, splitPayment));
  return deadlineTs != null && nowTs >= deadlineTs;
}

function resolveSplitPaymentJoinDecision(statusRaw: unknown): JoinDecision {
  const status = String(statusRaw || "").trim().toUpperCase();
  if (!status) return "WAITLIST";
  if (
    (status.includes("PAID") && !status.includes("UNPAID"))
    || status.includes("JOIN")
    || status.includes("CONFIRM")
    || status.includes("SUCCESS")
    || status.includes("COMPLETE")
  ) {
    return "JOINED";
  }
  return "WAITLIST";
}

function playerMatchesProfileIdentity(
  player: PadelGamePlayer | null | undefined,
  profileId: string | null,
  profilePhone: string | null,
): boolean {
  if (!player) return false;
  const playerId = normalizeComparableId(player.id);
  if (profileId && playerId && profileId === playerId) return true;
  const playerPhone = normalizePhone(player.phone);
  if (profilePhone && playerPhone && profilePhone === playerPhone) return true;
  return false;
}

function toDateLabel(dateValue: string | null | undefined): string {
  if (!dateValue) return "Дата не указана";
  const parsed = new Date(`${dateValue}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return "Дата не указана";
  return parsed.toLocaleDateString("ru-RU", {
    weekday: "long",
    day: "2-digit",
    month: "long",
  });
}

function formatPrice(value: number): string {
  return value.toLocaleString("ru-RU");
}

function dedupePlayers(players: PadelGamePlayer[]): PadelGamePlayer[] {
  const map = new Map<string, PadelGamePlayer>();
  players.forEach((player, index) => {
    const phoneKey = normalizePhone(player.phone);
    const idKey = player.id?.trim() || "";
    const key = phoneKey || idKey || `idx-${index}`;
    map.set(key, player);
  });
  return Array.from(map.values());
}

function removePlayer(players: PadelGamePlayer[], phoneNorm: string, userId: string | null): PadelGamePlayer[] {
  const normalizedUserId = normalizeComparableId(userId);
  return players.filter((player) => {
    const playerPhone = normalizePhone(player.phone);
    if (playerPhone && playerPhone === phoneNorm) return false;
    const playerId = normalizeComparableId(player.id);
    if (normalizedUserId && playerId && playerId === normalizedUserId) return false;
    return true;
  });
}

function buildMyPlayer(profile: UserProfileType, game: PadelGameRecord): PadelGamePlayer {
  const fullName = [profile.firstName, profile.lastName].filter(Boolean).join(" ").trim();
  const explicitGrade = profile.level?.rating ?? getCustomFieldValue(profile, CUSTOM_FIELD_IDS.lkPadelLevel);
  const numeric = profile.level?.ratingNumeric ?? parseNumericLevel(getCustomFieldValue(profile, CUSTOM_FIELD_IDS.lkPadelLevelNumeric));

  return {
    id: profile.id ?? null,
    name: fullName || "Игрок",
    phone: profile.phone ?? null,
    photo: profile.photo ?? null,
    ...membershipLevel(profile.id, game, {
      rating: explicitGrade ?? (numeric != null ? getLetterGrade(numeric) : null),
      ratingNumeric: numeric,
    }),
    source: "INVITE_LINK",
    status: "CONFIRMED",
  };
}

function resolveMyDecision(game: PadelGameRecord | null, profile: UserProfileType | null): JoinDecision {
  if (!game || !profile) return "NONE";
  const myPhone = normalizePhone(profile.phone);
  const myId = normalizeComparableId(profile.id);
  if (!myPhone && !myId) return "NONE";

  const own = canonicalViewerId(game, profile.id);
  const inParticipants = (game.participants ?? []).some(
    (player) => Boolean(own && player.id === own) || playerMatchesProfileIdentity(player, myId, myPhone),
  );
  if (inParticipants) return "JOINED";

  const inWaitlist = viewerQueue(game, profile.id)?.waiting ?? (game.waitlist ?? []).some(
    (player) => Boolean(own && player.id === own) || playerMatchesProfileIdentity(player, myId, myPhone),
  );
  if (inWaitlist) return "WAITLIST";

  const splitPayment = resolveSplitPaymentMetadata(game);
  const splitPayments = Array.isArray(splitPayment?.payments) ? splitPayment.payments : [];
  for (const item of splitPayments) {
    if (!isRecord(item)) continue;
    if (isSplitPaymentPendingExpired(item, splitPayment)) continue;
    const itemId = normalizeComparableId(item.clientId);
    const itemPhone = normalizePhone(
      typeof item.phoneNorm === "string"
        ? item.phoneNorm
        : (typeof item.phone === "string" ? item.phone : null),
    );
    const matchesById = Boolean(myId && itemId && myId === itemId);
    const matchesByPhone = Boolean(myPhone && itemPhone && myPhone === itemPhone);
    if (!matchesById && !matchesByPhone) continue;
    if (isSplitPaymentInactiveStatus(item.status)) continue;
    return resolveSplitPaymentJoinDecision(item.status);
  }

  const metadata = game.metadata;
  if (myPhone && isRecord(metadata) && isRecord(metadata.joinResponses) && isRecord(metadata.joinResponses[myPhone])) {
    const status = String((metadata.joinResponses[myPhone] as Record<string, unknown>).status || "").toUpperCase();
    if (status.includes("DECLIN")) return "DECLINED";
  }

  return "NONE";
}

function resolveCanonicalReservationId(
  game: PadelGameRecord,
  profile: UserProfileType,
): string | null {
  const own = canonicalViewerId(game, profile.id);
  return seatOffer(game, profile.id)?.reservationId ?? (own ? liveReservations(game).get(own) ?? null : null);
}

function resolveMaxPlayers(game: PadelGameRecord): number {
  if (isSinglesGame(game)) return DEFAULT_SINGLES_MAX_PLAYERS;

  const inviteLimit = game.invite?.maxPlayers;
  if (typeof inviteLimit === "number" && Number.isFinite(inviteLimit) && inviteLimit > 0) {
    return Math.floor(inviteLimit);
  }

  const metadata = game.metadata;
  if (isRecord(metadata)) {
    const fromMeta = toFiniteNumber(metadata.maxPlayers ?? metadata.playersLimit);
    if (fromMeta !== null && fromMeta > 0) {
      return Math.floor(fromMeta);
    }
    if (isSinglesFormat(metadata.gameFormat ?? metadata.format)) return DEFAULT_SINGLES_MAX_PLAYERS;
  }

  return DEFAULT_MAX_PLAYERS;
}

function resolveWaitlistEnabled(game: PadelGameRecord): boolean {
  if (typeof game.invite?.waitlistEnabled === "boolean") {
    return game.invite.waitlistEnabled;
  }
  const metadata = game.metadata;
  if (isRecord(metadata) && typeof metadata.waitlistEnabled === "boolean") {
    return metadata.waitlistEnabled;
  }
  return true;
}

function resolveSplitPaymentMetadata(game: PadelGameRecord | null): Record<string, unknown> | null {
  if (!game || !isRecord(game.metadata)) return null;
  const splitPayment = game.metadata.splitPayment;
  return isRecord(splitPayment) ? splitPayment : null;
}

function hasSplitPaymentSignal(splitPayment: Record<string, unknown> | null): boolean {
  if (!splitPayment) return false;
  if (splitPayment.enabled === true) return true;
  if (splitPayment.enabled === false) return false;

  const mode = typeof splitPayment.mode === "string" ? splitPayment.mode.trim().toLowerCase() : "";
  if (mode.includes("split") || mode.includes("group")) return true;

  const payments = Array.isArray(splitPayment.payments) ? splitPayment.payments : [];
  if (payments.some((item) => isRecord(item))) return true;

  const paymentModes = Array.isArray(splitPayment.paymentModes) ? splitPayment.paymentModes : [];
  if (paymentModes.some((item) => typeof item === "string" && item.trim().length > 0)) return true;

  if (typeof splitPayment.subscriptionProductId === "string" && splitPayment.subscriptionProductId.trim()) return true;
  if (typeof splitPayment.oneTimeProductId === "string" && splitPayment.oneTimeProductId.trim()) return true;

  const shareCount = toFiniteNumber(splitPayment.shareCount);
  const shareAmount = toFiniteNumber(splitPayment.shareAmount ?? splitPayment.amount ?? splitPayment.toPay);
  const totalAmount = toFiniteNumber(splitPayment.totalAmount);
  const oneTimeBaseAmount = toFiniteNumber(splitPayment.oneTimeBaseAmount ?? splitPayment.baseShareAmount);
  if (
    (shareCount === 2 || shareCount === 4)
    && ((shareAmount ?? 0) > 0 || (totalAmount ?? 0) > 0 || (oneTimeBaseAmount ?? 0) > 0)
  ) {
    return true;
  }

  return false;
}

function isFullForJoin(game: PadelGameRecord, clientId: unknown, holds: SplitInvoiceHolds = []): boolean {
  if (!isSplitPaymentGame(game)) return dedupePlayers(game.participants ?? []).length >= resolveMaxPlayers(game);
  const splitPayment = resolveSplitPaymentMetadata(game);
  const maxPlayers = resolveMaxPlayers(game);
  return resolveSplitPaymentOccupancy({
    participants: [...dedupePlayers(game.participants ?? []),
      ...holds.filter(h => !game.participants?.some(p => normalizeComparableId(p.id) === h.id))],
    payments: Array.isArray(splitPayment?.payments) ? splitPayment.payments : [],
    splitPayment, maxPlayers, paymentDeadlineMinutes: SPLIT_PARTICIPANT_PAYMENT_DEADLINE_MINUTES,
  }).occupiedSlotsCount + heldByOthers(game, clientId) >= maxPlayers;
}

function isSplitPaymentGame(game: PadelGameRecord | null): boolean {
  if (!game) return false;
  if (game.settings?.payMode === "split") return true;
  const splitPayment = resolveSplitPaymentMetadata(game);
  return hasSplitPaymentSignal(splitPayment);
}

function getSplitShareAmount(game: PadelGameRecord | null): number | null {
  const splitPayment = resolveSplitPaymentMetadata(game);
  const value = splitPayment?.shareAmount;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Number(value.replace(",", "."));
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function getSplitShareCount(game: PadelGameRecord | null): number | null {
  const splitPayment = resolveSplitPaymentMetadata(game);
  const value = splitPayment?.shareCount;
  if (typeof value === "number" && Number.isFinite(value)) return Math.floor(value);
  if (typeof value === "string") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return Math.floor(parsed);
  }
  return null;
}

function resolveGameExerciseId(game: PadelGameRecord | null): string | null {
  if (!game) return null;
  const booking = isRecord(game.booking) ? game.booking : null;
  const metadata = isRecord(game.metadata) ? game.metadata : null;
  const splitPayment = metadata && isRecord(metadata.splitPayment) ? metadata.splitPayment : null;

  return (
    normalizeComparableId(booking?.vivaExerciseId) ??
    normalizeComparableId(booking?.exerciseId) ??
    normalizeComparableId(metadata?.vivaExerciseId) ??
    normalizeComparableId(metadata?.exerciseId) ??
    normalizeComparableId(metadata?.viva_exercise_id) ??
    normalizeComparableId(metadata?.exercise_id) ??
    normalizeComparableId(splitPayment?.vivaExerciseId) ??
    normalizeComparableId(splitPayment?.exerciseId) ??
    normalizeComparableId(splitPayment?.viva_exercise_id) ??
    normalizeComparableId(splitPayment?.exercise_id) ??
    null
  );
}

function extractExerciseBookingRows(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (!isRecord(payload)) return [];
  const keys = ["payload", "content", "data", "result", "items", "records", "participants", "bookings"];
  for (const key of keys) {
    if (Array.isArray(payload[key])) return payload[key];
  }
  return [];
}

function normalizeVivaBookingParticipant(raw: unknown): PadelGamePlayer | null {
  if (!isRecord(raw)) return null;
  if (raw.isCancelled === true || raw.cancelled === true || raw.canceled === true) return null;

  const client = isRecord(raw.client) ? raw.client : null;
  const id = normalizeComparableId(client?.id) ?? normalizeComparableId(raw.clientId) ?? null;
  const phone = normalizePhone(
    typeof client?.phone === "string"
      ? client.phone
      : typeof raw.phone === "string"
        ? raw.phone
        : typeof raw.phoneNorm === "string"
          ? raw.phoneNorm
          : null,
  );

  const firstName = typeof client?.firstName === "string" ? client.firstName.trim() : "";
  const lastName = typeof client?.lastName === "string" ? client.lastName.trim() : "";
  const fallbackName =
    (typeof raw.clientName === "string" ? raw.clientName.trim() : "")
    || (typeof raw.playerName === "string" ? raw.playerName.trim() : "")
    || (typeof raw.name === "string" ? raw.name.trim() : "");
  const name = [firstName, lastName].filter(Boolean).join(" ").trim() || fallbackName || "Игрок";

  const ratingRaw = typeof raw.rating === "string" ? raw.rating.trim() : "";
  const rating = ratingRaw && ratingRaw.replace(/\D/g, "").length < 10 ? ratingRaw : null;

  const stateToken = String(raw.status || raw.state || "").trim().toUpperCase();
  const status: PadelGamePlayer["status"] =
    stateToken.includes("WAITLIST") || stateToken.includes("RESERVE")
      ? "WAITLIST"
      : raw.visitConfirmed === false || stateToken.includes("PENDING")
        ? "PENDING"
        : "CONFIRMED";

  if (!id && !phone && !name.trim()) return null;

  return {
    vivaBookingId: normalizeComparableId(raw.id) ?? normalizeComparableId(raw.bookingId),
    id,
    name,
    phone,
    photo: typeof client?.photo === "string" ? client.photo : null,
    rating,
    ratingNumeric: null,
    source: "ADMIN",
    status,
  };
}

function resolveGameLeaveEvents(game: PadelGameRecord | null): RosterSyncLeaveEvent[] {
  if (!game || !isRecord(game.metadata)) return [];
  const sources = [
    game.metadata.leaveEvents,
    game.metadata.playerLeaveEvents,
    game.metadata.leftPlayers,
  ];
  for (const source of sources) {
    if (Array.isArray(source)) {
      return source as RosterSyncLeaveEvent[];
    }
  }
  return [];
}

function arePlayersEqualByIdentity(left: PadelGamePlayer[], right: PadelGamePlayer[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((player, index) => playersShareRosterIdentity(player, right[index]));
}

function findMySplitPayment(game: PadelGameRecord, profile: UserProfileType): Record<string, unknown> | null {
  const splitPayment = resolveSplitPaymentMetadata(game);
  const payments = Array.isArray(splitPayment?.payments) ? splitPayment.payments : [];
  const myPhone = normalizePhone(profile.phone);
  const myId = normalizeComparableId(profile.id);

  for (const item of payments) {
    if (!isRecord(item)) continue;
    if (isSplitPaymentInactiveStatus(item.status)) continue;
    if (isSplitPaymentPendingExpired(item, splitPayment)) continue;
    const itemPhone = normalizePhone(
      typeof item.phoneNorm === "string"
        ? item.phoneNorm
        : (typeof item.phone === "string" ? item.phone : null),
    );
    const itemId = normalizeComparableId(item.clientId);
    if (myPhone && itemPhone === myPhone) return item;
    if (itemId && (itemId === myId || itemId === canonicalViewerId(game, profile.id))) return item;
  }

  return null;
}

function buildCurrentJoinUrl(extraParams: Record<string, string>): string | null {
  if (typeof window === "undefined") return null;
  try {
    const url = new URL(window.location.href);
    Object.entries(extraParams).forEach(([key, value]) => {
      url.searchParams.set(key, value);
    });
    return url.toString();
  } catch {
    return window.location.href || null;
  }
}

function generatePaymentRef(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function cleanSplitJoinQuery(): void {
  if (typeof window === "undefined") return;
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete(PAYMENT_REF_QUERY_KEY);
    url.searchParams.delete(SPLIT_JOIN_QUERY_KEY);
    window.history.replaceState(window.history.state, "", url.toString());
  } catch {
    // ignore history cleanup failures
  }
}

function mergeRecord(base: PadelGameRecord, incoming: PadelGameRecord): PadelGameRecord {
  return {
    ...base,
    ...incoming,
    organizer: incoming.organizer ?? base.organizer ?? null,
    participants: incoming.participants ?? base.participants ?? [],
    waitlist: incoming.waitlist ?? base.waitlist ?? [],
    invite: incoming.invite ?? base.invite ?? null,
    booking: incoming.booking ?? base.booking ?? null,
    payment: incoming.payment ?? base.payment ?? null,
    metadata: incoming.metadata ?? base.metadata ?? null,
  };
}

function resolveGameOrganizerPlayer(game: PadelGameRecord | null | undefined): PadelGamePlayer | null {
  if (!game) return null;

  if (game.organizer) {
    return {
      id: game.organizer.id ?? null,
      name: game.organizer.name || "Организатор",
      phone: game.organizer.phone ?? null,
      photo: game.organizer.photo ?? null,
      rating: game.organizer.rating ?? null,
      ratingNumeric: game.organizer.ratingNumeric ?? null,
      source: "ORGANIZER",
      status: "CONFIRMED",
    };
  }

  const metadata = isRecord(game.metadata) ? game.metadata : null;
  const metadataOrganizerId = typeof metadata?.organizerId === "string" ? metadata.organizerId : null;
  const metadataOrganizerPhone =
    typeof metadata?.organizerPhoneNorm === "string"
      ? metadata.organizerPhoneNorm
      : (typeof metadata?.organizerPhone === "string" ? metadata.organizerPhone : null);
  if (metadataOrganizerId || metadataOrganizerPhone) {
    const organizerFromParticipants = (game.participants ?? []).find((player) => playersShareRosterIdentity(
      {
        id: metadataOrganizerId,
        phone: metadataOrganizerPhone,
        name: "Организатор",
      },
      player,
    ));
    if (organizerFromParticipants) {
      return {
        ...organizerFromParticipants,
        source: "ORGANIZER",
        status: "CONFIRMED",
      };
    }

    return {
      id: metadataOrganizerId,
      name: "Организатор",
      phone: metadataOrganizerPhone,
      photo: null,
      rating: null,
      ratingNumeric: null,
      source: "ORGANIZER",
      status: "CONFIRMED",
    };
  }

  return (game.participants ?? []).find((player) => String(player.source || "").trim().toUpperCase() === "ORGANIZER")
    ?? null;
}

function notifyGameRecordUpdated(record: PadelGameRecord | null | undefined, source: string): void {
  if (typeof window === "undefined" || !record?.id) return;
  window.dispatchEvent(new CustomEvent("lk-games-updated", {
    detail: {
      records: [record],
      source,
    },
  }));
}

function resolveInviteCabinetUrl(value: string | null | undefined): string {
  const fallback = (DEFAULT_CABINET_URL || "").trim();
  const raw = (value || "").trim();
  if (!raw) return fallback ? appendCurrentAuthModeToNavigableUrl(fallback).toString() : fallback;

  try {
    return appendCurrentAuthModeToNavigableUrl(
      new URL(raw, typeof window !== "undefined" ? window.location.origin : undefined),
    ).toString();
  } catch {
    return raw || (fallback ? appendCurrentAuthModeToNavigableUrl(fallback).toString() : fallback);
  }
}

function buildCabinetGameUrl(cabinetUrl: string | null | undefined, gameId: string): string {
  const targetUrl = resolveInviteCabinetUrl(cabinetUrl);

  try {
    const parsed = new URL(targetUrl, window.location.origin);
    parsed.searchParams.set(OPEN_GAME_QUERY_KEY, gameId);
    return appendCurrentAuthModeToNavigableUrl(parsed).toString();
  } catch {
    const join = targetUrl.includes("?") ? "&" : "?";
    return appendCurrentAuthModeToNavigableUrl(
      `${targetUrl}${join}${OPEN_GAME_QUERY_KEY}=${encodeURIComponent(gameId)}`,
    ).toString();
  }
}

function buildCabinetHomeUrl(cabinetUrl: string | null | undefined): string {
  return resolveInviteCabinetUrl(cabinetUrl);
}

function canReturnToGameAtlas(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") return false;
  try {
    if (new URL(window.location.href).searchParams.get("atlasReturn") !== "1") return false;
    if (!document.referrer) return false;
    const referrer = new URL(document.referrer);
    const pathname = referrer.pathname.replace(/\/+$/, "");
    return referrer.origin === window.location.origin
      && (pathname.endsWith("/finde_game") || pathname.endsWith("/find_game"));
  } catch {
    return false;
  }
}

function navigateBackFromGameJoin(cabinetUrl: string | null | undefined): void {
  if (canReturnToGameAtlas()) {
    window.history.back();
    return;
  }
  window.location.href = buildCabinetHomeUrl(cabinetUrl);
}

export default function GameJoinPage({ gameId, cabinetUrl = DEFAULT_CABINET_URL }: GameJoinPageProps) {
  const subscriptionUsageShadow = useSubscriptionUsageShadow();
  const subscriptionUsageShadowEnabled = subscriptionUsageShadow.enabled;
  const previewSubscriptionUsageShadow = subscriptionUsageShadow.preview;
  const rejectSubscriptionUsageShadowAction = subscriptionUsageShadow.reject;
  const decisionSubmissionInFlightRef = useRef(false);
  const subscriptionOptionsRequestRef = useRef(0);
  const { checkLevel, levelOnboardingDialog, levelProfileRef } = useLevelOnboardingGate(gameId, "game");
  const [profile, setProfile] = useState<UserProfileType | null>(null);
  const rosterConflictRef = useRef<string | null>(null);
  const [game, setGame] = useState<PadelGameRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [invoiceSnapshot, setInvoiceSnapshot] = useState<{ record: PadelGameRecord; holds: SplitInvoiceHolds } | null>(null);
  const [invoiceReview, setInvoiceReview] = useState<{ gameId: string; actor: unknown } | null>(null);
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<"join" | "decline" | null>(null);
  const [confirmingSplitPaymentRef, setConfirmingSplitPaymentRef] = useState<string | null>(null);
  const [comment, setComment] = useState("");
  const [splitSubscriptionsLoading, setSplitSubscriptionsLoading] = useState(false);
  const [splitSubscriptionsError, setSplitSubscriptionsError] = useState<string | null>(null);
  const [allSplitOptions, setSplitSubscriptionOptions] = useState<SplitJoinSubscriptionOption[]>([]);
  const privateJoin = restrictPrivateJoin(game);
  const splitSubscriptionOptions = useMemo(() => gameSubscriptions(allSplitOptions, privateJoin),
    [allSplitOptions, privateJoin]);
  const [splitPaymentPromoConfig, setSplitPaymentPromoConfig] =
    useState<PadelSplitPaymentPromoConfig | null>(null);
  const period = zavidovoPeriod(game?.booking?.studioId, game?.booking?.date);
  const opening = period === "opening";
  const splitPricingGameId = game && isSplitPaymentGame(game) ? game.id : null;
  const subscriptionUsageShadowJoinPreview = useMemo(() => (
    game?.id
      ? {
        action: "JOIN_GAME" as const,
        target: { targetKind: "GAME_AGGREGATE" as const, gameId: game.id },
      }
      : null
  ), [game?.id]);
  const preferredSplitPaymentMode = useMemo(() => {
    if (typeof window === "undefined") return null;
    try {
      const url = new URL(window.location.href);
      return parseSplitPaymentMode(url.searchParams.get(SPLIT_PAYMENT_MODE_QUERY_KEY));
    } catch {
      return null;
    }
  }, []);

  const loadGeneration = useRef<symbol | null>(null);
  const loadedSessionCurrent = useRef<() => boolean>(() => false);
  const loadData = useCallback(async () => {
    const generation = Symbol();
    loadGeneration.current = generation;
    const session = readAuthToken();
    loadedSessionCurrent.current = () => false;
    const normalizedGameId = gameId.trim();
    if (!normalizedGameId) {
      setError("Не передан идентификатор игры");
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);

    const [profileResult, gameResult] = await Promise.all([
      apiFetchProfile(undefined, { identityOnly: true }),
      apiFetchPadelGameRecord(normalizedGameId),
    ]);

    if (generation !== loadGeneration.current) return;
    if (session !== readAuthToken() || profileResult.status === 409) {
      setProfile(null);
      setGame(null);
      setError("Сеанс изменился. Обновите страницу.");
      setLoading(false);
      return;
    }
    loadedSessionCurrent.current = () => session === readAuthToken();
    setProfile(profileResult.data ?? null);

    if (gameResult.data) {
      setGame(gameResult.data);
    } else {
      if (gameResult.status === 404) setGame(null);
      setError(gameResult.error?.message || "Игра не найдена");
    }

    setLoading(false);
  }, [gameId]);

  useEffect(() => {
    setGame(null);
    setProfile(null);
    void loadData();
    return () => {
      loadGeneration.current = null;
      loadedSessionCurrent.current = () => false;
    };
  }, [loadData]);

  useEffect(() => {
    if (!splitPricingGameId) {
      setSplitPaymentPromoConfig(null);
      return;
    }
    let alive = true;
    void apiFetchPadelSplitPaymentPromoConfig()
      .then((result) => {
        if (alive) setSplitPaymentPromoConfig(result.data);
      })
      .catch(() => {
        if (alive) setSplitPaymentPromoConfig(null);
      });
    return () => {
      alive = false;
    };
  }, [splitPricingGameId]);

  const resolvedSplitPromoShareAmount = useMemo(() => {
    if (!game) return null;
    const splitPayment = resolveSplitPaymentMetadata(game);
    if (String(splitPayment?.selectedPaymentMode || "").trim().toLowerCase() !== "subscription") {
      return null;
    }
    const shareCount = getSplitShareCount(game)
      ?? (resolveMaxPlayers(game) <= DEFAULT_SINGLES_MAX_PLAYERS ? 2 : 4);
    return resolveSplitPromoShareAmount({
      config: splitPaymentPromoConfig,
      date: game.booking?.date,
      studioId: game.booking?.studioId,
      studioName: game.booking?.studioName,
      roomId: game.booking?.roomId,
      roomName: game.booking?.roomName,
      shareCount,
      durationMinutes: game.booking?.durationMinutes,
    });
  }, [game, splitPaymentPromoConfig]);

  const splitPaymentForPricing = useMemo(() => resolveSplitPaymentMetadata(game), [game]);
  const splitStoredShareAmount = useMemo(() => getSplitShareAmount(game), [game]);
  const splitStoredPriceIsCanonical = useMemo(
    () => hasCanonicalSplitSharePrice(splitPaymentForPricing),
    [splitPaymentForPricing],
  );
  const splitOrganizerUsedSubscription = useMemo(
    () => String(splitPaymentForPricing?.selectedPaymentMode || "").trim().toLowerCase() === "subscription",
    [splitPaymentForPricing],
  );
  const splitPricingShareCount = useMemo(
    () => resolveSplitJoinShareCount(getSplitShareCount(game), game ? resolveMaxPlayers(game) : 0),
    [game],
  );
  const splitOrdinaryPricing = useSplitOrdinaryPrice({
    booking: game?.booking ?? null,
    metadata: isRecord(game?.metadata) ? game.metadata : null,
    splitPayment: opening ? null : splitPaymentForPricing,
    shareCount: splitPricingShareCount,
    // A subscription-organized game is priced by its campaign/CUP snapshot, not
    // by the plain court share, so the ordinary lookup must not override it.
    enabled: Boolean(game && splitPricingGameId) && !splitOrganizerUsedSubscription,
  });
  const resolvedSplitOrdinaryShareAmount = splitOrdinaryPricing.price?.shareAmount ?? null;

  useEffect(() => {
    if (subscriptionUsageShadowEnabled) return;
    if (!game || !profile) return;

    const exerciseId = resolveGameExerciseId(game);
    if (!exerciseId) return;

    const sourceParticipants = dedupePlayers(game.participants ?? []);
    const leaveEvents = resolveGameLeaveEvents(game);
    const maxPlayers = resolveMaxPlayers(game);
    const splitPaymentGame = isSplitPaymentGame(game);
    const organizerPlayer = resolveGameOrganizerPlayer(game);

    if (splitPaymentGame && shouldSkipRecentSplitGameRosterSync({
      record: game,
      isSplitPaymentGame: true,
      sourceParticipantsCount: sourceParticipants.length,
      leaveEventsCount: leaveEvents.length,
    })) {
      return;
    }

    let alive = true;
    void apiFetchTournamentParticipants(exerciseId, { sanitize: false })
      .then((result) => {
        if (!alive || !result.data) return;

        const snapshot = splitRosterBookings(extractExerciseBookingRows(result.data),
          splitPaymentGame, sourceParticipants);
        setInvoiceSnapshot({ record: game, holds: snapshot.holds });
        const writeKey = backgroundRosterWriteKey(game);
        if (!writeKey || rosterConflictRef.current === writeKey) return;
        const vivaPlayers = snapshot.rows
          .map((item) => normalizeVivaBookingParticipant(item))
          .filter((item): item is PadelGamePlayer => item !== null)
          .filter((item) => item.status !== "WAITLIST");
        if (vivaPlayers.length === 0) return;

        const reconciliation = reconcileRosterWithViva({
          sourceParticipants,
          vivaParticipants: vivaPlayers,
          leaveEvents,
          organizerPlayer,
        });
        if (!reconciliation.canSync) return;
        const mergedParticipants = dedupePlayers(reconciliation.mergedCandidates).slice(0, maxPlayers);
        const nextWaitlist = excludePlayersAlreadyInRoster(
          dedupePlayers(game.waitlist ?? []),
          mergedParticipants,
        );
        const participantsChanged = !arePlayersEqualByIdentity(mergedParticipants, sourceParticipants);
        const waitlistChanged = !arePlayersEqualByIdentity(nextWaitlist, game.waitlist ?? []);
        const leaveEventsChanged = reconciliation.staleLeaveEventsRemoved > 0;
        if (!participantsChanged && !waitlistChanged && !leaveEventsChanged) return;

        const nextMetadata: Record<string, unknown> | null = leaveEventsChanged
          ? {
            ...(isRecord(game.metadata) ? game.metadata : {}),
            leaveEvents: reconciliation.nextLeaveEvents,
            lastLeaveUpdateAt: new Date().toISOString(),
          }
          : null;

        void apiUpdatePadelGameRecord(game.id, {
          expectedUpdatedAt: game.updatedAt ?? null,
          participants: mergedParticipants,
          ...(waitlistChanged ? { waitlist: nextWaitlist } : {}),
          ...(nextMetadata ? { metadata: nextMetadata } : {}),
        }).then(async (patchResult) => {
          if (!alive) return;
          const patchedRecord = patchResult.data;
          if (patchedRecord?.id) {
            setGame((prev) => (prev ? mergeRecord(prev, patchedRecord) : patchedRecord));
            return;
          }
          if (patchResult.status === 409) rosterConflictRef.current = writeKey;
          const authoritative = patchResult.status === 409
            ? { data: patchResult.conflictRecord ?? null }
            : await apiFetchPadelGameRecord(game.id);
          if (!alive || !authoritative.data?.id) return;
          const canonical = authoritative.data;
          setGame((prev) => (prev?.id === game.id ? canonical : prev));
        });
      })
      .catch(() => {
        // Ignore sync errors: the page falls back to the stored game snapshot.
      });

    return () => {
      alive = false;
    };
  }, [game, profile, subscriptionUsageShadowEnabled]);

  const [, refreshHolds] = useState(0);
  useEffect(() => {
    if (!liveReservations(game).size) return;
    const timer = window.setInterval(() => {
      refreshHolds((tick) => tick + 1);
      if (!liveReservations(game).size) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [game]);
  const invoiceHolds = useMemo(() => invoiceSnapshot && invoiceSnapshot.record === game
    ? invoiceSnapshot.holds : [], [invoiceSnapshot, game]);
  const ownInvoiceHold = invoiceHolds.some(h => h.id === normalizeComparableId(profile?.id))
    || Boolean(invoiceReview && invoiceReview.gameId === game?.id && invoiceReview.actor === profile?.id);
  const myDecision = useMemo(() => resolveMyDecision(game && invoiceHolds.length
    ? { ...game, participants: game.participants?.filter(p => !hasUnpaidRosterEntry(invoiceHolds, p)) }
    : game, profile), [game, profile, invoiceHolds]);
  const statusLabel = useMemo(() => {
    if (ownInvoiceHold && myDecision !== "JOINED") return "Бронь ожидает оплаты. Участие пока не подтверждено.";
    switch (myDecision) {
      case "JOINED":
        return "Вы в составе игры";
      case "WAITLIST":
        return game && profile && isSplitPaymentGame(game) && findMySplitPayment(game, profile)
          ? "Ожидается оплата участия" : "Вы в листе ожидания";
      case "DECLINED":
        return "Вы отказались от игры";
      default:
        return "Вы пока не присоединились";
    }
  }, [game, myDecision, profile, ownInvoiceHold]);

  const [joinOfferCheck, setJoinOfferCheck] = useState<OfferCheck | null>(null);
  const loadSplitSubscriptionOptions = useCallback(async (background = false) => {
    setJoinOfferCheck(null);
    const requestId = ++subscriptionOptionsRequestRef.current;
    const auth = readAuthToken();
    const isCurrent = () => subscriptionOptionsRequestRef.current === requestId && readAuthToken() === auth;
    if (subscriptionUsageShadowEnabled) {
      setSplitSubscriptionsLoading(false);
      setSplitSubscriptionsError(null);
      setSplitSubscriptionOptions([]);
      return;
    }
    if (period !== "ordinary" || !game || !profile || !isSplitPaymentGame(game) || myDecision === "JOINED") {
      setSplitSubscriptionsLoading(false);
      setSplitSubscriptionsError(null);
      setSplitSubscriptionOptions([]);
      return;
    }

    const booking = game.booking;
    const studioId = String(booking?.studioId || "").trim();
    const bookingDate = String(booking?.date || "").trim();
    if (!studioId || !bookingDate) {
      setSplitSubscriptionsLoading(false);
      setSplitSubscriptionOptions([]);
      setSplitSubscriptionsError("В игре недостаточно данных для проверки абонементов");
      return;
    }

    setSplitSubscriptionsLoading(true);
    setSplitSubscriptionsError(null);
    try {
      const subscriptionsResult = await fetchJoinSubscriptions(() => {
        if (isCurrent()) setJoinOfferCheck({ isCurrent });
      });
      if (!isCurrent()) return;
      if (subscriptionsResult.error) {
        setSplitSubscriptionOptions([]);
        setSplitSubscriptionsError(
          subscriptionsResult.error.message || "Не удалось получить абонементы",
        );
        return;
      }

      const subscriptions = Array.isArray(subscriptionsResult.data?.content)
        ? subscriptionsResult.data.content
        : [];
      const ordinary = excludeDeclaredResidencyFromVisitOptions(filterSplitCategoryCompatibleSubscriptions(
        subscriptions,
        buildSplitComparableIdSet([SPLIT_OPEN_GAME_EXERCISE_TYPE_ID]),
        buildSplitComparableIdSet([SPLIT_OPEN_GAME_DIRECTION_ID]),
        studioId,
      ));
      const discovered = discoverResidencyGameSubscriptions(subscriptionsResult.data, ordinary, isCurrent, { forJoin: true }, subscriptionsResult.latest);
      const options = await Promise.all(ordinary.map(async (subscription) => {
        const subscriptionId = String(subscription.subscriptionId || "").trim();
        if (!subscriptionId) return null;
        let resolvedName = String(subscription.name || "").trim();
        if (profile.phone) {
          try {
            const response = await apiFetchSubscriptioName(subscriptionId, profile.phone, { requireProductId: true });
            resolvedName = String(response.data?.sertName || "").trim() || resolvedName;
          } catch {
            // The id and balance remain explicit even if the optional name lookup fails.
          }
        }
        return {
          subscriptionId,
          name: resolvedName || "Абонемент",
          balanceLabel: formatSplitJoinSubscriptionBalance(subscription),
        };
      }));
      if (!isCurrent()) return;
      const existing = options.filter((option): option is SplitJoinSubscriptionOption => Boolean(option));
      if (!background) {
        setSplitSubscriptionOptions(existing);
        if (existing.length > 0) setSplitSubscriptionsLoading(false);
      }
      const confirmed = await discovered;
      if (!isCurrent()) return;
      const residents = confirmed.filter(item => item.residencyGameCandidate);
      const residentIds = new Set(residents.map(item => item.subscriptionId));
      const visits = existing.filter(item => !residentIds.has(item.subscriptionId));
      setSplitSubscriptionOptions([...visits, ...residents.map(item => ({
        subscriptionId: item.subscriptionId,
        name: item.name || "Резидентство ПадлхАБ",
        balanceLabel: "Скидка без списания посещения",
        residencyGameCandidate: true,
      }))]);
    } catch {
      if (!isCurrent()) return;
      setSplitSubscriptionOptions([]);
      setSplitSubscriptionsError("Не удалось получить абонементы");
    } finally {
      if (isCurrent()) setSplitSubscriptionsLoading(false);
    }
  }, [period, game, myDecision, profile, subscriptionUsageShadowEnabled]);

  useEffect(() => {
    void loadSplitSubscriptionOptions();
    return () => { subscriptionOptionsRequestRef.current += 1; };
  }, [loadSplitSubscriptionOptions]);

  useEffect(() => {
    if (!profile?.id || period !== "ordinary" || !game || !isSplitPaymentGame(game)
      || myDecision === "JOINED" || submitting || subscriptionUsageShadowEnabled) return;
    return listenForResidency(() => { if (loadedSessionCurrent.current()) void loadSplitSubscriptionOptions(true); });
  }, [profile?.id, period, game, myDecision, submitting, subscriptionUsageShadowEnabled, loadSplitSubscriptionOptions]);

  const joinPricePreview = useSubscriptionPricePreview({
    sessionCurrent: loadedSessionCurrent.current,
    target: createJoinSubscriptionPriceTarget({ gameId: game?.id || null, date: game?.booking?.date || null,
      fromTime: game?.booking?.timeFrom || null, durationMinutes: game?.booking?.durationMinutes || 0 }),
    subscriptionIds: splitSubscriptionOptions.map(option => option.subscriptionId), actorId: profile?.id || null,
    enabled: Boolean(period === "ordinary" && game && isSplitPaymentGame(game) && myDecision !== "JOINED" && !submitting
      && !subscriptionUsageShadowEnabled && !splitSubscriptionsError), availabilityLoading: splitSubscriptionsLoading,
  });
  const canStartSplitJoin = joinPricePreview.canStartJoin;

  const confirmSplitJoinPayment = useCallback(
    async (paymentRef: string) => {
      if (subscriptionUsageShadowEnabled) return;
      if (!game || !profile || !isSplitPaymentGame(game)) return;
      if (!loadedSessionCurrent.current()) {
        setDecisionError("Сеанс изменился. Обновите страницу.");
        return;
      }

      const myPhoneNorm = normalizePhone(profile.phone);
      if (!myPhoneNorm) {
        setDecisionError("В профиле отсутствует номер телефона");
        return;
      }

      setConfirmingSplitPaymentRef(paymentRef);
      setDecisionError(null);

      if (LEGACY_ROSTER_BRIDGE_ENABLED) {
        const pending = getPendingSplitRosterPaymentConfirmation(paymentRef);
        if (!pending || pending.gameId !== game.id) {
          setConfirmingSplitPaymentRef(null);
          setDecisionError("Не найдены защищённые данные платежа. Вернитесь к игре и повторите проверку.");
          return;
        }
        const confirmation = await apiConfirmPadelGameRosterPayment(game.id, {
          reservationId: pending.reservationId,
          operationType: pending.operationType,
          operationId: pending.operationId,
          bookingId: pending.bookingId,
          clientId: pending.clientId,
        });
        if (confirmation.error) {
          setConfirmingSplitPaymentRef(null);
          setDecisionError(confirmation.error.message || "Не удалось проверить оплату участия");
          return;
        }
        const reloaded = await apiFetchPadelGameRecord(game.id);
        if (!reloaded.data) {
          setDecisionError("Оплата подтверждена. Обновите игру для проверки состава.");
          setConfirmingSplitPaymentRef(null);
          return;
        }
        removePendingSplitRosterPaymentConfirmation(paymentRef);
        if (reloaded.data) {
          setGame(reloaded.data);
          notifyGameRecordUpdated(reloaded.data, "game_join_split_confirmed_canonical");
        }
        cleanSplitJoinQuery();
        setConfirmingSplitPaymentRef(null);
        window.location.href = buildCabinetGameUrl(cabinetUrl, game.id);
        return;
      }

      const freshRecordResult = await apiFetchPadelGameRecord(game.id);
      const actualGame = freshRecordResult.data ?? game;
      const myPlayer = buildMyPlayer(profile, actualGame);
      let participants = dedupePlayers(actualGame.participants ?? []);
      let waitlist = dedupePlayers(actualGame.waitlist ?? []);
      const maxPlayers = resolveMaxPlayers(actualGame);

      participants = removePlayer(participants, myPhoneNorm, profile.id ?? null);
      waitlist = removePlayer(waitlist, myPhoneNorm, profile.id ?? null);

      if (participants.length < maxPlayers) {
        participants.push({
          ...myPlayer,
          source: "INVITE_LINK",
          status: "CONFIRMED",
        });
      } else {
        waitlist.push({
          ...myPlayer,
          source: "INVITE_LINK",
          status: "WAITLIST",
        });
      }

      const nowIso = new Date().toISOString();
      const metadata: Record<string, unknown> = isRecord(actualGame.metadata)
        ? { ...actualGame.metadata }
        : {};
      const splitPaymentMeta = resolveSplitPaymentMetadata(actualGame) ?? {};
      const currentPayments = Array.isArray(splitPaymentMeta.payments)
        ? splitPaymentMeta.payments.filter((item) => isRecord(item))
        : [];
      const currentSplitBookingIds = parseBookingIdsFromUnknown(splitPaymentMeta.bookingIds);
      const currentMetadataBookingIds = parseBookingIdsFromUnknown(metadata.bookingIds);
      metadata.splitPayment = {
        ...splitPaymentMeta,
        enabled: true,
        status: "ACTIVE",
        payments: currentPayments.map((item) => {
          const itemRef = typeof item.paymentRef === "string" ? item.paymentRef.trim() : "";
          const itemPhone = normalizePhone(
            typeof item.phoneNorm === "string"
              ? item.phoneNorm
              : (typeof item.phone === "string" ? item.phone : null),
          );
          if (itemRef !== paymentRef && itemPhone !== myPhoneNorm) return item;
          return {
            ...item,
            status: "PAID",
            paidAt: nowIso,
          };
        }),
      };
      metadata.bookingIds = Array.from(new Set([
        ...currentMetadataBookingIds,
        ...currentSplitBookingIds,
      ]));

      const joinResponses = isRecord(metadata.joinResponses)
        ? { ...metadata.joinResponses as Record<string, unknown> }
        : {};
      joinResponses[myPhoneNorm] = {
        status: "JOINED",
        updatedAt: nowIso,
        playerName: myPlayer.name,
        playerId: myPlayer.id ?? null,
        paymentRef,
      };
      metadata.joinResponses = joinResponses;
      metadata.lastJoinUpdateAt = nowIso;

      const updateResult = await apiUpdatePadelGameRecord(actualGame.id, {
        expectedUpdatedAt: actualGame.updatedAt ?? null,
        participants,
        waitlist,
        metadata,
      });

      if (updateResult.conflictRecord) {
        const canonical = updateResult.conflictRecord;
        setGame((prev) => (prev?.id === actualGame.id ? canonical : prev));
      }
      if (updateResult.error) {
        setConfirmingSplitPaymentRef(null);
        setDecisionError(updateResult.error.message || "Не удалось подтвердить оплату участия");
        return;
      }

      notifyGameRecordUpdated(
        updateResult.data ?? {
          ...actualGame,
          participants,
          waitlist,
          metadata,
        },
        "game_join_split_confirmed",
      );

      cleanSplitJoinQuery();
      setConfirmingSplitPaymentRef(null);
      window.location.href = buildCabinetGameUrl(cabinetUrl, actualGame.id);
    },
    [cabinetUrl, game, profile, subscriptionUsageShadowEnabled],
  );

  useEffect(() => {
    if (!game || !profile || confirmingSplitPaymentRef) return;
    if (typeof window === "undefined") return;

    try {
      const url = new URL(window.location.href);
      const splitJoin = url.searchParams.get(SPLIT_JOIN_QUERY_KEY);
      const paymentRef = url.searchParams.get(PAYMENT_REF_QUERY_KEY)?.trim() || "";
      if (splitJoin === "paid" && paymentRef) {
        void confirmSplitJoinPayment(paymentRef);
      }
    } catch {
      // ignore malformed callback URL
    }
  }, [confirmSplitJoinPayment, confirmingSplitPaymentRef, game, profile]);

  const applyDecision = useCallback(
    async (
      target: "join" | "decline" | "waitlist",
      explicitSplitPaymentMode?: "subscription" | "one_time",
      explicitClientSubscriptionId?: string | null,
    ) => {
      if (subscriptionUsageShadowEnabled) {
        if (target === "decline") {
          rejectSubscriptionUsageShadowAction(
            "Выход из игры отключён: DEV-shadow не изменяет реальные записи.",
          );
          return;
        }
        await previewSubscriptionUsageShadow(subscriptionUsageShadowJoinPreview);
        return;
      }
      if (!game || !profile) {
        setDecisionError("Не удалось определить профиль или игру");
        return;
      }

      if (!loadedSessionCurrent.current()) {
        setDecisionError("Сеанс изменился. Обновите страницу.");
        return;
      }
      if (target === "join" && explicitSplitPaymentMode && !canStartSplitJoin()) {
        setDecisionError(joinPricePreview.gameConflict || "Проверяем условия игры. Подождите немного.");
        return;
      }
      if (target === "join" && explicitSplitPaymentMode === "subscription"
        && joinPricePreview.bySubscriptionId[String(explicitClientSubscriptionId || "")]?.state !== "available") {
        setDecisionError("Сначала проверьте стоимость и лимиты по выбранной подписке");
        return;
      }

      const myPhoneNorm = normalizePhone(profile.phone);
      if (!myPhoneNorm) {
        setDecisionError("В профиле отсутствует номер телефона");
        return;
      }

      const priorPayment = target === "join" && !explicitSplitPaymentMode && isSplitPaymentGame(game)
        ? findMySplitPayment(game, profile) : null;
      const resumeOnly = target === "join" && !explicitSplitPaymentMode && isSplitPaymentGame(game)
        && (!canStartSplitJoin() || (priorPayment && !isSplitPaymentInactiveStatus(priorPayment.status)));
      setSubmitting(target === "waitlist" ? "join" : target);
      setDecisionError(null);

      const previous = ownInvoiceHold && target === "join" ? findMySplitPayment(game, profile) : null;
      const session = readAuthToken();
      const freshRecordResult = await apiFetchPadelGameRecord(game.id, { retries: 0, cache: "no-store" });
      if (!loadedSessionCurrent.current() || session !== readAuthToken()) {
        setSubmitting(null);
        setDecisionError("Сеанс изменился. Обновите страницу.");
        return;
      }
      let actualGame = freshRecordResult.data ?? game;
      if (ownInvoiceHold && target !== "decline") {
        setSubmitting(null);
        const url = session && session === readAuthToken() && !freshRecordResult.error && freshRecordResult.data?.id === game.id
          && heldInvoiceUrl(invoiceHolds, profile.id, previous, findMySplitPayment(actualGame, profile));
        if (url) window.location.href = url;
        else setDecisionError("Не удалось подтвердить текущий счёт. Обратитесь в поддержку.");
        return;
      }

      if (target === "decline") {
        const leaveResult = await apiLeavePadelGameAsCurrentUser(actualGame.id);
        setSubmitting(null);
        if (leaveResult.error || !leaveResult.data) {
          setDecisionError(leaveResult.error?.message || "Не удалось покинуть игру");
          return;
        }
        if (leaveResult.data.state === "RETRY_REQUIRED" || leaveResult.data.state === "IN_PROGRESS") {
          pushCabinetFlashNotice(leaveResult.data.message || SELF_REMOVE_PENDING_NOTICE);
          window.location.href = buildCabinetHomeUrl(cabinetUrl);
          return;
        }
        if (leaveResult.data.state !== "DONE") {
          setDecisionError(leaveResult.data.message || "Не удалось подтвердить выход из игры");
          return;
        }
        pushCabinetFlashNotice(leaveResult.data.message || SELF_REMOVE_SUCCESS_NOTICE);
        window.location.href = buildCabinetHomeUrl(cabinetUrl);
        return;
      }

      // A waitlist click is never consent to a new payment or a checkout redirect.
      if (target === "waitlist" && (!LEGACY_ROSTER_BRIDGE_ENABLED
        || !freshRecordResult.data || freshRecordResult.error || actualGame.id !== game.id
        || !(viewerQueue(actualGame, profile?.id)?.full ?? isFullForJoin(actualGame, profile?.id)) || !resolveWaitlistEnabled(actualGame)
        || resolveCanonicalReservationId(actualGame, profile) || findMySplitPayment(actualGame, profile))) {
        if (freshRecordResult.data && actualGame.id === game.id) setGame(actualGame);
        setSubmitting(null);
        setDecisionError("Условия записи изменились. Обновите игру и проверьте свободные места.");
        return;
      }

      if (target === "join" && (actualGame.id !== game.id || (isSplitPaymentGame(game) && (freshRecordResult.error || !freshRecordResult.data)))) {
        setSubmitting(null);
        setDecisionError("Условия игры изменились. Обновите карточку.");
        return;
      }
      const existingSplitPayment = isSplitPaymentGame(actualGame)
        ? findMySplitPayment(actualGame, profile)
        : null;
      if (existingSplitPayment && !isSplitPaymentInactiveStatus(existingSplitPayment.status)) {
        const existingPaymentStatus = String(existingSplitPayment.status || "").trim().toUpperCase();
        const existingPaymentUrl = typeof existingSplitPayment.paymentUrl === "string"
          ? existingSplitPayment.paymentUrl.trim()
          : "";
        setSubmitting(null);
        if (existingPaymentStatus === "PAYMENT_PENDING" && existingPaymentUrl) {
          window.location.href = existingPaymentUrl;
          return;
        }
        window.location.href = buildCabinetGameUrl(cabinetUrl, actualGame.id);
        return;
      }

      if (resumeOnly) {
        setSubmitting(null);
        setDecisionError("Не удалось подтвердить прежний счёт. Обновите игру.");
        return;
      }

      let canonicalReservationId = LEGACY_ROSTER_BRIDGE_ENABLED && isSplitPaymentGame(actualGame)
        ? resolveCanonicalReservationId(actualGame, profile)
        : null;
      const existingJoinDecision = resolveMyDecision(actualGame, profile);
      if (
        existingJoinDecision === "JOINED"
        || (existingJoinDecision === "WAITLIST" && !canonicalReservationId)
      ) {
        setSubmitting(null);
        window.location.href = buildCabinetGameUrl(cabinetUrl, actualGame.id);
        return;
      }

      if (target === "join" && (isSplitPaymentGame(game) || isSplitPaymentGame(actualGame))) {
        const joinError = newSplitJoinError(game, freshRecordResult.error ? null : freshRecordResult.data);
        if (joinError || !isSplitPaymentGame(game) || !isSplitPaymentGame(actualGame)) {
          setSubmitting(null);
          setDecisionError(joinError || JOIN_CHANGED);
          return;
        }
      }

      if (!await checkLevel(actualGame, profile.id)) { setSubmitting(null); return; }

      if (target === "join" && LEGACY_ROSTER_BRIDGE_ENABLED && !canonicalReservationId && (viewerQueue(actualGame, profile?.id)?.full ?? isFullForJoin(actualGame, profile?.id))) {
        setGame(actualGame);
        setSubmitting(null);
        setDecisionError("Количество свободных мест изменилось. Проверьте условия и повторите запись.");
        return;
      }
      if (LEGACY_ROSTER_BRIDGE_ENABLED && (!isSplitPaymentGame(actualGame) || target === "waitlist")) {
        const currentParticipants = dedupePlayers(actualGame.participants ?? []);
        const maxPlayers = resolveMaxPlayers(actualGame);
        const waitlistEnabled = resolveWaitlistEnabled(actualGame);
        const full = target === "waitlist" || currentParticipants.length >= maxPlayers;
        if (full && !waitlistEnabled) {
          setSubmitting(null);
          setDecisionError("В игре нет свободных мест");
          return;
        }
        const commandResult = await apiCommandPadelGameRoster(
          actualGame.id,
          full ? "JOIN_WAITLIST" : "JOIN_GAME",
        );
        if (commandResult.error) {
          setSubmitting(null);
          setDecisionError(commandResult.error.message || "Не удалось обновить участие");
          return;
        }
        const reloaded = await apiFetchPadelGameRecord(actualGame.id);
        if (reloaded.data) {
          setGame(reloaded.data);
          notifyGameRecordUpdated(reloaded.data, "game_join_canonical_command");
        }
        setSubmitting(null);
        window.location.href = buildCabinetGameUrl(cabinetUrl, actualGame.id);
        return;
      }

      const joiningProfile = levelProfileRef.current ?? profile;
      let myPlayer = buildMyPlayer(joiningProfile, actualGame);
      let participants = dedupePlayers(actualGame.participants ?? []);
      let waitlist = dedupePlayers(actualGame.waitlist ?? []);
      const exerciseId = resolveGameExerciseId(actualGame);

      participants = removePlayer(participants, myPhoneNorm, profile.id ?? null);
      waitlist = removePlayer(waitlist, myPhoneNorm, profile.id ?? null);

      let maxPlayers = resolveMaxPlayers(actualGame);
      const waitlistEnabled = resolveWaitlistEnabled(actualGame);
      let appliedStatus: JoinDecision = "NONE";

      if (isSplitPaymentGame(actualGame)) {
        const existingPayment = findMySplitPayment(actualGame, profile);
        const existingPaymentStatus = String(existingPayment?.status || "").trim().toUpperCase();
        const existingPaymentUrl =
          typeof existingPayment?.paymentUrl === "string" ? existingPayment.paymentUrl.trim() : "";

        if (existingPaymentStatus === "PAYMENT_PENDING" && existingPaymentUrl) {
          setSubmitting(null);
          window.location.href = existingPaymentUrl;
          return;
        }

        if (!session || session !== readAuthToken() || !loadedSessionCurrent.current()) {
          setDecisionError("Сеанс изменился. Обновите страницу.");
          setSubmitting(null);
          return;
        }
        const resolvedPaymentMode = explicitSplitPaymentMode ?? preferredSplitPaymentMode ?? "one_time";
        if (resolvedPaymentMode === "subscription" && restrictPrivateJoin(actualGame)
          && !splitSubscriptionOptions.some(option => option.subscriptionId === explicitClientSubscriptionId && option.residencyGameCandidate)) {
          setSubmitting(null);
          setDecisionError(privateGameNotice);
          return;
        }
        const currentPeriod = zavidovoPeriod(actualGame.booking?.studioId, actualGame.booking?.date);
        if (currentPeriod !== period || currentPeriod === "closed" || (opening
          && (explicitSplitPaymentMode !== "one_time" || !resolvedSplitOrdinaryShareAmount))) {
          setDecisionError(currentPeriod === "closed" ? ZAVIDOVO_CLOSED : ZAVIDOVO_UNCONFIRMED);
          setSubmitting(null);
          return;
        }
        if (!canStartSplitJoin()) { setDecisionError("Условия игры изменились. Проверьте стоимость ещё раз."); return; }
        if (LEGACY_ROSTER_BRIDGE_ENABLED && !canonicalReservationId) {
          const reservation = await apiCommandPadelGameRoster(actualGame.id, "JOIN_GAME");
          canonicalReservationId = reservation.data?.reservationId ?? null;
          if (
            reservation.error
            || reservation.data?.relation !== "SEAT_RESERVED"
            || !canonicalReservationId
          ) {
            setSubmitting(null);
            setDecisionError(reservation.error?.message || "Не удалось зарезервировать место перед оплатой");
            return;
          }
          const reservedRecord = await apiFetchPadelGameRecord(actualGame.id, { retries: 0, cache: "no-store" });
          if (!reservedRecord.error && reservedRecord.data?.id === actualGame.id
            && loadedSessionCurrent.current() && session === readAuthToken() && findMySplitPayment(reservedRecord.data, profile)) {
            setGame(reservedRecord.data);
            setDecisionError("Заявка на участие уже есть. Проверьте её в карточке игры.");
            setSubmitting(null);
            return;
          }
          const reservedError = newSplitJoinError(actualGame, reservedRecord.error ? null : reservedRecord.data, true);
          if (reservedError || !reservedRecord.data || !loadedSessionCurrent.current() || session !== readAuthToken()
            || resolveCanonicalReservationId(reservedRecord.data, profile) !== canonicalReservationId) {
            setSubmitting(null);
            setDecisionError(reservedError || JOIN_CHANGED);
            return;
          }
          actualGame = reservedRecord.data;
          setGame(actualGame);
          notifyGameRecordUpdated(actualGame, "game_join_split_reserved_canonical");
        }

        const booking = actualGame.booking;
        const bookingDate = booking?.date?.trim() || "";
        const bookingFromTime = booking?.timeFrom?.trim() || "";
        const bookingToTime = booking?.timeTo?.trim() || "";
        const bookingStudioId = booking?.studioId?.trim() || "";
        const bookingRoomId = booking?.roomId?.trim() || "";
        const bookingMasterServiceId = booking?.masterServiceId?.trim() || "";
        const bookingSubServiceIds = Array.isArray(booking?.subServiceIds)
          ? booking.subServiceIds.map((value) => value.trim()).filter(Boolean)
          : [];
        const bookingDurationMinutes = typeof booking?.durationMinutes === "number" && Number.isFinite(booking.durationMinutes)
          ? booking.durationMinutes
          : null;
        let shareCount = resolveSplitJoinShareCount(
          getSplitShareCount(actualGame),
          resolveMaxPlayers(actualGame),
        );
        let splitPaymentMeta = resolveSplitPaymentMetadata(actualGame) ?? {};
        const organizerUsedSubscription = String(
          splitPaymentMeta.selectedPaymentMode || "",
        ).trim().toLowerCase() === "subscription";
        const promoShareAmount = organizerUsedSubscription
          ? resolveSplitPromoShareAmount({
              config: splitPaymentPromoConfig,
              date: booking?.date,
              studioId: booking?.studioId,
              studioName: booking?.studioName,
              roomId: booking?.roomId,
              roomName: booking?.roomName,
              shareCount,
              durationMinutes: bookingDurationMinutes,
            })
          : null;
        const shareAmount = resolveSplitDisplayShareAmount({
          promoShareAmount,
          ordinaryShareAmount: resolvedSplitOrdinaryShareAmount,
          ordinaryStatus: splitOrdinaryPricing.status,
          storedShareAmount: getSplitShareAmount(actualGame),
          storedIsCanonical: hasCanonicalSplitSharePrice(splitPaymentMeta),
        }) ?? (shareCount === 2 ? 5000 : 2500);
        const paymentRef = generatePaymentRef();
        const successUrl = buildCurrentJoinUrl({
          [PAYMENT_REF_QUERY_KEY]: paymentRef,
          [SPLIT_JOIN_QUERY_KEY]: "paid",
        });
        const splitPaymentTotalAmount = (() => {
          const value = splitPaymentMeta.totalAmount;
          if (typeof value === "number" && Number.isFinite(value)) return value;
          if (typeof value === "string") {
            const parsed = Number(value.trim().replace(",", "."));
            return Number.isFinite(parsed) ? parsed : null;
          }
          return null;
        })();
        const splitPaymentOneTimeBaseAmount = (() => {
          const value = splitPaymentMeta.oneTimeBaseAmount ?? splitPaymentMeta.baseShareAmount;
          if (typeof value === "number" && Number.isFinite(value)) return value;
          if (typeof value === "string") {
            const parsed = Number(value.trim().replace(",", "."));
            return Number.isFinite(parsed) ? parsed : null;
          }
          return null;
        })();
        let currentPayments = Array.isArray(splitPaymentMeta.payments)
          ? splitPaymentMeta.payments.filter((item) => isRecord(item))
          : [];
        const usedSpots = new Set<number>(
          currentPayments
            .map((item) => (typeof item.spot === "number" && Number.isFinite(item.spot) ? Math.floor(item.spot) : null))
            .filter((item): item is number => item !== null && item > 0),
        );
        let nextSpot: number | null = null;
        for (let candidate = 1; candidate <= Math.max(maxPlayers, shareCount); candidate += 1) {
          if (!usedSpots.has(candidate)) {
            nextSpot = candidate;
            break;
          }
        }

        if (
          !bookingDate
          || !bookingFromTime
          || !bookingToTime
          || !bookingStudioId
          || !bookingRoomId
          || (resolvedPaymentMode === "one_time" && (!bookingMasterServiceId || bookingSubServiceIds.length === 0))
        ) {
          setSubmitting(null);
          setDecisionError("В игре нет точных данных Viva для расчёта стоимости участия");
          return;
        }
        if (!exerciseId) {
          setSubmitting(null);
          setDecisionError("В игре отсутствует exerciseId для оплаты участия");
          return;
        }

        let resolvedClientSubscriptionId: string | null = null;
        if (resolvedPaymentMode === "subscription") {
          const requestedClientSubscriptionId = String(explicitClientSubscriptionId || "").trim();
          if (!requestedClientSubscriptionId) {
            setSubmitting(null);
            setDecisionError("Выберите абонемент для списания");
            return;
          }
          resolvedClientSubscriptionId = requestedClientSubscriptionId;
        }
        if (!canStartSplitJoin()) { setDecisionError("Условия игры изменились. Проверьте стоимость ещё раз."); return; }
        const paymentResult = await apiCreatePadelSplitParticipantPayment(actualGame.id, {
          ...(canonicalReservationId ? { reservationId: canonicalReservationId } : {}),
          date: bookingDate,
          fromTime: bookingFromTime,
          toTime: bookingToTime,
          exerciseId,
          studioId: bookingStudioId,
          roomId: bookingRoomId,
          masterServiceId: bookingMasterServiceId || null,
          subServiceIds: bookingSubServiceIds,
          clientId: profile.id ?? null,
          clientPhone: profile.phone ?? null,
          paymentRef,
          paymentMode: resolvedPaymentMode,
          clientSubscriptionId: resolvedClientSubscriptionId,
          joinQuoteProductId: resolvedClientSubscriptionId
            ? joinPricePreview.bySubscriptionId[resolvedClientSubscriptionId]?.appliedSubscriptionProductId : undefined,
          baseRedirectUrl: successUrl,
          successUrl,
          failUrl: successUrl,
          shareCount,
          shareAmount,
          totalAmount: splitPaymentTotalAmount,
          oneTimeBaseAmount: splitPaymentOneTimeBaseAmount,
          shareAmountIncludesDuration: true,
          durationMinutes: bookingDurationMinutes,
          maxClientsCount: Math.max(maxPlayers, shareCount),
          spot: nextSpot,
          paymentDeadlineMinutes: SPLIT_PARTICIPANT_PAYMENT_DEADLINE_MINUTES,
          expectedPricingPolicy: isRecord(splitPaymentMeta.pricingPolicy)
            ? splitPaymentMeta.pricingPolicy
            : null,
        });

        if (paymentResult.error || !paymentResult.data) {
          if (canonicalReservationId) {
            const fresh = await apiFetchPadelGameRecord(actualGame.id, { retries: 0, cache: "no-store" });
            if (fresh.data) setGame(fresh.data);
          }
          setSubmitting(null);
          const dailyLimitMessage = resolvedPaymentMode === "subscription"
            ? resolveSubscriptionCategoryDailyLimitErrorMessage(paymentResult.error)
            : null;
          if (dailyLimitMessage) {
            setDecisionError(dailyLimitMessage);
          } else if (resolvedPaymentMode === "subscription") {
            const decision = resolveSubscriptionDecisionPresentation({
              action: "JOIN_GAME",
              requestedPaymentMode: "subscription",
              durationMinutes: bookingDurationMinutes,
              error: paymentResult.error,
            });
            if (decision.reasonCode?.startsWith("JOIN_INVOICE_")) {
              setInvoiceReview({ gameId: actualGame.id, actor: profile.id });
            }
            setDecisionError(formatSubscriptionDecisionPresentation(decision));
          } else {
            setDecisionError(paymentResult.error?.message || "Не удалось создать оплату участия");
          }
          return;
        }

        if (paymentResult.data.checkoutStored) {
          const checkout = paymentResult.data;
          setSubmitting(null);
          if (!checkout.paymentUrl || !checkout.paymentRef || !checkout.bookingId) {
            setDecisionError("Не удалось открыть сохранённую оплату. Обновите карточку игры.");
            return;
          }
          window.location.href = checkout.paymentUrl;
          return;
        }

        const subscriptionDecisionNotice = resolvedPaymentMode === "subscription"
          ? formatSubscriptionDecisionPresentation(resolveSubscriptionDecisionPresentation({
              action: "JOIN_GAME",
              requestedPaymentMode: "subscription",
              durationMinutes: bookingDurationMinutes,
              result: paymentResult.data,
            }))
          : null;

        if (LEGACY_ROSTER_BRIDGE_ENABLED) {
          const bookingId = paymentResult.data.bookingId?.trim() || "";
          const operationType = paymentResult.data.selectedPaymentMode === "subscription"
            && !paymentResult.data.paymentUrl && !paymentResult.data.transactionId && paymentResult.data.toPayMinor === 0
            ? "SUBSCRIPTION_BOOKING" as const
            : "TRANSACTION" as const;
          const operationId = operationType === "SUBSCRIPTION_BOOKING"
            ? bookingId
            : paymentResult.data.transactionId?.trim() || "";
          if (!canonicalReservationId || !bookingId || !operationId) {
            setSubmitting(null);
            setDecisionError("Viva не вернула данные, необходимые для защищённой проверки оплаты");
            return;
          }
          const pendingConfirmation = {
            gameId: actualGame.id,
            paymentRef,
            reservationId: canonicalReservationId,
            operationType,
            operationId,
            bookingId,
            clientId: profile.id?.trim() || null,
            createdAt: new Date().toISOString(),
          };
          const isPaidWithoutRedirect = !paymentResult.data.paymentUrl && paymentResult.data.toPay <= 0;
          const confirmationStored = savePendingSplitRosterPaymentConfirmation(pendingConfirmation);
          if (!confirmationStored && !isPaidWithoutRedirect) {
            setSubmitting(null);
            setDecisionError("Не удалось сохранить защищённые данные оплаты. Разрешите локальное хранилище и повторите.");
            return;
          }
          if (isPaidWithoutRedirect) {
            const confirmation = await apiConfirmPadelGameRosterPayment(actualGame.id, pendingConfirmation);
            if (confirmation.error) {
              setSubmitting(null);
              setDecisionError(confirmation.error.message || "Не удалось проверить списание абонемента");
              return;
            }
            const confirmedRecord = await apiFetchPadelGameRecord(actualGame.id);
            if (!confirmedRecord.data) {
              setDecisionError("Оплата подтверждена. Обновите игру для проверки состава.");
              setSubmitting(null);
              return;
            }
            removePendingSplitRosterPaymentConfirmation(paymentRef);
            if (confirmedRecord.data) {
              setGame(confirmedRecord.data);
              notifyGameRecordUpdated(confirmedRecord.data, "game_join_split_confirmed_canonical");
            }
            pushCabinetFlashNotice(subscriptionDecisionNotice);
            setSubmitting(null);
            window.location.href = buildCabinetGameUrl(cabinetUrl, actualGame.id);
            return;
          }
          if (!paymentResult.data.paymentUrl) {
            setSubmitting(null);
            setDecisionError("Не удалось получить ссылку на оплату участия");
            return;
          }
          pushCabinetFlashNotice(subscriptionDecisionNotice);
          setSubmitting(null);
          window.location.href = paymentResult.data.paymentUrl;
          return;
        }

        const confirmedBase = await apiFetchPadelGameRecord(actualGame.id, { retries: 0, cache: "no-store" });
        if (confirmedBase.error || confirmedBase.data?.id !== actualGame.id
          || resolveGameExerciseId(confirmedBase.data) !== (paymentResult.data.exerciseId || exerciseId)) {
          setSubmitting(null);
          setDecisionError("Бронь создана, но не удалось обновить состав. Обновите игру перед проверкой участия.");
          return;
        }
        actualGame = confirmedBase.data;
        myPlayer = buildMyPlayer(joiningProfile, actualGame);
        maxPlayers = resolveMaxPlayers(actualGame);
        shareCount = resolveSplitJoinShareCount(getSplitShareCount(actualGame), maxPlayers);
        participants = removePlayer(dedupePlayers(actualGame.participants ?? []), myPhoneNorm, profile.id ?? null);
        waitlist = removePlayer(dedupePlayers(actualGame.waitlist ?? []), myPhoneNorm, profile.id ?? null);
        splitPaymentMeta = resolveSplitPaymentMetadata(actualGame) ?? {};
        currentPayments = Array.isArray(splitPaymentMeta.payments) ? splitPaymentMeta.payments.filter(isRecord) : [];
        const isPaidWithoutRedirect = !paymentResult.data.paymentUrl && paymentResult.data.toPay <= 0;
        if (!paymentResult.data.paymentUrl && !isPaidWithoutRedirect) {
          setSubmitting(null);
          setDecisionError("Не удалось получить ссылку на оплату участия");
          return;
        }

        const nowIso = new Date().toISOString();
        const resolvedPaymentDeadlineAt = paymentResult.data.deadlineAt
          ?? new Date(Date.now() + SPLIT_PARTICIPANT_PAYMENT_DEADLINE_MINUTES * 60 * 1000).toISOString();
        const paymentStatus = isPaidWithoutRedirect ? "PAID" : "PAYMENT_PENDING";
        if (isPaidWithoutRedirect && participants.length < maxPlayers) {
          participants.push({
            ...myPlayer,
            source: "INVITE_LINK",
            status: "CONFIRMED",
          });
          appliedStatus = "JOINED";
        } else {
          waitlist.push({
            ...myPlayer,
            source: "INVITE_LINK",
            status: "PENDING",
          });
          appliedStatus = "WAITLIST";
        }

        const metadata: Record<string, unknown> = isRecord(actualGame.metadata)
          ? { ...actualGame.metadata }
          : {};
        const currentMetadataBookingIds = parseBookingIdsFromUnknown(metadata.bookingIds);
        const joinResponses = isRecord(metadata.joinResponses)
          ? { ...metadata.joinResponses as Record<string, unknown> }
          : {};
        joinResponses[myPhoneNorm] = {
          status: paymentStatus,
          comment: comment.trim() || null,
          updatedAt: nowIso,
          playerName: myPlayer.name,
          playerId: myPlayer.id ?? null,
          paymentRef,
        };
        metadata.joinResponses = joinResponses;
        metadata.lastJoinUpdateAt = nowIso;
        metadata.splitPayment = {
          ...splitPaymentMeta,
          enabled: true,
          status: "ACTIVE",
          shareCount,
          // The server re-derives the share before charging; persist its value so a
          // browser-side fallback can never become the stored participant price.
          shareAmount: toFiniteNumber(paymentResult.data.shareAmount) ?? shareAmount,
          bookingIds: [
            ...new Set([
              ...(Array.isArray(splitPaymentMeta.bookingIds) ? splitPaymentMeta.bookingIds : []),
              paymentResult.data.bookingId,
            ].filter(Boolean)),
          ],
          payments: [
            ...currentPayments.filter((item) => {
              const itemPhone = normalizePhone(
                typeof item.phoneNorm === "string"
                  ? item.phoneNorm
                  : (typeof item.phone === "string" ? item.phone : null),
              );
              const itemId = typeof item.clientId === "string" ? item.clientId : null;
              if (myPhoneNorm && itemPhone === myPhoneNorm) return false;
              if (profile.id && itemId === profile.id) return false;
              return true;
            }),
            {
              role: "PARTICIPANT",
              status: paymentStatus,
              paymentRef,
              clientId: profile.id ?? null,
              phone: profile.phone ?? null,
              phoneNorm: myPhoneNorm,
              bookingId: paymentResult.data.bookingId,
              productId: paymentResult.data.productId,
              transactionId: paymentResult.data.transactionId,
              paymentUrl: paymentResult.data.paymentUrl,
              amount: paymentResult.data.toPay,
              amountMinor: paymentResult.data.toPayMinor,
              spot: paymentResult.data.spot ?? nextSpot,
              deadlineAt: resolvedPaymentDeadlineAt,
              expiresAt: resolvedPaymentDeadlineAt,
              createdAt: nowIso,
              paidAt: isPaidWithoutRedirect ? nowIso : null,
            },
          ],
        };
        metadata.bookingIds = Array.from(new Set([
          ...currentMetadataBookingIds,
          ...parseBookingIdsFromUnknown(splitPaymentMeta.bookingIds),
          paymentResult.data.bookingId,
        ].filter(Boolean)));

        const updateResult = await apiUpdatePadelGameRecord(actualGame.id, {
          expectedUpdatedAt: actualGame.updatedAt ?? null,
          participants,
          waitlist,
          metadata,
        });

        if (updateResult.conflictRecord) {
          const canonical = updateResult.conflictRecord;
          setGame((prev) => (prev?.id === actualGame.id ? canonical : prev));
        }
        if (updateResult.error) {
          setSubmitting(null);
          setDecisionError(updateResult.error.message || "Не удалось сохранить оплату участия");
          return;
        }

        notifyGameRecordUpdated(
          updateResult.data ?? {
            ...actualGame,
            participants,
            waitlist,
            metadata,
          },
          "game_join_split_update",
        );

        if (isPaidWithoutRedirect) {
          pushCabinetFlashNotice(subscriptionDecisionNotice);
          setSubmitting(null);
          window.location.href = buildCabinetGameUrl(cabinetUrl, actualGame.id);
          return;
        }

        setSubmitting(null);
        pushCabinetFlashNotice(subscriptionDecisionNotice);
        window.location.href = paymentResult.data.paymentUrl || buildCabinetGameUrl(cabinetUrl, actualGame.id);
        return;
      }

      const localMembershipId = createLocalMembershipId();
      const localJoinPlayer: PadelGamePlayer = {
        ...myPlayer,
        membershipId: localMembershipId,
      };

      if (participants.length < maxPlayers) {
        participants.push({
          ...localJoinPlayer,
          source: "INVITE_LINK",
          status: "CONFIRMED",
        });
        appliedStatus = "JOINED";
      } else if (waitlistEnabled) {
        waitlist.push({
          ...localJoinPlayer,
          source: "INVITE_LINK",
          status: "WAITLIST",
        });
        appliedStatus = "WAITLIST";
      } else {
        setSubmitting(null);
        setDecisionError("В игре нет свободных мест");
        return;
      }

      const nowIso = new Date().toISOString();
      const metadata: Record<string, unknown> = isRecord(actualGame.metadata)
        ? { ...actualGame.metadata }
        : {};
      const joinResponses = isRecord(metadata.joinResponses)
        ? { ...metadata.joinResponses as Record<string, unknown> }
        : {};
      joinResponses[myPhoneNorm] = {
        status: appliedStatus,
        comment: comment.trim() || null,
        updatedAt: nowIso,
        playerName: localJoinPlayer.name,
        playerId: localJoinPlayer.id ?? null,
        membershipId: localMembershipId,
      };
      metadata.joinResponses = joinResponses;
      metadata.lastJoinUpdateAt = nowIso;
      const updateResult = await apiUpdatePadelGameRecord(actualGame.id, {
        expectedUpdatedAt: actualGame.updatedAt ?? null,
        participants,
        waitlist,
        metadata,
      });

      if (updateResult.conflictRecord) {
        const canonical = updateResult.conflictRecord;
        setGame((prev) => (prev?.id === actualGame.id ? canonical : prev));
      }
      if (updateResult.error) {
        setDecisionError(updateResult.error.message || "Не удалось обновить участие");
        setSubmitting(null);
        return;
      }

      const reloaded = await apiFetchPadelGameRecord(actualGame.id);
      if (reloaded.data) {
        setGame(reloaded.data);
        notifyGameRecordUpdated(reloaded.data, "game_join_update");
      } else if (updateResult.data) {
        const merged = mergeRecord(actualGame, updateResult.data);
        setGame(merged);
        notifyGameRecordUpdated(merged, "game_join_update");
      }

      setSubmitting(null);
      window.location.href = buildCabinetGameUrl(cabinetUrl, actualGame.id);
    },
    [
      period,
      opening,
      joinPricePreview.bySubscriptionId,
      joinPricePreview.gameConflict,
      canStartSplitJoin,
      invoiceHolds,
      ownInvoiceHold,
      cabinetUrl,
      comment,
      game,
      preferredSplitPaymentMode,
      splitSubscriptionOptions,
      checkLevel,
      levelProfileRef,
      previewSubscriptionUsageShadow,
      profile,
      rejectSubscriptionUsageShadowAction,
      resolvedSplitOrdinaryShareAmount,
      splitOrdinaryPricing.status,
      splitPaymentPromoConfig,
      subscriptionUsageShadowJoinPreview,
      subscriptionUsageShadowEnabled,
    ],
  );

  const submitDecision = useCallback(async (
    target: "join" | "decline" | "waitlist",
    explicitSplitPaymentMode?: "subscription" | "one_time",
    explicitClientSubscriptionId?: string | null,
  ) => {
    if (decisionSubmissionInFlightRef.current) return;
    decisionSubmissionInFlightRef.current = true;
    try {
      await applyDecision(target, explicitSplitPaymentMode, explicitClientSubscriptionId);
    } catch (unexpectedError) {
      const requestedPaymentMode = explicitSplitPaymentMode ?? preferredSplitPaymentMode;
      if (target === "join" && requestedPaymentMode === "subscription") {
        setDecisionError(formatSubscriptionDecisionPresentation(
          resolveSubscriptionDecisionPresentation({
            action: "JOIN_GAME",
            requestedPaymentMode: "subscription",
            durationMinutes: game?.booking?.durationMinutes,
            error: { status: null, message: "Ошибка сети", raw: unexpectedError },
          }),
        ));
      } else {
        setDecisionError("Временная техническая ошибка. Повторите попытку.");
      }
    } finally {
      decisionSubmissionInFlightRef.current = false;
      setSubmitting(null);
    }
  }, [applyDecision, game?.booking?.durationMinutes, preferredSplitPaymentMode]);

  if (loading) {
    return (
      <div className="app-container game-container">
        <div className="game-empty">Загружаем данные игры...</div>
      </div>
    );
  }

  if (error || !game) {
    return (
      <div className="app-container game-container">
        <div className="page-header">
          {canReturnToGameAtlas() && (
            <button className="page-back" type="button" onClick={() => navigateBackFromGameJoin(cabinetUrl)}>
              Назад к играм
            </button>
          )}
          <div className="page-title">Приглашение в игру</div>
        </div>
        <div className="game-section">
          <div className="game-empty game-pay-error">{error || "Игра не найдена"}</div>
        </div>
        <div className="game-section">
          <button
            className="section-cta"
            type="button"
            onClick={() => navigateBackFromGameJoin(cabinetUrl)}
          >
            Вернуться в личный кабинет
          </button>
        </div>
      </div>
    );
  }

  const dateLabel = toDateLabel(game.booking?.date);
  const timeLabel =
    game.booking?.timeFrom && game.booking?.timeTo
      ? `${game.booking.timeFrom} - ${game.booking.timeTo}`
      : "Время уточняется";
  const courtLabel = game.booking?.roomName || "Корт";
  const stationLabel = game.booking?.studioName || "Станция";
  const alreadyJoined = myDecision === "JOINED";
  const splitPaymentGame = isSplitPaymentGame(game);
  // An offered or reserved seat belongs to this viewer. The public participant
  // count may still include the previous player when the offer arrives.
  const mySeat = LEGACY_ROSTER_BRIDGE_ENABLED && profile && resolveCanonicalReservationId(game, profile);
  const fullForViewer = !mySeat && (viewerQueue(game, profile?.id)?.full ?? isFullForJoin(game, profile?.id, invoiceHolds));
  const showWaitlist = LEGACY_ROSTER_BRIDGE_ENABLED && profile
    && (myDecision === "WAITLIST" || fullForViewer)
    && !mySeat && !findMySplitPayment(game, profile);
  const splitShareAmount = resolveSplitDisplayShareAmount({
    promoShareAmount: opening ? null : resolvedSplitPromoShareAmount,
    ordinaryShareAmount: resolvedSplitOrdinaryShareAmount,
    ordinaryStatus: splitOrdinaryPricing.status,
    storedShareAmount: opening ? null : splitStoredShareAmount,
    storedIsCanonical: splitStoredPriceIsCanonical,
  });
  const splitShareCount = getSplitShareCount(game) ?? (resolveMaxPlayers(game) <= DEFAULT_SINGLES_MAX_PLAYERS ? 2 : 4);
  const canPrimaryAction = submitting === null
    && !confirmingSplitPaymentRef
    && !subscriptionUsageShadow.busy;
  const canDecline = submitting === null
    && !confirmingSplitPaymentRef
    && !subscriptionUsageShadow.busy;
  const splitJoinOneTimeLabel =
    submitting === "join"
      ? "Готовим оплату..."
      : `Оплатить стоимость${splitShareAmount != null ? ` · ${formatPrice(splitShareAmount)} ₽` : ""}`;
  const joinButtonLabel = splitPaymentGame
    ? (submitting === "join"
        ? "Готовим оплату..."
        : (
          preferredSplitPaymentMode === "subscription"
            ? "Списать с абонемента"
            : `Оплатить стоимость${splitShareAmount != null ? ` · ${formatPrice(splitShareAmount)} ₽` : ""}`
        ))
    : (submitting === "join" ? "Сохраняем..." : "Присоединиться");
  const primaryButtonLabel = alreadyJoined ? "Открыть игру" : joinButtonLabel;

  const matrixJoin = !CLUB_ON_SITE_BOOKING && (import.meta.env.VITE_LK1_MATRIX_JOIN === "1"
      || import.meta.env.VITE_LK1_CREATE_SCHEDULE === "1");
  const currentPayment = splitPaymentGame && profile ? findMySplitPayment(game, profile) : null;
  return (
    <div data-matrix-route={matrixJoin ? "JOIN" : undefined} className="app-container game-container game-join-container">
      {matrixJoin && <style>{joinSkin}</style>}
      {levelOnboardingDialog}
      <div className="page-header">
        <button className="page-back" type="button" onClick={() => navigateBackFromGameJoin(cabinetUrl)}>
          {canReturnToGameAtlas() ? "Назад к играм" : "В личный кабинет"}
        </button>
        <div className="page-title">Приглашение в игру</div>
      </div>

      <div className="game-section">
        <div className="details-card">
          <div className="details-row">
            <div>
              <div className="details-date details-date-capitalize">{dateLabel}</div>
              <div className="details-time">{timeLabel}</div>
              <div className="details-time details-time-strong">{courtLabel}</div>
              <div className="details-time">{stationLabel}</div>
              <EventAllowedLevel event={game} />
            </div>
          </div>
        </div>
      </div>

      <div className="game-section">
        <div className="game-join-status">{statusLabel}</div>
        {confirmingSplitPaymentRef && (
          <div className="game-empty">Подтверждаем оплату участия...</div>
        )}
        {splitPaymentGame && splitShareAmount != null && (
          <div className="game-split-join-summary">
            <span>{formatPrice(splitShareAmount)} ₽ за участие</span>
            {splitShareCount != null && <span>{splitShareCount === 2 ? "2 игрока" : "4 игрока"}</span>}
          </div>
        )}
      </div>

      {!alreadyJoined && (
        <div className="game-section">
          <div className="game-section-title">Комментарий к ответу</div>
          <textarea
            className="game-input game-join-comment"
            placeholder="Например: буду с партнером / опоздаю на 10 минут"
            value={comment}
            onChange={(event) => setComment(event.target.value.slice(0, 300))}
          />
        </div>
      )}

      {decisionError && (
        <div className="game-section">
          <div className="game-empty game-pay-error">{decisionError}</div>
        </div>
      )}

      <SubscriptionUsageShadowPanel controller={subscriptionUsageShadow} />

      <div className="game-section game-join-actions">
        {profile?.id && <SplitOffer game={game} clientId={profile.id} refresh={setGame} />}
        {profile?.id && dispatchedSeat(game, profile.id) ? (
          <SplitSeatRecovery game={game} clientId={profile.id} refresh={setGame} />
        ) : LEGACY_ROSTER_BRIDGE_ENABLED && Boolean(game.metadata?.canonicalRosterProjection) && profile?.id
          && !canonicalViewerId(game, profile.id) ? (
          <button type="button" className="section-cta" onClick={() => void loadData()}>Повторить проверку участия</button>
        ) : subscriptionUsageShadowEnabled ? (
          <button
            className="section-cta"
            type="button"
            disabled={!canPrimaryAction}
            onClick={() => {
              void submitDecision("join");
            }}
          >
            {subscriptionUsageShadow.busy
              ? "Проверяем ограничения..."
              : "Проверить присоединение без записи"}
          </button>
        ) : ownInvoiceHold && !alreadyJoined ? (
          heldInvoiceUrl(invoiceHolds, profile?.id, currentPayment, currentPayment) ? (
            <button type="button" className="section-cta" disabled={!canPrimaryAction}
              onClick={() => { void submitDecision("join"); }}>Оплатить</button>
          ) :
          <p role="status">Если ссылка на оплату не появилась, напишите в поддержку. Повторно записываться не нужно.</p>
        ) : showWaitlist && !alreadyJoined ? (
          <button type="button" className="section-cta" disabled={!canPrimaryAction || !resolveWaitlistEnabled(game) || myDecision === "WAITLIST"}
            onClick={() => { void submitDecision("waitlist"); }}>
            {myDecision === "WAITLIST" ? "Вы в листе ожидания" : resolveWaitlistEnabled(game) ? "В лист ожидания" : "Нет мест"}
          </button>
        ) : splitPaymentGame && !alreadyJoined && period !== "ordinary"
          && !(profile && findMySplitPayment(game, profile)?.status === "PAYMENT_PENDING") ? (
          <div className="game-join-split-pay-actions">
            <p role="status">{period === "closed" ? ZAVIDOVO_CLOSED
              : splitOrdinaryPricing.status === "pending" ? "Проверяем стоимость…"
              : splitShareAmount ? ZAVIDOVO_NOTICE : ZAVIDOVO_UNCONFIRMED}</p>
            <button type="button" className="game-join-split-pay-option game-join-split-pay-option-primary"
              disabled={!opening || !canPrimaryAction || !splitShareAmount}
              onClick={() => { void submitDecision("join", "one_time"); }}>
              {splitJoinOneTimeLabel}
            </button>
          </div>
        ) : splitPaymentGame && !alreadyJoined && (!currentPayment || isSplitPaymentInactiveStatus(currentPayment.status)) && joinPricePreview.gameConflict ? (
          <div className="game-join-split-pay-actions">
            <p role="alert" className="game-pay-error">{joinPricePreview.gameConflict}</p>
            <button type="button" className="game-summary-edit-button" disabled={joinPricePreview.state === "checking"}
              onClick={() => { if (splitSubscriptionsError || !splitSubscriptionOptions.length) void loadSplitSubscriptionOptions(); else joinPricePreview.refresh(); }}>Проверить снова</button>
          </div>
        ) : matrixJoin && splitPaymentGame && !alreadyJoined ? (
          currentPayment && !isSplitPaymentInactiveStatus(currentPayment.status) ? (
            <button type="button" className="section-cta" disabled={!canPrimaryAction}
              onClick={() => { void submitDecision("join"); }}>
              {currentPayment.status === "PAYMENT_PENDING" && currentPayment.paymentUrl ? "Оплатить" : "Открыть игру"}
            </button>
          ) : (
            <JoinPaymentMatrix privateGame={privateJoin} offerCheck={joinOfferCheck} duration={game.booking?.durationMinutes ?? 0}
              key={JSON.stringify([game.id, profile?.id])}
              options={splitSubscriptionOptions} preview={joinPricePreview}
              count={splitShareCount} share={splitShareAmount}
              loading={splitSubscriptionsLoading} error={splitSubscriptionsError}
              disabled={!canPrimaryAction || joinPricePreview.joinChecking} busy={submitting === "join"}
              full={fullForViewer}
              onRefresh={() => { void loadSplitSubscriptionOptions().then(joinPricePreview.refresh); }}
              onJoin={(mode, id) => { void submitDecision("join", mode, id); }} />
          )
        ) : splitPaymentGame && !alreadyJoined ? (
          <div className="game-join-split-pay-actions">
            {privateJoin && <p role="status">{privateGameNotice}</p>}
            {splitSubscriptionsLoading && (
              <div className="game-empty">Проверяем доступные абонементы...</div>
            )}
            {!splitSubscriptionsLoading && splitSubscriptionsError && (
              <div className="game-empty game-pay-error">
                {splitSubscriptionsError}
                <button
                  className="game-join-split-pay-option"
                  type="button"
                  disabled={!canPrimaryAction}
                  onClick={() => {
                    void loadSplitSubscriptionOptions();
                  }}
                >
                  Проверить снова
                </button>
              </div>
            )}
            {!splitSubscriptionsLoading
              && !splitSubscriptionsError
              && !privateJoin && splitSubscriptionOptions.length === 0 && (
              <div className="game-empty">
                Подходящий абонемент не найден<br />
                <button type="button" className="game-summary-edit-button" disabled={!canPrimaryAction}
                  onClick={() => { void loadSplitSubscriptionOptions(); }}>
                  Проверить снова
                </button>
              </div>
            )}
            {!splitSubscriptionsLoading
              && !splitSubscriptionsError
              && splitSubscriptionOptions.length > 0 && (
              <JoinSubscriptionOptions options={splitSubscriptionOptions} preview={joinPricePreview} share={splitShareAmount}
                disabled={!canPrimaryAction} shareLabel={`1/${splitShareCount}`}
                onRefresh={() => { void loadSplitSubscriptionOptions().then(joinPricePreview.refresh); }}
                onJoin={id => { void submitDecision("join", "subscription", id); }} />
            )}
            <button
              className="game-join-split-pay-option game-join-split-pay-option-primary"
              type="button"
              disabled={!canPrimaryAction || joinPricePreview.joinChecking}
              onClick={() => {
                void submitDecision("join", "one_time");
              }}
            >
              {splitJoinOneTimeLabel}
            </button>
          </div>
        ) : (
          <button
            className="section-cta"
            type="button"
            disabled={!canPrimaryAction}
            onClick={() => {
              if (alreadyJoined) {
                window.location.href = buildCabinetGameUrl(cabinetUrl, game.id);
                return;
              }
              void submitDecision("join");
            }}
          >
            {primaryButtonLabel}
          </button>
        )}
        <button
          className="section-cta section-cta-secondary"
          type="button"
          disabled={!canDecline}
          onClick={() => {
            void submitDecision("decline");
          }}
        >
          {subscriptionUsageShadowEnabled
            ? "Выход отключён в DEV-shadow"
            : submitting === "decline" ? "Сохраняем..." : "Выйти"}
        </button>
      </div>
    </div>
  );
}
