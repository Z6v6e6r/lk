import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const gamesSource = fs.readFileSync("src/components/games/GamesPage.tsx", "utf8");

test("visible game slots are filtered by the 30-minute lead-time guard", () => {
  const slotsStart = gamesSource.indexOf("const durationScopedSlots = useMemo");
  const slotsEnd = gamesSource.indexOf("const availableCourts = useMemo", slotsStart);
  const slotsSource = gamesSource.slice(slotsStart, slotsEnd);

  assert.ok(slotsStart >= 0 && slotsEnd > slotsStart, "duration-scoped slot selector must exist");
  assert.match(slotsSource, /checkGameBookingLeadTime\(/);
  assert.match(slotsSource, /bookingLeadTimeNowTs/);
});

test("payment rejection explains the 30-minute lead time", () => {
  assert.match(
    gamesSource,
    /Бронирование доступно минимум за \$\{GAME_BOOKING_MIN_LEAD_MINUTES\} минут до начала/,
  );
});

test("self payment revalidates the selected slot before calling Viva pay", () => {
  const handlerStart = gamesSource.indexOf("const handleMasterServicePay = useCallback");
  const handlerEnd = gamesSource.indexOf("const handleCreateSubmit = useCallback", handlerStart);
  const handlerSource = gamesSource.slice(handlerStart, handlerEnd);
  const revalidateIndex = handlerSource.indexOf('await prepareGamePayment(undefined, opening ? "zavidovo" : "schedule")');
  const payIndex = handlerSource.indexOf("await apiPayMasterService(");

  assert.ok(handlerStart >= 0 && handlerEnd > handlerStart, "self-payment handler must exist");
  assert.ok(revalidateIndex >= 0, "self-payment must revalidate the selected slot");
  assert.ok(payIndex > revalidateIndex, "ordinary self-payment must prepare before entering the payment API");
  assert.match(handlerSource, /openingSelection: selection [\s\S]*runWithAbortTimeout\(20_000, revalidateSelectedSlotForPayment, selection.signal\)/);
  const api = fs.readFileSync("src/utils/apiClient.ts", "utf8");
  const checkout = fs.readFileSync("src/utils/zavidovoCheckout.ts", "utf8");
  assert.match(api, /available: params.openingSelection\?\.available \?\? \(async \(\) => false\)/);
  const availability = checkout.indexOf("if (!await c.available() || !c.current()) return refused(");
  const dispatch = checkout.indexOf("await c.submit()");
  assert.ok(availability >= 0 && availability < dispatch, "a new opening reservation also requires a fresh slot check");
  assert.equal(checkout.match(/c\.submit\(\)/g)?.length, 1);
});

test("split payment prepares the slot before CREATE and permits only an existing-attempt recovery exception", () => {
  const handlerStart = gamesSource.indexOf("const handleSplitGamePay = useCallback");
  const handlerEnd = gamesSource.indexOf("const handleMasterServicePay = useCallback", handlerStart);
  const handlerSource = gamesSource.slice(handlerStart, handlerEnd);
  const revalidateIndex = handlerSource.indexOf("await prepareGamePayment(");
  const payIndex = handlerSource.indexOf("await apiCreatePadelSplitGamePayment(");

  assert.ok(handlerStart >= 0 && handlerEnd > handlerStart, "split-payment handler must exist");
  assert.ok(revalidateIndex >= 0, "split payment must revalidate the selected slot");
  assert.ok(payIndex > revalidateIndex, "split revalidation must run before payment creation");
  assert.match(handlerSource.slice(revalidateIndex, payIndex), /preferredPaymentMode === "subscription"\s*&& hasPendingPadelSplitCreate\(/);
});

test("slot revalidation fails closed when Viva cannot confirm availability", () => {
  const guardStart = gamesSource.indexOf("const revalidateSelectedSlotForPayment = useCallback");
  const guardEnd = gamesSource.indexOf("const promoSelectionKey", guardStart);
  const guardSource = gamesSource.slice(guardStart, guardEnd);

  assert.ok(guardStart >= 0 && guardEnd > guardStart, "payment slot revalidation guard must exist");
  assert.match(guardSource, /if \(result\.error\)/);
  assert.match(guardSource, /if \(!hasRevalidatedGameSlot\(/);
  assert.match(guardSource, /catch \{/);
  assert.match(guardSource, /return false;/);
});


test("bounded preparation verifies the slot after the profile and before returning", () => {
  const start = gamesSource.indexOf("const prepareGamePayment = useCallback");
  const end = gamesSource.indexOf("const fetchCommunityAutopublishTargets", start);
  const preparation = gamesSource.slice(start, end);
  assert.match(preparation, /runWithAbortTimeout\(20_000/);
  assert.ok(preparation.indexOf("await revalidateSelectedSlotForPayment(signal)")
    > preparation.indexOf("await resolveCurrentClientProfile(signal)"));
  assert.doesNotMatch(preparation, /apiCreatePadel|apiPayMasterService/);
});
