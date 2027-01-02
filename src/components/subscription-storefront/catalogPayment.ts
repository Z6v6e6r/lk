import { apiBuySubscroption } from '../../utils/apiClient';
import { TRK_LETO_OFFER } from './catalog';
import { hasZeroAttempt } from './zeroCheckoutPayment';
import { read, retry, uuid } from './invoiceStatus';
import { accountAttemptKeys, hasSubscriptionPromoAttempt } from './promoCodeAttempt';
import { checkSavedInvoice, usesInvoiceJournal } from './storefrontInvoice';
import { legacyZeroOffersForProduct } from './zeroCheckoutProducts';
import { checkoutSessionToken, checkoutTransportMatches, resolveCheckoutPhone } from './zeroCheckoutSession';

// Direct catalogue purchases predate Zero Checkout. Use the same account/product
// key and retain ambiguous sends across reloads. A recovery click cannot dispatch.
export async function buyCatalogOnce(productId: string, phone: string, returnUrl?: string) {
  const token = checkoutSessionToken();
  const current = () => checkoutSessionToken() === token && checkoutTransportMatches(token);
  if (!token || !current() || !navigator.locks || !uuid(productId)) throw new Error(retry.message);
  const buyer = await resolveCheckoutPhone(token, true);
  const keys = await accountAttemptKeys(productId, buyer);
  const account = keys[0];
  if (!current() || !keys.includes((await accountAttemptKeys(productId, phone))[0])) throw new Error(retry.message);
  const offers = legacyZeroOffersForProduct(productId);
  const key = offers.length === 1 ? offers[0] : null;
  if (key === 'orbit' || key === 'ra-boost' || productId === TRK_LETO_OFFER.productId) {
    throw new Error('Для оплаты перейдите на страницу этой подписки и проверьте предыдущий счёт.');
  }
  // Catalogue-only records cannot release a managed reservation or a promo marker.
  const kind = !key || key === 'friendship' ? 'catalog' : 'ordinary';
  const store = window.localStorage;
  const clearOffers = () => offers.every(offer => {
    const prefix = 'padlhub_zero_checkout_attempt_v1:' + offer;
    return !hasZeroAttempt(offer) && store.getItem(prefix) === null && keys.every(k => store.getItem(prefix + ':' + k.split(':').pop()) === null);
  });

  async function run() {
    if (!current() || !clearOffers()) throw new Error('Проверьте сохранённый счёт на странице этой подписки. Повторно платить не нужно.');
    const existing = keys.filter(k => store.getItem(k) !== null);
    if (existing.length > 1) throw new Error(retry.message);
    if (existing.length) {
      const owner = existing[0];
      const raw = store.getItem(owner);
      let row;
      try { row = JSON.parse(raw || 'null'); } catch { throw new Error(retry.message); }
      if (row?.kind !== kind || typeof row.paymentRef !== 'string' ||
          !row.paymentRef.startsWith('zero-') || !uuid(row.paymentRef.slice(5)) ||
          Object.keys(row).some(k => !['kind','paymentRef','transactionId'].includes(k)) ||
          (row.transactionId !== undefined && !uuid(row.transactionId))) throw new Error(retry.message);
      const unchanged = () => current() && clearOffers() && store.getItem(owner) === raw &&
        keys.every(k => k === owner || store.getItem(k) === null);
      const { paymentRef, transactionId } = row;
      let state: string | null = null;
      if (key && transactionId && usesInvoiceJournal(key)) {
        const result = await read({ offer: key, transactionId }, productId, token!, false, unchanged);
        state = result.status === 'restart' ? 'closed' : result.status;
      } else {
        const offer = kind === 'catalog' ? 'catalog' : key!;
        const result = await checkSavedInvoice({ key: offer, paymentRef, transactionId }, productId, token!, unchanged);
        if (typeof result === 'number') throw new Error('Повторите сверку через ' + Math.ceil(result / 60) + ' мин. Не платите повторно.');
        if (typeof result === 'string') state = result;
        if (result && typeof result === 'object') {
          const receipt = await read({ offer, ...result }, productId, token!, false, unchanged);
          state = receipt.status === 'restart' ? 'closed' : receipt.status;
        }
      }
      if (!unchanged()) throw new Error(retry.message);
      if (state === 'active') throw new Error('Предыдущий счёт ещё действует. Повторно платить не нужно.');
      if (state !== 'paid' && state !== 'closed' && state !== 'no-open-invoice') throw new Error(retry.message);
      store.removeItem(owner);
      throw new Error(state === 'paid' ? 'Оплата подтверждена. Проверьте подписку в личном кабинете.'
        : 'Открытого счёта нет. Для новой покупки подтвердите цену ещё раз.');
    }

    if (await hasSubscriptionPromoAttempt(productId, buyer) || !current() || !clearOffers() ||
        keys.some(k => store.getItem(k) !== null)) throw new Error(retry.message);
    const attempt = { kind, paymentRef: 'zero-' + crypto.randomUUID() };
    const raw = JSON.stringify(attempt);
    store.setItem(account, raw);
    if (store.getItem(account) !== raw || !current()) throw new Error(retry.message);
    const response = await apiBuySubscroption(productId, buyer, {
      retries: 0, ...(returnUrl ? { baseRedirectUrl: returnUrl, successUrl: returnUrl, failUrl: returnUrl } : {}),
    });
    if (!current() || !clearOffers() || store.getItem(account) !== raw || response.error || !response.data) {
      throw new Error(retry.message);
    }
    const { transactionId, id } = response.data;
    const invoice = transactionId ?? id;
    if (!uuid(invoice) || (transactionId !== undefined && id !== undefined && transactionId !== id)) throw new Error(retry.message);
    const bound = JSON.stringify({ ...attempt, transactionId: invoice });
    store.setItem(account, bound);
    if (store.getItem(account) !== bound || !current()) throw new Error(retry.message);
    return response;
  }

  type Purchase = Awaited<ReturnType<typeof run>>;
  const acquire = async (index: number): Promise<Purchase> => index === keys.length ? run()
    : navigator.locks.request(keys[index], { ifAvailable: true }, lock => {
      if (!lock || !current()) throw new Error(retry.message);
      return acquire(index + 1);
    });
  return acquire(0);
}
