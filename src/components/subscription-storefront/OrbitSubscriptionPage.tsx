import { useEffect, useRef, useState } from 'react';
import { PlanNoteIcon } from './SubscriptionPlanCard';
import { subscriptionBenefitIconUrls } from './assets/benefit-icons';
import orbitLogoUrl from './assets/plan-art/orbit.png';
import { isCheckoutReturn } from './zeroCheckoutOffers';
import { openCheckoutStatus, resumeCheckout, startCheckout, startOrbitLinkCheckout } from './zeroCheckoutMount';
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
    if (resumedRef.current || window.top !== window) return;
    resumedRef.current = true;
    try {
      if (!startOrbitLinkCheckout()) resumeCheckout(ORBIT_OFFER_KEY);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Не удалось открыть оформление.');
    }
  }, []);

  return <section className="ph-orbit" aria-labelledby="ph-orbit-title">
    <div className="ph-orbit__canvas">
      <article className="ph-orbit__card">
        <header className="ph-orbit__header">
          <h1 id="ph-orbit-title" className="ph-orbit__heading">Орбита</h1>
          <img className="ph-orbit__brand" src={orbitLogoUrl} width="617" height="104" alt="" />
          <p className="ph-orbit__price">
            <strong>{formatPrice(ORBIT_PRICE_MINOR)}</strong>
            <span>/ 30 дней</span>
          </p>
        </header>

        <div className="ph-orbit__details">
          <section aria-labelledby="ph-orbit-included">
            <h2 id="ph-orbit-included">1 час в день</h2>
            <p className="ph-orbit__benefit">
              <img src={subscriptionBenefitIconUrls.game} alt="" className="ph-orbit__icon" />
              <span>Создание открытой игры на четверых или участие в ней</span>
            </p>
            <p className="ph-orbit__terms">30 посещений. На активацию — 1 день.</p>
          </section>

          <section aria-labelledby="ph-orbit-extra">
            <h2 id="ph-orbit-extra">Сверх 1 часа</h2>
            <p className="ph-orbit__benefit">
              <strong className="ph-orbit__discount">30%</strong>
              <span>Скидка на создание открытой игры или участие в ней</span>
            </p>
          </section>

          <section aria-labelledby="ph-orbit-stations">
            <h2 id="ph-orbit-stations">Станции</h2>
            <ul className="ph-orbit__stations">
              {ORBIT_STUDIOS.map(studio => <li key={studio.id}>{studio.name}</li>)}
            </ul>
          </section>
        </div>

        <p className="ph-orbit__note">
          <PlanNoteIcon />
          <span>До 8 активных записей одновременно</span>
        </p>
      </article>

      <div className="ph-orbit__actions">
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
    </div>
  </section>;
}
