import { formatRubles } from "./money.ts";
import {
  normalizeLevelDecision,
  stableMethodKey,
  type BookingLevelDecision,
  type BookingMethod,
} from "./types.ts";

export type JoinGameMethod =
  | { kind: "one_time" }
  | { kind: "subscription"; subscriptionId: string };

export interface JoinSubscription {
  subscriptionId: string;
  name: string;
  balanceLabel: string;
  /** Exact server quote state; only "available" can be confirmed. */
  priceState: string | null;
}

export interface JoinGameInput {
  oneTimeAmountMinor: number | null;
  subscriptionsLoading: boolean;
  subscriptionsError: string | null;
  subscriptions: JoinSubscription[];
  pending: { paymentUrl: string; countdownLabel: string | null; expired: boolean } | null;
  hasLeaveOnlyPayment: boolean;
  canJoin: boolean;
  canLeave: boolean;
  busy: boolean;
  leaving: boolean;
  error: string | null;
  outcomeUnknown: boolean;
  level?: Partial<BookingLevelDecision> | null;
}

export type JoinGameView =
  | { kind: "awaiting-payment"; paymentUrl: string | null; countdownLabel: string | null; canLeave: boolean; leaving: boolean; error: string | null }
  | { kind: "leave-only"; canLeave: boolean; leaving: boolean; error: string | null }
  | {
    kind: "choose";
    loading: boolean;
    loadError: string | null;
    methods: BookingMethod<JoinGameMethod>[];
    canJoin: boolean;
    busy: boolean;
    error: string | null;
    outcomeUnknown: boolean;
  };

export function joinBookingMethods(input: JoinGameInput): BookingMethod<JoinGameMethod>[] {
  const level = normalizeLevelDecision(input.level);
  const methods: BookingMethod<JoinGameMethod>[] = [];
  const levelReason = level.status === "denied" ? level.reason : null;

  if (!input.subscriptionsLoading && !input.subscriptionsError) {
    for (const subscription of input.subscriptions) {
      const action: JoinGameMethod = { kind: "subscription", subscriptionId: subscription.subscriptionId };
      const quoteAvailable = subscription.priceState === "available";
      methods.push({
        key: stableMethodKey(["join", "subscription", subscription.subscriptionId]),
        route: "join",
        kind: "subscription",
        title: subscription.name,
        description: subscription.balanceLabel,
        amountMinor: 0,
        amountLabel: "Включено в абонемент",
        selectable: quoteAvailable && level.status !== "denied",
        unavailableReason: levelReason || (quoteAvailable ? null : "Стоимость по абонементу не подтверждена сервером."),
        product: action,
        level,
      });
    }
  }

  const oneTime: JoinGameMethod = { kind: "one_time" };
  const oneTimeKnown = input.oneTimeAmountMinor != null
    && Number.isSafeInteger(input.oneTimeAmountMinor)
    && input.oneTimeAmountMinor > 0;
  methods.push({
    key: stableMethodKey(["join", "one_time"]),
    route: "join",
    kind: "one_time",
    title: "Разовое участие",
    description: "Оплата доли на странице банка",
    amountMinor: oneTimeKnown ? input.oneTimeAmountMinor : null,
    amountLabel: oneTimeKnown ? formatRubles(input.oneTimeAmountMinor) : null,
    selectable: oneTimeKnown && level.status !== "denied",
    unavailableReason: levelReason || (oneTimeKnown ? null : "Стоимость не подтверждена сервером."),
    product: oneTime,
    level,
  });

  return methods;
}

export function resolveJoinGameView(input: JoinGameInput): JoinGameView {
  if (input.pending && !input.pending.expired) {
    return {
      kind: "awaiting-payment",
      paymentUrl: input.pending.paymentUrl.trim() || null,
      countdownLabel: input.pending.countdownLabel,
      canLeave: input.canLeave,
      leaving: input.leaving,
      error: input.error,
    };
  }
  if (input.hasLeaveOnlyPayment) {
    return { kind: "leave-only", canLeave: input.canLeave, leaving: input.leaving, error: input.error };
  }
  return {
    kind: "choose",
    loading: input.subscriptionsLoading,
    loadError: input.subscriptionsError,
    methods: joinBookingMethods(input),
    canJoin: input.canJoin && !input.outcomeUnknown,
    busy: input.busy,
    error: input.error,
    outcomeUnknown: input.outcomeUnknown,
  };
}

export function joinConfirmLabel(method: BookingMethod<JoinGameMethod> | null, busy: boolean): string {
  if (busy) return "Готовим запись…";
  if (!method) return "Выберите способ записи";
  if (method.kind === "subscription") return `Записаться по «${method.title}»`;
  return method.amountMinor != null ? `Перейти к оплате · ${formatRubles(method.amountMinor)}` : "Стоимость уточняется";
}