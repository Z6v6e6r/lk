import { MatrixPaymentOptions, type MatrixQuote } from './MatrixPaymentOptions';
import type { FriendsDirection } from './subscriptionOffers';
import type { BookingEventDetails } from './bookingEventDetails';
import type { GamePaymentScope, ServiceKind } from './paymentMatrix';
import type { TournamentVivaProduct } from '../../utils/tournamentSignupApi';
import { ordinaryQuote, ordinaryTariff, positiveMinor, type gameBenefit } from './nativeQuote';
import { useOfferPrices } from './useOfferPrices';
import { purchasePickerOption } from './purchaseChoices';

type BookingProps = {
  ownerKey: string;
  eventKey: string;
  eventName: string;
  friendsDirection?: FriendsDirection;
  eventDetails: BookingEventDetails;
  service: ServiceKind;
  durationMinutes: number;
  disabled: boolean;
  onSchedule: () => void;
};

function addOfferPrices(quote: MatrixQuote, prices: ReturnType<typeof useOfferPrices>, active: boolean) {
  const picker = purchasePickerOption(prices.purchaseChoices);
  if (!active && prices.residencyPrice !== null) {
    quote.residencyPrice = prices.residencyPrice;
    quote.options.push({ kind: 'residency', mode: 'offer', amount: null });
  }
  if (picker) {
    quote.purchaseChoices = prices.purchaseChoices;
    quote.options.push(picker);
  }
}

// Only the login dialog is reachable from this panel. There is deliberately
// no payment callback or deferred product to replay on authentication.
export function GuestBooking({ amountMinor, ...props }: Pick<BookingProps, 'friendsDirection' | 'eventKey' | 'eventName' | 'durationMinutes' | 'onSchedule'> & {
  service: 'training' | 'tournament';
  amountMinor: number;
}) {
  const quote = ordinaryQuote(props.service, amountMinor, props.durationMinutes);
  const prices = useOfferPrices(JSON.stringify(['guest', props.eventKey, props.service, amountMinor]), props.service, props.friendsDirection);
  addOfferPrices(quote, prices, false);
  return <MatrixPaymentOptions {...props} actions={{}} ownerKey="guest" quote={quote} />;
}

// Only the existing cancellation dialog can be opened from this state.
// A booking alone does not establish a payment amount or a pass debit.
export function RegisteredBooking({ onCancel, ...props }: Pick<BookingProps,
  'eventKey' | 'eventName' | 'durationMinutes' | 'disabled' | 'onSchedule'> & {
  service: 'training' | 'tournament';
  onCancel: () => void;
}) {
  const quote: MatrixQuote = {
    profile: { subscription: false, residency: false, pass: false },
    applicability: { subscription: false, pass: false },
    context: { durationMinutes: props.durationMinutes, excludedGroups: false },
    discount: 0, passRemaining: 0, residencyPrice: null, boostPrice: null, options: [], purchaseChoices: [],
  };
  return <MatrixPaymentOptions {...props} registered actions={{}} onCancel={onCancel} ownerKey="registered" quote={quote} />;
}

// A full event shares the preview panel but cannot receive a registration,
// payment, cancellation or pass handler. A missing tariff never becomes zero.
export function FullBooking({ amountMinor, ...props }: Pick<BookingProps, 'friendsDirection' | 'eventKey' | 'service' | 'durationMinutes' | 'onSchedule'> & {
  amountMinor: number | null;
}) {
  const quote: MatrixQuote = {
    profile: { subscription: false, residency: false, pass: false },
    applicability: { subscription: false, pass: false },
    context: { durationMinutes: props.durationMinutes, excludedGroups: false },
    discount: props.service === 'game' ? 30 : 50, passRemaining: 0, residencyPrice: null, boostPrice: null,
    options: !positiveMinor(amountMinor) ? [] : [{ kind: 'full', mode: 'book', amount: amountMinor / 100 }],
    purchaseChoices: [],
  };
  const prices = useOfferPrices(JSON.stringify(['full', props.eventKey, props.service]), props.service, props.friendsDirection);
  addOfferPrices(quote, prices, false);
  return <MatrixPaymentOptions {...props} full disabled actions={{}} ownerKey="full"
    gamePaymentScope={props.service === 'game' ? 'quarter' : undefined}
    eventName={props.service === 'game' ? 'Игра 2×2' : props.service === 'training' ? 'Тренировка' : 'Турнир'}
    quote={quote} />;
}

export function NativeBooking({ amountMinor, pass, onPay, gamePaymentScope, benefit, onBenefit, ...props }: BookingProps & {
  amountMinor: number;
  pass?: { remaining: number; onUse: () => Promise<void> };
  gamePaymentScope?: GamePaymentScope;
  onPay: () => Promise<void>;
  benefit?: ReturnType<typeof gameBenefit>;
  onBenefit?: (id: string) => Promise<void>;
}) {
  const quote = ordinaryQuote(props.service, amountMinor, props.durationMinutes, pass);
  const active = gamePaymentScope === 'quarter' && benefit && onBenefit ? benefit : null;
  if (active) {
    if (active.option.kind === 'residency') {
      quote.profile.residency = true;
      quote.options.push(active.option);
    } else {
      quote.profile.subscription = true;
      quote.context.subscriptionPlan = active.option.subscriptionPlan;
      quote.applicability.subscription = true;
      if (active.option.subscriptionPlan === 'ra') quote.context.raFits = true;
      quote.options.unshift(active.option);
    }
  }
  const prices = useOfferPrices(gamePaymentScope === 'court' || quote.profile.subscription ? null :
    JSON.stringify([props.ownerKey, props.eventKey, props.service, props.durationMinutes, amountMinor]), props.service, props.friendsDirection);
  addOfferPrices(quote, prices, !!active);
  return <MatrixPaymentOptions key={active?.id} {...props} gamePaymentScope={gamePaymentScope} quote={quote}
    actions={{ 'full:book': onPay, 'pass:book': pass?.onUse,
      ...(active && onBenefit ? { [active.option.kind + ':book']: () => onBenefit(active.id) } : {}) }} />;
}

export function nativeEventPanel({ products, owned, register, ...props }: BookingProps & {
  products: TournamentVivaProduct[];
  owned: TournamentVivaProduct[];
  register: (product: TournamentVivaProduct) => Promise<void>;
}) {
  const match = ordinaryTariff(products, owned);
  if (!match || !props.ownerKey || !props.eventKey || !Number.isFinite(props.durationMinutes) || props.durationMinutes <= 0) return null;
  const { tariff, amountMinor, pass, remaining } = match;
  return <NativeBooking key={JSON.stringify([tariff.id, pass?.id, props.friendsDirection])} {...props} amountMinor={amountMinor}
    onPay={() => register(tariff)} pass={pass ? { remaining, onUse: () => register(pass) } : undefined} />;
}
