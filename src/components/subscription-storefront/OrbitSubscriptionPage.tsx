import { useEffect, useRef, useState } from 'react';
import { CheckoutAuthProvider } from './CheckoutAuthProvider';
import { SubscriptionPromoCodeDialog } from './SubscriptionPromoCodeDialog';
import { isCheckoutReturn } from './zeroCheckoutOffers';
import { openOrbitPaymentResume, resumeCheckout, startCheckout, startOrbitLinkCheckout } from './zeroCheckoutMount';
import { canOpenZeroOffer, hasZeroAttempt, loadZeroOfferQuote, orbitSaleEnabled } from './zeroCheckoutPayment';
import { ORBIT_OFFER_KEY, ORBIT_PRICE_MINOR } from './orbitOffer';
import { OrbitCard } from './OrbitCard';

export function OrbitSubscriptionPage() {
  const [quoted, setQuoted] = useState(false);
  const [quoteFailed, setQuoteFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState(() => hasZeroAttempt(ORBIT_OFFER_KEY));
  const [promoOpen, setPromoOpen] = useState(false);
  const resumedRef = useRef(false);
  const saleEnabled = orbitSaleEnabled();
  const returning = isCheckoutReturn();

  useEffect(() => {
    const receiveNotice = (event: Event) => {
      setNotice((event as CustomEvent<string>).detail);
      setPending(hasZeroAttempt(ORBIT_OFFER_KEY));
    };
    const syncPending = () => setPending(hasZeroAttempt(ORBIT_OFFER_KEY));
    window.addEventListener('padlhub:checkout-notice', receiveNotice);
    window.addEventListener('storage', syncPending);
    return () => {
      window.removeEventListener('padlhub:checkout-notice', receiveNotice);
      window.removeEventListener('storage', syncPending);
    };
  }, []);

  useEffect(() => {
    if (!saleEnabled || returning) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12_000);
    let active = true;
    void loadZeroOfferQuote(ORBIT_OFFER_KEY, controller.signal).then(() => {
      if (active) setQuoted(true);
    }).catch(() => {
      if (active) setQuoteFailed(true);
    }).finally(() => clearTimeout(timeout));
    return () => {
      active = false;
      clearTimeout(timeout);
      controller.abort();
    };
  }, [saleEnabled, returning, revision]);

  useEffect(() => {
    if (resumedRef.current || window.top !== window) return;
    resumedRef.current = true;
    try {
      if (!startOrbitLinkCheckout()) resumeCheckout(ORBIT_OFFER_KEY);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Не удалось открыть оформление.');
    }
  }, []);

  return <section className="subscription-storefront ph-orbit" aria-labelledby="ph-orbit-title">
    <OrbitCard showProgress={saleEnabled && !returning}
      promo={saleEnabled && !returning && <button type="button" className="subscription-card__promo-trigger"
        aria-haspopup="dialog" disabled={!quoted} onClick={() => setPromoOpen(true)}>У меня есть промокод</button>}>
      {notice && <p className="subscription-card__availability" role="status">{notice}</p>}
      {pending && canOpenZeroOffer(ORBIT_OFFER_KEY)
        ? <button className="subscription-card__cta" type="button" onClick={event => {
          try { openOrbitPaymentResume(event.nativeEvent); }
          catch (error) { setNotice(error instanceof Error ? error.message : 'Не удалось продолжить оплату.'); }
        }}>Продолжить оплату</button>
        : saleEnabled && !returning
          ? <button className="subscription-card__cta" type="button" data-ph-buy={ORBIT_OFFER_KEY} disabled={!quoted && !quoteFailed} onClick={event => {
            if (quoteFailed) {
              setQuoteFailed(false);
              setRevision(value => value + 1);
              return;
            }
            try { startCheckout(ORBIT_OFFER_KEY, ORBIT_PRICE_MINOR, event.nativeEvent); }
            catch (error) { setNotice(error instanceof Error ? error.message : 'Не удалось начать оформление.'); }
          }}>{quoteFailed ? 'Обновить условия' : quoted ? 'Оформить подписку' : 'Проверяем условия…'}</button>
          : !returning && <p className="subscription-card__availability" role="status">Продажа пока закрыта.</p>}
    </OrbitCard>
    {promoOpen && <CheckoutAuthProvider>
      <SubscriptionPromoCodeDialog mode="orbit-preview" title="Орбита · 30 дней" onClose={() => setPromoOpen(false)} />
    </CheckoutAuthProvider>}
  </section>;
}
