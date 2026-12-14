import { orderSummary } from './bookingCheckout.ts';
import type { PaymentOption } from './paymentMatrix.ts';
import type { SubscriptionOffer } from './subscriptionOffers.ts';

export type PurchaseChoice = {
  id: string; name: string; days: number; price: number | null;
  option: PaymentOption; subscription?: SubscriptionOffer;
};
export function purchaseChoiceOrder(choice: PurchaseChoice | undefined) {
  if (!choice) return null;
  return orderSummary(choice.option, null, choice.option.kind === 'subscription' ? choice.price : null, choice.option.kind === 'boost' ? choice.price : null);
}

export function recommendedPurchaseChoice(choices: PurchaseChoice[]) {
  return choices.filter(choice => purchaseChoiceOrder(choice)).sort((a, b) => a.option.amount! - b.option.amount! || a.price! - b.price!)[0];
}

export function purchasePickerOption(choices: PurchaseChoice[]): PaymentOption | undefined {
  const recommended = recommendedPurchaseChoice(choices) || choices[0];
  if (!recommended) return undefined;
  return { kind: 'subscription', mode: 'offer', amount: purchaseChoiceOrder(recommended)?.bookingAmount ?? null };
}

export function paymentOptionKey(option: PaymentOption) {
  if (option.kind === 'full' && option.mode === 'book' && option.promo) return 'promo:book';
  if (option.kind === 'subscription' && option.mode === 'book' && option.subscriptionIndex) {
    return `subscription:book:${option.subscriptionIndex}`;
  }
  return `${option.kind}:${option.mode === 'offer' ? 'offer' : 'book'}`;
}
