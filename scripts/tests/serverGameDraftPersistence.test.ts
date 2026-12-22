import test from "node:test";
import assert from "node:assert/strict";
import {
  isExactServerGameDraftReadback,
  persistServerGameDraftWithReadback,
  type ServerGameDraftApiResult,
} from "../../src/utils/serverGameDraftPersistencePolicy.ts";

const paymentRef = "court1-pay-durable-1";
const bookingId = "booking-durable-1";

const payload = {
  paymentRef,
  status: "PAYMENT_PENDING" as const,
  organizer: { id: "client-1", name: "Организатор", phone: "79990000000" },
  booking: {
    studioId: "studio-1",
    studioName: "Студия",
    masterServiceId: "service-1",
    subServiceIds: [],
    roomId: "room-1",
    roomName: "Корт",
    date: "2026-08-30",
    timeFrom: "11:30",
    timeTo: "13:00",
    timeFromIso: "2026-08-30T11:30:00+03:00",
    timeToIso: "2026-08-30T13:00:00+03:00",
    durationMinutes: 90,
    slotId: null,
    bookingIds: [bookingId],
  },
  payment: {
    amount: 1800,
    paymentUrl: "https://pay.example/1",
    paymentMethod: "WIDGET" as const,
    paid: false,
    paymentRef,
    bookingIds: [bookingId],
  },
  metadata: {
    paymentRef,
    bookingIds: [bookingId],
  },
};

const record = {
  id: "game-durable-1",
  inviteUrl: null,
  status: "PAYMENT_PENDING",
  metadata: {
    paymentRef,
    bookingIds: [bookingId],
  },
  booking: {
    studioName: "Студия",
    roomName: "Корт",
    date: "2026-08-30",
    timeFrom: "11:30",
    timeTo: "13:00",
    durationMinutes: 90,
    bookingIds: [bookingId],
  },
};

const ok = (data: typeof record | null): ServerGameDraftApiResult => ({
  data,
  error: null,
  status: 200,
});

test("exact readback requires the same paymentRef and every expected booking", () => {
  assert.equal(isExactServerGameDraftReadback(record, paymentRef, [bookingId]), true);
  assert.equal(isExactServerGameDraftReadback(record, "pay-other", [bookingId]), false);
  assert.equal(isExactServerGameDraftReadback(record, paymentRef, [bookingId, "missing"]), false);
});

test("draft persistence waits for an exact durable readback before success", async () => {
  const lookups: string[][] = [];
  const waits: number[] = [];
  let lookupAttempt = 0;
  const result = await persistServerGameDraftWithReadback(
    paymentRef,
    payload,
    [bookingId],
    {
      createDraft: async (_payload, options) => {
        assert.deepEqual(options, { retries: 0, keepalive: true });
        return ok(record);
      },
      lookupDraft: async (_paymentRef, bookingIds) => {
        lookups.push(bookingIds);
        lookupAttempt += 1;
        return lookupAttempt < 3 ? ok(null) : ok(record);
      },
      wait: async (delayMs) => { waits.push(delayMs); },
      readbackDelaysMs: [0, 25, 50],
    },
  );

  assert.equal(result.record?.id, record.id);
  assert.equal(result.error, null);
  assert.deepEqual(lookups, [[bookingId], [bookingId], [bookingId]]);
  assert.deepEqual(waits, [25, 50]);
});

test("draft persistence still reads back after a lost write response, then fails closed", async () => {
  let lookupCalls = 0;
  const result = await persistServerGameDraftWithReadback(
    paymentRef,
    payload,
    [bookingId],
    {
      createDraft: async () => ({
        data: null,
        error: { message: "write failed" },
        status: 503,
      }),
      lookupDraft: async () => {
        lookupCalls += 1;
        return ok(null);
      },
      wait: async () => {},
      readbackDelaysMs: [0, 1],
    },
  );

  assert.equal(result.record, null);
  assert.equal(result.error, "write failed");
  assert.equal(lookupCalls, 2);
});

test("exact readback recovers a persisted draft after a lost write response", async () => {
  const result = await persistServerGameDraftWithReadback(
    paymentRef,
    payload,
    [bookingId],
    {
      createDraft: async () => ({
        data: null,
        error: { message: "response lost" },
        status: null,
      }),
      lookupDraft: async () => ok(record),
      readbackDelaysMs: [0],
    },
  );

  assert.equal(result.record?.id, record.id);
  assert.equal(result.error, null);
});

test("draft persistence fails closed when readback never matches", async () => {
  const result = await persistServerGameDraftWithReadback(
    paymentRef,
    payload,
    [bookingId],
    {
      createDraft: async () => ok(record),
      lookupDraft: async () => ok({
        ...record,
        metadata: { paymentRef: "pay-other", bookingIds: [bookingId] },
      }),
      wait: async () => {},
      readbackDelaysMs: [0, 1],
    },
  );

  assert.equal(result.record, null);
  assert.match(result.error ?? "", /не подтвердил сохранение/i);
});

test("schedule requires recoverable, exact quarter and payment data before redirect", async () => {
  const range = { minGrade: "D+", maxGrade: "D+", minLevel: 2, maxLevel: 3 };
  for (const payMode of ["self", "split"] as const) {
    const settings = { payMode, minRating: "D+", maxRating: "D+" };
    const metadata = { ...payload.metadata, ratingRangePrecise: range, schedulePaymentVersion: 1,
      ...(payMode === "self" ? { scheduleTransactionBound: true } : {
        splitPayment: { payments: [{ role: "ORGANIZER", transactionId: "tx", bookingId, paymentRef,
          clientId: payload.organizer.id, status: "PAYMENT_PENDING", amount: payload.payment.amount }] },
      }),
    };
    const payment = { ...payload.payment, paymentUrl: "https://pay.vivacrm.ru/synthetic", ...(payMode === "self" ? { transactionId: "transaction" } : {}) };
    const booking = { ...payload.booking, exerciseId: "exercise" };
    const expected = { ...payload, settings, metadata, payment, booking };
    const saved = { ...record, ...expected, revision: 1, tenantKey: "test", updatedAt: "2026-12-14T00:00:00Z" };
    {
      for (const write of [{ data: null, error: { message: "lost" }, status: null },
        { data: null, error: { message: "declined" }, status: 409 }, ok({ ...record, id: "another" })]) {
        const failed = await persistServerGameDraftWithReadback(paymentRef, expected, [bookingId], {
          createDraft: async () => write, lookupDraft: async () => ok(saved), readbackDelaysMs: [0],
        });
        assert.equal(failed.record, null);
      }
    }
    for (const change of [
      {}, { revision: null }, { tenantKey: null }, { settings: { ...settings, minRating: "D" } },
      { metadata: payload.metadata }, { metadata: { ...metadata, ratingRangePrecise: { ...range, minLevel: 1 } } },
      ...(payMode === "self" ? [{ metadata: { ...metadata, scheduleTransactionBound: false } },
        { booking: { ...booking, exerciseId: "other" } }, { payment: { ...payment, amount: 1 } }] : [{ metadata: { ...metadata, splitPayment: null } }]),
    ]) {
      let writes = 0;
      const result = await persistServerGameDraftWithReadback(paymentRef, expected, [bookingId], {
        createDraft: async () => { writes++; return ok(record); },
        lookupDraft: async () => ok({ ...saved, ...change }),
        readbackDelaysMs: [0, 0],
      });
      assert.equal(writes, 1);
      assert.equal(Boolean(result.record), Object.keys(change).length === 0);
    }
  }
});
