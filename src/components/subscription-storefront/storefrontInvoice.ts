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
  onRefusal?: () => void,
  onVerification?: (seconds: number) => void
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
  const verifyMissing = !create && offer === 'residency' && amountMinor > 0 && !!onVerification;
  const timer = setTimeout(() => controller.abort(), create ? 42000 : verifyMissing ? 22000 : 10000);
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
        ...(verifyMissing ? { verifyMissing: true } : {}),
        ...create,
      }),
    });
    if (!current() || response.status !== 200) return null;
    const r = await response.json();
    if (
      verifyMissing && current() && r?.version === 1 &&
      r.offer === offer && r.productId === productId && r.paymentRef === paymentRef &&
      r.amountMinor === amountMinor && Object.keys(r).length === 7
    ) {
      if (r.state === 'recheck' && Number.isSafeInteger(r.retryAfterSeconds) &&
          r.retryAfterSeconds > 0 && r.retryAfterSeconds <= 1500) onVerification?.(r.retryAfterSeconds);
      if (r.state === 'no-open-invoice' && typeof r.checkedAt === 'string' &&
          Math.abs(Date.now() - Date.parse(r.checkedAt)) < 120000) onVerification?.(0);
      return null;
    }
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

// An explicit recovery check never submits a purchase or accepts a bank URL.
// Legacy clients and servers can coexist: an unsupported action leaves all guards in place.
export async function checkSavedInvoice(
  attempt: Attempt & { transactionId?: string }, productId: string, token: string, current: () => boolean
): Promise<'closed' | 'paid' | 'active' | 'no-open-invoice' | { transactionId: string; amountMinor: number } | number | null> {
  const { key: offer, paymentRef, amountMinor, transactionId } = attempt;
  if (IS_DEV_RELEASE_CHANNEL || !current() || !paymentRef.startsWith('zero-') || !invoiceUuid(paymentRef.slice(5)) ||
      (transactionId !== undefined && !invoiceUuid(transactionId)) ||
      (amountMinor !== undefined && (!Number.isSafeInteger(amountMinor) || amountMinor <= 0))) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 22000);
  try {
    const response = await fetch('https://padlhub.su/api/subscriptions/checkout-invoice', {
      method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error', signal: controller.signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, 'Idempotency-Key': paymentRef },
      body: JSON.stringify({ version: 1, action: 'reconcile', offer, paymentRef, amountMinor, transactionId,
        ...(offer === 'catalog' ? { productId } : {}) }),
    });
    if (response.status !== 200 || !current()) return null;
    const r = await response.json();
    if (!current() || r?.version !== 1 || r.offer !== offer || r.paymentRef !== paymentRef ||
        r.productId !== productId) return null;
    const fresh = typeof r.checkedAt === 'string' && r.checkedAt.endsWith('Z') &&
      Math.abs(Date.now() - Date.parse(r.checkedAt)) < 120000;
    if (r.state === 'bound' && transactionId === undefined && usesInvoiceJournal(offer) && fresh &&
        invoiceUuid(r.transactionId) && Object.keys(r).length === 8 &&
        Number.isSafeInteger(r.amountMinor) && r.amountMinor > 0 &&
        (amountMinor === undefined || r.amountMinor === amountMinor)) {
      return { transactionId: r.transactionId, amountMinor: r.amountMinor };
    }
    if (r.amountMinor !== amountMinor || r.transactionId !== transactionId ||
        Object.keys(r).length !== 6 + Number(amountMinor !== undefined) + Number(transactionId !== undefined)) return null;
    if (!transactionId && r.state === 'recheck' && Number.isSafeInteger(r.retryAfterSeconds) &&
        r.retryAfterSeconds > 0 && r.retryAfterSeconds <= 1500) return r.retryAfterSeconds;
    if (!fresh) return null;
    if (transactionId) return ['paid', 'closed', 'active'].includes(r.state) ? r.state : null;
    return r.state === 'no-open-invoice' ? r.state : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
