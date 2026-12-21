// Presentation from booking-preview 02000ad7. The host owns the quote, the
// original operation, authentication, payment and reconciliation.
import { useId, useRef, useState } from 'react';
import { Modal } from '../UI/Modal';
import { AuthForm } from '../auth/AuthForm';
import { useAuth } from '../../context/AuthContext';
import { formatRubles, type Applicability, type GamePaymentScope, type PaymentKind, type PaymentContext, type PaymentOption, type Privileges, type ServiceKind } from './paymentMatrix';
import { bookingButtonText, offerNotice, orderSummary, defaultPaymentOption, isSelectableMethod, trainingCount, type OrderSummary } from './bookingCheckout';
import { paymentOptionKey, type PurchaseChoice } from './purchaseChoices';
import { SUBSCRIPTION_PLANS, dailyAllowanceSummary } from './privilegeRules';
import { PurchaseOfferLayout } from './PurchaseOfferLayout';
import type { BookingEventDetails } from './bookingEventDetails';



function PaymentIcon({ kind }: { kind: PaymentKind }) {
  const paths: Record<PaymentKind, string> = {
    full: 'M3 4h8l10 10-7 7L3 10V4Zm4 3h.01',
    residency: 'm3 7 5 4 4-7 4 7 5-4-2 12H5L3 7ZM5 22h14',
    subscription: 'm3 7 9-5 9 5-9 5-9-5Zm0 5 9 5 9-5M3 17l9 5 9-5',
    pass: 'M3 5h18v5a2 2 0 0 0 0 4v5H3v-5a2 2 0 0 0 0-4V5Zm9 0v3m0 3v2m0 3v3',
    boost: 'm13 2-9 12h7l-1 8L21 9h-8l1-7Z',
  };
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={paths[kind]} /></svg>;
}

const optionNames: Record<PaymentKind, string> = {
  full: 'Полная цена', residency: 'С Резидентством', subscription: 'По подписке', pass: 'По абонементу Энергия 5', boost: 'С Бустом — бесплатно',
};

export type MatrixQuote = {
  profile: Privileges;
  applicability: Applicability;
  context: PaymentContext;
  passRemaining: number;
  residencyPrice: number | null;
  boostPrice: number | null;
  discount: number;
  options: PaymentOption[];
  purchaseChoices: PurchaseChoice[];
};

type Props = {
  service: ServiceKind;
  eventKey: string;
  eventName: string;
  eventDetails?: BookingEventDetails;
  gamePaymentScope?: GamePaymentScope;
  quote: MatrixQuote;
  ownerKey: string;
  catalogue?: React.ReactNode;
  onTournamentOffer?: (kind: 'residency' | 'subscription') => void;
  promoForm?: React.ReactNode;
  onGroupOffer?: (kind: 'residency' | 'subscription') => void;
  disabled?: boolean;
  full?: boolean;
  registered?: boolean;
  onSchedule: () => void;
  onCancel?: () => void;
  // No amounts or product IDs are sent from the UI to a provider. The host
  // binds each method to an existing action on its original server object.
  actions: Partial<Record<string, () => Promise<void>>>;
};

export function MatrixPaymentOptions(props: Props) {
  const identity = JSON.stringify([props.ownerKey, props.eventKey, props.service,
    props.eventDetails, props.gamePaymentScope, props.quote.profile, props.quote.context,
    props.quote.passRemaining, props.quote.options.filter(option => option.mode !== 'offer'), props.full, props.registered]);
  return <PaymentPanel key={identity} {...props} />;
}

function PaymentPanel({ service, eventName, gamePaymentScope, quote,
  disabled = false, full = false, registered = false, onSchedule, onCancel, actions, promoForm, onGroupOffer, catalogue, onTournamentOffer }: Props) {
  const onOffer = service === 'tournament' ? onTournamentOffer : service === 'training' ? onGroupOffer : undefined;
  const { profile, context: paymentContext, passRemaining } = quote;
  // The host can only submit existing booking methods. Never expose a bundled purchase.
  const referenceAmount = quote.options.find(option => option.kind === 'full' && !option.promo)?.amount ?? null;
  const reduced = (option: PaymentOption) => (service === 'training' || service === 'tournament') && option.mode === 'book'
    && (option.promo || option.kind === 'subscription') && referenceAmount != null
    && option.amount != null && option.amount >= 0 && option.amount < referenceAmount;
  const hideRegular = quote.options.some(reduced);
  const options = quote.options.filter(option => !hideRegular || option.kind !== 'full' || option.promo)
    .filter(option => option.mode === 'book' || option.mode === 'unavailable'
    || (onOffer && option.mode === 'offer'
      && (option.kind === 'residency' || option.kind === 'subscription')));
  const settings = { ...paymentContext, applicability: quote.applicability };
  const duration = paymentContext.durationMinutes;
  const excludedGroup = service === 'training' && paymentContext.excludedGroups;
  const price = { name: eventName, discount: quote.discount };
  const isWholeCourt = service === 'game' && gamePaymentScope === 'court';
  const isPersonalGame = service === 'game' && gamePaymentScope === 'quarter';
  const available = options.filter(isSelectableMethod);
  const defaultChoice = defaultPaymentOption(options);
  const [selected, setSelected] = useState(defaultChoice ? paymentOptionKey(defaultChoice) : 'full:book');
  const [checkout, setCheckout] = useState<OrderSummary | null>(null);
  const [checkoutOption, setCheckoutOption] = useState<PaymentOption | null>(null);
  const [loginOpen, setLoginOpen] = useState(false);
  const [pendingAllowance, setPendingAllowance] = useState<PaymentOption | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const { isAuthenticated } = useAuth();
  const groupId = useId();
  const combinedSubscription = available.find(option => option.withSubscription && option.mode === 'book');
  const selectedKey = (selected === 'boost:book' || selected === 'subscription:book') && combinedSubscription ? paymentOptionKey(combinedSubscription) : selected;
  // Never fall back to the full tariff when a selected offer disappears.
  const choice = available.find(option => paymentOptionKey(option) === selectedKey);
  const locked = disabled || full || busy || error;

  const inFlight = useRef(false);
  const startCheckout = (order: OrderSummary, option: PaymentOption) => {
    setCheckout(order);
    setCheckoutOption(option);
  };
  const usesAllowance = (option: PaymentOption) => option.mode === 'book' && (option.kind === 'pass' || ((option.kind === 'subscription' || option.kind === 'boost') && ['free-hour', 'partial-hour', 'free-event', 'free-training', 'visit'].includes(option.benefit || '')));
  const allowanceText = (option: PaymentOption) => option.benefit === 'visit'
    ? `Используем 1 посещение по абонементу «${option.subscriptionName}».`
    : option.kind === 'pass' ? `Спишем 1 из ${passRemaining} тренировок Энергии 5. После записи останется ${trainingCount(passRemaining - 1)}.` : `Запись использует ${option.freeMinutes ? `${option.freeMinutes} мин` : '1 занятие'} дневного лимита ${option.kind === 'boost' ? 'РАбуста' : 'подписки'}.`;
  const title = (option: PaymentOption) => {
    if (option.mode === 'offer' && option.subscriptionPlan === 'ra') return 'По подписке РА';
    if (reduced(option) && option.discountPercent && !option.chargeableHours) return `Ваша скидка ${option.discountPercent}%`;
    if (option.mode === 'offer') return optionNames[option.kind];
    if (option.promo && referenceAmount && option.amount != null && option.amount < referenceAmount) {
      const percent = (100 * (referenceAmount - option.amount) / referenceAmount).toLocaleString('ru-RU', { maximumFractionDigits: 2 });
      return `Ваша скидка ${percent}%`;
    }
    if (option.promo) return 'По промокоду';
    if (option.withResidency) return `С Резидентством и РАбуста${option.amount === 0 ? ' — бесплатно' : ''}`;
    if (option.withSubscription) return `С подпиской и РАбуста${option.amount === 0 ? ' — бесплатно' : ''}`;
    if (option.kind === 'boost') return option.amount === 0 ? 'С Бустом — бесплатно' : option.benefit === 'partial-hour' ? `С Бустом · ${option.freeMinutes} минут бесплатно` : `С Бустом · скидка ${price.discount}%`;
    if (isWholeCourt && option.kind === 'full') return 'Полная оплата за 4 игроков';
    if (isPersonalGame && option.kind === 'full') return 'Разовое участие';
    if (isPersonalGame && profile.subscription && option.kind === 'subscription' && option.mode === 'book') return 'Моя доля · по подписке';
    if (option.kind !== 'subscription') return optionNames[option.kind];
    if (option.benefit === 'visit') return 'По абонементу';
    if (option.chargeableHours) return `Доплата за ${option.chargeableHours} ч`;
    if (option.benefit === 'free-event') return `По подписке ${option.subscriptionName || (option.subscriptionPlan === 'friendship-2' ? 'Дружба 2.0' : 'РА')} — бесплатно`;
    if (option.benefit === 'discount') return `По подписке · скидка ${option.discountPercent ?? price.discount}%`;
    if (option.benefit === 'partial-hour') return `По подписке · ${option.freeMinutes} минут бесплатно`;
    if (!profile.subscription && !excludedGroup) return 'Бесплатно при наличии подписки';
    if (option.benefit === 'free-training') return 'По подписке · 1 тренировка в день';
    if (option.benefit === 'free-hour') return `По подписке · ${option.subscriptionPlan === 'friendship-2' ? '2 часа' : '1 час'} в день`;
    return 'Подписка';
  };
  const eventNoun = service === 'tournament' ? 'турнир' : 'занятие';
  const detail = (option: PaymentOption) => {
    if (option.mode === 'offer' && option.subscriptionPlan === 'ra') return 'После оформления, если доступен дневной лимит';
    if (option.mode === 'offer') return option.kind === 'residency'
      ? `Скидка 50%, если ${eventNoun} входит в Резидентство` : `Если ${eventNoun} входит в тариф и остался дневной лимит`;
    if (option.subscriptionName && option.benefit === 'free-event') return service === 'tournament' ? 'Турнир входит в подписку · без доплаты за участие' : 'Занятие входит в подписку · без доплаты за участие';
    if (option.subscriptionName) return option.subscriptionName;
    if (option.reason === 'excluded-group') return option.kind === 'residency' ? 'Резидентство не действует на эту категорию групповых' : 'Подписка не действует на эту категорию групповых';
    if (option.reason === 'training-only') return 'Бесплатная тренировка ещё доступна. Скидки на другие услуги — после использования дневного лимита';
    if (option.reason === 'unknown-price') return 'Стоимость корта уточняется';
    if (option.reason === 'unknown-duration') return 'Нужно уточнить длительность события';
    if (option.mode === 'unavailable') return option.kind === 'subscription' ? 'Тариф подписки не подходит к этому событию' : 'Нет подходящего абонемента с доступными посещениями';
    if (option.kind === 'full') return isWholeCourt ? 'Оплата всего корта без применения льгот' : '';
    if (option.withResidency && option.benefit === 'discount') return 'Бесплатный лимит РАбуста недоступен · действует скидка Резидентства';
    if (option.kind === 'residency') return `Скидка ${price.discount}%`;
    if (option.withResidency && (option.benefit === 'free-hour' || option.benefit === 'free-event')) return 'Дневной лимит РАбуста доступен';
    if (option.withSubscription && (option.benefit === 'free-hour' || option.benefit === 'free-event')) return SUBSCRIPTION_PLANS.find(plan => plan.id === paymentContext.subscriptionPlan)?.name || 'Подписка';
    if (option.kind === 'subscription' || option.kind === 'boost') {
      const prefix = '';
      const source = option.kind === 'boost' ? 'Буст' : option.subscriptionPlan === 'friendship-2' ? 'Дружбу 2.0' : 'РА';
      if (option.benefit === 'free-event') return `${prefix}Занятие входит в ${source} · без доплаты за участие${paymentContext.proDirection ? ' · ПРО: 1 событие в день' : ''}`;
      if (option.benefit === 'discount') return `${prefix}${option.reason === 'active-limit' ? 'Больше 8 активных записей. ' : paymentContext.dailyQuota === 'used' ? 'Дневной бесплатный лимит использован. ' : ''}Скидка ${price.discount}% на запись`;
      if (option.benefit === 'partial-hour') return `${prefix}${option.freeMinutes} минут бесплатно · ${option.amount != null ? `доплата за ${option.paidMinutes} минут — ${formatRubles(option.amount)}` : `за оставшиеся ${option.paidMinutes} минут нужна доплата. Формула уточняется`}${option.overtimeDiscount ? ' · на доплату действует скидка 30%' : ''}`;
      if (option.benefit === 'free-hour') return `${prefix}Дневной лимит доступен · запись на ${option.freeMinutes} мин. без доплаты${option.kind === 'boost' ? ' · с Бустом' : ''}`;
      return `${prefix}Дневная бесплатная тренировка доступна · без списания абонемента`;
    }
    return '';
  };
  const amount = (option: PaymentOption) => {
    if (option.mode === 'offer') return formatRubles(option.amount!);
    if (service === 'training' && option.benefit === 'free-event' && option.amount === 0) return formatRubles(0);
    if (option.benefit === 'visit') return '1 посещение';
    return option.reason === 'unknown-price' ? 'Нужен расчёт' : option.mode === 'unavailable' ? 'Не действует'
      : option.reason === 'training-only' ? 'Выбрать тариф'
      : option.benefit === 'partial-hour' && option.amount == null ? 'Нужен расчёт'
        : option.kind === 'pass' ? `Остаток: ${trainingCount(passRemaining)}` : option.amount === 0 ? 'Бесплатно' : formatRubles(option.amount!);
  };
  const confirmText = choice?.mode === 'offer'
    ? choice.kind === 'residency' ? 'Оформить Резидентство' : choice.subscriptionPlan === 'ra' ? 'Выбрать подписку РА' : 'Выбрать подписку'
    : choice?.benefit === 'visit' ? 'Списать 1 посещение и записаться' : bookingButtonText(choice);

  const submit = async (option: PaymentOption) => {
    if (locked || inFlight.current || !isAuthenticated || registered) return;
    const run = actions[paymentOptionKey(option)];
    if (!run) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await run();
    } catch {
      // An unknown outcome must be reconciled by the host before retry.
      setBusy(false);
      setError(true);
      return;
    }
    setBusy(false);
    inFlight.current = false;
  };
  const confirm = async (allowanceConfirmed = false) => {
    const method = allowanceConfirmed ? pendingAllowance : choice;
    if (locked || !method || registered || (!allowanceConfirmed && pendingAllowance)) return;
    if (!isAuthenticated) { setLoginOpen(true); return; }
    if (method.mode === 'offer') {
      if (method.kind === 'residency' || method.kind === 'subscription') onOffer?.(method.kind);
      return;
    }
    if (usesAllowance(method) && !allowanceConfirmed) { setPendingAllowance({ ...method }); return; }
    setPendingAllowance(null);
    if (method.benefit === 'visit') return submit(method);
    const order = orderSummary(method);
    if (!order) return;
    if (order.total > 0) { startCheckout(order, method); return; }
    if (method.kind === 'pass' && passRemaining <= 0) return;

    await submit(method);
  };
  const paymentFootnote = isWholeCourt ? 'Стоимость оплачивается полностью за всех игроков. Льготы не расходуются.' : 'Выбран один способ записи. Скидки подписки и Резидентства не суммируются. Абонемент списывается только при выборе абонемента.';
  return <section className="matrix-payment" aria-label={`Способы записи: ${(eventName || price.name)}`} data-service={service}>
    <header className="matrix-payment-heading"><div><h2><span className="matrix-current-only">{registered ? 'Ваша запись' : checkout ? 'Оплата записи' : 'Выберите способ записи'}</span><span className="matrix-lk2-only">{registered ? 'Ваша запись' : checkout ? 'Оплата записи' : service === 'game' ? 'Запись на игру' : service === 'training' ? 'Запись на тренировку' : 'Запись на турнир'}</span></h2><p><span className="matrix-event-copy"><strong>{(eventName || price.name)}</strong><span>{isPersonalGame ? ' · моя доля ¼' : isWholeCourt ? ' · плачу за всех' : ''}{Number.isFinite(duration) && duration > 0 ? ` · ${duration} мин` : ''}{service !== 'game' && paymentContext.proDirection ? ' · ПРО' : ''}{service === 'tournament' && paymentContext.friendsTournament ? ' · Время на друзей' : ''}</span></span></p></div>
    </header>
    {error && <p role="alert">Не удалось подтвердить результат записи.</p>}
    {registered ? <div className="matrix-success" role="status">
      <strong>Вы записаны</strong>
      <p>Место за вами.</p>
      <p>Условия и срок возврата в рабочем ЛК зависят от события.</p>
      {onCancel && <button type="button" disabled={locked} onClick={onCancel}>Отменить запись</button>}
    </div> : checkout ? <div className="matrix-checkout" aria-label="Оплата выбранного варианта">
      <dl className="matrix-order-lines"><div><dt>{(eventName || price.name)}</dt><dd>{formatRubles(checkout.bookingAmount)}</dd></div>
        <div className="matrix-order-total"><dt>Итого к оплате</dt><dd>{formatRubles(checkout.total)}</dd></div></dl>
      <button type="button" className="matrix-confirm" disabled={locked || !checkoutOption || !actions[paymentOptionKey(checkoutOption)]} onClick={() => checkoutOption && void submit(checkoutOption)}>{busy ? 'Подтверждаем оплату…' : `Оплатить ${formatRubles(checkout.total)}`}</button>
      <button type="button" className="matrix-back" disabled={busy || error} onClick={() => setCheckout(null)}>Вернуться к выбору оплаты</button>
    </div> : <>
      {isWholeCourt && <p className="matrix-notice">Полная оплата корта: подписка, Резидентство и абонементы не применяются.</p>}
      {full && <p className="matrix-notice" role="status">Все места заняты. Запись на это событие недоступна. <button type="button" className="matrix-back" onClick={() => onSchedule()}>Выбрать другое событие</button></p>}
      {!isWholeCourt && paymentContext.dailyQuota && dailyAllowanceSummary(profile, paymentContext) && <p className="matrix-notice">{dailyAllowanceSummary(profile, paymentContext)}</p>}
      <fieldset className="matrix-options" disabled={locked || !!pendingAllowance}>
        <legend className="matrix-sr-only"><span className="matrix-current-only">Способы записи</span><span className="matrix-lk2-only">Выберите способ записи</span></legend>
        {options.filter(option => option.mode === 'book' || option.mode === 'offer').map((option) => {
          const displayKind = option.withResidency ? 'residency' : option.withSubscription ? 'subscription' : option.kind;
          const showBasePrice = option.mode !== 'offer' && (option.promo || option.kind === 'residency' || option.kind === 'subscription' || option.kind === 'boost')
            && referenceAmount != null && option.amount != null && option.amount >= 0 && option.amount < referenceAmount;
          const optionDetail = showBasePrice && option.promo ? 'Промокод'
            : showBasePrice && option.subscriptionName ? option.subscriptionName : detail(option);
          const copy = <><span className={`matrix-icon matrix-icon--${displayKind}`}><PaymentIcon kind={displayKind} /></span>
            <span className="matrix-option-copy">
              <strong>{title(option)}</strong>
              {optionDetail && <span>{optionDetail}</span>}
              {isPersonalGame && option.kind === 'full' && <span className="matrix-option-share">Моя доля 1/4 стоимости</span>}
            </span>
            <span className="matrix-option-value">
              {option.kind === 'pass' ? <strong className="matrix-pass-balance"><span>Остаток:</span><span>{trainingCount(passRemaining)}</span></strong> : <strong>{amount(option)}</strong>}
              {showBasePrice && <span className="matrix-base-price matrix-option-base-price"><del>{formatRubles(referenceAmount!)}</del></span>}
            </span></>;
          const optionKey = paymentOptionKey(option);
          const classes = `matrix-option ${showBasePrice ? 'event-discount-card ' : ''}matrix-option--${displayKind} ${choice && paymentOptionKey(choice) === optionKey ? 'is-selected' : ''} ${option.mode === 'quote' ? 'is-quote' : ''}`;
          if (isSelectableMethod(option)) return <label key={optionKey} className={classes}>
            <input type="radio" name={`${groupId}-method`} value={optionKey} checked={!!choice && paymentOptionKey(choice) === optionKey} disabled={locked} onChange={() => setSelected(optionKey)} />{copy}
          </label>;
          return <div className={classes} key={optionKey} aria-disabled="true">{copy}</div>;
        })}
      </fieldset>
      {!isWholeCourt && <details className="matrix-unavailable"><summary>Применимость льгот</summary><ul>
        {profile.subscription && profile.residency && <li>Резидентство не показано отдельно: скидки с подпиской не суммируются.</li>}
        {options.filter(option => option.mode === 'unavailable').map(option => <li key={option.kind}>{optionNames[option.kind]}: {option.reason === 'pro-direction' ? 'ПРО не входит или дневной лимит ПРО уже использован' : detail(option)}.</li>)}
        {profile.pass && passRemaining === 0 && <li>Энергия 5: тренировки закончились.</li>}
        {profile.pass && service === 'game' && <li>Энергия 5 не применяется к обычной игре 2×2.</li>}
        {profile.pass && passRemaining > 0 && service !== 'game' && !settings.applicability.pass && service !== 'tournament' && <li>Энергия 5 не подходит к выбранному занятию.</li>}
        {!profile.subscription && (settings.dailyQuota === 'used' || settings.activeLimitExceeded) && <li>Покупка подписки не обнуляет заданные ограничения профиля.</li>}
        {profile.subscription && !(paymentContext.subscriptionPlan === 'ra' ? settings.raFits : settings.applicability.subscription) && <li>Подписка не подходит к событию. Предложение РАбуста скрыто до подтверждения применимости связки.</li>}
        {options.some(option => option.mode === 'offer')
          ? <li>Указана цена {service === 'tournament' ? 'участия в турнире' : 'занятия'}. Резидентство и подписка оплачиваются отдельно. Скидки не суммируются.</li>
          : <li>Доступные способы и итоговая стоимость показаны выше. Покупка Энергии 5 в этом потоке не предлагается.</li>}
      </ul></details>}
      {options.some(option => option.benefit === 'partial-hour' && option.mode === 'quote') && <p className="matrix-copay-note" role="status">Стоимость доплаты пока не определена. Запись с использованием бесплатного часа станет доступна после расчёта.</p>}
      <div className="matrix-booking-footer">
        {choice?.mode === 'offer' && <p className="matrix-notice" role="status">{offerNotice(service, choice.kind)}</p>}
        <button className="matrix-confirm" type="button" disabled={locked || !!pendingAllowance || !choice || (isAuthenticated && choice.mode === 'book' && !actions[paymentOptionKey(choice)])} onClick={() => void confirm()}>{busy ? 'Подтверждаем запись…' : full ? 'Мест нет' : !isAuthenticated ? 'Войти для записи' : confirmText}</button>
        <p className="matrix-payment-footnote matrix-current-only">{paymentFootnote}</p>
        <details className="matrix-lk2-only matrix-booking-terms"><summary>Условия записи<span aria-hidden="true">⌄</span></summary><p>{paymentFootnote}</p></details>
      </div>
      {!locked && !pendingAllowance && catalogue}
      {!busy && !error && !pendingAllowance && promoForm}
    </>}
    <Modal isOpen={!!pendingAllowance} onClose={() => setPendingAllowance(null)} title="Подтвердите использование льготы" variant="fullscreen" bodyClassName="matrix-purchase-modal">
      <PurchaseOfferLayout footer={<button type="button" className="matrix-confirm" disabled={locked || !pendingAllowance} onClick={() => void confirm(true)}>{pendingAllowance?.amount ? `Подтвердить и перейти к оплате ${formatRubles(pendingAllowance.amount)}` : 'Подтвердить и записаться'}</button>}>
        <section className="matrix-purchase-benefits"><h2 tabIndex={-1} data-purchase-title>Использование льготы</h2><p>{pendingAllowance ? allowanceText(pendingAllowance) : ''}</p><p>Можно вернуться к выбору способа записи.</p></section>
      </PurchaseOfferLayout>
    </Modal>
    <Modal isOpen={loginOpen && !isAuthenticated} onClose={() => setLoginOpen(false)} title="Вход для записи" variant="dialog"><AuthForm onLogin={() => setLoginOpen(false)} /></Modal>
  </section>;
}
