import assert from "node:assert/strict";
import test from "node:test";
import {
  hasExactResidentDayProduct,
  isExactResidentDayTournament,
  isResidentDayQuoteChanged,
  matchesResidentDayConfirmation,
  normalizeResidentDayQuote,
} from "../../src/utils/tournamentResidentDay.ts";
import { RESIDENCY_PRODUCT_ID } from "../../src/residency/residencyPurchase.ts";

test("the Day Resident price only applies to the exact direction, type and identified product", () => {
  assert.equal(isExactResidentDayTournament({ direction: { id: 7291 }, type: { id: 839 } }), true);
  assert.equal(isExactResidentDayTournament({ directionId: "7291", typeId: "839" }), true);
  assert.equal(isExactResidentDayTournament({ direction: { id: 7291 }, type: { id: 2572 } }), false);
  assert.equal(isExactResidentDayTournament({ title: "День резидента", typeId: 839 }), false);
  assert.equal(isExactResidentDayTournament({ direction: { id: 7291 }, directionId: 5278, typeId: 839 }), false);
  assert.equal(hasExactResidentDayProduct({ product: { id: RESIDENCY_PRODUCT_ID } }), true);
  assert.equal(hasExactResidentDayProduct({ name: "Резидентство" }), false);
  assert.equal(hasExactResidentDayProduct({ productId: RESIDENCY_PRODUCT_ID, product: { id: "another" } }), false);
});

test("only a coherent server quote is ready to book, and both error envelope forms refresh the quote", () => {
  assert.deepEqual(normalizeResidentDayQuote({ state: "READY", amountMinor: 0, included: true }),
    { state: "READY", amountMinor: 0, included: true });
  assert.deepEqual(normalizeResidentDayQuote({ state: "READY", amountMinor: 79000, included: false }),
    { state: "READY", amountMinor: 79000, included: false });
  for (const invalid of [null, { state: "READY", amountMinor: 0, included: false },
    { state: "READY", amountMinor: "79000", included: false }]) {
    assert.deepEqual(normalizeResidentDayQuote(invalid), { state: "PENDING_CONFIRMATION" });
  }
  assert.equal(isResidentDayQuoteChanged({ details: { code: "RESIDENCY_7291_QUOTE_CHANGED" } }), true);
  assert.equal(isResidentDayQuoteChanged({ code: "RESIDENCY_7291_QUOTE_CHANGED" }), true);
  assert.equal(isResidentDayQuoteChanged({ details: { code: "CAPACITY_FULL" } }), false);
});

test("accepts a positively priced settled replay only with an exact proof and no new payment link", () => {
  const expected = { exerciseId: "event", clientSubscriptionId: "instance", operationId: "operation", amountMinor: 79000 };
  const base = { state: "CONFIRMED", exerciseId: "event", clientSubscriptionId: "instance", operationId: "operation",
    toPayMinor: 79000, subscriptionVisitCount: 0, bookingId: "booking", transactionId: "transaction" };
  const settled = { ...base, paid: true, residency7291Settlement: true, paymentUrl: null };
  assert.equal(matchesResidentDayConfirmation(settled, expected), true);
  assert.equal(matchesResidentDayConfirmation({ ...base, paid: false }, expected), true);
  for (const invalid of [
    { ...settled, exerciseId: "other" },
    { ...settled, clientSubscriptionId: "other" },
    { ...settled, operationId: "other" },
    { ...settled, transactionId: null },
    { ...settled, subscriptionVisitCount: 1 },
    { ...settled, toPayMinor: 0 },
    { ...settled, residency7291Settlement: false },
    { ...settled, paymentUrl: "https://payment.example" },
  ]) assert.equal(matchesResidentDayConfirmation(invalid, expected), false);
});
