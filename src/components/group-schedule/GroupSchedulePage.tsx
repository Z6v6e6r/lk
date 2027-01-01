import { resolveNonRaNames } from "../../utils/raOfferNames";
import { canCompareRa, remainingPlanIds, unresolvedPlanIds } from "../../utils/eventDiscountOffer";
import { markBooking, uncertainBooking, unresolvedBooking } from "../booking-matrix/bookingAttempt";
import { useGuestTrainingCost, useTrainingSchedulePrices } from "../booking-matrix/useTrainingSchedulePrices";
import { MatrixScheduleState } from "../booking-matrix/MatrixScheduleState";
import { scheduleReadState } from "../booking-matrix/scheduleState";
import { eventSubscriptionUrl } from "../booking-matrix/subscriptionOffers";
import { BookingSkin } from "../booking-matrix/BookingSkin";
import { registrationReadFailed, registeredEvent, rejectEventCheckout, fullEvent, fullEventPrice } from "../booking-matrix/nativeQuote";
import { FullBooking, GuestBooking, RegisteredBooking, groupEventPanel } from "../booking-matrix/NativeBooking";
import { readAuthToken } from "../../utils/authTokenStorage";
import { canPayTournamentPending, tournamentPaymentSessionIdentity } from "../../utils/tournamentPendingPayment";
import type { TournamentSubscriptionDiscountQuote } from "../../utils/tournamentSubscriptionDiscount";
import { useBookingPriceTiming } from "../../utils/useBookingPriceTiming";
import { getLkPilotAssetBase } from "../../utils/lkPilotAssetBase";
import { useLevelOnboardingGate } from "../onboarding/useLevelOnboardingGate";
import { GroupTrainingInfo } from "./GroupTrainingInfo";
import { useCallback, useEffect, useEffectEvent, useId, useMemo, useRef, useState } from "react";
import { AuthForm } from "../auth/AuthForm";
import { BookingCancellationDialog } from "../cabinet/BookingCancellationDialog";
import { CommunityTournamentCard } from "../cabinet/community-feed/CommunityTournamentCard";
import type { CommunityTournamentCard as CommunityTournamentCardData } from "../cabinet/community-feed/feedTypes";
import { useAuth } from "../../context/AuthContext";
import {
  SubscriptionUsageShadowPanel,
  useSubscriptionUsageShadow,
} from "../subscriptions/SubscriptionUsageShadowPanel";
import { appendCurrentAuthModeToNavigableUrl } from "../../utils/authMode";
import {
  apiCheckTrialGroupEligibility,
  apiFetchGroupTrainingDetail,
  apiFetchGroupTrainingsByDate,
  GROUP_SCHEDULE_BOOKING_DAYS,
  type GroupTrainingScope,
  type GroupTrainingSummary,
} from "../../utils/groupScheduleApi";
import { buildGroupScheduleReturnUrl, normalizeGroupScheduleDate } from "../../utils/groupScheduleEntry";
import { findTournamentSkinPriceLabel } from "../../utils/tournamentCustomPricing";
import { groupStationName, groupStationOptions, isGamePlusTrainerSummary, scheduleStudio } from "../../utils/groupScheduleModel";
import { isTrialGroupTraining } from "../../utils/trialGroupTraining";
import { resolveTrialGroupEligibilityCheck, type TrialGroupEligibilityDecision } from "../../utils/trialGroupEligibilityCheck";
import { TRIAL_GROUP_CHECKOUT_ENABLED } from "../../consts/api_config";
import { RA_BOOST_PRODUCT_ID } from "../../consts/subscriptionProductIds";
import { isKidsAcademyTraining } from "../../utils/kidsTrainingSubscriptions";
import { isSpanishTrainingExercise } from "../../utils/spanishTrainingExclusion";
import { isExpertTraining, isProTraining, isProTrainingSubscriptionProduct } from "../../utils/proTrainingExclusion";
import { isTopokratyClubPack, isTopokratyExercise } from "../../utils/topokratyExclusion";
import { getExpertEnergyPacks, getGroupScheduleOwnedSubscriptions, getProEnergyPackName } from "../../utils/groupScheduleOwnedPacks";
import { hasGroupTrainingSubscription, hasGroupTrainingSubscriptionEvidence } from "../../utils/groupScheduleSubscriptionOffer";
import { beginGroupVisit, endGroupVisit, forgetGroupVisit, pendingGroupVisit, rememberGroupVisit, type GroupVisit } from "../../utils/groupVisitConfirmation";
import { resolveSubscriptionUsageDisplay } from "../../utils/subscriptionValidity";
import {
  apiFetchTournamentParticipants,
  apiFetchSubscriptions,
} from "../../utils/apiClient";
import {
  apiContinueTournamentFprPayment,
  apiFindTournamentFprContinuation,
  apiFetchGroupSubscriptionDiscounts,
  apiFetchTournamentSubscriptionDiscounts,
  apiCancelTournamentVivaRegistration,
  apiCreateTournamentVivaTransaction,
  apiFetchTournamentVivaCheckout,
  apiFetchTournamentVivaMyRegistration,
  startVivaCheckoutReads,
  apiReadGroupVisit,
  apiPreviewTournamentVivaTransaction,
  apiResolveTournamentVivaRegistrationBookingId,
  type TournamentRegistrationState,
  type TournamentVivaCheckout,
  type TournamentVivaProduct,
} from "../../utils/tournamentSignupApi";
import {
  getAppliedGroupSchedulePromoPreview,
  isGroupSchedulePromoPreviewApplicable,
  isGroupSchedulePromoProduct,
  normalizeGroupSchedulePromoCode,
  type AppliedGroupSchedulePromo,
} from "../../utils/groupSchedulePromo";
import {
  normalizeTournamentSignupPublicRoster,
  type TournamentSignupPublicRoster,
} from "../../utils/tournamentSignupRoster";
import type {
  BookingCancellationAction,
} from "../../utils/bookingCancellation";
import { isPartialSubscriptionEventDiscountQuote, orbitEventInstanceIds } from "../../utils/groupSubscriptionDiscount";
import {
  buildGroupScheduleSubscriptionDiscountProduct,
  hasGroupTrainingStarted,
  isStartedGroupPreview,
  isGroupScheduleSubscriptionQuote,
  isGroupScheduleTournament,
  matchGroupScheduleSubscriptionDiscount,
  type GroupScheduleSubscriptionQuote,
} from "../../utils/groupScheduleSubscriptionDiscount";
import "./GroupSchedulePage.css";

interface GroupSchedulePageProps {
  onBack: () => void;
  initialExerciseId?: string | null;
  initialDate?: string | null;
  initialStudioId?: string | null;
  initialDirectionIds?: number[] | null;
  initialDirectionLabel?: string | null;
  returnToFindGame?: boolean;
  /**
   * Область расписания для витрин вне клубного расписания (например, корпоративные
   * события направления клуба-партнёра). Пустой `availableStudioIds` — без фильтра
   * по станции; без `scope` работает штатный список групповых тренировок.
   */
  scope?: GroupTrainingScope | null;
}

const ALL_FILTER_VALUE = "__all__";
const TYPE_FILTER_ALL_LABEL = "Все типы";
const LINK_DIRECTION_FILTER_FALLBACK_LABEL = "Направление из ссылки";
const GROUP_RESIDENCY_URL = "https://padlhub.ru/lk_new?buyResidency=1";
const GROUP_SCHEDULE_PROMO_TRIGGER_TEXT = "у меня есть промокод";
const GAME_PLUS_TRAINER_DEFAULT_DESCRIPTION = {
  heading: "Игровая тренировка с тренером",
  lead: "Совершенствуйте удары и тактику прямо во время игры!",
  bullets: [
    "3 участника + тренер — максимум пользы и внимания",
    "Разбор ударов, постановка техники, игровая тактика",
    "Тренер корректирует ваши действия прямо в игре",
    "Гибкие условия: разовое посещение или абонемент",
  ],
};
function formatDate(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getInitialDate(value?: string | null) {
  const normalized = normalizeGroupScheduleDate(value);
  if (normalized) return normalized;
  return formatDate(new Date());
}

function buildDateRange(initialDate: string) {
  const start = new Date(`${initialDate}T00:00:00`);
  const safeStart = Number.isNaN(start.getTime()) ? new Date() : start;
  return Array.from({ length: GROUP_SCHEDULE_BOOKING_DAYS }, (_, index) => {
    const next = new Date(safeStart);
    next.setDate(safeStart.getDate() + index);
    return next;
  });
}

function formatClock(value: string | null | undefined) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  const parsed = new Date(raw);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
  }
  return raw.match(/\d{2}:\d{2}/)?.[0] || "";
}

function uniqueSorted(values: Array<string | null | undefined>) {
  return Array.from(new Set(values.map((value) => String(value || "").trim()).filter(Boolean)))
    .sort((left, right) => left.localeCompare(right, "ru-RU"));
}

function normalizeDirectionIds(values?: number[] | null) {
  if (!Array.isArray(values)) return [] as number[];
  return Array.from(new Set(values.filter((value) => Number.isInteger(value) && value > 0)));
}

function getTrainingTypeFilterLabel(training: GroupTrainingSummary) {
  return training.directionName || training.title || training.typeName || "Тренировка";
}

function formatSelectedTypeFilterLabel(values: string[]) {
  if (values.length === 0) return TYPE_FILTER_ALL_LABEL;
  if (values.length === 1) return values[0] || TYPE_FILTER_ALL_LABEL;
  return `${values.length} выбрано`;
}

function formatMoneyMinor(value: number | null) {
  if (value == null) return "Стоимость уточняется";
  return `${(value / 100).toLocaleString("ru-RU")} ₽`;
}

function formatProductPrice(product: TournamentVivaProduct) {
  return product.priceLabel || formatMoneyMinor(product.cost);
}

function formatProductPurchaseSuffix(product: TournamentVivaProduct) {
  if (product.source === "one-time" || product.source === "client-one-time") return "";
  if (product.id === RA_BOOST_PRODUCT_ID) return " / 7 дней";
  if (!product.visitsTotal) return "";
  return ` / ${product.visitsTotal} посещ.`;
}

function getErrorMessage(error: { message?: string | null } | null | undefined, fallback: string) {
  return String(error?.message || "").trim() || fallback;
}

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

function CheckIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 20 20" className={className} aria-hidden="true">
      <circle cx="10" cy="10" r="9" fill="currentColor" />
      <path d="m6.2 10.1 2.2 2.25 5.25-5.3" stroke="var(--white)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
    </svg>
  );
}

function ChevronDownIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 20 20" className={className} aria-hidden="true">
      <path d="M5.5 7.5 10 12l4.5-4.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function stripDescriptionBullet(value: string) {
  return value.replace(/^\s*[-—•]\s*/, "").trim();
}

function buildGamePlusTrainerDescription(training: GroupTrainingSummary) {
  const lines = String(training.directionDescription || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const formatIndex = lines.findIndex((line) => /^формат:?$/i.test(line));
  const formatLines = (formatIndex >= 0 ? lines.slice(formatIndex + 1) : lines)
    .filter((line) => /^[-—•]\s*/.test(line))
    .map(stripDescriptionBullet)
    .filter(Boolean);
  const lead = lines.find((line, index) => (
    index > 0
    && !/^хотите/i.test(line)
    && !/^формат:?$/i.test(line)
    && !/^[-—•]\s*/.test(line)
    && !line.startsWith("—")
  ));

  return {
    heading: lines[0] || GAME_PLUS_TRAINER_DEFAULT_DESCRIPTION.heading,
    lead: lead || GAME_PLUS_TRAINER_DEFAULT_DESCRIPTION.lead,
    bullets: formatLines.length > 0 ? formatLines : GAME_PLUS_TRAINER_DEFAULT_DESCRIPTION.bullets,
  };
}

function buildGroupTrainingDescription(training: GroupTrainingSummary) {
  const description = String(training.directionDescription || "").trim();
  if (!description) return null;
  return {
    heading: training.directionName || training.title,
    lead: description,
    bullets: [] as string[],
  };
}

function getTrainingCtaLabel(training: GroupTrainingSummary) {
  if (training.inBooking) return "Открыть";
  if (training.inWaitlist) return "Лист ожидания";
  if (training.status === "FULL") return "В лист ожидания";
  if (training.status === "CANCELLED") return "Отменено";
  return "Записаться";
}

function hasPublicTrainingPrice(training: GroupTrainingSummary) {
  return training.status !== "CANCELLED" && training.directionId !== 6538
    && !isTrialGroupTraining(training) && !isKidsAcademyTraining(training) && !isProTraining(training)
    && !isExpertTraining(training)
    && !isTopokratyExercise(training) && !isSpanishTrainingExercise(training) && !isGroupScheduleTournament(training)
    && !findTournamentSkinPriceLabel(training.raw);
}

function TrainingLogin() {
  return <div className="tournament-signup-auth">
    <div className="tournament-signup-auth-head"><strong>Вход для записи</strong></div>
    <AuthForm onLogin={() => {}} />
  </div>;
}

function GuestTraining({ training, onSchedule }: { training: GroupTrainingSummary; onSchedule: () => void }) {
  const amount = useGuestTrainingCost(training.id);
  if (amount === undefined) return <MatrixScheduleState state="loading" onSchedule={onSchedule} onRetry={onSchedule} />;
  if (amount === null) return <TrainingLogin />;
  return <GuestBooking service="training" eventKey={training.id} eventName={training.title}
    durationMinutes={(Date.parse(training.timeTo) - Date.parse(training.timeFrom)) / 60000}
    amountMinor={amount} onSchedule={onSchedule} />;
}

function toTrainingCard(training: GroupTrainingSummary, schedulePrice?: string): CommunityTournamentCardData {
  const spotsLeft = training.spotsLeft;
  const stationLabel = training.studioName || "Станция уточняется";
  const startTime = formatClock(training.timeFrom);
  const endTime = formatClock(training.timeTo);

  return {
    id: training.id,
    badgeLabel: training.typeName || "Тренировка",
    title: training.title,
    subtitle: training.studioName || "Станция уточняется",
    metaText: [training.typeName, `Старт ${startTime}`, stationLabel].filter(Boolean).join(" • "),
    progress: training.maxClientsCount > 0 ? training.clientsCount / training.maxClientsCount : 0,
    imageUrl: "",
    media: "",
    isJoined: training.inBooking || training.inWaitlist,
    isFull: training.status === "FULL",
    date: training.date || training.timeFrom,
    level: training.levelLabel || training.typeName || "Уровень из Viva",
    participants: training.clientsCount,
    maxParticipants: Math.max(training.maxClientsCount, training.clientsCount, 1),
    startTime,
    endTime,
    duration: training.timeLabel,
    stationLabel,
    tournamentTypeLabel: training.typeName || "Тренировка",
    ratingLabel: training.levelLabel || training.directionName || undefined,
    genderLabel: training.girlsOnly ? "женская группа" : "М/Ж",
    slotsLabel: training.maxClientsCount > 0
      ? `${training.clientsCount}/${training.maxClientsCount} мест`
      : `${training.clientsCount} записей`,
    ctaLabel: getTrainingCtaLabel(training),
    trainerName: training.trainerName || "PadelHub",
    trainerAvatarUrl: training.trainerAvatarUrl || undefined,
    profileHandle: training.studioName || undefined,
    waitlistCount: training.inWaitlist ? 1 : 0,
    spotsLeft,
    priceLabel: schedulePrice ?? (training.status === "FULL"
      ? "мест нет"
      : spotsLeft == null
        ? "запись"
        : `осталось ${spotsLeft}`),
  };
}

function buildPaymentReturnUrls(training: GroupTrainingSummary) {
  if (typeof window === "undefined") return { successUrl: null, failUrl: null };
  const successUrl = buildGroupScheduleReturnUrl(window.location.href, {
    exerciseId: training.id,
    date: training.date,
    paymentStatus: "success",
  });
  const failUrl = buildGroupScheduleReturnUrl(window.location.href, {
    exerciseId: training.id,
    date: training.date,
    paymentStatus: "failed",
  });
  return {
    successUrl: appendCurrentAuthModeToNavigableUrl(successUrl).toString(),
    failUrl: appendCurrentAuthModeToNavigableUrl(failUrl).toString(),
  };
}

export default function GroupSchedulePage({
  onBack,
  initialExerciseId,
  initialDate,
  initialStudioId,
  initialDirectionIds,
  initialDirectionLabel,
  returnToFindGame = false,
  scope,
}: GroupSchedulePageProps) {
  const { isAuthenticated, isRestoringSession, phone } = useAuth();
  const subscriptionUsageShadow = useSubscriptionUsageShadow();
  const subscriptionUsageShadowEnabled = subscriptionUsageShadow.enabled;
  const subscriptionUsageShadowPreview = subscriptionUsageShadow.preview;
  const subscriptionUsageShadowReject = subscriptionUsageShadow.reject;
  const trainingScope = useMemo<GroupTrainingScope>(() => {
    if (!scope) return {};
    return {
      ...(Array.isArray(scope.allowedTypeIds) ? { allowedTypeIds: scope.allowedTypeIds } : {}),
      ...(Array.isArray(scope.availableStudioIds) ? { availableStudioIds: scope.availableStudioIds } : {}),
    };
  }, [scope]);
  const baseDate = useMemo(() => getInitialDate(initialDate), [initialDate]);
  const dates = useMemo(() => buildDateRange(baseDate), [baseDate]);
  const [dateIndex, setDateIndex] = useState(0);
  const selectedDate = formatDate(dates[dateIndex] ?? dates[0] ?? new Date());
  const [items, setItems] = useState<GroupTrainingSummary[]>([]);
  const MATRIX_GROUP = import.meta.env.VITE_LK1_MATRIX_GROUP === "1" && !scope;
  const [loadingList, setLoadingList] = useState(MATRIX_GROUP);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const scheduleRequest = useRef(0);
  const [listError, setListError] = useState<string | null>(null);
  const [partialSchedule, setPartialSchedule] = useState(false);
  const [selectedTypeFilters, setSelectedTypeFilters] = useState<string[]>([]);
  const [typeFilterOptions, setTypeFilterOptions] = useState<string[]>([]);
  const [isTypeFilterOpen, setTypeFilterOpen] = useState(false);
  const [linkDirectionIds, setLinkDirectionIds] = useState<number[]>(() => normalizeDirectionIds(initialDirectionIds));
  const [linkDirectionLabel, setLinkDirectionLabel] = useState<string | null>(initialDirectionLabel || null);
  const [stationFilter, setStationFilter] = useState(() =>
    scheduleStudio(initialStudioId)?.name || initialStudioId?.trim() || ALL_FILTER_VALUE);
  const [selectedId, setSelectedId] = useState<string | null>(initialExerciseId || null);
  const { checkLevel, levelOnboardingDialog } = useLevelOnboardingGate(selectedId);
  const [selectedDetail, setSelectedDetail] = useState<GroupTrainingSummary | null>(null);
  const admissionRef = useRef<{ detail: GroupTrainingSummary; summary: GroupTrainingSummary | null } | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailRetry, setDetailRetry] = useState(0);
  const [detailReadState, setDetailReadState] = useState<ReturnType<typeof scheduleReadState>>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailRoster, setDetailRoster] = useState<TournamentSignupPublicRoster | null>(null);
  const [detailRosterLoading, setDetailRosterLoading] = useState(false);
  const [detailRosterError, setDetailRosterError] = useState<string | null>(null);
  const [checkout, setCheckout] = useState<(TournamentVivaCheckout & { requestedGroupKey: string | null }) | null>(null);
  const [checkoutLoadError, setCheckoutLoadError] = useState<string | null>(null);
  const [trialEligibility, setTrialEligibility] = useState<(TrialGroupEligibilityDecision & { key: string }) | null>(null);
  const [trialEligibilityRetry, setTrialEligibilityRetry] = useState(0);
  const [subscriptionOffer, setSubscriptionOffer] = useState<{ owner: string | null; show: boolean; noPlans: boolean; unresolved: string[] | null; eventId: string } | null>(null);
  const checkoutSession = useRef<ReturnType<typeof readAuthToken>>(null);
  const [confirmedRegistration, setConfirmedRegistration] = useState<TournamentRegistrationState | null>(null);
  const [discountQuotes, setDiscountQuotes] = useState<GroupScheduleSubscriptionQuote[]>([]);
  const [discountResolvedFor, setDiscountResolvedFor] = useState<string | null>(null);
  const [discountLoading, setDiscountLoading] = useState(false);
  const [discountCheckFailed, setDiscountCheckFailed] = useState(false);
  const [discountError, setDiscountError] = useState<string | null>(null);
  const registrationRequestIdRef = useRef(0);
  const registrationControllerRef = useRef<AbortController | null>(null);
  const [registration, setRegistration] = useState<TournamentRegistrationState | null>(null);
  const [fprResume, setFprResume] = useState<{
    exerciseId: string; bookingId: string; session: string; quote: TournamentSubscriptionDiscountQuote;
  } | null>(null);
  const [registrationLoading, setRegistrationLoading] = useState(false);
  const [pendingVisit, setPendingVisit] = useState<GroupVisit | null>(null);
  const [checkingVisit, setCheckingVisit] = useState(false);
  const [visitRetry, setVisitRetry] = useState(0);
  const [actionLoading, setActionLoading] = useState(false);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [promoInput, setPromoInput] = useState("");
  const [promoLoading, setPromoLoading] = useState(false);
  const [promoError, setPromoError] = useState<string | null>(null);
  const [appliedPromo, setAppliedPromo] = useState<AppliedGroupSchedulePromo | null>(null);
  const promoRequestIdRef = useRef(0);
  const [isGroupSchedulePromoExpanded, setGroupSchedulePromoExpanded] = useState(false);
  const [cancelDialogOpen, setCancelDialogOpen] = useState(false);
  const [cancelBookingId, setCancelBookingId] = useState<string | null>(null);
  const typeFilterRef = useRef<HTMLDivElement | null>(null);
  const typeFilterListboxId = useId();
  const groupSchedulePromoSectionId = useId();
  const spanishTrainingSelected = isSpanishTrainingExercise(selectedDetail);
  const kidsAcademyTrainingSelected = isKidsAcademyTraining(selectedDetail) || isKidsAcademyTraining(checkout?.exercise);
  const expertTrainingSelected = useMemo(
    () => Boolean(selectedDetail && isExpertTraining(selectedDetail)),
    [selectedDetail],
  );
  const proTrainingSelected = useMemo(
    () => Boolean(selectedDetail && isProTraining(selectedDetail)),
    [selectedDetail],
  );
  // Топократы: общие подписки («РА», «Академия», «Дружба») Viva не переносит на клубные
  // направления 6180/6233 и отклоняет запись. Событие остаётся записываемым разовой
  // оплатой; подписка предлагается только клубная «Дружба Топократы», в правилах которой
  // живёт доплата за 1/4 корта. Поэтому при её отсутствии окно ведёт себя как для ПРО.
  const topokratyTrainingSelected = useMemo(
    () => Boolean(selectedDetail && isTopokratyExercise(selectedDetail)),
    [selectedDetail],
  );
  const topokratyClubOwned = Boolean(checkout
    && (checkout.clientSubscriptions ?? []).some((row) => isTopokratyClubPack(row)));
  const topokratyExcluded = topokratyTrainingSelected && !topokratyClubOwned;
  const patriotsTournamentSelected = isGroupScheduleTournament(selectedDetail);
  const groupStart = !patriotsTournamentSelected && selectedDetail?.id === selectedId
    ? selectedDetail.timeFrom : null;
  const groupKey = groupStart ? JSON.stringify([selectedId, groupStart]) : null;
  const closedGroupRef = useRef<string | null>(null);
  const [closedGroupKey, setClosedGroupKey] = useState<string | null>(null);
  const groupStarted = Boolean(groupKey && (closedGroupKey === groupKey || hasGroupTrainingStarted(groupStart)));
  useEffect(() => {
    if (!groupKey || !groupStart || groupStarted) return;
    const delay = Date.parse(groupStart) - Date.now();
    if (!Number.isFinite(delay) || delay > 2147483647) return;
    const timer = window.setTimeout(() => setClosedGroupKey(groupKey), Math.max(0, delay));
    return () => window.clearTimeout(timer);
  }, [groupKey, groupStart, groupStarted]);

  const loadList = useCallback(async (openCalendar = false) => {
    const requestId = ++scheduleRequest.current;
    setScheduleOpen(openCalendar);
    setLoadingList(true);
    setListError(null);
    const result = await apiFetchGroupTrainingsByDate(selectedDate, trainingScope);
    // Both changing dates and opening the calendar supersede unfinished reads.
    if (requestId !== scheduleRequest.current) return;
    setPartialSchedule(Boolean(result.partial));
    if (result.error || !result.data) {
      setItems([]);
      setListError(getErrorMessage(result.error, "Не удалось загрузить расписание."));
      setLoadingList(false);
      return;
    }
    setItems(result.data);
    setLoadingList(false);
  }, [selectedDate, trainingScope]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    const nextOptions = uniqueSorted(items.map(getTrainingTypeFilterLabel));
    if (nextOptions.length === 0) return;
    setTypeFilterOptions((previous) => uniqueSorted([...previous, ...nextOptions]));
  }, [items]);

  useEffect(() => {
    if (!isTypeFilterOpen) return;

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && typeFilterRef.current?.contains(target)) return;
      setTypeFilterOpen(false);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setTypeFilterOpen(false);
      }
    };

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isTypeFilterOpen]);

  useEffect(() => {
    if (!selectedId) {
      setDetailReadState(null);
      setSelectedDetail(null);
      setDetailError(null);
      return;
    }
    const fromList = items.find((item) => item.id === selectedId) ?? null;
    if (fromList) {
      setSelectedDetail(fromList);
      setDetailError(null);
    }

    let cancelled = false;
    setDetailLoading(true);
    setDetailReadState(null);
    setDetailError(null);
    void apiFetchGroupTrainingDetail(selectedId, trainingScope).then((result) => {
      if (cancelled) return;
      setDetailLoading(false);
      if (MATRIX_GROUP) setDetailReadState(scheduleReadState(result));
      if (result.error || !result.data) {
        setSelectedDetail(null);
        setDetailError(getErrorMessage(result.error, "Не удалось открыть тренировку."));
        return;
      }
      admissionRef.current = { detail: result.data, summary: fromList };
      setSelectedDetail(result.data);
    });

    return () => {
      cancelled = true;
      admissionRef.current = null;
    };
  }, [items, selectedId, trainingScope, detailRetry, MATRIX_GROUP]);

  useEffect(() => {
    if (!selectedId) {
      setDetailRoster(null);
      setDetailRosterLoading(false);
      setDetailRosterError(null);
      return;
    }

    const controller = new AbortController();
    setDetailRoster(null);
    setDetailRosterLoading(true);
    setDetailRosterError(null);
    void apiFetchTournamentParticipants(selectedId, {
      auth: false,
      retries: 0,
      signal: controller.signal,
    })
      .then((result) => {
        if (controller.signal.aborted) return;
        setDetailRosterLoading(false);
        if (result.error || !result.data) {
          setDetailRosterError(getErrorMessage(result.error, "Не удалось загрузить состав."));
          return;
        }
        setDetailRoster(normalizeTournamentSignupPublicRoster(result.data));
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setDetailRosterLoading(false);
        setDetailRosterError(error instanceof Error ? error.message : "Не удалось загрузить состав.");
      });

    return () => controller.abort();
  }, [selectedId]);

  const loadRegistrationState = useCallback(async (training: GroupTrainingSummary) => {
    if (!isAuthenticated || isRestoringSession || subscriptionUsageShadowEnabled) return;
    const requestId = ++registrationRequestIdRef.current;
    const openingToken = readAuthToken();
    registrationControllerRef.current?.abort();
    const controller = new AbortController();
    registrationControllerRef.current = controller;
    const reads = startVivaCheckoutReads(training.id, controller.signal);
    const tournament = isGroupScheduleTournament(training);
    const session = tournament ? tournamentPaymentSessionIdentity(readAuthToken()) : null;
    setFprResume(null);
    const prefetch = (!tournament || getLkPilotAssetBase()) && training.status === "AVAILABLE"
      && (tournament || !hasGroupTrainingStarted(training.timeFrom))
      && !training.inBooking && !training.inWaitlist && !isSpanishTrainingExercise(training)
      && !isKidsAcademyTraining(training) && !isTopokratyExercise(training)
      && !training.inReserve;
    setCheckout(null);
    setCheckoutLoadError(null);
    setRegistrationLoading(true);
    setDetailError(null);
    const [registrationResult, checkoutResult] = await Promise.all([
      apiFetchTournamentVivaMyRegistration(training.id, { reads,
        checkTwoHourTournamentPayment: tournament && Date.parse(training.timeTo) - Date.parse(training.timeFrom) === 120 * 60_000,
      }).catch((error) => ({
        data: null,
        error: { status: null, message: error instanceof Error ? error.message : "Не удалось проверить запись" },
        status: null,
      })),
      apiFetchTournamentVivaCheckout(training.id, {
        tournament: training.raw,
        reads,
        ...(prefetch ? { pilotDiscountPreview: {
          kind: tournament ? "TOURNAMENT" : "GROUP_TRAINING",
          signal: controller.signal,
        } } : {}),
      }).catch((error) => ({
        data: null,
        error: { status: null, message: error instanceof Error ? error.message : "Не удалось получить способы записи" },
        status: null,
      })),
    ]);

    if (registrationRequestIdRef.current !== requestId) return;
    if (MATRIX_GROUP && openingToken !== readAuthToken()) {
      setCheckoutLoadError("Профиль изменился. Обновите варианты записи.");
      setRegistrationLoading(false);
      return;
    }
    checkoutSession.current = openingToken;
    const clientId = checkoutResult.data?.profile?.id;
    const existing = registrationResult.data;
    const bookingId = existing?.bookingId;
    if (tournament && session && clientId && bookingId && existing.status === "PAYMENT_PENDING"
      && !canPayTournamentPending(existing)) {
      const quote = await apiFindTournamentFprContinuation(training.id, bookingId, controller.signal).catch(() => null);
      if (registrationRequestIdRef.current !== requestId || controller.signal.aborted) return;
      if (quote && quote.actorClientId === clientId && session === tournamentPaymentSessionIdentity(readAuthToken())) {
        setFprResume({ exerciseId: training.id, bookingId, session, quote });
      }
    }
    const pending = clientId ? pendingGroupVisit(clientId, training.id) : null;
    setPendingVisit(pending);
    setRegistration(pending ? null : registrationResult.data ?? null);
    if (MATRIX_GROUP) setConfirmedRegistration(!pending && registrationResult.status === 200 && !registrationResult.error
      && registrationResult.data?.status === "REGISTERED" ? registrationResult.data : null);
    if (MATRIX_GROUP && clientId && registrationResult.status === 200 && !registrationResult.error
      && registrationResult.data?.status === "REGISTERED" && registrationResult.data.bookingId) {
      markBooking(clientId, training.id, false);
    }
    if (MATRIX_GROUP && clientId && unresolvedBooking(clientId, training.id) && !pending
      && registrationResult.data?.status !== "PAYMENT_PENDING") {
      setCheckout(null);
      setCheckoutLoadError("Запись проверяется. Не оплачивайте повторно. Проверьте запись или обратитесь в клуб.");
    } else if (MATRIX_GROUP && !pending && registrationReadFailed(registrationResult)) {
      setCheckout(null);
      setCheckoutLoadError("Не удалось проверить запись.");
    } else if (checkoutResult.error || !checkoutResult.data || (MATRIX_GROUP && rejectEventCheckout(checkoutResult.data))) {
      setCheckout(null);
      setCheckoutLoadError(getErrorMessage(checkoutResult.error, "Не удалось получить способы записи."));
    } else {
      // Bind the prefetch to the opening card even when Viva omits the start time.
      setCheckout({ ...checkoutResult.data,
        requestedGroupKey: tournament ? null : JSON.stringify([training.id, training.timeFrom]) });
    }
    setRegistrationLoading(false);
  }, [isAuthenticated, isRestoringSession, subscriptionUsageShadowEnabled, MATRIX_GROUP]);

  const resumeTournamentPayment = useCallback(async (training: GroupTrainingSummary) => {
    if (!fprResume || !isAuthenticated || isRestoringSession || subscriptionUsageShadowEnabled
      || actionLoading || registrationLoading || training.id !== selectedId || training.id !== fprResume.exerciseId
      || registration?.status !== "PAYMENT_PENDING" || registration.bookingId !== fprResume.bookingId
      || checkout?.profile?.id !== fprResume.quote.actorClientId) return;
    const requestId = registrationRequestIdRef.current;
    const current = () => registrationRequestIdRef.current === requestId
      && tournamentPaymentSessionIdentity(readAuthToken()) === fprResume.session;
    if (!current()) return;
    setActionLoading(true);
    setDetailError(null);
    try {
      const result = await apiContinueTournamentFprPayment(training.id, fprResume.bookingId, fprResume.quote);
      if (!current()) return;
      if (result.data?.bookingId === fprResume.bookingId && result.data.paymentUrl) {
        window.location.href = result.data.paymentUrl;
        return;
      }
      await loadRegistrationState(training);
    } catch {
      if (current()) setDetailError("Обновите статус исходной записи. Повторно записываться не нужно.");
    } finally {
      setActionLoading(false);
    }
  }, [actionLoading, checkout, fprResume, isAuthenticated, isRestoringSession, loadRegistrationState,
    registration, registrationLoading, selectedId, subscriptionUsageShadowEnabled]);

  // List and detail responses replace the same training object. Only changes to the
  // booking context should restart the authenticated reads and invalidate the quote.
  const registrationKey = selectedDetail && selectedDetail.id === selectedId ? JSON.stringify([
    selectedDetail.id, selectedDetail.studioId, selectedDetail.roomId, selectedDetail.timeFrom,
    selectedDetail.timeTo, selectedDetail.typeId, selectedDetail.directionId, selectedDetail.status,
    selectedDetail.inBooking, selectedDetail.inWaitlist, selectedDetail.inReserve,
    findTournamentSkinPriceLabel(selectedDetail.raw),
    spanishTrainingSelected, isKidsAcademyTraining(selectedDetail), expertTrainingSelected, topokratyTrainingSelected,
  ]) : null;
  const openRegistration = useEffectEvent(() => {
    if (selectedDetail) void loadRegistrationState(selectedDetail);
  });
  useEffect(() => {
    setCheckoutLoadError(null);
    if (!registrationKey || subscriptionUsageShadowEnabled || !isAuthenticated || isRestoringSession) {
      setCheckout(null);
      setRegistration(null);
      setRegistrationLoading(false);
      if (!registrationKey || subscriptionUsageShadowEnabled) setActionMessage(null);
    } else {
      openRegistration();
    }
    return () => {
      registrationRequestIdRef.current += 1;
      registrationControllerRef.current?.abort();
    };
  }, [registrationKey, isAuthenticated, isRestoringSession, subscriptionUsageShadowEnabled, phone]);

  useEffect(() => {
    setDiscountQuotes([]);
    setDiscountResolvedFor(null);
    setDiscountError(null);
    setDiscountCheckFailed(false);
    setDiscountLoading(false);
    if (!isAuthenticated || isRestoringSession || subscriptionUsageShadowEnabled
      || !selectedId || !checkout?.profile?.id || registrationLoading || groupStarted) return;
    if (groupKey && (checkout.exercise.id !== selectedId || checkout.requestedGroupKey !== groupKey)) return;
    const controller = new AbortController();
    const actorId = checkout.profile.id;
    const resolvedFor = `${selectedId}:${actorId}:${patriotsTournamentSelected}`;
    // Topokraty events keep their separate club-product rule. PRO training quotes
    // are requested normally and only the server's confirmed 50% price is shown.
    if (spanishTrainingSelected || kidsAcademyTrainingSelected || topokratyExcluded) {
      setDiscountResolvedFor(resolvedFor);
      return;
    }
    setDiscountLoading(true);
    const fetchDiscounts = patriotsTournamentSelected
      ? apiFetchTournamentSubscriptionDiscounts : apiFetchGroupSubscriptionDiscounts;
    const expectedKind = patriotsTournamentSelected ? "TOURNAMENT" : "GROUP_TRAINING";
    const request = checkout.discountPreview?.kind === expectedKind
      ? checkout.discountPreview.read(controller.signal)
      : patriotsTournamentSelected
        ? fetchDiscounts(selectedId, controller.signal, undefined, actorId)
        : fetchDiscounts(selectedId, controller.signal);
    void request.then(result => {
      if (!result || controller.signal.aborted) return;
      if (groupKey && isStartedGroupPreview(result.error)) {
        closedGroupRef.current = groupKey;
        setClosedGroupKey(groupKey);
        return;
      }
      const quotes = result.data?.quotes;
      if (result.error || !Array.isArray(quotes) || quotes.some(q => !q || !["AVAILABLE", "LIMIT_USED", "UNAVAILABLE"].includes(q.status)) || new Set(quotes.map(q => q?.subscriptionId)).size !== quotes.length) {
        setDiscountCheckFailed(true);
        setDiscountError(result.error?.status === 202 ? result.error.message : "Не удалось проверить скидку по подписке.");
      } else {
        const available = quotes.filter(q => q?.status === "AVAILABLE");
        if (available.some(q => !isGroupScheduleSubscriptionQuote(q, patriotsTournamentSelected, selectedId, actorId)
          || (patriotsTournamentSelected && (
            Date.parse(q.startsAt) !== Date.parse(String(checkout.exercise.timeFrom || checkout.exercise.startsAt || ""))
            || !checkout.oneTimes.some(product => product.source === "one-time"
              && product.id === q.productId && product.cost === q.basePriceMinor)
          )))) {
          setDiscountCheckFailed(true);
          setDiscountError("Не удалось подтвердить стоимость по подписке.");
        } else {
          setDiscountQuotes(quotes);
          if (!available.length && quotes.some(q => q.status === "LIMIT_USED")) setDiscountError("Лимит записей по подписке исчерпан.");
        }
      }
      setDiscountResolvedFor(resolvedFor);
      setDiscountLoading(false);
    }).catch(() => {
      if (controller.signal.aborted) return;
      setDiscountCheckFailed(true);
      setDiscountError("Не удалось проверить скидку по подписке.");
      setDiscountResolvedFor(resolvedFor);
      setDiscountLoading(false);
    });
    return () => controller.abort();
  }, [checkout, selectedId, isAuthenticated, isRestoringSession, subscriptionUsageShadowEnabled, registrationLoading, phone, expertTrainingSelected, spanishTrainingSelected, kidsAcademyTrainingSelected, topokratyExcluded, patriotsTournamentSelected, groupKey, groupStarted]);

  useEffect(() => {
    promoRequestIdRef.current += 1;
    setPromoInput("");
    setPromoError(null);
    setAppliedPromo(null);
    setPromoLoading(false);
    setGroupSchedulePromoExpanded(false);

    return () => {
      promoRequestIdRef.current += 1;
    };
  }, [isAuthenticated, isRestoringSession, phone, selectedId, checkout]);

  useEffect(() => {
    setSubscriptionOffer(null);
    if (!isAuthenticated || isRestoringSession || !selectedId || subscriptionUsageShadowEnabled) return;
    let cancelled = false;
    // Read the owned subscription list, independently of exercise availability or daily usage.
    const session = readAuthToken();
    void apiFetchSubscriptions({ size: 1000, fresh: true }).then(result => {
      if (cancelled || !session || session !== readAuthToken() || result.status !== 200 || result.error || !Array.isArray(result.data?.content)) return;
      const subscriptions = result.data;
      const unresolved = unresolvedPlanIds(subscriptions);
      const offer = {
        owner: phone, eventId: selectedId, unresolved,
        noPlans: unresolved?.length === 0 && subscriptions.content.every(item =>
          ["EXPIRED", "FINISHED", "INACTIVE", "RETURNED", "CANCELLED", "CANCELED"].includes(item.status)),
        show: subscriptions.last === true && !hasGroupTrainingSubscription(subscriptions.content),
      };
      setSubscriptionOffer(offer);
    }).catch(() => { /* Keep this optional offer hidden when ownership cannot be checked. */ });
    return () => { cancelled = true; };
  }, [isAuthenticated, isRestoringSession, phone, selectedId, subscriptionUsageShadowEnabled]);

  const stationFilterOptions = useMemo(
    () => groupStationOptions(items, scope, stationFilter === ALL_FILTER_VALUE ? null : stationFilter),
    [items, scope, stationFilter],
  );
  const linkDirectionIdSet = useMemo(() => new Set(linkDirectionIds), [linkDirectionIds]);
  const isLinkDirectionFilterActive = linkDirectionIdSet.size > 0;
  const linkDirectionNames = useMemo(
    () => (
      isLinkDirectionFilterActive
        ? uniqueSorted(
          items
            .filter((item) => item.directionId != null && linkDirectionIdSet.has(item.directionId))
            .map(getTrainingTypeFilterLabel),
        )
        : []
    ),
    [isLinkDirectionFilterActive, items, linkDirectionIdSet],
  );
  const linkDirectionFilterLabel = linkDirectionLabel
    || linkDirectionNames.join(", ")
    || LINK_DIRECTION_FILTER_FALLBACK_LABEL;
  const visibleTypeFilterOptions = useMemo(
    () => {
      const options = uniqueSorted([...typeFilterOptions, ...selectedTypeFilters]);
      if (!isLinkDirectionFilterActive) return options;
      const presetNames = new Set(linkDirectionNames);
      return options.filter((value) => !presetNames.has(value));
    },
    [isLinkDirectionFilterActive, linkDirectionNames, selectedTypeFilters, typeFilterOptions],
  );
  const selectedTypeFilterSet = useMemo(
    () => new Set(selectedTypeFilters),
    [selectedTypeFilters],
  );
  const typeFilterLabel = isLinkDirectionFilterActive
    ? linkDirectionFilterLabel
    : formatSelectedTypeFilterLabel(selectedTypeFilters);
  const typeFilterTitle = isLinkDirectionFilterActive
    ? linkDirectionFilterLabel
    : selectedTypeFilters.length > 0
      ? selectedTypeFilters.join(", ")
      : TYPE_FILTER_ALL_LABEL;
  const resetLinkDirectionFilter = useCallback(() => {
    setLinkDirectionIds([]);
    setLinkDirectionLabel(null);
  }, []);
  const filteredItems = useMemo(
    () => {
      return items.filter((item) => {
        const typeLabel = getTrainingTypeFilterLabel(item);
        return (
          (selectedTypeFilterSet.size === 0 || selectedTypeFilterSet.has(typeLabel))
          && (!isLinkDirectionFilterActive || (item.directionId != null && linkDirectionIdSet.has(item.directionId)))
          && (stationFilter === ALL_FILTER_VALUE || groupStationName(item) === stationFilter || item.studioId === stationFilter)
        );
      });
    },
    [isLinkDirectionFilterActive, items, linkDirectionIdSet, selectedTypeFilterSet, stationFilter],
  );

  const priceIds = useMemo(() => MATRIX_GROUP && !scope
    ? filteredItems.filter(hasPublicTrainingPrice).map(training => training.id) : [], [MATRIX_GROUP, scope, filteredItems]);
  const { listRef, prices } = useTrainingSchedulePrices(priceIds,
    MATRIX_GROUP && !scope && !subscriptionUsageShadowEnabled && !selectedId && !loadingList && !listError);
  const selectedTraining = selectedDetail;
  const discountContextKey = `${selectedId}:${checkout?.profile?.id}:${patriotsTournamentSelected}`;
  const discountPending = Boolean(checkout && !spanishTrainingSelected && !kidsAcademyTrainingSelected && !topokratyExcluded
    && (discountLoading || discountResolvedFor !== discountContextKey));
  const currentQuotes = !spanishTrainingSelected && !kidsAcademyTrainingSelected && discountResolvedFor === discountContextKey ? discountQuotes : [];
  const currentDiscountQuotes = currentQuotes.filter(row => row.status === "AVAILABLE");
  const orbitIds = orbitEventInstanceIds(currentQuotes, checkout?.clientSubscriptions);
  useEffect(() => {
    if (!subscriptionOffer?.unresolved?.length || subscriptionOffer.eventId !== selectedId
      || subscriptionOffer.owner !== phone || discountPending || discountError || !checkout
      || checkout.exercise.id !== selectedId || discountResolvedFor !== discountContextKey
      || !canCompareRa(checkout, discountQuotes)) return;
    const ids = remainingPlanIds(subscriptionOffer.unresolved, discountQuotes.filter(q => q.status === "AVAILABLE"));
    if (!ids?.length) return;
    let cancelled = false;
    const current = () => !cancelled && checkoutSession.current === readAuthToken();
    void resolveNonRaNames(ids, current).then(resolved => {
      if (resolved && current()) setSubscriptionOffer(previous => previous === subscriptionOffer
        ? { ...previous, unresolved: previous.unresolved?.filter(id => !ids.includes(id)) ?? null } : previous);
    }).catch(() => { /* Never assume an unknown plan is unrelated. */ });
    return () => { cancelled = true; };
  }, [subscriptionOffer, selectedId, phone, discountPending, discountError, checkout, discountResolvedFor, discountContextKey, discountQuotes]);
  const unavailableIds = new Set(currentQuotes.filter(row => row.status !== "AVAILABLE")
    .map(row => row.subscriptionId));
  const awaitingVisit = pendingVisit?.exerciseId === selectedId && pendingVisit?.clientId === checkout?.profile?.id
    && isAuthenticated && !isRestoringSession && !subscriptionUsageShadowEnabled && !registrationLoading;
  useEffect(() => {
    if (!pendingVisit || !awaitingVisit) return;
    const controller = new AbortController();
    const requestId = registrationRequestIdRef.current;
    let timer: ReturnType<typeof setTimeout>;
    const budget = setTimeout(() => {
      controller.abort();
      setCheckingVisit(false);
    }, 15_000);
    setCheckingVisit(true);
    const check = async (attempt: number) => {
      const confirmed = await apiReadGroupVisit(pendingVisit, controller.signal).catch(() => null);
      if (controller.signal.aborted || registrationRequestIdRef.current !== requestId) return;
      if (confirmed) {
        forgetGroupVisit(pendingVisit);
        if (MATRIX_GROUP) markBooking(pendingVisit.clientId, pendingVisit.exerciseId, false);
        setRegistration(confirmed);
        setPendingVisit(null);
        setCheckingVisit(false);
        return;
      }
      const delay = [1200, 2200, 3500][attempt];
      if (delay) timer = setTimeout(() => void check(attempt + 1), delay);
      else {
        clearTimeout(budget);
        setCheckingVisit(false);
      }
    };
    void check(0);
    return () => {
      clearTimeout(budget);
      clearTimeout(timer);
      controller.abort();
    };
  }, [awaitingVisit, pendingVisit, visitRetry, phone, MATRIX_GROUP]);

  const isRegistered = Boolean(registration && registration.status !== "NONE");
  const canCancel = Boolean(registration?.canCancel && registration.status !== "NONE");
  const ownedOneTimes = checkout?.purchasedProducts.filter(product => product.source === "client-one-time") ?? [];
  const requiresTrialEligibility = TRIAL_GROUP_CHECKOUT_ENABLED && isTrialGroupTraining(selectedTraining);
  const trialEligibilityKey = requiresTrialEligibility && selectedId && checkout?.profile?.id
    && checkout.exercise.id === selectedId && !isRegistered && !registrationLoading
    ? `${checkout.profile.id}:${selectedId}` : null;
  const currentTrialEligibility = trialEligibility?.key === trialEligibilityKey ? trialEligibility : null;
  const trialBookingBlocked = requiresTrialEligibility
    && (!trialEligibilityKey || currentTrialEligibility?.status !== "allowed");

  useEffect(() => {
    if (!isAuthenticated || isRestoringSession || subscriptionUsageShadowEnabled || !trialEligibilityKey || !selectedId) return;
    let cancelled = false;
    setTrialEligibility(null);
    void apiCheckTrialGroupEligibility(selectedId).then((result) => {
      if (!cancelled) setTrialEligibility({ key: trialEligibilityKey, ...resolveTrialGroupEligibilityCheck(result) });
    }).catch(() => {
      if (!cancelled) setTrialEligibility({ key: trialEligibilityKey,
        ...resolveTrialGroupEligibilityCheck({ data: null, error: {}, status: null }) });
    });
    return () => { cancelled = true; };
  }, [isAuthenticated, isRestoringSession, selectedId, subscriptionUsageShadowEnabled, trialEligibilityKey, trialEligibilityRetry]);
  // Expert sells only the one-time tariff. Owned Energy visits are separate from RA/Academy discounts.
  const purchasableProducts = !checkout
    ? []
    : spanishTrainingSelected || expertTrainingSelected || topokratyExcluded ? checkout.oneTimes : [...checkout.oneTimes, ...checkout.subscriptions];
  // Owned subscriptions stay bookable on their own terms when the price check proves no
  // managed discount for them (a plan sold before the LK1 rule is quoted at zero percent).
  const ownedSubscriptions = checkout && !spanishTrainingSelected && !topokratyExcluded
    ? (expertTrainingSelected
      ? getExpertEnergyPacks(checkout)
      : getGroupScheduleOwnedSubscriptions(checkout.clientSubscriptions, discountPending ? null : currentDiscountQuotes))
        .filter(item => !orbitIds.has(item.id))
        .filter(item => !MATRIX_GROUP || patriotsTournamentSelected || (
          !unavailableIds.has(item.id) && !currentDiscountQuotes.some(row =>
            row.subscriptionId === item.id && isPartialSubscriptionEventDiscountQuote(row))
        ))
        // A PRO quote is only promised for the owner-named RA-family products.
        // The preview omits other plans without an UNAVAILABLE row, so without
        // this filter an owned Academy row would look like an out-of-contour
        // subscription and fail only at booking (409).
        .filter(item => !proTrainingSelected || isProTrainingSubscriptionProduct(item)
          || getProEnergyPackName(item) !== null)
    : [];
  const isGamePlusTrainerDetail = selectedTraining ? isGamePlusTrainerSummary(selectedTraining) : false;
  const detailDescription = selectedTraining
    ? isGamePlusTrainerDetail
      ? buildGamePlusTrainerDescription(selectedTraining)
      : buildGroupTrainingDescription(selectedTraining)
    : null;
  const shouldShowSubscriptionPurchaseLink = Boolean(checkout && !spanishTrainingSelected && !kidsAcademyTrainingSelected && !expertTrainingSelected && !topokratyExcluded
    && selectedTraining?.directionId !== 6538
    && subscriptionOffer?.owner === phone
    && subscriptionOffer?.show && !discountPending
    && !hasGroupTrainingSubscriptionEvidence(checkout.clientSubscriptions, currentDiscountQuotes));
  const showRaOffer = Boolean(subscriptionOffer && subscriptionOffer.owner === phone
    && remainingPlanIds(subscriptionOffer.unresolved, currentDiscountQuotes)?.length === 0
    && !spanishTrainingSelected && !kidsAcademyTrainingSelected && !expertTrainingSelected && !topokratyExcluded
    && selectedTraining?.directionId !== 6538 && !discountPending
    && subscriptionOffer.eventId === selectedId && checkout?.exercise.id === selectedId
    && registration?.status === "NONE" && registration.canRegister === true
    && selectedTraining?.status === "AVAILABLE" && selectedTraining.id === selectedId
    && !isTrialGroupTraining(selectedTraining) && !topokratyTrainingSelected && !selectedTraining.inReserve
    && !discountError && !appliedPromo && canCompareRa(checkout, currentQuotes));
  const hasDiscount = checkout && selectedTraining && purchasableProducts.some(product => {
    const promo = getAppliedGroupSchedulePromoPreview(appliedPromo, product, {
      exerciseId: selectedTraining.id, clientId: checkout.profile?.id,
    });
    const quote = matchGroupScheduleSubscriptionDiscount(
      currentDiscountQuotes, product, patriotsTournamentSelected, selectedTraining.directionId,
    );
    return promo || (quote && quote.amountMinor !== null && quote.amountMinor < quote.basePriceMinor);
  });
  const shouldShowGroupSchedulePromoSection = Boolean(checkout && checkout.oneTimes.some(isGroupSchedulePromoProduct));
  const priceLoadFailed = Boolean(checkoutLoadError || (checkout && checkout.exercise.id === selectedId
    && (checkout.tariffErrors?.length ?? 0) > 0));
  const pricePanel = useBookingPriceTiming("training",
    isAuthenticated && !isRestoringSession && !subscriptionUsageShadowEnabled ? selectedId : null,
    checkout && checkout.exercise.id === selectedId ? checkout.profile?.id || null : null,
    !selectedTraining || patriotsTournamentSelected || selectedTraining.id !== selectedId
      || registrationLoading || detailLoading ? null : priceLoadFailed ? "error"
      : checkout?.exercise.id !== selectedId || discountPending ? null : discountError ? "error" : "ready",
  );
  const shouldExitInitialDetail = Boolean(returnToFindGame && initialExerciseId && selectedId === initialExerciseId);

  const previewSubscriptionDiscount = useCallback(async (training: GroupTrainingSummary) => {
    await subscriptionUsageShadowPreview({
      action: isGroupScheduleTournament(training) ? "BOOK_TOURNAMENT" : "BOOK_GROUP_TRAINING",
      target: { targetKind: "EVENT_AGGREGATE", eventId: training.id },
    });
  }, [subscriptionUsageShadowPreview]);

  const handleBackClick = useCallback(() => {
    if (!selectedId) {
      onBack();
      return;
    }
    if (shouldExitInitialDetail) {
      onBack();
      return;
    }
    setSelectedId(null);
  }, [onBack, selectedId, shouldExitInitialDetail]);

  const applyPromoCode = useCallback(async (
    training: GroupTrainingSummary,
    activeCheckout: TournamentVivaCheckout,
    inMatrix = false,
  ) => {
    if (subscriptionUsageShadowEnabled) {
      subscriptionUsageShadowReject("DEV-shadow не вызывает проверку промокода или Viva");
      return;
    }
    const code = normalizeGroupSchedulePromoCode(promoInput);
    if (!code) {
      setPromoError("Введите промокод.");
      setAppliedPromo(null);
      return;
    }
    if (!activeCheckout.profile?.phone || !activeCheckout.profile.id) {
      setPromoError("Не удалось получить телефон профиля Viva.");
      setAppliedPromo(null);
      return;
    }

    const promoProducts = activeCheckout.oneTimes.filter(isGroupSchedulePromoProduct);
    if (promoProducts.length === 0) {
      setPromoError("Для этой тренировки нет разовой услуги, доступной по промокоду.");
      setAppliedPromo(null);
      return;
    }

    setPromoLoading(true);
    setPromoError(null);
    setAppliedPromo(null);
    setPromoInput(code);
    const requestId = ++promoRequestIdRef.current;

    const previewResults = await Promise.all(promoProducts.map(async (product) => ({
      product,
      result: await apiPreviewTournamentVivaTransaction({
        exerciseId: training.id,
        studioId: activeCheckout.studioId,
        clientPhone: activeCheckout.profile?.phone || "",
        clientId: activeCheckout.profile?.id,
        profile: activeCheckout.profile,
        product,
        exercise: activeCheckout.exercise,
        tournament: training.raw,
        promoCode: code,
      }).catch(() => ({
        data: null,
        error: { status: null, message: "Не удалось проверить промокод. Повторите попытку." },
        status: null,
      })),
    })));
    if (promoRequestIdRef.current !== requestId) return;

    const previewsByProductId = Object.fromEntries(previewResults.flatMap(({ product, result }) => (
      result.data && !result.error && isGroupSchedulePromoPreviewApplicable(result.data, inMatrix ? product.cost : undefined)
        ? [[product.id, result.data] as const]
        : []
    )));
    setPromoLoading(false);

    if (Object.keys(previewsByProductId).length === 0) {
      const firstError = previewResults.find(({ result }) => result.error)?.result.error;
      setPromoError(getErrorMessage(
        firstError,
        "Промокод не подходит этому клиенту или выбранной тренировке.",
      ));
      return;
    }

    setAppliedPromo({
      code,
      exerciseId: training.id,
      clientId: activeCheckout.profile.id,
      previewsByProductId,
    });
  }, [promoInput, subscriptionUsageShadowEnabled, subscriptionUsageShadowReject]);

  const completeRegistration = useCallback(async (
    training: GroupTrainingSummary,
    activeCheckout: TournamentVivaCheckout,
    product: TournamentVivaProduct,
    promoCode?: string | null,
  ) => {
    if (subscriptionUsageShadowEnabled) {
      await previewSubscriptionDiscount(training);
      return;
    }
    if (!activeCheckout.profile?.phone) {
      setDetailError("Не удалось получить телефон профиля Viva.");
      return;
    }
    if (training.id !== selectedId || activeCheckout.exercise.id !== training.id) {
      setDetailError("Тренировка изменилась. Дождитесь обновления вариантов записи.");
      return;
    }
    // A server refusal can arrive during the level check even when the device clock lags.
    const pastStart = () => groupKey && (closedGroupRef.current === groupKey || hasGroupTrainingStarted(training.timeFrom));
    if (groupStarted || pastStart()) return;
    if (TRIAL_GROUP_CHECKOUT_ENABLED && isTrialGroupTraining(training)
      && (trialBookingBlocked || trialEligibilityKey !== `${activeCheckout.profile.id}:${training.id}`)) {
      setDetailError(currentTrialEligibility?.message || "Дождитесь проверки возможности пробной тренировки.");
      return;
    }

    const requestId = registrationRequestIdRef.current;
    // A fast quote may arrive before the full event restrictions. Only the current
    // detail can authorize an attempt, including while the CUP profile is loading.
    const admission = admissionRef.current;
    if (!admission || admission.detail !== training) return;
    const event = { details: training, raw: admission.summary, exercise: activeCheckout.exercise };
    const session = readAuthToken();
    if (MATRIX_GROUP && checkoutSession.current !== session) {
      setCheckout(null);
      setCheckoutLoadError("Профиль изменился. Обновите варианты записи.");
      return;
    }
    if (!await checkLevel(event, activeCheckout.profile.id) || (MATRIX_GROUP && session !== readAuthToken())) return;
    if (admissionRef.current !== admission || registrationRequestIdRef.current !== requestId || pastStart()) return;

    const clientId = activeCheckout.profile.id;
    if (MATRIX_GROUP && unresolvedBooking(clientId, training.id)) {
      setCheckout(null);
      setCheckoutLoadError("Проверьте предыдущую запись. Не оплачивайте повторно.");
      return;
    }
    const existing = pendingGroupVisit(clientId, training.id);
    if (existing) {
      setPendingVisit(existing);
      return;
    }
    const groupVisitReadback = product.source === "client-subscription" && !isGroupScheduleTournament(training)
      && !product.tournamentDiscountQuote && (
        (!product.lk1MoneyDiscountCandidate && !product.groupDiscountQuote)
        || (MATRIX_GROUP && product.groupDiscountQuote?.kind === "GROUP_TRAINING_SUBSCRIPTION_DISCOUNT_V1"
          && product.groupDiscountQuote.discountPercent === 100 && product.groupDiscountQuote.amountMinor === 0)
      );
    // A remounted card may offer a different payment method while the first request is in flight.
    if (!beginGroupVisit(clientId, training.id)) return;
    setActionLoading(true);
    setDetailError(null);
    setActionMessage(null);
    let result;
    try {
      const returnUrls = buildPaymentReturnUrls(training);
      if (MATRIX_GROUP) markBooking(clientId, training.id, true);
      result = await apiCreateTournamentVivaTransaction({
        groupVisitReadback,
        exerciseId: training.id,
        studioId: activeCheckout.studioId,
        clientPhone: activeCheckout.profile.phone,
        clientId,
        profile: activeCheckout.profile,
        product,
        exercise: activeCheckout.exercise,
        tournament: training.raw,
        promoCode: promoCode || null,
        successUrl: returnUrls.successUrl,
        failUrl: returnUrls.failUrl,
      });
      if (MATRIX_GROUP) {
        const unknown = uncertainBooking(result);
        // A confirmed free booking can precede Viva's registration list. Keep
        // all methods locked until the authenticated read sees the visit.
        const awaitingFreeRead = groupVisitReadback && product.groupDiscountQuote != null
          && Boolean(result.data?.bookingId || result.pendingVisit);
        markBooking(clientId, training.id, unknown || awaitingFreeRead);
        if (registrationRequestIdRef.current !== requestId || session !== readAuthToken()) return;
        if (unknown) {
          setCheckout(null);
          setCheckoutLoadError("Запись проверяется. Не оплачивайте повторно. Проверьте запись или обратитесь в клуб.");
          return;
        }
      }
      if (result.pendingVisit) {
        rememberGroupVisit(result.pendingVisit);
        setPendingVisit(result.pendingVisit);
        return;
      }
    } finally {
      endGroupVisit(clientId, training.id);
      setActionLoading(false);
    }
    if ((groupVisitReadback || product.tournamentDiscountQuote?.fprV5QuoteDigest) && registrationRequestIdRef.current !== requestId) return;
    if (result.status === 202 && product.tournamentDiscountQuote?.fprV5QuoteDigest && !result.data) {
      await loadRegistrationState(training);
      return;
    }
    if (result.error || !result.data) {
      setDetailError(getErrorMessage(result.error, "Не удалось создать запись."));
      return;
    }
    if (result.data.paymentUrl) {
      window.location.href = result.data.paymentUrl;
      return;
    }

    setActionMessage("Запись создана.");
    setRegistration({
      status: "REGISTERED",
      bookingId: result.data.bookingId,
      placeNumber: null,
      waitlistNumber: null,
      canRegister: false,
      canCancel: true,
      message: null,
      paymentUrl: null,
      paymentExpiresAt: null,
    });
    await loadRegistrationState(training);
    await loadList();
  }, [
    MATRIX_GROUP,
    checkLevel,
    groupStarted,
    groupKey,
    loadList,
    loadRegistrationState,
    previewSubscriptionDiscount,
    selectedId,
    subscriptionUsageShadowEnabled,
    trialBookingBlocked,
    trialEligibilityKey,
    currentTrialEligibility,
  ]);

  const openCancelDialog = useCallback(async () => {
    if (!selectedTraining) return;
    if (subscriptionUsageShadowEnabled) {
      subscriptionUsageShadowReject("DEV-shadow не изменяет существующие записи");
      return;
    }
    setActionLoading(true);
    setDetailError(null);
    const result = await apiResolveTournamentVivaRegistrationBookingId(
      selectedTraining.id,
      registration?.bookingId,
      { placeNumber: registration?.placeNumber },
    );
    setActionLoading(false);
    if (result.error || !result.data) {
      setDetailError(getErrorMessage(result.error, "Не удалось найти запись для отмены."));
      return;
    }
    setCancelBookingId(result.data);
    setCancelDialogOpen(true);
  }, [
    registration?.bookingId,
    registration?.placeNumber,
    selectedTraining,
    subscriptionUsageShadowEnabled,
    subscriptionUsageShadowReject,
  ]);

  const cancelRegistration = useCallback(async (
    action: BookingCancellationAction,
  ) => {
    if (!selectedTraining) {
      return { ok: false, message: "Тренировка не выбрана." };
    }
    if (subscriptionUsageShadowEnabled) {
      return { ok: false, message: "DEV-shadow не изменяет существующие записи." };
    }
    setActionLoading(true);
    setDetailError(null);
    setActionMessage(null);
    const result = await apiCancelTournamentVivaRegistration(
      selectedTraining.id,
      cancelBookingId || registration?.bookingId,
      {
        placeNumber: registration?.placeNumber,
        refundMethod: action.refundMethod,
      },
    );
    setActionLoading(false);
    if (result.error) {
      return { ok: false, message: getErrorMessage(result.error, "Не удалось отменить запись.") };
    }
    const message = result.data?.message || action.successMessage || "Запись отменена.";
    setActionMessage(message);
    setRegistration(result.data ?? null);
    await loadRegistrationState(selectedTraining);
    await loadList();
    return { ok: true, message };
  }, [
    cancelBookingId,
    loadList,
    loadRegistrationState,
    registration?.bookingId,
    registration?.placeNumber,
    selectedTraining,
    subscriptionUsageShadowEnabled,
  ]);

  if (MATRIX_GROUP && !scope && !subscriptionUsageShadowEnabled && !actionLoading && !actionMessage
    && !cancelDialogOpen && !pendingVisit) {
    if (!selectedId && !scheduleOpen && !items.length && (loadingList || listError)) {
      return <MatrixScheduleState state={loadingList ? "loading" : "error"}
        onSchedule={() => void loadList(true)} onRetry={() => void loadList()} />;
    }
    if (selectedId && !selectedTraining && !registrationLoading && !registration) {
      const state = detailLoading ? "loading" : detailReadState;
      if (state) return <MatrixScheduleState state={state} onSchedule={() => {
        if (!shouldExitInitialDetail) void loadList(true);
        handleBackClick();
      }} onRetry={() => setDetailRetry(value => value + 1)} />;
    }
  }
  const guestTraining = MATRIX_GROUP && !scope && !isAuthenticated && !isRestoringSession
    && !subscriptionUsageShadowEnabled && !pendingVisit
    && !registration && !registrationLoading && !actionLoading && !cancelDialogOpen && !detailLoading
    && selectedTraining && selectedTraining.id === selectedId && selectedTraining.status === "AVAILABLE"
    && !selectedTraining.inBooking && !selectedTraining.inWaitlist && !selectedTraining.inReserve
    && hasPublicTrainingPrice(selectedTraining) && Date.parse(selectedTraining.timeTo) > Date.parse(selectedTraining.timeFrom)
    ? selectedTraining : null;
  const matrixFull = MATRIX_GROUP && selectedTraining && selectedTraining.id === selectedId
    && fullEvent(selectedTraining.status, selectedTraining.clientsCount, selectedTraining.maxClientsCount, registration)
    && !spanishTrainingSelected && !kidsAcademyTrainingSelected && !topokratyTrainingSelected && !patriotsTournamentSelected
    && !expertTrainingSelected && !isTrialGroupTraining(selectedTraining) && selectedTraining.directionId !== 6538
    && selectedTraining.spotsLeft === 0 && !selectedTraining.inBooking && !selectedTraining.inWaitlist && !selectedTraining.inReserve
    && isAuthenticated && !isRestoringSession && !subscriptionUsageShadowEnabled && !registrationLoading && !detailLoading
    && !trialBookingBlocked && !awaitingVisit && !actionLoading && !promoLoading
    && checkout?.exercise.id === selectedTraining.id && !!checkout.profile?.id;
  const matrixRegistered = MATRIX_GROUP && selectedTraining && selectedTraining.id === selectedId
    && !scope && !subscriptionUsageShadowEnabled && isAuthenticated && !isRestoringSession
    && !registrationLoading && !detailLoading && !awaitingVisit && !pendingVisit
    && !selectedTraining.inWaitlist && !selectedTraining.inReserve
    && checkout?.exercise.id === selectedId && !!checkout.profile?.id && !checkout.tariffErrors?.length
    && registeredEvent(registration, confirmedRegistration) && canCancel
    && Date.parse(selectedTraining.timeTo) > Date.parse(selectedTraining.timeFrom);
  const renderPromoSection = (inMatrix: boolean) => selectedTraining && checkout && shouldShowGroupSchedulePromoSection && (
    <>
      <button
        type="button"
        className="group-schedule-promo-trigger"
        onClick={() => setGroupSchedulePromoExpanded((current) => !current)}
        aria-expanded={isGroupSchedulePromoExpanded}
        aria-controls={groupSchedulePromoSectionId}
      >
        {GROUP_SCHEDULE_PROMO_TRIGGER_TEXT}
      </button>
      <div
        className="group-schedule-promo-section"
        id={groupSchedulePromoSectionId}
        hidden={!isGroupSchedulePromoExpanded}
        aria-hidden={!isGroupSchedulePromoExpanded}
      >
        <div className="group-schedule-promo" aria-label="Промокод">
          <label className="group-schedule-promo-label" htmlFor="group-schedule-promo-code">
            Промокод
          </label>
          <div className="group-schedule-promo-controls">
            <input
              id="group-schedule-promo-code"
              className="group-schedule-promo-input"
              type="text"
              inputMode="text"
              autoComplete="off"
              value={promoInput}
              placeholder="Введите промокод"
              onChange={(event) => {
                setPromoInput(event.target.value);
                setPromoError(null);
                setAppliedPromo(null);
              }}
              disabled={promoLoading || actionLoading}
            />
            <button
              className="group-schedule-promo-apply"
              type="button"
              onClick={() => void applyPromoCode(selectedTraining, checkout, inMatrix)}
              disabled={promoLoading || actionLoading || !promoInput.trim()}
            >
              {promoLoading ? "Проверяем..." : "Применить"}
            </button>
          </div>
          {promoError && <div className="group-schedule-promo-error" role="alert">{promoError}</div>}
          {appliedPromo && (
            <div className="group-schedule-promo-success" role="status">
              {inMatrix ? "Viva подтвердила цену по промокоду. Выберите способ записи выше." : "Промокод применён. Viva подтвердила специальную цену."}
              {!inMatrix && checkout.oneTimes.map(product => {
                const preview = getAppliedGroupSchedulePromoPreview(appliedPromo, product, {
                  exerciseId: selectedTraining.id,
                  clientId: checkout.profile?.id,
                });
                if (!preview) return null;
                return (
                  <button
                    key={product.id}
                    type="button"
                    className="tournament-signup-payment-option"
                    onClick={() => void completeRegistration(selectedTraining, checkout, product, appliedPromo.code)}
                    disabled={actionLoading || promoLoading}
                  >
                    <span>{product.name}</span>
                    <strong>{preview.toPayMinor === 0
                      ? "Записаться бесплатно"
                      : `Записаться за ${formatMoneyMinor(preview.toPayMinor)}`}</strong>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </>
  );

  const matrixPanel = matrixRegistered ? (
    <RegisteredBooking service="training" eventKey={selectedTraining.id} eventName={selectedTraining.title}
      durationMinutes={(Date.parse(selectedTraining.timeTo) - Date.parse(selectedTraining.timeFrom)) / 60000}
      disabled={actionLoading || cancelDialogOpen} onCancel={() => void openCancelDialog()} onSchedule={handleBackClick} />
  ) : matrixFull ? (
    <FullBooking service="training" eventKey={selectedTraining.id}
      durationMinutes={(Date.parse(selectedTraining.timeTo) - Date.parse(selectedTraining.timeFrom)) / 60000}
      amountMinor={fullEventPrice(checkout, selectedTraining.id)} onSchedule={() => {
        if (!shouldExitInitialDetail) void loadList(true);
        handleBackClick();
      }} />
  ) : MATRIX_GROUP && selectedTraining && checkout?.profile?.id && isAuthenticated
    && !isRestoringSession && !subscriptionUsageShadowEnabled && !registrationLoading && !detailLoading
    && registration?.status === "NONE" && registration.canRegister === true && !trialBookingBlocked && !awaitingVisit
    && !selectedTraining.inBooking && !selectedTraining.inWaitlist && !selectedTraining.inReserve && selectedTraining.directionId !== 6538
    && !priceLoadFailed && !discountPending && !discountError
    && !spanishTrainingSelected && !kidsAcademyTrainingSelected && !topokratyTrainingSelected
    && !patriotsTournamentSelected && !expertTrainingSelected && !isTrialGroupTraining(selectedTraining)
    && !ownedOneTimes.length && !checkout.customPricing
    && selectedTraining.status === "AVAILABLE" && selectedTraining.id === selectedId
    && checkout.exercise.id === selectedId
    ? groupEventPanel({
      eventName: selectedTraining.title, promoForm: renderPromoSection(true),
      payment: {
        checkout, eventKey: selectedTraining.id, directionId: selectedTraining.directionId, startsAt: selectedTraining.timeFrom,
        durationMinutes: (Date.parse(selectedTraining.timeTo) - Date.parse(selectedTraining.timeFrom)) / 60000,
        products: purchasableProducts, owned: ownedSubscriptions, discounts: currentDiscountQuotes, unavailableIds, promo: appliedPromo,
        compareRa: showRaOffer,
        openOffer: showRaOffer || (shouldShowSubscriptionPurchaseLink && subscriptionOffer?.noPlans)
          ? kind => {
            if (checkoutSession.current !== readAuthToken()) {
              setDetailError("Обновите страницу для проверки подписок.");
              return;
            }
            if (!navigateToExternalUrl(kind === "residency" ? GROUP_RESIDENCY_URL : eventSubscriptionUrl(checkout, selectedTraining.id))) {
              setDetailError("Не удалось открыть страницу оформления. Попробуйте снова.");
            }
          } : undefined,
        register: (product, code) => completeRegistration(selectedTraining, checkout, product, code),
      },
      eventDetails: { date: selectedTraining.date, time: selectedTraining.timeLabel, station: selectedTraining.studioName,
        court: selectedTraining.roomName, location: [selectedTraining.studioName, selectedTraining.studioAddress, selectedTraining.roomName].filter(Boolean).join(" · ") },
      disabled: actionLoading || promoLoading, onSchedule: handleBackClick,
    }) : null;

  return (
    <div data-matrix-route={MATRIX_GROUP ? "GROUP" : undefined} className={`group-schedule-page tournament-signup-page${selectedId ? " group-schedule-page--detail" : ""}`}>
      {MATRIX_GROUP && <BookingSkin />}
      {levelOnboardingDialog}
      <header className="tournament-signup-header">
        <button
          className="page-back"
          onClick={handleBackClick}
          type="button"
        >
          ← Назад
        </button>
        {!selectedId && (
          <div className="tournament-signup-header-title">
            <div className="page-title">Групповые тренировки</div>
          </div>
        )}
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
                    type="button"
                    onClick={() => {
                      setDateIndex(index);
                      setSelectedId(null);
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
            <div className="tournament-signup-filter group-schedule-type-filter" ref={typeFilterRef}>
              <span>Тип</span>
              <button
                type="button"
                className="group-schedule-type-filter-trigger"
                aria-haspopup="listbox"
                aria-expanded={isTypeFilterOpen}
                aria-controls={typeFilterListboxId}
                title={typeFilterTitle}
                onClick={() => setTypeFilterOpen((isOpen) => !isOpen)}
              >
                <span className="group-schedule-type-filter-value">{typeFilterLabel}</span>
                <ChevronDownIcon className={`group-schedule-type-filter-chevron${isTypeFilterOpen ? " is-open" : ""}`} />
              </button>

              {isTypeFilterOpen && (
                <div
                  className="group-schedule-type-filter-menu"
                  id={typeFilterListboxId}
                  role="listbox"
                  aria-multiselectable="true"
                >
                  <button
                    type="button"
                    className={`group-schedule-type-filter-option${selectedTypeFilters.length === 0 && !isLinkDirectionFilterActive ? " is-selected" : ""}`}
                    role="option"
                    aria-selected={selectedTypeFilters.length === 0 && !isLinkDirectionFilterActive}
                    onClick={() => {
                      resetLinkDirectionFilter();
                      setSelectedTypeFilters([]);
                    }}
                  >
                    <span className="group-schedule-type-filter-check" aria-hidden="true">
                      {selectedTypeFilters.length === 0 && !isLinkDirectionFilterActive ? "✓" : ""}
                    </span>
                    <span>{TYPE_FILTER_ALL_LABEL}</span>
                  </button>
                  {isLinkDirectionFilterActive && (
                    <button
                      type="button"
                      className="group-schedule-type-filter-option is-selected"
                      role="option"
                      aria-selected={true}
                      onClick={() => {
                        resetLinkDirectionFilter();
                        setSelectedTypeFilters([]);
                      }}
                    >
                      <span className="group-schedule-type-filter-check" aria-hidden="true">✓</span>
                      <span>{linkDirectionFilterLabel}</span>
                    </button>
                  )}
                  {visibleTypeFilterOptions.length === 0 ? (
                    <div className="group-schedule-type-filter-empty">Направления не найдены</div>
                  ) : visibleTypeFilterOptions.map((value) => (
                    <button
                      key={value}
                      type="button"
                      className={`group-schedule-type-filter-option${selectedTypeFilterSet.has(value) ? " is-selected" : ""}`}
                      role="option"
                      aria-selected={selectedTypeFilterSet.has(value)}
                      onClick={() => {
                        resetLinkDirectionFilter();
                        setSelectedTypeFilters((previous) => (
                          previous.includes(value)
                            ? previous.filter((item) => item !== value)
                            : uniqueSorted([...previous, value])
                        ));
                      }}
                    >
                      <span className="group-schedule-type-filter-check" aria-hidden="true">
                        {selectedTypeFilterSet.has(value) ? "✓" : ""}
                      </span>
                      <span>{value}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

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
              onClick={() => void loadList()}
              disabled={loadingList}
              aria-label="Обновить расписание"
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

          {loadingList && <div className="tournament-signup-muted">Загрузка...</div>}
          {!loadingList && listError && <div className="tournament-signup-error">{listError}</div>}
          {!loadingList && !listError && partialSchedule && (
            <div className="tournament-signup-muted" role="status">Часть расписания не загрузилась. Обновите расписание.</div>
          )}
          {!loadingList && !listError && !partialSchedule && items.length === 0 && (
            <div className="tournament-signup-muted">На выбранную дату тренировок нет</div>
          )}
          {!loadingList && !listError && !partialSchedule && items.length > 0 && filteredItems.length === 0 && (
            <div className="tournament-signup-muted">По выбранным фильтрам тренировок нет</div>
          )}

          <div ref={listRef} className="tournament-signup-list group-schedule-list">
            {!loadingList && filteredItems.map((training) => (
              <CommunityTournamentCard
                key={training.id}
                card={toTrainingCard(training, prices?.get(training.id))}
                trainingId={MATRIX_GROUP && !scope ? training.id : undefined}
                variant="groupSchedule"
                onOpen={() => {
                  setDetailLoading(true);
                  setSelectedId(training.id);
                  setSelectedDetail(training);
                  setDetailError(null);
                  setActionMessage(null);
                }}
              />
            ))}
          </div>
        </section>
      )}

      {selectedId && (
        <section className="tournament-signup-section tournament-signup-detail group-schedule-detail group-schedule-detail--trainer">
          {detailLoading && <div className="tournament-signup-muted">Загрузка тренировки...</div>}
          {!detailLoading && detailError && <div className="tournament-signup-error">{detailError}</div>}
          {!detailLoading && !selectedTraining && !detailError && (
            <div className="tournament-signup-muted">Тренировка не найдена</div>
          )}
          {selectedTraining && (
            <>
              <div className="details-card group-schedule-details-card group-schedule-details-card--trainer">
                <GroupTrainingInfo training={selectedTraining} matrix={MATRIX_GROUP && !scope} />

                {detailDescription && (
                  <div className="group-schedule-trainer-description">
                    <strong>{detailDescription.heading}</strong>
                    {detailDescription.lead && <p>{detailDescription.lead}</p>}
                    {detailDescription.bullets.length > 0 && (
                      <ul>
                        {detailDescription.bullets.map((item) => (
                          <li key={item}>
                            <CheckIcon className="group-schedule-trainer-check" />
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}

                {isGamePlusTrainerDetail && (
                  <div className="group-schedule-trainer-description" aria-label="Состав игры">
                    <strong>Участники</strong>
                    {detailRosterLoading && <p>Загрузка состава...</p>}
                    {!detailRosterLoading && detailRosterError && <p>{detailRosterError}</p>}
                    {!detailRosterLoading && !detailRosterError && detailRoster?.participants.length === 0 && (
                      <p>Участники пока не указаны.</p>
                    )}
                    {!detailRosterLoading && !detailRosterError && Boolean(detailRoster?.participants.length) && (
                      <ul>
                        {detailRoster?.participants.map((participant) => (
                          <li key={participant.id}>
                            <CheckIcon className="group-schedule-trainer-check" />
                            <span>{participant.name}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                    {!detailRosterLoading && !detailRosterError && Boolean(detailRoster?.waitlistCount) && (
                      <p>В листе ожидания: {detailRoster?.waitlistCount}</p>
                    )}
                  </div>
                )}

              </div>

              <div className={matrixPanel || guestTraining ? undefined : "tournament-signup-registration group-schedule-registration group-schedule-registration--trainer"}>
                {TRIAL_GROUP_CHECKOUT_ENABLED && isTrialGroupTraining(selectedTraining) && (
                  <p className="tournament-signup-muted">
                    Условие пробной тренировки: не более двух подтверждённых посещений занятий в сети за 6 месяцев до записи.
                  </p>
                )}
                {isRestoringSession && <div className="tournament-signup-muted">Проверяем сессию...</div>}
                {!isRestoringSession && !isAuthenticated && (
                  guestTraining
                    ? <GuestTraining key={guestTraining.id} training={guestTraining} onSchedule={handleBackClick} />
                    : <TrainingLogin />
                )}

                {!isRestoringSession && isAuthenticated && (
                  <>
                    {!matrixPanel && !(MATRIX_GROUP && registration?.status === "PAYMENT_PENDING") && <div className="tournament-signup-auth-head">
                      <strong>
                        <span className="tournament-signup-auth-title">
                          Записаться
                        </span>
                      </strong>
                    </div>}
                    {subscriptionUsageShadowEnabled && !spanishTrainingSelected && !expertTrainingSelected && (
                      <div className="tournament-signup-payment-options">
                        <SubscriptionUsageShadowPanel controller={subscriptionUsageShadow} />
                        <button
                          type="button"
                          className="section-cta"
                          onClick={() => void previewSubscriptionDiscount(selectedTraining)}
                          disabled={subscriptionUsageShadow.busy}
                        >
                          {subscriptionUsageShadow.busy
                            ? "Проверяем скидку по подписке…"
                            : "Проверить скидку по подписке без записи и оплаты"}
                        </button>
                      </div>
                    )}
                    {!subscriptionUsageShadowEnabled && registrationLoading && (
                      <div className="tournament-signup-muted">Проверяем доступные варианты...</div>
                    )}
                    {!subscriptionUsageShadowEnabled && !registrationLoading
                      && (checkoutLoadError || (checkout?.tariffErrors?.length ?? 0) > 0) && (
                      <div ref={priceLoadFailed ? pricePanel : undefined} className="group-schedule-promo-error" role="alert">
                        {checkoutLoadError && <p>{checkoutLoadError}</p>}
                        {checkout?.tariffErrors?.map(message => <p key={message}>{message}</p>)}
                        <button
                          type="button"
                          className="section-cta"
                          onClick={() => void loadRegistrationState(selectedTraining)}
                          disabled={actionLoading}
                        >
                          Повторить загрузку тарифов
                        </button>
                      </div>
                    )}
                    {!subscriptionUsageShadowEnabled && requiresTrialEligibility && !isRegistered && checkout && !registrationLoading && (
                      <div className="tournament-signup-muted" role="status" aria-live="polite">
                        {!currentTrialEligibility && "Проверяем возможность пробной тренировки…"}
                        {currentTrialEligibility?.message}
                        {currentTrialEligibility?.status === "error" && (
                          <button type="button" className="section-cta"
                            onClick={() => setTrialEligibilityRetry(value => value + 1)}>
                            Повторить проверку
                          </button>
                        )}
                      </div>
                    )}
                    {awaitingVisit && (
                      <div className="tournament-signup-payment-hold" role="status" aria-live="polite">
                        <span>{checkingVisit ? "Проверяем запись по абонементу…"
                          : "Запись пока не подтверждена. Повторно записываться и оплачивать не нужно."}</span>
                        {!checkingVisit && (
                          <button type="button" className="section-cta" onClick={() => setVisitRetry(value => value + 1)}>
                            Проверить запись
                          </button>
                        )}
                      </div>
                    )}
                    {!subscriptionUsageShadowEnabled && actionMessage && (
                      <div className="group-schedule-success">{actionMessage}</div>
                    )}
                    {!subscriptionUsageShadowEnabled
                      && registration?.status === "PAYMENT_PENDING"
                      && (!patriotsTournamentSelected || (!registrationLoading && canPayTournamentPending(registration)))
                      && (registration.paymentUrl || MATRIX_GROUP) && (
                      <div className="tournament-signup-payment-hold">
                        <span>Ожидает оплаты</span>
                        {registration.paymentUrl && <button
                          type="button"
                          className="section-cta"
                          onClick={() => {
                            window.location.href = registration.paymentUrl || "";
                          }}
                          disabled={actionLoading}
                        >
                          Продолжить оплату
                        </button>}
                      </div>
                    )}
                    {!subscriptionUsageShadowEnabled && !registrationLoading && patriotsTournamentSelected
                      && registration?.status === "PAYMENT_PENDING" && !canPayTournamentPending(registration) && (
                      <div className="tournament-signup-payment-hold" role="status">
                        <span>Запись ожидает оплаты</span>
                        {fprResume && fprResume.exerciseId === selectedTraining.id && fprResume.bookingId === registration.bookingId ? (
                          <button type="button" className="section-cta" disabled={actionLoading}
                            onClick={() => void resumeTournamentPayment(selectedTraining)}>
                            Продолжить оплату · {formatMoneyMinor(fprResume.quote.amountMinor)}
                          </button>
                        ) : (
                          <button type="button" className="section-cta" disabled={actionLoading}
                            onClick={() => void loadRegistrationState(selectedTraining)}>Проверить запись</button>
                        )}
                      </div>
                    )}
                    {!subscriptionUsageShadowEnabled
                      && isRegistered
                      && registration?.status !== "PAYMENT_PENDING" && (matrixRegistered ? matrixPanel :
                      <div className="group-schedule-registered">
                        <strong>{registration?.status === "WAITLIST" ? "Вы в листе ожидания" : "Вы записаны"}</strong>
                        {canCancel && (
                          <button
                            type="button"
                            className="tournament-signup-danger"
                            onClick={() => void openCancelDialog()}
                            disabled={actionLoading}
                          >
                            Отменить запись
                          </button>
                        )}
                      </div>
                    )}

                    {!subscriptionUsageShadowEnabled && !registrationLoading && !detailLoading
                      && groupStarted && !isRegistered && !awaitingVisit && (
                      <div className="tournament-signup-muted" role="status">Занятие уже началось. Запись закрыта.</div>
                    )}
                    {!subscriptionUsageShadowEnabled
                      && !registrationLoading
                      && !isRegistered
                      && !groupStarted
                      && !trialBookingBlocked
                      && !awaitingVisit
                      && !detailLoading
                      && checkout && (
                      <div ref={priceLoadFailed ? undefined : pricePanel} className="tournament-signup-payment-options">
                        {matrixPanel ?? <>
                        {ownedOneTimes.length > 0 && (
                          <div className="tournament-signup-payment-group" aria-label="Ваши разовые посещения">
                            {ownedOneTimes.map(product => (
                              <button
                                key={`${product.source}-${product.id}`}
                                className="tournament-signup-payment-option"
                                type="button"
                                onClick={() => void completeRegistration(selectedTraining, checkout, product)}
                                disabled={actionLoading || promoLoading}
                              >
                                <span>{product.name}</span>
                                <strong>Использовать разовое посещение</strong>
                              </button>
                            ))}
                          </div>
                        )}
                        {ownedSubscriptions.length > 0 && (
                          <div className="tournament-signup-payment-group" aria-label="Ваши абонементы">
                            {ownedSubscriptions.map(product => (
                              <button
                                key={`${product.source}-${product.id}`}
                                className="tournament-signup-payment-option tournament-signup-payment-option-subscription"
                                type="button"
                                onClick={() => void completeRegistration(selectedTraining, checkout, product)}
                                disabled={actionLoading}
                              >
                                <span>{product.name}</span>
                                <strong>
                                  {resolveSubscriptionUsageDisplay({
                                    subscriptionName: product.name,
                                    raw: product.raw,
                                    visitsPrefix: "Осталось",
                                    validityPrefix: "действует до",
                                  })?.label || "Записаться по абонементу"}
                                </strong>
                              </button>
                            ))}
                          </div>
                        )}
                        {discountPending && <div className="tournament-signup-muted" role="status">Проверяем скидку по подписке…</div>}
                        {discountError && <div className="tournament-signup-muted" role="status">
                          {discountError}
                          {patriotsTournamentSelected && discountCheckFailed && (
                            <button type="button" className="tournament-signup-payment-purchase-toggle"
                              disabled={actionLoading} onClick={() => void loadRegistrationState(selectedTraining)}>
                              Обновить варианты записи
                            </button>
                          )}
                        </div>}
                        {purchasableProducts.length > 0 && (
                          <div className="tournament-signup-payment-group">
                            <div className="tournament-signup-payment-purchase-list">
                              {purchasableProducts.map((product) => {
                                const promoPreview = getAppliedGroupSchedulePromoPreview(appliedPromo, product, {
                                  exerciseId: selectedTraining.id,
                                  clientId: checkout.profile?.id,
                                });
                                const discount = !promoPreview ? matchGroupScheduleSubscriptionDiscount(
                                  currentDiscountQuotes, product, patriotsTournamentSelected, selectedTraining.directionId,
                                ) : null;
                                const reduced = discount && discount.amountMinor !== null && discount.amountMinor < discount.basePriceMinor;
                                const showCard = reduced || promoPreview || discount?.kind === "GROUP_TRAINING_COURT_COPAY_V1";
                                if (hasDiscount && !showCard && product.source === "one-time") return null;
                                const bookingProduct = discount ? buildGroupScheduleSubscriptionDiscountProduct(discount) : product;
                                return (
                                  <button
                                    key={`${product.source}-${product.id}`}
                                    className={`tournament-signup-payment-option${showCard ? " event-discount-card" : ""}`}
                                    type="button"
                                    onClick={() => void completeRegistration(
                                      selectedTraining,
                                      checkout,
                                      bookingProduct,
                                      promoPreview ? appliedPromo?.code : null,
                                    )}
                                    disabled={actionLoading || promoLoading || (!promoPreview && discountPending)
                                      || (patriotsTournamentSelected && (discountCheckFailed || discountPending) && product.source === "one-time")}
                                  >
                                    {showCard ? (
                                      <>
                                        <span className="event-discount-copy">
                                          <span>{promoPreview ? `Ваша скидка ${(100 * promoPreview.discountMinor / promoPreview.sumMinor).toLocaleString("ru-RU", { maximumFractionDigits: 2 })}%`
                                            : discount?.kind === "GROUP_TRAINING_COURT_COPAY_V1" ? `Доплата за ${discount.chargeableHours} ч`
                                            : discount && isPartialSubscriptionEventDiscountQuote(discount) ? `Доплата за ${discount.paidMinutes} мин`
                                            : `Ваша скидка ${discount?.discountPercent}%`}</span>
                                          <small>{promoPreview ? "Промокод" : discount?.subscriptionName || product.name}</small>
                                        </span>
                                        <span className="event-discount-prices">
                                          <strong>{promoPreview ? formatMoneyMinor(promoPreview.toPayMinor)
                                            : discount && formatMoneyMinor(discount.amountMinor)}</strong>
                                          {promoPreview ? <del>{formatMoneyMinor(promoPreview.sumMinor)}</del>
                                            : reduced && <del>{formatMoneyMinor(discount.basePriceMinor)}</del>}
                                        </span>
                                      </>
                                    ) : (
                                      <>
                                        <span>{product.name}</span>
                                        <strong>{formatProductPrice(product)}{formatProductPurchaseSuffix(product)}</strong>
                                      </>
                                    )}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        {(showRaOffer || (shouldShowSubscriptionPurchaseLink && !currentQuotes.length && !discountError)) && (
                          <div className="tournament-signup-payment-group">
                            <button
                              type="button"
                              aria-label={showRaOffer ? "Выбрать подписку РА. После оформления запись за 0 ₽ при доступном дневном лимите" : undefined}
                              className={showRaOffer ? "tournament-signup-payment-option event-discount-card event-ra-offer" : "tournament-signup-payment-subscription-link"}
                              onClick={() => {
                                if (showRaOffer && checkoutSession.current !== readAuthToken()) {
                                  setDetailError("Обновите страницу для проверки подписок.");
                                  return;
                                }
                                if (!navigateToExternalUrl(eventSubscriptionUrl(checkout, selectedTraining.id))) {
                                  setDetailError("Не удалось открыть страницу подписки. Попробуйте снова.");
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
                              </> : "БЕСПЛАТНО по подписке"}
                            </button>
                          </div>
                        )}

                        </>}
                        {!matrixFull && !matrixPanel && renderPromoSection(false)}

                        {ownedSubscriptions.length === 0 && ownedOneTimes.length === 0 && purchasableProducts.length === 0
                          && !checkout.tariffErrors?.length && (
                          <div className="tournament-signup-muted">Нет доступных способов записи.</div>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            </>
          )}
        </section>
      )}

      {selectedTraining && (
        <BookingCancellationDialog
          isOpen={cancelDialogOpen}
          bookingId={cancelBookingId || registration?.bookingId || ""}
          onClose={() => setCancelDialogOpen(false)}
          executeAction={cancelRegistration}
        />
      )}
    </div>
  );
}
