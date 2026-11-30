import { isDirectRecoveryProduct, readClosedDirectCheckout } from './directCheckoutRecovery';
import { parseZeroOperationLink } from './zeroCheckoutResume';
import { hasVerifiedCheckoutReset, parseZeroAttempt, type ZeroPaymentAttempt as Attempt } from './zeroCheckoutCustody';
import { withSubscriptionPromoLock, recordOrdinarySubscriptionAttempt, subscriptionPromoAttemptKey } from './promoCodeAttempt';
import { readSubscriptionPromoTransactionPaid } from '../../utils/subscriptionPromoCode';
import { apiBuySubscroption, apiConfirmTournamentSubscriptionPurchase, apiCreateTournamentSubscriptionPurchase, request, getServ2Origin } from '../../utils/apiClient';
import { appendCurrentAuthModeToNavigableUrl } from '../../utils/authMode';
import { API_BASE, TENANT_KEY } from '../../consts/api_config';
import { RA_BOOST_PRODUCT_ID } from '../../consts/subscriptionProductIds';
import type { StorefrontBillingOptionId } from './payment';
import { resolveStorefrontBillingTarget, resolveStorefrontPromoTarget, StorefrontPaymentError } from './payment';
import { createStorefrontPromoPayment, hasPromoPaymentAttempt } from './promoPayment';
import { resolveStorefrontPromo } from './promo';
import { createRaBoostOrder, readRaBoostStatus } from './raBoostCommercialCheckout';
import { raBoostPaidVerdict, type RaBoostPaidVerdict } from './raBoostCommercialContract';
import { ATLANTY_ANNUAL_PRICE_MINOR, ATLANTY_MONTHLY_PRICE_MINOR, isSubHabCatalogue, PATRIOTS_MONTHLY_PRICE_MINOR, PATRIOTS_PLAN_ID, PATRIOTS_PRODUCT_ID, RA_BOOST_PRICE_MINOR, RA_BOOST_SALE_ENABLED, TOPOCRATY_MONTHLY_PRICE_MINOR, TOPOCRATY_PLAN_ID, VSK_PRODUCT_ID } from './catalog';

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
  vsk: VSK_PRODUCT_ID,
  residency: '4037a3a3-e551-4f9a-a9db-1410e46b8635',
  'ra-boost': RA_BOOST_PRODUCT_ID,
  'friendship-two-hours': '6b98e7e3-5bd3-4e94-9dc3-7723ea52513e',
};

export interface ZeroOfferQuote { priceMinor: number; activationDays?: number }

const RA_BOOST_DIRECTIONS = [2617, 2680, 2744, 3070, 3284, 3685, 3686, 3687, 3935, 4588, 4790, 5278,
  5280, 5549, 5550, 5551, 6181, 6306, 6326, 6859, 6977, 7291];
const RA_BOOST_TYPES = [605, 839, 847, 1013, 1613, 2349];

function exactVivaScope(rows: unknown, expected: readonly number[]): boolean {
  if (!Array.isArray(rows) || rows.length !== expected.length) return false;
  const ids = rows.map(row => row?.id);
  return expected.every(id => ids.includes(id));
}

/** Public subscription resources omit admin-only productType/showToUser fields.
 * This proves exact product terms, not catalogue visibility or resident benefits.
 */
export function parseZeroLiveProductQuote(payload: unknown, key: string, catalogue?: 'sub_hab'): ZeroOfferQuote {
  if (!Object.prototype.hasOwnProperty.call(liveProductIds, key)
    || !payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Product unavailable');
  const product = payload as Record<string, unknown>;
  if (product.id !== liveProductIds[key] || !Number.isSafeInteger(product.cost) || Number(product.cost) <= 0
    || product.validityDays !== (key === 'ra-boost' ? 7 : 30) || product.visits !== 30
    || !Number.isSafeInteger(product.activationDays) || Number(product.activationDays) < 0
    || product.type !== 'GROUP' || product.variant !== 'BY_VISITS' || product.appliesTo !== 'BOOKING'
    || ('showToUser' in product && product.showToUser !== true) || product.onlyInternalSale === true
    || ('productType' in product && product.productType !== 'SUBSCRIPTION')) throw new Error('Product terms mismatch');
  const priceMinor = product.discountPrice ?? product.cost;
  if (!Number.isSafeInteger(priceMinor) || Number(priceMinor) <= 0 || Number(priceMinor) > Number(product.cost)) {
    throw new Error('Invalid product price');
  }
  function scope(limited: unknown, value: unknown, required: readonly number[]) {
    if (limited === false) return true;
    if (limited !== true || !Array.isArray(value)) return false;
    const ids = value.map(row => row && typeof row === 'object' ? row.id : row);
    return ids.every(id => Number.isSafeInteger(id)) && required.every(id => ids.includes(id));
  }
  if (key === 'vsk') {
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
    if (catalogue !== 'sub_hab' || product.cost !== RA_BOOST_PRICE_MINOR || priceMinor !== RA_BOOST_PRICE_MINOR
      || product.activationDays !== 1 || product.validityMonths !== null || product.freezingDays !== 0
      || product.hasStudioLimitation !== false || product.hasDirectionLimitation !== true || product.hasTypeLimitation !== true
      || product.hasDayLimitation !== false || product.hasTimeRangeLimitation !== false || product.hasDayTimeLimitation !== false
      || !exactVivaScope(product.availableDirections, RA_BOOST_DIRECTIONS)
      || !exactVivaScope(product.availableTypes, RA_BOOST_TYPES)) throw new Error('RA Boost product coverage mismatch');
  } else {
    const types = Array.isArray(product.availableTypes) ? product.availableTypes.map(row => row?.id) : [];
    const legacyScope = product.hasDirectionLimitation === false && types.length === 1 && types[0] === 2572;
    const tournamentScope = catalogue === 'sub_hab' && product.hasDirectionLimitation === true
      && Array.isArray(product.availableDirections) && product.availableDirections.length === 1
      && product.availableDirections[0]?.id === 7291
      && types.length === 2 && types.includes(839) && types.includes(2572)
      && product.validityMonths === null && product.freezingDays === 0
      && product.hasDayLimitation === false && product.hasTimeRangeLimitation === false && product.hasDayTimeLimitation === false;
    if (product.activationDays !== 0 || product.hasStudioLimitation !== false
      || product.hasTypeLimitation !== true || (!legacyScope && !tournamentScope)) {
      throw new Error('Residency product coverage mismatch');
    }
  }
  return { priceMinor: Number(priceMinor), activationDays: Number(product.activationDays) };
}

export function resolveZeroOffer(key: string): ZeroOffer | null {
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

function isSubHabDirectCheckout(key: string): boolean {
  if (key !== 'residency' && key !== 'ra-boost') return false;
  const url = new URL(window.location.href);
  return isSubHabCatalogue(url.pathname, url.search);
}

export function canOpenZeroOffer(key: string): boolean {
  return key === 'ra-boost'
    ? isSubHabDirectCheckout(key) && (RA_BOOST_SALE_ENABLED || hasRecordedZeroAttempt(key))
    : resolveZeroOffer(key) !== null;
}

export async function loadZeroOfferQuote(key: string, signal?: AbortSignal): Promise<ZeroOfferQuote> {
  if (key === 'ra-boost' && (!RA_BOOST_SALE_ENABLED || !isSubHabDirectCheckout(key))) {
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
    const catalogue = isSubHabDirectCheckout(key) ? 'sub_hab' : undefined;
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
  const offer = resolveZeroOffer(key), target = offer?.target;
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

function readAttempt(key: string): Attempt | null {
  try { return parseZeroAttempt(window.localStorage.getItem(ATTEMPT_PREFIX + key), key); } catch { return null; }
}

export function buildZeroReturnUrl(key: string): string {
  const url = new URL(window.location.href);
  // Never echo an OAuth code, tokens or another payment's return parameters to the bank.
  const query = new URLSearchParams();
  for (const name of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term']) {
    const value = url.searchParams.get(name);
    if (value && value.length <= 500) query.set(name, value);
  }
  for (const name of ['offer', 'offerKey']) { const value = url.searchParams.get(name); if (value && resolveStorefrontPromo(value)) query.set(name, value); }
  if (url.searchParams.get('variant') === 'atlanty') query.set('variant', 'atlanty');
  if (url.searchParams.get('plans') === 'ra,academy') query.set('plans', 'ra,academy');
  query.set(ZERO_CHECKOUT_RETURN, key);
  url.search = query.toString();
  url.hash = '';
  return appendCurrentAuthModeToNavigableUrl(url).toString();
}

function bankUrl(value: string): string {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Invalid payment URL');
  return url.toString();
}

/** All creates follow an explicit trusted card gesture or authenticated dialog confirmation.
 * Durable markers contain no phone, access token or bank URL and never expire on ambiguity.
 */
export async function createZeroPayment(key: string, phone: string, expectedPrice: number, canProceed: () => boolean, expectedQuote?: ZeroOfferQuote | null) {
  const offer = resolveZeroOffer(key);
  if (!offer || !phone.trim() || !Number.isSafeInteger(expectedPrice) || expectedPrice <= 0) throw new StorefrontPaymentError('Проверьте предложение и профиль.');
  if (!navigator.locks || !window.crypto?.randomUUID) throw new StorefrontPaymentError('Для оформления откройте страницу в актуальном Safari или Chrome по HTTPS.');
  if (key === 'ra-boost') return createRaBoostPayment(key, phone, expectedPrice, canProceed, expectedQuote);
  const subHabDirect = isSubHabDirectCheckout(key);
  const sharedProductId = offer.liveProductId || offer.promo?.productId || resolveStorefrontPromoTarget(offer.planId, offer.billingOptionId)?.directProductId;
  const create = () => navigator.locks.request(ATTEMPT_PREFIX + key, { ifAvailable: true }, async lock => {
    if (!lock || hasZeroAttempt(key)) throw new StorefrontPaymentError(ZERO_PENDING_MESSAGE);
    const quote = await loadZeroOfferQuote(key);
    const price = quote.priceMinor;
    if (!canProceed()) throw new StorefrontPaymentError('Оформление закрыто.');
    if (price !== expectedPrice) throw new StorefrontPaymentError('Цена изменилась. Обновите данные и подтвердите новую цену.');
    if (offer.liveProductId && (!expectedQuote || expectedQuote.priceMinor !== price
      || expectedQuote.activationDays !== quote.activationDays)) {
      throw new StorefrontPaymentError('Условия активации изменились. Обновите данные перед оплатой.');
    }
    const ownerBinding = (await subscriptionPromoAttemptKey(sharedProductId || key, phone)).split(':').pop()!;
    if (!canProceed()) throw new StorefrontPaymentError('Оформление закрыто.');
    const attempt: Attempt = { key, paymentRef: `zero-${window.crypto.randomUUID()}`, state: 'pending', ownerBinding };
    const returnUrl = buildZeroReturnUrl(key);
    try { saveAttempt(attempt); }
    catch { throw new StorefrontPaymentError('Разрешите сохранение данных сайта, чтобы продолжить оформление.'); }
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
        const result = await apiBuySubscroption(directProductId, phone, {
          baseRedirectUrl: returnUrl, successUrl: returnUrl, failUrl: returnUrl, retries: 0,
        });
        if (result.error || !result.data) throw new Error('Unknown result');
        const { paymentUrl, paid, toPay } = result.data;
        const ids = [result.data.transactionId, result.data.id].filter((id): id is string => typeof id === 'string' && Boolean(id.trim()));
        if (new Set(ids).size > 1) throw new Error('Conflicting transaction ids');
        const transactionId = ids[0];
        // The read-only product check precedes the write; the transaction response
        // must still confirm the amount before the visitor is sent to the bank.
        const priceMismatch = toPay !== price && !(paid === true && toPay === 0);
        const unverifiedInvoice = priceMismatch || (subHabDirect && (!transactionId || (paid === true && Boolean(paymentUrl))));
        if (transactionId) {
          // Keep custody of an unverified invoice and block subsequent attempts to resume its link.
          saveAttempt({ ...attempt, transactionId, state: subHabDirect && unverifiedInvoice ? 'failed' : 'pending' });
          if (sharedProductId) await recordOrdinarySubscriptionAttempt(sharedProductId, phone, { transactionId });
        }
        if (unverifiedInvoice) throw new Error('Transaction terms unverified');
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
      });
      if (result.error || !result.data || (result.data.paymentRef && result.data.paymentRef !== attempt.paymentRef)) throw new Error('Unknown result');
      if (result.data.paymentUrl) {
        if (result.data.toPayMinor !== price) throw new Error('Transaction price mismatch');
        return { status: 'redirect' as const, paymentUrl: bankUrl(result.data.paymentUrl) };
      }
      // Missing price/URL is never payment evidence. Confirm the already stored ref.
      const confirmed = await confirmZeroPaymentOwned(key);
      return { status: 'settled' as const, message: confirmed.message };
    } catch {
      throw new StorefrontPaymentError('Не удалось подтвердить результат покупки. Не повторяйте оплату: проверьте статус или обратитесь в поддержку.');
    }
  });
  return sharedProductId ? withSubscriptionPromoLock(sharedProductId, phone, create, true) : create();
}

const RA_BOOST_ACTIVE_MESSAGE = 'Оплата подтверждена. РАбуста активирована.';
const RA_BOOST_PAID_MESSAGE = 'Оплата подтверждена. Активация РАбусты ещё не завершена — проверьте статус позже.';
const RA_BOOST_CLOSED_MESSAGE = 'Покупка РАбусты закрыта. Проверьте условия и оформите новую покупку при необходимости.';

function clearAttempt(key: string) {
  try { window.localStorage.removeItem(ATTEMPT_PREFIX + key); } catch { /* the server lock remains authoritative */ }
}

/**
 * A saved paid marker is UX state, not proof of current rights. The server status decides
 * whether the attempt is still active, still paid, or closed by expiry/refund and therefore
 * free for a later purchase. An unverifiable answer keeps the marker so a second charge is
 * never risked by a network error.
 */
async function raBoostRevalidatedPaid(attempt: Attempt): Promise<RaBoostPaidVerdict> {
  if (!attempt.transactionId) return 'unverified';
  try { return raBoostPaidVerdict(await readRaBoostStatus(attempt.transactionId)); }
  catch { return 'unverified'; }
}

/** The RA Boost route is the only writer: no direct Viva purchase is issued here. */
async function createRaBoostPayment(key: string, phone: string, expectedPrice: number, canProceed: () => boolean, expectedQuote?: ZeroOfferQuote | null) {
  if (!navigator.locks || !window.crypto?.randomUUID) throw new StorefrontPaymentError('Для оформления откройте страницу в актуальном Safari или Chrome по HTTPS.');
  return navigator.locks.request(ATTEMPT_PREFIX + key, { ifAvailable: true }, async lock => {
    if (!lock) throw new StorefrontPaymentError(ZERO_PENDING_MESSAGE);
    let existing = readAttempt(key);
    const ownerBinding = (await subscriptionPromoAttemptKey(RA_BOOST_PRODUCT_ID, phone)).split(':').pop()!;
    if (existing?.ownerBinding && existing.ownerBinding !== ownerBinding) {
      throw new StorefrontPaymentError('Сохранённая попытка РАбусты относится к другому аккаунту. Войдите в него или обратитесь в поддержку.');
    }
    if (existing?.state === 'paid') {
      const current = await raBoostRevalidatedPaid(existing);
      // Only a verified closed attempt releases the marker, so an expired week can be
      // bought again while an unverifiable answer still blocks a duplicate charge.
      if (current !== 'closed') {
        return { status: 'settled' as const, message: current === 'active' ? RA_BOOST_ACTIVE_MESSAGE : RA_BOOST_PAID_MESSAGE };
      }
      clearAttempt(key);
      existing = null;
    }
    if (existing?.transactionId) {
      let status;
      try { status = await readRaBoostStatus(existing.transactionId); }
      catch { throw new StorefrontPaymentError('Сохранённая попытка РАбусты не подтверждена. Не повторяйте оплату: проверьте статус или обратитесь в поддержку.'); }
      if (!canProceed()) throw new StorefrontPaymentError('Оформление закрыто.');
      if (status.status === 'ACTIVE') {
        saveAttempt({ ...existing, state: 'paid' });
        return { status: 'settled' as const, message: RA_BOOST_ACTIVE_MESSAGE };
      }
      if (status.status === 'CLOSED') clearAttempt(key);
      else if (status.status === 'PAID') return { status: 'settled' as const, message: RA_BOOST_PAID_MESSAGE };
      else if (status.status === 'PENDING' || status.status === 'UNKNOWN') {
        // PENDING may still own a payable link. Resume the same server attempt by
        // its original idempotency key; never create a second order.
        const resumed = await createRaBoostOrder(existing.paymentRef);
        if (!canProceed()) throw new StorefrontPaymentError('Оформление закрыто.');
        if (resumed.status === 'AWAITING_PAYMENT') {
          saveAttempt({ ...existing, transactionId: resumed.orderId });
          return { status: 'redirect' as const, paymentUrl: resumed.paymentUrl };
        }
        if (resumed.status === 'ACTIVE' || resumed.status === 'ALREADY_ACTIVE') {
          saveAttempt({ ...existing, state: 'paid' });
          return { status: 'settled' as const, message: RA_BOOST_ACTIVE_MESSAGE };
        }
        if (resumed.status === 'PAID' || resumed.status === 'ACTIVATION_PENDING') {
          return { status: 'settled' as const, message: RA_BOOST_PAID_MESSAGE };
        }
        throw new StorefrontPaymentError(ZERO_PENDING_MESSAGE);
      }
    }
    const quote = await loadZeroOfferQuote(key);
    if (!canProceed()) throw new StorefrontPaymentError('Оформление закрыто.');
    if (quote.priceMinor !== expectedPrice) throw new StorefrontPaymentError('Цена изменилась. Обновите данные и подтвердите новую цену.');
    if (!expectedQuote || expectedQuote.priceMinor !== quote.priceMinor || expectedQuote.activationDays !== quote.activationDays) {
      throw new StorefrontPaymentError('Условия активации изменились. Обновите данные перед оплатой.');
    }
    const attempt: Attempt = existing?.state === 'pending' && !existing.transactionId
      ? existing : { key, paymentRef: `zero-${window.crypto.randomUUID()}`, state: 'pending', ownerBinding };
    try { saveAttempt(attempt); }
    catch { throw new StorefrontPaymentError('Разрешите сохранение данных сайта, чтобы продолжить оформление.'); }
    if (!canProceed()) throw new StorefrontPaymentError('Оформление закрыто.');
    const result = await createRaBoostOrder(attempt.paymentRef);
    if (!canProceed()) throw new StorefrontPaymentError('Оформление закрыто.');
    if (result.status === 'AWAITING_PAYMENT') {
      saveAttempt({ ...attempt, transactionId: result.orderId });
      return { status: 'redirect' as const, paymentUrl: result.paymentUrl };
    }
    if (result.status === 'ACTIVE' || result.status === 'ALREADY_ACTIVE') {
      saveAttempt({ ...attempt, transactionId: result.orderId, state: 'paid' });
      return { status: 'settled' as const, message: RA_BOOST_ACTIVE_MESSAGE };
    }
    if (result.status === 'PAID' || result.status === 'ACTIVATION_PENDING') {
      saveAttempt({ ...attempt, transactionId: result.orderId });
      return { status: 'settled' as const, message: RA_BOOST_PAID_MESSAGE };
    }
    clearAttempt(key);
    return { status: 'restart' as const, message: RA_BOOST_CLOSED_MESSAGE };
  });
}

/** Server status is the only source of RA Boost payment and activation proof. */
async function confirmRaBoostPayment() {
  const pending = { status: 'pending' as const, message: ZERO_PENDING_MESSAGE };
  const attempt = readAttempt('ra-boost');
  if (!attempt) return pending;
  if (attempt.state === 'paid') {
    const current = await raBoostRevalidatedPaid(attempt);
    if (current === 'closed') {
      clearAttempt('ra-boost');
      return { status: 'restart' as const, message: RA_BOOST_CLOSED_MESSAGE };
    }
    return { status: 'paid' as const, message: current === 'active' ? RA_BOOST_ACTIVE_MESSAGE : RA_BOOST_PAID_MESSAGE };
  }
  if (!attempt.transactionId) {
    // The saved key still owns the server-side attempt even when no transaction ID was
    // received. Reconcile through the purchase route instead of staying pending forever.
    let resumed;
    try { resumed = await createRaBoostOrder(attempt.paymentRef); } catch { return pending; }
    if (resumed.status === 'ACTIVE' || resumed.status === 'ALREADY_ACTIVE') {
      saveAttempt({ ...attempt, transactionId: resumed.orderId, state: 'paid' });
      return { status: 'paid' as const, message: RA_BOOST_ACTIVE_MESSAGE };
    }
    if (resumed.status === 'AWAITING_PAYMENT') {
      saveAttempt({ ...attempt, transactionId: resumed.orderId });
      return pending;
    }
    if (resumed.status === 'PAID' || resumed.status === 'ACTIVATION_PENDING') {
      saveAttempt({ ...attempt, transactionId: resumed.orderId });
      return { status: 'pending' as const, message: RA_BOOST_PAID_MESSAGE };
    }
    clearAttempt('ra-boost');
    return { status: 'restart' as const, message: RA_BOOST_CLOSED_MESSAGE };
  }
  let status;
  try { status = await readRaBoostStatus(attempt.transactionId); } catch { return pending; }
  if (status.status === 'ACTIVE') {
    saveAttempt({ ...attempt, state: 'paid' });
    return { status: 'paid' as const, message: RA_BOOST_ACTIVE_MESSAGE };
  }
  if (status.status === 'CLOSED') {
    clearAttempt('ra-boost');
    return { status: 'restart' as const, message: RA_BOOST_CLOSED_MESSAGE };
  }
  if (status.status === 'PAID') return { status: 'pending' as const, message: RA_BOOST_PAID_MESSAGE };
  return pending;
}

/** Resume reads server status first; a PENDING attempt resumes the same held order by its original key. */
async function resumeRaBoostPayment(phone: string, canProceed: () => boolean) {
  const pending = { status: 'pending' as const, message: ZERO_PENDING_MESSAGE };
  if (!navigator.locks) return pending;
  return navigator.locks.request(ATTEMPT_PREFIX + 'ra-boost', { ifAvailable: true }, async lock => {
    const attempt = readAttempt('ra-boost');
    if (!lock || !attempt || !phone.trim() || !canProceed()) return pending;
    const ownerBinding = (await subscriptionPromoAttemptKey(RA_BOOST_PRODUCT_ID, phone)).split(':').pop()!;
    if (attempt.ownerBinding && attempt.ownerBinding !== ownerBinding) return pending;
    if (attempt.state === 'paid') {
      const current = await raBoostRevalidatedPaid(attempt);
      if (current === 'closed') {
        clearAttempt('ra-boost');
        return { status: 'restart' as const, message: RA_BOOST_CLOSED_MESSAGE };
      }
      return { status: 'paid' as const, message: current === 'active' ? RA_BOOST_ACTIVE_MESSAGE : RA_BOOST_PAID_MESSAGE };
    }
    if (!attempt.transactionId) {
      // Resume by the saved key: the purchase route reconciles the same server-owned lock
      // and returns the recovered order ID, which is then persisted for later status.
      if (!canProceed()) return pending;
      let resumed;
      try { resumed = await createRaBoostOrder(attempt.paymentRef); } catch { return pending; }
      if (!canProceed()) return pending;
      if (resumed.status === 'AWAITING_PAYMENT') {
        saveAttempt({ ...attempt, transactionId: resumed.orderId });
        return { status: 'redirect' as const, paymentUrl: resumed.paymentUrl };
      }
      if (resumed.status === 'ACTIVE' || resumed.status === 'ALREADY_ACTIVE') {
        saveAttempt({ ...attempt, transactionId: resumed.orderId, state: 'paid' });
        return { status: 'paid' as const, message: RA_BOOST_ACTIVE_MESSAGE };
      }
      if (resumed.status === 'PAID' || resumed.status === 'ACTIVATION_PENDING') {
        saveAttempt({ ...attempt, transactionId: resumed.orderId });
        return pending;
      }
      clearAttempt('ra-boost');
      return { status: 'restart' as const, message: RA_BOOST_CLOSED_MESSAGE };
    }
    let status;
    try { status = await readRaBoostStatus(attempt.transactionId); } catch { return pending; }
    if (!canProceed()) return pending;
    if (status.status === 'ACTIVE') {
      saveAttempt({ ...attempt, state: 'paid' });
      return { status: 'paid' as const, message: RA_BOOST_ACTIVE_MESSAGE };
    }
    if (status.status === 'CLOSED') {
      clearAttempt('ra-boost');
      return { status: 'restart' as const, message: RA_BOOST_CLOSED_MESSAGE };
    }
    if (status.status !== 'PENDING') return pending;
    // The route resumes the exact same held order for the original key.
    const resumed = await createRaBoostOrder(attempt.paymentRef);
    if (!canProceed()) return pending;
    if (resumed.status === 'AWAITING_PAYMENT') {
      saveAttempt({ ...attempt, transactionId: resumed.orderId });
      return { status: 'redirect' as const, paymentUrl: resumed.paymentUrl };
    }
    if (resumed.status === 'ACTIVE' || resumed.status === 'ALREADY_ACTIVE') {
      saveAttempt({ ...attempt, state: 'paid' });
      return { status: 'paid' as const, message: RA_BOOST_ACTIVE_MESSAGE };
    }
    return pending;
  });
}

export async function confirmZeroPayment(key: string) {
  if (!navigator.locks) return { status: 'pending' as const, message: ZERO_PENDING_MESSAGE };
  return navigator.locks.request(ATTEMPT_PREFIX + key, { ifAvailable: true }, lock => lock
    ? confirmZeroPaymentOwned(key) : Promise.resolve({ status: 'pending' as const, message: ZERO_PENDING_MESSAGE }));
}
/** Caller holds the same offer lock used by create/renewal. */
async function confirmZeroPaymentOwned(key: string) {
  if (key === 'ra-boost') return confirmRaBoostPayment();
  const offer = resolveZeroOffer(key);
  const attempt = readAttempt(key);
  if (attempt?.state === 'paid') return { status: 'paid' as const, message: 'Оплата подтверждена. Подписка оформлена.' };
  if (offer && attempt?.state === 'pending' && attempt.transactionId) {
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
  if (!result.error && result.data?.paid === true && result.data.status === 'PAID' && !result.data.failed) {
    saveAttempt({ ...attempt, state: 'paid' });
    return { status: 'paid' as const, message: 'Оплата подтверждена. Подписка оформлена.' };
  }
  // FAILED can be a locally archived, uncertain payment. Never release its guard.
  return { status: 'pending' as const, message: ZERO_PENDING_MESSAGE };
}

/** Resume only the saved account/offer attempt. Never issue a purchase POST here. */
export async function resumeZeroPayment(key: string, phone: string, canProceed: () => boolean) {
  if (key === 'ra-boost') return resumeRaBoostPayment(phone, canProceed);
  const pending = { status: 'pending' as const, message: ZERO_PENDING_MESSAGE };
  if (!navigator.locks) return pending;
  return navigator.locks.request(ATTEMPT_PREFIX + key, { ifAvailable: true }, async lock => {
    const offer = resolveZeroOffer(key), attempt = readAttempt(key);
    if (!lock || !offer || !attempt || !phone.trim() || !canProceed()) return pending;
    const raw = window.localStorage.getItem(ATTEMPT_PREFIX + key);
    const current = () => canProceed() && window.localStorage.getItem(ATTEMPT_PREFIX + key) === raw;
    const productId = offer.liveProductId || offer.promo?.productId || resolveStorefrontPromoTarget(offer.planId, offer.billingOptionId)?.directProductId;
    const accountKey = await subscriptionPromoAttemptKey(productId || key, phone);
    if (!current()) return pending;
    let resetProbe: Awaited<ReturnType<typeof apiConfirmTournamentSubscriptionPurchase>> | null = null;
    if (key === 'friendship' && offer.target && attempt.state !== 'paid') {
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

    if (attempt.ownerBinding) {
      if (attempt.ownerBinding !== accountKey.split(':').pop()) return pending;
    } else {
      // Migrate only an existing account-scoped marker, never infer ownership from a ref.
      if (!productId) return pending;
      let shared;
      try { shared = JSON.parse(window.localStorage.getItem(accountKey) || 'null'); } catch { return pending; }
      if (shared?.kind !== 'ordinary' || !(shared.paymentRef === attempt.paymentRef
        || attempt.transactionId && shared.transactionId === attempt.transactionId)) return pending;
    }
    if (attempt.state === 'paid') return { status: 'paid' as const, message: 'Оплата подтверждена. Подписка оформлена.' };
    if (attempt.state !== 'pending') return pending;
    if (isDirectRecoveryProduct(productId) && attempt.transactionId) {
      const sharedRaw = window.localStorage.getItem(accountKey);
      let shared;
      try { shared = JSON.parse(sharedRaw || 'null'); } catch { return pending; }
      if (shared && (shared.kind !== 'ordinary' || shared.paid === true || shared.transactionId && shared.transactionId !== attempt.transactionId
        || !(shared.transactionId === attempt.transactionId || shared.paymentRef === attempt.paymentRef))) return pending;
      const unchanged = () => current() && window.localStorage.getItem(accountKey) === sharedRaw;
      if (await readClosedDirectCheckout(productId, attempt.transactionId, unchanged) && unchanged()) {
        return navigator.locks.request(accountKey, { ifAvailable: true }, lock => {
          if (!lock || !unchanged()) return pending;
          if (sharedRaw !== null) window.localStorage.removeItem(accountKey);
          window.localStorage.removeItem(ATTEMPT_PREFIX + key);
          return { status: 'restart' as const, message: 'Старая неоплаченная покупка закрыта. Можно оформить подписку заново.' };
        });
      }
    }
    if (offer.target && !offer.target.directProductId && !offer.liveProductId && !offer.promo) {
      const result = resetProbe || await apiConfirmTournamentSubscriptionPurchase(attempt.paymentRef, {
        counterKey: offer.target.counterKey, planType: offer.billingOptionId === 'annual' ? null : 'friendship',
      });
      if (!current() || result.error || !result.data || result.data.paymentRef !== attempt.paymentRef
        || result.data.counterKey != null && result.data.counterKey !== offer.target.counterKey || result.data.failed) return pending;
      if (result.data.paid === true && result.data.status === 'PAID') {
        saveAttempt({ ...attempt, state: 'paid' });
        return { status: 'paid' as const, message: 'Оплата подтверждена. Подписка оформлена.' };
      }
      const paymentUrl = parseZeroOperationLink(result.data);
      return paymentUrl && !result.data.paid ? { status: 'redirect' as const, paymentUrl } : pending;
    }
    if (!attempt.transactionId) return pending;
    const path = `${API_BASE}/end-user/api/v2/${TENANT_KEY}`;
    const state = await request<{ transactionStatus?: string }>(`${path}/transactions/${encodeURIComponent(attempt.transactionId)}/status`, {
      method: 'GET', auth: true, retries: 0, cache: 'no-store',
    });
    if (!current() || state.error) return pending;
    if (state.data?.transactionStatus === 'PAID') {
      saveAttempt({ ...attempt, state: 'paid' });
      return { status: 'paid' as const, message: 'Оплата подтверждена. Подписка оформлена.' };
    }
    if (!['UNPAID', 'WAITING', 'PENDING', 'CREATED'].includes(state.data?.transactionStatus || '')) return pending;
    const operation = await request<unknown>(`${path}/operations/${encodeURIComponent(attempt.transactionId)}`, {
      method: 'GET', auth: true, retries: 0, cache: 'no-store',
    });
    if (!current() || operation.error) return pending;
    const paymentUrl = parseZeroOperationLink(operation.data);
    return paymentUrl ? { status: 'redirect' as const, paymentUrl } : pending;
  });
}
