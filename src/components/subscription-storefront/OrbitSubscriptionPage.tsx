import { useEffect, useRef, useState } from 'react';
import { isCheckoutReturn } from './zeroCheckoutOffers';
import { openCheckout, openCheckoutStatus, resumeCheckout, startCheckout } from './zeroCheckoutMount';
import { canOpenZeroOffer, hasZeroAttempt, loadZeroOfferQuote, orbitSaleEnabled } from './zeroCheckoutPayment';
import { ORBIT_OFFER_KEY, ORBIT_PRICE_MINOR, ORBIT_STUDIOS } from './orbitOffer';
import './orbit.css';

const formatPrice = (minor: number) => new Intl.NumberFormat('ru-RU').format(minor / 100) + ' ₽';

export function OrbitSubscriptionPage() {
  const [quoted, setQuoted] = useState(false);
  const [quoteFailed, setQuoteFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState(() => hasZeroAttempt(ORBIT_OFFER_KEY));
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
    if (resumedRef.current) return;
    resumedRef.current = true;
    try {
      if (resumeCheckout(ORBIT_OFFER_KEY) || returning || !saleEnabled) return;
      const buy = new URLSearchParams(window.location.search).getAll('buy');
      if (buy.length === 1 && buy[0] === '1') {
        if (hasZeroAttempt(ORBIT_OFFER_KEY)) openCheckoutStatus(ORBIT_OFFER_KEY);
        else openCheckout(ORBIT_OFFER_KEY);
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Не удалось открыть оформление.');
    }
  }, [returning, saleEnabled]);

  return <section className="ph-orbit" aria-labelledby="ph-orbit-title">
    <div className="ph-orbit__offer">
      <h1 id="ph-orbit-title">Орбита</h1>
      <p className="ph-orbit__terms">30 посещений на 30 дней</p>
      <p className="ph-orbit__price">{formatPrice(ORBIT_PRICE_MINOR)}</p>
      <p>Абонемент на открытые игры на четверых. На активацию — 1 день.</p>
      {notice && <p role="status">{notice}</p>}
      {pending && canOpenZeroOffer(ORBIT_OFFER_KEY)
        ? <button type="button" onClick={() => {
          try { openCheckoutStatus(ORBIT_OFFER_KEY); }
          catch (error) { setNotice(error instanceof Error ? error.message : 'Не удалось проверить оплату.'); }
        }}>Проверить оплату</button>
        : saleEnabled && !returning
          ? <button type="button" data-ph-buy={ORBIT_OFFER_KEY} disabled={!quoted && !quoteFailed} onClick={event => {
            if (quoteFailed) {
              setQuoteFailed(false);
              setRevision(value => value + 1);
              return;
            }
            try { startCheckout(ORBIT_OFFER_KEY, ORBIT_PRICE_MINOR, event.nativeEvent); }
            catch (error) { setNotice(error instanceof Error ? error.message : 'Не удалось начать оформление.'); }
          }}>{quoteFailed ? 'Обновить условия' : quoted ? 'Перейти к оплате' : 'Проверяем условия…'}</button>
          : !returning && <p role="status">Продажа пока закрыта.</p>}
    </div>
    <div className="ph-orbit__stations">
      <h2>Станции</h2>
      <ul>{ORBIT_STUDIOS.map(studio => <li key={studio.id}>{studio.name}</li>)}</ul>
    </div>
  </section>;
}
