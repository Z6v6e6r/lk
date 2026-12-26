import assert from "node:assert/strict";
import test from "node:test";
import { needsResidencyCheck, paidResidencyDisplay, subscriptionView } from "../../src/components/cabinet/residencyDisplay.ts";
import { RESIDENCY_PRODUCT_ID } from "../../src/residency/residencyPurchase.ts";
import type { Subscription } from "../../src/utils/apiClient";

const id = "11111111-2222-4333-8444-555555555555";
const row = Object.freeze({ subscriptionId: id, name: "Резидентство ПадлхАБ", status: "NEW",
  activationDate: null, expirationDate: null } as Subscription);
const proof = { state: "ACTIVE", productId: RESIDENCY_PRODUCT_ID, clientSubscriptionId: id,
  activeFrom: "2026-12-01T22:00:00.000Z", activeTo: "2026-12-31T22:00:00.000Z", checkedAt: "2026-12-01T22:00:01.000Z" };
const now = Date.parse(proof.checkedAt);

test("NEW and ACTIVE residency candidates need booking evidence, including a late name lookup", () => {
  assert.ok(needsResidencyCheck(row));
  assert.ok(needsResidencyCheck({ ...row, name: null }, "Резидентство"));
  assert.equal(needsResidencyCheck({ ...row, name: "Теннис" }), false);
  assert.ok(needsResidencyCheck({ ...row, status: "ACTIVE" }));
  for (const patch of [{ subscriptionId: "bad" },
    { productId: "another" }, ...["HOLD", "EXPIRED", "REFUNDED"].map(status => ({ status }))]) {
    assert.equal(needsResidencyCheck({ ...row, ...patch }), false);
  }
});

test("card and dialog show paid term in Moscow time without changing the source", () => {
  const display = paidResidencyDisplay(id, proof, now);
  assert.deepEqual(subscriptionView(row, display), {
    active: true, label: "Активен", activation: proof.activeFrom, expiration: "2027-01-01",
  });
  assert.equal(row.status, "NEW");
  assert.equal(subscriptionView(row, { state: "checking" }).active, false);
  assert.equal(subscriptionView(row).label, "Не активирован");
  assert.equal(subscriptionView({ ...row, status: "ACTIVE" }).active, true);
  assert.equal(subscriptionView({ ...row, status: "HOLD" }, display).active, false);
});

test("never promote on stale, mismatched, missing, expired or future evidence", () => {
  for (const patch of [{ state: "UNCONFIRMED" }, { clientSubscriptionId: "another" }, { productId: "another" },
    { checkedAt: 0 }, { checkedAt: new Date(now - 120000).toISOString() }, { activeTo: "invalid" },
    { activeTo: proof.checkedAt }, { activeFrom: proof.activeTo }, { activeTo: "2027-01-01T22:00:00.000Z" }]) {
    assert.equal(paidResidencyDisplay(id, { ...proof, ...patch }, now).state, "unknown");
  }
  assert.equal(paidResidencyDisplay(id, null, now).state, "unknown");
  const end = Date.parse(proof.activeTo);
  assert.equal(paidResidencyDisplay(id, { ...proof, checkedAt: new Date(end - 1).toISOString() }, end).state, "unknown");
});

test("Viva ACTIVE, frozen and held cards cannot override booking readiness", () => {
  const active = { ...row, status: "ACTIVE" };
  const display = paidResidencyDisplay(id, proof, now);
  assert.equal(subscriptionView(active, { state: "unknown" }).active, false);
  assert.equal(subscriptionView(active, { state: "checking" }).active, false);
  assert.equal(subscriptionView(active, display).active, true);
  for (const patch of [{ holdUntil: proof.activeTo }, { isFrozen: true }]) {
    assert.equal(subscriptionView({ ...active, ...patch }, display).active, false);
  }
});
