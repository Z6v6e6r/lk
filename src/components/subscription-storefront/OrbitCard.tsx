import type { ReactNode } from 'react';
import { PlanNoteIcon } from './SubscriptionPlanCard';
import { subscriptionBenefitIconUrls } from './assets/benefit-icons';
import lightningUrl from './assets/icons/lightning.svg';
import orbitLogoUrl from './assets/plan-art/orbit.svg';
import { ORBIT_PATH, ORBIT_PRICE_MINOR, ORBIT_STUDIOS } from './orbitOffer';
import './orbit.css';

const formatPrice = (minor: number) => new Intl.NumberFormat('ru-RU').format(minor / 100) + ' ₽';
const extraFormats = [
  { icon: 'training', label: 'Игра + тренер' },
  { icon: 'group', label: 'Групповые тренировки' },
  { icon: 'tournament', label: 'Турниры ПадлхАБ' },
  { icon: 'friends-time', label: 'Лига «Время на друзей»' },
] as const;

// Only /orbit owns quote loading, login and payment recovery.
export function OrbitStationOffer() {
  return <section className="ph-orbit" aria-labelledby="ph-orbit-title">
    <OrbitCard embedded>
      <a className="subscription-card__cta" href={ORBIT_PATH}>Перейти к оформлению</a>
    </OrbitCard>
  </section>;
}

export function OrbitCard({ children, promo, showProgress, embedded }: {
  children: ReactNode;
  promo?: ReactNode;
  showProgress?: boolean;
  embedded?: boolean;
}) {
  const Title = embedded ? 'h2' : 'h1';
  const coverage = (
    <section className="subscription-card__benefit-group ph-orbit__coverage" aria-labelledby="ph-orbit-stations">
      <h2 id="ph-orbit-stations">Станции</h2>
      <ul className="ph-orbit__stations">{ORBIT_STUDIOS.map(studio => <li key={studio.id}>{studio.name}</li>)}</ul>
    </section>
  );
  return (
    <article className="subscription-card subscription-card--featured ph-orbit__card">
      {showProgress && <div className="subscription-card__progress">
        <img className="subscription-card__lightning" src={lightningUrl} alt="" />
        <span>Успей купить</span>
      </div>}
      <div className="subscription-card__panel">
        <header className="subscription-card__header">
          <Title id="ph-orbit-title" className="subscription-visually-hidden">Орбита</Title>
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
          {embedded && coverage}
          {children}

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
                <li><b>50%</b><span>Скидка на форматы: игра + тренер, групповые тренировки, Лига «Время на друзей», турниры ПадлхАБ</span></li>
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
            {promo}
          </div>
          {!embedded && coverage}
        </div>
      </div>
    </article>
  );
}
