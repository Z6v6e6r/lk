import test from "node:test";
import assert from "node:assert/strict";
import { groupBookingMethods } from "../../src/components/booking-v2/group.ts";
import { tournamentBookingMethods } from "../../src/components/booking-v2/tournament.ts";
import { createGameMethods, createGameMethodCanSubmit } from "../../src/components/booking-v2/create.ts";
import { joinBookingMethods, resolveJoinGameView, joinConfirmLabel } from "../../src/components/booking-v2/join.ts";
import { formatRubles, selectedBookingMethod } from "../../src/components/booking-v2/money.ts";
import type { TournamentVivaProduct } from "../../src/utils/tournamentSignupApi.ts";

function product(overrides: Partial<TournamentVivaProduct> & Pick<TournamentVivaProduct, "id" | "name" | "source">): TournamentVivaProduct {
  return {
    type: "SUBSCRIPTION",
    cost: null,
    visitsTotal: null,
    raw: {},
    ...overrides,
  };
}

const subscription = product({
  id: "sub-1",
  name: "Дружба",
  source: "client-subscription",
  cost: 0,
  visitsTotal: 30,
});

const oneTime = product({
  id: "one-1",
  name: "Разовое участие",
  source: "one-time",
  type: "SERVICE",
  cost: 550000,
});

test("GROUP maps owned subscriptions before paid products without repricing", () => {
  const methods = groupBookingMethods({
    checkout: { clientSubscriptions: [subscription], oneTimes: [oneTime], subscriptions: [] },
  });
  assert.equal(methods.length, 2);
  assert.equal(methods[0].kind, "subscription");
  assert.equal(methods[0].title, "Дружба");
  assert.equal(methods[0].amountMinor, 0);
  assert.equal(methods[0].selectable, true);
  assert.equal(methods[1].kind, "one_time");
  assert.equal(methods[1].amountMinor, 550000);
  assert.equal(methods[1].amountLabel, formatRubles(550000));
  assert.equal(methods[1].route, "group");
});

test("GROUP keeps an unknown server price unselectable", () => {
  const unknown = product({ id: "one-2", name: "Без цены", source: "one-time", type: "SERVICE", cost: null });
  const methods = groupBookingMethods({
    checkout: { clientSubscriptions: [], oneTimes: [unknown], subscriptions: [] },
  });
  assert.equal(methods[0].selectable, false);
  assert.match(methods[0].unavailableReason || "", /Стоимость не подтверждена/);
  assert.equal(methods[0].amountMinor, null);
});

test("denied LEVEL blocks every method and preserves the server reason", () => {
  const methods = tournamentBookingMethods({
    checkout: { clientSubscriptions: [subscription], oneTimes: [oneTime], subscriptions: [] },
    level: { status: "denied", reason: "Нужен уровень C+" },
  });
  assert.equal(methods.length, 2);
  assert.ok(methods.every(method => !method.selectable));
  assert.ok(methods.every(method => method.unavailableReason === "Нужен уровень C+"));
  assert.equal(methods[0].route, "tournament");
});

test("unknown LEVEL does not invent a refusal", () => {
  const methods = tournamentBookingMethods({
    checkout: { clientSubscriptions: [], oneTimes: [oneTime], subscriptions: [] },
    level: { status: "unknown", reason: null },
  });
  assert.equal(methods[0].selectable, true);
  assert.equal(methods[0].level.status, "unknown");
});

test("duplicate product rows keep a single adapter key", () => {
  const methods = groupBookingMethods({
    checkout: { clientSubscriptions: [], oneTimes: [oneTime, oneTime], subscriptions: [oneTime] },
  });
  assert.equal(methods.length, 1);
});

test("GROUP accepts host-filtered products and keeps a discount price label", () => {
  const discounted = product({
    id: "discount-1",
    name: "Турнир по подписке",
    source: "subscription",
    type: "SERVICE",
    cost: 400000,
    priceLabel: "4 000 ₽ · скидка 50%",
  });
  const methods = groupBookingMethods({
    ownedSubscriptions: [subscription],
    ownedOneTimes: [],
    purchasableProducts: [discounted],
  });
  assert.equal(methods.length, 2);
  assert.equal(methods[0].kind, "subscription");
  assert.equal(methods[1].amountLabel, "4 000 ₽ · скидка 50%");
  assert.equal(methods[1].amountMinor, 400000);
});

test("TOURNAMENT accepts the host promo-filtered list as-is", () => {
  const promo = product({
    id: "promo-1",
    name: "Специальное предложение",
    source: "subscription",
    type: "SERVICE",
    cost: 300000,
    priceLabel: "3 000 ₽",
  });
  const methods = tournamentBookingMethods({
    ownedSubscriptions: [],
    purchasableProducts: [promo],
  });
  assert.equal(methods.length, 1);
  assert.equal(methods[0].title, "Специальное предложение");
  assert.equal(methods[0].amountMinor, 300000);
});

test("CREATE split exposes subscription and exact participant share", () => {
  const result = createGameMethods({
    paymentMode: "split",
    shareAmountMinor: 122500,
    courtAmountMinor: 400000,
    subscriptions: [{ subscriptionId: "sub-1", name: "Дружба", balanceLabel: "Осталось 4" }],
    subscriptionsLoading: false,
    subscriptionsError: null,
  });
  assert.equal(result.loading, false);
  assert.equal(result.error, null);
  assert.equal(result.methods.length, 2);
  const share = selectedBookingMethod(result.methods, "create:one_time:share");
  assert.ok(share);
  assert.equal(share.amountMinor, 122500);
  assert.equal(createGameMethodCanSubmit(share, true), true);
  assert.equal(createGameMethodCanSubmit(share, false), false);
});

test("CREATE self mode uses the whole-court server price", () => {
  const result = createGameMethods({
    paymentMode: "self",
    shareAmountMinor: 122500,
    courtAmountMinor: 400000,
    subscriptions: [],
    subscriptionsLoading: false,
    subscriptionsError: null,
  });
  assert.equal(result.methods.length, 1);
  assert.equal(result.methods[0].product?.kind, "one_time");
  assert.equal(result.methods[0].amountMinor, 400000);
});

test("CREATE unconfirmed subscription quote is not selected", () => {
  const result = createGameMethods({
    paymentMode: "split",
    shareAmountMinor: 122500,
    courtAmountMinor: null,
    subscriptions: [{ subscriptionId: "sub-1", name: "Дружба", balanceLabel: "Осталось 4", priceState: "loading" }],
    subscriptionsLoading: false,
    subscriptionsError: null,
  });
  const subscriptionMethod = result.methods[0];
  assert.equal(subscriptionMethod.selectable, false);
  assert.match(subscriptionMethod.unavailableReason || "", /не подтверждена/);
});

test("JOIN keeps unknown one-time price unselectable and only available subscriptions", () => {
  const base = {
    oneTimeAmountMinor: null,
    subscriptionsLoading: false,
    subscriptionsError: null,
    subscriptions: [
      { subscriptionId: "sub-1", name: "Дружба", balanceLabel: "Осталось 4", priceState: "available" },
      { subscriptionId: "sub-2", name: "РА", balanceLabel: "Осталось 2", priceState: "loading" },
    ],
    pending: null,
    hasLeaveOnlyPayment: false,
    canJoin: true,
    canLeave: true,
    busy: false,
    leaving: false,
    error: null,
    outcomeUnknown: false,
  };
  const methods = joinBookingMethods(base);
  assert.equal(methods.length, 3);
  assert.equal(methods[0].selectable, true);
  assert.equal(methods[1].selectable, false);
  assert.equal(methods[2].kind, "one_time");
  assert.equal(methods[2].selectable, false);
  assert.equal(joinConfirmLabel(methods[2], false), "Стоимость уточняется");
});

test("JOIN pending payment wins over choosing a method", () => {
  const view = resolveJoinGameView({
    oneTimeAmountMinor: 122500,
    subscriptionsLoading: false,
    subscriptionsError: null,
    subscriptions: [],
    pending: { paymentUrl: "https://bank.example/pay", countdownLabel: "09:12", expired: false },
    hasLeaveOnlyPayment: false,
    canJoin: true,
    canLeave: true,
    busy: false,
    leaving: false,
    error: null,
    outcomeUnknown: false,
  });
  assert.equal(view.kind, "awaiting-payment");
  if (view.kind === "awaiting-payment") assert.equal(view.paymentUrl, "https://bank.example/pay");
});

test("JOIN unreadable outcome blocks a new join but keeps the view selectable", () => {
  const view = resolveJoinGameView({
    oneTimeAmountMinor: 122500,
    subscriptionsLoading: false,
    subscriptionsError: null,
    subscriptions: [],
    pending: null,
    hasLeaveOnlyPayment: false,
    canJoin: true,
    canLeave: true,
    busy: false,
    leaving: false,
    error: "Проверьте статус",
    outcomeUnknown: true,
  });
  assert.equal(view.kind, "choose");
  if (view.kind === "choose") {
    assert.equal(view.canJoin, false);
    assert.equal(view.methods.length, 1);
    assert.equal(view.methods[0].selectable, true);
  }
});