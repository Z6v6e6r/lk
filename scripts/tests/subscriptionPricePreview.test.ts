import test from "node:test";
import assert from "node:assert/strict";
import { createSubscriptionPriceTarget, subscriptionPricePreview, subscriptionPricePreviewsById, subscriptionPriceSelectionKey, subscriptionSurchargeMinor, type SubscriptionPriceQuote } from "../../src/components/games/subscriptionPricePreview.ts";

const now = Date.parse("2026-09-08T12:00:00Z");
const target = { targetKind: "NEW_GAME" as const, shareCount: 4 as const, slotId: "slot-a", stationId: "station-a", roomId: "room-a",
  masterServiceId: "service-a", subServiceIds: ["b", "a"], startsAt: "2026-09-21T07:00:00+03:00", durationMinutes: 90 as const };
const key = subscriptionPriceSelectionKey(target);
const quote = (subscriptionId = "subscription-a", overrides: Partial<SubscriptionPriceQuote> = {}): SubscriptionPriceQuote => ({
  subscriptionId, selectionKey: key, status: "AVAILABLE", basePriceMinor: 300000, amountMinor: 75000,
  freeMinutes: 60, paidMinutes: 30, reasonCode: "ALLOWED", evaluatedAt: now, expiresAt: now + 30000, ...overrides,
});
const preview = (quotes: SubscriptionPriceQuote[] | null, overrides = {}) => subscriptionPricePreview({
  quotes, subscriptionIds: ["subscription-a"], selectionKey: key, durationMinutes: 90, loading: false, now, ...overrides,
});

test("90 minute game displays the server amount and paid 30 minutes", () => {
  assert.deepEqual(preview([quote()]), {state: "available", label: "По подписке от 750 ₽", detail: "Доплата за 30 мин",
    basePriceMinor: 300000, amountMinor: 75000, paidMinutes: 30, discounted: true, confirmedSubscriptionId: "subscription-a"});
});
test("minimum includes the legacy free subscription without choosing it for checkout", () => {
  const result = preview([quote(), quote("subscription-b", {amountMinor: 0, freeMinutes: 90, paidMinutes: 0})],
    {subscriptionIds: ["subscription-a", "subscription-b"]});
  assert.equal(result.label, "По подписке от 0 ₽"); assert.equal(result.detail, null);
  assert.equal("selectedSubscriptionId" in result, false);
});
test("product identity follows only the winner of a complete and valid quote batch", () => {
  const a = quote("subscription-a", { appliedSubscriptionProductId: "product-a" });
  const b = quote("subscription-b", { amountMinor: 50000, appliedSubscriptionProductId: "product-b" });
  const options = { subscriptionIds: ["subscription-a", "subscription-b"] };
  const best = preview([a, b], options);
  assert.equal(best.confirmedSubscriptionId, "subscription-b");
  assert.equal(best.appliedSubscriptionProductId, "product-b");
  assert.equal(preview([a], options).appliedSubscriptionProductId, undefined);
  assert.equal(preview([a, {...b, expiresAt: now}], options).confirmedSubscriptionId, undefined);
});

test("120 minute overage and fractional rubles remain the server values", () => {
  assert.equal(preview([quote("subscription-a", {paidMinutes: 60, amountMinor: 150050})],
    {durationMinutes: 120}).label, "По подписке от 1 500,5 ₽");
});
test("confirmed overage is exposed as the surcharge owed on top of the subscription", () => {
  assert.equal(subscriptionSurchargeMinor(preview([quote()])), 75000);
  assert.equal(subscriptionSurchargeMinor(preview([quote("subscription-a", {paidMinutes: 60, amountMinor: 150050})],
    {durationMinutes: 120})), 150050);
});
test("a covered, free-of-charge, unconfirmed or foreign subscription never advertises a surcharge", () => {
  assert.equal(subscriptionSurchargeMinor(preview([quote("subscription-a", {amountMinor: 0, freeMinutes: 90, paidMinutes: 0})])), null);
  assert.equal(subscriptionSurchargeMinor(preview([quote("subscription-a", {amountMinor: 0})])), null);
  assert.equal(subscriptionSurchargeMinor(preview([quote("subscription-a", {status: "LIMIT_USED", amountMinor: null})])), null);
  assert.equal(subscriptionSurchargeMinor(preview([quote()], {loading: true})), null);
  assert.equal(subscriptionSurchargeMinor(preview([quote("other")])), null);
  assert.equal(subscriptionSurchargeMinor(preview([quote("subscription-a", {expiresAt: now})])), null);
  assert.equal(subscriptionSurchargeMinor(undefined), null);
});
test("partial, duplicate, foreign, expired and prior-slot quotes never advertise a discount", () => {
  for (const rows of [null, [], [quote(), quote()], [quote("other")], [quote("subscription-a", {expiresAt: now})],
    [quote("subscription-a", {selectionKey: "old-slot"})], [quote("subscription-a", {amountMinor: -1})],
    [quote("subscription-a", {freeMinutes: 90})]]) {
    assert.equal(preview(rows).state, "unavailable"); assert.equal(preview(rows).discounted, false);
  }
  assert.equal(preview([quote()], {subscriptionIds: ["subscription-a", "subscription-b"]}).state, "unavailable");
});
test("spent limit and pending verification keep ordinary payment visible", () => {
  assert.equal(preview([quote("subscription-a", {status: "LIMIT_USED", amountMinor: null})]).label,
    "Лимит по подписке исчерпан");
  assert.equal(preview([quote()], {loading: true}).label, "Проверяем подписки…");
});
test("price is not crossed out when confirmed subscription amount equals ordinary price", () => {
  assert.equal(preview([quote("subscription-a", {amountMinor: 300000})]).discounted, false);
});
test("every materially selected field invalidates old quotes; subservice order does not", () => {
  for (const changed of [{slotId:"other"},{stationId:"other"},{roomId:"other"},{masterServiceId:"other"},
    {subServiceIds:["other"]},{startsAt:"2026-09-22T07:00:00+03:00"},{durationMinutes:120 as const},{shareCount:2 as const}]) {
    assert.notEqual(subscriptionPriceSelectionKey({...target,...changed}), key);
  }
  assert.equal(subscriptionPriceSelectionKey({...target, subServiceIds:["a","b"]}), key);
});

test("malformed server rows fail closed without throwing", () => {
  for (const row of [null, undefined, 1, "text", {}, { subscriptionId: "subscription-a" }]) {
    assert.equal(preview([row] as SubscriptionPriceQuote[]).state, "unavailable");
  }
});

test("complete production selection builds preview independently of DEV demo mode", () => {
  const input = {slotId: "slot-a", stationId: "station-a", roomId: "room-a", masterServiceId: "service-a",
    subServiceIds: ["b", "a"], date: "2026-09-21", fromTime: "07:00", durationMinutes: 90, shareCount: 4};
  assert.deepEqual(createSubscriptionPriceTarget(input), target);
  for (const change of [{slotId:null},{roomId:null},{masterServiceId:null},{subServiceIds:[]},{date:null},{fromTime:null}]) {
    assert.equal(createSubscriptionPriceTarget({...input,...change}), null);
  }
});

test("positive-balance candidate filter keeps NEW and ACTIVE one-visit subscriptions for server evaluation", async () => {
  const { filterSplitEligibleSubscriptions } = await import("../../src/components/games/splitSubscriptionAvailability.ts");
  for (const duration of [90, 120]) for (const status of ["ACTIVE", "NEW"]) {
    const candidate = {subscriptionId:"one-visit", name:null, status, visitsLeft:1, availableMinutes:0,
      activationDate: status === "NEW" ? null : "2026-09-07", expirationDate: status === "NEW" ? null : "2027-09-07",
      purchaseDate:"2026-09-05", hasStudioLimitation:false,availableStudios:[],hasTypeLimitation:true,
      availableTypes:[{id:1613,name:"Открытая игра"}],hasDirectionLimitation:false,availableDirections:[]};
    const filter = (items: typeof candidate[], visits: number) => filterSplitEligibleSubscriptions(items,
      new Set(["1613"]),new Set(["4588"]),"studio",visits,duration,"2026-09-21");
    assert.deepEqual(filter([candidate],1).map(row=>row.subscriptionId),["one-visit"]);
    assert.deepEqual(filter([candidate],2),[]);
    assert.deepEqual(filter([{...candidate,visitsLeft:0}],1),[]);
  }
});


test("each subscription keeps its own price even when the overall minimum is free", () => {
  const input = {quotes: [quote("legacy", {amountMinor: 0, freeMinutes: 90, paidMinutes: 0}),
    quote("annual", {amountMinor: 70000}), quote("used", {status: "LIMIT_USED", amountMinor: null})],
    subscriptionIds: ["annual", "used", "legacy"], selectionKey: key, durationMinutes: 90, loading: false, now};
  const rows = subscriptionPricePreviewsById(input);
  assert.equal(rows.annual.amountMinor, 70000);
  assert.equal(rows.annual.detail, "Доплата за 30 мин");
  assert.equal(rows.legacy.amountMinor, 0);
  assert.equal(rows.legacy.detail, null);
  assert.equal(rows.used.state, "limit-used");
  assert.equal(rows.used.amountMinor, null);
});
test("individual prices reject the whole incomplete, inconsistent or expired batch", () => {
  const input = {quotes: [quote("a"), quote("b")], subscriptionIds: ["a", "b"],
    selectionKey: key, durationMinutes: 90, loading: false, now};
  for (const quotes of [[quote("a")], [quote("a"), quote("b", {basePriceMinor: 200000})],
    [quote("a"), quote("b", {expiresAt: now})], [quote("a"), quote("b", {selectionKey: "old"})]]) {
    const rows = subscriptionPricePreviewsById({...input, quotes});
    assert.equal(rows.a.amountMinor, null); assert.equal(rows.b.amountMinor, null);
  }
  assert.equal(subscriptionPricePreviewsById({...input, loading: true}).a.state, "checking");
});


test("existing game quote identity excludes client prices and invalidates on target changes", async () => {
  const {createJoinSubscriptionPriceTarget} = await import("../../src/components/games/subscriptionPricePreview.ts");
  const input={gameId:"pay_game-a",date:"2099-09-23",fromTime:"07:00",durationMinutes:90};
  const selected=createJoinSubscriptionPriceTarget(input)!;
  assert.deepEqual(selected,{targetKind:"EXISTING_GAME",gameId:"pay_game-a",startsAt:"2099-09-23T07:00:00+03:00",durationMinutes:90});
  for (const change of [{gameId:"pay_game-b"},{date:"2099-09-24"},{fromTime:"08:00"},{durationMinutes:120}]) {
    assert.notEqual(subscriptionPriceSelectionKey(createJoinSubscriptionPriceTarget({...input,...change})!),subscriptionPriceSelectionKey(selected));
  }
  assert.equal(createJoinSubscriptionPriceTarget({...input,gameId:null}),null);
});

test("server-proven date mismatch is explicit, while technical errors stay unconfirmed", () => {
  const expired = quote("subscription-a", {status: "UNAVAILABLE", amountMinor: null, reasonCode: "SUBSCRIPTION_DATE_NOT_COVERED"});
  assert.equal(preview([expired]).label, "Срок абонемента не покрывает время игры");
  assert.equal(preview([expired]).state, "unavailable");
  assert.equal(preview([expired], {loading: true}).label, "Проверяем подписки…");
  assert.equal(preview([expired], {now: now + 30001}).label, "Условия подписки не подтверждены");
  assert.equal(preview(null).label, "Условия подписки не подтверждены");
  const temporary = quote("subscription-a", {
    status: "UNAVAILABLE", amountMinor: null, reasonCode: "RESIDENCY_BOOKING_CONTEXT_TEMPORARY",
  });
  assert.equal(preview([temporary]).label, "Не удалось проверить скидку. Обновите стоимость.");
  const input = {selectionKey: key, durationMinutes: 90, subscriptionIds: ["subscription-a", "subscription-b"],
    loading: false, now, quotes: [expired, quote("subscription-b", {status: "UNAVAILABLE", amountMinor: null, reasonCode: "OTHER"})]};
  const byId = subscriptionPricePreviewsById(input);
  assert.equal(byId["subscription-a"].label, "Срок абонемента не покрывает время игры");
  assert.equal(byId["subscription-b"].label, "Подписка недоступна для этого времени");
  input.quotes[1].selectionKey = "stale";
  assert.equal(subscriptionPricePreviewsById(input)["subscription-a"].label, "Условия подписки не подтверждены");
});

import { soleResidencyForGame } from "../../src/components/games/residencyGameDiscovery.ts";

test("ACTIVE + NEW selects only the dated server discount, never an ambiguous or incomplete batch", () => {
  const ids = ["old", "new"];
  const options = ids.map(subscriptionId => ({ subscriptionId, residencyGameCandidate: true }));
  const old = quote("old", { status: "UNAVAILABLE", reasonCode: "SUBSCRIPTION_DATE_NOT_COVERED", amountMinor: null });
  const next = quote("new", { paidMinutes: 90, freeMinutes: 0, amountMinor: 210000 });
  const check = (quotes: SubscriptionPriceQuote[], rows = options, share = 3000) =>
    soleResidencyForGame(rows, subscriptionPricePreviewsById({
      selectionKey: key, subscriptionIds: ids, quotes, now, durationMinutes: 90, loading: false,
    }), share);
  assert.equal(check([old, next]), "new");
  assert.equal(check([next, old], [...options].reverse()), "new");
  assert.equal(check([quote("old"), next]), null);
  assert.equal(check([old, next], options, 2000), null);
  assert.equal(check([old, next], [{ ...options[0], residencyGameCandidate: false }, options[1]]), null);
  assert.equal(check([next]), null);
  assert.equal(check([{ ...old, reasonCode: "RESIDENCY_BOOKING_CONTEXT_TEMPORARY" }, next]), null);
  assert.equal(check([old, { ...next, expiresAt: now }]), null);
  assert.equal(check([old, { ...next, selectionKey: "another-slot" }]), null);
  assert.equal(check([old, { ...next, appliedSubscriptionProductId: "other" }]), null);
});

test("one Residency is automatic only with the confirmed product and matching price basis", () => {
  const exact = quote("only", { amountMinor: 210000, freeMinutes: 0, paidMinutes: 90,
    appliedSubscriptionProductId: "4037a3a3-e551-4f9a-a9db-1410e46b8635" });
  const choose = (row: SubscriptionPriceQuote, share = 3000) =>
    soleResidencyForGame([{ subscriptionId: "only", residencyGameCandidate: true }],
      subscriptionPricePreviewsById({ selectionKey: key, subscriptionIds: ["only"],
        quotes: [row], now, durationMinutes: 90, loading: false }), share);
  assert.equal(choose(exact), "only");
  assert.equal(choose(exact, 1375), null);
  assert.equal(choose(exact, 3500), null);
  assert.equal(choose({ ...exact, appliedSubscriptionProductId: undefined }), null);
  assert.equal(choose({ ...exact, amountMinor: 300000 }), null);
  assert.equal(choose({ ...exact, expiresAt: now }), null);
});
