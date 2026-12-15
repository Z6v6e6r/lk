import assert from "node:assert/strict";
import test from "node:test";
import { cabinetSubscriptionDisplay } from "../../src/components/cabinet/subscriptionDisplay.ts";
import { RESIDENCY_PRODUCT_ID } from "../../src/residency/residencyPurchase.ts";

const issued = Object.freeze({
  name: "Резидентство ПадлхАБ", status: "NEW", activationDate: null, holdUntil: null,
});
const active = { active: true, fromPurchase: true, status: "Активен" };

test("issued Residency is active in the cabinet without mutating Viva data", () => {
  assert.deepEqual(cabinetSubscriptionDisplay(issued, issued.name), active);
  assert.deepEqual(cabinetSubscriptionDisplay({ ...issued, name: null }, " Резидентство  ПадлХаб "), active);
  assert.deepEqual(cabinetSubscriptionDisplay({ ...issued, name: "Резидентство" }, ""), active);
  assert.equal(issued.status, "NEW");
  assert.equal(issued.activationDate, null);
});

test("explicit product identity takes precedence over a display title", () => {
  assert.deepEqual(cabinetSubscriptionDisplay({ ...issued, name: null, productId: RESIDENCY_PRODUCT_ID }, ""), active);
  assert.equal(cabinetSubscriptionDisplay({ ...issued, productId: "other" }, issued.name).active, false);
  assert.equal(cabinetSubscriptionDisplay({ ...issued, productId: RESIDENCY_PRODUCT_ID, product: { id: "other" } }, "").active, false);
  for (const name of ["РАбуста", "Резидентство тест", "Падел.Дружба 2.0", ""]) {
    assert.equal(cabinetSubscriptionDisplay({ ...issued, name }, "").status, "Не активирован");
  }
});

test("held, cancelled, exhausted, refunded and expired rows are never promoted", () => {
  for (const status of ["HOLD", "CANCELLED", "FINISHED", "NO_VISITS", "REFUNDED", "EXPIRED", "UNKNOWN"]) {
    assert.equal(cabinetSubscriptionDisplay({ ...issued, status }, "").active, false);
  }
  for (const hold of [{ holdUntil: "2030-01-03" }, { isFrozen: true }, { frozenUntil: "2030-01-03" }]) {
    assert.equal(cabinetSubscriptionDisplay({ ...issued, ...hold }, "").active, false);
  }
});

test("Viva activation keeps the Residency display stable and other plans retain their status", () => {
  assert.deepEqual(cabinetSubscriptionDisplay({ ...issued, status: "ACTIVE", activationDate: "2026-12-14" }, ""), active);
  assert.deepEqual(cabinetSubscriptionDisplay({ ...issued, name: "РА", status: "ACTIVE" }, ""),
    { active: true, fromPurchase: false, status: "Активен" });
  assert.equal(cabinetSubscriptionDisplay({ ...issued, status: "EXPIRED", activationDate: "2026-12-14" }, "").status, "Истёк");
});
