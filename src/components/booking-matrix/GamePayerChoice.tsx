import { useId } from 'react';
import { formatRubles, type PaymentOption } from './paymentMatrix';
import type { PurchaseChoice } from './purchaseChoices';

type Props = {
  value: 'self' | 'split';
  onChange: (value: 'self' | 'split') => void;
  courtAmount: number;
  personalBase: number;
  subscription?: PaymentOption;
  residency?: PaymentOption;
  boost?: PaymentOption;
  recommendation?: PurchaseChoice;
  activeLimitExceeded?: boolean;
  residencyProductPrice: number | null;
};

export function GamePayerChoice({ value, onChange, courtAmount, personalBase, subscription, residency,
  boost, recommendation, activeLimitExceeded, residencyProductPrice }: Props) {
  const name = useId();
  const subscriptionBoost = boost?.withSubscription ? boost : undefined;
  const subscriptionPrice = subscriptionBoost || subscription || recommendation?.option;
  const residencyBoost = boost?.withResidency ? boost : undefined;
  const residencyPrice = residencyBoost || residency;
  const price = (option: PaymentOption | undefined) => {
    if (personalBase == null) return 'Цена уточняется';
    if (!option) return 'Нужен расчёт';
    if (option.mode === 'unavailable') return 'Не действует';
    if (option.mode === 'quote' || option.amount == null) return 'Нужен расчёт';
    return formatRubles(option.amount);
  };
  const subscriptionNote = subscription?.reason === 'training-only' ? 'Тариф даёт бесплатную тренировку; скидка на игру — после использования дневного лимита'
    : subscription?.mode === 'unavailable' ? 'Тариф не подходит к этому событию'
      : subscription?.benefit === 'partial-hour' ? `${subscription.freeMinutes} мин бесплатно · доплата за ${subscription.paidMinutes} мин${subscription.overtimeDiscount ? ' со скидкой 30%' : ''}`
        : subscription?.benefit === 'discount' ? `Скидка 30%${activeLimitExceeded ? ' · больше 8 активных записей' : ''}`
          : subscription?.mode !== "book" && recommendation?.option.amount != null && recommendation.price != null ? `Подписка «${recommendation.name}» ${formatRubles(recommendation.price)} за 30 дней · участие ${formatRubles(recommendation.option.amount)}` : subscription?.mode === 'book' ? 'С подходящей подпиской · дневной бесплатный лимит доступен' : 'Нужен расчёт';
  const discount = (option: PaymentOption | undefined) => personalBase != null && option?.amount != null
    && option.amount > 0 && option.amount < personalBase;
  const boostNote = boost?.benefit === 'partial-hour' ? `${boost.freeMinutes} мин бесплатно · доплата за ${boost.paidMinutes} мин со скидкой 30%` : boost?.benefit === 'discount' ? 'Бесплатный лимит недоступен · скидка 30%' : 'Дневной лимит Буста доступен';
  return <fieldset className="matrix-game-payers">
    <legend>Кто оплачивает игру?</legend>
    <label className={`matrix-payer matrix-payer--personal ${value === 'split' ? 'is-selected' : ''}`}>
      <input type="radio" name={name} checked={value === 'split'} onChange={() => onChange('split')} value="split" />
      <span className="matrix-payer-copy"><strong>Плачу за себя</strong><span>1 из 4 игроков · все варианты личной оплаты</span>
        <span className="matrix-quarter-prices" role="group" aria-label="Варианты стоимости личной доли">
          <span className="matrix-quarter-row matrix-quarter-row--base">
            <span><b>¼ стоимости корта</b><small>Без применения льгот</small></span>
            <span className="matrix-quarter-price"><strong>{personalBase != null ? formatRubles(personalBase) : 'Цена уточняется'}</strong></span>
          </span>
          <span className={`matrix-quarter-row matrix-quarter-row--subscription ${subscriptionPrice?.mode === 'unavailable' ? 'is-unavailable' : ''}`}>
            <span><b>{subscriptionBoost ? `С подпиской и РАбуста${subscriptionBoost.amount === 0 ? ' — бесплатно' : ''}` : 'По подписке'}</b><small>{personalBase == null ? 'Дождитесь расчёта стоимости корта' : subscriptionBoost?.kind === 'boost' ? boostNote : subscriptionNote}</small></span>
            <span className="matrix-quarter-price">{(discount(subscriptionPrice) || (personalBase != null && subscriptionBoost?.amount === 0)) && <del>{formatRubles(personalBase!)}</del>}<strong>{price(subscriptionPrice)}</strong></span>
          </span>
          {subscription?.mode !== "book" && <span className="matrix-quarter-row matrix-quarter-row--residency">
            <span><b>{residencyBoost ? `С Резидентством и РАбуста${residencyBoost.amount === 0 ? ' — бесплатно' : ''}` : 'С Резидентством'}</b><small>{residencyBoost ? boostNote : residency?.mode === "book" ? 'Ваша скидка 30%' : residencyProductPrice == null ? 'Стоимость Резидентства уточняется' : `Резидентство ${formatRubles(residencyProductPrice)} за 30 дней + участие ${price(residencyPrice)}`}</small></span>
            <span className="matrix-quarter-price">{(discount(residencyPrice) || (personalBase != null && residencyBoost?.amount === 0)) && <del>{formatRubles(personalBase!)}</del>}<strong>{price(residencyPrice)}</strong></span>
          </span>}
        </span>
      </span>
    </label>
    <label className={`matrix-payer ${value === 'self' ? 'is-selected' : ''}`}>
      <input type="radio" name={name} checked={value === 'self'} onChange={() => onChange('self')} value="self" />
      <span className="matrix-payer-copy"><strong>Плачу за всех</strong><span>Полная оплата за 4 игроков</span><em>Скидки, подписка и абонементы не применяются</em></span>
      <span className="matrix-payer-price"><strong>{courtAmount != null && Number.isFinite(courtAmount) && courtAmount > 0 ? formatRubles(courtAmount) : 'Цена уточняется'}</strong></span>
    </label>
  </fieldset>;
}
