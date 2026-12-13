import type { ServiceKind, SubscriptionPlan } from './paymentMatrix';
export type SubscriptionOffer = { id: string; name: string; plan: SubscriptionPlan; price: number; services: readonly ServiceKind[]; available: boolean };
