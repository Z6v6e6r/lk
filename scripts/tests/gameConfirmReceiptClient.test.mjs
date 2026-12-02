import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";

const gameSource = readFileSync("src/utils/apiClient.ts", "utf8");
const compositeSource = readFileSync("src/components/games/composite/compositeApi.ts", "utf8");
const pageSource = readFileSync("src/components/games/composite/CompositeGameCreatePage.tsx", "utf8");
const gameAdapter = gameSource.slice(
  gameSource.indexOf("export function allowsConfirmReceiptReadback("),
  gameSource.indexOf("export async function apiFetchPadelGamesByBookingReferences("),
);
const compositeAdapter = compositeSource.slice(compositeSource.indexOf("export async function apiConfirmCompositeBooking("));
const pageAdapter = pageSource.slice(
  pageSource.indexOf("  async function handleCompositeSubmit("),
  pageSource.indexOf("\n  return (", pageSource.indexOf("  async function handleCompositeSubmit(")),
);

function compile(source) {
  return stripTypeScriptTypes(source.replace(/^export /gm, ""));
}

const gameFixture = { gameId: "game-original", paymentRef: "payment-original", booking: { bookingIds: ["booking-original"] } };
const compositeFixture = { id: "composite-original", status: "NOT_READY_FOR_PAYMENT", paymentStatus: "NOT_READY_FOR_PAYMENT" };
const isRecord = (value) => value != null && typeof value === "object" && !Array.isArray(value);
const response = (data) => ({ status: 200, data, error: null });
const failure = (status, code) => ({ status, data: null, error: { status, message: "fixture", raw: code ? { code } : {} } });
const classify = new Function("isRecord", `${compile(gameAdapter)}; return allowsConfirmReceiptReadback;`)(isRecord);

function gameApi(initial, marked, calls) {
  return new Function("isRecord", "getServ2Origin", "writePadelGameRecord", "request", "hydratePadelGameRecordAfterWrite",
    `${compile(gameAdapter)}; return apiConfirmPadelGamePayment;`)(
    isRecord,
    () => {
      assert.equal(calls.length, 0, "the endpoint is chosen before the original POST and reused");
      return "https://game.fixture.invalid";
    },
    async ([candidate], payload, _id, _invite, options) => {
      calls.push({ ...candidate, payload, options });
      return initial;
    },
    async (url, options) => {
      calls.push({ url, method: options.method, payload: JSON.parse(options.body), options });
      return marked;
    },
    async (value) => value,
  );
}

function compositeApi(initial, marked, calls) {
  return new Function("getCompositeApiBaseUrl", "rawCompositeRequest", "normalizeCompositeBookingRecord", "allowsConfirmReceiptReadback",
    `${compile(compositeAdapter)}; return apiConfirmCompositeBooking;`)(
    () => {
      assert.equal(calls.length, 0);
      return "https://composite.fixture.invalid";
    },
    async (url, options, normalize, baseUrl) => {
      calls.push({ url, body: JSON.parse(options.body), options, baseUrl });
      const result = calls.length === 1 ? initial : marked;
      return result.error ? result : response(normalize(result.data));
    },
    (data) => data,
    classify,
  );
}

test("ordinary receipt errors make exactly one same-key recovery request and keep ACKED for the bound GET", async () => {
  for (const [status, code] of [
    [409, "LK_CONFIRM_RECEIPT_PENDING"], [409, "LK_CONFIRM_RECEIPT_ACKED"],
    [503, "LK_CONFIRM_OUTCOME_UNVERIFIED"], [503, "LK_CONFIRM_DRAINING"],
  ]) {
    const calls = [];
    const acknowledged = failure(409, "LK_CONFIRM_RECEIPT_ACKED");
    const result = await gameApi(failure(status, code), acknowledged, calls)(gameFixture, { retries: 0 });
    assert.deepEqual(result, acknowledged);
    assert.deepEqual(calls.map(({ payload }) => payload), [gameFixture, { ...gameFixture, receiptRecovery: "readback" }]);
    assert.deepEqual(calls.map(({ url, method, options }) => [url, method, options.baseUrl, options.redirect, options.retries]),
      Array(2).fill(["/lk/games/payment/confirm", "POST", "https://game.fixture.invalid", "error", 0]));
    assert.equal(calls[1].options.headers, undefined);
  }
});

test("legacy status, conflict and wrong status-code pairs send no recovery request", async () => {
  for (const initial of [
    failure(409), failure(409, "LK_CONFIRM_RECEIPT_CONFLICT"), failure(503),
    failure(409, "GAME_EXERCISE_ID_MISSING"), failure(503, "LK_CONFIRM_RECEIPT_PENDING"), failure(409, "LK_CONFIRM_DRAINING"), response(gameFixture),
  ]) {
    const gameCalls = [];
    const compositeCalls = [];
    await gameApi(initial, never, gameCalls)(gameFixture, { retries: 0 });
    await compositeApi(initial.error ? initial : response(compositeFixture), never, compositeCalls)(compositeFixture.id);
    assert.equal(gameCalls.length, 1);
    assert.equal(compositeCalls.length, 1);
  }
});

const never = new Proxy({}, { get: () => { throw new Error("unexpected recovery request"); } });

test("composite recovery accepts only a matching terminal record and never sends more than one marked call", async () => {
  const initial = failure(409, "LK_CONFIRM_RECEIPT_PENDING");
  for (const [marked, expected] of [
    [response(compositeFixture), response(compositeFixture)],
    [response({ ...compositeFixture, id: "other-composite" }), initial],
    [response({ ...compositeFixture, status: "DRAFT" }), initial],
    [failure(503, "LK_CONFIRM_OUTCOME_UNVERIFIED"), initial],
  ]) {
    const calls = [];
    assert.deepEqual(await compositeApi(initial, marked, calls)(compositeFixture.id), expected);
    assert.deepEqual(calls.map(({ url, body, baseUrl, options }) => [url, body, baseUrl, options.redirect]), [
      ["/lk/games/composite/confirm", { compositeId: compositeFixture.id }, "https://composite.fixture.invalid", "error"],
      ["/lk/games/composite/confirm", { compositeId: compositeFixture.id, receiptRecovery: "readback" }, "https://composite.fixture.invalid", "error"],
    ]);
  }
});

test("composite submit retains the original draft and blocks concurrent or later creation while pending", async () => {
  const createCalls = [];
  const confirmCalls = [];
  const pendingDraft = { current: null };
  const submitInFlight = { current: false };
  const pendingIds = [];
  const setState = () => {};
  const create = async (payload) => {
    createCalls.push(payload);
    return response({ ...compositeFixture, status: "DRAFT" });
  };
  const confirm = async (id) => {
    confirmCalls.push(id);
    return failure(409, "LK_CONFIRM_RECEIPT_PENDING");
  };
  const handler = new Function(
    "selectedStudio", "selectedCandidate", "pendingDraft", "submitInFlight", "selectedDateKey", "phone",
    "setSubmittingSelection", "setSubmitError", "setSubmittedRecord", "setSubmittedMessage", "setPendingCompositeId",
    "apiCreateCompositeBooking", "apiConfirmCompositeBooking",
    `${compile(pageAdapter)}; return handleCompositeSubmit;`,
  )({ id: "studio" }, { segments: [] }, pendingDraft, submitInFlight, "2026-12-05", null,
    setState, setState, setState, setState, (id) => pendingIds.push(id), create, confirm);

  await Promise.all([handler(), handler()]);
  await handler();
  assert.equal(createCalls.length, 1);
  assert.deepEqual(confirmCalls, [compositeFixture.id]);
  assert.deepEqual(pendingIds, [compositeFixture.id]);
  assert.equal(pendingDraft.current, compositeFixture.id);
  assert.match(pageSource, /if \(pendingDraft\.current \|\| submitInFlight\.current\) return;\s+setSubmitError/);
  assert.match(pageSource, /disabled=\{submittingSelection \|\| pendingCompositeId !== null\}/);
});
