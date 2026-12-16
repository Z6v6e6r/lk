import { IS_DEV_RELEASE_CHANNEL, SERV2 } from '../../consts/api_config';
import { RA_BOOST_PRODUCT_ID } from '../../consts/subscriptionProductIds';
import { accountAttemptKeys } from './promoCodeAttempt';
import { checkoutSessionToken, checkoutTransportMatches } from './zeroCheckoutSession';
import { parseZeroAttempt } from './zeroCheckoutCustody';
import { isSubHabRecoveryOffer, resolveZeroOffer } from './zeroCheckoutPayment';
import { resolveStorefrontPromoTarget } from './payment';
import { readStorefrontCheckoutClosure } from './directCheckoutRecovery';

const legacyKey = 'padlhub_tournament_subscription_pending_refs';
const prefix = 'padlhub_zero_checkout_attempt_v1:';
const uuid = (v: unknown): v is string =>
  typeof v === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
export const retry = {
  status: 'pending' as const,
  message: 'Не удалось подтвердить оплату. Проверьте статус ещё раз.',
};
const cleared = { status: 'restart' as const, message: 'Срок счёта истёк. Списания не было.' };
const idle = { status: 'idle' as const, message: '' };
const paid = { status: 'paid' as const, message: 'Оплата подтверждена. Подписка в личном кабинете.' };
const active = { status: 'active' as const, message: 'Можно продолжить оплату по прежнему счёту.' };
type Input = { offer: string; paymentRef?: string; transactionId?: string; amountMinor?: number };
type Result =
  | typeof retry
  | typeof cleared
  | typeof idle
  | typeof paid
  | typeof active
  | { status: 'pending'; message: string }
  | { status: 'redirect'; paymentUrl: string };
type Legacy = { counterKey?: string; paymentRef?: string; transactionId?: string; planId?: string };

// A lost purchase response can leave both account-bound markers without the provider ID.
// The journal identifies a candidate only. Do not store it or trust it as payment evidence.
async function lookupRaBoostOrder(token: string, current: () => boolean): Promise<string | null> {
  if (!current() || IS_DEV_RELEASE_CHANNEL) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(new URL('/lk/subscriptions/ra-boost/purchase', SERV2).href, {
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ action: 'lookup' }),
    });
    if (!current() || response.status !== 200) return null;
    const row = await response.json();
    return current() && row?.action === 'lookup' && row.productId === RA_BOOST_PRODUCT_ID &&
      uuid(row.transactionId) && Object.keys(row).length === 3 ? row.transactionId : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function read(
  input: Input,
  productId: string,
  token: string,
  resume: boolean,
  current: () => boolean
): Promise<Result> {
  if (!current() || IS_DEV_RELEASE_CHANNEL) return retry;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15500);
  try {
    const response = await fetch('https://padlhub.su/api/subscriptions/checkout-status', {
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ version: 1, ...input, resume }),
    });
    if (!current() || response.status !== 200) return retry;
    const r = await response.json();
    if (
      !current() ||
      r?.version !== 1 ||
      r.offer !== input.offer ||
      r.productId !== productId ||
      r.paymentRef !== input.paymentRef ||
      !uuid(r.transactionId) ||
      (input.transactionId !== undefined && r.transactionId !== input.transactionId) ||
      !Number.isSafeInteger(r.amountMinor) ||
      r.amountMinor < 0 ||
      (input.amountMinor !== undefined && r.amountMinor !== input.amountMinor) ||
      !(Math.abs(Date.now() - Date.parse(r.checkedAt)) < 120000)
    )
      return retry;
    if (r.state === 'active' && Date.parse(r.expiresAt) > Date.now()) {
      if (!resume) return active;
      if (
        typeof r.paymentUrl === 'string' &&
        /^https:\/\/pay\.vivacrm\.ru\/[A-Za-z0-9_/?=&.%~-]{1,4032}$/.test(r.paymentUrl)
      )
        return { status: 'redirect', paymentUrl: r.paymentUrl };
    }
    if (r.paymentUrl !== undefined) return retry;
    if (r.state === 'paid') return paid;
    if (r.state === 'paid-review')
      return {
        status: 'pending',
        message: 'Оплата получена. Проверяем выдачу подписки. Повторно платить не нужно.',
      };
    if (r.state === 'review')
      return {
        status: 'pending',
        message: 'Срок счёта истёк. Проверяем статус платежа. Повторно платить не нужно.',
      };
    if (r.state !== 'closed' || r.amountMinor <= 0) return retry;
    // The existing owner must acknowledge release of a managed monthly hold.
    if (input.paymentRef?.startsWith('zero-') || (!input.paymentRef && input.offer !== 'friendship')) {
      const proof = await readStorefrontCheckoutClosure(
        {
          productId,
          transactionId: r.transactionId,
          ...(input.paymentRef ? { paymentRef: input.paymentRef } : {}),
          amountMinor: r.amountMinor,
          action: 'status',
        },
        current
      );
      if (!current() || proof?.state !== 'closed') return retry;
    }
    return cleared;
  } finally {
    clearTimeout(timer);
  }
}

export function anyStoredCheckout() {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (
        (k === legacyKey && localStorage.getItem(k) !== '[]') ||
        k?.startsWith(prefix) ||
        k?.startsWith('padlhub_subscription_code_attempt_v1:')
      )
        return true;
    }
  } catch {
    return false;
  }
  return false;
}

/** Never purchase. Only remove the exact observed entries under both purchase locks. */
export async function recoverInvoice(
  key: string,
  phone: string,
  canProceed: () => boolean,
  resume = false
): Promise<Result> {
  const token = checkoutSessionToken(),
    offer = resolveZeroOffer(key);
  if (!token || !offer || !phone || !navigator.locks || !isSubHabRecoveryOffer(key)) return retry;
  const productId =
    offer.liveProductId || resolveStorefrontPromoTarget(offer.planId, offer.billingOptionId)?.directProductId;
  if (!productId) return retry;
  const aliases = await accountAttemptKeys(productId, phone);
  const existing = aliases.filter(
    (k) =>
      window.localStorage.getItem(k) !== null ||
      window.localStorage.getItem(prefix + key + ':' + k.split(':').pop()) !== null
  );
  if (existing.length > 1) return retry;
  const actorKey = existing[0] ?? aliases[0];
  const own = actorKey.split(':').pop()!;
  const attemptKey = prefix + key;
  const session = () => canProceed() && checkoutSessionToken() === token && checkoutTransportMatches(token);
  if (!session()) return retry;
  return navigator.locks.request(actorKey, { ifAvailable: true }, async (account) => {
    if (!account || !session()) return retry;
    return navigator.locks.request(attemptKey, { ifAvailable: true }, async (lock) => {
      if (!lock || !session()) return retry;
      const store = window.localStorage;
      let raw = store.getItem(attemptKey);
      let attempt = parseZeroAttempt(raw, key);
      if (raw !== null && !attempt) return retry;
      // Preserve the other account's pending invoice, even if its owner is currently offline.
      if (attempt?.ownerBinding && !aliases.some((alias) => alias.endsWith(':' + attempt?.ownerBinding))) {
        const parked = attemptKey + ':' + attempt.ownerBinding;
        if (store.getItem(parked) !== null && store.getItem(parked) !== raw) return retry;
        store.setItem(parked, raw!);
        if (!session() || store.getItem(parked) !== raw || store.getItem(attemptKey) !== raw) return retry;
        store.removeItem(attemptKey);
        raw = null;
        attempt = null;
      }
      const parked = attemptKey + ':' + own,
        parkedRaw = store.getItem(parked);
      if (parkedRaw !== null) {
        const saved = parseZeroAttempt(parkedRaw, key);
        if (saved?.ownerBinding !== own || (raw !== null && raw !== parkedRaw) || !session()) return retry;
        store.setItem(attemptKey, parkedRaw);
        if (store.getItem(attemptKey) !== parkedRaw) return retry;
        store.removeItem(parked);
        raw = parkedRaw;
        attempt = saved;
      }
      const sharedRaw = store.getItem(actorKey);
      const shared = JSON.parse(sharedRaw ?? 'null');
      if (
        sharedRaw !== null &&
        (!shared ||
          typeof shared !== 'object' ||
          Array.isArray(shared) ||
          (shared.kind !== undefined && shared.kind !== 'ordinary'))
      )
        return retry;
      const legacyRaw = store.getItem(legacyKey);
      const legacy: Legacy[] = JSON.parse(legacyRaw ?? '[]');
      if (!Array.isArray(legacy)) return retry;
      const counter = key === 'ra-boost' ? 'ra_boost' : key === 'residency' ? 'residency'
        : resolveStorefrontPromoTarget(offer.planId, offer.billingOptionId)?.counterKey;
      const rows = counter ? legacy.filter((r) => r?.counterKey === counter) : [];
      const current = () =>
        session() &&
        store.getItem(attemptKey) === raw &&
        store.getItem(actorKey) === sharedRaw &&
        store.getItem(legacyKey) === legacyRaw &&
        store.getItem(parked) === null;
      if (!current()) return retry;
      if (attempt?.state === 'paid' && !rows.length && (!shared || shared.paid === true)) return idle;
      if (!attempt && !shared && !rows.length) return idle;

      let input: Input;
      let removeIndex = -1;
      // Older direct RA checkouts stored the UUID in both account-bound records,
      // but only the offer record carried paymentRef. A local "paid" flag alone
      // is never a receipt. Reconcile this exact pair without resuming a charge.
      const legacyRaPair = key === 'ra' && !rows.length && attempt?.ownerBinding === own
        && attempt.amountMinor === undefined && (attempt.state === 'paid' || attempt.state === 'pending')
        && uuid(attempt.transactionId) && shared?.kind === 'ordinary'
        && shared.transactionId === attempt.transactionId
        && Object.keys(shared).every(field => field === 'kind' || field === 'transactionId');
      if (legacyRaPair && attempt) {
        input = { offer: key, transactionId: attempt.transactionId };
        resume = false;
      } else if (attempt && attempt.state !== 'paid') {
        if (
          shared &&
          (shared.kind !== 'ordinary' ||
            shared.paid ||
            shared.paymentRef !== attempt.paymentRef ||
            (shared.transactionId && attempt.transactionId && shared.transactionId !== attempt.transactionId))
        )
          return retry;
        let id = attempt.transactionId ?? shared?.transactionId;
        if (key === 'ra-boost' && id === undefined && productId === RA_BOOST_PRODUCT_ID &&
          attempt.state === 'pending' && attempt.ownerBinding === own && !rows.length &&
          attempt.amountMinor !== undefined && attempt.amountMinor > 0 &&
          shared?.kind === 'ordinary' && shared.paymentRef === attempt.paymentRef &&
          Object.keys(shared).length === 2) {
          id = await lookupRaBoostOrder(token, current);
          if (!current() || !uuid(id)) return retry;
        }
        if (!uuid(id) && key !== 'friendship') return retry;
        input = {
          offer: key,
          transactionId: id,
          amountMinor: attempt.amountMinor,
          ...(key === 'friendship' ? { paymentRef: attempt.paymentRef } : {}),
        };
        if (attempt.state === 'failed') resume = false;
      } else if (rows.length) {
        const row = rows[Math.floor(Date.now() / 30000) % rows.length],
          ref = row.paymentRef;
        if (
          !ref ||
          legacy.filter((r) => r?.paymentRef === ref).length !== 1 ||
          (row.transactionId !== undefined && !uuid(row.transactionId)) ||
          (shared &&
            (shared.paid ||
              !uuid(shared.transactionId) ||
              (shared.paymentRef && shared.paymentRef !== ref) ||
              (row.transactionId && shared.transactionId !== row.transactionId)))
        )
          return retry;
        input = { offer: key, paymentRef: ref, transactionId: row.transactionId ?? shared?.transactionId };
        removeIndex = legacy.indexOf(row);
      } else {
        if (
          !uuid(shared?.transactionId) ||
          shared.paid ||
          attempt?.transactionId === shared.transactionId ||
          (key === 'friendship' && !shared.paymentRef)
        )
          return retry;
        input = {
          offer: key,
          transactionId: shared.transactionId,
          ...(key === 'friendship' ? { paymentRef: shared.paymentRef } : {}),
        };
      }
      const result = await read(input, productId, token, resume && rows.length <= 1, current);
      if (!current()) return retry;
      if (legacyRaPair && result.status === 'active') {
        return { status: 'pending', message: 'Предыдущий счёт РА ещё действует. Проверьте статус позже или обратитесь в поддержку.' };
      }
      if (legacyRaPair && attempt?.state === 'paid' && result.status !== 'paid') return retry;
      if (result.status !== 'restart' && result.status !== 'paid') return result;
      if (removeIndex >= 0) {
        const value = JSON.stringify(legacy.filter((_, index) => index !== removeIndex));
        store.setItem(legacyKey, value);
        if (store.getItem(legacyKey) !== value) return retry;
      }
      if (sharedRaw !== null) store.removeItem(actorKey);
      const url = new URL(window.location.href);
      if (url.searchParams.get('subscriptionPromoReturn') === '1' && sharedRaw !== null && !shared.kind) {
        url.searchParams.delete('subscriptionPromoReturn');
        window.history.replaceState(window.history.state, '', url.href);
      }
      if (attempt && (legacyRaPair || attempt.state !== 'paid')) store.removeItem(attemptKey);
      if (legacyRaPair && result.status === 'paid') {
        return { status: 'restart', message: 'Предыдущая оплата РА подтверждена. Перед новой покупкой проверьте срок абонемента в личном кабинете.' };
      }
      return result;
    });
  });
}
