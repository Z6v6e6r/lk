import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  createResidencyLifecycleApi,
} from "../../node-red/custom-nodes/residency-lifecycle-api/lib/residency-lifecycle-http.mjs";
import { resolveTrainingReturn } from "../../src/residency/residencyTrainingSequence.ts";

const actor = { tenantId: "test-tenant", userId: "test-user" };
const orderId = "11111111-1111-4111-8111-111111111111";
const exerciseId = "exercise-one";
const startsAt = "2026-12-10T18:00:00Z";
const target = { exerciseId, date: "2026-12-10", startsAt: Date.parse(startsAt) };
const originalTarget = { kind: "GROUP_TRAINING", exerciseId, startsAt };
const operationId = "lk-subscription-abc123";

test("the return finds a persisted GROUP operation after registration makes checkout unavailable", () => {
  const component = readFileSync(new URL("../../src/components/group-schedule/GroupSchedulePage.tsx", import.meta.url), "utf8");
  assert.match(component, /isAuthenticated && returningWithResidency && residencyTrainingReference && selectedId && \(\s*<ReturnedResidencyTraining/);
  assert.match(component, /target=\{residencyTrainingEligible && !registrationLoading && !isRegistered/);
  const readback = { order: { orderId }, originalTarget, groupOperationId: operationId, activeSubscriptionId: null };
  assert.deepEqual(resolveTrainingReturn(readback, { reference: orderId, exerciseId, target: null }), { state: "receipt", operationId });
  assert.deepEqual(resolveTrainingReturn({ ...readback, groupOperationId: undefined }, { reference: orderId, exerciseId, target: null }), { state: "unavailable" });
  assert.deepEqual(resolveTrainingReturn(readback, { reference: orderId, exerciseId: "other", target }), { state: "unavailable" });
});

test("GROUP pilot admission grants only a training purchase and fences lifecycle recovery", async () => {
  const calls = [];
  let open = false;
  const policy = async () => open ? { allowed: true, canCreate: true } : { allowed: false, statusCode: 503 };
  const makeResult = () => ({ order: { orderId, recovery: { state: "NONE" } } });
  const api = createResidencyLifecycleApi({
    groupOnly: true, sequentialTraining: true, createPolicy: policy,
    pilotPolicy: async (_actor, { sequential }) => sequential ? policy() : { allowed: true, canCreate: false },
    createLifecycle: () => ({
      catalog: async () => ({ preview: true }),
      createOrder: async command => { calls.push(["create", command]); return makeResult(); },
      reconcile: async command => { calls.push(["reconcile", command]); return makeResult(); },
      cancel: async command => { calls.push(["cancel", command]); return makeResult(); },
    }),
  });
  const root = "/lk/residency/orders";
  const request = (method, path, body, returnTarget) => api.handle({
    method, path, actor, body,
    headers: { "idempotency-key": "group-first-test-key", "x-residency-return-target": returnTarget },
  });
  assert.equal((await request("POST", root, { mode: "NEW", selection: originalTarget }, "lk1training")).statusCode, 503);
  assert.deepEqual((await request("GET", "/lk/residency/catalog")).body, { preview: true });
  assert.equal((await request("GET", "/lk/residency/catalog", undefined, "lk1training")).statusCode, 503);
  assert.equal((await request("GET", root + "/" + orderId)).statusCode, 404);
  assert.equal((await request("GET", root + "/" + orderId + "/payment")).statusCode, 404);
  assert.equal((await request("GET", root + "?state=attempt")).statusCode, 400);
  open = true;
  assert.equal((await request("GET", "/lk/residency/pilot-access")).body.canCreate, false);
  assert.equal((await request("GET", "/lk/residency/pilot-access?purpose=sequential")).body.sequentialTraining, true);
  assert.equal((await request("GET", "/lk/residency/catalog", undefined, "lk1training")).statusCode, 200);
  assert.equal((await request("POST", root, { mode: "NEW" })).statusCode, 503);
  assert.equal((await request("POST", root, { mode: "NEW", selection: originalTarget }, "lk1game")).statusCode, 503);
  assert.equal((await request("POST", root, { mode: "RENEWAL", selection: originalTarget }, "lk1training")).statusCode, 503);
  assert.deepEqual(calls, []);
  assert.equal((await request("POST", root, { mode: "NEW", selection: originalTarget }, "lk1training")).statusCode, 200);
  open = false;
  assert.equal((await request("POST", root + "/" + orderId + "/reconcile", { eventId: "exact-recovery" })).statusCode, 200);
  assert.equal((await request("POST", root + "/" + orderId + "/cancel", {})).statusCode, 200);
  assert.deepEqual(calls.map(([action, command]) => [action, command.requireTrainingOrder]), [
    ["create", undefined], ["reconcile", true], ["cancel", true],
  ]);
});
