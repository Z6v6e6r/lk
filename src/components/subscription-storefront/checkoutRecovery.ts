import { checkSavedInvoice, storefrontInvoice, usesInvoiceJournal } from './storefrontInvoice';
import { IS_DEV_RELEASE_CHANNEL, SERV2 } from '../../consts/api_config';
import { RA_BOOST_PRODUCT_ID } from '../../consts/subscriptionProductIds';
import { accountAttemptKeys } from './promoCodeAttempt';
import { checkoutSessionToken, checkoutTransportMatches } from './zeroCheckoutSession';
import { parseZeroAttempt } from './zeroCheckoutCustody';
import { isSubHabRecoveryOffer, resolveZeroOffer } from './zeroCheckoutPayment';
import { resolveStorefrontPromoTarget } from './payment';
import { uuid, idle, read, retry, type Input, type Result } from './invoiceStatus';
export { retry };

const legacyKey = 'padlhub_tournament_subscription_pending_refs';
const prefix = 'padlhub_zero_checkout_attempt_v1:';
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
  resume = false,
  verifyMissing = false
): Promise<Result> {
  const token = checkoutSessionToken(),
    offer = resolveZeroOffer(key);
  const secondary = !isSubHabRecoveryOffer(key);
  if (!token || !offer || !phone || !navigator.locks || (secondary && (!verifyMissing ||
      !['orbit','academy','atlanty','topocraty','patriots','vsk','academy-promo','friendship-promo','ra-promo',
        'ra','friendship-two-hours','energy5','residency'].includes(key)))) return retry;
  const productId =
    offer.liveProductId || offer.promo?.productId || resolveStorefrontPromoTarget(offer.planId, offer.billingOptionId)?.directProductId;
  if (!productId) return retry;
  const aliases = await accountAttemptKeys(productId, phone);
  const existing = aliases.filter(
    (k) =>
      window.localStorage.getItem(k) !== null ||
      window.localStorage.getItem(prefix + key + ':' + k.split(':').pop()) !== null
  );
  if (existing.length > 1) return retry;
  const storedOwner = parseZeroAttempt(window.localStorage.getItem(prefix + key), key)?.ownerBinding;
  const boundKey = aliases.find(alias => alias.endsWith(':' + storedOwner));
  if (existing.length && boundKey && existing[0] !== boundKey) return retry;
  const actorKey = existing[0] ?? boundKey ?? aliases[0];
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
        if (secondary) return retry;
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
      let shared;
      try { shared = JSON.parse(sharedRaw ?? 'null'); } catch { return retry; }
      if (shared?.kind === 'catalog') {
        return { status: 'pending', message: 'Счёт сохранён в личном кабинете. Откройте там эту подписку для сверки. Не платите повторно.' };
      }
      if (
        sharedRaw !== null &&
        (!shared ||
          typeof shared !== 'object' ||
          Array.isArray(shared) ||
          (shared.kind !== undefined && shared.kind !== 'ordinary'))
      )
        return retry;
      const legacyRaw = store.getItem(legacyKey);
      let legacy: Legacy[];
      try { legacy = JSON.parse(legacyRaw ?? '[]'); } catch { return retry; }
      if (!Array.isArray(legacy) || legacy.some(row => !row || typeof row.counterKey !== 'string')) return retry;
      const counter = key === 'ra-boost' ? 'ra_boost' : key === 'residency' ? 'residency'
        : resolveStorefrontPromoTarget(offer.planId, offer.billingOptionId)?.counterKey;
      const rows = counter ? legacy.filter((r) => r?.counterKey === counter) : [];
      const promoKey = 'padlhub_storefront_promo_attempt_v1:' + key;
      const promoRaw = offer.promo ? store.getItem(promoKey) : null;
      const current = () =>
        session() && (!offer.promo || store.getItem(promoKey) === promoRaw) &&
        store.getItem(attemptKey) === raw &&
        store.getItem(actorKey) === sharedRaw &&
        store.getItem(legacyKey) === legacyRaw &&
        store.getItem(parked) === null &&
        aliases.every(alias => alias === actorKey || (store.getItem(alias) === null &&
          store.getItem(attemptKey + ':' + alias.split(':').pop()) === null));
      if (!current()) return retry;
      if (attempt?.state === 'paid' && !rows.length && (!shared || shared.paid === true) && promoRaw !== 'pending') return idle;
      if (!attempt && !shared && !rows.length) return idle;

      if (secondary && (!attempt || attempt.ownerBinding !== own || rows.length ||
          (attempt.state !== 'pending' && !(offer.promo && attempt.state === 'paid' && uuid(attempt.transactionId))) ||
          (offer.promo && promoRaw !== 'pending') ||
          (shared && (shared.kind !== 'ordinary' || shared.paid !== undefined ||
            shared.paymentRef !== attempt.paymentRef || shared.transactionId !== undefined &&
            shared.transactionId !== attempt.transactionId ||
            Object.keys(shared).some(k => !['kind','paymentRef','transactionId'].includes(k)))))) return retry;

      // A reference alone never opens the bank. Verify the complete account history twice
      // when the user explicitly asks to reconcile an incomplete direct purchase.
      async function missing(ref: string, amount?: number): Promise<Result> {
        if (!verifyMissing || !current() || rows.length || key === 'friendship' ||
            !ref.startsWith('zero-') || !uuid(ref.slice(5))) return retry;
        const proof = await checkSavedInvoice({ key, paymentRef: ref, amountMinor: amount }, productId!, token!, current);
        if (!current()) return retry;
        if (typeof proof === 'number') return { status: 'pending',
          message: 'Повторите сверку через ' + Math.ceil(proof / 60) + ' мин. До завершения проверки не платите повторно.' };
        let result: Result;
        if (proof && typeof proof === 'object') {
          result = await read({ offer: key, ...proof }, productId!, token!, resume, current);
          if (!current()) return retry;
          if (result.status !== 'paid' && result.status !== 'restart') return result;
        } else if (proof === 'no-open-invoice') {
          result = { status: 'restart', message: 'Открытого счёта нет. Выберите подписку и подтвердите покупку заново.' };
        } else return retry;
        if (sharedRaw !== null) store.removeItem(actorKey);
        if (raw !== null) store.removeItem(attemptKey);
        if (promoRaw === 'pending') store.removeItem(promoKey);
        return result;
      }

      // Separate club offers do not use the six-plan invoice journal. Only an exact
      // provider receipt may unlock an expired invoice. Orbit keeps its own archive.
      if (secondary && attempt && !usesInvoiceJournal(key)) {
        if (attempt.transactionId === undefined) return missing(attempt.paymentRef, attempt.amountMinor);
        if (key === 'orbit' || !uuid(attempt.transactionId)) return retry;
        const proof = await checkSavedInvoice(attempt, productId, token, current);
        if (!current() || (attempt.state === 'paid' && proof !== 'paid')) return retry;
        if (proof === 'active') return { status: 'pending', message:
          'Предыдущий счёт ещё действует. Если вы уже оплатили, дождитесь подтверждения. Повторно платить не нужно.' };
        if (proof !== 'closed' && proof !== 'paid') return retry;
        if (sharedRaw !== null) store.removeItem(actorKey);
        store.removeItem(attemptKey);
        if (promoRaw === 'pending') {
          if (proof === 'paid') store.setItem(promoKey, 'settled');
          else store.removeItem(promoKey);
        }
        return proof === 'paid'
          ? { status: 'paid', message: 'Оплата подтверждена. Подписка в личном кабинете.' }
          : { status: 'restart', message: 'Срок счёта истёк. Для новой покупки подтвердите цену ещё раз.' };
      }

      if (!attempt && !rows.length && shared?.kind === 'ordinary' && typeof shared.paymentRef === 'string'
          && Object.keys(shared).length === 2) return missing(shared.paymentRef);
      let input: Input;
      let removeIndex = -1;
      // Older clients saved the reference only on the offer. Require the exact same
      // transaction on the account marker and an independently verified receipt.
      const legacyPair = !rows.length && attempt?.ownerBinding === own
        && (attempt.state === 'paid' || attempt.state === 'pending')
        && uuid(attempt.transactionId) && shared?.kind === 'ordinary'
        && shared.transactionId === attempt.transactionId
        && Object.keys(shared).every(field => field === 'kind' || field === 'transactionId');
      if (!attempt && !rows.length && key === 'friendship' && shared?.kind === 'ordinary' &&
          shared.counterKey === 'friendship' && shared.annual === false && Object.keys(shared).length === 4 &&
          typeof shared.paymentRef === 'string' && shared.paymentRef.startsWith('zero-') && uuid(shared.paymentRef.slice(5))) {
        input = { offer: key, paymentRef: shared.paymentRef };
        resume = false;
      } else if (legacyPair && attempt) {
        input = { offer: key, transactionId: attempt.transactionId, amountMinor: attempt.amountMinor,
          ...(key === 'friendship' ? { paymentRef: attempt.paymentRef } : {}) };
        resume = resume && attempt.state === 'pending' && Boolean(attempt.amountMinor);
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
          if (!current()) return retry;
          if (!uuid(id)) id = undefined;
        }
        if (id === undefined && key !== 'ra-boost' && key !== 'friendship' &&
          attempt.state === 'pending' && attempt.ownerBinding === own && !rows.length &&
          attempt.amountMinor !== undefined && (shared === null && verifyMissing || shared?.kind === 'ordinary' &&
          shared.paymentRef === attempt.paymentRef && Object.keys(shared).length === 2) && usesInvoiceJournal(key)) {
          // Only an explicit check of this exact unsent pair can release it. Never create on recovery.
          let wait: number | undefined;
          const verify = (resume || verifyMissing) && shared && key === 'residency' && Object.keys(attempt).length === 5
            ? (seconds: number) => { wait = seconds; } : undefined;
          id = (await storefrontInvoice(attempt, productId, token, current, undefined, undefined, verify)) ?? undefined;
          if (wait !== undefined && current()) {
            if (wait > 0) return { status: 'pending' as const,
              message: 'Проверяем, создался ли счёт. Повторите проверку через ' + Math.ceil(wait / 60) + ' мин. Повторно платить пока не нужно.' };
            store.removeItem(actorKey);
            store.removeItem(attemptKey);
            return { status: 'restart' as const, message: 'Открытого счёта нет. Выберите Резидентство и подтвердите покупку заново.' };
          }
        }
        if (!uuid(id) && key !== 'friendship') {
          if (id !== undefined || attempt.state !== 'pending' || attempt.ownerBinding !== own ||
              Object.keys(attempt).some(k => !['key','state','paymentRef','ownerBinding','amountMinor'].includes(k)) ||
              (shared && (shared.kind !== 'ordinary' || shared.paymentRef !== attempt.paymentRef ||
                Object.keys(shared).length !== 2))) return retry;
          return missing(attempt.paymentRef, attempt.amountMinor);
        }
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
      const allowArchiveLookup = key === 'friendship' && !rows.length && attempt?.state === 'pending'
        && attempt.ownerBinding === own && Object.keys(attempt).length === 5 && attempt.transactionId === undefined
        && shared?.kind === 'ordinary' && shared.paymentRef === attempt.paymentRef && shared.annual === false
        && shared.counterKey === 'friendship' && Object.keys(shared).length === 4;
      const result = await read(input, productId, token, resume && rows.length <= 1, current, allowArchiveLookup);
      if (!current()) return retry;
      if (legacyPair && result.status === 'active' && !attempt?.amountMinor) {
        return { status: 'pending', message: 'Предыдущий счёт ещё действует. Проверьте статус позже или обратитесь в поддержку.' };
      }
      if (legacyPair && attempt?.state === 'paid' && result.status !== 'paid') return retry;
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
      if (attempt && (legacyPair || attempt.state !== 'paid')) store.removeItem(attemptKey);
      if (legacyPair && key === 'ra' && attempt?.amountMinor === undefined && result.status === 'paid') {
        return { status: 'restart', message: 'Предыдущая оплата РА подтверждена. Перед новой покупкой проверьте срок абонемента в личном кабинете.' };
      }
      return result;
    });
  });
}
