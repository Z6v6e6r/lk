import assert from "node:assert/strict";
import test from "node:test";
import { createVivaCupResidencyPorts } from "../../node-red/custom-nodes/residency-c06/lib/residency-lifecycle-provider.mjs";

const uuid = n => "00000001-0000-4000-8000-" + String(n).padStart(12, "0");
const target = { targetKind: "NEW_GAME", slotId: "old-display-id", stationId: uuid(1), roomId: uuid(2),
  masterServiceId: uuid(3), subServiceIds: [uuid(4)], startsAt: "2030-12-03T11:00:00+03:00",
  durationMinutes: 90, shareCount: 4 };
const slot = { id: "new-display-id", date: "2030-12-03", time: "11:00", timeTo: "12:30",
  roomId: target.roomId, subServiceIds: target.subServiceIds, durationMinutes: 90, available: true };

function fixture({ slots = { timeslots: [slot], complete: true }, studioId = target.stationId,
  selection = target, tenantKey = "fixture", clocks = ["2030-12-03T07:25:00.000Z"],
  price = { [uuid(4)]: { total: 5500, currency: "RUB" } } } = {}) {
  const calls = [];
  let tick = 0;
  const ports = createVivaCupResidencyPorts({
    now: () => new Date(clocks[Math.min(tick++, clocks.length - 1)]),
    actorToken: "fixture-viva-actor", getAdminToken: () => "fixture-admin",
    config: { vivaBaseUrl: "https://slot.test", cupBaseUrl: "https://cup.test",
      cupIntegrationToken: "fixture-read-authority-is-synthetic-001", tenantKey,
      successUrl: "https://fixture.test/return", failUrl: "https://fixture.test/return", createOriginalTarget: true },
    async fetch(input, options) {
      const url = new URL(input);
      calls.push({ url, options });
      if (url.pathname.endsWith("/profile")) return Response.json({ id: uuid(5), phone: "+15550000000" });
      if (url.pathname.endsWith("/rooms/" + target.roomId)) return Response.json({ id: target.roomId, studioId });
      if (url.pathname.endsWith("/timeslots")) return Response.json(slots);
      if (url.pathname.endsWith("/price")) return Response.json(price);
      throw new Error("Unmapped synthetic Viva request");
    },
  });
  return { calls, resolve: () => ports.targets.resolveGameCreate(selection) };
}

test("authoritative CREATE reads the same room and full window despite a changed display slot ID", async () => {
  const { calls, resolve } = fixture();
  const result = await resolve();
  assert.deepEqual(result, { ...target, providerClientId: uuid(5), state: "AVAILABLE", basePriceMinor: 137500,
    cutoffAt: "2030-12-03T07:30:00.000Z" });
  assert.deepEqual(calls.map(call => call.options.method), ["GET", "GET", "POST", "GET"]);
  const [,, slots, price] = calls;
  assert.equal(slots.url.pathname, "/end-user/api/v1/fixture/products/master-services/" + target.masterServiceId + "/timeslots");
  assert.deepEqual(JSON.parse(slots.options.body), { date: "2030-12-03", roomFormat: "FULL_ROOM",
    trainers: { type: "NO_TRAINER" }, subServiceIds: target.subServiceIds });
  assert.deepEqual(Object.fromEntries(price.url.searchParams), {
    studioId: target.stationId, roomId: target.roomId, subServiceIds: target.subServiceIds[0],
    fromDate: "2030-12-03", fromTime: "11:00", toTime: "12:30",
  });
});

test("CREATE verifies a positive Viva NO_TRAINER window without assuming catalog completeness", async () => {
  const subServiceId = target.subServiceIds[0];
  const row = { timeFrom: target.startsAt, timeTo: "2030-12-03T11:30:00+03:00",
    subServiceId, studioId: target.stationId, roomId: target.roomId, trainerId: null, roomPartGroupId: null,
    availableDuration: "PT1H30M" };
  const second = { ...row, timeFrom: "2030-12-03T11:30:00+03:00", timeTo: "2030-12-03T12:00:00+03:00", availableDuration: "PT1H" };
  const last = { ...row, timeFrom: "2030-12-03T12:00:00+03:00", timeTo: "2030-12-03T12:30:00+03:00", availableDuration: "PT30M" };
  const window = [row, second, last];
  const envelope = rows => ({ byTrainer: { NO_TRAINER: { slots: [rows] } } });
  const price = { [subServiceId]: { from: 5500, to: null, calculation: {
    [subServiceId]: { basePrice: { valueFrom: 5500, valueTo: null, applied: [{ valueFrom: 5500 }] } },
  } } };
  const available = await fixture({ slots: envelope(window), price, tenantKey: "iSkq6G" }).resolve();
  assert.equal(available.state, "AVAILABLE");
  assert.equal(available.basePriceMinor, 137500);
  for (const rows of [[], [row, last], [row, second, second], [row, { ...second, available: false }, last],
    [row, { ...second, availableDuration: "PT30M" }, last], [row, { ...second, roomPartGroupId: "split-room" }, last],
    [row, second, { ...last, subServiceId: uuid(8) }]]) {
    const denied = fixture({ slots: envelope(rows), price, tenantKey: "iSkq6G" });
    assert.equal((await denied.resolve()).state, "UNKNOWN");
    assert.ok(denied.calls.every(call => !call.url.pathname.endsWith("/price")));
  }
  const tariff = price[subServiceId], basePrice = tariff.calculation[subServiceId].basePrice;
  for (const disputed of [
    { ...price, currency: "USD" },
    { [subServiceId]: { ...tariff, currency: "RUB", to: 6000 } },
    { [subServiceId]: { ...tariff, calculation: { [subServiceId]: { basePrice, impacts: [{ discount: 10 }] } } } },
    { [subServiceId]: { ...tariff, calculation: { [subServiceId]: { basePrice: { ...basePrice, currency: "USD" } } } } },
    { [subServiceId]: { ...tariff, calculation: { [subServiceId]: { basePrice: { ...basePrice, applied: undefined } } } } },
    { [subServiceId]: { ...tariff, calculation: { [subServiceId]: { basePrice: {
      ...basePrice, applied: [{ valueFrom: 5500, currency: "USD" }],
    } } } } },
    { [subServiceId]: { ...tariff, calculation: { [subServiceId]: { basePrice: {
      ...basePrice, applied: [{ valueFrom: 6000, valueTo: null }],
    } } } } },
  ]) assert.equal((await fixture({ slots: envelope(window), price: disputed, tenantKey: "iSkq6G" }).resolve()).state, "UNKNOWN");
  assert.equal((await fixture({ slots: envelope(window), price }).resolve()).state, "UNKNOWN");
});

test("cancelled or proven absent CREATE slots differ from ambiguous observations", async () => {
  for (const [slots, state] of [
    [{ timeslots: [], complete: true }, "UNAVAILABLE"],
    [[{ ...slot, available: false }], "UNAVAILABLE"],
    [[], "UNKNOWN"],
    [[slot], "UNKNOWN"],
    [{ timeslots: [{ ...slot, available: undefined }], complete: true }, "UNKNOWN"],
    [{ slots: [slot], totalPages: 2, number: 0, last: false, totalElements: 2 }, "UNKNOWN"],
    [[{ ...slot, timeTo: undefined }], "UNKNOWN"],
    [[slot, { ...slot, available: false }], "UNKNOWN"],
    [[{ ...slot, room: { id: uuid(7) } }], "UNKNOWN"],
    [[{ ...slot, subServiceIds: [uuid(8)] }], "UNKNOWN"],
  ]) {
    const { calls, resolve } = fixture({ slots });
    assert.equal((await resolve()).state, state);
    assert.ok(calls.every(call => !call.url.pathname.endsWith("/price")));
  }
});

test("CREATE rejects another station, conflicting prices and cutoff crossed during pricing", async () => {
  for (const [input, state] of [
    [{ studioId: uuid(6) }, "UNKNOWN"],
    [{ price: { total: 5500, amount: 5600 } }, "UNKNOWN"],
    [{ clocks: ["2030-12-03T07:30:00.000Z"] }, "AVAILABLE"],
    [{ clocks: ["2030-12-03T07:30:00.000Z", "2030-12-03T07:30:00.001Z"] }, "UNAVAILABLE"],
  ]) assert.equal((await fixture(input).resolve()).state, state);
});

test("CREATE keeps the start-day Viva tariff for the court closing at midnight", async () => {
  const selection = { ...target, startsAt: "2030-12-31T23:00:00+03:00", durationMinutes: 60 };
  const closingSlot = { ...slot, date: "2030-12-31", time: "23:00", timeTo: "00:00",
    endsAt: "2031-01-01T00:00:00+03:00", durationMinutes: 60 };
  const { calls, resolve } = fixture({ selection, slots: { timeslots: [closingSlot], complete: true } });
  assert.equal((await resolve()).state, "AVAILABLE");
  assert.deepEqual(Object.fromEntries(calls.at(-1).url.searchParams), {
    studioId: selection.stationId, roomId: selection.roomId, subServiceIds: selection.subServiceIds[0],
    fromDate: "2030-12-31", fromTime: "23:00", toTime: "00:00",
  });

  const contradictory = { ...closingSlot, endsAt: "2030-12-31T00:00:00+03:00" };
  const invalid = fixture({ selection, slots: { timeslots: [contradictory], complete: true } });
  assert.equal((await invalid.resolve()).state, "UNKNOWN");
  assert.ok(invalid.calls.every(call => !call.url.pathname.endsWith("/price")));

  const afterClosing = fixture({ selection: { ...selection, durationMinutes: 90 } });
  assert.equal((await afterClosing.resolve()).state, "UNAVAILABLE");
  assert.equal(afterClosing.calls.length, 0);
});
