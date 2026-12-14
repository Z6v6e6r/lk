import { buildGroupScheduleSubscriptionDiscountProduct, matchGroupScheduleSubscriptionDiscount,
  type GroupScheduleSubscriptionQuote } from '../../utils/groupScheduleSubscriptionDiscount.ts';
import { isGroupSubscriptionDiscountQuote, isPartialSubscriptionEventDiscountQuote } from '../../utils/groupSubscriptionDiscount.ts';
import { getAppliedGroupSchedulePromoPreview, isGroupSchedulePromoPreviewApplicable,
  type AppliedGroupSchedulePromo } from '../../utils/groupSchedulePromo.ts';
import type { TournamentVivaCheckout, TournamentVivaProduct } from '../../utils/tournamentSignupApi.ts';
import { eventTariffs, ordinaryQuote, ordinaryTariff } from './nativeQuote.ts';
import type { MatrixQuote } from './MatrixPaymentOptions';

export function groupPayment({ checkout, eventKey, startsAt, durationMinutes, directionId, products, owned, discounts, promo, register }: {
  checkout: TournamentVivaCheckout;
  eventKey: string;
  startsAt: string;
  durationMinutes: number;
  directionId: number | null;
  products: TournamentVivaProduct[];
  owned: TournamentVivaProduct[];
  discounts: GroupScheduleSubscriptionQuote[];
  promo: AppliedGroupSchedulePromo | null;
  register: (product: TournamentVivaProduct, code?: string) => Promise<void>;
}) {
  const actor = checkout.profile?.id;
  const match = ordinaryTariff(eventTariffs(checkout, eventKey, products), owned);
  if (!actor || !match || !Number.isFinite(durationMinutes) || durationMinutes <= 0 || directionId === 6538) return null;
  const { tariff, amountMinor, pass, remaining } = match;
  const quote: MatrixQuote = ordinaryQuote('training', amountMinor, durationMinutes, pass ? { remaining } : undefined);
  const actions: Record<string, () => Promise<void>> = { 'full:book': () => register(tariff) };
  if (pass && remaining) actions['pass:book'] = () => register(pass);

  // The host validates freshness on receipt. Preserve the same quote for gateway
  // revalidation and recovery, even when the customer takes time to confirm.
  const quoted = new Set(discounts.map(row => row.subscriptionId));
  if (quoted.size !== discounts.length || discounts.some(row =>
    row.kind !== 'GROUP_TRAINING_SUBSCRIPTION_DISCOUNT_V1' || row.discountPercent <= 0 || row.discountPercent >= 100
    || isPartialSubscriptionEventDiscountQuote(row) || row.durationMinutes !== durationMinutes
    || Date.parse(row.startsAt) !== Date.parse(startsAt)
    || Date.parse(row.startsAt) !== Date.parse(String(checkout.exercise.timeFrom || checkout.exercise.startsAt || ''))
    || row.productId !== tariff.id || row.basePriceMinor !== amountMinor
    || !isGroupSubscriptionDiscountQuote(row, eventKey, actor, row.evaluatedAt))) return null;

  // A quoted subscription need not be a visit in Viva's exercise catalogue.
  // Every listed right must still be accounted for, never as both methods.
  if (new Set(checkout.clientSubscriptions.map(item => item.id)).size !== checkout.clientSubscriptions.length
    || checkout.clientSubscriptions.some(item => item === pass ? quoted.has(item.id)
      : item.source !== 'client-subscription' || item.type !== 'SUBSCRIPTION' || !quoted.has(item.id))
    || (pass && !checkout.clientSubscriptions.includes(pass))) return null;

  // Match the native checkout's best eligible quote, including its tie-break.
  const discount = matchGroupScheduleSubscriptionDiscount(discounts, tariff, false, directionId);
  if (discounts.length && !discount) return null;
  if (discount && discount.amountMinor !== null) {
    quote.profile.subscription = quote.applicability.subscription = true;
    quote.discount = discount.discountPercent;
    quote.options.push({ kind: 'subscription', mode: 'book', benefit: 'discount',
      subscriptionName: discount.subscriptionName, amount: discount.amountMinor / 100 });
    actions['subscription:book'] = () => register(buildGroupScheduleSubscriptionDiscountProduct(discount));
  }

  if (promo) {
    const preview = getAppliedGroupSchedulePromoPreview(promo, tariff, { exerciseId: eventKey, clientId: actor });
    if (!promo.code.trim() || !preview || !isGroupSchedulePromoPreviewApplicable(preview, amountMinor)) return null;
    quote.options.push({ kind: 'full', mode: 'book', promo: true, amount: preview.toPayMinor / 100 });
    actions['promo:book'] = () => register(tariff, promo.code);
  }
  return { ownerKey: actor, quote, actions, key: JSON.stringify([tariff.id, pass?.id, discount?.subscriptionId, promo?.code]) };
}
