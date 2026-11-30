import assert from "node:assert/strict";
import test from "node:test";

import { RESIDENCY_PRODUCT_ID } from "../../node-red/custom-nodes/residency-lifecycle-api/lib/residency-lifecycle.mjs";
import { createVivaCupResidencyPorts } from "../../node-red/custom-nodes/residency-lifecycle-api/lib/residency-lifecycle-provider.mjs";

const NOW = new Date("2026-11-18T09:00:00.000Z");
const ACTOR = "u".repeat(32);
const ADMIN = "s".repeat(32);
const CLIENT = "00000000-0000-4000-8000-000000000001";
const SUB = "00000000-0000-4000-8000-000000000002";
const ORDER = "00000000-0000-4000-8000-000000000009";
const TXN = "00000000-0000-4000-8000-000000000003";
const STUDIO = "00000000-0000-4000-8000-000000000004";
const OTHER_STUDIO = "00000000-0000-4000-8000-000000000005";
const CONFIG = {
  vivaBaseUrl: "https://api.vivacrm.ru",
  cupBaseUrl: "https://cup.example/api",
  tenantKey: "iSkq6G",
  productId: RESIDENCY_PRODUCT_ID,
  cupIntegrationToken: "t".repeat(40),
  successUrl: "https://lk2.padlhub.su/user/api/v1/subscription-payment-return",
  failUrl: "https://lk2.padlhub.su/user/api/v1/subscription-payment-return",
};

function response(body, status = 200) {
  return {
    status,
    headers: { get: (name) => (String(name).toLowerCase() === "content-type" ? "application/json; charset=utf-8" : null) },
    async text() { return typeof body === "string" ? body : JSON.stringify(body); },
  };
}

function product(overrides = {}) {
  return {
    id: RESIDENCY_PRODUCT_ID, title: "Резидентство ПадлхАБ", cost: 79000, discountPrice: 79000,
    validityDays: 30, visits: 30, activationDays: 0, type: "GROUP", variant: "BY_VISITS", appliesTo: "BOOKING",
    hasStudioLimitation: false, ...RESIDENT_DAY_SCOPE, hasTypeLimitation: true,
    hasDayLimitation: false, hasTimeRangeLimitation: false, hasDayTimeLimitation: false,
    ...overrides,
  };
}

function profile(overrides = {}) {
  return { id: CLIENT, phone: "+15550000000", ...overrides };
}

const COMPACT_PHONE = "7" + "0".repeat(10);
const RESIDENT_DAY_SCOPE = {
  hasDirectionLimitation: true,
  availableDirections: [{ id: 7291 }],
  availableTypes: [{ id: 839 }, { id: 2572 }],
};

function txn(overrides = {}) {
  return {
    id: TXN, status: "PAID", toPay: 79000, paymentDate: "2026-11-18T09:05:00.000Z",
    client: { id: CLIENT }, sum: 79000, discount: 0,
    products: [{ id: RESIDENCY_PRODUCT_ID, type: "SUBSCRIPTION", count: 1, cost: 79000, discount: 0 }],
    refundSum: 0, transactionRefunds: [], cardPaymentInfo: { paymentUrl: "https://pay.vivacrm.ru/x" },
    paymentDueDate: "2026-11-18T09:20:00.000Z", ...overrides,
  };
}

function subscription(overrides = {}) {
  return { subscriptionId: SUB, productId: RESIDENCY_PRODUCT_ID, clientId: CLIENT, status: "ACTIVE",
    purchaseDate: "2026-11-18T09:05:00.000Z", activationDate: "2026-11-18T09:05:00.000Z", ...overrides };
}

function springPage(rows, size, number = 0, totalElements = rows.length) {
  const totalPages = Math.ceil(totalElements / size);
  return { content: rows, size, number, numberOfElements: rows.length, totalElements, totalPages,
    last: number >= totalPages - 1 };
}

function adminSubscription(overrides = {}) {
  return {
    subscriptionId: SUB,
    product: { id: RESIDENCY_PRODUCT_ID },
    status: "ACTIVE",
    purchaseDate: "2026-11-18T09:05:00.123456",
    expirationDate: "2026-12-18",
    ...overrides,
  };
}

function build(overrides = {}) {
  const calls = [];
  const sales = [];
  const routes = overrides.routes || {};
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    for (const [pattern, handler] of Object.entries(routes)) {
      if (url.includes(pattern)) return handler(url, options);
    }
    if (url.endsWith("/profile")) return response(profile());
    if (url.includes("/products/subscriptions/")) return response(product());
    if (url.includes("/subscriptions?")) return response([subscription()]);
    if (url.includes("/api/v1/transactions/")) return response(txn());
    if (url.endsWith("/transactions")) return response({ paymentUrl: "https://bank.example/pay/1", toPay: 79000, id: TXN, paymentDueDate: "2026-11-18T09:20:00.000Z" });
    if (url.includes("/residency-booking-refresh") || url.includes("/residency-booking-context")) {
      return response({ providerProductId: RESIDENCY_PRODUCT_ID, purchasedAt: "2026-11-18T09:05:00.000Z",
        observedAt: "2026-11-18T09:06:00.000Z",
        context: { instance: { state: "ACTIVE", activeFrom: "2026-11-18T09:05:00.000Z", activeTo: "2026-12-18T09:05:00.000Z" } } });
    }
    return response({ code: "UNEXPECTED" }, 404);
  };
  const salesWriter = overrides.salesWriter === null ? undefined : async (input) => {
    sales.push(input);
    const reply = routes["/transactions"]
      ? await routes["/transactions"]("/transactions")
      : response({ paymentUrl: "https://bank.example/pay/1", toPay: 79000, id: TXN, paymentDueDate: "2026-11-18T09:20:00.000Z" });
    const payload = JSON.parse(await reply.text());
    if (reply.status !== 200) throw Object.assign(new Error(payload.code), {
      code: payload.code, outcome: reply.status === 422 ? "REJECTED" : "UNKNOWN",
    });
    return payload;
  };
  const ports = createVivaCupResidencyPorts({
    fetch: fetchImpl, config: { ...CONFIG, ...overrides.config }, salesWriter,
    ...(overrides.workerClientId ? { workerClientId: overrides.workerClientId } : { actorToken: ACTOR }),
    getAdminToken: overrides.getAdminToken || (() => ADMIN), now: () => overrides.workerClientId ? new Date(NOW.getTime() + 600000) : NOW,
  });
  return { ports, calls, sales };
}

test("catalog validates the exact residency product and reads its current price", async () => {
  const { ports, calls } = build();
  const result = await ports.catalog.read({ productId: RESIDENCY_PRODUCT_ID });
  assert.equal(result.productId, RESIDENCY_PRODUCT_ID);
  assert.equal(result.priceMinor, 79000);
  assert.equal(result.termDays, 30);
  assert.equal(result.currency, "RUB");
  assert.equal(result.checkedAt, NOW.toISOString());
  assert.equal(calls[0].options.headers.Authorization, "Bearer " + ACTOR);
});

test("catalog fails closed on any changed product term", async () => {
  for (const change of [{ validityDays: 7 }, { visits: 1 }, { activationDays: 1 }, { type: "SINGLE" },
    { variant: "BY_TIME" }, { appliesTo: "CLASS" }, { hasStudioLimitation: true }, { hasTypeLimitation: false },
    { availableTypes: [{ id: 2572 }, { id: 1 }] }, { availableTypes: [{ id: 1 }] }, { cost: 0 },
    { cost: 80000, discountPrice: null }, { cost: 80000 }, { discountPrice: 78000 },
    { discountPrice: 80000 }]) {
    const { ports } = build({ routes: { "/products/subscriptions/": () => response(product(change)) } });
    await assert.rejects(ports.catalog.read({ productId: RESIDENCY_PRODUCT_ID }), /RESIDENCY_PRODUCT_TERMS_MISMATCH/);
  }
});

test("the canonical Resident Day scope is accepted without modifying the provider SKU", async () => {
  const routes = { "/products/subscriptions/": () => response(product(RESIDENT_DAY_SCOPE)) };
  const preview = build({ routes, config: { readOnlyPreview: true } });
  const catalog = await preview.ports.catalog.read();
  assert.equal(catalog.priceMinor, 79000);
  assert.equal(catalog.termDays, 30);
  assert.equal((await build({ config: { readOnlyPreview: true } }).ports.catalog.read()).priceMinor, 79000);
  const reverseOrder = build({ config: { readOnlyPreview: true }, routes: {
    "/products/subscriptions/": () => response(product({ ...RESIDENT_DAY_SCOPE, availableTypes: [{ id: 2572 }, { id: 839 }] })),
  } });
  assert.equal((await reverseOrder.ports.catalog.read()).priceMinor, 79000);
  assert.equal((await build({ routes }).ports.catalog.read()).priceMinor, 79000);
  const formerScope = { "/products/subscriptions/": () => response(product({
    hasDirectionLimitation: false, availableDirections: [], availableTypes: [{ id: 2572 }],
  })) };
  await assert.rejects(build({ routes: formerScope }).ports.catalog.read(), /RESIDENCY_PRODUCT_TERMS_MISMATCH/);
  const differentProduct = build({ config: { readOnlyPreview: true, productId: SUB }, routes: {
    "/products/subscriptions/": () => response(product({ ...RESIDENT_DAY_SCOPE, id: SUB })),
  } });
  await assert.rejects(differentProduct.ports.catalog.read(), /RESIDENCY_PRODUCT_TERMS_MISMATCH/);
});

test("preview scope keeps all other product terms and refuses an ambiguous or different carrier", async () => {
  const changes = [
    { availableDirections: [] }, { availableDirections: [{ id: 7292 }] }, { availableDirections: [{ id: "7291" }] },
    { availableDirections: [{ id: 7291 }, { id: 7291 }] }, { hasDirectionLimitation: false }, { hasTypeLimitation: false },
    { availableTypes: [{ id: 839 }] }, { availableTypes: [{ id: 839 }, { id: 839 }] },
    { availableTypes: [{ id: "839" }, { id: 2572 }] }, { availableTypes: [...RESIDENT_DAY_SCOPE.availableTypes, { id: 1 }] },
    { hasStudioLimitation: true }, { hasDayLimitation: true }, { hasTimeRangeLimitation: true }, { hasDayTimeLimitation: true },
    { validityDays: 31 }, { visits: 29 }, { activationDays: 1 }, { type: "SINGLE" },
  ];
  for (const change of changes) {
    const routes = { "/products/subscriptions/": () => response(product({ ...RESIDENT_DAY_SCOPE, ...change })) };
    await assert.rejects(build({ routes, config: { readOnlyPreview: true } }).ports.catalog.read(),
      /RESIDENCY_PRODUCT_TERMS_MISMATCH/, JSON.stringify(change));
  }
});

test("the preview reads catalog, active status and previous purchases with the compact Viva phone", async () => {
  const { ports, calls } = build({ config: { readOnlyPreview: true }, routes: {
    "/profile": () => response(profile({ phone: COMPACT_PHONE })),
    "/products/subscriptions/": () => response(product(RESIDENT_DAY_SCOPE)),
    "/api/v1/clients/": () => response(springPage([adminSubscription()], 200)),
    "/api/v1/studios?": () => response(springPage([{ id: STUDIO }], 500)),
    "/api/v1/transactions?": () => response(springPage([externalRow()], 100)),
  } });
  const catalog = await ports.catalog.read();
  assert.equal(catalog.priceMinor, 79000);
  assert.equal(catalog.termDays, 30);
  assert.equal((await ports.status.read()).state, "ACTIVE");
  const result = await ports.external.list({ sinceIso: "2026-10-19T09:00:00.000Z", untilIso: NOW.toISOString() });
  assert.equal(result.transactions[0].state, "OPEN");
  const list = calls.find((call) => call.url.includes("/api/v1/transactions?"));
  assert.equal(new URL(list.url).searchParams.get("clientIds"), CLIENT);
  assert.equal(list.options.headers.Authorization, "Bearer " + ADMIN);
  const owner = calls.find((call) => call.url.includes("/api/v1/clients/"));
  assert.equal(new URL(owner.url).pathname, `/api/v1/clients/${CLIENT}/subscriptions`);
  assert.equal(owner.options.headers.Authorization, "Bearer " + ADMIN);
  const context = calls.find((call) => call.url.includes("/residency-booking-context"));
  assert.deepEqual(JSON.parse(context.options.body), { clientSubscriptionId: SUB });
  assert.equal(context.options.headers.Authorization, "Bearer " + ACTOR);
  const callsBeforePayment = calls.length;
  await assert.rejects(ports.payments.create({ orderId: ORDER, amountMinor: 79000 }), (error) =>
    error.code === "RESIDENCY_ORDERS_DISABLED" && error.outcome === "REJECTED");
  assert.equal(calls.length, callsBeforePayment);
  assert.deepEqual(calls.filter(({ options }) => options.method !== "GET"), [context]);
});

test("preview only normalizes the observed format without relaxing ownership or checkout profile checks", async () => {
  const compact = { "/profile": () => response(profile({ phone: COMPACT_PHONE })) };
  const outsidePreview = build({ routes: compact });
  assert.equal((await outsidePreview.ports.payments.create({ orderId: ORDER, amountMinor: 79000 })).status, "PENDING");
  assert.equal(outsidePreview.calls.some(({ options }) => options.method === "POST"), false);
  for (const change of [{ phone: null }, { phone: Number(COMPACT_PHONE) }, { phone: "8" + COMPACT_PHONE.slice(1) },
    { phone: COMPACT_PHONE.slice(1) }, { phone: " " + COMPACT_PHONE }, { phone: COMPACT_PHONE.slice(0, -1) + "x" },
    { id: "", phone: COMPACT_PHONE }]) {
    const invalid = build({ config: { readOnlyPreview: true }, routes: { "/profile": () => response(profile(change)) } });
    assert.equal((await invalid.ports.status.read()).reason, "RESIDENCY_PROFILE_UNAVAILABLE");
    assert.equal(invalid.calls.length, 1);
  }
  const foreign = build({ config: { readOnlyPreview: true }, routes: {
    ...compact, "/api/v1/clients/": () => response(springPage([adminSubscription({ clientId: OTHER_STUDIO })], 200)),
  } });
  assert.deepEqual(await foreign.ports.status.read(), {
    state: "UNAVAILABLE", source: "VIVA_CUP", reason: "RESIDENCY_SUBSCRIPTION_OWNERSHIP_CONFLICT",
  });
  assert.equal(foreign.calls.some(({ options }) => options.method === "POST"), false);
});

test("preview resolves the exact nested product only after a complete paged Admin read", async () => {
  const unrelated = Array.from({ length: 200 }, (_, index) => adminSubscription({
    subscriptionId: "00000000-0000-4000-8000-" + String(1000 + index).padStart(12, "0"),
    product: { id: STUDIO },
  }));
  const preview = build({ config: { readOnlyPreview: true }, routes: {
    "/api/v1/clients/": (url) => {
      const page = Number(new URL(url).searchParams.get("page"));
      const owned = adminSubscription({ product: { id: RESIDENCY_PRODUCT_ID.toUpperCase() }, client: { uuid: CLIENT } });
      return response(springPage(page === 0 ? unrelated : [owned], 200, page, 201));
    },
  } });
  assert.equal((await preview.ports.status.read()).state, "ACTIVE");
  assert.equal(preview.calls.filter((call) => call.url.includes("/api/v1/clients/")).length, 2);
  const empty = build({ config: { readOnlyPreview: true }, routes: {
    "/api/v1/clients/": () => response(springPage([], 200)),
  } });
  assert.equal((await empty.ports.status.read()).state, "NONE");
  assert.equal(empty.calls.some(({ options }) => options.method === "POST"), false);
});

test("preview status fails closed on a partial page, unknown product or ambiguous active ownership", async () => {
  for (const [payload, reason] of [
    [{ ...springPage([adminSubscription()], 200), totalElements: 2 }, "RESIDENCY_SUBSCRIPTIONS_PARTIAL"],
    [springPage([adminSubscription({ product: null })], 200), "RESIDENCY_SUBSCRIPTION_PRODUCT_UNAVAILABLE"],
    [springPage([adminSubscription({ productId: STUDIO })], 200), "RESIDENCY_SUBSCRIPTION_PRODUCT_UNAVAILABLE"],
    [springPage([adminSubscription({ client: { uuid: OTHER_STUDIO } })], 200), "RESIDENCY_SUBSCRIPTION_OWNERSHIP_CONFLICT"],
    [springPage([adminSubscription(), adminSubscription({ subscriptionId: TXN })], 200), "RESIDENCY_SUBSCRIPTIONS_AMBIGUOUS"],
    [springPage([adminSubscription(), adminSubscription()], 200), "RESIDENCY_SUBSCRIPTIONS_INVALID"],
    [springPage([adminSubscription({ subscriptionId: "abcdef00-0000-4000-8000-000000000008" }),
      adminSubscription({ subscriptionId: "ABCDEF00-0000-4000-8000-000000000008" })], 200), "RESIDENCY_SUBSCRIPTIONS_INVALID"],
  ]) {
    const { ports, calls } = build({ config: { readOnlyPreview: true }, routes: {
      "/api/v1/clients/": () => response(payload),
    } });
    const result = await ports.status.read();
    assert.equal(result.state, "UNAVAILABLE");
    assert.equal(result.reason, reason);
    assert.equal(calls.some(({ options }) => options.method === "POST"), false);
  }
});

test("preview checks each studio with zoned dates and retains non-first-studio open transactions", async () => {
  const preview = build({ config: { readOnlyPreview: true }, routes: {
    "/api/v1/studios?": () => response(springPage([{ id: STUDIO }, { id: OTHER_STUDIO }], 500)),
    "/api/v1/transactions?": (url) => {
      const q = new URL(url).searchParams;
      assert.equal(q.get("clientIds"), CLIENT);
      assert.equal(q.get("productIds"), RESIDENCY_PRODUCT_ID);
      assert.equal(q.get("dateFrom"), "2026-10-20T00:00:00+03:00");
      assert.equal(q.get("dateTo"), "2026-11-18T23:59:59.999+03:00");
      return response(springPage(q.get("studioId") === STUDIO ? [] : [externalRow()], 100));
    },
  } });
  const result = await preview.ports.external.list({ sinceIso: "2026-10-19T22:00:00.000Z", untilIso: NOW.toISOString() });
  assert.deepEqual(result.transactions.map((tx) => tx.state), ["OPEN"]);
  assert.equal(preview.calls.filter(({ url }) => url.includes("/api/v1/transactions?")).length, 2);
  assert.equal(preview.calls.every(({ options }) => options.method === "GET"), true);
});

test("preview never treats an incomplete studio search or an unowned transaction as no purchases", async () => {
  const scope = { sinceIso: "2026-10-19T09:00:00.000Z", untilIso: NOW.toISOString() };
  for (const [reply, reason] of [
    [(studioId) => studioId === STUDIO ? response(springPage([], 100)) : response({ code: "BAD_REQUEST" }, 400), /BAD_REQUEST/],
    [() => response(springPage([externalRow({ clientId: STUDIO })], 100)), /RESIDENCY_EXTERNAL_OWNERSHIP_CONFLICT/],
    [() => response(springPage([externalRow()], 100)), /RESIDENCY_EXTERNAL_ATTEMPTS_PARTIAL/],
    [() => response(springPage([externalRow({ productId: STUDIO })], 100)), /RESIDENCY_EXTERNAL_PRODUCT_MISMATCH/],
  ]) {
    const preview = build({ config: { readOnlyPreview: true }, routes: {
      "/api/v1/studios?": () => response(springPage([{ id: STUDIO }, { id: OTHER_STUDIO }], 500)),
      "/api/v1/transactions?": (url) => reply(new URL(url).searchParams.get("studioId")),
    } });
    await assert.rejects(preview.ports.external.list(scope), reason);
  }
});

test("create uses the bound writer and returns a payable link without sending a Viva user POST", async () => {
  const { ports, calls, sales } = build();
  const result = await ports.payments.create({ orderId: ORDER, amountMinor: 79000 });
  assert.equal(result.status, "PENDING");
  assert.equal(result.providerTransactionId, TXN);
  assert.equal(result.paymentUrl, "https://bank.example/pay/1");
  assert.equal(result.amountMinor, 79000);
  assert.deepEqual(sales, [{ tenantId: CONFIG.tenantKey, orderId: ORDER, clientId: CLIENT,
    productId: RESIDENCY_PRODUCT_ID, amountMinor: 79000, currency: "RUB",
    successUrl: CONFIG.successUrl, failUrl: CONFIG.failUrl }]);
  assert.equal(calls.some(({ options }) => options.method === "POST"), false);
});

test("an already paid create is PAID without inventing a URL", async () => {
  const { ports } = build({ routes: { "/transactions": (url) => url.endsWith("/transactions")
    ? response({ paid: true, toPay: 79000, id: TXN })
    : response(txn()) } });
  const result = await ports.payments.create({ orderId: ORDER, amountMinor: 79000 });
  assert.equal(result.status, "PAID");
  assert.equal(result.paymentUrl, null);
  assert.equal(result.paidAt, "2026-11-18T09:05:00.000Z");
  const changed = build({ routes: { "/transactions": (url) => url.endsWith("/transactions")
    ? response({ paid: true, toPay: 1, id: TXN })
    : response(txn()) } });
  const unconfirmed = await changed.ports.payments.create({ orderId: ORDER, amountMinor: 79000 });
  // A contradictory paid response is never trusted and never discarded: the transaction
  // id is returned so the owner can persist it and recover the real result later.
  assert.equal(unconfirmed.status, "UNCONFIRMED");
  assert.equal(unconfirmed.providerTransactionId, TXN);
});

test("an unverifiable create is UNCONFIRMED with its transaction id, not an exception", async () => {
  const mismatch = build({ routes: { "/transactions": () => response({ paymentUrl: "https://bank.example/pay/1", toPay: 1, id: TXN }) } });
  const unconfirmed = await mismatch.ports.payments.create({ orderId: ORDER, amountMinor: 79000 });
  assert.equal(unconfirmed.status, "UNCONFIRMED");
  assert.equal(unconfirmed.providerTransactionId, TXN);
  const insecure = build({ routes: { "/transactions": () => response({ paymentUrl: "http://bank.example/pay/1", toPay: 79000, id: TXN }) } });
  const insecureResult = await insecure.ports.payments.create({ orderId: ORDER, amountMinor: 79000 });
  assert.equal(insecureResult.status, "UNCONFIRMED");
  assert.equal(insecureResult.providerTransactionId, TXN);
});

test("paid create whose Admin verification fails keeps the transaction id", async () => {
  const { ports } = build({ routes: {
    "/transactions": (url) => url.endsWith("/transactions")
      ? response({ paid: true, toPay: 79000, id: TXN })
      : response({ code: "RESIDENCY_UPSTREAM_UNAVAILABLE" }, 503),
  } });
  const result = await ports.payments.create({ orderId: ORDER, amountMinor: 79000 });
  assert.equal(result.status, "UNCONFIRMED");
  assert.equal(result.providerTransactionId, TXN);
  assert.equal(result.paymentUrl, null);
  assert.equal(result.reason, "RESIDENCY_UPSTREAM_UNAVAILABLE");
});

test("only an explicit provider refusal proves that no transaction was created", async () => {
  const rejected = build({ routes: { "/transactions": () => response({ code: "VALIDATION" }, 422) } });
  await assert.rejects(rejected.ports.payments.create({ orderId: ORDER, amountMinor: 79000 }), (error) => {
    assert.equal(error.outcome, "REJECTED");
    return true;
  });
  const ambiguous = build({ routes: { "/transactions": () => response({ code: "INTERNAL" }, 500) } });
  await assert.rejects(ambiguous.ports.payments.create({ orderId: ORDER, amountMinor: 79000 }), (error) => {
    assert.equal(error.outcome, "UNKNOWN");
    return true;
  });
});

test("an unusable return target is refused before the provider POST", async () => {
  const { ports, calls } = build();
  await assert.rejects(ports.payments.create({ orderId: ORDER, amountMinor: 79000, successUrl: "http://insecure.example" }),
    /RESIDENCY_RETURN_TARGET_INVALID/);
  assert.equal(calls.some((call) => call.options?.method === "POST"), false);
});

test("payment read maps PAID only from an owned exact-product transaction with the confirmed amount", async () => {
  const { ports } = build();
  const result = await ports.payments.read({ amountMinor: 79000, providerTransactionId: TXN });
  assert.equal(result.status, "PAID");
  assert.equal(result.paidAt, "2026-11-18T09:05:00.000Z");
  for (const change of [{ id: "other" }, { client: { id: "other" } },
    { products: [{ id: "other", type: "SUBSCRIPTION", count: 1 }] },
    { products: [{ id: RESIDENCY_PRODUCT_ID, type: "SUBSCRIPTION", count: 2 }] },
    { toPay: 1 }]) {
    const { ports: changed } = build({ routes: { "/api/v1/transactions/": () => response(txn(change)) } });
    await assert.rejects(changed.payments.read({ amountMinor: 79000, providerTransactionId: TXN }));
  }
  for (const refund of [{ refundSum: 1 }, { transactionRefunds: [{}] }]) {
    const { ports: refunded } = build({ routes: { "/api/v1/transactions/": () => response(txn(refund)) } });
    assert.equal((await refunded.payments.read({ amountMinor: 79000, providerTransactionId: TXN })).status, "FAILED");
  }
});

test("payment read distinguishes pending, failed and unknown provider states", async () => {
  for (const [status, expected] of [["UNPAID", "PENDING"], ["WAITING", "PENDING"], ["REFUND", "FAILED"], ["CANCELLED", "FAILED"], ["SOMETHING_NEW", "UNKNOWN"]]) {
    const { ports } = build({ routes: { "/api/v1/transactions/": () => response(txn({ status })) } });
    const result = await ports.payments.read({ amountMinor: 79000, providerTransactionId: TXN });
    assert.equal(result.status, expected, status);
  }
});

test("subscription lookup accepts only the exact product and owner and returns the newest instance", async () => {
  const rows = [subscription({ subscriptionId: SUB, purchaseDate: "2026-11-18T09:05:00.000Z" }),
    subscription({ subscriptionId: "00000000-0000-4000-8000-000000000004", purchaseDate: "2026-12-18T09:05:00.000Z" })];
  const { ports } = build({ routes: { "/subscriptions?": () => response(rows) } });
  const result = await ports.activation.findInstance({ productId: RESIDENCY_PRODUCT_ID });
  assert.equal(result.clientSubscriptionId, "00000000-0000-4000-8000-000000000004");
  const foreign = build({ routes: { "/subscriptions?": () => response([subscription({ clientId: "other" })]) } });
  await assert.rejects(foreign.ports.activation.findInstance({ productId: RESIDENCY_PRODUCT_ID }), /RESIDENCY_SUBSCRIPTION_OWNERSHIP_CONFLICT/);
  const absent = build({ routes: { "/subscriptions?": () => response([subscription({ productId: "other" })]) } });
  assert.equal(await absent.ports.activation.findInstance({ productId: RESIDENCY_PRODUCT_ID }), null);
});

test("first activation requires and verifies the exact paid transaction", async () => {
  const route = "/internal/subscriptions/residency-activate-paid-order";
  const { ports, calls } = build({ routes: { [route]: () => response(activationProof()) } });
  await assert.rejects(ports.activation.activate({ clientSubscriptionId: SUB }), /RESIDENCY_EVIDENCE_INVALID/);
  assert.equal(calls.length, 0);
  const command = { clientSubscriptionId: SUB, providerTransactionId: TXN };
  assert.equal((await ports.activation.activate(command)).state, "ACTIVE");
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.endsWith(route));
  assert.equal(calls[0].options.headers["X-Subscriptions-Integration-Token"], CONFIG.cupIntegrationToken);
  assert.equal(calls[0].options.headers.Authorization, "Bearer " + ACTOR);
  assert.deepEqual(JSON.parse(calls[0].options.body), command);

  const wrong = build({ routes: { [route]: () => response(activationProof({ providerTransactionId: CLIENT })) } });
  await assert.rejects(wrong.ports.activation.activate(command), /RESIDENCY_EVIDENCE_INVALID/);
});

test("order instance lookup matches the Admin transaction even if another paid instance is newer", async () => {
  const unrelated = adminSubscription({ subscriptionId: STUDIO, transactionId: OTHER_STUDIO });
  const exact = adminSubscription({ transactionId: TXN });
  const route = "/api/v1/clients/" + CLIENT + "/subscriptions?";
  const command = { productId: RESIDENCY_PRODUCT_ID, providerTransactionId: TXN, paidAt: NOW.toISOString() };
  const { ports, calls } = build({ routes: { [route]: () => response(springPage([unrelated, exact], 200)) } });
  assert.equal((await ports.activation.findInstance(command)).clientSubscriptionId, SUB);
  assert.ok(calls.some(call => call.url.includes(route)));
  const absent = build({ routes: { [route]: () => response(springPage([unrelated], 200)) } });
  assert.equal(await absent.ports.activation.findInstance(command), null);
  const duplicate = build({ routes: { [route]: () => response(springPage([exact, { ...unrelated, transactionId: TXN }], 200)) } });
  await assert.rejects(duplicate.ports.activation.findInstance(command), /RESIDENCY_SUBSCRIPTIONS_AMBIGUOUS/);
});

const ACTIVATE_READBACK = "/internal/subscriptions/residency-activation-readback";

function activationProof(overrides = {}) {
  return {
    state: "ACTIVE",
    clientSubscriptionId: SUB,
    providerTransactionId: TXN,
    activeFrom: "2026-11-18T08:59:00.000Z",
    activeTo: "2026-12-18T08:59:00.000Z",
    observedAt: "2026-11-18T08:59:55.000Z",
    validUntil: "2026-11-18T09:00:25.000Z",
    ...overrides,
  };
}

test("paid activation readback binds the exact transaction and instance without refreshing", async () => {
  const proof = activationProof();
  const { ports, calls } = build({ routes: { [ACTIVATE_READBACK]: () => response(proof) } });
  assert.deepEqual(await ports.activation.read({ clientSubscriptionId: SUB, providerTransactionId: TXN }), {
    state: "ACTIVE", validFrom: proof.activeFrom, validUntil: proof.activeTo,
    observedAt: proof.observedAt, source: "CUP_RESIDENCY_POLICY",
  });
  assert.equal(calls.length, 1);
  const [call] = calls;
  assert.equal(call.url, CONFIG.cupBaseUrl + ACTIVATE_READBACK);
  assert.equal(call.options.method, "POST");
  assert.equal(call.options.redirect, "error");
  assert.equal(call.options.headers["X-Subscriptions-Integration-Token"], CONFIG.cupIntegrationToken);
  assert.equal(call.options.headers.Authorization, "Bearer " + ACTOR);
  assert.deepEqual(JSON.parse(call.options.body), { clientSubscriptionId: SUB, providerTransactionId: TXN });
});

test("paid activation readback accepts the exact inclusive-end variant", async () => {
  const proof = activationProof({ activeTo: "2026-12-18T08:58:59.999Z" });
  const { ports } = build({ routes: { [ACTIVATE_READBACK]: () => response(proof) } });
  assert.equal((await ports.activation.read({ clientSubscriptionId: SUB, providerTransactionId: TXN })).validUntil,
    proof.activeTo);
});

test("paid activation readback refuses missing transaction or instance without a request", async () => {
  const { ports, calls } = build();
  for (const request of [{ clientSubscriptionId: SUB }, { providerTransactionId: TXN },
    { clientSubscriptionId: SUB, providerTransactionId: " bad " }]) {
    await assert.rejects(ports.activation.read(request), /RESIDENCY_EVIDENCE_INVALID/);
  }
  assert.equal(calls.length, 0);
});

test("paid activation readback fails closed on unbound, malformed, inactive or stale proof", async () => {
  for (const body of [
    null,
    {},
    activationProof({ state: "NOT_ACTIVE" }),
    activationProof({ state: "REFUNDED" }),
    activationProof({ state: "FROZEN" }),
    activationProof({ clientSubscriptionId: CLIENT }),
    activationProof({ providerTransactionId: CLIENT }),
    activationProof({ activeFrom: "2026-11-18T09:00:01.000Z", activeTo: "2026-12-18T09:00:01.000Z" }),
    activationProof({ activeFrom: "2026-11-18T08:59:59.000Z", activeTo: "2026-12-18T08:59:59.000Z" }),
    activationProof({ activeTo: "2026-12-19T08:59:00.000Z" }),
    activationProof({ activeFrom: "2026-10-19T09:00:00.000Z", activeTo: "2026-11-18T09:00:00.000Z" }),
    activationProof({ observedAt: undefined }),
    activationProof({ validUntil: undefined }),
    activationProof({ activeFrom: "2026-02-30T08:59:00.000Z" }),
    activationProof({ observedAt: "2026-11-18T09:00:05.001Z" }),
    activationProof({ observedAt: "2026-11-18T09:00:05.000Z", validUntil: "2026-11-18T09:00:04.000Z" }),
    activationProof({ validUntil: NOW.toISOString() }),
    activationProof({ validUntil: "2026-11-18T09:00:25.001Z" }),
  ]) {
    const { ports, calls } = build({ routes: { [ACTIVATE_READBACK]: () => response(body) } });
    await assert.rejects(ports.activation.read({ clientSubscriptionId: SUB, providerTransactionId: TXN }),
      /RESIDENCY_EVIDENCE_INVALID/, JSON.stringify(body));
    assert.deepEqual(calls.map(call => call.url), [CONFIG.cupBaseUrl + ACTIVATE_READBACK]);
  }
});

test("paid activation readback propagates CUP refusal and outage without falling back", async () => {
  for (const status of [403, 404, 503]) {
    const { ports, calls } = build({ routes: { [ACTIVATE_READBACK]: () => response({ code: "READBACK_FAILURE" }, status) } });
    await assert.rejects(ports.activation.read({ clientSubscriptionId: SUB, providerTransactionId: TXN }),
      { code: "READBACK_FAILURE", upstreamStatus: status });
    assert.deepEqual(calls.map(call => call.url), [CONFIG.cupBaseUrl + ACTIVATE_READBACK]);
  }
});

test("an inactive refresh reply cannot authorize another activation write", async () => {
  const refreshInactive = build({ routes: { "residency-activate-paid-order": () => response({
    providerProductId: RESIDENCY_PRODUCT_ID, observedAt: "2026-11-18T09:06:00.000Z",
    context: { instance: { state: "PENDING" } } }) } });
  await assert.rejects(refreshInactive.ports.activation.activate({ clientSubscriptionId: SUB, providerTransactionId: TXN }), /RESIDENCY_EVIDENCE_INVALID/);
});

test("CUP rejection is a closed activation denial, while a CUP outage is retryable", async () => {
  const rejected = build({ routes: { "residency-activate-paid-order": () => response({ code: "RESIDENCY_SYNC_SUBSCRIPTION_NOT_ACTIVE" }, 403) } });
  assert.deepEqual(await rejected.ports.activation.activate({ clientSubscriptionId: SUB, providerTransactionId: TXN }),
    { state: "REJECTED", reason: "RESIDENCY_SYNC_SUBSCRIPTION_NOT_ACTIVE" });
  const outage = build({ routes: { "residency-activate-paid-order": () => response({ code: "RESIDENCY_SYNC_DEADLINE" }, 503) } });
  await assert.rejects(outage.ports.activation.activate({ clientSubscriptionId: SUB, providerTransactionId: TXN }), /RESIDENCY_SYNC_DEADLINE/);
});

test("status is NONE only after a complete owned read; source failure is UNAVAILABLE", async () => {
  const none = build({ routes: { "/subscriptions?": () => response([]) } });
  assert.equal((await none.ports.status.read()).state, "NONE");
  const active = build();
  assert.equal((await active.ports.status.read()).state, "ACTIVE");
  const down = build({ routes: { "/subscriptions?": () => response({ code: "DOWN" }, 503) } });
  assert.equal((await down.ports.status.read()).state, "UNAVAILABLE");
});

test("no residency price discount is invented", async () => {
  const { ports } = build();
  assert.deepEqual(await ports.discounts.quote({ baseAmountMinor: 79000 }), { discountLines: [], totalMinor: 79000 });
});

test("a PAID zero-payment transaction never represents an exact 790 RUB receipt", async () => {
  const { ports } = build({ routes: { "/api/v1/transactions/": () => response(txn({ toPay: 0 })) } });
  await assert.rejects(ports.payments.read({ amountMinor: 79000, providerTransactionId: TXN }), /AMOUNT_MISMATCH/);
});

test("sales writer absent refuses new transactions without touching any provider route", async () => {
  const { ports, calls } = build({ salesWriter: null });
  await assert.rejects(ports.payments.create({ orderId: ORDER, amountMinor: 79000 }), /ORDERS_DISABLED/);
  assert.deepEqual(calls, []);
  assert.equal((await ports.payments.read({ amountMinor: 79000, providerTransactionId: TXN })).status, "PAID");
});

test("background lookup uses only the admin reader and checks full positive receipt and bound owner", async () => {
  const workerClientId = CLIENT;
  const config = { workerToken: "synthetic-worker-fixture-only".padEnd(40, "_") };
  const read = { amountMinor: 79000, providerTransactionId: TXN };
  const { ports, calls } = build({ workerClientId, config });
  assert.equal((await ports.payments.read(read)).status, "PAID");
  assert.deepEqual(calls.map(({ options }) => options.headers.Authorization), ["Bearer " + ADMIN]);
  for (const change of [{ sum: 1 }, { discount: 1 }, { toPay: 78999 }, { toPay: 79001 },
    { paymentMethod: "NO_PAYMENT" }, { refunded: true }, { client: { id: OTHER_STUDIO } }]) {
    const changed = build({ workerClientId, config, routes: { "/api/v1/transactions/": () => response(txn(change)) } });
    await assert.rejects(changed.ports.payments.read(read));
  }
});

test("a Viva subscriptions 404 is UNAVAILABLE, never NONE", async () => {
  const { ports } = build({ routes: { "/subscriptions?": () => response({ code: "NOT_FOUND" }, 404) } });
  const result = await ports.status.read();
  assert.equal(result.state, "UNAVAILABLE");
  assert.equal(result.reason, "NOT_FOUND");
});

test("the owned subscription read pages to completeness and fails partial reads", async () => {
  const rows = Array.from({ length: 200 }, (_, index) => subscription({
    subscriptionId: "00000000-0000-4000-8000-" + String(1000 + index).padStart(12, "0"),
    productId: "other", purchaseDate: "2026-01-01T00:00:00.000Z",
  }));
  const newest = subscription({ subscriptionId: SUB, purchaseDate: "2026-11-18T09:05:00.000Z" });
  const paged = build({ routes: { "/subscriptions?": (url) => url.includes("page=0") ? response(rows) : response([newest]) } });
  assert.equal((await paged.ports.activation.findInstance({ productId: RESIDENCY_PRODUCT_ID })).clientSubscriptionId, SUB);
  const partial = build({ routes: { "/subscriptions?": (url) => url.includes("page=0")
    ? response({ items: rows, total: 201 }) : response({ items: [], total: 201 }) } });
  await assert.rejects(partial.ports.activation.findInstance({ productId: RESIDENCY_PRODUCT_ID }), /RESIDENCY_SUBSCRIPTIONS_PARTIAL/);
});

test("a duplicate subscription id across pages fails closed", async () => {
  const row = subscription({ productId: "other" });
  const rows = Array.from({ length: 199 }, (_, index) => subscription({
    subscriptionId: "00000000-0000-4000-8000-" + String(index + 2).padStart(12, "0"), productId: "other",
  }));
  const { ports } = build({ routes: { "/subscriptions?": (url) => url.includes("page=0") ? response([row, ...rows]) : response([row]) } });
  await assert.rejects(ports.activation.findInstance({ productId: RESIDENCY_PRODUCT_ID }), /RESIDENCY_SUBSCRIPTIONS_INVALID/);
});

function transactionPage(rows, overrides = {}) {
  return { content: rows, number: 0, totalPages: rows.length ? 1 : 0, totalElements: rows.length,
    numberOfElements: rows.length, last: true, ...overrides };
}

function externalRow(overrides = {}) {
  return { id: TXN, clientId: CLIENT, productId: RESIDENCY_PRODUCT_ID, status: "UNPAID",
    createDate: "2026-11-18T08:50:00.000Z", ...overrides };
}

test("the external list reads the exact client, product and Moscow calendar window", async () => {
  const { ports, calls } = build({ routes: { "/api/v1/transactions?": () => response(transactionPage([externalRow()])) } });
  const result = await ports.external.list({ sinceIso: "2026-10-19T09:00:00.000Z", untilIso: "2026-11-18T09:00:00.000Z" });
  assert.deepEqual(result.transactions, [{ transactionId: TXN, status: "UNPAID", state: "OPEN",
    createdAt: "2026-11-18T08:50:00.000Z" }]);
  const listCall = calls.find((call) => call.url.includes("/api/v1/transactions?"));
  const url = listCall.url;
  const query = new URL(url).searchParams;
  assert.equal(query.get("clientIds"), CLIENT);
  assert.equal(query.get("productIds"), RESIDENCY_PRODUCT_ID);
  assert.equal(query.get("dateFrom"), "2026-10-19");
  assert.equal(query.get("dateTo"), "2026-11-18");
  assert.equal(query.get("size"), "100");
  assert.equal(listCall.options.headers.Authorization, "Bearer " + ADMIN);
  assert.equal(calls[0].url.endsWith("/profile"), true);
  assert.equal(calls[0].options.headers.Authorization, "Bearer " + ACTOR);
});

test("the external list fails closed without an admin token", async () => {
  const { ports } = build({ getAdminToken: () => "" });
  await assert.rejects(ports.external.list({ sinceIso: "2026-10-19T09:00:00.000Z", untilIso: "2026-11-18T09:00:00.000Z" }),
    /RESIDENCY_ADMIN_TOKEN_UNAVAILABLE/);
});

test("the external list refuses a transaction of another client", async () => {
  const { ports } = build({ routes: { "/api/v1/transactions?": () => response(transactionPage([
    externalRow({ clientId: "00000000-0000-4000-8000-000000000099" })])) } });
  await assert.rejects(ports.external.list({ sinceIso: "2026-10-19T09:00:00.000Z", untilIso: "2026-11-18T09:00:00.000Z" }),
    /RESIDENCY_EXTERNAL_OWNERSHIP_CONFLICT/);
});

test("the external list refuses a partial or ambiguous page", async () => {
  const partial = build({ routes: { "/api/v1/transactions?": () => response(transactionPage([externalRow()], {
    totalPages: 2, last: false })) } });
  await assert.rejects(partial.ports.external.list({ sinceIso: "2026-10-19T09:00:00.000Z", untilIso: "2026-11-18T09:00:00.000Z" }),
    /RESIDENCY_EXTERNAL_ATTEMPTS_PARTIAL/);
  const ambiguous = build({ routes: { "/api/v1/transactions?": () => response(transactionPage([
    externalRow({ transactionId: TXN, id: "00000000-0000-4000-8000-000000000098" })])) } });
  await assert.rejects(ambiguous.ports.external.list({ sinceIso: "2026-10-19T09:00:00.000Z", untilIso: "2026-11-18T09:00:00.000Z" }),
    /RESIDENCY_EXTERNAL_ATTEMPTS_INVALID/);
});

test("an unknown provider status is surfaced as UNKNOWN, never as settled", async () => {
  const { ports } = build({ routes: { "/api/v1/transactions?": () => response(transactionPage([
    externalRow({ status: "SOMETHING_NEW" })])) } });
  const result = await ports.external.list({ sinceIso: "2026-10-19T09:00:00.000Z", untilIso: "2026-11-18T09:00:00.000Z" });
  assert.equal(result.transactions[0].state, "UNKNOWN");
});
