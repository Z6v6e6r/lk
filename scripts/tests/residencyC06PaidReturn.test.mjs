import { createHash, randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";

const id = n => "00000001-0000-4000-8000-" + String(n).padStart(12, "0");
const tx = id(1), client = id(2), right = id(3);
const paidAt = "2030-12-13T09:00:00.123Z";
const at = Date.parse(paidAt);
const expiresAt = new Date(at + 1200000).toISOString();
const link = "https://bank.invalid/original";
const actor = { tenantId: "fixture-tenant", userId: "fixture-user" };
const selection = { targetKind: "EXISTING_GAME", gameId: id(4), startsAt: "2030-12-14T11:00:00+03:00", durationMinutes: 90 };
const paid = { status: "PAID", paymentMethod: "WIDGET", paymentDate: "2030-12-13T12:00:00.123456+03:00",
  cardPaymentInfo: { status: "CONFIRMED" }, paymentLegs: [{ source: "CARD_ONLINE", amountKopecks: 79000 }] };
const pending = { status: "UNPAID", paymentDueDate: expiresAt, cardPaymentInfo: { status: "PENDING", paymentUrl: link } };
const proof = { state: "ACTIVE", providerTransactionId: tx, clientSubscriptionId: right, activeFrom: paidAt,
  activeTo: new Date(at + 30 * 86400000).toISOString(), observedAt: paidAt, validUntil: new Date(at + 30000).toISOString() };

for (const name of ["residency-lifecycle-api", "residency-c06"]) {
  const base = "../../node-red/custom-nodes/" + name + "/lib/";
  const { createVivaCupResidencyPorts } = await import(base + "residency-lifecycle-provider.mjs");
  const { createResidencyLifecycle, RESIDENCY_PRODUCT_ID: productId } = await import(base + "residency-lifecycle.mjs");

  function fixture() {
    const state = { now: at, bill: pending, proof, creates: [], reads: [], unexpected: [] };
    const now = () => new Date(state.now);
    const url = "https://lk.invalid/return";
    const ports = createVivaCupResidencyPorts({
      config: { vivaBaseUrl: "https://viva.invalid", cupBaseUrl: "https://cup.invalid", tenantKey: actor.tenantId,
        productId, cupIntegrationToken: "x".repeat(40), successUrl: url, failUrl: url },
      actorToken: "x".repeat(32), getAdminToken: () => "y".repeat(32), now,
      fetch: async (target, options) => {
        const path = new URL(target).pathname;
        if (options.method === "GET") {
          if (path.endsWith("/profile")) return Response.json({ id: client, phone: "+15550000000" });
          if (path.endsWith("/transactions/" + tx)) {
            if (!state.bill) throw Error("offline");
            return Response.json({ id: tx, client: { id: client }, products: [{ id: productId, type: "SUBSCRIPTION", count: 1 }],
              toPay: 79000, transactionRefunds: [], refundSum: 0, ...state.bill });
          }
          if (path.endsWith("/subscriptions")) return Response.json([{ subscriptionId: right, productId,
            status: "NEW", transactionId: tx, purchaseDate: "2030-12-13T12:00:01.123456", ...state.instance }]);
        }
        if (options.method === "POST" && path.endsWith("/transactions")) {
          state.creates.push(JSON.parse(options.body));
          return Response.json({ id: tx, toPay: 79000, paymentUrl: link, paymentDueDate: expiresAt });
        }
        if (options.method === "POST" && path === "/internal/subscriptions/residency-activation-readback") {
          state.reads.push(JSON.parse(options.body));
          if (!state.proof) throw Error("lost reply");
          return Response.json(state.proof);
        }
        state.unexpected.push(path);
        throw Error("unexpected effect");
      },
    });
    const target = { ...selection, providerClientId: client, exerciseId: id(5), stationId: id(6), roomId: id(7),
      masterServiceId: id(8), subServiceIds: [id(9)], shareCount: 4, basePriceMinor: 137500, currency: "RUB" };
    const store = {
      async findOrderByKey(_, hash) { return state.row?.idempotencyKeyHash === hash ? structuredClone(state.row) : null; },
      async getOrder() { return structuredClone(state.row); },
      async findUnresolvedOrder() { return state.row?.activeSlot ? state.row : null; },
      async listUnresolvedOrders() { return []; },
      async insertOrder(order) { state.row = structuredClone(order); state.now += state.delay ?? 0; return { ok: true }; },
      async updateOrder(_, orderId, revision, next) {
        if (state.row.orderId !== orderId || revision !== state.row.revision) return { ok: false };
        state.row = structuredClone(next);
        return { ok: true };
      },
    };
    const core = createResidencyLifecycle({ clock: { now: () => state.now }, store,
      sha256: value => createHash("sha256").update(value).digest("hex"), ids: { orderId: () => randomUUID(), eventId: () => randomUUID() },
      config: { joinOriginalTarget: true, requireOriginalForSequentialReturn: true,
        returnTargets: { lk1game: { successUrl: url, failUrl: url } } },
      targets: { owns: ports.targets.owns, resolveGameJoin: async () => state.full ? null : target },
      status: { read: async () => ({ state: "NONE" }) }, catalog: { read: async () => ({ productId, priceMinor: 79000,
        termDays: 30, title: "Test", currency: "RUB", checkedAt: paidAt }) },
      payments: ports.payments, activation: ports.activation, discounts: ports.discounts });
    const command = { ...actor, mode: "NEW", idempotencyKey: "fixture-checkout-key", expectedProductId: productId,
      expectedTotalMinor: 79000, expectedActivityPriceMinor: 137500, returnTarget: "lk1game", selection };
    const query = () => ({ ...actor, orderId: state.row.orderId, returnTarget: "lk1game" });
    return { state, command, core, ports, read: () => core.getActivityReturn(query()),
      sync: () => core.reconcile({ ...query(), eventId: "same-bank-return", idempotencyKey: "fixture-return-key" }),
      cancel: () => core.cancel({ ...query(), idempotencyKey: "fixture-cancel-key" }) };
  }

  test(name + " preserves one checkout through pending, paid, missed proof, same-event recovery and lost seat", async () => {
    const { state, core, command, read, sync } = fixture();
    const { order } = await core.createOrder(command);
    assert.equal(order.payment.paymentUrl, link);
    for (const url of [state.creates[0].successUrl, state.creates[0].failUrl]) {
      assert.equal(new URL(url).searchParams.get("phResidencyOrder"), order.orderId);
    }
    assert.equal((await sync()).order.payment.paymentUrl, link);
    state.bill = paid;
    state.proof = null;
    assert.equal((await sync()).order.state, "PAID_ACTIVATION_PENDING");
    assert.equal((await read()).activeSubscriptionId, null);
    await assert.rejects(() => core.createOrder({ ...command, idempotencyKey: "another-purchase-key" }),
      { code: "RESIDENCY_ORDER_ALREADY_PENDING" });
    for (const wrong of [{ clientSubscriptionId: id(22) }, { providerTransactionId: id(23) },
      { state: "PENDING" }, { activeFrom: expiresAt }, { validUntil: paidAt }, { activeTo: expiresAt }]) {
      state.proof = { ...proof, ...wrong };
      assert.equal((await sync()).order.state, "PAID_ACTIVATION_PENDING");
    }
    state.proof = proof;
    for (const wrong of [{ clientId: id(88) }, { transactionUuid: id(77) }, { subscriptionStatus: "HOLD" }]) {
      state.instance = wrong;
      assert.equal((await sync()).order.state, "PAID_ACTIVATION_PENDING");
    }
    state.instance = {};
    assert.equal((await sync()).order.state, "ACTIVE");
    const result = await read();
    assert.equal(result.activeSubscriptionId, right);
    assert.deepEqual(result.originalTarget, selection);
    assert.equal(result.residency.validUntil, proof.activeTo);
    state.full = true;
    assert.equal((await read()).activeSubscriptionId, null);
    state.full = false;
    state.now += 30000;
    assert.equal((await read()).activeSubscriptionId, null);
    assert.equal((await core.createOrder(command)).order.orderId, order.orderId);
    assert.equal(state.row.events.length, 1);
    assert.equal(state.creates.length, 1);
    assert.ok(state.reads.length > 1);
    for (const body of state.reads) assert.deepEqual(body, { clientSubscriptionId: right, providerTransactionId: tx });
    assert.deepEqual(state.unexpected, []);
  });

  test(name + " refuses a late dispatch and never treats an ambiguous existing NEW as absence", async () => {
    const { state, core, command, ports } = fixture();
    state.delay = Date.parse(selection.startsAt) - at;
    assert.equal((await core.createOrder(command)).order.state, "PAYMENT_FAILED");
    assert.equal(state.creates.length, 0);
    state.instance = { clientId: client };
    assert.equal((await ports.status.read()).state, "UNAVAILABLE");
    assert.deepEqual(state.unexpected, []);
  });

  test(name + " suppresses unsafe links and holds ambiguous failures until the exact transaction is resolved", async () => {
    const { state, core, command, sync, cancel } = fixture();
    const original = await core.createOrder(command);
    assert.equal((await core.readPurchaseAttempt(command)).payment.paymentUrl, link);
    for (const bill of [null, { ...pending, cardPaymentInfo: { status: "PENDING", paymentUrl: link + "-other" } },
      { ...paid, transactionStatus: "CANCELLED" }, { ...paid, refundSum: 1 }, { ...paid, possibleDoublePayment: true },
      { ...paid, paymentLegs: [{ source: "CARD_ONLINE", amountKopecks: 1 }] }, { ...paid, currency: "USD" },
      { ...pending, state: "PAID" }, { ...pending, paymentUrl: link + "-other" },
      { ...pending, cardPaymentInfo: { ...pending.cardPaymentInfo, paymentDueDate: paidAt } },
      { status: "FAILED", state: "PAID" }, { status: "CANCELLED", paymentLegs: paid.paymentLegs },
      { ...paid, status: "FAILED" }, { ...paid, cardPaymentInfo: null },
      { status: "PAID", paymentDate: paidAt, cardPaymentInfo: { paymentUrl: link } }, { status: "CANCELLED", toPay: 1 }]) {
      state.bill = bill;
      assert.equal((await core.readPurchaseAttempt(command)).payment.paymentUrl, null);
      assert.equal((await core.createOrder(command)).order.payment.paymentUrl, null);
      assert.equal((await sync()).order.payment.paymentUrl, null);
      await assert.rejects(cancel);
      assert.equal(state.row.activeSlot, 1);
      assert.equal(state.row.orderId, original.order.orderId);
    }
    state.bill = pending;
    state.now = Date.parse(expiresAt);
    assert.equal((await sync()).order.payment.paymentUrl, null);
    state.bill = { status: "CANCELLED" };
    assert.equal((await sync()).order.state, "PAYMENT_FAILED");
    assert.equal(state.row.activeSlot, null);
    assert.equal(state.creates.length, 1);
    assert.deepEqual(state.reads, []);
    assert.deepEqual(state.unexpected, []);
  });
}
