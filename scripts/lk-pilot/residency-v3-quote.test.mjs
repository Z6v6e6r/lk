import assert from "node:assert/strict";
import test from "node:test";
import { residencyFixture } from "../tests/fixtures/residency-booking-context.mjs";
import { residencyPilotQuote } from "./residency-v3-quote.mjs";

const now = Date.parse("2026-11-29T17:00:00Z");
const startsAt = "2026-12-01T15:30:00.000Z";
const fixture = residencyFixture({ now, startsAt, tournaments: true });
const { status, ...projection } = fixture.context.policy;
assert.equal(status, "PUBLISHED");
const training = projection.benefitRules.find(rule => rule.category === "GROUP_TRAINING");
training.externalEventTypeIds.push("viva:direction:5507:type:605");
const draft = { state: "DRAFT", version: 3, revision: 1, providerProductId: fixture.providerProductId,
  draftProjection: { ...projection, policyVersion: 3, effectiveAt: "2026-11-29T21:00:00.000Z" } };
const fpr = { category: "TOURNAMENT", directionId: 5278, typeId: 839, stationId: "fixture-station",
  startsAt, durationMinutes: 90, amountMinor: 550_000, title: "ФПР" };
const active = { state: "active", activatedAt: now };

test("prospective draft v3 leaves the price unchanged until the fixture activates", () => {
  for (const state of ["pending", "paid"]) {
    assert.equal(residencyPilotQuote(draft, fpr, { state }, now).amountMinor, 550_000);
  }
  const after = residencyPilotQuote(draft, fpr, active, now);
  assert.equal(after.discountPercent, 50);
  assert.equal(after.amountMinor, 275_000);
  assert.equal(draft.state, "DRAFT");
  assert.equal(draft.draftProjection.effectiveAt, "2026-11-29T21:00:00.000Z");
});

test("PRO remains excluded even if the source draft lists it as an allowed direction", () => {
  const training = { ...fpr, category: "GROUP_TRAINING", durationMinutes: 60 };
  for (const event of [
    { ...training, directionId: 5507, typeId: 605, title: "Тренировка" },
    { ...training, directionId: 7260, typeId: 605, title: "Академия Падел Дети ПРО" },
  ]) {
    assert.deepEqual(residencyPilotQuote(draft, event, active, now), {
      amountMinor: 550_000, discountPercent: 0, reason: "PRO_EXCLUDED",
    });
  }
});

test("foreign policy, selectors, future activation and past slots fail closed", () => {
  assert.throws(() => residencyPilotQuote({ ...draft, state: "PUBLISHED" }, fpr, active, now));
  assert.throws(() => residencyPilotQuote(draft, { ...fpr, directionId: 9999 }, active, now));
  assert.throws(() => residencyPilotQuote(draft, { ...fpr, startsAt: new Date(now).toISOString() }, active, now));
  assert.throws(() => residencyPilotQuote(draft, fpr, { ...active, activatedAt: now + 1 }, now));
});
