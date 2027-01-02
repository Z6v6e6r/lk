import { apiFetchSubscriptions } from "../../utils/apiClient";
import { resolveNonRaNames } from "../../utils/raOfferNames";
import { canCompareRa, remainingPlanIds, unresolvedPlanIds } from "../../utils/eventDiscountOffer";
import { eventSubscriptionUrl } from "../booking-matrix/subscriptionOffers";
import { BookingSkin } from "../booking-matrix/BookingSkin";
import { registrationReadFailed, eventTariffs, rejectEventCheckout } from "../booking-matrix/nativeQuote";
import { nativeEventPanel } from "../booking-matrix/NativeBooking";
import { markBooking, uncertainBooking, unresolvedBooking } from "../booking-matrix/bookingAttempt";
import { EventAllowedLevel } from "../UI/EventAllowedLevel";
import { useLevelOnboardingGate } from "../onboarding/useLevelOnboardingGate";
import { readAuthToken } from "../../utils/authTokenStorage";
import { getLkPilotAssetBase } from "../../utils/lkPilotAssetBase";
import { isTournamentCapacityError } from "../../utils/tournamentCapacityError";
import { isSubscriptionBookingReleased } from "../../utils/subscriptionRejoin";
import { canPayTournamentPending, tournamentPaymentSessionIdentity, clearTournamentPendingPayments as clearStoredPendingPayment, mergeTournamentPendingPayment, storeTournamentPendingPayment } from "../../utils/tournamentPendingPayment";
import { AvatarImage } from "../UI/AvatarImage";
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSignupFocus } from "./useSignupFocus";
import { confirmedLeagueEntry } from "./leagueStages";
import { NextLeagueStage } from "./NextLeagueStage";
import { AuthForm } from "../auth/AuthForm";
import { BookingCancellationDialog } from "../cabinet/BookingCancellationDialog";
import { CommunityTournamentCard } from "../cabinet/community-feed/CommunityTournamentCard";
import { CalendarDateBadge } from "../UI/CalendarDateBadge";
import { Modal } from "../UI/Modal";
import { useAuth } from "../../context/AuthContext";
import {
  SubscriptionUsageShadowPanel,
  useSubscriptionUsageShadow,
} from "../subscriptions/SubscriptionUsageShadowPanel";
import { appendCurrentAuthModeToNavigableUrl } from "../../utils/authMode";
import {
  DEFAULT_PUBLIC_TOURNAMENT_SIGNUP_PATH,
  normalizeTournamentSignupDate,
  normalizeTournamentSignupSlug,
} from "../../utils/tournamentSignupEntry";
import {
  apiFetchTournamentParticipants,
} from "../../utils/apiClient";
import { getLetterGrade, normalizeLevelGradeLabel } from "../../utils/customFields";
import {
  apiContinueTournamentFprPayment,
  apiFindTournamentFprContinuation,
  apiFetchResidentDayQuote,
  apiCancelTournamentVivaRegistration,
  apiCreateTournamentVivaTransaction,
  apiFetchTournamentMyRegistration,
  apiFetchTournamentSignupDetail,
  apiFetchTournamentSignupList,
  apiFetchTournamentSubscriptionDiscounts,
  apiFetchTournamentVivaCheckout,
  apiFetchTournamentVivaMyRegistration,
  apiFetchTournamentVivaPublicCheckout,
  apiReconcileResidentDayPayment,
  apiResolveTournamentVivaRegistrationBookingId,
  apiReadTournamentPaymentStatus,
  apiReconcileTournamentOwner,
  apiRegisterForTournament,
  type TournamentRegistrationState,
  type TournamentSignupDetail,
  type TournamentSignupSummary,
  type TournamentVivaCheckout,
  type TournamentVivaProduct,
} from "../../utils/tournamentSignupApi";
import { isExactResidentDayTournament, isResidentDayQuoteChanged } from "../../utils/tournamentResidentDay";
import {
  buildTournamentSubscriptionDiscountProduct,
  oneTimeTournamentDirection,
  isTournamentSubscriptionDiscountQuote,
  matchTournamentSubscriptionDiscount,
  type TournamentSubscriptionDiscountQuote,
} from "../../utils/tournamentSubscriptionDiscount";
import { isPartialSubscriptionEventDiscountQuote, orbitEventInstanceIds } from "../../utils/groupSubscriptionDiscount";
import { findTournamentSkinPriceLabel } from "../../utils/tournamentCustomPricing";
import {
  buildTournamentPromoOnlyOfferFromProducts,
  buildTournamentPricingPreviewFromCheckout,
  hasPromoOnlyTournamentProducts,
  isPromoOnlyTournamentProduct,
  isResidentDayTournament,
  normalizeTournamentProductName,
  type TournamentPricingPromoOnlyOffer,
  type TournamentPricingPreview,
} from "../../utils/tournamentPricingPreview";
import {
  getTournamentSignupParticipantsFromPayload,
  normalizeTournamentSignupPublicRoster,
  type TournamentSignupParticipant,
  type TournamentSignupPublicRoster,
} from "../../utils/tournamentSignupRoster";
import {
  canOfferTournamentRegistration,
  hasTournamentStarted,
  isStartedTournamentPreview,
  getTournamentBookingLevelDenial,
  preserveTournamentLevelDenial,
} from "../../utils/tournamentSignupAvailability";
import {
  pickSubscriptionValidityDate,
  resolveSubscriptionUsageDisplay,
} from "../../utils/subscriptionValidity";
import type { CommunityTournamentCard as CommunityTournamentCardData } from "../cabinet/community-feed/feedTypes";
import americanoRulesImage from "../../assets/americano-info.png?inline";

const MATRIX_TOURNAMENT = import.meta.env.VITE_LK1_MATRIX_TOURNAMENT === "1";
const CHECK_BOOKING = "Запись проверяется. Не оплачивайте повторно. Проверьте запись или обратитесь в клуб.";

interface TournamentSignupPageProps {
  onBack: () => void;
  initialTournamentId?: string | null;
  initialTournamentSlug?: string | null;
  initialDate?: string | null;
}

type TournamentDetailTab = "roster" | "rules";

type Rgb = { r: number; g: number; b: number };
type LevelGrade = "D" | "D+" | "C" | "C+" | "B" | "B+" | "A";
type TournamentRulesInfographic = {
  alt: string;
  src: string;
  tokens: string[];
};

const TOURNAMENT_DETAIL_TABS: Array<{ id: TournamentDetailTab; label: string }> = [
  { id: "roster", label: "Состав" },
  { id: "rules", label: "Регламент" },
];
const TOURNAMENT_RULES_INFOGRAPHICS: TournamentRulesInfographic[] = [
  {
    alt: "Как проходит Американо. Регламент турнира",
    src: americanoRulesImage,
    tokens: ["американо", "americano"],
  },
];

const ALL_FILTER_VALUE = "__all__";
const IS_READ_ONLY_PILOT = import.meta.env.VITE_LK_READ_ONLY_PILOT === "true";
const DAYS_BEFORE_TODAY = 0;
const DAYS_AFTER_TODAY = 14;
const DEEP_LINK_LOOKUP_DAYS_BEFORE_TODAY = 30;
const DEEP_LINK_LOOKUP_DAYS_AFTER_TODAY = 180;
const TOURNAMENT_SHARE_ORIGIN = "https://padlhub.ru";
const TOURNAMENT_SUMMER_SUBSCRIPTION_URL = "https://padlhub.ru/ab_leto";
const TOURNAMENT_SHARE_SLUG_KEYS = [
  "slug",
  "publicSlug",
  "tournamentSlug",
  "linkSlug",
  "shareSlug",
];
const TOURNAMENT_SHARE_URL_KEYS = [
  "publicUrl",
  "joinUrl",
  "url",
  "link",
];
const TOURNAMENT_SHARE_NESTED_KEYS = [
  "details",
  "metadata",
  "params",
  "publicTournament",
  "sourceTournamentSnapshot",
  "sourceTournament",
  "customTournament",
  "tournament",
  "skin",
  "tournamentSkin",
];
const TOURNAMENT_DESCRIPTION_NESTED_KEYS = [
  "skin",
  "tournamentSkin",
  "customTournament",
  "publicTournament",
  "sourceTournamentSnapshot",
  "sourceTournament",
  "tournament",
  "details",
  "settings",
  "params",
  "metadata",
  "exercise",
];

const TOURNAMENT_SIGNUP_STATION_LABEL_BY_ID: Record<string, string> = {
  "2dac2b9e-e9a7-425e-bca1-35ac182f6349": "Селигерская",
};

const LEVEL_RANGES: Record<LevelGrade, { min: number; max: number }> = {
  D: { min: 1, max: 2 },
  "D+": { min: 2, max: 3 },
  C: { min: 3, max: 3.5 },
  "C+": { min: 3.5, max: 4 },
  B: { min: 4, max: 4.7 },
  "B+": { min: 4.7, max: 5.5 },
  A: { min: 5.5, max: 7 },
};

const LEVEL_RING_COLORS: Record<LevelGrade, { start: Rgb; end: Rgb; badge: Rgb }> = {
  A: {
    start: { r: 150, g: 132, b: 255 },
    end: { r: 126, g: 97, b: 255 },
    badge: { r: 130, g: 100, b: 255 },
  },
  "B+": {
    start: { r: 180, g: 118, b: 246 },
    end: { r: 156, g: 78, b: 227 },
    badge: { r: 160, g: 84, b: 230 },
  },
  B: {
    start: { r: 206, g: 104, b: 220 },
    end: { r: 187, g: 63, b: 193 },
    badge: { r: 191, g: 68, b: 196 },
  },
  "C+": {
    start: { r: 228, g: 98, b: 174 },
    end: { r: 213, g: 53, b: 146 },
    badge: { r: 216, g: 58, b: 149 },
  },
  C: {
    start: { r: 238, g: 102, b: 122 },
    end: { r: 223, g: 62, b: 94 },
    badge: { r: 226, g: 67, b: 99 },
  },
  "D+": {
    start: { r: 243, g: 132, b: 96 },
    end: { r: 234, g: 92, b: 51 },
    badge: { r: 236, g: 99, b: 57 },
  },
  D: {
    start: { r: 248, g: 172, b: 104 },
    end: { r: 239, g: 130, b: 34 },
    badge: { r: 241, g: 138, b: 43 },
  },
};

function formatDate(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getDateFromInput(value?: string | null) {
  return normalizeTournamentSignupDate(value);
}

function normalizeTournamentSlug(value: unknown) {
  return normalizeTournamentSignupSlug(value);
}

function extractTournamentSlugFromUrl(value: unknown) {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw, TOURNAMENT_SHARE_ORIGIN);
    const byQuery = parsed.searchParams.get("slug") || parsed.searchParams.get("tournamentSlug");
    if (byQuery) return normalizeTournamentSlug(byQuery);

    const parts = parsed.pathname.split("/").filter(Boolean);
    const publicIndex = parts.findIndex((part, index) => (
      part === "public" && parts[index - 1] === "tournaments" && parts[index - 2] === "api"
    ));
    if (publicIndex >= 0) return normalizeTournamentSlug(parts[publicIndex + 1]);
  } catch {
    const match = raw.match(/\/api\/tournaments\/public\/([^/?#]+)/i);
    if (match?.[1]) return normalizeTournamentSlug(match[1]);
  }
  return null;
}

function collectTournamentSlugCandidates(value: unknown, seen = new Set<unknown>()): string[] {
  if (!isRecord(value) || seen.has(value)) return [];
  seen.add(value);

  const candidates = [
    normalizeTournamentSlug(pickString(value, TOURNAMENT_SHARE_SLUG_KEYS)),
    extractTournamentSlugFromUrl(pickString(value, TOURNAMENT_SHARE_URL_KEYS)),
  ].filter((candidate): candidate is string => Boolean(candidate));

  TOURNAMENT_SHARE_NESTED_KEYS.forEach((key) => {
    const nested = value[key];
    if (isRecord(nested)) {
      candidates.push(...collectTournamentSlugCandidates(nested, seen));
    }
  });

  return Array.from(new Set(candidates));
}

function slugifyTournamentTitle(value: string | null | undefined) {
  const normalized = String(value || "")
    .trim()
    .toLowerCase()
    .replace(/['"`]+/g, "")
    .replace(/[^a-z0-9а-яё]+/gi, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  return normalized || null;
}

function findTournamentByDeepLink(
  list: TournamentSignupSummary[],
  options: {
    tournamentId?: string | null;
    tournamentSlug?: string | null;
  },
) {
  const targetTournamentId = String(options.tournamentId || "").trim();
  if (targetTournamentId) {
    const byId = list.find((tournament) => {
      const candidates = new Set([
        String(tournament.id || "").trim(),
        String(tournament.exerciseId || "").trim(),
      ]);
      return candidates.has(targetTournamentId);
    });
    if (byId) return byId;
  }

  const targetTournamentSlug = normalizeTournamentSlug(options.tournamentSlug);
  if (!targetTournamentSlug) return null;

  return list.find((tournament) => {
    const slugCandidates = new Set([
      ...collectTournamentSlugCandidates(tournament.raw ?? tournament),
      ...collectTournamentSlugCandidates(tournament),
    ]);
    return slugCandidates.has(targetTournamentSlug);
  }) ?? null;
}

function getDateLabel(date: string | null, compact = false) {
  if (!date) return "Дата уточняется";
  const parsed = new Date(`${date}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return "Дата уточняется";
  return parsed.toLocaleDateString("ru-RU", {
    weekday: compact ? undefined : "long",
    day: "numeric",
    month: "long",
  });
}

function getDateParts(date: string | null) {
  const parsed = date ? new Date(`${date}T00:00:00`) : null;
  if (!parsed || Number.isNaN(parsed.getTime())) {
    return { weekday: "", month: "ДАТА", day: "—" };
  }
  return {
    weekday: parsed.toLocaleDateString("ru-RU", { weekday: "long" }),
    month: parsed.toLocaleDateString("ru-RU", { month: "short" }).replace(".", "").toUpperCase(),
    day: parsed.toLocaleDateString("ru-RU", { day: "2-digit" }),
  };
}

function sortTournaments(items: TournamentSignupSummary[]) {
  return [...items].sort((left, right) => {
    const leftTs = Date.parse(left.startsAt || "");
    const rightTs = Date.parse(right.startsAt || "");
    const safeLeft = Number.isFinite(leftTs) ? leftTs : Number.MAX_SAFE_INTEGER;
    const safeRight = Number.isFinite(rightTs) ? rightTs : Number.MAX_SAFE_INTEGER;
    return safeLeft - safeRight;
  });
}

function getTournamentTypeFilterValue(tournament: TournamentSignupSummary) {
  return tournament.format || "Турнир";
}

function getTournamentStationLabel(tournament: TournamentSignupSummary | TournamentSignupDetail | null) {
  if (!tournament) return null;
  const direct = (tournament.studioName || "").trim();
  if (direct) return direct;
  if (tournament.studioId) {
    return TOURNAMENT_SIGNUP_STATION_LABEL_BY_ID[tournament.studioId] || "Станция уточняется";
  }
  return "Станция уточняется";
}

function getTournamentStationFilterValue(tournament: TournamentSignupSummary) {
  return getTournamentStationLabel(tournament) || tournament.address || "Станция уточняется";
}

function normalizeTournamentSearchText(value: unknown) {
  return String(value || "")
    .toLocaleLowerCase("ru-RU")
    .replace(/ё/g, "е")
    .replace(/[^a-zа-я0-9]+/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function getTournamentRulesInfographic(
  tournament: TournamentSignupSummary | TournamentSignupDetail | null,
): TournamentRulesInfographic | null {
  if (!tournament) return null;
  const haystack = normalizeTournamentSearchText([
    tournament.format,
    tournament.title,
  ].filter(Boolean).join(" "));
  if (!haystack) return null;
  return TOURNAMENT_RULES_INFOGRAPHICS.find((item) => (
    item.tokens.some((token) => haystack.includes(normalizeTournamentSearchText(token)))
  )) ?? null;
}

function getStationMapUrl(stationName: string | null, address: string | null) {
  const query = [stationName, address]
    .map((item) => String(item || "").trim())
    .filter(Boolean)
    .join(", ");
  return query ? `https://yandex.ru/maps/?text=${encodeURIComponent(query)}` : null;
}

function getUniqueFilterValues(values: string[]) {
  return Array.from(new Set(values.map((value) => value.trim()).filter(Boolean)))
    .sort((left, right) => left.localeCompare(right, "ru-RU"));
}

function formatClock(value: string | null) {
  if (!value) return "";
  const parsed = new Date(value);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
  }
  const matched = value.match(/\d{2}:\d{2}/)?.[0];
  return matched || "";
}

function formatMoneyMinor(value: number | null) {
  if (value == null) return "Стоимость уточняется";
  return `${(value / 100).toLocaleString("ru-RU")} ₽`;
}

function readTournamentPaymentNumber(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value.replace(",", "."));
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function getTournamentPaymentProductRemainingVisits(product: TournamentVivaProduct) {
  const raw = product.raw;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const payload = raw as Record<string, unknown>;
    const direct = [
      payload.visitsLeft,
      payload.availableVisits,
      payload.remainingVisits,
      payload.visitsRemaining,
      payload.left,
      payload.balance,
    ];
    for (const value of direct) {
      const parsed = readTournamentPaymentNumber(value);
      if (parsed != null) return parsed;
    }

    const nested = payload.subscription;
    if (nested && typeof nested === "object" && !Array.isArray(nested)) {
      const nestedPayload = nested as Record<string, unknown>;
      const nestedValues = [
        nestedPayload.visitsLeft,
        nestedPayload.availableVisits,
        nestedPayload.remainingVisits,
        nestedPayload.visitsRemaining,
        nestedPayload.left,
        nestedPayload.balance,
      ];
      for (const value of nestedValues) {
        const parsed = readTournamentPaymentNumber(value);
        if (parsed != null) return parsed;
      }
    }
  }
  return product.visitsTotal;
}

function formatTournamentPaymentProductPrice(product: TournamentVivaProduct) {
  return product.priceLabel || formatMoneyMinor(product.cost);
}

function formatTournamentPaymentProductVisits(product: TournamentVivaProduct) {
  if (product.source === "one-time" || product.source === "client-one-time") return " / 1 посещение";
  if (product.isCustomTournamentEnergy || !product.visitsTotal) return "";
  return ` / ${product.visitsTotal} посещ.`;
}

function formatTournamentPaymentProductValidity(product: TournamentVivaProduct) {
  return resolveSubscriptionUsageDisplay({
    subscriptionName: product.name,
    validityDate: pickSubscriptionValidityDate(product.raw),
    raw: product.raw,
  })?.label || "срок уточняется";
}

const SUMMER_SUBSCRIPTION_PRODUCT_NAMES = new Set([
  "лето падел дружба",
  "лето падел спорт",
]);

function isPromoOnlyPurchasableProduct(product: TournamentVivaProduct) {
  return isPromoOnlyTournamentProduct(product);
}

function getTournamentCheckoutProducts(checkout: TournamentVivaCheckout) {
  return [
    ...checkout.clientSubscriptions,
    ...checkout.oneTimes,
    ...checkout.subscriptions,
  ];
}

function findMatchingTournamentPaymentProduct(
  checkout: TournamentVivaCheckout,
  product: TournamentVivaProduct,
  residentDay: boolean,
) {
  const products = getTournamentCheckoutProducts(checkout);
  const exactMatch = products.find((candidate) => candidate.source === product.source && candidate.id === product.id);
  if (residentDay) return exactMatch ?? null;
  return exactMatch
    ?? products.find((candidate) => candidate.isCustomTournamentEnergy && product.isCustomTournamentEnergy)
    ?? products.find((candidate) => candidate.id === product.id)
    ?? products.find((candidate) => (
      normalizeTournamentProductName(candidate.name) === normalizeTournamentProductName(product.name)
      && candidate.source === product.source
    ))
    ?? (products.length === 1 ? products[0] : null);
}

function shouldShowSubscriptionHint(product: TournamentVivaProduct) {
  if (!SUMMER_SUBSCRIPTION_PRODUCT_NAMES.has(normalizeTournamentProductName(product.name))) return false;
  const visits = getTournamentPaymentProductRemainingVisits(product) ?? product.visitsTotal;
  return visits === 30;
}

const PAYMENT_HOLD_MS = 20 * 60 * 1000;

function navigateToExternalUrl(urlRaw: string): boolean {
  if (typeof window === "undefined") return false;
  const target = urlRaw.trim();
  if (!target) return false;

  try {
    if (window.top && window.top !== window) {
      window.top.location.href = target;
      return true;
    }
  } catch {
    // Use current frame below when top navigation is blocked.
  }

  try {
    window.location.assign(target);
    return true;
  } catch {
    // Use an anchor click as a last resort inside embedded pages.
  }

  try {
    const anchor = document.createElement("a");
    anchor.href = target;
    anchor.target = "_self";
    anchor.rel = "noopener noreferrer";
    anchor.style.display = "none";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    return true;
  } catch {
    return false;
  }
}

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

function pickRecord(value: unknown, keys: string[]): Record<string, unknown> | null {
  if (!isRecord(value)) return null;
  for (const key of keys) {
    const raw = value[key];
    if (isRecord(raw)) return raw;
  }
  return null;
}

function normalizeMoneyRubLabel(value: number | null) {
  if (value == null) return null;
  const rubles = value >= 10000 ? value / 100 : value;
  return `${Math.round(rubles).toLocaleString("ru-RU")} ₽`;
}

function parseCustomRubPriceLabel(value: string) {
  const withoutCurrency = value
    .replace(/₽/g, "")
    .replace(/руб(?:\.|лей|ля|ль)?/gi, "")
    .replace(/\s*р\.?\s*$/i, "")
    .trim();
  if (!/^\d[\d\s.,\u00a0]*$/.test(withoutCurrency)) return null;

  const compact = withoutCurrency.replace(/[\s\u00a0]/g, "");
  const lastSeparatorIndex = Math.max(compact.lastIndexOf(","), compact.lastIndexOf("."));
  const normalized = lastSeparatorIndex >= 0
    ? (() => {
      const integerPart = compact.slice(0, lastSeparatorIndex).replace(/[.,]/g, "");
      const fractionalPart = compact.slice(lastSeparatorIndex + 1);
      return fractionalPart.length > 0 && fractionalPart.length <= 2
        ? `${integerPart}.${fractionalPart}`
        : compact.replace(/[.,]/g, "");
    })()
    : compact;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeCustomRubPriceLabel(value: string) {
  const label = value.trim();
  if (!label || label.includes("₽")) return label;
  const parsed = parseCustomRubPriceLabel(label);
  return parsed === null
    ? label
    : `${Math.round(parsed).toLocaleString("ru-RU")} ₽`;
}

function resolveTournamentCardPriceLabel(tournament: TournamentSignupSummary) {
  const raw = isRecord(tournament.raw) ? tournament.raw : {};
  const skin = pickRecord(raw, ["skin", "tournamentSkin", "customTournament", "publicTournament"]) ?? {};
  const skinPriceLabel = pickString(skin, ["priceLabel", "priceText", "costLabel", "costText"]);
  if (skinPriceLabel) return normalizeCustomRubPriceLabel(skinPriceLabel);

  const skinPrice = pickNumber(skin, ["price", "amount", "cost", "customPrice", "customCost"]);
  const source = pickRecord(raw, ["sourceTournamentSnapshot", "sourceTournament", "tournament", "exercise", "baseTournament"]) ?? raw;
  const sourcePrice = pickNumber(source, ["price", "amount", "cost"]);
  if (skinPrice != null && sourcePrice != null && Math.round(skinPrice) !== Math.round(sourcePrice)) {
    return normalizeMoneyRubLabel(skinPrice);
  }
  if (skinPrice != null && sourcePrice == null && tournament.priceLabel) {
    return normalizeMoneyRubLabel(skinPrice) || tournament.priceLabel;
  }
  const fallbackPriceLabel = normalizeCustomRubPriceLabel(String(tournament.priceLabel || "").trim());
  if (fallbackPriceLabel) return fallbackPriceLabel;
  return "энергия";
}

function collectTournamentDescriptionRecords(
  value: unknown,
  seen = new Set<unknown>(),
): Record<string, unknown>[] {
  if (!isRecord(value) || seen.has(value)) return [];
  seen.add(value);

  const records: Record<string, unknown>[] = [value];
  TOURNAMENT_DESCRIPTION_NESTED_KEYS.forEach((key) => {
    const nested = value[key];
    if (isRecord(nested)) {
      records.push(...collectTournamentDescriptionRecords(nested, seen));
    }
  });
  return records;
}

function resolveTournamentDescription(
  detail: TournamentSignupDetail | null,
  tournament: TournamentSignupSummary | TournamentSignupDetail | null,
): string | null {
  const detailDescription = String(detail?.description || "").trim();
  if (detailDescription) return detailDescription;

  for (const source of [detail?.raw, tournament?.raw, tournament]) {
    for (const record of collectTournamentDescriptionRecords(source)) {
      const value = pickString(record, [
        "description",
        "body",
        "text",
        "details",
        "desc",
        "skinDescription",
      ]);
      if (value) return value;
    }
  }

  return null;
}

function getInitials(value: string) {
  return value
    .split(/\s+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0] || "")
    .join("")
    .toUpperCase() || "И";
}

function normalizePhone(value: string | null | undefined) {
  const digits = String(value || "").replace(/\D/g, "");
  if (!digits) return null;
  if (digits.length === 10) return `7${digits}`;
  if (digits.length === 11 && digits.startsWith("8")) return `7${digits.slice(1)}`;
  return digits;
}

function toRgbCss(color: Rgb) {
  return `rgb(${color.r}, ${color.g}, ${color.b})`;
}

function isLevelGrade(value: string): value is LevelGrade {
  return value in LEVEL_RANGES;
}

function getNormalizedLevelGrade(value: string | null | undefined): LevelGrade | null {
  const normalized = String(value || "").trim().toUpperCase();
  const match = normalized.match(/^([A-D])\s*(\+)?/);
  if (!match) return null;
  const grade = `${match[1]}${match[2] || ""}`;
  return isLevelGrade(grade) ? grade : null;
}

function getLevelRangeProgress(grade: LevelGrade | null, numeric: number | null) {
  const range = grade ? LEVEL_RANGES[grade] : null;
  if (!range || numeric == null) return 0;
  const clamped = Math.max(range.min, Math.min(range.max, numeric));
  return (clamped - range.min) / (range.max - range.min);
}

function getLevelDegree(grade: LevelGrade | null, numeric: number | null) {
  if (!grade || numeric == null) return null;
  const progress = getLevelRangeProgress(grade, numeric);
  return Math.max(1, Math.min(4, Math.floor(progress * 4) + 1));
}

function formatSuperscript(value: number | string) {
  const superscripts: Record<string, string> = {
    "1": "¹",
    "2": "²",
    "3": "³",
    "4": "⁴",
  };
  return String(value).split("").map((char) => superscripts[char] || char).join("");
}

function normalizeLevelLabel(value: string | null | undefined, numeric: number | null) {
  const numericGrade = numeric != null ? getLetterGrade(numeric) : null;
  const normalizedGrade = normalizeLevelGradeLabel(value, numeric);
  const grade = numericGrade && isLevelGrade(numericGrade)
    ? numericGrade
    : (normalizedGrade && isLevelGrade(normalizedGrade) ? normalizedGrade : getNormalizedLevelGrade(value));
  if (grade) {
    const degree = getLevelDegree(grade, numeric);
    return degree ? `${grade}${formatSuperscript(degree)}` : grade;
  }

  const normalized = String(value || "").trim().toUpperCase();
  const token = normalized.match(/^([A-D])\s*([1-4])?(\+)?$/);
  if (!token) return null;
  return `${token[1]}${token[3] || ""}${token[2] ? formatSuperscript(token[2]) : ""}`;
}

function getPlayerLevelMeta(participant: TournamentSignupParticipant) {
  const numeric = participant.ratingNumeric;
  const rawLevel = participant.level;
  const label = normalizeLevelLabel(rawLevel, numeric);
  const numericGrade = numeric != null ? getLetterGrade(numeric) : null;
  const gradeKey = numericGrade && isLevelGrade(numericGrade)
    ? numericGrade
    : getNormalizedLevelGrade(rawLevel);
  const palette = gradeKey ? LEVEL_RING_COLORS[gradeKey] : null;
  const progress = getLevelRangeProgress(gradeKey, numeric);
  const progressDeg = Math.max(16, Math.round(progress * 360));
  const badgeRgb = palette?.badge ?? { r: 123, g: 87, b: 246 };
  const badgeBrightness = (badgeRgb.r * 299 + badgeRgb.g * 587 + badgeRgb.b * 114) / 1000;

  return {
    label,
    ringStyle: label
      ? {
        background: `conic-gradient(from 180deg, ${palette ? toRgbCss(palette.start) : "#8e69ff"} 0deg, ${palette ? toRgbCss(palette.end) : "#6c4ef8"} ${progressDeg}deg, #e7e2ff ${progressDeg}deg, #e7e2ff 360deg)`,
      } satisfies CSSProperties
      : undefined,
    badgeStyle: label
      ? {
        backgroundColor: toRgbCss(badgeRgb),
        color: badgeBrightness > 155 ? "#1A1A1A" : "#FFFFFF",
      } satisfies CSSProperties
      : undefined,
  };
}

function isLocalHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".local");
}

function copyPlainTextFallback(text: string): boolean {
  if (typeof document === "undefined") return false;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.top = "0";
  textarea.style.left = "-9999px";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  textarea.setSelectionRange(0, textarea.value.length);
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    document.body.removeChild(textarea);
  }
}

async function writeTextToClipboard(text: string): Promise<void> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }

  if (copyPlainTextFallback(text)) {
    return;
  }

  throw new Error("Clipboard API is not available");
}

function buildTournamentShareUrl(
  tournament: TournamentSignupSummary | TournamentSignupDetail | null,
  fallbackDate: string | null,
): string | null {
  if (!tournament || typeof window === "undefined") return null;
  const tournamentId = String(tournament.id || "").trim();
  if (!tournamentId) return null;

  let currentUrl: URL | null = null;
  try {
    currentUrl = new URL(window.location.href);
  } catch {
    // fallback below
  }

  const currentTournamentId = String(currentUrl?.searchParams.get("tournamentId") || "").trim();
  const fromCurrentSlug = currentTournamentId === tournamentId
    ? normalizeTournamentSlug(
      currentUrl?.searchParams.get("slug")
      || currentUrl?.searchParams.get("tournamentSlug"),
    )
    : null;
  const fromRawSlug = collectTournamentSlugCandidates(tournament.raw)[0] ?? null;
  const fromPublicUrlSlug = extractTournamentSlugFromUrl(tournament.publicUrl) ?? null;
  const slug = fromCurrentSlug || fromRawSlug || fromPublicUrlSlug || slugifyTournamentTitle(tournament.title);

  const date =
    getDateFromInput(tournament.date)
    || getDateFromInput(tournament.startsAt)
    || getDateFromInput(currentUrl?.searchParams.get("date"))
    || getDateFromInput(fallbackDate);

  const origin = currentUrl && !isLocalHostname(currentUrl.hostname)
    ? currentUrl.origin
    : TOURNAMENT_SHARE_ORIGIN;
  const shareUrl = new URL(DEFAULT_PUBLIC_TOURNAMENT_SIGNUP_PATH, origin);
  shareUrl.searchParams.set("tournamentId", tournamentId);
  if (date) shareUrl.searchParams.set("date", date);
  if (slug) shareUrl.searchParams.set("slug", slug);
  return appendCurrentAuthModeToNavigableUrl(shareUrl).toString();
}

function getTournamentParticipants(tournament: TournamentSignupSummary | TournamentSignupDetail | null): TournamentSignupParticipant[] {
  return getTournamentSignupParticipantsFromPayload(tournament?.raw);
}

function toCommunityTournamentCard(
  tournament: TournamentSignupSummary,
  pricingPreview: TournamentPricingPreview | null,
  pricingPreviewLoading: boolean,
  hasFriendlySubscriptionTag: boolean,
  summerSubscriptionOffer: TournamentPricingPromoOnlyOffer | null,
  publicRoster: TournamentSignupPublicRoster | null,
): CommunityTournamentCardData {
  const newYear = oneTimeTournamentDirection(null, tournament.raw) === 7583;
  const participants = publicRoster?.participantsCount ?? tournament.participantsCount ?? 0;
  const maxParticipants = tournament.maxParticipants ?? 0;
  const isFull = maxParticipants > 0 && participants >= maxParticipants;
  const spotsLeft = maxParticipants > 0 ? Math.max(0, maxParticipants - participants) : null;
  const progress = maxParticipants > 0 ? participants / maxParticipants : 0;

  return {
    id: tournament.id,
    badgeLabel: tournament.format || "Турнир",
    title: tournament.title,
    subtitle: getTournamentStationLabel(tournament) || "PadelHub",
    metaText: tournament.address || "",
    progress,
    imageUrl: "",
    isJoined: tournament.status === "REGISTERED",
    isFull,
    date: tournament.date || tournament.startsAt || new Date().toISOString(),
    level: tournament.levelLabel || undefined,
    participants,
    maxParticipants,
    startTime: formatClock(tournament.startsAt) || tournament.timeLabel,
    endTime: formatClock(tournament.endsAt) || undefined,
    stationLabel: getTournamentStationLabel(tournament) || tournament.address || "Станция уточняется",
    tournamentTypeLabel: tournament.format || "Турнир",
    ratingLabel: tournament.levelLabel || undefined,
    genderLabel: tournament.genderLabel || undefined,
    slotsLabel: maxParticipants > 0 ? `${participants}/${maxParticipants} мест` : `${participants} участников`,
    ctaLabel: "Открыть",
    trainerName: tournament.trainerName || "PadelHub",
    trainerAvatarUrl: tournament.trainerAvatarUrl || undefined,
    profileHandle: tournament.address || getTournamentStationLabel(tournament) || "Расписание турниров",
    publicUrl: tournament.publicUrl || undefined,
    waitlistCount: publicRoster?.waitlistCount ?? tournament.waitlistCount ?? 0,
    spotsLeft,
    priceLabel: newYear ? "Разовая оплата" : pricingPreview?.triggerLabel || resolveTournamentCardPriceLabel(tournament),
    pricePopover: newYear ? null : pricingPreview,
    pricePopoverLoading: !newYear && pricingPreviewLoading,
    hasFriendlySubscriptionTag: !newYear && hasFriendlySubscriptionTag,
    summerSubscriptionOffer: newYear ? null : summerSubscriptionOffer,
  };
}

function shouldRequestTournamentPricingPreview(tournament: TournamentSignupSummary) {
  if (oneTimeTournamentDirection(null, tournament.raw) === 7583) return false;
  return isResidentDayTournament(null, tournament.raw)
    || (!tournament.storedPricingPreview && !tournament.storedSummerSubscriptionOffer);
}

function buildStoredTournamentPricingState(items: TournamentSignupSummary[]) {
  const pricingPreviewByExerciseId: Record<string, TournamentPricingPreview | null> = {};
  const friendlySubscriptionTagByExerciseId: Record<string, boolean> = {};
  const summerSubscriptionOfferByExerciseId: Record<string, TournamentPricingPromoOnlyOffer | null> = {};

  items.forEach((item) => {
    const exerciseId = String(item.exerciseId || "").trim();
    if (!exerciseId || isResidentDayTournament(null, item.raw) || oneTimeTournamentDirection(null, item.raw) === 7583) return;
    if (item.storedPricingPreview) {
      pricingPreviewByExerciseId[exerciseId] = item.storedPricingPreview;
    }
    if (item.storedHasFriendlySubscriptionTag) {
      friendlySubscriptionTagByExerciseId[exerciseId] = true;
    }
    if (item.storedSummerSubscriptionOffer) {
      summerSubscriptionOfferByExerciseId[exerciseId] = item.storedSummerSubscriptionOffer;
    }
  });

  return {
    pricingPreviewByExerciseId,
    friendlySubscriptionTagByExerciseId,
    summerSubscriptionOfferByExerciseId,
  };
}

export default function TournamentSignupPage({
  onBack,
  initialTournamentId,
  initialTournamentSlug,
  initialDate,
}: TournamentSignupPageProps) {
  const { isAuthenticated, isRestoringSession, phone } = useAuth();
  const subscriptionUsageShadow = useSubscriptionUsageShadow();
  const subscriptionUsageShadowEnabled = subscriptionUsageShadow.enabled;
  const subscriptionUsageShadowPreview = subscriptionUsageShadow.preview;
  const subscriptionUsageShadowReject = subscriptionUsageShadow.reject;
  const targetTournamentId = String(initialTournamentId || "").trim() || null;
  const targetTournamentSlug = normalizeTournamentSlug(initialTournamentSlug);
  const targetDeepLinkKey = targetTournamentId || targetTournamentSlug || "";
  const dates = useMemo(() => {
    const base = new Date();
    base.setHours(0, 0, 0, 0);
    return Array.from({ length: DAYS_BEFORE_TODAY + DAYS_AFTER_TODAY + 1 }).map((_, index) => {
      const next = new Date(base);
      next.setDate(base.getDate() + index - DAYS_BEFORE_TODAY);
      return next;
    });
  }, []);
  const initialDateKey = getDateFromInput(initialDate);
  const initialDateIndex = dates.findIndex((date) => formatDate(date) === initialDateKey);

  const [dateIndex, setDateIndex] = useState(initialDateIndex >= 0 ? initialDateIndex : DAYS_BEFORE_TODAY);
  const [items, setItems] = useState<TournamentSignupSummary[]>([]);
  // Detail reads use the last committed list only as a fallback. A late list
  // refresh must not invalidate registration or abort an in-flight quote.
  const itemsRef = useRef(items);
  useEffect(() => { itemsRef.current = items; }, [items]);
  const [selectedId, setSelectedId] = useState<string | null>(targetTournamentId);
  const { checkLevel, levelOnboardingDialog } = useLevelOnboardingGate(selectedId);
  const shouldLoadTournamentList = !IS_READ_ONLY_PILOT || !selectedId;
  const [detail, setDetail] = useState<TournamentSignupDetail | null>(null);
  const [registration, setRegistration] = useState<TournamentRegistrationState | null>(null);
  const [fprContinuation, setFprContinuation] = useState<{ key: string; quote: TournamentSubscriptionDiscountQuote } | null>(null);
  const [registrationSessionIdentity, setRegistrationSessionIdentity] = useState<string | null>(null);
  const [loadingList, setLoadingList] = useState(false);
  const [deepLinkLookupPending, setDeepLinkLookupPending] = useState(false);
  const [detailFailed, setDetailFailed] = useState(false);
  const confirmation = useRef<HTMLDivElement>(null);
  const [confirmedStage, setConfirmedStage] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);
  const [authRequired, setAuthRequired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cancelDialogBookingId, setCancelDialogBookingId] = useState<string | null>(null);
  const [deepLinkMessage, setDeepLinkMessage] = useState<string | null>(null);
  const [checkoutSnapshot, setCheckout] = useState<TournamentVivaCheckout | null>(null);
  const [checkoutResolvedFor, setCheckoutResolvedFor] = useState<string | null>(null);
  const [raOfferCheckout, setRaOfferCheckout] = useState<TournamentVivaCheckout | null>(null);
  const [offerCheckout, setOfferCheckout] = useState<TournamentVivaCheckout | null>(null);
  const [discountQuotes, setDiscountQuotes] = useState<TournamentSubscriptionDiscountQuote[]>([]);
  const [discountResolvedFor, setDiscountResolvedFor] = useState<string | null>(null);
  const [discountLoading, setDiscountLoading] = useState(false);
  const [discountError, setDiscountError] = useState<string | null>(null);
  const checkoutRequestIdRef = useRef(0);
  const [registrationFailed, setRegistrationFailed] = useState(false);
  const discountPrefetchRef = useRef<AbortController | null>(null);
  const detailRequestIdRef = useRef(0);
  const [activeDetailTab, setActiveDetailTab] = useState<TournamentDetailTab>("roster");
  const [typeFilter, setTypeFilter] = useState(ALL_FILTER_VALUE);
  const [stationFilter, setStationFilter] = useState(ALL_FILTER_VALUE);
  const [inviteSharing, setInviteSharing] = useState(false);
  const [inviteFeedback, setInviteFeedback] = useState<"shared" | "copied" | null>(null);
  const [confirmingSubscriptionProductKey, setConfirmingSubscriptionProductKey] = useState<string | null>(null);
  const [subscriptionConfirmationNotice, setSubscriptionConfirmationNotice] = useState<string | null>(null);
  const [registrationResolvedFor, setRegistrationResolvedFor] = useState<string | null>(null);
  const [checkoutPreparedFor, setCheckoutPreparedFor] = useState<string | null>(null);
  const [pendingPaymentProduct, setPendingPaymentProduct] = useState<TournamentVivaProduct | null>(null);
  const [isPurchasableListOpen, setPurchasableListOpen] = useState(false);
  const [isStationModalOpen, setStationModalOpen] = useState(false);
  const [pricingPreviewByExerciseId, setPricingPreviewByExerciseId] = useState<Record<string, TournamentPricingPreview | null>>({});
  const [pricingPreviewLoadingByExerciseId, setPricingPreviewLoadingByExerciseId] = useState<Record<string, boolean>>({});
  const [friendlySubscriptionTagByExerciseId, setFriendlySubscriptionTagByExerciseId] = useState<Record<string, boolean>>({});
  const [summerSubscriptionOfferByExerciseId, setSummerSubscriptionOfferByExerciseId] = useState<
    Record<string, TournamentPricingPromoOnlyOffer | null>
  >({});
  const [publicRosterByExerciseId, setPublicRosterByExerciseId] = useState<Record<string, TournamentSignupPublicRoster>>({});
  const deepLinkLookupKeyRef = useRef<string>("");
  const deepLinkAutoOpenKeyRef = useRef<string>("");
  const requestedPricingPreviewIdsRef = useRef<Set<string>>(new Set());
  const publicRosterByExerciseIdRef = useRef<Record<string, TournamentSignupPublicRoster>>({});
  const publicRosterDetailAbortRef = useRef<AbortController | null>(null);
  const listRequestIdRef = useRef(0);
  const listForegroundRequestIdRef = useRef(0);
  const listMountedRef = useRef(true);

  const selectedDate = dates[dateIndex] ?? dates[DAYS_BEFORE_TODAY] ?? new Date();
  const selectedDateStr = formatDate(selectedDate);
  const selectedListTournament = selectedId
    ? items.find((item) => item.id === selectedId) ?? null
    : null;
  const selectedTournament = selectedListTournament ?? detail;
  const selectedExerciseId = (detail?.id === selectedId ? detail?.exerciseId : null)
    ?? selectedListTournament?.exerciseId ?? selectedId;
  const checkoutContextKey = `${selectedId}:${selectedExerciseId}:${isAuthenticated ? `auth:${phone}` : "public"}:${isRestoringSession}`;
  const pendingBookingId = registrationResolvedFor === `${selectedId}:${selectedExerciseId}`
    && registration?.status === "PAYMENT_PENDING" && !registration.paymentUrl
    ? registration.bookingId : null;
  const continuationKey = `${checkoutContextKey}:${registrationSessionIdentity}:${pendingBookingId}`;
  const continuationQuote = fprContinuation?.key === continuationKey ? fprContinuation.quote : null;
  const checkout = checkoutResolvedFor === checkoutContextKey ? checkoutSnapshot : null;
  const scheduledStart = (detail?.id === selectedId ? detail?.startsAt : null) ?? selectedListTournament?.startsAt;
  const startsAt = [checkout?.exercise.timeFrom, checkout?.exercise.startsAt, scheduledStart]
    .find((time): time is string => typeof time === "string" && Number.isFinite(Date.parse(time)));
  const [closedKey, setClosedKey] = useState<string | null>(null);
  const startKey = JSON.stringify([selectedExerciseId, scheduledStart]);
  const started = closedKey === startKey || hasTournamentStarted(startsAt);
  useEffect(() => {
    if (!selectedExerciseId || started || !startsAt) return;
    const delay = Date.parse(startsAt) - Date.now();
    if (!Number.isFinite(delay) || delay > 2147483647) return;
    const timer = window.setTimeout(() => setClosedKey(startKey), Math.max(0, delay));
    return () => window.clearTimeout(timer);
  }, [selectedExerciseId, startKey, started, startsAt]);
  useEffect(() => {
    if (started) {
      setClosedKey(startKey);
      discountPrefetchRef.current?.abort();
    }
  }, [started, startKey]);
  const checkoutTournament = detail?.raw ?? selectedTournament?.raw ?? selectedTournament;
  const residentDay = isResidentDayTournament(checkout?.exercise, checkoutTournament);
  const exactResidentDay = isExactResidentDayTournament(checkout?.exercise)
    || isExactResidentDayTournament(detail?.id === selectedId ? detail?.raw : selectedListTournament?.raw);
  const discountContextKey = `${checkoutContextKey}:${checkout?.profile?.id}`;
  const oneTimeOnly = oneTimeTournamentDirection(checkout?.exercise, checkoutTournament);
  const discountPending = Boolean(!oneTimeOnly && isAuthenticated && checkout?.profile && !checkout.customPricing
    && (discountLoading || discountResolvedFor !== discountContextKey));
  const currentQuotes = useMemo(
    () => !oneTimeOnly && discountResolvedFor === discountContextKey ? discountQuotes : [],
    [oneTimeOnly, discountResolvedFor, discountContextKey, discountQuotes],
  );
  const currentDiscountQuotes = useMemo(() => currentQuotes.filter(row => row.status === "AVAILABLE"), [currentQuotes]);
  const orbitIds = orbitEventInstanceIds(currentQuotes, checkout?.clientSubscriptions);
  const visitOptions = checkout?.clientSubscriptions.filter(product => !orbitIds.has(product.id)) ?? [];

  useEffect(() => {
    checkoutRequestIdRef.current += 1;
    setCheckout(null);
    setCheckoutResolvedFor(null);
    setActionLoading(false);
    setSubscriptionConfirmationNotice(null);
    setLoadingDetail(false);
    return () => {
      checkoutRequestIdRef.current += 1;
      discountPrefetchRef.current?.abort();
    };
  }, [checkoutContextKey]);

  useEffect(() => {
    setFprContinuation(null);
    if (!isAuthenticated || isRestoringSession || subscriptionUsageShadowEnabled
      || !selectedExerciseId || !pendingBookingId || !registrationSessionIdentity
      || registrationSessionIdentity !== tournamentPaymentSessionIdentity(readAuthToken())) return;
    const controller = new AbortController();
    void apiFindTournamentFprContinuation(selectedExerciseId, pendingBookingId, controller.signal).then(quote => {
      if (quote && !controller.signal.aborted
        && registrationSessionIdentity === tournamentPaymentSessionIdentity(readAuthToken())) {
        setFprContinuation({ key: continuationKey, quote });
      }
    }).catch(() => undefined);
    return () => controller.abort();
  }, [continuationKey, isAuthenticated, isRestoringSession, pendingBookingId, registrationSessionIdentity,
    selectedExerciseId, subscriptionUsageShadowEnabled]);

  useEffect(() => {
    setOfferCheckout(null);
    setRaOfferCheckout(null);
    setDiscountQuotes([]);
    setDiscountResolvedFor(null);
    setDiscountError(null);
    setDiscountLoading(false);
    if (started || oneTimeOnly || !isAuthenticated || isRestoringSession || subscriptionUsageShadowEnabled
      || !selectedExerciseId || !checkout?.profile?.id || checkout.customPricing) return;
    const controller = new AbortController();
    const actorId = checkout.profile.id;
    const resolvedFor = discountContextKey;
    setDiscountLoading(true);
    const session = readAuthToken();
    const request = checkout.discountPreview?.kind === "TOURNAMENT"
      ? checkout.discountPreview.read(controller.signal)
      : apiFetchTournamentSubscriptionDiscounts(selectedExerciseId, controller.signal, undefined, residentDay ? undefined : actorId);
    void request.then(result => {
      if (!result || controller.signal.aborted) return;
      if (isStartedTournamentPreview(result.error)) {
        setClosedKey(startKey);
        setDiscountLoading(false);
        return;
      }
      const quotes = result.data?.quotes;
      if (result.error || !Array.isArray(quotes) || quotes.some(q => !q || !["AVAILABLE", "LIMIT_USED", "UNAVAILABLE"].includes(q.status))
        || new Set(quotes.map(q => q.subscriptionId)).size !== quotes.length) {
        setDiscountError(result.error?.status === 202 ? result.error.message : "Не удалось проверить скидку по подписке. Обновите варианты записи.");
      } else {
        const available = quotes.filter(q => q?.status === "AVAILABLE");
        if (available.some(q => !isTournamentSubscriptionDiscountQuote(q, selectedExerciseId, actorId)
          || Date.parse(q.startsAt) !== Date.parse(String(checkout.exercise.timeFrom || checkout.exercise.startsAt || ""))
          || !checkout.oneTimes.some(product => matchTournamentSubscriptionDiscount([q], product)))) {
          setDiscountError("Не удалось подтвердить стоимость по подписке. Обновите варианты записи.");
        } else {
          setDiscountQuotes(quotes);
          // A filtered event catalog alone cannot establish that the player has no plan.
          const compareEmpty = MATRIX_TOURNAMENT && "emptyTournamentPreview" in result && result.emptyTournamentPreview && !quotes.length
            && !checkout.clientSubscriptions.length && !checkout.purchasedProducts.length;
          const compareRa = !residentDay && !quotes.some(q => q.fprV5QuoteDigest)
            && canCompareRa(checkout, quotes);
          if ((compareEmpty || compareRa) && result.status === 200 && session && session === readAuthToken()
            && checkout.privateCatalogVerified) {
            void apiFetchSubscriptions({ size: 1000, fresh: true }).then(list => {
              const page = list.data;
              if (controller.signal.aborted || session !== readAuthToken() || list.status !== 200 || list.error
                || !page || page.last !== true || page.first === false || (page.number ?? 0) !== 0
                || !Array.isArray(page.content) || (page.totalElements ?? page.content.length) !== page.content.length) return;
              if (compareRa) {
                const unresolved = remainingPlanIds(unresolvedPlanIds(page), available);
                if (unresolved?.length === 0) setRaOfferCheckout(checkout);
                else if (unresolved?.length) {
                  const current = () => !controller.signal.aborted && session === readAuthToken();
                  return resolveNonRaNames(unresolved, current).then(resolved => {
                    if (resolved && current()) setRaOfferCheckout(checkout);
                  });
                }
              }
              if (compareEmpty && page.content.every(item => item?.subscriptionId?.trim()
                && ["EXPIRED", "FINISHED", "INACTIVE", "RETURNED", "CANCELLED", "CANCELED"].includes(item.status))) {
                setOfferCheckout(checkout);
              }
            }).catch(() => { /* Keep optional comparisons hidden if ownership is uncertain. */ });
          }
        }
      }
      setDiscountResolvedFor(resolvedFor);
      setDiscountLoading(false);
    }).catch(() => {
      if (controller.signal.aborted) return;
      setDiscountError("Не удалось проверить скидку по подписке. Обновите варианты записи.");
      setDiscountResolvedFor(resolvedFor);
      setDiscountLoading(false);
    });
    return () => controller.abort();
  }, [started, startKey, checkout, oneTimeOnly, residentDay, discountContextKey, selectedExerciseId, isAuthenticated, isRestoringSession, subscriptionUsageShadowEnabled]);
  const previewSubscriptionDiscount = useCallback(async (eventId: string) => {
    await subscriptionUsageShadowPreview({
      action: "BOOK_TOURNAMENT",
      target: { targetKind: "EVENT_AGGREGATE", eventId },
    });
  }, [subscriptionUsageShadowPreview]);
  const typeFilterOptions = useMemo(
    () => getUniqueFilterValues(items.map(getTournamentTypeFilterValue)),
    [items],
  );
  const stationFilterOptions = useMemo(
    () => getUniqueFilterValues(items.map(getTournamentStationFilterValue)),
    [items],
  );
  const filteredItems = useMemo(
    () => items.filter((item) => (
      (typeFilter === ALL_FILTER_VALUE || getTournamentTypeFilterValue(item) === typeFilter)
      && (stationFilter === ALL_FILTER_VALUE || getTournamentStationFilterValue(item) === stationFilter)
    )),
    [items, stationFilter, typeFilter],
  );

  useEffect(() => {
    publicRosterByExerciseIdRef.current = publicRosterByExerciseId;
  }, [publicRosterByExerciseId]);

  useEffect(() => () => {
    publicRosterDetailAbortRef.current?.abort();
  }, []);

  useEffect(() => {
    if (selectedId) return;
    publicRosterDetailAbortRef.current?.abort();
    publicRosterDetailAbortRef.current = null;
  }, [selectedId]);

  useEffect(() => {
    deepLinkLookupKeyRef.current = "";
    deepLinkAutoOpenKeyRef.current = "";
    setDeepLinkMessage(null);
    if (targetTournamentId) {
      setSelectedId(targetTournamentId);
      return;
    }
    if (targetTournamentSlug) {
      setSelectedId(null);
    }
  }, [targetTournamentId, targetTournamentSlug]);

  useEffect(() => {
    if (!initialDateKey) return;
    const nextIndex = dates.findIndex((date) => formatDate(date) === initialDateKey);
    if (nextIndex >= 0) {
      setDateIndex(nextIndex);
    }
  }, [dates, initialDateKey]);

  useEffect(() => {
    if (initialDateKey || !targetDeepLinkKey || !detail) return;
    const nextDateKey = getDateFromInput(detail.date) || getDateFromInput(detail.startsAt);
    if (!nextDateKey) return;
    const nextIndex = dates.findIndex((date) => formatDate(date) === nextDateKey);
    if (nextIndex >= 0) {
      setDateIndex(nextIndex);
    }
  }, [dates, detail, initialDateKey, targetDeepLinkKey]);

  const loadPublicRoster = useCallback(async (
    exerciseId: string,
    options: { force?: boolean; signal?: AbortSignal } = {},
  ) => {
    const normalizedExerciseId = String(exerciseId || "").trim();
    if (!normalizedExerciseId) return null;

    const cachedRoster = publicRosterByExerciseIdRef.current[normalizedExerciseId] ?? null;
    if (cachedRoster && !options.force) return cachedRoster;

    return apiFetchTournamentParticipants(normalizedExerciseId, {
      auth: false,
      retries: 0,
      signal: options.signal,
      // After a mutation, wait for the actual old transport before a fresh GET.
      fresh: options.force,
    })
      .then((result) => {
        if (!result.data) return cachedRoster;
        const roster = normalizeTournamentSignupPublicRoster(result.data);
        setPublicRosterByExerciseId((current) => ({
          ...current,
          [normalizedExerciseId]: roster,
        }));
        return roster;
      });

  }, []);

  const loadList = useCallback(async (options: {
    requestRefresh?: boolean;
    background?: boolean;
  } = {}): Promise<void> => {
    const requestId = listRequestIdRef.current + 1;
    listRequestIdRef.current = requestId;
    if (!options.background) {
      listForegroundRequestIdRef.current = requestId;
      setLoadingList(true);
      setError(null);
    }
    const result = await apiFetchTournamentSignupList({
      date: selectedDateStr,
      refresh: options.requestRefresh ? "if-stale" : null,
    });
    if (!listMountedRef.current) return;
    if (requestId !== listRequestIdRef.current) {
      if (!options.background && listForegroundRequestIdRef.current === requestId) {
        setLoadingList(false);
      }
      return;
    }

    if (result.error) {
      if (!options.background) {
        setError(result.error.message || "Не удалось загрузить турниры");
        setItems([]);
      }
    } else {
      const sortedItems = sortTournaments(result.data ?? []);
      const storedPricingState = buildStoredTournamentPricingState(sortedItems);
      setItems(sortedItems);
      setPricingPreviewByExerciseId((current) => ({
        ...current,
        ...storedPricingState.pricingPreviewByExerciseId,
      }));
      setFriendlySubscriptionTagByExerciseId((current) => ({
        ...current,
        ...storedPricingState.friendlySubscriptionTagByExerciseId,
      }));
      setSummerSubscriptionOfferByExerciseId((current) => ({
        ...current,
        ...storedPricingState.summerSubscriptionOfferByExerciseId,
      }));
    }
    if (!options.background && listForegroundRequestIdRef.current === requestId) {
      setLoadingList(false);
    }
  }, [selectedDateStr]);

  const refreshTournamentList = useCallback(async () => {
    await loadList({
      requestRefresh: !subscriptionUsageShadowEnabled && !IS_READ_ONLY_PILOT,
    });
  }, [loadList, subscriptionUsageShadowEnabled]);

  const loadDetail = useCallback(async (tournamentId: string, { checkOnly = false } = {}) => {
    const detailRequestId = ++detailRequestIdRef.current;
    const checkoutRequestId = checkoutRequestIdRef.current;
    const requestToken = readAuthToken();
    const sessionIdentity = tournamentPaymentSessionIdentity(requestToken);
    const isCurrentDetail = () => detailRequestId === detailRequestIdRef.current
      && (!checkOnly || checkoutRequestId === checkoutRequestIdRef.current)
      && sessionIdentity === tournamentPaymentSessionIdentity(readAuthToken());

    setLoadingDetail(true);
    setDetailFailed(false);
    setConfirmedStage(false);
    setError(null);
    setRegistrationResolvedFor(null);
    const detailResult = await apiFetchTournamentSignupDetail(tournamentId);
    if (!isCurrentDetail()) return;
    const listedTournament = itemsRef.current.find((item) => item.id === tournamentId);
    const exerciseId = detailResult.data?.exerciseId || listedTournament?.exerciseId || tournamentId;
    const startsAt = Date.parse(detailResult.data?.startsAt || listedTournament?.startsAt || "");
    const endsAt = Date.parse(detailResult.data?.endsAt || listedTournament?.endsAt || "");
    const checkTwoHourTournamentPayment = endsAt - startsAt === 120 * 60_000;
    publicRosterDetailAbortRef.current?.abort();
    const rosterAbortController = new AbortController();
    publicRosterDetailAbortRef.current = rosterAbortController;
    const rosterOptions = { signal: rosterAbortController.signal };
    let rosterRequest = checkOnly ? null : loadPublicRoster(exerciseId, rosterOptions);
    try {
      const [registrationResult, vivaRegistrationResult] = isAuthenticated && !subscriptionUsageShadowEnabled
        ? await Promise.all([
            apiFetchTournamentMyRegistration(tournamentId),
            apiFetchTournamentVivaMyRegistration(exerciseId, { checkTwoHourTournamentPayment }),
          ])
        : [null, null];
      if (!isCurrentDetail()) return;

      let ownerRegistration = registrationResult?.data;
      const vivaRegistration = vivaRegistrationResult?.data;
      const pendingCopay = ownerRegistration?.status === "PAYMENT_PENDING";
      const ownsCopay = pendingCopay || Boolean(ownerRegistration?.status === "REGISTERED" && ownerRegistration.bookingId);
      let ownerRosterChanged = false;
      let stageReadBlocked = false;
      if (pendingCopay || (checkOnly && ownsCopay)
        || (!ownsCopay && !checkOnly && vivaRegistration?.status === "REGISTERED")) {
        const reconciliation = await apiReconcileTournamentOwner(exerciseId);
        if (!isCurrentDetail()) return;
        stageReadBlocked = Boolean(reconciliation.error || reconciliation.data?.state === "CANCELLED"
          || reconciliation.data?.state === "PENDING" || reconciliation.data?.state === "UNKNOWN");
        ownerRosterChanged = reconciliation.data?.state === "COMPLETED" || reconciliation.data?.state === "CANCELLED";
        if (pendingCopay && ownerRosterChanged) {
          ownerRegistration = (await apiFetchTournamentMyRegistration(tournamentId)).data ?? ownerRegistration;
          if (!isCurrentDetail()) return;
        }
      }
      if (ownerRosterChanged && ownerRegistration?.status === "PAYMENT_PENDING") {
        // A terminal reconciliation retires the old link even while status readback is catching up.
        ownerRegistration = { ...ownerRegistration, paymentUrl: null, paymentExpiresAt: null, paymentStatusVerified: true };
      } else if (checkTwoHourTournamentPayment && ownerRegistration?.status === "PAYMENT_PENDING" && ownerRegistration.bookingId) {
        const paymentStatus = vivaRegistration?.paymentStatusVerified && vivaRegistration.bookingId === ownerRegistration.bookingId
          ? vivaRegistration
          : await apiReadTournamentPaymentStatus(exerciseId, ownerRegistration);
        if (!isCurrentDetail()) return;
        if (paymentStatus.paymentStatusVerified) {
          const payable = paymentStatus.status === "PAYMENT_PENDING";
          ownerRegistration = {
            ...ownerRegistration,
            paymentUrl: payable ? paymentStatus.paymentUrl : null,
            paymentExpiresAt: payable ? paymentStatus.paymentExpiresAt : null,
            paymentStatusVerified: true,
          };
        }
      }

      const residentDayRegistration = await apiReconcileResidentDayPayment(exerciseId, ownerRegistration, vivaRegistration);
      if (!isCurrentDetail()) return;
      if (!rosterOptions.signal.aborted && (checkOnly || ownerRosterChanged || residentDayRegistration?.paymentStatusVerified)) {
        rosterRequest = loadPublicRoster(exerciseId, { ...rosterOptions, force: true });
      }
      const resolvedRegistration = await mergeTournamentPendingPayment(
        requestToken, exerciseId,
        preserveTournamentLevelDenial(
          ownerRegistration,
          residentDayRegistration ?? (ownsCopay ? ownerRegistration : vivaRegistration ?? ownerRegistration)
            ?? detailResult.data?.registration ?? null,
        ),
      );
      if (!isCurrentDetail()) return;
      if (detailResult.error || !detailResult.data) {
        setDetailFailed(true);
        setError(detailResult.error?.message || "Не удалось открыть турнир");
        setDetail(null);
      } else {
        setDetail(detailResult.data ?? null);
      }
      setRegistrationSessionIdentity(sessionIdentity);
      if (resolvedRegistration?.paymentStatusVerified) clearStoredPendingPayment(exerciseId);
      if (MATRIX_TOURNAMENT) {
        setRegistrationFailed(isAuthenticated && !subscriptionUsageShadowEnabled && resolvedRegistration?.status === "NONE"
          && (registrationReadFailed(vivaRegistrationResult) || registrationReadFailed(registrationResult)
            || vivaRegistrationResult?.data?.status !== "NONE" || registrationResult?.data?.status !== "NONE"));
      }
      setRegistration(resolvedRegistration);
      // Only a private read for the same actor and event can retire an
      // uncertain attempt. A summary, failed read or empty roster cannot.
      const verifiedBooking = resolvedRegistration?.bookingId && [registrationResult, vivaRegistrationResult].some(read =>
        read?.status === 200 && !read.error && read.data && read.data.bookingId === resolvedRegistration.bookingId
        && (read.data.status === "REGISTERED" || read.data.status === "PAYMENT_PENDING"));
      setConfirmedStage(Boolean(sessionIdentity) && !stageReadBlocked
        && confirmedLeagueEntry(resolvedRegistration, registrationResult, vivaRegistrationResult));
      if (checkoutRequestIdRef.current === checkoutRequestId && sessionIdentity && verifiedBooking
        && (resolvedRegistration?.status === "REGISTERED" || resolvedRegistration?.status === "PAYMENT_PENDING")) {
        if (MATRIX_TOURNAMENT && vivaRegistrationResult?.status === 200 && !vivaRegistrationResult.error
          && vivaRegistrationResult.actorClientId && !registrationResult?.error) {
          markBooking(vivaRegistrationResult.actorClientId, exerciseId, false);
        }
        setSubscriptionConfirmationNotice(null);
      }
      setRegistrationResolvedFor(`${tournamentId}:${exerciseId}`);
      setLoadingDetail(false);
    } finally {
      const finishRosterRead = () => {
        if (publicRosterDetailAbortRef.current === rosterAbortController) {
          publicRosterDetailAbortRef.current = null;
        }
      };
      if (rosterRequest) void rosterRequest.finally(finishRosterRead);
      else finishRosterRead();
    }
  }, [isAuthenticated, loadPublicRoster, subscriptionUsageShadowEnabled]);

  const ensurePricingPreviewLoaded = useCallback(async (tournament: TournamentSignupSummary | null | undefined) => {
    if (subscriptionUsageShadowEnabled) return;
    if (!tournament) return;

    const exerciseId = String(tournament.exerciseId || "").trim();
    if (!exerciseId) return;

    const requestedPricingPreviewIds = requestedPricingPreviewIdsRef.current;
    if (requestedPricingPreviewIds.has(exerciseId)) return;
    requestedPricingPreviewIds.add(exerciseId);

    setPricingPreviewLoadingByExerciseId((current) => (
      current[exerciseId]
        ? current
        : { ...current, [exerciseId]: true }
    ));

    const tournamentPayload = tournament.raw ?? tournament;
    const result = await apiFetchTournamentVivaPublicCheckout(exerciseId, {
      tournament: tournamentPayload,
      skinPriceLabel: findTournamentSkinPriceLabel(tournamentPayload),
    });

    if (result.error) {
      requestedPricingPreviewIds.delete(exerciseId);
      setPricingPreviewLoadingByExerciseId((current) => ({ ...current, [exerciseId]: false }));
      return;
    }

    const products = result.data ? getTournamentCheckoutProducts(result.data) : [];
    setPricingPreviewByExerciseId((current) => ({
      ...current,
      [exerciseId]: result.data ? buildTournamentPricingPreviewFromCheckout(result.data) : null,
    }));
    setFriendlySubscriptionTagByExerciseId((current) => ({
      ...current,
      [exerciseId]: hasPromoOnlyTournamentProducts(products),
    }));
    setSummerSubscriptionOfferByExerciseId((current) => ({
      ...current,
      [exerciseId]: buildTournamentPromoOnlyOfferFromProducts(products),
    }));
    setPricingPreviewLoadingByExerciseId((current) => ({ ...current, [exerciseId]: false }));
  }, [subscriptionUsageShadowEnabled]);

  useEffect(() => {
    listMountedRef.current = true;
    if (shouldLoadTournamentList) void refreshTournamentList();
    return () => {
      listMountedRef.current = false;
      listRequestIdRef.current += 1;
    };
  }, [refreshTournamentList, shouldLoadTournamentList]);

  useEffect(() => {
    // Pilot ID links already open their detail directly. Back should stay on the list.
    if (!targetDeepLinkKey || selectedId || (IS_READ_ONLY_PILOT && targetTournamentId)) return;

    const targetTournament = findTournamentByDeepLink(items, {
      tournamentId: targetTournamentId,
      tournamentSlug: targetTournamentSlug,
    });
    if (!targetTournament) return;

    const autoOpenKey = `${targetDeepLinkKey}:${targetTournament.id}`;
    if (deepLinkAutoOpenKeyRef.current === autoOpenKey) return;
    deepLinkAutoOpenKeyRef.current = autoOpenKey;

    const targetDateKey = getDateFromInput(targetTournament.date) || getDateFromInput(targetTournament.startsAt);
    if (targetDateKey) {
      const nextIndex = dates.findIndex((date) => formatDate(date) === targetDateKey);
      if (nextIndex >= 0) {
        setDateIndex(nextIndex);
      }
    }

    setDeepLinkMessage(null);
    setSelectedId(targetTournament.id);
  }, [
    dates,
    items,
    selectedId,
    targetDeepLinkKey,
    targetTournamentId,
    targetTournamentSlug,
  ]);

  useEffect(() => {
    if (targetTournamentId || !targetTournamentSlug || selectedId || loadingList || deepLinkLookupPending) return;
    if (findTournamentByDeepLink(items, { tournamentSlug: targetTournamentSlug })) return;
    if (deepLinkLookupKeyRef.current === targetDeepLinkKey) return;

    deepLinkLookupKeyRef.current = targetDeepLinkKey;
    let alive = true;
    setDeepLinkLookupPending(true);
    setDeepLinkMessage("Ищем турнир по ссылке...");

    void (async () => {
      try {
        const today = new Date();
        today.setHours(0, 0, 0, 0);

        const dateFrom = new Date(today);
        dateFrom.setDate(today.getDate() - DEEP_LINK_LOOKUP_DAYS_BEFORE_TODAY);

        const dateTo = new Date(today);
        dateTo.setDate(today.getDate() + DEEP_LINK_LOOKUP_DAYS_AFTER_TODAY);

        const result = await apiFetchTournamentSignupList({
          from: formatDate(dateFrom),
          to: formatDate(dateTo),
        });
        if (!alive) return;

        const resolvedTournament = findTournamentByDeepLink(
          sortTournaments(result.data ?? []),
          { tournamentSlug: targetTournamentSlug },
        );

        if (!resolvedTournament) {
          setDeepLinkMessage("Турнир по ссылке не найден");
          return;
        }

        const targetDateKey = getDateFromInput(resolvedTournament.date) || getDateFromInput(resolvedTournament.startsAt);
        if (targetDateKey) {
          const nextIndex = dates.findIndex((date) => formatDate(date) === targetDateKey);
          if (nextIndex >= 0) {
            setDateIndex(nextIndex);
          }
        }

        setDeepLinkMessage(null);
        setSelectedId((current) => current || resolvedTournament.id);
      } catch {
        if (!alive) return;
        setDeepLinkMessage("Не удалось открыть турнир по ссылке");
      } finally {
        if (alive) setDeepLinkLookupPending(false);
      }
    })();

    return () => {
      alive = false;
    };
  }, [
    dates,
    deepLinkLookupPending,
    items,
    loadingList,
    selectedId,
    targetDeepLinkKey,
    targetTournamentId,
    targetTournamentSlug,
  ]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      setRegistration(null);
      setCheckout(null);
      setAuthRequired(false);
      setPendingPaymentProduct(null);
      setConfirmingSubscriptionProductKey(null);
      setSubscriptionConfirmationNotice(null);
      setRegistrationResolvedFor(null);
      setActiveDetailTab("roster");
      setPurchasableListOpen(false);
      setStationModalOpen(false);
      return;
    }
    setCheckout(null);
    setCheckoutPreparedFor(null);
    setPendingPaymentProduct(null);
    setConfirmingSubscriptionProductKey(null);
    setSubscriptionConfirmationNotice(null);
    setRegistrationResolvedFor(null);
    setPurchasableListOpen(false);
    setStationModalOpen(false);
  }, [selectedId]);

  useEffect(() => {
    setRegistration(null);
    if (!selectedId) return;
    void loadDetail(selectedId);
    return () => { detailRequestIdRef.current += 1; };
  }, [loadDetail, selectedId, phone]);

  useEffect(() => {
    setInviteFeedback(null);
    setInviteSharing(false);
  }, [selectedId]);

  const refreshResidentDayQuote = useCallback(async (current: TournamentVivaCheckout, product: TournamentVivaProduct) => {
    if (!selectedExerciseId || current !== checkout) return;
    const requestId = checkoutRequestIdRef.current;
    const session = readAuthToken();
    const quote = await apiFetchResidentDayQuote(selectedExerciseId, product.id);
    if (requestId !== checkoutRequestIdRef.current || session !== readAuthToken()) return;
    const update = (products: TournamentVivaProduct[]) => products.map(item => item === product
      ? { ...item, residentDayQuote: quote } : item);
    setCheckout(previous => previous === current ? {
      ...current,
      clientSubscriptions: update(current.clientSubscriptions),
      purchasedProducts: update(current.purchasedProducts),
    } : previous);
  }, [checkout, selectedExerciseId]);

  const completeVivaRegistration = useCallback(async (nextCheckout: TournamentVivaCheckout, product: TournamentVivaProduct) => {
    if (!selectedId || !selectedExerciseId || actionLoading || started || hasTournamentStarted(startsAt)) return;
    if (subscriptionUsageShadowEnabled) {
      await previewSubscriptionDiscount(selectedExerciseId);
      return;
    }
    if (!isAuthenticated || !nextCheckout.profile) {
      setPendingPaymentProduct(product);
      setAuthRequired(true);
      setError(null);
      return;
    }
    if (isRestoringSession || nextCheckout !== checkout
      || (MATRIX_TOURNAMENT && !residentDay && !oneTimeOnly && discountPending)
      || ((product.source === "one-time" || product.tournamentDiscountQuote) && (discountPending || discountError))
      || (product.tournamentDiscountQuote && !currentDiscountQuotes.includes(product.tournamentDiscountQuote))) {
      setError("Условия записи изменились. Обновите варианты записи.");
      return;
    }
    const requestId = checkoutRequestIdRef.current;
    if (product.residentDayQuote?.state === "PENDING_CONFIRMATION") {
      setActionLoading(true);
      setError(null);
      try {
        await refreshResidentDayQuote(nextCheckout, product);
      } finally {
        if (checkoutRequestIdRef.current === requestId) setActionLoading(false);
      }
      return;
    }

    const paymentToken = readAuthToken();
    if (!await checkLevel(detail ?? selectedTournament, nextCheckout.profile.id)) return;
    if (checkoutRequestIdRef.current !== requestId || paymentToken !== readAuthToken() || hasTournamentStarted(startsAt)) return;

    const profile = nextCheckout.profile;
    if (MATRIX_TOURNAMENT && (registrationSessionIdentity !== tournamentPaymentSessionIdentity(paymentToken)
      || unresolvedBooking(profile.id, selectedExerciseId))) {
      setCheckout(null);
      setSubscriptionConfirmationNotice(CHECK_BOOKING);
      return;
    }
    const subscriptionProductKey = product.source === "client-subscription"
      ? `${product.source}:${product.id}`
      : null;
    setActionLoading(true);
    setError(null);
    setSubscriptionConfirmationNotice(null);
    setConfirmingSubscriptionProductKey(subscriptionProductKey);
    try {
      if (MATRIX_TOURNAMENT) markBooking(profile.id, selectedExerciseId, true);
      const result = await apiCreateTournamentVivaTransaction({
        preservePendingTournamentPayment: true,
        exerciseId: selectedExerciseId,
        checkoutContext: "tournament",
        studioId: nextCheckout.studioId,
        clientId: profile.id,
        profile,
        clientPhone: normalizePhone(profile.phone) || profile.phone,
        product,
        customPricing: nextCheckout.customPricing,
        tournament: detail?.raw ?? selectedTournament?.raw ?? selectedTournament,
        exercise: nextCheckout.exercise,
      });
      const unknown = MATRIX_TOURNAMENT && uncertainBooking(result);
      if (MATRIX_TOURNAMENT) markBooking(profile.id, selectedExerciseId, unknown);
      if (checkoutRequestIdRef.current !== requestId || tournamentPaymentSessionIdentity(paymentToken) !== tournamentPaymentSessionIdentity(readAuthToken())) return;
      if (unknown && !(result.status === 202 && subscriptionProductKey)) {
        setCheckout(null);
        setSubscriptionConfirmationNotice(CHECK_BOOKING);
        return;
      }
      if (result.error || !result.data) {
        const levelDenial = subscriptionProductKey && getTournamentBookingLevelDenial(result.error);
        if (levelDenial) {
          setCheckout(null);
          setDiscountQuotes([]);
          setRegistrationSessionIdentity(tournamentPaymentSessionIdentity(paymentToken));
          setRegistration(current => preserveTournamentLevelDenial(levelDenial, current));
          return;
        }
        if (product.residentDayQuote && result.status === 409 && isResidentDayQuoteChanged(result.error?.raw)) {
          setError("Стоимость записи изменилась. Проверьте новую цену и выберите способ записи снова.");
          await refreshResidentDayQuote(nextCheckout, product);
          return;
        }
        if (result.status === 409 && isSubscriptionBookingReleased(result.error?.raw)) {
          setError(result.error?.message || "Предыдущая запись отменена. Выберите вариант записи снова.");
          setCheckout(null);
          setDiscountQuotes([]);
          return;
        }
        if (isTournamentCapacityError(result.error)) {
          setError("Нет свободных мест");
          setCheckout(null);
          await loadPublicRoster(selectedExerciseId, { force: true }).catch(() => null);
          return;
        }
        if (result.status === 202 && product.residentDayQuote) {
          setSubscriptionConfirmationNotice("Запись по резидентству пока не подтверждена. Обновите карточку турнира, чтобы проверить статус.");
          setCheckout(null);
          await loadDetail(selectedId);
          return;
        }
        if (result.status === 202 && subscriptionProductKey) {
          setError(null);
          setSubscriptionConfirmationNotice(product.tournamentDiscountQuote?.fprV5QuoteDigest
            ? "Проверяем запись по Резидентству. Повторно бронировать место не нужно."
            : "Подтверждение записи или доплаты от Viva пока не получено.");
          setCheckout(null);
          await loadDetail(selectedId, { checkOnly: true });
          return;
        }
        setError(result.error?.message || "Не удалось создать запись через Viva");
        return;
      }
      const paymentUrl = result.data.paymentUrl;
      if (paymentUrl || result.data.paymentPending) {
        const nextRegistration: TournamentRegistrationState = {
          status: "PAYMENT_PENDING",
          bookingId: result.data.bookingId,
          placeNumber: null,
          waitlistNumber: null,
          canRegister: false,
          canCancel: true,
          message: paymentUrl ? null : "Ссылку на оплату пока не удалось подтвердить. Обновите карточку турнира.",
          paymentUrl,
          paymentExpiresAt: paymentUrl
            ? result.data.paymentExpiresAt ?? new Date(Date.now() + PAYMENT_HOLD_MS).toISOString() : null,
          ...(product.residentDayQuote ? { residentDayCheckout: true as const } : {}),
        };
        setRegistrationSessionIdentity(tournamentPaymentSessionIdentity(paymentToken));
        setRegistration(product.residentDayQuote
          ? { ...nextRegistration, paymentUrl: null, paymentExpiresAt: null }
          : nextRegistration);
        setCheckout(null);
        if (!paymentUrl) return;
        if (product.tournamentDiscountQuote) {
          // The owned status can recover this bill after return. Do not delay
          // navigation on browser storage for a discounted tournament.
          void storeTournamentPendingPayment(paymentToken, selectedExerciseId, nextRegistration);
        } else {
          await storeTournamentPendingPayment(paymentToken, selectedExerciseId, nextRegistration);
        }
        if (checkoutRequestIdRef.current !== requestId
          || tournamentPaymentSessionIdentity(paymentToken) !== tournamentPaymentSessionIdentity(readAuthToken())) return;
        if (!canPayTournamentPending(nextRegistration) || !navigateToExternalUrl(paymentUrl)) {
          setError("Не удалось открыть страницу оплаты");
        }
        return;
      }
      setCheckout(null);
      clearStoredPendingPayment(selectedExerciseId);
      await loadPublicRoster(selectedExerciseId, { force: true });
      await loadDetail(selectedId);
      await loadList();
    } finally {
      if (checkoutRequestIdRef.current === requestId) {
        setConfirmingSubscriptionProductKey(null);
        setActionLoading(false);
      }
    }
  }, [
    registrationSessionIdentity,
    checkLevel,
    actionLoading,
    started,
    startsAt,
    checkout,
    currentDiscountQuotes,
    detail,
    discountError,
    discountPending,
    oneTimeOnly,
    residentDay,
    isAuthenticated,
    isRestoringSession,
    loadDetail,
    loadList,
    loadPublicRoster,
    previewSubscriptionDiscount,
    refreshResidentDayQuote,
    selectedExerciseId,
    selectedId,
    selectedTournament,
    subscriptionUsageShadowEnabled,
  ]);

  const registerFree = async () => {
    if (!selectedId || !selectedExerciseId || !checkout?.profile || actionLoading || isRestoringSession || started || hasTournamentStarted(startsAt)) return;
    const requestId = checkoutRequestIdRef.current;
    const token = readAuthToken();
    if (!await checkLevel(detail ?? selectedTournament, checkout.profile.id) || hasTournamentStarted(startsAt)
      || checkoutRequestIdRef.current !== requestId || token !== readAuthToken()) return;
    setActionLoading(true);
    setError(null);
    try {
      const result = await apiRegisterForTournament(selectedId);
      if (checkoutRequestIdRef.current !== requestId || token !== readAuthToken()) return;
      if (result.error || !result.data || !["REGISTERED", "WAITLIST"].includes(result.data.status)) {
        setError(result.error?.message ?? result.data?.message ?? "Не удалось подтвердить бесплатную запись.");
        return;
      }
      setCheckout(null);
      await loadPublicRoster(selectedExerciseId, { force: true });
      await loadDetail(selectedId);
      await loadList();
    } finally {
      if (checkoutRequestIdRef.current === requestId) setActionLoading(false);
    }
  };

  const loadCheckout = useCallback(async (mode: "auth" | "public") => {
    if (!selectedId || !selectedExerciseId || actionLoading || started || hasTournamentStarted(startsAt)) return;
    if (subscriptionUsageShadowEnabled) {
      setCheckout(null);
      return;
    }
    setActionLoading(true);
    setError(null);
    setCheckout(null);
    const requestId = ++checkoutRequestIdRef.current;
    discountPrefetchRef.current?.abort();
    const prefetch = mode === "auth" && getLkPilotAssetBase() ? new AbortController() : null;
    discountPrefetchRef.current = prefetch;
    const fetchCheckout = mode === "auth"
      ? apiFetchTournamentVivaCheckout
      : apiFetchTournamentVivaPublicCheckout;
    const result = await fetchCheckout(selectedExerciseId, {
      tournament: checkoutTournament,
      skinPriceLabel: findTournamentSkinPriceLabel(checkoutTournament),
      ...(prefetch ? { pilotDiscountPreview: { kind: "TOURNAMENT", signal: prefetch.signal } } : {}),
    });
    if (checkoutRequestIdRef.current !== requestId) return;
    setActionLoading(false);

    if (MATRIX_TOURNAMENT && mode === "auth" && result.data) {
      if (result.data.profile?.id && unresolvedBooking(result.data.profile.id, selectedExerciseId)) {
        setSubscriptionConfirmationNotice(CHECK_BOOKING);
        return;
      }
      if (rejectEventCheckout(result.data)) {
        setError("Не удалось проверить тарифы. Обновите варианты записи.");
        return;
      }
    }
    if (result.error || !result.data) {
      setError(result.error?.message || "Не удалось подготовить запись через Viva");
      return;
    }

    const availableProducts = [
      ...result.data.oneTimes,
      ...result.data.subscriptions,
      ...result.data.clientSubscriptions,
    ];
    if (availableProducts.length === 0) {
      if (mode === "public" || (result.data.profile?.id && !result.data.customPricing && result.data.purchasedProducts.length === 0
        && !result.data.tariffErrors?.length)) {
        setCheckout(result.data);
        setCheckoutResolvedFor(checkoutContextKey);
        return;
      }
      setError(
        isResidentDayTournament(result.data.exercise, checkoutTournament)
          ? "Для этого турнира пока нет доступных способов записи"
          : result.data.customPricing
          ? "Для кастомной цены в Viva не найден продукт «Энергия турниры»"
          : result.data.purchasedProducts.length > 0
          ? "У клиента есть подходящий продукт, но для списания нужен отдельный Viva-пейлоад. Покупаемые услуги для этого турнира не найдены."
          : "Для этого турнира в Viva нет доступных услуг или абонементов для покупки",
      );
      return;
    }
    setCheckout(result.data);
    setCheckoutResolvedFor(checkoutContextKey);
  }, [
    actionLoading,
    started,
    startsAt,
    checkoutContextKey,
    checkoutTournament,
    selectedExerciseId,
    selectedId,
    subscriptionUsageShadowEnabled,
  ]);

  const handleCancel = async () => {
    if (!selectedId || !selectedExerciseId || actionLoading) return;
    if (subscriptionUsageShadowEnabled) {
      subscriptionUsageShadowReject("DEV-shadow не изменяет существующие записи");
      return;
    }
    if (!isAuthenticated) {
      setAuthRequired(true);
      setError(null);
      return;
    }

    setActionLoading(true);
    setError(null);
    const result = await apiResolveTournamentVivaRegistrationBookingId(selectedExerciseId, registration?.bookingId, {
      placeNumber: registration?.placeNumber ?? null,
    });
    if (result.error) {
      setError(result.error.message || "Не удалось отменить запись");
    } else {
      setCancelDialogBookingId(result.data);
    }
    setActionLoading(false);
  };

  const handlePayPendingRegistration = () => {
    if (subscriptionUsageShadowEnabled) {
      subscriptionUsageShadowReject("DEV-shadow не открывает оплату");
      return;
    }
    const paymentUrl = registration?.paymentUrl?.trim();
    if (!isAuthenticated || !registrationSessionIdentity || registrationSessionIdentity !== tournamentPaymentSessionIdentity(readAuthToken()) || !canPayTournamentPending(registration) || !paymentUrl) {
      setError("Ссылка на оплату пока не найдена. Обновите статус записи.");
      return;
    }
    if (!navigateToExternalUrl(paymentUrl)) {
      setError("Не удалось открыть страницу оплаты");
    }
  };

  const handleContinueFprPayment = async () => {
    if (!selectedId || !selectedExerciseId || !pendingBookingId || !registration || !continuationQuote || actionLoading
      || !isAuthenticated || isRestoringSession || subscriptionUsageShadowEnabled) return;
    const token = readAuthToken();
    const identity = tournamentPaymentSessionIdentity(token);
    if (!identity || identity !== registrationSessionIdentity) return;
    const requestId = checkoutRequestIdRef.current;
    const isCurrent = () => checkoutRequestIdRef.current === requestId
      && identity === tournamentPaymentSessionIdentity(readAuthToken());
    setActionLoading(true);
    setError(null);
    try {
      const { data, error: paymentError } = await apiContinueTournamentFprPayment(
        selectedExerciseId, pendingBookingId, continuationQuote
      );
      if (!isCurrent()) return;
      if (data?.bookingId !== pendingBookingId) {
        await loadDetail(selectedId);
        if (isCurrent()) setError(paymentError?.message || "Не удалось подтвердить оплату исходной записи. Обновите статус.");
      } else if (data.paid) {
        await loadDetail(selectedId);
      } else if (data.paymentUrl) {
        const nextRegistration = { ...registration, paymentUrl: data.paymentUrl, paymentExpiresAt: data.paymentExpiresAt };
        setRegistration(nextRegistration);
        void storeTournamentPendingPayment(token, selectedExerciseId, nextRegistration);
        if (!navigateToExternalUrl(data.paymentUrl)) setError("Не удалось открыть страницу оплаты");
      }
    } catch {
      if (isCurrent()) setError("Не удалось открыть оплату исходной записи. Обновите статус.");
    } finally {
      if (isCurrent()) setActionLoading(false);
    }
  };

  const handleInviteFriend = useCallback(async () => {
    if (!selectedTournament) return;

    const shareUrl = buildTournamentShareUrl(selectedTournament, selectedDateStr);
    if (!shareUrl) {
      setError("Ссылка на этот турнир пока недоступна.");
      return;
    }

    const tournamentTitle = selectedTournament.title || "Турнир PadelHub";
    const inviteText = `Присоединяйся к турниру «${tournamentTitle}»`;
    const shareMessage = `${inviteText}\n${shareUrl}`;

    setError(null);
    setInviteSharing(true);
    setInviteFeedback(null);

    try {
      if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
        try {
          await navigator.share({
            text: shareMessage,
          });
          setInviteFeedback("shared");
          window.setTimeout(() => setInviteFeedback((current) => (current === "shared" ? null : current)), 1600);
          return;
        } catch (error) {
          if (error instanceof DOMException && error.name === "AbortError") return;
        }
      }

      await writeTextToClipboard(shareMessage);
      setInviteFeedback("copied");
      window.setTimeout(() => setInviteFeedback((current) => (current === "copied" ? null : current)), 1600);
    } catch {
      setError("Не удалось поделиться ссылкой на турнир.");
    } finally {
      setInviteSharing(false);
    }
  }, [selectedDateStr, selectedTournament]);

  useEffect(() => {
    const expiresAt = Date.parse(registration?.paymentExpiresAt || "");
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return;
    const timer = window.setTimeout(() => {
      setRegistration(current => current && current === registration ? { ...current } : current);
    }, Math.min(expiresAt - Date.now(), 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [registration]);

  useEffect(() => {
    if (!selectedId || registration?.status !== "PAYMENT_PENDING") return;
    const refreshRestoredCard = (event: PageTransitionEvent) => {
      if (event.persisted) void loadDetail(selectedId);
    };
    window.addEventListener("pageshow", refreshRestoredCard);
    return () => window.removeEventListener("pageshow", refreshRestoredCard);
  }, [loadDetail, registration?.status, selectedId]);

  const canPayPending = isAuthenticated && !isRestoringSession && Boolean(registrationSessionIdentity)
    && registrationSessionIdentity === tournamentPaymentSessionIdentity(readAuthToken()) && canPayTournamentPending(registration);
  const canCancel = Boolean(registration?.canCancel && registration.status !== "NONE");
  const hasCurrentRegistration = registrationResolvedFor === `${selectedId}:${selectedExerciseId}`
    && registrationSessionIdentity === tournamentPaymentSessionIdentity(readAuthToken());
  const levelDenialReason = isAuthenticated && hasCurrentRegistration ? registration?.levelDenialReason : null;
  const canRegister = !started && !subscriptionConfirmationNotice && (!isAuthenticated || hasCurrentRegistration)
    && canOfferTournamentRegistration(detail?.status, registration);
  const focus = useSignupFocus(selectedId, selectedExerciseId, authRequired, isAuthenticated,
    hasCurrentRegistration && !isRestoringSession && !loadingDetail && !actionLoading && !discountPending
      && !pendingPaymentProduct && (!canRegister || Boolean(checkout) || registrationFailed), setPurchasableListOpen);
  const detailDateParts = getDateParts(selectedTournament?.date ?? null);
  const detailStartTime = formatClock(selectedTournament?.startsAt ?? null);
  const detailEndTime = formatClock(selectedTournament?.endsAt ?? null);
  const detailTimeLabel = detailStartTime && detailEndTime
    ? `${detailStartTime} • ${detailEndTime}`
    : selectedTournament?.timeLabel || "Время уточняется";
  const detailStationLabel = getTournamentStationLabel(selectedTournament) || "Станция уточняется";
  const detailStationMapUrl = getStationMapUrl(detailStationLabel, selectedTournament?.address ?? null);
  const detailPublicRoster = selectedExerciseId ? publicRosterByExerciseId[selectedExerciseId] ?? null : null;
  const detailParticipants = useMemo(
    () => detailPublicRoster?.participants ?? getTournamentParticipants(detail || selectedTournament),
    [detail, detailPublicRoster, selectedTournament],
  );
  const purchasableSubscriptionProducts = checkout
    ? [...checkout.oneTimes, ...checkout.subscriptions]
      .filter((product) => !isPromoOnlyPurchasableProduct(product))
    : [];

  const hasDiscount = purchasableSubscriptionProducts.some(product => {
    const quote = matchTournamentSubscriptionDiscount(currentDiscountQuotes, product);
    return quote && quote.amountMinor !== null && quote.amountMinor < quote.basePriceMinor;
  }) || checkout?.clientSubscriptions.some(product => product.residentDayQuote?.state === "READY");
  const detailPriceLabel = hasDiscount ? null : oneTimeOnly === 7583
    ? (checkout?.oneTimes.length === 1 ? formatTournamentPaymentProductPrice(checkout.oneTimes[0]) : "Разовая оплата")
    : selectedTournament?.priceLabel;
  const detailTournamentTypeLabel = selectedTournament?.format || "Турнир";
  const detailRulesInfographic = getTournamentRulesInfographic(selectedTournament);
  const detailMaxParticipants = selectedTournament?.maxParticipants ?? 0;
  const detailParticipantCount = detailPublicRoster?.participantsCount
    ?? Math.max(detailParticipants.length, selectedTournament?.participantsCount ?? 0);
  const detailTrainerName = detail?.trainerName || selectedTournament?.trainerName || null;
  const detailTrainerAvatarUrl = detail?.trainerAvatarUrl || selectedTournament?.trainerAvatarUrl || null;
  const detailDescription = resolveTournamentDescription(detail, selectedTournament);
  const inviteFriendLabel = inviteSharing
    ? "Готовим ссылку..."
    : inviteFeedback === "shared"
      ? "Ссылка отправлена"
      : inviteFeedback === "copied"
        ? "Ссылка скопирована"
        : "Пригласи друга";
  useEffect(() => {
    if (!selectedId || !selectedExerciseId) {
      setCheckoutPreparedFor(null);
      return;
    }
    if (subscriptionUsageShadowEnabled) {
      setCheckout(null);
      setCheckoutPreparedFor(null);
      return;
    }
    const registrationResolutionKey = `${selectedId}:${selectedExerciseId}`;
    if (registrationResolvedFor !== registrationResolutionKey) {
      setCheckout(null);
      setCheckoutPreparedFor(null);
      return;
    }
    if (!canRegister) {
      if (!started) setCheckout(null);
      setCheckoutPreparedFor(null);
      return;
    }
    const mode = isAuthenticated ? "auth" : "public";
    if (isRestoringSession) return;
    const checkoutKey = checkoutContextKey;
    if (checkoutPreparedFor === checkoutKey) return;
    if (actionLoading) return;
    setCheckoutPreparedFor(checkoutKey);
    void loadCheckout(mode);
  }, [
    actionLoading,
    canRegister,
    started,
    checkout,
    checkoutPreparedFor,
    checkoutContextKey,
    isAuthenticated,
    isRestoringSession,
    loadCheckout,
    registrationResolvedFor,
    selectedExerciseId,
    selectedId,
    subscriptionUsageShadowEnabled,
  ]);

  useEffect(() => {
    if (subscriptionUsageShadowEnabled) return;
    if (!pendingPaymentProduct || !isAuthenticated || !checkout?.profile || actionLoading || discountPending) return;
    if (discountError) {
      setPendingPaymentProduct(null);
      setError(discountError);
      return;
    }
    const matchedProduct = findMatchingTournamentPaymentProduct(checkout, pendingPaymentProduct, residentDay);
    if (!matchedProduct) {
      setPendingPaymentProduct(null);
      setError("После входа выбранный способ оплаты не найден. Выберите способ записи ещё раз.");
      return;
    }
    const discount = matchTournamentSubscriptionDiscount(currentDiscountQuotes, matchedProduct);
    setPendingPaymentProduct(null);
    if (MATRIX_TOURNAMENT) {
      setError("Проверьте цену после входа и подтвердите выбранный способ записи.");
      return;
    }
    void completeVivaRegistration(checkout, discount ? buildTournamentSubscriptionDiscountProduct(discount) : matchedProduct);
  }, [
    actionLoading,
    checkout,
    completeVivaRegistration,
    currentDiscountQuotes,
    discountError,
    discountPending,
    isAuthenticated,
    pendingPaymentProduct,
    residentDay,
    subscriptionUsageShadowEnabled,
  ]);

  const showRaOffer = Boolean(!started && checkout && raOfferCheckout === checkout && hasCurrentRegistration
    && !registrationFailed && registration?.status === "NONE" && registration.canRegister === true
    && !continuationQuote && !canPayPending && !canCancel && !residentDay && !oneTimeOnly
    && !discountPending && !discountError && !authRequired && !isRestoringSession
    && checkoutPreparedFor === checkoutContextKey && selectedExerciseId
    && eventTariffs(checkout, selectedExerciseId, purchasableSubscriptionProducts).length === 1
    && currentDiscountQuotes.some(q => q.discountPercent === 30 || q.discountPercent === 50));

  const tournamentPasses = purchasableSubscriptionProducts.filter(product => product.source === "subscription");
  const matrixPanel = MATRIX_TOURNAMENT && canRegister && registration?.status === "NONE" && registration.canRegister === true
    && !registrationFailed && !continuationQuote && !canPayPending && !canCancel && !residentDay
    && !oneTimeOnly && !subscriptionUsageShadowEnabled && !isRestoringSession && isAuthenticated
    && !discountPending && !discountError && !authRequired
    && selectedExerciseId && selectedTournament && checkout?.profile?.id && checkout.exercise.id === selectedExerciseId
    && checkoutPreparedFor === checkoutContextKey && !checkout.customPricing
    && checkout.purchasedProducts.every(product => checkout.clientSubscriptions.includes(product))
    && !checkout.tariffErrors?.length
    ? nativeEventPanel({
      ownerKey: checkout.profile.id, service: "tournament", eventKey: selectedExerciseId, eventName: "Турнир",
      durationMinutes: (Date.parse(selectedTournament.endsAt || "") - Date.parse(selectedTournament.startsAt || "")) / 60000,
      eventDetails: { date: selectedTournament.date, time: detailTimeLabel, station: detailStationLabel,
        location: [detailStationLabel, selectedTournament.address].filter(Boolean).join(" · ") },
      products: eventTariffs(checkout, selectedExerciseId, purchasableSubscriptionProducts), owned: visitOptions, disabled: actionLoading,
      discounts: currentDiscountQuotes, startsAt: String(checkout.exercise.timeFrom || checkout.exercise.startsAt || ''),
      catalogue: currentDiscountQuotes.length > 0 && tournamentPasses.length > 0 ? (
        <details className="tournament-signup-payment-group">
          <summary className="tournament-signup-payment-purchase-toggle">Показать абонементы</summary>
          <div className="tournament-signup-payment-purchase-list">
            {tournamentPasses.map(product => (
              <button key={product.id} data-signup-product={`${product.source}:${product.id}`} className="tournament-signup-payment-option" type="button" disabled={actionLoading}
                onClick={() => void completeVivaRegistration(checkout, product)}>
                <span>{product.name}</span>
                <strong>{formatTournamentPaymentProductPrice(product)}{formatTournamentPaymentProductVisits(product)}</strong>
              </button>
            ))}
          </div>
        </details>
      ) : undefined,
      onTournamentOffer: (showRaOffer || offerCheckout === checkout) && registrationSessionIdentity
        && registrationSessionIdentity === tournamentPaymentSessionIdentity(readAuthToken()) ? kind => {
          if (registrationSessionIdentity !== tournamentPaymentSessionIdentity(readAuthToken())) {
            setError("Обновите страницу для проверки подписок.");
            return;
          }
          if (!navigateToExternalUrl(kind === "residency" ? "https://padlhub.ru/lk_new?buyResidency=1" : eventSubscriptionUrl(checkout, selectedExerciseId))) {
            setError("Не удалось открыть страницу оформления. Попробуйте снова.");
          }
        } : undefined,
      onSchedule: () => setSelectedId(null), register: product => completeVivaRegistration(checkout, product),
    }) : null;

  return (
    <div className="tournament-signup-page" data-matrix-route={MATRIX_TOURNAMENT ? "TOURNAMENT" : undefined}>
      {MATRIX_TOURNAMENT && <BookingSkin />}
      {levelOnboardingDialog}
      <header className="tournament-signup-header">
        <button className="page-back" onClick={selectedId ? () => setSelectedId(null) : onBack} type="button">
          ← Назад
        </button>
        <div className="tournament-signup-header-title">
          <div className="page-title">Запись на турниры</div>
        </div>
      </header>

      {!selectedId && (
        <section className="tournament-signup-section">
          <div className="date-row">
            {dates.map((date, index) => {
              const monthLabel = date
                .toLocaleDateString("ru-RU", { month: "short" })
                .replace(".", "")
                .trim()
                .slice(0, 3)
                .toUpperCase();
              const weekdayLabel = date
                .toLocaleDateString("ru-RU", { weekday: "short" })
                .replace(".", "")
                .toUpperCase();
              const dayLabel = date.toLocaleDateString("ru-RU", { day: "2-digit" });

              return (
                <div key={date.toISOString()} className="date-item">
                  <div className="date-weekday">{weekdayLabel}</div>
                  <button
                    className={`date-chip ${dateIndex === index ? "active" : ""}`}
                    data-date-index={index}
                    type="button"
                    onClick={() => {
                      setDateIndex(index);
                      setTypeFilter(ALL_FILTER_VALUE);
                      setStationFilter(ALL_FILTER_VALUE);
                    }}
                  >
                    <div className="booking-date-badge">
                      <div className="booking-date-badge-month">{monthLabel}</div>
                      <div className="booking-date-badge-day">{dayLabel}</div>
                    </div>
                  </button>
                </div>
              );
            })}
          </div>

          <div className="tournament-signup-filterbar">
            <label className="tournament-signup-filter">
              <span>Тип</span>
              <select value={typeFilter} onChange={(event) => setTypeFilter(event.target.value)}>
                <option value={ALL_FILTER_VALUE}>Все типы</option>
                {typeFilterOptions.map((value) => (
                  <option key={value} value={value}>{value}</option>
                ))}
              </select>
            </label>

            <label className="tournament-signup-filter">
              <span>Станция</span>
              <select value={stationFilter} onChange={(event) => setStationFilter(event.target.value)}>
                <option value={ALL_FILTER_VALUE}>Все станции</option>
                {stationFilterOptions.map((value) => (
                  <option key={value} value={value}>{value}</option>
                ))}
              </select>
            </label>

            <button
              className="tournament-signup-refresh"
              type="button"
              onClick={() => void refreshTournamentList()}
              disabled={loadingList}
              aria-label="Обновить турниры"
              title="Обновить"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M20 6v5h-5" />
                <path d="M4 18v-5h5" />
                <path d="M18.2 9A7 7 0 0 0 6.4 6.3L4 8.5" />
                <path d="M5.8 15A7 7 0 0 0 17.6 17.7L20 15.5" />
              </svg>
            </button>
          </div>

          {deepLinkMessage && <div className="tournament-signup-muted">{deepLinkMessage}</div>}
          {loadingList && <div className="tournament-signup-muted">Загрузка...</div>}
          {!loadingList && error && <div className="tournament-signup-error">{error}</div>}
          {!loadingList && !deepLinkLookupPending && !deepLinkMessage && !error && items.length === 0 && (
            <div className="tournament-signup-muted">На выбранную дату турниров нет</div>
          )}
          {!loadingList && !deepLinkLookupPending && !deepLinkMessage && !error && items.length > 0 && filteredItems.length === 0 && (
            <div className="tournament-signup-muted">По выбранным фильтрам турниров нет</div>
          )}

          <div className="tournament-signup-list">
            {filteredItems.map((tournament) => (
              <CommunityTournamentCard
                key={tournament.id}
                card={toCommunityTournamentCard(
                  tournament,
                  pricingPreviewByExerciseId[tournament.exerciseId] ?? null,
                  Boolean(pricingPreviewLoadingByExerciseId[tournament.exerciseId]),
                  Boolean(friendlySubscriptionTagByExerciseId[tournament.exerciseId]),
                  summerSubscriptionOfferByExerciseId[tournament.exerciseId] ?? null,
                  publicRosterByExerciseId[tournament.exerciseId] ?? null,
                )}
                onOpen={() => {
                  setCheckout(null);
                  setSelectedId(tournament.id);
                }}
                onRequestPriceDetails={shouldRequestTournamentPricingPreview(tournament)
                  ? () => {
                    void ensurePricingPreviewLoaded(tournament);
                  }
                  : undefined}
              />
            ))}
          </div>
        </section>
      )}

      {selectedId && (
        <section className="tournament-signup-section tournament-signup-detail">
          {authRequired && (
            <div className="tournament-signup-auth">
              <div className="tournament-signup-auth-head">
                <div ref={focus.title} className="tournament-signup-login-title" role="heading" aria-level={2} tabIndex={-1}>
                  Вход для записи
                </div>
                <button
                  className="tournament-signup-ghost"
                  type="button"
                  onClick={() => {
                    focus.dismiss();
                    setAuthRequired(false);
                    setPendingPaymentProduct(null);
                  }}
                >
                  Закрыть
                </button>
              </div>
              {selectedTournament && (
                <div className="tournament-signup-login-info">
                  <strong>{selectedTournament.title}</strong>
                  <span>{detailStationLabel} · {getDateLabel(selectedTournament.date, true)} · {detailStartTime && detailEndTime ? `${detailStartTime}–${detailEndTime}` : detailTimeLabel}</span>
                  <span>{pendingPaymentProduct
                    ? `${pendingPaymentProduct.source === "one-time" ? "Разовое участие" : pendingPaymentProduct.name} · ${formatTournamentPaymentProductPrice(pendingPaymentProduct)}`
                    : residentDay ? "Условия записи после входа" : "По подписке · условия после входа"}</span>
                </div>
              )}
              <AuthForm
                onLogin={() => {
                  setAuthRequired(false);
                }}
              />
            </div>
          )}
          {loadingDetail && <div className="tournament-signup-muted">Загрузка турнира...</div>}
          {!loadingDetail && error && <div className="tournament-signup-error" role="alert">{error}</div>}
          {!loadingDetail && detailFailed && (
            <button type="button" className="tournament-signup-payment-purchase-toggle"
              disabled={actionLoading || isRestoringSession} onClick={() => void loadDetail(selectedId)}>
              Повторить загрузку турнира
            </button>
          )}
          {!loadingDetail && levelDenialReason && (
            <div className="tournament-signup-error" role="status">{levelDenialReason}</div>
          )}
          {!loadingDetail && subscriptionConfirmationNotice && (
            <>
              <div className="tournament-signup-notice" role="status" aria-live="polite">
                {subscriptionConfirmationNotice}
              </div>
              <button
                type="button"
                className="tournament-signup-payment-purchase-toggle"
                onClick={() => void loadDetail(selectedId, { checkOnly: true })}
                disabled={actionLoading}
              >
                Проверить запись
              </button>
            </>
          )}
          {!loadingDetail && !subscriptionConfirmationNotice && isAuthenticated
            && registrationResolvedFor === `${selectedId}:${selectedExerciseId}`
            && registrationSessionIdentity === tournamentPaymentSessionIdentity(readAuthToken())
            && registration?.status === "REGISTERED" && registration.bookingId && (
              <>
                <div ref={confirmation} className="tournament-signup-notice" role="status" aria-live="polite">Запись подтверждена.</div>
                {confirmedStage && !cancelDialogBookingId && !isRestoringSession && !subscriptionUsageShadowEnabled && !actionLoading
                  && detail?.id === selectedId && detail.status !== "CANCELLED" && detail.exerciseId === selectedExerciseId && (
                  <NextLeagueStage key={selectedId} confirmation={confirmation} raw={detail.raw} event={selectedId} exercise={detail.exerciseId} />
                )}
              </>
            )}
          {!loadingDetail && selectedTournament && (
            <>
              {!subscriptionUsageShadowEnabled
                && cancelDialogBookingId
                && selectedExerciseId
                && selectedId && (
                <BookingCancellationDialog
                  bookingId={cancelDialogBookingId}
                  isOpen={Boolean(cancelDialogBookingId)}
                  title="Отмена записи на турнир"
                  onClose={() => setCancelDialogBookingId(null)}
                  onSuccessClose={() => {
                    clearStoredPendingPayment(selectedExerciseId);
                    setCancelDialogBookingId(null);
                    void loadDetail(selectedId);
                    void loadList();
                  }}
                  executeAction={async (action) => {
                    const result = await apiCancelTournamentVivaRegistration(
                      selectedExerciseId,
                      cancelDialogBookingId,
                      {
                        placeNumber: registration?.placeNumber ?? null,
                        refundMethod: action.refundMethod,
                        cupTournament: true,
                      },
                    );
                    return {
                      ok: !result.error,
                      message: result.error?.message || result.data?.message || action.successMessage,
                    };
                  }}
                />
              )}
              <div className="details-card tournament-signup-details-card">
                <div className="details-row">
                  <div className="details-main">
                    <div className="details-date details-date-capitalize">{getDateLabel(selectedTournament.date)}</div>
                    <div className="details-time">{detailTimeLabel}</div>
                    <div className="details-time">
                      <button
                        type="button"
                        className="tournament-signup-station-link"
                        onClick={() => setStationModalOpen(true)}
                      >
                        {detailStationLabel}
                      </button>
                    </div>
                    <div className="details-time details-time-strong">{selectedTournament.title}</div>
                    <div className="details-time">{detailTournamentTypeLabel}</div>
                    <EventAllowedLevel event={detail ?? selectedTournament} />
                  </div>
                  <CalendarDateBadge
                    monthLabel={detailDateParts.month}
                    dayLabel={detailDateParts.day}
                    weekdayLabel={detailDateParts.weekday}
                    badgeClassName="game-created-date-badge"
                    disabled
                  />
                </div>
              </div>

              <div className="details-tabs" role="tablist" aria-label="Разделы турнира">
                {TOURNAMENT_DETAIL_TABS.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={activeDetailTab === tab.id}
                    className={`details-tab ${activeDetailTab === tab.id ? "active" : ""}`}
                    onClick={() => setActiveDetailTab(tab.id)}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {activeDetailTab === "roster" && (
                <>
                  {detailTrainerName && (
                    <div className="details-roster-card details-organizer-card">
                      <div className="details-roster-head">
                        <div className="details-roster-title">Организатор</div>
                      </div>
                      <div className="details-roster-list">
                        <div className="details-roster-row">
                          <div className="details-roster-player">
                            {detailTrainerAvatarUrl ? (
                              <AvatarImage src={detailTrainerAvatarUrl} alt={detailTrainerName} className="details-roster-avatar" />
                            ) : (
                              <span className="details-roster-avatar details-roster-avatar-fallback">{getInitials(detailTrainerName)}</span>
                            )}
                            <div className="details-roster-meta">
                              <div className="details-roster-name">{detailTrainerName}</div>
                            </div>
                          </div>
                          <span className="details-roster-badge">Организатор</span>
                        </div>
                      </div>
                    </div>
                  )}
                  {detailDescription && (
                    <div className="details-match-comment tournament-signup-description" aria-label="Описание турнира">
                      <span className="details-match-comment-quote" aria-hidden="true">“</span>
                      <span>{detailDescription}</span>
                      <span className="details-match-comment-quote" aria-hidden="true">”</span>
                    </div>
                  )}

                  <div className="details-roster-card">
                    <div className="details-roster-head">
                      <div className="details-roster-title">Участники турнира</div>
                      <div className="details-roster-count">
                        {detailMaxParticipants > 0 ? `${detailParticipantCount}/${detailMaxParticipants}` : detailParticipantCount}
                      </div>
                    </div>
                    <div className="details-roster-list">
                      {detailParticipants.length === 0 ? (
                        <div className="game-empty">Стань первым участником</div>
                      ) : (
                        detailParticipants.map((participant, index) => {
                          const levelMeta = getPlayerLevelMeta(participant);

                          return (
                            <div className="details-roster-row" key={`${participant.id}-${index}`}>
                              <div className="details-roster-player">
                                <div
                                  className={`details-roster-avatar-wrap${levelMeta.label ? " has-level" : ""}`}
                                  style={levelMeta.ringStyle}
                                >
                                  {participant.avatarUrl ? (
                                    <AvatarImage src={participant.avatarUrl} alt={participant.name} className="details-roster-avatar" />
                                  ) : (
                                    <span className="details-roster-avatar details-roster-avatar-fallback">{getInitials(participant.name)}</span>
                                  )}
                                  {levelMeta.label && (
                                    <span className="details-roster-avatar-level" style={levelMeta.badgeStyle}>
                                      {levelMeta.label}
                                    </span>
                                  )}
                                </div>
                                <div className="details-roster-meta">
                                  <div className="details-roster-name">{participant.name}</div>
                                  <div className="details-roster-sub">
                                    {levelMeta.label ? `Уровень ${levelMeta.label}` : "Уровень уточняется"}
                                  </div>
                                </div>
                              </div>
                              {participant.role && <span className="details-roster-badge">{participant.role}</span>}
                            </div>
                          );
                        })
                      )}
                      <button
                        type="button"
                        className="details-roster-row details-roster-row-invite"
                        onClick={() => {
                          void handleInviteFriend();
                        }}
                        disabled={inviteSharing}
                      >
                        <span className="details-roster-player">
                          <span className="details-roster-avatar-wrap details-roster-avatar-wrap-invite" aria-hidden="true">
                            <span className="details-roster-avatar details-roster-avatar-invite-plus">+</span>
                          </span>
                          <span className="details-roster-meta">
                            <span className="details-roster-name">{inviteFriendLabel}</span>
                          </span>
                        </span>
                      </button>
                    </div>
                  </div>

                  <div className="tournament-signup-register-stack" tabIndex={-1} ref={focus.stack}>
                    {registration?.status === "PAYMENT_PENDING" && (
                      <div className="tournament-signup-notice" role="status" aria-live="polite">
                        <strong>Ожидает оплаты</strong>
                        {registration.message && <div>{registration.message}</div>}
                        <button
                          className="tournament-signup-ghost"
                          type="button"
                          onClick={() => void loadDetail(selectedId)}
                          disabled={actionLoading}
                        >
                          Обновить статус
                        </button>
                      </div>
                    )}
                    {started && detail?.status !== "CANCELLED" && !subscriptionConfirmationNotice
                      && (!registration || registration.status === "NONE") && (
                      <div className="tournament-signup-notice" role="status">
                        Турнир уже начался. Запись закрыта.
                      </div>
                    )}
                    {!started && subscriptionUsageShadowEnabled && !oneTimeOnly && isAuthenticated && selectedExerciseId && (
                      <div className="tournament-signup-auth">
                        <div className="tournament-signup-auth-head">
                          <strong>
                            <span className="tournament-signup-auth-title">Проверка годовой подписки</span>
                          </strong>
                        </div>
                        <SubscriptionUsageShadowPanel controller={subscriptionUsageShadow} />
                        <button
                          type="button"
                          className="section-cta"
                          onClick={() => void previewSubscriptionDiscount(selectedExerciseId)}
                          disabled={subscriptionUsageShadow.busy}
                        >
                          {subscriptionUsageShadow.busy
                            ? "Проверяем скидку 50%…"
                            : "Проверить скидку 50% без записи и оплаты"}
                        </button>
                      </div>
                    )}
                    {!subscriptionUsageShadowEnabled && canRegister && (MATRIX_TOURNAMENT && registrationFailed && isAuthenticated ? (
                      <div role="alert">Не удалось проверить запись.
                        <button type="button" disabled={loadingDetail} onClick={() => void loadDetail(selectedId)}>Повторить проверку</button>
                      </div>
                    ) : MATRIX_TOURNAMENT && !residentDay && !oneTimeOnly && discountPending ? (
                      <div className="tournament-signup-muted" role="status">Проверяем скидку по подписке…</div>
                    ) : matrixPanel ?? (
                      <div className="tournament-signup-auth">
                        <div className="tournament-signup-auth-head">
                          <strong>
                            <span className="tournament-signup-auth-title">Выбери способ записи</span>
                          </strong>
                        </div>
                        {checkout ? (
                          <div className="tournament-signup-payment-options">
                            {checkout.profile && !checkout.customPricing && !checkout.tariffErrors?.length
                              && [checkout.clientSubscriptions, checkout.oneTimes, checkout.subscriptions, checkout.purchasedProducts]
                                .every(products => products.length === 0) && (
                              <button type="button" className="section-cta" onClick={() => void registerFree()} disabled={actionLoading}>
                                {actionLoading ? "Подтверждаем запись…" : "Записаться без оплаты"}
                              </button>
                            )}
                            {visitOptions.length > 0 && (
                              <div className="tournament-signup-payment-group">
                                {visitOptions.map((product) => {
                                  const productKey = `${product.source}:${product.id}`;
                                  const isConfirming = confirmingSubscriptionProductKey === productKey;
                                  const residentDayQuote = product.residentDayQuote;
                                  if (residentDayQuote?.state === "READY") {
                                    return (
                                      <button key={productKey} type="button" className="tournament-signup-payment-option event-discount-card"
                                        onClick={() => void completeVivaRegistration(checkout, product)} disabled={actionLoading}>
                                        <span className="event-discount-copy">
                                          <span>{residentDayQuote.included ? "1 включённое посещение" : "Ваша скидка 50%"}</span>
                                          <small>{isConfirming ? "Подтверждаем запись…" : product.name}</small>
                                        </span>
                                        <span className="event-discount-prices">
                                          <strong>{formatMoneyMinor(residentDayQuote.amountMinor)}</strong>
                                          {checkout.oneTimes.length === 1 && checkout.oneTimes[0].cost != null
                                            && checkout.oneTimes[0].cost > residentDayQuote.amountMinor
                                            && (residentDayQuote.included || Math.ceil(checkout.oneTimes[0].cost / 2) === residentDayQuote.amountMinor)
                                            && <del>{formatMoneyMinor(checkout.oneTimes[0].cost)}</del>}
                                        </span>
                                      </button>
                                    );
                                  }
                                  return (
                                    <button
                                      key={productKey}
                                      className="tournament-signup-payment-option tournament-signup-payment-option-subscription"
                                      type="button"
                                      onClick={() => void completeVivaRegistration(checkout, product)}
                                      disabled={actionLoading}
                                    >
                                      <span>
                                        {product.name}
                                        {!residentDayQuote && product.lk1MoneyDiscountCandidate === true && (
                                          <>
                                            <br />
                                            <span className="tournament-signup-payment-option-note">
                                              Потребуется оплата со скидкой.
                                            </span>
                                          </>
                                        )}
                                      </span>
                                      <div className="tournament-signup-payment-option-meta">
                                        <strong>
                                          {isConfirming
                                            ? "Подтверждаем запись…"
                                            : residentDayQuote ? "Проверить цену" : formatTournamentPaymentProductValidity(product)}
                                        </strong>
                                        {!isConfirming && shouldShowSubscriptionHint(product) && (
                                          <span className="tournament-signup-payment-option-note">подписка</span>
                                        )}
                                      </div>
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                            {discountPending && <div className="tournament-signup-muted" role="status">Проверяем скидку по подписке…</div>}
                            {discountError && (
                              <div className="tournament-signup-muted" role="status">
                                {discountError}
                                <button type="button" className="tournament-signup-payment-purchase-toggle"
                                  onClick={() => void loadCheckout("auth")} disabled={actionLoading}>
                                  Обновить варианты записи
                                </button>
                              </div>
                            )}
                            {purchasableSubscriptionProducts.length > 0 && (
                              <div className="tournament-signup-payment-group">
                                {!residentDay && (!hasDiscount || purchasableSubscriptionProducts.some(product => product.source === "subscription")) && (
                                  <button
                                    type="button"
                                    className="tournament-signup-payment-purchase-toggle"
                                    onClick={() => setPurchasableListOpen((current) => !current)}
                                    disabled={actionLoading}
                                  >
                                    {oneTimeOnly ? "Разовая оплата" : isPurchasableListOpen ? "Скрыть абонементы" : hasDiscount ? "Показать абонементы" : "Записаться разово или по абонементу"}
                                  </button>
                                )}
                                {(residentDay || hasDiscount || isPurchasableListOpen) && (
                                  <div className="tournament-signup-payment-purchase-list">
                                    {purchasableSubscriptionProducts.map((product) => {
                                      const discount = matchTournamentSubscriptionDiscount(currentDiscountQuotes, product);
                                      const reduced = discount && discount.amountMinor !== null && discount.amountMinor < discount.basePriceMinor;
                                      if (hasDiscount && !reduced && product.source === "one-time") return null;
                                      if (!residentDay && !isPurchasableListOpen && !reduced) return null;
                                      const bookingProduct = discount ? buildTournamentSubscriptionDiscountProduct(discount) : product;
                                      return (
                                      <button
                                        key={`${product.source}-${product.id}`}
                                        className={reduced ? "tournament-signup-payment-option event-discount-card" : "tournament-signup-payment-option"}
                                        type="button"
                                        data-signup-product={`${product.source}:${product.id}`}
                                        onClickCapture={event => {
                                          if (!isAuthenticated) focus.remember(event.currentTarget,
                                            product.source === "one-time" ? "one-time" : "catalogue", `${product.source}:${product.id}`);
                                        }}
                                        onClick={() => void completeVivaRegistration(checkout, bookingProduct)}
                                        disabled={actionLoading || (product.source === "one-time" && (discountPending || Boolean(discountError)))}
                                      >
                                        {reduced ? <>
                                          <span className="event-discount-copy">
                                            <span>{isPartialSubscriptionEventDiscountQuote(discount)
                                              ? `Доплата за ${discount.paidMinutes} мин` : `Ваша скидка ${discount.discountPercent}%`}</span>
                                            <small>{discount.subscriptionName}</small>
                                          </span>
                                          <span className="event-discount-prices">
                                            <strong>{formatMoneyMinor(discount.amountMinor)}</strong>
                                            <del>{formatMoneyMinor(discount.basePriceMinor)}</del>
                                          </span>
                                        </> : <>
                                          <span>{product.name}</span>
                                          <strong>{formatTournamentPaymentProductPrice(product)}{formatTournamentPaymentProductVisits(product)}</strong>
                                        </>}
                                      </button>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                            )}
                            {oneTimeOnly ? null : isAuthenticated ? (
                              !residentDay && !discountPending && !discountError && (!hasDiscount || showRaOffer) && purchasableSubscriptionProducts.length > 0 && (
                                <div className="tournament-signup-payment-group">
                                  <button
                                    type="button"
                                    aria-label={showRaOffer ? "Выбрать подписку РА. После оформления запись за 0 ₽ при доступном дневном лимите" : undefined}
                                    className={showRaOffer ? "tournament-signup-payment-option event-discount-card event-ra-offer" : "tournament-signup-payment-subscription-link"}
                                    onClick={() => {
                                      if (showRaOffer && registrationSessionIdentity !== tournamentPaymentSessionIdentity(readAuthToken())) {
                                        setError("Обновите страницу для проверки подписок.");
                                        return;
                                      }
                                      if (!navigateToExternalUrl(showRaOffer ? eventSubscriptionUrl(checkout, selectedExerciseId) : TOURNAMENT_SUMMER_SUBSCRIPTION_URL)) {
                                        setError("Не удалось открыть страницу подписки. Попробуйте снова.");
                                      }
                                    }}
                                    disabled={actionLoading}
                                  >
                                    {showRaOffer ? <>
                                      <span className="event-discount-copy">
                                        <span>По подписке РА</span>
                                        <small>После оформления, если доступен дневной лимит</small>
                                      </span>
                                      <strong>0 ₽</strong>
                                    </> : "Оформить подписку"}
                                  </button>
                                </div>
                              )
                            ) : (
                              <div className="tournament-signup-payment-group">
                                <button
                                  type="button"
                                  className="tournament-signup-payment-purchase-toggle"
                                  onClick={event => {
                                    focus.remember(event.currentTarget, "subscription");
                                    setPendingPaymentProduct(null);
                                    setAuthRequired(true);
                                    setError(null);
                                  }}
                                  disabled={actionLoading}
                                >
                                  {residentDay ? "Войти и выбрать способ записи" : "Войти и записаться по подписке"}
                                </button>
                              </div>
                            )}
                          </div>
                        ) : (
                          <div className="tournament-signup-muted">
                            {actionLoading ? "Подбираем способы записи..." : "Способы записи пока недоступны"}
                            {!actionLoading && checkoutPreparedFor === checkoutContextKey && (
                              <button type="button" className="tournament-signup-payment-purchase-toggle"
                                onClick={() => void loadCheckout(isAuthenticated ? "auth" : "public")} disabled={isRestoringSession}>
                                Повторить загрузку способов записи
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    ))}

                    {!subscriptionUsageShadowEnabled && (canPayPending || canCancel || continuationQuote || registration?.status === "PAYMENT_PENDING") && (
                      <div className="tournament-signup-actions">
                        {continuationQuote && (
                          <button className="section-cta" type="button" disabled={actionLoading}
                            onClick={() => void handleContinueFprPayment()}>
                            Продолжить оплату · {formatMoneyMinor(continuationQuote.amountMinor)}
                          </button>
                        )}
                        {canPayPending && (
                          <button
                            className="section-cta"
                            type="button"
                            onClick={handlePayPendingRegistration}
                            disabled={actionLoading}
                          >
                            Оплатить
                          </button>
                        )}
                        {registration?.status === "PAYMENT_PENDING" && (
                          <button type="button" className="tournament-signup-payment-purchase-toggle"
                            onClick={() => void loadDetail(selectedId, { checkOnly: true })} disabled={actionLoading}>
                            Проверить оплату
                          </button>
                        )}
                        {canCancel && (
                          <button
                            className="tournament-signup-danger"
                            type="button"
                            onClick={() => void handleCancel()}
                            disabled={actionLoading}
                          >
                            {actionLoading ? "Отменяем..." : "Отменить запись"}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </>
              )}

              {activeDetailTab === "rules" && (
                <div className="details-result-card">
                  <div className="details-result-header">
                    <div className="details-result-title">Регламент</div>
                    <span className="details-result-status pending">{selectedTournament.format || "Турнир"}</span>
                  </div>
                  {detailRulesInfographic && (
                    <img
                      className="tournament-regulation-infographic"
                      src={detailRulesInfographic.src}
                      alt={detailRulesInfographic.alt}
                      loading="lazy"
                    />
                  )}
                  <div className="tournament-signup-facts">
                    {(selectedTournament.studioName || getTournamentStationLabel(selectedTournament)) && (
                      <div><span>Клуб</span><strong>{getTournamentStationLabel(selectedTournament)}</strong></div>
                    )}
                    {selectedTournament.address && <div><span>Адрес</span><strong>{selectedTournament.address}</strong></div>}
                    {selectedTournament.format && <div><span>Формат</span><strong>{selectedTournament.format}</strong></div>}
                    {selectedTournament.levelLabel && <div><span>Допустимый уровень</span><strong>{selectedTournament.levelLabel}</strong></div>}
                    {detailPriceLabel && <div><span>Стоимость</span><strong>{detailPriceLabel}</strong></div>}
                  </div>
                  {exactResidentDay && (
                    <p className="tournament-signup-copy">
                      В каждом 30-дневном сроке резидентства включено одно посещение турнира «День резидента».
                      На следующие турниры этого типа действует скидка 50% до конца этого срока.
                      Условия распространяются и на уже действующее резидентство.
                    </p>
                  )}
                  {detail?.description && <p className="tournament-signup-copy">{detail.description}</p>}
                  {detail?.rules ? (
                    <p className="tournament-signup-copy">{detail.rules}</p>
                  ) : !exactResidentDay && (
                    <div className="game-empty">Регламент пока не опубликован</div>
                  )}
                </div>
              )}

              <Modal
                isOpen={isStationModalOpen}
                onClose={() => setStationModalOpen(false)}
                title={detailStationLabel}
                variant="dialog"
                bodyClassName="tournament-signup-station-modal"
              >
                <div className="tournament-signup-station-facts">
                  <div className="tournament-signup-station-fact">
                    <span>Станция</span>
                    <strong>{detailStationLabel}</strong>
                  </div>
                  {selectedTournament.address && (
                    <div className="tournament-signup-station-fact">
                      <span>Адрес</span>
                      <strong>{selectedTournament.address}</strong>
                    </div>
                  )}
                </div>
                {detailStationMapUrl && (
                  <a
                    className="section-cta tournament-signup-station-map"
                    href={detailStationMapUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Открыть на карте
                  </a>
                )}
              </Modal>
            </>
          )}
        </section>
      )}
    </div>
  );
}
