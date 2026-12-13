import { strict as assert } from "node:assert";
import { test } from "node:test";
import { bookingScreens, bookingStorefrontPath, readBookingStorefrontRoute } from "../../src/components/booking-storefront/bookingStorefrontRoute.ts";

const origin = "https://padlhub.ru";
const read = (path: string) => readBookingStorefrontRoute(new URL(path, origin), "phPaymentRef");

test("eight main LK screens and exact event selection round-trip", () => {
  assert.equal(Object.keys(bookingScreens).length, 8);
  for (const screen of Object.keys(bookingScreens) as (keyof typeof bookingScreens)[]) {
    assert.deepEqual(read(bookingStorefrontPath(screen, "original_event", "2026-12-03")), {
      screen, eventId: "original_event", date: "2026-12-03",
    });
  }
  assert.equal(read("/lk_new?bookingScreen=game-join&eventId=demo-one")?.eventId, null);
  assert.equal(read("/lk_new?bookingScreen=training-join&eventId=one&eventId=two")?.eventId, null);
});

test("ordinary callbacks and shared event links take precedence over the storefront", () => {
  for (const suffix of ["&phPaymentRef=old-pending", "&phPaymentRef=", "&joinGame=old-game", "&openChat=1", "&openGameId=ongoing", "&buyResidency=lifecycle",
    "&phResidencyLifecycleReturn=1", "&phResidencyReturn=1", "&returnUrl=%2Fgroup", "#joinGame=old-game"]) {
    assert.equal(read(`/lk_new?bookingScreen=game-list${suffix}`), null);
  }
  assert.equal(read("/game_create?bookingScreen=game-list"), null);
  assert.equal(read("/lk_new?bookingScreen=game-list&bookingScreen=matrix"), null);
});
