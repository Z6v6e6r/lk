import { useEffect, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import {
  checkoutSessionIdentity,
  checkoutSessionToken,
  checkoutTransportMatches,
  resolveCheckoutPhone,
} from './zeroCheckoutSession';
import { anyStoredCheckout, recoverInvoice, retry } from './checkoutRecovery';
import { clearSubHabCheckoutReturn, hasZeroAttempt } from './zeroCheckoutPayment';
import { isCheckoutOpen } from './zeroCheckoutMount';

const offers = ['residency', 'friendship', 'friendship-two-hours', 'ra', 'ra-boost', 'energy5'];
type Status = { status: string; message: string };
type States = Record<string, Status>;

export function useInvoiceStatus(enabled: boolean) {
  const auth = useAuth();
  const ready =
    enabled && auth.isAuthenticated && !auth.isLoading && !auth.isRestoringSession && !auth.needsPhoneVerification;
  const identity = ready ? checkoutSessionIdentity() : null;
  const [values, set] = useState<States>({});
  const [owner, setOwner] = useState(identity);
  useEffect(() => {
    set({});
    setOwner(identity);
    if (!ready) return;
    let stopped = false,
      busy = false,
      last = 0,
      offset = 0;
    async function update(force = false) {
      if (busy || stopped || document.hidden || isCheckoutOpen() || (!force && Date.now() - last < 29000)) return;
      const token = checkoutSessionToken();
      if (!token || !checkoutTransportMatches(token) || !anyStoredCheckout()) return;
      busy = true;
      last = Date.now();
      const until = last + 25000;
      const current = () =>
        !stopped &&
        !document.hidden &&
        !isCheckoutOpen() &&
        Date.now() < until &&
        checkoutSessionToken() === token &&
        checkoutTransportMatches(token);
      try {
        const phone = await resolveCheckoutPhone(token, true);
        if (!current()) return;
        const next: States = {};
        const keys = offers.filter(hasZeroAttempt);
        const order = [...keys, ...offers.filter((k) => !keys.includes(k))];
        offset = (offset + 1) % order.length;
        if (keys.length) set(Object.fromEntries(keys.map((k) => [k, { status: 'checking', message: '' }])));
        // Serialise updates to the shared legacy array. A failed check cannot erase a sibling.
        for (const key of [...order.slice(offset), ...order.slice(0, offset)]) {
          if (!current()) break;
          const result = await recoverInvoice(key, phone, current).catch(() => retry);
          if (!current()) break;
          if (result.status === 'paid' || result.status === 'restart') {
            clearSubHabCheckoutReturn(key);
            window.dispatchEvent(new CustomEvent('padlhub:checkout-notice', { detail: result.message }));
          }
          if (result.status === 'paid' && !hasZeroAttempt(key)) next[key] = result;
          else if (result.status === 'pending' || result.status === 'active') next[key] = result;
        }
        if (current()) set(next);
      } catch {
        /* Keep the original marker available for a manual retry. */
      } finally {
        busy = false;
        if (!stopped)
          set((old) => Object.fromEntries(Object.entries(old).filter(([, v]) => v.status !== 'checking')));
      }
    }
    const tick = () => void update();
    const refresh = () => {
      set({});
      void update(true);
    };
    const timer = setInterval(() => void update(true), 30000);
    window.addEventListener('focus', tick);
    const storage = (event: StorageEvent) => {
      if (
        !event.key ||
        event.key.startsWith('padlhub_zero_checkout_attempt_v1:') ||
        event.key.startsWith('padlhub_subscription_code_attempt_v1:') ||
        event.key === 'padlhub_tournament_subscription_pending_refs'
      )
        refresh();
    };
    window.addEventListener('storage', storage);
    window.addEventListener('padlhub:checkout-closed', refresh);
    document.addEventListener('visibilitychange', tick);
    tick();
    return () => {
      stopped = true;
      clearInterval(timer);
      window.removeEventListener('focus', tick);
      window.removeEventListener('storage', storage);
      window.removeEventListener('padlhub:checkout-closed', refresh);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [ready, identity]);
  return ready && owner === identity ? values : {};
}
