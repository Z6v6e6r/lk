import { zavidovoCheckout } from "./zavidovoCheckout";
import { zavidovoNoDiscount, zavidovoPeriod, zavidovoCourt, zavidovoOpeningAmount, ZAVIDOVO_CLOSED, ZAVIDOVO_UNCONFIRMED } from "./zavidovoBooking";
import { rosterViewer, parseDispatched, type RosterViewer } from "./legacyRosterViewer";
import { bookingEndIso, moscowBookingEndIso } from "./bookingEndTime";
import { RA_BOOST_PRODUCT_ID } from "../consts/subscriptionProductIds";
import { CUSTOM_FIELD_IDS } from "./customFields";
import {
  RETIRED_PROFILE_LEVEL_FIELD_IDS,
  cupProfileLevelFromResponse,
  withCupProfileLevel,
  type CupProfileLevelResponse,
} from "./profileLevel";
import { readFprLevelResults, fprLevelExcludedPlayerIds, type FprLevelResults } from "../services/player-rating/fprLevelResults";
import { readFprFinalTable, type FprFinalTable } from "../components/tournaments/fprFinalTable";
import { messageSendError, MESSAGE_DELIVERY_UNCONFIRMED } from "./messageDelivery";
import { restorePartnerBookingBindings } from "./partnerRosterProjection";
import type { SubscriptionPriceQuote, SubscriptionPriceTarget } from "../components/games/subscriptionPricePreview.ts";
import { normalizeSupportPhotos, type SupportPhoto } from "./supportPhotos";
import {
  TENANT_KEY,
  API_BASE,
  SERV2,
  SERV2_FALLBACK,
  SUPPORT_API_BASE,
  SUPPORT_WEB_CONNECTOR,
  SUCCESS_URL,
  FAIL_URL,
  GAMES_MASTER_SERVICE_ID,
  GAME_BOOKING_UTC_OFFSET,
  CLUB_ON_SITE_BOOKING,
  PUBLIC_GAME_TIME_ZONE,
  IS_DEV_RELEASE_CHANNEL,
  ALLOW_LOCAL_PRODUCTION_HISTORY_API,
  LEGACY_ROSTER_BRIDGE_ENABLED,
} from "../consts/api_config";
import { invalidateSubscriptionSnapshot, readSubscriptionSnapshot, requestChangesSubscriptions } from "./subscriptionSessionCache";
import { sanitizeSubscriptionSnapshot, sanitizeSubscriptionName } from "./subscriptionSnapshotData";
import { readAuthToken } from "./authTokenStorage";
import { RESIDENCY_PRODUCT_ID } from "../residency/residencyPurchase";
import { trackClientError, trackCustomerStep } from "./analytics";
import { captureSplitLeaveInitiator } from "./splitLeaveDiagnostics";
import { UUID } from "./errorDiagnosticsCore.mjs";
import { gamePatchDiagnosticUrl } from "./gamePatchDiagnostics.mjs";
import { abortCause, callerBuild, diagnosticId, routeTemplate } from "./errorDiagnostics";
import { correlateGameReadRequest } from "./gameReadCorrelation";
import type {
  BookingCancellationAction,
  BookingCancellationOptionsResponse,
  BookingCancellationRefundMethod,
  BookingCancellationVerification,
  BookingCancellationVerificationRecord,
} from "./bookingCancellation";
import {
  buildBookingCancellationPayload,
  buildBookingCancellationPayloadForRefundMethod,
  pickAutomaticBookingCancellationAction,
  resolveBookingCancellationVerification,
  resolveBookingCancellationPlan,
} from "./bookingCancellation";
import {
  buildProjectUrlCandidates,
  resolveLkApiBaseUrlCandidates,
  resolveLkApiFallbackTimeoutMs,
  resolvePreferredLkApiBaseUrl,
} from "./lkApiBaseUrls";
import { isLkIdleRequestPausedError } from "./lkIdleDataGuard";
import { isGameExerciseIdMissingGuard } from "./paymentSyncBookingResolution";
import { shouldBlockLocalProductionTournamentHistoryRequest } from "./tournamentHistoryRequestPolicy";
import { hasDeterministicSubscriptionDecision } from "./subscriptionDecisionContract.ts";
import { SUBSCRIPTION_BOOKING_CONFIRMATION_DELAYS_MS } from "./subscriptionBookingConfirmation.ts";
import { isRequestTimeoutError, runWithAbortTimeout } from "./requestTimeout.ts";
import { SubscriptionRejoinTracker } from "./subscriptionRejoin.ts";
import { nativeSubscriptionCancellationVerified, pollNativeSubscriptionCancellation, nativeCancellationRequestId } from "./nativeSubscriptionCancellation";
import { SplitPaymentAmbiguityGuard } from "./splitPaymentAmbiguityGuard.ts";
import { SplitCreateAttempts, hasPadelSplitAmbiguousState, isAmbiguousSplitCreate, isSplitCreatePreDispatchRefusal, recoverSplitCreateResult,
  pendingSplitCreateResult, type SplitCreateResultBinding } from "./splitCreateRecovery.ts";
import { createTournamentParticipantReader } from "./tournamentParticipantRead.ts";
import {
  buildPadelAvailableGamesQuery,
  type PadelAvailableGamesQueryOptions,
} from "./gameAtlasAvailableGamesQuery.ts";

const DEFAULT_GAMES_MASTER_SERVICE_ID =
  GAMES_MASTER_SERVICE_ID || "2f4155ad-7bc0-4a15-a12c-da7fce15c37a";
const ENABLE_MASTER_SERVICE_AUTO_DISCOVERY = false;
const PREFERRED_PANORAMIC_SUB_SERVICE_ID = "415edff9-b4ad-4d88-8709-75f1ab7d4081";
const DEV_EXERCISES_CACHE_TTL_MS = 30_000;
const DEV_GAMES_CACHE_TTL_MS = 30_000;
const DEV_CHAT_SUMMARY_CACHE_TTL_MS = 5_000;
const DEV_TOURNAMENT_HISTORY_CACHE_TTL_MS = 60_000;
const PROD_TOURNAMENT_HISTORY_CACHE_TTL_MS = 10_000;
const DEV_CABINET_ADVERTISING_CACHE_TTL_MS = 30_000;
const DEV_SPLIT_PAYMENT_PROMO_CACHE_TTL_MS = 30_000;

export interface PlayerLevel {
  status: "RATED" | "UNRATED" | "UNAVAILABLE" | "CONFLICT";
  ratingNumeric: number | null;
  rating: string | null;
  source: "CUP_CANONICAL";
  version?: string | null;
}

export interface UserProfileType {
  level?: PlayerLevel;

  id: string;
  email: string | null;
  firstName: string;
  lastName: string;
  middleName: string;
  sex: string;
  photo: string | null;
  phone: string;
  birthDate: string | null;
  deposit: number;
  trialUsed: boolean;
  isNewClient?: boolean;
  withCard: boolean;
  loyaltyCard: string;
  clientCategory: { id: number; name: string };
  customFields: CustomField[];
}

export interface CustomFieldOption {
  id: string;
  name: string;
  default?: boolean;
}

export interface CustomFieldAttributes {
  placeholder?: string;
  options?: CustomFieldOption[];
  default?: string;
}

export interface CustomFieldSettings {
  visibleInWidget?: boolean;
  alwaysAsk?: boolean;
}

export interface CustomField {
  value: string[];
  id: string;
  name: string;
  description?: string;
  required?: boolean;
  resource?: string;
  type?: string;
  attributes?: CustomFieldAttributes;
  settings?: CustomFieldSettings;
  enabled?: boolean;
}

export interface CustomFieldValue {
  id: string;
  value: string[];
}

export interface SubscriptionAvailableStudios {
  id: string;
  name: string;
}

export interface SubscriptionAvailableTypes {
  id: string;
  name: string;
}

export interface SubscriptionAvailableDirections {
  id: string;
  name: string;
}

export interface Subscription {
  subscriptionId: string;
  name: string | null;
  cost: number;
  type: string;
  status: string;
  purchaseDate: string;
  autoActivationDate: string | null;
  activationDate: string | null;
  expirationDate: string | null;
  holdUntil: string | null;
  validityDays: number;
  totalFreezeDays: number;
  freezingDays: number;
  freezeUsed: boolean;
  hasStudioLimitation: boolean;
  availableStudios: SubscriptionAvailableStudios[];
  hasTypeLimitation: boolean;
  availableTypes: SubscriptionAvailableTypes[];
  hasDirectionLimitation: boolean;
  availableDirections: SubscriptionAvailableDirections[];
  hasDayLimitation: boolean;
  hasTimeRangeLimitation: boolean;
  variant: string;
  visitsTotal: number;
  visitsLeft: number;
  timeLimitation: string;
  minutes: number;
  availableMinutes: number;
  duration: string;
  availableDays: string;
}

export interface AdvertisementType {
  id?: string;
  title?: string;
  imgUrl: string;
  href: string;
}

export interface CabinetHomeAdvertisingItem {
  id: string;
  title?: string;
  imgUrl: string;
  href: string;
}

export interface CabinetHomeAdvertisingSettings {
  placement: "cabinet_home";
  rotationEnabled: boolean;
  ads: CabinetHomeAdvertisingItem[];
  updatedAt?: string;
}

export interface PadelSplitPaymentPromoConfig {
  id?: string;
  title?: string;
  enabled: boolean;
  activeFrom?: string;
  activeTo?: string;
  pricingMode: "PER_PARTICIPANT_HOUR";
  currency: "RUB";
  selectedPromoId?: string;
  stationIds: string[];
  stationNameIncludes: string[];
  roomIds: string[];
  roomNameIncludes: string[];
  shareAmounts: {
    twoTeams: number;
    fourPlayers: number;
  };
  baseShareAmount: number;
  vivaDirectionId: number;
  vivaExerciseTypeId: number;
  promos?: PadelSplitPaymentPromoConfig[];
  updatedAt?: string;
  updatedBy?: string;
}

export const DEFAULT_PADEL_SPLIT_PAYMENT_PROMO_CONFIG: PadelSplitPaymentPromoConfig = {
  enabled: true,
  activeFrom: undefined,
  activeTo: undefined,
  pricingMode: "PER_PARTICIPANT_HOUR",
  currency: "RUB",
  stationIds: ["6a7a9edc-6869-40ad-a5a1-8a1cdfb746a1"],
  stationNameIncludes: ["терехово", "terekhovo"],
  roomIds: [],
  roomNameIncludes: ["new"],
  shareAmounts: {
    twoTeams: 5000,
    fourPlayers: 2500,
  },
  baseShareAmount: 10000,
  vivaDirectionId: 4588,
  vivaExerciseTypeId: 1613,
};
export interface apiSubscription {
  id: string;
  productType: string;
  name: string;
  cost: number;
  discountPrice: number;
  bonusPoints: number;
  showToUser: boolean;
  type: string;
  activationDays: number;
  validityDays: number;
  freezingDays: number;
  hasStudioLimitation: boolean;
  availableStudios: SubscriptionAvailableStudios[];
  hasTypeLimitation: boolean;
  availableTypes: SubscriptionAvailableTypes[];
  hasDirectionLimitation: boolean;
  availableDirections: SubscriptionAvailableDirections[];
  hasDayLimitation: boolean;
  availableDaysOfWeek: [];
  hasTimeRangeLimitation: boolean;
  availableTimeRanges: [];
  variant: string;
  visits: number;
  timeLimitation: string;
  minutes: number;
  duration: string;
  photos: [];
  nameInReceipt: string | null;
  imgUrl: string;
}

export interface SubscriptionResponse {
  content: Subscription[];
  pageable: {
    pageNumber: number;
    pageSize: number;
    sort: {
      empty: boolean;
      sorted: boolean;
      unsorted: boolean;
    };
    offset: number;
    paged: boolean;
  };
  last: boolean;
  totalElements: number;
  totalPages: number;
  first: boolean;
  size: number;
  number: number;
  numberOfElements: number;
  empty: boolean;
}

export interface Studio {
  id: string;
  name: string;
  country: string;
  city: string;
  address: string;
  panoramicCourtsCount?: number | null;
  singleCourtsCount?: number | null;
  outdoorCourtsCount?: number | null;
  isActive?: boolean;
  masterServiceId?: string | null;
  preferredSubServiceId?: string | null;
  subServiceIds?: string[];
  lat?: number | null;
  lng?: number | null;
}

export type GamePlayFormat = "doubles" | "singles";

export interface StudioGameModeConfig {
  key: GamePlayFormat;
  subServiceIds: string[];
  preferredSubServiceId: string | null;
  preferredRoomIds: string[];
}

export interface StudioGameModes {
  doubles: StudioGameModeConfig | null;
  singles: StudioGameModeConfig | null;
}

export interface GameCourtOption {
  id: string;
  name: string;
  price: number | null;
}

export interface GameTimeSlot {
  id: string;
  roomId: string;
  roomName: string;
  date: string | null;
  time: string;
  price: number | null;
  subServiceIds: string[];
  durationMinutes: number | null;
  timeTo: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function toTrimmedString(value: unknown): string | null {
  if (typeof value === "string") {
    const normalized = value.trim();
    return normalized ? normalized : null;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return null;
}

function pickString(source: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const picked = toTrimmedString(source[key]);
    if (picked) return picked;
  }
  return null;
}

function toCountNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(0, Math.trunc(value));
  }
  if (typeof value === "string") {
    const normalized = value.trim().replace(",", ".");
    if (!normalized) return null;
    const parsed = Number(normalized);
    if (Number.isFinite(parsed)) {
      return Math.max(0, Math.trunc(parsed));
    }
  }
  return null;
}

function pickNumber(source: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const picked = toCountNumber(source[key]);
    if (picked !== null) return picked;
  }
  return null;
}

function toNumeric(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string") {
    const normalized = value.trim().replace(",", ".");
    if (!normalized) return null;
    const parsed = Number(normalized);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function toBoolean(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value !== 0;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (!normalized) return null;
    if (["true", "1", "yes", "y", "paid"].includes(normalized)) return true;
    if (["false", "0", "no", "n", "unpaid", "pending"].includes(normalized)) return false;
  }
  return null;
}


function pickNumeric(source: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const picked = toNumeric(source[key]);
    if (picked !== null) return picked;
  }
  return null;
}

const RATING_GRADE_LABELS = ["D", "D+", "C", "C+", "B", "B+", "A"] as const;

function mapNumericToRatingGrade(value: number): string {
  if (value < 2) return "D";
  if (value < 3) return "D+";
  if (value < 3.5) return "C";
  if (value < 4) return "C+";
  if (value < 4.7) return "B";
  if (value < 5.5) return "B+";
  return "A";
}

function normalizeRatingGradeToken(value: string | null | undefined): string | null {
  const raw = String(value || "").trim().toUpperCase();
  if (!raw) return null;

  const compact = raw.replace(/\s+/g, "");
  if ((RATING_GRADE_LABELS as readonly string[]).includes(compact)) {
    return compact;
  }

  const normalized = compact
    .replace(/¹/g, "1")
    .replace(/²/g, "2")
    .replace(/³/g, "3")
    .replace(/⁴/g, "4");
  if ((RATING_GRADE_LABELS as readonly string[]).includes(normalized)) {
    return normalized;
  }

  const tokenMatch = normalized.match(/^([A-D])([1-4])?(\+)?$/);
  if (tokenMatch) {
    return `${tokenMatch[1]}${tokenMatch[3] || ""}`;
  }

  return null;
}

function normalizePadelRating(
  ratingRaw: string | null | undefined,
  ratingNumericRaw: number | null | undefined,
): { rating: string | null; ratingNumeric: number | null } {
  const ratingNumeric =
    (typeof ratingNumericRaw === "number" && Number.isFinite(ratingNumericRaw))
      ? ratingNumericRaw
      : toNumeric(ratingRaw);
  const gradeToken = normalizeRatingGradeToken(ratingRaw);
  const rating = gradeToken ?? (ratingNumeric != null ? mapNumericToRatingGrade(ratingNumeric) : null);
  return {
    rating,
    ratingNumeric: ratingNumeric ?? null,
  };
}

function toCoordinateNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string") {
    const normalized = value.trim().replace(",", ".");
    if (!normalized) return null;
    const parsed = Number(normalized);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function pickCoordinate(source: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const picked = toCoordinateNumber(source[key]);
    if (picked !== null) return picked;
  }
  return null;
}

function normalizeTimeLabel(value: unknown): string | null {
  const raw = toTrimmedString(value);
  if (!raw) return null;

  const toNormalizedTime = (hoursRaw: string, minutesRaw: string): string | null => {
    const hours = Number.parseInt(hoursRaw, 10);
    const minutes = Number.parseInt(minutesRaw, 10);
    if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;
    if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
    return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
  };

  const exactMatch = raw.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (exactMatch) {
    const normalized = toNormalizedTime(exactMatch[1], exactMatch[2]);
    if (normalized) return normalized;
  }

  const isoMatch = raw.match(/T(\d{2}):(\d{2})(?::\d{2}(?:\.\d{1,3})?)?/);
  if (isoMatch) {
    const normalized = toNormalizedTime(isoMatch[1], isoMatch[2]);
    if (normalized) return normalized;
  }

  const genericMatch = raw.match(/(\d{1,2}):(\d{2})(?::\d{2})?/);
  if (genericMatch) {
    const normalized = toNormalizedTime(genericMatch[1], genericMatch[2]);
    if (normalized) return normalized;
  }

  return null;
}

function normalizeDateLabel(value: unknown): string | null {
  const raw = toTrimmedString(value);
  if (!raw) return null;

  const exactMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (exactMatch) {
    return exactMatch[0];
  }

  const isoMatch = raw.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  }

  const parsed = new Date(raw);
  if (!Number.isFinite(parsed.getTime())) return null;

  const year = parsed.getFullYear();
  const month = String(parsed.getMonth() + 1).padStart(2, "0");
  const day = String(parsed.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function normalizeMoscowGameDateLabel(value: unknown): string | null {
  const raw = toTrimmedString(value);
  if (!raw) return null;
  const exactMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (exactMatch) return exactMatch[0];

  const parsed = new Date(raw);
  if (!Number.isFinite(parsed.getTime())) return normalizeDateLabel(raw);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Moscow",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(parsed);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function parseIsoDurationMinutes(value: string): number | null {
  const matched = value.trim().match(/^PT(?:(\d+)H)?(?:(\d+)M)?$/i);
  if (!matched) return null;
  const hours = matched[1] ? Number.parseInt(matched[1], 10) : 0;
  const minutes = matched[2] ? Number.parseInt(matched[2], 10) : 0;
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;
  const total = hours * 60 + minutes;
  return total > 0 ? total : null;
}

function toDurationMinutes(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return Math.round(value);
  }
  if (typeof value === "string") {
    const normalized = value.trim();
    if (!normalized) return null;
    const iso = parseIsoDurationMinutes(normalized);
    if (iso !== null) return iso;
    const numeric = Number.parseInt(normalized, 10);
    if (Number.isFinite(numeric) && numeric > 0) return numeric;
  }
  return null;
}

function pickDurationMinutes(source: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const picked = toDurationMinutes(source[key]);
    if (picked !== null) return picked;
  }
  return null;
}

function extractIdList(value: unknown): string[] {
  if (value == null) return [];
  if (typeof value === "string") {
    return value
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return [String(value)];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item) => extractIdList(item));
  }
  if (isRecord(value)) {
    const id = pickString(value, ["id", "subServiceId", "serviceId", "uuid"]);
    return id ? [id] : [];
  }
  return [];
}

function uniqueIds(values: string[]) {
  return Array.from(new Set(values.map((value) => value.trim()).filter(Boolean)));
}

function extractStringList(value: unknown): string[] {
  if (value == null) return [];
  if (Array.isArray(value)) {
    return uniqueIds(value.flatMap((item) => extractStringList(item)));
  }
  if (isRecord(value)) {
    const nestedKeys = ["items", "content", "data", "phones", "values"];
    for (const key of nestedKeys) {
      const candidate = value[key];
      if (candidate != null) {
        const extracted = extractStringList(candidate);
        if (extracted.length > 0) return extracted;
      }
    }
    return [];
  }
  const direct = toTrimmedString(value);
  return direct ? [direct] : [];
}

function extractPhoneList(value: unknown): string[] {
  return uniqueIds(
    extractStringList(value)
      .map((item) => normalizePhoneForChat(item) ?? item)
      .filter(Boolean),
  );
}

function hasMeaningfulValue(value: unknown): boolean {
  if (value == null) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.keys(value as Record<string, unknown>).length > 0;
  return true;
}

function mergeFlatObject<T extends Record<string, unknown> | null | undefined>(current: T, incoming: T): T {
  if (!current) return incoming;
  if (!incoming) return current;

  const next: Record<string, unknown> = { ...current };
  Object.entries(incoming).forEach(([key, value]) => {
    if (hasMeaningfulValue(value)) {
      next[key] = value;
    }
  });
  return next as T;
}

function buildPadelGamePlayerKey(player: PadelGamePlayer): string {
  const memberKey = String(player.memberKey || "").trim();
  if (memberKey) return `member:${memberKey}`;
  const id = (player.id || "").trim();
  if (id) return `id:${id}`;
  const phone = normalizePhoneForChat(player.phone ?? "");
  if (phone) return `phone:${phone}`;
  return `name:${(player.name || "").trim().toLowerCase()}`;
}

function mergePadelGamePlayers(current: PadelGamePlayer[] = [], incoming: PadelGamePlayer[] = []): PadelGamePlayer[] {
  const merged = new Map<string, PadelGamePlayer>();

  [...current, ...incoming].forEach((player) => {
    const key = buildPadelGamePlayerKey(player);
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, player);
      return;
    }
    merged.set(key, {
      memberKey: player.memberKey ?? existing.memberKey ?? null,
      membershipId: player.membershipId ?? existing.membershipId ?? null,
      vivaBookingId: player.vivaBookingId ?? existing.vivaBookingId ?? null,
      membershipGeneration: player.membershipGeneration ?? existing.membershipGeneration ?? null,
      id: player.id ?? existing.id,
      name: player.name || existing.name,
      phone: player.phone ?? existing.phone,
      photo: player.photo ?? existing.photo,
      rating: player.rating ?? existing.rating,
      ratingNumeric: player.ratingNumeric ?? existing.ratingNumeric,
      source: player.source ?? existing.source,
      status: player.status ?? existing.status,
    });
  });

  return Array.from(merged.values());
}

function filterWaitlistPlayersNotInParticipants(
  participants: PadelGamePlayer[] = [],
  waitlist: PadelGamePlayer[] = [],
): PadelGamePlayer[] {
  const participantKeys = new Set(
    participants
      .map((player) => buildPadelGamePlayerKey(player))
      .filter(Boolean),
  );

  return waitlist.filter((player) => {
    const key = buildPadelGamePlayerKey(player);
    return !key || !participantKeys.has(key);
  });
}

function mergePadelGameRecord(current: PadelGameRecord | undefined, incoming: PadelGameRecord): PadelGameRecord {
  if (!current) return incoming;

  const hasIncomingParticipants = Array.isArray(incoming.participants);
  const hasIncomingWaitlist = Array.isArray(incoming.waitlist);
  const nextParticipants = hasIncomingParticipants
    ? mergePadelGamePlayers([], incoming.participants)
    : mergePadelGamePlayers(current.participants, incoming.participants);
  const nextWaitlist = filterWaitlistPlayersNotInParticipants(
    nextParticipants,
    hasIncomingWaitlist
      ? mergePadelGamePlayers([], incoming.waitlist)
      : mergePadelGamePlayers(current.waitlist, incoming.waitlist),
  );
  const currentMetadata = isRecord(current.metadata) ? current.metadata : null;
  const incomingMetadata = isRecord(incoming.metadata) ? incoming.metadata : null;
  const mergedMetadata = currentMetadata && incomingMetadata
    ? {
        ...currentMetadata,
        ...incomingMetadata,
        ...(
          !isRecord(incomingMetadata.matchResult) && isRecord(currentMetadata.matchResult)
            ? { matchResult: currentMetadata.matchResult }
            : {}
        ),
      }
    : (incoming.metadata ?? current.metadata ?? null);

  return {
    ...current,
    ...incoming,
    inviteUrl: incoming.inviteUrl ?? current.inviteUrl,
    status: incoming.status ?? current.status,
    resultStatus: incoming.resultStatus ?? current.resultStatus ?? null,
    resultLifecycleState: incoming.resultLifecycleState ?? current.resultLifecycleState ?? null,
    resultId: incoming.resultId ?? current.resultId ?? null,
    lastResultAt: incoming.lastResultAt ?? current.lastResultAt ?? null,
    participantPhones: uniqueIds([...(current.participantPhones ?? []), ...(incoming.participantPhones ?? [])]),
    waitlistPhones: uniqueIds([...(current.waitlistPhones ?? []), ...(incoming.waitlistPhones ?? [])]),
    allRelatedPhones: uniqueIds([...(current.allRelatedPhones ?? []), ...(incoming.allRelatedPhones ?? [])]),
    invitedPhones: uniqueIds([...(current.invitedPhones ?? []), ...(incoming.invitedPhones ?? [])]),
    createdAt: incoming.createdAt ?? current.createdAt,
    updatedAt: incoming.updatedAt ?? current.updatedAt,
    revision: incoming.revision ?? current.revision ?? null,
    organizer: mergeFlatObject(current.organizer, incoming.organizer),
    settings: mergeFlatObject(current.settings, incoming.settings),
    participants: nextParticipants,
    waitlist: nextWaitlist,
    invite: mergeFlatObject(current.invite, incoming.invite),
    metadata: mergedMetadata,
    booking: mergeFlatObject(current.booking, incoming.booking),
    payment: mergeFlatObject(current.payment, incoming.payment),
  };
}

const INACTIVE_GAME_MEMBERSHIP_STATUS_MARKERS = [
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
  "LEFT",
  "REMOV",
] as const;

function isInactiveGameMembershipStatus(value: unknown): boolean {
  const status = String(value || "").trim().toUpperCase();
  if (!status) return false;
  return INACTIVE_GAME_MEMBERSHIP_STATUS_MARKERS.some((marker) => status.includes(marker));
}

function normalizeGameIdentityId(value: unknown): string | null {
  const normalized = toTrimmedString(value);
  return normalized ? normalized.toLowerCase() : null;
}

function normalizeGameIdentityPhone(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  return normalizePhoneForChat(String(value));
}

function gamePlayerMatchesIdentity(
  player: PadelGamePlayer | null | undefined,
  clientId: string | null,
  phone: string | null,
): boolean {
  if (!player || isInactiveGameMembershipStatus(player.status)) return false;
  const playerId = normalizeGameIdentityId(player.id);
  if (clientId && playerId && clientId === playerId) return true;
  const playerPhone = normalizeGameIdentityPhone(player.phone);
  return Boolean(phone && playerPhone && phone === playerPhone);
}

function recordListContainsIdentity(
  value: unknown,
  identity: string | null,
  normalizer: (item: unknown) => string | null,
): boolean {
  if (!identity) return false;
  return extractStringList(value).some((item) => normalizer(item) === identity);
}

function splitPaymentItemMatchesIdentity(
  item: Record<string, unknown>,
  clientId: string | null,
  phone: string | null,
): boolean {
  if (isInactiveGameMembershipStatus(item.status)) return false;

  const itemIds = [
    item.clientId,
    item.playerId,
    item.userId,
    item.id,
  ]
    .map((value) => normalizeGameIdentityId(value))
    .filter((value): value is string => Boolean(value));
  if (clientId && itemIds.includes(clientId)) return true;

  const itemPhones = [
    item.clientPhoneNorm,
    item.phoneNorm,
    item.clientPhone,
    item.phone,
    item.phoneNumber,
    item.mobile,
  ]
    .map((value) => normalizeGameIdentityPhone(value))
    .filter((value): value is string => Boolean(value));
  return Boolean(phone && itemPhones.includes(phone));
}

function getGameSplitPaymentMetadata(game: PadelGameRecord): Record<string, unknown> | null {
  const metadata = isRecord(game.metadata) ? game.metadata : null;
  return metadata && isRecord(metadata.splitPayment) ? metadata.splitPayment : null;
}

function hasActiveSplitPaymentIdentity(
  game: PadelGameRecord,
  clientId: string | null,
  phone: string | null,
): boolean {
  const splitPayment = getGameSplitPaymentMetadata(game);
  const payments = Array.isArray(splitPayment?.payments)
    ? splitPayment.payments.filter((item) => isRecord(item))
    : [];
  return payments.some((item) => splitPaymentItemMatchesIdentity(item, clientId, phone));
}

export function isPadelGameRecordRelevantToIdentity(
  game: PadelGameRecord,
  phoneRaw: string | null,
  clientIdRaw: string | null,
): boolean {
  const phone = normalizeGameIdentityPhone(phoneRaw);
  const clientId = normalizeGameIdentityId(clientIdRaw);
  if (!phone && !clientId) return true;

  const organizerId = normalizeGameIdentityId(game.organizer?.id);
  if (clientId && organizerId && clientId === organizerId) return true;
  const organizerPhone = normalizeGameIdentityPhone(game.organizer?.phone);
  if (phone && organizerPhone && phone === organizerPhone) return true;
  const metadata = isRecord(game.metadata) ? game.metadata : null;
  const metadataOrganizerId = normalizeGameIdentityId(metadata?.organizerId);
  if (clientId && metadataOrganizerId && clientId === metadataOrganizerId) return true;
  const metadataOrganizerPhone = normalizeGameIdentityPhone(
    metadata?.organizerPhoneNorm ?? metadata?.organizerPhone,
  );
  if (phone && metadataOrganizerPhone && phone === metadataOrganizerPhone) return true;

  if ((game.participants ?? []).some((player) => gamePlayerMatchesIdentity(player, clientId, phone))) {
    return true;
  }
  if ((game.waitlist ?? []).some((player) => gamePlayerMatchesIdentity(player, clientId, phone))) {
    return true;
  }

  if (recordListContainsIdentity(game.participantPhones, phone, normalizeGameIdentityPhone)) return true;
  if (recordListContainsIdentity(game.waitlistPhones, phone, normalizeGameIdentityPhone)) return true;
  if (recordListContainsIdentity(game.invitedPhones, phone, normalizeGameIdentityPhone)) return true;

  const gameAny = game as unknown as Record<string, unknown>;
  if (recordListContainsIdentity(gameAny.participantIds, clientId, normalizeGameIdentityId)) return true;
  if (recordListContainsIdentity(gameAny.waitlistIds, clientId, normalizeGameIdentityId)) return true;
  if (recordListContainsIdentity(gameAny.invitedIds, clientId, normalizeGameIdentityId)) return true;

  if (hasActiveSplitPaymentIdentity(game, clientId, phone)) return true;

  return false;
}

function rememberServerIdentityFilteredGameIds(
  payload: unknown,
  records: PadelGameRecord[],
  target: Set<string>,
): void {
  if (!isRecord(payload) || payload.identityFiltered !== true) return;
  records.forEach((record) => {
    if (record.id) target.add(record.id);
  });
}

function isIdentityFilteredGameRelevant(
  game: PadelGameRecord,
  serverIdentityMatchedIds: Set<string>,
  phone: string | null,
  clientId: string | null,
): boolean {
  return serverIdentityMatchedIds.has(game.id)
    || isPadelGameRecordRelevantToIdentity(game, phone, clientId);
}

function extractPriceAmount(payload: unknown): number | null {
  if (payload == null) return null;

  if (Array.isArray(payload)) {
    for (const item of payload) {
      const nested = extractPriceAmount(item);
      if (nested !== null) return nested;
    }
    return null;
  }

  if (isRecord(payload)) {
    const direct = pickNumeric(payload, [
      "price",
      "cost",
      "amount",
      "fullPrice",
      "total",
      "value",
      "finalPrice",
      "from",
      "valueFrom",
    ]);
    if (direct !== null) return direct;

    const nestedKeys = [
      "payload",
      "data",
      "content",
      "result",
      "pricing",
      "price",
      "calculation",
      "basePrice",
    ];
    for (const key of nestedKeys) {
      const nested = extractPriceAmount(payload[key]);
      if (nested !== null) return nested;
    }

    for (const value of Object.values(payload)) {
      const nested = extractPriceAmount(value);
      if (nested !== null) return nested;
    }
    return null;
  }

  return toNumeric(payload);
}

function extractDirectPriceAmount(payload: unknown): number | null {
  if (!isRecord(payload)) return null;
  return pickNumeric(payload, [
    "from",
    "price",
    "cost",
    "amount",
    "fullPrice",
    "total",
    "value",
    "finalPrice",
    "valueFrom",
  ]);
}

function extractImpactPriceAmount(impactPayload: unknown): number | null {
  if (!isRecord(impactPayload)) return null;

  const applied =
    pickNumeric(impactPayload, [
      "appliedValueFrom",
      "appliedValue",
      "appliedAmount",
      "valueFrom",
      "from",
      "amount",
    ]) ??
    (isRecord(impactPayload.price)
      ? pickNumeric(impactPayload.price, [
        "appliedValueFrom",
        "appliedValue",
        "appliedAmount",
        "valueFrom",
        "from",
        "amount",
      ])
      : null);
  if (applied !== null) return applied;

  const rawValue =
    pickNumeric(impactPayload, ["value", "valueTo"]) ??
    (isRecord(impactPayload.price)
      ? pickNumeric(impactPayload.price, ["value", "valueTo"])
      : null);
  if (rawValue === null) return null;

  const direction = pickString(impactPayload, ["impactDirection", "direction"])?.trim().toUpperCase();
  if (direction === "DISCOUNT") {
    return -Math.abs(rawValue);
  }

  return rawValue;
}

function extractPriceAmountForSubServices(payload: unknown, subServiceIds: string[]): number | null {
  if (!isRecord(payload)) return null;
  if (subServiceIds.length === 0) return null;

  const extractCalculatedPrice = (entryPayload: unknown): number | null => {
    if (!isRecord(entryPayload)) return null;
    const direct = extractDirectPriceAmount(entryPayload);
    if (direct !== null) return direct;

    const calculation = entryPayload.calculation;
    if (!isRecord(calculation)) return null;

    for (const item of Object.values(calculation)) {
      if (!isRecord(item)) continue;
      const basePrice = isRecord(item.basePrice) ? item.basePrice : null;
      const base =
        (basePrice ? pickNumeric(basePrice, ["appliedValueFrom", "valueFrom", "from", "value", "amount"]) : null) ??
        pickNumeric(item, ["valueFrom", "from", "value", "amount"]);
      if (base === null) continue;

      const impacts = Array.isArray(item.impacts) ? item.impacts : [];
      const impactsSum = impacts.reduce((sum, impact) => {
        const directImpact = extractImpactPriceAmount(impact);
        return directImpact === null ? sum : sum + directImpact;
      }, 0);

      return base + impactsSum;
    }

    return null;
  };

  for (const subServiceId of subServiceIds) {
    const directBySubService = extractDirectPriceAmount(payload[subServiceId]);
    if (directBySubService !== null) return directBySubService;
    const calculatedBySubService = extractCalculatedPrice(payload[subServiceId]);
    if (calculatedBySubService !== null) return calculatedBySubService;
    const bySubService = extractPriceAmount(payload[subServiceId]);
    if (bySubService !== null) return bySubService;
  }

  return null;
}

function extractPromoDiscountSummary(payload: unknown): PromoDiscountSummary | null {
  const summary: PromoDiscountSummary = {
    discount: 0,
    bonusPoints: 0,
  };
  let matched = false;

  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }

    if (!isRecord(value)) return;

    const hasDirectPromoFields =
      Object.prototype.hasOwnProperty.call(value, "discount")
      || Object.prototype.hasOwnProperty.call(value, "discountAmount")
      || Object.prototype.hasOwnProperty.call(value, "bonusPoints")
      || Object.prototype.hasOwnProperty.call(value, "bonus");

    if (hasDirectPromoFields) {
      summary.discount += pickNumeric(value, ["discount", "discountAmount", "discountPrice"]) ?? 0;
      summary.bonusPoints += pickNumeric(value, ["bonusPoints", "bonus"]) ?? 0;
      matched = true;
      return;
    }

    const nestedKeys = ["payload", "data", "content", "result", "items", "discounts"];
    nestedKeys.forEach((key) => {
      if (key in value) {
        visit(value[key]);
      }
    });
  };

  visit(payload);
  return matched ? summary : null;
}

function extractPromoValidationState(payload: unknown): boolean | null {
  if (typeof payload === "boolean") return payload;

  if (typeof payload === "string") {
    const normalized = payload.trim().toLowerCase();
    if (!normalized) return null;
    if (
      normalized.includes("invalid")
      || normalized.includes("not valid")
      || normalized.includes("невер")
      || normalized.includes("недейств")
      || normalized.includes("ошиб")
    ) {
      return false;
    }
    if (
      normalized.includes("valid")
      || normalized.includes("success")
      || normalized.includes("ok")
      || normalized.includes("успеш")
      || normalized.includes("примен")
    ) {
      return true;
    }
    return null;
  }

  if (!isRecord(payload)) return null;

  for (const key of ["valid", "isValid", "available", "active", "applied"]) {
    const picked = toBoolean(payload[key]);
    if (picked !== null) return picked;
  }

  const statusText = pickString(payload, ["status", "code", "message", "reason", "description"]);
  const statusState = extractPromoValidationState(statusText);
  if (statusState !== null) return statusState;

  for (const key of ["payload", "data", "content", "result"]) {
    if (!(key in payload)) continue;
    const nested = extractPromoValidationState(payload[key]);
    if (nested !== null) return nested;
  }

  return null;
}

function extractPromoMessage(payload: unknown): string | null {
  if (typeof payload === "string") {
    const normalized = payload.trim();
    return normalized ? normalized : null;
  }

  if (!isRecord(payload)) return null;

  const direct = pickString(payload, ["message", "reason", "description", "error", "status"]);
  if (direct) return direct;

  for (const key of ["payload", "data", "content", "result"]) {
    if (!(key in payload)) continue;
    const nested = extractPromoMessage(payload[key]);
    if (nested) return nested;
  }

  return null;
}

function isLikelyPaymentUrl(value: string): boolean {
  if (!/^https?:\/\//i.test(value)) return false;
  try {
    const parsed = new URL(value);
    const searchable = `${parsed.hostname}${parsed.pathname}`.toLowerCase();
    if (/(pay|tbank|tinkoff|payment|checkout|bank|acquir)/.test(searchable)) return true;
    return ["payment", "transaction", "order", "invoice"].some((key) => parsed.searchParams.has(key));
  } catch {
    return false;
  }
}

function extractPaymentUrl(payload: unknown): string | null {
  const visit = (value: unknown): string | null => {
    if (value == null) return null;

    if (typeof value === "string") {
      const normalized = value.trim();
      if (!/^https?:\/\//i.test(normalized)) return null;
      if (isLikelyPaymentUrl(normalized)) return normalized;
      return null;
    }

    if (Array.isArray(value)) {
      for (const item of value) {
        const nested = visit(item);
        if (nested) return nested;
      }
      return null;
    }

    if (!isRecord(value)) return null;

    const directPaymentKeys = [
      "paymentUrl",
      "redirectUrl",
      "paymentLink",
      "checkoutUrl",
      "cardPaymentUrl",
      "paymentPageUrl",
    ];
    for (const key of directPaymentKeys) {
      const direct = pickString(value, [key]);
      if (!direct) continue;
      const normalized = visit(direct);
      if (normalized) return normalized;
    }

    const genericDirect = pickString(value, ["url", "link"]);
    if (genericDirect) {
      const normalized = visit(genericDirect);
      if (normalized) return normalized;
    }

    const nestedKeys = [
      "data",
      "payload",
      "result",
      "transaction",
      "transactionStatus",
      "cardPaymentStatus",
      "payment",
      "paymentInfo",
      "cardPaymentInfo",
    ];
    for (const key of nestedKeys) {
      const nested = visit(value[key]);
      if (nested) return nested;
    }

    return null;
  };

  return visit(payload);
}

function extractBookingIdsFromPaymentPayload(payload: unknown): string[] {
  const bucket = new Set<string>();
  const pushMany = (value: unknown) => {
    extractIdList(value).forEach((item) => {
      const normalized = item.trim();
      if (normalized) bucket.add(normalized);
    });
  };
  const tryPaymentUrl = (value: unknown) => {
    if (typeof value !== "string") return;
    const normalized = value.trim();
    if (!normalized) return;
    try {
      const parsed = new URL(normalized);
      parsed.searchParams.getAll("bookingIds").forEach((item) => pushMany(item));
      parsed.searchParams.getAll("bookingId").forEach((item) => pushMany(item));
    } catch {
      // ignore invalid URLs
    }
  };

  const visit = (value: unknown) => {
    if (value == null) return;
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (!isRecord(value)) return;

    pushMany(value.bookingIds);
    pushMany(value.bookingId);
    pushMany(value.booking_ids);
    pushMany(value.booking_id);

    const bookingLike =
      Object.prototype.hasOwnProperty.call(value, "isCancelled")
      || Object.prototype.hasOwnProperty.call(value, "paymentType")
      || Object.prototype.hasOwnProperty.call(value, "visitConfirmed")
      || Object.prototype.hasOwnProperty.call(value, "cancellationDeadline")
      || Object.prototype.hasOwnProperty.call(value, "clientOneTimeId")
      || Object.prototype.hasOwnProperty.call(value, "transactionStatus")
      || Object.prototype.hasOwnProperty.call(value, "exercise");
    if (bookingLike) {
      pushMany(value.id);
    }

    tryPaymentUrl(value.paymentUrl);
    tryPaymentUrl(value.paymentLink);
    tryPaymentUrl(value.redirectUrl);
    tryPaymentUrl(value.url);

    [
      "booking",
      "bookings",
      "bookingInfo",
      "bookingPayload",
      "createdBooking",
      "createdBookings",
      "payload",
      "data",
      "content",
      "result",
      "items",
      "transaction",
      "transactions",
      "transactionStatus",
    ].forEach((key) => {
      if (key in value) {
        visit(value[key]);
      }
    });
  };

  visit(payload);
  return Array.from(bucket);
}

function extractExerciseIdFromPaymentPayload(payload: unknown): string | null {
  const normalizeId = (value: unknown): string | null => {
    if (typeof value === "string") {
      const normalized = value.trim();
      return normalized || null;
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      return String(value);
    }
    return null;
  };
  const extractFromUrl = (value: unknown): string | null => {
    if (typeof value !== "string") return null;
    const normalized = value.trim();
    if (!normalized) return null;
    try {
      const parsed = new URL(normalized);
      for (const key of ["vivaExerciseId", "exerciseId", "viva_exercise_id", "exercise_id"]) {
        const exerciseId = normalizeId(parsed.searchParams.get(key));
        if (exerciseId) return exerciseId;
      }
    } catch {
      // ignore invalid URLs
    }
    return null;
  };

  const visit = (value: unknown): string | null => {
    if (value == null) return null;
    if (typeof value === "string") return extractFromUrl(value);
    if (Array.isArray(value)) {
      for (const item of value) {
        const nested = visit(item);
        if (nested) return nested;
      }
      return null;
    }
    if (!isRecord(value)) return null;

    for (const key of ["vivaExerciseId", "exerciseId", "viva_exercise_id", "exercise_id"]) {
      const direct = normalizeId(value[key]);
      if (direct) return direct;
    }

    for (const key of ["exercise", "createdExercise", "exerciseInfo"]) {
      const exercise = value[key];
      const directExerciseId = normalizeId(exercise);
      if (directExerciseId) return directExerciseId;
      if (isRecord(exercise)) {
        for (const idKey of ["id", "uuid", "vivaExerciseId", "exerciseId"]) {
          const nestedExerciseId = normalizeId(exercise[idKey]);
          if (nestedExerciseId) return nestedExerciseId;
        }
      }
    }

    for (const key of ["paymentUrl", "redirectUrl", "paymentLink", "checkoutUrl", "url"]) {
      const exerciseIdFromUrl = extractFromUrl(value[key]);
      if (exerciseIdFromUrl) return exerciseIdFromUrl;
    }

    for (const key of [
      "booking",
      "bookings",
      "bookingInfo",
      "bookingPayload",
      "createdBooking",
      "createdBookings",
      "payload",
      "data",
      "content",
      "result",
      "items",
      "transaction",
      "transactions",
      "transactionStatus",
    ]) {
      if (!(key in value)) continue;
      const nested = visit(value[key]);
      if (nested) return nested;
    }

    return null;
  };

  return visit(payload);
}

function extractOneTimeFilterItems(payload: unknown): unknown[] {
  const flatten = (items: unknown[]): unknown[] =>
    items.flatMap((item) => (Array.isArray(item) ? flatten(item) : [item]));

  if (Array.isArray(payload)) return flatten(payload);
  if (!isRecord(payload)) return [];

  const listKeys = ["content", "data", "items", "result", "oneTimes"];
  for (const key of listKeys) {
    const candidate = payload[key];
    if (Array.isArray(candidate)) return flatten(candidate);
  }

  return [];
}

interface OneTimeCandidate {
  id: string;
  roomId: string | null;
  subServiceId: string | null;
  startDateTime: string | null;
  endDateTime: string | null;
}

function extractOneTimeCandidates(payload: unknown): OneTimeCandidate[] {
  const items = extractOneTimeFilterItems(payload);
  const parsed = items
    .map((item) => {
      if (!isRecord(item)) return null;

      const id =
        pickString(item, ["oneTimeId", "clientOneTimeId", "id", "uuid"]) ?? null;
      if (!id) return null;

      const roomPayload = isRecord(item.room) ? item.room : null;
      const subServicePayload = isRecord(item.subService) ? item.subService : null;

      const roomId =
        pickString(item, ["roomId", "masterServiceRoomId"]) ??
        (roomPayload ? pickString(roomPayload, ["id", "roomId"]) : null);
      const subServiceId =
        pickString(item, ["subServiceId", "productId", "serviceId"]) ??
        (subServicePayload ? pickString(subServicePayload, ["id", "subServiceId"]) : null);
      const startDateTime = pickString(item, [
        "exerciseStartDateTime",
        "startDateTime",
        "timeFrom",
        "fromDateTime",
        "dateTimeFrom",
      ]);
      const endDateTime = pickString(item, [
        "exerciseEndDateTime",
        "endDateTime",
        "timeTo",
        "toDateTime",
        "dateTimeTo",
      ]);

      return {
        id,
        roomId,
        subServiceId,
        startDateTime,
        endDateTime,
      } satisfies OneTimeCandidate;
    })
    .filter((item): item is OneTimeCandidate => item !== null);

  const deduped = new Map<string, OneTimeCandidate>();
  parsed.forEach((candidate) => {
    if (!deduped.has(candidate.id)) deduped.set(candidate.id, candidate);
  });

  return Array.from(deduped.values());
}

function selectOneTimeIdsForPay(
  candidates: OneTimeCandidate[],
  criteria: {
    roomId: string;
    subServiceIds: string[];
    fromDateTimeWithOffset: string;
    toDateTimeWithOffset: string;
    fromDateTimeLocal: string;
    toDateTimeLocal: string;
  },
): string[] {
  if (candidates.length === 0) return [];

  const subServiceSet = new Set(criteria.subServiceIds);

  const scored = candidates
    .map((candidate) => {
      let score = 0;
      if (candidate.roomId && candidate.roomId === criteria.roomId) score += 4;
      if (candidate.subServiceId && subServiceSet.has(candidate.subServiceId)) score += 3;
      if (
        candidate.startDateTime &&
        (candidate.startDateTime.includes(criteria.fromDateTimeWithOffset) ||
          candidate.startDateTime.includes(criteria.fromDateTimeLocal))
      ) {
        score += 3;
      }
      if (
        candidate.endDateTime &&
        (candidate.endDateTime.includes(criteria.toDateTimeWithOffset) ||
          candidate.endDateTime.includes(criteria.toDateTimeLocal))
      ) {
        score += 2;
      }
      return { candidate, score };
    })
    .sort((a, b) => b.score - a.score);

  return uniqueIds(scored.map((entry) => entry.candidate.id));
}

const STATION_ID_KEYS = ["id", "stationId", "studioId", "_id", "uuid"] as const;
const UUID_LIKE_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuidLike(value: string | null): value is string {
  if (!value) return false;
  return UUID_LIKE_REGEX.test(value.trim());
}

function extractStationMasterServiceMap(payload: unknown): Map<string, string> {
  const mapping = new Map<string, string>();

  const assign = (stationId: string | null, masterServiceId: string | null) => {
    if (!isUuidLike(stationId) || !isUuidLike(masterServiceId)) return;
    if (!mapping.has(stationId)) {
      mapping.set(stationId, masterServiceId);
    }
  };

  const masterServiceKeys = [
    "masterServiceId",
    "master_service_id",
    "masterService",
    "master_service",
    "serviceId",
    "productId",
    "id",
  ];

  const fromValue = (value: unknown): string | null => {
    if (typeof value === "string" || typeof value === "number") {
      const normalized = toTrimmedString(value);
      return isUuidLike(normalized) ? normalized : null;
    }
    if (!isRecord(value)) return null;
    const nested = pickString(value, masterServiceKeys);
    return isUuidLike(nested) ? nested : null;
  };

  const processRecordPair = (
    record: Record<string, unknown>,
    fallbackStationId: string | null = null,
  ) => {
    const stationId =
      pickString(record, [...STATION_ID_KEYS, "station", "studio", "locationId"]) ??
      fallbackStationId;
    const directMasterServiceId = pickString(record, [
      "masterServiceId",
      "master_service_id",
      "masterService",
      "master_service",
      "serviceId",
      "productId",
    ]);
    assign(stationId, directMasterServiceId);

    const nestedService = isRecord(record.masterService)
      ? pickString(record.masterService, ["id", "masterServiceId", "serviceId", "productId"])
      : null;
    assign(stationId, nestedService);
  };

  const processArray = (items: unknown[]) => {
    items.forEach((item) => {
      if (!isRecord(item)) return;
      processRecordPair(item);
    });
  };

  const processMapObject = (record: Record<string, unknown>) => {
    Object.entries(record).forEach(([stationId, rawServiceValue]) => {
      if (!isUuidLike(stationId)) return;
      assign(stationId, fromValue(rawServiceValue));
    });
  };

  if (Array.isArray(payload)) {
    processArray(payload);
    return mapping;
  }
  if (!isRecord(payload)) return mapping;

  processRecordPair(payload);

  const mapKeys = [
    "masterServiceByStation",
    "masterServiceByStudio",
    "masterServiceIdsByStation",
    "masterServiceIdsByStudio",
    "masterServiceMap",
    "stationMasterServiceMap",
    "stationMasterServices",
    "servicesByStation",
    "servicesByStudio",
    "masterServicesByStation",
    "masterServicesByStudio",
  ];
  mapKeys.forEach((key) => {
    const candidate = payload[key];
    if (!candidate || Array.isArray(candidate) || !isRecord(candidate)) return;
    processMapObject(candidate);
  });

  const listKeys = [
    "stations",
    "items",
    "data",
    "content",
    "result",
    "stationMasterServices",
    "masterServicesByStation",
  ];
  listKeys.forEach((key) => {
    const candidate = payload[key];
    if (!Array.isArray(candidate)) return;
    processArray(candidate);
  });

  const objectValues = Object.values(payload).filter((entry): entry is Record<string, unknown> => isRecord(entry));
  objectValues.forEach((record) => {
    processRecordPair(record);
    processMapObject(record);
  });

  processMapObject(payload);

  return mapping;
}

function extractStationSubServiceMap(payload: unknown): Map<string, string[]> {
  const mapping = new Map<string, string[]>();

  const assign = (stationId: string | null, subServiceIds: string[]) => {
    if (!isUuidLike(stationId) || subServiceIds.length === 0) return;
    const current = mapping.get(stationId) ?? [];
    mapping.set(stationId, uniqueIds([...current, ...subServiceIds]));
  };

  const readSubServiceIds = (entry: unknown): string[] => {
    if (entry == null) return [];
    if (typeof entry === "string" || typeof entry === "number") {
      const single = toTrimmedString(entry);
      return isUuidLike(single) ? [single] : [];
    }
    if (!isRecord(entry)) return [];

    const directIds = uniqueIds([
      ...extractIdList(entry.subServiceIds),
      ...extractIdList(entry.sub_service_ids),
      ...extractIdList(entry.subServices),
      ...extractIdList(entry.sub_services),
      ...extractIdList(entry.preferredSubServiceIds),
      ...extractIdList(entry.preferred_sub_service_ids),
      ...extractIdList(entry.subServiceId),
      ...extractIdList(entry.sub_service_id),
      ...extractIdList(entry.preferredSubServiceId),
      ...extractIdList(entry.preferred_sub_service_id),
    ]).filter((value) => isUuidLike(value));

    if (directIds.length > 0) return directIds;

    const nestedItems = [
      entry.subService,
      entry.sub_service,
      entry.preferredSubService,
      entry.preferred_sub_service,
    ];
    const nestedIds = uniqueIds(
      nestedItems.flatMap((nested) =>
        isRecord(nested)
          ? extractIdList(
              pickString(nested, ["id", "subServiceId", "sub_service_id", "uuid"]),
            )
          : [],
      ),
    ).filter((value) => isUuidLike(value));

    return nestedIds;
  };

  const processRecordPair = (
    record: Record<string, unknown>,
    fallbackStationId: string | null = null,
  ) => {
    const stationId =
      pickString(record, [...STATION_ID_KEYS, "station", "studio", "locationId"]) ??
      fallbackStationId;
    assign(stationId, readSubServiceIds(record));
  };

  const processArray = (items: unknown[]) => {
    items.forEach((item) => {
      if (!isRecord(item)) return;
      processRecordPair(item);
    });
  };

  const processMapObject = (record: Record<string, unknown>) => {
    Object.entries(record).forEach(([stationId, raw]) => {
      if (!isUuidLike(stationId)) return;
      assign(stationId, readSubServiceIds(raw));
    });
  };

  if (Array.isArray(payload)) {
    processArray(payload);
    return mapping;
  }
  if (!isRecord(payload)) return mapping;

  processRecordPair(payload);

  const mapKeys = [
    "subServiceByStation",
    "subServiceByStudio",
    "subServiceIdsByStation",
    "subServiceIdsByStudio",
    "preferredSubServiceByStation",
    "preferredSubServiceByStudio",
    "stationSubServiceMap",
    "stationSubServices",
  ];
  mapKeys.forEach((key) => {
    const candidate = payload[key];
    if (!candidate || Array.isArray(candidate) || !isRecord(candidate)) return;
    processMapObject(candidate);
  });

  const listKeys = [
    "stations",
    "items",
    "data",
    "content",
    "result",
    "stationSubServices",
  ];
  listKeys.forEach((key) => {
    const candidate = payload[key];
    if (!Array.isArray(candidate)) return;
    processArray(candidate);
  });

  const objectValues = Object.values(payload).filter((entry): entry is Record<string, unknown> => isRecord(entry));
  objectValues.forEach((record) => {
    processRecordPair(record);
    processMapObject(record);
  });

  processMapObject(payload);

  return mapping;
}

function countPanoramicRooms(rooms: unknown): number | null {
  if (!Array.isArray(rooms)) return null;
  const count = rooms.reduce((acc, room) => {
    if (!isRecord(room)) return acc;
    const roomName = pickString(room, ["name"]);
    if (!roomName) return acc;
    return /панорам|panoramic/i.test(roomName) ? acc + 1 : acc;
  }, 0);
  return count > 0 ? count : null;
}

function extractVivaStudioItems(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (!isRecord(payload)) return [];

  const listKeys = ["content", "data", "items", "result", "studios"];
  for (const key of listKeys) {
    const candidate = payload[key];
    if (Array.isArray(candidate)) return candidate;
  }

  return [];
}

function extractMasterServiceTimeslotItems(payload: unknown): unknown[] {
  const flattenSlots = (items: unknown[]): unknown[] =>
    items.flatMap((item) => (Array.isArray(item) ? flattenSlots(item) : [item]));

  if (Array.isArray(payload)) return flattenSlots(payload);
  if (!isRecord(payload)) return [];

  const listKeys = ["timeslots", "content", "data", "items", "result", "slots"];
  for (const key of listKeys) {
    const candidate = payload[key];
    if (Array.isArray(candidate)) return flattenSlots(candidate);
  }

  const byTrainer = payload.byTrainer;
  if (isRecord(byTrainer)) {
    const trainerSlots = Object.values(byTrainer).flatMap((entry) => {
      if (!isRecord(entry)) return [];
      const slots = entry.slots;
      return Array.isArray(slots) ? flattenSlots(slots) : [];
    });
    if (trainerSlots.length > 0) return trainerSlots;
  }

  return [];
}

function normalizeMasterServiceTimeslot(item: unknown, index: number): GameTimeSlot | null {
  if (!isRecord(item)) return null;

  const roomPayload = isRecord(item.room)
    ? item.room
    : isRecord(item.resource)
      ? item.resource
      : isRecord(item.masterServiceRoom)
        ? item.masterServiceRoom
        : null;

  const roomId =
    pickString(item, ["roomId", "resourceId", "courtId"]) ??
    (roomPayload ? pickString(roomPayload, ["id", "roomId", "resourceId", "courtId"]) : null) ??
    `room-${index + 1}`;
  const roomName =
    pickString(item, ["roomName", "resourceName", "courtName"]) ??
    (roomPayload ? pickString(roomPayload, ["name", "title"]) : null) ??
    "Корт";
  const date =
    normalizeDateLabel(item.date) ??
    normalizeDateLabel(item.timeFrom) ??
    normalizeDateLabel(item.dateTimeFrom) ??
    normalizeDateLabel(item.dateStart) ??
    normalizeDateLabel(item.from) ??
    normalizeDateLabel(item.timeFromLocal) ??
    normalizeDateLabel(item.time);

  const time =
    normalizeTimeLabel(item.timeFrom) ??
    normalizeTimeLabel(item.dateTimeFrom) ??
    normalizeTimeLabel(item.dateStart) ??
    normalizeTimeLabel(item.startTime) ??
    normalizeTimeLabel(item.from) ??
    normalizeTimeLabel(item.timeFromLocal) ??
    normalizeTimeLabel(item.time);
  if (!time) return null;

  const timeTo =
    normalizeTimeLabel(item.timeTo) ??
    normalizeTimeLabel(item.endTime) ??
    normalizeTimeLabel(item.to) ??
    normalizeTimeLabel(item.timeToLocal) ??
    normalizeTimeLabel(item.dateTimeTo) ??
    normalizeTimeLabel(item.dateEnd);

  const pricePayload = isRecord(item.price) ? item.price : null;
  const price =
    pickNumber(item, ["price", "cost", "amount", "fullPrice", "total"]) ??
    (pricePayload
      ? pickNumber(pricePayload, ["from", "valueFrom", "value", "amount", "price"])
      : null) ??
    extractPriceAmount(pricePayload);

  const durationPayload = isRecord(item.duration) ? item.duration : null;
  const durationMinutes =
    pickDurationMinutes(item, [
      "durationMinutes",
      "duration",
      "minutes",
      "length",
      "slotDuration",
      "availableDuration",
    ]) ??
    (durationPayload ? pickDurationMinutes(durationPayload, ["minutes", "value"]) : null);

  const directSubServiceIds = uniqueIds([
    ...extractIdList(item.subServiceId),
    ...extractIdList(item.subServiceIds),
  ]);
  const fallbackSubServiceIds = uniqueIds([
    ...extractIdList(item.subServices),
    ...extractIdList(item.subService),
    ...extractIdList(item.services),
    ...extractIdList(item.service),
  ]);
  const subServiceIds = directSubServiceIds.length > 0 ? directSubServiceIds : fallbackSubServiceIds;

  const id =
    pickString(item, ["id", "slotId", "timeSlotId", "uuid"]) ??
    `${roomId}-${time}-${index + 1}`;

  return {
    id,
    roomId,
    roomName,
    date,
    time,
    price,
    subServiceIds,
    durationMinutes,
    timeTo,
  };
}

interface MasterServiceOption {
  id: string;
  name: string;
  studioIds: string[];
  roomsCount: number;
}

const masterServiceByStudioCache = new Map<string, string>();
const masterServiceBootstrapCache = new Set<string>();
const masterServiceStudioSubServicesCache = new Map<string, string[]>();
const masterServiceStudioPreferredSubServiceCache = new Map<string, string>();
const masterServiceStudioPreferredRoomIdsCache = new Map<string, string[]>();
const masterServiceStudioGameModesCache = new Map<string, StudioGameModes>();
const masterServiceTimeZoneCache = new Map<string, string>();

function extractMasterServiceItems(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (!isRecord(payload)) return [];

  const listKeys = ["content", "data", "items", "result", "masterServices", "products"];
  for (const key of listKeys) {
    const candidate = payload[key];
    if (Array.isArray(candidate)) return candidate;
  }

  return [];
}

function extractSubServiceItems(payload: unknown): unknown[] {
  const flattenGroups = (items: unknown[]) => {
    const nested = items.flatMap((item) =>
      isRecord(item) && Array.isArray(item.subServices) ? item.subServices : [],
    );
    return nested.length > 0 ? nested : items;
  };

  if (Array.isArray(payload)) return flattenGroups(payload);
  if (!isRecord(payload)) return [];

  const listKeys = ["subServices", "content", "data", "items", "result", "services"];
  for (const key of listKeys) {
    const candidate = payload[key];
    if (Array.isArray(candidate)) return flattenGroups(candidate);
  }

  return [];
}

function extractSubServiceRoomIdsForStudio(item: Record<string, unknown>, studioId?: string | null): string[] {
  const roomIds: string[] = [];
  const availableStudioRooms = Array.isArray(item.availableStudioRooms)
    ? item.availableStudioRooms
    : [];

  availableStudioRooms.forEach((entry) => {
    if (!isRecord(entry)) return;
    const studioPayload = isRecord(entry.studio) ? entry.studio : null;
    const entryStudioId =
      (studioPayload ? pickString(studioPayload, [...STATION_ID_KEYS]) : null) ??
      pickString(entry, ["studioId", "stationId"]);
    if (studioId && entryStudioId && entryStudioId !== studioId) return;

    const roomsPayload = Array.isArray(entry.rooms)
      ? entry.rooms
      : Array.isArray(entry.availableRooms)
        ? entry.availableRooms
        : [];
    roomsPayload.forEach((room) => {
      if (!isRecord(room)) return;
      const roomId = pickString(room, ["id", "roomId", "resourceId"]);
      if (roomId) roomIds.push(roomId);
    });
  });

  if (roomIds.length === 0 && Array.isArray(item.rooms)) {
    item.rooms.forEach((room) => {
      if (!isRecord(room)) return;
      const roomId = pickString(room, ["id", "roomId", "resourceId"]);
      if (roomId) roomIds.push(roomId);
    });
  }

  return uniqueIds(roomIds);
}

type PreferredSubServiceSelection = {
  allIds: string[];
  preferredId: string | null;
  preferredRoomIds: string[];
};

type StudioModeSubServiceCandidate = {
  id: string;
  name: string;
  roomIds: string[];
  durationMinutes: number | null;
  isSingles: boolean;
  isDoubles: boolean;
};

function isSinglesSubServiceName(name: string): boolean {
  return /сингл|single|1\s*на\s*1|1x1/i.test(name);
}

function isDoublesSubServiceName(name: string): boolean {
  return /панорам|panoramic|2\s*на\s*2|2x2|doubles/i.test(name);
}

function scoreStudioModeSubService(
  candidate: StudioModeSubServiceCandidate,
  format: GamePlayFormat,
): number {
  let score = 0;
  if (candidate.durationMinutes === 60) score += 70;
  if (candidate.durationMinutes === 30) score -= 40;
  if (candidate.roomIds.length > 0) score += 30;

  if (format === "doubles") {
    if (candidate.id === PREFERRED_PANORAMIC_SUB_SERVICE_ID) score += 10_000;
    if (/панорам|panoramic/i.test(candidate.name)) score += 300;
    if (/2\s*на\s*2|2x2|doubles/i.test(candidate.name)) score += 220;
    if (candidate.isDoubles) score += 180;
    if (candidate.isSingles) score -= 320;
    return score;
  }

  if (/сингл|single/i.test(candidate.name)) score += 420;
  if (/1\s*на\s*1|1x1/i.test(candidate.name)) score += 260;
  if (candidate.isSingles) score += 220;
  if (candidate.isDoubles) score -= 260;
  return score;
}

function buildStudioGameModeConfig(
  format: GamePlayFormat,
  candidates: StudioModeSubServiceCandidate[],
): StudioGameModeConfig | null {
  if (candidates.length === 0) return null;

  const ranked = candidates
    .slice()
    .sort((a, b) => scoreStudioModeSubService(b, format) - scoreStudioModeSubService(a, format));
  const preferred = ranked[0];
  if (!preferred) return null;

  return {
    key: format,
    subServiceIds: uniqueIds(candidates.map((item) => item.id)),
    preferredSubServiceId: preferred.id,
    preferredRoomIds: uniqueIds(candidates.flatMap((item) => item.roomIds)),
  };
}

function extractStudioGameModes(payload: unknown, studioId?: string | null): StudioGameModes {
  const candidates = extractSubServiceItems(payload)
    .filter((item): item is Record<string, unknown> => isRecord(item))
    .map((item) => {
      const id = pickString(item, ["id", "subServiceId", "serviceId", "uuid"]);
      if (!id) return null;

      if (studioId === "35a83a42-cf68-4c1c-ba1a-7fb5f1c744e9"
        && id !== "24e07dde-f232-4a5a-a030-24813b1b81f7" && id !== "2618226d-2478-4b4a-9018-631416c7c66e") return null;
      const name = pickString(item, ["name", "title", "description"]) || "";
      const exerciseDirection = isRecord(item.exerciseDirection) ? item.exerciseDirection : null;
      const durationRaw =
        (exerciseDirection ? pickString(exerciseDirection, ["duration"]) : null) ??
        pickString(item, ["duration"]);

      return {
        id,
        name,
        roomIds: extractSubServiceRoomIdsForStudio(item, studioId),
        durationMinutes: durationRaw ? toDurationMinutes(durationRaw) : null,
        isSingles: isSinglesSubServiceName(name),
        isDoubles: isDoublesSubServiceName(name),
      } satisfies StudioModeSubServiceCandidate;
    })
    .filter((item): item is StudioModeSubServiceCandidate => item !== null);

  if (candidates.length === 0) {
    return { doubles: null, singles: null };
  }

  const singlesCandidates = candidates.filter((item) => item.isSingles);
  const doublesCandidates = candidates.filter((item) => !item.isSingles);
  const fallbackDoublesCandidates = doublesCandidates.length > 0
    ? doublesCandidates
    : (singlesCandidates.length === 0 ? candidates : []);

  return {
    doubles: buildStudioGameModeConfig("doubles", fallbackDoublesCandidates),
    singles: buildStudioGameModeConfig("singles", singlesCandidates),
  };
}

function pickPreferredSubService(payload: unknown, studioId?: string | null): PreferredSubServiceSelection {
  const items = extractSubServiceItems(payload)
    .filter((item): item is Record<string, unknown> => isRecord(item));

  const allIds = uniqueIds(
    items.flatMap((item) => extractIdList(item.id ?? item.subServiceId ?? item.serviceId ?? item.uuid)),
  );
  if (items.length === 0) {
    return { allIds, preferredId: null, preferredRoomIds: [] };
  }

  const ranked = items
    .map((item) => {
      const id = pickString(item, ["id", "subServiceId", "serviceId", "uuid"]);
      if (!id) return null;
      const name = pickString(item, ["name", "title", "description"]) || "";
      const exerciseDirection = isRecord(item.exerciseDirection) ? item.exerciseDirection : null;
      const durationRaw =
        (exerciseDirection ? pickString(exerciseDirection, ["duration"]) : null) ??
        pickString(item, ["duration"]);
      const durationMinutes = durationRaw ? toDurationMinutes(durationRaw) : null;
      const roomIds = extractSubServiceRoomIdsForStudio(item, studioId);

      let score = 0;
      if (id === PREFERRED_PANORAMIC_SUB_SERVICE_ID) score += 10_000;
      if (/панорам|panoramic/i.test(name)) score += 300;
      if (/2\s*на\s*2|2x2|doubles/i.test(name)) score += 220;
      if (/сингл|single|1\s*на\s*1/i.test(name)) score -= 220;
      if (/30\s*м|30m|30\s*мин/i.test(name)) score -= 80;
      if (durationMinutes === 60) score += 70;
      if (durationMinutes === 30) score -= 40;
      if (roomIds.length > 0) score += 30;

      return { id, roomIds, score };
    })
    .filter((item): item is { id: string; roomIds: string[]; score: number } => item !== null)
    .sort((a, b) => b.score - a.score);

  const preferred = ranked[0];
  if (!preferred) {
    return { allIds, preferredId: null, preferredRoomIds: [] };
  }

  return {
    allIds,
    preferredId: preferred.id,
    preferredRoomIds: preferred.roomIds,
  };
}

function normalizeTimeZoneForApi(value: unknown): string | null {
  const raw = toTrimmedString(value);
  if (!raw) return null;
  if (raw.includes("/")) return raw;
  if (/^UTC\+?03(?::?00)?$/i.test(raw) || /^GMT\+?03(?::?00)?$/i.test(raw)) {
    return "Europe/Moscow";
  }
  return null;
}

function extractMasterServiceTimeZone(payload: unknown, studioId?: string | null): string | null {
  const studios = extractVivaStudioItems(payload);
  if (studios.length === 0) return null;

  const pickZone = (item: unknown) => {
    if (!isRecord(item)) return null;
    const candidate = [
      item.timeZone,
      item.timezone,
      item.timeZoneName,
      item.zoneId,
      item.ianaTimeZone,
      item.timeZoneIana,
      item.tz,
    ];
    for (const zoneValue of candidate) {
      const normalized = normalizeTimeZoneForApi(zoneValue);
      if (normalized) return normalized;
    }
    return null;
  };

  if (studioId) {
    const matched = studios.find((item) => {
      if (!isRecord(item)) return false;
      const id = pickString(item, [...STATION_ID_KEYS]);
      return id === studioId;
    });
    const fromMatched = pickZone(matched);
    if (fromMatched) return fromMatched;
  }

  for (const item of studios) {
    const normalized = pickZone(item);
    if (normalized) return normalized;
  }

  return null;
}

function collectMasterServiceStudioIds(source: Record<string, unknown>): string[] {
  const ids = new Set<string>();

  const direct = pickString(source, ["studioId", "stationId", "locationId", "studioUuid"]);
  if (direct) ids.add(direct);

  ["studio", "station", "location"].forEach((key) => {
    const nested = source[key];
    if (!isRecord(nested)) return;
    const nestedId = pickString(nested, ["id", "studioId", "stationId", "locationId"]);
    if (nestedId) ids.add(nestedId);
  });

  ["studios", "stations", "availableStudios", "availableStations", "locations"].forEach((key) => {
    const nested = source[key];
    if (!Array.isArray(nested)) return;
    nested.forEach((item) => {
      if (!isRecord(item)) return;
      const nestedId = pickString(item, ["id", "studioId", "stationId", "locationId"]);
      if (nestedId) ids.add(nestedId);
    });
  });

  return Array.from(ids);
}

function normalizeMasterServiceOption(item: unknown, index: number): MasterServiceOption | null {
  if (!isRecord(item)) return null;

  const id = pickString(item, ["id", "masterServiceId", "productId", "uuid"]);
  if (!id) return null;

  const roomsPayload = Array.isArray(item.rooms)
    ? item.rooms
    : Array.isArray(item.availableRooms)
      ? item.availableRooms
      : Array.isArray(item.resources)
        ? item.resources
        : [];

  return {
    id,
    name: pickString(item, ["name", "title", "productName", "serviceName"]) || `Сервис ${index + 1}`,
    studioIds: collectMasterServiceStudioIds(item),
    roomsCount: roomsPayload.length,
  };
}

function scoreMasterService(service: MasterServiceOption, studioId: string): number {
  const hasStudio = service.studioIds.includes(studioId) ? 1000 : 0;
  const nameBoost = /игра|аренда|падел|padel|panoramic|панорамик/i.test(service.name) ? 100 : 0;
  return hasStudio + nameBoost + service.roomsCount;
}

async function resolveMasterServiceIdByStudio(studioId: string, signal?: AbortSignal): Promise<string | null> {
  signal?.throwIfAborted();
  if (!studioId) return null;
  const cached = masterServiceByStudioCache.get(studioId);
  if (cached) return cached;

  const base = `${API_BASE}/end-user/api/v1/${TENANT_KEY}/products/master-services`;
  const encodedStudioId = encodeURIComponent(studioId);
  const candidateUrls = [
    `${base}?studioId=${encodedStudioId}&size=1000`,
    `${base}?stationId=${encodedStudioId}&size=1000`,
    `${base}?studio=${encodedStudioId}&size=1000`,
    `${base}?locationId=${encodedStudioId}&size=1000`,
    `${base}?size=1000`,
  ];

  const checked = new Set<string>();
  for (const url of candidateUrls) {
    if (checked.has(url)) continue;
    checked.add(url);

    const result = await request<unknown>(url, {
      method: "GET",
      auth: true,
      retries: 1,
      signal,
    });
    signal?.throwIfAborted();
    if (result.error) continue;

    const services = extractMasterServiceItems(result.data)
      .map((item, index) => normalizeMasterServiceOption(item, index))
      .filter((item): item is MasterServiceOption => item !== null);
    if (services.length === 0) continue;

    const withStudio = services.filter((service) => service.studioIds.includes(studioId));
    const pool = withStudio.length > 0
      ? withStudio
      : services.filter((service) => service.studioIds.length === 0);
    const ranked = (pool.length > 0 ? pool : services)
      .slice()
      .sort((a, b) => scoreMasterService(b, studioId) - scoreMasterService(a, studioId));
    const picked = ranked[0];
    if (!picked?.id) continue;

    masterServiceByStudioCache.set(studioId, picked.id);
    return picked.id;
  }

  return null;
}

async function bootstrapMasterService(masterServiceId: string, studioId?: string | null, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (!masterServiceId) return;

  const cacheKey = `${masterServiceId}:${studioId ?? ""}`;
  if (masterServiceBootstrapCache.has(cacheKey)) return;

  const base = `${API_BASE}/end-user/api/v1/${TENANT_KEY}/products/master-services/${masterServiceId}`;
  const baseSubServicesUrl = `${base}/subServices?`;
  const studiosUrl = `${base}/studios?`;

  signal?.throwIfAborted();
  await request<unknown>(`${base}/meta`, {
    method: "GET",
    auth: true,
    retries: 1,
    signal,
  });

  signal?.throwIfAborted();
  await request<unknown>(baseSubServicesUrl, {
    method: "GET",
    auth: true,
    retries: 1,
    signal,
  });

  signal?.throwIfAborted();
  const studiosResult = await request<unknown>(studiosUrl, {
    method: "GET",
    auth: true,
    retries: 1,
    signal,
  });
  signal?.throwIfAborted();
  const timeZone = PUBLIC_GAME_TIME_ZONE ||
    (extractMasterServiceTimeZone(studiosResult.data, studioId) ??
      masterServiceTimeZoneCache.get(masterServiceId) ??
      "Europe/Moscow");
  masterServiceTimeZoneCache.set(masterServiceId, timeZone);

  signal?.throwIfAborted();
  await request<unknown>(`${API_BASE}/api/v1/time?timeZone=${encodeURIComponent(timeZone)}`, {
    method: "GET",
    retries: 1,
    signal,
  });

  if (studioId) {
    signal?.throwIfAborted();
    const studioSubServicesResult = await request<unknown>(
      `${base}/subServices?studioId=${encodeURIComponent(studioId)}&showAll=true`,
      {
        method: "GET",
        auth: true,
        retries: 1,
        signal,
      },
    );
    signal?.throwIfAborted();
    const studioGameModes = extractStudioGameModes(studioSubServicesResult.data, studioId);
    masterServiceStudioGameModesCache.set(cacheKey, studioGameModes);

    const selectedSubService = pickPreferredSubService(studioSubServicesResult.data, studioId);
    const defaultMode = studioGameModes.doubles ?? studioGameModes.singles;
    if (defaultMode?.subServiceIds.length) {
      masterServiceStudioSubServicesCache.set(cacheKey, defaultMode.subServiceIds);
    } else if (selectedSubService.allIds.length > 0) {
      masterServiceStudioSubServicesCache.set(cacheKey, selectedSubService.allIds);
    }
    if (defaultMode?.preferredSubServiceId) {
      masterServiceStudioPreferredSubServiceCache.set(cacheKey, defaultMode.preferredSubServiceId);
    } else if (selectedSubService.preferredId) {
      masterServiceStudioPreferredSubServiceCache.set(cacheKey, selectedSubService.preferredId);
    }
    if (defaultMode?.preferredRoomIds.length) {
      masterServiceStudioPreferredRoomIdsCache.set(cacheKey, defaultMode.preferredRoomIds);
    } else if (selectedSubService.preferredRoomIds.length > 0) {
      masterServiceStudioPreferredRoomIdsCache.set(cacheKey, selectedSubService.preferredRoomIds);
    }
  }

  signal?.throwIfAborted();
  masterServiceBootstrapCache.add(cacheKey);
}

function normalizeVivaStudio(item: unknown, index: number): Studio | null {
  if (!isRecord(item)) return null;

  const id = pickString(item, [...STATION_ID_KEYS]);
  if (!id) return null;

  const address = pickString(item, ["address", "fullAddress", "location", "street"]) ?? "";
  const resolvedName = pickString(item, ["name", "stationName", "studioName", "title"]);
  const name = (resolvedName ?? address) || `Станция ${index + 1}`;
  const city = pickString(item, ["city", "cityName", "town", "locality"]) ?? "Другой город";
  const country = pickString(item, ["country", "countryName"]) ?? "Россия";
  const masterServiceId = pickString(item, [
    "masterServiceId",
    "master_service_id",
    "masterService",
    "master_service",
    "serviceId",
    "productId",
  ]);
  const subServiceIds = uniqueIds([
    ...extractIdList(item.subServiceIds),
    ...extractIdList(item.sub_service_ids),
    ...extractIdList(item.subServiceId),
    ...extractIdList(item.sub_service_id),
    ...extractIdList(item.preferredSubServiceIds),
    ...extractIdList(item.preferred_sub_service_ids),
    ...extractIdList(item.preferredSubServiceId),
    ...extractIdList(item.preferred_sub_service_id),
  ]).filter((value) => isUuidLike(value));
  const preferredSubServiceId =
    pickString(item, [
      "preferredSubServiceId",
      "preferred_sub_service_id",
      "subServiceId",
      "sub_service_id",
    ]) ??
    (subServiceIds.length > 0 ? subServiceIds[0] : null);
  const coordsPayload = isRecord(item.coordinates)
    ? item.coordinates
    : isRecord(item.location)
      ? item.location
      : null;
  const lat =
    pickCoordinate(item, ["lat", "latitude", "geoLat"]) ??
    (coordsPayload ? pickCoordinate(coordsPayload, ["lat", "latitude"]) : null);
  const lng =
    pickCoordinate(item, ["lng", "lon", "longitude", "geoLng"]) ??
    (coordsPayload ? pickCoordinate(coordsPayload, ["lng", "lon", "longitude"]) : null);

  const courtsPayload = isRecord(item.courts) ? item.courts : null;
  const panoramicCourtsCount =
    pickNumber(item, [
      "panoramicCourtsCount",
      "panoramicCourts",
      "panoramicCount",
      "panoramicCourtsQty",
      "courtsPanoramic",
      "panoramic",
    ]) ??
    (courtsPayload
      ? pickNumber(courtsPayload, [
          "panoramicCourtsCount",
          "panoramicCourts",
          "panoramicCount",
          "panoramic",
        ])
      : null) ??
    countPanoramicRooms(item.rooms);
  const singleCourtsCount = pickNumber(item, [
    "singleCourtsCount",
    "singleCourts",
    "singlesCount",
    "courtsSingle",
  ]);
  const outdoorCourtsCount = pickNumber(item, [
    "outdoorCourtsCount",
    "outdoorCourts",
    "openCourtsCount",
    "courtsOutdoor",
  ]);

  return {
    id,
    name,
    country,
    city,
    address,
    panoramicCourtsCount,
    singleCourtsCount,
    outdoorCourtsCount,
    isActive: true,
    masterServiceId,
    preferredSubServiceId,
    subServiceIds,
    lat,
    lng,
  };
}

interface OnboardingStationSeed {
  id: string;
  name: string | null;
  country: string | null;
  city: string | null;
  address: string | null;
  panoramicCourtsCount: number | null;
  singleCourtsCount: number | null;
  outdoorCourtsCount: number | null;
  isActive: boolean;
  masterServiceId: string | null;
  preferredSubServiceId: string | null;
  subServiceIds: string[];
  lat: number | null;
  lng: number | null;
}

function extractStationSeedItems(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (!isRecord(payload)) return [];

  const listKeys = ["stations", "content", "data", "items", "result"];
  for (const key of listKeys) {
    const candidate = payload[key];
    if (Array.isArray(candidate)) return candidate;
  }

  const groupedKeys = ["byCity", "stationsByCity", "cities"];
  for (const key of groupedKeys) {
    const candidate = payload[key];
    if (!isRecord(candidate)) continue;
    const grouped = Object.values(candidate).flatMap((value) => (Array.isArray(value) ? value : []));
    if (grouped.length) return grouped;
  }

  const values = Object.values(payload);
  const hasIndexedKeys = Object.keys(payload).every((key) => /^\d+$/.test(key));
  const allScalarValues = values.every(
    (value) => typeof value === "string" || typeof value === "number",
  );
  if (hasIndexedKeys && allScalarValues) {
    return values;
  }

  const directId = pickString(payload, [...STATION_ID_KEYS]);
  if (directId) {
    return [payload];
  }

  const objectValues = values.filter((value): value is Record<string, unknown> => isRecord(value));
  if (
    objectValues.length > 0 &&
    objectValues.every((value) => pickString(value, [...STATION_ID_KEYS]))
  ) {
    return objectValues;
  }

  return [];
}

function normalizeStationSeed(item: unknown): OnboardingStationSeed | null {
  if (typeof item === "string" || typeof item === "number") {
    const id = toTrimmedString(item);
    if (!id) return null;
    return {
      id,
      name: null,
      country: null,
      city: null,
      address: null,
      panoramicCourtsCount: null,
      singleCourtsCount: null,
      outdoorCourtsCount: null,
      isActive: true,
      masterServiceId: null,
      preferredSubServiceId: null,
      subServiceIds: [],
      lat: null,
      lng: null,
    };
  }

  if (!isRecord(item)) return null;

  const id = pickString(item, [...STATION_ID_KEYS]);
  if (!id) return null;

  const courtsPayload = isRecord(item.courts) ? item.courts : null;
  const coordsPayload = isRecord(item.coordinates)
    ? item.coordinates
    : isRecord(item.location)
      ? item.location
      : null;
  const lat =
    pickCoordinate(item, ["lat", "latitude", "geoLat"]) ??
    (coordsPayload ? pickCoordinate(coordsPayload, ["lat", "latitude"]) : null);
  const lng =
    pickCoordinate(item, ["lng", "lon", "longitude", "geoLng"]) ??
    (coordsPayload ? pickCoordinate(coordsPayload, ["lng", "lon", "longitude"]) : null);
  const panoramicCourtsCount =
    pickNumber(item, [
      "panoramicCourtsCount",
      "panoramicCourts",
      "panoramicCount",
      "panoramicCourtsQty",
      "courtsPanoramic",
      "panoramic",
    ]) ??
    (courtsPayload
      ? pickNumber(courtsPayload, [
          "panoramicCourtsCount",
          "panoramicCourts",
          "panoramicCount",
          "panoramic",
        ])
      : null);
  const singleCourtsCount =
    pickNumber(item, ["singleCourtsCount", "singleCourts", "singlesCount", "courtsSingle"]) ??
    (courtsPayload
      ? pickNumber(courtsPayload, ["singleCourtsCount", "singleCourts", "singlesCount", "single"])
      : null);
  const outdoorCourtsCount =
    pickNumber(item, [
      "outdoorCourtsCount",
      "outdoorCourts",
      "openCourtsCount",
      "courtsOutdoor",
    ]) ??
    (courtsPayload
      ? pickNumber(courtsPayload, [
          "outdoorCourtsCount",
          "outdoorCourts",
          "openCourtsCount",
          "outdoor",
        ])
      : null);
  const activeValue = item.isActive ?? item.active ?? item.enabled;
  const isActive = activeValue === undefined
    ? true
    : activeValue !== false && String(activeValue).trim().toLowerCase() !== "false";
  const subServiceIds = uniqueIds([
    ...extractIdList(item.subServiceIds),
    ...extractIdList(item.sub_service_ids),
    ...extractIdList(item.subServiceId),
    ...extractIdList(item.sub_service_id),
    ...extractIdList(item.preferredSubServiceIds),
    ...extractIdList(item.preferred_sub_service_ids),
    ...extractIdList(item.preferredSubServiceId),
    ...extractIdList(item.preferred_sub_service_id),
  ]).filter((value) => isUuidLike(value));
  const preferredSubServiceId =
    pickString(item, [
      "preferredSubServiceId",
      "preferred_sub_service_id",
      "subServiceId",
      "sub_service_id",
    ]) ??
    (subServiceIds.length > 0 ? subServiceIds[0] : null);

  return {
    id,
    name: pickString(item, ["name", "stationName", "studioName", "title"]),
    country: pickString(item, ["country", "countryName"]),
    city: pickString(item, ["city", "cityName", "town", "locality"]),
    address: pickString(item, ["address", "fullAddress", "location", "street"]),
    panoramicCourtsCount,
    singleCourtsCount,
    outdoorCourtsCount,
    isActive,
    masterServiceId: pickString(item, [
      "masterServiceId",
      "master_service_id",
      "masterService",
      "master_service",
      "serviceId",
      "productId",
    ]),
    preferredSubServiceId,
    subServiceIds,
    lat,
    lng,
  };
}

function mergeStationWithViva(
  seed: OnboardingStationSeed,
  index: number,
  vivaStudio: Studio,
): Studio {
  const vivaRecord = isRecord(vivaStudio as unknown)
    ? (vivaStudio as unknown as Record<string, unknown>)
    : null;
  const panoramicFromViva = vivaRecord
    ? pickNumber(vivaRecord, [
        "panoramicCourtsCount",
        "panoramicCourts",
        "panoramicCount",
        "panoramicCourtsQty",
        "courtsPanoramic",
        "panoramic",
      ])
    : null;

  return {
    id: vivaStudio.id,
    name: vivaStudio.name || seed.name || `Станция ${index + 1}`,
    country: vivaStudio.country || seed.country || "Россия",
    city: vivaStudio.city || seed.city || "Другой город",
    address: vivaStudio.address || seed.address || "",
    panoramicCourtsCount:
      seed.panoramicCourtsCount ??
      panoramicFromViva ??
      vivaStudio.panoramicCourtsCount ??
      null,
    singleCourtsCount: seed.singleCourtsCount ?? vivaStudio.singleCourtsCount ?? null,
    outdoorCourtsCount: seed.outdoorCourtsCount ?? vivaStudio.outdoorCourtsCount ?? null,
    isActive: seed.isActive,
    masterServiceId:
      seed.masterServiceId ??
      vivaStudio.masterServiceId ??
      DEFAULT_GAMES_MASTER_SERVICE_ID ??
      null,
    preferredSubServiceId:
      seed.preferredSubServiceId ??
      vivaStudio.preferredSubServiceId ??
      (seed.subServiceIds[0] ?? vivaStudio.subServiceIds?.[0] ?? null),
    subServiceIds: uniqueIds([
      ...(seed.subServiceIds ?? []),
      ...(vivaStudio.subServiceIds ?? []),
    ]),
    lat: seed.lat ?? vivaStudio.lat ?? null,
    lng: seed.lng ?? vivaStudio.lng ?? null,
  };
}

function buildInactiveStation(seed: OnboardingStationSeed, index: number): Studio {
  return {
    id: seed.id,
    name: seed.name || `Станция ${index + 1}`,
    country: seed.country || "Россия",
    city: seed.city || "Другой город",
    address: seed.address || "",
    panoramicCourtsCount: seed.panoramicCourtsCount,
    singleCourtsCount: seed.singleCourtsCount,
    outdoorCourtsCount: seed.outdoorCourtsCount,
    isActive: false,
    masterServiceId: null,
    preferredSubServiceId: null,
    subServiceIds: [],
    lat: seed.lat,
    lng: seed.lng,
  };
}

export interface Room {
  id: string;
  name: string;
}

export interface Grade {
  id: string;
  name: string;
}

export interface Trainer {
  id: string;
  firstName: string;
  lastName: string;
  photo?: string;
  grade?: Grade;
  bio?: string;
}

export interface Direction {
  id: number;
  name: string;
  description?: string | null;
  photo?: string | null;
  whatToTake?: string | null;
  photoWeb?: string | null;
  duration?: string | null;
}

export interface ExerciseType {
  id: number;
  name: string;
  color: string;
  format: string;
}

export interface Exercise {
  id: string;
  direction: Direction;
  type: ExerciseType;
  timeFrom: string;
  timeTo: string;
  clientsCount: number;
  maxClientsCount: number;
  girlsOnly: boolean;
  studio: Studio;
  room: Room;
  trainers: Trainer[];
  cancellationDeadline?: string | null;
  status?: string | null;
  state?: string | null;
  isCancelled?: boolean;
  cancelled?: boolean;
  canceled?: boolean;
  archived?: boolean;
}

export {
  isTournamentDirectionId,
  isTournamentExerciseCategory,
  type TournamentExerciseLike,
} from "./tournamentCategory";

export interface ExerciseBookingClient {
  id: string;
  firstName?: string;
  lastName?: string;
  middleName?: string;
  photo?: string;
  phone?: string;
}

export interface ExerciseBooking {
  id: string;
  spot?: number;
  isCancelled?: boolean;
  client?: ExerciseBookingClient;
  rating?: string;
  ratingSource?: string | null;
  mechanicsRosterOnly?: boolean;
  confirmationPending?: boolean;
  paymentStatus?: "PAID" | "UNPAID";
}

export interface TournamentHistoryParticipant {
  id: string | null;
  name: string;
  phone: string | null;
  photo: string | null;
  rating: string | null;
  spot?: number | null;
  isCancelled?: boolean;
}

export interface TournamentPublishedCommunity {
  communityId: string;
  communityName?: string | null;
  publicationId: string | null;
  role: "RATING_PRIMARY" | "DISCOVERY_ONLY";
  stationId: string | null;
}

export interface TournamentHistoryRecord {
  fprFinalTable?: FprFinalTable | null;
  fprLevelResults?: FprLevelResults | null;
  fprLevelExcludedPlayerIds?: string[] | null;
  id: string;
  tournamentId: string;
  title: string | null;
  tournamentType: string | null;
  targetScore: number | null;
  courts: string[];
  participants: TournamentHistoryParticipant[];
  participantsCount: number;
  maxParticipants: number | null;
  minRating: string | null;
  maxRating: string | null;
  genderLabel: string | null;
  girlsOnly: boolean | null;
  mixed: boolean | null;
  organizer: TournamentHistoryParticipant | null;
  params: Record<string, unknown> | null;
  rounds: unknown[];
  standings: unknown[];
  summary: Record<string, unknown> | null;
  totals: AmericanoResultsResponse["totals"] | null;
  playerLogs: AmericanoResultsResponse["playerLogs"] | null;
  startRatingChanges?: TournamentStartRatingChange[];
  publishedCommunities?: TournamentPublishedCommunity[];
  ratingCommunityId?: string | null;
  ratingCommunityStatus?: "RESOLVED" | "NOT_PUBLISHED" | "AMBIGUOUS" | "TOURNAMENT_ID_MISSING";
  createdAt: string | null;
  updatedAt: string | null;
}

export type TournamentTypeKey =
  | "fpr_6x25"
  | "americano"
  | "americano_padelhub"
  | "americano_classic"
  | "americano_flex"
  | "paired_americano"
  | "mexicano"
  | "paired_mexicano";

export interface TournamentStartRatingChange {
  eventId: string;
  eventType: "TOURNAMENT_START_RATING_CHANGED";
  occurredAt: string;
  source: {
    domain: "TOURNAMENT";
    tournamentId: string;
    reason: "MANUAL_OVERRIDE" | "MINIMUM_ASSIGNED";
  };
  player: {
    participantId: string;
    clientId: string | null;
    name: string;
    phone: string | null;
  };
  change: {
    before: number | null;
    after: number;
  };
  changedBy: {
    id: string;
    name: string | null;
    phone: string | null;
  };
}

export interface AmericanoTournamentPayload {
  tournamentId: string;
  tenantKey: string;
  createdAt: string;
  organizer: {
    id: string | null;
    phone: string | null;
    tenantKey: string;
    name?: string | null;
  };
  tournamentType: TournamentTypeKey;
  targetScore: number;
  courts: string[];
  params?: Record<string, unknown>;
  participants: Array<{
    id: string | null;
    phone: string | null;
    rating: string | null;
    photo: string | null;
    name: string;
    spot?: number | null;
    isCancelled?: boolean;
  }>;
  startRatingChanges?: TournamentStartRatingChange[];
  rounds?: Array<{
    id: string;
    index: number;
    byes?: string[];
    quality?: {
      score: number;
      label: string;
      explanation: string;
      averageCourtScore: number;
      minCourtScore: number;
      byeCount: number;
    };
    matches: Array<{
      id: string;
      court: string;
      courtIndex?: number;
      pair1: string[];
      pair2: string[];
      score1: number | null;
      score2: number | null;
      quality?: {
        score: number;
        label: string;
        explanation: string;
        partnerRepeatCount: number;
        opponentRepeatCount: number;
        balanceGap: number;
        courtRepeatPressure: number;
      };
      summary?: {
        pairPower1: number;
        pairPower2: number;
        balanceGap: number;
        partnerRepeatCount: number;
        opponentRepeatCount: number;
      };
    }>;
  }>;
}

export type TournamentBroadcastAction = "start" | "stop";

export type TournamentBroadcastTarget = "right_arena" | "left_arena" | "both";

export type TournamentBroadcastActiveTarget = Exclude<TournamentBroadcastTarget, "both">;

export type TournamentBroadcastStatus = "active" | "inactive" | "partial" | "starting" | "stopping";

export type TournamentBroadcastStateRequest = {
  tournamentId: string;
  stationId?: string | null;
} & (
  | {
    action: "start";
    target?: TournamentBroadcastTarget;
  }
  | {
    action: "stop";
    target?: never;
  }
);

export interface TournamentBroadcastState {
  tournamentId: string;
  stationId: string | null;
  active: boolean;
  activeTargets?: TournamentBroadcastActiveTarget[] | null;
  requestedTarget?: TournamentBroadcastTarget | null;
  selectionRequired?: boolean;
  status?: TournamentBroadcastStatus | null;
  partial?: boolean;
  message?: string | null;
  operationInProgress?: boolean;
  operationLeaseUntil?: string | null;
  recoveryRequired?: boolean;
  updatedAt?: string | null;
}

export interface AmericanoResultsPayload {
  tournamentId: string;
  results: Array<{
    roundId: string;
    matchId: string;
    score1?: number | null;
    score2?: number | null;
    court?: string;
    courtIndex?: number;
    pair1?: string[];
    pair2?: string[];
  }>;
  params?: Record<string, unknown>;
}

export interface AmericanoResultsResponse {
  params?: Record<string, unknown>;
  totals?: Record<
    string,
    {
      ratingBefore: number;
      ratingAfter: number;
      deltaTotal: number;
      wins: number;
      losses: number;
      draws: number;
      pointsFor: number;
      pointsAgainst: number;
      byeCount?: number;
      byePoints?: number;
      tournamentPoints?: number;
      playedPoints?: number;
      pointDiff?: number;
    }
  >;
  rounds?: unknown[];
  standings?: unknown[];
  summary?: Record<string, unknown>;
  playerLogs?: Record<
    string,
    Array<{
      roundId?: string;
      matchId?: string;
      scoreFor?: number;
      scoreAgainst?: number;
      delta?: number;
      ratingBefore?: number;
      ratingAfter?: number;
      expected?: number;
      actual?: number;
    }>
  >;
}

export interface PadelGamePlayer {
  memberKey?: string | null;
  membershipId?: string | null;
  vivaBookingId?: string | null;
  membershipGeneration?: number | null;
  id: string | null;
  name: string;
  phone: string | null;
  photo?: string | null;
  rating?: string | null;
  ratingNumeric?: number | null;
  source?: "ORGANIZER" | "INVITE_LINK" | "MANUAL_LIST" | "MANUAL_PHONE" | "ADMIN" | "PARTNER_API";
  status?: "CONFIRMED" | "WAITLIST" | "PENDING";
}

export interface PadelGameRecordPayload {
  gameId?: string | null;
  expectedRevision?: number | null;
  expectedUpdatedAt?: string | null;
  paymentRef?: string | null;
  tenantKey?: string | null;
  status?: "PAYMENT_PENDING" | "PAID" | "CANCELLED";
  archived?: boolean;
  organizer: {
    id: string | null;
    name: string | null;
    phone: string | null;
    photo?: string | null;
    rating?: string | null;
    ratingNumeric?: number | null;
  };
  booking: {
    studioId: string;
    studioName: string;
    masterServiceId: string | null;
    subServiceIds: string[];
    roomId: string;
    roomName: string;
    date: string;
    timeFrom: string;
    timeTo: string;
    timeFromIso: string;
    timeToIso: string;
    durationMinutes: number;
    slotId: string | null;
    bookingIds?: string[];
    exerciseId?: string | null;
    vivaExerciseId?: string | null;
  };
  payment: {
    transactionId?: string;
    amount: number | null;
    paymentUrl: string | null;
    paymentMethod: "WIDGET";
    baseRedirectUrl?: string | null;
    paid?: boolean;
    paidAt?: string | null;
    paymentRef?: string | null;
    bookingIds?: string[];
  };
  settings?: {
    ratingGame?: boolean;
    minRating?: string | null;
    maxRating?: string | null;
    isPrivate?: boolean;
    payMode?: "self" | "split";
  };
  invite?: {
    inviteUrl?: string | null;
    waitlistEnabled?: boolean;
    maxPlayers?: number;
  };
  participants?: PadelGamePlayer[];
  waitlist?: PadelGamePlayer[];
  metadata?: Record<string, unknown>;
}

export interface PadelGameRecord {
  gameAccessV1?: "standard" | "openOnly";
  [rosterViewer]?: RosterViewer;
  id: string;
  tenantKey?: string | null;
  revision?: number | null;
  inviteUrl: string | null;
  status: string | null;
  resultStatus?: string | null;
  resultLifecycleState?: string | null;
  resultId?: string | null;
  lastResultAt?: string | null;
  archived?: boolean | null;
  participantPhones?: string[];
  waitlistPhones?: string[];
  allRelatedPhones?: string[];
  invitedPhones?: string[];
  createdAt?: string | null;
  updatedAt?: string | null;
  organizer?: {
    id: string | null;
    name: string | null;
    phone: string | null;
    photo: string | null;
    rating: string | null;
    ratingNumeric?: number | null;
  } | null;
  settings?: {
    ratingGame: boolean | null;
    minRating: string | null;
    maxRating: string | null;
    isPrivate: boolean | null;
    payMode?: "self" | "split" | null;
  } | null;
  participants?: PadelGamePlayer[];
  waitlist?: PadelGamePlayer[];
  invite?: {
    waitlistEnabled: boolean | null;
    maxPlayers: number | null;
  } | null;
  chatUrl?: string | null;
  metadata?: Record<string, unknown> | null;
  booking?: {
    studioName: string | null;
    roomName: string | null;
    date: string | null;
    timeFrom: string | null;
    timeTo: string | null;
    timeFromIso?: string | null;
    timeToIso?: string | null;
    startTs?: number | null;
    endTs?: number | null;
    durationMinutes: number | null;
    studioId?: string | null;
    roomId?: string | null;
    masterServiceId?: string | null;
    bookingId?: string | null;
    bookingIds?: string[];
    exerciseId?: string | null;
    vivaExerciseId?: string | null;
    subServiceIds?: string[];
  } | null;
  payment?: {
    amount: number | null;
    paymentUrl: string | null;
    paid: boolean | null;
  } | null;
}

export type PadelGameResultLifecycleStatus =
  | "NO_RESULT"
  | "PENDING_REVIEW"
  | "CONFIRMED"
  | "DISPUTED"
  | "CORRECTION_PENDING"
  | "NO_RESULT_EXPIRED";

export interface PadelGameResultSetPayload {
  left: number;
  right: number;
}

export interface PadelGameResultDraftSetPayload {
  left: number | string;
  right: number | string;
}

export interface PadelGameResultParticipantRefPayload {
  memberKey?: string | null;
  id?: string | null;
  phone?: string | null;
  phoneNorm?: string | null;
  name?: string | null;
}

export interface PadelGameResultSetPairingPayload {
  setIndex: number;
  teamSlots: Array<PadelGameResultParticipantRefPayload | null>;
}

export interface PadelGameResultActorPayload {
  id?: string | null;
  phone?: string | null;
  phoneNorm?: string | null;
  name?: string | null;
}

export interface PadelGameResultSessionSnapshotPayload {
  capturedAt?: string | null;
  capturedAtTs?: number | null;
  playerPool?: Record<string, unknown>[];
  initialTeamSlots?: Array<PadelGameResultParticipantRefPayload | null>;
  allowedPhoneNorms?: string[];
  booking?: Record<string, unknown> | null;
}

export interface PadelGameResultSessionRequestPayload {
  phone?: string | null;
  senderPhone?: string | null;
  playerPhone?: string | null;
  sessionId?: string | null;
  revision?: number | null;
  expectedRevision?: number | null;
  draftSets?: PadelGameResultDraftSetPayload[];
  draftPairings?: PadelGameResultSetPairingPayload[];
  attachments?: unknown[];
  photos?: unknown[];
  actor?: PadelGameResultActorPayload | null;
  submittedBy?: PadelGameResultActorPayload | null;
}

export interface PadelGameResultSessionResponse {
  gameId?: string | null;
  sessionId?: string | null;
  status?: string | null;
  revision?: number | null;
  isRestored?: boolean;
  rosterSnapshot?: PadelGameResultSessionSnapshotPayload | Record<string, unknown> | null;
  draftSets?: PadelGameResultDraftSetPayload[];
  draftPairings?: PadelGameResultSetPairingPayload[];
  attachments?: unknown[];
  openedBy?: PadelGameResultActorPayload | Record<string, unknown> | null;
  lastTouchedBy?: PadelGameResultActorPayload | Record<string, unknown> | null;
  lastTouchedAt?: string | null;
  raw?: unknown;
}

export interface PadelGameResultSubmitPayload {
  idempotencyKey: string;
  phone?: string | null;
  senderPhone?: string | null;
  playerPhone?: string | null;
  scoreA?: number;
  scoreB?: number;
  sets?: PadelGameResultSetPayload[];
  setPairings?: PadelGameResultSetPairingPayload[];
  photos?: unknown[];
  attachments?: unknown[];
  submittedBy?: PadelGameResultActorPayload | null;
  sessionId?: string | null;
  sessionRevision?: number | null;
  rosterSnapshot?: Record<string, unknown> | null;
  resultSession?: {
    sessionId?: string | null;
    sessionRevision?: number | null;
    revision?: number | null;
    rosterSnapshot?: Record<string, unknown> | null;
  } | null;
  metadata?: Record<string, unknown>;
}

export interface PadelGameResultActionPayload {
  phone?: string | null;
  playerPhone?: string | null;
  confirmerPhone?: string | null;
  disputerPhone?: string | null;
  actor?: PadelGameResultActorPayload | null;
  reason?: string | null;
  metadata?: Record<string, unknown>;
}

export interface PadelGameResultActionResponse {
  gameId?: string | null;
  resultId?: string | null;
  status?: PadelGameResultLifecycleStatus | string | null;
  latestResult?: Record<string, unknown> | null;
  result?: Record<string, unknown> | null;
  matchResult?: Record<string, unknown> | null;
  game?: PadelGameRecord | null;
  canSubmit?: boolean;
  canConfirm?: boolean;
  canDispute?: boolean;
  disputeDeadlineAt?: string | null;
  raw?: unknown;
}

export interface PadelPlayerCandidate {
  id: string | null;
  name: string;
  phone: string | null;
  photo: string | null;
  rating: string | null;
  ratingNumeric?: number | null;
}

export interface PadelLiveRatingRequestPlayer {
  clientId?: string | null;
  phone?: string | null;
  name?: string | null;
  rating?: string | null;
  ratingNumeric?: number | null;
}

export interface PadelLiveRatingItem {
  clientId: string | null;
  phoneNorm: string | null;
  name: string | null;
  rating: string | null;
  ratingNumeric: number | null;
  source: string | null;
}

export interface PadelGameChatMessageSender {
  id: string | null;
  phoneNorm: string | null;
  name: string | null;
  role: string | null;
}

export interface PadelGameChatMessage {
  id: string | null;
  gameId: string;
  type: string;
  text: string;
  createdAt: string | null;
  createdTs: number;
  sender: PadelGameChatMessageSender | null;
  deleted: boolean;
}

export interface PadelGameChatMessagesPage {
  gameId: string;
  phone: string | null;
  totalFetched: number;
  hasMore: boolean;
  nextBeforeTs: number | null;
  messages: PadelGameChatMessage[];
}

export interface PadelGameChatReadResponse {
  ok: boolean;
  read: {
    gameId: string;
    phoneNorm: string;
    lastReadTs: number;
    updatedAt: string | null;
  } | null;
}

export interface PadelChatSummaryItem {
  gameId: string;
  lastMessageTs: number;
  lastMessageAt: string | null;
  lastMessageText: string;
  lastMessageSenderPhone: string | null;
}

export interface PadelChatsByPhoneResponse {
  phone: string | null;
  total: number;
  chats: PadelChatSummaryItem[];
}

export interface SupportDialogAI {
  lastTopic: string | null;
  lastSentiment: string | null;
  lastPriority: string | null;
  topicTags: string[];
  needsAttention: boolean;
}

export interface SupportDialogLastMessage {
  preview: string;
  direction: string;
  authorType: string;
  channel: string | null;
  createdAt: string | null;
  createdTs: number | null;
}

export interface SupportDialog {
  id: string;
  clientId: string | null;
  displayName: string;
  primaryPhone: string | null;
  phoneNumbers: string[];
  stationId: string;
  stationName: string;
  status: string;
  authStatus: string;
  workflowState: string;
  channels: string[];
  connectors: string[];
  lastConnector: string | null;
  unreadClientMessages: number;
  pendingResponseSinceTs: number | null;
  firstResponseMinutes: number | null;
  lastResponseMinutes: number | null;
  avgResponseMinutes: number | null;
  maxResponseMinutes: number | null;
  ai: SupportDialogAI | null;
  lastMessage: SupportDialogLastMessage;
  createdAt: string | null;
  updatedAt: string | null;
  updatedTs: number | null;
}

export interface SupportDialogsResponse {
  total: number;
  dialogs: SupportDialog[];
  summary: {
    unanswered: number;
    pendingAuth: number;
  };
}

export interface SupportDialogMessageSender {
  id: string | null;
  name: string | null;
  role: string | null;
}

export interface SupportDialogMessage {
  id: string;
  dialogId: string;
  clientId: string | null;
  stationId: string | null;
  stationName: string | null;
  direction: string;
  authorType: string;
  eventType: string;
  channel: string;
  connector: string | null;
  text: string;
  textPreview: string;
  createdAt: string | null;
  createdTs: number;
  sender: SupportDialogMessageSender | null;
  deleted: boolean;
  metadata: Record<string, unknown> | null;
  attachments: SupportPhoto[];
}

export interface SupportDialogMessagesPage {
  dialogId: string;
  totalFetched: number;
  hasMore: boolean;
  nextBeforeTs: number | null;
  messages: SupportDialogMessage[];
}

export interface SupportDialogEventPayload {
  attachments?: SupportPhoto[];
  connector?: string | null;
  channel?: string;
  direction?: "INBOUND" | "OUTBOUND" | "SYSTEM";
  authorType?: string;
  eventType?: string;
  text?: string;
  message?: string;
  content?: string;
  phone?: string;
  phoneNumber?: string;
  primaryPhone?: string;
  displayName?: string | null;
  clientName?: string | null;
  senderName?: string | null;
  userId?: string | null;
  clientId?: string | null;
  senderId?: string | null;
  channelUserId?: string | null;
  chatId?: string | null;
  externalThreadId?: string | null;
  stationId?: string | null;
  stationName?: string | null;
  authStatus?: string;
  workflowState?: string;
  metadata?: Record<string, unknown>;
}

export interface SupportDialogEventResponse {
  ok: boolean;
  client: Record<string, unknown> | null;
  dialog: SupportDialog | null;
  message: SupportDialogMessage | null;
}

interface SupportClientResolveResult {
  found: boolean;
  clientId: string | null;
}

export interface Booking {
  id: string;
  spot: number;
  paymentType: string;
  isCancelled: boolean;
  cancelled?: boolean;
  cancellationDate?: string | null;
  cancelledAt?: string | null;
  bookingStatus?: string | null;
  status?: string | null;
  cancellationReason?: string | null;
  visitConfirmed: boolean;
  exercise?: Exercise;
  reviewRate?: number | null;
  reviewComment?: string | null;
  clientSubscriptionId?: string | null;
  clientOneTimeId?: string | null;
  cost: number;
  transactionStatus?: {
    transactionId: string;
    transactionStatus: string;
    cardPaymentStatus?: {
      paymentId: string;
      paymentUrl: string;
      status: string;
      originalStatus: string;
      errorCode?: string | null;
    } | null;
  } | null;
  cancellationDeadline: string;
}

export interface BookingsResponse {
  content: Booking[];
  pageable: {
    pageNumber: number;
    pageSize: number;
    sort: {
      empty: boolean;
      sorted: boolean;
      unsorted: boolean;
    };
    offset: number;
    paged: boolean;
  };
  totalPages: number;
  totalElements: number;
  last: boolean;
  first: boolean;
  numberOfElements: number;
  size: number;
  number: number;
  empty: boolean;
}

export interface PadelGamesByPhoneResponse {
  games: PadelGameRecord[];
  total: number;
}

export interface PadelGamesExactLookupResponse {
  games: PadelGameRecord[];
  total: number;
  complete: boolean;
}

export interface PadelAvailableGamesResponse {
  games: PadelGameRecord[];
  total: number;
  hasMore: boolean;
  limit: number;
  offset: number;
  consumedCount: number;
}

export interface UpdateProfileData {
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  middleName: string | null;
  photo: string | null;
  sex: string | null;
  customFields?: CustomFieldValue[];
}

export interface SubscriptionName {
  sertName: string;
  productId?: string;
}

export interface PaymentUrl {
  resumedOpening?: boolean;
  openingRef?: string;
  id?: string;
  transactionId?: string;
  toPay: number;
  paymentUrl: string | null;
  bookingIds?: string[];
  exerciseId?: string | null;
  vivaExerciseId?: string | null;
  paid?: boolean | null;
}

export interface TournamentSubscriptionStatus {
  promoCodeSupported?: boolean;
  counterKey: string | null;
  inventoryId: string | null;
  unlimited: boolean;
  planType: string | null;
  campaignKey: string | null;
  productId: string | null;
  productName: string | null;
  totalLimit: number;
  paidCount: number;
  reservedCount: number;
  takenCount: number;
  remainingCount: number;
  canPurchase: boolean;
  bindingReady: boolean;
  bindingError: string | null;
  batchSize: number;
  batchIndex: number;
  batchCount: number;
  batchRemainingCount: number;
  releasePhase: string | null;
  dailyCapEnabled: boolean;
  dailyDropActive: boolean;
  releaseStartDate: string | null;
  launchLimit: number;
  launchPaidCount: number;
  launchReservedCount: number;
  launchRemainingCount: number;
  launchCompletedAt: string | null;
  dailyLimit: number;
  dailyDropDate: string | null;
  dailyDropStartsAt: string | null;
  priceMinor: number | null;
  price: number | null;
  updatedAt: string | null;
}

export interface TournamentSubscriptionPurchaseParams {
  promoCode?: string;
  expectedPromoQuote?: { productId: string; sumMinor: number; discountMinor: number; toPayMinor: number };
  clientPhone: string;
  clientId?: string | null;
  counterKey?: string | null;
  planType?: string | null;
  campaignKey?: string | null;
  productId?: string | null;
  paymentRef?: string | null;
  successUrl?: string | null;
  failUrl?: string | null;
  baseRedirectUrl?: string | null;
  trainerQrCode?: string | null;
  referralToken?: string | null;
  referralVisitId?: string | null;
}

export interface TournamentSubscriptionPurchaseResult {
  counterKey: string | null;
  inventoryId: string | null;
  unlimited: boolean;
  planType: string | null;
  campaignKey: string | null;
  paymentRef: string | null;
  transactionId: string | null;
  paymentUrl: string | null;
  paymentExpiresAt: string | null;
  productId: string | null;
  productName: string | null;
  toPayMinor: number | null;
  toPay: number | null;
  remainingBefore: number | null;
  remainingAfterReservation: number | null;
  status: string | null;
}

export interface TournamentSubscriptionConfirmResult {
  counterKey: string | null;
  inventoryId: string | null;
  planType: string | null;
  campaignKey: string | null;
  paymentRef: string | null;
  transactionId: string | null;
  status: string | null;
  paid: boolean;
  failed: boolean;
  paymentUrl: string | null;
  expiresAt: string | null;
  toPayMinor?: number | null;
  checkoutReset?: unknown;
  updatedAt: string | null;
}

export interface TournamentSubscriptionStatusParams {
  counterKey?: string | null;
  planType?: string | null;
  campaignKey?: string | null;
}

export interface TournamentSubscriptionConfirmParams {
  counterKey?: string | null;
  planType?: string | null;
  campaignKey?: string | null;
}

export interface ReferralSubscriptionOwnerStatus {
  inviteId?: string | null;
  ownerPhone: string | null;
  ownerSubscriptionId: string | null;
  ownerCycleKey: string | null;
  flowType: "share" | "renewal" | null;
  subscriptionName: string | null;
  expirationDate: string | null;
  windowStartsAt: string | null;
  windowEndsAt: string | null;
  windowActive: boolean;
  countdownVisible: boolean;
  renewalPurchased?: boolean;
}

export interface ReferralSubscriptionPlanStatus {
  planKey: string | null;
  flowType?: "share" | "renewal" | null;
  ownerCycleKey?: string | null;
  productId: string | null;
  productName: string | null;
  totalLimit: number;
  paidCount: number;
  reservedCount: number;
  takenCount: number;
  remainingCount: number;
  canPurchase: boolean;
  priceMinor: number | null;
  price: number | null;
  updatedAt: string | null;
  paymentStatus?: string | null;
  subscriptionStatus?: string | null;
  activePaymentRef?: string | null;
  activePaymentUrl?: string | null;
  activePaymentExpiresAt?: string | null;
  issuedSubscriptionId?: string | null;
  issuedAt?: string | null;
}

export interface ReferralSubscriptionStatusPayload {
  owner: ReferralSubscriptionOwnerStatus | null;
  plans: ReferralSubscriptionPlanStatus[];
}

export interface ReferralSubscriptionStatusParams {
  inviteId?: string | null;
  ownerPhone?: string | null;
  ownerSubscriptionId?: string | null;
  mode?: "share" | "renewal" | null;
}

export interface ReferralSubscriptionInviteParams {
  ownerPhone: string;
  ownerSubscriptionId: string;
  mode?: "share" | "renewal" | null;
}

export interface ReferralSubscriptionInviteResult {
  inviteId: string | null;
  ownerSubscriptionId: string | null;
  flowType?: "share" | "renewal" | null;
}

export interface ReferralSubscriptionPurchaseParams extends ReferralSubscriptionStatusParams {
  clientPhone: string;
  clientId?: string | null;
  planKey: string;
  paymentRef?: string | null;
  successUrl?: string | null;
  failUrl?: string | null;
  baseRedirectUrl?: string | null;
}

export interface ReferralSubscriptionPurchaseResult {
  inviteId?: string | null;
  ownerPhone: string | null;
  ownerSubscriptionId: string | null;
  ownerCycleKey?: string | null;
  flowType?: "share" | "renewal" | null;
  planKey: string | null;
  paymentRef: string | null;
  transactionId: string | null;
  paymentUrl: string | null;
  paymentExpiresAt: string | null;
  productId: string | null;
  productName: string | null;
  toPayMinor: number | null;
  toPay: number | null;
  remainingBefore: number | null;
  remainingAfterReservation: number | null;
  paymentStatus?: string | null;
  subscriptionStatus?: string | null;
  reusedExistingPayment?: boolean;
  status: string | null;
}

export interface ReferralSubscriptionConfirmParams extends ReferralSubscriptionStatusParams {
  planKey?: string | null;
}

export interface ReferralSubscriptionConfirmResult {
  inviteId?: string | null;
  ownerPhone: string | null;
  ownerSubscriptionId: string | null;
  ownerCycleKey?: string | null;
  flowType?: "share" | "renewal" | null;
  planKey: string | null;
  paymentRef: string | null;
  transactionId: string | null;
  status: string | null;
  paymentStatus?: string | null;
  subscriptionStatus?: string | null;
  paid: boolean;
  failed: boolean;
  paymentUrl: string | null;
  expiresAt: string | null;
  updatedAt: string | null;
  issuedSubscriptionId?: string | null;
  issuedAt?: string | null;
  issuedExpirationDate?: string | null;
}

export interface PadelSplitPaymentParams {
  createPrivate?: boolean;
  createCard?: {
    version: 1;
    isPrivate: boolean;
    ratingGame: boolean;
    minRating: string | null;
    maxRating: string | null;
    slotId: string;
  } & Record<string, unknown>;
  reservationId?: string;
  date: string;
  fromTime: string;
  toTime: string;
  activeTo?: string | null;
  exerciseId?: string | null;
  studioId: string;
  roomId: string;
  masterServiceId?: string | null;
  subServiceIds?: string[];
  studioName?: string | null;
  roomName?: string | null;
  clientId?: string | null;
  clientPhone?: string | null;
  paymentRef?: string | null;
  paymentMode?: "subscription" | "one_time" | null;
  clientSubscriptionId?: string | null;
  /** Browser wait for the confirmed JOIN quote only. This field is never sent. */
  joinQuoteProductId?: string;
  subscriptionId?: string | null;
  baseRedirectUrl?: string | null;
  successUrl?: string | null;
  failUrl?: string | null;
  shareCount: 2 | 4;
  shareAmount: number;
  totalAmount?: number | null;
  oneTimeBaseAmount?: number | null;
  shareAmountIncludesDuration?: boolean;
  durationMinutes?: number | null;
  maxClientsCount?: number | null;
  spot?: number | null;
  vivaDirectionId?: number | null;
  vivaExerciseTypeId?: number | null;
  paymentDeadlineMinutes?: number | null;
  expectedPricingPolicy?: Record<string, unknown> | null;
}

export interface PadelSplitPaymentModeOption {
  id: string;
  label: string | null;
  productId: string | null;
  productName: string | null;
  type: string | null;
}

export interface PadelSplitPaymentResult {
  serverCardId?: string | null;
  paymentRef: string | null;
  checkoutStored?: true;
  operationId?: string | null;
  gameId?: string | null;
  settlementState?: string | null;
  paymentUrl: string | null;
  toPay: number;
  toPayMinor: number | null;
  shareAmount: number | null;
  shareAmountMinor: number | null;
  baseShareAmount: number | null;
  baseShareAmountMinor: number | null;
  discountAmount: number | null;
  discountAmountMinor: number | null;
  deadlineAt: string | null;
  exerciseId: string | null;
  bookingId: string | null;
  productId: string | null;
  transactionId: string | null;
  spot: number | null;
  directionId: number | null;
  exerciseTypeId: number | null;
  totalAmount: number | null;
  oneTimeBaseAmount: number | null;
  assembleDeadlineAt: string | null;
  selectedPaymentMode: string | null;
  paymentModes: PadelSplitPaymentModeOption[];
  subscriptionProductId: string | null;
  subscriptionProductName: string | null;
  oneTimeProductId: string | null;
  oneTimeProductName: string | null;
  pricingPolicy: Record<string, unknown> | null;
  raw?: unknown;
}

export interface PadelSplitParticipantCancelResult {
  ok: boolean;
  gameId: string | null;
  playerId?: string | null;
  playerPhone?: string | null;
  playerName?: string | null;
  reason?: string | null;
  bookingIds: string[];
  bookingSuccess: string[];
  bookingFailed: string[];
  withVivaErrors: boolean;
  trace?: unknown[];
  finishedAt?: string | null;
}

export type PadelGameSelfLeaveState =
  | "DONE"
  | "RETURN_PENDING"
  | "IN_PROGRESS"
  | "RETRY_REQUIRED"
  | "VIVA_UNVERIFIED"
  | "CONFLICT";

export interface PadelGameSelfLeaveResult {
  ok: boolean;
  state: PadelGameSelfLeaveState;
  operationId: string | null;
  gameId: string | null;
  message?: string | null;
}

export type PadelSelfRemovalCancellationStatus =
  | "cancelled_in_viva"
  | "already_absent_in_viva"
  | "needs_verification";

export interface PadelSelfRemovalCancellationTraceEntry {
  at: string;
  step: string;
  bookingId: string;
  statusCode?: number | null;
  actionId?: string | null;
  response?: unknown;
}

export interface PadelSelfRemovalCancellationSummary {
  ok: boolean;
  bookingIds: string[];
  bookingSuccess: string[];
  bookingFailed: string[];
  alreadyAbsent: string[];
  withVivaErrors: boolean;
  statusByBookingId: Record<string, PadelSelfRemovalCancellationStatus>;
  trace: PadelSelfRemovalCancellationTraceEntry[];
  finishedAt: string;
}

export interface PadelGameOrganizerCleanupItem {
  mode?: string;
  blockLocalMutation?: boolean;
  refundMethod?: string | null;
  gameSeatReceipt?: {
    state: "RELEASED";
    bookingId: string;
    visitReturnVerified: false;
  };
  gameId: string | null;
  reason?: string | null;
  dryRun?: boolean;
  cancelledInLk?: boolean;
  withVivaErrors?: boolean;
  exerciseId?: string | null;
  exerciseCancelled?: boolean | null;
  exerciseAlreadyCancelled?: boolean;
  exerciseVerificationReason?: string | null;
  operationKey?: string | null;
  upstreamMutationsAttempted?: number;
  bookingIds?: string[];
  bookingSuccessCount?: number;
  bookingFailedCount?: number;
  refundMessage?: string | null;
}

export type PadelGameOrganizerCleanupIntent = "cancel_game" | "participant_timeout";

export interface PadelGameOrganizerCleanupResult {
  ok: boolean;
  dryRun: boolean;
  processed: number;
  cancelled: number;
  withVivaErrors: number;
  byReason?: Record<string, number>;
  now?: string | null;
  items: PadelGameOrganizerCleanupItem[];
}

export interface PromoDiscountSummary {
  discount: number;
  bonusPoints: number;
}

export type ApiStatus = number | null;

export interface ApiError {
  verifiedSplitCancellation?: true;
  status: ApiStatus;
  message: string;
  raw?: unknown;
}

export interface ApiResult<T> {
  data: T | null;
  error: ApiError | null;
  status: ApiStatus;
}

export interface RequestOptions extends RequestInit {
  sessionCurrent?: () => boolean;
  diagnosticContext?: { logicalOperation: string; attempt: number };
  auth?: boolean;
  retries?: number;
  nonRetryableStatuses?: readonly number[];
  baseUrl?: string;
  signal?: AbortSignal;
  cacheTtlMs?: number;
  dedupe?: boolean;
  fallbackBaseUrls?: string[];
  fallbackTimeoutMs?: number;
}

type CachedApiResult = ApiResult<unknown>;

type DevRequestCacheEntry = {
  expiresAt: number;
  result: CachedApiResult;
};

const devRequestCache = new Map<string, DevRequestCacheEntry>();
const devInflightRequests = new Map<string, Promise<CachedApiResult>>();

function pruneExpiredDevRequestCache() {
  const now = Date.now();
  devRequestCache.forEach((entry, key) => {
    if (entry.expiresAt <= now) {
      devRequestCache.delete(key);
    }
  });
}

function readDevRequestCache(
  key: string,
  options: {
    allowExpired?: boolean;
  } = {},
): CachedApiResult | null {
  const entry = devRequestCache.get(key);
  if (!entry) return null;
  if (options.allowExpired || entry.expiresAt > Date.now()) {
    return entry.result;
  }
  return null;
}

function writeDevRequestCache<T>(key: string, result: ApiResult<T>, ttlMs: number) {
  if (ttlMs <= 0) return;
  pruneExpiredDevRequestCache();
  devRequestCache.set(key, {
    expiresAt: Date.now() + ttlMs,
    result: result as CachedApiResult,
  });
}

function resolveRequestCacheConfig(url: string, options: RequestOptions) {
  const method = String(options.method || "GET").toUpperCase();
  if (!IS_DEV_RELEASE_CHANNEL || method !== "GET" || options.signal) {
    return null;
  }

  const ttlMs = Number.isFinite(options.cacheTtlMs)
    ? Math.max(0, Number(options.cacheTtlMs))
    : 0;
  const dedupe = options.dedupe ?? ttlMs > 0;
  if (!dedupe && ttlMs <= 0) {
    return null;
  }

  const baseUrl = options.baseUrl ?? API_BASE;
  const fullUrl = url.startsWith("http") ? url : `${baseUrl}${url}`;
  const authToken = options.auth ? readAuthToken() : null;
  const authScope = options.auth ? (authToken ? authToken.slice(-24) : "missing-auth") : "public";

  return {
    key: `${method}:${fullUrl}:auth=${authScope}`,
    ttlMs,
    dedupe,
  };
}

async function rawRequest<T>(
  url: string,
  options: RequestOptions = {},
): Promise<ApiResult<T>> {
  const {
    auth = false,
    sessionCurrent,
    diagnosticContext,
    baseUrl = API_BASE,
    retries: _retries,
    nonRetryableStatuses: _nonRetryableStatuses,
    cacheTtlMs: _cacheTtlMs,
    dedupe: _dedupe,
    fallbackBaseUrls: _fallbackBaseUrls,
    fallbackTimeoutMs: _fallbackTimeoutMs,
    ...fetchOptions
  } = options;

  const headers = new Headers(fetchOptions.headers ?? {});

  if (auth) {
    const token = readAuthToken();
    if (!token || (sessionCurrent && !sessionCurrent())) {
      return {
        data: null,
        error: { status: 401, message: "Не авторизован" },
        status: 401,
      };
    }
    if (!headers.has("Authorization")) {
      headers.set("Authorization", `Bearer ${token}`);
    }
  }

  if (
    fetchOptions.body &&
    !headers.has("Content-Type") &&
    !(fetchOptions.body instanceof FormData)
  ) {
    headers.set("Content-Type", "application/json");
  }

  const fullUrl = url.startsWith("http") ? url : `${baseUrl}${url}`;

  const changesSubscriptions = requestChangesSubscriptions(fullUrl, fetchOptions.method, fetchOptions.body);
  if (changesSubscriptions) invalidateSubscriptionSnapshot();
  let response: Response;
  // Correlation is diagnostic only; never sent as auth/idempotency or forwarded to a provider.
  const requestStarted = performance.now();
  let diagnosticRequestId: string | undefined;
  try { diagnosticRequestId = diagnosticId(); } catch { /* unavailable crypto -> UNKNOWN */ }
  const correlationAttached = correlateGameReadRequest(headers, fullUrl, fetchOptions.method, diagnosticRequestId);
  const diagnosticAttempt = diagnosticContext ? ++diagnosticContext.attempt : 1;
  let diagnosticRoute = "UNKNOWN";
  try { diagnosticRoute = routeTemplate(new URL(fullUrl, window.location.href).pathname); } catch { /* unknown */ }
  const observeStep = (step: string, reply?: Response) => {
    try {
      trackCustomerStep({ requestId: diagnosticRequestId, operationId: diagnosticContext?.logicalOperation,
        attempt: diagnosticAttempt, step, route: diagnosticRoute, serverRequestId:
          reply && /(?:^|,)\s*no-store(?:,|$)/i.test(reply.headers.get("Cache-Control") ?? "")
            ? reply.headers.get("X-LK-Request-ID") : null });
    } catch { /* A missing observer must never retry a purchase. */ }
  };
  const requestDiagnostic = () => ({ requestId: diagnosticRequestId, logicalOperation: diagnosticContext?.logicalOperation,
    attempt: diagnosticAttempt, routeTemplate: diagnosticRoute, method: fetchOptions.method ?? "GET",
    durationMs: performance.now() - requestStarted, abortCause: abortCause(fetchOptions.signal),
    callerBuild: callerBuild(), correlationAttached, stage: "api_request" });

  observeStep("STARTED");
  try {
    response = await fetch(fullUrl, { ...fetchOptions, headers });
    observeStep(response.status >= 500 ? "TECHNICAL" : "RESPONSE", response);
  } catch (err) {
    observeStep("OUTCOME_UNKNOWN");
    if (changesSubscriptions) invalidateSubscriptionSnapshot();
    const idlePaused = isLkIdleRequestPausedError(err);
    if (!idlePaused) {
      trackClientError(
        "api.request_network_error",
        err,
        {
          ...requestDiagnostic(),
        },
        { handled: true, severity: "error" },
      );
    }
    return {
      data: null,
      error: {
        status: null,
        message: idlePaused ? "Данные ЛК устарели" : "Ошибка сети",
        raw: err,
      },
      status: null,
    };
  }

  const status = response.status;

  let payload: unknown = null;
  const contentType = response.headers.get("Content-Type") || "";
  if (contentType.includes("application/json")) {
    payload = await response.json().catch(() => null);
  } else {
    payload = await response.text().catch(() => null);
  }

  if (changesSubscriptions) invalidateSubscriptionSnapshot();

  if (status === 304) {
    return {
      data: null,
      error: null,
      status,
    };
  }

  if (!response.ok) {
    const message =
      (isRecord(payload) && (pickString(payload, ["message", "error", "error_description"]) || null)) ||
      `Ошибка запроса (${status})`;

    trackClientError(
      "api.request_http_error",
      new Error(message),
      {
        ...requestDiagnostic(),
        httpStatus: status,
        serverRequestId: response.headers.get("X-LK-Request-ID"),
        serverLinked: UUID.test(response.headers.get("X-LK-Request-ID") ?? "") && /(?:^|,)\s*no-store(?:,|$)/i.test(response.headers.get("Cache-Control") ?? ""),
      },
      { handled: true, severity: status >= 500 ? "error" : "warning" },
    );

    return {
      data: null,
      error: { status, message, raw: payload },
      status,
    };
  }

  return {
    data: (payload as T) ?? null,
    error: null,
    status,
  };
}

export async function request<T>(
  url: string,
  options: RequestOptions = {},
): Promise<ApiResult<T>> {
  let diagnosticContext: RequestOptions["diagnosticContext"];
  try {
    const supplied = options.diagnosticContext;
    const valid = supplied && typeof supplied.logicalOperation === "string" && UUID.test(supplied.logicalOperation) && Number.isSafeInteger(supplied.attempt)
      && supplied.attempt >= 0 && supplied.attempt < 10000;
    diagnosticContext = valid
      ? { logicalOperation: supplied.logicalOperation, attempt: supplied.attempt }
      : { logicalOperation: diagnosticId(), attempt: 0 };
  } catch { /* Missing crypto or malformed diagnostic claims cannot stop the request. */ }
  captureSplitLeaveInitiator(url, options.method ?? "GET", diagnosticContext?.logicalOperation);
  options = { ...options, diagnosticContext };
  const cacheConfig = resolveRequestCacheConfig(url, options);

  if (cacheConfig) {
    const cached = readDevRequestCache(cacheConfig.key);
    if (cached) {
      return cached as ApiResult<T>;
    }
    if (cacheConfig.dedupe) {
      const inflight = devInflightRequests.get(cacheConfig.key);
      if (inflight) {
        return inflight as Promise<ApiResult<T>>;
      }
    }
  }

  const executeRequest = async (): Promise<ApiResult<T>> => {
    const result = await executeRequestWithResolvedBaseUrls<T>(url, options);

    if (cacheConfig && result.status === 304) {
      const cached = readDevRequestCache(cacheConfig.key, { allowExpired: true });
      if (cached) {
        writeDevRequestCache(cacheConfig.key, cached, cacheConfig.ttlMs);
        return cached as ApiResult<T>;
      }
    }

    if (cacheConfig && !result.error && cacheConfig.ttlMs > 0) {
      writeDevRequestCache(cacheConfig.key, result, cacheConfig.ttlMs);
    }

    return result;
  };

  if (!cacheConfig?.dedupe) {
    return executeRequest();
  }

  const sharedRequest = executeRequest() as Promise<CachedApiResult>;
  devInflightRequests.set(cacheConfig.key, sharedRequest);
  sharedRequest.finally(() => {
    if (devInflightRequests.get(cacheConfig.key) === sharedRequest) {
      devInflightRequests.delete(cacheConfig.key);
    }
  });
  return sharedRequest as Promise<ApiResult<T>>;
}

export function getServ2Origin() {
  const preferredOrigin = resolvePreferredLkApiBaseUrl(SERV2, SERV2_FALLBACK);
  if (preferredOrigin) return preferredOrigin;

  try {
    return new URL(SERV2).origin;
  } catch {
    return SERV2;
  }
}

function shouldFallback(result: ApiResult<unknown>) {
  if (isLkIdleRequestPausedError(result.error?.raw)) return false;
  return result.status == null || result.status >= 500;
}

function isSuccessfulRequestResult(result: ApiResult<unknown>) {
  return !result.error;
}

function getRequestMethod(options: RequestOptions) {
  return String(options.method || "GET").toUpperCase();
}

function dedupeBaseUrls(values: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  values.forEach((value) => {
    const normalized = typeof value === "string" ? value.trim().replace(/\/+$/, "") : "";
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    result.push(normalized);
  });

  return result;
}

function dedupeAbsoluteUrls(values: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  values.forEach((value) => {
    const normalized = typeof value === "string" ? value.trim() : "";
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    result.push(normalized);
  });

  return result;
}

function isServ2LkReadRequest(url: string, options: RequestOptions) {
  if (url.startsWith("http")) return false;
  if (!url.startsWith("/lk/")) return false;
  return getRequestMethod(options) === "GET";
}

function createDelayedFallbackRequest<T>(
  delayMs: number,
  run: () => Promise<T>,
) {
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  let cancelled = false;
  const promise = new Promise<T>((resolve) => {
    timeoutId = setTimeout(() => {
      if (cancelled) return;
      void run().then(resolve);
    }, delayMs);
  });

  return {
    promise,
    cancel() {
      cancelled = true;
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
      }
    },
  };
}

function resolveRequestBaseUrlCandidates(url: string, options: RequestOptions) {
  const baseUrl = options.baseUrl ?? API_BASE;
  const explicitFallbackBaseUrls = Array.isArray(options.fallbackBaseUrls)
    ? options.fallbackBaseUrls
    : [];

  if (explicitFallbackBaseUrls.length > 0) {
    return dedupeBaseUrls([baseUrl, ...explicitFallbackBaseUrls]);
  }

  if (!isServ2LkReadRequest(url, options)) {
    return [baseUrl];
  }

  const serv2Candidates = resolveLkApiBaseUrlCandidates(SERV2, SERV2_FALLBACK);
  if (serv2Candidates.length <= 1) {
    return dedupeBaseUrls([baseUrl, ...serv2Candidates]);
  }

  return serv2Candidates;
}

async function requestWithBaseUrlFallback<T>(
  url: string,
  options: RequestOptions,
  baseUrls: string[],
): Promise<ApiResult<T>> {
  const [primaryBaseUrl, ...fallbackBaseUrls] = baseUrls;
  const { retries = 0 } = options;
  const runRequest = (baseUrl: string) => {
    const requestOptions = { ...options, baseUrl };
    return retries > 0
      ? withRetry(() => rawRequest<T>(url, requestOptions), { retries, nonRetryableStatuses: options.nonRetryableStatuses })
      : rawRequest<T>(url, requestOptions);
  };

  const primaryRequest = runRequest(primaryBaseUrl).then((result) => ({
    result,
    source: "primary" as const,
  }));

  if (fallbackBaseUrls.length === 0) {
    return (await primaryRequest).result;
  }

  const fallbackDelayMs = resolveLkApiFallbackTimeoutMs(options.fallbackTimeoutMs);
  const fallbackRequest = createDelayedFallbackRequest(fallbackDelayMs, async () => {
    let firstFallback: ApiResult<T> | null = null;

    for (const fallbackBaseUrl of fallbackBaseUrls) {
      const result = await runRequest(fallbackBaseUrl);
      if (!firstFallback) {
        firstFallback = result;
      }
      if (isSuccessfulRequestResult(result)) {
        return {
          result,
          source: "fallback" as const,
        };
      }
      if (!shouldFallback(result)) {
        break;
      }
    }

    return {
      result: firstFallback ?? {
        data: null,
        error: { status: null, message: "Ошибка сети" },
        status: null,
      },
      source: "fallback" as const,
    };
  });

  const firstResult = await Promise.race([primaryRequest, fallbackRequest.promise]);
  if (firstResult.source === "primary" && !shouldFallback(firstResult.result)) {
    fallbackRequest.cancel();
    return firstResult.result;
  }
  if (firstResult.source === "fallback" && isSuccessfulRequestResult(firstResult.result)) {
    return firstResult.result;
  }

  const secondResult = firstResult.source === "primary"
    ? await fallbackRequest.promise
    : await primaryRequest;

  if (isSuccessfulRequestResult(secondResult.result)) {
    return secondResult.result;
  }

  return firstResult.result;
}

async function executeRequestWithResolvedBaseUrls<T>(
  url: string,
  options: RequestOptions,
): Promise<ApiResult<T>> {
  const { retries = 0 } = options;
  const baseUrlCandidates = resolveRequestBaseUrlCandidates(url, options);
  if (baseUrlCandidates.length > 1) {
    return requestWithBaseUrlFallback<T>(url, options, baseUrlCandidates);
  }

  return retries > 0
    ? withRetry(() => rawRequest<T>(url, options), { retries, nonRetryableStatuses: options.nonRetryableStatuses })
    : rawRequest<T>(url, options);
}

async function requestAbsoluteUrlCandidates<T>(
  candidates: string[],
  options: RequestOptions = {},
): Promise<ApiResult<T>> {
  const normalizedCandidates = dedupeAbsoluteUrls(candidates);
  const [firstCandidate, ...fallbackCandidates] = normalizedCandidates;
  if (!firstCandidate) {
    return {
      data: null,
      error: { status: 400, message: "Не указан URL для запроса" },
      status: 400,
    };
  }

  const firstUrl = new URL(firstCandidate);
  const samePathAcrossCandidates = fallbackCandidates.every((candidate) => {
    try {
      const parsed = new URL(candidate);
      return parsed.pathname === firstUrl.pathname && parsed.search === firstUrl.search;
    } catch {
      return false;
    }
  });

  if (!samePathAcrossCandidates) {
    const primaryRequest = request<T>(firstCandidate, { ...options, baseUrl: undefined }).then((result) => ({
      result,
      source: "primary" as const,
    }));
    if (fallbackCandidates.length === 0) return (await primaryRequest).result;

    const fallbackDelayMs = resolveLkApiFallbackTimeoutMs(options.fallbackTimeoutMs);
    const fallbackRequest = createDelayedFallbackRequest(fallbackDelayMs, async () => {
      let firstFallback: ApiResult<T> | null = null;
      for (const candidate of fallbackCandidates) {
        const result = await request<T>(candidate, { ...options, baseUrl: undefined });
        if (!firstFallback) {
          firstFallback = result;
        }
        if (isSuccessfulRequestResult(result)) {
          return {
            result,
            source: "fallback" as const,
          };
        }
        if (!shouldFallback(result)) {
          break;
        }
      }

      return {
        result: firstFallback ?? {
          data: null,
          error: { status: null, message: "Ошибка сети" },
          status: null,
        },
        source: "fallback" as const,
      };
    });

    const firstResult = await Promise.race([primaryRequest, fallbackRequest.promise]);
    if (firstResult.source === "primary" && !shouldFallback(firstResult.result)) {
      fallbackRequest.cancel();
      return firstResult.result;
    }
    if (firstResult.source === "fallback" && isSuccessfulRequestResult(firstResult.result)) {
      return firstResult.result;
    }

    const secondResult = firstResult.source === "primary"
      ? await fallbackRequest.promise
      : await primaryRequest;

    if (isSuccessfulRequestResult(secondResult.result)) {
      return secondResult.result;
    }

    return firstResult.result;
  }

  return request<T>(`${firstUrl.pathname}${firstUrl.search}`, {
    ...options,
    baseUrl: firstUrl.origin,
    fallbackBaseUrls: fallbackCandidates.map((candidate) => new URL(candidate).origin),
  });
}

async function withRetry<T>(
  fn: () => Promise<ApiResult<T>>,
  {
    retries = 2,
    baseDelayMs = 300,
    nonRetryableStatuses = [],
  }: { retries?: number; baseDelayMs?: number; nonRetryableStatuses?: readonly number[] } = {},
): Promise<ApiResult<T>> {
  const isSuccessStatus = (status: ApiStatus) =>
    status === 304 || (typeof status === "number" && status >= 200 && status < 300);

  let attempt = 0;
  while (true) {
    try {
      const res = await fn();
      if (isLkIdleRequestPausedError(res.error?.raw) || (res.status != null && nonRetryableStatuses.includes(res.status))) {
        return res;
      }
      if (!isSuccessStatus(res.status)) {
        attempt++;
        if (attempt > retries) {
          return res;
        }
        const delay = baseDelayMs * 2 ** (attempt - 1);
        await new Promise((res) => setTimeout(res, delay));
      } else {
        return res;
      }
    } catch (err) {
      if (isLkIdleRequestPausedError(err)) {
        return {
          data: null,
          error: { status: null, message: "Данные ЛК устарели", raw: err },
          status: null,
        };
      }
      attempt++;
      if (attempt > retries) {
        return {
          data: null,
          error: { status: null, message: "Ошибка сети", raw: err },
          status: null,
        };
      }
      const delay = baseDelayMs * 2 ** (attempt - 1);
      await new Promise((res) => setTimeout(res, delay));
    }
  }
}

const vivaProfilePath = `/end-user/api/v1/${TENANT_KEY}/profile`;

async function attachCupProfileLevel(
  result: ApiResult<UserProfileType>,
  signal?: AbortSignal,
): Promise<ApiResult<UserProfileType>> {
  if (!result.data) return result;
  const response = await request<CupProfileLevelResponse>("/lk/games/ratings/me", {
    method: "GET", baseUrl: getServ2Origin() || "", auth: true, cache: "no-store", retries: 1, signal,
  });
  signal?.throwIfAborted();
  const level = cupProfileLevelFromResponse(result.data.id, response.data, response.status);
  return { ...result, data: withCupProfileLevel(result.data, level) };
}

export async function apiFetchProfile(signal?: AbortSignal, {
  clubLevel = true, identityOnly = false, onIdentity,
}: {
  clubLevel?: boolean;
  identityOnly?: boolean;
  onIdentity?: (profile: UserProfileType) => void;
} = {}): Promise<ApiResult<UserProfileType>> {
  signal?.throwIfAborted();
  const token = readAuthToken();
  const clubSession = CLUB_ON_SITE_BOOKING && token ? { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" as const } : undefined;
  const changedSession = (): ApiResult<UserProfileType> => ({
    data: null,
    error: { status: 409, message: "Сессия изменилась. Обновите профиль." },
    status: 409,
  });
  const profile = await request<UserProfileType>(vivaProfilePath, {
    ...clubSession, method: "GET", auth: true, retries: 1, signal,
  });
  if (!CLUB_ON_SITE_BOOKING && (identityOnly || onIdentity)) {
    if (token !== readAuthToken()) return changedSession();
    if (!profile.data) return profile;
    // Payment reads must not use legacy Viva values as a verified level.
    const identity = withCupProfileLevel(profile.data, cupProfileLevelFromResponse(profile.data.id, null, null));
    if (identityOnly || profile.error) return { ...profile, data: identity };
    onIdentity?.(identity);
  }
  if (!CLUB_ON_SITE_BOOKING) return attachCupProfileLevel(profile, signal);
  if (readAuthToken() !== token) return changedSession();
  if (!profile.data) return profile;
  const identity = withCupProfileLevel(profile.data, cupProfileLevelFromResponse(profile.data.id, null, null));
  if (profile.error || !clubLevel || identityOnly) return { ...profile, data: identity };
  const levels = await request<{ level: number | null; grade: string | null }>("/lk/onboarding/level", {
    ...clubSession, method: "GET", baseUrl: getServ2Origin(), auth: true, retries: 0, signal,
  });
  if (readAuthToken() !== token) return changedSession();
  // The standalone club service owns its levels. Never expose the provider's raw fields.
  const numeric = levels.data?.level;
  const grade = levels.data?.grade;
  if (levels.error || !grade || typeof numeric !== "number" || !(numeric >= 1 && numeric <= 7)) {
    return { ...profile, data: identity };
  }
  return { ...profile, data: { ...identity, level: undefined, customFields: [
    ...(identity.customFields || []),
    { id: CUSTOM_FIELD_IDS.lkPadelLevel, name: "Уровень клуба", value: [grade] },
    { id: CUSTOM_FIELD_IDS.lkPadelLevelNumeric, name: "Уровень клуба", value: [String(numeric)] },
  ] } };
}

export async function apiFetchAdmissionProfile(signal: AbortSignal) {
  const result = await apiFetchProfile(signal, { clubLevel: false });
  if (!result.data || result.error) return result;
  if (!CLUB_ON_SITE_BOOKING) return result;
  const response = await request<{ ok: boolean; items: Array<PlayerLevel & { clientId: string }> }>("/lk/games/ratings/me", {
    method: "GET", baseUrl: getServ2Origin() || "", auth: true, cache: "no-store", retries: 0, signal,
  });
  signal?.throwIfAborted();
  const row = response.data?.ok === true && response.data.items?.length === 1 ? response.data.items[0] : null;
  const valid = row?.clientId === result.data.id && row.source === "CUP_CANONICAL"
    && ((row.status === "UNRATED" && row.ratingNumeric === null && row.rating === null)
      || (row.status === "RATED" && typeof row.ratingNumeric === "number" && Number.isFinite(row.ratingNumeric) && row.ratingNumeric >= 1 && row.ratingNumeric <= 7));
  const level: PlayerLevel = valid ? row! : {
    source: "CUP_CANONICAL", status: response.status === 409 ? "CONFLICT" : "UNAVAILABLE",
    ratingNumeric: null, rating: null,
  };
  return { ...result, data: withCupProfileLevel(result.data, level) };
}

export async function apiUpdateProfile(data: UpdateProfileData) {
  const safeData: UpdateProfileData = { ...data };
  if (data.customFields) {
    const fields = data.customFields.filter((field) => !RETIRED_PROFILE_LEVEL_FIELD_IDS.has(field.id));
    if (fields.length === 0) delete safeData.customFields;
    else safeData.customFields = fields;
  }
  const result = await request<UserProfileType>(vivaProfilePath, {
    method: "PATCH",
    auth: true,
    retries: 1,
    body: JSON.stringify(safeData),
  });
  if (!result.data) return result;
  const level = cupProfileLevelFromResponse(result.data.id, null, null);
  return { ...result, data: withCupProfileLevel(result.data, level) };
}

// A profile form may stay open while the session changes in another tab.
export async function apiSaveVivaRegistrationName(
  profileId: string,
  names: Pick<UpdateProfileData, "firstName" | "lastName">,
) {
  const token = readAuthToken();
  if (!token) return false;

  const options = { auth: true, retries: 0, cache: "no-store" as const, headers: { Authorization: `Bearer ${token}` } };
  const { data: current } = await request<UserProfileType>(vivaProfilePath, options);
  if (current?.id !== profileId || readAuthToken() !== token) return false;
  if (current.firstName?.trim() && current.lastName?.trim()) return true;
  if (current.isNewClient !== true) return false;

  const updated = await request<UserProfileType>(vivaProfilePath, {
    ...options,
    method: "PATCH",
    body: JSON.stringify({
      email: current.email,
      firstName: current.firstName?.trim() ? current.firstName : names.firstName,
      lastName: current.lastName?.trim() ? current.lastName : names.lastName,
      middleName: current.middleName,
      photo: current.photo,
      sex: current.sex,
      birthDate: current.birthDate,
    }),
  });
  return !updated.error;
}

export interface OnboardingLevelPayload {
  clientId: string;
  phone?: string | null;
  levelLetter: string;
  levelNumeric: string | number;
  source?: string | null;
  gameId?: string | null;
  playerName?: string | null;
  previousRating?: number | string | null;
  nextRating?: number | string | null;
  confirmedAt?: string | null;
  changedById?: string | null;
  changedByName?: string | null;
  changedByPhone?: string | null;
  eventId?: string | null;
}

export async function apiSaveOnboardingLevel(payload: OnboardingLevelPayload) {
  const session = readAuthToken();
  const sessionCurrent = () => !!session && session === readAuthToken();
  const serv2Origin = (getServ2Origin() || "").trim();
  const onboardingUrl = serv2Origin
    ? `${serv2Origin.replace(/\/+$/, "")}/lk/onboarding/level`
    : "/lk/onboarding/level";

  const result = await request<{ ok?: boolean; success?: boolean; message?: string; error?: string; level?: number; grade?: string; items?: Array<PlayerLevel & { clientId: string }> }>(onboardingUrl, {
    method: "POST",
    auth: true,
    sessionCurrent,
    // A busy worker holds the same lock for much longer than the retry delay.
    // Keep retries for transient transport errors, never replay a rejected form.
    retries: payload.source === "tournament_start" ? 0 : 1,
    nonRetryableStatuses: !CLUB_ON_SITE_BOOKING && !payload.source ? [400, 401, 403, 409, 422, 503] : [],
    body: JSON.stringify(payload),
  });

  if (!sessionCurrent()) {
    return { data: null, error: { status: 401, message: "Сеанс изменился" }, status: 401 as ApiStatus };
  }
  if (
    !result.error
    && isRecord(result.data)
    && (
      result.data.ok === false
      || result.data.success === false
    )
  ) {
    return {
      data: result.data,
      error: {
        status: result.status,
        message:
          pickString(result.data, ["message", "error", "error_description"])
          || "Не удалось сохранить уровень",
        raw: result.data,
      },
      status: result.status,
    };
  }

  return result;
}

export async function apiUpdateCustomFields(profile: UserProfileType, customFields: CustomField[]) {
  const customFieldValues: CustomFieldValue[] = customFields.map((field) => ({
    id: field.id,
    value: field.value ?? [],
  }));
  return apiUpdateProfile({
    email: profile.email ?? null,
    firstName: profile.firstName ?? null,
    lastName: profile.lastName ?? null,
    middleName: profile.middleName ?? null,
    photo: profile.photo ?? null,
    sex: profile.sex ?? "U",
    customFields: customFieldValues,
  });
}

export async function apiUploadProfilePhoto(file: File) {
  const formData = new FormData();
  formData.append("file", file);
  return request<string>(
    `${API_BASE}/end-user/api/v1/${TENANT_KEY}/profile/photo`,
    {
      method: "PUT",
      auth: true,
      retries: 1,
      body: formData,
    },
  );
}

export async function apiFetchBookings(
  includeCanceled: boolean,
  options: {
    size?: number;
    fresh?: boolean;
    sessionCurrent?: () => boolean;
    page?: number;
  } = {},
) {
  const size = Number.isFinite(options.size)
    ? Math.max(1, Math.min(1000, Math.floor(options.size as number)))
    : 1000;
  const url = includeCanceled
    ? `/end-user/api/v2/${TENANT_KEY}/bookings/history?includeCanceled=true&size=${size}`
    : `/end-user/api/v2/${TENANT_KEY}/bookings?size=${size}`;

  const page = Number.isSafeInteger(options.page) && Number(options.page) > 0 ? `&page=${options.page}` : "";
  return request<BookingsResponse>(url + page, {
    method: "GET",
    auth: true,
    retries: 1,
    sessionCurrent: options.sessionCurrent,
    ...(options.fresh ? { cache: "no-store" as RequestCache } : {}),
  });
}

export interface SubscriptionDailyLimitBookingsResponse {
  content: Booking[];
}

export async function apiFetchSubscriptionDailyLimitBookings(
  options: {
    size?: number;
  } = {},
): Promise<ApiResult<SubscriptionDailyLimitBookingsResponse>> {
  const [activeResult, historyResult] = await Promise.all([
    apiFetchBookings(false, options),
    apiFetchBookings(true, options),
  ]);
  const failedResult = activeResult.error
    ? { source: "active", result: activeResult }
    : historyResult.error
      ? { source: "history", result: historyResult }
      : null;
  if (failedResult) {
    return {
      data: null,
      error: {
        status: failedResult.result.error?.status ?? failedResult.result.status,
        message: "Не удалось загрузить все записи для проверки дневного лимита",
        raw: {
          source: failedResult.source,
          cause: failedResult.result.error?.raw ?? failedResult.result.error,
        },
      },
      status: failedResult.result.status,
    };
  }

  const mergedById = new Map<string, Booking>();
  const withoutId: Booking[] = [];
  [
    ...(activeResult.data?.content ?? []),
    ...(historyResult.data?.content ?? []),
  ].forEach((booking) => {
    const id = String(booking?.id || "").trim();
    if (!id) {
      withoutId.push(booking);
      return;
    }
    const previous = mergedById.get(id);
    mergedById.set(id, previous ? { ...previous, ...booking } : booking);
  });
  const content = [...mergedById.values(), ...withoutId];

  return {
    data: { content },
    error: null,
    status: historyResult.status ?? activeResult.status,
  };
}

export async function apiVerifyBookingCancellation(
  bookingIdRaw: string,
  options: {
    attempts?: number;
    delayMs?: number;
    sessionCurrent?: () => boolean;
  } = {},
): Promise<ApiResult<BookingCancellationVerification>> {
  const bookingId = bookingIdRaw.trim();
  if (nativeSubscriptionCancellationVerified(bookingId, readAuthToken())) return { data: { bookingId, state: "cancelled" as const,
    record: { id: bookingId, isCancelled: true } }, error: null, status: 200 };
  if (!bookingId) {
    return {
      data: null,
      error: {
        status: 400,
        message: "Не указана запись для проверки отмены",
      },
      status: 400,
    };
  }

  const attempts = Number.isFinite(options.attempts)
    ? Math.max(1, Math.min(5, Math.floor(options.attempts as number)))
    : 4;
  const delayMs = Number.isFinite(options.delayMs)
    ? Math.max(0, Math.min(2000, Math.floor(options.delayMs as number)))
    : 350;
  let lastVerification: BookingCancellationVerification | null = null;
  let lastStatus: ApiStatus = null;
  let lastError: ApiError | null = null;

  const readComplete = async (history: boolean): Promise<ApiResult<BookingsResponse>> => {
    const first = await apiFetchBookings(history, { size: 1000, sessionCurrent: options.sessionCurrent, fresh: true });
    if (first.error || !first.data) return first;
    const validRows = (v: Booking[]) => Array.isArray(v)
      && v.every(row => row && typeof row.id === "string" && row.id.trim());
    const pages = first.data.totalPages;
    if (!Number.isSafeInteger(pages) || pages < 0 || pages > 20 || !validRows(first.data.content)
      || first.data.pageable?.pageNumber > 0) return {
      data: null, status: 503, error: { status: 503, message: "Не удалось полностью проверить записи" },
    };
    const content = [...first.data.content];
    for (let page = 1; page < pages; page++) {
      const next = await apiFetchBookings(history, { size: 1000, sessionCurrent: options.sessionCurrent, fresh: true, page });
      if (next.error || !next.data) return next;
      if (next.data.totalPages !== pages || !validRows(next.data.content)
        || next.data.pageable?.pageNumber !== page) return { data: null, status: 409,
        error: { status: 409, message: "Список записей изменился во время проверки. Обновите его." } };
      content.push(...next.data.content);
    }
    if (new Set(content.map(row => row.id)).size !== content.length
      || (Number.isSafeInteger(first.data.totalElements) && first.data.totalElements !== content.length)) {
      return { data: null, status: 503, error: { status: 503, message: "Не удалось полностью проверить записи" } };
    }
    return { ...first, data: { ...first.data, content } };
  };

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const [activeResult, historyResult] = await Promise.all([
      readComplete(false),
      readComplete(true),
    ]);
    lastStatus = historyResult.status ?? activeResult.status;
    lastError = historyResult.error || activeResult.error;
    lastVerification = lastError ? { bookingId, state: "unverified", record: null,
      reason: "INCOMPLETE_EVIDENCE" } : resolveBookingCancellationVerification(
      bookingId,
      (activeResult.data?.content ?? []) as BookingCancellationVerificationRecord[],
      (historyResult.data?.content ?? []) as BookingCancellationVerificationRecord[],
    );

    if (lastVerification.state === "cancelled") {
      return {
        data: lastVerification,
        error: null,
        status: lastStatus,
      };
    }

    if (attempt < attempts - 1 && delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs * (attempt + 1)));
    }
  }

  const activeBooking = lastVerification?.state === "active";
  return {
    data: lastVerification,
    error: {
      status: activeBooking ? 409 : (lastError?.status ?? lastStatus ?? 409),
      message: activeBooking
        ? "Отмена пока не подтверждена: запись остаётся активной. Обновите список записей перед дальнейшими действиями."
        : "Не удалось подтвердить отмену записи. Обновите статус; повторная отмена пока не требуется.",
      raw: {
        verification: lastVerification,
        cause: lastError?.raw ?? null,
      },
    },
    status: activeBooking ? 409 : (lastError?.status ?? lastStatus ?? 409),
  };
}

export async function apiFetchBookingCancellationOptions(bookingId: string) {
  return request<BookingCancellationOptionsResponse>(
    `/end-user/api/v1/${TENANT_KEY}/bookings/${encodeURIComponent(bookingId)}/cancel`,
    {
      method: "GET",
      auth: true,
      retries: 1,
    },
  );
}

function isAlreadyCancelledBookingResponse(
  statusCode: number | null | undefined,
  payload: unknown,
): boolean {
  if (statusCode == null || ![400, 409, 422].includes(statusCode)) return false;
  const text = JSON.stringify(payload || {}).toLowerCase();
  return (
    (text.includes("already") && text.includes("cancel"))
    || text.includes("уже отмен")
  );
}

export async function apiCancelBooking(
  bookingId: string,
  actionOrRefundMethod?: BookingCancellationAction | BookingCancellationRefundMethod | null,
) {
  const method = typeof actionOrRefundMethod === "string" ? actionOrRefundMethod : actionOrRefundMethod?.refundMethod;
  if (method === "SERVICE") {
    const baseUrlCandidates = resolveLkApiBaseUrlCandidates(SERV2, SERV2_FALLBACK);
    const operationId = nativeCancellationRequestId(bookingId);
    if (!operationId) return { data: null, status: 503,
      error: { status: 503, message: "Не удалось подготовить отмену. Обновите страницу." } };
    const result = await pollNativeSubscriptionCancellation(bookingId, () => request<unknown>(
      `/lk/subscription-bookings?operationId=${encodeURIComponent(operationId)}`, {
        method: "POST", auth: true, retries: 0, baseUrl: baseUrlCandidates[0] || getServ2Origin(),
        fallbackBaseUrls: baseUrlCandidates.slice(1), body: JSON.stringify({ action: "cancel-free", bookingId }),
      }), { session: readAuthToken });
    const state = result.data && typeof result.data === "object" ? (result.data as { state?: string }).state : null;
    // Only an explicit, actor-bound out-of-contour reply permits the legacy DELETE.
    if (result.error || state !== "NOT_MANAGED") return result;
  }
  const payload = typeof actionOrRefundMethod === "string"
    ? buildBookingCancellationPayloadForRefundMethod(actionOrRefundMethod)
    : actionOrRefundMethod
      ? buildBookingCancellationPayload(actionOrRefundMethod)
      : null;
  return request<unknown>(`/end-user/api/v1/${TENANT_KEY}/bookings/${encodeURIComponent(bookingId)}`, {
    method: "DELETE",
    auth: true,
    retries: 0,
    ...(payload ? { body: JSON.stringify(payload) } : {}),
  });
}

export interface SubscriptionBookingReleaseResponse {
  ok: boolean;
  state: "RELEASED" | "PENDING_CONFIRMATION";
  operationId: string;
  bookingId: string;
  details?: Record<string, unknown> | null;
  message?: string;
}

function buildSubscriptionBookingReleaseOperationId(bookingId: string) {
  const normalized = bookingId.trim().replace(/[^A-Za-z0-9._:-]+/g, "-");
  return `lk-subscription-release:${normalized}`.slice(0, 200);
}

export async function apiReleaseSubscriptionBookingClaim(
  bookingIdRaw: string,
  sessionCurrent?: () => boolean,
): Promise<ApiResult<SubscriptionBookingReleaseResponse>> {
  const bookingId = bookingIdRaw.trim();
  const verifiedCancellation = nativeSubscriptionCancellationVerified(bookingId, readAuthToken());
  if (verifiedCancellation) return { data: verifiedCancellation, error: null, status: 200 };
  if (!bookingId) {
    return {
      data: null,
      error: { status: 400, message: "Не указана запись для освобождения дневного лимита" },
      status: 400,
    };
  }
  const baseUrlCandidates = resolveLkApiBaseUrlCandidates(SERV2, SERV2_FALLBACK);
  const baseUrl = baseUrlCandidates[0] || getServ2Origin();
  const operationId = buildSubscriptionBookingReleaseOperationId(bookingId);
  return request<SubscriptionBookingReleaseResponse>(
    `/lk/subscription-bookings?operationId=${encodeURIComponent(operationId)}`,
    {
      method: "POST",
      auth: true,
      sessionCurrent,
      retries: 1,
      baseUrl,
      fallbackBaseUrls: baseUrlCandidates.slice(1),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "release", bookingId }),
    },
  );
}

export async function apiCancelPadelSelfRemovalBookings(
  bookingIdsRaw: string[],
  options: {
    preferredRefundMethod?: BookingCancellationRefundMethod | null;
  } = {},
) {
  const bookingIds = Array.from(new Set(
    bookingIdsRaw
      .map((item) => item.trim())
      .filter(Boolean),
  ));

  const trace: PadelSelfRemovalCancellationTraceEntry[] = [];
  const bookingSuccess: string[] = [];
  const bookingFailed: string[] = [];
  const alreadyAbsent: string[] = [];
  const statusByBookingId: Record<string, PadelSelfRemovalCancellationStatus> = {};

  const pushTrace = (entry: Omit<PadelSelfRemovalCancellationTraceEntry, "at">) => {
    trace.push({
      at: new Date().toISOString(),
      ...entry,
    });
  };

  const verifyCancelled = async (
    bookingId: string,
    context: {
      actionId?: string | null;
      sourceStatusCode?: number | null;
    } = {},
  ) => {
    const verification = await apiVerifyBookingCancellation(bookingId);
    if (!verification.error && verification.data?.state === "cancelled") {
      if (context.actionId === "subscription") {
        const releaseResult = await apiReleaseSubscriptionBookingClaim(bookingId);
        if (releaseResult.error || releaseResult.data?.state !== "RELEASED") {
          statusByBookingId[bookingId] = "needs_verification";
          pushTrace({
            step: "subscription_daily_claim_release_failed",
            bookingId,
            statusCode: releaseResult.status,
            actionId: context.actionId,
            response: releaseResult.error?.raw ?? releaseResult.data ?? null,
          });
          return false;
        }
        pushTrace({
          step: "subscription_daily_claim_released",
          bookingId,
          statusCode: releaseResult.status,
          actionId: context.actionId,
        });
      }
      pushTrace({
        step: "cancel_booking_verified",
        bookingId,
        statusCode: verification.status,
        actionId: context.actionId || null,
      });
      return true;
    }
    statusByBookingId[bookingId] = "needs_verification";
    pushTrace({
      step: verification.data?.state === "active"
        ? "cancel_booking_still_active"
        : "cancel_booking_unverified",
      bookingId,
      statusCode: verification.status ?? context.sourceStatusCode ?? null,
      actionId: context.actionId || null,
      response: verification.error?.raw ?? null,
    });
    return false;
  };

  for (const bookingId of bookingIds) {
    const cancellationOptionsResult = await apiFetchBookingCancellationOptions(bookingId);
    if (cancellationOptionsResult.error || !cancellationOptionsResult.data) {
      const mayAlreadyBeCancelled = cancellationOptionsResult.status === 404
        || isAlreadyCancelledBookingResponse(
        cancellationOptionsResult.status,
        cancellationOptionsResult.error?.raw,
      );
      if (mayAlreadyBeCancelled && await verifyCancelled(bookingId, {
        sourceStatusCode: cancellationOptionsResult.status,
      })) {
        alreadyAbsent.push(bookingId);
        statusByBookingId[bookingId] = "already_absent_in_viva";
        pushTrace({
          step: "cancel_options_verified_absent",
          bookingId,
          statusCode: cancellationOptionsResult.status,
          response: cancellationOptionsResult.error?.raw ?? null,
        });
        continue;
      }

      bookingFailed.push(bookingId);
      pushTrace({
        step: "cancel_options_failed",
        bookingId,
        statusCode: cancellationOptionsResult.status,
        response: cancellationOptionsResult.error?.raw ?? null,
      });
      continue;
    }

    const plan = resolveBookingCancellationPlan(cancellationOptionsResult.data);
    const action = pickAutomaticBookingCancellationAction(plan, options.preferredRefundMethod);
    if (!action) {
      bookingFailed.push(bookingId);
      pushTrace({
        step: "cancel_action_unsupported",
        bookingId,
        statusCode: cancellationOptionsResult.status,
        response: { unsupportedReason: plan.unsupportedReason || null },
      });
      continue;
    }

    pushTrace({
      step: "cancel_action_selected",
      bookingId,
      statusCode: cancellationOptionsResult.status,
      actionId: action.id,
    });

    const cancelResult = await apiCancelBooking(bookingId, action);
    if (!cancelResult.error) {
      pushTrace({
        step: "cancel_booking_success",
        bookingId,
        statusCode: cancelResult.status,
        actionId: action.id,
      });
      if (!await verifyCancelled(bookingId, {
        actionId: action.id,
        sourceStatusCode: cancelResult.status,
      })) {
        bookingFailed.push(bookingId);
        continue;
      }
      bookingSuccess.push(bookingId);
      statusByBookingId[bookingId] = "cancelled_in_viva";
      continue;
    }

    const mayAlreadyBeCancelled = cancelResult.status === 404
      || isAlreadyCancelledBookingResponse(cancelResult.status, cancelResult.error?.raw);
    if (mayAlreadyBeCancelled && await verifyCancelled(bookingId, {
      actionId: action.id,
      sourceStatusCode: cancelResult.status,
    })) {
      alreadyAbsent.push(bookingId);
      statusByBookingId[bookingId] = "already_absent_in_viva";
      pushTrace({
        step: "cancel_booking_verified_absent",
        bookingId,
        statusCode: cancelResult.status,
        actionId: action.id,
        response: cancelResult.error?.raw ?? null,
      });
      continue;
    }

    bookingFailed.push(bookingId);
    pushTrace({
      step: "cancel_booking_failed",
      bookingId,
      statusCode: cancelResult.status,
      actionId: action.id,
      response: cancelResult.error?.raw ?? null,
    });
  }

  const summary: PadelSelfRemovalCancellationSummary = {
    ok: bookingFailed.length === 0,
    bookingIds,
    bookingSuccess,
    bookingFailed,
    alreadyAbsent,
    withVivaErrors: bookingFailed.length > 0,
    statusByBookingId,
    trace,
    finishedAt: new Date().toISOString(),
  };

  return {
    data: summary,
    error: bookingFailed.length > 0
      ? {
          status: 409,
          message: "Не удалось завершить отмену всех записей Viva",
          raw: summary,
        }
      : null,
    status: bookingFailed.length > 0 ? 409 : 200,
  } satisfies ApiResult<PadelSelfRemovalCancellationSummary>;
}

export interface SubscriptionFetchOptions {
  includeFinished?: boolean;
  page?: number;
  size?: number;
  sort?: string[];
  fresh?: boolean;
  snapshotOnly?: boolean;
}

export async function apiFetchSubscriptions(options: SubscriptionFetchOptions = {}) {
  const query = new URLSearchParams();
  if (options.includeFinished) query.set("includeFinished", "true");
  if (typeof options.page === "number") query.set("page", String(options.page));
  if (typeof options.size === "number") query.set("size", String(options.size));
  (options.sort || []).forEach((sort) => {
    const value = sort.trim();
    if (value) query.append("sort", value);
  });

  const suffix = query.toString() ? `?${query.toString()}` : "";
  const url = `${API_BASE}/end-user/api/v1/${TENANT_KEY}/subscriptions${suffix}`;
  if (options.fresh) {
    return request<SubscriptionResponse>(url, { method: "GET", auth: true, retries: 1, cache: "no-store" });
  }
  return readSubscriptionSnapshot<SubscriptionResponse>({
    key: JSON.stringify(["list", url, SERV2, SERV2_FALLBACK, IS_DEV_RELEASE_CHANNEL]),
    snapshotOnly: options.snapshotOnly,
    token: readAuthToken(),
    currentToken: readAuthToken,
    sanitize: sanitizeSubscriptionSnapshot,
    load: () => request<SubscriptionResponse>(url, { method: "GET", auth: true, retries: 1 }),
  });
}

export async function apiFetchExercisesByDate(
  date: string,
  options: {
    includePast?: boolean;
  } = {},
) {
  const query = new URLSearchParams({ date });
  if (options.includePast) {
    query.set("includePast", "true");
    query.set("past", "true");
    if (!IS_DEV_RELEASE_CHANNEL) {
      query.set("_ts", String(Date.now()));
    }
  }

  return request<Exercise[]>(
    `${API_BASE}/end-user/api/v1/${TENANT_KEY}/exercises?${query.toString()}`,
    {
      method: "GET",
      auth: true,
      retries: 1,
      ...(IS_DEV_RELEASE_CHANNEL
        ? {
            cacheTtlMs: DEV_EXERCISES_CACHE_TTL_MS,
            dedupe: true,
          }
        : {
            cache: "no-store" as RequestCache,
          }),
    },
  );
}

export async function apiFetchExerciseById(exerciseId: string) {
  const normalizedExerciseId = exerciseId.trim();
  if (!normalizedExerciseId) {
    return {
      data: null,
      error: { status: 400, message: "Не указан exerciseId" },
      status: 400,
    } satisfies ApiResult<Exercise>;
  }

  return request<Exercise>(
    `${API_BASE}/end-user/api/v1/${TENANT_KEY}/exercises/${encodeURIComponent(normalizedExerciseId)}`,
    {
      method: "GET",
      auth: true,
      retries: 1,
      ...(IS_DEV_RELEASE_CHANNEL
        ? {
            cacheTtlMs: DEV_EXERCISES_CACHE_TTL_MS,
            dedupe: true,
          }
        : {
            cache: "no-store" as RequestCache,
          }),
    },
  );
}

export function resolveExerciseCancellationState(exercise: Exercise | null | undefined): boolean | null {
  if (!exercise) return null;
  if (exercise.isCancelled === true || exercise.cancelled === true || exercise.canceled === true) return true;
  if (exercise.archived === true) return true;

  const status = String(exercise.status ?? exercise.state ?? "").trim().toUpperCase();
  if (status) {
    if (
      status.includes("CANCEL")
      || status.includes("DELETE")
      || status.includes("ARCHIVE")
      || status.includes("VOID")
    ) {
      return true;
    }
    if (
      status.includes("ACTIVE")
      || status.includes("OPEN")
      || status.includes("AVAILABLE")
      || status.includes("SCHEDULE")
      || status.includes("PUBLISHED")
    ) {
      return false;
    }
  }

  return exercise.id && exercise.timeFrom && exercise.timeTo ? false : null;
}

function extractExercisesResponse(data: unknown): Exercise[] {
  if (Array.isArray(data)) {
    return data as Exercise[];
  }
  if (isRecord(data) && Array.isArray(data.content)) {
    return data.content as Exercise[];
  }
  return [];
}

function extractExercisesTotalPages(data: unknown): number {
  if (!isRecord(data)) return 1;
  const totalPages = Number(data.totalPages);
  return Number.isInteger(totalPages) && totalPages > 1 ? totalPages : 1;
}

export async function apiFetchExercisesByPeriod(
  dateFrom: string,
  dateTo: string,
  options: {
    size?: number;
    fetchAllPages?: boolean;
    signal?: AbortSignal;
    retries?: number;
  } = {},
): Promise<ApiResult<Exercise[]>> {
  const fetchPage = (page: number) => {
    const query = new URLSearchParams({
      dateFrom,
      dateTo,
      size: String(options.size ?? 5000),
    });
    if (options.fetchAllPages) query.set("page", String(page));

    return request<unknown>(
      `${API_BASE}/end-user/api/v1/${TENANT_KEY}/exercises/period?${query.toString()}`,
      {
        method: "GET",
        auth: true,
        retries: options.retries ?? 1,
        signal: options.signal,
        ...(IS_DEV_RELEASE_CHANNEL
          ? {
              cacheTtlMs: DEV_EXERCISES_CACHE_TTL_MS,
              dedupe: true,
            }
          : {
              cache: "no-store" as RequestCache,
            }),
      },
    );
  };

  const result = await fetchPage(0);

  if (result.error) {
    return {
      data: null,
      error: result.error,
      status: result.status,
    };
  }

  const firstPage = extractExercisesResponse(result.data);
  if (!options.fetchAllPages) {
    return {
      data: firstPage,
      error: null,
      status: result.status,
    };
  }

  const totalPages = extractExercisesTotalPages(result.data);
  const remainingResults = totalPages > 1
    ? await Promise.all(Array.from({ length: totalPages - 1 }, (_, index) => fetchPage(index + 1)))
    : [];
  const failedResult = remainingResults.find((pageResult) => pageResult.error);
  if (failedResult?.error) {
    return {
      data: null,
      error: failedResult.error,
      status: failedResult.status,
    };
  }

  const exercisesById = new Map<string, Exercise>();
  [firstPage, ...remainingResults.map((pageResult) => extractExercisesResponse(pageResult.data))]
    .flat()
    .forEach((exercise) => exercisesById.set(exercise.id, exercise));

  return {
    data: Array.from(exercisesById.values()),
    error: null,
    status: result.status,
  };
}

function formatExerciseQueryDate(value: Date) {
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, "0");
  const day = String(value.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function shiftExerciseQueryDate(date: string, days: number) {
  const parsed = new Date(`${date}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return null;
  parsed.setDate(parsed.getDate() + days);
  return formatExerciseQueryDate(parsed);
}

function getExerciseResponseDateKey(exercise: Pick<Exercise, "timeFrom"> | null | undefined) {
  if (!exercise?.timeFrom) return null;
  const parsed = new Date(exercise.timeFrom);
  if (Number.isNaN(parsed.getTime())) return null;
  return formatExerciseQueryDate(parsed);
}

function mergeExercisesForDate(exerciseGroups: Array<Exercise[] | null | undefined>, date: string) {
  const merged = new Map<string, Exercise>();

  exerciseGroups.forEach((group) => {
    (group ?? []).forEach((exercise) => {
      const id = String(exercise?.id || "").trim();
      if (!id || getExerciseResponseDateKey(exercise) !== date) return;
      merged.set(id, exercise);
    });
  });

  return Array.from(merged.values()).sort((left, right) => {
    const leftTs = Date.parse(left.timeFrom || "");
    const rightTs = Date.parse(right.timeFrom || "");
    const safeLeftTs = Number.isFinite(leftTs) ? leftTs : 0;
    const safeRightTs = Number.isFinite(rightTs) ? rightTs : 0;
    return safeLeftTs - safeRightTs;
  });
}

export async function apiFetchExercisesByVisibleDate(
  date: string,
  options: {
    includePast?: boolean;
    includeAdjacentDays?: boolean;
  } = {},
): Promise<ApiResult<Exercise[]>> {
  const primaryResult = await apiFetchExercisesByDate(date, { includePast: options.includePast });
  if (!options.includeAdjacentDays) {
    return primaryResult;
  }

  const previousDate = shiftExerciseQueryDate(date, -1);
  const nextDate = shiftExerciseQueryDate(date, 1);

  if (!previousDate || !nextDate) {
    return primaryResult;
  }

  // Work around backend day-boundary issues around the selected day with one range query.
  const periodResult = await apiFetchExercisesByPeriod(previousDate, nextDate, { size: 5000 });
  if (periodResult.error && primaryResult.error) {
    return {
      data: null,
      error: primaryResult.error,
      status: primaryResult.status,
    };
  }

  const mergedData = mergeExercisesForDate(
    [periodResult.data ?? [], primaryResult.data ?? []],
    date,
  );

  return {
    data: mergedData,
    error: null,
    status: periodResult.status || primaryResult.status,
  };
}

export async function apiFetchExerciseBookings(exerciseId: string, options: { fresh?: boolean } = {}) {
  return request<ExerciseBooking[]>(
    `${API_BASE}/end-user/api/v1/${TENANT_KEY}/exercises/${exerciseId}/bookings`,
    {
      method: "GET",
      auth: true,
      retries: 1,
      ...(options.fresh ? { cache: "no-store" as RequestCache } : {}),
    },
  );
}

function isPhoneLikeRatingValue(value: unknown): boolean {
  if (typeof value !== "string" && typeof value !== "number") return false;
  const digits = String(value).replace(/\D/g, "");
  return digits.length >= 10;
}

function sanitizeTournamentParticipantBooking(booking: ExerciseBooking): ExerciseBooking {
  const ratingSource = String(booking.ratingSource || "").trim().toLowerCase();
  const shouldDropRating = ratingSource === "phone" || isPhoneLikeRatingValue(booking.rating);

  return {
    ...booking,
    rating: shouldDropRating ? undefined : booking.rating,
    ratingSource: shouldDropRating ? undefined : booking.ratingSource,
    client: booking.client
      ? {
          ...booking.client,
          phone: undefined,
        }
      : booking.client,
  };
}

function sanitizeTournamentParticipantsPayload<T>(payload: T): T {
  if (Array.isArray(payload)) {
    return payload.map((item) => (
      isRecord(item)
        ? sanitizeTournamentParticipantBooking(item as unknown as ExerciseBooking)
        : item
    )) as T;
  }

  if (!isRecord(payload)) return payload;

  const keys = ["payload", "content", "data", "result", "items", "records", "participants", "bookings"];
  let nextPayload: Record<string, unknown> | null = null;

  keys.forEach((key) => {
    const value = payload[key];
    if (!Array.isArray(value)) return;
    if (!nextPayload) nextPayload = { ...payload };
    nextPayload[key] = value.map((item) => (
      isRecord(item)
        ? sanitizeTournamentParticipantBooking(item as unknown as ExerciseBooking)
        : item
    ));
  });

  return (nextPayload ?? payload) as T;
}

const readTournamentParticipants = createTournamentParticipantReader<ExerciseBooking[]>();

export async function apiFetchTournamentParticipants(
  exerciseId: string,
  options: {
    sanitize?: boolean;
    auth?: boolean;
    retries?: number;
    signal?: AbortSignal;
    fresh?: boolean;
  } = {},
) {
  const base = getServ2Origin();
  const url = `${base}/lk/tournaments/participants?exerciseId=${encodeURIComponent(exerciseId)}`;
  const auth = options.auth ?? true;
  // Raw reads also serve booking mutation verification: preserve their fresh-read path.
  const result = options.sanitize === false
    ? await request<ExerciseBooking[]>(url, {
      method: "GET",
      auth,
      retries: options.retries ?? 1,
      signal: options.signal,
    })
    : await (() => {
      const session = auth ? readAuthToken() : null;
      return readTournamentParticipants({
        key: JSON.stringify([base, exerciseId, auth, session]),
        signal: options.signal,
        fresh: options.fresh,
        isCurrentSession: () => !auth || readAuthToken() === session,
        // This leaf owns its three busy-key retries. Generic retries would multiply
        // attempts and retry unrelated rate limits; retries:0 callers still get recovery.
        run: (signal) => request<ExerciseBooking[]>(url, { method: "GET", auth, retries: 0, signal }),
      });
    })();
  return {
    ...result,
    data: result.data && options.sanitize !== false
      ? sanitizeTournamentParticipantsPayload(result.data)
      : result.data,
  };
}

export type TournamentParticipantsRefreshReason =
  | "refreshed"
  | "cooldown"
  | "in_progress"
  | "overload"
  | "unavailable"
  | "stale_if_error";

export interface TournamentParticipantsRefreshResult {
  refreshed: boolean;
  reason: TournamentParticipantsRefreshReason;
  exerciseId: string;
  participants: ExerciseBooking[];
  refreshedAt: string | null;
  retryAfterMs: number | null;
}

const TOURNAMENT_PARTICIPANTS_REFRESH_REASONS = new Set<TournamentParticipantsRefreshReason>([
  "refreshed",
  "cooldown",
  "in_progress",
  "overload",
  "unavailable",
  "stale_if_error",
]);

export async function apiRefreshTournamentParticipants(
  exerciseId: string,
  options: {
    signal?: AbortSignal;
  } = {},
) {
  const normalizedExerciseId = String(exerciseId || "").trim();
  const base = getServ2Origin();
  const result = await request<unknown>(
    `${base}/lk/tournaments/participants/refresh?exerciseId=${encodeURIComponent(normalizedExerciseId)}`,
    {
      method: "POST",
      auth: true,
      retries: 1,
      signal: options.signal,
      body: JSON.stringify({ exerciseId: normalizedExerciseId }),
    },
  );
  const payload = isRecord(result.data) ? result.data : null;
  const reasonValue = String(payload?.reason ?? "").trim() as TournamentParticipantsRefreshReason;
  const reason = TOURNAMENT_PARTICIPANTS_REFRESH_REASONS.has(reasonValue)
    ? reasonValue
    : "unavailable";
  const participants = Array.isArray(payload?.participants)
    ? payload.participants as ExerciseBooking[]
    : [];

  return {
    ...result,
    data: payload
      ? {
          refreshed: payload.refreshed === true,
          reason,
          exerciseId: String(payload.exerciseId ?? normalizedExerciseId).trim(),
          participants: sanitizeTournamentParticipantsPayload(participants),
          refreshedAt: pickString(payload, ["refreshedAt"]),
          retryAfterMs: pickNumber(payload, ["retryAfterMs"]),
        } satisfies TournamentParticipantsRefreshResult
      : null,
  };
}

function normalizeTournamentHistoryParticipant(
  value: unknown,
  index: number,
): TournamentHistoryParticipant | null {
  if (!isRecord(value)) return null;

  const firstName = pickString(value, ["firstName", "name"]);
  const lastName = pickString(value, ["lastName", "surname"]);
  const displayName = pickString(value, ["displayName", "fullName", "title"]);
  const composedName = [firstName, lastName].filter(Boolean).join(" ").trim();
  const name = displayName || composedName || `Участник ${index + 1}`;
  const rating = pickString(value, ["rating", "level", "grade"]);

  return {
    id: pickString(value, ["id", "clientId", "userId", "uuid"]),
    name,
    phone: pickString(value, ["phone", "phoneNumber", "mobile"]),
    photo: pickString(value, ["photo", "avatar", "imageUrl"]),
    rating: isPhoneLikeRatingValue(rating) ? null : rating,
    spot: pickNumber(value, ["spot", "placeNumber", "position"]),
    isCancelled: toBoolean(value.isCancelled) ?? undefined,
  };
}

function normalizeTournamentGenderLabel(value: string | null): string | null {
  const normalized = value?.trim();
  if (!normalized) return null;

  const lowered = normalized.toLowerCase();
  if (["women", "female", "girls", "ladies"].includes(lowered)) return "Женщины";
  if (["men", "male", "boys"].includes(lowered)) return "Мужчины";
  if (["mixed", "mix", "mixt", "микст"].includes(lowered)) return "Микст";
  if (["common", "open", "all", "general"].includes(lowered)) return "Общий";
  return normalized;
}

function normalizeTournamentHistoryRecord(value: unknown): TournamentHistoryRecord | null {
  if (!isRecord(value)) return null;

  const fprFinalTable = readFprFinalTable(value);
  const tournamentId = fprFinalTable?.sourceExerciseId ?? pickString(value, ["tournamentId", "exerciseId", "id"]);
  if (!tournamentId) return null;

  const paramsPayload = isRecord(value.params) ? value.params : null;
  const summaryPayload = isRecord(value.summary) ? value.summary : null;
  const organizerPayload = isRecord(value.organizer) ? value.organizer : null;
  const totalsPayload = isRecord(value.totals)
    ? (value.totals as AmericanoResultsResponse["totals"])
    : null;
  const playerLogsPayload = isRecord(value.playerLogs)
    ? (value.playerLogs as AmericanoResultsResponse["playerLogs"])
    : null;
  const participants = Array.isArray(value.participants)
    ? value.participants
      .map((item, index) => normalizeTournamentHistoryParticipant(item, index))
      .filter((item): item is TournamentHistoryParticipant => item !== null)
    : [];
  const explicitParticipantsCount =
    pickNumber(value, ["participantsCount", "joinedCount", "clientsCount"]) ??
    (paramsPayload ? pickNumber(paramsPayload, ["participantsCount", "joinedCount", "clientsCount"]) : null);
  const explicitMaxParticipants =
    pickNumber(value, ["maxParticipants", "maxClientsCount", "playersLimit", "limit"]) ??
    (paramsPayload
      ? pickNumber(paramsPayload, ["maxParticipants", "maxClientsCount", "maxPlayers", "playersLimit", "limit"])
      : null);
  const girlsOnly =
    toBoolean(value.girlsOnly) ??
    (paramsPayload
      ? (
        toBoolean(paramsPayload.girlsOnly)
        ?? toBoolean(paramsPayload.womenOnly)
        ?? toBoolean(paramsPayload.femaleOnly)
      )
      : null);
  const mixed =
    toBoolean(value.mixed) ??
    (paramsPayload
      ? (
        toBoolean(paramsPayload.mixed)
        ?? toBoolean(paramsPayload.mix)
        ?? toBoolean(paramsPayload.isMixed)
      )
      : null);
  const genderLabel =
    normalizeTournamentGenderLabel(
      pickString(value, ["genderLabel", "gender", "sex", "category", "division"])
      ?? (paramsPayload ? pickString(paramsPayload, ["genderLabel", "gender", "sex", "category", "division"]) : null),
    )
    ?? (girlsOnly ? "Женщины" : null)
    ?? (mixed ? "Микст" : null);
  const publishedCommunities = Array.isArray(value.publishedCommunities)
    ? value.publishedCommunities
      .map((entry): TournamentPublishedCommunity | null => {
        if (!isRecord(entry)) return null;
        const communityId = pickString(entry, ["communityId"]);
        if (!communityId) return null;
        return {
          communityId,
          communityName: pickString(entry, ["communityName", "name"]),
          publicationId: pickString(entry, ["publicationId", "postId"]),
          role: pickString(entry, ["role", "publicationRole"]) === "RATING_PRIMARY"
            ? "RATING_PRIMARY"
            : "DISCOVERY_ONLY",
          stationId: pickString(entry, ["stationId", "studioId"]),
        };
      })
      .filter((entry): entry is TournamentPublishedCommunity => entry !== null)
    : [];
  const ratingCommunityId = pickString(value, ["ratingCommunityId"]);
  const rawRatingCommunityStatus = pickString(value, ["ratingCommunityStatus"]);
  const ratingCommunityStatus = ["RESOLVED", "NOT_PUBLISHED", "AMBIGUOUS", "TOURNAMENT_ID_MISSING"]
    .includes(rawRatingCommunityStatus || "")
    ? rawRatingCommunityStatus as TournamentHistoryRecord["ratingCommunityStatus"]
    : (ratingCommunityId ? "RESOLVED" : publishedCommunities.length > 0 ? "AMBIGUOUS" : "NOT_PUBLISHED");

  return {
    id: tournamentId,
    tournamentId,
    title:
      pickString(value, ["title", "name", "displayName", "tournamentName", "label"])
      ?? (paramsPayload ? pickString(paramsPayload, ["title", "name", "displayName", "tournamentName", "label"]) : null)
      ?? (summaryPayload ? pickString(summaryPayload, ["title", "name", "displayName", "tournamentName"]) : null),
    tournamentType:
      pickString(value, ["tournamentType", "type"])
      ?? (paramsPayload ? pickString(paramsPayload, ["tournamentType", "type", "format"]) : null),
    targetScore:
      pickNumber(value, ["targetScore", "scoreTarget"])
      ?? (paramsPayload ? pickNumber(paramsPayload, ["targetScore", "scoreTarget"]) : null),
    courts: Array.isArray(value.courts)
      ? value.courts
        .map((item) => toTrimmedString(item))
        .filter((item): item is string => Boolean(item))
      : [],
    participants,
    participantsCount: explicitParticipantsCount ?? participants.length,
    maxParticipants: explicitMaxParticipants,
    minRating:
      (paramsPayload ? pickString(paramsPayload, ["minRating", "ratingFrom", "ratingMin"]) : null)
      ?? pickString(value, ["minRating", "ratingFrom", "ratingMin"]),
    maxRating:
      (paramsPayload ? pickString(paramsPayload, ["maxRating", "ratingTo", "ratingMax"]) : null)
      ?? pickString(value, ["maxRating", "ratingTo", "ratingMax"]),
    genderLabel,
    girlsOnly,
    mixed,
    organizer: organizerPayload ? normalizeTournamentHistoryParticipant(organizerPayload, 0) : null,
    params: paramsPayload,
    fprFinalTable,
    fprLevelResults: value.tournamentType === "fpr_6x25" ? readFprLevelResults(paramsPayload?.fpr6x25, value.fprLevelResults, fprLevelExcludedPlayerIds(paramsPayload?.fpr6x25, value.ratingExclusions), paramsPayload?.sourceExerciseId) : null,
    fprLevelExcludedPlayerIds: value.tournamentType === "fpr_6x25" ? fprLevelExcludedPlayerIds(paramsPayload?.fpr6x25, value.ratingExclusions) : [],
    rounds: Array.isArray(value.rounds) ? value.rounds : [],
    standings: Array.isArray(value.standings) ? value.standings : [],
    summary: summaryPayload,
    totals: totalsPayload,
    playerLogs: playerLogsPayload,
    startRatingChanges: Array.isArray(value.startRatingChanges)
      ? value.startRatingChanges.filter(isRecord) as unknown as TournamentStartRatingChange[]
      : [],
    publishedCommunities,
    ratingCommunityId,
    ratingCommunityStatus,
    createdAt: pickString(value, ["createdAt", "created"]),
    updatedAt: pickString(value, ["updatedAt", "updated"]),
  };
}

type TournamentHistoryApiResult = ApiResult<TournamentHistoryRecord[]>;

type ProdTournamentHistoryCacheEntry = {
  expiresAt: number;
  result: TournamentHistoryApiResult;
};

const prodTournamentHistoryInflight = new Map<string, Promise<TournamentHistoryApiResult>>();
const prodTournamentHistoryCache = new Map<string, ProdTournamentHistoryCacheEntry>();

function pruneProdTournamentHistoryCache() {
  const now = Date.now();
  prodTournamentHistoryCache.forEach((entry, key) => {
    if (entry.expiresAt <= now) {
      prodTournamentHistoryCache.delete(key);
    }
  });
}

function readProdTournamentHistoryCache(tournamentId: string): TournamentHistoryApiResult | null {
  if (!tournamentId) return null;
  const entry = prodTournamentHistoryCache.get(tournamentId);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    prodTournamentHistoryCache.delete(tournamentId);
    return null;
  }
  return entry.result;
}

function isCacheableTournamentHistoryResult(result: TournamentHistoryApiResult) {
  return !result.error && Array.isArray(result.data);
}

function writeProdTournamentHistoryCache(
  tournamentId: string,
  result: TournamentHistoryApiResult,
) {
  if (!tournamentId || !isCacheableTournamentHistoryResult(result)) return;
  pruneProdTournamentHistoryCache();
  prodTournamentHistoryCache.set(tournamentId, {
    expiresAt: Date.now() + PROD_TOURNAMENT_HISTORY_CACHE_TTL_MS,
    result: {
      data: [...(result.data ?? [])],
      error: null,
      status: result.status,
    },
  });
}

async function fetchTournamentHistoryUncached(tournamentId: string, forceRefresh = false, signal?: AbortSignal): Promise<TournamentHistoryApiResult> {
  const base = getServ2Origin();
  const pageUrl = typeof window !== "undefined" ? window.location.href : null;
  if (shouldBlockLocalProductionTournamentHistoryRequest({
    pageUrl,
    apiUrl: base,
    allowLocalProductionApi: IS_DEV_RELEASE_CHANNEL && ALLOW_LOCAL_PRODUCTION_HISTORY_API,
  })) {
    return {
      data: [],
      error: {
        status: null,
        message: "Локальный стенд не может читать production-историю турниров без явного разрешения",
      },
      status: null,
    };
  }
  const result = await request<unknown>(
    `${base}/lk/tournaments/americano/history?tournamentId=${encodeURIComponent(tournamentId)}${forceRefresh ? `&readback=${Date.now()}` : ""}`,
    {
      signal,
      method: "GET",
      retries: 1,
      ...(IS_DEV_RELEASE_CHANNEL && !forceRefresh
        ? {
            cacheTtlMs: DEV_TOURNAMENT_HISTORY_CACHE_TTL_MS,
            dedupe: true,
          }
        : {}),
    },
  );

  const payload = result.data;
  const items = Array.isArray(payload)
    ? payload
    : Array.isArray((payload as { content?: unknown[] } | null | undefined)?.content)
      ? (payload as { content: unknown[] }).content
      : payload
        ? [payload]
        : [];

  return {
    data: items
      .map((item) => normalizeTournamentHistoryRecord(item))
      .filter((item): item is TournamentHistoryRecord => item !== null),
    error: result.error,
    status: result.status,
  };
}

export async function apiFetchTournamentHistory(tournamentId: string, options?: { forceRefresh?: boolean; signal?: AbortSignal }): Promise<TournamentHistoryApiResult> {
  const normalizedTournamentId = String(tournamentId || "").trim();
  if (options?.forceRefresh || options?.signal) return fetchTournamentHistoryUncached(normalizedTournamentId, options.forceRefresh, options.signal);
  const cachedResult = !IS_DEV_RELEASE_CHANNEL
    ? readProdTournamentHistoryCache(normalizedTournamentId)
    : null;
  if (cachedResult) {
    return cachedResult;
  }

  const inflightRequest = !IS_DEV_RELEASE_CHANNEL
    ? prodTournamentHistoryInflight.get(normalizedTournamentId)
    : null;
  if (inflightRequest) {
    return inflightRequest;
  }

  const requestPromise = fetchTournamentHistoryUncached(normalizedTournamentId);
  if (IS_DEV_RELEASE_CHANNEL || !normalizedTournamentId) {
    return requestPromise;
  }

  prodTournamentHistoryInflight.set(normalizedTournamentId, requestPromise);
  void requestPromise
    .then((result) => {
      writeProdTournamentHistoryCache(normalizedTournamentId, result);
    })
    .catch(() => undefined)
    .finally(() => {
      if (prodTournamentHistoryInflight.get(normalizedTournamentId) === requestPromise) {
        prodTournamentHistoryInflight.delete(normalizedTournamentId);
      }
    });

  return requestPromise;
}

export async function apiCreateAmericanoTournament(payload: AmericanoTournamentPayload) {
  const base = getServ2Origin();
  return request<{ ok?: boolean; tournamentId?: string; params?: Record<string, unknown> }>(`${base}/lk/tournaments/americano`, {
    method: "POST",
    auth: payload.tournamentType === "fpr_6x25" || payload.params?.pairedAmericanoMultipleCycles === true,
    retries: 1,
    body: JSON.stringify(payload),
  });
}

export async function apiUpdateAmericanoResults(payload: AmericanoResultsPayload) {
  const base = getServ2Origin();
  const pairedCycles = payload.params?.pairedAmericanoCycleCommand != null || payload.params?.pairedAmericanoRevision != null;
  return request<AmericanoResultsResponse>(`${base}/lk/tournaments/americano/results`, {
    method: "POST",
    ...(pairedCycles ? { auth: true } : {}),
    retries: pairedCycles ? 0 : 1,
    body: JSON.stringify(payload),
  });
}

export async function apiCancelFprProtocol(tournamentId: string, generation: string) {
  const result = await request<{ ok: boolean; tournamentId: string }>(
    `${getServ2Origin()}/lk/tournaments/fpr/cancel`,
    { method: "POST", auth: true, retries: 0, body: JSON.stringify({ tournamentId, generation }) },
  );
  prodTournamentHistoryCache.delete(tournamentId);
  return result;
}

export function apiFetchFprCancelledGeneration(tournamentId: string) {
  const query = new URLSearchParams({ tournamentId });
  return request<{ generation: string | null }>(`${getServ2Origin()}/lk/tournaments/fpr/cancel?${query}`,
    { method: "GET", retries: 0 });
}

export async function apiFetchTournamentBroadcastState(
  tournamentId: string,
  stationId?: string | null,
) {
  const base = getServ2Origin();
  const normalizedTournamentId = String(tournamentId || "").trim();
  const normalizedStationId = String(stationId || "").trim();
  const query = new URLSearchParams({ tournamentId: normalizedTournamentId });
  if (normalizedStationId) query.set("stationId", normalizedStationId);
  return request<TournamentBroadcastState>(
    `${base}/lk/tournaments/broadcast/status?${query.toString()}`,
    {
      method: "GET",
      auth: true,
      retries: 1,
    },
  );
}

export async function apiSetTournamentBroadcastState(payload: TournamentBroadcastStateRequest) {
  const base = getServ2Origin();
  const body = {
    tournamentId: String(payload.tournamentId || "").trim(),
    stationId: String(payload.stationId || "").trim() || null,
    ...(payload.action === "start" && payload.target ? { target: payload.target } : {}),
  };
  return request<TournamentBroadcastState>(
    `${base}/lk/tournaments/broadcast/${payload.action}`,
    {
      method: "POST",
      auth: true,
      retries: 0,
      body: JSON.stringify(body),
    },
  );
}

export async function apiFetchStudios() {
  const result = await request<unknown>(
    `${API_BASE}/end-user/api/v1/${TENANT_KEY}/studios?size=1000`,
    {
      method: "GET",
      auth: import.meta.env.VITE_LK_READ_ONLY_PILOT !== "true",
      retries: 1,
    },
  );

  if (result.error) {
    return {
      data: [],
      error: result.error,
      status: result.status,
    };
  }

  const rawStudios = extractVivaStudioItems(result.data);
  const studios = rawStudios
    .map((item, index) => normalizeVivaStudio(item, index))
    .filter((item): item is Studio => item !== null);

  return {
    data: studios,
    error: null,
    status: result.status,
  };
}

export async function apiFetchOnboardingStations() {
  const baseUrl = getServ2Origin() || "";
  const onboardingResult = await request<unknown>(`/lk/onboarding/stations`, {
    method: "GET",
    baseUrl,
    retries: 1,
  });

  const rawSeeds = extractStationSeedItems(onboardingResult.data);
  const stationToMasterService = extractStationMasterServiceMap(onboardingResult.data);
  const stationToSubServices = extractStationSubServiceMap(onboardingResult.data);
  const seedStations = rawSeeds
    .map((item) => normalizeStationSeed(item))
    .filter((item): item is OnboardingStationSeed => item !== null)
    .map((seed) => {
      const mappedSubServices = stationToSubServices.get(seed.id) ?? [];
      const mergedSubServiceIds = uniqueIds([
        ...(seed.subServiceIds ?? []),
        ...mappedSubServices,
      ]);
      const preferredSubServiceId =
        seed.preferredSubServiceId ??
        (mergedSubServiceIds.length > 0 ? mergedSubServiceIds[0] : null);

      if (seed.masterServiceId) {
        return {
          ...seed,
          preferredSubServiceId,
          subServiceIds: mergedSubServiceIds,
        };
      }
      const mappedMasterService = stationToMasterService.get(seed.id) ?? null;
      if (!mappedMasterService) {
        return {
          ...seed,
          preferredSubServiceId,
          subServiceIds: mergedSubServiceIds,
        };
      }
      return {
        ...seed,
        masterServiceId: mappedMasterService,
        preferredSubServiceId,
        subServiceIds: mergedSubServiceIds,
      };
    });

  const uniqueSeeds: OnboardingStationSeed[] = [];
  seedStations.forEach((station) => {
    const existingIndex = uniqueSeeds.findIndex((item) => item.id === station.id);
    if (existingIndex < 0) {
      uniqueSeeds.push(station);
      return;
    }
    const existing = uniqueSeeds[existingIndex];
    uniqueSeeds[existingIndex] = {
      id: existing.id,
      name: existing.name ?? station.name,
      country: existing.country ?? station.country,
      city: existing.city ?? station.city,
      address: existing.address ?? station.address,
      panoramicCourtsCount: existing.panoramicCourtsCount ?? station.panoramicCourtsCount,
      singleCourtsCount: existing.singleCourtsCount ?? station.singleCourtsCount,
      outdoorCourtsCount: existing.outdoorCourtsCount ?? station.outdoorCourtsCount,
      isActive: existing.isActive && station.isActive,
      masterServiceId: existing.masterServiceId ?? station.masterServiceId,
      preferredSubServiceId:
        existing.preferredSubServiceId ??
        station.preferredSubServiceId ??
        (existing.subServiceIds[0] ?? station.subServiceIds[0] ?? null),
      subServiceIds: uniqueIds([...(existing.subServiceIds ?? []), ...(station.subServiceIds ?? [])]),
      lat: existing.lat ?? station.lat,
      lng: existing.lng ?? station.lng,
    };
  });

  if (uniqueSeeds.length === 0) {
    return {
      data: [],
      error:
        onboardingResult.error ??
        { status: onboardingResult.status, message: "Станции не настроены в Node-RED" },
      status: onboardingResult.status,
    };
  }

  const vivaResult = await apiFetchStudios();
  if (vivaResult.error) {
    return {
      data: [],
      error: vivaResult.error,
      status: vivaResult.status,
    };
  }

  const vivaById = new Map(vivaResult.data.map((studio) => [studio.id, studio]));
  const stations = uniqueSeeds.flatMap((seed, index) => {
    const vivaStudio = vivaById.get(seed.id);
    if (!vivaStudio) {
      return seed.isActive ? [] : [buildInactiveStation(seed, index)];
    }
    return [mergeStationWithViva(seed, index, vivaStudio)];
  });

  if (stations.length === 0) {
    return {
      data: [],
      error: {
        status: 404,
        message: "В Viva не найдены станции по ID из Node-RED",
      },
      status: 404,
    };
  }

  return {
    data: stations,
    error: null,
    status: vivaResult.status ?? onboardingResult.status,
  };
}

function normalizePadelGamePlayer(item: unknown): PadelGamePlayer | null {
  if (!isRecord(item)) return null;
  const memberKey = pickString(item, ["memberKey", "playerKey", "participantKey", "rosterMemberKey"]);
  const membershipId = pickString(item, ["membershipId", "membership_id"]);
  const id = pickString(item, ["id", "clientId", "userId", "uuid"]);
  const firstName = pickString(item, ["firstName", "name"]);
  const lastName = pickString(item, ["lastName", "surname"]);
  const fullName = [firstName, lastName].filter(Boolean).join(" ").trim();
  const phone = pickString(item, ["phone", "phoneNumber", "mobile"]);
  const photo = pickString(item, ["photo", "avatar", "imageUrl"]);
  const ratingRaw = pickString(item, ["rating", "level", "grade"]);
  const ratingNumericRaw = pickNumeric(item, ["ratingNumeric", "numericRating", "levelNumeric"]);
  const normalizedRating = normalizePadelRating(ratingRaw, ratingNumericRaw);
  const sourceRaw = pickString(item, ["source", "origin", "type"]);
  const statusRaw = pickString(item, ["status", "state"]);

  const source = sourceRaw
    ? (sourceRaw.toUpperCase() as PadelGamePlayer["source"])
    : undefined;
  const status = statusRaw
    ? (statusRaw.toUpperCase() as PadelGamePlayer["status"])
    : undefined;

  if (!fullName && !phone && !id) return null;

  return {
    memberKey: memberKey ?? null,
    membershipId: membershipId ?? null,
    vivaBookingId: pickString(item, ["vivaBookingId", "bookingId"]) ?? null,
    membershipGeneration: pickNumeric(item, ["membershipGeneration"]) ?? null,
    id: id ?? null,
    name: fullName || "Игрок",
    phone: phone ?? null,
    photo: photo ?? null,
    rating: normalizedRating.rating,
    ratingNumeric: normalizedRating.ratingNumeric,
    source,
    status,
  };
}

function extractPadelGamePlayerItems(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (!isRecord(payload)) return [];

  const listKeys = ["participants", "players", "members", "content", "items", "data"];
  for (const key of listKeys) {
    const candidate = payload[key];
    if (Array.isArray(candidate)) return candidate;
  }

  return [];
}

function normalizePadelGameRecord(payload: unknown): PadelGameRecord | null {
  if (Array.isArray(payload)) {
    for (const item of payload) {
      const parsed = normalizePadelGameRecord(item);
      if (parsed) return parsed;
    }
    return null;
  }
  if (!isRecord(payload)) return null;

  const directId = pickString(payload, ["id", "gameId", "recordId", "uuid"]);
  const inviteUrl = pickString(payload, ["inviteUrl", "inviteLink", "shareUrl", "link"]);
  const status = pickString(payload, ["status", "state"]);
  if (directId) {
    const dataPayload = isRecord(payload.data) ? payload.data : null;
    const bookingPayload = isRecord(payload.booking)
      ? payload.booking
      : dataPayload && isRecord(dataPayload.booking)
        ? dataPayload.booking
        : null;
    const bookingFrom = bookingPayload && pickString(bookingPayload, ["timeFrom", "fromTime", "startTime"]);
    const bookingTo = bookingPayload && pickString(bookingPayload, ["timeTo", "toTime", "endTime"]);
    const bookingFromIso = bookingPayload && (pickString(bookingPayload, ["timeFromIso"])
      ?? (bookingFrom && /^\d{4}-\d{2}-\d{2}[T ]/.test(bookingFrom) ? bookingFrom : null));
    const bookingToIso = bookingPayload && (pickString(bookingPayload, ["timeToIso"])
      ?? (bookingTo && /^\d{4}-\d{2}-\d{2}[T ]/.test(bookingTo) ? bookingTo : null));
    const paymentPayload = isRecord(payload.payment)
      ? payload.payment
      : dataPayload && isRecord(dataPayload.payment)
        ? dataPayload.payment
        : null;
    const settingsPayload = isRecord(payload.settings)
      ? payload.settings
      : dataPayload && isRecord(dataPayload.settings)
        ? dataPayload.settings
        : null;
    const metadataPayload = isRecord(payload.metadata)
      ? payload.metadata
      : dataPayload && isRecord(dataPayload.metadata)
        ? dataPayload.metadata
        : null;
    const organizerPayload = isRecord(payload.organizer)
      ? payload.organizer
      : dataPayload && isRecord(dataPayload.organizer)
        ? dataPayload.organizer
        : null;
    const participantsPayload =
      payload.participants ??
      (dataPayload ? dataPayload.participants : null) ??
      payload.players ??
      (dataPayload ? dataPayload.players : null);
    const invitePayload = isRecord(payload.invite)
      ? payload.invite
      : dataPayload && isRecord(dataPayload.invite)
        ? dataPayload.invite
        : null;
    const waitlistPayload =
      payload.waitlist ??
      (dataPayload ? dataPayload.waitlist : null) ??
      payload.waitingList ??
      (dataPayload ? dataPayload.waitingList : null);

    const participantsRaw = extractPadelGamePlayerItems(participantsPayload)
      .map((item) => normalizePadelGamePlayer(item))
      .filter((item): item is PadelGamePlayer => item !== null);
    const participants = restorePartnerBookingBindings(
      mergePadelGamePlayers([], participantsRaw),
      payload.payments ?? dataPayload?.payments,
    );
    const participantKeys = new Set(
      participants.map((player) => buildPadelGamePlayerKey(player)),
    );
    const waitlistRaw = extractPadelGamePlayerItems(waitlistPayload)
      .map((item) => normalizePadelGamePlayer(item))
      .filter((item): item is PadelGamePlayer => item !== null);
    const waitlist = mergePadelGamePlayers([], waitlistRaw)
      .filter((player) => !participantKeys.has(buildPadelGamePlayerKey(player)));
    const participantPhones = extractPhoneList(
      payload.participantPhones
      ?? (dataPayload ? dataPayload.participantPhones : null)
      ?? (metadataPayload ? metadataPayload.participantPhones : null),
    );
    const waitlistPhones = extractPhoneList(
      payload.waitlistPhones
      ?? (dataPayload ? dataPayload.waitlistPhones : null)
      ?? (metadataPayload ? metadataPayload.waitlistPhones : null),
    );
    const allRelatedPhones = extractPhoneList(
      payload.allRelatedPhones
      ?? (dataPayload ? dataPayload.allRelatedPhones : null)
      ?? (metadataPayload ? metadataPayload.allRelatedPhones : null),
    );
    const invitedPhones = extractPhoneList(
      payload.invitedPhones
      ?? (dataPayload ? dataPayload.invitedPhones : null)
      ?? (metadataPayload ? metadataPayload.invitedPhones : null),
    );
    const createdAt =
      pickString(payload, ["createdAt", "created", "insertedAt"]) ??
      (dataPayload ? pickString(dataPayload, ["createdAt", "created", "insertedAt"]) : null);
    const updatedAt =
      pickString(payload, ["updatedAt", "updated", "modifiedAt"]) ??
      (dataPayload ? pickString(dataPayload, ["updatedAt", "updated", "modifiedAt"]) : null);
    const revision =
      pickNumeric(payload, ["revision"])
      ?? (dataPayload ? pickNumeric(dataPayload, ["revision"]) : null);
    const resultStatus =
      pickString(payload, ["resultStatus"]) ??
      (dataPayload ? pickString(dataPayload, ["resultStatus"]) : null);
    const resultLifecycleState =
      pickString(payload, ["resultLifecycleState"]) ??
      (dataPayload ? pickString(dataPayload, ["resultLifecycleState"]) : null);
    const resultId =
      pickString(payload, ["resultId"]) ??
      (dataPayload ? pickString(dataPayload, ["resultId"]) : null);
    const lastResultAt =
      pickString(payload, ["lastResultAt"]) ??
      (dataPayload ? pickString(dataPayload, ["lastResultAt"]) : null);

    const organizer = organizerPayload
      ? (() => {
          const ratingRaw = pickString(organizerPayload, ["rating", "level", "grade"]);
          const ratingNumericRaw = pickNumeric(organizerPayload, ["ratingNumeric", "numericRating", "levelNumeric"]);
          const normalizedRating = normalizePadelRating(ratingRaw, ratingNumericRaw);
          return {
            id: pickString(organizerPayload, ["id", "clientId", "userId", "uuid"]),
            name: (() => {
              const nameValue = pickString(organizerPayload, ["name", "firstName"]);
              const lastName = pickString(organizerPayload, ["lastName", "surname"]);
              return [nameValue, lastName].filter(Boolean).join(" ").trim() || nameValue;
            })() ?? null,
            phone: pickString(organizerPayload, ["phone", "phoneNumber", "mobile"]),
            photo: pickString(organizerPayload, ["photo", "avatar", "imageUrl"]),
            rating: normalizedRating.rating,
            ratingNumeric: normalizedRating.ratingNumeric,
          };
        })()
      : null;

    if (organizer && participants.length === 0) {
      participants.push({
        memberKey: null,
        id: organizer.id ?? null,
        name: organizer.name || "Организатор",
        phone: organizer.phone ?? null,
        photo: organizer.photo ?? null,
        rating: organizer.rating ?? null,
        ratingNumeric: organizer.ratingNumeric ?? null,
        source: "ORGANIZER",
        status: "CONFIRMED",
      });
    }

    const chatUrl =
      pickString(payload, ["chatUrl", "chatLink", "chat_url"]) ??
      (isRecord(payload.chat)
        ? pickString(payload.chat, ["url", "link", "chatUrl"])
        : null) ??
      (metadataPayload
        ? pickString(metadataPayload, ["chatUrl", "chatLink", "chat_url"])
        : null);

    return {
      id: directId,
      ...((payload.gameAccessV1 === "standard" || payload.gameAccessV1 === "openOnly")
        ? { gameAccessV1: payload.gameAccessV1 } : {}),
      tenantKey: pickString(payload, ["tenantKey"]) ?? (dataPayload ? pickString(dataPayload, ["tenantKey"]) : null),
      revision: Number.isSafeInteger(revision) && Number(revision) > 0 ? Number(revision) : null,
      inviteUrl: inviteUrl ?? null,
      status: status ?? null,
      resultStatus: resultStatus ?? null,
      resultLifecycleState: resultLifecycleState ?? null,
      resultId: resultId ?? null,
      lastResultAt: lastResultAt ?? null,
      participantPhones,
      waitlistPhones,
      allRelatedPhones,
      invitedPhones,
      createdAt: createdAt ?? null,
      updatedAt: updatedAt ?? null,
      organizer,
      settings: settingsPayload
        ? {
            ratingGame:
              toBoolean(settingsPayload.ratingGame) ??
              toBoolean(settingsPayload.rating) ??
              null,
            minRating: pickString(settingsPayload, ["minRating", "ratingFrom", "ratingMin"]),
            maxRating: pickString(settingsPayload, ["maxRating", "ratingTo", "ratingMax"]),
            isPrivate:
              toBoolean(settingsPayload.isPrivate) ??
              toBoolean(settingsPayload.private) ??
              null,
            payMode: (() => {
              const normalized = pickString(settingsPayload, ["payMode"])?.toLowerCase();
              return normalized === "split" || normalized === "self"
                ? normalized
                : null;
            })(),
          }
        : null,
      participants,
      waitlist,
      invite: invitePayload
        ? {
            waitlistEnabled:
              toBoolean(invitePayload.waitlistEnabled) ??
              toBoolean(invitePayload.waitlist) ??
              null,
            maxPlayers: pickNumber(invitePayload, ["maxPlayers", "playersLimit", "limit"]),
          }
        : null,
      chatUrl: chatUrl ?? null,
      metadata: metadataPayload ?? null,
      booking: bookingPayload
        ? {
            studioName: pickString(bookingPayload, ["studioName", "stationName", "studio"]),
            roomName: pickString(bookingPayload, ["roomName", "courtName", "room"]),
            date:
              normalizeDateLabel(
                bookingPayload.date
                ?? bookingPayload.exerciseDate
                ?? bookingPayload.day
                ?? bookingFromIso
                ?? bookingToIso,
              ),
            timeFrom: normalizeTimeLabel(bookingFrom ?? bookingFromIso),
            timeTo: /^24:00(?::00)?$/.test(bookingTo ?? "")
              ? "00:00"
              : normalizeTimeLabel(bookingTo ?? bookingToIso),
            timeFromIso: bookingFromIso,
            timeToIso: bookingToIso,
            startTs: pickNumber(bookingPayload, ["startTs"]),
            endTs: pickNumber(bookingPayload, ["endTs"]),
            durationMinutes: pickNumber(bookingPayload, [
              "durationMinutes",
              "duration",
              "durationMin",
            ]),
            studioId: pickString(bookingPayload, ["studioId", "stationId"]),
            roomId: pickString(bookingPayload, ["roomId", "courtId"]),
            masterServiceId: pickString(bookingPayload, ["masterServiceId", "master_service_id"]),
            bookingId: pickString(bookingPayload, ["bookingId", "id"]),
            bookingIds: uniqueIds(
              extractIdList(
                bookingPayload.bookingIds
                ?? bookingPayload.bookingId
                ?? bookingPayload.id,
              ),
            ),
            exerciseId: pickString(bookingPayload, ["exerciseId", "exercise_id"]),
            vivaExerciseId: pickString(bookingPayload, ["vivaExerciseId", "viva_exercise_id"]),
            subServiceIds: uniqueIds(
              extractIdList(
                bookingPayload.subServiceIds
                ?? bookingPayload.subServiceId
                ?? bookingPayload.subServiceIDs
                ?? bookingPayload.sub_service_ids,
              ),
            ),
          }
        : null,
      payment: paymentPayload
        ? {
            // A schedule draft is verified against the exact ruble amount, including kopecks.
            amount: metadataPayload?.schedulePaymentVersion === 1
              ? pickNumeric(paymentPayload, ["amount", "toPay", "price", "sum"])
              : pickNumber(paymentPayload, ["amount", "toPay", "price", "sum"]),
            paymentUrl: pickString(paymentPayload, [
              "paymentUrl",
              "paymentLink",
              "url",
              "redirectUrl",
              "link",
            ]),
            paid:
              toBoolean(paymentPayload.paid) ??
              toBoolean(paymentPayload.isPaid) ??
              null,
          }
        : null,
    };
  }

  const nestedKeys = ["data", "result", "content", "item", "record", "game", "payload"];
  for (const key of nestedKeys) {
    const nested = normalizePadelGameRecord(payload[key]);
    if (nested) return nested;
  }

  return null;
}

function collectPadelGameRecords(payload: unknown, bucket: Map<string, PadelGameRecord>) {
  if (payload == null) return;

  if (Array.isArray(payload)) {
    payload.forEach((item) => collectPadelGameRecords(item, bucket));
    return;
  }
  if (!isRecord(payload)) return;

  const normalized = normalizePadelGameRecord(payload);
  if (normalized) {
    bucket.set(normalized.id, mergePadelGameRecord(bucket.get(normalized.id), normalized));
  }

  const listKeys = [
    "content",
    "data",
    "result",
    "items",
    "records",
    "games",
    "list",
    "payload",
  ];
  for (const key of listKeys) {
    const candidate = payload[key];
    if (candidate == null) continue;
    collectPadelGameRecords(candidate, bucket);
  }
}

export function extractPadelGameRecordList(payload: unknown): PadelGameRecord[] {
  const bucket = new Map<string, PadelGameRecord>();
  collectPadelGameRecords(payload, bucket);
  return Array.from(bucket.values());
}

function extractPadelGameRecordPageItemCount(payload: unknown): number {
  if (Array.isArray(payload)) return payload.length;
  if (!isRecord(payload)) return 0;

  for (const key of ["games", "items", "records", "content", "list"]) {
    if (Array.isArray(payload[key])) return payload[key].length;
  }
  for (const key of ["data", "result", "payload"]) {
    const nested = payload[key];
    if (Array.isArray(nested) || isRecord(nested)) {
      const count = extractPadelGameRecordPageItemCount(nested);
      if (count > 0) return count;
    }
  }
  return 0;
}

function extractPadelGameRecordListTotal(payload: unknown): number | null {
  if (!isRecord(payload)) return null;
  return pickNumber(payload, ["total", "totalElements", "count", "gamesCount"]);
}

function extractPadelGameRecordListHasMore(payload: unknown): boolean | null {
  if (!isRecord(payload)) return null;
  return (
    toBoolean(payload.hasMore) ??
    toBoolean(payload.more) ??
    toBoolean(payload.hasNext) ??
    null
  );
}

function normalizePhoneForChat(phone: string): string | null {
  const digits = String(phone || "").replace(/\D/g, "");
  if (!digits) return null;
  if (digits.length === 10) return `7${digits}`;
  if (digits.length === 11 && digits.startsWith("8")) return `7${digits.slice(1)}`;
  return digits;
}

function normalizeChatMessageSender(payload: unknown): PadelGameChatMessageSender | null {
  if (!isRecord(payload)) return null;
  return {
    id: pickString(payload, ["id", "clientId", "userId", "uuid"]),
    phoneNorm: pickString(payload, ["phoneNorm", "phone", "phoneNumber"]),
    name: pickString(payload, ["name", "fullName", "displayName"]),
    role: pickString(payload, ["role", "type", "source"]),
  };
}

function normalizePadelGameChatMessage(payload: unknown): PadelGameChatMessage | null {
  if (!isRecord(payload)) return null;
  const gameId = pickString(payload, ["gameId", "id", "recordId"]);
  const text = pickString(payload, ["text", "message", "body"]);
  const createdTs = pickNumber(payload, ["createdTs", "ts", "timestamp"]);
  const createdAt = pickString(payload, ["createdAt", "date", "created"]);
  const senderPayload = isRecord(payload.sender) ? payload.sender : null;

  if (!gameId || !text) return null;

  return {
    id: pickString(payload, ["_id", "messageId", "id"]),
    gameId,
    type: pickString(payload, ["type", "messageType"]) ?? "TEXT",
    text,
    createdAt,
    createdTs: createdTs ?? (createdAt ? Date.parse(createdAt) : 0) ?? 0,
    sender: senderPayload ? normalizeChatMessageSender(senderPayload) : null,
    deleted: toBoolean(payload.deleted) ?? false,
  };
}

function extractPadelGameChatMessages(payload: unknown): PadelGameChatMessagesPage | null {
  if (Array.isArray(payload)) {
    const messages = payload
      .map((item) => normalizePadelGameChatMessage(item))
      .filter((item): item is PadelGameChatMessage => item !== null)
      .sort((a, b) => a.createdTs - b.createdTs);

    return {
      gameId: messages[0]?.gameId ?? "",
      phone: null,
      totalFetched: messages.length,
      hasMore: false,
      nextBeforeTs: null,
      messages,
    };
  }

  if (!isRecord(payload)) return null;

  const rowsRaw = Array.isArray(payload.messages)
    ? payload.messages
    : Array.isArray(payload.items)
      ? payload.items
      : Array.isArray(payload.content)
        ? payload.content
        : Array.isArray(payload.data)
          ? payload.data
          : [];

  const messages = rowsRaw
    .map((item) => normalizePadelGameChatMessage(item))
    .filter((item): item is PadelGameChatMessage => item !== null)
    .sort((a, b) => a.createdTs - b.createdTs);

  return {
    gameId: pickString(payload, ["gameId"]) ?? messages[0]?.gameId ?? "",
    phone: pickString(payload, ["phone", "phoneNorm"]),
    totalFetched: pickNumber(payload, ["totalFetched", "total", "count"]) ?? messages.length,
    hasMore: toBoolean(payload.hasMore) ?? false,
    nextBeforeTs: pickNumber(payload, ["nextBeforeTs", "nextBefore", "beforeTs"]),
    messages,
  };
}

function extractPadelChatsByPhone(payload: unknown): PadelChatsByPhoneResponse | null {
  if (!isRecord(payload)) return null;

  const rowsRaw = Array.isArray(payload.chats)
    ? payload.chats
    : Array.isArray(payload.items)
      ? payload.items
      : Array.isArray(payload.content)
        ? payload.content
        : [];

  const chats = rowsRaw
    .map((item) => {
      if (!isRecord(item)) return null;
      const gameId = pickString(item, ["gameId", "id"]);
      if (!gameId) return null;

      const lastMessagePayload = isRecord(item.lastMessage) ? item.lastMessage : item;
      const senderPayload = isRecord(lastMessagePayload.sender)
        ? lastMessagePayload.sender
        : null;

      return {
        gameId,
        lastMessageTs: pickNumber(lastMessagePayload, ["createdTs", "ts", "timestamp"]) ?? 0,
        lastMessageAt: pickString(lastMessagePayload, ["createdAt", "date", "created"]),
        lastMessageText: pickString(lastMessagePayload, ["text", "message", "body"]) ?? "",
        lastMessageSenderPhone:
          pickString(senderPayload ?? {}, ["phoneNorm", "phone", "phoneNumber"]) ?? null,
      } satisfies PadelChatSummaryItem;
    })
    .filter((item): item is PadelChatSummaryItem => item !== null)
    .sort((left, right) => right.lastMessageTs - left.lastMessageTs);

  return {
    phone: pickString(payload, ["phone", "phoneNorm"]),
    total: pickNumber(payload, ["total", "count"]) ?? chats.length,
    chats,
  };
}

function normalizeSupportDialogAi(payload: unknown): SupportDialogAI | null {
  if (!isRecord(payload)) return null;
  return {
    lastTopic: pickString(payload, ["lastTopic", "topic"]),
    lastSentiment: pickString(payload, ["lastSentiment", "sentiment"]),
    lastPriority: pickString(payload, ["lastPriority", "priority"]),
    topicTags: extractStringList(payload.topicTags),
    needsAttention: toBoolean(payload.needsAttention) ?? false,
  };
}

function normalizeSupportDialog(payload: unknown): SupportDialog | null {
  if (!isRecord(payload)) return null;

  const id = pickString(payload, ["id", "_id"]);
  if (!id) return null;

  const lastMessagePayload = isRecord(payload.lastMessage) ? payload.lastMessage : {};
  const aiPayload = isRecord(payload.ai) ? payload.ai : null;

  return {
    id,
    clientId: pickString(payload, ["clientId"]),
    displayName: pickString(payload, ["displayName", "clientName", "subject"]) ?? "Клиент",
    primaryPhone: pickString(payload, ["primaryPhone", "currentPhone"]),
    phoneNumbers: extractPhoneList(payload.phoneNumbers ?? payload.phones),
    stationId: pickString(payload, ["stationId"]) ?? "UNASSIGNED",
    stationName: pickString(payload, ["stationName"]) ?? "Без станции",
    status: pickString(payload, ["status"]) ?? "OPEN",
    authStatus: pickString(payload, ["authStatus"]) ?? "PENDING_CONTACT",
    workflowState: pickString(payload, ["workflowState"]) ?? "WAIT_CONTACT",
    channels: extractStringList(payload.channels).map((value) => value.toUpperCase()),
    connectors: extractStringList(payload.connectors).map((value) => value.toUpperCase()),
    lastConnector: pickString(payload, ["lastConnector", "lastInboundConnector", "lastOutboundConnector"]),
    unreadClientMessages: pickNumber(payload, ["unreadClientMessages", "unreadCount"]) ?? 0,
    pendingResponseSinceTs: pickNumber(payload, ["pendingResponseSinceTs"]),
    firstResponseMinutes: pickNumeric(payload, ["firstResponseMinutes"]),
    lastResponseMinutes: pickNumeric(payload, ["lastResponseMinutes"]),
    avgResponseMinutes: pickNumeric(payload, ["avgResponseMinutes"]),
    maxResponseMinutes: pickNumeric(payload, ["maxResponseMinutes"]),
    ai: normalizeSupportDialogAi(aiPayload),
    lastMessage: {
      preview:
        pickString(lastMessagePayload, ["preview", "textPreview", "text", "message"])
        ?? pickString(payload, ["lastMessagePreview"])
        ?? "",
      direction:
        pickString(lastMessagePayload, ["direction"])
        ?? pickString(payload, ["lastMessageDirection"])
        ?? "INBOUND",
      authorType:
        pickString(lastMessagePayload, ["authorType", "senderRole"])
        ?? pickString(payload, ["lastMessageAuthorType"])
        ?? pickString(payload, ["lastMessageSenderRole"])
        ?? "CLIENT",
      channel:
        pickString(lastMessagePayload, ["channel"])
        ?? pickString(payload, ["lastChannel"]),
      createdAt:
        pickString(lastMessagePayload, ["createdAt"])
        ?? pickString(payload, ["lastMessageAt"]),
      createdTs:
        pickNumber(lastMessagePayload, ["createdTs"])
        ?? pickNumber(payload, ["lastMessageTs"]),
    },
    createdAt: pickString(payload, ["createdAt"]),
    updatedAt: pickString(payload, ["updatedAt"]),
    updatedTs: pickNumber(payload, ["updatedTs"]),
  };
}

function normalizeSupportDialogMessageSender(payload: unknown): SupportDialogMessageSender | null {
  if (!isRecord(payload)) return null;
  return {
    id: pickString(payload, ["id", "userId", "clientId", "senderId"]),
    name: pickString(payload, ["name", "displayName", "senderName"]),
    role: pickString(payload, ["role", "type", "senderRole"]),
  };
}

function normalizeSupportDialogMessage(payload: unknown): SupportDialogMessage | null {
  if (!isRecord(payload)) return null;

  const mongoIdPayload = isRecord(payload._id) ? payload._id : null;
  const id =
    pickString(payload, ["id", "_id"])
    ?? (mongoIdPayload ? pickString(mongoIdPayload, ["$oid", "oid"]) : null);
  const dialogId = pickString(payload, ["dialogId"]);
  const text = pickString(payload, ["text", "message", "content"]) ?? "";
  const createdAt = pickString(payload, ["createdAt"]);
  const createdTsDirect = pickNumber(payload, ["createdTs", "timestamp"]);
  const createdAtTs = createdAt ? Date.parse(createdAt) : Number.NaN;
  const createdTs = createdTsDirect ?? (Number.isFinite(createdAtTs) ? createdAtTs : 0);
  const rawEventType = pickString(payload, ["eventType", "kind"]) ?? "MESSAGE";
  const eventType = rawEventType.toUpperCase() === "TEXT" ? "MESSAGE" : rawEventType;

  if (!id || !dialogId) return null;

  return {
    id,
    dialogId,
    clientId: pickString(payload, ["clientId"]),
    stationId: pickString(payload, ["stationId"]),
    stationName: pickString(payload, ["stationName"]),
    direction: pickString(payload, ["direction"]) ?? "INBOUND",
    authorType: pickString(payload, ["authorType", "senderRole"]) ?? "CLIENT",
    eventType,
    channel:
      pickString(payload, ["channel"])
      ?? (isRecord(payload.meta) ? pickString(payload.meta, ["channel"]) : null)
      ?? "WEB",
    connector: pickString(payload, ["connector"]),
    text,
    textPreview: pickString(payload, ["textPreview", "preview"]) ?? text,
    attachments: normalizeSupportPhotos(payload.attachments),
    createdAt,
    createdTs,
    sender: normalizeSupportDialogMessageSender(payload.sender) ?? normalizeSupportDialogMessageSender(payload),
    deleted: toBoolean(payload.deleted) ?? false,
    metadata:
      (isRecord(payload.metadata) ? payload.metadata : null)
      ?? (isRecord(payload.meta) ? payload.meta : null),
  };
}

function extractSupportDialogs(payload: unknown): SupportDialogsResponse | null {
  if (!isRecord(payload)) return null;

  const rowsRaw = Array.isArray(payload.dialogs)
    ? payload.dialogs
    : Array.isArray(payload.items)
      ? payload.items
      : Array.isArray(payload.content)
        ? payload.content
        : Array.isArray(payload.data)
          ? payload.data
          : [];

  const dialogs = rowsRaw
    .map((item) => normalizeSupportDialog(item))
    .filter((item): item is SupportDialog => item !== null)
    .sort((left, right) => (right.updatedTs ?? 0) - (left.updatedTs ?? 0));

  const summaryPayload = isRecord(payload.summary) ? payload.summary : {};

  return {
    total: pickNumber(payload, ["total", "count"]) ?? dialogs.length,
    dialogs,
    summary: {
      unanswered:
        pickNumber(summaryPayload, ["unanswered"])
        ?? dialogs.filter((dialog) => dialog.unreadClientMessages > 0).length,
      pendingAuth:
        pickNumber(summaryPayload, ["pendingAuth"])
        ?? dialogs.filter((dialog) => dialog.authStatus !== "AUTHORIZED").length,
    },
  };
}

function extractSupportDialogMessages(payload: unknown): SupportDialogMessagesPage | null {
  if (Array.isArray(payload)) {
    const messages = payload
      .map((item) => normalizeSupportDialogMessage(item))
      .filter((item): item is SupportDialogMessage => item !== null)
      .sort((a, b) => a.createdTs - b.createdTs);

    return {
      dialogId: messages[0]?.dialogId ?? "",
      totalFetched: messages.length,
      hasMore: false,
      nextBeforeTs: null,
      messages,
    };
  }

  if (!isRecord(payload)) return null;

  const rowsRaw = Array.isArray(payload.messages)
    ? payload.messages
    : Array.isArray(payload.items)
      ? payload.items
      : Array.isArray(payload.content)
        ? payload.content
        : Array.isArray(payload.data)
          ? payload.data
          : [];

  const messages = rowsRaw
    .map((item) => normalizeSupportDialogMessage(item))
    .filter((item): item is SupportDialogMessage => item !== null)
    .sort((a, b) => a.createdTs - b.createdTs);

  return {
    dialogId: pickString(payload, ["dialogId"]) ?? messages[0]?.dialogId ?? "",
    totalFetched: pickNumber(payload, ["totalFetched", "total", "count"]) ?? messages.length,
    hasMore: toBoolean(payload.hasMore) ?? false,
    nextBeforeTs: pickNumber(payload, ["nextBeforeTs", "nextBefore", "beforeTs"]),
    messages,
  };
}

function extractSupportDialogEventResponse(payload: unknown): SupportDialogEventResponse | null {
  if (!isRecord(payload)) return null;

  return {
    ok: toBoolean(payload.ok) ?? false,
    client: isRecord(payload.client) ? payload.client : null,
    dialog: normalizeSupportDialog(payload.dialog),
    message: normalizeSupportDialogMessage(payload.message),
  };
}

function extractSupportClientResolveResult(payload: unknown): SupportClientResolveResult | null {
  if (!isRecord(payload)) return null;

  const matchedClientIds = extractStringList(payload.matchedClientIds);
  const clientPayload = isRecord(payload.client) ? payload.client : null;
  const clientId =
    (clientPayload ? pickString(clientPayload, ["id", "clientId"]) : null)
    ?? matchedClientIds[0]
    ?? null;

  return {
    found: toBoolean(payload.found) ?? Boolean(clientId),
    clientId,
  };
}

// Only display reads share work. A manual organizer refresh always goes directly to the API.
type LevelDisplayRead = "list" | "refresh";
const pendingLevelLists = new Set<{
  ids: Set<string>;
  current: () => boolean;
  request: ReturnType<typeof apiFetchPadelLiveRatings>;
}>();

export async function canonicalPlayerLevels(
  ids: Array<string | null | undefined>, session: string | null, mode: LevelDisplayRead = "list",
) {
  const empty = new Map<string, PadelLiveRatingItem>();
  if (!session || session !== readAuthToken()) return empty;
  const unique = new Set(ids.map(id => id?.trim()).filter((id): id is string => !!id));
  if (!unique.size) return empty;
  const requested = [...unique];
  let pending = [...pendingLevelLists].find(entry => entry.current()
    && (entry.ids.size === unique.size || entry.ids.size <= 100) && requested.every(id => entry.ids.has(id)));
  if (!pending) {
    pending = {
      ids: unique,
      current: () => session === readAuthToken(),
      request: apiFetchPadelLiveRatings(requested.map(clientId => ({ clientId })), mode),
    };
    pendingLevelLists.add(pending);
  }
  try {
    const { data } = await pending.request;
    if (!pending.current()) return empty;
    const levels = new Map<string, PadelLiveRatingItem>();
    for (const row of data) {
      if (row.clientId && unique.has(row.clientId)) levels.set(row.clientId, row);
    }
    return levels;
  } finally {
    pendingLevelLists.delete(pending);
  }
}

async function hydratePadelGameLevels(
  games: PadelGameRecord[], session: string | null,
): Promise<PadelGameRecord[]> {
  if (CLUB_ON_SITE_BOOKING) return games;
  const levels = await canonicalPlayerLevels(games.flatMap(game => [
    game.organizer?.id, ...(game.participants || []).map(p => p.id), ...(game.waitlist || []).map(p => p.id),
  ]), session);
  const apply = <T extends { id?: string | null }>(player: T): T & { rating: string | null; ratingNumeric: number | null } => {
    const level = player.id ? levels.get(player.id) : null;
    return { ...player, rating: level?.rating ?? null, ratingNumeric: level?.ratingNumeric ?? null };
  };
  return games.map(game => ({ ...game, organizer: game.organizer ? apply(game.organizer) : game.organizer,
    participants: game.participants?.map(apply), waitlist: game.waitlist?.map(apply) }));
}

export async function apiFetchPadelGamesByPhone(
  phone: string,
  clientId?: string | null,
  includePast = false,
  options: {
    limit?: number;
    offset?: number;
    windowHours?: number;
    needsResult?: boolean;
    includePlayerLevels?: boolean;
  } = {},
) {
  const levelSession = CLUB_ON_SITE_BOOKING ? null : readAuthToken();
  const normalizedPhone = phone.replace(/\D/g, "");
  if (!normalizedPhone && !CLUB_ON_SITE_BOOKING) {
    return {
      data: { games: [] as PadelGameRecord[], total: 0 } as PadelGamesByPhoneResponse,
      error: { status: 400, message: "Телефон не указан для получения игр" },
      status: 400 as ApiStatus,
    };
  }

  const baseUrl = getServ2Origin() || "";
  const normalizedClientId = clientId?.trim() || "";
  const limit = Number.isFinite(options.limit)
    ? Math.max(1, Math.min(1000, Math.floor(options.limit as number)))
    : null;
  const offset = Number.isFinite(options.offset)
    ? Math.max(0, Math.floor(options.offset as number))
    : null;
  const windowHours = Number.isFinite(options.windowHours)
    ? Math.max(1, Math.min(168, Math.floor(options.windowHours as number)))
    : null;
  const needsResult = options.needsResult === true;
  const buildQuery = (resolvedClientId?: string | null) => {
    const query = new URLSearchParams({ phone: normalizedPhone });
    const trimmedClientId = resolvedClientId?.trim() || "";
    if (trimmedClientId) {
      query.set("clientId", trimmedClientId);
    }
    if (includePast) {
      // Keep both flags for backward compatibility with older Node-RED handlers.
      query.set("includePast", "true");
      query.set("past", "true");
    }
    if (limit) {
      query.set("limit", String(limit));
    }
    if (offset !== null) {
      query.set("offset", String(offset));
    }
    if (windowHours !== null) {
      query.set("windowHours", String(windowHours));
    }
    if (needsResult) {
      // Support both possible backend flags while endpoint is being rolled out.
      query.set("needsResult", "true");
      query.set("withoutConfirmedResult", "true");
    }

    if (!IS_DEV_RELEASE_CHANNEL) {
      // Prevent stale 304 responses from hiding past games in "Все".
      query.set("_ts", String(Date.now()));
    }
    return query.toString();
  };

  // Novokuznetsk uses the verified Viva identity for private game reads.
  // The phone and client ID fallback lookups only apply to the legacy API.
  const endpoints = CLUB_ON_SITE_BOOKING ? ["/lk/games"] : (
    normalizedClientId ? [buildQuery(normalizedClientId), buildQuery(null)] : [buildQuery(null)]
  ).flatMap((query) => [`/lk/games/by-phone?${query}`, `/lk/games?${query}`]);

  let firstError: ApiError | null = null;
  let firstStatus: ApiStatus = null;
  let firstSuccessStatus: ApiStatus = null;
  let reportedTotal = 0;
  const recordsById = new Map<string, PadelGameRecord>();
  const serverIdentityMatchedIds = new Set<string>();

  for (const endpoint of endpoints) {
    const response = await request<unknown>(endpoint, {
      method: "GET",
      auth: CLUB_ON_SITE_BOOKING,
      baseUrl,
      retries: 1,
      ...(CLUB_ON_SITE_BOOKING ? { nonRetryableStatuses: [401, 403] } : {}),
      ...(IS_DEV_RELEASE_CHANNEL
        ? {
            cacheTtlMs: DEV_GAMES_CACHE_TTL_MS,
            dedupe: true,
          }
        : {
            cache: "no-store" as RequestCache,
          }),
    });
    if (response.error) {
      if (!firstError) {
        firstError = response.error;
        firstStatus = response.status;
      }
      continue;
    }
    if (firstSuccessStatus == null) {
      firstSuccessStatus = response.status;
    }

    const records = extractPadelGameRecordList(response.data);
    rememberServerIdentityFilteredGameIds(response.data, records, serverIdentityMatchedIds);
    const endpointTotal = extractPadelGameRecordListTotal(response.data);
    if (endpointTotal !== null) {
      reportedTotal = Math.max(reportedTotal, endpointTotal);
    }
    if (records.length === 0) continue;
    records.forEach((record) => {
      if (!record?.id) return;
      recordsById.set(record.id, mergePadelGameRecord(recordsById.get(record.id), record));
    });
  }

  if (recordsById.size > 0) {
    const sorted = Array.from(recordsById.values()).sort((left, right) => {
      const toTimestamp = (record: PadelGameRecord) => {
        const date = record.booking?.date || "9999-12-31";
        const time = record.booking?.timeFrom || "23:59";
        const parsed = new Date(`${date}T${time.length === 5 ? `${time}:00` : time}`);
        if (!Number.isFinite(parsed.getTime())) return Number.MAX_SAFE_INTEGER;
        return parsed.getTime();
      };
      return toTimestamp(left) - toTimestamp(right);
    });
    const relevantRecords = sorted.filter((record) => (
      isIdentityFilteredGameRelevant(
        record,
        serverIdentityMatchedIds,
        normalizedPhone,
        normalizedClientId,
      )
    ));
    const filteredOutCount = sorted.length - relevantRecords.length;
    const total = Math.max(Math.max(0, reportedTotal - filteredOutCount), relevantRecords.length);
    const records = limit ? relevantRecords.slice(0, limit) : relevantRecords;
    const games = options.includePlayerLevels === false ? records : await hydratePadelGameLevels(records, levelSession);

    return {
      data: { games, total },
      error: null,
      status: firstSuccessStatus,
    };
  }

  if (firstSuccessStatus != null) {
    return {
      data: { games: [] as PadelGameRecord[], total: reportedTotal } as PadelGamesByPhoneResponse,
      error: null,
      status: firstSuccessStatus,
    };
  }

  return {
    data: { games: [] as PadelGameRecord[], total: 0 } as PadelGamesByPhoneResponse,
    error: firstError,
    status: firstStatus,
  };
}

export async function apiFetchPadelAvailableGames(options: PadelAvailableGamesQueryOptions = {}) {
  const levelSession = CLUB_ON_SITE_BOOKING ? null : readAuthToken();
  const baseUrl = getServ2Origin() || "";
  const { query, limit, offset } = buildPadelAvailableGamesQuery(options, {
    isDevReleaseChannel: IS_DEV_RELEASE_CHANNEL,
  });

  const endpoint = `/lk/games?${query.toString()}`;
  const response = await request<unknown>(endpoint, {
    method: "GET",
    baseUrl,
    retries: 1,
    ...(IS_DEV_RELEASE_CHANNEL
      ? {
          cacheTtlMs: DEV_GAMES_CACHE_TTL_MS,
          dedupe: true,
        }
      : {
          cache: "no-store" as RequestCache,
        }),
  });

  const games = await hydratePadelGameLevels(extractPadelGameRecordList(response.data), levelSession);
  const consumedCount = extractPadelGameRecordPageItemCount(response.data);
  const total = extractPadelGameRecordListTotal(response.data) ?? games.length + offset;
  const hasMore = extractPadelGameRecordListHasMore(response.data) ?? (offset + games.length < total);

  return {
    data: {
      games,
      total,
      hasMore,
      limit,
      offset,
      consumedCount,
    } satisfies PadelAvailableGamesResponse,
    error: response.error,
    status: response.status,
  };
}

// A stale frontend or an older flow must stop before any CREATE or payment.
export async function hasSchedulePaymentSupport(signal: AbortSignal): Promise<boolean> {
  // Match writePadelGameRecord exactly. A standby GET cannot vouch for the write host.
  const result = await rawRequest<unknown>("/lk/games/checkout/capabilities?checkoutClient=2", {
    auth: true, redirect: "error",
    method: "GET", baseUrl: getServ2Origin() || "", cache: "no-store", retries: 0, signal,
  });
  return !result.error && result.status === 200 && isRecord(result.data)
    && result.data.checkoutClient === 2 && result.data.schedulePaymentVersion === 1;
}

export async function hasZavidovoPaymentSupport(signal: AbortSignal): Promise<boolean> {
  const result = await rawRequest<unknown>("/lk/games/checkout/zavidovo", {
    auth: true, redirect: "error", method: "GET", baseUrl: getServ2Origin() || "",
    cache: "no-store", retries: 0, signal,
  });
  return !result.error && result.status === 200 && isRecord(result.data)
    && result.data.zavidovoPaymentVersion === 1;
}

export async function apiFetchPadelGameRecord(
  gameId: string,
  options: Pick<RequestOptions, "retries" | "cache"> = {},
) {
  const normalizedGameId = gameId.trim();
  if (!normalizedGameId) {
    return {
      data: null as PadelGameRecord | null,
      error: { status: 400, message: "Не указан gameId для получения игры" },
      status: 400 as ApiStatus,
    };
  }

  const baseUrl = getServ2Origin() || "";
  const endpoints = [`/lk/games/${encodeURIComponent(normalizedGameId)}`];

  let firstError: ApiError | null = null;
  let firstStatus: ApiStatus = null;

  for (const endpoint of endpoints) {
    const response = await request<unknown>(endpoint, {
      method: "GET",
      auth: CLUB_ON_SITE_BOOKING,
      baseUrl,
      retries: 1,
      ...options,
      nonRetryableStatuses: [404],
    });
    if (response.error) {
      if (!firstError) {
        firstError = response.status === 404
          ? { ...response.error, message: "Игра недоступна" }
          : response.error;
        firstStatus = response.status;
      }
      continue;
    }

    const parsed = normalizePadelGameRecord(response.data);
    if (parsed) {
      const viewerToken = LEGACY_ROSTER_BRIDGE_ENABLED && readAuthToken();
      if (viewerToken && parsed.id === normalizedGameId && isRecord(parsed.metadata?.canonicalRosterProjection)) {
        const viewer = await request<unknown>(endpoint + "/roster-command", {
          method: "POST", auth: true, cache: "no-store", retries: 0, baseUrl,
          headers: { "Idempotency-Key": generateRosterCommandIdempotencyKey() },
          body: JSON.stringify({ command: "MY_ROSTER" }),
        });
        const own = viewer.data;
        if (!viewer.error && readAuthToken() === viewerToken && isRecord(own)
          && own.legacyGameId === parsed.id && typeof own.userId === "string" && own.userId
          && typeof own.clientId === "string" && own.clientId) {
          const dispatched = parseDispatched(own.dispatched);
          parsed[rosterViewer] = { userId: own.userId, clientId: own.clientId,
            ...(typeof own.waiting === "boolean" ? { waiting: own.waiting } : {}),
            ...(typeof own.full === "boolean" ? { full: own.full } : {}), ...(dispatched ? { dispatched } : {}) };
        }
      }
      return {
        // PATCH replaces the roster. Preserve its stored snapshot through payment,
        // retries and cancellation. The visible card reads CUP separately.
        data: parsed,
        error: null,
        status: response.status,
      };
    }
  }

  return {
    data: null as PadelGameRecord | null,
    error:
      firstError ??
      {
        status: firstStatus,
        message: "Не удалось получить запись игры",
      },
    status: firstStatus,
  };
}

export async function apiFetchPadelGameChatMessages(params: {
  gameId: string;
  phone: string;
  limit?: number;
  beforeTs?: number;
}) {
  const gameId = params.gameId.trim();
  const phone = normalizePhoneForChat(params.phone);
  if (!gameId || !phone) {
    return {
      data: null as PadelGameChatMessagesPage | null,
      error: {
        status: 400,
        message: "Недостаточно данных для загрузки чата",
      },
      status: 400 as ApiStatus,
    };
  }

  const safeLimit = Number.isFinite(params.limit)
    ? Math.max(1, Math.min(200, Math.floor(params.limit as number)))
    : 80;
  const beforeTs = Number.isFinite(params.beforeTs)
    ? Math.floor(params.beforeTs as number)
    : Date.now();

  const baseUrl = getServ2Origin() || "";
  const query = new URLSearchParams({
    phone,
    limit: String(safeLimit),
    beforeTs: String(beforeTs),
  });

  const response = await request<unknown>(
    `/lk/games/${encodeURIComponent(gameId)}/chat/messages?${query.toString()}`,
    {
      method: "GET",
      baseUrl,
      auth: true,
      retries: 1,
    },
  );

  if (response.error) {
    return {
      data: null as PadelGameChatMessagesPage | null,
      error: response.error,
      status: response.status,
    };
  }

  const parsed = extractPadelGameChatMessages(response.data);
  if (!parsed) {
    return {
      data: null as PadelGameChatMessagesPage | null,
      error: {
        status: response.status,
        message: "Не удалось разобрать сообщения чата",
      },
      status: response.status,
    };
  }

  return {
    data: parsed,
    error: null,
    status: response.status,
  };
}

export async function apiSendPadelGameChatMessage(params: {
  gameId: string;
  senderPhone: string;
  text: string;
  senderName?: string | null;
  senderId?: string | null;
}) {
  const gameId = params.gameId.trim();
  const senderPhone = normalizePhoneForChat(params.senderPhone);
  const text = params.text.trim();
  if (!gameId || !senderPhone || !text) {
    return {
      data: null as PadelGameChatMessage | null,
      error: {
        status: 400,
        message: "Недостаточно данных для отправки сообщения",
      },
      status: 400 as ApiStatus,
    };
  }

  const baseUrl = getServ2Origin() || "";
  const response = await request<unknown>(
    `/lk/games/${encodeURIComponent(gameId)}/chat/messages`,
    {
      method: "POST",
      baseUrl,
      auth: true,
      retries: 0,
      body: JSON.stringify({
        senderPhone,
        senderName: params.senderName?.trim() || null,
        senderId: params.senderId?.trim() || null,
        type: "TEXT",
        text,
      }),
    },
  );

  if (response.error) {
    return {
      data: null as PadelGameChatMessage | null,
      error: messageSendError(response.error, response.status),
      status: response.status,
    };
  }

  const nestedData = isRecord(response.data) ? response.data.data : null;
  const message =
    normalizePadelGameChatMessage(response.data) ??
    normalizePadelGameChatMessage(nestedData);

  if (!message) {
    return {
      data: null as PadelGameChatMessage | null,
      error: {
        status: response.status,
        message: MESSAGE_DELIVERY_UNCONFIRMED,
      },
      status: response.status,
    };
  }

  return {
    data: message,
    error: null,
    status: response.status,
  };
}

export async function apiMarkPadelGameChatRead(params: {
  gameId: string;
  phone: string;
  lastReadTs: number;
}) {
  const gameId = params.gameId.trim();
  const phone = normalizePhoneForChat(params.phone);
  const lastReadTs = Number.isFinite(params.lastReadTs)
    ? Math.floor(params.lastReadTs)
    : Date.now();

  if (!gameId || !phone) {
    return {
      data: null as PadelGameChatReadResponse | null,
      error: {
        status: 400,
        message: "Недостаточно данных для отметки прочитанного",
      },
      status: 400 as ApiStatus,
    };
  }

  const baseUrl = getServ2Origin() || "";
  const response = await request<unknown>(
    `/lk/games/${encodeURIComponent(gameId)}/chat/read`,
    {
      method: "POST",
      baseUrl,
      auth: true,
      retries: 0,
      body: JSON.stringify({ phone, lastReadTs }),
    },
  );

  if (response.error) {
    return {
      data: null as PadelGameChatReadResponse | null,
      error: response.error,
      status: response.status,
    };
  }

  const payload = isRecord(response.data) ? response.data : {};
  const read = isRecord(payload.read) ? payload.read : null;

  return {
    data: {
      ok: toBoolean(payload.ok) ?? true,
      read: read
        ? {
            gameId: pickString(read, ["gameId"]) ?? gameId,
            phoneNorm: pickString(read, ["phoneNorm", "phone"]) ?? phone,
            lastReadTs: pickNumber(read, ["lastReadTs", "readTs"]) ?? lastReadTs,
            updatedAt: pickString(read, ["updatedAt", "createdAt"]),
          }
        : null,
    },
    error: null,
    status: response.status,
  };
}

export async function apiFetchPadelChatsByPhone(phoneRaw: string) {
  const phone = normalizePhoneForChat(phoneRaw);
  if (!phone) {
    return {
      data: null as PadelChatsByPhoneResponse | null,
      error: {
        status: 400,
        message: "Недостаточно данных для загрузки списка чатов",
      },
      status: 400 as ApiStatus,
    };
  }

  const baseUrl = getServ2Origin() || "";
  const query = new URLSearchParams({ phone });

  const response = await request<unknown>(`/lk/chats/by-phone?${query.toString()}`, {
    method: "GET",
    baseUrl,
    auth: true,
    retries: 1,
    ...(IS_DEV_RELEASE_CHANNEL
      ? {
          cacheTtlMs: DEV_CHAT_SUMMARY_CACHE_TTL_MS,
          dedupe: true,
        }
      : {}),
  });

  if (response.error) {
    return {
      data: null as PadelChatsByPhoneResponse | null,
      error: response.error,
      status: response.status,
    };
  }

  const parsed = extractPadelChatsByPhone(response.data);
  if (!parsed) {
    return {
      data: null as PadelChatsByPhoneResponse | null,
      error: {
        status: response.status,
        message: "Не удалось разобрать список чатов",
      },
      status: response.status,
    };
  }

  return {
    data: parsed,
    error: null,
    status: response.status,
  };
}

function trimTrailingSlashes(value: string | null | undefined): string {
  return String(value || "").trim().replace(/\/+$/g, "");
}

function buildSupportEndpointCandidates(suffix: string): string[] {
  const explicitBase = trimTrailingSlashes(SUPPORT_API_BASE);
  const normalizedSuffix = suffix.startsWith("/") ? suffix : `/${suffix}`;

  if (explicitBase) {
    return buildProjectUrlCandidates(
      `${explicitBase}${normalizedSuffix}`,
      SERV2,
      SERV2_FALLBACK,
    );
  }

  const originCandidates = resolveLkApiBaseUrlCandidates(SERV2, SERV2_FALLBACK);
  return dedupeAbsoluteUrls(originCandidates.flatMap((origin) => [
    `${origin}/lk${normalizedSuffix}`,
    `${origin}/api${normalizedSuffix}`,
  ]));
}

async function requestSupportWithFallback<T>(
  suffix: string,
  options: RequestOptions = {},
): Promise<ApiResult<T>> {
  const candidates = buildSupportEndpointCandidates(suffix);
  const method = String(options.method || "GET").trim().toUpperCase();
  const isReadLikeMethod = method === "GET" || method === "HEAD" || method === "OPTIONS";
  let firstError: ApiError | null = null;
  let firstStatus: ApiStatus = null;
  const seenErrors: ApiError[] = [];

  for (const url of candidates) {
    const response = await request<T>(url, {
      ...options,
      baseUrl: undefined,
      // A lost response cannot prove that a non-idempotent write was rejected.
      ...(!isReadLikeMethod ? { retries: 0 } : {}),
    });
    if (!response.error) {
      return response;
    }

    seenErrors.push(response.error);

    if (!firstError) {
      firstError = response.error;
      firstStatus = response.status;
    }

    // No write replay across hosts or route aliases, even after a 404/405:
    // a gateway may replace a response after the application accepted the write.
    if (!isReadLikeMethod) {
      return { ...response, error: messageSendError(response.error, response.status) };
    }
  }

  if (seenErrors.length > 0 && seenErrors.every((error) => error.status === 404)) {
    return {
      data: null,
      error: {
        status: 404,
        message: "Support endpoints не опубликованы на сервере",
        raw: { suffix, candidates },
      },
      status: 404,
    };
  }

  return {
    data: null,
    error:
      firstError
      ?? {
        status: firstStatus,
        message: "Не удалось связаться с support backend",
      },
    status: firstStatus,
  };
}

async function apiResolveSupportClientByPhone(params: {
  phone: string;
  channel?: string;
}) {
  const phone = normalizePhoneForChat(params.phone);
  if (!phone) {
    return {
      data: null as SupportClientResolveResult | null,
      error: {
        status: 400,
        message: "Недостаточно данных для поиска клиента поддержки",
      },
      status: 400 as ApiStatus,
    };
  }

  const query = new URLSearchParams({ phone });
  const channel = (params.channel || "").trim().toUpperCase();
  if (channel) {
    query.set("channel", channel);
  }

  const response = await requestSupportWithFallback<unknown>(`/support/clients/resolve?${query.toString()}`, {
    method: "GET",
    retries: 1,
  });

  if (response.error) {
    return {
      data: null as SupportClientResolveResult | null,
      error: response.error,
      status: response.status,
    };
  }

  const parsed = extractSupportClientResolveResult(response.data);
  if (!parsed) {
    return {
      data: null as SupportClientResolveResult | null,
      error: {
        status: response.status,
        message: "Не удалось разобрать ответ resolve клиента поддержки",
      },
      status: response.status,
    };
  }

  return {
    data: parsed,
    error: null,
    status: response.status,
  };
}

export async function apiFetchSupportDialogs(params: {
  phone: string;
  channel?: string;
  includeClosed?: boolean;
  clientId?: string | null;
}) {
  const phone = normalizePhoneForChat(params.phone);
  if (!phone) {
    return {
      data: null as SupportDialogsResponse | null,
      error: {
        status: 400,
        message: "Недостаточно данных для загрузки диалогов поддержки",
      },
      status: 400 as ApiStatus,
    };
  }

  const requestedChannel = (params.channel || "WEB").trim().toUpperCase();
  const requestedClientId = params.clientId?.trim() || null;
  const fetchDialogs = async (channel: string | null, clientId: string | null) => {
    const query = new URLSearchParams({ phone });
    if (clientId) {
      query.set("clientId", clientId);
    }
    if (channel) {
      query.set("channel", channel);
    }
    if (params.includeClosed) {
      query.set("includeClosed", "1");
    }

    const response = await requestSupportWithFallback<unknown>(`/support/dialogs?${query.toString()}`, {
      method: "GET",
      retries: 1,
    });

    if (response.error) {
      return {
        data: null as SupportDialogsResponse | null,
        error: response.error,
        status: response.status,
      };
    }

    const parsed = extractSupportDialogs(response.data);
    if (!parsed) {
      return {
        data: null as SupportDialogsResponse | null,
        error: {
          status: response.status,
          message: "Не удалось разобрать список диалогов поддержки",
        },
        status: response.status,
      };
    }

    return {
      data: parsed,
      error: null,
      status: response.status,
    };
  };

  const fetchWithRelaxedChannel = async (clientId: string | null) => {
    const primary = await fetchDialogs(requestedChannel, clientId);
    if (primary.error || !primary.data) {
      return primary;
    }

    if (requestedChannel && primary.data.dialogs.length === 0) {
      const relaxed = await fetchDialogs(null, clientId);
      if (!relaxed.error && relaxed.data && relaxed.data.dialogs.length > 0) {
        return relaxed;
      }
      if (!relaxed.error && relaxed.data) {
        return relaxed;
      }
    }

    return primary;
  };

  const direct = await fetchWithRelaxedChannel(requestedClientId);
  if (direct.error || !direct.data) {
    return direct;
  }

  if (direct.data.dialogs.length > 0 || requestedClientId) {
    return direct;
  }

  const resolvedClient = await apiResolveSupportClientByPhone({
    phone,
    channel: requestedChannel,
  });
  if (resolvedClient.error || !resolvedClient.data?.found || !resolvedClient.data.clientId) {
    return direct;
  }

  const byClientId = await fetchWithRelaxedChannel(resolvedClient.data.clientId);
  if (!byClientId.error && byClientId.data && byClientId.data.dialogs.length > 0) {
    return byClientId;
  }
  if (byClientId.error || !byClientId.data) {
    return direct;
  }

  return byClientId;
}

export async function apiFetchSupportDialogMessages(params: {
  dialogId: string;
  limit?: number;
  beforeTs?: number;
  includePhotos?: boolean;
}) {
  const dialogId = params.dialogId.trim();
  if (!dialogId) {
    return {
      data: null as SupportDialogMessagesPage | null,
      error: {
        status: 400,
        message: "Не указан dialogId для загрузки переписки",
      },
      status: 400 as ApiStatus,
    };
  }

  const safeLimit = Number.isFinite(params.limit)
    ? Math.max(1, Math.min(300, Math.floor(params.limit as number)))
    : 200;
  const beforeTs = Number.isFinite(params.beforeTs)
    ? Math.floor(params.beforeTs as number)
    : Date.now() + 1;

  const query = new URLSearchParams({
    limit: String(safeLimit),
    beforeTs: String(beforeTs),
  });

  const suffix = `/support/dialogs/${encodeURIComponent(dialogId)}/messages?${query.toString()}`;
  const photoApiBase = trimTrailingSlashes(SUPPORT_API_BASE);
  const photoHistory = params.includePhotos && photoApiBase && readAuthToken()
    ? await request<unknown>(`${photoApiBase}${suffix}`, {
        method: "GET", auth: true, retries: 0, redirect: "error", cache: "no-store",
      })
    : null;
  const response = photoHistory && !photoHistory.error
    ? photoHistory
    : await requestSupportWithFallback<unknown>(suffix, { method: "GET", retries: 1 });

  if (response.error) {
    return {
      data: null as SupportDialogMessagesPage | null,
      error: response.error,
      status: response.status,
    };
  }

  const parsed = extractSupportDialogMessages(response.data);
  if (!parsed) {
    return {
      data: null as SupportDialogMessagesPage | null,
      error: {
        status: response.status,
        message: "Не удалось разобрать сообщения поддержки",
      },
      status: response.status,
    };
  }

  return {
    data: parsed,
    error: null,
    status: response.status,
  };
}

export async function apiCreateSupportDialogEvent(payload: SupportDialogEventPayload) {
  const text =
    payload.text?.trim()
    || payload.message?.trim()
    || payload.content?.trim()
    || "";
  const phone =
    normalizePhoneForChat(payload.phone || "")
    || normalizePhoneForChat(payload.phoneNumber || "")
    || normalizePhoneForChat(payload.primaryPhone || "");

  const attachments = normalizeSupportPhotos(payload.attachments);
  if ((!text && !attachments.length) || !phone) {
    return {
      data: null as SupportDialogEventResponse | null,
      error: {
        status: 400,
        message: "Недостаточно данных для отправки сообщения в поддержку",
      },
      status: 400 as ApiStatus,
    };
  }

  const connector = payload.connector?.trim().toUpperCase() || "WEB_LK";
  const externalUserId =
    payload.channelUserId?.trim()
    || payload.userId?.trim()
    || payload.clientId?.trim()
    || payload.senderId?.trim()
    || phone;
  const externalChatId =
    payload.chatId?.trim()
    || payload.externalThreadId?.trim()
    || `lk:${externalUserId}`;
  const stationId = payload.stationId?.trim() || null;
  const stationName = payload.stationName?.trim() || null;
  const displayName =
    payload.displayName?.trim()
    || payload.senderName?.trim()
    || payload.clientName?.trim()
    || `Клиент ${phone}`;

  const photoApiBase = trimTrailingSlashes(SUPPORT_API_BASE);
  if (attachments.length && (connector !== SUPPORT_WEB_CONNECTOR || !photoApiBase || !stationId)) {
    return {
      data: null as SupportDialogEventResponse | null,
      error: { status: 400, message: "Выберите станцию для отправки фото" },
      status: 400 as ApiStatus,
    };
  }
  const body = SUPPORT_API_BASE
    ? {
        connector,
        externalUserId,
        externalChatId,
        displayName,
        phone,
        text,
        kind: "TEXT",
        attachments: [],
        ...(stationId ? { stationId, selectedStationId: stationId } : {}),
        ...(stationName ? { stationName, selectedStationName: stationName } : {}),
        meta: {
          ...(payload.metadata ?? {}),
          channel: (payload.channel || "WEB").trim().toUpperCase(),
          direction: payload.direction || "INBOUND",
          authorType: payload.authorType || "CLIENT",
          eventType: payload.eventType || "MESSAGE",
          sourceChatId: payload.chatId?.trim() || null,
          sourceThreadId: payload.externalThreadId?.trim() || null,
        },
      }
    : {
        ...payload,
        phone,
        primaryPhone: phone,
        text,
        kind: "TEXT",
        attachments: [],
        connector,
        channel: (payload.channel || "WEB").trim().toUpperCase(),
        ...(stationId ? { stationId, selectedStationId: stationId } : {}),
        ...(stationName ? { stationName, selectedStationName: stationName } : {}),
      };

  const response = attachments.length
    ? await request<unknown>(`${photoApiBase}/support/dialogs/photo-events`, {
        method: "POST", auth: true, retries: 0, redirect: "error",
        body: JSON.stringify({ stationId, text, attachments, expectedClientId: externalUserId }),
      })
    : await requestSupportWithFallback<unknown>(`/support/dialogs/events`, {
        method: "POST", retries: 0, body: JSON.stringify(body),
      });

  if (response.error) {
    return {
      data: null as SupportDialogEventResponse | null,
      error: attachments.length ? messageSendError(response.error, response.status) : response.error,
      status: response.status,
    };
  }

  const parsed = extractSupportDialogEventResponse(response.data);
  if (!parsed || (attachments.length > 0 && (!parsed.ok || !parsed.message))) {
    return {
      data: null as SupportDialogEventResponse | null,
      error: {
        status: response.status,
        message: MESSAGE_DELIVERY_UNCONFIRMED,
      },
      status: response.status,
    };
  }

  return {
    data: parsed,
    error: null,
    status: response.status,
  };
}

async function writePadelGameRecord(
  candidates: Array<{ url: string; method: "POST" | "PATCH" }>,
  payload: Record<string, unknown>,
  fallbackId: string | null = null,
  fallbackInviteUrl: string | null = null,
  requestOptions: {
    retries?: number;
    keepalive?: boolean;
    diagnosticContext?: RequestOptions["diagnosticContext"];
  } = {},
): Promise<ApiResult<PadelGameRecord>> {
  const baseUrl = getServ2Origin() || "";
  let firstError: ApiError | null = null;
  let firstStatus: ApiStatus = null;
  let firstSuccessStatus: ApiStatus = null;
  let sawSuccessWithoutParsedRecord = false;
  const retries = Number.isFinite(requestOptions.retries)
    ? Math.max(0, Math.floor(requestOptions.retries as number))
    : 1;
  const keepalive = requestOptions.keepalive === true;

  for (const candidate of candidates) {
    const response = await request<unknown>(candidate.url, {
      method: candidate.method,
      auth: true,
      baseUrl,
      retries,
      keepalive,
      diagnosticContext: requestOptions.diagnosticContext,
      body: JSON.stringify(payload),
    });

    if (response.error) {
      if (!firstError) {
        firstError = response.error;
        firstStatus = response.status;
      }
      if (isGameExerciseIdMissingGuard(response.status, response.error.raw)) {
        return { data: null, error: response.error, status: response.status };
      }
      continue;
    }

    if (firstSuccessStatus == null) {
      firstSuccessStatus = response.status;
    }

    const parsed = normalizePadelGameRecord(response.data);
    if (parsed) {
      return { data: parsed, error: null, status: response.status };
    }

    sawSuccessWithoutParsedRecord = true;
  }

  // Fallback by local gameId is valid only when backend accepted a request
  // but returned a body we cannot parse. Do not mask full request failures.
  if (fallbackId && sawSuccessWithoutParsedRecord) {
    return {
      data: {
        id: fallbackId,
        inviteUrl: fallbackInviteUrl,
        status: null,
      },
      error: null,
      status: firstSuccessStatus,
    };
  }

  return {
    data: null,
    error:
      firstError ??
      { status: firstStatus, message: "Не удалось сохранить запись игры в padlhub" },
    status: firstStatus,
  };
}

async function hydratePadelGameRecordAfterWrite(
  result: ApiResult<PadelGameRecord>,
): Promise<ApiResult<PadelGameRecord>> {
  if (result.error || !result.data?.id) {
    return result;
  }

  const refreshed = await apiFetchPadelGameRecord(result.data.id);
  if (!refreshed.data?.id) {
    return result;
  }

  return {
    data: mergePadelGameRecord(result.data, refreshed.data),
    error: null,
    status: result.status ?? refreshed.status,
  };
}

export type PadelGameRosterCommand = "JOIN_GAME" | "JOIN_WAITLIST";

export interface PadelGameRosterCommandResult {
  commandId: string;
  replayed: boolean;
  relation: "SEAT_RESERVED" | "PARTICIPANT" | "WAITLISTED";
  legacyGameId: string;
  canonicalGameId: string;
  aggregateRevision: number;
  reservationId: string | null;
}

function generateRosterCommandIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `legacy-roster:${crypto.randomUUID()}`;
  }
  return `legacy-roster:${Date.now()}:${Math.random().toString(36).slice(2, 12)}`;
}

function parsePadelGameRosterCommandResult(
  response: ApiResult<unknown>,
  gameId: string,
): ApiResult<PadelGameRosterCommandResult> {
  if (response.error) {
    return { data: null, error: response.error, status: response.status };
  }
  const payload = isRecord(response.data) ? response.data : null;
  const projection = payload && isRecord(payload.projection) ? payload.projection : null;
  const relation = projection ? pickString(projection, ["relation"]) : null;
  const aggregateRevision = projection ? Number(projection.aggregateRevision) : Number.NaN;
  const data = payload && projection && relation && ["SEAT_RESERVED", "PARTICIPANT", "WAITLISTED"].includes(relation)
    ? {
        commandId: pickString(payload, ["commandId"]) || "",
        replayed: payload.replayed === true,
        relation: relation as PadelGameRosterCommandResult["relation"],
        legacyGameId: pickString(projection, ["legacyGameId"]) || "",
        canonicalGameId: pickString(projection, ["canonicalGameId"]) || "",
        aggregateRevision,
        reservationId: pickString(projection, ["reservationId"]),
      }
    : null;
  if (
    !data?.commandId
    || data.legacyGameId !== gameId
    || !data.canonicalGameId
    || !Number.isSafeInteger(data.aggregateRevision)
    || data.aggregateRevision < 1
    || (data.relation === "SEAT_RESERVED" && !data.reservationId)
  ) {
    return {
      data: null,
      error: { status: response.status, message: "Не удалось разобрать результат записи в игру" },
      status: response.status,
    };
  }
  return { data, error: null, status: response.status };
}

export async function apiCommandPadelGameRoster(
  gameIdRaw: string,
  command: PadelGameRosterCommand,
  options: { invitationId?: string | null; idempotencyKey?: string } = {},
): Promise<ApiResult<PadelGameRosterCommandResult>> {
  const gameId = gameIdRaw.trim();
  if (!gameId) {
    return {
      data: null,
      error: { status: 400, message: "Не указан идентификатор игры" },
      status: 400,
    };
  }
  if (!LEGACY_ROSTER_BRIDGE_ENABLED) {
    return {
      data: null,
      error: { status: 503, message: "Каноническая запись в игру пока не включена" },
      status: 503,
    };
  }
  const response = await request<unknown>(
    `/lk/games/${encodeURIComponent(gameId)}/roster-command`,
    {
      method: "POST",
      auth: true,
      baseUrl: getServ2Origin() || "",
      retries: 0,
      headers: {
        "Idempotency-Key": options.idempotencyKey?.trim() || generateRosterCommandIdempotencyKey(),
      },
      body: JSON.stringify({
        command,
        ...(options.invitationId?.trim() ? { invitationId: options.invitationId.trim() } : {}),
      }),
    },
  );
  return parsePadelGameRosterCommandResult(response, gameId);
}

export async function declineSplitOffer(gameId: string, reservationId: string) {
  if (!LEGACY_ROSTER_BRIDGE_ENABLED) return false;
  const response = await request<unknown>(`/lk/games/${encodeURIComponent(gameId)}/roster-command`, {
    method: "POST", auth: true, cache: "no-store", retries: 0, baseUrl: getServ2Origin() || "",
    headers: { "Idempotency-Key": generateRosterCommandIdempotencyKey() },
    body: JSON.stringify({ command: "DECLINE_OFFER", reservationId }),
  });
  return !response.error && isRecord(response.data) && response.data.declined === true;
}

export async function apiConfirmPadelGameRosterPayment(
  gameIdRaw: string,
  input: {
    reservationId: string;
    operationType: "TRANSACTION" | "SUBSCRIPTION_BOOKING";
    operationId: string;
    bookingId: string;
    clientId?: string | null;
    idempotencyKey?: string;
  },
): Promise<ApiResult<PadelGameRosterCommandResult>> {
  const gameId = gameIdRaw.trim();
  if (!gameId || !input.reservationId.trim() || !input.operationId.trim() || !input.bookingId.trim()) {
    return {
      data: null,
      error: { status: 400, message: "Не хватает данных для проверки оплаты" },
      status: 400,
    };
  }
  if (!LEGACY_ROSTER_BRIDGE_ENABLED) {
    return {
      data: null,
      error: { status: 503, message: "Каноническое подтверждение оплаты пока не включено" },
      status: 503,
    };
  }
  const response = await request<unknown>(
    `/lk/games/${encodeURIComponent(gameId)}/roster-payment-confirm`,
    {
      method: "POST",
      auth: true,
      baseUrl: getServ2Origin() || "",
      retries: 0,
      headers: {
        "Idempotency-Key": input.idempotencyKey?.trim() || generateRosterCommandIdempotencyKey(),
      },
      body: JSON.stringify({
        reservationId: input.reservationId.trim(),
        operationType: input.operationType,
        operationId: input.operationId.trim(),
        bookingId: input.bookingId.trim(),
        ...(input.clientId?.trim() ? { clientId: input.clientId.trim() } : {}),
      }),
    },
  );
  return parsePadelGameRosterCommandResult(response, gameId);
}

export async function apiReserveClubCourt(params: {
  studioId: string;
  roomId: string;
  timeFrom: string;
  timeTo: string;
  publishGame: boolean;
  ratingGame: boolean;
  isPrivate: boolean;
  title?: string;
}) {
  const response = await request<{ bookingId: string; game?: unknown }>("/lk/venue-bookings", {
    method: "POST", baseUrl: getServ2Origin(), auth: true, retries: 0,
    body: JSON.stringify(params),
  });
  return { ...response, game: normalizePadelGameRecord(response.data?.game) };
}

export async function apiJoinClubGame(gameId: string) {
  const response = await request<{ game?: unknown }>(`/lk/games/${encodeURIComponent(gameId)}/join`, {
    method: "POST", baseUrl: getServ2Origin(), auth: true, retries: 0,
    body: "{}",
  });
  return { ...response, data: normalizePadelGameRecord(response.data?.game) };
}

export async function apiCreatePadelGameRecord(
  payload: PadelGameRecordPayload,
  requestOptions: {
    retries?: number;
    keepalive?: boolean;
  } = {},
) {
  const fallbackId = payload.gameId?.trim() || null;
  const fallbackInviteUrl = payload.invite?.inviteUrl?.trim() || null;

  const writeResult = await writePadelGameRecord(
    [{ url: "/lk/games", method: "POST" }],
    payload as unknown as Record<string, unknown>,
    fallbackId,
    fallbackInviteUrl,
    requestOptions,
  );
  return hydratePadelGameRecordAfterWrite(writeResult);
}

export async function apiCreatePadelGameDraft(
  payload: PadelGameRecordPayload,
  requestOptions: {
    retries?: number;
    keepalive?: boolean;
  } = {},
) {
  const fallbackId = payload.gameId?.trim() || null;
  const fallbackInviteUrl = payload.invite?.inviteUrl?.trim() || null;

  const writeResult = await writePadelGameRecord(
    [{ url: "/lk/games/drafts", method: "POST" }],
    payload as unknown as Record<string, unknown>,
    fallbackId,
    fallbackInviteUrl,
    requestOptions,
  );
  return hydratePadelGameRecordAfterWrite(writeResult);
}

export async function apiConfirmPadelGamePayment(
  payload: PadelGameRecordPayload,
  requestOptions: {
    retries?: number;
    keepalive?: boolean;
  } = {},
) {
  const fallbackId = payload.gameId?.trim() || null;
  const fallbackInviteUrl = payload.invite?.inviteUrl?.trim() || null;

  const writeResult = await writePadelGameRecord(
    [{ url: "/lk/games/payment/confirm", method: "POST" }],
    payload as unknown as Record<string, unknown>,
    fallbackId,
    fallbackInviteUrl,
    requestOptions,
  );
  return hydratePadelGameRecordAfterWrite(writeResult);
}

export async function apiFetchPadelGamesByBookingReferences(
  paymentRefRaw: string | string[],
  bookingIdsRaw: string[] = [],
) {
  const paymentRefs = Array.from(new Set(
    (Array.isArray(paymentRefRaw) ? paymentRefRaw : [paymentRefRaw])
      .map((item) => item.trim())
      .filter(Boolean),
  ));
  const bookingIds = Array.from(new Set(
    bookingIdsRaw.map((item) => item.trim()).filter(Boolean),
  ));
  if (paymentRefs.length === 0 && bookingIds.length === 0) {
    return {
      data: null as PadelGamesExactLookupResponse | null,
      error: { status: 400, message: "Не указаны точные ссылки на запись" },
      status: 400 as ApiStatus,
    };
  }

  const baseUrl = getServ2Origin() || "";
  const limit = 500;
  const queryVariants: URLSearchParams[] = [];
  if (bookingIds.length > 0) {
    const query = new URLSearchParams({
      bookingIds: bookingIds.join(","),
      includePast: "true",
      limit: String(limit),
      offset: "0",
    });
    queryVariants.push(query);
  }
  paymentRefs.forEach((paymentRef) => {
    const query = new URLSearchParams({
      paymentRef,
      includePast: "true",
      limit: String(limit),
      offset: "0",
    });
    queryVariants.push(query);
  });

  const recordsById = new Map<string, PadelGameRecord>();
  let firstError: ApiError | null = null;
  let firstErrorStatus: ApiStatus = null;
  let firstSuccessStatus: ApiStatus = null;
  let complete = true;
  let reportedTotal = 0;

  for (const query of queryVariants) {
    if (!IS_DEV_RELEASE_CHANNEL) query.set("_ts", String(Date.now()));
    const response = await request<unknown>(`/lk/games?${query.toString()}`, {
      method: "GET",
      baseUrl,
      retries: 1,
      cache: "no-store" as RequestCache,
    });
    if (response.error) {
      complete = false;
      if (!firstError) {
        firstError = response.error;
        firstErrorStatus = response.status;
      }
      continue;
    }
    if (firstSuccessStatus == null) firstSuccessStatus = response.status;
    const records = extractPadelGameRecordList(response.data);
    const endpointTotal = extractPadelGameRecordListTotal(response.data);
    const endpointHasMore = extractPadelGameRecordListHasMore(response.data);
    reportedTotal = Math.max(reportedTotal, endpointTotal ?? records.length);
    if (
      endpointHasMore === true
      || (endpointTotal !== null && endpointTotal > records.length)
      || (endpointTotal === null && endpointHasMore === null)
    ) {
      complete = false;
    }
    records.forEach((record) => {
      if (!record.id) return;
      recordsById.set(record.id, mergePadelGameRecord(recordsById.get(record.id), record));
    });
  }

  const games = Array.from(recordsById.values());
  return {
    data: {
      games,
      total: Math.max(reportedTotal, games.length),
      complete,
    } satisfies PadelGamesExactLookupResponse,
    error: firstError,
    status: firstSuccessStatus ?? firstErrorStatus,
  };
}

export interface PadelGamePaymentLookupOptions {
  mode?: "paymentRef" | "bookingIds" | "combined" | "sequential";
}

export async function apiFetchPadelGameByPaymentRef(
  paymentRefRaw: string,
  bookingIdsRaw: string[] = [],
  options?: PadelGamePaymentLookupOptions,
) {
  const paymentRef = paymentRefRaw.trim();
  const bookingIds = Array.from(new Set(bookingIdsRaw
    .map((item) => item.trim())
    .filter(Boolean)));

  if (!paymentRef && bookingIds.length === 0) {
    return {
      data: null as PadelGameRecord | null,
      error: { status: 400, message: "Не указан paymentRef/bookingIds для поиска игры" },
      status: 400 as ApiStatus,
    };
  }

  const baseUrl = getServ2Origin() || "";
  const requestedMode = options?.mode ?? "sequential";
  const lookupMode = requestedMode === "bookingIds" && bookingIds.length === 0
    ? "paymentRef"
    : requestedMode;
  const lookupQueries: URLSearchParams[] = [];
  if (lookupMode === "combined") {
    const combinedQuery = new URLSearchParams();
    if (paymentRef) combinedQuery.set("paymentRef", paymentRef);
    if (bookingIds.length > 0) combinedQuery.set("bookingIds", bookingIds.join(","));
    combinedQuery.set("includePast", "true");
    lookupQueries.push(combinedQuery);
  } else if (lookupMode === "paymentRef") {
    if (paymentRef) {
      const paymentQuery = new URLSearchParams();
      paymentQuery.set("paymentRef", paymentRef);
      paymentQuery.set("includePast", "true");
      lookupQueries.push(paymentQuery);
    }
  } else if (lookupMode === "bookingIds") {
    const bookingQuery = new URLSearchParams();
    bookingQuery.set("bookingIds", bookingIds.join(","));
    bookingQuery.set("includePast", "true");
    lookupQueries.push(bookingQuery);
  } else if (paymentRef) {
    const paymentQuery = new URLSearchParams();
    paymentQuery.set("paymentRef", paymentRef);
    paymentQuery.set("includePast", "true");
    lookupQueries.push(paymentQuery);
  }
  if (lookupMode === "sequential" && bookingIds.length > 0) {
    const bookingQuery = new URLSearchParams();
    bookingQuery.set("bookingIds", bookingIds.join(","));
    bookingQuery.set("includePast", "true");
    lookupQueries.push(bookingQuery);
  }

  let lastStatus: ApiStatus = 200;
  let lastRequestError: ApiError | null = null;
  let lastRequestErrorStatus: ApiStatus = 200;
  for (const query of lookupQueries) {
    query.set("_cb", `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
    const response = await request<unknown>(`/lk/games?${query.toString()}`, {
      method: "GET",
      baseUrl,
      retries: 0,
    });
    lastStatus = response.status;
    if (response.error) {
      lastRequestError = response.error;
      lastRequestErrorStatus = response.status;
      continue;
    }

    const records = extractPadelGameRecordList(response.data);
    if (records.length > 1) {
      return {
        data: null as PadelGameRecord | null,
        error: {
          status: 409,
          message: "Найдено несколько игр с одной ссылкой платежа",
        },
        status: 409 as ApiStatus,
      };
    }
    const record = records[0] ?? normalizePadelGameRecord(response.data);
    if (record) {
      return { data: record, error: null, status: response.status };
    }
  }

  return {
    data: null as PadelGameRecord | null,
    error: lastRequestError ?? { status: lastStatus, message: "Игра по paymentRef не найдена" },
    status: lastRequestError ? lastRequestErrorStatus : lastStatus,
  };
}

export interface PadelGameRecordUpdateResult extends ApiResult<PadelGameRecord> {
  // A conflict refresh is for replacing local state, never evidence of a successful PATCH.
  conflictRecord?: PadelGameRecord | null;
}

export async function apiUpdatePadelGameRecord(
  gameId: string,
  payload: Partial<PadelGameRecordPayload>,
): Promise<PadelGameRecordUpdateResult> {
  const normalizedGameId = gameId.trim();
  if (!normalizedGameId) {
    return {
      data: null as PadelGameRecord | null,
      error: { status: 400, message: "Не указан gameId для обновления записи" },
      status: 400 as ApiStatus,
    };
  }

  let url = `/lk/games/${encodeURIComponent(normalizedGameId)}`;
  let diagnosticContext: RequestOptions["diagnosticContext"];
  try {
    diagnosticContext = { logicalOperation: diagnosticId(), attempt: 0 };
    url = gamePatchDiagnosticUrl(url, { callerBuild: callerBuild(), logicalOperation: diagnosticContext.logicalOperation });
  } catch { /* No diagnostic failure may prevent a mutation. */ }

  const writeResult = await writePadelGameRecord(
    [{ url, method: "PATCH" }],
    payload as unknown as Record<string, unknown>,
    normalizedGameId,
    payload.invite?.inviteUrl?.trim() || null,
    // Replaying a mutation cannot resolve a stale version or an ambiguous network outcome.
    { retries: 0, diagnosticContext },
  );
  if (writeResult.status === 409 && writeResult.error) {
    let conflictRecord: PadelGameRecord | null = null;
    try {
      const refreshed = await apiFetchPadelGameRecord(normalizedGameId, { retries: 0, cache: "no-store" });
      if (!refreshed.error && refreshed.data?.id === normalizedGameId) {
        conflictRecord = refreshed.data;
      }
    } catch {
      // Preserve the original conflict even when the readback is unavailable.
    }
    return { ...writeResult, data: null, conflictRecord };
  }
  return hydratePadelGameRecordAfterWrite(writeResult);
}

function normalizePadelGameResultStatus(value: unknown): PadelGameResultLifecycleStatus | string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toUpperCase();
  if (!normalized) return null;
  if (normalized === "PENDING_CONFIRMATION" || normalized === "PENDING_DISPUTE") {
    return "PENDING_REVIEW";
  }
  return normalized;
}

function extractPadelGameResultRecord(payload: unknown): Record<string, unknown> | null {
  if (!isRecord(payload)) return null;
  const direct = payload as Record<string, unknown>;
  const nestedKeys = ["latestResult", "result", "matchResult"];
  for (const key of nestedKeys) {
    if (isRecord(direct[key])) {
      return direct[key] as Record<string, unknown>;
    }
  }
  if (
    direct.status
    || direct.sets
    || direct.score
    || direct.ratingImpact
    || direct.submittedAt
    || direct.confirmedAt
  ) {
    return direct;
  }
  return null;
}

function normalizePadelGameResultActionResponse(
  payload: unknown,
): PadelGameResultActionResponse {
  const data = isRecord(payload) ? payload as Record<string, unknown> : {};
  const game = normalizePadelGameRecord(data.game) ?? normalizePadelGameRecord(data.record);
  const latestResult = isRecord(data.latestResult)
    ? data.latestResult as Record<string, unknown>
    : null;
  const result = isRecord(data.result)
    ? data.result as Record<string, unknown>
    : extractPadelGameResultRecord(payload);
  const matchResult = isRecord(data.matchResult)
    ? data.matchResult as Record<string, unknown>
    : result;
  const status = normalizePadelGameResultStatus(
    data.status
    ?? data.state
    ?? data.lifecycleState
    ?? matchResult?.status
    ?? matchResult?.state
    ?? matchResult?.lifecycleState
    ?? result?.status
    ?? result?.state
    ?? result?.lifecycleState
    ?? latestResult?.status,
  );

  return {
    gameId: pickString(data, ["gameId", "id"]) ?? null,
    resultId: pickString(data, ["resultId"]) ?? pickString(result ?? {}, ["id", "resultId"]) ?? null,
    status,
    latestResult,
    result,
    matchResult,
    game,
    canSubmit: typeof data.canSubmit === "boolean" ? data.canSubmit : undefined,
    canConfirm: typeof data.canConfirm === "boolean" ? data.canConfirm : undefined,
    canDispute: typeof data.canDispute === "boolean" ? data.canDispute : undefined,
    disputeDeadlineAt: pickString(data, ["disputeDeadlineAt", "reviewDeadlineAt"])
      ?? pickString(result ?? {}, ["disputeDeadlineAt", "reviewDeadlineAt"]),
    raw: payload,
  };
}

function normalizePadelGameResultSessionResponse(
  payload: unknown,
): PadelGameResultSessionResponse {
  const data = isRecord(payload) ? payload as Record<string, unknown> : {};

  return {
    gameId: pickString(data, ["gameId", "id"]) ?? null,
    sessionId: pickString(data, ["sessionId", "id"]) ?? null,
    status: pickString(data, ["status"]),
    revision: pickNumeric(data, ["revision"]),
    isRestored: typeof data.isRestored === "boolean" ? data.isRestored : undefined,
    rosterSnapshot: isRecord(data.rosterSnapshot)
      ? data.rosterSnapshot as Record<string, unknown>
      : null,
    draftSets: Array.isArray(data.draftSets)
      ? data.draftSets as PadelGameResultDraftSetPayload[]
      : [],
    draftPairings: Array.isArray(data.draftPairings)
      ? data.draftPairings as PadelGameResultSetPairingPayload[]
      : [],
    attachments: Array.isArray(data.attachments) ? data.attachments : [],
    openedBy: isRecord(data.openedBy) ? data.openedBy as Record<string, unknown> : null,
    lastTouchedBy: isRecord(data.lastTouchedBy) ? data.lastTouchedBy as Record<string, unknown> : null,
    lastTouchedAt: pickString(data, ["lastTouchedAt"]),
    raw: payload,
  };
}

function pickSplitPaymentTransactionId(payload: unknown): string | null {
  if (!isRecord(payload)) return null;

  const direct = pickString(payload, ["transactionId", "transactionUuid", "id", "uuid"]);
  if (direct) return direct;

  const nested = isRecord(payload.transaction)
    ? payload.transaction as Record<string, unknown>
    : null;
  return pickString(nested ?? {}, ["transactionId", "transactionUuid", "id", "uuid"]);
}

async function requestPadelGameResultAction(
  gameId: string,
  action: "state" | "submit" | "confirm" | "dispute" | "accept-correction" | "expire",
  payload?: PadelGameResultSubmitPayload | PadelGameResultActionPayload,
): Promise<ApiResult<PadelGameResultActionResponse>> {
  const normalizedGameId = gameId.trim();
  if (!normalizedGameId) {
    return {
      data: null,
      error: { status: 400, message: "Не указан gameId для результата матча" },
      status: 400,
    };
  }

  const baseUrl = getServ2Origin() || "";
  const encodedGameId = encodeURIComponent(normalizedGameId);
  const method = action === "state" ? "GET" : "POST";
  const query = new URLSearchParams();
  const phone = isRecord(payload)
    ? pickString(payload, ["phone", "playerPhone", "senderPhone", "confirmerPhone", "disputerPhone"])
    : null;
  if (method === "GET" && phone) {
    query.set("phone", phone);
  }
  const suffix = query.toString() ? `?${query.toString()}` : "";
  const url = `/lk/games/${encodedGameId}/result/${action}${suffix}`;

  const submitController = action === "submit" ? new AbortController() : null;
  let submitTimedOut = false;
  const submitTimeoutId = submitController
    ? globalThis.setTimeout(() => {
        submitTimedOut = true;
        submitController.abort();
      }, 10_000)
    : null;

  let response: ApiResult<unknown>;
  try {
    response = await request<unknown>(url, {
      method,
      baseUrl,
      auth: true,
      retries: action === "submit" ? 0 : 1,
      ...(action === "state" ? { nonRetryableStatuses: [404] } : {}),
      ...(submitController ? { signal: submitController.signal } : {}),
      ...(method === "POST" ? { body: JSON.stringify(payload ?? {}) } : {}),
    });
  } finally {
    if (submitTimeoutId != null) {
      globalThis.clearTimeout(submitTimeoutId);
    }
  }

  if (submitTimedOut && response.error && response.status == null) {
    return {
      data: null,
      error: {
        status: null,
        message: "Сохранение заняло слишком много времени. Повторите отправку — результат не продублируется.",
        raw: response.error.raw,
      },
      status: null,
    };
  }

  if (response.error) {
    return {
      data: null,
      error: action === "state" && response.status === 404
        ? { ...response.error, message: "Игра недоступна" }
        : response.error,
      status: response.status,
    };
  }

  return {
    data: normalizePadelGameResultActionResponse(response.data),
    error: null,
    status: response.status,
  };
}

async function requestPadelGameResultSession(
  gameId: string,
  action: "open" | "update",
  payload: PadelGameResultSessionRequestPayload = {},
  sessionId?: string,
): Promise<ApiResult<PadelGameResultSessionResponse>> {
  const normalizedGameId = gameId.trim();
  if (!normalizedGameId) {
    return {
      data: null,
      error: { status: 400, message: "Не указан gameId для сессии результата" },
      status: 400,
    };
  }

  const baseUrl = getServ2Origin() || "";
  const encodedGameId = encodeURIComponent(normalizedGameId);
  const normalizedSessionId = (sessionId || payload.sessionId || "").trim();
  if (action === "update" && !normalizedSessionId) {
    return {
      data: null,
      error: { status: 400, message: "Не указан sessionId для обновления черновика результата" },
      status: 400,
    };
  }

  const url = action === "open"
    ? `/lk/games/${encodedGameId}/result/session/open`
    : `/lk/games/${encodedGameId}/result/session/${encodeURIComponent(normalizedSessionId)}`;

  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = globalThis.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 8_000);
  let response: ApiResult<unknown>;
  try {
    response = await request<unknown>(url, {
      method: action === "open" ? "POST" : "PATCH",
      baseUrl,
      auth: true,
      retries: action === "open" ? 1 : 0,
      signal: controller.signal,
      body: JSON.stringify(payload ?? {}),
    });
  } finally {
    globalThis.clearTimeout(timeoutId);
  }

  if (timedOut && response.error && response.status == null) {
    return {
      data: null,
      error: {
        status: null,
        message: "Не удалось быстро сохранить черновик. Финальная отправка результата останется доступна.",
        raw: response.error.raw,
      },
      status: null,
    };
  }

  if (response.error) {
    return {
      data: null,
      error: response.error,
      status: response.status,
    };
  }

  return {
    data: normalizePadelGameResultSessionResponse(response.data),
    error: null,
    status: response.status,
  };
}

export async function apiFetchPadelGameResultState(
  gameId: string,
  params: { phone?: string | null } = {},
) {
  return requestPadelGameResultAction(gameId, "state", params);
}

export async function apiSubmitPadelGameResult(
  gameId: string,
  payload: PadelGameResultSubmitPayload,
) {
  return requestPadelGameResultAction(gameId, "submit", payload);
}

export async function apiConfirmPadelGameResult(
  gameId: string,
  payload: PadelGameResultActionPayload,
) {
  return requestPadelGameResultAction(gameId, "confirm", payload);
}

export async function apiDisputePadelGameResult(
  gameId: string,
  payload: PadelGameResultActionPayload,
) {
  return requestPadelGameResultAction(gameId, "dispute", payload);
}

export async function apiAcceptPadelGameResultCorrection(
  gameId: string,
  payload: PadelGameResultActionPayload,
) {
  return requestPadelGameResultAction(gameId, "accept-correction", payload);
}

export async function apiExpirePadelGameResult(
  gameId: string,
  payload: PadelGameResultActionPayload = {},
) {
  return requestPadelGameResultAction(gameId, "expire", payload);
}

export async function apiOpenPadelGameResultSession(
  gameId: string,
  payload: PadelGameResultSessionRequestPayload,
) {
  return requestPadelGameResultSession(gameId, "open", payload);
}

export async function apiUpdatePadelGameResultSession(
  gameId: string,
  sessionId: string,
  payload: PadelGameResultSessionRequestPayload,
) {
  return requestPadelGameResultSession(gameId, "update", payload, sessionId);
}

function normalizePadelSplitPaymentResult(payload: unknown): PadelSplitPaymentResult | null {
  if (!isRecord(payload)) return null;

  const data = isRecord(payload.data) ? payload.data : payload;
  const toPayMinor = pickNumeric(data, ["toPayMinor", "amountMinor"]);
  const toPayRaw = pickNumeric(data, ["toPay", "amount"]) ?? 0;
  const toPay = toPayMinor != null
    ? toPayMinor / 100
    : (toPayRaw > 10000 ? toPayRaw / 100 : toPayRaw);
  const paymentModes = Array.isArray(data.paymentModes)
    ? data.paymentModes
      .filter((item): item is Record<string, unknown> => isRecord(item))
      .map((item) => ({
        id: pickString(item, ["id"]) ?? "",
        label: pickString(item, ["label"]),
        productId: pickString(item, ["productId"]),
        productName: pickString(item, ["productName"]),
        type: pickString(item, ["type"]),
      }))
      .filter((item) => item.id.length > 0)
    : [];

  return {
    paymentRef: pickString(data, ["paymentRef", "ref"]) ?? null,
    ...(data.checkoutStored === true ? { checkoutStored: true as const } : {}),
    ...(data.serverCardId !== undefined ? { serverCardId: pickString(data, ["serverCardId"]) } : {}),
    operationId: pickString(data, ["operationId"]) ?? null,
    gameId: pickString(data, ["gameId"]) ?? null,
    settlementState: pickString(data, ["settlementState"]) ?? null,
    paymentUrl: extractPaymentUrl(data),
    toPay,
    toPayMinor,
    shareAmount: pickNumeric(data, ["shareAmount"]) ?? null,
    shareAmountMinor: pickNumeric(data, ["shareAmountMinor"]) ?? null,
    baseShareAmount: pickNumeric(data, ["baseShareAmount"]) ?? null,
    baseShareAmountMinor: pickNumeric(data, ["baseShareAmountMinor"]) ?? null,
    discountAmount: pickNumeric(data, ["discountAmount"]) ?? null,
    discountAmountMinor: pickNumeric(data, ["discountAmountMinor"]) ?? null,
    deadlineAt: pickString(data, ["deadlineAt"]) ?? null,
    exerciseId: pickString(data, ["exerciseId", "vivaExerciseId"]) ?? null,
    bookingId: pickString(data, ["bookingId"]) ?? null,
    productId: pickString(data, ["productId"]) ?? null,
    transactionId: pickSplitPaymentTransactionId(data),
    spot: pickNumeric(data, ["spot"]) ?? null,
    directionId: pickNumeric(data, ["directionId", "vivaDirectionId"]) ?? null,
    exerciseTypeId: pickNumeric(data, ["exerciseTypeId", "vivaExerciseTypeId"]) ?? null,
    totalAmount: pickNumeric(data, ["totalAmount"]) ?? null,
    oneTimeBaseAmount: pickNumeric(data, ["oneTimeBaseAmount"]) ?? null,
    assembleDeadlineAt: pickString(data, ["assembleDeadlineAt"]) ?? null,
    selectedPaymentMode: pickString(data, ["selectedPaymentMode", "paymentMode"]) ?? null,
    paymentModes,
    subscriptionProductId: pickString(data, ["subscriptionProductId"]) ?? null,
    subscriptionProductName: pickString(data, ["subscriptionProductName"]) ?? null,
    oneTimeProductId: pickString(data, ["oneTimeProductId"]) ?? null,
    oneTimeProductName: pickString(data, ["oneTimeProductName"]) ?? null,
    pricingPolicy: isRecord(data.pricingPolicy) ? data.pricingPolicy : null,
    raw: payload,
  };
}

function resolvePadelSplitPendingError(payload: unknown, status: ApiStatus): ApiError | null {
  if (!isRecord(payload)) return null;
  const data = isRecord(payload.data) ? payload.data : payload;
  const state = String(data.state || "").trim().toUpperCase();
  if (state !== "PENDING_CONFIRMATION") return null;
  return {
    status,
    message: pickString(data, ["message"]) || "Запись ожидает подтверждения Viva. Повторите проверку.",
    raw: payload,
  };
}

function buildPadelSplitPaymentPayload(params: PadelSplitPaymentParams): Record<string, unknown> {
  const normalizedClientSubscriptionId =
    params.clientSubscriptionId?.trim()
    || null;
  const normalizedSubscriptionId = params.subscriptionId?.trim() || null;

  return {
    ...(params.reservationId ? { reservationId: params.reservationId } : {}),
    date: params.date,
    fromTime: params.fromTime,
    toTime: params.toTime,
    activeTo: params.activeTo ?? null,
    exerciseId: params.exerciseId ?? null,
    vivaExerciseId: params.exerciseId ?? null,
    studioId: params.studioId,
    roomId: params.roomId,
    masterServiceId: params.masterServiceId?.trim() || null,
    subServiceIds: Array.from(new Set(
      (params.subServiceIds ?? []).map((value) => value.trim()).filter(Boolean),
    )),
    studioName: params.studioName ?? null,
    roomName: params.roomName ?? null,
    clientId: params.clientId ?? null,
    clientPhone: params.clientPhone ?? null,
    paymentRef: params.paymentRef ?? null,
    paymentMode: params.paymentMode ?? null,
    clientSubscriptionId: normalizedClientSubscriptionId,
    subscriptionId: normalizedSubscriptionId,
    baseRedirectUrl: params.baseRedirectUrl ?? null,
    successUrl: params.successUrl ?? params.baseRedirectUrl ?? null,
    failUrl: params.failUrl ?? params.baseRedirectUrl ?? null,
    shareCount: params.shareCount,
    shareAmount: params.shareAmount,
    totalAmount: params.totalAmount ?? null,
    oneTimeBaseAmount: params.oneTimeBaseAmount ?? null,
    shareAmountIncludesDuration: params.shareAmountIncludesDuration === true,
    durationMinutes: params.durationMinutes ?? null,
    maxClientsCount: params.maxClientsCount ?? params.shareCount,
    spot: params.spot ?? null,
    vivaDirectionId: params.vivaDirectionId ?? null,
    vivaExerciseTypeId: params.vivaExerciseTypeId ?? null,
    paymentDeadlineMinutes: params.paymentDeadlineMinutes ?? null,
    ...(typeof params.createPrivate === "boolean" && params.paymentMode === "subscription"
      ? { createPrivate: params.createPrivate } : {}),
    ...(params.createCard && params.paymentMode === "subscription" ? { createCard: params.createCard } : {}),
    expectedPricingPolicy: params.expectedPricingPolicy ?? null,
  };
}

function buildPadelSplitIdempotencyKey(
  scope: "create" | "join",
  params: PadelSplitPaymentParams,
  gameId?: string | null,
) {
  const seed = [
    scope,
    gameId,
    params.clientId,
    params.clientPhone,
    params.clientSubscriptionId,
    params.exerciseId,
    params.date,
    params.fromTime,
    params.toTime,
    params.roomId,
    params.spot,
  ].map((value) => String(value ?? "").trim()).join("|");
  const hashPart = (value: string) => {
    let hash = 2166136261;
    for (let index = 0; index < value.length; index += 1) {
      hash ^= value.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  };
  return `lk-split-${scope}-${hashPart(seed)}${hashPart([...seed].reverse().join(""))}`;
}

let browserSubscriptionRejoinTracker: SubscriptionRejoinTracker | null = null;
function getSubscriptionRejoinTracker(): SubscriptionRejoinTracker {
  if (!browserSubscriptionRejoinTracker) {
    let storage: Storage | null = null;
    try { if (typeof window !== "undefined") storage = window.localStorage; } catch { /* memory only */ }
    browserSubscriptionRejoinTracker = new SubscriptionRejoinTracker(storage);
  }
  return browserSubscriptionRejoinTracker;
}

function buildPadelSplitRequest(
  path: string,
  scope: "create" | "join",
  params: PadelSplitPaymentParams,
  gameId?: string | null,
) {
  // The trusted checkout dispatcher uses the same operation across reloads.
  if (scope === "join" && params.reservationId) {
    const operationId = params.reservationId;
    return {
      path: params.paymentMode === "subscription" ? path + "?operationId=" + encodeURIComponent(operationId) : path,
      options: { auth: true as const }, operationId,
    };
  }
  const operationId = params.paymentMode === "subscription"
    ? (scope === "join"
      ? getSubscriptionRejoinTracker().resolve(buildPadelSplitIdempotencyKey(scope, params, gameId))
      : getSplitCreateAttempts().resolve(buildPadelSplitIdempotencyKey(scope, params, gameId)))
    : String(params.paymentRef || "").trim();
  if (params.paymentMode !== "subscription") {
    return { path, options: { auth: true as const }, operationId };
  }
  return {
    path: `${path}?operationId=${encodeURIComponent(operationId)}`,
    options: { auth: true as const },
    operationId,
  };
}

const PADEL_SPLIT_SUBSCRIPTION_TIMEOUT_MS = 10_000;
const PADEL_RESIDENCY_JOIN_TIMEOUT_MS = 35_000;
let browserPadelSplitAmbiguityGuard: SplitPaymentAmbiguityGuard | null = null;

function getBrowserPadelSplitAmbiguityGuard(): SplitPaymentAmbiguityGuard | null {
  if (typeof window === "undefined") return null;
  if (!browserPadelSplitAmbiguityGuard) {
    let storage: Storage | null = null;
    try {
      storage = window.localStorage;
    } catch {
      storage = null;
    }
    browserPadelSplitAmbiguityGuard = new SplitPaymentAmbiguityGuard(storage);
  }
  return browserPadelSplitAmbiguityGuard;
}

function hashPadelSplitAmbiguityKey(value: string): string {
  const hashPart = (source: string) => {
    let hash = 2166136261;
    for (let index = 0; index < source.length; index += 1) {
      hash ^= source.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  };
  return `${hashPart(value)}${hashPart([...value].reverse().join(""))}`;
}

function buildPadelSplitAmbiguityScope(
  splitRequest: ReturnType<typeof buildPadelSplitRequest>,
  params: PadelSplitPaymentParams,
): string {
  return hashPadelSplitAmbiguityKey([
    splitRequest.path.split("?", 1)[0],
    params.clientId,
    params.clientPhone,
    params.exerciseId,
    params.date,
    params.fromTime,
    params.toTime,
    params.roomId,
  ].map((value) => String(value ?? "").trim()).join("|"));
}

function buildPadelSplitAmbiguityIntent(
  splitRequest: ReturnType<typeof buildPadelSplitRequest>,
  params: PadelSplitPaymentParams,
): string {
  return hashPadelSplitAmbiguityKey([
    splitRequest.path,
    params.paymentMode,
    params.clientSubscriptionId,
    params.spot,
  ].map((value) => String(value ?? "").trim()).join("|"));
}

function markPadelSplitDecisionSettled(
  splitRequest: ReturnType<typeof buildPadelSplitRequest>,
  params: PadelSplitPaymentParams,
): void {
  getBrowserPadelSplitAmbiguityGuard()?.markSettled(
    buildPadelSplitAmbiguityScope(splitRequest, params),
    buildPadelSplitAmbiguityIntent(splitRequest, params),
  );
}

async function requestPadelSplitPayment(
  splitRequest: ReturnType<typeof buildPadelSplitRequest>,
  baseUrl: string,
  params: PadelSplitPaymentParams,
  signal?: AbortSignal,
): Promise<ApiResult<unknown>> {
  const ambiguityGuard = getBrowserPadelSplitAmbiguityGuard();
  const ambiguityScope = buildPadelSplitAmbiguityScope(splitRequest, params);
  const ambiguityIntent = buildPadelSplitAmbiguityIntent(splitRequest, params);
  if (ambiguityGuard && !ambiguityGuard.canStart(ambiguityScope, ambiguityIntent)) {
    return {
      data: null,
      error: {
        status: 409,
        message: "Предыдущая попытка ещё не подтверждена. Повторите тот же запрос.",
        raw: { code: "SUBSCRIPTION_AMBIGUOUS_INTENT_LOCKED" },
      },
      status: 409,
    };
  }

  const requestOptions: RequestOptions = {
    method: "POST",
    baseUrl,
    ...splitRequest.options,
    retries: 0,
    body: JSON.stringify(buildPadelSplitPaymentPayload(params)),
    ...(signal ? { signal } : {}),
  };

  if (params.paymentMode !== "subscription") {
    const response = await request<unknown>(splitRequest.path, requestOptions);
    ambiguityGuard?.markSettled(ambiguityScope, ambiguityIntent);
    return response;
  }

  try {
    const response = await runWithAbortTimeout(
      splitRequest.path.startsWith("/lk/games/split/create?")
        ? 16_000
        : splitRequest.path.includes("/split/join?") && params.joinQuoteProductId === RESIDENCY_PRODUCT_ID
          ? PADEL_RESIDENCY_JOIN_TIMEOUT_MS : PADEL_SPLIT_SUBSCRIPTION_TIMEOUT_MS,
      (signal) => request<unknown>(splitRequest.path, { ...requestOptions, signal }),
      requestOptions.signal ?? undefined,
    );
    const ambiguous = splitRequest.path.startsWith("/lk/games/split/create?")
      ? isAmbiguousSplitCreate(response)
      : hasPadelSplitAmbiguousState(response.data)
        || hasPadelSplitAmbiguousState(response.error?.raw)
        || (response.error != null && ((response.status ?? 0) >= 500 || response.status === null));
    if (ambiguous || response.error == null) {
      ambiguityGuard?.markAmbiguous(ambiguityScope, ambiguityIntent);
    } else if (!isSplitCreatePreDispatchRefusal(response.error, splitRequest.operationId)) {
      ambiguityGuard?.markSettled(ambiguityScope, ambiguityIntent);
    }
    return response;
  } catch (error) {
    ambiguityGuard?.markAmbiguous(ambiguityScope, ambiguityIntent);
    if (!isRequestTimeoutError(error)) throw error;
    return {
      data: null,
      error: {
        status: null,
        message: "Не удалось подтвердить условия подписки: превышено время ожидания",
        raw: { code: error.code, timeoutMs: error.timeoutMs },
      },
      status: null,
    };
  }
}

// The gateway accepts a subscription request and can answer PENDING_CONFIRMATION when Viva or
// the managed entitlement service has not finished confirming the booking yet. Keep the
// operationId fixed for the entire poll: existing operations retain their atomic claim.
// Missing operations can enter fresh validation; this is not a read-only status endpoint.
// Terminal released responses stop polling and require a subsequent user submission.
interface PadelSplitPendingPollOptions {
  delaysMs?: readonly number[];
  wait?: (delayMs: number) => Promise<void>;
  signal?: AbortSignal;
  onRecovery?: () => void;
  recoveryOnly?: boolean;
}

async function requestPadelSplitJoinWithPendingPoll(
  splitRequest: ReturnType<typeof buildPadelSplitRequest>,
  baseUrl: string,
  params: PadelSplitPaymentParams,
  options: PadelSplitPendingPollOptions | null = null,
): Promise<ApiResult<unknown>> {
  const resolvedOptions = options ?? {};
  const delaysMs = resolvedOptions.delaysMs ?? SUBSCRIPTION_BOOKING_CONFIRMATION_DELAYS_MS;
  const wait = resolvedOptions.wait ?? (async (delayMs) => {
    await new Promise((resolve) => {
      globalThis.setTimeout(resolve, delayMs);
    });
  });
  let response = await requestPadelSplitPayment(splitRequest, baseUrl, params);
  if (params.reservationId || params.paymentMode !== "subscription") return response;
  for (const delayMs of delaysMs) {
    if (response.error || !resolvePadelSplitPendingError(response.data, response.status)) {
      return response;
    }
    await wait(delayMs);
    response = await requestPadelSplitPayment(splitRequest, baseUrl, params);
  }
  return response;
}

let browserSplitCreateAttempts: SplitCreateAttempts | null = null;
let splitAttemptSession: string | null = null;
function getSplitCreateAttempts(): SplitCreateAttempts {
  const session = readAuthToken();
  if (!browserSplitCreateAttempts || splitAttemptSession !== session) {
    splitAttemptSession = session;
    let storage: Storage | null = null;
    try { if (typeof window !== "undefined") storage = window.localStorage; } catch { /* active-tab memory fallback */ }
    browserSplitCreateAttempts = new SplitCreateAttempts(storage);
  }
  return browserSplitCreateAttempts;
}
type SplitCreateIdentity = Pick<PadelSplitPaymentParams, "date" | "fromTime" | "toTime" | "roomId"
  | "clientId" | "clientPhone" | "clientSubscriptionId" | "spot">;
export function hasPendingPadelSplitCreate(params: SplitCreateIdentity): boolean {
  const attempts = getSplitCreateAttempts();
  return attempts.has(attempts.resolve(buildPadelSplitIdempotencyKey("create", params as PadelSplitPaymentParams)));
}
export function completePadelSplitCreate(operationId: string | null | undefined): void {
  if (operationId) getSplitCreateAttempts().complete(operationId);
}

// An accepted/ambiguous CREATE is never replayed. Only the authenticated GET reader
// may recover its result. Keep the original paymentRef until the LK card is saved.
async function requestPadelSplitCreateWithPendingPoll(
  splitRequest: ReturnType<typeof buildPadelSplitRequest>,
  baseUrl: string,
  params: PadelSplitPaymentParams,
  options: PadelSplitPendingPollOptions | null = null,
): Promise<ApiResult<unknown>> {
  const retryRequired = (): ApiResult<unknown> => ({ data: null, status: 409, error: {
    status: 409, message: "Проверка этой попытки завершена. Нажмите кнопку создания игры ещё раз.",
    raw: { code: "SPLIT_CREATE_RESULT_RETRY_REQUIRED" },
  } });
  if (params.paymentMode !== "subscription") {
    if (options?.recoveryOnly) return retryRequired();
    return requestPadelSplitPayment(splitRequest, baseUrl, params, options?.signal);
  }
  const session = readAuthToken();
  const stopped = () => ({ data: null, status: 409, error: { status: 409,
    message: "Проверка остановлена. Откройте бронирования в личном кабинете.", raw: { code: "SPLIT_CREATE_RESULT_CANCELLED" } } });
  if (!session || options?.signal?.aborted) return stopped();
  const splitCreateAttempts = getSplitCreateAttempts();
  if (splitRequest.operationId.length > 116) {
    return { data: null, status: 409, error: { status: 409, raw: { code: "SPLIT_CREATE_RESULT_RETRY_REQUIRED" },
      message: "Лимит повторных попыток достигнут. Проверьте записи в ЛК и обратитесь к администратору." } };
  }
  const attempt = options?.recoveryOnly
    ? { paymentRef: splitCreateAttempts.paymentRef(splitRequest.operationId), recoveryOnly: true }
    : splitCreateAttempts.begin(splitRequest.operationId, params.paymentRef || "");
  if (!attempt.paymentRef) return retryRequired();
  params = { ...params, paymentRef: attempt.paymentRef };
  let response: ApiResult<unknown>;
  try {
    response = attempt.recoveryOnly
      ? pendingSplitCreateResult(splitRequest.operationId)
      : await requestPadelSplitPayment(splitRequest, baseUrl, params, options?.signal);
  } catch (error) {
    if (readAuthToken() !== session || options?.signal?.aborted) return stopped();
    throw error;
  }
  if (readAuthToken() !== session || options?.signal?.aborted) return stopped();
  if (!isAmbiguousSplitCreate(response)) {
    if (response.error && !splitCreateAttempts.completeIfMatches(splitRequest.operationId, attempt.paymentRef)) {
      return pendingSplitCreateResult(splitRequest.operationId);
    }
    return response;
  }
  options?.onRecovery?.();
  const binding: SplitCreateResultBinding = {
    operationId: splitRequest.operationId, paymentRef: attempt.paymentRef,
    clientSubscriptionId: params.clientSubscriptionId || "", studioId: params.studioId, roomId: params.roomId,
    fromTime: `${params.date}T${params.fromTime}:00+03:00`,
    toTime: moscowBookingEndIso(params.date, params.fromTime, params.toTime),
  };
  const query = new URLSearchParams({ operationId: binding.operationId });
  const recovered = await recoverSplitCreateResult(binding, (remainingMs) => runWithAbortTimeout(remainingMs,
    (signal) => request<unknown>(`/lk/games/split/create-result?${query}`, {
      method: "GET", baseUrl, auth: true, retries: 0, cache: "no-store", signal,
    }), options?.signal), {
    signal: options?.signal, session: readAuthToken, delaysMs: options?.delaysMs, wait: options?.wait,
  });
  if (recovered.status === 409 && recovered.error?.verifiedSplitCancellation && isRecord(recovered.error.raw)
    && recovered.error.raw.code === "SPLIT_CREATE_CANCELLED" && recovered.error.raw.operationId === binding.operationId) {
    if (!splitCreateAttempts.retire(binding.operationId, attempt.paymentRef)) return pendingSplitCreateResult(binding.operationId);
    markPadelSplitDecisionSettled(splitRequest, params);
    return recovered;
  }
  if (!recovered.error && recovered.status === 200 && isRecord(recovered.data)
    && typeof recovered.data.paymentRef === "string") splitCreateAttempts.adopt(splitRequest.operationId, recovered.data.paymentRef);
  return recovered;
}

export async function apiCreatePadelSplitGamePayment(
  params: PadelSplitPaymentParams,
  options: PadelSplitPendingPollOptions = {},
) {
  const baseUrl = getServ2Origin() || "";
  const studioId = params.studioId?.trim() || null;
  const roomId = params.roomId?.trim() || null;
  const fromDate = params.date?.trim() || null;
  const fromTime = params.fromTime?.trim() || null;
  const toTime = params.toTime?.trim() || null;
  const clientPhone = params.clientPhone?.trim() || null;
  const paymentRef = params.paymentRef?.trim() || null;

  if (!studioId || !roomId || !fromDate || !fromTime || !toTime || !clientPhone || !paymentRef) {
    return {
      data: null as PadelSplitPaymentResult | null,
      error: {
        status: 400,
        message: "Недостаточно данных для split-оплаты",
      },
      status: 400 as ApiStatus,
    };
  }

  const splitRequest = buildPadelSplitRequest(
    "/lk/games/split/create",
    "create",
    params,
  );
  const response = await requestPadelSplitCreateWithPendingPoll(splitRequest, baseUrl, params, options);

  if (response.error) {
    return {
      data: null as PadelSplitPaymentResult | null,
      error: response.error,
      status: response.status,
    };
  }

  const pendingError = resolvePadelSplitPendingError(response.data, response.status);
  if (pendingError) {
    return {
      data: null as PadelSplitPaymentResult | null,
      error: pendingError,
      status: response.status,
    };
  }

  const parsed = normalizePadelSplitPaymentResult(response.data);
  if (!parsed) {
    return {
      data: null as PadelSplitPaymentResult | null,
      error: {
        status: response.status,
        message: "Не удалось разобрать ответ split-оплаты",
        raw: response.data,
      },
      status: response.status,
    };
  }
  if (!hasDeterministicSubscriptionDecision(parsed, params.paymentMode, {
    action: "create",
    paymentRef: getSplitCreateAttempts().paymentRef(splitRequest.operationId) ?? paymentRef,
    operationId: splitRequest.operationId,
  })) {
    return {
      data: null as PadelSplitPaymentResult | null,
      error: {
        status: response.status,
        message: "Сервер не подтвердил результат применения подписки",
        raw: { code: "RESPONSE_CONTRACT_INVALID", response: response.data },
      },
      status: response.status,
    };
  }
  if (params.paymentMode === "subscription") {
    markPadelSplitDecisionSettled(splitRequest, params);
    // Legacy free-success packets omit operationId. The verified request owns
    // this reference; retain it so LK persistence can close the right journal entry.
    parsed.operationId = splitRequest.operationId;
  }

  return {
    data: parsed,
    error: null,
    status: response.status,
  };
}

export async function apiCreatePadelSplitParticipantPayment(
  gameId: string,
  params: PadelSplitPaymentParams,
) {
  const normalizedGameId = gameId.trim();
  const baseUrl = getServ2Origin() || "";
  const exerciseId = params.exerciseId?.trim() || null;
  const studioId = params.studioId?.trim() || null;
  const clientPhone = params.clientPhone?.trim() || null;
  const paymentRef = params.paymentRef?.trim() || null;

  if (!normalizedGameId || !exerciseId || !studioId || !clientPhone || !paymentRef) {
    return {
      data: null as PadelSplitPaymentResult | null,
      error: {
        status: 400,
        message: "Недостаточно данных для оплаты участия",
      },
      status: 400 as ApiStatus,
    };
  }

  const splitRequest = buildPadelSplitRequest(
    `/lk/games/${encodeURIComponent(normalizedGameId)}/split/join`,
    "join",
    params,
    normalizedGameId,
  );
  const response = await requestPadelSplitJoinWithPendingPoll(splitRequest, baseUrl, params);

  if (response.error) {
    if (params.paymentMode === "subscription") {
      // A terminal release only prepares the NEXT user submission. Never advance
      // the operation inside the pending poll or repeat this call automatically.
      getSubscriptionRejoinTracker().rememberReleased(splitRequest.operationId, response.status, response.error.raw);
    }
    return {
      data: null as PadelSplitPaymentResult | null,
      error: response.error,
      status: response.status,
    };
  }

  const pendingError = resolvePadelSplitPendingError(response.data, response.status);
  if (pendingError) {
    return {
      data: null as PadelSplitPaymentResult | null,
      error: pendingError,
      status: response.status,
    };
  }

  const parsed = normalizePadelSplitPaymentResult(response.data);
  if (!parsed) {
    return {
      data: null as PadelSplitPaymentResult | null,
      error: {
        status: response.status,
        message: "Не удалось разобрать ответ оплаты участия",
        raw: response.data,
      },
      status: response.status,
    };
  }
  if (!hasDeterministicSubscriptionDecision(parsed, params.paymentMode, {
    action: "join",
    paymentRef,
    operationId: splitRequest.operationId,
    exerciseId,
    gameId: normalizedGameId,
  })) {
    return {
      data: null as PadelSplitPaymentResult | null,
      error: {
        status: response.status,
        message: "Сервер не подтвердил результат применения подписки",
        raw: { code: "RESPONSE_CONTRACT_INVALID", response: response.data },
      },
      status: response.status,
    };
  }
  if (params.paymentMode === "subscription") {
    markPadelSplitDecisionSettled(splitRequest, params);
  }

  return {
    data: parsed,
    error: null,
    status: response.status,
  };
}

export async function apiCancelPadelSplitParticipantBookings(
  gameId: string,
  payload: {
    exerciseId?: string | null;
    bookingIds: string[];
    bookingItems?: Array<{
      bookingId: string;
      clientId?: string | null;
    }>;
    clientId?: string | null;
    playerId?: string | null;
    playerPhone?: string | null;
    playerName?: string | null;
    reason?: string | null;
  },
) {
  const normalizedGameId = gameId.trim();
  const baseUrl = getServ2Origin() || "";
  const bookingItems = Array.from(new Map(
    (payload.bookingItems ?? [])
      .map((item) => {
        const bookingId = String(item.bookingId || "").trim();
        if (!bookingId) return null;
        const clientId = String(item.clientId ?? "").trim() || null;
        return [bookingId, { bookingId, clientId }] as const;
      })
      .filter((item): item is readonly [string, { bookingId: string; clientId: string | null }] => Boolean(item)),
  ).values());
  const bookingIds = Array.from(new Set(
    [
      ...(payload.bookingIds ?? []),
      ...bookingItems.map((item) => item.bookingId),
    ]
      .map((item) => item.trim())
      .filter(Boolean),
  ));

  if (!normalizedGameId || bookingIds.length === 0) {
    return {
      data: null as PadelSplitParticipantCancelResult | null,
      error: {
        status: 400,
        message: "Недостаточно данных для удаления игрока из Viva",
      },
      status: 400 as ApiStatus,
    };
  }

  return request<PadelSplitParticipantCancelResult>(
    `/lk/games/${encodeURIComponent(normalizedGameId)}/split/leave`,
    {
      method: "POST",
      baseUrl,
      auth: true,
      retries: 0,
      body: JSON.stringify({
        bookingIds,
        ...(bookingItems.length > 0 ? { bookingItems } : {}),
        // Split leave resolves the exercise from the stored game, not the caller.
        clientId: payload.clientId ?? payload.playerId ?? bookingItems.find((item) => item.clientId)?.clientId ?? null,
        playerId: payload.playerId ?? null,
        playerPhone: payload.playerPhone ?? null,
        playerName: payload.playerName ?? null,
        reason: payload.reason ?? "PLAYER_LEFT",
      }),
    },
  );
}

export async function apiTransferPadelGameOrganizer(
  gameId: string,
  successorId: string,
  expectedUpdatedAt: string,
) {
  return request<{ ok: boolean; state: "ORGANIZER_TRANSFERRED" | "CONFLICT";
    gameId: string; successorId?: string; message: string }>(
    `/lk/games/${encodeURIComponent(gameId.trim())}/organizer/transfer`,
    { method: "POST", baseUrl: getServ2Origin() || "", auth: true, retries: 0,
      body: JSON.stringify({ successorId, expectedUpdatedAt }) },
  );
}

export async function apiReconcilePadelGameCancellation(gameId: string) {
  const session = readAuthToken();
  const check = () => request<{ ok: boolean; gameId: string; state: "CANCELLED" | "ACTIVE" | "ACTIVE_REPLACEMENT" | "UNVERIFIED" }>(
    `/lk/games/${encodeURIComponent(gameId.trim())}/cancellation/status`,
    { method: "POST", auth: true, retries: 0, baseUrl: getServ2Origin() || "", body: "{}" },
  );
  const first = await check();
  const failure = first.error?.raw as { state?: string; code?: string; gameId?: string } | undefined;
  if (!session || first.status !== 503 || failure?.state !== "UNVERIFIED" || failure.gameId !== gameId.trim()
    || !["VIVA_SERVICE_TOKEN_REFRESH_IN_PROGRESS", "VIVA_SERVICE_TOKEN_REFRESH_SUPERSEDED",
      "VIVA_SERVICE_AUTH_UNAVAILABLE", "CANCELLATION_READ_UNAVAILABLE"].includes(failure.code ?? "")) return first;
  await new Promise(resolve => setTimeout(resolve, 1200));
  return session === readAuthToken() ? check() : first;
}

export async function apiLeavePadelGameAsCurrentUser(
  gameId: string,
  options: {
    refundMethod?: BookingCancellationRefundMethod | null;
  } = {},
) {
  const normalizedGameId = gameId.trim();
  if (!normalizedGameId) {
    return {
      data: null as PadelGameSelfLeaveResult | null,
      error: {
        status: 400,
        message: "Не указан gameId для выхода из игры",
      },
      status: 400 as ApiStatus,
    };
  }

  const baseUrl = getServ2Origin() || "";
  return request<PadelGameSelfLeaveResult>(
    `/lk/games/${encodeURIComponent(normalizedGameId)}/split/leave`,
    {
      method: "POST",
      baseUrl,
      auth: true,
      retries: 0,
      body: JSON.stringify({
        reason: "PLAYER_LEFT",
        ...(options.refundMethod ? { refundMethod: options.refundMethod } : {}),
      }),
    },
  );
}

export async function apiCleanupPadelGameByOrganizer(
  gameId: string,
  options: {
    force?: boolean;
    dryRun?: boolean;
    limit?: number;
    intent?: PadelGameOrganizerCleanupIntent;
    refundMethod?: BookingCancellationRefundMethod | null;
    cancellationActionId?: BookingCancellationAction["id"] | null;
    actorBookingId?: string | null;
  } = {},
) {
  const normalizedGameId = gameId.trim();
  if (!normalizedGameId) {
    return {
      data: null as PadelGameOrganizerCleanupResult | null,
      error: {
        status: 400,
        message: "Не указан gameId для удаления игры организатором",
      },
      status: 400 as ApiStatus,
    };
  }

  const baseUrl = getServ2Origin() || "";
  const safeLimit = Number.isFinite(options.limit)
    ? Math.max(1, Math.min(10, Math.floor(options.limit as number)))
    : 1;
  const actorBookingId = options.actorBookingId?.trim() || null;

  return request<PadelGameOrganizerCleanupResult>("/lk/games/split/cleanup", {
    method: "POST",
    baseUrl,
    auth: true,
    retries: 0,
    body: JSON.stringify({
      gameId: normalizedGameId,
      force: options.force ?? true,
      dryRun: options.dryRun === true,
      limit: safeLimit,
      ...(options.intent ? { intent: options.intent } : {}),
      ...(options.refundMethod ? { refundMethod: options.refundMethod } : {}),
      ...(options.cancellationActionId
        ? { cancellationActionId: options.cancellationActionId }
        : {}),
      ...(actorBookingId ? { actorBookingId } : {}),
    }),
  });
}

/** Staff-host-only canonical read. No Viva level fallback or bootstrap. */
export async function apiFetchFprStartRatings(clientIds: string[]) {
  return request<unknown>(`${getServ2Origin()}/lk/tournaments/fpr/start-ratings`, {
    method: "POST", auth: true, retries: 0,
    body: JSON.stringify({ clientIds }),
  });
}

export async function apiFetchPadelLiveRatings(
  players: PadelLiveRatingRequestPlayer[], mode: LevelDisplayRead = "refresh",
) {
  const ids = [...new Set(players.map(player => player.clientId?.trim())
    .filter((id): id is string => !!id && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(id)))];
  const data: PadelLiveRatingItem[] = [];
  const session = readAuthToken();
  const sessionCurrent = () => !!session && session === readAuthToken();
  const failure = (status: ApiStatus, message: string) => ({
    data: [] as PadelLiveRatingItem[], error: { status, message }, status,
  });
  if (!ids.length) return { data, error: null, status: 200 as ApiStatus };
  // Match the server's single Bearer credential. Never try another account
  // or forward a stored "Bearer ..." prefix as part of the credential.
  if (!session || !/^[!-~]+$/.test(session)) return failure(401, "Нужно войти в личный кабинет");
  const budgetMs = 6000;
  const deadline = performance.now() + budgetMs;
  const signal = AbortSignal.timeout(budgetMs);
  const timeout = () => failure(504, "Не удалось получить уровни вовремя");
  // Only public build metadata and a fixed read kind reach the access log.
  const build = callerBuild();
  const source = /^[a-f0-9]{40}$/.test(build) ? build : "unknown";
  const kind = mode === "list" ? "list" : "refresh";
  const path = `/lk/games/ratings/live?lkLevelBuild=${source}&lkLevelRead=${kind}`;
  for (let offset = 0; offset < ids.length; offset += 100) {
    if (!sessionCurrent()) return failure(401, "Нужно войти в личный кабинет");
    // A cold reader alone takes ~600 ms. Avoid dispatching a doomed tail
    // batch, and keep the all-or-nothing contract for roster refreshes.
    if (signal.aborted || (offset > 0 && deadline - performance.now() < 750)) return timeout();
    const batch = new Set(ids.slice(offset, offset + 100));
    const response = await request<unknown>(path, {
      method: "POST", baseUrl: getServ2Origin() || "", auth: true, sessionCurrent,
      retries: 0, signal, redirect: "error", cache: "no-store",
      body: JSON.stringify({ players: Array.from(batch, clientId => ({ clientId })) }),
    });
    if (!sessionCurrent()) return failure(401, "Сеанс изменился");
    if (signal.aborted || performance.now() >= deadline) return timeout();
    if (response.error) return { ...response, data: [] as PadelLiveRatingItem[] };
    const payload = response.data;
    if (response.status !== 200 || !isRecord(payload) || payload.ok !== true || !Array.isArray(payload.items)) {
      return failure(502, "Не удалось подтвердить уровни игроков");
    }
    const seen = new Set<string>();
    for (const row of payload.items) {
      if (!isRecord(row) || typeof row.clientId !== "string" || !batch.has(row.clientId)) continue;
      if (seen.has(row.clientId)) return failure(409, "Требуется сверка уровня");
      seen.add(row.clientId);
      if (row.source !== "CUP_CANONICAL") continue;
      if (row.status === "UNRATED" && row.rating === null && row.ratingNumeric === null) {
        data.push({ clientId: row.clientId, source: row.source, phoneNorm: null, name: null, rating: null, ratingNumeric: null });
        continue;
      }
      if (row.status !== "RATED"
        || typeof row.ratingNumeric !== "number" || !(row.ratingNumeric >= 1 && row.ratingNumeric <= 7)) continue;
      data.push({ clientId: row.clientId, source: row.source, phoneNorm: null, name: null,
        rating: typeof row.rating === "string" ? row.rating.trim() || null : null, ratingNumeric: row.ratingNumeric });
    }
  }
  return { data, error: null, status: 200 as ApiStatus };
}

interface MasterServicePriceParams {
  date: string;
  fromTime: string;
  toTime: string;
  studioId: string;
  roomId: string;
  subServiceIds: string[];
  masterServiceId?: string | null;
}

interface MasterServicePayParams extends MasterServicePriceParams {
  openingSelection?: { paymentRef: string; signal: AbortSignal; available: () => Promise<boolean> };
  scheduleCheckout?: { canSubmit: () => boolean; signal: AbortSignal };
  clientId?: string | null;
  clientPhone?: string | null;
  baseRedirectUrl?: string | null;
  promoCode?: string | null;
}

interface MasterServicePromoCheckParams extends MasterServicePriceParams {
  promoCode: string;
}

interface MasterServicePromoDiscountParams extends MasterServicePromoCheckParams {
  clientId: string;
}

export async function apiFetchMasterServicePrice(params: MasterServicePriceParams) {
  const studioId = params.studioId?.trim() || null;
  const roomId = params.roomId?.trim() || null;
  const fromDate = params.date?.trim() || null;
  const fromTime = params.fromTime?.trim() || null;
  const toTime = params.toTime?.trim() || null;

  if (!studioId || !roomId || !fromDate || !fromTime || !toTime) {
    return {
      data: null as number | null,
      error: {
        status: 400,
        message: "Недостаточно данных для расчета стоимости",
      },
      status: 400 as ApiStatus,
    };
  }

  const period = zavidovoPeriod(studioId, fromDate);
  if (period === "closed") {
    return { data: null as number | null, error: { status: 409, message: ZAVIDOVO_CLOSED }, status: 409 as ApiStatus };
  }
  const explicitMasterServiceId = params.masterServiceId?.trim() || null;
  const resolvedByStudio =
    ENABLE_MASTER_SERVICE_AUTO_DISCOVERY && !explicitMasterServiceId && studioId
      ? await resolveMasterServiceIdByStudio(studioId)
      : null;
  const fallbackMasterServiceId = studioId ? null : DEFAULT_GAMES_MASTER_SERVICE_ID;
  const masterServiceId =
    explicitMasterServiceId ??
    resolvedByStudio ??
    fallbackMasterServiceId;

  if (!masterServiceId) {
    return {
      data: null as number | null,
      error: {
        status: studioId ? 404 : 400,
        message: studioId
          ? "Для выбранной станции не настроен master-service ID"
          : "Не задан master-service ID",
      },
      status: (studioId ? 404 : 400) as ApiStatus,
    };
  }

  await bootstrapMasterService(masterServiceId, studioId);

  const cacheKey = `${masterServiceId}:${studioId}`;
  const preferredSubServiceId = masterServiceStudioPreferredSubServiceCache.get(cacheKey) ?? null;
  const cachedSubServiceIds = masterServiceStudioSubServicesCache.get(cacheKey) ?? [];
  const requestSubServiceIds = uniqueIds(params.subServiceIds ?? []);
  const fallbackSubServiceIds = uniqueIds([
    ...(preferredSubServiceId ? [preferredSubServiceId] : []),
    ...(cachedSubServiceIds.length > 0 ? [cachedSubServiceIds[0]] : []),
  ]);
  const subServiceIds =
    requestSubServiceIds.length > 0 ? requestSubServiceIds : fallbackSubServiceIds;

  if (subServiceIds.length === 0) {
    return {
      data: null as number | null,
      error: {
        status: 400,
        message: "Для выбранной станции не найдены подуслуги",
      },
      status: 400 as ApiStatus,
    };
  }

  const query = new URLSearchParams({
    studioId,
    roomId,
    subServiceIds: subServiceIds.join(","),
    fromTime,
    toTime,
    fromDate,
  });

  const result = await request<unknown>(
    `${API_BASE}/end-user/api/v1/${TENANT_KEY}/products/master-services/${masterServiceId}/price?${query.toString()}`,
    {
      method: "GET",
      auth: true,
      retries: 1,
    },
  );

  if (result.error) {
    return {
      data: null as number | null,
      error: result.error,
      status: result.status,
    };
  }

  if (period === "opening") {
    const expected = zavidovoOpeningAmount(fromTime, toTime);
    const service = zavidovoCourt(roomId);
    const quote = service && isRecord(result.data) ? result.data[service] : null;
    const actual = isRecord(quote) && (quote.to == null || quote.to === quote.from) ? quote.from : null;
    if (masterServiceId !== "26c3e2b0-0269-4404-9a42-037d5d218a2b" || !service
      || subServiceIds.length !== 1 || subServiceIds[0] !== service || expected === null || actual !== expected) {
      return { data: null as number | null, error: { status: 409, message: ZAVIDOVO_UNCONFIRMED }, status: 409 as ApiStatus };
    }
  }
  const price =
    extractPriceAmountForSubServices(result.data, subServiceIds) ??
    extractPriceAmount(result.data);
  if (price === null) {
    return {
      data: null as number | null,
      error: {
        status: result.status,
        message: "Не удалось определить стоимость",
        raw: result.data,
      },
      status: result.status,
    };
  }

  return {
    data: price,
    error: null,
    status: result.status,
  };
}

export async function apiCheckMasterServicePromoCode(params: MasterServicePromoCheckParams) {
  const studioId = params.studioId?.trim() || null;
  const fromDate = params.date?.trim() || null;
  const fromTime = params.fromTime?.trim() || null;
  const toTime = params.toTime?.trim() || null;
  const promoCode = params.promoCode?.trim() || null;
  const subServiceIds = uniqueIds(params.subServiceIds ?? []);

  if (!studioId || !fromDate || !fromTime || !toTime || !promoCode || subServiceIds.length === 0) {
    return {
      data: null as { message: string | null } | null,
      error: {
        status: 400,
        message: "Недостаточно данных для проверки промокода",
      },
      status: 400 as ApiStatus,
    };
  }

  const result = await request<unknown>(
    `${API_BASE}/end-user/api/v1/${TENANT_KEY}/promo/code/check?productIds=${encodeURIComponent(subServiceIds.join(","))}&promoCode=${encodeURIComponent(promoCode)}&studioId=${encodeURIComponent(studioId)}`,
    { method: "GET", auth: true, retries: 0 },
  );

  if (result.error) {
    return {
      data: null as { message: string | null } | null,
      error: result.error,
      status: result.status,
    };
  }

  const isValid = extractPromoValidationState(result.data);
  if (isValid === false) {
    return {
      data: null as { message: string | null } | null,
      error: {
        status: result.status,
        message: extractPromoMessage(result.data) || "Промокод не прошел проверку",
        raw: result.data,
      },
      status: result.status,
    };
  }

  return {
    data: {
      message: extractPromoMessage(result.data),
    },
    error: null,
    status: result.status,
  };
}

export async function apiFetchMasterServicePromoDiscounts(params: MasterServicePromoDiscountParams) {
  const studioId = params.studioId?.trim() || null;
  const roomId = params.roomId?.trim() || null;
  const fromDate = params.date?.trim() || null;
  const fromTime = params.fromTime?.trim() || null;
  const toTime = params.toTime?.trim() || null;
  const promoCode = params.promoCode?.trim() || null;
  const clientId = params.clientId?.trim() || null;
  const subServiceIds = uniqueIds(params.subServiceIds ?? []);

  if (
    !studioId
    || !roomId
    || !fromDate
    || !fromTime
    || !toTime
    || !promoCode
    || !clientId
    || subServiceIds.length === 0
  ) {
    return {
      data: null as PromoDiscountSummary | null,
      error: {
        status: 400,
        message: "Недостаточно данных для расчета скидки по промокоду",
      },
      status: 400 as ApiStatus,
    };
  }

  const fromDateTimeLocal = `${fromDate}T${fromTime}:00`;
  const toDateTimeLocal = moscowBookingEndIso(fromDate, fromTime, toTime).slice(0, -6);
  const discountsUrl =
    `${API_BASE}/end-user/api/v1/${TENANT_KEY}/promo/discounts`
    + `?productIds=${encodeURIComponent(subServiceIds.join(","))}`
    + `&clientId=${encodeURIComponent(clientId)}`
    + `&studioId=${encodeURIComponent(studioId)}`
    + `&timeFrom=${encodeURIComponent(fromDateTimeLocal)}`
    + `&timeTo=${encodeURIComponent(toDateTimeLocal)}`
    + `&roomId=${encodeURIComponent(roomId)}`
    + `&promoCode=${encodeURIComponent(promoCode)}`;

  const result = await request<unknown>(discountsUrl, {
    method: "GET",
    auth: true,
    retries: 0,
  });

  if (result.error) {
    return {
      data: null as PromoDiscountSummary | null,
      error: result.error,
      status: result.status,
    };
  }

  const summary = extractPromoDiscountSummary(result.data);
  if (!summary) {
    return {
      data: null as PromoDiscountSummary | null,
      error: {
        status: result.status,
        message: "Не удалось определить скидку по промокоду",
        raw: result.data,
      },
      status: result.status,
    };
  }

  return {
    data: summary,
    error: null,
    status: result.status,
  };
}

export async function apiPayMasterService(params: MasterServicePayParams) {
  const studioId = params.studioId?.trim() || null;
  const roomId = params.roomId?.trim() || null;
  const fromDate = params.date?.trim() || null;
  const fromTime = params.fromTime?.trim() || null;
  const toTime = params.toTime?.trim() || null;
  const promoCode = params.promoCode?.trim() || null;

  if (!studioId || !roomId || !fromDate || !fromTime || !toTime) {
    return {
      data: null as PaymentUrl | null,
      error: {
        status: 400,
        message: "Недостаточно данных для оплаты",
      },
      status: 400 as ApiStatus,
    };
  }

  const period = zavidovoPeriod(studioId, fromDate);
  if (period === "closed" || (period === "opening" && promoCode)) {
    const message = period === "closed" ? ZAVIDOVO_CLOSED : "При открытии Завидово промокоды не действуют.";
    return { data: null as PaymentUrl | null, error: { status: 409, message }, status: 409 as ApiStatus };
  }
  const openingSession = period === "opening" || params.scheduleCheckout ? readAuthToken() : null;
  const explicitMasterServiceId = params.masterServiceId?.trim() || null;
  const resolvedByStudio =
    ENABLE_MASTER_SERVICE_AUTO_DISCOVERY && !explicitMasterServiceId && studioId
      ? await resolveMasterServiceIdByStudio(studioId)
      : null;
  const fallbackMasterServiceId = studioId ? null : DEFAULT_GAMES_MASTER_SERVICE_ID;
  const masterServiceId =
    explicitMasterServiceId ??
    resolvedByStudio ??
    fallbackMasterServiceId;

  if (!masterServiceId) {
    return {
      data: null as PaymentUrl | null,
      error: {
        status: studioId ? 404 : 400,
        message: studioId
          ? "Для выбранной станции не настроен master-service ID"
          : "Не задан master-service ID",
      },
      status: (studioId ? 404 : 400) as ApiStatus,
    };
  }

  await bootstrapMasterService(masterServiceId, studioId);

  const cacheKey = `${masterServiceId}:${studioId}`;
  const preferredSubServiceId = masterServiceStudioPreferredSubServiceCache.get(cacheKey) ?? null;
  const cachedSubServiceIds = masterServiceStudioSubServicesCache.get(cacheKey) ?? [];
  const requestSubServiceIds = uniqueIds(params.subServiceIds ?? []);
  const fallbackSubServiceIds = uniqueIds([
    ...(preferredSubServiceId ? [preferredSubServiceId] : []),
    ...(cachedSubServiceIds.length > 0 ? [cachedSubServiceIds[0]] : []),
  ]);
  const subServiceIds =
    requestSubServiceIds.length > 0 ? requestSubServiceIds : fallbackSubServiceIds;

  if (subServiceIds.length === 0) {
    return {
      data: null as PaymentUrl | null,
      error: {
        status: 400,
        message: "Для выбранного слота не найдены подуслуги",
      },
      status: 400 as ApiStatus,
    };
  }

  const latestPrice = await apiFetchMasterServicePrice({
    date: fromDate,
    fromTime,
    toTime,
    studioId,
    roomId,
    subServiceIds,
    masterServiceId,
  });
  if (latestPrice.error && latestPrice.data == null) {
    return {
      data: null as PaymentUrl | null,
      error: latestPrice.error,
      status: latestPrice.status,
    };
  }

  const fromDateTimeWithOffset = `${fromDate}T${fromTime}:00${GAME_BOOKING_UTC_OFFSET}`;
  const toDateTimeWithOffset = bookingEndIso(fromDate, fromTime, toTime, GAME_BOOKING_UTC_OFFSET);
  const fromDateTimeLocal = `${fromDate}T${fromTime}:00`;
  const toDateTimeLocal = toDateTimeWithOffset.slice(0, -6);
  const clientId = params.clientId?.trim() || null;
  let promoDiscountAmount: number | null = null;
  if (period === "opening" && !clientId) {
    return { data: null, error: { status: 409, message: ZAVIDOVO_UNCONFIRMED }, status: 409 as ApiStatus };
  }
  if (clientId) {
    const discountsUrl =
      `${API_BASE}/end-user/api/v1/${TENANT_KEY}/promo/discounts`
      + `?productIds=${encodeURIComponent(subServiceIds.join(","))}`
      + `&clientId=${encodeURIComponent(clientId)}`
      + `&studioId=${encodeURIComponent(studioId)}`
      + `&timeFrom=${encodeURIComponent(fromDateTimeLocal)}`
      + `&timeTo=${encodeURIComponent(toDateTimeLocal)}`
      + `&roomId=${encodeURIComponent(roomId)}`
      + (promoCode ? `&promoCode=${encodeURIComponent(promoCode)}` : "");
    const promoDiscountsResult = await request<unknown>(
      discountsUrl,
      { method: "GET", auth: true, retries: 0 },
    );
    if (period === "opening") {
      const discounts = promoDiscountsResult.data;
      if (promoDiscountsResult.error || !zavidovoNoDiscount(discounts)) {
        return { data: null, error: { status: 409, message: ZAVIDOVO_UNCONFIRMED }, status: 409 as ApiStatus };
      }
    }
    if (!promoDiscountsResult.error && promoCode) {
      const promoSummary = extractPromoDiscountSummary(promoDiscountsResult.data);
      if (promoSummary) {
        promoDiscountAmount = Math.max(0, promoSummary.discount);
      }
    }
  }

  const basePayUrl =
    `${API_BASE}/end-user/api/v1/${TENANT_KEY}/products/master-services/${masterServiceId}/pay`;
  const baseRedirectUrl =
    params.baseRedirectUrl?.trim() ||
    `${SUCCESS_URL}?PadlTerekhovo_date=${encodeURIComponent(fromDate)}&instanceName=PadlTerekhovo`;
  const primaryPayPayload = {
    subServiceIds,
    studioId,
    roomId,
    trainers: { type: "NO_TRAINER" as const },
    paymentMethod: "WIDGET",
    baseRedirectUrl,
    successUrl: baseRedirectUrl,
    failUrl: baseRedirectUrl,
    comment: null,
    marketingAttribution: {},
    timeFrom: fromDateTimeWithOffset,
    timeTo: toDateTimeWithOffset,
    ...(promoCode ? { promoCode } : {}),
  };

  if (params.scheduleCheckout && !params.scheduleCheckout.canSubmit()) {
    return { data: null, error: { status: 409, message: "Условия оплаты изменились" }, status: 409 as ApiStatus };
  }
  if (period === "opening" || params.scheduleCheckout) {
    const ordinary = period === "ordinary";
    const rubles = (latestPrice.data ?? 0) - (ordinary ? promoDiscountAmount ?? 0 : 0);
    if (ordinary && !(rubles > 0)) {
      return { data: null, error: { status: 409, message: "Стоимость корта не подтверждена. Обновите расписание." }, status: 409 as ApiStatus };
    }
    const current = () => !!openingSession && readAuthToken() === openingSession
      && !params.openingSelection?.signal.aborted && (params.scheduleCheckout?.canSubmit() ?? true);
    return zavidovoCheckout({
      paymentRef: params.openingSelection?.paymentRef ?? "",
      studioId, roomId, clientId: clientId ?? "", from: fromDateTimeWithOffset, to: toDateTimeWithOffset,
      rubles, current, ordinary,
      available: params.openingSelection?.available ?? (async () => false),
      lookup: preflight => rawRequest<unknown>(ordinary ? "/lk/games/checkout/resolve" : "/lk/games/checkout/zavidovo/resolve", {
        method: "POST", baseUrl: getServ2Origin() || "", auth: true, sessionCurrent: current,
        cache: "no-store", retries: 0, redirect: "error", signal: AbortSignal.timeout(22000),
        body: JSON.stringify({ studioId, roomId, clientId, preflight, ...(ordinary ? { amountMinor: Math.round(rubles * 100) } : {}), from: fromDateTimeWithOffset, to: toDateTimeWithOffset }),
      }),
      submit: () => request<unknown>(basePayUrl, {
        method: "POST", auth: true, sessionCurrent: current, retries: 0, redirect: "error", signal: AbortSignal.timeout(25000),
        body: JSON.stringify(primaryPayPayload),
      }),
    });
  }
  await request<unknown>(`${API_BASE}/end-user/api/v1/${TENANT_KEY}/messenger/bots`, {
    method: "GET",
    auth: true,
    retries: 0,
  });

  const oneTimesFilterResult = await request<unknown>(
    `${API_BASE}/end-user/api/v1/${TENANT_KEY}/one-times/filter?subServiceIds=${encodeURIComponent(subServiceIds.join(","))}&studioId=${encodeURIComponent(studioId)}&exerciseStartDateTime=${encodeURIComponent(fromDateTimeWithOffset)}&exerciseEndDateTime=${encodeURIComponent(toDateTimeWithOffset)}`,
    { method: "GET", auth: true, retries: 0 },
  );
  const oneTimeCandidates = oneTimesFilterResult.error
    ? []
    : extractOneTimeCandidates(oneTimesFilterResult.data);
  const oneTimeIds = oneTimesFilterResult.error
    ? []
    : selectOneTimeIdsForPay(oneTimeCandidates, {
        roomId,
        subServiceIds,
        fromDateTimeWithOffset,
        toDateTimeWithOffset,
        fromDateTimeLocal,
        toDateTimeLocal,
      });

  const payResult = await request<unknown>(
    basePayUrl,
    {
      method: "POST",
      auth: true,
      retries: 1,
      body: JSON.stringify(primaryPayPayload),
    },
  );

  if (payResult.error) {
    // A lost response is not proof that the booking failed.
    if (period === "ordinary" && !params.scheduleCheckout && oneTimeIds.length > 0) {
      const primaryOneTimeId = oneTimeIds[0];
      const clientPhone = params.clientPhone?.trim() || null;
      const txPayloads: Record<string, unknown>[] = [
        {
          ...(clientPhone ? { clientPhone } : {}),
          failUrl: baseRedirectUrl,
          paymentMethod: "WIDGET",
          products: [{ id: primaryOneTimeId, type: "ONE_TIME", count: 1 }],
          count: 1,
          id: primaryOneTimeId,
          type: "ONE_TIME",
          successUrl: baseRedirectUrl,
          baseRedirectUrl,
          ...(promoCode ? { promoCode } : {}),
        },
        {
          ...(clientPhone ? { clientPhone } : {}),
          failUrl: baseRedirectUrl,
          paymentMethod: "WIDGET",
          products: [{ id: primaryOneTimeId, type: "ONE_TIME", count: 1 }],
          successUrl: baseRedirectUrl,
          baseRedirectUrl,
          ...(promoCode ? { promoCode } : {}),
        },
      ];

      for (const payload of txPayloads) {
        const txResult = await request<unknown>(
          `${API_BASE}/end-user/api/v1/${TENANT_KEY}/transactions`,
          {
            method: "POST",
            auth: true,
            retries: 1,
            body: JSON.stringify(payload),
          },
        );
        if (txResult.error) continue;

        const txPaymentUrl = extractPaymentUrl(txResult.data);
        const txBookingIds = extractBookingIdsFromPaymentPayload(txResult.data);
        const txExerciseId = extractExerciseIdFromPaymentPayload(txResult.data);
        const txToPay =
          extractPriceAmountForSubServices(txResult.data, subServiceIds) ??
          extractPriceAmount(txResult.data) ??
          latestPrice.data ??
          0;
        if (!txPaymentUrl && txToPay <= 0) {
          return {
            data: {
              paymentUrl: null,
              toPay: txToPay,
              bookingIds: txBookingIds,
              exerciseId: txExerciseId,
              vivaExerciseId: txExerciseId,
              paid: true,
            },
            error: null,
            status: txResult.status,
          };
        }
        if (!txPaymentUrl) continue;

        return {
          data: {
            paymentUrl: txPaymentUrl,
            toPay: txToPay,
            bookingIds: txBookingIds,
            exerciseId: txExerciseId,
            vivaExerciseId: txExerciseId,
            paid: txToPay <= 0 ? true : null,
          },
          error: null,
          status: txResult.status,
        };
      }
    }

    return {
      data: null as PaymentUrl | null,
      error: payResult.error,
      status: payResult.status,
    };
  }

  const discountedLatestPrice =
    promoDiscountAmount != null && latestPrice.data != null
      ? Math.max(latestPrice.data - promoDiscountAmount, 0)
      : null;
  const toPay =
    extractPriceAmountForSubServices(payResult.data, subServiceIds) ??
    extractPriceAmount(payResult.data) ??
    discountedLatestPrice ??
    latestPrice.data ??
    0;
  const paymentUrl = extractPaymentUrl(payResult.data);
  const bookingIds = extractBookingIdsFromPaymentPayload(payResult.data);
  const exerciseId = extractExerciseIdFromPaymentPayload(payResult.data);
  if (!paymentUrl) {
    if (toPay <= 0) {
      return {
        data: {
          paymentUrl: null,
          toPay,
          bookingIds,
          exerciseId,
          vivaExerciseId: exerciseId,
          paid: true,
        },
        error: null,
        status: payResult.status,
      };
    }
    return {
      data: null as PaymentUrl | null,
      error: {
        status: payResult.status,
        message: "Не удалось получить ссылку на оплату",
        raw: payResult.data,
      },
      status: payResult.status,
    };
  }

  return {
    data: {
      // A master-service id is not a transaction id. Only use explicit transaction fields.
      transactionId: isRecord(payResult.data)
        ? pickString(payResult.data, ["transactionId", "transactionUuid"])
          ?? pickSplitPaymentTransactionId(payResult.data.transaction) ?? undefined
        : undefined,
      paymentUrl,
      toPay,
      bookingIds,
      exerciseId,
      vivaExerciseId: exerciseId,
      paid: toPay <= 0 ? true : null,
    },
    error: null,
    status: payResult.status,
  };
}

export async function apiFetchMasterServiceTimeslots(
  date: string,
  options: {
    signal?: AbortSignal;
    studioId?: string | null;
    masterServiceId?: string | null;
    preferredSubServiceId?: string | null;
    preferredSubServiceIds?: string[];
    preferredRoomIds?: string[];
  } = {},
) {
  const signal = options.signal;
  signal?.throwIfAborted();
  const explicitMasterServiceId = options.masterServiceId?.trim() || null;
  const studioId = options.studioId?.trim() || null;
  if (zavidovoPeriod(studioId, date) === "closed") {
    return { data: [] as GameTimeSlot[], error: { status: 409, message: ZAVIDOVO_CLOSED }, status: 409 as ApiStatus };
  }
  const resolvedByStudio =
    ENABLE_MASTER_SERVICE_AUTO_DISCOVERY && !explicitMasterServiceId && studioId
      ? await resolveMasterServiceIdByStudio(studioId, signal)
      : null;
  const fallbackMasterServiceId = studioId ? null : DEFAULT_GAMES_MASTER_SERVICE_ID;
  const masterServiceId =
    explicitMasterServiceId ??
    resolvedByStudio ??
    fallbackMasterServiceId;

  signal?.throwIfAborted();
  if (!masterServiceId) {
    return {
      data: [] as GameTimeSlot[],
      error: {
        status: studioId ? 404 : 400,
        message: studioId
          ? "Для выбранной станции не найден master-service"
          : "Не задан master-service ID",
      },
      status: studioId ? 404 : 400,
    };
  }

  await bootstrapMasterService(masterServiceId, studioId, signal);
  signal?.throwIfAborted();

  const cacheKey = `${masterServiceId}:${studioId ?? ""}`;
  const explicitPreferredIds = uniqueIds(options.preferredSubServiceIds ?? []).filter((value) =>
    isUuidLike(value),
  );
  const explicitPreferredSubServiceId = options.preferredSubServiceId?.trim() || null;
  const pinnedFormat = studioId === "35a83a42-cf68-4c1c-ba1a-7fb5f1c744e9"
    && (explicitPreferredIds.length > 0 || explicitPreferredSubServiceId);
  const cachedPreferredSubServiceId = studioId && !pinnedFormat
    ? (masterServiceStudioPreferredSubServiceCache.get(cacheKey) ?? null)
    : null;
  const preferredSubServiceIds = uniqueIds([
    ...explicitPreferredIds,
    ...(explicitPreferredSubServiceId ? [explicitPreferredSubServiceId] : []),
    ...(cachedPreferredSubServiceId ? [cachedPreferredSubServiceId] : []),
  ]);
  const hasExplicitPreferredRoomIds = Object.prototype.hasOwnProperty.call(options, "preferredRoomIds");
  const explicitPreferredRoomIds = uniqueIds(options.preferredRoomIds ?? []).filter((value) =>
    isUuidLike(value),
  );
  const preferredRoomIds = hasExplicitPreferredRoomIds
    ? explicitPreferredRoomIds
    : (studioId ? (masterServiceStudioPreferredRoomIdsCache.get(cacheKey) ?? []) : []);

  const requestPayload: {
    date: string;
    trainers: { type: "NO_TRAINER" };
    roomFormat: "FULL_ROOM";
    subServiceIds?: string[];
  } = {
    date,
    trainers: { type: "NO_TRAINER" },
    roomFormat: "FULL_ROOM",
  };
  if (preferredSubServiceIds.length > 0) {
    requestPayload.subServiceIds = preferredSubServiceIds;
  }

  const result = await request<unknown>(
    `${API_BASE}/end-user/api/v1/${TENANT_KEY}/products/master-services/${masterServiceId}/timeslots`,
    {
      method: "POST",
      auth: true,
      retries: 1,
      signal,
      body: JSON.stringify(requestPayload),
    },
  );

  signal?.throwIfAborted();
  if (result.error) {
    return {
      data: [] as GameTimeSlot[],
      error: result.error,
      status: result.status,
    };
  }

  const items = extractMasterServiceTimeslotItems(result.data).filter(item => {
    if (studioId !== "35a83a42-cf68-4c1c-ba1a-7fb5f1c744e9") return true;
    return isRecord(item) && item.studioId === studioId && typeof item.timeFrom === "string"
      && item.timeFrom.startsWith(date + "T") && (item.date == null || item.date === date);
  });
  let parsed = items
    .map((item, index) => normalizeMasterServiceTimeslot(item, index))
    .filter((item): item is GameTimeSlot => item !== null);
  const slotsWithExplicitDate = parsed.filter((slot) => slot.date !== null);
  if (slotsWithExplicitDate.length > 0) {
    parsed = slotsWithExplicitDate.filter((slot) => slot.date === date);
  }
  if (preferredSubServiceIds.length > 0) {
    const preferredSet = new Set(preferredSubServiceIds);
    parsed = parsed.filter((slot) =>
      slot.subServiceIds.length === 0 || slot.subServiceIds.some((id) => preferredSet.has(id)),
    );
  }
  if (preferredRoomIds.length > 0) {
    const roomSet = new Set(preferredRoomIds);
    parsed = parsed.filter((slot) => roomSet.has(slot.roomId));
  }

  if (studioId === "35a83a42-cf68-4c1c-ba1a-7fb5f1c744e9") {
    parsed = parsed.flatMap(slot => {
      const service = zavidovoCourt(slot.roomId);
      if (!service || !preferredSubServiceIds.includes(service)
        || (slot.subServiceIds.length && !slot.subServiceIds.includes(service))) return [];
      return [{ ...slot, subServiceIds: [service] }];
    });
  }
  const unique = new Map<string, GameTimeSlot>();
  parsed.forEach((slot) => {
    const key = `${slot.date ?? date}-${slot.roomId}-${slot.time}`;
    const existing = unique.get(key);
    if (!existing) {
      unique.set(key, slot);
      return;
    }
    if (existing.price == null && slot.price != null) {
      unique.set(key, slot);
    }
  });

  return {
    data: Array.from(unique.values()),
    error: null,
    status: result.status,
  };
}

export async function apiFetchMasterServiceGameModes(options: {
  studioId?: string | null;
  masterServiceId?: string | null;
} = {}) {
  const studioId = options.studioId?.trim() || null;
  const explicitMasterServiceId = options.masterServiceId?.trim() || null;
  const resolvedByStudio =
    ENABLE_MASTER_SERVICE_AUTO_DISCOVERY && !explicitMasterServiceId && studioId
      ? await resolveMasterServiceIdByStudio(studioId)
      : null;
  const fallbackMasterServiceId = studioId ? null : DEFAULT_GAMES_MASTER_SERVICE_ID;
  const masterServiceId =
    explicitMasterServiceId ??
    resolvedByStudio ??
    fallbackMasterServiceId;

  if (!studioId || !masterServiceId) {
    return {
      data: { doubles: null, singles: null } as StudioGameModes,
      error: {
        status: 400,
        message: "Недостаточно данных для определения форматов игры",
      },
      status: 400 as ApiStatus,
    };
  }

  await bootstrapMasterService(masterServiceId, studioId);

  const cacheKey = `${masterServiceId}:${studioId}`;
  return {
    data: masterServiceStudioGameModesCache.get(cacheKey) ?? { doubles: null, singles: null },
    error: null,
    status: 200 as ApiStatus,
  };
}

/** Advisory read only: this endpoint never creates/reserves a game or charges a subscription. */
export async function apiFetchSubscriptionPricePreview(
  target: SubscriptionPriceTarget,
  subscriptionIds: string[],
  signal: AbortSignal,
): Promise<ApiResult<{ quotes: SubscriptionPriceQuote[]; serverTimeMs: number }>> {
  let diagnosticContext: RequestOptions["diagnosticContext"];
  try { diagnosticContext = { logicalOperation: diagnosticId(), attempt: 0 }; } catch { /* unknown */ }
  const candidates = resolveLkApiBaseUrlCandidates(SERV2, SERV2_FALLBACK);
  let result: ApiResult<{ quotes: SubscriptionPriceQuote[]; serverTimeMs: number }> = {
    data: null, error: { status: null, message: "Не удалось проверить условия подписок" }, status: null,
  };
  for (const baseUrl of candidates.length ? candidates : [getServ2Origin()]) {
    if (signal.aborted) break;
    result = await rawRequest<{ quotes: SubscriptionPriceQuote[]; serverTimeMs: number }>("/lk/subscriptions/game-price-preview", {
      method: "POST", auth: true, baseUrl, signal, diagnosticContext, body: JSON.stringify({ target, subscriptionIds }),
    });
    if (signal.aborted || result.status !== null) break;
  }
  return result;
}

export async function apiFetchSubscriptioName(
  subId: string, _phone: string, options: { requireProductId?: boolean } = {},
): Promise<ApiResult<SubscriptionName>> {
  return readSubscriptionSnapshot<SubscriptionName>({
    key: JSON.stringify([options.requireProductId ? "product-identity" : "name", subId, API_BASE, TENANT_KEY,
      SERV2, SERV2_FALLBACK, IS_DEV_RELEASE_CHANNEL]),
    token: readAuthToken(),
    currentToken: readAuthToken,
    sanitize: value => {
      const metadata = sanitizeSubscriptionName(value);
      return options.requireProductId && !metadata?.productId ? null : metadata;
    },
    load: () => fetchSubscriptionName(subId),
  });
}

export const SUBSCRIPTION_NAME_BATCH_LIMIT = 12;
const SUBSCRIPTION_NAME_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isSubscriptionNameLookupId(value: unknown): value is string {
  return typeof value === "string" && SUBSCRIPTION_NAME_ID.test(value);
}

interface SubscriptionNameBatch {
  content: { subscriptionId: string; sertName: string }[];
}

function normalizeSubscriptionNames(value: unknown, requested: Set<string>): SubscriptionNameBatch | null {
  if (!isRecord(value) || !Array.isArray(value.content) || value.content.length > requested.size) return null;
  const seen = new Set<string>();
  const content: SubscriptionNameBatch["content"] = [];
  for (const item of value.content) {
    if (!isRecord(item) || typeof item.subscriptionId !== "string" || !requested.has(item.subscriptionId)
      || seen.has(item.subscriptionId) || typeof item.sertName !== "string" || item.sertName.length > 500
      || !item.sertName.trim()) return null;
    seen.add(item.subscriptionId);
    content.push({ subscriptionId: item.subscriptionId, sertName: item.sertName.trim() });
  }
  return { content };
}

export async function apiFetchSubscriptionNames(ids: string[]): Promise<ApiResult<SubscriptionNameBatch>> {
  const unique = [...new Set(ids)].sort();
  if (!unique.length || unique.length > SUBSCRIPTION_NAME_BATCH_LIMIT || !unique.every(isSubscriptionNameLookupId)
    || new Set(unique.map(id => id.toLowerCase())).size !== unique.length) {
    return { data: null, error: { status: 400, message: "Некорректный список абонементов" }, status: 400 };
  }
  const token = readAuthToken();
  if (!token) return { data: null, error: { status: 401, message: "Не авторизован" }, status: 401 };
  const requested = new Set(unique);
  const result = await readSubscriptionSnapshot<SubscriptionNameBatch>({
    key: JSON.stringify(["names", unique, API_BASE, TENANT_KEY, SERV2, SERV2_FALLBACK, IS_DEV_RELEASE_CHANNEL]),
    token,
    currentToken: readAuthToken,
    sanitize: value => {
      const normalized = normalizeSubscriptionNames(value, requested);
      return normalized?.content.length === requested.size ? normalized : null;
    },
    load: async () => {
      const response = await fetchSubscriptionProduct<SubscriptionNameBatch>(`/lk/subscriptions/product?subIds=${encodeURIComponent(unique.join(","))}`, token);
      if (response.error) return response;
      const data = normalizeSubscriptionNames(response.data, requested);
      return data
        ? { data, error: null, status: response.status }
        : { data: null, error: { status: null, message: "Некорректный ответ со списком названий" }, status: null };
    },
  });
  return readAuthToken() === token ? result : {
    data: null, error: { status: 409, message: "Сессия изменилась. Обновите список абонементов." }, status: 409,
  };
}

async function fetchSubscriptionName(subId: string): Promise<ApiResult<SubscriptionName>> {
  return fetchSubscriptionProduct(`/lk/subscriptions/product?subId=${encodeURIComponent(subId)}`);
}

async function fetchSubscriptionProduct<T>(path: string, token?: string): Promise<ApiResult<T>> {
  const candidates = resolveLkApiBaseUrlCandidates(SERV2, SERV2_FALLBACK);
  try {
    return await runWithAbortTimeout(35_000, async (signal) => {
      let result: ApiResult<T> = { data: null, error: { status: null, message: "Ошибка сети" }, status: null };
      for (const baseUrl of candidates.length ? candidates : [getServ2Origin()]) {
        result = await rawRequest<T>(path, {
          method: "GET", auth: true, baseUrl, signal, headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        });
        if (signal.aborted || (result.status !== null && result.status < 500)) break;
      }
      return result;
    });
  } catch (error) {
    if (!isRequestTimeoutError(error)) throw error;
    return { data: null, error: { status: null, message: "Превышено время ожидания названия абонемента" }, status: null };
  }
}

export async function apiBuySubscroption(
  subscroptionId: string,
  phone: string,
  options: {
    successUrl?: string | null;
    failUrl?: string | null;
    baseRedirectUrl?: string | null;
    /** Non-idempotent promo purchases must not retry an ambiguous create. */
    retries?: 0 | 1;
    promoCode?: string | null;
    expectedAmountMinor?: number;
  } = {},
) {
  const successUrl = options.successUrl?.trim() || options.baseRedirectUrl?.trim() || SUCCESS_URL;
  const failUrl = options.failUrl?.trim() || options.baseRedirectUrl?.trim() || FAIL_URL;
  const baseRedirectUrl = options.baseRedirectUrl?.trim() || successUrl;

  // Leto must never fall through to the network-default WIDGET transaction.
  if (subscroptionId.trim().toLowerCase() === "906e163f-52c3-442d-9054-6466fe2f4d34") {
    if (options.promoCode || options.expectedAmountMinor !== 680000) throw new Error("TRK_LETO_OFFER_INVALID");
    return request<PaymentUrl>(new URL(SERV2).origin + "/lk/subscriptions/trk-leto/purchase", {
      method: "POST", auth: true, retries: 0, redirect: "error",
      body: JSON.stringify({ amountMinor: options.expectedAmountMinor, returnUrl: successUrl }),
    });
  }

  if (subscroptionId.trim().toLowerCase() === RA_BOOST_PRODUCT_ID) {
    // The server derives the buyer and product and owns the only create
    // request for this product in LK. A failed gate has no direct fallback.
    return request<PaymentUrl>(`${new URL(SERV2).origin}/lk/subscriptions/ra-boost/purchase`, {
      method: "POST",
      auth: true,
      retries: 0,
      redirect: "error",
      body: JSON.stringify({
        amountMinor: options.expectedAmountMinor,
        returnUrl: successUrl,
        ...(options.promoCode?.trim() ? { promoCode: options.promoCode.trim() } : {}),
      }),
    });
  }

  return request<PaymentUrl>(
    `${API_BASE}/end-user/api/v1/${TENANT_KEY}/transactions`,
    {
      method: "POST",
      auth: true,
      retries: 0, // A lost response can already have created a payable invoice.
      redirect: "error",
      body: JSON.stringify({
        clientPhone: phone,
        ...(options.promoCode?.trim() ? { promoCode: options.promoCode.trim() } : {}),
        failUrl,
        failRedirectUrl: failUrl,
        failureRedirectUrl: failUrl,
        paymentMethod: "WIDGET",
        products: [
          {
            id: subscroptionId,
            type: "SUBSCRIPTION",
            count: 1,
          },
        ],
        count: 1,
        id: subscroptionId,
        type: "SUBSCRIPTION",
        baseRedirectUrl,
        redirectUrl: successUrl,
        returnUrl: successUrl,
        successRedirectUrl: successUrl,
        successUrl,
      }),
    },
  );
}

const TOURNAMENT_SUBSCRIPTION_PLAN_TYPES = ["friendship", "sport"] as const;
type TournamentSubscriptionPlanType = typeof TOURNAMENT_SUBSCRIPTION_PLAN_TYPES[number];

function normalizeTournamentSubscriptionPlanTypeToken(value: unknown): TournamentSubscriptionPlanType | null {
  const raw = String(value || "").trim().toLowerCase();
  if (!raw) return null;
  const compact = raw.replace(/\s+/g, "");
  if (!compact) return null;

  if (compact.includes("friend") || compact.includes("druzh") || compact.includes("друж")) {
    return "friendship";
  }
  if (compact.includes("sport") || compact.includes("спорт")) {
    return "sport";
  }
  return null;
}

function normalizeTournamentSubscriptionStatusEntry(
  payload: unknown,
  fallbackPlanType?: string | null,
): TournamentSubscriptionStatus | null {
  if (!isRecord(payload)) return null;
  const data = isRecord(payload.data) ? payload.data : payload;

  const totalLimitRaw = pickNumeric(data, ["totalLimit", "limit", "total", "maxCount"]);
  const paidCountRaw = pickNumeric(data, ["paidCount", "paid", "soldCount"]);
  const reservedCountRaw = pickNumeric(data, ["reservedCount", "reserved", "bookingCount"]);
  const takenCountRaw = pickNumeric(data, ["takenCount", "taken", "occupiedCount"]);
  const remainingCountRaw = pickNumeric(data, ["remainingCount", "leftCount", "availableCount"]);
  const priceMinor = pickNumeric(data, ["priceMinor", "toPayMinor", "amountMinor"]);
  const price = pickNumeric(data, ["price", "toPay", "amount"]);
  const canPurchaseRaw = toBoolean(data.canPurchase);
  const bindingReadyRaw = toBoolean(data.bindingReady);

  const totalLimit = Math.max(0, Math.floor(totalLimitRaw ?? 0));
  const paidCount = Math.max(0, Math.floor(paidCountRaw ?? 0));
  const reservedCount = Math.max(0, Math.floor(reservedCountRaw ?? 0));
  const takenCount = Math.max(0, Math.floor(takenCountRaw ?? (paidCount + reservedCount)));
  const remainingCount = Math.max(0, Math.floor(remainingCountRaw ?? (totalLimit - takenCount)));

  const planType = (
    normalizeTournamentSubscriptionPlanTypeToken(pickString(data, ["planType", "type", "planTypeKey", "tariff", "tariffType"]))
    || normalizeTournamentSubscriptionPlanTypeToken(pickString(data, ["plan", "planKey", "subscriptionType", "category"]))
    || normalizeTournamentSubscriptionPlanTypeToken(pickString(data, ["campaignKey", "productName", "productId"]))
    || normalizeTournamentSubscriptionPlanTypeToken(fallbackPlanType)
  );

  return {
    counterKey: pickString(data, ["counterKey", "statusKey"]),
    inventoryId: pickString(data, ["inventoryId"]),
    unlimited: toBoolean(data.unlimited) ?? false,
    planType,
    campaignKey: pickString(data, ["campaignKey"]),
    productId: pickString(data, ["productId"]),
    productName: pickString(data, ["productName"]),
    totalLimit,
    paidCount,
    reservedCount,
    takenCount,
    remainingCount,
    canPurchase: canPurchaseRaw ?? remainingCount > 0,
    promoCodeSupported: data.promoCodeSupported === true,
    bindingReady: bindingReadyRaw ?? true,
    bindingError: pickString(data, ["bindingError"]),
    batchSize: Math.max(0, Math.floor(pickNumeric(data, ["batchSize"]) ?? 0)),
    batchIndex: Math.max(0, Math.floor(pickNumeric(data, ["batchIndex"]) ?? 0)),
    batchCount: Math.max(0, Math.floor(pickNumeric(data, ["batchCount"]) ?? 0)),
    batchRemainingCount: Math.max(0, Math.floor(pickNumeric(data, ["batchRemainingCount"]) ?? 0)),
    releasePhase: pickString(data, ["releasePhase"]),
    dailyCapEnabled: toBoolean(data.dailyCapEnabled) ?? false,
    dailyDropActive: toBoolean(data.dailyDropActive) ?? false,
    releaseStartDate: pickString(data, ["releaseStartDate"]),
    launchLimit: Math.max(0, Math.floor(pickNumeric(data, ["launchLimit"]) ?? 0)),
    launchPaidCount: Math.max(0, Math.floor(pickNumeric(data, ["launchPaidCount"]) ?? 0)),
    launchReservedCount: Math.max(0, Math.floor(pickNumeric(data, ["launchReservedCount"]) ?? 0)),
    launchRemainingCount: Math.max(0, Math.floor(pickNumeric(data, ["launchRemainingCount"]) ?? 0)),
    launchCompletedAt: pickString(data, ["launchCompletedAt"]),
    dailyLimit: Math.max(0, Math.floor(pickNumeric(data, ["dailyLimit"]) ?? 0)),
    dailyDropDate: pickString(data, ["dailyDropDate"]),
    dailyDropStartsAt: pickString(data, ["dailyDropStartsAt"]),
    priceMinor: priceMinor == null ? null : Math.max(0, Math.round(priceMinor)),
    price,
    updatedAt: pickString(data, ["updatedAt"]),
  };
}

function appendTournamentSubscriptionStatus(
  target: TournamentSubscriptionStatus[],
  candidate: TournamentSubscriptionStatus | null,
) {
  if (!candidate) return;
  target.push(candidate);
}

function collectTournamentSubscriptionStatusesFromContainer(
  container: unknown,
  target: TournamentSubscriptionStatus[],
) {
  if (!container) return;

  if (Array.isArray(container)) {
    container.forEach((entry) => {
      appendTournamentSubscriptionStatus(
        target,
        normalizeTournamentSubscriptionStatusEntry(entry),
      );
    });
    return;
  }

  if (!isRecord(container)) return;

  TOURNAMENT_SUBSCRIPTION_PLAN_TYPES.forEach((planType) => {
    appendTournamentSubscriptionStatus(
      target,
      normalizeTournamentSubscriptionStatusEntry(container[planType], planType),
    );
  });

  Object.entries(container).forEach(([key, value]) => {
    const planType = normalizeTournamentSubscriptionPlanTypeToken(key);
    if (!planType) return;
    appendTournamentSubscriptionStatus(
      target,
      normalizeTournamentSubscriptionStatusEntry(value, planType),
    );
  });

  appendTournamentSubscriptionStatus(
    target,
    normalizeTournamentSubscriptionStatusEntry(container),
  );
}

function normalizeTournamentSubscriptionStatuses(payload: unknown): TournamentSubscriptionStatus[] | null {
  const statuses: TournamentSubscriptionStatus[] = [];
  const rootData = isRecord(payload) && isRecord(payload.data) ? payload.data : null;

  collectTournamentSubscriptionStatusesFromContainer(
    isRecord(payload) ? payload.plans : null,
    statuses,
  );
  collectTournamentSubscriptionStatusesFromContainer(
    isRecord(payload) ? payload.statuses : null,
    statuses,
  );
  collectTournamentSubscriptionStatusesFromContainer(
    rootData ? rootData.plans : null,
    statuses,
  );
  collectTournamentSubscriptionStatusesFromContainer(
    rootData ? rootData.statuses : null,
    statuses,
  );

  if (statuses.length > 0) return statuses;

  collectTournamentSubscriptionStatusesFromContainer(rootData ?? payload, statuses);
  if (statuses.length > 0) return statuses;

  return null;
}

function normalizeTournamentSubscriptionPurchaseResult(
  payload: unknown,
): TournamentSubscriptionPurchaseResult | null {
  if (!isRecord(payload)) return null;
  const data = isRecord(payload.data) ? payload.data : payload;

  return {
    counterKey: pickString(data, ["counterKey", "statusKey"]),
    inventoryId: pickString(data, ["inventoryId"]),
    unlimited: toBoolean(data.unlimited) ?? false,
    planType:
      normalizeTournamentSubscriptionPlanTypeToken(pickString(data, ["planType", "type", "plan", "planKey", "tariff"]))
      || normalizeTournamentSubscriptionPlanTypeToken(pickString(data, ["campaignKey", "productName", "productId"])),
    campaignKey: pickString(data, ["campaignKey"]),
    paymentRef: pickString(data, ["paymentRef", "ref"]),
    transactionId: pickString(data, ["transactionId"]),
    paymentUrl: extractPaymentUrl(data),
    paymentExpiresAt: pickString(data, ["paymentExpiresAt", "expiresAt", "paymentDueDate"]),
    productId: pickString(data, ["productId"]),
    productName: pickString(data, ["productName"]),
    toPayMinor: pickNumeric(data, ["toPayMinor"]),
    toPay: pickNumeric(data, ["toPay"]),
    remainingBefore: pickNumeric(data, ["remainingBefore"]),
    remainingAfterReservation: pickNumeric(data, ["remainingAfterReservation"]),
    status: pickString(data, ["status"]),
  };
}

function normalizeTournamentSubscriptionConfirmResult(
  payload: unknown,
): TournamentSubscriptionConfirmResult | null {
  if (!isRecord(payload)) return null;
  const data = isRecord(payload.data) ? payload.data : payload;
  const status = pickString(data, ["status"]);
  const normalizedStatus = String(status || "").trim().toUpperCase();

  return {
    counterKey: pickString(data, ["counterKey", "statusKey"]),
    inventoryId: pickString(data, ["inventoryId"]),
    planType:
      normalizeTournamentSubscriptionPlanTypeToken(pickString(data, ["planType", "type", "plan", "planKey", "tariff"]))
      || normalizeTournamentSubscriptionPlanTypeToken(pickString(data, ["campaignKey", "productName", "productId"])),
    campaignKey: pickString(data, ["campaignKey"]),
    paymentRef: pickString(data, ["paymentRef", "ref"]),
    transactionId: pickString(data, ["transactionId"]),
    status,
    paid: data.paid === true || normalizedStatus === "PAID",
    failed: data.failed === true || normalizedStatus.includes("FAIL"),
    paymentUrl: extractPaymentUrl(data),
    expiresAt: pickString(data, ["expiresAt", "paymentExpiresAt", "paymentDueDate"]),
    toPayMinor: pickNumeric(data, ["toPayMinor"]),
    checkoutReset: data.checkoutReset ?? null,
    updatedAt: pickString(data, ["updatedAt"]),
  };
}

export async function apiFetchTournamentSubscriptionStatus(
  params: TournamentSubscriptionStatusParams = {},
  options: { signal?: AbortSignal } = {},
) {
  const baseUrl = getServ2Origin() || "";
  const query = new URLSearchParams();
  if (params.counterKey?.trim()) {
    query.set("counterKey", params.counterKey.trim());
  }
  if (params.planType?.trim()) {
    query.set("planKey", params.planType.trim());
  }
  if (params.campaignKey?.trim()) {
    query.set("campaignKey", params.campaignKey.trim());
  }
  const queryString = query.toString();
  const path = queryString
    ? `/lk/tournaments/summer-subscription/status?${queryString}`
    : "/lk/tournaments/summer-subscription/status";
  const response = await request<unknown>(path, {
    method: "GET",
    baseUrl,
    retries: 0,
    signal: options.signal,
  });

  if (response.error) {
    return {
      data: null as TournamentSubscriptionStatus[] | null,
      error: response.error,
      status: response.status,
    };
  }

  const parsed = normalizeTournamentSubscriptionStatuses(response.data);
  if (!parsed) {
    return {
      data: null as TournamentSubscriptionStatus[] | null,
      error: {
        status: response.status,
        message: "Не удалось разобрать статус лимитированного абонемента",
        raw: response.data,
      },
      status: response.status,
    };
  }

  return {
    data: parsed,
    error: null,
    status: response.status,
  };
}

export async function apiCreateTournamentSubscriptionPurchase(
  params: TournamentSubscriptionPurchaseParams,
) {
  const clientPhone = params.clientPhone.trim();
  if (!clientPhone) {
    return {
      data: null as TournamentSubscriptionPurchaseResult | null,
      error: {
        status: 400,
        message: "Не указан номер телефона для оплаты абонемента",
      },
      status: 400 as ApiStatus,
    };
  }

  const baseUrl = getServ2Origin() || "";
  const response = await request<unknown>("/lk/tournaments/summer-subscription/purchase", {
    method: "POST",
    baseUrl,
    retries: 0,
    body: JSON.stringify({
      clientPhone,
      clientId: params.clientId ?? null,
      counterKey: params.counterKey ?? null,
      planType: params.planType ?? null,
      plan: params.planType ?? null,
      tariff: params.planType ?? null,
      campaignKey: params.campaignKey ?? null,
      productId: params.productId ?? null,
      paymentRef: params.paymentRef ?? null,
      successUrl: params.successUrl ?? params.baseRedirectUrl ?? null,
      failUrl: params.failUrl ?? params.baseRedirectUrl ?? null,
      baseRedirectUrl: params.baseRedirectUrl ?? null,
      trainerQrCode: params.trainerQrCode ?? null,
      referralToken: params.referralToken ?? null,
      referralVisitId: params.referralVisitId ?? null,
      ...(params.promoCode ? { promoCode: params.promoCode.trim(), expectedPromoQuote: params.expectedPromoQuote } : {}),
    }),
  });

  if (response.error) {
    return {
      data: null as TournamentSubscriptionPurchaseResult | null,
      error: response.error,
      status: response.status,
    };
  }

  const parsed = normalizeTournamentSubscriptionPurchaseResult(response.data);
  if (!parsed) {
    return {
      data: null as TournamentSubscriptionPurchaseResult | null,
      error: {
        status: response.status,
        message: "Не удалось разобрать ответ оплаты абонемента",
        raw: response.data,
      },
      status: response.status,
    };
  }

  return {
    data: parsed,
    error: null,
    status: response.status,
  };
}

export async function apiConfirmTournamentSubscriptionPurchase(
  paymentRef: string,
  params: TournamentSubscriptionConfirmParams = {},
) {
  const normalizedPaymentRef = paymentRef.trim();
  if (!normalizedPaymentRef) {
    return {
      data: null as TournamentSubscriptionConfirmResult | null,
      error: {
        status: 400,
        message: "Не указан paymentRef для подтверждения оплаты",
      },
      status: 400 as ApiStatus,
    };
  }

  const baseUrl = getServ2Origin() || "";
  const response = await request<unknown>("/lk/tournaments/summer-subscription/confirm", {
    method: "POST",
    baseUrl,
    retries: 0,
    body: JSON.stringify({
      paymentRef: normalizedPaymentRef,
      counterKey: params.counterKey ?? null,
      planType: params.planType ?? null,
      plan: params.planType ?? null,
      tariff: params.planType ?? null,
      campaignKey: params.campaignKey ?? null,
    }),
  });

  if (response.error) {
    return {
      data: null as TournamentSubscriptionConfirmResult | null,
      error: response.error,
      status: response.status,
    };
  }

  const parsed = normalizeTournamentSubscriptionConfirmResult(response.data);
  if (!parsed) {
    return {
      data: null as TournamentSubscriptionConfirmResult | null,
      error: {
        status: response.status,
        message: "Не удалось разобрать ответ подтверждения оплаты",
        raw: response.data,
      },
      status: response.status,
    };
  }

  if (parsed.paid) invalidateSubscriptionSnapshot();

  return {
    data: parsed,
    error: null,
    status: response.status,
  };
}

function normalizeReferralSubscriptionOwnerStatus(payload: unknown): ReferralSubscriptionOwnerStatus | null {
  if (!isRecord(payload)) return null;
  const data = isRecord(payload.data) ? payload.data : payload;

  return {
    inviteId: pickString(data, ["inviteId"]),
    ownerPhone: pickString(data, ["ownerPhone"]),
    ownerSubscriptionId: pickString(data, ["ownerSubscriptionId", "subscriptionId"]),
    ownerCycleKey: pickString(data, ["ownerCycleKey"]),
    flowType: pickString(data, ["flowType", "mode"]) as "share" | "renewal" | null,
    subscriptionName: pickString(data, ["subscriptionName", "productName", "name"]),
    expirationDate: pickString(data, ["expirationDate"]),
    windowStartsAt: pickString(data, ["windowStartsAt"]),
    windowEndsAt: pickString(data, ["windowEndsAt"]),
    windowActive: toBoolean(data.windowActive) ?? false,
    countdownVisible: toBoolean(data.countdownVisible) ?? false,
    renewalPurchased: toBoolean(data.renewalPurchased) ?? false,
  };
}

function normalizeReferralSubscriptionInviteResult(payload: unknown): ReferralSubscriptionInviteResult | null {
  if (!isRecord(payload)) return null;
  const data = isRecord(payload.data) ? payload.data : payload;

  return {
    inviteId: pickString(data, ["inviteId"]),
    ownerSubscriptionId: pickString(data, ["ownerSubscriptionId", "subscriptionId"]),
    flowType: pickString(data, ["flowType", "mode"]) as "share" | "renewal" | null,
  };
}

function normalizeReferralSubscriptionPlanStatus(payload: unknown): ReferralSubscriptionPlanStatus | null {
  if (!isRecord(payload)) return null;
  const data = isRecord(payload.data) ? payload.data : payload;

  const totalLimit = Math.max(0, Math.floor(pickNumeric(data, ["totalLimit", "limit"]) ?? 0));
  const paidCount = Math.max(0, Math.floor(pickNumeric(data, ["paidCount", "paid"]) ?? 0));
  const reservedCount = Math.max(0, Math.floor(pickNumeric(data, ["reservedCount", "reserved"]) ?? 0));
  const takenCount = Math.max(0, Math.floor(pickNumeric(data, ["takenCount", "taken"]) ?? (paidCount + reservedCount)));
  const remainingCount = Math.max(0, Math.floor(pickNumeric(data, ["remainingCount", "leftCount"]) ?? (totalLimit - takenCount)));

  return {
    planKey: pickString(data, ["planKey", "planType", "type"]),
    flowType: pickString(data, ["flowType", "mode"]) as "share" | "renewal" | null,
    ownerCycleKey: pickString(data, ["ownerCycleKey"]),
    productId: pickString(data, ["productId"]),
    productName: pickString(data, ["productName"]),
    totalLimit,
    paidCount,
    reservedCount,
    takenCount,
    remainingCount,
    canPurchase: toBoolean(data.canPurchase) ?? remainingCount > 0,
    priceMinor: pickNumeric(data, ["priceMinor", "toPayMinor"]),
    price: pickNumeric(data, ["price", "toPay"]),
    updatedAt: pickString(data, ["updatedAt"]),
    paymentStatus: pickString(data, ["paymentStatus"]),
    subscriptionStatus: pickString(data, ["subscriptionStatus"]),
    activePaymentRef: pickString(data, ["activePaymentRef", "paymentRef"]),
    activePaymentUrl: extractPaymentUrl(data.activePaymentUrl ?? data.paymentUrl ?? data),
    activePaymentExpiresAt: pickString(data, ["activePaymentExpiresAt", "paymentExpiresAt", "expiresAt"]),
    issuedSubscriptionId: pickString(data, ["issuedSubscriptionId"]),
    issuedAt: pickString(data, ["issuedAt"]),
  };
}

function normalizeReferralSubscriptionStatusPayload(payload: unknown): ReferralSubscriptionStatusPayload | null {
  if (!isRecord(payload)) return null;
  const data = isRecord(payload.data) ? payload.data : payload;
  const plansSource = Array.isArray(data.plans)
    ? data.plans
    : Array.isArray(data.statuses)
      ? data.statuses
      : [];

  return {
    owner: normalizeReferralSubscriptionOwnerStatus(data.owner),
    plans: plansSource
      .map((entry) => normalizeReferralSubscriptionPlanStatus(entry))
      .filter((entry): entry is ReferralSubscriptionPlanStatus => Boolean(entry)),
  };
}

function normalizeReferralSubscriptionPurchaseResult(payload: unknown): ReferralSubscriptionPurchaseResult | null {
  if (!isRecord(payload)) return null;
  const data = isRecord(payload.data) ? payload.data : payload;

  return {
    inviteId: pickString(data, ["inviteId"]),
    ownerPhone: pickString(data, ["ownerPhone"]),
    ownerSubscriptionId: pickString(data, ["ownerSubscriptionId", "subscriptionId"]),
    ownerCycleKey: pickString(data, ["ownerCycleKey"]),
    flowType: pickString(data, ["flowType", "mode"]) as "share" | "renewal" | null,
    planKey: pickString(data, ["planKey", "planType", "type"]),
    paymentRef: pickString(data, ["paymentRef", "ref"]),
    transactionId: pickString(data, ["transactionId"]),
    paymentUrl: extractPaymentUrl(data),
    paymentExpiresAt: pickString(data, ["paymentExpiresAt", "expiresAt", "paymentDueDate"]),
    productId: pickString(data, ["productId"]),
    productName: pickString(data, ["productName"]),
    toPayMinor: pickNumeric(data, ["toPayMinor"]),
    toPay: pickNumeric(data, ["toPay"]),
    remainingBefore: pickNumeric(data, ["remainingBefore"]),
    remainingAfterReservation: pickNumeric(data, ["remainingAfterReservation"]),
    paymentStatus: pickString(data, ["paymentStatus"]),
    subscriptionStatus: pickString(data, ["subscriptionStatus"]),
    reusedExistingPayment: toBoolean(data.reusedExistingPayment) ?? false,
    status: pickString(data, ["status"]),
  };
}

function normalizeReferralSubscriptionConfirmResult(payload: unknown): ReferralSubscriptionConfirmResult | null {
  if (!isRecord(payload)) return null;
  const data = isRecord(payload.data) ? payload.data : payload;
  const status = pickString(data, ["status"]);

  return {
    inviteId: pickString(data, ["inviteId"]),
    ownerPhone: pickString(data, ["ownerPhone"]),
    ownerSubscriptionId: pickString(data, ["ownerSubscriptionId", "subscriptionId"]),
    ownerCycleKey: pickString(data, ["ownerCycleKey"]),
    flowType: pickString(data, ["flowType", "mode"]) as "share" | "renewal" | null,
    planKey: pickString(data, ["planKey", "planType", "type"]),
    paymentRef: pickString(data, ["paymentRef", "ref"]),
    transactionId: pickString(data, ["transactionId"]),
    status,
    paymentStatus: pickString(data, ["paymentStatus"]) || status,
    subscriptionStatus: pickString(data, ["subscriptionStatus"]),
    paid: data.paid === true || String(status || "").toUpperCase().includes("PAID"),
    failed: data.failed === true || String(status || "").toUpperCase().includes("FAIL"),
    paymentUrl: extractPaymentUrl(data),
    expiresAt: pickString(data, ["expiresAt", "paymentExpiresAt", "paymentDueDate"]),
    updatedAt: pickString(data, ["updatedAt"]),
    issuedSubscriptionId: pickString(data, ["issuedSubscriptionId"]),
    issuedAt: pickString(data, ["issuedAt"]),
    issuedExpirationDate: pickString(data, ["issuedExpirationDate"]),
  };
}

export async function apiFetchReferralSubscriptionStatus(
  params: ReferralSubscriptionStatusParams,
) {
  const inviteId = params.inviteId?.trim() || "";
  const ownerPhone = params.ownerPhone?.trim() || "";
  const ownerSubscriptionId = params.ownerSubscriptionId?.trim() || "";
  const mode = params.mode === "renewal" ? "renewal" : "share";
  if (!inviteId && (!ownerPhone || !ownerSubscriptionId)) {
    return {
      data: null as ReferralSubscriptionStatusPayload | null,
      error: {
        status: 400,
        message: "Не хватает inviteId или пары ownerPhone/ownerSubscriptionId для реферальной страницы",
      },
      status: 400 as ApiStatus,
    };
  }

  const baseUrl = getServ2Origin() || "";
  const query = new URLSearchParams({ mode });
  if (inviteId) {
    query.set("inviteId", inviteId);
  } else {
    query.set("ownerPhone", ownerPhone);
    query.set("ownerSubscriptionId", ownerSubscriptionId);
  }
  const response = await request<unknown>(`/lk/tournaments/referral-subscription/status?${query.toString()}`, {
    method: "GET",
    baseUrl,
    retries: 0,
  });

  if (response.error) {
    return {
      data: null as ReferralSubscriptionStatusPayload | null,
      error: response.error,
      status: response.status,
    };
  }

  const parsed = normalizeReferralSubscriptionStatusPayload(response.data);
  if (!parsed) {
    return {
      data: null as ReferralSubscriptionStatusPayload | null,
      error: {
        status: response.status,
        message: "Не удалось разобрать статус реферальной подписки",
        raw: response.data,
      },
      status: response.status,
    };
  }

  return {
    data: parsed,
    error: null,
    status: response.status,
  };
}

export async function apiCreateReferralSubscriptionInvite(
  params: ReferralSubscriptionInviteParams,
) {
  const ownerPhone = params.ownerPhone.trim();
  const ownerSubscriptionId = params.ownerSubscriptionId.trim();
  const mode = params.mode === "renewal" ? "renewal" : "share";

  if (!ownerPhone || !ownerSubscriptionId) {
    return {
      data: null as ReferralSubscriptionInviteResult | null,
      error: {
        status: 400,
        message: "Не хватает ownerPhone или ownerSubscriptionId для создания реферальной ссылки",
      },
      status: 400 as ApiStatus,
    };
  }

  const baseUrl = getServ2Origin() || "";
  const response = await request<unknown>("/lk/tournaments/referral-subscription/invite", {
    method: "POST",
    baseUrl,
    retries: 0,
    body: JSON.stringify({
      ownerPhone,
      ownerSubscriptionId,
      mode,
    }),
  });

  if (response.error) {
    return {
      data: null as ReferralSubscriptionInviteResult | null,
      error: response.error,
      status: response.status,
    };
  }

  const parsed = normalizeReferralSubscriptionInviteResult(response.data);
  if (!parsed) {
    return {
      data: null as ReferralSubscriptionInviteResult | null,
      error: {
        status: response.status,
        message: "Не удалось разобрать ответ создания реферальной ссылки",
        raw: response.data,
      },
      status: response.status,
    };
  }

  return {
    data: parsed,
    error: null,
    status: response.status,
  };
}

export async function apiCreateReferralSubscriptionPurchase(
  params: ReferralSubscriptionPurchaseParams,
) {
  const inviteId = params.inviteId?.trim() || "";
  const ownerPhone = params.ownerPhone?.trim() || "";
  const ownerSubscriptionId = params.ownerSubscriptionId?.trim() || "";
  const clientPhone = params.clientPhone.trim();
  const planKey = params.planKey.trim();
  const mode = params.mode === "renewal" ? "renewal" : "share";

  if ((!inviteId && (!ownerPhone || !ownerSubscriptionId)) || !clientPhone || !planKey) {
    return {
      data: null as ReferralSubscriptionPurchaseResult | null,
      error: {
        status: 400,
        message: "Не хватает inviteId или ownerPhone/ownerSubscriptionId, clientPhone или planKey",
      },
      status: 400 as ApiStatus,
    };
  }

  const baseUrl = getServ2Origin() || "";
  const response = await request<unknown>("/lk/tournaments/referral-subscription/purchase", {
    method: "POST",
    baseUrl,
    retries: 0,
    body: JSON.stringify({
      inviteId: inviteId || null,
      ownerPhone: inviteId ? null : ownerPhone,
      ownerSubscriptionId: inviteId ? null : ownerSubscriptionId,
      mode,
      clientPhone,
      clientId: params.clientId ?? null,
      planKey,
      planType: planKey,
      paymentRef: params.paymentRef ?? null,
      successUrl: params.successUrl ?? params.baseRedirectUrl ?? null,
      failUrl: params.failUrl ?? params.baseRedirectUrl ?? null,
      baseRedirectUrl: params.baseRedirectUrl ?? null,
    }),
  });

  if (response.error) {
    return {
      data: null as ReferralSubscriptionPurchaseResult | null,
      error: response.error,
      status: response.status,
    };
  }

  const parsed = normalizeReferralSubscriptionPurchaseResult(response.data);
  if (!parsed) {
    return {
      data: null as ReferralSubscriptionPurchaseResult | null,
      error: {
        status: response.status,
        message: "Не удалось разобрать ответ оплаты реферальной подписки",
        raw: response.data,
      },
      status: response.status,
    };
  }

  return {
    data: parsed,
    error: null,
    status: response.status,
  };
}

export async function apiConfirmReferralSubscriptionPurchase(
  paymentRef: string,
  params: ReferralSubscriptionConfirmParams,
) {
  const normalizedPaymentRef = paymentRef.trim();
  const inviteId = params.inviteId?.trim() || "";
  const ownerPhone = params.ownerPhone?.trim() || "";
  const ownerSubscriptionId = params.ownerSubscriptionId?.trim() || "";
  const mode = params.mode === "renewal" ? "renewal" : "share";

  if (!normalizedPaymentRef || (!inviteId && (!ownerPhone || !ownerSubscriptionId))) {
    return {
      data: null as ReferralSubscriptionConfirmResult | null,
      error: {
        status: 400,
        message: "Не хватает paymentRef и inviteId или ownerPhone/ownerSubscriptionId",
      },
      status: 400 as ApiStatus,
    };
  }

  const baseUrl = getServ2Origin() || "";
  const response = await request<unknown>("/lk/tournaments/referral-subscription/confirm", {
    method: "POST",
    baseUrl,
    retries: 0,
    body: JSON.stringify({
      paymentRef: normalizedPaymentRef,
      inviteId: inviteId || null,
      ownerPhone: inviteId ? null : ownerPhone,
      ownerSubscriptionId: inviteId ? null : ownerSubscriptionId,
      mode,
      planKey: params.planKey ?? null,
      planType: params.planKey ?? null,
    }),
  });

  if (response.error) {
    return {
      data: null as ReferralSubscriptionConfirmResult | null,
      error: response.error,
      status: response.status,
    };
  }

  const parsed = normalizeReferralSubscriptionConfirmResult(response.data);
  if (!parsed) {
    return {
      data: null as ReferralSubscriptionConfirmResult | null,
      error: {
        status: response.status,
        message: "Не удалось разобрать ответ подтверждения реферальной подписки",
        raw: response.data,
      },
      status: response.status,
    };
  }

  if (parsed.paid) invalidateSubscriptionSnapshot();

  return {
    data: parsed,
    error: null,
    status: response.status,
  };
}

export async function apiGetSubscriptionsForSale() {
  const candidates = buildProjectUrlCandidates(`${SERV2}?type=sub_for_sale`, SERV2, SERV2_FALLBACK);
  return requestAbsoluteUrlCandidates<apiSubscription[]>(candidates, {
    method: "GET",
    retries: 1,
  });
}

/**
 * Provider terms of one subscription product. The Viva end-user endpoint answers
 * anonymous reads, so a public page can verify the exact product identity, price,
 * period and the direction/type scope it promises before it offers the plan.
 */
export async function apiGetSubscriptionProduct(productId: string, options: { signal?: AbortSignal; fresh?: boolean } = {}) {
  return request<unknown>(
    `${API_BASE}/end-user/api/v1/${TENANT_KEY}/products/subscriptions/${encodeURIComponent(productId)}`,
    { method: "GET", retries: options.fresh ? 0 : 1, signal: options.signal, ...(options.fresh ? { cache: "no-store" } : {}) },
  );
}

export async function apiGetAdvertisement() {
  const candidates = buildProjectUrlCandidates(`${SERV2}?type=advertisement`, SERV2, SERV2_FALLBACK);
  return requestAbsoluteUrlCandidates<AdvertisementType>(candidates, {
    method: "GET",
    retries: 1,
  });
}

function normalizeCabinetHomeAdvertisingSettingsPayload(
  value: unknown,
): CabinetHomeAdvertisingSettings | null {
  if (!isRecord(value)) return null;

  const ads = Array.isArray(value.ads)
    ? value.ads
      .map((item, index): CabinetHomeAdvertisingItem | null => {
        if (!isRecord(item)) return null;

        const href = pickString(item, ["href", "url", "link"]);
        const imgUrl = pickString(item, ["imgUrl", "imageUrl", "photo", "image"]);
        if (!href || !imgUrl) return null;

        return {
          id: pickString(item, ["id"]) ?? `${href}::${imgUrl}::${index}`,
          title: pickString(item, ["title", "name"]) ?? undefined,
          href,
          imgUrl,
        };
      })
      .filter((item): item is CabinetHomeAdvertisingItem => Boolean(item))
    : [];

  return {
    placement: "cabinet_home",
    rotationEnabled: value.rotationEnabled === true,
    ads,
    updatedAt: pickString(value, ["updatedAt"]) ?? undefined,
  };
}

function mapLegacyAdvertisementToCabinetSettings(
  advertisement: AdvertisementType | null,
): CabinetHomeAdvertisingSettings | null {
  if (!advertisement?.href || !advertisement.imgUrl) {
    return null;
  }

  return {
    placement: "cabinet_home",
    rotationEnabled: false,
    ads: [
      {
        id: advertisement.id ?? `${advertisement.href}::${advertisement.imgUrl}`,
        title: advertisement.title,
        href: advertisement.href,
        imgUrl: advertisement.imgUrl,
      },
    ],
  };
}

function normalizeMoneyAmount(value: unknown, fallback: number): number {
  const parsed = toNumeric(value);
  if (parsed === null || parsed < 0) return fallback;
  return Math.round(parsed);
}

function normalizeIntegerSetting(value: unknown, fallback: number): number {
  const parsed = toNumeric(value);
  if (parsed === null) return fallback;
  return Math.round(parsed);
}

function normalizePadelSplitPaymentPromoConfigPayload(
  value: unknown,
  options?: { fallbackToDefaultRestrictions?: boolean },
): PadelSplitPaymentPromoConfig {
  const source = isRecord(value) && isRecord(value.data) ? value.data : value;
  const data = isRecord(source) ? source : {};
  const shareAmounts = isRecord(data.shareAmounts) ? data.shareAmounts : {};
  const rawPromos = Array.isArray(data.promos)
    ? data.promos.filter((item): item is Record<string, unknown> => isRecord(item))
    : [];
  const fallbackToDefaults = options?.fallbackToDefaultRestrictions !== false;

  const stationIds = uniqueIds(extractStringList(data.stationIds));
  const stationNameIncludes = uniqueIds(extractStringList(data.stationNameIncludes));
  const roomIds = uniqueIds(extractStringList(data.roomIds));
  const roomNameIncludes = uniqueIds(extractStringList(data.roomNameIncludes));

  return {
    id: pickString(data, ["id"]) ?? undefined,
    title: pickString(data, ["title"]) ?? undefined,
    enabled: toBoolean(data.enabled) ?? DEFAULT_PADEL_SPLIT_PAYMENT_PROMO_CONFIG.enabled,
    activeFrom:
      normalizeMoscowGameDateLabel(
        pickString(data, ["activeFrom", "dateFrom", "validFrom"]),
      ) ?? undefined,
    activeTo:
      normalizeMoscowGameDateLabel(
        pickString(data, ["activeTo", "dateTo", "validUntil", "expiresAt"]),
      ) ?? undefined,
    pricingMode: pickString(data, ["pricingMode"]) === "PER_PARTICIPANT_HOUR"
      ? "PER_PARTICIPANT_HOUR"
      : DEFAULT_PADEL_SPLIT_PAYMENT_PROMO_CONFIG.pricingMode,
    currency: pickString(data, ["currency"]) === "RUB"
      ? "RUB"
      : DEFAULT_PADEL_SPLIT_PAYMENT_PROMO_CONFIG.currency,
    selectedPromoId: pickString(data, ["selectedPromoId"]) ?? undefined,
    stationIds:
      stationIds.length > 0
        ? stationIds
        : fallbackToDefaults
          ? DEFAULT_PADEL_SPLIT_PAYMENT_PROMO_CONFIG.stationIds
          : [],
    stationNameIncludes:
      stationNameIncludes.length > 0
        ? stationNameIncludes
        : fallbackToDefaults
          ? DEFAULT_PADEL_SPLIT_PAYMENT_PROMO_CONFIG.stationNameIncludes
          : [],
    roomIds,
    roomNameIncludes:
      roomNameIncludes.length > 0
        ? roomNameIncludes
        : fallbackToDefaults
          ? DEFAULT_PADEL_SPLIT_PAYMENT_PROMO_CONFIG.roomNameIncludes
          : [],
    shareAmounts: {
      twoTeams: normalizeMoneyAmount(
        pickNumeric(shareAmounts, ["twoTeams", "two", "2"]) ??
          data.twoTeamsShareAmount ??
          data.teamShareAmount,
        DEFAULT_PADEL_SPLIT_PAYMENT_PROMO_CONFIG.shareAmounts.twoTeams,
      ),
      fourPlayers: normalizeMoneyAmount(
        pickNumeric(shareAmounts, ["fourPlayers", "four", "4"]) ??
          data.fourPlayersShareAmount ??
          data.playerShareAmount,
        DEFAULT_PADEL_SPLIT_PAYMENT_PROMO_CONFIG.shareAmounts.fourPlayers,
      ),
    },
    baseShareAmount: normalizeMoneyAmount(
      data.baseShareAmount,
      DEFAULT_PADEL_SPLIT_PAYMENT_PROMO_CONFIG.baseShareAmount,
    ),
    vivaDirectionId: normalizeIntegerSetting(
      data.vivaDirectionId ?? data.directionId,
      DEFAULT_PADEL_SPLIT_PAYMENT_PROMO_CONFIG.vivaDirectionId,
    ),
    vivaExerciseTypeId: normalizeIntegerSetting(
      data.vivaExerciseTypeId ?? data.exerciseTypeId,
      DEFAULT_PADEL_SPLIT_PAYMENT_PROMO_CONFIG.vivaExerciseTypeId,
    ),
    promos: rawPromos.map((promo) =>
      normalizePadelSplitPaymentPromoConfigPayload(promo, {
        fallbackToDefaultRestrictions: false,
      }),
    ),
    updatedAt: pickString(data, ["updatedAt"]) ?? undefined,
    updatedBy: pickString(data, ["updatedBy"]) ?? undefined,
  };
}

export async function apiGetCabinetHomeAdvertisingSettings() {
  const supportResponse = await requestSupportWithFallback<unknown>("/advertising/cabinet-home", {
    method: "GET",
    retries: 1,
    cacheTtlMs: DEV_CABINET_ADVERTISING_CACHE_TTL_MS,
    dedupe: true,
  });

  const normalizedSupportData = normalizeCabinetHomeAdvertisingSettingsPayload(supportResponse.data);
  if (normalizedSupportData) {
    return {
      data: normalizedSupportData,
      error: null,
      status: supportResponse.status,
    } satisfies ApiResult<CabinetHomeAdvertisingSettings>;
  }

  const legacyResponse = await apiGetAdvertisement();
  const normalizedLegacyData = mapLegacyAdvertisementToCabinetSettings(legacyResponse.data);
  if (normalizedLegacyData) {
    return {
      data: normalizedLegacyData,
      error: null,
      status: legacyResponse.status,
    } satisfies ApiResult<CabinetHomeAdvertisingSettings>;
  }

  if (supportResponse.error) {
    return {
      data: null,
      error: supportResponse.error,
      status: supportResponse.status,
    } satisfies ApiResult<CabinetHomeAdvertisingSettings>;
  }

  return {
    data: null,
    error: legacyResponse.error,
    status: legacyResponse.status,
  } satisfies ApiResult<CabinetHomeAdvertisingSettings>;
}

export async function apiFetchPadelSplitPaymentPromoConfig() {
  const query = new URLSearchParams({
    force_ts: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
  });
  const supportResponse = await requestSupportWithFallback<unknown>(
    `/advertising/split-payment-promo?${query.toString()}`,
    {
      method: "GET",
      retries: 1,
      cache: "no-store",
      cacheTtlMs: DEV_SPLIT_PAYMENT_PROMO_CACHE_TTL_MS,
      dedupe: true,
    },
  );

  if (supportResponse.error && supportResponse.data == null) {
    return {
      data: { ...DEFAULT_PADEL_SPLIT_PAYMENT_PROMO_CONFIG, enabled: false },
      error: supportResponse.error,
      status: supportResponse.status,
    } satisfies ApiResult<PadelSplitPaymentPromoConfig>;
  }

  return {
    data: normalizePadelSplitPaymentPromoConfigPayload(supportResponse.data),
    error: supportResponse.error,
    status: supportResponse.status,
  } satisfies ApiResult<PadelSplitPaymentPromoConfig>;
}
