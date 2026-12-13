import { sameResidencyGame } from "../../src/residency/residencyTrainingSequence.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { exactCreateCheckout, exactCreateDraft } from "../../src/components/games/residencyCreateDraft.ts";
import { persistServerGameDraftWithReadback } from "../../src/utils/serverGameDraftPersistencePolicy.ts";
import type { PadelGameRecord, PadelGameRecordPayload, PadelSplitPaymentResult } from "../../src/utils/apiClient.ts";

const id = (n: number) => "10000000-0000-4000-8000-" + String(n).padStart(12, "0");
const paymentRef = id(1), bookingId = id(2), transactionId = id(3), exerciseId = id(4), clientId = id(5);
const paymentUrl = "https://pay.vivacrm.ru/fixture";
const result = { settlementState: "PAYMENT_REQUIRED", paymentRef, bookingId, transactionId, exerciseId, paymentUrl, toPayMinor: 96250, toPay: 962.5,
  deadlineAt: "2035-01-02T00:00:00Z", operationId: "lk-split-create-" + paymentRef.replaceAll("-", "") } as PadelSplitPaymentResult;
const booking = { studioId: id(6), studioName: "Studio", roomId: id(7), roomName: "Court", masterServiceId: id(8),
  subServiceIds: [id(9)], date: "2035-01-02", timeFrom: "23:00", timeTo: "00:00", durationMinutes: 60,
  timeFromIso: "2035-01-02T23:00:00+03:00", timeToIso: "2035-01-03T00:00:00+03:00", slotId: "fixture-slot",
  bookingIds: [bookingId], exerciseId, vivaExerciseId: exerciseId };
const row = { role: "ORGANIZER", status: "PAYMENT_PENDING", clientId, paymentRef, bookingId, transactionId, paymentUrl, amountMinor: 96250 };
const payload: PadelGameRecordPayload = { paymentRef, status: "PAYMENT_PENDING", booking,
  organizer: { id: clientId, name: "Fixture", phone: null, photo: null },
  payment: { amount: 962.5, paymentUrl, paymentRef, paymentMethod: "WIDGET", paid: false, bookingIds: [bookingId] },
  metadata: { paymentRef, exerciseId, vivaExerciseId: exerciseId, bookingIds: [bookingId],
    splitPayment: { enabled: true, shareCount: 4, payments: [row] } } };

test("CREATE original order retains slot, actor, transaction and price on durable readback", () => {
  const draft = { ...payload, id: "pay_" + paymentRef } as PadelGameRecord;
  assert.ok(exactCreateCheckout(result, paymentRef, 96250));
  assert.ok(exactCreateDraft(draft, payload, result));
  for (const mismatch of [{ slotId: "other" }, { roomId: id(11) }, { date: "2035-01-03" }, { timeFrom: "22:00" },
    { subServiceIds: [] }, { exerciseId: id(10) }, { durationMinutes: 90 }]) {
    assert.equal(exactCreateDraft({ ...draft, booking: { ...booking, ...mismatch } }, payload, result), false);
  }
  for (const mismatch of [{ role: "PARTICIPANT" }, { clientId: id(11) }, { bookingId: id(10) }, { transactionId: id(10) }, { amountMinor: 96251 }]) {
    assert.equal(exactCreateDraft({ ...draft, metadata: { splitPayment: { payments: [{ ...row, ...mismatch }] } } }, payload, result), false);
  }
  for (const mismatch of [{ settlementState: "PAID" }, { paymentRef: id(10) }, { operationId: id(11) }, { paymentUrl: "https://pay.vivacrm.ru.invalid" },
    { toPayMinor: 96251 }, { transactionId: null }, { deadlineAt: "2000-01-01" }]) {
    assert.equal(exactCreateCheckout({ ...result, ...mismatch }, paymentRef, 96250), false);
  }
});

test("current 147 draft function to LK readback, lost ACK never repeats POST", { skip: !process.env.C06_TEST_GRAPH }, async () => {
  const flow = JSON.parse(readFileSync(process.env.C06_TEST_GRAPH!, "utf8"));
  const route = flow.find((n: { url: string; method: string }) => n.url === "/lk/games/drafts" && n.method === "post");
  const handler = flow.find((n: { id: string }) => n.id === route.wires[0][0]);
  assert.equal(handler.id, "e656cff36a8cd210");
  const prepare = new Function("msg", "node", "global", "env", handler.func);
  const calls: string[] = [];
  let saved: PadelGameRecord | null = null;
  const persisted = await persistServerGameDraftWithReadback(paymentRef, payload, [bookingId], {
    createDraft: async body => {
      calls.push("POST");
      const messages = prepare({ req: { method: "POST", originalUrl: route.url, url: route.url, headers: {} },
        payload: structuredClone(body) }, { warn() {} }, { get: () => undefined }, { get: () => undefined });
      assert.ok(messages[0], messages[1]?.payload?.code);
      saved = messages[1].payload;
      return { data: null, error: { message: "lost" }, status: null };
    },
    lookupDraft: async () => { calls.push("GET"); return { data: saved, status: 200, error: null }; },
    readbackDelaysMs: [0],
  });
  assert.deepEqual(calls, ["POST", "GET"]);
  assert.equal(persisted.record?.id, "pay_" + paymentRef);
  assert.ok(exactCreateDraft(persisted.record!, payload, result));
});

test("CREATE rejects another durable slot ID while allowing a reordered generated index", () => {
  const game = { targetKind: "NEW_GAME" as const, slotId: booking.slotId, stationId: booking.studioId,
    roomId: booking.roomId, masterServiceId: booking.masterServiceId, subServiceIds: booking.subServiceIds,
    startsAt: booking.timeFromIso, durationMinutes: 60 as const, shareCount: 4 as const };
  assert.equal(sameResidencyGame({ game, basePriceMinor: 137500 }, { ...game, slotId: "other" }, 137500), false);
  const slot = game.roomId + "-" + game.startsAt.slice(11, 16) + "-";
  assert.ok(sameResidencyGame({ game: { ...game, slotId: slot + 1 }, basePriceMinor: 137500 }, { ...game, slotId: slot + 2 }, 137500));
});
