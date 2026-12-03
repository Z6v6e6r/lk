import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";

import { createResidencyLifecycle, RESIDENCY_PRODUCT_ID } from "../../node-red/custom-nodes/residency-lifecycle-api/lib/residency-lifecycle.mjs";
import { createVivaCupResidencyPorts } from "../../node-red/custom-nodes/residency-lifecycle-api/lib/residency-lifecycle-provider.mjs";

const actor = { tenantId: "fixture-tenant", userId: "fixture-user" };
const firstInstance = "11111111-1111-4111-8111-111111111111";
const otherInstance = "22222222-2222-4222-8222-222222222222";
const transaction = "fixture-viva-paid-transaction";
const now = "2028-04-04T10:00:00.000Z";
const active = { state: "ACTIVE", validFrom: now, validUntil: "2028-05-04T10:00:00.000Z" };
const selection = { kind: "GROUP_TRAINING", exerciseId: "fixture-training", startsAt: "2028-04-05T13:00:00.000Z" };
const target = { ...selection, stationId: randomUUID(), roomId: randomUUID(), providerClientId: randomUUID(),
  directionId: 6233, typeId: 605, durationMinutes: 60 };

function fixture() {
  let stored;
  const state = { lookups: 0, writes: [], reads: [], selected: firstInstance, answer: active, readAnswer: active };
  const engine = createResidencyLifecycle({
    clock: { now: () => Date.parse(now) }, ids: { orderId: () => randomUUID(), eventId: () => randomUUID() },
    sha256: value => createHash("sha256").update(value).digest("hex"),
    config: { trainingOriginalTarget: true, requireOriginalForSequentialReturn: true, groupFirstCup: true,
      returnTargets: { lk1training: { successUrl: "https://lk.fixture.invalid/return", failUrl: "https://lk.fixture.invalid/return" } } },
    store: {
      async findOrderByKey() { return null; },
      async findUnresolvedOrder() { return null; },
      async listExpiredPending() { return []; },
      async getOrder() { return structuredClone(stored); },
      async insertOrder(order) { stored = structuredClone(order); return { ok: true }; },
      async updateOrder(_tenantId, _orderId, revision, next) {
        assert.equal(stored.revision, revision);
        stored = structuredClone(next);
        return { ok: true };
      },
    },
    catalog: { async read() { return { productId: RESIDENCY_PRODUCT_ID, termDays: 30, title: "Test", currency: "RUB",
      priceMinor: 79000, checkedAt: now }; } },
    status: { async read() { return { state: "NONE" }; } },
    discounts: { async quote() { return { discountLines: [], totalMinor: 79000 }; } },
    targets: { async owns() { return true; }, async resolveTraining() { return target; } },
    payments: {
      async create() { return { status: "PENDING", providerTransactionId: transaction, amountMinor: 79000,
        paymentUrl: "https://bank.fixture.invalid/checkout", expiresAt: "2028-04-04T10:15:00.000Z" }; },
      async read() { return { status: "PAID", providerTransactionId: transaction, amountMinor: 79000, paidAt: now }; },
    },
    activation: {
      async findInstance() { state.lookups++; return { clientSubscriptionId: state.selected, purchasedAt: now }; },
      async activate(input) {
        assert.equal(stored.activation.state, "IN_FLIGHT");
        assert.equal(stored.activation.clientSubscriptionId, input.clientSubscriptionId);
        assert.equal(input.providerTransactionId, transaction);
        assert.deepEqual(input.groupFirst, { orderId: stored.orderId, exerciseId: selection.exerciseId, paidAt: now });
        state.writes.push(input.clientSubscriptionId);
        if (state.answer instanceof Error) throw state.answer;
        return state.answer;
      },
      async read(input) {
        state.reads.push(input.clientSubscriptionId);
        if (state.readAnswer instanceof Error) throw state.readAnswer;
        return state.readAnswer;
      },
    },
  });
  return { state, stored: () => stored,
    create: () => engine.createOrder({ ...actor, idempotencyKey: "group-first-purchase", mode: "NEW",
      expectedTotalMinor: 79000, expectedProductId: RESIDENCY_PRODUCT_ID, selection, returnTarget: "lk1training" }),
    reconcile: eventId => engine.reconcile({ ...actor, orderId: stored.orderId, eventId, idempotencyKey: randomUUID() }),
  };
}

test("explicit pre-write admission refusal leaves the paid order retryable on the exact issued instance", async () => {
  const { state, create, reconcile, stored } = fixture();
  await create();
  state.answer = { state: "AWAITING_GROUP_ADMISSION", reason: "RESIDENCY_GROUP_FIRST_NOT_ADMITTED" };
  assert.equal((await reconcile("denied")).order.state, "PAID_ACTIVATION_PENDING");
  assert.equal(stored().activation.state, "PENDING");
  assert.equal(stored().activation.attempts, 0);
  state.selected = otherInstance;
  state.answer = active;
  assert.equal((await reconcile("mismatch")).order.state, "PAID_ACTIVATION_PENDING");
  assert.deepEqual(state.writes, [firstInstance]);
  state.selected = firstInstance;
  assert.equal((await reconcile("granted")).order.state, "ACTIVE");
  assert.deepEqual(state.writes, [firstInstance, firstInstance]);
});

test("lost CUP response never retargets the command after the provider's listing changes", async () => {
  const { state, create, reconcile, stored } = fixture();
  await create();
  state.answer = new Error("synthetic transport loss");
  state.readAnswer = new Error("no verified observation yet");
  assert.equal((await reconcile("unknown")).order.state, "PAID_ACTIVATION_PENDING");
  assert.equal(stored().activation.clientSubscriptionId, firstInstance);
  assert.equal(stored().activation.state, "UNKNOWN");
  state.selected = otherInstance;
  assert.equal((await reconcile("still-unknown")).order.state, "PAID_ACTIVATION_PENDING");
  assert.equal(state.lookups, 1);
  assert.deepEqual(state.writes, [firstInstance]);
  state.readAnswer = active;
  assert.equal((await reconcile("found-original")).order.state, "ACTIVE");
  assert.deepEqual(state.reads, [firstInstance, firstInstance]);
  assert.deepEqual(state.writes, [firstInstance]);
});

test("CUP disabled is a known pre-write refusal, while missing proof on reads stays unknown", async () => {
  const responses = [
    { status: 503, code: "RESIDENCY_SYNC_GROUP_FIRST_DISABLED" },
    { status: 503, code: "RESIDENCY_SYNC_GROUP_FIRST_CONTEXT_NOT_VERIFIED" },
  ];
  const paths = [];
  const ports = createVivaCupResidencyPorts({
    config: { vivaBaseUrl: "https://viva.fixture.invalid", cupBaseUrl: "https://cup.fixture.invalid/api", tenantKey: actor.tenantId,
      cupIntegrationToken: "fixture-token-".repeat(4), successUrl: "https://lk.fixture.invalid/ok",
      failUrl: "https://lk.fixture.invalid/fail", groupFirstCup: true },
    actorToken: "fixture", getAdminToken: () => assert.fail("CUP context should not call Viva from LK"),
    fetch: async url => {
      paths.push(new URL(url).pathname);
      const { status, code } = responses.shift();
      return new Response(JSON.stringify({ code }), { status, headers: { "Content-Type": "application/json" } });
    },
  });
  const input = { clientSubscriptionId: firstInstance, providerTransactionId: transaction,
    groupFirst: { orderId: randomUUID(), exerciseId: selection.exerciseId, paidAt: now } };
  assert.deepEqual(await ports.activation.activate(input),
    { state: "AWAITING_GROUP_ADMISSION", reason: "RESIDENCY_SYNC_GROUP_FIRST_DISABLED" });
  await assert.rejects(ports.activation.read(input), { code: "RESIDENCY_SYNC_GROUP_FIRST_CONTEXT_NOT_VERIFIED" });
  assert.deepEqual(paths, ["/api/internal/subscriptions/residency-group-first-activate",
    "/api/internal/subscriptions/residency-group-first-context"]);
});
