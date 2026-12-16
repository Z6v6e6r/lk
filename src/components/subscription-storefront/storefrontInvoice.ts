import { IS_DEV_RELEASE_CHANNEL } from '../../consts/api_config';

export function usesInvoiceJournal(offer: string) {
  return ['residency', 'ra', 'energy5', 'friendship-two-hours'].includes(offer);
}

type Attempt = { key: string; paymentRef: string; amountMinor?: number };
const invoiceUuid = (id: unknown): id is string =>
  typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);

// Exactly one create. All later calls use lookup under the original reference.
// No return URL, code, client phone or provider link is stored in this journal.
export async function storefrontInvoice(
  attempt: Attempt,
  productId: string,
  token: string,
  current: () => boolean,
  create?: { returnUrl: string; promoCode?: string },
  onRefusal?: () => void
): Promise<string | null> {
  const { key: offer, paymentRef, amountMinor } = attempt;
  if (
    IS_DEV_RELEASE_CHANNEL ||
    !current() ||
    !usesInvoiceJournal(offer) ||
    !paymentRef.startsWith('zero-') ||
    !invoiceUuid(paymentRef.slice(5)) ||
    amountMinor === undefined ||
    !Number.isSafeInteger(amountMinor) ||
    amountMinor < 0
  )
    return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), create ? 42000 : 10000);
  try {
    const response = await fetch('https://padlhub.su/api/subscriptions/checkout-invoice', {
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token,
        'Idempotency-Key': paymentRef,
      },
      body: JSON.stringify({
        version: 1,
        action: create ? 'create' : 'lookup',
        offer,
        paymentRef,
        amountMinor,
        ...create,
      }),
    });
    if (!current() || response.status !== 200) return null;
    const r = await response.json();
    if (
      create &&
      current() &&
      r?.providerAttempted === false &&
      r.offer === offer &&
      r.paymentRef === paymentRef &&
      ['INVOICE_CREATION_DISABLED', 'INVOICE_QUOTE_UNVERIFIED'].includes(r.code)
    ) {
      onRefusal?.();
      return null;
    }
    return current() &&
      r?.version === 1 &&
      r.offer === offer &&
      r.productId === productId &&
      r.paymentRef === paymentRef &&
      r.amountMinor === amountMinor &&
      invoiceUuid(r.transactionId) &&
      Object.keys(r).length === 6
      ? r.transactionId
      : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
