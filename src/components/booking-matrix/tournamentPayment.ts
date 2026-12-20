import { isPartialSubscriptionEventDiscountQuote } from '../../utils/groupSubscriptionDiscount.ts';
import {
  buildTournamentSubscriptionDiscountProduct, isTournamentSubscriptionDiscountQuote,
  matchTournamentSubscriptionDiscount, type TournamentSubscriptionDiscountQuote,
} from '../../utils/tournamentSubscriptionDiscount.ts';
import type { TournamentVivaProduct } from '../../utils/tournamentSignupApi.ts';
import type { MatrixQuote } from './MatrixPaymentOptions';
import type { PaymentOption } from './paymentMatrix';
import { ordinaryQuote, ordinaryTariff, tournamentOffers } from './nativeQuote.ts';
import { paymentOptionKey } from './purchaseChoices.ts';

export function tournamentPayment(input: {
  products: TournamentVivaProduct[];
  owned: TournamentVivaProduct[];
  discounts: TournamentSubscriptionDiscountQuote[];
  ownerKey: string;
  eventKey: string;
  startsAt: string;
  durationMinutes: number;
  compare: boolean;
  register: (product: TournamentVivaProduct) => Promise<void>;
}) {
  const { products, owned, discounts, ownerKey, eventKey, durationMinutes, register } = input;
  if (!ownerKey || !eventKey || !Number.isFinite(durationMinutes) || durationMinutes <= 0) return null;
  const [tariff] = products;
  if (!tariff || new Set(discounts.map(row => row.subscriptionId)).size !== discounts.length
    || new Set(owned.map(product => product.id)).size !== owned.length) return null;
  // Validate every row before removing zero-discount placeholders. A zero
  // percentage can also represent a real partial-hour charge.
  for (const row of discounts) {
    if (!isTournamentSubscriptionDiscountQuote(row, eventKey, ownerKey, row.evaluatedAt)
      || row.durationMinutes !== durationMinutes || Date.parse(row.startsAt) !== Date.parse(input.startsAt)
      || !matchTournamentSubscriptionDiscount([row], tariff) || row.amountMinor === null
      || (row.amountMinor === 0 && row.discountPercent !== 100)) return null;
  }
  const ordered = discounts.filter(row => row.amountMinor! < row.basePriceMinor)
    .sort((a, b) => a.amountMinor! - b.amountMinor!
      || (a.subscriptionId === b.subscriptionId ? 0 : a.subscriptionId < b.subscriptionId ? -1 : 1));
  // A quoted subscription can also appear in Viva's exercise list. Never offer an
  // unpriced debit on that same instance alongside its confirmed quote.
  const ids = new Set(ordered.map(row => row.subscriptionId));
  const match = ordinaryTariff(products, owned.filter(item => !ids.has(item.id)));
  if (!match) return null;
  const { amountMinor, pass, remaining } = match;
  const quote: MatrixQuote = ordinaryQuote('tournament', amountMinor, durationMinutes, pass ? { remaining } : undefined);
  const actions: Record<string, () => Promise<void>> = {};
  if (pass && remaining) actions['pass:book'] = () => register(pass);
  for (const [index, row] of ordered.entries()) {
    // Preserve the original object, including FPR identity, for gateway revalidation.
    const partial = isPartialSubscriptionEventDiscountQuote(row);
    const option: PaymentOption = {
      kind: 'subscription', mode: 'book', subscriptionIndex: index, subscriptionName: row.subscriptionName,
      amount: row.amountMinor! / 100, discountPercent: row.discountPercent,
      benefit: row.amountMinor === 0 ? 'free-event' : partial ? 'partial-hour' : 'discount',
      ...(partial ? { freeMinutes: row.freeMinutes, paidMinutes: row.paidMinutes } : {}),
    };
    quote.profile.subscription = quote.applicability.subscription = true;
    quote.options.push(option);
    actions[paymentOptionKey(option)] = () => register(buildTournamentSubscriptionDiscountProduct(row));
  }
  if (ordered.length) {
    if (input.compare && ordered.some(row => row.discountPercent === 30 || row.discountPercent === 50)
      && !ordered.some(row => row.amountMinor === 0 || row.fprV5QuoteDigest)) {
      quote.options.push({ kind: 'subscription', mode: 'offer', amount: 0, subscriptionPlan: 'ra' });
    }
  } else {
    actions['full:book'] = () => register(tariff);
    if (!discounts.length && input.compare && !pass) quote.options.push(...tournamentOffers(amountMinor, durationMinutes));
  }
  const key = JSON.stringify([tariff.id, pass?.id, discounts.map(row => [row.subscriptionId, row.fprV5OperationId, row.fprV5QuoteDigest])]);
  return { key, quote, actions };
}
