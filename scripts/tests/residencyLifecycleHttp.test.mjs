import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";

import {
  ORDER_STATES,
  RESIDENCY_PRODUCT_ID,
  RESIDENCY_STATES,
  createResidencyLifecycle,
} from "../../node-red/custom-nodes/residency-lifecycle-api/lib/residency-lifecycle.mjs";
import { createResidencyLifecycleApi } from "../../node-red/custom-nodes/residency-lifecycle-api/lib/residency-lifecycle-http.mjs";
import { createMongoResidencyLifecycleStore } from "../../node-red/custom-nodes/residency-lifecycle-api/lib/residency-lifecycle-store.mjs";
import { createVivaCupResidencyPorts } from "../../node-red/custom-nodes/residency-lifecycle-api/lib/residency-lifecycle-provider.mjs";

const TENANT = "iSkq6G";
const USER = "user-1";
const KEY = "idem-key-0000000001";
const KEY2 = "idem-key-0000000002";
const CLIENT = "00000000-0000-4000-8000-000000000001";
const SUB = "00000000-0000-4000-8000-000000000002";
const TXN = "00000000-0000-4000-8000-000000000003";
const NOW = new Date("2026-11-18T09:00:00.000Z");
const CONFIG = {
  vivaBaseUrl: "https://api.vivacrm.ru",
  cupBaseUrl: "https://cup.example/api",
  tenantKey: TENANT,
  productId: RESIDENCY_PRODUCT_ID,
  cupIntegrationToken: "t".repeat(40),
  successUrl: "https://lk2.padlhub.su/user/api/v1/subscription-payment-return",
  failUrl: "https://lk2.padlhub.su/user/api/v1/subscription-payment-return",
};

function memoryStore() {
  const orders = new Map();
  return {
    orders,
    async findOrderByKey(tenantId, keyHash) {
      return [...orders.values()].find((o) => o.tenantId === tenantId && o.idempotencyKeyHash === keyHash) || null;
    },
    async insertOrder(order) {
      if ([...orders.values()].some((o) => o.orderId === order.orderId || (o.tenantId === order.tenantId && o.idempotencyKeyHash === order.idempotencyKeyHash))) return { ok: false };
      if (order.activeSlot === 1 && [...orders.values()].some((o) => o.tenantId === order.tenantId && o.userId === order.userId && o.activeSlot === 1)) return { ok: false };
      orders.set(order.orderId, structuredClone(order));
      return { ok: true };
    },
    async getOrder(tenantId, userId, orderId) {
      const row = orders.get(orderId);
      return row && row.tenantId === tenantId && row.userId === userId ? structuredClone(row) : null;
    },
    async updateOrder(tenantId, orderId, expectedRevision, next) {
      const row = orders.get(orderId);
      if (!row || row.tenantId !== tenantId || row.revision !== expectedRevision) return { ok: false };
      orders.set(orderId, structuredClone(next));
      return { ok: true };
    },
    async findUnresolvedOrder(tenantId, userId) {
      return [...orders.values()].find((o) => o.tenantId === tenantId && o.userId === userId
        && ["PENDING_PAYMENT", "PAID", "PAID_ACTIVATION_PENDING", "ACTIVATION_FAILED", "PAID_REQUIRES_REVIEW"].includes(o.state)) || null;
    },
    async listUnresolvedOrders(tenantId, userId, limit) {
      return [...orders.values()].filter((o) => o.tenantId === tenantId && o.userId === userId
        && ["PENDING_PAYMENT", "PAID", "PAID_ACTIVATION_PENDING", "ACTIVATION_FAILED", "PAID_REQUIRES_REVIEW"].includes(o.state)).slice(0, limit);
    },
    async listRecentOrders(tenantId, userId, sinceIso, limit) {
      return [...orders.values()].filter((o) => o.tenantId === tenantId && o.userId === userId
        && o.updatedAt >= sinceIso)
        .sort((left, right) => (left.updatedAt < right.updatedAt ? 1 : -1))
        .slice(0, limit)
        .map((o) => structuredClone(o));
    },
    async listExpiredPending() { return []; },
  };
}

function response(body, status = 200) {
  return { status, headers: { get: () => "application/json" }, async text() { return JSON.stringify(body); } };
}

function harness(engineConfig, createPolicy = () => ({ allowed: true }), options = {}) {
  const state = { paid: false, failed: false, subscription: null, createCalls: 0, activationCalls: 0, cupCalls: 0,
    now: NOW.getTime(), lastCreateBody: null, paymentDate: "2026-11-18T09:05:00.000Z", providerAmount: 79000, createReply: null };
  const fetchImpl = async (url) => {
    if (url.endsWith("/profile")) return response({ id: CLIENT, phone: "+15550000000" });
    if (url.includes("/products/subscriptions/")) return response({ id: RESIDENCY_PRODUCT_ID, title: "Резидентство ПадлхАБ",
      cost: 79000, discountPrice: 79000, validityDays: 30, visits: 30, activationDays: 0, type: "GROUP", variant: "BY_VISITS",
      appliesTo: "BOOKING", hasStudioLimitation: false, hasDirectionLimitation: false, hasTypeLimitation: true,
      availableTypes: [{ id: 2572 }], hasDayLimitation: false, hasTimeRangeLimitation: false, hasDayTimeLimitation: false });
    if (url.endsWith("/transactions") && !url.includes("/api/v1/transactions/")) {
      state.createCalls += 1;
      state.lastCreateBody = JSON.parse(arguments[1]?.body || "null");
      return response(state.createReply ?? { id: TXN, paymentUrl: "https://bank.example/pay/1", toPay: 79000, paymentDueDate: "2026-11-18T09:20:00.000Z" });
    }
    if (url.includes("/api/v1/transactions/")) {
      return response({ id: TXN, status: state.failed ? "CANCELLED" : state.paid ? "PAID" : "UNPAID", toPay: state.providerAmount,
        paymentDate: state.paymentDate, client: { id: CLIENT },
        products: [{ id: RESIDENCY_PRODUCT_ID, type: "SUBSCRIPTION", count: 1 }],
        refundSum: 0, transactionRefunds: [], cardPaymentInfo: { paymentUrl: "https://bank.example/pay/1" },
        paymentDueDate: "2026-11-18T09:20:00.000Z" });
    }
    if (url.includes("/subscriptions?")) return response(Array.isArray(state.subscription) ? state.subscription
      : state.subscription ? [state.subscription] : []);
    if (url.includes("/residency-booking-refresh") || url.includes("/residency-booking-context")) {
      state.cupCalls += 1;
      if (url.includes("refresh")) state.activationCalls += 1;
      return response({ providerProductId: RESIDENCY_PRODUCT_ID, purchasedAt: "2026-11-18T09:05:00.000Z",
        observedAt: "2026-11-18T09:06:00.000Z",
        context: { instance: { state: "ACTIVE", activeFrom: "2026-11-18T09:05:00.000Z", activeTo: "2026-12-18T09:05:00.000Z" } } });
    }
    return response({ code: "UNEXPECTED" }, 404);
  };
  const store = memoryStore();
  const createLifecycle = (actor) => {
    const ports = createVivaCupResidencyPorts({ fetch: fetchImpl, config: CONFIG, clock: { now: () => state.now },
      actorToken: actor.actorToken, getAdminToken: () => "s".repeat(32), now: () => new Date(state.now) });
    return createResidencyLifecycle({
      clock: { now: () => state.now },
      config: engineConfig,
      ids: { orderId: (tenantId, keyHash) => "00000000-0000-4000-8000-" + crypto.createHash("sha256").update(tenantId + keyHash).digest("hex").slice(0, 12), eventId: () => "event" },
      sha256: (value) => crypto.createHash("sha256").update(value).digest("hex"),
      store,
      catalog: ports.catalog,
      payments: ports.payments,
      activation: ports.activation,
      status: ports.status,
      discounts: { async quote({ baseAmountMinor }) { return { discountLines: [], totalMinor: baseAmountMinor }; } },
    });
  };
  const api = createResidencyLifecycleApi({ createLifecycle, createPolicy, ...options });
  return { api, state, store, createLifecycle };
}

const actor = { tenantId: TENANT, userId: USER, actorToken: "u".repeat(32) };
const req = (method, path, body, headers = {}, who = actor) => ({ method, path, body, actor: who, headers });

test("auth, routing, idempotency and body limits are closed", async () => {
  const { api } = harness();
  assert.equal((await api.handle({ method: "OPTIONS", path: "/lk/residency/orders" })).statusCode, 204);
  assert.equal((await api.handle(req("GET", "/lk/residency/catalog", undefined, {}, null))).statusCode, 401);
  assert.equal((await api.handle(req("GET", "/lk/residency/unknown"))).statusCode, 404);
  const noKey = await api.handle(req("POST", "/lk/residency/orders", {}, {}));
  assert.equal(noKey.statusCode, 400);
  assert.equal(noKey.body.code, "RESIDENCY_IDEMPOTENCY_KEY_REQUIRED");
  const badField = await api.handle(req("POST", "/lk/residency/orders", { extra: 1 }, { "Idempotency-Key": KEY }));
  assert.equal(badField.statusCode, 400);
  const tooLarge = await api.handle(req("POST", "/lk/residency/orders", "x".repeat(17 * 1024), { "Idempotency-Key": KEY, "Content-Type": "application/json" }));
  assert.equal(tooLarge.statusCode, 413);
  const wrongType = await api.handle(req("POST", "/lk/residency/orders", "{}", { "Idempotency-Key": KEY, "Content-Type": "text/plain" }));
  assert.equal(wrongType.statusCode, 415);
});

test("full user journey: catalog -> checkout -> payment -> CUP activation -> status -> renewal", async () => {
  const { api, state } = harness();
  const catalog = await api.handle(req("GET", "/lk/residency/catalog"));
  assert.equal(catalog.statusCode, 200);
  assert.equal(catalog.body.product.priceMinor, 79000);

  const none = await api.handle(req("GET", "/lk/residency/status"));
  assert.equal(none.body.state, RESIDENCY_STATES.NONE);

  const created = await api.handle(req("POST", "/lk/residency/orders", { mode: "NEW", expectedTotalMinor: 79000 }, { "Idempotency-Key": KEY, "X-Correlation-ID": "corr-12345678" }));
  assert.equal(created.statusCode, 200);
  assert.equal(created.body.order.state, ORDER_STATES.PENDING_PAYMENT);
  assert.equal(created.body.order.payment.paymentUrl, "https://bank.example/pay/1");
  assert.equal(created.headers["X-Correlation-ID"], "corr-12345678");

  const replay = await api.handle(req("POST", "/lk/residency/orders", { mode: "NEW", expectedTotalMinor: 79000 }, { "Idempotency-Key": KEY }));
  assert.equal(replay.body.idempotentReplay, true);
  assert.equal(state.createCalls, 1);

  const pending = await api.handle(req("POST", "/lk/residency/orders/" + created.body.order.orderId + "/reconcile", { eventId: "evt-1" }, { "Idempotency-Key": KEY2 }));
  assert.equal(pending.body.order.state, ORDER_STATES.PENDING_PAYMENT);
  assert.equal(state.activationCalls, 0);

  state.paid = true;
  state.subscription = { subscriptionId: SUB, productId: RESIDENCY_PRODUCT_ID, clientId: CLIENT, status: "ACTIVE",
    purchaseDate: "2026-11-18T09:05:00.000Z", activationDate: "2026-11-18T09:05:00.000Z" };
  const paid = await api.handle(req("POST", "/lk/residency/orders/" + created.body.order.orderId + "/reconcile", { eventId: "evt-2" }, { "Idempotency-Key": KEY2 }));
  assert.equal(paid.statusCode, 200);
  assert.equal(paid.body.order.state, ORDER_STATES.ACTIVE);
  assert.equal(paid.body.order.residency.validUntil, "2026-12-18T09:05:00.000Z");
  assert.equal(state.activationCalls, 1);

  const duplicate = await api.handle(req("POST", "/lk/residency/orders/" + created.body.order.orderId + "/reconcile", { eventId: "evt-2" }, { "Idempotency-Key": KEY2 }));
  assert.equal(duplicate.body.idempotentReplay, true);
  assert.equal(duplicate.body.order.state, ORDER_STATES.ACTIVE);
  assert.equal(state.activationCalls, 1);

  const status = await api.handle(req("GET", "/lk/residency/status"));
  assert.equal(status.body.state, RESIDENCY_STATES.ACTIVE);
  assert.equal(status.body.validUntil, "2026-12-18T09:05:00.000Z");

  // CUP restarts the window at the new paymentDate, so an early renewal is refused
  // before any provider POST and the catalog explains when it becomes available.
  const tooEarly = await api.handle(req("POST", "/lk/residency/orders", { mode: "RENEWAL", expectedTotalMinor: 79000 }, { "Idempotency-Key": KEY2 + "e" }));
  assert.equal(tooEarly.statusCode, 409);
  assert.equal(tooEarly.body.code, "RESIDENCY_RENEWAL_TOO_EARLY");
  assert.equal(tooEarly.body.details.eligibleAt, "2026-12-18T09:05:00.000Z");
  assert.equal(state.createCalls, 1);
  const catalogBeforePayment = await api.handle(req("GET", "/lk/residency/catalog"));
  assert.equal(catalogBeforePayment.body.renewal.eligible, false);
  assert.equal(catalogBeforePayment.body.renewal.reason, "REMAINING_DAYS_NOT_TRANSFERABLE");
  assert.equal(catalogBeforePayment.body.renewal.eligibleAt, "2026-12-18T09:05:00.000Z");

  state.now = Date.parse("2026-12-18T09:05:00.000Z");
  const renewed = await api.handle(req("POST", "/lk/residency/orders", { mode: "RENEWAL", expectedTotalMinor: 79000 }, { "Idempotency-Key": KEY2 + "r" }));
  assert.equal(renewed.statusCode, 200);
  assert.equal(renewed.body.order.mode, "RENEWAL");
  assert.equal(renewed.body.order.state, ORDER_STATES.PENDING_PAYMENT);
  assert.equal(renewed.body.order.renewal.baseValidUntil, "2026-12-18T09:05:00.000Z");
});

test("order, unresolved and payment GETs are read-only and never activate", async () => {
  const { api, state, store } = harness();
  const created = await api.handle(req("POST", "/lk/residency/orders", { expectedTotalMinor: 79000 }, { "Idempotency-Key": KEY }));
  const orderId = created.body.order.orderId;
  const before = structuredClone(store.orders.get(orderId));
  state.paid = true;
  state.subscription = { subscriptionId: SUB, productId: RESIDENCY_PRODUCT_ID, clientId: CLIENT, status: "ACTIVE",
    purchaseDate: "2026-11-18T09:05:00.000Z", activationDate: "2026-11-18T09:05:00.000Z" };
  state.now = Date.parse("2026-11-18T09:30:00.000Z");

  const read = await api.handle(req("GET", "/lk/residency/orders/" + orderId));
  const listed = await api.handle(req("GET", "/lk/residency/orders?state=unresolved"));
  const payment = await api.handle(req("GET", "/lk/residency/orders/" + orderId + "/payment"));

  assert.deepEqual(store.orders.get(orderId), before);
  assert.equal(read.body.state, ORDER_STATES.PENDING_PAYMENT);
  assert.equal(read.body.payment.status, "PENDING");
  assert.equal(listed.body.count, 1);
  assert.equal(listed.body.orders[0].state, ORDER_STATES.PENDING_PAYMENT);
  assert.equal(payment.body.state, ORDER_STATES.PENDING_PAYMENT);
  assert.equal(payment.body.paymentStatus, "PENDING");
  assert.equal(payment.body.paymentUrl, "https://bank.example/pay/1");
  assert.equal(state.activationCalls, 0);
  assert.equal(state.cupCalls, 0);
});

test("personal pilot gate denies creation before any order, provider call or idempotency lookup", async () => {
  const denied = harness(undefined, ({ tenantId, userId }) => tenantId === TENANT && userId === "pilot-user"
    ? { allowed: true } : { allowed: false, statusCode: 403, code: "RESIDENCY_CREATE_NOT_ALLOWED", message: "not allowed" });
  const refused = await denied.api.handle(req("POST", "/lk/residency/orders", { mode: "NEW", expectedTotalMinor: 79000 },
    { "Idempotency-Key": KEY }, { tenantId: TENANT, userId: "ordinary-user", actorToken: "u".repeat(32) }));
  assert.equal(refused.statusCode, 403);
  assert.equal(refused.body.code, "RESIDENCY_CREATE_NOT_ALLOWED");
  assert.equal(denied.state.createCalls, 0);

  // A body/query/localStorage-style switch is not an identity: the denied actor gets the
  // gate before parsing, and even an allowed actor cannot make "test" a create parameter.
  const bodySwitchDenied = await denied.api.handle(req("POST", "/lk/residency/orders",
    { mode: "NEW", expectedTotalMinor: 79000, test: true }, { "Idempotency-Key": KEY },
    { tenantId: TENANT, userId: "ordinary-user", actorToken: "u".repeat(32) }));
  assert.equal(bodySwitchDenied.statusCode, 403);
  const bodySwitchAllowed = await denied.api.handle(req("POST", "/lk/residency/orders",
    { mode: "NEW", expectedTotalMinor: 79000, test: true }, { "Idempotency-Key": KEY },
    { tenantId: TENANT, userId: "pilot-user", actorToken: "u".repeat(32) }));
  assert.equal(bodySwitchAllowed.statusCode, 400);
  assert.equal(bodySwitchAllowed.body.code, "RESIDENCY_REQUEST_INVALID");

  const allowed = await denied.api.handle(req("POST", "/lk/residency/orders", { mode: "NEW", expectedTotalMinor: 79000 },
    { "Idempotency-Key": KEY }, { tenantId: TENANT, userId: "pilot-user", actorToken: "u".repeat(32) }));
  assert.equal(allowed.statusCode, 200);
  assert.equal(denied.state.createCalls, 1);
});

test("stopping the pilot keeps existing order reads, reconcile and activation available", async () => {
  let createEnabled = true;
  const policy = ({ tenantId, userId }) => !createEnabled
    ? { allowed: false, statusCode: 503, code: "RESIDENCY_ORDERS_DISABLED", message: "disabled" }
    : tenantId === TENANT && userId === "pilot-user"
      ? { allowed: true }
      : { allowed: false, statusCode: 403, code: "RESIDENCY_CREATE_NOT_ALLOWED", message: "not allowed" };
  const { api, state } = harness(undefined, policy);
  const pilotActor = { tenantId: TENANT, userId: "pilot-user", actorToken: "u".repeat(32) };
  const created = await api.handle(req("POST", "/lk/residency/orders", { mode: "NEW", expectedTotalMinor: 79000 },
    { "Idempotency-Key": KEY }, pilotActor));
  assert.equal(created.statusCode, 200);
  const orderId = created.body.order.orderId;

  createEnabled = false;
  const replay = await api.handle(req("POST", "/lk/residency/orders", { mode: "NEW", expectedTotalMinor: 79000 },
    { "Idempotency-Key": KEY }, pilotActor));
  assert.equal(replay.statusCode, 503);
  assert.equal(replay.body.code, "RESIDENCY_ORDERS_DISABLED");
  assert.equal(state.createCalls, 1);

  // The started order keeps its identity and handler: unresolved lookup, payment link,
  // reconcile and later activation are not blocked by the stopped create switch.
  const unresolved = await api.handle(req("GET", "/lk/residency/orders?state=unresolved", undefined, {}, pilotActor));
  assert.equal(unresolved.statusCode, 200);
  assert.equal(unresolved.body.count, 1);
  assert.equal(unresolved.body.orders[0].orderId, orderId);
  const payment = await api.handle(req("GET", "/lk/residency/orders/" + orderId + "/payment", undefined, {}, pilotActor));
  assert.equal(payment.statusCode, 200);
  assert.equal(payment.body.paymentUrl, "https://bank.example/pay/1");

  state.paid = true;
  state.subscription = { subscriptionId: SUB, productId: RESIDENCY_PRODUCT_ID, clientId: CLIENT, status: "ACTIVE",
    purchaseDate: "2026-11-18T09:05:00.000Z", activationDate: "2026-11-18T09:05:00.000Z" };
  const activated = await api.handle(req("POST", "/lk/residency/orders/" + orderId + "/reconcile", { eventId: "evt-after-stop" },
    { "Idempotency-Key": KEY2 }, pilotActor));
  assert.equal(activated.statusCode, 200);
  assert.equal(activated.body.order.state, ORDER_STATES.ACTIVE);
  assert.equal(state.activationCalls, 1);
});

test("missing create policy is a closed gate, not an implicit allow", async () => {
  const api = createResidencyLifecycleApi({ createLifecycle: () => ({ async catalog() { return {}; } }) });
  const result = await api.handle(req("POST", "/lk/residency/orders", { expectedTotalMinor: 79000 }, { "Idempotency-Key": KEY }));
  assert.equal(result.statusCode, 503);
  assert.equal(result.body.code, "RESIDENCY_CREATE_POLICY_INVALID");
});

test("public capability discovery is limited to enabled sequential scenarios", async () => {
  const createApi = (capabilities) => createResidencyLifecycleApi({
    createLifecycle: () => assert.fail("Discovery must not open the lifecycle"),
    pilotPolicy: (_actor, { sequential }) => sequential
      ? { allowed: true, canCreate: true }
      : { allowed: false, statusCode: 403 },
    ...capabilities,
  });
  const request = "/lk/residency/pilot-access?purpose=sequential";
  const configured = createApi({ sequentialGames: true, sequentialJoinOnly: true });
  const enabled = await configured.handle(req("GET", request));
  assert.deepEqual(enabled.body, { schemaVersion: 1, canCreate: true, sequentialGames: true, sequentialJoinOnly: true });
  assert.equal((await configured.handle(req("GET", "/lk/residency/pilot-access"))).statusCode, 403);
  assert.equal((await configured.handle(req("GET", request + "&purpose=sequential"))).statusCode, 403);
  assert.equal((await createApi({}).handle(req("GET", request))).statusCode, 403);
});

test("pilot discovery is authenticated, uncached and independent of order recovery", async () => {
  let policyCalls = 0;
  let lifecycleCalls = 0;
  let open = true;
  const api = createResidencyLifecycleApi({
    async pilotPolicy(actor) {
      policyCalls += 1;
      if (actor.userId !== USER) return { allowed: false, statusCode: 403 };
      if (!open) return { allowed: false, statusCode: 503, code: "RESIDENCY_PILOT_CLOSED" };
      return { allowed: true, canCreate: false };
    },
    createLifecycle() {
      lifecycleCalls += 1;
      return { async listOrders() { return { schemaVersion: 1, count: 0, orders: [] }; } };
    },
  });
  const lookup = req("GET", "/lk/residency/pilot-access");
  assert.equal((await api.handle({ ...lookup, actor: null })).statusCode, 401);
  assert.equal(policyCalls, 0);
  assert.equal((await api.handle({ ...lookup, actor: { ...lookup.actor, userId: "another-player" } })).statusCode, 403);
  const granted = await api.handle(lookup);
  assert.equal(granted.statusCode, 200);
  assert.equal(granted.headers["Cache-Control"], "no-store");
  assert.deepEqual(granted.body, { schemaVersion: 1, canCreate: false });
  open = false;
  const closed = await api.handle(lookup);
  assert.equal(closed.statusCode, 503);
  assert.equal(closed.body.code, "RESIDENCY_PILOT_CLOSED");
  assert.equal(lifecycleCalls, 0);
  assert.equal((await api.handle(req("GET", "/lk/residency/orders?state=unresolved"))).statusCode, 200);
  assert.equal(lifecycleCalls, 1);
});

test("preview-only gates every read and excludes all order and payment actions", async () => {
  let closed = false;
  let lifecycleCalls = 0;
  const api = createResidencyLifecycleApi({
    previewOnly: true,
    createPolicy: () => assert.fail("Preview must not call the order policy"),
    pilotPolicy(actor) {
      if (actor.userId !== USER) return { allowed: false, statusCode: 403 };
      if (closed) return { allowed: false, statusCode: 503, code: "RESIDENCY_PILOT_CLOSED" };
      return { allowed: true, canCreate: true };
    },
    createLifecycle() {
      lifecycleCalls++;
      return {
        async catalog() { return {}; },
        async status() { return {}; },
        async listOrders() { return { orders: [], count: 0 }; },
      };
    },
  });
  const base = "/lk/residency/";
  const reads = ["pilot-access", "catalog", "status", "orders?state=unresolved"];
  for (const path of reads) {
    const lookup = req("GET", base + path);
    assert.equal((await api.handle({ ...lookup, actor: null })).statusCode, 401);
    assert.equal((await api.handle({ ...lookup, actor: { ...lookup.actor, userId: "other" } })).statusCode, 403);
  }
  const order = base + "orders/00000000-0000-4000-8000-000000000001";
  for (const [method, path, status] of [
    ["POST", base + "orders", 503],
    ["GET", order, 404],
    ["GET", order + "/payment", 404],
    ["POST", order + "/reconcile", 404],
    ["POST", order + "/cancel", 404],
  ]) {
    assert.equal((await api.handle(req(method, path, {}, { "Idempotency-Key": KEY }))).statusCode, status);
  }
  assert.equal(lifecycleCalls, 0);
  const access = await api.handle(req("GET", base + "pilot-access"));
  assert.deepEqual(access.body, { schemaVersion: 1, canCreate: false });
  for (const path of reads.slice(1)) {
    assert.equal((await api.handle(req("GET", base + path))).statusCode, 200);
  }
  closed = true;
  for (const path of reads) {
    const denied = await api.handle(req("GET", base + path));
    assert.equal(denied.statusCode, 503);
    assert.equal(denied.body.code, "RESIDENCY_PILOT_CLOSED");
  }
  assert.equal(lifecycleCalls, 3);
});

test("provider errors keep their stable status and code without leaking a body", async () => {
  const api = createResidencyLifecycleApi({ createPolicy: () => ({ allowed: true }), createLifecycle: () => ({ async catalog() {
    const error = new Error("upstream text with private data");
    error.code = "RESIDENCY_UPSTREAM_TIMEOUT";
    error.statusCode = 504;
    throw error;
  } }) });
  const result = await api.handle(req("GET", "/lk/residency/catalog"));
  assert.equal(result.statusCode, 504);
  assert.equal(result.body.code, "RESIDENCY_UPSTREAM_TIMEOUT");
  assert.ok(!JSON.stringify(result.body).includes("private data"));
});

test("a failed provider payment is terminal and visible through the order endpoint", async () => {
  const { api, state } = harness();
  const created = await api.handle(req("POST", "/lk/residency/orders", { expectedTotalMinor: 79000 }, { "Idempotency-Key": KEY }));
  state.failed = true;
  const result = await api.handle(req("POST", "/lk/residency/orders/" + created.body.order.orderId + "/reconcile", { eventId: "evt-failed" }, { "Idempotency-Key": KEY2 }));
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.order.state, ORDER_STATES.PAYMENT_FAILED);
  assert.equal(state.activationCalls, 0);
  const read = await api.handle(req("GET", "/lk/residency/orders/" + created.body.order.orderId));
  assert.equal(read.body.state, ORDER_STATES.PAYMENT_FAILED);
  assert.equal(read.body.payment.paymentUrl, null);
});

test("training return recovers a lost checkout acknowledgement by owned key through paid activation", async () => {
  const target = { successUrl: CONFIG.successUrl, failUrl: CONFIG.failUrl };
  const { api, state, store } = harness({ returnTargets: { widget: target, lk1training: target } },
    () => ({ allowed: true }), { sequentialTraining: true, pilotPolicy: () => ({ allowed: true, canCreate: true }) });
  const headers = { "Idempotency-Key": KEY, "X-Residency-Return-Target": "lk1training" };
  const lookup = (key = KEY, who = actor) =>
    api.handle(req("GET", "/lk/residency/orders?state=attempt", undefined, { "Idempotency-Key": key }, who));
  const consent = { mode: "NEW", expectedTotalMinor: 79000, expectedProductId: RESIDENCY_PRODUCT_ID };
  assert.equal((await api.handle(req("GET", "/lk/residency/pilot-access"))).body.sequentialTraining, true);
  assert.equal((await lookup()).statusCode, 404);
  assert.equal(state.createCalls, 0);
  // Drop the create response. All following browser recovery reads use the original key.
  assert.equal((await api.handle(req("POST", "/lk/residency/orders", consent, headers))).statusCode, 200);
  const pending = await lookup();
  assert.equal(pending.body.state, ORDER_STATES.PENDING_PAYMENT);
  assert.equal(pending.body.activeSubscriptionId, null);
  const orderId = pending.body.orderId;
  assert.equal((await lookup(KEY2)).statusCode, 404);
  assert.equal((await lookup(KEY, { ...actor, userId: "another-user" })).statusCode, 404);
  assert.equal((await lookup(KEY, { ...actor, tenantId: "foreign-tenant" })).statusCode, 404);
  assert.deepEqual(store.orders.get(orderId).revision, pending.body.revision);
  state.paid = true;
  state.now = Date.parse("2026-11-18T09:06:00.000Z");
  const verify = eventId => api.handle(req("POST", "/lk/residency/orders/" + orderId + "/reconcile",
    { eventId }, { "Idempotency-Key": KEY2 + eventId }));
  await verify("training-first-check");
  const activationPending = await lookup();
  assert.equal(activationPending.body.state, ORDER_STATES.ACTIVATION_PENDING);
  assert.equal(activationPending.body.payment.status, "PAID");
  assert.equal(activationPending.body.activeSubscriptionId, null);
  assert.equal(activationPending.body.payment.paymentUrl, null);
  state.subscription = { subscriptionId: SUB, productId: RESIDENCY_PRODUCT_ID, clientId: CLIENT, status: "ACTIVE",
    purchaseDate: "2026-11-18T09:05:00.000Z", activationDate: "2026-11-18T09:05:00.000Z" };
  await verify("training-next-check");
  const active = await lookup();
  assert.equal(active.body.state, ORDER_STATES.ACTIVE);
  assert.equal(active.body.orderId, orderId);
  assert.equal(active.body.activeSubscriptionId, SUB);
  assert.equal((await api.handle(req("GET", "/lk/residency/orders?state=unresolved"))).body.count, 0);
  assert.equal((await api.handle(req("GET", "/lk/residency/orders/" + orderId))).body.activeSubscriptionId, undefined);
  assert.equal(state.createCalls, 1);
});

test("training capability and order lookup stay closed outside the dedicated checkout", async () => {
  const { api, state } = harness();
  const consent = { mode: "NEW", expectedTotalMinor: 79000, expectedProductId: RESIDENCY_PRODUCT_ID };
  const headers = { "Idempotency-Key": KEY };
  const refused = await api.handle(req("POST", "/lk/residency/orders", consent,
    { ...headers, "X-Residency-Return-Target": "lk1training" }));
  assert.equal(refused.statusCode, 503);
  assert.equal(state.createCalls, 0);
  assert.equal((await api.handle(req("POST", "/lk/residency/orders", consent, headers))).statusCode, 200);
  assert.equal((await api.handle(req("GET", "/lk/residency/orders?state=attempt", undefined, headers))).statusCode, 404);
  assert.equal((await api.handle(req("GET", "/lk/residency/orders?state=attempt", undefined))).statusCode, 400);
  assert.equal(state.createCalls, 1);
});

test("game sequence HTTP only admits the configured pilot and recovers the original actor's payment", async () => {
  const target = { successUrl: CONFIG.successUrl, failUrl: CONFIG.failUrl };
  const config = { returnTargets: { widget: target, lk1training: target, lk1game: target } };
  const allow = () => ({ allowed: true, canCreate: true });
  const { api, state, createLifecycle } = harness(config, allow, { pilotPolicy: allow, sequentialTraining: true, sequentialGames: true });
  const closed = harness(config, allow, { pilotPolicy: allow });
  const consent = { mode: "NEW", expectedTotalMinor: 79000, expectedProductId: RESIDENCY_PRODUCT_ID };
  const headers = { "Idempotency-Key": KEY, "X-Residency-Return-Target": "lk1game" };
  const create = (server, requestHeaders = headers) => server.handle(req("POST", "/lk/residency/orders", consent, requestHeaders));
  const read = (requestHeaders = headers, who = actor) => api.handle(req("GET", "/lk/residency/orders?state=attempt", undefined, requestHeaders, who));
  assert.equal((await closed.api.handle(req("GET", "/lk/residency/pilot-access"))).body.sequentialGames, undefined);
  assert.equal((await create(closed.api)).body.code, "RESIDENCY_ORDERS_DISABLED");
  assert.equal(closed.state.createCalls, 0);
  assert.equal((await api.handle(req("GET", "/lk/residency/pilot-access"))).body.sequentialGames, true);

  // Simulate a dropped create response and another submission with the original key.
  await create(api);
  const pending = await read();
  const orderId = pending.body.orderId;
  assert.equal(pending.body.state, ORDER_STATES.PENDING_PAYMENT);
  assert.equal(pending.body.activeSubscriptionId, null);
  assert.equal((await create(api)).body.order.orderId, orderId);
  assert.equal((await create(api, { ...headers, "X-Residency-Return-Target": "lk1training" })).body.code, "RESIDENCY_IDEMPOTENCY_CONFLICT");
  assert.equal((await read({ "Idempotency-Key": KEY })).statusCode, 404);
  assert.equal((await read(headers, { ...actor, userId: "another-user" })).statusCode, 404);
  assert.equal((await read({ ...headers, "Idempotency-Key": KEY2 })).statusCode, 404);
  assert.equal(state.createCalls, 1);

  state.paid = true;
  state.now = Date.parse("2026-11-18T09:21:00.000Z");
  const reconcile = eventId => api.handle(req("POST", `/lk/residency/orders/${orderId}/reconcile`,
    { eventId }, { "Idempotency-Key": KEY2 + eventId }));
  state.paymentDate = "2026-11-18T08:00:00.000Z";
  await createLifecycle(actor).sweepExpired({ tenantId: actor.tenantId });
  await reconcile("game-predates");
  assert.equal((await read()).body.state, ORDER_STATES.PENDING_PAYMENT);
  assert.equal(state.activationCalls, 0);
  state.paymentDate = "2026-11-18T09:05:00.000Z";
  state.providerAmount = 0;
  await reconcile("game-zero-receipt");
  assert.equal((await read()).body.state, ORDER_STATES.PENDING_PAYMENT);
  assert.equal(state.activationCalls, 0);
  state.providerAmount = 79000;
  await reconcile("game-paid");
  const activating = await read();
  assert.equal(activating.body.state, ORDER_STATES.ACTIVATION_PENDING);
  assert.equal(activating.body.activeSubscriptionId, null);
  state.subscription = { subscriptionId: SUB, productId: RESIDENCY_PRODUCT_ID, clientId: CLIENT, status: "ACTIVE",
    purchaseDate: "2026-11-18T09:05:00.000Z", activationDate: "2026-11-18T09:05:00.000Z" };
  await reconcile("game-unbound-instance");
  assert.equal((await read()).body.state, ORDER_STATES.ACTIVATION_PENDING);
  assert.equal(state.activationCalls, 0);
  state.subscription.transactionId = TXN;
  state.subscription.transaction = { id: "another-transaction" };
  await reconcile("game-conflicting-instance");
  assert.equal((await read()).body.state, ORDER_STATES.ACTIVATION_PENDING);
  assert.equal(state.activationCalls, 0);
  state.subscription.transaction = { id: TXN };
  state.subscription.client = { id: "another-client" };
  await reconcile("game-foreign-instance");
  assert.equal((await read()).body.state, ORDER_STATES.ACTIVATION_PENDING);
  assert.equal(state.activationCalls, 0);
  delete state.subscription.client;
  const issued = state.subscription;
  state.subscription = { ...issued, subscriptionProductId: "another-product" };
  await reconcile("game-conflicting-product-alias");
  assert.equal((await read()).body.state, ORDER_STATES.ACTIVATION_PENDING);
  assert.equal(state.activationCalls, 0);
  state.subscription = [issued, { ...issued, productId: "another-product", subscriptionId: "another-instance" }];
  await reconcile("game-shared-transaction");
  assert.equal((await read()).body.state, ORDER_STATES.ACTIVATION_PENDING);
  assert.equal(state.activationCalls, 0);
  state.subscription = issued;
  await reconcile("game-active");
  const active = await read();
  assert.equal(active.body.state, ORDER_STATES.ACTIVE);
  assert.equal(active.body.orderId, orderId);
  assert.equal(active.body.activeSubscriptionId, SUB);
  assert.equal(state.createCalls, 1);
});

test("C06 split purchase without an original transaction ID stays unknown despite a matching issued instance", async () => {
  const target = { successUrl: CONFIG.successUrl, failUrl: CONFIG.failUrl };
  const allow = () => ({ allowed: true, canCreate: true });
  const { api, state } = harness({ returnTargets: { widget: target, lk1game: target } },
    allow, { pilotPolicy: allow, sequentialGames: true });
  state.createReply = { paid: true, toPay: 0 };
  const headers = { "Idempotency-Key": KEY, "X-Residency-Return-Target": "lk1game" };
  const create = () => api.handle(req("POST", "/lk/residency/orders",
    { mode: "NEW", expectedTotalMinor: 79000, expectedProductId: RESIDENCY_PRODUCT_ID }, headers));
  const { statusCode, body } = await create();
  assert.equal(statusCode, 200);
  const orderId = body.order.orderId;
  assert.equal(body.order.state, ORDER_STATES.PENDING_PAYMENT);
  assert.equal(body.order.payment.status, "UNKNOWN");
  state.subscription = { subscriptionId: SUB, productId: RESIDENCY_PRODUCT_ID, clientId: CLIENT, status: "ACTIVE",
    purchaseDate: "2026-11-18T09:05:00.000Z", transactionId: TXN };
  const replay = await api.handle(req("POST", `/lk/residency/orders/${orderId}/reconcile`, {}, { "Idempotency-Key": KEY2 }));
  assert.equal(replay.body.order.state, ORDER_STATES.PENDING_PAYMENT);
  assert.equal(replay.body.order.payment.status, "UNKNOWN");
  assert.equal((await create()).body.order.orderId, orderId);
  assert.equal(state.createCalls, 1);
  assert.equal(state.activationCalls, 0);
});

test("game sequence concurrent replay cannot adopt a training order created on the same key", async () => {
  const target = { successUrl: CONFIG.successUrl, failUrl: CONFIG.failUrl };
  const { api, state, store } = harness({ returnTargets: { widget: target, lk1training: target, lk1game: target } },
    () => ({ allowed: true }), { sequentialTraining: true, sequentialGames: true });
  const create = kind => api.handle(req("POST", "/lk/residency/orders", {
    mode: "NEW", expectedTotalMinor: 79000, expectedProductId: RESIDENCY_PRODUCT_ID,
  }, { "Idempotency-Key": KEY, "X-Residency-Return-Target": kind }));
  assert.equal((await create("lk1training")).statusCode, 200);
  const findOrderByKey = store.findOrderByKey;
  let first = true;
  store.findOrderByKey = async (...args) => {
    if (first) { first = false; return null; }
    return findOrderByKey(...args);
  };
  store.findUnresolvedOrder = async () => null;
  assert.equal((await create("lk1game")).body.code, "RESIDENCY_IDEMPOTENCY_CONFLICT");
  assert.equal(state.createCalls, 1);
});

test("CREATE bank return reads the owned original slot, fails closed, and never opens checkout", async () => {
  const { createBankReturnFixture, fixtureBuyer, fixtureCreateSelection, fixtureOrderId } = await import("./fixtures/residencyCreateBankReturn.mjs");
  const read = ({ api }, n, who = fixtureBuyer, suffix = "", target = "lk1game") =>
    api.handle(req("GET", "/lk/residency/orders/" + fixtureOrderId(n) + suffix, undefined,
      target ? { "X-Residency-Return-Target": target } : {}, who));
  const baseline = createBankReturnFixture({ withReadAuthorities: true });
  const result = await read(baseline, 1);
  assert.equal(result.statusCode, 200);
  assert.equal(result.headers["Cache-Control"], "no-store");
  assert.equal(result.body.orderId, fixtureOrderId(1));
  assert.equal(result.body.state, "ACTIVE");
  assert.deepEqual(result.body.originalTarget, fixtureCreateSelection);
  assert.equal(result.body.activeSubscriptionId, null);
  assert.equal(baseline.effects.rightReads, 0);
  assert.equal((await read(baseline, 1, null)).statusCode, 401);

  const missing = await read(baseline, 9);
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.body.code, "RESIDENCY_ORDER_NOT_FOUND");
  for (const other of [
    await read(baseline, 2),
    await read(baseline, 5),
    await read(baseline, 1, { ...fixtureBuyer, tenantId: "another-tenant" }),
    await read(baseline, 1, { ...fixtureBuyer, userId: "another-user" }),
    await read(baseline, 1, { ...fixtureBuyer, providerClientId: fixtureOrderId(21) }),
  ]) {
    assert.equal(other.statusCode, 404);
    assert.deepEqual(other.body, missing.body);
  }

  const pending = (await read(baseline, 4)).body;
  assert.equal(pending.payment.status, "PENDING");
  assert.equal(pending.payment.paymentUrl, null);
  assert.equal(pending.payment.instruction, null);
  assert.equal((await read(baseline, 1, fixtureBuyer, "?state=ra-boost")).statusCode, 404);
  assert.equal(baseline.effects.raReads, 0);
  assert.equal((await read(baseline, 1, fixtureBuyer, "?state=ra-boost", null)).statusCode, 200);
  assert.equal(baseline.effects.raReads, 1);
  assert.equal((await read(baseline, 2, fixtureBuyer, "", null)).body.originalTarget, undefined);
  assert.equal((await read(baseline, 2, fixtureBuyer, "", "lk1training")).body.originalTarget.kind, "GROUP_TRAINING");

  const noResolver = createBankReturnFixture({ sequentialCreateReturn: true });
  assert.equal((await read(noResolver, 1)).body.activeSubscriptionId, null);
  assert.equal(noResolver.effects.rightReads, 0);
  const invalidOptIn = createBankReturnFixture({ sequentialCreateReturn: "false", withReadAuthorities: true });
  assert.equal((await read(invalidOptIn, 1)).body.activeSubscriptionId, null);
  assert.equal(invalidOptIn.effects.rightReads, 0);
  const optedIn = createBankReturnFixture({ sequentialCreateReturn: true, withReadAuthorities: true });
  const unknown = (await read(optedIn, 3)).body;
  assert.equal(unknown.payment.status, "UNKNOWN");
  assert.equal(unknown.recovery.required, true);
  assert.equal(unknown.activeSubscriptionId, null);
  assert.equal(optedIn.effects.rightReads, 0);
  assert.equal((await read(optedIn, 1)).body.activeSubscriptionId, fixtureOrderId(51));
  assert.equal(optedIn.effects.rightReads, 4);
  assert.equal(baseline.effects.writes + noResolver.effects.writes + invalidOptIn.effects.writes + optedIn.effects.writes, 0);
});

test("GROUP result GET restores only the owner's original durable receipt without writes", async () => {
  const { groupReceiptOrder, receiptActor, receiptOperation, receiptExercise, receiptHolder, receiptBooking, receiptId, sha } =
    await import("./fixtures/residencyGroupBookingReceipt.mjs");
  const now = Date.parse("2032-03-03T11:00:00.000Z");
  const { order, binding, receipt } = groupReceiptOrder(1, now);
  const url = "/lk/residency/orders/" + order.orderId;
  const query = "?state=group-booking-result&operationId=" + receiptOperation;
  const headers = { "X-Residency-Return-Target": "lk1training" };
  const calls = [];
  let provider = { id: receiptBooking, clientId: receiptHolder, exerciseId: receiptExercise, status: "ACTIVE", paymentType: "ON_PLACE" };
  let duringProviderRead;
  const config = { ...CONFIG, tenantKey: receiptActor.tenantId };
  const api = createResidencyLifecycleApi({
    createLifecycle: actor => {
      const ports = createVivaCupResidencyPorts({
        fetch: async (target, options) => {
          assert.equal(options.method, "GET");
          calls.push(new URL(target).pathname);
          if (target.endsWith("/profile")) return response({ id: actor.foreignViva ? receiptId(98) : receiptHolder, phone: "+15550000000" });
          assert.equal(target, config.vivaBaseUrl + "/api/v1/clients/" + receiptHolder + "/bookings/" + receiptBooking);
          duringProviderRead?.();
          return response(provider);
        },
        config, clock: { now: () => now }, actorToken: "fixture-user", getAdminToken: () => "fixture-admin",
      });
      const collection = {
        async findOne(filter, options) {
          if (filter.orderId !== order.orderId || filter.userId !== order.userId || filter.tenantId !== order.tenantId) return null;
          if (options) assert.deepEqual(options, { readConcern: { level: "majority" }, maxTimeMS: 2000 });
          return structuredClone(order);
        },
        insertOne() { assert.fail("reader attempted an insert"); },
        updateOne() { assert.fail("reader attempted an update"); },
        find() { assert.fail("reader attempted a collection scan"); },
      };
      return createResidencyLifecycle({ clock: { now: () => now }, ids: {}, sha256: sha,
        store: createMongoResidencyLifecycleStore({ collection }), catalog: ports.catalog,
        payments: ports.payments, activation: ports.activation, discounts: ports.discounts, status: ports.status, targets: ports.targets });
    },
  });
  const read = (who = receiptActor, suffix = query, h = headers) => api.handle(req("GET", url + suffix, undefined, h, who));
  assert.equal((await read(null)).statusCode, 401);
  assert.equal((await read({ ...receiptActor, userId: "foreign" })).statusCode, 404);
  assert.equal((await read({ ...receiptActor, foreignViva: true })).statusCode, 404);
  assert.equal((await read(receiptActor, query + "&operationId=" + receiptOperation)).statusCode, 404);
  assert.equal((await read(receiptActor, query + "&state=ra-boost")).statusCode, 404);
  assert.equal((await read(receiptActor, query, {})).statusCode, 404);
  const unknown = await read();
  assert.equal(unknown.statusCode, 202);
  assert.deepEqual(unknown.body, { schemaVersion: 1, state: "UNKNOWN", orderId: order.orderId, operationId: receiptOperation });
  assert.equal(unknown.headers["Cache-Control"], "no-store");
  assert.ok(calls.every(path => path.endsWith("/profile")));
  order.groupC06 = { binding };
  assert.equal((await read()).statusCode, 202);
  assert.equal((await read(receiptActor, query.replace(receiptOperation, "lk-subscription-mismatch"))).statusCode, 404);

  order.groupC06.receipt = receipt;
  assert.equal((await read()).statusCode, 200);
  assert.deepEqual((await read()).body, { ...unknown.body, state: "BOOKING_CONFIRMED", bookingId: receiptBooking });
  const valid = provider;
  for (const change of [{ clientId: receiptId(98) }, { exercise: { id: receiptId(98) } }, { bookingId: receiptId(98) },
    { playerId: receiptId(97) }, { profileId: receiptId(97) }, { startsAt: "2032-03-03T11:00:00.000Z" }, { userId: null }, { client: null }, { isCancelled: "true" },
    { isCancelled: true }, { transactionStatus: "PENDING" }, { pendingPayments: [{}] }, { paymentType: "SUBSCRIPTION" }, { status: "UNKNOWN" }]) {
    const readsBefore = calls.length;
    provider = { ...valid, ...change };
    const refused = await read();
    assert.equal(refused.statusCode, 202);
    assert.deepEqual(refused.body, unknown.body);
    assert.equal(calls.length, readsBefore + 2);
  }
  provider = valid;
  duringProviderRead = () => { order.groupC06.receipt = null; };
  assert.equal((await read()).statusCode, 202);
  duringProviderRead = undefined;
  order.groupC06 = { binding: { ...binding, clientSubscriptionId: receiptId(99) }, receipt };
  const count = calls.length;
  assert.equal((await read()).statusCode, 202);
  assert.equal(calls.length, count + 1);
});
