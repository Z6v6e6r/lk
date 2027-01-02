import type { InvoiceIdentity } from './invoiceStatus';
import { checkoutSessionToken, checkoutTransportMatches } from './zeroCheckoutSession';
import { isCheckoutReturn } from './zeroCheckoutOffers';
import { parseZeroAttempt } from './zeroCheckoutCustody';

export type InvoiceGuard = (confirmed?: InvoiceIdentity) => boolean;

/** A single live card click may reopen its saved invoice. Never persist this intent across reloads or login. */
export function captureInvoiceResume(key: string, event: Event, displayed: InvoiceIdentity): (() => InvoiceGuard | undefined) | undefined {
  const token = checkoutSessionToken();
  if (!token || !checkoutTransportMatches(token) || document.hidden || isCheckoutReturn()
    || !(event instanceof window.Event) || !event.isTrusted || event.type !== 'click'
    || !(event.target instanceof window.Element) || !event.target.isConnected
    || event.target.closest('[data-ph-buy]')?.getAttribute('data-ph-buy') !== key) return;
  const age = () => (event.timeStamp > 1e12 ? Date.now() : performance.now()) - event.timeStamp;
  const attemptKey = 'padlhub_zero_checkout_attempt_v1:' + key;
  try {
    const raw = localStorage.getItem(attemptKey);
    const attempt = parseZeroAttempt(raw, key);
    if (!attempt?.ownerBinding || attempt.state !== 'pending' || !attempt.amountMinor
      || attempt.amountMinor !== displayed.amountMinor
      || (attempt.transactionId !== undefined && attempt.transactionId !== displayed.transactionId)) return;
    const accountKey = 'padlhub_subscription_code_attempt_v1:' + attempt.ownerBinding;
    const account = localStorage.getItem(accountKey);
    const legacy = localStorage.getItem('padlhub_tournament_subscription_pending_refs');
    let consumed = false;
    const valid = (confirmed?: InvoiceIdentity) => {
      try {
        return age() >= 0 && age() <= 15_000
          && (!confirmed || (confirmed.transactionId === displayed.transactionId && confirmed.amountMinor === displayed.amountMinor))
          && !document.hidden && !isCheckoutReturn() && checkoutSessionToken() === token
          && checkoutTransportMatches(token) && localStorage.getItem(attemptKey) === raw
          && localStorage.getItem(accountKey) === account
          && localStorage.getItem('padlhub_tournament_subscription_pending_refs') === legacy;
      } catch { return false; }
    };
    return () => {
      if (consumed) return;
      consumed = true;
      return valid() ? valid : undefined;
    };
  } catch { return; }
}
