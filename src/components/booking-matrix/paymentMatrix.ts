export type ServiceKind = 'game' | 'training' | 'tournament';
import { type DailyUsage } from './privilegeRules.ts';
export type PaymentKind = 'full' | 'residency' | 'subscription' | 'pass' | 'boost';
export type Privileges = { residency: boolean; subscription: boolean; pass: boolean };
export type Applicability = { subscription: boolean; pass: boolean };
export type SubscriptionPlan = 'daily-training' | 'daily-hour' | 'friendship' | 'friendship-2' | 'ra';
export type DailyQuota = 'available' | 'used';
export type PaymentContext = { subscriptionPlan?: SubscriptionPlan; dailyQuota?: DailyQuota; excludedGroups: boolean; durationMinutes: number;
  raFits?: boolean; boost?: boolean; activeLimitExceeded?: boolean; proDirection?: boolean; friendsTournament?: boolean; dailyUsage?: DailyUsage; proQuotaUsed?: boolean };
export type SubscriptionBenefit = 'free-training' | 'free-hour' | 'partial-hour' | 'discount' | 'free-event' | 'visit';
export type PaymentOption = {
  kind: PaymentKind;
  mode: 'book' | 'offer' | 'unavailable' | 'reference' | 'quote';
  amount: number | null;
  benefit?: SubscriptionBenefit;
  subscriptionName?: string;
  subscriptionIndex?: number;
  discountPercent?: number;
  chargeableHours?: number;
  promo?: boolean;
  subscriptionPlan?: SubscriptionPlan;
  withResidency?: boolean;
  withSubscription?: boolean;
  reason?: 'excluded-group' | 'not-applicable' | 'training-only' | 'unknown-duration' | 'unknown-price' | 'pro-direction' | 'active-limit' | 'daily-limit';
  freeMinutes?: number;
  paidMinutes?: number;
  overtimeDiscount?: number;
};
export function formatRubles(amount: number) {
  return `${amount.toLocaleString('ru-RU')} ₽`;
}

export type GamePaymentScope = 'quarter' | 'court';
