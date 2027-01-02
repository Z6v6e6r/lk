import { isResidencyPurchaseRoute } from '../../residency/residencyPurchase';
import { readCreatedInvoice, read as readInvoiceStatus } from './invoiceStatus';
import { storefrontInvoice, usesInvoiceJournal } from './storefrontInvoice';
import { checkoutSessionToken, checkoutTransportMatches } from './zeroCheckoutSession';
import { isDirectRecoveryProduct, isSubHabDirectRecoveryProduct, readClosedDirectCheckout, readOrbitCheckoutState, readSubHabCheckoutState, readStorefrontCheckoutClosure } from './directCheckoutRecovery';
import { parseZeroOperationLink } from './zeroCheckoutResume';
import { hasVerifiedCheckoutReset, parseZeroAttempt, type ZeroPaymentAttempt as Attempt } from './zeroCheckoutCustody';
import { accountAttemptKeys, withSubscriptionPromoLock, recordOrdinarySubscriptionAttempt, subscriptionPromoAttemptKey } from './promoCodeAttempt';
import { previewSubscriptionPromoCode, readSubscriptionPromoTransactionPaid, type SubscriptionPromoQuote } from '../../utils/subscriptionPromoCode';
import { apiBuySubscroption, apiConfirmTournamentSubscriptionPurchase, apiCreateTournamentSubscriptionPurchase, request, getServ2Origin, type TournamentSubscriptionConfirmResult } from '../../utils/apiClient';
import { appendCurrentAuthModeToNavigableUrl } from '../../utils/authMode';
import { API_BASE, IS_DEV_RELEASE_CHANNEL, TENANT_KEY, SERV2 } from '../../consts/api_config';
import { ORBIT_PRODUCT_ID, RA_BOOST_PRODUCT_ID } from '../../consts/subscriptionProductIds';
import type { StorefrontBillingOptionId } from './payment';
import { resolveStorefrontBillingTarget, resolveStorefrontPromoTarget, StorefrontPaymentError } from './payment';
import { createStorefrontPromoPayment, hasPromoPaymentAttempt } from './promoPayment';
import { resolveStorefrontPromo } from './promo';
import { ATLANTY_ANNUAL_PRICE_MINOR, ATLANTY_MONTHLY_PRICE_MINOR, holdMonthlyFriendship, isSubHabCatalogue, parseFriendshipTwoHoursProduct, PATRIOTS_MONTHLY_PRICE_MINOR, PATRIOTS_PLAN_ID, PATRIOTS_PRODUCT_ID, RA_BOOST_PRICE_MINOR, RA_BOOST_SALE_ENABLED, SUB_HAB_RECOVERY_ENABLED, SUB_HAB_CLOSURE_ENABLED, SUB_HAB_CANCEL_ENABLED, ORBIT_SALE_ENABLED, TOPOCRATY_MONTHLY_PRICE_MINOR, TOPOCRATY_PLAN_ID, TRK_LETO_OFFER, VSK_PRODUCT_ID } from './catalog';

import { isOrbitStorefront, ORBIT_OFFER_KEY, parseOrbitProductQuote } from './orbitOffer';

export const ZERO_CHECKOUT_RETURN = 'phCheckoutReturn';
const ATTEMPT_PREFIX = 'padlhub_zero_checkout_attempt_v1:';
export const ZERO_PENDING_MESSAGE = 'Покупка уже отправлена. Проверьте результат в личном кабинете. Если результат неясен, обратитесь в поддержку перед повторной оплатой.';

/** Strict opt-in parser: legacy status clients keep their existing compatibility defaults. */
export function parseZeroPrice(payload: unknown, counterKey: string, productId?: string): number {
  let data = payload;
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const record = data as Record<string, unknown>;
    if (record.ok === false) throw new Error('Status unavailable');
    data = record.data ?? data;
  }
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const record = data as Record<string, unknown>;
    if (record.ok === false) throw new Error('Status unavailable');
    data = record.plans ?? record.statuses ?? [data];
  }
  const matches = (Array.isArray(data) ? data : []).filter(row => row && row.counterKey === counterKey);
  if (matches.length !== 1) throw new Error('Counter mismatch');
  const row = matches[0];
  if ((productId && row.productId !== productId) || !Number.isSafeInteger(row.priceMinor) || row.priceMinor <= 0 || row.canPurchase !== true || row.bindingReady !== true
    || typeof row.unlimited !== 'boolean'
    || (!row.unlimited && (!Number.isSafeInteger(row.remainingCount) || row.remainingCount <= 0
      || !Number.isSafeInteger(row.totalLimit) || row.totalLimit < row.remainingCount))) throw new Error('Incomplete or unavailable status');
  return row.priceMinor;
}

export const RA_BOOST_CREATE_DEADLINE_MS = 75_000;

export async function withZeroDeadline<T>(operation: Promise<T>, timeoutMs = 20_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([operation, new Promise<T>((_resolve, reject) => {
      timer = setTimeout(() => reject(new StorefrontPaymentError('Время ожидания истекло. Если покупка отправлена, проверьте её статус перед новой попыткой.')), timeoutMs);
    })]);
  } finally { clearTimeout(timer); }
}

/** One resolved Zero Block offer. `staticPriceMinor` marks an offer with no LK counter. */
export interface ZeroOffer {
  key: string;
  label: string;
  period: string;
  planId: string;
  billingOptionId: StorefrontBillingOptionId;
  target: ReturnType<typeof resolveStorefrontBillingTarget> | null;
  promo: ReturnType<typeof resolveStorefrontPromo> | null;
  /** Catalogue price for direct products the status API does not know about. */
  staticPriceMinor?: number;
  /** Exact opt-in direct product; quote is read from the public Viva resource. */
  liveProductId?: string;
}

const liveProductIds: Record<string, string> = {
  [TRK_LETO_OFFER.key]: TRK_LETO_OFFER.productId,
  vsk: VSK_PRODUCT_ID,
  residency: '4037a3a3-e551-4f9a-a9db-1410e46b8635',
  'ra-boost': RA_BOOST_PRODUCT_ID,
  'friendship-two-hours': '6b98e7e3-5bd3-4e94-9dc3-7723ea52513e',
};

export interface ZeroOfferQuote { priceMinor: number; activationDays?: number; cabinetResidency?: true }

export function isCabinetResidency(key: string): boolean {
  if (key !== 'residency') return false;
  const url = new URL(window.location.href);
  return ['https://padlhub.ru', 'https://www.padlhub.ru'].includes(url.origin)
    && (url.pathname === '/lk_new' || url.pathname === '/lk_new/') && isResidencyPurchaseRoute(url.search);
}

function exactVivaScope(rows: unknown, expected: readonly number[]): boolean {
  if (!Array.isArray(rows) || rows.length !== expected.length) return false;
  const ids = rows.map(row => row?.id);
  return expected.every(id => ids.includes(id));
}

/** Public subscription resources omit admin-only productType/showToUser fields.
 * This proves exact product terms, not catalogue visibility or resident benefits.
 */
export function parseZeroLiveProductQuote(payload: unknown, key: string, catalogue?: 'sub_hab' | 'cabinet'): ZeroOfferQuote {
  if (typeof key !== 'string') throw new Error('Invalid offer key');
  if (key === ORBIT_OFFER_KEY) return parseOrbitProductQuote(payload);
  if (!Object.prototype.hasOwnProperty.call(liveProductIds, key)
    || !payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Product unavailable');
  const product = payload as Record<string, unknown>;
  const publicCard = catalogue === 'sub_hab'
    && (key === 'ra-boost' || key === 'residency' || key === 'friendship-two-hours');
  const terms = key === 'ra-boost' ? { validityDays: 7, visits: 7 } : { validityDays: 30, visits: 30 };
  if (product.id !== liveProductIds[key] || !Number.isSafeInteger(product.cost) || Number(product.cost) <= 0
    || product.validityDays !== terms.validityDays || product.visits !== terms.visits
    || !Number.isSafeInteger(product.activationDays) || Number(product.activationDays) < 0
    || (!publicCard && (product.type !== 'GROUP' || product.variant !== 'BY_VISITS' || product.appliesTo !== 'BOOKING'))
    || ('showToUser' in product && product.showToUser !== true) || product.onlyInternalSale === true
    || ('productType' in product && product.productType !== 'SUBSCRIPTION')) throw new Error('Product terms mismatch');
  const priceMinor = product.discountPrice ?? product.cost;
  if (!Number.isSafeInteger(priceMinor) || Number(priceMinor) <= 0 || Number(priceMinor) > Number(product.cost)) {
    throw new Error('Invalid product price');
  }
  // The storefront confirms the sale, not the set of sessions a subscription can book.
  if (publicCard) {
    if (('currency' in product && product.currency !== 'RUB')
      || (key === 'ra-boost' && (product.cost !== RA_BOOST_PRICE_MINOR || priceMinor !== RA_BOOST_PRICE_MINOR
        || product.activationDays !== 1))
      || (key === 'friendship-two-hours' && parseFriendshipTwoHoursProduct(product, 'sub_hab') !== priceMinor)
      || (key === 'residency' && product.activationDays !== 0)) throw new Error('Product terms mismatch');
    return { priceMinor: Number(priceMinor), activationDays: Number(product.activationDays) };
  }
  function scope(limited: unknown, value: unknown, required: readonly number[]) {
    if (limited === false) return true;
    if (limited !== true || !Array.isArray(value)) return false;
    const ids = value.map(row => row && typeof row === 'object' ? row.id : row);
    return ids.every(id => Number.isSafeInteger(id)) && required.every(id => ids.includes(id));
  }
  if (key === TRK_LETO_OFFER.key) {
    const originalScope = exactVivaScope(product.availableDirections, [4588, 7291, 7608, 7610])
      && exactVivaScope(product.availableTypes, [839, 1613, 2349]);
    const piterScope = exactVivaScope(product.availableDirections, [4588, 5550, 7291, 7608, 7610])
      && exactVivaScope(product.availableTypes, [839, 1013, 1613, 2349]);
    if (!letoSaleEnabled() || ('currency' in product && product.currency !== 'RUB')
      || product.cost !== TRK_LETO_OFFER.priceMinor || priceMinor !== TRK_LETO_OFFER.priceMinor
      || product.activationDays !== 0 || product.validityMonths !== null || product.freezingDays !== 0
      || product.renewalAvailable !== false || product.timeLimitation !== 'NONE'
      || product.hasStudioLimitation !== false || product.hasDirectionLimitation !== true || product.hasTypeLimitation !== true
      || product.hasDayLimitation !== false || product.hasTimeRangeLimitation !== false || product.hasDayTimeLimitation !== false
      || !(originalScope || piterScope)) throw new Error('TRK Leto product unavailable');
  } else if (key === 'vsk') {
    const ids = (value: unknown) => Array.isArray(value) ? value.map(row => row && typeof row === 'object' ? row.id : row).sort((a, b) => a - b) : [];
    const directions = JSON.stringify(ids(product.availableDirections));
    if (product.hasStudioLimitation !== false || product.hasDirectionLimitation !== true || product.hasTypeLimitation !== true
      || (directions !== JSON.stringify([4588, 6975]) && directions !== JSON.stringify([4588, 6975, 6977]))
      || JSON.stringify(ids(product.availableTypes)) !== JSON.stringify([1613, 2349])
      || product.hasDayLimitation !== false || product.hasTimeRangeLimitation !== false || product.hasDayTimeLimitation !== false) {
      throw new Error('VSK product coverage mismatch');
    }
  } else if (key === 'friendship-two-hours') {
    if (!scope(product.hasDirectionLimitation, product.availableDirections, [4588, 5278])
      || !scope(product.hasTypeLimitation, product.availableTypes, [1613, 839])) throw new Error('Product coverage mismatch');
  } else if (key === 'ra-boost') {
    // The cabinet keeps its own sale contract.
    if (catalogue !== 'cabinet' || product.cost !== RA_BOOST_PRICE_MINOR || priceMinor !== RA_BOOST_PRICE_MINOR
      || product.activationDays !== 1 || product.validityMonths !== null || product.freezingDays !== 0
      || product.hasStudioLimitation !== false || product.hasDirectionLimitation !== true || product.hasTypeLimitation !== true
      || product.hasDayLimitation !== false || product.hasTimeRangeLimitation !== false || product.hasDayTimeLimitation !== false) {
      throw new Error('RA Boost product coverage mismatch');
    }
  } else {
    const types = Array.isArray(product.availableTypes) ? product.availableTypes.map(row => row?.id) : [];
    const legacyScope = product.hasDirectionLimitation === false && types.length === 1 && types[0] === 2572;
    const tournamentScope = catalogue === 'cabinet' && product.hasDirectionLimitation === true
      && Array.isArray(product.availableDirections) && product.availableDirections.length === 1
      && product.availableDirections[0]?.id === 7291
      && types.length === 2 && types.includes(839) && types.includes(2572)
      && product.validityMonths === null && product.freezingDays === 0
      && product.hasDayLimitation === false && product.hasTimeRangeLimitation === false && product.hasDayTimeLimitation === false;
    if (catalogue === 'cabinet') {
      if (!tournamentScope || ('currency' in product && product.currency !== 'RUB') || product.cost !== 79000 || priceMinor !== 79000 || product.activationDays !== 0
        || product.hasStudioLimitation !== false || product.hasTypeLimitation !== true
        || ('onlyInternalSale' in product && product.onlyInternalSale !== false)) {
        throw new Error('Cabinet Residency product coverage mismatch');
      }
      return { priceMinor, activationDays: 0, cabinetResidency: true };
    }
    if (product.activationDays !== 0 || product.hasStudioLimitation !== false
      || product.hasTypeLimitation !== true || (!legacyScope && !tournamentScope)) {
      throw new Error('Residency product coverage mismatch');
    }
  }
  return { priceMinor: Number(priceMinor), activationDays: Number(product.activationDays) };
}

export function resolveZeroOffer(key: string): ZeroOffer | null {
  if (typeof key !== 'string') return null;
  if (key === TRK_LETO_OFFER.key) {
    if (!letoSaleEnabled()) return null;
    return { key, label: TRK_LETO_OFFER.label, period: '30 дней', planId: key,
      billingOptionId: TRK_LETO_OFFER.billingOptionId, target: null, promo: null, liveProductId: TRK_LETO_OFFER.productId };
  }
  if (key === ORBIT_OFFER_KEY) return { key, label: 'Орбита', period: '30 дней', planId: key,
    billingOptionId: 'monthly', target: null, promo: null, liveProductId: ORBIT_PRODUCT_ID };
  if (key === 'ra-boost') return { key, label: 'РАбуста', period: '7 дней', planId: key,
    billingOptionId: 'weekly', target: null, promo: null, liveProductId: RA_BOOST_PRODUCT_ID };
  if (Object.prototype.hasOwnProperty.call(liveProductIds, key)) return {
    key, label: key === 'vsk' ? 'Дружба.ВСК' : key === 'residency' ? 'Резидентство ПадлхАБ' : 'Дружба 2.0', period: '30 дней',
    planId: key === 'vsk' || key === 'residency' ? key : 'friendship',
    billingOptionId: key === 'vsk' || key === 'residency' ? 'monthly' : 'monthly-two-hours',
    target: null, promo: null, liveProductId: liveProductIds[key],
  };
  const promo = resolveStorefrontPromo(key);
  if (promo) return { key, label: `${promo.planKey === 'friendship' ? 'Дружба' : promo.planKey === 'academy' ? 'Академия' : 'РА'} · Питер`,
    period: '30 дней', promo, planId: promo.planKey, billingOptionId: 'monthly', target: null };
  // The club subscription is a direct product without a counter: its price is the
  // catalogue price, so it must never be looked up through the status API.
  if (key === 'atlanty' || key === 'atlanty-year') return { key, label: 'ДРУЖБА.АТЛАНТЫ', period: key === 'atlanty-year' ? 'год' : '30 дней', planId: 'atlanty',
    billingOptionId: key === 'atlanty-year' ? 'annual' : 'monthly', target: resolveStorefrontBillingTarget('atlanty', key === 'atlanty-year' ? 'annual' : 'monthly'), promo: null,
    staticPriceMinor: key === 'atlanty-year' ? ATLANTY_ANNUAL_PRICE_MINOR : ATLANTY_MONTHLY_PRICE_MINOR };
  // Клубная подписка Топократов — такой же прямой продукт без счётчика LK.
  if (key === TOPOCRATY_PLAN_ID) return { key, label: 'ДРУЖБА.ТОПОКРАТЫ', period: '30 дней', planId: TOPOCRATY_PLAN_ID,
    billingOptionId: 'monthly', target: resolveStorefrontBillingTarget(TOPOCRATY_PLAN_ID, 'monthly'), promo: null,
    staticPriceMinor: TOPOCRATY_MONTHLY_PRICE_MINOR };
  if (key === PATRIOTS_PLAN_ID) return { key, label: 'ДРУЖБА.ПАТРИОТЫ', period: '30 дней', planId: PATRIOTS_PLAN_ID,
    billingOptionId: 'monthly', target: resolveStorefrontBillingTarget(PATRIOTS_PLAN_ID, 'monthly'), promo: null,
    staticPriceMinor: PATRIOTS_MONTHLY_PRICE_MINOR };
  const labels: Record<string, string> = { friendship: 'Дружба', 'friendship-year': 'Дружба', academy: 'Академия', ra: 'РА', energy5: 'Энергия 5' };
  if (!Object.prototype.hasOwnProperty.call(labels, key)) return null;
  const planId = key === 'friendship-year' ? 'friendship' : key;
  const billingOptionId = key === 'friendship-year' ? 'annual' as const : 'monthly' as const;
  return { key, label: labels[key], period: key === 'friendship-year' ? 'год' : key === 'energy5' ? '60 дней, 5 занятий' : '30 дней',
    planId, billingOptionId, target: resolveStorefrontBillingTarget(planId, billingOptionId), promo: null };
}

/** The public Viva product proves visit redemption coverage; discounts are priced separately at booking. */
export function parsePatriotsProductPrice(payload: unknown): number {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Product unavailable');
  const product = payload as Record<string, unknown>;
  const ids = (value: unknown): number[] => Array.isArray(value)
    ? value.map(row => row && typeof row === 'object' && !Array.isArray(row)
      ? (row as Record<string, unknown>).id : null).filter((id): id is number => Number.isSafeInteger(id))
    : [];
  const directions = ids(product.availableDirections);
  const types = ids(product.availableTypes);
  // 5278/839 grants a booking discount only; adding either to Viva redemption would change the offer.
  if (product.id !== PATRIOTS_PRODUCT_ID || product.cost !== PATRIOTS_MONTHLY_PRICE_MINOR
    || product.validityDays !== 30 || product.visits !== 30
    || product.hasDirectionLimitation !== true || product.hasTypeLimitation !== true
    || ![6181, 6306, 6307].every(id => directions.includes(id))
    || directions.includes(5278) || !types.includes(2349) || types.includes(839)) throw new Error('Product terms mismatch');
  return product.cost;
}

export function isSubHabDirectCheckout(key: string): boolean {
  if (key !== 'residency' && key !== 'ra-boost') return false;
  const url = new URL(window.location.href);
  return isSubHabCatalogue(url.pathname, url.search);
}

export function isSubHabRecoveryOffer(key: string): boolean {
  if (!['residency', 'ra-boost', 'friendship', 'friendship-two-hours', 'ra', 'energy5'].includes(key)) return false;
  const url = new URL(window.location.href);
  return isSubHabCatalogue(url.pathname, url.search);
}

export function usesStrictDirectCheckout(key: string): boolean {
  return key === TRK_LETO_OFFER.key || key === ORBIT_OFFER_KEY || isSubHabDirectCheckout(key);
}

function letoSaleEnabled(): boolean {
  const page = new URL(window.location.href);
  return TRK_LETO_OFFER.saleEnabled && !IS_DEV_RELEASE_CHANNEL
    && ['https://padlhub.ru', 'https://www.padlhub.ru'].includes(page.origin)
    && ['/trk-leto', '/trk-leto/'].includes(page.pathname);
}

export function orbitSaleEnabled(): boolean {
  const url = new URL(window.location.href);
  const supportedHost = url.protocol === 'https:' && ['padlhub.ru', 'www.padlhub.ru'].includes(url.hostname)
    ? !IS_DEV_RELEASE_CHANNEL
    : ['localhost', '127.0.0.1'].includes(url.hostname);
  return supportedHost && isOrbitStorefront(url.pathname) && ORBIT_SALE_ENABLED;
}

function isHeldMonthlyOffer(key: string): boolean {
  return key === 'friendship' && holdMonthlyFriendship(new URL(window.location.href).pathname);
}

export function canOpenZeroOffer(key: string): boolean {
  if (isHeldMonthlyOffer(key)) return hasRecordedZeroAttempt(key);
  if (key === ORBIT_OFFER_KEY) {
    return isOrbitStorefront(new URL(window.location.href).pathname) && (orbitSaleEnabled() || hasRecordedZeroAttempt(key));
  }
  return key === 'ra-boost'
    ? isSubHabDirectCheckout(key) && (RA_BOOST_SALE_ENABLED || hasRecordedZeroAttempt(key))
    : resolveZeroOffer(key) !== null;
}

export function loadZeroOfferQuote(key: string, signal?: AbortSignal): Promise<ZeroOfferQuote> {
  return readZeroOfferQuote(key, signal);
}

export function loadCabinetRaBoostQuote(): Promise<ZeroOfferQuote> {
  return readZeroOfferQuote('ra-boost', undefined, true);
}

async function readZeroOfferQuote(key: string, signal?: AbortSignal, cabinetRaBoost = false): Promise<ZeroOfferQuote> {
  if ((key === 'ra-boost' && !cabinetRaBoost && (!RA_BOOST_SALE_ENABLED || !isSubHabDirectCheckout(key)))
    || (key === ORBIT_OFFER_KEY && !orbitSaleEnabled())) {
    throw new StorefrontPaymentError('Предложение недоступно.');
  }
  const offer = resolveZeroOffer(key);
  if (!offer?.liveProductId) return { priceMinor: await loadZeroOfferPrice(key, signal) };
  const product = await request<unknown>(
    `${API_BASE}/end-user/api/v1/${TENANT_KEY}/products/subscriptions/${offer.liveProductId}`,
    { method: 'GET', cache: 'no-store', signal, retries: 0 },
  );
  try {
    if (product.error) throw new Error('Product unavailable');
    const cabinet = isCabinetResidency(key) && new URL(window.location.href).searchParams.get('buyResidency') === '1';
    const catalogue = cabinet || cabinetRaBoost ? 'cabinet' : isSubHabRecoveryOffer(key) ? 'sub_hab' : undefined;
    const quote = parseZeroLiveProductQuote(product.data, key, catalogue);
    if (key === 'friendship-two-hours') {
      const status = await request<unknown>('/lk/tournaments/summer-subscription/status?counterKey=friendship_two_hours',
        { method: 'GET', cache: 'no-store', baseUrl: getServ2Origin() || '', signal, retries: 0 });
      if (status.error || parseZeroPrice(status.data, 'friendship_two_hours', offer.liveProductId) !== quote.priceMinor) {
        throw new Error('Product and booking status disagree');
      }
    }
    return quote;
  } catch { throw new StorefrontPaymentError('Не удалось подтвердить цену и условия подписки. Обновите данные.'); }
}

export async function loadZeroOfferPrice(key: string, signal?: AbortSignal): Promise<number> {
  if (isHeldMonthlyOffer(key)) throw new StorefrontPaymentError('Предложение недоступно.');
  const offer = resolveZeroOffer(key);
  if (!offer) throw new StorefrontPaymentError('Предложение не найдено.');
  if (offer.promo) return offer.promo.priceMinor;
  if (offer.liveProductId) return (await loadZeroOfferQuote(key, signal)).priceMinor;
  // A direct product without an issued id must fail closed before any price is
  // shown: otherwise the dialog opens, the visitor starts a purchase and the
  // durable attempt marker blocks this browser for nothing.
  if (!offer.target) throw new StorefrontPaymentError('Предложение недоступно.');
  if (key === PATRIOTS_PLAN_ID) {
    const result = await request<unknown>(
      `${API_BASE}/end-user/api/v1/${TENANT_KEY}/products/subscriptions/${encodeURIComponent(PATRIOTS_PRODUCT_ID)}`,
      { method: 'GET', cache: 'no-store', signal, retries: 0 },
    );
    try {
      if (result.error) throw new Error('Product unavailable');
      return parsePatriotsProductPrice(result.data);
    } catch { throw new StorefrontPaymentError('Условия подписки пока не подтверждены. Попробуйте позже.'); }
  }
  if (typeof offer.staticPriceMinor === 'number') {
    if (!Number.isSafeInteger(offer.staticPriceMinor) || offer.staticPriceMinor <= 0) throw new StorefrontPaymentError('Предложение недоступно.');
    return offer.staticPriceMinor;
  }
  const result = await request<unknown>('/lk/tournaments/summer-subscription/status?counterKey=' + encodeURIComponent(offer.target.counterKey),
    { method: 'GET', cache: 'no-store', baseUrl: getServ2Origin() || '', signal, retries: 0 });
  try {
    if (result.error) throw new Error('Status unavailable');
    return parseZeroPrice(result.data, offer.target.counterKey);
  } catch { throw new StorefrontPaymentError('Не удалось подтвердить доступность подписки. Обновите данные или попробуйте позже.'); }
}


function saveAttempt(attempt: Attempt) {
  const value = JSON.stringify(attempt);
  window.localStorage.setItem(ATTEMPT_PREFIX + attempt.key, value);
  if (window.localStorage.getItem(ATTEMPT_PREFIX + attempt.key) !== value) throw new Error('Storage unavailable');
}

/** Never discard an ambiguous legacy pending entry based on its age. */
function hasLegacyPending(key: string): boolean {
  const offer = resolveZeroOffer(key);
  const target = offer?.target || (isSubHabRecoveryOffer(key) && offer?.liveProductId
    ? {counterKey:key === 'friendship-two-hours' ? 'friendship_two_hours' : key === 'ra-boost' ? 'ra_boost' : key} : null);
  if (!target) return false;
  const raw = window.localStorage.getItem('padlhub_tournament_subscription_pending_refs');
  if (!raw) return false;
  const entries: unknown = JSON.parse(raw);
  if (!Array.isArray(entries)) return true;
  return entries.some(e => !e || typeof e !== 'object' || !e.counterKey
    || e.counterKey === target.counterKey);
}
export function hasRecordedZeroAttempt(key: string): boolean {
  try { return window.localStorage.getItem(ATTEMPT_PREFIX + key) !== null; } catch { return true; }
}
export function hasZeroAttempt(key: string): boolean {
  try {
    const recorded = hasRecordedZeroAttempt(key);
    return (recorded && readAttempt(key)?.state !== 'paid') || hasLegacyPending(key)
      || (Boolean(resolveZeroOffer(key)?.promo) && hasPromoPaymentAttempt(key));
  } catch { return true; }
}

export function hasCheckableSubHabAttempt(key: string): boolean {
  const attempt = readAttempt(key);
  return attempt?.state === 'pending' && Boolean(attempt.transactionId);
}

export function canCancelSavedSubHabCheckout(key: string): boolean {
  if (!SUB_HAB_CANCEL_ENABLED || !isSubHabRecoveryOffer(key)) return false;
  const attempt = readAttempt(key);
  return attempt?.state === 'pending' && Boolean(attempt.ownerBinding && attempt.transactionId
    && /^[a-f0-9-]{36}$/.test(attempt.transactionId) && attempt.amountMinor && attempt.amountMinor > 0);
}

function readAttempt(key: string): Attempt | null {
  try { return parseZeroAttempt(window.localStorage.getItem(ATTEMPT_PREFIX + key), key); } catch { return null; }
}

export function clearSubHabCheckoutReturn(key: string): void {
  if (!resolveZeroOffer(key)) return;
  const url = new URL(window.location.href);
  const values = url.searchParams.getAll(ZERO_CHECKOUT_RETURN);
  const promo = url.searchParams.getAll('promoPaymentReturn');
  const clearPromo = resolveZeroOffer(key)?.promo && promo.length === 1 && promo[0] === '1';
  if (values.length && (values.length !== 1 || values[0] !== key)) return;
  if (!values.length && !clearPromo) return;
  if (clearPromo) url.searchParams.delete('promoPaymentReturn');
  url.searchParams.delete(ZERO_CHECKOUT_RETURN);
  window.history.replaceState(window.history.state, '', url.href);
}

function mailReturn(page: URL, target: URL): string {
  const tags = page.searchParams;
  const campaign = tags.get('utm_campaign') ?? '';
  const mail = { utm_source:'unisender', utm_medium:'email', utm_campaign:campaign, utm_content:'ra_boost' };
  if (!tags.has(ZERO_CHECKOUT_RETURN) && /^ph_20[0-9]{2}(0[1-9]|1[0-2])_[a-z]{2,20}$/.test(campaign)
    && Object.entries(mail).every(([k,v]) => tags.getAll(k).length === 1 && tags.get(k) === v)) {
    for (const [k,v] of Object.entries(mail)) target.searchParams.set(k,v);
  }
  return target.href;
}

export function buildZeroReturnUrl(key: string): string {
  const url = new URL(window.location.href);
  // Never echo an OAuth code, tokens or another payment's return parameters to the bank.
  const query = new URLSearchParams();
  for (const name of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term']) {
    const value = url.searchParams.get(name);
    if (key === 'ra-boost' && url.searchParams.getAll('utm_source').includes('unisender')) continue;
    if (value && value.length <= 500) query.set(name, value);
  }
  for (const name of ['offer', 'offerKey']) { const value = url.searchParams.get(name); if (value && resolveStorefrontPromo(value)) query.set(name, value); }
  if (url.searchParams.get('variant') === 'atlanty') query.set('variant', 'atlanty');
  if (url.searchParams.get('plans') === 'ra,academy') query.set('plans', 'ra,academy');
  query.set(ZERO_CHECKOUT_RETURN, key);
  url.search = query.toString();
  url.hash = '';
  const target = new URL(appendCurrentAuthModeToNavigableUrl(url).toString());
  return key === 'ra-boost' ? mailReturn(new URL(window.location.href), target) : target.href;
}

function bankUrl(value: string): string {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Invalid payment URL');
  return url.toString();
}

/** The cabinet and bank return must share browser storage on the same origin. */
export async function createCabinetRaBoostPayment(phone: string, quote: ZeroOfferQuote, canProceed: () => boolean, promoQuote?: SubscriptionPromoQuote) {
  const page = new URL(window.location.href);
  if (!['https://padlhub.ru', 'https://www.padlhub.ru'].includes(page.origin)) {
    throw new StorefrontPaymentError('Откройте личный кабинет на padlhub.ru, чтобы оформить РАбусту.');
  }
  const returnUrl = appendCurrentAuthModeToNavigableUrl(new URL('/sub_hab?phCheckoutReturn=ra-boost', page.origin)).href;
  const aliases = await accountAttemptKeys(RA_BOOST_PRODUCT_ID, phone);
  const key = ATTEMPT_PREFIX + 'ra-boost';
  const recorded = aliases.some(alias => window.localStorage.getItem(alias) !== null ||
    window.localStorage.getItem(key + ':' + alias.split(':').pop()) !== null);
  if (hasZeroAttempt('ra-boost') || recorded) {
    const attempt = parseZeroAttempt(window.localStorage.getItem(key), 'ra-boost');
    if (!canProceed() || !recorded && (!attempt?.ownerBinding ||
        !aliases.some(alias => alias.endsWith(':' + attempt.ownerBinding)))) throw new StorefrontPaymentError(ZERO_PENDING_MESSAGE);
    return { status: 'redirect' as const, paymentUrl: returnUrl };
  }
  return createZeroPaymentAttempt('ra-boost', phone, promoQuote?.toPayMinor ?? quote.priceMinor, canProceed, quote, promoQuote, mailReturn(page, new URL(returnUrl)));
}

export function createZeroPayment(key: string, phone: string, expectedPrice: number, canProceed: () => boolean, expectedQuote?: ZeroOfferQuote | null, promoQuote?: SubscriptionPromoQuote) {
  return createZeroPaymentAttempt(key, phone, expectedPrice, canProceed, expectedQuote, promoQuote);
}

/** All creates follow an explicit trusted card gesture or authenticated dialog confirmation.
 * Durable markers contain no phone, access token or bank URL and never expire on ambiguity.
 */
function vivaBankLink(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 4096 && /^https:\/\/pay\.vivacrm\.ru\/[A-Za-z0-9_/?=&.%~-]+$/.test(value);
}
function letoResultMatches(data: Record<string, unknown>): data is Record<string, unknown> & { transactionId: string } {
  return data.productId === TRK_LETO_OFFER.productId && data.toPay === TRK_LETO_OFFER.priceMinor
    && typeof data.transactionId === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(data.transactionId)
    && (data.id === undefined || data.id === data.transactionId);
}
const letoEnded = (state: unknown) => state === 'EXPIRED' || state === 'REFUNDED' || state === 'INVOICE_EXPIRED';
const letoRestart = () => ({ status: 'restart' as const, message: 'Предыдущая покупка закрыта. Для новой покупки подтвердите цену ещё раз.' });

async function createZeroPaymentAttempt(key: string, phone: string, expectedPrice: number, canProceed: () => boolean, expectedQuote?: ZeroOfferQuote | null, promoQuote?: SubscriptionPromoQuote, cabinetRaBoostReturnUrl?: string) {
  const offer = resolveZeroOffer(key);
  if (!offer || !phone.trim() || !Number.isSafeInteger(expectedPrice) || (promoQuote ? expectedPrice < 0 : expectedPrice <= 0)) throw new StorefrontPaymentError('Проверьте предложение и профиль.');
  if (!navigator.locks || !window.crypto?.randomUUID) throw new StorefrontPaymentError('Для оформления откройте страницу в актуальном Safari или Chrome по HTTPS.');
  const cabinetRaBoost = cabinetRaBoostReturnUrl !== undefined;
  const recordAmount = cabinetRaBoost || isSubHabRecoveryOffer(key) || Boolean(offer.promo || offer.liveProductId || offer.target?.directProductId);
  const sharedProductId = offer.liveProductId || offer.promo?.productId || resolveStorefrontPromoTarget(offer.planId, offer.billingOptionId)?.directProductId;
  if (promoQuote && ((!cabinetRaBoost && (!isSubHabRecoveryOffer(key) || !canOpenZeroOffer(key)))
    || promoQuote.productId !== sharedProductId || promoQuote.toPayMinor !== expectedPrice
    || (!offer.liveProductId && !offer.target?.directProductId && expectedPrice === 0))) {
    throw new StorefrontPaymentError('Промокод недоступен для этого предложения.');
  }
  const create = () => navigator.locks.request(ATTEMPT_PREFIX + key, { ifAvailable: true }, async lock => {
    if (!lock || hasZeroAttempt(key)) throw new StorefrontPaymentError(ZERO_PENDING_MESSAGE);
    const quote = await readZeroOfferQuote(key, undefined, cabinetRaBoost);
    let price = quote.priceMinor;
    if (promoQuote) {
      const currentPromo = await previewSubscriptionPromoCode(promoQuote.productId, phone, promoQuote.promoCode);
      if (currentPromo.sumMinor !== quote.priceMinor || currentPromo.sumMinor !== promoQuote.sumMinor
        || currentPromo.discountMinor !== promoQuote.discountMinor || currentPromo.toPayMinor !== promoQuote.toPayMinor) {
        throw new StorefrontPaymentError('Стоимость изменилась. Примените промокод снова и подтвердите новую цену.');
      }
      price = currentPromo.toPayMinor;
    }
    if (!canProceed()) throw new StorefrontPaymentError('Оформление закрыто.');
    if (price !== expectedPrice) throw new StorefrontPaymentError('Цена изменилась. Обновите данные и подтвердите новую цену.');
    if (offer.liveProductId && (!expectedQuote || expectedQuote.priceMinor !== quote.priceMinor
      || expectedQuote.cabinetResidency !== quote.cabinetResidency || expectedQuote.activationDays !== quote.activationDays)) {
      throw new StorefrontPaymentError('Условия активации изменились. Обновите данные перед оплатой.');
    }
    const ownerBinding = (await subscriptionPromoAttemptKey(sharedProductId || key, phone)).split(':').pop()!;
    if (!canProceed()) throw new StorefrontPaymentError('Оформление закрыто.');
    const attempt: Attempt = { key, paymentRef: `zero-${window.crypto.randomUUID()}`, state: 'pending', ownerBinding,
      ...(recordAmount || quote.cabinetResidency || key === TRK_LETO_OFFER.key ? { amountMinor: price } : {}) };
    const returnUrl = cabinetRaBoostReturnUrl ?? buildZeroReturnUrl(key);
    try { saveAttempt(attempt); }
    catch { throw new StorefrontPaymentError('Разрешите сохранение данных сайта, чтобы продолжить оформление.'); }
    let rejectedBeforeCreate = false;
    try {
      if (sharedProductId) await recordOrdinarySubscriptionAttempt(sharedProductId, phone, { paymentRef: attempt.paymentRef, ...(!offer.promo && !offer.liveProductId && !offer.target?.directProductId && offer.target ? { counterKey: offer.target.counterKey, annual: offer.billingOptionId === 'annual' } : {}) });
      if (!canProceed()) throw new Error('Checkout cancelled');
      if (offer.promo) {
        // Share the existing promo lock/marker with sub_hab. Only return URL differs.
        const result = await createStorefrontPromoPayment(key, phone, returnUrl, expectedPrice, canProceed);
        if (result.transactionId) saveAttempt({ ...attempt, transactionId: result.transactionId });
        return result;
      }
      const target = offer.target;
      const directProductId = offer.liveProductId || target?.directProductId;
      if (directProductId) {
        if (SUB_HAB_RECOVERY_ENABLED && isSubHabRecoveryOffer(key) && key !== 'ra-boost' &&
            !IS_DEV_RELEASE_CHANNEL && usesInvoiceJournal(key)) {
          const token = checkoutSessionToken();
          const ownKey = await subscriptionPromoAttemptKey(directProductId, phone);
          const active = () => canProceed() && !!token && checkoutSessionToken() === token && checkoutTransportMatches(token);
          const bound = () => active() && window.localStorage.getItem(ATTEMPT_PREFIX + key) === JSON.stringify(attempt)
            && window.localStorage.getItem(ownKey) === JSON.stringify({kind:'ordinary',paymentRef:attempt.paymentRef});
          if (!token || !bound()) throw new Error('Checkout changed');
          const transactionId = await storefrontInvoice(attempt,directProductId,token,bound,
            {returnUrl,...(promoQuote ? {promoCode:promoQuote.promoCode.trim()} : {})}, () => {
              if (!bound()) return;
              window.localStorage.removeItem(ATTEMPT_PREFIX + key);
              window.localStorage.removeItem(ownKey);
              rejectedBeforeCreate = true;
            });
          if (rejectedBeforeCreate) throw new StorefrontPaymentError('Счёт не создан. Обновите страницу и проверьте условия покупки.');
          if (!transactionId || !bound()) throw new Error('Unknown invoice');
          const saved = {...attempt,transactionId};
          saveAttempt(saved);
          await recordOrdinarySubscriptionAttempt(directProductId,phone,{transactionId,paymentRef:attempt.paymentRef});
          const current = () => active() && window.localStorage.getItem(ATTEMPT_PREFIX + key) === JSON.stringify(saved)
            && window.localStorage.getItem(ownKey) === JSON.stringify({kind:'ordinary',transactionId,paymentRef:attempt.paymentRef});
          const outcome = await readCreatedInvoice(key,directProductId,transactionId,price,token,current);
          if (!current()) throw new Error('Checkout changed');
          if (outcome.status === 'redirect') return {status:'redirect' as const,paymentUrl:outcome.paymentUrl};
          if (outcome.status === 'paid') return {status:'settled' as const,message:outcome.message};
          return {status:'pending' as const,message:outcome.message};
        }
        const result = await apiBuySubscroption(directProductId, phone, {
          baseRedirectUrl: returnUrl, successUrl: returnUrl, failUrl: returnUrl, retries: 0,
          ...(directProductId === RA_BOOST_PRODUCT_ID || key === TRK_LETO_OFFER.key ? { expectedAmountMinor: price } : {}),
          ...(promoQuote ? { promoCode: promoQuote.promoCode } : {}),
        });
        if (key === TRK_LETO_OFFER.key && result.error?.status === 409 && !result.data) {
          const refusal = result.error.raw;
          if (refusal && typeof refusal === 'object' && 'code' in refusal && refusal.code === 'TRK_LETO_UNAVAILABLE'
            && 'providerAttempted' in refusal && refusal.providerAttempted === false) {
            const accountKey = await subscriptionPromoAttemptKey(directProductId, phone);
            const shared = window.localStorage.getItem(accountKey);
            if (readAttempt(key)?.paymentRef === attempt.paymentRef
              && shared === JSON.stringify({ kind: 'ordinary', paymentRef: attempt.paymentRef })) {
              window.localStorage.removeItem(accountKey);
              window.localStorage.removeItem(ATTEMPT_PREFIX + key);
              rejectedBeforeCreate = true;
              throw new StorefrontPaymentError('Оформление «Дружба.Лето» недоступно. Счёт не создан.');
            }
          }
        }
        if (directProductId === RA_BOOST_PRODUCT_ID && result.error) {
          const refusal = result.error.raw;
          if (refusal && typeof refusal === 'object' && 'providerAttempted' in refusal && refusal.providerAttempted === false) {
            window.localStorage.removeItem(ATTEMPT_PREFIX + key);
            window.localStorage.removeItem(await subscriptionPromoAttemptKey(directProductId, phone));
            rejectedBeforeCreate = true;
            const code = 'code' in refusal ? refusal.code : null;
            throw new StorefrontPaymentError(code === 'RA_BOOST_ALREADY_ACTIVE'
              ? 'У вас уже есть действующая РАбуста. Новая покупка доступна после окончания срока.'
              : code === 'RA_BOOST_PREVIOUS_ATTEMPT_PENDING'
                ? 'Предыдущая покупка ещё проверяется. Проверьте статус оплаты или обратитесь в поддержку.'
                : 'Сейчас не удалось подтвердить возможность покупки РАбусты. Счёт не создан.');
          }
        }
        if (result.error || !result.data) throw new Error('Unknown result');
        const { paymentUrl, paid, toPay } = result.data;
        const ids = [result.data.transactionId, result.data.id].filter((id): id is string => typeof id === 'string' && Boolean(id.trim()));
        if (new Set(ids).size > 1) throw new Error('Conflicting transaction ids');
        const transactionId = ids[0];
        // The read-only product check precedes the write; the transaction response
        // must still confirm the amount before the visitor is sent to the bank.
        const verifyInvoice = quote.cabinetResidency || cabinetRaBoost || usesStrictDirectCheckout(key) || isSubHabRecoveryOffer(key);
        const letoData = result.data as unknown as Record<string, unknown>;
        if (key === TRK_LETO_OFFER.key && letoResultMatches(letoData) && paymentUrl === undefined && paid === undefined
          && (letoData.state === 'ACTIVE' || letoEnded(letoData.state))) {
          const accountKey = await subscriptionPromoAttemptKey(directProductId, phone);
          if (!canProceed() || readAttempt(key)?.paymentRef !== attempt.paymentRef
            || window.localStorage.getItem(accountKey) !== JSON.stringify({ kind: 'ordinary', paymentRef: attempt.paymentRef })) {
            throw new Error('Checkout changed');
          }
          if (letoEnded(letoData.state)) {
            window.localStorage.removeItem(accountKey);
            window.localStorage.removeItem(ATTEMPT_PREFIX + key);
            return letoRestart();
          }
          saveAttempt({ ...attempt, transactionId });
          await recordOrdinarySubscriptionAttempt(directProductId, phone, { transactionId, paymentRef: attempt.paymentRef });
          return { status: 'settled' as const, message: 'У вас уже есть действующая подписка «Дружба.Лето». Новый счёт не создан.' };
        }
        const letoInvoiceInvalid = key === TRK_LETO_OFFER.key && (
          !letoResultMatches(letoData) || letoData.state !== 'UNPAID' || paid !== false || !vivaBankLink(paymentUrl)
          || price !== TRK_LETO_OFFER.priceMinor
        );
        const legacySettled = !promoQuote && key !== TRK_LETO_OFFER.key && key !== ORBIT_OFFER_KEY && paid === true && toPay === 0;
        const priceMismatch = toPay !== price && !legacySettled;
        const cabinetInvalid = quote.cabinetResidency && (paid === true || toPay !== 79000 || !vivaBankLink(paymentUrl)
          || !transactionId || !parseZeroOperationLink(result.data, Date.now(), { transactionId, productId: directProductId, amountMinor: 79000 }));
        const unverifiedInvoice = cabinetInvalid || letoInvoiceInvalid || priceMismatch || (verifyInvoice && (!transactionId || (paid === true && Boolean(paymentUrl))))
          || Boolean(promoQuote && price === 0 && paymentUrl);
        if (transactionId) {
          // Keep custody of an unverified invoice and block subsequent attempts to resume its link.
          saveAttempt({ ...attempt, transactionId, state: verifyInvoice && unverifiedInvoice ? 'failed' : 'pending' });
          if (sharedProductId) await recordOrdinarySubscriptionAttempt(sharedProductId, phone, { transactionId, paymentRef: attempt.paymentRef });
        }
        if (unverifiedInvoice) throw new Error('Transaction terms unverified');
        if (quote.cabinetResidency && transactionId && paymentUrl && canProceed()) {
          // The cabinet creates directly in Viva. Register its verified ID before leaving for the bank.
          // This keepalive read never selects a URL or creates another invoice.
          const token = checkoutSessionToken();
          if (token && checkoutTransportMatches(token)) {
            void readInvoiceStatus({ offer: key, transactionId, amountMinor: price }, directProductId, token,
              false, () => canProceed() && checkoutSessionToken() === token).catch(() => undefined);
          }
        }
        if (paymentUrl) return { status: 'redirect' as const, paymentUrl: bankUrl(paymentUrl) };
        if (paid === true && (toPay == null || toPay === 0)) {
          saveAttempt({ ...attempt, state: 'paid', ...(transactionId ? { transactionId } : {}) });
          if (sharedProductId) await recordOrdinarySubscriptionAttempt(sharedProductId, phone, { paid: true });
          return { status: 'settled' as const, message: 'Оплата подтверждена. Подписка оформлена.' };
        }
        throw new Error('Unknown result');
      }
      if (!target) throw new Error('Missing purchase target');
      const result = await apiCreateTournamentSubscriptionPurchase({
        clientPhone: phone, counterKey: target.counterKey, planType: target.planType,
        paymentRef: attempt.paymentRef, baseRedirectUrl: returnUrl, successUrl: returnUrl, failUrl: returnUrl,
        ...(promoQuote ? { productId: promoQuote.productId, promoCode: promoQuote.promoCode, expectedPromoQuote: promoQuote } : {}),
      });
      if (promoQuote && result.error) {
        const raw = result.error.raw;
        const receipt = raw && typeof raw === 'object' && 'promoAttempt' in raw ? raw.promoAttempt : null;
        if (receipt && typeof receipt === 'object' && 'schemaVersion' in receipt && receipt.schemaVersion === 1
          && 'providerAttempted' in receipt && receipt.providerAttempted === false
          && 'paymentRef' in receipt && receipt.paymentRef === attempt.paymentRef) {
          window.localStorage.removeItem(ATTEMPT_PREFIX + key);
          window.localStorage.removeItem(await subscriptionPromoAttemptKey(promoQuote.productId, phone));
          rejectedBeforeCreate = true;
          throw new StorefrontPaymentError(result.error.message);
        }
      }
      if (result.error || !result.data || (result.data.paymentRef && result.data.paymentRef !== attempt.paymentRef)) throw new Error('Unknown result');
      const transactionId = result.data.transactionId;
      const matchesInvoice = result.data.toPayMinor === price
        && (attempt.amountMinor === undefined || Boolean(transactionId) && result.data.paymentRef === attempt.paymentRef
          && result.data.counterKey === target.counterKey)
        && (!promoQuote || result.data.productId === promoQuote.productId
          && result.data.paymentRef === attempt.paymentRef && Boolean(transactionId));
      if (transactionId && matchesInvoice) saveAttempt({ ...attempt, transactionId });
      if (result.data.paymentUrl) {
        if (!matchesInvoice) {
          if (isSubHabRecoveryOffer(key)) saveAttempt({ ...attempt, transactionId: transactionId || undefined, state: 'failed' });
          throw new Error('Transaction terms unverified');
        }
        return { status: 'redirect' as const, paymentUrl: bankUrl(result.data.paymentUrl) };
      }
      // Missing price/URL is never payment evidence. Confirm the already stored ref.
      const confirmed = await confirmZeroPaymentOwned(key);
      return confirmed.status === 'paid' ? { status: 'settled' as const, message: confirmed.message }
        : { status: 'pending' as const, message: confirmed.message };
    } catch (failure) {
      if (rejectedBeforeCreate) throw failure;
      throw new StorefrontPaymentError('Не удалось подтвердить результат покупки. Не повторяйте оплату: проверьте статус или обратитесь в поддержку.');
    }
  });
  return sharedProductId ? withSubscriptionPromoLock(sharedProductId, phone, create, true) : create();
}

export async function confirmZeroPayment(key: string) {
  if (!navigator.locks) return { status: 'pending' as const, message: ZERO_PENDING_MESSAGE };
  return navigator.locks.request(ATTEMPT_PREFIX + key, { ifAvailable: true }, lock => lock
    ? confirmZeroPaymentOwned(key) : Promise.resolve({ status: 'pending' as const, message: ZERO_PENDING_MESSAGE }));
}
function matchesManagedAttempt(result: TournamentSubscriptionConfirmResult, attempt: Attempt, counterKey: string): boolean {
  if (result.paymentRef !== attempt.paymentRef || result.counterKey != null && result.counterKey !== counterKey
    || attempt.transactionId && attempt.transactionId !== result.transactionId) return false;
  if (attempt.amountMinor === undefined) return true;
  if (result.counterKey !== counterKey || !result.transactionId) return false;
  if (result.toPayMinor === attempt.amountMinor) return true;
  if (!attempt.transactionId) return false;
  // Viva may report zero remaining after paying the exact previously bound invoice.
  if (result.paid && result.status === 'PAID' && (result.toPayMinor === 0 || result.toPayMinor == null)) return true;
  return !SUB_HAB_RECOVERY_ENABLED && result.toPayMinor == null;
}

/** Caller holds the same offer lock used by create/renewal. */
async function confirmZeroPaymentOwned(key: string) {
  // A local attempt or a transaction status is not proof of an issued entitlement.
  if (key === TRK_LETO_OFFER.key) return { status: 'pending' as const, message: ZERO_PENDING_MESSAGE };
  const offer = resolveZeroOffer(key);
  const attempt = readAttempt(key);
  if (attempt?.state === 'paid') return { status: 'paid' as const, message: 'Оплата подтверждена. Подписка оформлена.' };
  if (offer && attempt?.state === 'pending' && attempt.transactionId
    && (attempt.amountMinor === undefined || offer.liveProductId || offer.target?.directProductId)) {
    const paid = await readSubscriptionPromoTransactionPaid(attempt.transactionId);
    if (readAttempt(key)?.paymentRef !== attempt.paymentRef) return { status: 'pending' as const, message: ZERO_PENDING_MESSAGE };
    if (paid) {
      saveAttempt({ ...attempt, state: 'paid' });
      return { status: 'paid' as const, message: 'Оплата подтверждена. Подписка оформлена.' };
    }
  }
  if (!offer || !attempt || !offer.target || offer.target.directProductId) {
    return { status: 'pending' as const, message: ZERO_PENDING_MESSAGE };
  }
  if (attempt.state !== 'pending') return { status: attempt.state,
    message: 'Оплата не прошла. Обратитесь в поддержку перед новой попыткой.' };
  const result = await apiConfirmTournamentSubscriptionPurchase(attempt.paymentRef, {
    counterKey: offer.target.counterKey, planType: offer.billingOptionId === 'annual' ? null : 'friendship',
  });
  if (readAttempt(key)?.paymentRef !== attempt.paymentRef) return { status: 'pending' as const, message: ZERO_PENDING_MESSAGE };
  if (!result.error && result.data?.paid === true && result.data.status === 'PAID' && !result.data.failed
    && (attempt.amountMinor === undefined && !attempt.transactionId || matchesManagedAttempt(result.data, attempt, offer.target.counterKey))) {
    saveAttempt({ ...attempt, state: 'paid' });
    return { status: 'paid' as const, message: 'Оплата подтверждена. Подписка оформлена.' };
  }
  // FAILED can be a locally archived, uncertain payment. Never release its guard.
  return { status: 'pending' as const, message: ZERO_PENDING_MESSAGE };
}

/** Resume only the saved account/offer attempt. Never issue a purchase POST here. */
// The browser may have lost one or both markers. Only the authenticated server
// can recover an order. Missing markers never authorize a new purchase here.
async function resumeLeto(phone: string, current: () => boolean, mode: 'resume' | 'status-only' | 'cancel') {
  const { key, productId, priceMinor } = TRK_LETO_OFFER;
  const pending = { status: 'pending' as const, message: 'Не удалось подтвердить статус счёта. Не платите повторно. Обратитесь в поддержку для сверки покупки.' };
  if (!letoSaleEnabled() || mode === 'cancel' || !phone.trim() || !current()) return pending;
  const accountKey = await subscriptionPromoAttemptKey(productId, phone);
  return navigator.locks.request(accountKey, { ifAvailable: true }, async ownerLock => {
    if (!ownerLock || !current()) return pending;
    const localKey = ATTEMPT_PREFIX + key;
    return navigator.locks.request(localKey, { ifAvailable: true }, async lock => {
      if (!lock || !current()) return pending;
      const local = window.localStorage.getItem(localKey), sharedRaw = window.localStorage.getItem(accountKey);
      const attempt = parseZeroAttempt(local, key);
      let shared;
      try { shared = JSON.parse(sharedRaw || 'null'); } catch { return pending; }
      if (local !== null && (!attempt || attempt.state !== 'pending' || !attempt.ownerBinding
        || attempt.ownerBinding !== accountKey.split(':').pop() || attempt.amountMinor != null && attempt.amountMinor !== priceMinor)) return pending;
      if (sharedRaw !== null && (shared?.kind !== 'ordinary' || !/^zero-[a-z0-9-]{36}$/.test(shared.paymentRef)
        || shared.paid != null || attempt && shared.paymentRef !== attempt.paymentRef
        || attempt?.transactionId && shared.transactionId != null && shared.transactionId !== attempt.transactionId)) return pending;
      const transactionId = attempt?.transactionId ?? shared?.transactionId;
      if (transactionId !== undefined && (typeof transactionId !== 'string' || !/^[a-f0-9-]{36}$/i.test(transactionId))) return pending;
      const result = await request<Record<string, unknown>>(new URL(SERV2).origin + '/lk/subscriptions/trk-leto/purchase', {
        method: 'POST', auth: true, retries: 0, redirect: 'error', cache: 'no-store',
        body: JSON.stringify({ action: mode === 'resume' ? 'resume' : 'status', amountMinor: priceMinor, transactionId }),
      });
      const data = result.data;
      if (!current() || window.localStorage.getItem(localKey) !== local || window.localStorage.getItem(accountKey) !== sharedRaw
        || result.error || !data || !letoResultMatches(data) || transactionId && data.transactionId !== transactionId) return pending;
      if (data.state === 'UNPAID') {
        if (data.paid !== false || (mode === 'resume' ? !vivaBankLink(data.paymentUrl) : data.paymentUrl !== undefined)) return pending;
        const paymentRef = attempt?.paymentRef ?? shared?.paymentRef ?? 'zero-' + window.crypto.randomUUID();
        saveAttempt({ key, paymentRef, transactionId: data.transactionId, state: 'pending',
          ownerBinding: accountKey.split(':').pop(), amountMinor: priceMinor });
        window.localStorage.setItem(accountKey, JSON.stringify({ kind: 'ordinary', paymentRef, transactionId: data.transactionId }));
        if (mode === 'resume' && vivaBankLink(data.paymentUrl)) return { status: 'redirect' as const, paymentUrl: bankUrl(data.paymentUrl) };
        return { status: 'pending' as const, message: 'Счёт ещё не оплачен. Можно продолжить оплату по прежнему счёту.' };
      }
      if (data.paymentUrl !== undefined || data.paid !== undefined) return pending;
      if (data.state === 'ACTIVE') return { status: 'paid' as const, message: 'Оплата подтверждена. Подписка «Дружба.Лето» действует.' };
      if (!letoEnded(data.state)) return pending;
      if (sharedRaw !== null) window.localStorage.removeItem(accountKey);
      if (local !== null) window.localStorage.removeItem(localKey);
      return letoRestart();
    });
  });
}

export async function resumeZeroPayment(key: string, phone: string, canProceed: () => boolean, mode: 'resume' | 'status-only' | 'cancel' = 'resume') {
  const subHabDirect = usesStrictDirectCheckout(key);
  const pending = { status: 'pending' as const, message: subHabDirect
    ? 'Не удалось подтвердить статус оплаты. Проверьте подписки в личном кабинете или обратитесь в поддержку.'
    : ZERO_PENDING_MESSAGE };
  if (!navigator.locks || mode === 'cancel' && !canCancelSavedSubHabCheckout(key)) return pending;
  if (key === TRK_LETO_OFFER.key) return resumeLeto(phone, canProceed, mode);
  return navigator.locks.request(ATTEMPT_PREFIX + key, { ifAvailable: true }, async lock => {
    const offer = resolveZeroOffer(key), attempt = readAttempt(key);
    if (!lock || !offer || !attempt || !phone.trim() || !canProceed()) return pending;
    const raw = window.localStorage.getItem(ATTEMPT_PREFIX + key);
    const current = () => canProceed() && window.localStorage.getItem(ATTEMPT_PREFIX + key) === raw;
    const paid = { status: 'paid' as const, message: subHabDirect
      ? 'Оплата подтверждена. Проверьте подписку в личном кабинете.'
      : 'Оплата подтверждена. Подписка оформлена.' };
    const productId = offer.liveProductId || offer.promo?.productId || resolveStorefrontPromoTarget(offer.planId, offer.billingOptionId)?.directProductId;
    const accountKey = await subscriptionPromoAttemptKey(productId || key, phone);
    if (!current()) return pending;
    const cabinet = isCabinetResidency(key);
    if (attempt.ownerBinding && attempt.ownerBinding !== accountKey.split(':').pop()) return pending;
    const usesClosure = SUB_HAB_CLOSURE_ENABLED && isSubHabRecoveryOffer(key) && attempt.amountMinor !== undefined
      && attempt.amountMinor > 0 && Boolean(attempt.transactionId) && (key === 'friendship' || isSubHabDirectRecoveryProduct(productId));
    let resetProbe: Awaited<ReturnType<typeof apiConfirmTournamentSubscriptionPurchase>> | null = null;
    if (key === 'friendship' && offer.target && attempt.state !== 'paid' && !usesClosure) {
      const response = await apiConfirmTournamentSubscriptionPurchase(attempt.paymentRef, { counterKey: 'friendship', planType: 'friendship' });
      if (!current()) return pending;
      resetProbe = response;
      if (!response.error && (!attempt.transactionId || response.data?.transactionId === attempt.transactionId)
        && hasVerifiedCheckoutReset(response.data, attempt.paymentRef, 'friendship')) {
        return navigator.locks.request(accountKey, { ifAvailable: true }, lock => {
          if (!lock || !current()) return pending;
          // Do not clear another active ordinary/promo attempt that replaced this browser's marker.
          const sharedRaw = window.localStorage.getItem(accountKey);
          let shared;
          try { shared = JSON.parse(sharedRaw || 'null'); } catch { return pending; }
          if (shared && (shared.kind !== 'ordinary' || !(shared.paymentRef === attempt.paymentRef
            || attempt.transactionId && shared.transactionId === attempt.transactionId))) return pending;
          const legacyRaw = window.localStorage.getItem('padlhub_tournament_subscription_pending_refs');
          let legacy;
          try { legacy = JSON.parse(legacyRaw || '[]'); } catch { return pending; }
          if (!Array.isArray(legacy)) return pending;
          const retained = legacy.filter(row => row?.paymentRef !== attempt.paymentRef);
          if (!current()) return pending;
          if (sharedRaw !== null) window.localStorage.removeItem(accountKey);
          if (legacyRaw !== null) window.localStorage.setItem('padlhub_tournament_subscription_pending_refs', JSON.stringify(retained));
          window.localStorage.removeItem(ATTEMPT_PREFIX + key);
          return { status: 'restart' as const, message: 'Старая неоплаченная покупка закрыта. Можно оформить подписку заново.' };
        });
      }
    }

    if (!attempt.ownerBinding) {
      // Migrate only an existing account-scoped marker, never infer ownership from a ref.
      if (!productId) return pending;
      let shared;
      try { shared = JSON.parse(window.localStorage.getItem(accountKey) || 'null'); } catch { return pending; }
      if (shared?.kind !== 'ordinary' || !(shared.paymentRef === attempt.paymentRef
        || attempt.transactionId && shared.transactionId === attempt.transactionId)) return pending;
    }
    if (attempt.state === 'paid' && !cabinet) return paid;
    const isOrbit = key === ORBIT_OFFER_KEY;
    const { transactionId, paymentRef, amountMinor } = attempt;
    const usesSubHabProof = SUB_HAB_RECOVERY_ENABLED && isSubHabRecoveryOffer(key) && isSubHabDirectRecoveryProduct(productId)
      && amountMinor !== undefined && amountMinor > 0;
    const usesArchiveProof = isOrbit || usesSubHabProof || usesClosure;
    if (attempt.state !== 'pending' && !(cabinet && attempt.state === 'paid') && !usesArchiveProof) return pending;
    async function releaseClosedDirectAttempt(readClosed: (id: string, unchanged: () => boolean) => Promise<boolean>) {
      if (!transactionId) return pending;
      const sharedRaw = window.localStorage.getItem(accountKey);
      let shared;
      try { shared = JSON.parse(sharedRaw || 'null'); } catch { return pending; }
      if (shared && (shared.kind !== 'ordinary' || shared.paid === true || shared.transactionId && shared.transactionId !== transactionId
        || !(shared.transactionId === transactionId || shared.paymentRef === paymentRef))) return pending;
      const unchanged = () => current() && window.localStorage.getItem(accountKey) === sharedRaw;
      if (!await readClosed(transactionId, unchanged) || !unchanged()) return pending;
      return navigator.locks.request(accountKey, { ifAvailable: true }, lock => {
        if (!lock || !unchanged()) return pending;
        if (key === 'friendship') {
          const legacyRaw = window.localStorage.getItem('padlhub_tournament_subscription_pending_refs');
          if (legacyRaw !== null) {
            let entries;
            try { entries = JSON.parse(legacyRaw); } catch { return pending; }
            if (!Array.isArray(entries)) return pending;
            window.localStorage.setItem('padlhub_tournament_subscription_pending_refs', JSON.stringify(entries.filter(row => row?.paymentRef !== paymentRef)));
          }
        }
        if (sharedRaw !== null) window.localStorage.removeItem(accountKey);
        window.localStorage.removeItem(ATTEMPT_PREFIX + key);
        return { status: 'restart' as const, message: 'Неоплаченный счёт закрыт. Можно оформить подписку заново.' };
      });
    }
    async function readNewClosure(unchanged: () => boolean) {
      if (!transactionId || !amountMinor || !productId) return null;
      return readStorefrontCheckoutClosure({ productId, transactionId, amountMinor,
        ...(key === 'friendship' ? { paymentRef } : {}),
        action: mode === 'status-only' ? 'status' : mode }, unchanged);
    }
    function cancellationPending() {
      return { status: 'pending' as const, message: 'Отмена пока не подтверждена. Проверьте статус этого счёта позже.' };
    }
    if (key === 'friendship' && usesClosure) {
      const observation: { proof?: Awaited<ReturnType<typeof readNewClosure>>; unchanged?: () => boolean } = {};
      const result = await releaseClosedDirectAttempt(async (_id, unchanged) => {
        observation.unchanged = unchanged;
        observation.proof = await readNewClosure(unchanged);
        return observation.proof?.state === 'closed';
      });
      if (result.status === 'restart' || !current()) return result;
      const proof = observation.unchanged?.() ? observation.proof : null;
      if (proof?.state === 'active' && mode === 'resume') return { status: 'redirect' as const, paymentUrl: proof.paymentUrl };
      if (proof?.state === 'cancel-unavailable') {
        return { status: 'pending' as const, message: 'Досрочная отмена недоступна для этого способа оплаты. Счёт можно оплатить до истечения срока.' };
      }
      if (proof?.state === 'cancel-pending' || mode === 'cancel') return cancellationPending();
    }
    if (mode === 'cancel' && !usesClosure) return pending;
    if (!usesClosure && !usesSubHabProof && isDirectRecoveryProduct(productId) && transactionId) {
      const result = await releaseClosedDirectAttempt((id, unchanged) => readClosedDirectCheckout(productId, id, unchanged));
      if (result.status === 'restart' || !current()) return result;
    }
    if (offer.target && !offer.target.directProductId && !offer.liveProductId && !offer.promo) {
      const result = resetProbe || await apiConfirmTournamentSubscriptionPurchase(attempt.paymentRef, {
        counterKey: offer.target.counterKey, planType: offer.billingOptionId === 'annual' ? null : 'friendship',
      });
      if ((usesClosure || key === 'friendship-year') && current() && !result.error && result.data?.transactionId === transactionId
        && hasVerifiedCheckoutReset(result.data, paymentRef, offer.target.counterKey)) {
        return releaseClosedDirectAttempt(async (_id, unchanged) => unchanged());
      }
      if (!current() || result.error || !result.data || result.data.failed
        || !matchesManagedAttempt(result.data, attempt, offer.target.counterKey)) return pending;
      if (result.data.paid === true && result.data.status === 'PAID') {
        saveAttempt({ ...attempt, state: 'paid' });
        return { status: 'paid' as const, message: 'Оплата подтверждена. Подписка оформлена.' };
      }
      if (mode === 'status-only' || usesClosure) return pending;
      if (amountMinor !== undefined && !result.data.expiresAt) return pending;
      const paymentUrl = parseZeroOperationLink(result.data);
      if (!paymentUrl || result.data.paid) return pending;
      if (amountMinor !== undefined && !transactionId && result.data.transactionId) {
        saveAttempt({ ...attempt, transactionId: result.data.transactionId });
      }
      return { status: 'redirect' as const, paymentUrl };
    }
    if (!attempt.transactionId) return pending;
    const confirmCabinet = async () => {
      const token = checkoutSessionToken();
      if (!token || !productId || !current() || !checkoutTransportMatches(token)
        || (attempt.amountMinor !== undefined && attempt.amountMinor !== 79000)) return pending;
      const same = () => current() && checkoutSessionToken() === token && checkoutTransportMatches(token);
      const result = await readInvoiceStatus({ offer: key, transactionId, amountMinor: 79000 }, productId, token, false, same);
      if (!same()) return pending;
      if (result.status === 'paid') {
        saveAttempt({ ...attempt, state: 'paid' });
        return paid;
      }
      return result.status === 'pending' ? result : pending;
    };
    if (cabinet && (mode === 'status-only' || attempt.state === 'paid')) return confirmCabinet();
    const path = `${API_BASE}/end-user/api/v2/${TENANT_KEY}`;
    const statusRequest = request<{ transactionStatus?: string }>(`${path}/transactions/${encodeURIComponent(attempt.transactionId)}/status`, {
      method: 'GET', auth: true, retries: 0, cache: 'no-store',
    });
    // Leave time for the account-bound Orbit lookup when the public status probe stalls.
    const state = await (usesArchiveProof ? withZeroDeadline(statusRequest, 3000).catch(() => null) : statusRequest);
    if (!current() || !usesArchiveProof && state?.error) return pending;
    const transactionStatus = state?.error ? undefined : state?.data?.transactionStatus;
    if (transactionStatus === 'REFUND' || transactionStatus === 'REFUNDED') return pending;
    if (transactionStatus === 'PAID') {
      if (cabinet) return confirmCabinet();
      saveAttempt({ ...attempt, state: 'paid' });
      return paid;
    }
    const activeStatus = ['UNPAID', 'WAITING', 'PENDING', 'CREATED'].includes(transactionStatus || '');
    if (!usesArchiveProof && mode === 'resume' && activeStatus) {
      const operation = await request<unknown>(`${path}/operations/${encodeURIComponent(attempt.transactionId)}`, {
        method: 'GET', auth: true, retries: 0, cache: 'no-store',
      });
      if (!current()) return pending;
      if (cabinet && (!productId || (attempt.amountMinor !== undefined && attempt.amountMinor !== 79000))) return pending;
      const paymentUrl = operation.error ? null : parseZeroOperationLink(operation.data, Date.now(),
        cabinet ? { transactionId: attempt.transactionId, productId: productId!, amountMinor: 79000 } : undefined);
      if (cabinet && !vivaBankLink(paymentUrl)) return pending;
      if (paymentUrl) return { status: 'redirect' as const, paymentUrl };
    }
    if (!usesArchiveProof || !transactionId) return pending;
    const sharedRawBeforeProof = window.localStorage.getItem(accountKey);
    let custody;
    try { custody = JSON.parse(sharedRawBeforeProof || 'null'); } catch { return pending; }
    if (custody && (custody.kind !== 'ordinary' || custody.paid === true
      || custody.transactionId && custody.transactionId !== transactionId
      || !(custody.transactionId === transactionId || custody.paymentRef === paymentRef))) return pending;
    const proofCurrent = () => current() && window.localStorage.getItem(accountKey) === sharedRawBeforeProof;
    const proof = usesClosure ? await readNewClosure(proofCurrent) : usesSubHabProof
      ? await readSubHabCheckoutState(productId, transactionId, amountMinor, proofCurrent, mode === 'resume')
      : await readOrbitCheckoutState(transactionId, proofCurrent);
    if (!proofCurrent()) return pending;
    if (!proof || proof.state === 'cancel-pending' || proof.state === 'cancel-unavailable') return mode === 'cancel' || proof?.state === 'cancel-pending'
      ? cancellationPending() : pending;
    if (proof.state === 'active') {
      const terminalStatus = ['CANCELLED', 'CANCELED', 'EXPIRED', 'FAILED', 'REFUND', 'REFUNDED', 'REJECTED']
        .includes(transactionStatus || '');
      return attempt.state === 'pending' && !terminalStatus && mode === 'resume'
        ? { status: 'redirect' as const, paymentUrl: proof.paymentUrl } : pending;
    }
    return releaseClosedDirectAttempt(async () => proofCurrent());
  });
}
