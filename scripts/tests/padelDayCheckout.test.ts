import assert from "node:assert/strict";
import test from "node:test";
import { padelDayPaymentLink } from "../../src/utils/padelDayCheckout.ts";

test("Padel Day redirects only to the same server-confirmed checkout", () => {
  const receipt = { state: "AWAITING_PAYMENT", id: "fixture", amountMinor: 12500, paymentUrl: "https://pay.vivacrm.ru/fixture" };
  assert.equal(padelDayPaymentLink(receipt, 12500), receipt.paymentUrl);
  for (const changes of [{ id: null }, { amountMinor: 12499 }, { state: "PAID" }, { state: "PENDING_CONFIRMATION" },
    { cardPaymentInfo: { paymentUrl: receipt.paymentUrl + "-other" } }, { paymentUrl: "https://pay.vivacrm.ru.example.org/" }]) {
    assert.equal(padelDayPaymentLink({ ...receipt, ...changes }, 12500), null);
  }
});
