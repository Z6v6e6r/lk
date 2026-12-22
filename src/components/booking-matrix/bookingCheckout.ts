import { formatRubles, type ServiceKind, type PaymentKind, type PaymentOption } from './paymentMatrix.ts';
export type OrderSummary = { method: PaymentKind; bookingAmount: number; product: 'residency' | 'subscription' | 'boost' | null; productAmount: number; total: number };

export function offerNotice(service: ServiceKind, kind: PaymentKind) {
  const product = kind === 'residency' ? 'Резидентство' : 'Подписка';
  const next = service === 'tournament' ? 'После активации вернитесь к турниру и проверьте цену.'
    : service === 'training' ? 'После активации вернитесь к тренировке и проверьте цену.'
    : 'После активации вернитесь к игре и проверьте цену.';
  return `${product} оплачивается отдельно. Место не бронируется. ${next}`;
}

export function isSelectableMethod(option: PaymentOption) {
  if (option.kind === 'pass') return option.mode === 'book';
  return option.mode === 'book' || option.mode === 'offer';
}

export function defaultPaymentOption(options: PaymentOption[]): PaymentOption | undefined {
  const usable = options.filter(option => option.mode === 'book' && option.kind !== 'pass'
    && option.amount != null && Number.isFinite(option.amount) && option.amount >= 0);
  return usable.sort((a, b) => a.amount! - b.amount!)[0];
}
export function bookingButtonText(option: PaymentOption | undefined, productPrice?: number | null) {
  if (option?.kind === 'pass') return option.mode === 'book' ? 'Списать 1 тренировку и записаться' : 'Запись по абонементу недоступна';
  if (option?.mode === 'offer') {
    const order = orderSummary(option, option.kind === 'residency' ? productPrice : null,
      option.kind === 'subscription' ? productPrice : null, option.kind === 'boost' ? productPrice : null);
    return order ? `Записаться за ${formatRubles(order.bookingAmount)} при наличии ${option.kind === 'residency' ? 'Резидентства' : option.kind === 'boost' ? 'РАбуста' : 'подписки'}` : 'Уточнить стоимость продукта';
  }
  if (!option) return 'Стоимость уточняется';
  if (option.amount == null) return option.kind === 'subscription' ? 'Выбрать подписку для записи' : 'Стоимость уточняется';
  return option.amount === 0 ? 'Записаться бесплатно' : `Записаться за ${formatRubles(option.amount)}`;
}
export function orderSummary(option: PaymentOption, residencyPrice: number | null = null, subscriptionPrice: number | null = null, boostPrice: number | null = null): OrderSummary | null {
  if (!isSelectableMethod(option)) return null;
  if (option.kind === 'pass') return { method: 'pass', bookingAmount: 0, product: null, productAmount: 0, total: 0 };
  if (option.amount == null || !Number.isFinite(option.amount) || option.amount < 0) return null;
  const product = option.mode === 'offer' && (option.kind === 'residency' || option.kind === 'subscription' || option.kind === 'boost') ? option.kind : null;
  const productPrice = product === 'residency' ? residencyPrice : product === 'subscription' ? subscriptionPrice : product === 'boost' ? boostPrice : 0;
  if (product && (productPrice == null || !Number.isFinite(productPrice) || productPrice <= 0)) return null;
  const bookingAmount = Math.round(option.amount * 100) / 100;
  const productAmount = product ? Math.round(productPrice! * 100) / 100 : 0;
  const totalCents = Math.round(bookingAmount * 100) + Math.round(productAmount * 100);
  if (!Number.isSafeInteger(Math.round(bookingAmount * 100)) || !Number.isSafeInteger(Math.round(productAmount * 100)) || !Number.isSafeInteger(totalCents) || (product && productAmount <= 0)) return null;
  return { method: option.kind, bookingAmount, product, productAmount, total: totalCents / 100 };
}

export function trainingCount(count: number) {
  return `${count} ${count === 1 ? 'тренировка' : count >= 2 && count <= 4 ? 'тренировки' : 'тренировок'}`;
}

export function passBalanceText(count: number) { return `${count === 1 ? 'Осталась' : 'Осталось'} ${trainingCount(count)}`; }
