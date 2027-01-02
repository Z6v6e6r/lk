import { useEffect, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import {
  checkoutSessionIdentity,
  checkoutSessionToken,
  checkoutTransportMatches,
  resolveCheckoutPhone,
} from './zeroCheckoutSession';
import { anyStoredCheckout, recoverInvoice, retry } from './checkoutRecovery';
import { clearSubHabCheckoutReturn, hasCheckableSubHabAttempt, hasZeroAttempt } from './zeroCheckoutPayment';
import { isCheckoutOpen } from './zeroCheckoutMount';

const offers = ['residency', 'friendship', 'friendship-two-hours', 'ra', 'ra-boost', 'energy5'];
type Status = Exclude<Awaited<ReturnType<typeof recoverInvoice>>, { status: 'redirect' }>
  | { status: 'checking'; message: string };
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
    // A missing invoice number may require operator reconciliation. Keep the card
    // actionable while backing off automatic lookups. A click always reads fresh data.
    const unavailableUntil = new Map<string, { until: number; raw: string }>();
    const missingAttempt = (key: string) => {
      if (hasCheckableSubHabAttempt(key) || !hasZeroAttempt(key)) return null;
      try { return localStorage.getItem('padlhub_zero_checkout_attempt_v1:' + key); }
      catch { return null; }
    };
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
        const keys = offers.filter(hasZeroAttempt);
        const order = [...keys, ...offers.filter((k) => !keys.includes(k))];
        const start = offset;
        offset = (offset + 1) % order.length;
        // Serialise updates to the shared legacy array. A failed check cannot erase a sibling.
        for (const key of [...order.slice(start), ...order.slice(0, start)]) {
          if (!current()) break;
          const deferred = unavailableUntil.get(key);
          if (deferred && deferred.until > Date.now() && missingAttempt(key) === deferred.raw) {
            set(old => ({ ...old, [key]: retry }));
            continue;
          }
          if (keys.includes(key)) set(old => old[key]?.status === 'active'
            ? old : { ...old, [key]: { status: 'checking', message: '' } });
          const result = await recoverInvoice(key, phone, current).catch(() => retry);
          if (!current()) break;
          const raw = result === retry ? missingAttempt(key) : null;
          if (raw) unavailableUntil.set(key, { until: Date.now() + 120_000, raw });
          else unavailableUntil.delete(key);
          if (result.status === 'paid' || result.status === 'restart') {
            clearSubHabCheckoutReturn(key);
            window.dispatchEvent(new CustomEvent('padlhub:checkout-notice', { detail: result.message }));
          }
          const value = result.status === 'pending' || result.status === 'active'
            || (result.status === 'paid' && !hasZeroAttempt(key)) ? result : null;
          set(old => {
            if (!value && !old[key]) return old;
            const updated = { ...old };
            if (value) updated[key] = value;
            else delete updated[key];
            return updated;
          });
        }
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
      ) {
        unavailableUntil.clear();
        refresh();
      }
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
