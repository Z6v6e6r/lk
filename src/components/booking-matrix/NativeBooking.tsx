import { MatrixPaymentOptions, type MatrixQuote } from './MatrixPaymentOptions';
import type { FriendsDirection } from './subscriptionOffers';
import type { BookingEventDetails } from './bookingEventDetails';
import type { GamePaymentScope, ServiceKind } from './paymentMatrix';
import type { TournamentVivaProduct } from '../../utils/tournamentSignupApi';
import { groupPayment } from './groupPayment';
import { ordinaryQuote, positiveMinor } from './nativeQuote';
import { tournamentPayment } from './tournamentPayment';
import type { TournamentSubscriptionDiscountQuote } from '../../utils/tournamentSubscriptionDiscount';
type BookingProps = {
  catalogue?: React.ReactNode;
  onTournamentOffer?: (kind: 'residency' | 'subscription') => void;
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

// Only the login dialog is reachable from this panel. There is deliberately
// no payment callback or deferred product to replay on authentication.
export function GuestBooking({ amountMinor, ...props }: Pick<BookingProps, 'friendsDirection' | 'eventKey' | 'eventName' | 'durationMinutes' | 'onSchedule'> & {
  service: 'training' | 'tournament';
  amountMinor: number;
}) {
  const quote = ordinaryQuote(props.service, amountMinor, props.durationMinutes);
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
  return <MatrixPaymentOptions {...props} full disabled actions={{}} ownerKey="full"
    gamePaymentScope={props.service === 'game' ? 'quarter' : undefined}
    eventName={props.service === 'game' ? 'Игра 2×2' : props.service === 'training' ? 'Тренировка' : 'Турнир'}
    quote={quote} />;
}

export function NativeBooking({ amountMinor, pass, onPay, gamePaymentScope, ...props }: BookingProps & {
  amountMinor: number;
  pass?: { remaining: number; onUse: () => Promise<void> };
  gamePaymentScope?: GamePaymentScope;
  onPay: () => Promise<void>;
}) {
  const quote = ordinaryQuote(props.service, amountMinor, props.durationMinutes, pass);
  return <MatrixPaymentOptions {...props} gamePaymentScope={gamePaymentScope} quote={quote}
    actions={{ 'full:book': onPay, 'pass:book': pass?.onUse }} />;
}

export function groupEventPanel({ payment, promoForm, ...props }: Omit<BookingProps, 'ownerKey' | 'service' | 'durationMinutes' | 'eventKey'> & {
  payment: Parameters<typeof groupPayment>[0];
  promoForm: React.ReactNode;
}) {
  const panel = groupPayment(payment);
  if (!panel) return null;
  return <MatrixPaymentOptions key={panel.key} {...props} service="training" onGroupOffer={payment.openOffer} eventKey={payment.eventKey}
    ownerKey={panel.ownerKey} quote={panel.quote} actions={panel.actions} promoForm={promoForm} />;
}

export function nativeEventPanel({ products, owned, discounts, startsAt, register, ...props }: BookingProps & {
  products: TournamentVivaProduct[];
  owned: TournamentVivaProduct[];
  discounts: TournamentSubscriptionDiscountQuote[];
  startsAt: string;
  register: (product: TournamentVivaProduct) => Promise<void>;
}) {
  const panel = tournamentPayment({
    products, owned, discounts, startsAt, register, compare: Boolean(props.onTournamentOffer),
    ownerKey: props.ownerKey, eventKey: props.eventKey, durationMinutes: props.durationMinutes,
  });
  if (!panel) return null;
  return <MatrixPaymentOptions key={panel.key} {...props} quote={panel.quote} actions={panel.actions} />;
}
