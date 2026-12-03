import { RESIDENCY_PRODUCT_ID } from "../../residency/residencyPurchase.ts";
import type { ApiError, Subscription } from "../../utils/apiClient";

export type SplitSubscriptionCandidate = Pick<
  Subscription,
  "subscriptionId" | "name" | "status" | "expirationDate" | "visitsLeft" | "availableMinutes"
> & Partial<Pick<
  Subscription,
  "purchaseDate" | "autoActivationDate" | "activationDate" | "validityDays"
>>;

export type SplitSubscriptionLifecycle =
  | "ACTIVE_USABLE"
  | "NEW_FIRST_USE_CANDIDATE"
  | "UNAVAILABLE";

export type SplitSubscriptionCategoryCandidate = Pick<
  Subscription,
  | "subscriptionId"
  | "hasStudioLimitation"
  | "availableStudios"
  | "hasTypeLimitation"
  | "availableTypes"
  | "hasDirectionLimitation"
  | "availableDirections"
>;

function trimText(value: string | null | undefined): string | null {
  const text = String(value || "").trim();
  return text ? text : null;
}

function toDateKey(value: string | null | undefined): string | null {
  const text = trimText(value);
  if (!text) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) {
    return text.slice(0, 10);
  }

  const parsed = Date.parse(text);
  if (!Number.isFinite(parsed)) return null;
  const date = new Date(parsed);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function normalizeComparableId(value: string | number | null | undefined): string | null {
  if (typeof value === "string") {
    const normalized = value.trim();
    return normalized || null;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(Math.trunc(value));
  }
  return null;
}

function normalizeComparableName(value: string | null | undefined): string | null {
  const normalized = String(value || "").trim().toLowerCase();
  return normalized || null;
}

function hasIdIntersection(left: Set<string>, right: Set<string>): boolean {
  for (const value of left) {
    if (right.has(value)) return true;
  }
  return false;
}

function subscriptionMatchesSplitStudio(
  subscription: SplitSubscriptionCategoryCandidate,
  selectedStudioId: string | null | undefined,
): boolean {
  if (!subscription.hasStudioLimitation) return true;

  const allowedStudios = new Set(
    (subscription.availableStudios || [])
      .map((item) => normalizeComparableId(item?.id))
      .filter((value): value is string => Boolean(value)),
  );
  if (allowedStudios.size === 0) return false;

  const normalizedSelectedStudioId = normalizeComparableId(selectedStudioId);
  if (!normalizedSelectedStudioId) return true;

  return allowedStudios.has(normalizedSelectedStudioId);
}

function subscriptionMatchesSplitCategory(
  subscription: SplitSubscriptionCategoryCandidate,
  requiredExerciseTypeIds: Set<string>,
  requiredDirectionIds: Set<string>,
  selectedStudioId: string | null | undefined,
): boolean {
  if (!subscriptionMatchesSplitStudio(subscription, selectedStudioId)) {
    return false;
  }

  const allowedTypes = new Set(
    (subscription.availableTypes || [])
      .map((item) => normalizeComparableId(item?.id))
      .filter((value): value is string => Boolean(value)),
  );
  const hasOpenGameTypeByName = (subscription.availableTypes || []).some((item) => {
    const normalizedName = normalizeComparableName(item?.name);
    return Boolean(normalizedName && normalizedName.includes("открытая игра"));
  });

  if (!subscription.hasTypeLimitation) {
    return false;
  }
  if (!hasIdIntersection(allowedTypes, requiredExerciseTypeIds) && !hasOpenGameTypeByName) {
    return false;
  }

  if (subscription.hasDirectionLimitation === false) {
    return true;
  }
  if (subscription.hasDirectionLimitation !== true) {
    return false;
  }

  const allowedDirections = new Set(
    (subscription.availableDirections || [])
      .map((item) => normalizeComparableId(item?.id))
      .filter((value): value is string => Boolean(value)),
  );
  if (allowedDirections.size === 0 || requiredDirectionIds.size === 0) {
    return false;
  }

  return hasIdIntersection(allowedDirections, requiredDirectionIds);
}

export function buildSplitComparableIdSet(values: Array<string | number | null | undefined>): Set<string> {
  return new Set(
    values
      .map((value) => normalizeComparableId(value))
      .filter((value): value is string => Boolean(value)),
  );
}

export function filterSplitCategoryCompatibleSubscriptions<T extends SplitSubscriptionCategoryCandidate>(
  subscriptions: T[],
  requiredExerciseTypeIds: Set<string>,
  requiredDirectionIds: Set<string>,
  selectedStudioId: string | null | undefined,
): T[] {
  return subscriptions.filter((subscription) => subscriptionMatchesSplitCategory(
    subscription,
    requiredExerciseTypeIds,
    requiredDirectionIds,
    selectedStudioId,
  ));
}

export function filterSplitEligibleSubscriptions<T extends SplitSubscriptionCandidate & SplitSubscriptionCategoryCandidate>(
  subscriptions: T[],
  requiredExerciseTypeIds: Set<string>,
  requiredDirectionIds: Set<string>,
  selectedStudioId: string | null | undefined,
  requiredVisits: number,
  requiredDurationMinutes: number | null | undefined,
  gameDate: string | null | undefined,
): T[] {
  const eligible = filterSplitCategoryCompatibleSubscriptions(
    subscriptions,
    requiredExerciseTypeIds,
    requiredDirectionIds,
    selectedStudioId,
  ).filter((subscription) => {
    if (!hasSplitSubscriptionBalance(subscription, requiredVisits, requiredDurationMinutes)) return false;
    return resolveSplitSubscriptionLifecycle(subscription, gameDate) !== "UNAVAILABLE";
  });

  return eligible
    .map((subscription, index) => ({
      subscription,
      index,
      lifecycle: resolveSplitSubscriptionLifecycle(subscription, gameDate),
    }))
    .sort((left, right) => {
      const leftPriority = left.lifecycle === "ACTIVE_USABLE" ? 0 : 1;
      const rightPriority = right.lifecycle === "ACTIVE_USABLE" ? 0 : 1;
      return leftPriority - rightPriority || left.index - right.index;
    })
    .map(({ subscription }) => subscription);
}

export function findExplicitSplitSubscriptionById<T extends Pick<Subscription, "subscriptionId">>(
  subscriptions: T[],
  selectedSubscriptionId: string | null | undefined,
): T | null {
  const selectedId = normalizeComparableId(selectedSubscriptionId);
  if (!selectedId) return null;

  return subscriptions.find((subscription) => (
    normalizeComparableId(subscription.subscriptionId) === selectedId
  )) ?? null;
}

export function resolveSplitSubscriptionSelectionId<T extends Pick<Subscription, "subscriptionId">>(
  subscriptions: T[],
  currentSelectionId: string | null | undefined,
): string | null {
  const current = findExplicitSplitSubscriptionById(subscriptions, currentSelectionId);
  if (current) return String(current.subscriptionId || "").trim() || null;
  if (normalizeComparableId(currentSelectionId)) return null;
  if (subscriptions.length !== 1) return null;
  return String(subscriptions[0]?.subscriptionId || "").trim() || null;
}

export type SplitGameSubscription = Subscription & { residencyGameCandidate?: true };

function declaredSplitProductIds(subscription: Subscription): Set<string> {
  const row = subscription as unknown as Record<string, unknown>;
  const records = [row, row.raw, row.subscription, row.clientSubscription, row.clientSub];
  const ids = records.flatMap(value => {
    if (!value || typeof value !== "object") return [];
    const record = value as Record<string, unknown>;
    const product = record.product as Record<string, unknown> | null | undefined;
    return [record.productId, record.subscriptionProductId, record.templateId, product?.id, product?.uuid, product?.productId];
  });
  return new Set(ids.filter((id): id is string => typeof id === "string" && Boolean(id.trim()))
    .map(id => id.trim().toLowerCase()));
}

export function excludeDeclaredResidencyFromVisitOptions(subscriptions: Subscription[]): Subscription[] {
  return subscriptions.filter(subscription => !declaredSplitProductIds(subscription).has(RESIDENCY_PRODUCT_ID));
}

/** Discover the money-discount option without changing the Viva visit filters. */
export async function includeResidencyGameSubscriptions(
  subscriptions: Subscription[],
  ordinary: Subscription[],
  resolveProductId: (id: string) => Promise<string | undefined>,
  isCurrent: () => boolean,
): Promise<SplitGameSubscription[]> {
  const visitOptions = excludeDeclaredResidencyFromVisitOptions(ordinary);
  const ordinaryIds = new Set(visitOptions.map(subscription => subscription.subscriptionId));
  const extraCapacity = Math.max(0, 20 - ordinaryIds.size);
  const candidates = subscriptions.filter(subscription => {
    if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(subscription.subscriptionId)) return false;
    // The CUP derives the entitlement term from the verified payment.
    if (!["ACTIVE", "NEW"].includes(String(subscription.status || "").trim().toUpperCase())) return false;
    const ids = declaredSplitProductIds(subscription);
    return ids.size === 0 || (ids.size === 1 && ids.has(RESIDENCY_PRODUCT_ID));
  });
  const confirmed = new Map<string, SplitGameSubscription>();
  for (let offset = 0; offset < candidates.length && isCurrent(); offset += 4) {
    await Promise.all(candidates.slice(offset, offset + 4).map(async subscription => {
      const id = subscription.subscriptionId;
      try {
        // The authenticated lookup also seeds the server's instance-to-product mapping.
        if (await resolveProductId(id) === RESIDENCY_PRODUCT_ID) {
          confirmed.set(id, { ...subscription, name: subscription.name || "Резидентство ПадлхАБ", residencyGameCandidate: true });
        }
      } catch {
        // An unavailable discovery leaves the existing ordinary options usable.
      }
    }));
  }
  const existing = visitOptions.map(subscription => confirmed.get(subscription.subscriptionId) ?? subscription);
  const extra = candidates.flatMap(subscription => {
    const id = subscription.subscriptionId;
    const match = confirmed.get(id);
    if (!match || ordinaryIds.has(id)) return [];
    ordinaryIds.add(id);
    return [match];
  });
  // Preserve ordinary choices within the existing quote batch limit.
  return [...existing, ...extra.slice(0, extraCapacity)];
}

function formatDateLabel(value: string | null | undefined): string | null {
  const dateKey = toDateKey(value);
  if (!dateKey) return null;
  const parsed = new Date(`${dateKey}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleDateString("ru-RU");
}

type SplitSubscriptionStatusKind = "ACTIVE" | "FIRST_USE_PENDING" | "BLOCKED" | "UNKNOWN";

function classifySplitSubscriptionStatus(statusRaw: unknown): SplitSubscriptionStatusKind {
  const status = String(statusRaw || "").trim().toUpperCase();
  if (!status) return "UNKNOWN";
  if (status === "NEW") return "FIRST_USE_PENDING";
  if (status === "ACTIVE") return "ACTIVE";
  if (["HOLD", "EXPIRED", "REFUNDED", "NO_VISITS"].includes(status)) return "BLOCKED";

  return "UNKNOWN";
}

function isSplitSubscriptionFirstUseCandidate(subscription: SplitSubscriptionCandidate): boolean {
  if (classifySplitSubscriptionStatus(subscription.status) !== "FIRST_USE_PENDING") return false;
  return !trimText(subscription.activationDate);
}

export function resolveSplitSubscriptionLifecycle(
  subscription: SplitSubscriptionCandidate,
  gameDate: string | null | undefined,
): SplitSubscriptionLifecycle {
  const statusKind = classifySplitSubscriptionStatus(subscription.status);
  if (statusKind === "BLOCKED" || statusKind === "UNKNOWN") return "UNAVAILABLE";

  if (isSplitSubscriptionFirstUseCandidate(subscription)) {
    // autoActivationDate is a fallback deadline, not a not-before date. Viva
    // remains responsible for setting activationDate/expirationDate on booking.
    return "NEW_FIRST_USE_CANDIDATE";
  }

  if (statusKind !== "ACTIVE") return "UNAVAILABLE";
  return isSplitSubscriptionValidForGameDate(subscription, gameDate)
    ? "ACTIVE_USABLE"
    : "UNAVAILABLE";
}

function hasSplitSubscriptionBalance(
  subscription: Pick<Subscription, "visitsLeft" | "availableMinutes">,
  requiredVisits: number,
  requiredDurationMinutes: number | null | undefined,
): boolean {
  const normalizedRequiredVisits = Math.max(1, Math.floor(requiredVisits || 1));
  const normalizedRequiredMinutes = Number.isFinite(requiredDurationMinutes)
    ? Math.max(1, Math.floor(Number(requiredDurationMinutes)))
    : null;
  const hasVisitsValue = Number.isFinite(subscription.visitsLeft);
  const hasMinutesValue = Number.isFinite(subscription.availableMinutes);
  const visitsLeft = hasVisitsValue ? subscription.visitsLeft : null;
  const minutesLeft = hasMinutesValue ? subscription.availableMinutes : null;

  if (visitsLeft != null) return visitsLeft >= normalizedRequiredVisits;
  if (minutesLeft != null) {
    if (normalizedRequiredMinutes != null) return minutesLeft >= normalizedRequiredMinutes;
    return minutesLeft > 0;
  }

  return true;
}

export function isSplitSubscriptionValidForGameDate(
  subscription: Pick<Subscription, "expirationDate">,
  gameDate: string | null | undefined,
): boolean {
  const gameDateKey = toDateKey(gameDate);
  if (!gameDateKey) return true;
  const expirationKey = toDateKey(subscription.expirationDate);
  if (!expirationKey) return false;
  return expirationKey >= gameDateKey;
}

function findLatestEligibleSplitSubscription(
  subscriptions: SplitSubscriptionCandidate[],
  gameDate: string | null | undefined,
  requiredVisits: number,
  requiredDurationMinutes: number | null | undefined,
): SplitSubscriptionCandidate | null {
  const eligible = subscriptions
    .filter((subscription) => classifySplitSubscriptionStatus(subscription.status) === "ACTIVE")
    .filter((subscription) => hasSplitSubscriptionBalance(subscription, requiredVisits, requiredDurationMinutes));

  if (eligible.length === 0) return null;

  const gameDateKey = toDateKey(gameDate);
  const coveredByDate = gameDateKey
    ? eligible.filter((subscription) => isSplitSubscriptionValidForGameDate(subscription, gameDate))
    : eligible;
  const pool = coveredByDate.length > 0 ? coveredByDate : eligible;

  return [...pool].sort((left, right) => {
    const leftKey = toDateKey(left.expirationDate) || "";
    const rightKey = toDateKey(right.expirationDate) || "";
    return rightKey.localeCompare(leftKey);
  })[0] ?? null;
}

export function resolveSplitSubscriptionUnavailableMessage(params: {
  subscriptions: SplitSubscriptionCandidate[];
  gameDate: string | null | undefined;
  requiredVisits: number;
  requiredDurationMinutes: number | null | undefined;
}): string | null {
  const firstUseCandidate = params.subscriptions.some((subscription) => (
    hasSplitSubscriptionBalance(subscription, params.requiredVisits, params.requiredDurationMinutes)
    && resolveSplitSubscriptionLifecycle(subscription, params.gameDate) === "NEW_FIRST_USE_CANDIDATE"
  ));
  if (firstUseCandidate) return null;

  const fallback = findLatestEligibleSplitSubscription(
    params.subscriptions,
    params.gameDate,
    params.requiredVisits,
    params.requiredDurationMinutes,
  );

  if (!fallback) {
    return "Вы не можете вступить в данную игру: для этой даты нет подходящего абонемента.";
  }

  if (isSplitSubscriptionValidForGameDate(fallback, params.gameDate)) {
    return null;
  }

  const subscriptionUntil = formatDateLabel(fallback.expirationDate);
  const gameDateLabel = formatDateLabel(params.gameDate);
  if (subscriptionUntil && gameDateLabel) {
    return `Вы не можете вступить в данную игру: ваша подписка действует до ${subscriptionUntil}, а игра запланирована на ${gameDateLabel}.`;
  }
  if (subscriptionUntil) {
    return `Вы не можете вступить в данную игру: ваша подписка действует до ${subscriptionUntil}.`;
  }
  return "Вы не можете вступить в данную игру: для этой даты нет подходящего абонемента.";
}

export function isNoSubscriptionsAvailableError(error: ApiError | null | undefined): boolean {
  if (!error) return false;

  const raw = error.raw;
  if (raw && typeof raw === "object") {
    const anyRaw = raw as Record<string, unknown>;
    const rawMessage = trimText(anyRaw.message as string | null | undefined);
    if (rawMessage && /No subscriptions available/i.test(rawMessage)) {
      return true;
    }
    const rawError = trimText(anyRaw.error as string | null | undefined);
    if (rawError && /No subscriptions available/i.test(rawError)) {
      return true;
    }
    const details = anyRaw.details;
    if (details && typeof details === "object") {
      const detailsMessage = trimText((details as Record<string, unknown>).message as string | null | undefined);
      if (detailsMessage && /No subscriptions available/i.test(detailsMessage)) {
        return true;
      }
    }
  }

  return error.status === 400 && /subscription/i.test(error.message);
}
