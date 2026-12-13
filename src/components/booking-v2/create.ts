import { formatRubles } from "./money.ts";
import {
  normalizeLevelDecision,
  stableMethodKey,
  withLevel,
  type BookingLevelDecision,
  type BookingMethod,
} from "./types.ts";

export type CreateGameMethod =
  | { kind: "subscription"; subscriptionId: string }
  | { kind: "one_time"; scope: "share" | "court" };

export interface CreateGameSubscription {
  subscriptionId: string;
  name: string;
  balanceLabel: string;
  /** Existing quote state, when the preview loader has it. */
  priceState?: string | null;
}

export interface CreateGameInput {
  paymentMode: "self" | "split";
  /** Server share for one participant, in minor units. */
  shareAmountMinor: number | null;
  /** Server court price for the whole court, in minor units. */
  courtAmountMinor: number | null;
  subscriptions: CreateGameSubscription[];
  subscriptionsLoading: boolean;
  subscriptionsError: string | null;
  level?: Partial<BookingLevelDecision> | null;
}

export interface CreateGameMethods {
  methods: BookingMethod<CreateGameMethod>[];
  loading: boolean;
  error: string | null;
}

function subscriptionSelectable(option: CreateGameSubscription): boolean {
  return !option.priceState || option.priceState === "available";
}

function subscriptionReason(option: CreateGameSubscription): string | null {
  if (subscriptionSelectable(option)) return null;
  return "Стоимость по абонементу не подтверждена сервером.";
}

export function createGameMethods(input: CreateGameInput): CreateGameMethods {
  const level = normalizeLevelDecision(input.level);
  const methods: BookingMethod<CreateGameMethod>[] = [];

  if (input.paymentMode === "split") {
    for (const option of input.subscriptions) {
      const action: CreateGameMethod = { kind: "subscription", subscriptionId: option.subscriptionId };
      methods.push(withLevel({
        key: stableMethodKey(["create", "subscription", option.subscriptionId]),
        route: "create",
        kind: "subscription",
        title: option.name,
        description: option.balanceLabel,
        amountMinor: 0,
        amountLabel: "Включено в абонемент",
        selectable: subscriptionSelectable(option),
        unavailableReason: subscriptionReason(option),
        product: action,
        level,
      }, level));
    }
  }

  const oneTimeAmount = input.paymentMode === "split" ? input.shareAmountMinor : input.courtAmountMinor;
  const oneTimeScope: "share" | "court" = input.paymentMode === "split" ? "share" : "court";
  const oneTimeAction: CreateGameMethod = { kind: "one_time", scope: oneTimeScope };
  const oneTimeKnown = oneTimeAmount != null && Number.isSafeInteger(oneTimeAmount) && oneTimeAmount >= 0;
  methods.push(withLevel({
    key: stableMethodKey(["create", "one_time", oneTimeScope]),
    route: "create",
    kind: "one_time",
    title: oneTimeScope === "share" ? "Оплатить мою долю" : "Оплатить весь корт",
    description: oneTimeScope === "share" ? "Оплата на странице банка" : "Оплата за всех игроков",
    amountMinor: oneTimeKnown ? oneTimeAmount : null,
    amountLabel: oneTimeKnown ? formatRubles(oneTimeAmount) : null,
    selectable: oneTimeKnown,
    unavailableReason: oneTimeKnown ? null : "Стоимость не подтверждена сервером.",
    product: oneTimeAction,
    level,
  }, level));

  return {
    methods,
    loading: input.subscriptionsLoading && input.paymentMode === "split" && input.subscriptions.length === 0,
    error: input.subscriptionsError,
  };
}

export function createGameMethodCanSubmit(method: BookingMethod<CreateGameMethod> | null, canProceed: boolean): boolean {
  return Boolean(canProceed && method?.selectable && method.level.status !== "denied");
}