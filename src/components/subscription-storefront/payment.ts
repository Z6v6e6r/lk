import { withSubscriptionPromoLock } from './promoCodeAttempt';
/**
 * Storefront-owned payment adapter.
 *
 * The storefront used to only navigate to the LK1 `/ab_leto` page. The CTA now
 * creates the payment in LK1 directly and redirects the visitor to the bank URL
 * returned by the payment provider. Authentication, price and inventory stay
 * owned by LK1: this module only wires the existing contracts together.
 */
import {
  apiBuySubscroption,
  apiConfirmTournamentSubscriptionPurchase,
  apiCreateTournamentSubscriptionPurchase,
  apiFetchProfile,
  apiGetSubscriptionProduct,
  apiFetchTournamentSubscriptionStatus,
} from '../../utils/apiClient';
import { appendCurrentAuthModeToNavigableUrl } from '../../utils/authMode';
import { resolveTournamentSubscriptionDirectProductId } from '../../utils/tournamentSubscriptionCatalog';
import { ATLANTY_ANNUAL_PRODUCT_ID, ATLANTY_MONTHLY_PRODUCT_ID, FRIENDSHIP_MONTHLY_PRODUCT_ID, FRIENDSHIP_TWO_HOURS_PRODUCT_ID, FRIENDSHIP_TWO_HOURS_PRICE_MINOR, parseFriendshipTwoHoursProduct, PATRIOTS_PLAN_ID, PATRIOTS_PRODUCT_ID, TOPOCRATY_PLAN_ID, TOPOCRATY_PRODUCT_ID } from './catalog';

/** Query parameter used by LK1 to resolve the payment after returning from the bank. */
export const PAYMENT_REF_QUERY_KEY = 'summerPaymentRef';

/** Reuses the LK1 pending-payment storage so both surfaces share confirmation state. */
const PENDING_PAYMENT_STORAGE_KEY = 'padlhub_tournament_subscription_pending_refs';
const PENDING_PAYMENT_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

export type StorefrontBillingOptionId = 'monthly' | 'annual' | 'monthly-two-hours' | 'weekly';

export interface StorefrontBillingTarget {
  counterKey: 'friendship' | 'friendship_two_hours' | 'network_friendship' | 'ra' | 'academy' | 'energy5' | 'atlanty' | 'topocraty' | 'patriots';
  /** Direct product purchase (`apiBuySubscroption`) when the plan has a catalog product. */
  directProductId: string | null;
  /** Summer-plan purchase mode used for counter based plans. */
  planType: 'friendship';
}

export interface PendingPaymentEntry {
  counterKey: 'friendship' | 'friendship_two_hours' | 'network_friendship' | 'ra' | 'academy' | 'energy5' | 'atlanty' | 'topocraty' | 'patriots' | null;
  paymentRef: string;
  planId: StorefrontBillingOptionId | null;
  campaignKey: string | null;
  createdAt: string;
}

export type StorefrontPurchaseOutcome =
  | { status: 'redirect'; paymentUrl: string; paymentRef: string }
  | { status: 'settled'; message: string };

export class StorefrontPaymentError extends Error {}

/**
 * Surfaces the gateway's own reason instead of a generic message: a failed
 * purchase must tell the visitor (and support) whether the provider rejected
 * the request (`418` and friends) or the bank simply returned nothing.
 */
export function describePaymentFailure(error: { status?: number | null; message?: string | null } | null | undefined, fallback: string): string {
  const message = String(error?.message || '').trim() || fallback;
  const status = typeof error?.status === 'number' ? error.status : null;
  return status === null ? message : `${message} (код ${status})`;
}

export function resolveStorefrontBillingTarget(
  planId: string,
  billingOptionId: StorefrontBillingOptionId,
): StorefrontBillingTarget | null {
  if (billingOptionId === 'monthly-two-hours') return planId === 'friendship'
    ? { counterKey: 'friendship_two_hours', directProductId: FRIENDSHIP_TWO_HOURS_PRODUCT_ID, planType: 'friendship' }
    : null;
  if (planId === 'atlanty') {
    // Both club options are direct Viva products. A blank id must fail closed
    // instead of falling through to the counter purchase contour.
    if (billingOptionId === 'monthly') {
      const monthlyProductId = String(ATLANTY_MONTHLY_PRODUCT_ID || '').trim();
      return monthlyProductId
        ? { counterKey: 'atlanty', directProductId: monthlyProductId, planType: 'friendship' }
        : null;
    }
    if (billingOptionId === 'annual') {
      const annualProductId = String(ATLANTY_ANNUAL_PRODUCT_ID || '').trim();
      return annualProductId
        ? { counterKey: 'atlanty', directProductId: annualProductId, planType: 'friendship' }
        : null;
    }
    return null;
  }
  if (planId === TOPOCRATY_PLAN_ID) {
    // Клубная подписка Топократов — один прямой продукт-абонемент. Пустой id
    // закрывает вариант, а не уводит его в счётчиковый контур покупки.
    const productId = String(TOPOCRATY_PRODUCT_ID || '').trim();
    return billingOptionId === 'monthly' && productId
      ? { counterKey: TOPOCRATY_PLAN_ID, directProductId: productId, planType: 'friendship' }
      : null;
  }
  if (planId === PATRIOTS_PLAN_ID) {
    const productId = String(PATRIOTS_PRODUCT_ID || '').trim();
    return billingOptionId === 'monthly' && productId
      ? { counterKey: PATRIOTS_PLAN_ID, directProductId: productId, planType: 'friendship' }
      : null;
  }
  if (planId === 'friendship' && billingOptionId === 'annual') {
    return { counterKey: 'network_friendship', directProductId: null, planType: 'friendship' };
  }
  if (billingOptionId !== 'monthly') return null;
  if (planId === 'friendship') {
    return { counterKey: 'friendship', directProductId: null, planType: 'friendship' };
  }
  if (planId === 'ra' || planId === 'academy' || planId === 'energy5') {
    return {
      counterKey: planId,
      directProductId: resolveTournamentSubscriptionDirectProductId(planId),
      planType: 'friendship',
    };
  }
  return null;
}

/** Promo preview has a product binding without changing the ordinary counter checkout. */
export function resolveStorefrontPromoTarget(planId: string, billingOptionId: StorefrontBillingOptionId): StorefrontBillingTarget | null {
  const target = resolveStorefrontBillingTarget(planId, billingOptionId);
  return target?.counterKey === 'friendship'
    ? { ...target, directProductId: FRIENDSHIP_MONTHLY_PRODUCT_ID }
    : target;
}

export function buildStorefrontPaymentRef(counterKey: string, now = Date.now(), random = Math.random()): string {
  return `${counterKey}-summer-${now}-${random.toString(36).slice(2, 8)}`;
}

/**
 * Return URL for the bank. Keeps the visitor on the storefront page with the
 * payment reference so the widget can confirm the payment after the bank
 * redirects back; only then the visitor is sent to the cabinet.
 */
export function buildStorefrontReturnUrl(paymentRef: string): string | null {
  if (typeof window === 'undefined') return null;
  const url = new URL(window.location.href);
  url.searchParams.delete(PAYMENT_REF_QUERY_KEY);
  url.searchParams.set(PAYMENT_REF_QUERY_KEY, paymentRef);
  return appendCurrentAuthModeToNavigableUrl(url).toString();
}

export function readStorefrontPaymentRef(search: string): string | null {
  const value = new URLSearchParams(search).get(PAYMENT_REF_QUERY_KEY);
  const normalized = String(value || '').trim();
  return normalized || null;
}

export function clearStorefrontPaymentRef(): void {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  if (!url.searchParams.has(PAYMENT_REF_QUERY_KEY)) return;
  url.searchParams.delete(PAYMENT_REF_QUERY_KEY);
  window.history.replaceState(
    window.history.state,
    document.title,
    `${url.pathname}${url.search}${url.hash}`,
  );
}

function normalizePendingCounterKey(value: string): PendingPaymentEntry['counterKey'] {
  return value === 'friendship' || value === 'friendship_two_hours' || value === 'network_friendship' || value === 'ra' || value === 'academy'
    || value === 'energy5' || value === 'atlanty' || value === TOPOCRATY_PLAN_ID || value === PATRIOTS_PLAN_ID
    ? value
    : null;
}

function normalizePendingPlanId(value: string): PendingPaymentEntry['planId'] {
  return value === 'monthly' || value === 'annual' || value === 'monthly-two-hours' ? value : null;
}

export function readPendingPaymentEntries(now = Date.now()): PendingPaymentEntry[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(PENDING_PAYMENT_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const deduped = new Map<string, PendingPaymentEntry>();
    parsed.forEach((candidate) => {
      if (!candidate || typeof candidate !== 'object') return;
      const record = candidate as Partial<PendingPaymentEntry>;
      const paymentRef = String(record.paymentRef || '').trim();
      if (!paymentRef) return;
      const createdAt = String(record.createdAt || '').trim() || new Date(now).toISOString();
      const createdAtMs = Date.parse(createdAt);
      if (Number.isFinite(createdAtMs) && createdAtMs < now - PENDING_PAYMENT_MAX_AGE_MS) return;
      deduped.set(paymentRef, {
        paymentRef,
        counterKey: normalizePendingCounterKey(String(record.counterKey || '')),
        planId: normalizePendingPlanId(String(record.planId || '')),
        campaignKey: String(record.campaignKey || '').trim() || null,
        createdAt,
      });
    });
    return Array.from(deduped.values());
  } catch {
    return [];
  }
}

// The display reader filters by age and normalizes keys. Never serialize its
// result over another product's unresolved attempts in this shared array.
function changePendingEntry(paymentRef: string, entry?: PendingPaymentEntry): void {
  if (typeof window === 'undefined') return;
  try {
    const raw = window.localStorage.getItem(PENDING_PAYMENT_STORAGE_KEY);
    const parsed: unknown = JSON.parse(raw ?? '[]');
    if (!Array.isArray(parsed)) return;
    const retained = parsed.filter(item => item?.paymentRef !== paymentRef);
    if (parsed.length - retained.length > 1) return;
    if (!entry && retained.length === parsed.length) return;
    if (entry) retained.unshift(entry);
    if (window.localStorage.getItem(PENDING_PAYMENT_STORAGE_KEY) !== raw) return;
    if (retained.length) window.localStorage.setItem(PENDING_PAYMENT_STORAGE_KEY, JSON.stringify(retained));
    else window.localStorage.removeItem(PENDING_PAYMENT_STORAGE_KEY);
  } catch {
    // A broken or inaccessible store cannot prove a sibling is safe to remove.
  }
}

export function upsertPendingPaymentEntry(entry: PendingPaymentEntry): void {
  changePendingEntry(entry.paymentRef, entry);
}

export function removePendingPaymentEntry(paymentRef: string | null | undefined): void {
  const normalized = String(paymentRef || '').trim();
  if (normalized) changePendingEntry(normalized);
}

export async function resolvePaymentPhone(fallbackPhone = ''): Promise<string> {
  const fallback = fallbackPhone.trim();
  if (fallback) return fallback;
  const result = await apiFetchProfile();
  const phone = String(result.data?.phone || '').trim();
  if (result.error || !phone) {
    throw new StorefrontPaymentError('Не удалось определить номер телефона в профиле');
  }
  return phone;
}

export async function validateStorefrontDirectPurchase(target: StorefrontBillingTarget): Promise<void> {
  if (!target.directProductId) throw new StorefrontPaymentError('Промокод недоступен для этого варианта подписки.');
  if (target.counterKey === 'friendship') {
    const readiness = await apiFetchTournamentSubscriptionStatus({ counterKey: 'friendship' });
    const exact = readiness.data?.find(status => status.counterKey === 'friendship');
    if (readiness.error || !exact || exact.promoCodeSupported !== true
      || exact.productId !== target.directProductId || !exact.bindingReady || !exact.canPurchase
      || (!exact.unlimited && exact.remainingCount <= 0)) {
      throw new StorefrontPaymentError('Промокоды для этой подписки временно недоступны.');
    }
  }
  if (target.counterKey === 'friendship_two_hours') {
    // A static card price is not purchase authority. Re-read the provider product
    // — identity, price, period and the promised direction scope, including
    // «Время на друзей» — immediately before the non-idempotent transaction.
    const product = await apiGetSubscriptionProduct(target.directProductId);
    if (product.error || parseFriendshipTwoHoursProduct(product.data) !== FRIENDSHIP_TWO_HOURS_PRICE_MINOR) {
      throw new StorefrontPaymentError('Стоимость подписки не подтверждена; оформление временно недоступно');
    }
    const readiness = await apiFetchTournamentSubscriptionStatus({ counterKey: 'friendship_two_hours' });
    const exact = readiness.data?.find(status => status.counterKey === 'friendship_two_hours');
    if (readiness.error || !exact || !exact.bindingReady || !exact.canPurchase
      || exact.priceMinor !== FRIENDSHIP_TWO_HOURS_PRICE_MINOR
      || (!exact.unlimited && exact.remainingCount <= 0)) {
      throw new StorefrontPaymentError('Правила подписки не подтверждены; оформление временно недоступно');
    }
  }
}

/**
 * Creates the LK1 payment for the chosen billing option and returns the bank URL.
 * Mirrors the `/ab_leto` purchase branches so price, inventory and reservation
 * semantics stay identical to the existing page.
 */
export async function createStorefrontSubscriptionPayment(params: {
  planId: string;
  billingOptionId: StorefrontBillingOptionId;
  phone: string;
}): Promise<StorefrontPurchaseOutcome> {
  const target = resolveStorefrontBillingTarget(params.planId, params.billingOptionId);
  if (!target) {
    throw new StorefrontPaymentError('Этот вариант подписки пока недоступен для оплаты');
  }

  const paymentRef = buildStorefrontPaymentRef(target.counterKey);
  const returnUrl = buildStorefrontReturnUrl(paymentRef);

  if (target.directProductId) {
    const directProductId = target.directProductId;
    return withSubscriptionPromoLock<StorefrontPurchaseOutcome>(directProductId, params.phone, async () => {
      await validateStorefrontDirectPurchase(target);
      const result = await apiBuySubscroption(directProductId, params.phone, {
        baseRedirectUrl: returnUrl,
        successUrl: returnUrl,
        failUrl: returnUrl,
        // The provider contract has no idempotency key: retrying an ambiguous
        // create can charge twice, so a direct product is sent exactly once.
        retries: 0,
      });
      if (result.error || !result.data) {
        throw new StorefrontPaymentError(
          describePaymentFailure(result.error, 'Не удалось создать оплату абонемента'),
        );
      }
      if (result.data.paymentUrl) {
        return { status: 'redirect', paymentUrl: result.data.paymentUrl, paymentRef };
      }
      if (result.data.paid === true || result.data.toPay <= 0) {
        return { status: 'settled', message: 'Оплата подтверждена без перехода в банк.' };
      }
      throw new StorefrontPaymentError('Банк не вернул ссылку на оплату');
    }).catch(failure => {
      throw failure instanceof Error ? new StorefrontPaymentError(failure.message) : failure;
    });
  }

  const createCounterPayment = async () => {
    const result = await apiCreateTournamentSubscriptionPurchase({
      clientPhone: params.phone,
      counterKey: target.counterKey,
      planType: target.planType,
      paymentRef,
      baseRedirectUrl: returnUrl,
      successUrl: returnUrl,
      failUrl: returnUrl,
    });
    if (result.error || !result.data) {
      throw new StorefrontPaymentError(
        describePaymentFailure(result.error, 'Не удалось создать оплату подписки'),
      );
    }

    const resolvedPaymentRef = result.data.paymentRef || paymentRef;
    if (result.data.paymentUrl) {
      upsertPendingPaymentEntry({
        counterKey: target.counterKey,
        paymentRef: resolvedPaymentRef,
        planId: params.billingOptionId,
        campaignKey: result.data.campaignKey || null,
        createdAt: new Date().toISOString(),
      });
      return { status: 'redirect' as const, paymentUrl: result.data.paymentUrl, paymentRef: resolvedPaymentRef };
    }
    if ((result.data.toPayMinor ?? 0) > 0) {
      throw new StorefrontPaymentError('Банк не вернул ссылку на оплату');
    }
    return { status: 'settled' as const, message: 'Оплата подтверждена без перехода в банк.' };
  };
  return target.counterKey === 'friendship'
    ? withSubscriptionPromoLock<StorefrontPurchaseOutcome>(FRIENDSHIP_MONTHLY_PRODUCT_ID, params.phone, createCounterPayment)
    : createCounterPayment();
}

export interface ConfirmedStorefrontPayment {
  status: 'paid' | 'failed' | 'pending';
  message: string;
  paymentRef: string;
}

/** Confirms one payment reference through the LK1 confirm contract. */
export async function confirmStorefrontPayment(entry: {
  paymentRef: string;
  counterKey?: PendingPaymentEntry['counterKey'];
  planId?: PendingPaymentEntry['planId'];
  campaignKey?: string | null;
}): Promise<ConfirmedStorefrontPayment> {
  const result = await apiConfirmTournamentSubscriptionPurchase(entry.paymentRef, {
    counterKey: entry.counterKey ?? null,
    planType: entry.planId === 'annual' ? null : 'friendship',
    campaignKey: entry.campaignKey ?? null,
  });

  if (result.error || !result.data) {
    return {
      status: 'pending',
      paymentRef: entry.paymentRef,
      message: 'Статус оплаты обновится автоматически через несколько минут.',
    };
  }

  if (result.data.paid && String(result.data.status || '').toUpperCase() === 'PAID') {
    removePendingPaymentEntry(entry.paymentRef);
    return { status: 'paid', paymentRef: entry.paymentRef, message: 'Оплата подтверждена. Подписка оформлена.' };
  }
  if (result.data.failed) {
    removePendingPaymentEntry(entry.paymentRef);
    return { status: 'failed', paymentRef: entry.paymentRef, message: 'Оплата не прошла. Можно попробовать снова.' };
  }
  return {
    status: 'pending',
    paymentRef: entry.paymentRef,
    message: 'Платеж ещё обрабатывается банком. Статус обновится автоматически.',
  };
}
