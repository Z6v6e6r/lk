import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { customerStep } from "../../src/utils/customerSteps.mjs";
import { createDiagnostics } from "../diagnostics/runtime.mjs";

const raw = { route: "/lk/games/payment/confirm", requestId: randomUUID(), operationId: randomUUID(),
  attempt: 1, step: "STARTED", channel: "WIDGET", actor: "private", payload: "private", code: "PAID" };
test("browser hints never authorize a person, a decision, a display or an unknown route", () => {
  for (const change of [{ step: "SHOWN" }, { step: "PAID" }, { route: raw.route + "?s" },
    { operationId: [raw.operationId] }, { channel: "CUP" }, { attempt: 0 }]) {
    assert.equal(customerStep({ ...raw, ...change }), null);
  }
  const first = customerStep(raw);
  assert.equal(first.objectType, "PAYMENT");
  assert.doesNotMatch(JSON.stringify(first), /actor|private|PAID/);
  const retry = customerStep({ ...raw, channel: "LK1", attempt: 2, requestId: randomUUID() });
  assert.equal(first.operationId, retry.operationId);
  assert.notEqual(first.requestId, retry.requestId);
});
test("collector bounds client hints and isolates transport failures from server steps", async () => {
  const hints = [];
  const d = createDiagnostics({ customerSink: async step => { hints.push(step); throw new Error("offline"); }, detailLimit: 2 });
  const ingest = () => d.clientEnvelope({ event: "customer_step_v1", payload: raw });
  assert.deepEqual(ingest().payload, customerStep(raw));
  ingest();
  assert.equal(ingest(), null);
  const res = Object.assign(new EventEmitter(), { setHeader() {}, getHeader() {}, end() {} });
  let calls = 0;
  d.middleware({ path: raw.route, method: "POST" }, res, () => calls++);
  res.emit("close");
  await Promise.resolve();
  assert.equal(calls, 1);
  assert.deepEqual(hints.map(x => x.step), ["STARTED", "STARTED", "STARTED", "OUTCOME_UNKNOWN"]);
  assert.equal(hints[2].requestId, hints[3].requestId);
  assert.equal(d.snapshot().loggerFailures, 4);
  d.dispose();
});
