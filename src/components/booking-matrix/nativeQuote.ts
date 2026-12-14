import { RESIDENCY_PRODUCT_ID } from '../../residency/residencyPurchase.ts';
import { SUBSCRIPTION_CATEGORY_LIMIT_PRODUCT_IDS as plans } from '../../utils/subscriptionCategoryDailyLimit.ts';
import type { SubscriptionPricePreview } from '../games/subscriptionPricePreview';
import type { PaymentOption, ServiceKind } from './paymentMatrix';
import { pickSubscriptionVisitsLeft } from '../../utils/subscriptionValidity.ts';
import type { TournamentRegistrationState, TournamentVivaCheckout, TournamentVivaProduct } from '../../utils/tournamentSignupApi.ts';
import type { MatrixQuote } from './MatrixPaymentOptions';

export function positiveMinor(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

const energyFive = 'dfa72adf-233b-4285-8d69-e5eab4234fbe';
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

function exactPass(pass: TournamentVivaProduct) {
  const raw = record(pass.raw);
  const catalog = record(raw.product);
  const subscription = record(raw.subscription);
  const ids = [raw.productId, raw.subscriptionProductId, raw.templateId, catalog.id, catalog.uuid,
    catalog.productId, subscription.productId, subscription.subscriptionProductId].filter(id => id != null);
  return pass.type === 'SUBSCRIPTION' && pass.source === 'client-subscription' && !!pass.id.trim()
    && raw.clientSubscriptionId === pass.id && pass.id !== energyFive && !pass.lk1MoneyDiscountCandidate
    && ids.length > 0 && ids.every(id => id === energyFive);
}

// Reject conflicting rights before either payment form can display them.
// Absence of optional owner fields does not prove a right to use the pass.
export function rejectEventCheckout(checkout: TournamentVivaCheckout) {
  if (checkout.privateCatalogVerified === false) return true;
  const actor = checkout.profile?.id;
  return checkout.clientSubscriptions.some(pass => {
    const raw = record(pass.raw);
    return !actor || [raw, record(raw.subscription), record(raw.clientSubscription)].some(row =>
      [row.clientId, record(row.client).id].some(id => id != null && id !== actor));
  });
}

// The event catalog lists products for sale, not visits the player owns.
// Keep the original SERVICE object for registration. Never turn a listing,
// a partial response or a filtered promo tariff into a selectable service.
export function eventTariffs(checkout: TournamentVivaCheckout, eventKey: string, visible: TournamentVivaProduct[]) {
  const { subscriptions, oneTimes, purchasedProducts, clientSubscriptions } = checkout;
  if (rejectEventCheckout(checkout)) return [];
  if (!eventKey || checkout.exercise.id !== eventKey || checkout.verifiedExerciseId !== eventKey
    || !checkout.privateCatalogVerified || !checkout.profile?.id || checkout.customPricing || checkout.tariffErrors?.length
    || oneTimes.length !== 1 || !visible.includes(oneTimes[0])
    || purchasedProducts.length !== clientSubscriptions.length
    || !purchasedProducts.every(product => clientSubscriptions.includes(product))) return [];

  const ids = new Set(clientSubscriptions.map(product => product.id));
  for (const product of [...oneTimes, ...subscriptions]) {
    const raw = record(product.raw);
    if (!product.id.trim() || ids.has(product.id) || raw.id !== product.id
      || (raw.productId != null && raw.productId !== product.id)
      || (raw.exerciseId != null && raw.exerciseId !== eventKey)
      || [raw.currency, raw.currencyCode].some(value => value != null && value !== 'RUB')
      || raw.clientSubscriptionId != null || raw.clientOneTimeId != null || raw.clientId != null
      || product.lk1MoneyDiscountCandidate || product.isCustomTournamentEnergy || product.tournamentDiscountQuote || product.groupDiscountQuote
      || !positiveMinor(product.cost) || raw.cost !== product.cost || raw.discountPrice != null
      || (raw.discountPercent != null && raw.discountPercent !== 0)) return [];
    ids.add(product.id);
    if (product === oneTimes[0]) {
      if (product.source !== 'one-time' || product.type !== 'SERVICE' || raw.productType !== 'SERVICE') return [];
    } else if (product.source !== 'subscription' || product.type !== 'SUBSCRIPTION'
      || raw.type !== 'GROUP' || (raw.productType != null && raw.productType !== 'SUBSCRIPTION')) return [];
  }
  return oneTimes;
}

// Only adapt unambiguous ordinary tariffs and a single eligible Energy 5.
// Unknown, custom and conflicting products stay with the native checkout.
export function ordinaryTariff(products: TournamentVivaProduct[], owned: TournamentVivaProduct[]) {
  const [tariff] = products;
  if (products.length !== 1 || tariff.source !== 'one-time' || tariff.type !== 'SERVICE' || !tariff.id.trim()
    || tariff.isCustomTournamentEnergy || !positiveMinor(tariff.cost) || owned.length > 1) return null;
  const [pass] = owned;
  if (pass && !exactPass(pass)) return null;
  const remaining = pass ? pickSubscriptionVisitsLeft(pass.raw) : 0;
  if (remaining === null || !Number.isSafeInteger(remaining) || remaining < 0 || remaining > 5) return null;
  return { tariff, amountMinor: tariff.cost, pass, remaining };
}

export function ordinaryQuote(service: ServiceKind, amountMinor: number, durationMinutes: number,
  pass?: { remaining: number }): MatrixQuote {
  if (!positiveMinor(amountMinor) || !Number.isFinite(durationMinutes) || durationMinutes <= 0
    || (pass && (service === 'game' || !Number.isInteger(pass.remaining) || pass.remaining < 0 || pass.remaining > 5))) {
    throw new Error('Invalid booking quote');
  }
  return {
    profile: { subscription: false, residency: false, pass: !!pass },
    applicability: { subscription: false, pass: !!pass },
    context: { durationMinutes, excludedGroups: false },
    discount: service === 'game' ? 30 : 50,
    residencyPrice: null, boostPrice: null, passRemaining: pass?.remaining ?? 0,
    options: [
      { kind: 'full', mode: 'book', amount: amountMinor / 100 },
      ...(pass?.remaining ? [{ kind: 'pass', mode: 'book', amount: 0 } as const] : []),
    ],
    purchaseChoices: [],
  };
}

// A public listing cannot establish that the current player has no booking.
export function registrationReadFailed(result: {
  status: number | null; error: unknown; data: TournamentRegistrationState | null;
} | null | undefined) {
  if (!result || result.status !== 200 || result.error || !result.data) return true;
  const row = result.data;
  if (row.status !== 'NONE') return !['REGISTERED', 'WAITLIST', 'PAYMENT_PENDING'].includes(row.status);
  return row.canCancel !== false || !!row.bookingId || !!row.paymentUrl || !!row.paymentExpiresAt
    || row.placeNumber != null || row.waitlistNumber != null;
}

// Only a private booking result can drive the confirmation panel. Any
// replacement by a listing, pending payment or optimistic update invalidates it.
export function registeredEvent(registration: TournamentRegistrationState | null,
  confirmed: TournamentRegistrationState | null) {
  return registration !== null && registration === confirmed && registration.status === 'REGISTERED'
    && typeof registration.bookingId === 'string' && !!registration.bookingId.trim() && registration.canCancel === true
    && registration.waitlistNumber == null && !registration.paymentUrl && !registration.paymentExpiresAt;
}

// Only a confirmed capacity limit can replace the booking actions. A failed
// registration lookup, existing place or payment takes precedence.
export function fullEvent(status: string | undefined, occupied: number, capacity: number | null,
  registration: TournamentRegistrationState | null | undefined) {
  return status === 'FULL' && positiveMinor(capacity) && Number.isSafeInteger(occupied) && occupied >= capacity
    && registration?.status === 'NONE' && registration.canCancel === false && !registration.bookingId
    && !registration.paymentUrl && !registration.paymentExpiresAt && registration.placeNumber == null
    && registration.waitlistNumber == null;
}

export function fullEventPrice(checkout: TournamentVivaCheckout | null | undefined, eventKey: string) {
  if (!eventKey || !checkout || checkout.exercise.id !== eventKey || checkout.customPricing || checkout.tariffErrors?.length) return null;
  const match = ordinaryTariff(checkout.oneTimes, []);
  if (!match) return null;
  const raw = record(match.tariff.raw);
  if ((raw.exerciseId != null && raw.exerciseId !== eventKey)
    || [raw.currency, raw.currencyCode].some(value => value != null && value !== 'RUB')) return null;
  return match.amountMinor;
}

// A public event may also list subscription products for sale. These are
// neither owned passes nor inputs to the one-time tariff or sign-in action.
export function guestEventPrice(checkout: TournamentVivaCheckout | null, eventKey: string) {
  if (!checkout || checkout.profile || checkout.purchasedProducts.length || checkout.clientSubscriptions.length
    || checkout.subscriptions.some(product => product.source !== 'subscription'
      || product.lk1MoneyDiscountCandidate || record(product.raw).clientSubscriptionId != null)) return null;
  return fullEventPrice(checkout, eventKey);
}

export function isMatrixGamePlan(sku?: string) {
  return sku === plans.friendship || sku === plans.friendship_two_hours || sku === plans.ra;
}

// Game quotes already contain the participant amount. Never divide it by four
// again, guess a discount from a title, or turn a missing quote into zero.
export function gameBenefit(options: { subscriptionId: string; verifiedProductId?: string }[], prices: Record<string, SubscriptionPricePreview>,
  baseMinor: number, duration: number): { id: string; option: PaymentOption } | null {
  if (options.length !== 1 || !positiveMinor(baseMinor) || ![60, 90, 120].includes(duration)) return null;
  const id = options[0].subscriptionId;
  const price = prices[id];
  if (!id || !price || price.state !== 'available' || price.confirmedSubscriptionId !== id
    || price.basePriceMinor !== baseMinor || price.amountMinor === null
    || !Number.isSafeInteger(price.amountMinor) || price.amountMinor < 0 || price.amountMinor >= baseMinor
    || !Number.isSafeInteger(price.paidMinutes) || price.paidMinutes < 0 || price.paidMinutes > duration) return null;
  const amount = price.amountMinor / 100;
  const verified = options[0].verifiedProductId;
  if (verified && price.appliedSubscriptionProductId && verified !== price.appliedSubscriptionProductId) return null;
  const sku = price.appliedSubscriptionProductId || verified;
  if (sku === RESIDENCY_PRODUCT_ID) {
    if (price.appliedSubscriptionProductId !== RESIDENCY_PRODUCT_ID || price.paidMinutes !== duration || price.amountMinor !== Math.round(baseMinor * 0.7)) return null;
    return { id, option: { kind: 'residency', mode: 'book', amount, benefit: 'discount' } };
  }
  const plan = sku === plans.friendship ? 'friendship' : sku === plans.friendship_two_hours ? 'friendship-2'
    : sku === plans.ra ? 'ra' : null;
  if (!plan || (price.paidMinutes === 0) !== (amount === 0)) return null;
  const free = duration - price.paidMinutes;
  if (free > (plan === 'friendship-2' ? 120 : 60)) return null;
  // Match the evaluator's two integer floors before using the preview's
  // discount copy. The amount displayed still comes only from the quote.
  const weighted = baseMinor * price.paidMinutes;
  const overage = Math.floor(weighted / duration);
  if (!Number.isSafeInteger(weighted) || !Number.isSafeInteger(overage * 30)
    || price.amountMinor !== overage - Math.floor(overage * 30 / 100)) return null;
  return { id, option: { kind: 'subscription', mode: 'book', subscriptionPlan: plan, amount,
    benefit: free === 0 ? 'discount' : price.paidMinutes ? 'partial-hour' : 'free-hour',
    ...(free && price.paidMinutes ? { overtimeDiscount: 30 } : {}),
    freeMinutes: free, paidMinutes: price.paidMinutes } };
}
