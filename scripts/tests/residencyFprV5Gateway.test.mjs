import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as url from "node:url";
import { patchFprV5Graph } from "../patch_nodered_residency_fpr_v5.mjs";

const source = readFileSync(new URL("../nodered_residency_fpr_v5_nodes/gateway.js", import.meta.url), "utf8");
const execute = new (Object.getPrototypeOf(async function () {}).constructor)(
  "msg", "env", "fprHttps", "fprUrl", source,
);
const digest = "sha256:45b229fb64e992ac116a8c06b625b274ea54998dc81412ade696fc23edc51c54";
const config = {
  TOURNAMENT_OWNER_API_BASE: "https://cup.example.test/api",
  TOURNAMENT_OWNER_INTEGRATION_TOKEN: "fixture-writer",
  LK1_RESIDENCY_FPR_V5_ENABLED: "true",
};
const input = { action: "fpr-v5-start", exerciseId: "exercise-a", clientSubscriptionId: "right-b",
  operationId: "original-op", quoteDigest: "sha256:" + "1".repeat(64) };
const resume = { ...input, action: "fpr-v5-resume-payment", bookingId: "booking-a" };

const run = async (payload, sequence, flags = {}) => {
  const calls = [];
  const env = { get: key => ({ ...config, ...flags })[key] };
  const msg = { payload, req: { method: "POST", headers: { authorization: "Bearer fixture" } }, res: {} };
  const transport = {
    request(target, options, cb) {
      const normalized = new URL(target);
      assert.equal(normalized.origin, "https://cup.example.test");
      assert.equal(options.headers.Authorization, "Bearer fixture");
      assert.equal(options.headers["x-cup-integration-token"], "fixture-writer");
      assert.equal(options.headers["x-fpr-compatibility-digest"], digest);
      const req = new EventEmitter();
      req.destroy = error => req.emit("error", error);
      req.end = body => {
        calls.push({ path: normalized.pathname.split("/").at(-1), query: Object.fromEntries(normalized.searchParams),
          method: options.method, body: body && JSON.parse(body) });
        const next = sequence[calls.length - 1];
        assert.ok(next, "unexpected CUP request");
        queueMicrotask(() => {
          if (next instanceof Error) req.emit("error", next);
          else {
            const response = new EventEmitter();
            response.statusCode = next.status ?? 200;
            cb(response);
            response.emit("data", Buffer.from(JSON.stringify(next.body)));
            response.emit("end");
          }
          req.emit("close");
        });
      };
      return req;
    },
  };
  return { msg, reply: await execute(msg, env, transport, url), calls };
};

test("explicit browser continuation can send only payment for the original acknowledged booking", async () => {
  const acknowledged = { body: { state: "BOOKING_ACKNOWLEDGED", bookingId: resume.bookingId } };
  const pending = { body: { state: "PAYMENT_PENDING", bookingId: resume.bookingId, transactionId: "tx-a" } };
  const output = await run(resume, [acknowledged, pending, pending]);
  assert.deepEqual(output.calls.map(({ path, method, body }) => [path, method, body?.phase]), [
    ["status", "GET", undefined], ["dispatch", "POST", "PAYMENT"], ["status", "GET", undefined],
  ]);
  assert.equal(output.calls[1].body.operationId, input.operationId);
  assert.equal(output.calls[1].body.quoteDigest, input.quoteDigest);
  for (const [payload, status, flags] of [
    [resume, { body: { state: "BOOKING_ACKNOWLEDGED", bookingId: "other-booking" } }, {}],
    [resume, { body: { state: "RESERVED" } }, {}],
    [resume, acknowledged, { TOURNAMENT_OWNER_RECOVERY_ONLY: "true" }],
  ]) {
    const refused = await run(payload, [status], flags);
    assert.deepEqual(refused.calls.map(call => call.method), ["GET"]);
  }
});

test("LK1 routes legacy traffic through the original handler and rejects a different release graph", async () => {
  const ordinary = await run({ action: "book" }, []);
  assert.deepEqual(ordinary.reply, [ordinary.msg, null]);
  assert.throws(() => patchFprV5Graph(Buffer.from("[]")), /PREIMAGE_MISMATCH/);
});

test("LK1 forwards the exact quote binding and runs two phases once in CUP", async () => {
  const output = await run(input, [
    { body: { state: "RESERVED", admission: { compatibilityDigest: digest } } },
    { body: { state: "BOOKING_ACKNOWLEDGED", bookingId: "booking-a" } },
    { body: { state: "PAYMENT_PENDING" } },
    { body: { state: "PAYMENT_PENDING", bookingId: "booking-a", transactionId: "tx-a" } },
  ]);
  assert.deepEqual(output.calls.map(({ path, method, body }) => [path, method, body?.phase]), [
    ["admit", "POST", undefined], ["dispatch", "POST", "BOOKING"], ["dispatch", "POST", "PAYMENT"], ["status", "GET", undefined],
  ]);
  assert.equal(output.calls[1].body.quoteDigest, input.quoteDigest);
  assert.deepEqual(output.calls[3].query, { operationId: input.operationId, clientSubscriptionId: input.clientSubscriptionId });
  assert.equal(output.reply[1].payload.state, "PAYMENT_PENDING");
});

test("status and replay after ambiguous admission are read-only even with new writes disabled", async () => {
  const pending = { body: { state: "PENDING_CONFIRMATION" } };
  const live = await run(input, [pending, pending]);
  assert.deepEqual(live.calls.map(call => call.method), ["POST", "GET"]);
  const closed = await run(input, [pending], { LK1_RESIDENCY_FPR_V5_ENABLED: "false" });
  assert.deepEqual(closed.calls.map(call => call.method), ["GET"]);
  const recovery = await run(input, [pending], { TOURNAMENT_OWNER_RECOVERY_ONLY: "true" });
  assert.deepEqual(recovery.calls.map(call => call.method), ["GET"]);
});

test("lost booking response stops payment and a quote never calls dispatch", async () => {
  const output = await run(input, [
    { body: { state: "RESERVED", admission: { compatibilityDigest: digest } } },
    new Error("lost booking response"),
  ]);
  assert.equal(output.reply[1].statusCode, 202);
  assert.equal(output.calls.length, 2);
  const { quoteDigest, ...quote } = input;
  const quoteOutput = await run({ ...quote, action: "fpr-v5-quote" }, [
    { body: { state: "QUOTED", quoteDigest, exerciseId: quote.exerciseId, subscriptionId: quote.clientSubscriptionId } },
  ]);
  assert.equal(quoteOutput.calls[0].path, "quote");
  assert.equal(quoteOutput.reply[1].payload.quoteDigest, quoteDigest);
});

test("an explicit same-key checkout resumes payment only after CUP proves the original booking ACK", async () => {
  const prior = { body: { state: "PENDING_CONFIRMATION" } };
  const booking = { body: { state: "BOOKING_ACKNOWLEDGED", bookingId: "booking-a" } };
  const payment = { body: { state: "PAYMENT_PENDING", bookingId: "booking-a", transactionId: "tx-a" } };
  const resumed = await run(input, [prior, booking, payment, payment]);
  assert.deepEqual(resumed.calls.map(({ path, method, body }) => [path, method, body?.phase]), [
    ["admit", "POST", undefined], ["status", "GET", undefined], ["dispatch", "POST", "PAYMENT"], ["status", "GET", undefined],
  ]);
  assert.equal(resumed.reply[1].payload.state, "PAYMENT_PENDING");
  const closed = await run(input, [booking], { TOURNAMENT_OWNER_RECOVERY_ONLY: "true" });
  assert.equal(closed.reply[1].payload.state, "BOOKING_ACKNOWLEDGED");
  assert.deepEqual(closed.calls.map(call => call.method), ["GET"]);
});

test("quote selects a successor without changing exact-key status or dispatching", async () => {
  const { quoteDigest, ...request } = input;
  const successor = "fpr-rebook-sha256:" + "a".repeat(64);
  const quote = { ...request, action: "fpr-v5-quote" };
  const offered = await run(quote, [{ body: { state: "QUOTED", quoteDigest, operationId: successor,
    exerciseId: request.exerciseId, subscriptionId: request.clientSubscriptionId } }]);
  assert.equal(offered.calls[0].body.operationId, request.operationId);
  assert.equal(offered.reply[1].payload.operationId, successor);
  const paid = { body: { state: "COMPLETED", bookingId: "booking-new", transactionId: "tx-new" } };
  const latest = await run(quote, [{ body: { state: "ALREADY_STARTED", operationId: successor } }, paid]);
  assert.deepEqual(latest.calls.map(call => call.method), ["POST", "GET"]);
  assert.equal(latest.calls[1].query.operationId, successor);
  const exact = await run({ ...request, action: "fpr-v5-status" }, [paid]);
  assert.equal(exact.calls[0].query.operationId, request.operationId);
});
