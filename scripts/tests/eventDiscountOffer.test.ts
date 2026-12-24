import assert from "node:assert/strict";
import test from "node:test";
import { canCompareRa, remainingPlanIds, unresolvedPlanIds } from "../../src/utils/eventDiscountOffer.ts";
import type { SubscriptionResponse } from "../../src/utils/apiClient.ts";
import type { TournamentVivaCheckout } from "../../src/utils/tournamentSignupApi.ts";
import type { SubscriptionEventDiscountQuote } from "../../src/utils/groupSubscriptionDiscount.ts";

const missingRa = (ids: string[] | null, quotes: SubscriptionEventDiscountQuote[]) =>
  remainingPlanIds(ids, quotes)?.length === 0;

test("a complete profile with another discount can compare RA, an owned or uncertain plan cannot", () => {
  const page = { last: true, content: [{ subscriptionId: "plan", status: "ACTIVE", name: "Резидентство ПадлХАБ" }] } as SubscriptionResponse;
  const absent = (value: SubscriptionResponse) => missingRa(unresolvedPlanIds(value), []);
  assert.ok(absent(page));
  for (const change of [{ last: false }, { number: 1 }, { totalElements: 2 }]) {
    assert.equal(absent({ ...page, ...change }), false);
  }
  for (const name of ["РА", "RA", "РА пробная неделя", "РА Акция", "РА Буст", null]) {
    for (const status of ["ACTIVE", "NEW", "UNKNOWN"]) {
      assert.equal(absent({ ...page, content: [{ ...page.content[0], status, name }] }), false);
    }
    assert.ok(absent({ ...page, content: [{ ...page.content[0], status: "EXPIRED", name }] }));
  }
});

test("identify unnamed Friendship by product or exact verified quote, ignoring a separate NEW pack", () => {
  const page = { last: true, content: [
    { subscriptionId: "friend", status: "ACTIVE", name: null },
    { subscriptionId: "other", status: "NEW", name: "Энергия 5" },
  ] } as SubscriptionResponse;
  const quote = { subscriptionId: "friend", status: "AVAILABLE", subscriptionName: "Падел.Дружба 2.0" } as SubscriptionEventDiscountQuote;
  const ids = unresolvedPlanIds(page);
  assert.deepEqual(ids, ["friend"]);
  assert.ok(missingRa(ids, [quote]));
  assert.deepEqual(remainingPlanIds(["friend", "other"], [quote]), ["other"]);
  const boost = "aa5f492e-17d1-4f02-be28-16dad1660f84";
  for (const alias of [{ templateId: boost }, { subscriptionProductId: boost }, { product: { id: boost } },
    { product: { uuid: boost } }, { raw: { product: { productId: boost } } }]) {
    const item = Object.assign({}, page.content[1], alias);
    assert.equal(unresolvedPlanIds({ ...page, content: [item] }), null);
  }
  assert.equal(missingRa(ids, [{ ...quote, subscriptionId: "other" }]), false);
  assert.equal(missingRa(ids, [{ ...quote, subscriptionName: "РА" }]), false);
  const known = (productId: string) => unresolvedPlanIds({ ...page, content: [Object.assign({}, page.content[0], { productId })] });
  assert.ok(missingRa(known("6b98e7e3-5bd3-4e94-9dc3-7723ea52513e"), []));
  assert.equal(missingRa(known("b91e14d1-fe6e-4d0b-be39-3e45ad86b759"), [quote]), false);
});

test("compare only applicable 30% or 50% event quotes, never a free visit, partial hour or excluded exercise", () => {
  for (const typeId of [605, 839]) {
    const exercise = { id: "event", typeId };
    const checkout = { exercise, verifiedExerciseId: "event", privateCatalogVerified: true, profile: { id: "client" },
      clientSubscriptions: [], oneTimes: [{ id: "tariff", cost: 650000 }] } as unknown as TournamentVivaCheckout;
    const quote = { kind: typeId === 605 ? "GROUP_TRAINING_SUBSCRIPTION_DISCOUNT_V1" : "TOURNAMENT_SUBSCRIPTION_DISCOUNT_V1",
      status: "AVAILABLE", exerciseId: "event", actorClientId: "client", productId: "tariff", subscriptionName: "Резидентство",
      discountPercent: 50, basePriceMinor: 650000, amountMinor: 325000 } as SubscriptionEventDiscountQuote;
    assert.ok(canCompareRa(checkout, [quote]));
    assert.ok(canCompareRa(checkout, [{ ...quote, discountPercent: 30, amountMinor: 455000 }]));
    for (const change of [{ discountPercent: 20 }, { amountMinor: 0 }, { subscriptionName: "РА" },
      { actorClientId: "other" }, { exerciseId: "other" }, { productId: "other" },
      { durationMinutes: 90, freeMinutes: 60, paidMinutes: 30 }]) {
      assert.equal(canCompareRa(checkout, [{ ...quote, ...change }]), false);
    }
    for (const status of ["LIMIT_USED", "UNAVAILABLE"] as const) {
      const other = { ...quote, subscriptionId: "other", status, amountMinor: null, subscriptionName: "Энергия 5" };
      assert.ok(canCompareRa(checkout, [quote, other]));
      assert.equal(canCompareRa(checkout, [other]), false);
      assert.equal(canCompareRa(checkout, [quote, { ...other, subscriptionName: "РА" }]), false);
    }
    assert.equal(canCompareRa({ ...checkout, privateCatalogVerified: false }, [quote]), false);
    for (const directionId of [7759, 7760, 6233]) {
      assert.equal(canCompareRa({ ...checkout, exercise: { ...exercise, directionId } }, [quote]), false);
    }
    assert.ok(canCompareRa({ ...checkout, exercise: { ...exercise, directionId: 5502 } }, [quote]),
      'an ordinary PRO subscription is compared like any managed group training');
  }
});
