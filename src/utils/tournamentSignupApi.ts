import { isKidsAcademyTraining, isKidsTrainingProduct, isPiterKidsAcademyTraining, needsKidsTrainingIdentity, withKidsTrainingIdentity, needsPadelKidsIdentity, resolvePadelKidsVisits } from "./kidsTrainingSubscriptions";
import { isSpanishTrainingExercise } from "./spanishTrainingExclusion";
import { isTopokratyExercise } from "./topokratyExclusion";
import { prefetchEventDiscount } from "../lk-pilot/prefetchEventDiscount";
import { RESIDENCY_PRODUCT_ID } from "../residency/residencyPurchase";
import {
  API_BASE,
  PHAB_API_BASE,
  SERV2,
  SERV2_FALLBACK,
  TENANT_KEY,
  TRIAL_GROUP_CHECKOUT_ENABLED,
} from "../consts/api_config";
import {
  apiFetchSubscriptionDailyLimitBookings,
  apiFetchSubscriptions,
  apiFetchTournamentParticipants,
  apiRefreshTournamentParticipants,
  apiFetchSubscriptioName,
  isSubscriptionNameLookupId,
  apiReleaseSubscriptionBookingClaim,
  apiCancelBooking,
  apiVerifyBookingCancellation,
  getServ2Origin,
  request,
  type ApiResult,
  type ExerciseBooking,
  type TournamentParticipantsRefreshResult,
  type UserProfileType,
} from "./apiClient";
import { isStableTournamentClientId } from "./tournamentRosterSearch";
import { readAuthToken } from "./authTokenStorage";
import { SubscriptionRejoinTracker } from "./subscriptionRejoin";
import { isTrialGroupTraining, trialGroupCheckoutOperationId, clearTrialGroupCheckoutOperations } from "./trialGroupTraining";
import { appendCurrentAuthModeToNavigableUrl } from "./authMode";
import { buildProjectUrlCandidates } from "./lkApiBaseUrls";
import {
  findBookingCancellationActionByRefundMethod,
  resolveBookingCancellationPlan,
  type BookingCancellationOptionsResponse,
  type BookingCancellationRefundMethod,
} from "./bookingCancellation";
import {
  buildTournamentCustomEnergyDiscountReason,
  buildTournamentCustomEnergyProduct,
  buildTournamentVivaTransactionProductPayload,
  resolveTournamentCustomPricing,
  toTournamentRubMinorAmount,
  type TournamentCustomPricing,
  type TournamentCustomPricingProductFields,
} from "./tournamentCustomPricing";
import { resolveTournamentSignupExerciseId } from "./tournamentExerciseId";
import {
  confirmsNoOwnedResidency,
  isResidentDayMembershipOffer,
  isResidentDayTournament,
  normalizeTournamentPricingPreviewSnapshot,
  normalizeTournamentPromoOnlyOfferSnapshot,
  type TournamentPricingPreview,
  type TournamentPricingPromoOnlyOffer,
} from "./tournamentPricingPreview";
import { isTournamentSignupPayloadCancelled } from "./tournamentSignupCancellation";
import {
  hasExactResidentDayProduct,
  isExactResidentDayTournament,
  matchesResidentDayConfirmation,
  normalizeResidentDayQuote,
  type ResidentDayQuote,
} from "./tournamentResidentDay";
import {
  createAvailableTournamentVivaRegistrationState,
  isTournamentVivaBookingForExercise,
  isTournamentVivaBookingInactive,
  selectTournamentVivaBooking,
  selectTournamentVivaOwnBooking,
} from "./tournamentVivaBookingIdentity";
import {
  buildSubscriptionCategoryDailyLimitApiError,
  resolveSubscriptionCategoryDailyLimitCategoryFromEvent,
  resolveSubscriptionCategoryDailyLimitConflictFromBookings,
  resolveSubscriptionCategoryDailyLimitDateFromEvent,
  subscriptionPlanAllowsDailyLimitCategory,
} from "./subscriptionCategoryDailyLimit";
import {
  normalizeTournamentSignupListSnapshotState,
  type TournamentSignupListSnapshotState,
} from "./tournamentSignupListSnapshot";
import { matchGroupVisit, type GroupVisit } from "./groupVisitConfirmation";
import { pollSubscriptionBookingConfirmation } from "./subscriptionBookingConfirmation";

import { isGroupSubscriptionDiscountQuote, type GroupSubscriptionQuote } from "./groupSubscriptionDiscount";
import { oneTimeTournamentDirection, isTournamentSubscriptionDiscountQuote, type TournamentSubscriptionDiscountQuote } from "./tournamentSubscriptionDiscount";

// B-owned rollout interlock, not a runtime capability signal. Keep DEV/PROD
// closed until compatible deployed HUB behavior is proven and frontend
// enablement is separately approved; changing this constant requires review.
// A DEV URL, owned subscription or client flag cannot prove backend readiness.
const LK1_MONEY_DISCOUNT_CHECKOUT_ENABLED = false;
// Keep the deployed FPR path in ordinary builds. An explicit opt-out is for recovery only.
const LK1_FPR_V5_ENABLED = import.meta.env?.VITE_LK1_FPR_V5_ENABLED !== "false";

export type { TournamentSignupListSnapshotState } from "./tournamentSignupListSnapshot";

export type TournamentSignupStatus = "AVAILABLE" | "REGISTERED" | "WAITLIST" | "FULL" | "CLOSED" | "CANCELLED";

export interface TournamentSignupSummary {
  id: string;
  exerciseId: string;
  studioId: string | null;
  title: string;
  startsAt: string | null;
  endsAt: string | null;
  date: string | null;
  timeLabel: string;
  studioName: string | null;
  address: string | null;
  format: string | null;
  levelLabel: string | null;
  genderLabel: string | null;
  priceLabel: string | null;
  participantsCount: number | null;
  maxParticipants: number | null;
  waitlistCount: number | null;
  status: TournamentSignupStatus;
  trainerName: string | null;
  trainerAvatarUrl: string | null;
  publicUrl: string | null;
  storedPricingPreview: TournamentPricingPreview | null;
  storedHasFriendlySubscriptionTag: boolean;
  storedSummerSubscriptionOffer: TournamentPricingPromoOnlyOffer | null;
  raw: unknown;
}

export type TournamentSignupListResult = ApiResult<TournamentSignupSummary[]> & {
  snapshot: TournamentSignupListSnapshotState | null;
};

export interface TournamentSignupDetail extends TournamentSignupSummary {
  description: string | null;
  rules: string | null;
  registration: TournamentRegistrationState | null;
}

export interface TournamentMechanicsVivaRefreshResult {
  refreshed: boolean;
  reason: "refreshed" | "cooldown" | "refresh_failed";
  date: string;
  snapshotAvailable: boolean;
  tournaments: TournamentSignupSummary[];
  removedExerciseIds: string[];
  refreshedAt: string | null;
  retryAfterMs: number | null;
  persisted: boolean | null;
}

export interface TournamentRegistrationState {
  status: "NONE" | "REGISTERED" | "WAITLIST" | "PAYMENT_PENDING";
  bookingId?: string | null;
  placeNumber: number | null;
  waitlistNumber: number | null;
  canRegister: boolean;
  canCancel: boolean;
  message: string | null;
  levelDenialReason?: string;
  paymentUrl?: string | null;
  paymentExpiresAt?: string | null;
  paymentStatusVerified?: boolean;
  residentDayPayment?: "paid-candidate" | "unverified";
  residentDayCheckout?: true;
}

export type TournamentVivaProductType =
  | "SERVICE"
  | "GOODS"
  | "INSTANT_SUB_SERVICE"
  | "ADVANCE_SUB_SERVICE"
  | "COMMISSION"
  | "FULL_PAYMENT_SERVICE"
  | "SUBSCRIPTION"
  | "DEPOSIT";

export interface TournamentVivaProduct {
  id: string;
  name: string;
  type: TournamentVivaProductType;
  cost: number | null;
  visitsTotal: number | null;
  source: "client-subscription" | "client-one-time" | "one-time" | "subscription" | "custom-tournament-energy";
  raw: unknown;
  lk1MoneyDiscountCandidate?: boolean;
  groupDiscountQuote?: GroupSubscriptionQuote;
  tournamentDiscountQuote?: TournamentSubscriptionDiscountQuote;
  residentDayQuote?: ResidentDayQuote;
  priceLabel?: TournamentCustomPricingProductFields["priceLabel"];
  baseAmount?: TournamentCustomPricingProductFields["baseAmount"];
  discountAmount?: TournamentCustomPricingProductFields["discountAmount"];
  targetAmount?: TournamentCustomPricingProductFields["targetAmount"];
  isCustomTournamentEnergy?: TournamentCustomPricingProductFields["isCustomTournamentEnergy"];
}

export interface TournamentVivaCheckout {
  /** Only a successful exercise read can bind a category-specific offer. */
  verifiedExerciseId?: string;
  /** True for complete ordinary tariffs, false for partial catalog reads.
   * Absent for other products and public fallback. */
  privateCatalogVerified?: boolean;
  profile: UserProfileType | null;
  exercise: Record<string, unknown>;
  studioId: string | null;
  customPricing: TournamentCustomPricing | null;
  purchasedProducts: TournamentVivaProduct[];
  clientSubscriptions: TournamentVivaProduct[];
  oneTimes: TournamentVivaProduct[];
  subscriptions: TournamentVivaProduct[];
  tariffErrors?: string[];
  discountPreview?:
    | { kind: "GROUP_TRAINING"; read: ReturnType<typeof prefetchEventDiscount<GroupSubscriptionQuote>> }
    | { kind: "TOURNAMENT"; read: ReturnType<typeof prefetchEventDiscount<TournamentSubscriptionDiscountQuote>> };
}

export interface TournamentVivaTransactionResult {
  paymentUrl: string | null;
  paymentPending?: boolean;
  bookingId: string | null;
  toPay: number | null;
  paid: boolean;
  paymentExpiresAt: string | null;
  raw: unknown;
}

export interface TournamentVivaTransactionPreview {
  sumMinor: number;
  discountMinor: number;
  toPayMinor: number;
  raw: unknown;
}

type QueryValue = string | number | boolean | null | undefined;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function pickString(value: unknown, keys: string[]): string | null {
  if (!isRecord(value)) return null;
  for (const key of keys) {
    const raw = value[key];
    if (typeof raw === "string" && raw.trim()) return raw.trim();
    if (typeof raw === "number" && Number.isFinite(raw)) return String(raw);
  }
  return null;
}

function pickNumber(value: unknown, keys: string[]): number | null {
  if (!isRecord(value)) return null;
  for (const key of keys) {
    const raw = value[key];
    if (typeof raw === "number" && Number.isFinite(raw)) return raw;
    if (typeof raw === "string" && raw.trim()) {
      const parsed = Number(raw.replace(",", "."));
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

function pickNestedRecord(value: unknown, keys: string[]): Record<string, unknown> | null {
  if (!isRecord(value)) return null;
  for (const key of keys) {
    const raw = value[key];
    if (isRecord(raw)) return raw;
  }
  return null;
}

function pickNestedFirstRecord(value: unknown, keys: string[]): Record<string, unknown> | null {
  if (!isRecord(value)) return null;
  for (const key of keys) {
    const raw = value[key];
    if (Array.isArray(raw)) {
      const record = raw.find(isRecord);
      if (record) return record;
    }
    if (isRecord(raw)) return raw;
  }
  return null;
}

function pickFirstArray(value: unknown, keys: string[]): unknown[] {
  if (!isRecord(value)) return [];
  for (const key of keys) {
    const raw = value[key];
    if (Array.isArray(raw)) return raw;
  }
  return [];
}

function normalizeStringArray(value: unknown) {
  return Array.isArray(value)
    ? value
      .map((item) => (typeof item === "string" || typeof item === "number" ? String(item).trim() : ""))
      .filter(Boolean)
    : [];
}

function parseTournamentAccessLevel(value: string) {
  const normalized = value.replace(",", ".").trim();
  const parsed = Number(normalized);
  return normalized && Number.isFinite(parsed) ? parsed : null;
}

function formatTournamentAccessLevel(value: string) {
  const parsed = parseTournamentAccessLevel(value);
  if (parsed === null) return value;

  // Match the four divisions used by CUP's public tournament level badges.
  const bands = [
    { label: "D", min: 1, max: 2 },
    { label: "D+", min: 2, max: 3 },
    { label: "C", min: 3, max: 3.5 },
    { label: "C+", min: 3.5, max: 4 },
    { label: "B", min: 4, max: 4.7 },
    { label: "B+", min: 4.7, max: 5.5 },
    { label: "A", min: 5.5, max: 6.3 },
  ];
  const band = bands.find((item, index) => (
    parsed >= item.min
    && (index === bands.length - 1 ? parsed <= item.max : parsed < item.max)
  ));
  if (!band) return value;

  const progress = (parsed - band.min) / (band.max - band.min);
  const division = Math.max(1, Math.min(4, Math.ceil(progress * 4 - 1e-9)));
  return `${band.label}${division}`;
}

function formatAccessLevelRange(value: unknown): string | null {
  const levels = normalizeStringArray(value);
  if (levels.length === 0) return null;
  const normalizedLevels = levels
    .map((level) => ({
      raw: level,
      numeric: parseTournamentAccessLevel(level),
      label: formatTournamentAccessLevel(level),
    }))
    .sort((left, right) => {
      if (left.numeric == null && right.numeric == null) return left.raw.localeCompare(right.raw, "ru-RU");
      if (left.numeric == null) return 1;
      if (right.numeric == null) return -1;
      return left.numeric - right.numeric;
    });

  const first = normalizedLevels[0].label;
  const last = normalizedLevels[normalizedLevels.length - 1].label;
  return first === last ? first : `${first}/${last}`;
}

function normalizeTournamentRatingLabel(value: string | null | undefined) {
  const normalized = String(value || "")
    .replace(/\s+/g, " ")
    .replace(/\s*[–-]\s*/g, "–")
    .replace(/\s*\/\s*/g, "/")
    .trim();
  return normalized || null;
}

function pickPersonName(value: unknown): string | null {
  if (!isRecord(value)) return null;
  const direct = pickString(value, ["name", "displayName", "fullName", "title"]);
  if (direct) return direct;
  const name = [
    pickString(value, ["firstName", "firstname", "givenName"]),
    pickString(value, ["lastName", "lastname", "familyName"]),
  ].filter(Boolean).join(" ").trim();
  return name || null;
}

function pickTournamentTrainer(value: unknown) {
  if (!isRecord(value)) {
    return { name: null, avatarUrl: null };
  }

  const person = pickNestedFirstRecord(value, [
    "trainer",
    "trainers",
    "coach",
    "coaches",
    "executor",
    "executors",
    "performer",
    "performers",
    "responsible",
    "organizer",
    "instructor",
  ]);
  const name =
    pickString(value, [
      "trainerName",
      "coachName",
      "executorName",
      "performerName",
      "responsibleName",
      "organizerName",
      "instructorName",
    ]) || pickPersonName(person);
  const avatarUrl =
    pickString(value, [
      "trainerAvatarUrl",
      "trainerAvatar",
      "trainerPhoto",
      "coachAvatarUrl",
      "executorAvatarUrl",
      "performerAvatarUrl",
      "performerPhoto",
      "organizerAvatarUrl",
    ]) || pickString(person, ["avatarUrl", "avatar", "photo", "imageUrl", "picture"]);

  return { name, avatarUrl };
}

function normalizeStatus(value: unknown): TournamentSignupStatus {
  const raw = String(value || "").trim().toUpperCase();
  if (raw === "REGISTERED") return "REGISTERED";
  if (raw === "WAITLIST" || raw === "WAITLISTED") return "WAITLIST";
  if (raw === "FULL") return "FULL";
  if (raw === "CLOSED" || raw === "FINISHED") return "CLOSED";
  if (isCancelledStatusValue(raw)) return "CANCELLED";
  return "AVAILABLE";
}

function isCancelledStatusValue(value: unknown) {
  const normalized = String(value || "").trim().toUpperCase();
  if (!normalized) return false;
  return normalized === "CANCELLED"
    || normalized === "CANCELED"
    || normalized === "CANCEL"
    || normalized === "ОТМЕНЕН"
    || normalized === "ОТМЕНЁН"
    || normalized === "ОТМЕНЕННЫЙ"
    || normalized === "ОТМЕНЁННЫЙ"
    || normalized.includes("ОТМЕН");
}

function isClosedStatusValue(value: unknown) {
  const normalized = String(value || "").trim().toUpperCase();
  if (!normalized) return false;
  return isCancelledStatusValue(normalized)
    || normalized === "CLOSED"
    || normalized === "FINISHED"
    || normalized === "ARCHIVED"
    || normalized === "HIDDEN"
    || normalized === "DRAFT";
}

function toBooleanFlag(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value !== 0;
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (!normalized) return null;
  if (["true", "1", "yes", "y", "on"].includes(normalized)) return true;
  if (["false", "0", "no", "n", "off"].includes(normalized)) return false;
  return null;
}

function isClosedVisibilityValue(value: unknown) {
  const normalized = String(value || "").trim().toUpperCase();
  if (!normalized) return false;
  return normalized === "CLOSED"
    || normalized === "PRIVATE"
    || normalized === "INVITE_ONLY"
    || normalized === "INVITE-ONLY"
    || normalized === "HIDDEN";
}

function isPrivateTournamentRecord(record: Record<string, unknown>) {
  if (
    ["isPublic", "public"].some((key) => toBooleanFlag(record[key]) === false)
  ) return true;

  if (
    [
      "isPrivate",
      "private",
      "isClosed",
      "closed",
      "isHidden",
      "hidden",
      "inviteOnly",
      "isInviteOnly",
    ].some((key) => toBooleanFlag(record[key]) === true)
  ) return true;

  return [
    "visibility",
    "privacy",
    "access",
    "accessType",
    "audience",
    "joinRule",
  ].some((key) => isClosedVisibilityValue(record[key]));
}

function collectTournamentStateRecords(value: unknown): Record<string, unknown>[] {
  if (!isRecord(value)) return [];
  const records: Record<string, unknown>[] = [value];
  for (const key of [
    "skin",
    "tournamentSkin",
    "customTournament",
    "publicTournament",
    "sourceTournamentSnapshot",
    "sourceTournament",
    "tournament",
    "details",
    "statusAudit",
    "settings",
    "params",
  ]) {
    const nested = value[key];
    if (isRecord(nested)) records.push(...collectTournamentStateRecords(nested));
  }
  return records;
}

function readBooleanFlag(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value !== 0;
  if (typeof value !== "string") return null;

  const normalized = value.trim().toLowerCase();
  if (!normalized) return null;
  if (["true", "1", "yes", "y", "да", "on"].includes(normalized)) return true;
  if (["false", "0", "no", "n", "нет", "off"].includes(normalized)) return false;
  return null;
}

function buildStoredTournamentPricingSnapshot(value: unknown) {
  const records = collectTournamentStateRecords(value);
  let pricingPreview: TournamentPricingPreview | null = null;
  let summerSubscriptionOffer: TournamentPricingPromoOnlyOffer | null = null;
  let hasFriendlySubscriptionTag = false;

  for (const record of records) {
    if (!pricingPreview) {
      pricingPreview =
        normalizeTournamentPricingPreviewSnapshot(record.pricePopover)
        || normalizeTournamentPricingPreviewSnapshot(record.pricingPreview)
        || normalizeTournamentPricingPreviewSnapshot(record.pricePreview)
        || normalizeTournamentPricingPreviewSnapshot(record.pricingSnapshot);
    }

    if (!summerSubscriptionOffer) {
      summerSubscriptionOffer =
        normalizeTournamentPromoOnlyOfferSnapshot(record.summerSubscriptionOffer)
        || normalizeTournamentPromoOnlyOfferSnapshot(record.promoOnlyOffer)
        || normalizeTournamentPromoOnlyOfferSnapshot(record.friendlySubscriptionOffer);
    }

    const explicitFriendlyFlag =
      readBooleanFlag(record.hasFriendlySubscriptionTag)
      ?? readBooleanFlag(record.friendlySubscriptionTag)
      ?? readBooleanFlag(record.hasPromoOnlyTournamentProducts)
      ?? readBooleanFlag(record.hasSummerSubscriptionOffer);
    if (explicitFriendlyFlag === true) {
      hasFriendlySubscriptionTag = true;
    }
  }

  if (summerSubscriptionOffer) hasFriendlySubscriptionTag = true;

  return {
    pricingPreview,
    hasFriendlySubscriptionTag,
    summerSubscriptionOffer,
  };
}

function buildTournamentLevelLabel(value: unknown): string | null {
  const states = collectTournamentStateRecords(value);
  for (const state of states) {
    const direct = pickString(state, ["levelLabel", "ratingLabel", "level", "ratingRange", "rating"]);
    if (direct) {
      const normalizedDirect = normalizeTournamentRatingLabel(direct);
      if (normalizedDirect) return normalizedDirect;
    }

    const accessRange = formatAccessLevelRange(state.accessLevels);
    if (accessRange) {
      const normalizedRange = normalizeTournamentRatingLabel(accessRange);
      if (normalizedRange) return normalizedRange;
    }

    const min = pickString(state, ["minRating", "ratingFrom", "ratingMin", "levelFrom"]);
    const max = pickString(state, ["maxRating", "ratingTo", "ratingMax", "levelTo"]);
    if (min && max) {
      const normalizedMinMax = normalizeTournamentRatingLabel(min === max ? min : `${min}/${max}`);
      if (normalizedMinMax) return normalizedMinMax;
    }
    if (min || max) {
      const normalizedBound = normalizeTournamentRatingLabel(min || max || null);
      if (normalizedBound) return normalizedBound;
    }
  }

  return null;
}

function buildTournamentGenderLabel(value: unknown): string | null {
  for (const state of collectTournamentStateRecords(value)) {
    const gender = pickString(state, ["gender"])?.toUpperCase();
    if (gender === "FEMALE") return "Ж";
    if (gender === "MALE") return "М";
    if (gender === "MIXED") return "М/Ж";

    const label = pickString(state, ["genderLabel"]);
    if (label) return label;
    if (state.girlsOnly === true) return "Ж";
  }
  return null;
}

function isCancelledTournamentPayload(value: unknown) {
  return isTournamentSignupPayloadCancelled(value);
}

function isHiddenTournamentPayload(value: unknown) {
  if (isCancelledTournamentPayload(value)) return true;
  return collectTournamentStateRecords(value).some((record) => (
    isPrivateTournamentRecord(record)
    || ["skinStatus", "tournamentStatus", "customStatus", "publicationStatus"]
      .some((key) => isClosedStatusValue(record[key]))
  ));
}

function normalizeRegistration(value: unknown): TournamentRegistrationState | null {
  if (!isRecord(value)) return null;
  const statusRaw = String(pickString(value, ["status", "state", "registrationStatus"]) || "NONE").toUpperCase();
  const paymentUrl = extractPaymentUrl(value);
  const isPaymentPending = hasPendingPaymentStatus(value);
  const status =
    isPaymentPending
      ? "PAYMENT_PENDING"
      : statusRaw === "REGISTERED" || statusRaw === "CONFIRMED"
      ? "REGISTERED"
      : statusRaw === "WAITLIST" || statusRaw === "WAITLISTED"
        ? "WAITLIST"
        : "NONE";

  return {
    status,
    bookingId: pickString(value, ["bookingId", "id"]),
    placeNumber: pickNumber(value, ["placeNumber", "position", "participantPosition"]),
    waitlistNumber: pickNumber(value, ["waitlistNumber", "waitlistPosition", "queuePosition"]),
    canRegister: value.canRegister !== false && status !== "PAYMENT_PENDING",
    canCancel: value.canCancel !== false && status !== "NONE",
    message: status === "PAYMENT_PENDING"
      ? "Ожидается оплата."
      : pickString(value, ["message", "reason", "note"]),
    ...(status === "PAYMENT_PENDING" && value.residentDayCheckout === true
      ? { residentDayCheckout: true as const } : {}),
    paymentUrl,
    paymentExpiresAt: pickString(value, ["paymentExpiresAt", "paymentDeadline", "paymentDeadlineAt", "expiresAt"]),
  };
}

function formatTimeRange(startsAt: string | null, endsAt: string | null) {
  const start = startsAt ? new Date(startsAt) : null;
  const end = endsAt ? new Date(endsAt) : null;
  const startValid = start && !Number.isNaN(start.getTime());
  const endValid = end && !Number.isNaN(end.getTime());
  if (!startValid) return "Время уточняется";
  const startLabel = start.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
  if (!endValid) return startLabel;
  const endLabel = end.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
  return `${startLabel} - ${endLabel}`;
}

function formatDate(startsAt: string | null) {
  if (!startsAt) return null;
  const parsed = new Date(startsAt);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString().slice(0, 10);
}

function formatDiscountReasonDate(startsAt: string | null, fallbackDate: string | null) {
  const source = startsAt || fallbackDate;
  if (!source) return null;
  const parsed = new Date(source);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toLocaleDateString("ru-RU", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    });
  }
  return fallbackDate;
}

function normalizeTournamentSummary(value: unknown): TournamentSignupSummary | null {
  if (!isRecord(value)) return null;
  const id = pickString(value, ["id", "tournamentId", "uuid", "exerciseId"]);
  if (!id) return null;
  const exerciseId = resolveTournamentSignupExerciseId(value) || id;
  const studio = pickNestedRecord(value, ["studio", "station", "club", "location"]);
  const studioId = pickString(value, ["studioId", "stationId"]) || pickString(studio, ["id"]);
  const storedPricing = buildStoredTournamentPricingSnapshot(value);
  const startsAt = pickString(value, ["startsAt", "startAt", "timeFrom", "dateTimeFrom", "startTime"]);
  const endsAt = pickString(value, ["endsAt", "endAt", "timeTo", "dateTimeTo", "endTime"]);
  const price = pickNumber(value, ["price", "amount", "cost"]);
  const currency = pickString(value, ["currency", "currencyCode"]) || "RUB";
  const maxParticipants = pickNumber(value, ["maxParticipants", "maxPlayers", "limit", "capacity"]);
  const participantsCount = pickNumber(value, ["participantsCount", "registeredCount", "playersCount", "joinedCount"]);
  const waitlistCount = pickNumber(value, ["waitlistCount", "queueCount"]);
  const trainer = pickTournamentTrainer(value);

  return {
    id,
    exerciseId,
    studioId,
    title: pickString(value, ["title", "name", "displayName"]) || "Турнир",
    startsAt,
    endsAt,
    date: pickString(value, ["date", "day"]) || formatDate(startsAt),
    timeLabel: formatTimeRange(startsAt, endsAt),
    studioName: pickString(value, ["studioName", "stationName", "clubName"]) || pickString(studio, ["name", "title"]),
    address: pickString(value, ["address", "studioAddress"]) || pickString(studio, ["address", "fullAddress"]),
    format: pickString(value, ["format", "tournamentType", "type", "category"]),
    levelLabel: buildTournamentLevelLabel(value),
    genderLabel: buildTournamentGenderLabel(value),
    priceLabel: pickString(value, ["priceLabel", "priceText"]) || (price != null ? `${price.toLocaleString("ru-RU")} ${currency}` : null),
    participantsCount,
    maxParticipants,
    waitlistCount,
    status: isCancelledTournamentPayload(value)
      ? "CANCELLED"
      : normalizeStatus(pickString(value, ["status", "rawStatus", "registrationStatus", "state"])),
    trainerName: trainer.name,
    trainerAvatarUrl: trainer.avatarUrl,
    publicUrl: pickString(value, ["publicUrl", "url", "link"]),
    storedPricingPreview: storedPricing.pricingPreview,
    storedHasFriendlySubscriptionTag: storedPricing.hasFriendlySubscriptionTag,
    storedSummerSubscriptionOffer: storedPricing.summerSubscriptionOffer,
    raw: value,
  };
}

function normalizeTournamentDetail(value: unknown): TournamentSignupDetail | null {
  const summary = normalizeTournamentSummary(value);
  if (!summary) return null;
  const registration = normalizeRegistration(
    isRecord(value) ? value.registration || value.myRegistration || value.viewerRegistration : null,
  );
  return {
    ...summary,
    description: pickString(value, ["description", "body", "text", "details"]),
    rules: pickString(value, ["rules", "policy"]),
    registration,
  };
}

function normalizePublicTournamentPath(value: string | null) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  if (/^https?:\/\//i.test(raw)) return raw;
  if (raw.startsWith("/api/")) return raw.slice(4);
  if (raw.startsWith("api/")) return `/${raw.slice(4)}`;
  return raw.startsWith("/") ? raw : `/${raw}`;
}

function isPublicTournamentApiPath(value: string | null) {
  const raw = String(value || "").trim();
  if (!raw) return false;

  if (/^https?:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw);
      return /^\/tournaments\/public\/[^/?#]+$/i.test(parsed.pathname);
    } catch {
      return false;
    }
  }

  return /^\/tournaments\/public\/[^/?#]+$/i.test(raw);
}

function resolvePublicTournamentPath(value: unknown) {
  const records = collectTournamentStateRecords(value);
  for (const record of records) {
    const normalizedPath = normalizePublicTournamentPath(
      pickString(record, ["publicUrl", "joinUrl"]),
    );
    if (normalizedPath) return normalizedPath;
  }
  return null;
}

function shouldHideByPublicTournamentDetail(
  summary: TournamentSignupSummary,
  detailPayload: unknown,
) {
  if (isHiddenTournamentPayload(detailPayload)) return true;
  if (!isRecord(detailPayload)) return false;

  const registrationOpen = detailPayload.registrationOpen;
  if (registrationOpen !== false) return false;

  const sourceTournamentId =
    pickString(detailPayload, ["sourceTournamentId", "vivaExerciseId", "exerciseId"])
    || pickString(pickNestedRecord(detailPayload, ["booking"]), ["vivaExerciseId", "exerciseId"])
    || pickString(pickNestedRecord(detailPayload, ["sourceTournament"]), ["id"]);
  if (sourceTournamentId && sourceTournamentId !== summary.id) return false;

  return true;
}

async function shouldShowTournamentSummary(summary: TournamentSignupSummary) {
  if (summary.status === "CANCELLED" || isHiddenTournamentPayload(summary.raw)) return false;

  const publicPath = resolvePublicTournamentPath(summary.raw);
  if (!publicPath) return false;
  if (!isPublicTournamentApiPath(publicPath)) return true;

  const detailResult = await request<unknown>(publicPath, {
    ...buildTournamentApiRequestOptions(),
    method: "GET",
    headers: phabHeaders(),
    retries: 1,
  });
  if (detailResult.error) {
    const errorStatus = detailResult.error.status;
    if (errorStatus === 401 || errorStatus === 403 || errorStatus === 404 || errorStatus === 410) {
      return false;
    }
    return true;
  }

  return !shouldHideByPublicTournamentDetail(summary, detailResult.data);
}

async function filterVisibleTournamentSummaries(items: TournamentSignupSummary[]) {
  const visibility = await Promise.all(items.map((item) => shouldShowTournamentSummary(item)));
  return items.filter((_, index) => visibility[index]);
}

function filterSnapshotVisibleTournamentSummaries(items: TournamentSignupSummary[]) {
  return items.filter((item) => (
    item.status !== "CANCELLED"
    && !isHiddenTournamentPayload(item.raw)
    && Boolean(resolvePublicTournamentPath(item.raw))
  ));
}

function extractItems(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (!isRecord(payload)) return [];
  for (const key of ["items", "content", "data", "tournaments", "results"]) {
    const value = payload[key];
    if (Array.isArray(value)) return value;
  }
  return [];
}

function normalizeTournamentSignupSummaries(payload: unknown) {
  return extractItems(payload)
    .map((item) => normalizeTournamentSummary(item))
    .filter((item): item is TournamentSignupSummary => item !== null);
}

function isLikelyPaymentUrl(value: string): boolean {
  if (!/^https?:\/\//i.test(value)) return false;
  try {
    const parsed = new URL(value);
    // The checkout token can live in the fragment (`.../#/pay/<token>`), so the hash takes
    // part in the host/path heuristic instead of being dropped before the query check.
    const searchable = `${parsed.hostname}${parsed.pathname}${parsed.hash}`.toLowerCase();
    if (/(pay|tbank|tinkoff|payment|checkout|bank|acquir)/.test(searchable)) return true;
    return ["payment", "transaction", "order", "invoice"].some((key) => parsed.searchParams.has(key));
  } catch {
    return false;
  }
}

function readTrustedPaymentUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  try {
    return new URL(trimmed).toString();
  } catch {
    return null;
  }
}

function extractPaymentUrlFromString(value: string): string | null {
  const normalized = value.trim();
  if (isLikelyPaymentUrl(normalized)) return normalized;

  const urls = normalized.match(/https?:\/\/[^\s"'<>\\]+/gi) ?? [];
  for (const url of urls) {
    const cleaned = url.split("\u0000", 1)[0].replace(/[),.;\]]+$/g, "");
    if (isLikelyPaymentUrl(cleaned)) return cleaned;
  }
  return null;
}

function extractPaymentUrl(payload: unknown): string | null {
  // A URL Viva placed into an explicit payment field IS the checkout link, even when its
  // host does not look like an acquirer page. Host filtering here dropped valid links and
  // the signup surfaced that as "Не удалось получить ссылку на оплату". `url`/`link`/
  // `redirectUrl` keep the heuristic because they also carry our own success redirects.
  const trustedUrlKeys = ["paymentUrl", "paymentLink", "checkoutUrl", "cardPaymentUrl", "paymentPageUrl"];
  const visit = (value: unknown): string | null => {
    if (value == null) return null;
    if (typeof value === "string") {
      return extractPaymentUrlFromString(value);
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        const nested = visit(item);
        if (nested) return nested;
      }
      return null;
    }
    if (!isRecord(value)) return null;

    for (const key of ["paymentUrl", "redirectUrl", "paymentLink", "checkoutUrl", "cardPaymentUrl", "paymentPageUrl", "url", "link"]) {
      const candidate = value[key];
      const direct = trustedUrlKeys.includes(key)
        ? readTrustedPaymentUrl(candidate) ?? visit(candidate)
        : visit(candidate);
      if (direct) return direct;
    }
    for (const key of ["data", "payload", "result", "transaction", "transactionStatus", "cardPaymentStatus", "cardPaymentInfo", "payment"]) {
      const nested = visit(value[key]);
      if (nested) return nested;
    }
    return null;
  };
  return visit(payload);
}

function pickFirstStringArray(value: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const candidate = value[key];
    if (!Array.isArray(candidate)) continue;
    for (const item of candidate) {
      if (typeof item === "string" && item.trim()) return item.trim();
    }
  }
  return null;
}

function extractBookingId(payload: unknown): string | null {
  const visit = (value: unknown): string | null => {
    if (value == null) return null;
    if (typeof value === "string") return null;
    if (Array.isArray(value)) {
      for (const item of value) {
        const nested = visit(item);
        if (nested) return nested;
      }
      return null;
    }
    if (!isRecord(value)) return null;

    const direct = pickString(value, ["bookingId", "booking_id"]);
    if (direct) return direct;

    // Viva reports a newly created booking only as `data.bookingIds` inside the
    // TRANSACTION_CREATED event: the 202 create response carries no booking id, the
    // transaction readback 404s and the exercise bookings expose no owning client.
    // Without this id the pending payment could not be opened or cancelled at all.
    const listed = pickFirstStringArray(value, ["bookingIds", "booking_ids"]);
    if (listed) return listed;

    const bookingLike =
      Object.prototype.hasOwnProperty.call(value, "spot")
      || Object.prototype.hasOwnProperty.call(value, "isCancelled")
      || Object.prototype.hasOwnProperty.call(value, "visitConfirmed")
      || Object.prototype.hasOwnProperty.call(value, "transactionStatus")
      || Object.prototype.hasOwnProperty.call(value, "paymentType")
      || Object.prototype.hasOwnProperty.call(value, "exercise");
    if (bookingLike) {
      const id = pickString(value, ["id", "uuid"]);
      if (id) return id;
    }

    for (const key of [
      "inBooking",
      "booking",
      "bookings",
      "createdBooking",
      "createdBookings",
      "bookingInfo",
      "payload",
      "data",
      "result",
      "transaction",
      "transactionStatus",
    ]) {
      const nested = visit(value[key]);
      if (nested) return nested;
    }
    return null;
  };
  return visit(payload);
}

function hasPendingPaymentStatus(payload: unknown): boolean {
  const visit = (value: unknown): boolean | null => {
    if (value == null) return null;
    if (typeof value === "string") {
      const normalized = value.trim().toUpperCase();
      if (!normalized) return null;
      if (
        normalized.includes("WAIT")
        || normalized.includes("PENDING")
        || normalized.includes("CREATED")
        || normalized.includes("NEW")
        || normalized.includes("RESERVED")
        || normalized.includes("ОЖИД")
      ) return true;
      if (
        normalized.includes("PAID")
        || normalized.includes("COMPLETED")
        || normalized.includes("CONFIRMED")
        || normalized.includes("SUCCESS")
        || normalized.includes("ОПЛАЧ")
      ) return false;
      return null;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        const nested = visit(item);
        if (nested !== null) return nested;
      }
      return null;
    }
    if (!isRecord(value)) return null;

    for (const key of ["transactionStatus", "paymentStatus", "status", "originalStatus", "cardPaymentStatus", "cardPaymentInfo", "paymentType"]) {
      const direct = visit(value[key]);
      if (direct !== null) return direct;
    }
    for (const key of ["transaction", "transactionStatus", "cardPaymentStatus", "cardPaymentInfo", "payment", "paymentInfo", "data", "payload", "result"]) {
      const nested = visit(value[key]);
      if (nested !== null) return nested;
    }
    return null;
  };

  return visit(payload) === true;
}

function hasPaidPaymentStatus(payload: unknown): boolean {
  const visit = (value: unknown): boolean | null => {
    if (value == null) return null;
    if (typeof value === "string") {
      const normalized = value.trim().toUpperCase();
      if (!normalized) return null;
      if (
        normalized.includes("PAID")
        || normalized.includes("COMPLETED")
        || normalized.includes("CONFIRMED")
        || normalized.includes("SUCCESS")
        || normalized.includes("SUCCEEDED")
        || normalized.includes("ОПЛАЧ")
      ) return true;
      if (
        normalized.includes("WAIT")
        || normalized.includes("PENDING")
        || normalized.includes("CREATED")
        || normalized.includes("NEW")
        || normalized.includes("RESERVED")
        || normalized.includes("ОЖИД")
      ) return false;
      return null;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        const nested = visit(item);
        if (nested !== null) return nested;
      }
      return null;
    }
    if (!isRecord(value)) return null;

    for (const key of ["transactionStatus", "paymentStatus", "status", "originalStatus", "cardPaymentStatus", "cardPaymentInfo", "paymentType"]) {
      const direct = visit(value[key]);
      if (direct !== null) return direct;
    }
    for (const key of ["transaction", "transactionStatus", "cardPaymentStatus", "cardPaymentInfo", "payment", "paymentInfo", "data", "payload", "result"]) {
      const nested = visit(value[key]);
      if (nested !== null) return nested;
    }
    return null;
  };

  return visit(payload) === true;
}

function extractTransactionId(payload: unknown): string | null {
  const visit = (value: unknown): string | null => {
    if (value == null || typeof value === "string") return null;
    if (Array.isArray(value)) {
      for (const item of value) {
        const nested = visit(item);
        if (nested) return nested;
      }
      return null;
    }
    if (!isRecord(value)) return null;

    const direct = pickString(value, ["transactionId", "transaction_id"]);
    if (direct) return direct;

    const transactionLike =
      Object.prototype.hasOwnProperty.call(value, "transactionStatus")
      || Object.prototype.hasOwnProperty.call(value, "cardPaymentStatus")
      || Object.prototype.hasOwnProperty.call(value, "paymentUrl")
      || Object.prototype.hasOwnProperty.call(value, "toPay");
    if (transactionLike) {
      const id = pickString(value, ["id", "uuid"]);
      if (id) return id;
    }

    for (const key of ["transaction", "transactionStatus", "cardPaymentStatus", "payment", "data", "payload", "result"]) {
      const nested = visit(value[key]);
      if (nested) return nested;
    }
    return null;
  };

  if (isRecord(payload)) {
    const direct = pickString(payload, ["transactionId", "transaction_id"]);
    if (direct) return direct;
    if (
      !Object.prototype.hasOwnProperty.call(payload, "spot")
      && !Object.prototype.hasOwnProperty.call(payload, "exercise")
      && !Object.prototype.hasOwnProperty.call(payload, "paymentType")
    ) {
      const id = pickString(payload, ["id", "uuid"]);
      if (id) return id;
    }
  }
  return visit(payload);
}

function getVivaBookingTransactionId(value: unknown): string | null {
  if (!isRecord(value)) return null;
  const transactionStatus = pickNestedRecord(value, ["transactionStatus", "transaction"]);
  return pickString(transactionStatus, ["transactionId", "id", "uuid"])
    || pickString(value, ["transactionId", "transaction_id"]);
}

function isVivaBookingCancelled(value: unknown) {
  if (!isRecord(value)) return true;
  return String(pickString(value, ["status", "state"]) || "").toUpperCase().includes("CANCEL")
    || value.isCancelled === true;
}

interface TournamentVivaPaymentResolution {
  paymentUrl: string | null;
  bookingId: string | null;
  toPay: number | null;
  paid: boolean | null;
  paymentExpiresAt: string | null;
  raw: unknown;
}

function buildPaymentExpiresAt(startedAtMs = Date.now()) {
  return new Date(startedAtMs + 20 * 60 * 1000).toISOString();
}

function normalizeTournamentVivaPaymentResolution(value: unknown): TournamentVivaPaymentResolution | null {
  if (!isRecord(value)) return null;
  const paymentUrl = extractPaymentUrl(value);
  const toPay = extractToPay(value);
  // Exact provider tokens decide first: a booking whose nested `transactionStatus` says
  // "UNPAID" must stay unpaid and must not suppress a real checkout link. The legacy
  // heuristics only cover payloads whose status vocabulary we do not recognise.
  const exactPaid = readVivaPaymentPaidState(value);
  const paid = exactPaid !== null
    ? exactPaid
    : hasPaidPaymentStatus(value)
      ? true
      : hasPendingPaymentStatus(value) || paymentUrl
        ? false
        : toPay != null && toPay <= 0
          ? true
          : null;

  return {
    paymentUrl,
    bookingId: pickString(value, ["id", "bookingId"]) || extractBookingId(value),
    toPay,
    paid,
    paymentExpiresAt: pickString(value, ["paymentExpiresAt", "paymentDeadline", "paymentDeadlineAt", "expiresAt"]),
    raw: value,
  };
}

// Viva answers the payment state with an exact enum token. The legacy
// `hasPaidPaymentStatus`/`hasPendingPaymentStatus` heuristics match substrings, so "UNPAID"
// also contains "PAID"; a booking or transaction payload carrying "UNPAID" was therefore
// reported as a completed payment and could suppress a real checkout link.
const VIVA_PAID_TRANSACTION_STATUSES = ["PAID", "COMPLETED", "CONFIRMED", "SUCCESS", "SUCCEEDED"];
const VIVA_UNPAID_TRANSACTION_STATUSES = ["UNPAID", "NOT_PAID", "WAITING", "PENDING", "CREATED",
  "NEW", "RESERVED", "REFUND", "REFUNDED", "CANCELLED", "CANCELED", "FAILED", "DECLINED", "EXPIRED"];

// Exact-token classifier with the same traversal as the legacy visitor: an inconclusive
// token (a booking `status: "ACTIVE"`, for example) keeps the search going into nested
// `transactionStatus`/`cardPaymentInfo` records instead of stopping at the first string.
function readVivaPaymentPaidState(payload: unknown): boolean | null {
  const visit = (value: unknown): boolean | null => {
    if (value == null) return null;
    if (typeof value === "string") {
      const status = value.trim().toUpperCase();
      if (!status) return null;
      if (VIVA_PAID_TRANSACTION_STATUSES.includes(status)) return true;
      if (VIVA_UNPAID_TRANSACTION_STATUSES.includes(status)) return false;
      return null;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        const nested = visit(item);
        if (nested !== null) return nested;
      }
      return null;
    }
    if (!isRecord(value)) return null;

    for (const key of ["transactionStatus", "paymentStatus", "status", "originalStatus", "cardPaymentStatus", "cardPaymentInfo", "paymentType"]) {
      const direct = visit(value[key]);
      if (direct !== null) return direct;
    }
    for (const key of ["transaction", "transactionStatus", "cardPaymentStatus", "cardPaymentInfo", "payment", "paymentInfo", "data", "payload", "result"]) {
      const nested = visit(value[key]);
      if (nested !== null) return nested;
    }
    return null;
  };

  return visit(payload);
}

function isResolvedTournamentVivaPayment(value: TournamentVivaPaymentResolution | null | undefined) {
  return Boolean(value?.paymentUrl || value?.paid === true);
}

function findTournamentVivaPaymentResolution(
  payload: unknown,
  exerciseId: string,
  transactionId: string | null,
  allowSingleExerciseBooking: boolean,
): TournamentVivaPaymentResolution | null {
  const candidates = extractItems(payload)
    .filter((item) => isRecord(item))
    .filter((item) => isTournamentVivaBookingForExercise(item, exerciseId))
    .filter((item) => !isVivaBookingCancelled(item));

  const matched = transactionId
    ? candidates.find((item) => getVivaBookingTransactionId(item) === transactionId) ?? null
    : null;
  const scoped = matched
    ? [matched]
    : transactionId
      ? (allowSingleExerciseBooking && candidates.length === 1 ? candidates : [])
      : candidates;
  const booking =
    scoped.find((item) => extractPaymentUrl(item)) ??
    scoped.find((item) => hasPendingPaymentStatus(item)) ??
    scoped.find((item) => hasPaidPaymentStatus(item)) ??
    (allowSingleExerciseBooking && scoped.length === 1 ? scoped[0] : null);

  return booking ? normalizeTournamentVivaPaymentResolution(booking) : null;
}

async function fetchTournamentVivaPaymentResolution(
  exerciseId: string,
  transactionId: string | null,
): Promise<TournamentVivaPaymentResolution | null> {
  const [ownBookingsResult, exerciseBookingsResult] = await Promise.all([
    request<unknown>(`/end-user/api/v2/${TENANT_KEY}/bookings?size=1000`, {
      method: "GET",
      auth: true,
      retries: 1,
    }),
    request<unknown>(`/end-user/api/v1/${TENANT_KEY}/exercises/${encodeURIComponent(exerciseId)}/bookings`, {
      method: "GET",
      auth: true,
      retries: 1,
    }),
  ]);

  if (!ownBookingsResult.error) {
    const ownResolution = findTournamentVivaPaymentResolution(
      ownBookingsResult.data,
      exerciseId,
      transactionId,
      true,
    );
    if (ownResolution) return ownResolution;
  }

  if (!exerciseBookingsResult.error) {
    const exerciseResolution = findTournamentVivaPaymentResolution(
      exerciseBookingsResult.data,
      exerciseId,
      transactionId,
      Boolean(transactionId),
    );
    if (exerciseResolution) return exerciseResolution;
  }

  return null;
}

function isVivaFailedOperation(payload: unknown): boolean {
  const visit = (value: unknown): boolean => {
    if (value == null || typeof value === "string") return false;
    if (Array.isArray(value)) return value.some(visit);
    if (!isRecord(value)) return false;

    const status = pickString(value, ["status", "state"]);
    if (status && status.toUpperCase() === "FAILED") return true;
    for (const key of ["transactionStatus", "cardPaymentStatus", "payment", "paymentInfo", "data", "payload", "result"]) {
      if (visit(value[key])) return true;
    }
    return false;
  };

  return visit(payload);
}

// Viva's own widget resolves the checkout link from the operation status; the websocket
// `TRANSACTION_CREATED` event is only its fast path. This client had no operation readback
// at all, so a missed event left the payer with "Не удалось получить ссылку на оплату"
// although Viva had already created the link (live 2026-09-28 case).
function readVivaOperationResolution(
  payload: unknown,
  fallbackPaymentExpiresAt: string | null,
): TournamentVivaPaymentResolution | null {
  if (!isRecord(payload)) return null;

  // A failed operation is terminal: its payload must reach the caller so the screen can
  // name Viva's own error code, and any leftover link must not be opened as success.
  if (isVivaFailedOperation(payload)) {
    return {
      paymentUrl: null,
      bookingId: extractBookingId(payload),
      toPay: null,
      paid: false,
      paymentExpiresAt: readVivaPaymentDueDate(payload) ?? fallbackPaymentExpiresAt,
      raw: payload,
    };
  }

  const paymentUrl = extractPaymentUrl(payload);
  if (!paymentUrl) return null;

  return {
    paymentUrl,
    bookingId: extractBookingId(payload),
    toPay: null,
    paid: false,
    paymentExpiresAt: readVivaPaymentDueDate(payload) ?? fallbackPaymentExpiresAt,
    raw: payload,
  };
}

async function fetchTournamentVivaOperationResolution(
  transactionId: string,
  fallbackPaymentExpiresAt: string | null,
): Promise<TournamentVivaPaymentResolution | null> {
  const normalizedTransactionId = String(transactionId || "").trim();
  if (!normalizedTransactionId) return null;

  const result = await request<unknown>(
    `/end-user/api/v2/${TENANT_KEY}/operations/${encodeURIComponent(normalizedTransactionId)}`,
    {
      method: "GET",
      auth: true,
      retries: 1,
    },
  );
  if (result.error) return null;

  return readVivaOperationResolution(result.data, fallbackPaymentExpiresAt);
}

async function fetchTournamentVivaTransactionResolution(
  transactionId: string,
  fallbackPaymentExpiresAt: string | null,
): Promise<TournamentVivaPaymentResolution | null> {
  const normalizedTransactionId = String(transactionId || "").trim();
  if (!normalizedTransactionId) return null;

  // Viva's own widget reads the terminal state from `transactionStatus` on
  // `/transactions/{id}/status`. The flat `/transactions/{id}` route this client queried
  // before is not part of the partner end-user API and answered 404 for every id.
  const result = await request<unknown>(
    `/end-user/api/v2/${TENANT_KEY}/transactions/${encodeURIComponent(normalizedTransactionId)}/status`,
    {
      method: "GET",
      auth: true,
      retries: 1,
    },
  );
  if (result.error) return null;

  // Only a confirmed payment resolves this channel: `UNPAID`/`WAITING`/`REFUND` is the
  // normal pre-payment state and must never be reported as a completed payment.
  if (readVivaPaymentPaidState(result.data) !== true) return null;

  return {
    paymentUrl: extractPaymentUrl(result.data),
    bookingId: null,
    toPay: null,
    paid: true,
    paymentExpiresAt: fallbackPaymentExpiresAt,
    raw: result.data,
  };
}

function wait(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

async function pollTournamentVivaPaymentResolution(
  exerciseId: string,
  transactionId: string | null,
): Promise<TournamentVivaPaymentResolution | null> {
  let lastResolution: TournamentVivaPaymentResolution | null = null;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const resolution = await fetchTournamentVivaPaymentResolution(exerciseId, transactionId);
    if (resolution?.paymentUrl || resolution?.paid === true) return resolution;
    if (resolution) lastResolution = resolution;
    await wait(750);
  }
  return lastResolution;
}

async function pollTournamentVivaTransactionResolution(
  transactionId: string | null,
  transactionStartedAtMs: number,
): Promise<TournamentVivaPaymentResolution | null> {
  const normalizedTransactionId = String(transactionId || "").trim();
  if (!normalizedTransactionId) return null;

  const fallbackPaymentExpiresAt = buildPaymentExpiresAt(transactionStartedAtMs);
  let lastResolution: TournamentVivaPaymentResolution | null = null;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const resolution = await fetchTournamentVivaTransactionResolution(
      normalizedTransactionId,
      fallbackPaymentExpiresAt,
    );
    if (isResolvedTournamentVivaPayment(resolution)) return resolution;
    if (resolution) lastResolution = resolution;
    await wait(750);
  }
  return lastResolution;
}

async function pollTournamentVivaOperationResolution(
  transactionId: string | null,
  transactionStartedAtMs: number,
): Promise<TournamentVivaPaymentResolution | null> {
  const normalizedTransactionId = String(transactionId || "").trim();
  if (!normalizedTransactionId) return null;

  const fallbackPaymentExpiresAt = buildPaymentExpiresAt(transactionStartedAtMs);
  let lastResolution: TournamentVivaPaymentResolution | null = null;
  // Viva creates the checkout link asynchronously right after the transaction; ~8 s of
  // polling is enough for the link while the 25 s budget still ends the whole wait (this
  // loop itself is not cancelled when the budget fires, so it stays intentionally short).
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const resolution = await fetchTournamentVivaOperationResolution(
      normalizedTransactionId,
      fallbackPaymentExpiresAt,
    );
    // A failed operation is terminal: keep its payload for the diagnosis and stop.
    if (isVivaFailedOperation(resolution?.raw)) return resolution;
    if (isResolvedTournamentVivaPayment(resolution)) return resolution;
    if (resolution) lastResolution = resolution;
    await wait(1_000);
  }
  return lastResolution;
}

async function awaitPreferredTournamentPaymentResolution(
  promises: Array<Promise<TournamentVivaPaymentResolution | null>>,
): Promise<TournamentVivaPaymentResolution | null> {
  if (promises.length === 0) return null;

  return new Promise((resolve) => {
    let settled = false;
    let pending = promises.length;
    let fallback: TournamentVivaPaymentResolution | null = null;

    const finish = (value: TournamentVivaPaymentResolution | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    for (const promise of promises) {
      void promise
        .then((value) => {
          if (settled) return;
          if (isResolvedTournamentVivaPayment(value)) {
            finish(value);
            return;
          }
          // Prefer a payload that carries Viva's own failure code: the first non-null
          // state may be an unrelated booking summary without one.
          if (value && (!fallback
            || (!readVivaFailureCode(fallback.raw) && readVivaFailureCode(value.raw)))) {
            fallback = value;
          }
          pending -= 1;
          if (pending === 0) finish(fallback);
        })
        .catch(() => {
          if (settled) return;
          pending -= 1;
          if (pending === 0) finish(fallback);
        });
    }
  });
}

// Individual poll requests have no timeout, so a single unresponsive Viva read could keep the
// payment section spinning forever. Cap the whole resolution wait and let the caller report a
// bounded failure instead.
const TOURNAMENT_PAYMENT_RESOLUTION_BUDGET_MS = 25_000;

async function withTournamentPaymentBudget(
  promises: Array<Promise<TournamentVivaPaymentResolution | null>>,
): Promise<TournamentVivaPaymentResolution | null> {
  let budgetTimer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      awaitPreferredTournamentPaymentResolution(promises),
      new Promise<null>((resolve) => {
        budgetTimer = setTimeout(() => resolve(null), TOURNAMENT_PAYMENT_RESOLUTION_BUDGET_MS);
      }),
    ]);
  } finally {
    if (budgetTimer !== null) clearTimeout(budgetTimer);
  }
}

function readVivaFailureCode(payload: unknown): string | null {
  const visit = (value: unknown): string | null => {
    if (!isRecord(value)) return null;
    const nestedError = isRecord(value.error) ? value.error : null;
    for (const candidate of [value.code, nestedError?.code]) {
      if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
    }
    // Provider responses arrive wrapped (`data`/`result`) in several flows; the code is
    // what the screen names, so look one level deeper instead of losing it.
    for (const key of ["data", "payload", "result", "transaction", "event"]) {
      const nested = visit(value[key]);
      if (nested) return nested;
    }
    return null;
  };

  return visit(payload);
}

function normalizeVivaOwnBookingRegistration(value: unknown): TournamentRegistrationState | null {
  if (!isRecord(value)) return null;
  if (isTournamentVivaBookingInactive(value)) return null;

  return normalizeRegistration({
    ...value,
    bookingId: pickString(value, ["id", "bookingId"]),
    status: hasPendingPaymentStatus(value) ? "PAYMENT_PENDING" : "REGISTERED",
    placeNumber: pickNumber(value, ["spot", "placeNumber", "position"]),
  });
}

// A single authenticated opening owns both promises. Never cache them across openings or mutations.
export function startVivaCheckoutReads(exerciseId: string, signal?: AbortSignal) {
  return {
    exerciseId,
    signal,
    profile: request<UserProfileType>(`/end-user/api/v1/${TENANT_KEY}/profile`, {
      method: "GET", auth: true, retries: 1, signal,
    }),
    exercise: request<unknown>(`/end-user/api/v1/${TENANT_KEY}/exercises/${encodeURIComponent(exerciseId)}`, {
      method: "GET", auth: true, retries: 1, signal,
    }),
  };
}

type VivaCheckoutReads = ReturnType<typeof startVivaCheckoutReads>;

async function fetchTournamentVivaMyBooking(
  exerciseId: string,
  options: {
    placeNumber?: number | null;
    reads?: VivaCheckoutReads;
  } = {},
): Promise<ApiResult<unknown> & { actorClientId?: string; residentDay?: boolean; residentDayPaid?: boolean }> {
  const reads = options.reads?.exerciseId === exerciseId ? options.reads : startVivaCheckoutReads(exerciseId);
  const [profileResult, exerciseResult, bookingsResult, ownBookingsResult] = await Promise.all([
    reads.profile,
    reads.exercise,
    request<unknown>(`/end-user/api/v1/${TENANT_KEY}/exercises/${encodeURIComponent(exerciseId)}/bookings`, {
      method: "GET",
      auth: true,
      retries: 1,
      signal: reads.signal,
    }),
    request<unknown>(`/end-user/api/v2/${TENANT_KEY}/bookings?size=1000`, {
      method: "GET",
      auth: true,
      retries: 1,
      signal: reads.signal,
      cache: "no-store",
    }),
  ]);

  if (profileResult.error || !profileResult.data) {
    return {
      data: null,
      error: profileResult.error || { status: 401, message: "Не удалось получить профиль Viva" },
      status: profileResult.status,
    };
  }

  if (!ownBookingsResult.error) {
    const booking = selectTournamentVivaOwnBooking(extractItems(ownBookingsResult.data), exerciseId);
    const residentDay = !exerciseResult.error && isRecord(exerciseResult.data)
      && pickString(exerciseResult.data, ["id"]) === exerciseId && isExactResidentDayTournament(exerciseResult.data);
    const transaction = pickNestedRecord(booking, ["transactionStatus", "transaction"]);
    const paymentStatus = pickString(booking, ["transactionStatus", "paymentStatus"])
      || pickString(transaction, ["transactionStatus", "paymentStatus", "status"]);
    return {
      data: booking,
      error: null,
      status: ownBookingsResult.status,
      actorClientId: profileResult.status === 200 ? profileResult.data.id : undefined,
      ...(residentDay && { residentDay, residentDayPaid: paymentStatus === "PAID" && !hasPendingPaymentStatus(booking) }),
    };
  }

  if (!exerciseResult.error) {
    const directBookingId = extractBookingId(exerciseResult.data);
    if (directBookingId) {
      return {
        data: { id: directBookingId, bookingId: directBookingId, status: "REGISTERED" },
        error: null,
        status: exerciseResult.status,
      };
    }
  }

  if (bookingsResult.error) {
    return {
      data: null,
      error: bookingsResult.error,
      status: bookingsResult.status,
    };
  }

  const exerciseBookings = extractItems(bookingsResult.data)
    .filter((item) => isTournamentVivaBookingForExercise(item, exerciseId))
    .filter((item) => !isTournamentVivaBookingInactive(item));

  const booking = selectTournamentVivaBooking(
    exerciseBookings,
    profileResult.data as UserProfileType,
    options,
  );

  return {
    data: booking,
    error: null,
    status: bookingsResult.status || profileResult.status,
  };
}

function normalizeCost(value: unknown) {
  const cost = pickNumber(value, ["cost", "trialCost", "price", "amount"]);
  return cost == null ? null : Math.max(0, Math.round(cost));
}

function normalizeVivaProduct(
  value: unknown,
  source: TournamentVivaProduct["source"],
): TournamentVivaProduct | null {
  if (!isRecord(value)) return null;
  const id = pickString(value, source === "client-subscription"
    ? ["clientSubscriptionId", "subscriptionId", "id", "productId", "uuid"]
    : ["id", "productId", "subscriptionId", "clientSubscriptionId", "oneTimeId", "clientOneTimeId", "uuid"]);
  if (!id) return null;
  const rawType = String(pickString(value, ["productType", "type"]) || "").trim().toUpperCase();
  const type: TournamentVivaProductType =
    rawType === "SERVICE"
    || rawType === "GOODS"
    || rawType === "INSTANT_SUB_SERVICE"
    || rawType === "ADVANCE_SUB_SERVICE"
    || rawType === "COMMISSION"
    || rawType === "FULL_PAYMENT_SERVICE"
    || rawType === "SUBSCRIPTION"
    || rawType === "DEPOSIT"
      ? rawType
      : source === "subscription" || source === "client-subscription"
        ? "SUBSCRIPTION"
        : "SERVICE";
  return {
    id,
    name: pickString(value, ["name", "title", "displayName"]) || "Продукт Viva",
    type,
    cost: normalizeCost(value),
    visitsTotal: pickNumber(value, ["visitsTotal", "visits", "count", "visitsCount"]),
    source,
    raw: value,
  };
}

function normalizeVivaProducts(items: unknown[], source: TournamentVivaProduct["source"]) {
  return items
    .map((item) => normalizeVivaProduct(item, source))
    .filter((item): item is TournamentVivaProduct => item !== null);
}

function pickSubscriptionLookupId(value: unknown) {
  if (!isRecord(value)) return null;
  return pickString(value, ["clientSubscriptionId", "subscriptionId", "id"]);
}

async function resolveClientSubscriptionProductNames(
  products: TournamentVivaProduct[],
  clientPhone: string | null | undefined,
  kidsOnly = false,
  allowPiterKids = false,
) {
  const phone = String(clientPhone || "").trim();

  const resolved = await Promise.all(products.map(async (product) => {
    if (product.source !== "client-subscription" || !phone) return product;
    if (kidsOnly && !isKidsTrainingProduct(product, allowPiterKids) && !needsKidsTrainingIdentity(product)) return product;
    const lookupId = pickSubscriptionLookupId(product.raw);
    if (!lookupId) return product;

    const nameResult = await apiFetchSubscriptioName(lookupId, phone, {
      requireProductId: kidsOnly && needsKidsTrainingIdentity(product),
    });
    if (nameResult.error || !nameResult.data) return product;
    const identified = kidsOnly && lookupId === product.id
      ? withKidsTrainingIdentity(product, nameResult.data.productId, allowPiterKids)
      : product;
    const name = typeof nameResult.data.sertName === "string" ? nameResult.data.sertName.trim() : "";
    return name ? { ...identified, name } : identified;
  }));

  return kidsOnly ? resolved.filter(product => isKidsTrainingProduct(product, allowPiterKids)) : resolved;
}

function collectComparableIds(value: unknown, keys: string[], seen = new Set<unknown>()): Set<string> {
  const ids = new Set<string>();
  if (value == null || seen.has(value)) return ids;
  if (typeof value === "string" || typeof value === "number") {
    const text = String(value).trim();
    if (text) ids.add(text);
    return ids;
  }
  if (typeof value !== "object") return ids;
  seen.add(value);

  if (Array.isArray(value)) {
    value.forEach((item) => {
      collectComparableIds(item, keys, seen).forEach((id) => ids.add(id));
    });
    return ids;
  }

  if (!isRecord(value)) return ids;
  for (const key of keys) {
    const direct = value[key];
    if (typeof direct === "string" || typeof direct === "number") {
      const text = String(direct).trim();
      if (text) ids.add(text);
    } else if (Array.isArray(direct)) {
      direct.forEach((item) => {
        collectComparableIds(item, keys, seen).forEach((id) => ids.add(id));
      });
    } else if (isRecord(direct)) {
      const nestedId = pickString(direct, ["id", "uuid", "exerciseId", "typeId", "directionId"]);
      if (nestedId) ids.add(nestedId);
    }
  }
  Object.entries(value).forEach(([key, nested]) => {
    // Past/reserved visits are usage, not eligibility restrictions. Likewise,
    // offered products must not contribute their ids to the exercise's own type.
    if (key === "activationBooking" || key === "bookings"
      || key === "availableClientSubscriptions" || key === "availableClientOneTimes") return;
    if (Array.isArray(nested)) {
      // Primitive arrays are ids only when their field is explicitly requested above.
      nested.filter(isRecord).forEach((item) => {
        collectComparableIds(item, keys, seen).forEach((id) => ids.add(id));
      });
    } else if (isRecord(nested)) {
      collectComparableIds(nested, keys, seen).forEach((id) => ids.add(id));
    }
  });
  return ids;
}

function collectExerciseTypeIds(exercise: Record<string, unknown>) {
  return collectComparableIds(exercise, [
    "type",
    "exerciseType",
    "exerciseTypeId",
    "typeId",
    "vivaExerciseTypeId",
    "direction",
    "directionId",
    "vivaDirectionId",
  ]);
}

function isClientSubscriptionActive(product: TournamentVivaProduct) {
  const raw = product.raw;
  if (!isRecord(raw)) return true;
  const status = String(pickString(raw, ["status", "state", "subscriptionStatus"]) || "").trim().toUpperCase();
  if (
    status.includes("EXPIRED")
    || status.includes("CANCEL")
    || status.includes("BLOCK")
    || status.includes("ARCHIVE")
    || status.includes("ЗАВЕРШ")
    || status.includes("ОТМЕН")
  ) return false;

  const activeTo = pickString(raw, ["activeTo", "validTo", "dateTo", "expiresAt", "expirationDate"]);
  if (activeTo) {
    const activeToTs = Date.parse(activeTo);
    if (Number.isFinite(activeToTs) && activeToTs < Date.now()) return false;
  }

  const visitsLeft = pickNumber(raw, ["visitsLeft", "availableVisits", "balance", "remainingVisits", "left"]);
  if (visitsLeft != null && visitsLeft <= 0) return false;
  return true;
}

function filterClientSubscriptionsForExercise(
  products: TournamentVivaProduct[],
  exerciseId: string,
  exercise: Record<string, unknown>,
) {
  const exerciseTypeIds = collectExerciseTypeIds(exercise);
  return products.filter((product) => {
    if (!isClientSubscriptionActive(product)) return false;
    const raw = product.raw;
    const productExerciseIds = collectComparableIds(raw, [
      "exerciseId",
      "vivaExerciseId",
      "availableExerciseIds",
      "exerciseIds",
      "sourceExerciseId",
    ]);
    if (productExerciseIds.size > 0) return productExerciseIds.has(exerciseId);

    const productTypeIds = collectComparableIds(raw, [
      "exerciseTypeId",
      "exerciseTypeIds",
      "typeId",
      "typeIds",
      "vivaExerciseTypeId",
      "directionId",
      "directionIds",
      "vivaDirectionId",
    ]);
    if (productTypeIds.size > 0 && exerciseTypeIds.size > 0) {
      return Array.from(productTypeIds).some((id) => exerciseTypeIds.has(id));
    }
    return true;
  });
}

function extractToPay(payload: unknown): number | null {
  if (!isRecord(payload)) return null;
  return pickNumber(payload, ["toPay", "amount", "total", "cost"]);
}

function extractAuthorizationTicket(payload: unknown): string | null {
  if (typeof payload === "string" && payload.trim()) return payload.trim();
  if (!isRecord(payload)) return null;
  return pickString(payload, ["ticket", "token", "authorizationTicket", "id"])
    || extractAuthorizationTicket(payload.data)
    || extractAuthorizationTicket(payload.payload);
}

function decodeBase64UrlSegment(value: string | null | undefined): string | null {
  const normalized = String(value || "").trim();
  if (!normalized) return null;

  const base64 = normalized
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(normalized.length / 4) * 4, "=");

  try {
    if (typeof atob === "function") {
      const binary = atob(base64);
      const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
      return new TextDecoder().decode(bytes);
    }
  } catch {
    // Fallback below
  }

  try {
    const bufferCtor = typeof Reflect !== "undefined"
      ? Reflect.get(globalThis, "Buffer")
      : undefined;
    if (bufferCtor && typeof bufferCtor.from === "function") {
      return bufferCtor.from(base64, "base64").toString("utf8");
    }
  } catch {
    // ignore invalid JWT payloads
  }

  return null;
}

function extractAuthTokenJwtPayload(token: string | null | undefined): Record<string, unknown> | null {
  const normalized = String(token || "").trim();
  if (!normalized) return null;

  const segments = normalized.split(".");
  if (segments.length < 2) return null;

  const payloadText = decodeBase64UrlSegment(segments[1]);
  if (!payloadText) return null;

  try {
    const payload = JSON.parse(payloadText) as unknown;
    return isRecord(payload) ? payload : null;
  } catch {
    return null;
  }
}

function resolveVivaSocketUserId(clientId: string | null | undefined) {
  const authToken = readAuthToken();
  const authPayload = extractAuthTokenJwtPayload(authToken);
  const authSub = pickString(authPayload, ["sub", "userId"]);
  if (authSub) return authSub;

  const normalizedClientId = String(clientId || "").trim();
  return normalizedClientId || null;
}

function extractStompFrameBody(message: string): string | null {
  if (typeof message !== "string" || !message) return null;
  const separatorIndex = message.indexOf("\n\n");
  if (separatorIndex === -1) return null;
  let body = message.slice(separatorIndex + 2);
  while (body.endsWith("\u0000")) {
    body = body.slice(0, -1);
  }
  body = body.trim();
  return body || null;
}

function parseVivaSocketPayload(message: string): unknown | null {
  if (typeof message !== "string" || !message) return null;

  const candidates = [message, extractStompFrameBody(message)].filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );

  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate) as unknown;
    } catch {
      continue;
    }
  }

  return null;
}

async function createVivaSocketWatcher<T>(
  clientId: string | null | undefined,
  resolvePayload: (payload: unknown, rawMessage: string) => T | null,
) {
  if (typeof window === "undefined" || typeof WebSocket === "undefined") {
    return null;
  }

  const socketUserId = resolveVivaSocketUserId(clientId);
  if (!socketUserId) return null;

  // The transaction is created only after this watcher resolves, so an unanswered ticket
  // request used to stall the whole payment: the client saw "ссылка не формируется" with no
  // error at all. The request itself has no timeout, so bound it here and fall back to the
  // polling channels below.
  const ticketController = new AbortController();
  const ticketTimeout = setTimeout(() => ticketController.abort(), 3_000);
  const ticketResult = await request<unknown>(`${API_BASE}/api/v1/authorization-tickets/eu`, {
    method: "POST",
    auth: true,
    retries: 1,
    signal: ticketController.signal,
  }).finally(() => clearTimeout(ticketTimeout));
  const ticket = ticketResult.error ? null : extractAuthorizationTicket(ticketResult.data);
  if (!ticket) return null;

  const wsBase = API_BASE.replace(/^https:/i, "wss:").replace(/^http:/i, "ws:").replace(/\/+$/, "");
  let socket: WebSocket | null = null;
  let settled = false;
  let resolveWait: (value: T | null) => void = () => {};
  const wait = new Promise<T | null>((resolve) => {
    resolveWait = resolve;
  });
  const finish = (value: T | null) => {
    if (settled) return;
    settled = true;
    resolveWait(value);
    socket?.close();
  };

  try {
    socket = new WebSocket(`${wsBase}/ws/eu/v1?ticket=${encodeURIComponent(ticket)}`);
    socket.addEventListener("open", () => {
      socket?.send("CONNECT\naccept-version:1.2,1.1,1.0\nheart-beat:0,10000\n\n\u0000");
    });
    socket.addEventListener("message", (event) => {
      const text = typeof event.data === "string" ? event.data : "";
      if (!text) return;
      if (text.startsWith("CONNECTED")) {
        socket?.send(
          `SUBSCRIBE\nid:sub-0\ndestination:/messages/eu/users/${socketUserId}/events\n\n\u0000`,
        );
        return;
      }
      const payload = parseVivaSocketPayload(text);
      const resolved = resolvePayload(payload, text);
      if (resolved !== null) finish(resolved);
    });
    socket.addEventListener("error", () => finish(null));
    socket.addEventListener("close", () => finish(null));
  } catch {
    finish(null);
  }

  const timeout = window.setTimeout(() => finish(null), 15_000);
  return {
    wait: wait.finally(() => window.clearTimeout(timeout)),
    close: () => finish(null),
  };
}

interface TournamentVivaPaymentEvent {
  paymentUrl: string;
  bookingId: string | null;
  paymentExpiresAt: string | null;
}

function readVivaPaymentDueDate(value: unknown): string | null {
  if (!isRecord(value)) return null;
  const direct = pickString(value, ["paymentDueDate", "paymentExpiresAt", "paymentDeadline", "expiresAt"]);
  if (direct && Number.isFinite(Date.parse(direct))) return direct;
  for (const key of ["data", "payload", "result", "transaction", "transactionStatus", "cardPaymentInfo", "payment"]) {
    const nested = readVivaPaymentDueDate(value[key]);
    if (nested) return nested;
  }
  return null;
}

function readVivaPaymentEvent(value: unknown): TournamentVivaPaymentEvent | null {
  const paymentUrl = extractPaymentUrl(value);
  if (!paymentUrl) return null;
  return {
    paymentUrl,
    // The URL, the booking id and the due date arrive in the same TRANSACTION_CREATED
    // event; the URL alone cannot address the created booking afterwards.
    bookingId: extractBookingId(value),
    paymentExpiresAt: readVivaPaymentDueDate(value),
  };
}

async function createVivaPaymentWatcher(clientId?: string | null) {
  return createVivaSocketWatcher<TournamentVivaPaymentEvent>(
    clientId,
    (payload, rawMessage) => {
      const event = readVivaPaymentEvent(payload);
      if (event) return event;
      const fallbackUrl = extractPaymentUrl(rawMessage);
      return fallbackUrl ? { paymentUrl: fallbackUrl, bookingId: null, paymentExpiresAt: null } : null;
    },
  );
}

function mapTournamentVivaFailureMessage(errorText: string | null | undefined): string | null {
  const normalized = String(errorText || "").trim().toLowerCase();
  if (!normalized) return null;
  if (normalized.includes("no available spots")) return "В турнире нет свободных мест";
  return null;
}

async function createVivaBookingWatcher(
  clientId: string | null | undefined,
  correlationId: string,
) {
  return createVivaSocketWatcher<{ status: string; action: string | null; error: string | null; raw: unknown }>(
    clientId,
    (payload) => {
      if (!isRecord(payload)) return null;
      if (pickString(payload, ["correlationId"]) !== correlationId) return null;
      const action = String(pickString(payload, ["action"]) || "").toUpperCase();
      const status = String(pickString(payload, ["status"]) || "").toUpperCase();
      if (!["COMPLETED", "FAILED", "ERROR", "CANCELLED"].includes(status)) return null;
      const error = pickString(payload, ["error", "message", "reason", "description"]);
      return { status, action: action || null, error, raw: payload };
    },
  );
}

function buildTournamentPaymentReturnUrls(exerciseId: string) {
  if (typeof window === "undefined") return { successUrl: null, failUrl: null };

  const href = window.location.href;
  try {
    const successUrl = new URL(href);
    successUrl.searchParams.set("TorneosPADL_exercise", exerciseId);
    successUrl.searchParams.set("TorneosPADL_paymentsuccess", "true");
    successUrl.searchParams.delete("TorneosPADL_paymentfailed");

    const failUrl = new URL(href);
    failUrl.searchParams.set("TorneosPADL_exercise", exerciseId);
    failUrl.searchParams.set("TorneosPADL_paymentfailed", "true");
    failUrl.searchParams.delete("TorneosPADL_paymentsuccess");

    return {
      successUrl: appendCurrentAuthModeToNavigableUrl(successUrl).toString(),
      failUrl: appendCurrentAuthModeToNavigableUrl(failUrl).toString(),
    };
  } catch {
    return { successUrl: null, failUrl: null };
  }
}

function buildQuery(params: Record<string, QueryValue>) {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value == null || value === "") return;
    query.set(key, String(value));
  });
  const value = query.toString();
  return value ? `?${value}` : "";
}

function phabHeaders() {
  return {
    "X-PadlHub-Auth-Source": "lk-keycloak",
    "X-PadlHub-Tenant-Key": TENANT_KEY,
  };
}

function buildTournamentApiBaseUrls(): string[] {
  return buildProjectUrlCandidates(PHAB_API_BASE, SERV2, SERV2_FALLBACK)
    .map((value) => value.replace(/\/+$/, ""))
    .filter(Boolean);
}

function buildTournamentApiRequestOptions(
  options: {
    allowFallback?: boolean;
  } = {},
) {
  const [baseUrl, ...fallbackBaseUrls] = buildTournamentApiBaseUrls();
  return options.allowFallback === false
    ? { baseUrl }
    : {
        baseUrl,
        fallbackBaseUrls,
      };
}

export async function apiFetchResidentDayQuote(
  exerciseId: string,
  clientSubscriptionId: string,
): Promise<ResidentDayQuote> {
  const session = readAuthToken();
  if (!session) return { state: "PENDING_CONFIRMATION" };
  const result = await request<unknown>(`/tournaments/${encodeURIComponent(exerciseId)}/residency-7291/quote`, {
    ...buildTournamentApiRequestOptions({ allowFallback: false }),
    method: "POST",
    auth: true,
    headers: phabHeaders(),
    body: JSON.stringify({ clientSubscriptionId }),
    retries: 0,
    cache: "no-store",
  });
  return normalizeResidentDayQuote(result.error || session !== readAuthToken() ? null : result.data);
}

export async function apiFetchTournamentSignupList(params: {
  date?: string | null;
  from?: string | null;
  to?: string | null;
  refresh?: "if-stale" | null;
} = {}): Promise<TournamentSignupListResult> {
  const result = await request<unknown>(
    `/tournaments${buildQuery(params)}`,
    {
      ...buildTournamentApiRequestOptions({ allowFallback: !params.refresh }),
      method: "GET",
      headers: phabHeaders(),
      retries: params.refresh ? 0 : 1,
    },
  );
  const snapshot = normalizeTournamentSignupListSnapshotState(result.data);
  const data = normalizeTournamentSignupSummaries(result.data);
  return {
    ...result,
    data: snapshot
      ? filterSnapshotVisibleTournamentSummaries(data)
      : await filterVisibleTournamentSummaries(data),
    snapshot,
  };
}

export async function apiFetchTournamentMechanicsSourceList(params: {
  date?: string | null;
  from?: string | null;
  to?: string | null;
} = {}): Promise<ApiResult<TournamentSignupSummary[]>> {
  const result = await request<unknown>(
    `/tournaments${buildQuery(params)}`,
    {
      ...buildTournamentApiRequestOptions(),
      method: "GET",
      headers: phabHeaders(),
      retries: 1,
    },
  );

  return {
    ...result,
    data: normalizeTournamentSignupSummaries(result.data),
  };
}

export async function apiRefreshTournamentMechanicsFromViva(
  date: string,
): Promise<ApiResult<TournamentMechanicsVivaRefreshResult>> {
  const result = await request<unknown>(
    "/tournaments/snapshot/refresh-day",
    {
      ...buildTournamentApiRequestOptions({ allowFallback: false }),
      method: "POST",
      auth: true,
      headers: phabHeaders(),
      retries: 0,
      body: JSON.stringify({ date }),
    },
  );
  const payload = isRecord(result.data) ? result.data : null;
  const reasonRaw = String(payload?.reason ?? "").trim();
  const reason = reasonRaw === "cooldown" || reasonRaw === "refresh_failed"
    ? reasonRaw
    : "refreshed";

  return {
    ...result,
    data: payload
      ? {
          refreshed: payload.refreshed === true,
          reason,
          date: String(payload.date ?? date),
          snapshotAvailable: payload.snapshotAvailable === true,
          tournaments: normalizeTournamentSignupSummaries(payload.tournaments),
          removedExerciseIds: Array.isArray(payload.removedExerciseIds)
            ? payload.removedExerciseIds.filter((id): id is string => typeof id === "string")
            : [],
          refreshedAt: pickString(payload, ["refreshedAt"]),
          retryAfterMs: pickNumber(payload, ["retryAfterMs"]),
          persisted: typeof payload.persisted === "boolean" ? payload.persisted : null,
        }
      : null,
  };
}

async function requestTournamentMechanicsRoster(
  exerciseId: string, refresh: boolean, signal?: AbortSignal,
): Promise<ApiResult<TournamentParticipantsRefreshResult>> {
  const method = refresh ? "POST" : "GET";
  const result = await request<unknown>(
    `/tournaments/${encodeURIComponent(exerciseId)}/mechanics-roster`,
    {
      ...buildTournamentApiRequestOptions({ allowFallback: false }),
      method,
      auth: true,
      headers: phabHeaders(),
      retries: 0,
      cacheTtlMs: 0,
      signal,
    },
  );
  const { status, error } = result;
  if (error) return { status, error, data: null };
  const payload = isRecord(result.data) ? result.data : null;
  if (payload?.exerciseId !== exerciseId.toLowerCase() || !Array.isArray(payload.participants)
    || typeof payload.fetchedAt !== "string" || !Number.isFinite(Date.parse(payload.fetchedAt))) {
    return { status, error: { status, message: "ЦУП вернул некорректный состав турнира" }, data: null };
  }
  const participants: ExerciseBooking[] = [];
  for (const row of payload.participants) {
    if (!isRecord(row) || !isStableTournamentClientId(row.id)
      || (row.vivaBookingId !== undefined && !isStableTournamentClientId(row.vivaBookingId))
      || typeof row.name !== "string" || !row.name.trim()) {
      return { status, error: { status, message: "ЦУП вернул некорректные данные участника" }, data: null };
    }
    participants.push({
      id: typeof row.vivaBookingId === "string" ? row.vivaBookingId : row.id,
      spot: typeof row.spot === "number" ? row.spot : undefined,
      client: {
        id: row.id,
        firstName: row.name,
        photo: typeof row.avatarUrl === "string" ? row.avatarUrl : undefined,
      },
      rating: typeof row.levelLabel === "string" ? row.levelLabel : undefined,
      mechanicsRosterOnly: typeof row.vivaBookingId !== "string",
      confirmationPending: row.confirmationPending === true,
      paymentStatus: row.paymentStatus === "PAID" || row.paymentStatus === "UNPAID" ? row.paymentStatus : undefined,
    });
  }
  return {
    status,
    error: null,
    data: {
      exerciseId, participants, refreshedAt: payload.fetchedAt,
      refreshed: refresh && payload.refreshed !== false,
      reason: payload.refreshed === false ? "cooldown" : "refreshed",
      retryAfterMs: typeof payload.retryAfterMs === "number" ? payload.retryAfterMs : null,
    },
  };
}

function isUnlinkedMechanicsRoster(result: ApiResult<unknown>) {
  const raw = result.error?.raw;
  return result.status === 404 && isRecord(raw) && raw.code === "TOURNAMENT_ROSTER_UNLINKED";
}

export async function apiFetchTournamentMechanicsRoster(
  exerciseId: string, options: { signal?: AbortSignal },
): Promise<ApiResult<ExerciseBooking[]>> {
  const { signal } = options;
  const result = await requestTournamentMechanicsRoster(exerciseId, false, signal);
  if (!isUnlinkedMechanicsRoster(result)) return { ...result, data: result.data?.participants ?? null };
  return apiFetchTournamentParticipants(exerciseId, { retries: 0, signal });
}

export async function apiRefreshTournamentMechanicsRoster(exerciseId: string, signal?: AbortSignal) {
  const result = await requestTournamentMechanicsRoster(exerciseId, true, signal);
  return isUnlinkedMechanicsRoster(result) ? apiRefreshTournamentParticipants(exerciseId, { signal }) : result;
}

export async function apiFetchTournamentSignupDetail(
  tournamentId: string,
): Promise<ApiResult<TournamentSignupDetail>> {
  const result = await request<unknown>(
    `/tournaments/${encodeURIComponent(tournamentId)}`,
    {
      ...buildTournamentApiRequestOptions(),
      method: "GET",
      headers: phabHeaders(),
      retries: 1,
    },
  );
  return {
    ...result,
    data: normalizeTournamentDetail(result.data),
  };
}

export async function apiFetchTournamentMyRegistration(
  tournamentId: string,
): Promise<ApiResult<TournamentRegistrationState>> {
  const result = await request<unknown>(
    `/tournaments/${encodeURIComponent(tournamentId)}/registration/me`,
    {
      ...buildTournamentApiRequestOptions(),
      method: "GET",
      auth: true,
      headers: phabHeaders(),
      retries: 1,
      cache: "no-store",
    },
  );
  const registration = normalizeRegistration(result.data);
  const decision = isRecord(result.data) ? result.data.levelDecision : null;
  if (registration?.status === "NONE" && isRecord(decision)
    && decision.enforced === true && decision.allowed === false) {
    registration.levelDenialReason = pickString(decision, ["message"])
      ?? registration.message ?? "Запись недоступна по условиям допуска к турниру.";
  }
  return { ...result, data: registration };
}

export async function apiReadTournamentPaymentStatus(
  exerciseId: string,
  registration: TournamentRegistrationState,
): Promise<TournamentRegistrationState> {
  const { bookingId } = registration;
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  if (!bookingId || !uuid.test(bookingId) || !uuid.test(exerciseId)) return registration;
  const { data, error } = await request<unknown>("/lk/subscription-bookings", {
    baseUrl: getServ2Origin(),
    method: "POST",
    auth: true,
    retries: 0,
    body: JSON.stringify({ action: "tournament-payment-status", exerciseId, bookingId }),
  });
  if (error || !isRecord(data) || data.bookingId !== bookingId || data.exerciseId !== exerciseId) return registration;
  if (data.status === "NONE") return { ...createAvailableTournamentVivaRegistrationState(), paymentStatusVerified: true };
  if (data.status === "REGISTERED") return {
    ...registration, status: "REGISTERED", canRegister: false, message: null,
    paymentUrl: null, paymentExpiresAt: null, paymentStatusVerified: true,
  };
  if (data.status === "PAYMENT_PENDING" || data.status === "UNAVAILABLE") return {
    ...registration, status: "PAYMENT_PENDING", canRegister: false,
    message: data.status === "UNAVAILABLE" ? "Не удалось проверить статус платежа. Обновите карточку турнира." : null,
    paymentUrl: data.status === "PAYMENT_PENDING" ? pickString(data, ["paymentUrl"]) : null,
    paymentExpiresAt: data.status === "PAYMENT_PENDING" ? pickString(data, ["paymentExpiresAt"]) : null,
    paymentStatusVerified: true,
  };
  return registration;
}

export async function apiReadGroupVisit(visit: GroupVisit, signal: AbortSignal) {
  const session = readAuthToken();
  if (!session || signal.aborted) return null;
  const options = { method: "GET", auth: true, retries: 0, cache: "no-store", signal } as const;
  const [profile, bookings] = await Promise.all([
    request<UserProfileType>(`/end-user/api/v1/${TENANT_KEY}/profile`, options),
    request<unknown>(`/end-user/api/v2/${TENANT_KEY}/bookings?size=1000`, options),
  ]);
  if (signal.aborted || session !== readAuthToken() || profile.error || profile.status !== 200 || profile.data?.id !== visit.clientId
    || bookings.error || bookings.status !== 200) return null;
  const row = matchGroupVisit(extractItems(bookings.data), visit);
  if (!row || readVivaPaymentPaidState(row) === false || extractPaymentUrl(row)) return null;
  const registration = normalizeVivaOwnBookingRegistration(row);
  return registration?.status === "REGISTERED" && registration.bookingId ? registration : null;
}

export async function apiFetchTournamentVivaMyRegistration(
  exerciseId: string,
  options: { checkTwoHourTournamentPayment?: boolean; reads?: VivaCheckoutReads } = {},
): Promise<ApiResult<TournamentRegistrationState> & { actorClientId?: string }> {
  const bookingResult = await fetchTournamentVivaMyBooking(exerciseId, { reads: options.reads });
  if (bookingResult.error) {
    return {
      data: null,
      error: bookingResult.error,
      status: bookingResult.status,
    };
  }

  const registration = normalizeVivaOwnBookingRegistration(bookingResult.data)
    ?? createAvailableTournamentVivaRegistrationState();

  return {
    actorClientId: bookingResult.actorClientId,
    data: bookingResult.residentDay ? {
      ...registration,
      residentDayPayment: bookingResult.residentDayPaid ? "paid-candidate" : "unverified",
    } : options.checkTwoHourTournamentPayment ? await apiReadTournamentPaymentStatus(exerciseId, registration) : registration,
    error: null,
    status: bookingResult.status,
  };
}

export async function apiReconcileResidentDayPayment(
  exerciseId: string,
  owner: TournamentRegistrationState | null | undefined,
  viva: TournamentRegistrationState | null | undefined,
): Promise<TournamentRegistrationState | null> {
  if (!viva?.residentDayPayment || !viva.bookingId
    || owner?.status === "REGISTERED" || owner?.status === "WAITLIST"
    || (owner?.bookingId && viva.bookingId !== owner.bookingId)) return null;
  const knownOwner = owner?.status === "PAYMENT_PENDING" ? owner : null;
  if (viva.residentDayPayment !== "paid-candidate" || viva.status !== "REGISTERED") return knownOwner;

  const pendingOwner: TournamentRegistrationState = {
    ...(knownOwner ?? viva), status: "PAYMENT_PENDING", canRegister: false,
    residentDayPayment: "paid-candidate", paymentUrl: null, paymentExpiresAt: null,
  };
  const session = readAuthToken();
  if (!session) return pendingOwner;
  const result = await request<unknown>(`/tournaments/${encodeURIComponent(exerciseId)}/checkout/reconcile`, {
    ...buildTournamentApiRequestOptions({ allowFallback: false }),
    method: "POST",
    auth: true,
    headers: phabHeaders(),
    body: JSON.stringify({ residency7291BookingId: viva.bookingId }),
    retries: 0,
    cache: "no-store",
  });
  if (result.error || session !== readAuthToken() || !isRecord(result.data)) return pendingOwner;
  // Only an explicit non-owner response may use the ordinary Viva return.
  if (result.data.state === "NOT_TRACKED") return null;
  if (result.data.residency7291 !== true || result.data.bookingId !== viva.bookingId) return pendingOwner;
  if (result.data.state !== "COMPLETED" || !pickString(result.data, ["transactionId"])
    || !pickString(result.data, ["requestOperationId"])) return pendingOwner;
  return {
    ...viva, status: "REGISTERED", canRegister: false, message: null,
    paymentStatusVerified: true, paymentUrl: null, paymentExpiresAt: null,
  };
}

export async function apiResolveTournamentVivaRegistrationBookingId(
  exerciseId: string,
  bookingId?: string | null,
  options: {
    placeNumber?: number | null;
  } = {},
): Promise<ApiResult<string>> {
  let resolvedBookingId = String(bookingId || "").trim();
  if (!resolvedBookingId) {
    const bookingResult = await fetchTournamentVivaMyBooking(exerciseId, {
      placeNumber: options.placeNumber,
    });
    if (bookingResult.error) {
      return {
        data: null,
        error: bookingResult.error,
        status: bookingResult.status,
      };
    }
    resolvedBookingId = pickString(bookingResult.data, ["id", "bookingId"]) || "";
  }

  if (!resolvedBookingId) {
    return {
      data: null,
      error: { status: 404, message: "Не найдена ваша запись в Viva для отмены" },
      status: 404,
    };
  }

  return {
    data: resolvedBookingId,
    error: null,
    status: 200,
  };
}

export async function apiCancelTournamentVivaRegistration(
  exerciseId: string,
  bookingId?: string | null,
  options: {
    placeNumber?: number | null;
    refundMethod?: BookingCancellationRefundMethod | null;
    cupTournament?: boolean;
  } = {},
): Promise<ApiResult<TournamentRegistrationState>> {
  const resolvedBookingIdResult = await apiResolveTournamentVivaRegistrationBookingId(
    exerciseId,
    bookingId,
    { placeNumber: options.placeNumber },
  );
  if (resolvedBookingIdResult.error || !resolvedBookingIdResult.data) {
    return {
      data: null,
      error: resolvedBookingIdResult.error,
      status: resolvedBookingIdResult.status,
    };
  }
  const resolvedBookingId = resolvedBookingIdResult.data;

  const cancellationOptionsResult = await request<BookingCancellationOptionsResponse>(
    `/end-user/api/v1/${TENANT_KEY}/bookings/${encodeURIComponent(resolvedBookingId)}/cancel`,
    {
      method: "GET",
      auth: true,
      retries: 1,
    },
  );
  if (cancellationOptionsResult.error || !cancellationOptionsResult.data) {
    return {
      data: null,
      error: cancellationOptionsResult.error,
      status: cancellationOptionsResult.status,
    };
  }

  const plan = resolveBookingCancellationPlan(cancellationOptionsResult.data);
  if (plan.mode === "unsupported" || plan.actions.length === 0) {
    return {
      data: null,
      error: {
        status: 409,
        message: plan.unsupportedReason || "Для этой записи нет поддержанного сценария возврата",
      },
      status: 409,
    };
  }

  const explicitAction = options.refundMethod
    ? findBookingCancellationActionByRefundMethod(plan, options.refundMethod)
    : null;
  if (options.refundMethod && !explicitAction) {
    return {
      data: null,
      error: {
        status: 409,
        message: "Выбранный способ возврата недоступен для этой записи",
      },
      status: 409,
    };
  }

  const action = explicitAction ?? plan.actions[0];
  const cancelResult = await apiCancelBooking(resolvedBookingId, action);
  const accepted = !cancelResult.error;
  const verifiableConflict = cancelResult.status !== null
    && [400, 404, 409, 422].includes(cancelResult.status);
  if (!accepted && !verifiableConflict) {
    return {
      data: null,
      error: cancelResult.error,
      status: cancelResult.status,
    };
  }

  const verificationResult = await apiVerifyBookingCancellation(resolvedBookingId);
  if (verificationResult.error || verificationResult.data?.state !== "cancelled") {
    return {
      data: null,
      error: verificationResult.error || {
        status: 409,
        message: "Не удалось подтвердить отмену записи в Viva",
      },
      status: verificationResult.status,
    };
  }

  if (action.id === "subscription") {
    const releaseResult = await apiReleaseSubscriptionBookingClaim(resolvedBookingId);
    if (releaseResult.error || releaseResult.data?.state !== "RELEASED") {
      return {
        data: null,
        error: releaseResult.error || {
          status: 409,
          message: "Запись отменена в Viva, но дневной лимит ещё не синхронизирован",
        },
        status: releaseResult.status,
      };
    }
  }

  if (options.cupTournament) {
    const reconciled = await apiReconcileTournamentOwner(exerciseId, resolvedBookingId);
    const reply = reconciled.data;
    if (reply?.state === "CANCELLED" && reply.actorClientId && reply.requestKey) {
      rememberTournamentCheckoutSuccessor(`tournament:${exerciseId}:${reply.actorClientId}`, reply.requestKey, reply.operationId);
    }
  }
  clearTrialGroupCheckoutOperations(exerciseId);

  return {
    data: {
      status: "NONE",
      bookingId: null,
      placeNumber: null,
      waitlistNumber: null,
      canRegister: true,
      canCancel: false,
      message: action.successMessage,
      paymentUrl: null,
      paymentExpiresAt: null,
    },
    error: null,
    status: cancelResult.status,
  };
}

export function apiReconcileTournamentOwner(exerciseId: string, cancelledBookingId?: string) {
  const id = encodeURIComponent(exerciseId);
  // LK invalidates the public roster before returning CUP's confirmed payment.
  const url = cancelledBookingId
    ? `${PHAB_API_BASE}/tournaments/${id}/checkout/reconcile`
    : `${getServ2Origin()}/lk/tournaments/participants/reconcile-payment?exerciseId=${id}`;
  return request<{ state?: string; actorClientId?: string; requestKey?: string; operationId?: string }>(
    url,
    { method: "POST", auth: true, retries: 0, ...(cancelledBookingId && {
      body: JSON.stringify({ cancelledBookingId }),
    }) },
  );
}

export async function apiRegisterForTournament(
  tournamentId: string,
): Promise<ApiResult<TournamentRegistrationState>> {
  const result = await request<unknown>(
    `/tournaments/${encodeURIComponent(tournamentId)}/register`,
    {
      ...buildTournamentApiRequestOptions({ allowFallback: false }),
      method: "POST",
      auth: true,
      headers: phabHeaders(),
      body: JSON.stringify({ authProvider: "lk-keycloak", tenantKey: TENANT_KEY }),
      retries: 0,
    },
  );
  return {
    ...result,
    data: normalizeRegistration(result.data),
  };
}

export async function apiCancelTournamentRegistration(
  tournamentId: string,
): Promise<ApiResult<TournamentRegistrationState>> {
  const result = await request<unknown>(
    `/tournaments/${encodeURIComponent(tournamentId)}/register`,
    {
      ...buildTournamentApiRequestOptions({ allowFallback: false }),
      method: "DELETE",
      auth: true,
      headers: phabHeaders(),
      retries: 1,
    },
  );
  return {
    ...result,
    data: normalizeRegistration(result.data),
  };
}

async function canOfferNewResidentDayMembership() {
  const session = readAuthToken();
  if (!session) return false;
  const ownership = await apiFetchSubscriptions({ includeFinished: true, size: 1000, fresh: true });
  return session === readAuthToken() && !ownership.error && confirmsNoOwnedResidency(ownership.data);
}

function readVivaTournamentSubscriptionProducts(exerciseId: string) {
  return request<unknown>(
    `/end-user/api/v2/${TENANT_KEY}/products/subscriptions?exerciseId=${encodeURIComponent(exerciseId)}`,
    { method: "GET", auth: true, retries: 1, cache: "no-store" },
  );
}

function readResidentDayMembershipOffer(result: ApiResult<unknown>) {
  if (result.error) return null;
  const offers = normalizeVivaProducts(extractItems(result.data), "subscription")
    .filter(product => product.id.toLowerCase() === RESIDENCY_PRODUCT_ID);
  return offers.length === 1 && isResidentDayMembershipOffer(offers[0]) ? offers[0] : null;
}

function residentDayMembershipUnavailable(): ApiResult<TournamentVivaTransactionResult> {
  return { data: null, error: { status: 409,
    message: "Резидентство за 790 ₽ недоступно. Обновите способы записи." }, status: 409 };
}

function residentDayMembershipPaymentUnverified(): ApiResult<TournamentVivaTransactionResult> {
  return { data: null, error: { status: 202,
    message: "Viva не подтвердила оплату резидентства за 790 ₽. Проверьте запись перед повторной попыткой." }, status: 202 };
}

export async function apiFetchTournamentVivaCheckout(
  exerciseId: string,
  options: {
    tournament?: unknown;
    skinPriceLabel?: string | null;
    reads?: VivaCheckoutReads;
    pilotDiscountPreview?: { kind: "TOURNAMENT" | "GROUP_TRAINING"; signal: AbortSignal };
  } = {},
): Promise<ApiResult<TournamentVivaCheckout>> {
  const previewSession = options.pilotDiscountPreview && readAuthToken();
  const reads = options.reads?.exerciseId === exerciseId ? options.reads : startVivaCheckoutReads(exerciseId);
  const [profileResult, exerciseResult] = await Promise.all([reads.profile, reads.exercise]);
  if (reads.signal?.aborted) return { data: null, error: { status: null, message: "Проверка отменена" }, status: null };

  if (profileResult.error || !profileResult.data) {
    return { data: null, error: profileResult.error || { status: 401, message: "Не удалось получить профиль Viva" }, status: profileResult.status };
  }
  if (exerciseResult.error || !isRecord(exerciseResult.data)) {
    const publicCheckoutResult = await apiFetchTournamentVivaPublicCheckout(exerciseId, options);
    if (publicCheckoutResult.error || !publicCheckoutResult.data) {
      return {
        data: null,
        error: publicCheckoutResult.error
          || exerciseResult.error
          || { status: 404, message: "Не удалось получить карточку турнира Viva" },
        status: publicCheckoutResult.status || exerciseResult.status,
      };
    }

    return {
      ...publicCheckoutResult,
      data: {
        ...publicCheckoutResult.data,
        profile: profileResult.data,
      },
    };
  }

  const exercise = exerciseResult.data;
  const studio = pickNestedRecord(exercise, ["studio"]);
  const oneTimeOnly = oneTimeTournamentDirection(exercise, options.tournament);
  const kidsAcademyTraining = isKidsAcademyTraining(exercise) || isKidsAcademyTraining(options.tournament);
  const allowPiterKids = kidsAcademyTraining && isPiterKidsAcademyTraining(exercise);
  const residentDay = isResidentDayTournament(exercise, options.tournament);
  const exactResidentDay = isExactResidentDayTournament(exercise);
  const customPricing = oneTimeOnly || kidsAcademyTraining || residentDay
    ? null
    : resolveTournamentCustomPricing([exercise, options.tournament], options.skinPriceLabel);

  const eligibleSubscriptions = oneTimeOnly ? [] : filterClientSubscriptionsForExercise(
    normalizeVivaProducts(pickFirstArray(exercise, ["availableClientSubscriptions"]), "client-subscription"),
    exerciseId,
    exercise,
  );
  if (customPricing) {
    // The override prices the Energy purchase. Only the authenticated exercise
    // can supply existing visits, which still use the normal booking gateway.
    const visits = exerciseResult.status === 200 && exercise.id === exerciseId && profileResult.data.id
      && resolveSubscriptionCategoryDailyLimitCategoryFromEvent(exercise) === "tournament"
      ? await resolveClientSubscriptionProductNames(eligibleSubscriptions, profileResult.data.phone)
      : [];
    return {
      data: {
        profile: profileResult.data,
        exercise,
        studioId: pickString(studio, ["id"]) || pickString(exercise, ["studioId"]),
        customPricing,
        purchasedProducts: visits,
        clientSubscriptions: visits,
        oneTimes: [],
        subscriptions: [buildTournamentCustomEnergyProduct(customPricing)],
      },
      error: null,
      status: exerciseResult.status || profileResult.status,
    };
  }

  // The product lookup can populate the server's instance mapping on first use.
  // Overlap it with tariffs, but never let the early group quote overtake it.
  const earlyNames = options.pilotDiscountPreview?.kind === "GROUP_TRAINING"
    && !kidsAcademyTraining && !oneTimeOnly && !LK1_MONEY_DISCOUNT_CHECKOUT_ENABLED
    ? resolveClientSubscriptionProductNames(eligibleSubscriptions, profileResult.data.phone)
    : null;
  const preview = options.pilotDiscountPreview;
  let discountPreview: TournamentVivaCheckout["discountPreview"];
  const eventStarted = preview?.kind === "TOURNAMENT"
    && Date.parse(String(exercise.timeFrom || exercise.startsAt || "")) <= Date.now();
  if (!eventStarted && preview && !preview.signal.aborted && previewSession && previewSession === readAuthToken()
    && profileResult.data.id && !oneTimeOnly && !kidsAcademyTraining
    && !isSpanishTrainingExercise(exercise) && !isTopokratyExercise(exercise)) {
    const isSameSession = () => previewSession === readAuthToken();
    discountPreview = preview.kind === "TOURNAMENT"
      ? { kind: preview.kind, read: prefetchEventDiscount(
          signal => apiFetchTournamentSubscriptionDiscounts(exerciseId, signal, undefined, residentDay ? undefined : profileResult.data?.id), preview.signal, isSameSession,
        ) }
      : { kind: preview.kind, read: prefetchEventDiscount(
          async signal => {
            await earlyNames;
            if (signal.aborted || !isSameSession()) throw new Error("Проверка отменена");
            return apiFetchGroupSubscriptionDiscounts(exerciseId, signal);
          }, preview.signal, isSameSession,
        ) };
  }

  const [oneTimesResult, subscriptionsResult, earlyResolvedNames] = await Promise.all([
    request<unknown>(`/end-user/api/v2/${TENANT_KEY}/products/one-times?exerciseId=${encodeURIComponent(exerciseId)}`, {
      method: "GET",
      auth: true,
      retries: 1,
      signal: reads.signal,
    }),
    oneTimeOnly ? null : residentDay ? readVivaTournamentSubscriptionProducts(exerciseId)
      : request<unknown>(`/end-user/api/v2/${TENANT_KEY}/products/subscriptions?exerciseId=${encodeURIComponent(exerciseId)}`, {
      method: "GET",
      auth: true,
      retries: 1,
      signal: reads.signal,
    }),
    earlyNames,
  ]);

  const ownership = exactResidentDay || (kidsAcademyTraining && needsPadelKidsIdentity(eligibleSubscriptions))
    ? await apiFetchSubscriptions({ includeFinished: true, size: 1000 })
    : null;
  const clientSubscriptions = kidsAcademyTraining
    ? resolvePadelKidsVisits(eligibleSubscriptions, ownership?.error ? [] : extractItems(ownership?.data), allowPiterKids, true)
    : eligibleSubscriptions;
  const clientOneTimes = oneTimeOnly === 7583 ? [] : normalizeVivaProducts(
    pickFirstArray(exercise, ["availableClientOneTimes"]),
    "client-one-time",
  );
  const oneTimes = oneTimesResult.error ? [] : normalizeVivaProducts(extractItems(oneTimesResult.data), "one-time");
  const residencyOffer = residentDay && subscriptionsResult ? readResidentDayMembershipOffer(subscriptionsResult) : null;
  const catalogSubscriptions = !residentDay && subscriptionsResult && !subscriptionsResult.error
    ? normalizeVivaProducts(extractItems(subscriptionsResult.data), "subscription")
      .filter(product => !kidsAcademyTraining || isKidsTrainingProduct(product, allowPiterKids)) : [];
  const subscriptions = residentDay
    ? (residencyOffer && await canOfferNewResidentDayMembership() ? [residencyOffer] : [])
    : catalogSubscriptions;
  const category = resolveSubscriptionCategoryDailyLimitCategoryFromEvent(exercise);
  if (!oneTimeOnly && !kidsAcademyTraining && LK1_MONEY_DISCOUNT_CHECKOUT_ENABLED && (category === "group_training" || category === "tournament")) {
    // A display candidate only: the gateway re-reads the same actor-owned
    // source and active rule before any discount or payment. Do not mutate the
    // provider's availableClientSubscriptions or offer a subscription visit.
    const owned = ownership ?? await apiFetchSubscriptions({ includeFinished: true, size: 1000 });
    if (!owned.error) {
      const candidates = collectLk1MoneyDiscountCandidates(owned.data, profileResult.data.id, exercise);
      for (const candidate of candidates) {
        const index = clientSubscriptions.findIndex((item) => item.id === candidate.id);
        if (index >= 0) clientSubscriptions[index] = candidate;
        else clientSubscriptions.push(candidate);
      }
    }
  }
  const namedClientSubscriptions = earlyResolvedNames ?? await resolveClientSubscriptionProductNames(
    clientSubscriptions,
    profileResult.data.phone,
    kidsAcademyTraining,
    allowPiterKids,
  );
  const resolvedClientSubscriptions = exactResidentDay
    ? await quoteResidentDaySubscriptions(exerciseId, namedClientSubscriptions, ownership?.error ? null : ownership?.data)
    : namedClientSubscriptions;

  // The native normalizer also accepts paged containers. Even a page
  // with no offers cannot prove that the service list is unambiguous.
  const completeCatalog = !oneTimesResult.error && oneTimesResult.status === 200
    && subscriptionsResult?.status === 200 && !subscriptionsResult.error
    && Array.isArray(oneTimesResult.data) && oneTimes.length === oneTimesResult.data.length
    && Array.isArray(subscriptionsResult.data) && subscriptions.length === subscriptionsResult.data.length;
  const ordinaryRights = Array.isArray(exercise.availableClientSubscriptions)
    && resolvedClientSubscriptions.length === exercise.availableClientSubscriptions.length
    && Array.isArray(exercise.availableClientOneTimes) && !exercise.availableClientOneTimes.length;

  return {
    data: {
      profile: profileResult.data,
      exercise,
      ...(!exerciseResult.error && exerciseResult.status === 200 && exerciseResult.data === exercise
        && exercise.id === exerciseId ? { verifiedExerciseId: exerciseId } : {}),
      ...(!oneTimeOnly && !residentDay && !kidsAcademyTraining && ordinaryRights
        ? { privateCatalogVerified: completeCatalog } : {}),
      studioId: pickString(studio, ["id"]) || pickString(exercise, ["studioId"]),
      customPricing: null,
      purchasedProducts: [...resolvedClientSubscriptions, ...clientOneTimes],
      clientSubscriptions: resolvedClientSubscriptions,
      oneTimes,
      subscriptions,
      ...(discountPreview ? { discountPreview } : {}),
      tariffErrors: [
        ...(oneTimesResult.error ? ["Не удалось загрузить тарифы разовых посещений."] : []),
        ...(subscriptionsResult?.error ? ["Не удалось загрузить тарифы абонементов."] : []),
      ],
    },
    error: null,
    status: exerciseResult.status || profileResult.status,
  };
}

async function quoteResidentDaySubscriptions(
  exerciseId: string,
  offered: TournamentVivaProduct[],
  ownership: unknown,
): Promise<TournamentVivaProduct[]> {
  const owned = new Map<string, TournamentVivaProduct>();
  const seen = new Set<string>();
  const ambiguous = new Set<string>();
  for (const row of extractItems(ownership)) {
    const id = pickSubscriptionLookupId(row);
    if (!id) continue;
    if (seen.has(id)) ambiguous.add(id);
    seen.add(id);
    const product = normalizeVivaProduct(row, "client-subscription");
    if (product && hasExactResidentDayProduct(row)
      && pickString(row, ["status", "state", "subscriptionStatus"]) === "ACTIVE"
      && isClientSubscriptionActive(product)) {
      owned.set(id, product);
    }
  }
  for (const id of ambiguous) owned.delete(id);

  const offeredIds = new Set(offered.map(product => product.id));
  const candidates = [...offered, ...[...owned.values()].filter(product => !offeredIds.has(product.id))];
  return Promise.all(candidates.map(async (product): Promise<TournamentVivaProduct> => {
    const found = owned.has(product.id) || hasExactResidentDayProduct(product.raw);
    const possible = /^(резидентство|резидентство\s+падлхаб)$/iu.test(product.name.trim());
    if (!found && !possible) return product;
    const id = pickSubscriptionLookupId(product.raw);
    return {
      ...product,
      residentDayQuote: found && id === product.id && !ambiguous.has(id)
        ? await apiFetchResidentDayQuote(exerciseId, id)
        : { state: "PENDING_CONFIRMATION" },
    };
  }));
}

function collectLk1MoneyDiscountCandidates(
  payload: unknown,
  actorId: string,
  exercise: Record<string, unknown>,
): TournamentVivaProduct[] {
  const root = payload && typeof payload === "object" && !Array.isArray(payload)
    ? payload as Record<string, unknown> : null;
  const rows = Array.isArray(payload) ? payload : root?.content;
  if (!Array.isArray(rows) || (root && (root.last === false
    || (typeof root.totalElements === "number" && root.totalElements !== rows.length)))) return [];
  const moscowDate = (value: unknown): string | null => {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}(?:T| |$)/.test(value)) return null;
    const dateKey = value.slice(0, 10);
    const calendarDay = new Date(`${dateKey}T00:00:00Z`);
    if (!Number.isFinite(calendarDay.getTime()) || calendarDay.toISOString().slice(0, 10) !== dateKey) return null;
    if (value.length === 10) return dateKey;
    const instant = Date.parse(/[Zz]|[+-]\d{2}:?\d{2}$/.test(value) ? value : `${value}+03:00`);
    return Number.isFinite(instant) ? new Date(instant + 3 * 60 * 60 * 1000).toISOString().slice(0, 10) : null;
  };
  const targetDate = moscowDate(exercise.timeFrom || exercise.startsAt);
  const today = moscowDate(new Date().toISOString());
  if (!targetDate || !today) return [];
  const lifecycleInstant = (value: unknown, endOfDay = false, roundUp = !endOfDay): number | null => {
    if (typeof value !== "string" || !moscowDate(value)) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return Date.parse(`${value}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}+03:00`);
    const timestamp = /^\d{4}-\d{2}-\d{2}[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.(\d{1,6}))?)?(?:Z|[+-]\d{2}:?\d{2})?$/.exec(value);
    if (!timestamp) return null;
    const milliseconds = value.replace(/(\.\d{3})\d+/, "$1");
    const instant = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(milliseconds) ? milliseconds : `${milliseconds}+03:00`);
    // Round activation up and expiry down; target bounds must not widen eligibility either.
    const ceiling = roundUp && /[1-9]/.test((timestamp[1] || "").slice(3)) ? 1 : 0;
    return Number.isFinite(instant) ? instant + ceiling : null;
  };
  const targetStart = lifecycleInstant(exercise.timeFrom || exercise.startsAt, false, false);
  const targetEnd = lifecycleInstant(exercise.timeTo || exercise.endsAt);
  const now = Date.now();
  if (targetStart === null || targetEnd === null || targetEnd <= targetStart) return [];
  const candidates: TournamentVivaProduct[] = [];
  for (const raw of rows) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    const product = item.product && typeof item.product === "object" ? item.product as Record<string, unknown> : null;
    const ids = [item.clientSubscriptionId, item.subscriptionId, item.id].filter((id) => id !== undefined);
    const products = [item.productId, item.subscriptionProductId, item.templateId, product?.id, product?.uuid, product?.productId]
      .filter((id) => id !== undefined);
    const client = item.client && typeof item.client === "object" ? item.client as Record<string, unknown> : null;
    const owners = [item.clientId, client?.id].filter((id) => id !== undefined);
    const purchases = [item.purchaseAt, item.purchaseDate].filter((date) => date !== undefined).map(moscowDate);
    const activation = lifecycleInstant(item.activationDate);
    const expiry = lifecycleInstant(item.expirationDate, true);
    if (!ids.length || ids.some((id) => typeof id !== "string" || !id.trim()) || new Set(ids).size !== 1
      || !products.length || products.some((id) => id !== "db7a5250-7369-4f43-8ac5-9111be24bc74")
      || owners.some((id) => id !== actorId) || !purchases.length || purchases.some((date) => !date || date < "2026-09-01")
      || new Set(purchases).size !== 1 || item.status !== "ACTIVE" || activation === null || expiry === null
      || activation > now || activation > targetStart || expiry < now || expiry < targetEnd - 1
      || item.holdUntil || item.frozenUntil || item.isFrozen === true) continue;
    candidates.push({ id: ids[0] as string, name: typeof item.name === "string" ? item.name : "Падел.Дружба.ХАБ",
      source: "client-subscription", type: "SUBSCRIPTION", cost: null, visitsTotal: null,
      lk1MoneyDiscountCandidate: true,
      priceLabel: "Денежная скидка — проверяется сервером; без списания посещения", raw });
  }
  return candidates.filter((item) => candidates.filter((other) => other.id === item.id).length === 1);
}

export async function apiFetchTournamentVivaPublicCheckout(
  exerciseId: string,
  options: {
    tournament?: unknown;
    skinPriceLabel?: string | null;
  } = {},
): Promise<ApiResult<TournamentVivaCheckout>> {
  const exerciseResult = await request<unknown>(`/end-user/api/v1/${TENANT_KEY}/exercises/${encodeURIComponent(exerciseId)}`, {
    method: "GET",
    retries: 1,
  });
  const exercise = isRecord(exerciseResult.data)
    ? exerciseResult.data
    : isRecord(options.tournament)
      ? options.tournament
      : {};
  const studio = pickNestedRecord(exercise, ["studio"]);
  const oneTimeOnly = oneTimeTournamentDirection(exercise, options.tournament);
  const kidsAcademyTraining = isKidsAcademyTraining(exercise) || isKidsAcademyTraining(options.tournament);
  const allowPiterKids = kidsAcademyTraining && isPiterKidsAcademyTraining(exercise);
  const residentDay = isResidentDayTournament(exercise, options.tournament);
  const customPricing = oneTimeOnly || kidsAcademyTraining || residentDay
    ? null
    : resolveTournamentCustomPricing([exercise, options.tournament], options.skinPriceLabel);

  if (customPricing) {
    return {
      data: {
        profile: null,
        exercise,
        studioId: pickString(studio, ["id"]) || pickString(exercise, ["studioId"]),
        customPricing,
        purchasedProducts: [],
        clientSubscriptions: [],
        oneTimes: [],
        subscriptions: [buildTournamentCustomEnergyProduct(customPricing)],
      },
      error: null,
      status: exerciseResult.status,
    };
  }

  const [oneTimesResult, subscriptionsResult] = await Promise.all([
    request<unknown>(`/end-user/api/v2/${TENANT_KEY}/products/one-times?exerciseId=${encodeURIComponent(exerciseId)}`, {
      method: "GET",
      retries: 1,
    }),
    oneTimeOnly || residentDay ? null : request<unknown>(`/end-user/api/v2/${TENANT_KEY}/products/subscriptions?exerciseId=${encodeURIComponent(exerciseId)}`, {
      method: "GET",
      retries: 1,
    }),
  ]);

  const oneTimes = oneTimesResult.error ? [] : normalizeVivaProducts(extractItems(oneTimesResult.data), "one-time");
  const subscriptions = subscriptionsResult && !subscriptionsResult.error
    ? normalizeVivaProducts(extractItems(subscriptionsResult.data), "subscription")
      .filter(product => !kidsAcademyTraining || isKidsTrainingProduct(product, allowPiterKids)) : [];

  if (exerciseResult.error && oneTimes.length === 0 && subscriptions.length === 0) {
    return {
      data: null,
      error: exerciseResult.error,
      status: exerciseResult.status,
    };
  }

  return {
    data: {
      profile: null,
      exercise,
      ...(!exerciseResult.error && exerciseResult.status === 200 && exerciseResult.data === exercise
        && exercise.id === exerciseId ? { verifiedExerciseId: exerciseId } : {}),
      studioId: pickString(studio, ["id"]) || pickString(exercise, ["studioId"]),
      customPricing: null,
      purchasedProducts: [],
      clientSubscriptions: [],
      oneTimes,
      subscriptions,
      tariffErrors: [
        ...(oneTimesResult.error ? ["Не удалось загрузить тарифы разовых посещений."] : []),
        ...(subscriptionsResult?.error ? ["Не удалось загрузить тарифы абонементов."] : []),
      ],
    },
    error: null,
    status: exerciseResult.status || oneTimesResult.status || subscriptionsResult?.status || null,
  };
}

type TournamentTransactionResponse = ApiResult<TournamentVivaTransactionResult> & { pendingVisit?: GroupVisit };

type CreateTournamentVivaTransactionParams = {
  groupVisitReadback?: boolean;
  checkoutContext?: "tournament";
  preservePendingTournamentPayment?: boolean;
  exerciseId: string;
  studioId: string | null;
  clientPhone: string;
  clientId?: string | null;
  profile?: UserProfileType | null;
  product: TournamentVivaProduct;
  customPricing?: TournamentCustomPricing | null;
  tournament?: unknown;
  exercise?: Record<string, unknown> | null;
  promoCode?: string | null;
  successUrl?: string | null;
  failUrl?: string | null;
};

function normalizeTournamentVivaTransactionPreview(
  value: unknown,
): TournamentVivaTransactionPreview | null {
  const toPayMinor = pickNumber(value, ["toPayKopecks", "toPayMinor", "toPay"]);
  if (toPayMinor == null) return null;

  const rawDiscountMinor = pickNumber(value, ["discountKopecks", "discountMinor", "discount"]);
  const rawSumMinor = pickNumber(value, ["sumKopecks", "sumMinor", "sum"]);
  const discountMinor = Math.max(0, rawDiscountMinor ?? 0);
  const sumMinor = Math.max(toPayMinor, rawSumMinor ?? (toPayMinor + discountMinor));

  return {
    sumMinor,
    discountMinor: Math.max(discountMinor, sumMinor - toPayMinor),
    toPayMinor: Math.max(0, toPayMinor),
    raw: value,
  };
}

function buildTournamentCustomEnergySnapshot(
  exerciseId: string,
  tournament: unknown,
  exercise: Record<string, unknown> | null | undefined,
) {
  const tournamentRecord = isRecord(tournament) ? tournament : null;
  const rawRecord = isRecord(tournamentRecord?.raw) ? tournamentRecord.raw : null;
  const source = rawRecord ?? tournamentRecord;
  const startsAt =
    pickString(source, ["startsAt", "startAt", "timeFrom", "dateTimeFrom", "startTime"])
    || pickString(exercise, ["timeFrom", "startsAt", "startAt", "dateTimeFrom"]);
  const endsAt =
    pickString(source, ["endsAt", "endAt", "timeTo", "dateTimeTo", "endTime"])
    || pickString(exercise, ["timeTo", "endsAt", "endAt", "dateTimeTo"]);
  const date = pickString(source, ["date", "day"]) || formatDate(startsAt);
  const dateLabel = formatDiscountReasonDate(startsAt, date);
  const studio = pickNestedRecord(exercise, ["studio"]);

  return {
    id: pickString(source, ["id", "tournamentId", "uuid", "exerciseId"]) || exerciseId,
    exerciseId,
    sourceTournamentId: pickString(source, ["sourceTournamentId", "vivaExerciseId", "exerciseId"]),
    linkedCustomTournamentId: pickString(source, ["linkedCustomTournamentId", "customTournamentId"]),
    title: pickString(source, ["title", "name", "displayName"]) || "Турнир",
    startsAt,
    endsAt,
    date,
    dateLabel,
    studioId: pickString(source, ["studioId"]) || pickString(studio, ["id"]),
    studioName: pickString(source, ["studioName", "stationName", "clubName"]) || pickString(studio, ["name", "title"]),
    publicUrl: pickString(source, ["publicUrl", "url", "link"]),
  };
}

function buildTournamentCustomEnergyCheckoutPayload(
  params: CreateTournamentVivaTransactionParams,
  pricing: TournamentCustomPricing,
  successUrl: string | null,
  failUrl: string | null,
) {
  const tournament = buildTournamentCustomEnergySnapshot(params.exerciseId, params.tournament, params.exercise);
  const discountReason = buildTournamentCustomEnergyDiscountReason(tournament.title, tournament.dateLabel);

  return {
    source: "lk-tournament-signup",
    authProvider: "lk-keycloak",
    tenantKey: TENANT_KEY,
    exerciseId: params.exerciseId,
    studioId: params.studioId ?? tournament.studioId ?? null,
    paymentMethod: "SMS",
    client: {
      id: params.clientId ?? params.profile?.id ?? null,
      phone: params.clientPhone || params.profile?.phone || null,
      firstName: params.profile?.firstName ?? null,
      lastName: params.profile?.lastName ?? null,
      middleName: params.profile?.middleName ?? null,
      email: params.profile?.email ?? null,
    },
    product: {
      name: pricing.productName,
      type: "SUBSCRIPTION",
      kind: "TOURNAMENT_CUSTOM_ENERGY",
    },
    pricing: {
      currency: "RUB",
      priceLabel: pricing.priceLabel,
      amount: pricing.amount,
      amountMinor: toTournamentRubMinorAmount(pricing.amount),
      baseAmount: pricing.baseAmount,
      baseAmountMinor: toTournamentRubMinorAmount(pricing.baseAmount),
      discountAmount: pricing.discountAmount,
      discountAmountMinor: toTournamentRubMinorAmount(pricing.discountAmount),
      discountReason,
    },
    tournament,
    returnUrls: {
      successUrl,
      failUrl,
    },
  };
}

function normalizeServerTournamentTransactionResult(
  payload: unknown,
  fallbackPaymentExpiresAt: string | null,
): TournamentVivaTransactionResult {
  const toPay =
    (isRecord(payload) ? pickNumber(payload, ["toPayMinor", "amountMinor", "targetAmountMinor"]) : null)
    ?? extractToPay(payload);
  const paymentUrl = extractPaymentUrl(payload);
  return {
    paymentUrl,
    bookingId: extractBookingId(payload),
    toPay,
    paid: hasPaidPaymentStatus(payload) || (!paymentUrl && toPay != null && toPay <= 0),
    paymentExpiresAt: isRecord(payload)
      ? pickString(payload, ["paymentExpiresAt", "paymentDeadline", "paymentDeadlineAt", "paymentDueDate", "expiresAt"]) || fallbackPaymentExpiresAt
      : fallbackPaymentExpiresAt,
    raw: payload,
  };
}

async function apiCreateTournamentCustomEnergyTransaction(
  params: CreateTournamentVivaTransactionParams,
): Promise<ApiResult<TournamentVivaTransactionResult>> {
  const transactionStartedAtMs = Date.now();
  const returnUrls = buildTournamentPaymentReturnUrls(params.exerciseId);
  const successUrl = params.successUrl?.trim() || returnUrls.successUrl;
  const failUrl = params.failUrl?.trim() || returnUrls.failUrl;
  const pricing = params.customPricing
    ?? resolveTournamentCustomPricing([params.exercise, params.tournament], params.product.priceLabel);

  if (!pricing) {
    return {
      data: null,
      error: { status: 400, message: "Не найдена кастомная цена турнира" },
      status: 400,
    };
  }

  const result = await request<unknown>(
    `/tournaments/${encodeURIComponent(params.exerciseId)}/custom-energy-checkout`,
    {
      ...buildTournamentApiRequestOptions({ allowFallback: false }),
      method: "POST",
      auth: true,
      headers: phabHeaders(),
      retries: 0,
      body: JSON.stringify(buildTournamentCustomEnergyCheckoutPayload(params, pricing, successUrl, failUrl)),
    },
  );
  if (result.error) {
    return { data: null, error: result.error, status: result.status };
  }

  const normalized = normalizeServerTournamentTransactionResult(
    result.data,
    buildPaymentExpiresAt(transactionStartedAtMs),
  );
  if (!normalized.paymentUrl && !normalized.paid) {
    return {
      data: null,
      error: {
        status: result.status,
        message: "Сервер не вернул ссылку на оплату",
        raw: result.data,
      },
      status: result.status,
    };
  }

  return {
    data: normalized,
    error: null,
    status: result.status,
  };
}

function normalizeConfirmedSubscriptionBookingPayment(
  payload: unknown,
  residentDaySettled = false,
): TournamentVivaTransactionResult | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const value = payload as Record<string, unknown>;
  if (value.state !== "CONFIRMED" || typeof value.bookingId !== "string" || !value.bookingId.trim()) return null;
  const hasMoneyFields = ["toPayMinor", "toPay", "paid", "paymentUrl", "transactionId"]
    .some((key) => value[key] !== undefined);
  // Legacy CONFIRMED means subscription-only. The additive mixed contract must
  // prove an exact amount and checkout; a booking alone never proves payment.
  if (!hasMoneyFields) return { bookingId: value.bookingId, paymentUrl: null,
    toPay: 0, paid: true, paymentExpiresAt: null, raw: payload };
  const minor = value.toPayMinor;
  if (typeof minor !== "number" || !Number.isSafeInteger(minor) || minor < 0
    || (value.toPay !== undefined && value.toPay !== minor / 100)) return null;
  if (residentDaySettled) return { bookingId: value.bookingId, paymentUrl: null,
    toPay: minor, paid: true, paymentExpiresAt: null, raw: payload };
  let paymentUrl: string | null = null;
  if (minor > 0) {
    if (typeof value.transactionId !== "string" || !value.transactionId.trim()) return null;
    if (value.paid === true && value.paymentUrl === null) {
      return { bookingId: value.bookingId, paymentUrl: null, toPay: minor,
        paid: true, paymentExpiresAt: null, raw: payload };
    }
    if (value.paid !== false || typeof value.paymentUrl !== "string") return null;
    try {
      const url = new URL(value.paymentUrl);
      if (url.protocol !== "https:" || url.username || url.password) return null;
      paymentUrl = value.paymentUrl;
    } catch { return null; }
  } else if (value.paid !== true || (value.paymentUrl !== null && value.paymentUrl !== undefined)) return null;
  return { bookingId: value.bookingId, paymentUrl, toPay: minor, paid: minor === 0,
    paymentExpiresAt: null, raw: payload };
}

let tournamentSubscriptionRejoinTracker: SubscriptionRejoinTracker | null = null;
function getTournamentSubscriptionRejoinTracker(): SubscriptionRejoinTracker {
  if (!tournamentSubscriptionRejoinTracker) {
    let storage: Storage | null = null;
    try { if (typeof window !== "undefined") storage = window.localStorage; } catch { /* memory fallback */ }
    tournamentSubscriptionRejoinTracker = new SubscriptionRejoinTracker(storage);
  }
  return tournamentSubscriptionRejoinTracker;
}

async function apiCreateTournamentVivaBookingFromSubscription(
  params: CreateTournamentVivaTransactionParams,
): Promise<TournamentTransactionResponse> {
  const residentDayQuote = params.product.residentDayQuote;
  const clientSubscriptionId = pickSubscriptionLookupId(params.product.raw) || params.product.id;
  if ((residentDayQuote || (isExactResidentDayTournament(params.exercise) && hasExactResidentDayProduct(params.product.raw)))
    && (!isExactResidentDayTournament(params.exercise) || residentDayQuote?.state !== "READY"
      || clientSubscriptionId !== params.product.id)) {
    return { data: null, error: { status: 409, message: "Подтвердите стоимость записи по резидентству." }, status: 409 };
  }
  const targetDate =
    resolveSubscriptionCategoryDailyLimitDateFromEvent(params.exercise)
    || resolveSubscriptionCategoryDailyLimitDateFromEvent(params.tournament);
  const targetCategory =
    resolveSubscriptionCategoryDailyLimitCategoryFromEvent(params.exercise)
    || resolveSubscriptionCategoryDailyLimitCategoryFromEvent(params.tournament);
  if (
    targetDate
    && targetCategory
    && params.product.lk1MoneyDiscountCandidate !== true
    && !residentDayQuote
    && subscriptionPlanAllowsDailyLimitCategory(params.product, targetCategory)
  ) {
    const bookingsResult = await apiFetchSubscriptionDailyLimitBookings({ size: 1000 });
    if (bookingsResult.error) {
      return {
        data: null,
        error: {
          status: bookingsResult.status || 502,
          message: "Не удалось проверить дневной лимит абонемента",
          raw: bookingsResult.error.raw ?? bookingsResult.error,
        },
        status: bookingsResult.status || 502,
      };
    }

    const conflict = resolveSubscriptionCategoryDailyLimitConflictFromBookings(
      bookingsResult.data?.content ?? [],
      {
        targetDate,
        category: targetCategory,
        currentSubscription: params.product,
        currentClientSubscriptionId: pickSubscriptionLookupId(params.product.raw) || params.product.id,
        currentExerciseId: params.exerciseId,
      },
    );
    if (conflict) {
      return {
        data: null,
        error: buildSubscriptionCategoryDailyLimitApiError(conflict),
        status: 409,
      };
    }
  }

  const idempotencySeed = [
    params.clientId,
    clientSubscriptionId,
    params.exerciseId,
  ].map((value) => String(value || "").trim()).join("|");
  const hashPart = (value: string) => {
    let hash = 2166136261;
    for (let index = 0; index < value.length; index += 1) {
      hash ^= value.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  };
  const baseIdempotencyKey = `lk-subscription-${hashPart(idempotencySeed)}${hashPart([...idempotencySeed].reverse().join(""))}`;
  const idempotencyKey = getTournamentSubscriptionRejoinTracker().resolve(baseIdempotencyKey);
  const bookingRequest = () => request<unknown>(
    `/lk/subscription-bookings?operationId=${encodeURIComponent(idempotencyKey)}`,
    {
      method: "POST",
      baseUrl: getServ2Origin(),
      auth: true,
      retries: 0,
      body: JSON.stringify({
        exerciseId: params.exerciseId,
        clientSubscriptionId,
        ...(residentDayQuote?.state === "READY" ? { expectedResidency7291AmountMinor: residentDayQuote.amountMinor } : {}),
        ...(params.product.groupDiscountQuote ? { expectedGroupDiscount: {
          basePriceMinor: params.product.groupDiscountQuote.basePriceMinor,
          amountMinor: params.product.groupDiscountQuote.amountMinor,
          productId: params.product.groupDiscountQuote.productId,
          startsAt: params.product.groupDiscountQuote.startsAt,
          durationMinutes: params.product.groupDiscountQuote.durationMinutes,
          discountPercent: params.product.groupDiscountQuote.discountPercent,
        } } : {}),
        ...(params.product.tournamentDiscountQuote ? { expectedTournamentDiscount: {
          basePriceMinor: params.product.tournamentDiscountQuote.basePriceMinor,
          amountMinor: params.product.tournamentDiscountQuote.amountMinor,
          productId: params.product.tournamentDiscountQuote.productId,
          startsAt: params.product.tournamentDiscountQuote.startsAt,
          durationMinutes: params.product.tournamentDiscountQuote.durationMinutes,
          discountPercent: params.product.tournamentDiscountQuote.discountPercent,
        } } : {}),
      }),
    },
  );
  // A repeated POST can create a booking. The group schedule resolves pending visits via GET.
  const response = params.groupVisitReadback || residentDayQuote
    ? await bookingRequest()
    : await pollSubscriptionBookingConfirmation(bookingRequest);
  if (response.error) {
    // Keep this submission/poll on its original ID. Only a later explicit
    // submission may use the server-proved successor.
    getTournamentSubscriptionRejoinTracker().rememberReleased(idempotencyKey, response.status, response.error.raw);
    return { data: null, error: response.error, status: response.status };
  }
  const gatewayState = pickString(response.data, ["state"]);
  const bookingId = pickString(response.data, ["bookingId", "id"]);
  if (params.groupVisitReadback && params.clientId && response.status === 202
    && gatewayState === "PENDING_CONFIRMATION" && !bookingId && isRecord(response.data)
    && response.data.operationId === idempotencyKey && response.data.exerciseId === params.exerciseId
    && response.data.ok === true && response.data.paymentUrl == null && response.data.toPayMinor == null
    && response.data.toPay == null && response.data.paymentPending == null
    && response.data.paid == null && response.data.transactionId == null) {
    return { data: null, error: null, status: 202,
      pendingVisit: { clientId: params.clientId, exerciseId: params.exerciseId, subscriptionId: clientSubscriptionId } };
  }
  if (gatewayState !== "CONFIRMED" || !bookingId) {
    return {
      data: null,
      error: {
        status: response.status,
        message: pickString(response.data, ["message"]) || "Запись ожидает подтверждения Viva. Повторите проверку.",
        raw: response.data,
      },
      status: response.status,
    };
  }

  const quoteMatches = residentDayQuote?.state === "READY" && matchesResidentDayConfirmation(response.data, {
    exerciseId: params.exerciseId, clientSubscriptionId, operationId: idempotencyKey, amountMinor: residentDayQuote.amountMinor,
  });
  const payment = !residentDayQuote ? normalizeConfirmedSubscriptionBookingPayment(response.data)
    : quoteMatches ? normalizeConfirmedSubscriptionBookingPayment(response.data, isRecord(response.data) && response.data.paid === true)
      : null;
  const expectedDiscount = params.product.tournamentDiscountQuote || params.product.groupDiscountQuote;
  if (!payment || (expectedDiscount && (!isRecord(response.data)
    || response.data.toPayMinor !== expectedDiscount.amountMinor || payment.toPay !== expectedDiscount.amountMinor))) {
    const quote = params.product.tournamentDiscountQuote;
    if (params.preservePendingTournamentPayment && quote?.durationMinutes === 120 && (quote.amountMinor ?? 0) > 0) {
      // The seat exists. Missing or conflicting payment evidence must not turn it into
      // a paid registration or invite the player to create another booking.
      return { data: { bookingId, paymentPending: true, paymentUrl: null, paid: false,
        toPay: quote.amountMinor, paymentExpiresAt: null, raw: null }, error: null, status: response.status };
    }
    return { data: null, error: { status: 202,
      message: "Запись создана; доплата требует подтверждения. Не создавайте повторную запись.",
      raw: response.data }, status: 202 };
  }
  if (params.product.tournamentDiscountQuote && payment.paid) {
    await apiReconcileTournamentOwner(params.exerciseId);
  }
  return {
    data: payment,
    error: null,
    status: response.status,
  };
}

function buildTournamentVivaTransactionPayload(
  params: CreateTournamentVivaTransactionParams,
  successUrl: string | null,
  failUrl: string | null,
) {
  return {
    products: [
      buildTournamentVivaTransactionProductPayload(params.product, params.exerciseId),
    ],
    clientPhone: params.clientPhone,
    paymentMethod: "WIDGET",
    exerciseId: params.exerciseId,
    studioId: params.studioId,
    promoCode: params.promoCode ?? null,
    ...(successUrl
      ? {
          successUrl,
          baseRedirectUrl: successUrl,
          redirectUrl: successUrl,
          returnUrl: successUrl,
          successRedirectUrl: successUrl,
        }
      : {}),
    ...(failUrl
      ? {
          failUrl,
          failRedirectUrl: failUrl,
          failureRedirectUrl: failUrl,
        }
      : {}),
  };
}

export async function apiPreviewTournamentVivaTransaction(
  params: CreateTournamentVivaTransactionParams,
): Promise<ApiResult<TournamentVivaTransactionPreview>> {
  if (params.promoCode && oneTimeTournamentDirection(params.exercise, params.tournament) === 7583) {
    return { data: null, error: { status: 409, message: "На новогодний турнир промокоды не действуют." }, status: 409 };
  }
  if (params.product.source !== "one-time") {
    return {
      data: null,
      error: {
        status: 400,
        message: "Промокод можно применить только к разовой услуге",
      },
      status: 400,
    };
  }

  const payload = buildTournamentVivaTransactionPayload(params, null, null);
  const result = await request<unknown>(
    `${API_BASE}/end-user/api/v1/${TENANT_KEY}/transactions/preview`,
    {
      method: "POST",
      auth: true,
      retries: 0,
      body: JSON.stringify(payload),
    },
  );
  if (result.error) {
    return { data: null, error: result.error, status: result.status };
  }

  const preview = normalizeTournamentVivaTransactionPreview(result.data);
  if (!preview) {
    return {
      data: null,
      error: {
        status: result.status,
        message: "Viva не вернула расчет стоимости по промокоду",
        raw: result.data,
      },
      status: result.status,
    };
  }

  return { data: preview, error: null, status: result.status };
}

export async function apiFetchGroupSubscriptionDiscounts(
  exerciseId: string,
  signal?: AbortSignal,
  subscriptionId?: string,
): Promise<ApiResult<{ quotes: GroupSubscriptionQuote[] }>> {
  return request<{ quotes: GroupSubscriptionQuote[] }>("/lk/subscriptions/game-price-preview", {
    method: "POST", baseUrl: getServ2Origin(), auth: true, retries: 0, signal,
    body: JSON.stringify({ target: { targetKind: "GROUP_TRAINING", exerciseId },
      ...(subscriptionId ? { subscriptionIds: [subscriptionId] } : {}) }),
  });
}

async function requestTournamentFprV5(action: "quote" | "start" | "status" | "resume-payment",
  exerciseId: string, actorClientId: string, clientSubscriptionId: string,
  options: { signal?: AbortSignal; quoteDigest?: string; bookingId?: string; session?: string; operationId?: string } = {},
): Promise<ApiResult<unknown>> {
  let operationId = options.operationId;
  if (!operationId) {
    const identity = JSON.stringify([TENANT_KEY, actorClientId, clientSubscriptionId, exerciseId]);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
    operationId = "lk1-fpr-v5-" + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  }
  if (options.session && options.session !== readAuthToken()) {
    return { data: null, status: 409, error: { status: 409, message: "Сессия изменилась. Откройте карточку заново." } };
  }
  return request("/lk/subscription-bookings", { method: "POST", baseUrl: getServ2Origin(), auth: true,
    retries: 0, dedupe: false, signal: options.signal, cache: "no-store",
    ...(options.session ? { headers: { Authorization: `Bearer ${options.session}` } } : {}),
    body: JSON.stringify({ action: "fpr-v5-" + action, exerciseId, clientSubscriptionId, operationId,
      ...(options.quoteDigest ? { quoteDigest: options.quoteDigest } : {}),
      ...(options.bookingId ? { bookingId: options.bookingId } : {}) }),
  });
}

async function readOwnedTournamentFprRights(signal?: AbortSignal, subscriptionId?: string) {
  const session = readAuthToken();
  if (!session || signal?.aborted) return [];
  const owned = await apiFetchSubscriptions({ size: 1000, fresh: true });
  const isCurrent = () => !signal?.aborted && readAuthToken() === session;
  if (!isCurrent()) return [];
  if (owned.error || !owned.data) throw new Error("Не удалось проверить подписки");

  const rights = new Set<string>();
  const unresolved = new Set<string>();
  const rejected = new Set<string>();
  for (const row of extractItems(owned.data)) {
    if (!isRecord(row)) continue;
    const id = pickSubscriptionLookupId(row);
    if (!id || (subscriptionId && id !== subscriptionId)) continue;
    const records = [row, row.raw, row.subscription, row.clientSubscription, row.clientSub].filter(isRecord);
    const refs = records.flatMap(record => {
      const product = isRecord(record.product) ? record.product : null;
      return [record.productId, record.subscriptionProductId, record.templateId,
        product?.id, product?.uuid, product?.productId];
    }).filter(ref => ref !== undefined && ref !== null);
    if (refs.length > 0) {
      if (refs.every(ref => typeof ref === "string" && ref.toLowerCase() === RESIDENCY_PRODUCT_ID)) rights.add(id);
      else rejected.add(id);
      continue;
    }

    // Viva ownership lists can omit product identity. Resolve it through the
    // existing session-bound product reader before asking CUP for an FPR quote.
    const status = String(row.status ?? "").trim().toUpperCase();
    if (isSubscriptionNameLookupId(id) && (status === "ACTIVE" || status === "NEW")) unresolved.add(id);
  }
  for (const id of rejected) rights.delete(id);
  const missingIdentities = [...unresolved].filter(id => !rights.has(id) && !rejected.has(id));
  const lookupConcurrency = 4;
  for (let offset = 0; offset < missingIdentities.length && isCurrent(); offset += lookupConcurrency) {
    const batch = missingIdentities.slice(offset, offset + lookupConcurrency);
    await Promise.all(batch.map(async id => {
      const lookup = await apiFetchSubscriptioName(id, "", { requireProductId: true }).catch(() => null);
      const productId = lookup?.data?.productId;
      if (!lookup?.error && typeof productId === "string" && productId.toLowerCase() === RESIDENCY_PRODUCT_ID) rights.add(id);
    }));
  }
  return isCurrent() ? [...rights] : [];
}

async function fetchTournamentFprV5Quotes(
  exerciseId: string, actorClientId: string, signal?: AbortSignal, subscriptionId?: string
): Promise<ApiResult<{ quotes: TournamentSubscriptionDiscountQuote[] }>> {
  const quotes: TournamentSubscriptionDiscountQuote[] = [];
  for (const id of await readOwnedTournamentFprRights(signal, subscriptionId)) {
    if (signal?.aborted) break;
    const { data, error } = await requestTournamentFprV5("quote", exerciseId, actorClientId, id, { signal });
    if (error || !isRecord(data)) throw new Error("Не удалось проверить скидку Резидентства");
    if (data.state === "UNAVAILABLE") continue;
    if (data.state === "PAYMENT_PENDING" || data.state === "PENDING_CONFIRMATION"
      || data.state === "BOOKING_ACKNOWLEDGED" || data.state === "COMPLETED") {
      return { data: null, status: 202, error: { status: 202,
        message: "Результат записи по резидентству уточняется. Проверяйте статус исходной записи." } };
    }
    if (data.state !== "QUOTED" || data.clientSubscriptionId !== id) throw new Error("Не удалось подтвердить подписку");
    const quote = {
      kind: "TOURNAMENT_SUBSCRIPTION_DISCOUNT_V1", status: "AVAILABLE", discountPercent: 50,
      exerciseId: data.exerciseId, subscriptionId: data.clientSubscriptionId, actorClientId: data.actorClientId,
      subscriptionName: "Резидентство", productId: data.tariffId, basePriceMinor: data.baseMinor, amountMinor: data.priceMinor,
      startsAt: data.startsAt, durationMinutes: data.durationMinutes, evaluatedAt: data.evaluatedAt,
      expiresAt: data.expiresAt, fprV5QuoteDigest: data.quoteDigest, fprV5OperationId: data.operationId,
    };
    if (typeof quote.fprV5QuoteDigest === "string"
      && isTournamentSubscriptionDiscountQuote(quote, exerciseId, actorClientId)) quotes.push(quote);
    else throw new Error("Не удалось подтвердить стоимость");
  }
  return { data: { quotes }, error: null, status: 200 };
}

export async function apiFindTournamentFprContinuation(exerciseId: string, bookingId: string, signal: AbortSignal) {
  if (!LK1_FPR_V5_ENABLED) return null;
  const { data: profile } = await request<UserProfileType>(`/end-user/api/v1/${TENANT_KEY}/profile`, {
    method: "GET", auth: true, retries: 0, signal,
  });
  if (!profile?.id || signal.aborted) return null;
  const { data: original } = await fetchTournamentFprV5Quotes(exerciseId, profile.id, signal);
  for (const quote of original?.quotes ?? []) {
    if (signal.aborted) return null;
    const { data } = await requestTournamentFprV5("status", exerciseId, profile.id, quote.subscriptionId,
      { signal, operationId: quote.fprV5OperationId });
    if (isRecord(data) && data.state === "BOOKING_ACKNOWLEDGED" && data.bookingId === bookingId) return quote;
  }
  return null;
}

export async function apiContinueTournamentFprPayment(
  exerciseId: string, bookingId: string, quote: TournamentSubscriptionDiscountQuote,
): Promise<ApiResult<TournamentVivaTransactionResult>> {
  const session = readAuthToken();
  if (!LK1_FPR_V5_ENABLED || !session || !quote.fprV5QuoteDigest
    || !isTournamentSubscriptionDiscountQuote(quote, exerciseId, quote.actorClientId)) {
    return { data: null, status: 409, error: { status: 409, message: "Статус записи изменился. Обновите карточку турнира." } };
  }
  const reply = await requestTournamentFprV5("resume-payment", exerciseId, quote.actorClientId, quote.subscriptionId,
    { bookingId, quoteDigest: quote.fprV5QuoteDigest, operationId: quote.fprV5OperationId, session });
  const result = readTournamentFprPaymentReply(reply, quote);
  if (readAuthToken() !== session || (result.data && result.data.bookingId !== bookingId)) {
    return { data: null, status: 409, error: { status: 409, message: "Обновите статус исходной записи." } };
  }
  return result;
}

async function startTournamentFprV5(
  params: CreateTournamentVivaTransactionParams,
  quote: TournamentSubscriptionDiscountQuote,
): Promise<ApiResult<TournamentVivaTransactionResult>> {
  if (!LK1_FPR_V5_ENABLED || isResidentDayTournament(params.exercise, params.tournament)) {
    return { data: null, error: { status: 409, message: "Скидка по резидентству сейчас недоступна." }, status: 409 };
  }
  const session = readAuthToken();
  if (!session) return { data: null, error: { status: 401, message: "Войдите заново." }, status: 401 };
  let reply = await requestTournamentFprV5("start", params.exerciseId, quote.actorClientId, quote.subscriptionId,
    { quoteDigest: quote.fprV5QuoteDigest, operationId: quote.fprV5OperationId, session });
  if (reply.status !== 409 && (!isRecord(reply.data) || reply.data.state === "PENDING_CONFIRMATION")) {
    reply = await requestTournamentFprV5("status", params.exerciseId, quote.actorClientId, quote.subscriptionId,
      { operationId: quote.fprV5OperationId, session });
  }
  if (readAuthToken() !== session) {
    return { data: null, status: 202, error: { status: 202, message: "Проверьте статус исходной записи." } };
  }
  return readTournamentFprPaymentReply(reply, quote);
}

function readTournamentFprPaymentReply(
  reply: ApiResult<unknown>, quote: TournamentSubscriptionDiscountQuote,
): ApiResult<TournamentVivaTransactionResult> {
  const data = !reply.error && isRecord(reply.data) ? reply.data : null;
  const bookingId = pickString(data, ["bookingId"]);
  if (data?.state === "COMPLETED" && bookingId) {
    return { data: { bookingId, paid: true, paymentUrl: null, toPay: 0, paymentExpiresAt: null, raw: data },
      error: null, status: 200 };
  }
  if (data?.state === "PAYMENT_PENDING" && bookingId && data.toPayMinor === quote.amountMinor
    && typeof data.paymentUrl === "string" && typeof data.paymentExpiresAt === "string"
    && Date.parse(data.paymentExpiresAt) > Date.now()) {
    try {
      const link = new URL(data.paymentUrl);
      if (link.origin === "https://pay.vivacrm.ru" && !link.username && !link.password) {
        return { data: { bookingId, paid: false, paymentUrl: link.toString(), toPay: quote.amountMinor,
          paymentExpiresAt: data.paymentExpiresAt, raw: data }, error: null, status: 200 };
      }
    } catch { /* Continue with the pending state if navigation data is malformed. */ }
  }
  if (reply.status === 409) {
    return { data: null, error: { status: 409, message: "Условия скидки изменились. Обновите варианты записи." }, status: 409 };
  }
  return { data: null, status: 202, error: { status: 202,
    message: "Результат записи по резидентству уточняется. Повторно бронировать место не нужно." } };
}

export async function apiFetchTournamentSubscriptionDiscounts(
  exerciseId: string,
  signal?: AbortSignal,
  subscriptionId?: string,
  actorClientId?: string,
): Promise<ApiResult<{ quotes: TournamentSubscriptionDiscountQuote[] }> & { emptyTournamentPreview: boolean }> {
  const result = await request<{ quotes: TournamentSubscriptionDiscountQuote[] }>("/lk/subscriptions/game-price-preview", {
    method: "POST", baseUrl: getServ2Origin(), auth: true, retries: 0, signal,
    body: JSON.stringify({ target: { targetKind: "TOURNAMENT", exerciseId },
      ...(subscriptionId ? { subscriptionIds: [subscriptionId] } : {}) }),
  });
  // The preview node resolves the event category server-side and refuses a TOURNAMENT
  // target it classifies outside the tournament contour (a custom tournament published
  // over a Viva game: type 840 / direction «Игра …»). That refusal is the business
  // answer "no tournament subscription benefit applies to this event", not a service
  // failure, so the ordinary tariff has to stay bookable instead of disabling the whole
  // payment section. Only this exact refusal is mapped to an empty quote batch;
  // transport failures and every other preview error stay fail-closed.
  const errorRaw = result.error?.raw;
  const errorBody = isRecord(errorRaw) && isRecord(errorRaw.error) ? errorRaw.error : null;
  const legacyReason = isRecord(errorBody?.details) ? errorBody.details.reason : null;
  const legacy = errorBody?.code === "TOURNAMENT_DISCOUNT_TARGET_UNRESOLVED"
    && (legacyReason == null || legacyReason === "target_category")
    ? { data: { quotes: [] }, error: null, status: result.status } : result;
  // Preserve the original event decision even if the secondary FPR lookup returns an empty 200.
  const emptyTournamentPreview = !result.error && result.status === 200
    && Array.isArray(result.data?.quotes) && result.data.quotes.length === 0;
  const rows = legacy.data?.quotes;
  if (!LK1_FPR_V5_ENABLED || !actorClientId || signal?.aborted || legacy.error || !Array.isArray(rows)
    || new Set(rows.map(row => row?.subscriptionId)).size !== rows.length) return { ...legacy, emptyTournamentPreview };

  // A different plan can be free or discounted without consuming the residency right.
  // Keep the original quote objects so each choice uses its own booking route.
  const fpr = await fetchTournamentFprV5Quotes(exerciseId, actorClientId, signal, subscriptionId);
  if (fpr.error || !fpr.data || signal?.aborted) return { ...fpr, emptyTournamentPreview };
  if (!rows.some(row => row.status === "AVAILABLE")) return { ...fpr, emptyTournamentPreview };
  const quotes = new Map(rows.map(row => [row.subscriptionId, row]));
  for (const resident of fpr.data.quotes) {
    const current = quotes.get(resident.subscriptionId);
    // The first preview may include a full-price placeholder for this same right.
    // Only compare like-for-like quotes. Keep invalid rows visible to the checkout guard.
    if (!current || current.status !== "AVAILABLE"
      || (isTournamentSubscriptionDiscountQuote(current, exerciseId, actorClientId)
        && current.productId === resident.productId && current.basePriceMinor === resident.basePriceMinor
        && current.durationMinutes === resident.durationMinutes && Date.parse(current.startsAt) === Date.parse(resident.startsAt)
        && resident.amountMinor !== null && current.amountMinor !== null && resident.amountMinor < current.amountMinor)) {
      quotes.set(resident.subscriptionId, resident);
    }
  }
  return { ...legacy, data: { quotes: [...quotes.values()] }, emptyTournamentPreview };
}

const tournamentCheckoutRetryKeys = new Map<string, string>();
const tournamentCheckoutRefusalMessages: Record<string, string> = {
  LEVEL_NOT_ALLOWED: "Ваш игровой уровень не подходит для этого турнира.",
  PLAYER_LEVEL_REQUIRED: "Укажите игровой уровень, чтобы записаться на турнир.",
  PLAYER_LEVEL_UNKNOWN: "Не удалось подтвердить ваш игровой уровень.",
  ACTIVITY_LEVEL_INVALID: "Не удалось проверить ограничения по уровню для этого турнира.",
  GENDER_NOT_ALLOWED: "Условия участия в этом турнире не позволяют записаться.",
  PLAYER_GENDER_REQUIRED: "Укажите пол в профиле, чтобы записаться на турнир.",
};

function rememberTournamentCheckoutSuccessor(initialKey: string, previousKey: string | null, operationId?: string | null) {
  let saved: string | null | undefined;
  try { saved = globalThis.sessionStorage?.getItem(`lk-tournament-checkout:${initialKey}`); }
  catch { /* Embedded storage may be unavailable. */ }
  const remembered = saved && /^tournament-retry:tournament-owner:[0-9a-f-]{36}$/i.test(saved)
    ? saved : tournamentCheckoutRetryKeys.get(initialKey);
  if ((remembered ?? initialKey) !== previousKey || !operationId || !/^tournament-owner:[0-9a-f-]{36}$/i.test(operationId)) return;
  const successor = `tournament-retry:${operationId}`;
  tournamentCheckoutRetryKeys.set(initialKey, successor);
  try { globalThis.sessionStorage?.setItem(`lk-tournament-checkout:${initialKey}`, successor); }
  catch { /* Embedded storage may be unavailable. */ }
}

export async function apiCreateTournamentVivaTransaction(
  params: CreateTournamentVivaTransactionParams,
): Promise<TournamentTransactionResponse> {
  if ((isSpanishTrainingExercise(params.exercise) || isSpanishTrainingExercise(params.tournament))
    && (params.product.source === "subscription" || params.product.source === "client-subscription"
      || params.product.groupDiscountQuote || params.product.tournamentDiscountQuote
      || params.product.lk1MoneyDiscountCandidate === true)) {
    return { data: null, error: { status: 409,
      message: "На индивидуальные/сплит тренировки с испанским тренером подписки не действуют. Выберите разовую оплату." }, status: 409 };
  }
  const oneTimeOnly = oneTimeTournamentDirection(params.exercise, params.tournament);
  if (oneTimeOnly === 7583 && (params.product.source !== "one-time" || params.product.type === "SUBSCRIPTION"
    || params.promoCode || params.product.discountAmount != null || params.product.isCustomTournamentEnergy || params.product.lk1MoneyDiscountCandidate
    || params.product.tournamentDiscountQuote || params.product.groupDiscountQuote)) {
    return { data: null, error: { status: 409,
      message: "На новогодний турнир доступна только разовая оплата без скидок." }, status: 409 };
  }
  if ((isKidsAcademyTraining(params.exercise) || isKidsAcademyTraining(params.tournament))
    && (params.product.groupDiscountQuote || params.product.tournamentDiscountQuote
      || params.product.lk1MoneyDiscountCandidate || params.product.isCustomTournamentEnergy
      || (["subscription", "client-subscription"].includes(params.product.source) && !isKidsTrainingProduct(params.product, isPiterKidsAcademyTraining(params.exercise))))) {
    return { data: null, error: { status: 409,
      message: "На эту детскую тренировку можно записаться разово или по подходящему детскому абонементу." }, status: 409 };
  }
  const tournamentCheckout = params.checkoutContext === "tournament";
  const trialGroupTarget = !tournamentCheckout && TRIAL_GROUP_CHECKOUT_ENABLED
    && (isTrialGroupTraining(params.exercise) || isTrialGroupTraining(params.tournament));
  if (trialGroupTarget && !["client-subscription", "one-time", "client-one-time"].includes(params.product.source)) {
    return { data: null, error: { status: 409,
      message: "Этот способ записи на пробную тренировку недоступен. Выберите разовую услугу или имеющийся абонемент." }, status: 409 };
  }
  if ((params.product.groupDiscountQuote || params.product.tournamentDiscountQuote)
    && (params.product.lk1MoneyDiscountCandidate !== true
      || (params.product.groupDiscountQuote && params.product.tournamentDiscountQuote))) {
    return { data: null, error: { status: 409, message: "Условия скидки изменились. Обновите варианты записи." }, status: 409 };
  }
  if (params.product.lk1MoneyDiscountCandidate === true && params.product.tournamentDiscountQuote) {
    const displayed = params.product.tournamentDiscountQuote;
    const actorId = params.clientId || params.profile?.id || "";
    const targetStart = Date.parse(String(params.exercise?.timeFrom || params.exercise?.startsAt || ""));
    if (params.product.source !== "client-subscription" || params.product.isCustomTournamentEnergy || params.promoCode
      || params.product.cost !== displayed.amountMinor
      || params.product.id !== displayed.subscriptionId || pickSubscriptionLookupId(params.product.raw) !== displayed.subscriptionId
      || displayed.exerciseId !== params.exerciseId || displayed.actorClientId !== actorId
      || (!displayed.fprV5QuoteDigest && resolveSubscriptionCategoryDailyLimitCategoryFromEvent(params.exercise) !== "tournament")
      || Date.parse(displayed.startsAt) !== targetStart) {
      return { data: null, error: { status: 409, message: "Условия скидки изменились. Обновите варианты записи." }, status: 409 };
    }
    // Freshness is checked when shown; the gateway recomputes before a first write
    // and recognizes a later explicit submission of the same operation after the quote expires.
    if (!isTournamentSubscriptionDiscountQuote(displayed, params.exerciseId, actorId, displayed.evaluatedAt)) {
      return { data: null, error: { status: 409, message: "Не удалось подтвердить скидку. Обновите варианты записи." }, status: 409 };
    }
    return displayed.fprV5QuoteDigest ? startTournamentFprV5(params, displayed) : apiCreateTournamentVivaBookingFromSubscription(params);
  }
  if (params.product.lk1MoneyDiscountCandidate === true && params.product.groupDiscountQuote) {
    const displayed = params.product.groupDiscountQuote;
    const actorId = params.clientId || params.profile?.id || "";
    const targetStart = Date.parse(String(params.exercise?.timeFrom || params.exercise?.startsAt || ""));
    // Displayed quotes stay bound to the selected target, actor and product; the gateway revalidates them.
    if (params.product.source !== "client-subscription" || params.product.isCustomTournamentEnergy || params.promoCode
      || params.product.id !== displayed.subscriptionId || pickSubscriptionLookupId(params.product.raw) !== displayed.subscriptionId
      || displayed.exerciseId !== params.exerciseId || displayed.actorClientId !== actorId
      || resolveSubscriptionCategoryDailyLimitCategoryFromEvent(params.exercise) !== "group_training"
      || Date.parse(displayed.startsAt) !== targetStart) {
      return { data: null, error: { status: 409, message: "Условия скидки изменились. Обновите варианты записи." }, status: 409 };
    }
    // The price stays visible for an unchanged selection. The existing gateway
    // replays its stable operation before checking fresh eligibility; a separate
    // preflight here would block payment recovery after the last slot was used.
    if (!isGroupSubscriptionDiscountQuote(displayed, params.exerciseId, actorId, displayed.evaluatedAt)) {
      return { data: null, error: { status: 409, message: "Не удалось подтвердить скидку. Обновите варианты записи." }, status: 409 };
    }
    return apiCreateTournamentVivaBookingFromSubscription(params);
  }
  if (params.product.lk1MoneyDiscountCandidate === true && !LK1_MONEY_DISCOUNT_CHECKOUT_ENABLED) {
    return {
      data: null,
      error: {
        status: 503,
        message: "Денежная скидка по абонементу временно недоступна. Обновите варианты оплаты.",
        raw: { code: "LK1_MONEY_DISCOUNT_NOT_READY" },
      },
      status: 503,
    };
  }
  if ((params.product.source === "subscription" || params.product.isCustomTournamentEnergy === true)
    && oneTimeOnly === 7108) {
    return { data: null, error: { status: 409,
      message: "На детский турнир можно записаться только с разовой оплатой." }, status: 409 };
  }
  if (params.product.isCustomTournamentEnergy) {
    if (isResidentDayTournament(params.exercise, params.tournament)) return residentDayMembershipUnavailable();
    return apiCreateTournamentCustomEnergyTransaction(params);
  }
  if (params.product.source === "client-subscription") {
    return apiCreateTournamentVivaBookingFromSubscription(params);
  }

  const residentDayPurchase = params.product.source === "subscription"
    && isResidentDayTournament(params.exercise, params.tournament);
  const purchaseSession = residentDayPurchase ? readAuthToken() : null;
  let purchaseProduct = params.product;
  if (residentDayPurchase) {
    if (!purchaseSession || !isResidentDayMembershipOffer(params.product) || params.promoCode) {
      return residentDayMembershipUnavailable();
    }
    const [catalog, canOffer] = await Promise.all([
      readVivaTournamentSubscriptionProducts(params.exerciseId),
      canOfferNewResidentDayMembership(),
    ]);
    const offer = canOffer ? readResidentDayMembershipOffer(catalog) : null;
    if (!offer || purchaseSession !== readAuthToken()) return residentDayMembershipUnavailable();
    purchaseProduct = offer;
  }
  const tournamentOwnerTarget = tournamentCheckout || residentDayPurchase || resolveSubscriptionCategoryDailyLimitCategoryFromEvent(params.exercise)
    === "tournament" || resolveSubscriptionCategoryDailyLimitCategoryFromEvent(params.tournament) === "tournament";
  const paymentWatcher = tournamentOwnerTarget ? null : await createVivaPaymentWatcher(params.clientId);
  if (purchaseSession && purchaseSession !== readAuthToken()) return residentDayMembershipUnavailable();
  const transactionStartedAtMs = Date.now();
  const returnUrls = buildTournamentPaymentReturnUrls(params.exerciseId);
  const successUrl = params.successUrl?.trim() || returnUrls.successUrl;
  const failUrl = params.failUrl?.trim() || returnUrls.failUrl;
  const payload = buildTournamentVivaTransactionPayload({ ...params, product: purchaseProduct }, successUrl, failUrl);

  const initialTournamentKey = tournamentOwnerTarget
    ? `tournament:${params.exerciseId}:${params.clientId || params.profile?.id || "self"}` : null;
  let tournamentOperationId = initialTournamentKey;
  if (initialTournamentKey) {
    let saved: string | null | undefined;
    try { saved = globalThis.sessionStorage?.getItem(`lk-tournament-checkout:${initialTournamentKey}`); }
    catch { /* Embedded storage may be unavailable. */ }
    if (saved && /^tournament-retry:tournament-owner:[0-9a-f-]{36}$/i.test(saved)) {
      tournamentCheckoutRetryKeys.set(initialTournamentKey, saved);
    }
    tournamentOperationId = tournamentCheckoutRetryKeys.get(initialTournamentKey) ?? initialTournamentKey;
  }
  const trialOperationId = trialGroupTarget
    ? trialGroupCheckoutOperationId(params.exerciseId, params.clientId || params.profile?.id || "", params.product.id, params.promoCode ?? null, params.product.source)
    : null;

  const result = await request<unknown>(
    trialOperationId
      ? `/lk/trial-group-bookings?operationId=${encodeURIComponent(trialOperationId)}`
      : tournamentOperationId
        ? `${PHAB_API_BASE}/tournaments/${encodeURIComponent(params.exerciseId)}/checkout`
        : `${API_BASE}/end-user/api/v2/${TENANT_KEY}/transactions`,
    {
      ...(trialOperationId ? { baseUrl: getServ2Origin() } : {}),
      ...(tournamentOperationId || purchaseSession ? { headers: {
        ...(tournamentOperationId ? { "Idempotency-Key": tournamentOperationId } : {}),
        ...(purchaseSession ? { Authorization: `Bearer ${purchaseSession}` } : {}),
      } } : {}),
      method: "POST",
      auth: true,
      retries: 0,
      body: JSON.stringify(trialOperationId ? {
        exerciseId: params.exerciseId, productId: params.product.id,
        source: params.product.source, promoCode: params.promoCode ?? null,
      } : tournamentOperationId ? {
        productId: purchaseProduct.id, source: purchaseProduct.source, promoCode: params.promoCode ?? null, successUrl, failUrl,
      } : payload),
    },
  );
  const ownerState = initialTournamentKey ? pickString(result.data, ["state"]) : null;
  if (initialTournamentKey && (ownerState === "REJECTED" || ownerState === "CANCELLED")) {
    const code = pickString(result.data, ["code"]);
    const refusedOperation = pickString(result.data, ["operationId"]);
    const message = code && Object.hasOwn(tournamentCheckoutRefusalMessages, code)
      ? tournamentCheckoutRefusalMessages[code] : null;
    if (message || (ownerState === "CANCELLED" && code === "TOURNAMENT_BOOKING_CANCELLED")) {
      rememberTournamentCheckoutSuccessor(initialTournamentKey, tournamentOperationId, refusedOperation);
    }
    if (ownerState === "CANCELLED") {
      return { data: null, error: { status: 409, message: "Предыдущая запись отменена. Выберите способ записи снова.", raw: result.data }, status: 409 };
    }
    return { data: null, error: { status: 403,
      message: message ?? "Запись не соответствует правилам турнира.", raw: result.data }, status: 403 };
  }
  if ((trialOperationId || tournamentOperationId) && (result.error || pickString(result.data, ["state"]) === "PENDING_CONFIRMATION")) {
    paymentWatcher?.close();
    return { data: null, error: result.error || { status: 202,
      message: "Запись ожидает подтверждения. Повторите проверку; повторная оплата не создаётся.", raw: result.data }, status: result.status };
  }
  if (result.error) {
    const outcomeMayBeUnknown = result.status == null || result.status >= 500;
    if (outcomeMayBeUnknown) {
      if (residentDayPurchase) {
        paymentWatcher?.close();
        return residentDayMembershipPaymentUnverified();
      }
      const watcherResolution = paymentWatcher?.wait.then((event) => {
        if (!event) return null;
        return {
          paymentUrl: event.paymentUrl,
          bookingId: event.bookingId,
          toPay: null,
          paid: false,
          paymentExpiresAt: event.paymentExpiresAt ?? buildPaymentExpiresAt(transactionStartedAtMs),
          raw: { source: "payment_watcher_after_ambiguous_create" },
        } satisfies TournamentVivaPaymentResolution;
      }) ?? Promise.resolve<TournamentVivaPaymentResolution | null>(null);
      const recovered = await withTournamentPaymentBudget([
        Promise.race([
          watcherResolution,
          wait(6_500).then(() => null),
        ]),
        pollTournamentVivaPaymentResolution(params.exerciseId, null),
      ]);
      paymentWatcher?.close();

      if (isResolvedTournamentVivaPayment(recovered)) {
        return {
          data: {
            paymentUrl: recovered?.paymentUrl ?? null,
            bookingId: recovered?.bookingId ?? null,
            toPay: recovered?.toPay ?? null,
            paid: recovered?.paid === true,
            paymentExpiresAt: recovered?.paymentExpiresAt ?? null,
            raw: recovered?.raw ?? null,
          },
          error: null,
          status: result.status,
        };
      }

      return {
        data: null,
        error: {
          status: result.status,
          message: "Не удалось подтвердить результат операции. Не повторяйте оплату до проверки записи.",
          raw: {
            outcome: "UNKNOWN",
            cause: result.error.raw ?? result.error,
          },
        },
        status: result.status,
      };
    }
    paymentWatcher?.close();
    const vivaFailureCode = readVivaFailureCode(result.error.raw);
    if (!vivaFailureCode || String(result.error.message || "").includes(vivaFailureCode)) {
      return { data: null, error: result.error, status: result.status };
    }
    return {
      data: null,
      error: { ...result.error, message: `${result.error.message} (код Viva ${vivaFailureCode})` },
      status: result.status,
    };
  }

  const transactionId = extractTransactionId(result.data);
  const bookingWatcher = transactionId && !residentDayPurchase
    ? await createVivaBookingWatcher(params.clientId, transactionId)
    : null;
  const responseBookingId = residentDayPurchase ? pickString(result.data, ["bookingId"]) : extractBookingId(result.data);
  const responseToPay = residentDayPurchase ? pickNumber(result.data, ["toPayMinor"]) : extractToPay(result.data);
  const directPaymentUrl = extractPaymentUrl(result.data);
  const watcherResolution = paymentWatcher?.wait.then((event) => {
    if (!event) return null;
    return {
      paymentUrl: event.paymentUrl,
      bookingId: event.bookingId ?? responseBookingId,
      toPay: responseToPay,
      paid: false,
      paymentExpiresAt: event.paymentExpiresAt ?? buildPaymentExpiresAt(transactionStartedAtMs),
      raw: result.data,
    } satisfies TournamentVivaPaymentResolution;
  }) ?? Promise.resolve<TournamentVivaPaymentResolution | null>(null);
  const paymentResolutionPromises: Array<Promise<TournamentVivaPaymentResolution | null>> = residentDayPurchase ? [] : [
    watcherResolution,
    ...(tournamentOwnerTarget ? [] : [pollTournamentVivaPaymentResolution(params.exerciseId, transactionId)]),
  ];
  if (transactionId) {
    // The operation status is Viva's own checkout-link source; the websocket event alone
    // cannot recover a link that was created but never delivered.
    paymentResolutionPromises.unshift(
      pollTournamentVivaOperationResolution(transactionId, transactionStartedAtMs),
      pollTournamentVivaTransactionResolution(transactionId, transactionStartedAtMs),
    );
  }
  const resolvedPayment = directPaymentUrl || paymentResolutionPromises.length === 0
    ? null
    : await withTournamentPaymentBudget(paymentResolutionPromises);
  const paymentUrl = directPaymentUrl || resolvedPayment?.paymentUrl || null;
  const bookingId = residentDayPurchase ? responseBookingId : resolvedPayment?.bookingId ?? responseBookingId;
  const toPay = resolvedPayment?.toPay ?? responseToPay;
  const paymentExpiresAt = residentDayPurchase
    ? readVivaPaymentDueDate(result.data)
    : resolvedPayment?.paymentExpiresAt ?? (paymentUrl ? buildPaymentExpiresAt(transactionStartedAtMs) : null);
  const paid = resolvedPayment?.paid === true || (!paymentUrl && toPay != null && toPay <= 0);
  const bookingEvent = !paymentUrl && !paid && bookingWatcher
    ? await Promise.race([
        bookingWatcher.wait,
        wait(1200).then(() => null),
      ])
    : null;
  bookingWatcher?.close();
  paymentWatcher?.close();

  if (residentDayPurchase && paymentUrl) {
    const amountKeys = ["toPayKopecks", "toPayMinor", "toPay"];
    const amounts = [result.data, resolvedPayment?.raw].flatMap(value =>
      amountKeys.map(key => pickNumber(value, [key])).filter(amount => amount !== null));
    const resolution = resolvedPayment?.raw;
    const echoes = [resolution, pickNestedRecord(resolution, ["data", "result", "transaction"])];
    const conflicts = echoes.some(value => {
      const transactionEcho = pickString(value, ["transactionId", "transaction_id"]);
      const bookingEcho = pickString(value, ["bookingId"]);
      return (transactionEcho && transactionEcho !== transactionId) || (bookingEcho && bookingEcho !== bookingId);
    });
    if (!transactionId || !bookingId || bookingId === transactionId || conflicts || responseToPay !== purchaseProduct.cost
      || !paymentExpiresAt || Date.parse(paymentExpiresAt) <= Date.now()
      || amounts.some(amount => amount !== purchaseProduct.cost)) {
      return residentDayMembershipPaymentUnverified();
    }
  }

  if (!paymentUrl && !paid) {
    if (residentDayPurchase) return residentDayMembershipPaymentUnverified();
    const mappedMessage = mapTournamentVivaFailureMessage(bookingEvent?.error);
    // Name the transaction and Viva's own code on screen: this failure is otherwise
    // indistinguishable between "Viva created nothing", "Viva refuses this target" and
    // "the link never arrived over the payment channel".
    const vivaFailureCode = readVivaFailureCode(result.data)
      ?? readVivaFailureCode(bookingEvent?.raw)
      ?? readVivaFailureCode(resolvedPayment?.raw);
    const diagnosis = [
      transactionId ? `транзакция ${transactionId}` : null,
      vivaFailureCode ? `код Viva ${vivaFailureCode}` : null,
    ].filter(Boolean).join(", ");
    return {
      data: null,
      error: {
        status: result.status,
        message: `${mappedMessage || "Не удалось получить ссылку на оплату"}${diagnosis ? ` (${diagnosis})` : ""}`,
        raw: {
          transaction: result.data,
          event: bookingEvent?.raw ?? null,
          resolvedPayment: resolvedPayment?.raw ?? null,
        },
      },
      status: result.status,
    };
  }

  if (tournamentOperationId && paid) {
    await apiReconcileTournamentOwner(params.exerciseId);
  }

  return {
    data: {
      paymentUrl,
      bookingId,
      toPay,
      paid,
      paymentExpiresAt,
      raw: result.data,
    },
    error: null,
    status: result.status,
  };
}
