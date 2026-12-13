import { MatrixPaymentOptions } from './MatrixPaymentOptions';
import type { BookingEventDetails } from './bookingEventDetails';
import type { GamePaymentScope, ServiceKind } from './paymentMatrix';
import type { TournamentVivaProduct } from '../../utils/tournamentSignupApi';
import { ordinaryQuote, ordinaryTariff, type gameBenefit } from './nativeQuote';
import { useOfferPrices } from './useOfferPrices';
import { purchasePickerOption } from './purchaseChoices';

type BookingProps = {
  ownerKey: string;
  eventKey: string;
  eventName: string;
  eventDetails: BookingEventDetails;
  service: ServiceKind;
  durationMinutes: number;
  disabled: boolean;
  onSchedule: () => void;
};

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
      quote.options.unshift(active.option);
    }
  }
  const prices = useOfferPrices(gamePaymentScope === 'court' || quote.profile.subscription ? null :
    JSON.stringify([props.ownerKey, props.eventKey, props.service, props.durationMinutes, amountMinor]), props.service);
  const picker = purchasePickerOption(prices.purchaseChoices);
  if (!active && prices.residencyPrice !== null) {
    quote.residencyPrice = prices.residencyPrice;
    quote.options.push({ kind: 'residency', mode: 'offer', amount: null });
  }
  if (picker) {
    quote.purchaseChoices = prices.purchaseChoices;
    quote.options.push(picker);
  }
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
  return <NativeBooking key={JSON.stringify([tariff.id, pass?.id])} {...props} amountMinor={amountMinor}
    onPay={() => register(tariff)} pass={pass ? { remaining, onUse: () => register(pass) } : undefined} />;
}
