import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { createResidencyLifecycle, RESIDENCY_PRODUCT_ID } from "../../node-red/custom-nodes/residency-lifecycle-api/lib/residency-lifecycle.mjs";
import { createResidencyLifecycleApi } from "../../node-red/custom-nodes/residency-lifecycle-api/lib/residency-lifecycle-http.mjs";
import { createVivaCupResidencyPorts } from "../../node-red/custom-nodes/residency-lifecycle-api/lib/residency-lifecycle-provider.mjs";
import { createMongoResidencyLifecycleStore } from "../../node-red/custom-nodes/residency-lifecycle-api/lib/residency-lifecycle-store.mjs";
import nodeModule from "../../node-red/custom-nodes/residency-lifecycle-api/residency-lifecycle-node.cjs";

const actor = { tenantId: "iSkq6G", userId: "fixture-account" };
const clientId = "00000000-0000-4000-8000-000000000001";
const otherId = "00000000-0000-4000-8000-000000000002";
const rightId = "00000000-0000-4000-8000-000000000003";
const stationId = "00000000-0000-4000-8000-000000000004";
const roomId = "00000000-0000-4000-8000-000000000005";
const transactionId = "00000000-0000-4000-8000-000000000006";
const now = "2026-12-02T09:00:00.000Z";
const checkoutUrl = "https://lk.example/lk_new?phResidencyLifecycleReturn=1&phResidencyLifecycleTrainingReturn=1";
const selection = { kind: "GROUP_TRAINING", exerciseId: "fixture-training", startsAt: "2026-12-03T11:00:00.000Z" };
const body = { mode: "NEW", expectedTotalMinor: 79000, expectedProductId: RESIDENCY_PRODUCT_ID, selection };
const createHeaders = { "Idempotency-Key": "valid-training-key-0001", "X-Residency-Return-Target": "lk1training" };
const returnHeaders = { "X-Residency-Return-Target": "lk1training" };
const request = (method, path, body, headers, who = actor) => ({ method, path, body, headers, actor: who });

function setup() {
  const state = { providerOwner: clientId, now, payment: "PENDING", dispatched: 0, refreshed: 0, causalInstance: true,
    roomId, providerReads: [], activeRight: true, rows: new Map() };
  const store = {
    async findOrderByKey(tenantId, hash) {
      return structuredClone([...state.rows.values()].find(row => row.tenantId === tenantId && row.idempotencyKeyHash === hash));
    },
    async getOrder(tenantId, userId, orderId) {
      const row = state.rows.get(orderId);
      return row?.tenantId === tenantId && row.userId === userId ? structuredClone(row) : null;
    },
    async findUnresolvedOrder() { return null; },
    async listExpiredPending() { return []; },
    async insertOrder(order) { state.rows.set(order.orderId, structuredClone(order)); return { ok: true }; },
    async updateOrder(tenantId, orderId, revision, next) {
      const row = state.rows.get(orderId);
      if (row.tenantId !== tenantId || row.revision !== revision) return { ok: false };
      state.rows.set(orderId, structuredClone(next));
      return { ok: true };
    },
  };
  const active = { state: "ACTIVE", validFrom: now, validUntil: "2027-01-01T09:00:00.000Z" };
  function api({ feature = true, durableReturn = true } = {}) {
    const createLifecycle = () => {
      const ports = createVivaCupResidencyPorts({
        fetch: async (url, options) => {
          assert.equal(options.method, "GET");
          state.providerReads.push(url);
          const payload = url.endsWith("/profile") ? { id: state.providerOwner, phone: "+15550000000" }
            : { id: selection.exerciseId, timeFrom: "2026-12-03T14:00:00+03:00", startsAt: selection.startsAt,
              timeTo: "2026-12-03T15:00:00+03:00", studio: { id: stationId }, room: { id: state.roomId },
              direction: { id: 6233 }, type: { id: 605 }, ...state.override };
          return { status: 200, headers: { get: () => "application/json" }, async text() { return JSON.stringify(payload); } };
        },
        config: { vivaBaseUrl: "https://viva.example", cupBaseUrl: "https://cup.example",
          tenantKey: actor.tenantId, cupIntegrationToken: "fixture-token-value-not-for-real-usage", successUrl: "https://lk.example",
          failUrl: "https://lk.example" },
        actorToken: "fixture-actor-token", getAdminToken: () => "fixture", now: () => new Date(state.now),
      });
      return createResidencyLifecycle({
        clock: { now: () => Date.parse(state.now) }, ids: { orderId: () => randomUUID(), eventId: () => randomUUID() },
        sha256: value => createHash("sha256").update(value).digest("hex"), store,
        config: { trainingOriginalTarget: feature, requireOriginalForSequentialReturn: durableReturn,
          returnTargets: { widget: { successUrl: "https://lk.example" }, lk1training: { successUrl: checkoutUrl, failUrl: checkoutUrl } } },
        catalog: { async read() { return { productId: RESIDENCY_PRODUCT_ID, title: "test", termDays: 30, currency: "RUB", priceMinor: 79000, checkedAt: now }; } },
        status: { async read() { return { state: "NONE" }; } },
        discounts: { async quote() { return { discountLines: [], totalMinor: 79000 }; } },
        targets: ports.targets,
        payments: {
          async create({ orderId, successUrl, failUrl, requireCausalPayment }) {
            state.dispatched += 1;
            const row = state.rows.get(orderId);
            assert.ok(row, "order persisted before Viva POST");
            if (feature && row.returnTarget === "lk1training") {
              assert.deepEqual(row.originalTarget, { ...selection, stationId, roomId, durationMinutes: 60,
                providerClientId: clientId, directionId: 6233, typeId: 605 });
              assert.equal(requireCausalPayment, true);
              for (const redirect of [successUrl, failUrl]) {
                const target = new URL(redirect);
                assert.equal(target.searchParams.get("phResidencyOrder"), orderId);
                assert.ok(!target.search.includes(selection.exerciseId));
              }
            }
            return { status: "PENDING", providerTransactionId: transactionId, paymentUrl: "https://bank.example/fixture",
              amountMinor: 79000, expiresAt: "2026-12-02T09:20:00.000Z" };
          },
          async read(input) {
            if (feature) assert.equal(input.requireCausalPayment, true);
            return { status: state.payment, providerTransactionId: transactionId, amountMinor: 79000,
              paidAt: now, ...(state.paymentFacts || {}) };
          },
        },
        activation: {
          async findInstance(input) {
            if (feature) assert.equal(input.requireCausalBinding, true);
            return state.causalInstance ? { clientSubscriptionId: rightId, purchasedAt: now } : null;
          },
          async activate() { state.refreshed += 1; return active; },
          async readPaidRight() { return state.activeRight
            ? { ...active, proofExpiresAt: new Date(Date.parse(state.now) + 30000).toISOString() } : { state: "NOT_ACTIVE" }; },
        },
      });
    };
    return createResidencyLifecycleApi({ createLifecycle, sequentialTraining: true, createPolicy: async () => ({ allowed: true }) });
  }
  return { state, api };
}

const create = (api, payload = body, headers = createHeaders) => api.handle(request("POST", "/lk/residency/orders", payload, headers));
const read = (api, orderId, who = actor) => api.handle(request("GET", `/lk/residency/orders/${orderId}`, null, returnHeaders, who));
const reconcile = (api, orderId) => api.handle(request("POST", `/lk/residency/orders/${orderId}/reconcile`, {}, createHeaders));

test("durable original: persist before checkout, restart without browser key, recover only the exact issued right", async () => {
  const { state, api } = setup();
  const created = await create(api());
  assert.equal(created.statusCode, 200);
  const orderId = created.body.order.orderId;
  assert.equal(state.dispatched, 1);
  assert.equal((await read(api(), orderId)).body.activeSubscriptionId, null);
  assert.equal((await read(api(), orderId, { ...actor, userId: "other" })).statusCode, 404);
  assert.equal((await read(api(), orderId, { ...actor, tenantId: "wrong" })).statusCode, 404);
  state.providerOwner = otherId;
  assert.equal((await read(api(), orderId)).statusCode, 404);
  assert.equal((await create(api())).statusCode, 404);
  state.providerOwner = clientId;

  state.payment = "PAID";
  state.causalInstance = false;
  const waiting = await reconcile(api(), orderId);
  assert.equal(waiting.body.order.state, "PAID_ACTIVATION_PENDING");
  assert.equal((await read(api(), orderId)).body.activeSubscriptionId, null);
  state.causalInstance = true;
  const reconciled = await reconcile(api(), orderId);
  assert.equal(reconciled.body.order.state, "ACTIVE");
  const returned = await read(api(), orderId);
  assert.deepEqual(returned.body.originalTarget, selection);
  assert.equal(returned.body.activeSubscriptionId, rightId);
  assert.equal(returned.headers["Cache-Control"], "no-store");
  assert.equal(state.refreshed, 0);
  assert.equal(state.dispatched, 1);

  state.roomId = otherId;
  assert.equal((await read(api(), orderId)).body.activeSubscriptionId, null);
  state.roomId = roomId;
  state.activeRight = false;
  assert.equal((await read(api(), orderId)).body.activeSubscriptionId, null);
  state.activeRight = true;
  state.payment = "FAILED";
  assert.equal((await read(api(), orderId)).body.activeSubscriptionId, null);
  assert.equal(state.refreshed, 0);
  assert.equal(state.dispatched, 1);
});

test("durable original: replay keeps the old activity if the provider snapshot changes", async () => {
  const { api, state } = setup();
  const created = await create(api());
  assert.equal(created.statusCode, 200);
  state.override = { id: "different-exercise" };
  const replay = await create(api());
  assert.equal(replay.body.idempotentReplay, true);
  assert.equal(replay.body.order.orderId, created.body.order.orderId);
  for (const update of [{ exerciseId: "other" }, { startsAt: "2026-12-03T12:00:00.000Z" }]) {
    const conflict = await create(api(), { ...body, selection: { ...selection, ...update } });
    assert.equal(conflict.statusCode, 409);
    assert.equal(conflict.body.code, "RESIDENCY_IDEMPOTENCY_CONFLICT");
  }
  assert.equal(state.dispatched, 1);
});

test("durable original: forge, wrong category, ambiguous provider alias and absent target refuse before dispatch", async () => {
  const { api, state } = setup();
  for (const payload of [
    { ...body, selection: undefined }, { ...body, selection: { ...selection, providerClientId: otherId } },
    { ...body, selection: { ...selection, startsAt: "2026-12-03T12:00:00.000Z" } },
  ]) {
    const response = await create(api(), payload);
    assert.ok(response.statusCode === 400 || response.statusCode === 409);
  }
  for (const override of [{ type: { id: 839 } }, { exerciseId: "different" }, { studioId: otherId }, { isCancelled: true }]) {
    state.override = override;
    const response = await create(api());
    assert.equal(response.body.code, "RESIDENCY_ORIGINAL_TARGET_CHANGED");
  }
  assert.equal(state.dispatched, 0);
  assert.equal(state.rows.size, 0);
});

test("durable original: legacy order remains financially recoverable without target-specific admission", async () => {
  const { api, state } = setup();
  const created = await create(api({ feature: false }), { ...body, selection: undefined });
  assert.equal(created.statusCode, 200);
  const orderId = created.body.order.orderId;
  state.payment = "PAID";
  assert.equal((await reconcile(api({ feature: false }), orderId)).body.order.state, "ACTIVE");
  assert.equal((await read(api(), orderId)).statusCode, 404);
  const attempt = await api().handle(request("GET", "/lk/residency/orders?state=attempt", null, createHeaders));
  assert.equal(attempt.body.state, "ACTIVE");
  assert.equal(attempt.body.activeSubscriptionId, null);
  assert.equal(state.dispatched, 1);
});

test("durable original: config defaults OFF and Mongo revision CAS never rewrites ownership or original target", async () => {
  assert.equal(nodeModule.readConfig({ get: () => undefined }).trainingOriginalTarget, false);
  let captured;
  const store = createMongoResidencyLifecycleStore({ collection: {
    findOne() {}, find() {}, insertOne() {}, async updateOne(...args) { captured = args; return { acknowledged: true, matchedCount: 1 }; },
  } });
  await store.updateOrder(actor.tenantId, "order", 3, { originalTarget: {}, returnTarget: "other", requestHash: "x",
    userId: "other", payment: { status: "PAID" }, revision: 3 });
  assert.deepEqual(captured, [{ tenantId: actor.tenantId, orderId: "order", revision: 3 },
    { $set: { payment: { status: "PAID" } }, $inc: { revision: 1 } }]);
});
