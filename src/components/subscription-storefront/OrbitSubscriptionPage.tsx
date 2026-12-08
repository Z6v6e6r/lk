import { useEffect, useRef, useState } from 'react';
import { PlanNoteIcon } from './SubscriptionPlanCard';
import { CheckoutAuthProvider } from './CheckoutAuthProvider';
import { SubscriptionPromoCodeDialog } from './SubscriptionPromoCodeDialog';
import { subscriptionBenefitIconUrls } from './assets/benefit-icons';
import lightningUrl from './assets/icons/lightning.svg';
import orbitLogoUrl from './assets/plan-art/orbit.svg';
import { isCheckoutReturn } from './zeroCheckoutOffers';
import { openOrbitPaymentResume, resumeCheckout, startCheckout, startOrbitLinkCheckout } from './zeroCheckoutMount';
import { canOpenZeroOffer, hasZeroAttempt, loadZeroOfferQuote, orbitSaleEnabled } from './zeroCheckoutPayment';
import { ORBIT_OFFER_KEY, ORBIT_PRICE_MINOR, ORBIT_STUDIOS, ORBIT_V7_TERMS } from './orbitOffer';
import './orbit.css';

const formatPrice = (minor: number) => new Intl.NumberFormat('ru-RU').format(minor / 100) + ' ₽';
const extraFormats = [
  { icon: 'training', label: 'Игра + тренер' },
  { icon: 'group', label: 'Групповые тренировки' },
  { icon: 'tournament', label: 'Турниры ПадлхАБ' },
  { icon: 'friends-time', label: 'Лига «Время на друзей»' },
] as const;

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
    <article className="subscription-card subscription-card--featured ph-orbit__card">
      {saleEnabled && !returning && <div className="subscription-card__progress">
        <img className="subscription-card__lightning" src={lightningUrl} alt="" />
        <span>Успей купить</span>
      </div>}
      <div className="subscription-card__panel">
        <header className="subscription-card__header">
          <h1 id="ph-orbit-title" className="subscription-visually-hidden">Орбита</h1>
          <div className="subscription-card__tag subscription-card__tag--art">
            <img className="subscription-card__art" src={orbitLogoUrl} width="617" height="104" alt="" />
          </div>
          <div className="subscription-card__price-row">
            <p className="subscription-card__price">
              <strong>{formatPrice(ORBIT_PRICE_MINOR)}</strong>
              <span>/ 30 дней</span>
            </p>
          </div>
        </header>

        <div className="subscription-card__body">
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

          {!ORBIT_V7_TERMS && <p className="subscription-card__availability">
            Сейчас на открытых играх на четверых действуют 1 час в день и скидка 30% сверх часа. Ракетка включена.
            Расширенные условия ниже вступят в силу после запуска.
          </p>}
          <div className="subscription-card__benefits">
            <section className="subscription-card__benefit-group" aria-labelledby="ph-orbit-included">
              <h2 id="ph-orbit-included">1 час в день:</h2>
              <ul>
                <li>
                  <img className="subscription-card__benefit-icon" src={subscriptionBenefitIconUrls.game} alt="" />
                  <span>Создание открытой игры или участие в ней</span>
                </li>
                {extraFormats.map(({ icon, label }) => <li key={icon}>
                  <img className="subscription-card__benefit-icon" src={subscriptionBenefitIconUrls[icon]} alt="" />
                  <span>{label}</span>
                </li>)}
              </ul>
            </section>

            <section className="subscription-card__benefit-group ph-orbit__discounts" aria-labelledby="ph-orbit-extra">
              <h2 id="ph-orbit-extra">Сверх 1 часа:</h2>
              <ul>
                <li><b>30%</b><span>Скидка на создание открытой игры или участие в ней</span></li>
                <li><b>50%</b><span>Скидка на форматы: игра + тренер, групповые тренировки, лига «Время на друзей», турниры ПадлхАБ</span></li>
              </ul>
            </section>

            <section className="subscription-card__benefit-group subscription-card__rental" aria-labelledby="ph-orbit-rental">
              <h2 id="ph-orbit-rental">На время игры:</h2>
              <ul>
                <li><span>Ракетка</span><span className="subscription-card__included" role="img" aria-label="Включено" /></li>
                <li><span>Полотенце</span><span className="subscription-card__included" role="img" aria-label="Включено" /></li>
              </ul>
            </section>
          </div>
          <div className="subscription-card__footer">
            <p className="subscription-card__note">
              <PlanNoteIcon />
              <span>До 8 активных записей одновременно</span>
            </p>
            <p className="ph-orbit__terms">30 посещений. На активацию — 1 день.</p>
            {saleEnabled && !returning && <button type="button" className="subscription-card__promo-trigger"
              aria-haspopup="dialog" disabled={!quoted} onClick={() => setPromoOpen(true)}>У меня есть промокод</button>}
          </div>
          <section className="subscription-card__benefit-group ph-orbit__coverage" aria-labelledby="ph-orbit-stations">
            <h2 id="ph-orbit-stations">Станции</h2>
            <ul className="ph-orbit__stations">{ORBIT_STUDIOS.map(studio => <li key={studio.id}>{studio.name}</li>)}</ul>
          </section>
        </div>
      </div>
    </article>
    {promoOpen && <CheckoutAuthProvider>
      <SubscriptionPromoCodeDialog mode="orbit-preview" title="Орбита · 30 дней" onClose={() => setPromoOpen(false)} />
    </CheckoutAuthProvider>}
  </section>;
}
