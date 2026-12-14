import { buildGroupScheduleSubscriptionDiscountProduct,
  type GroupScheduleSubscriptionQuote } from '../../utils/groupScheduleSubscriptionDiscount.ts';
import { isGroupSubscriptionDiscountQuote, isPartialSubscriptionEventDiscountQuote } from '../../utils/groupSubscriptionDiscount.ts';
import { getAppliedGroupSchedulePromoPreview, isGroupSchedulePromoPreviewApplicable,
  type AppliedGroupSchedulePromo } from '../../utils/groupSchedulePromo.ts';
import type { TournamentVivaCheckout, TournamentVivaProduct } from '../../utils/tournamentSignupApi.ts';
import { getProEnergyPackName } from '../../utils/groupScheduleOwnedPacks.ts';
import { paymentOptionKey } from './purchaseChoices.ts';
import type { PaymentOption } from './paymentMatrix';
import { eventTariffs, ordinaryQuote, ordinaryTariff } from './nativeQuote.ts';
import type { MatrixQuote } from './MatrixPaymentOptions';

export function groupPayment({ checkout, eventKey, startsAt, durationMinutes, directionId, products, owned, discounts, unavailableIds = new Set(), promo, register, openOffer, compareRa }: {
  checkout: TournamentVivaCheckout;
  eventKey: string;
  startsAt: string;
  durationMinutes: number;
  directionId: number | null;
  products: TournamentVivaProduct[];
  owned: TournamentVivaProduct[];
  discounts: GroupScheduleSubscriptionQuote[];
  unavailableIds?: ReadonlySet<string>;
  promo: AppliedGroupSchedulePromo | null;
  compareRa?: boolean;
  openOffer?: (kind: 'residency' | 'subscription') => void;
  register: (product: TournamentVivaProduct, code?: string) => Promise<void>;
}) {
  const actor = checkout.profile?.id;
  const packs = owned.filter(item => getProEnergyPackName(item));
  const match = ordinaryTariff(eventTariffs(checkout, eventKey, products), packs);
  if (!actor || !match || !Number.isFinite(durationMinutes) || durationMinutes <= 0 || directionId === 6538) return null;
  const { tariff, amountMinor, pass, remaining } = match;
  const quote: MatrixQuote = ordinaryQuote('training', amountMinor, durationMinutes, pass ? { remaining } : undefined);
  const actions: Record<string, () => Promise<void>> = { 'full:book': () => register(tariff) };
  if (pass && remaining) actions['pass:book'] = () => register(pass);

  // The host validates freshness on receipt. Preserve the same quote for gateway
  // revalidation and recovery, even when the customer takes time to confirm.
  const quoted = new Set(discounts.map(row => row.subscriptionId));
  if (quoted.size !== discounts.length || discounts.some(row =>
    unavailableIds.has(row.subscriptionId) || row.durationMinutes !== durationMinutes
    || Date.parse(row.startsAt) !== Date.parse(startsAt)
    || Date.parse(row.startsAt) !== Date.parse(String(checkout.exercise.timeFrom || checkout.exercise.startsAt || ''))
    || row.productId !== tariff.id || row.basePriceMinor !== amountMinor
    || !isGroupSubscriptionDiscountQuote(row, eventKey, actor, row.evaluatedAt))) return null;

  // A zero-percent row is not a free quote. Only an independently eligible
  // owned visit may use the native (unpriced) visit path for that instance.
  const priced = discounts.filter(row => row.discountPercent > 0
    || row.kind === 'GROUP_TRAINING_COURT_COPAY_V1' || isPartialSubscriptionEventDiscountQuote(row));
  const managed = new Set(priced.map(row => row.subscriptionId));
  const listed = checkout.clientSubscriptions;
  if (new Set(listed.map(item => item.id)).size !== listed.length
    || new Set(owned).size !== owned.length
    || owned.some(item => !listed.includes(item) || unavailableIds.has(item.id) || managed.has(item.id))
    || listed.some(item => item.source !== 'client-subscription' || item.type !== 'SUBSCRIPTION'
      || (!quoted.has(item.id) && !unavailableIds.has(item.id) && item !== pass))) return null;

  // Keep the native tie-break without discarding other eligible instances.
  priced.sort((a, b) => a.amountMinor! - b.amountMinor!
    || (a.subscriptionId === b.subscriptionId ? 0 : a.subscriptionId < b.subscriptionId ? -1 : 1));
  const instances: string[] = [];
  const addSubscription = (product: TournamentVivaProduct, details: Pick<PaymentOption,
    'amount' | 'benefit' | 'discountPercent' | 'freeMinutes' | 'paidMinutes' | 'chargeableHours'>) => {
    const option: PaymentOption = { kind: 'subscription', mode: 'book', subscriptionIndex: instances.length,
      subscriptionName: product.name, ...details };
    instances.push(product.id);
    quote.profile.subscription = quote.applicability.subscription = true;
    quote.options.push(option);
    actions[paymentOptionKey(option)] = () => register(product);
  };
  for (const row of priced) {
    const partial = isPartialSubscriptionEventDiscountQuote(row);
    const court = row.kind === 'GROUP_TRAINING_COURT_COPAY_V1';
    if (row.amountMinor === null || (row.amountMinor === 0 && row.discountPercent !== 100)) return null;
    addSubscription(buildGroupScheduleSubscriptionDiscountProduct(row), {
      amount: row.amountMinor / 100, discountPercent: row.discountPercent,
      benefit: row.amountMinor === 0 ? 'free-event' : partial || court ? 'partial-hour' : 'discount',
      ...(partial || court ? { freeMinutes: row.freeMinutes, paidMinutes: row.paidMinutes } : {}),
      ...(court ? { chargeableHours: row.chargeableHours } : {}),
    });
  }
  for (const item of owned) {
    if (item === pass) continue;
    const raw = item.raw as { clientSubscriptionId?: string; subscriptionId?: string; id?: string } | null;
    if ((raw?.clientSubscriptionId || raw?.subscriptionId || raw?.id) !== item.id
      || item.lk1MoneyDiscountCandidate || item.groupDiscountQuote || item.tournamentDiscountQuote
      || !item.name.trim() || !item.id.trim()) return null;
    addSubscription(item, { benefit: 'visit', amount: null });
  }

  // Compare the price of one class only. These links never create a booking
  // action or a synthetic subscription quote, even for the zero-price example.
  if (openOffer && !listed.length && !discounts.length && !unavailableIds.size) {
    if ([60, 90, 120].includes(durationMinutes)) {
      quote.options.push({ kind: 'residency', mode: 'offer', amount: Math.round(amountMinor / 2) / 100 });
    }
    quote.options.push({ kind: 'subscription', mode: 'offer', amount: 0 });
  }

  if (openOffer && compareRa && !unavailableIds.size && priced.some(row => row.discountPercent === 30 || row.discountPercent === 50)
    && !priced.some(row => row.amountMinor === 0)) {
    quote.options.push({ kind: 'subscription', mode: 'offer', amount: 0, subscriptionPlan: 'ra' });
  }

  if (promo) {
    const preview = getAppliedGroupSchedulePromoPreview(promo, tariff, { exerciseId: eventKey, clientId: actor });
    if (!promo.code.trim() || !preview || !isGroupSchedulePromoPreviewApplicable(preview, amountMinor)) return null;
    quote.options.push({ kind: 'full', mode: 'book', promo: true, amount: preview.toPayMinor / 100 });
    actions['promo:book'] = () => register(tariff, promo.code);
  }
  return { ownerKey: actor, quote, actions, key: JSON.stringify([tariff.id, pass?.id, instances, promo?.code]) };
}
