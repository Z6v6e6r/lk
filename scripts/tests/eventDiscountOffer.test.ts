import assert from "node:assert/strict";
import test from "node:test";
import { canCompareRa, missingRa } from "../../src/utils/eventDiscountOffer.ts";
import type { SubscriptionResponse } from "../../src/utils/apiClient.ts";
import type { TournamentVivaCheckout } from "../../src/utils/tournamentSignupApi.ts";
import type { SubscriptionEventDiscountQuote } from "../../src/utils/groupSubscriptionDiscount.ts";

test("a complete profile with another discount can compare RA, an owned or uncertain plan cannot", () => {
  const page = { last: true, content: [{ subscriptionId: "plan", status: "ACTIVE", name: "Резидентство ПадлХАБ" }] } as SubscriptionResponse;
  assert.ok(missingRa(page));
  for (const change of [{ last: false }, { number: 1 }, { totalElements: 2 }]) {
    assert.equal(missingRa({ ...page, ...change }), false);
  }
  for (const name of ["РА", "RA", "РА пробная неделя", "РА Акция", "РА Буст", null]) {
    for (const status of ["ACTIVE", "NEW", "UNKNOWN"]) {
      assert.equal(missingRa({ ...page, content: [{ ...page.content[0], status, name }] }), false);
    }
    assert.ok(missingRa({ ...page, content: [{ ...page.content[0], status: "EXPIRED", name }] }));
  }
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
    assert.equal(canCompareRa(checkout, [quote, { ...quote, status: "LIMIT_USED" }]), false);
    assert.equal(canCompareRa({ ...checkout, privateCatalogVerified: false }, [quote]), false);
    for (const directionId of [5502, 6233]) {
      assert.equal(canCompareRa({ ...checkout, exercise: { ...exercise, directionId } }, [quote]), false);
    }
  }
});
