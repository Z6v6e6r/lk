import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readRaBoostOrderProgress } from "../../src/lk-pilot/raBoostCheckoutProgress.ts";
import { nextCheckoutStep } from "../../src/lk-pilot/checkoutSequence.ts";
import { attachRaBoostVivaOrder, readRaBoostOrderId, resumeRaBoostOrder, forgetRaBoostVivaOrder } from "../../src/lk-pilot/raBoostOrderHandoff.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [client, order, boost, instance, base, baseInstance, station, room, master, service] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(id);
const date = (offset: number) => new Date(Date.now() + offset * 86_400_000 + 10_800_000).toISOString().slice(0, 19);
const target = { targetKind: "NEW_GAME", slotId: "fixture-slot", stationId: station, roomId: room,
  masterServiceId: master, subServiceIds: [service], startsAt: date(1).slice(0, 10) + "T12:00:00+03:00",
  durationMinutes: 60, shareCount: 4 };
const facts = { activationDays: 0, type: "GROUP", variant: "DAYS", appliesTo: "CLIENT",
  hasStudioLimitation: false, hasDirectionLimitation: false, hasTypeLimitation: false,
  hasDayLimitation: false, hasTimeRangeLimitation: false, hasDayTimeLimitation: false,
  availableStudios: [], availableDirections: [], availableTypes: [] };
const terms = { tenantKey: "iSkq6G", state: "PUBLISHED", currency: "RUB", saleEnabled: true, publicationDigest: "sha256:" + "a".repeat(64),
  validUntilMs: Date.now() + 300_000, productId: boost, productAmountMinor: 880_000, durationDays: 7, saleMode: "ADDON",
  baseProducts: { [base]: "residency" }, providerFacts: facts, scopes: [{ targetKind: "NEW_GAME", stationId: station, scopeId: master }] };
const root = "https://api.vivacrm.ru";
const provider = "/end-user/api/v1/iSkq6G/";
const subscriptions = provider + "subscriptions?includeFinished=true&size=1000";
const canonical = {
  unwrapRecord: (value: unknown) => value,
  isObj: (value: unknown) => value && typeof value === "object" && !Array.isArray(value),
  collectExactProductIds: (row: { productId?: string }) => row.productId ? [row.productId] : [],
  lk1LifecycleInstant: (raw: string, end: boolean) =>
    Date.parse(raw.length === 10 ? raw + (end ? "T23:59:59.999+03:00" : "T00:00:00+03:00")
      : /(?:Z|[+-]\d\d:\d\d)$/.test(raw) ? raw : raw + "+03:00"),
  isSubscriptionBooking: () => false,
};
const read = (name: string) => readFileSync(new URL(`../nodered_subscription_price_preview_nodes/${name}.js`, import.meta.url), "utf8");
const candidatePath = process.env.LK522_TEST_CANDIDATE;
const installedPrefix = "lk_subscription_price_preview_20260908_";
const candidate = candidatePath ? JSON.parse(readFileSync(candidatePath, "utf8")) as { id: string; func: string }[] : null;
const body = (name: string) => candidate?.find(node => node.id === installedPrefix + name)?.func ?? read(name);
const runtimeGlobal = { get: (key: string) => ({
  vivacrm_access_token: "fixture-admin", vivacrm_token_expires_at: Date.now() + 120_000,
} as Record<string, unknown>)[key] };
const runtimeEnv = { get: () => JSON.stringify(terms) };
const entry = new Function("msg", "global", body("entry"));
const route = new Function("msg", "global", "env", "fixtureCanonical", candidate
  ? body("router")
  : "const canonical = fixtureCanonical;\n" + read("raBoost") + "\n" + body("router"));
const finalize = new Function("msg", "global", body("final"));
const selectionKey = JSON.stringify([target.slotId, station, room, master, [service], target.startsAt, 60, 4]);
const purchase = { scope: "same-tab", targetKey: selectionKey, orderId: order,
  product: { id: boost, name: "РАбуста", amountMinor: 880_000, durationDays: 7 } };
const linked = { subscriptionId: instance, productId: boost, clientId: client,
  transactionId: order, status: "ACTIVE", activationDate: date(-1), expirationDate: date(5).slice(0, 10) };
const owned = { productId: base, clientId: client, subscriptionId: baseInstance,
  status: "ACTIVE", activationDate: date(-4), expirationDate: date(8).slice(0, 10) };

function exercise(phase: "pending" | "paid" | "active", change: {
  transaction?: Record<string, unknown>; linkedRows?: typeof linked[]; ownedRows?: (typeof linked | typeof owned)[];
  provenance?: string; noCoverage?: boolean;
} = {}) {
  const calls: string[] = [];
  const tx = { id: order, client: { id: client }, status: phase === "pending" ? "UNPAID" : "PAID",
    toPay: 880_000, sum: 880_000, discount: 0, refundSum: 0, transactionRefunds: [],
    paymentDate: phase === "pending" ? undefined : new Date(Date.now() - 2 * 86_400_000).toISOString(),
    products: [{ id: boost, count: 1, type: "SUBSCRIPTION", cost: 880_000, discount: 0 }], ...change.transaction };
  const row = { ...linked, status: phase === "paid" ? "NEW" : "ACTIVE" };
  const instances = change.linkedRows ?? [row];
  const headers = { authorization: "Bearer fixture-owner" };
  const msg = entry({ req: { headers, query: { pilotOffer: "ra-boost" } }, payload: { target, orderId: order },
    _msgid: "fixture-quote" }, runtimeGlobal);
  for (let n = 0; n < 10; n++) {
    const output = route(msg, runtimeGlobal, runtimeEnv, canonical);
    if (output[4]) return { response: finalize(output[4], runtimeGlobal).payload, calls };
    if (output[1]) {
      const ctx = msg._subscriptionPricePreview;
      assert.equal(ctx.step, "metadata");
      assert.deepEqual(ctx.requestedIds, [baseInstance], "new Boost must not be requested as a base subscription");
      assert.deepEqual(msg.payload, { _id: { $in: [JSON.stringify(["instance", "iSkq6G", client, baseInstance])] } });
      // The pre-existing evaluator is outside this change. Feed its confirmed
      // 30% base quote into the real Boost calculator to exercise the changed path.
      Object.assign(ctx, { step: "next", pending: [], instanceErrors: {}, basePriceMinor: 125_000,
        metadata: { [baseInstance]: { productId: base } }, bookings: [], activeBookings: [], operations: [],
        quotes: [{ subscriptionId: baseInstance, status: "AVAILABLE", amountMinor: change.noCoverage ? 125_000 : 87_500,
          expiresAt: Date.now() + 27_000 }] });
      continue;
    }
    assert.ok(output[0], "only Viva GET or metadata lookup may be dispatched");
    assert.equal(msg.method, "GET");
    calls.push(msg.url);
    assert.ok(msg.url.startsWith(root));
    const path = msg.url.slice(root.length);
    msg.responseUrl = path.startsWith("/api/v1/transactions/") ? change.provenance ?? msg.url : msg.url;
    msg.statusCode = 200;
    if (path === provider + "profile") msg.payload = { id: client };
    else if (path === "/api/v1/transactions/" + order) msg.payload = tx;
    else if (path === "/api/v1/clients/" + client + "/subscriptions?includeFinished=true&size=200&page=0") {
      msg.payload = { content: instances, number: 0, totalElements: instances.length, totalPages: 1,
        numberOfElements: instances.length, last: true };
    } else if (path === subscriptions) {
      msg.payload = change.ownedRows ?? [owned, row];
    } else if (path === provider + "products/subscriptions/" + boost) {
      msg.payload = { ...facts, id: boost, name: "РАбуста", cost: 880_000, validityDays: 7 };
    } else assert.fail("Unexpected provider request: " + path);
  }
  assert.fail("Preview did not finish");
}

test("the same Viva order moves from unpaid to paid to active; only the fresh active quote is 0 ₽", () => {
  const transitions = ["pending", "paid", "active"] as const;
  const expected = ["payment", "activation", "confirm"];
  transitions.forEach((phase, i) => {
    const { response, calls } = exercise(phase);
    assert.equal(response.pilotCheckout.state, phase);
    assert.equal(Boolean(response.pilotCheckout.quote), phase === "active");
    assert.equal(calls.length, [2, 3, 5][i]);
    assert.equal(response.pilotOffer, undefined);
    if (phase === "active") assert.equal(response.pilotCheckout.quote.amountMinor, 0);
    const progress = readRaBoostOrderProgress(response, purchase, Date.now(), 50);
    assert.equal(nextCheckoutStep(purchase, progress?.status ?? null, progress?.quote ?? null,
      { ...purchase, now: progress?.now ?? 0 }), expected[i]);
  });
});

test("rejects cross-account and wrong product/amount evidence, refunds, redirects or ambiguous instances", () => {
  for (const change of [
    { transaction: { client: { id: id(99) } } },
    { transaction: { toPay: 800_000 } },
    { transaction: { productId: id(99) } },
    { transaction: { refundSum: 1 } },
    { transaction: { transactionStatus: { status: "REFUNDED" } } },
    { transaction: { transactionStatus: { transactionStatus: "REFUNDED" } } },
    { transaction: { paidAmountMinor: 800_000 } },
    { transaction: { currency: "EUR" } },
    { provenance: root + "/api/v1/transactions/" + id(99) },
    { linkedRows: [linked, { ...linked, subscriptionId: id(99) }] },
    { linkedRows: [{ ...linked, productId: id(99) }] },
    { linkedRows: [{ ...linked, transactionUuid: id(99) }] },
  ]) {
    const { response } = exercise("active", change);
    assert.ok(response.error);
    assert.equal(response.pilotCheckout, undefined);
  }
  const refunded = exercise("active", { transaction: { status: "REFUNDED", refundSum: 880_000 } }).response;
  assert.equal(refunded.pilotCheckout.state, "closed");
  assert.equal(refunded.pilotCheckout.quote, undefined);
});

test("an unconfirmed end-user instance or an ineligible base produces no zero quote", () => {
  assert.equal(exercise("active", { ownedRows: [owned] }).response.pilotCheckout.state, "paid");
  assert.equal(exercise("active", { ownedRows: [owned, { ...linked, subscriptionId: id(99) }] }).response.pilotCheckout.quote, undefined);
  assert.equal(exercise("active", { noCoverage: true }).response.pilotCheckout.quote, undefined);
});

test("client suppresses a different order or target and expires the quote using server time", () => {
  const result = exercise("active").response;
  assert.equal(readRaBoostOrderProgress(result, { ...purchase, orderId: id(99) }, Date.now(), 1), null);
  assert.equal(readRaBoostOrderProgress(result, { ...purchase, targetKey: "another game" }, Date.now(), 1), null);
  assert.equal(readRaBoostOrderProgress(result, purchase, Date.now(), 30_000)?.quote, null);
});

test("the handoff restores only the matching session and target and preserves the original order", () => {
  const storage = new Map<string, string>();
  const original = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  } });
  try {
    const { orderId, ...intent } = purchase;
    assert.ok(attachRaBoostVivaOrder(intent, orderId));
    assert.equal(attachRaBoostVivaOrder(intent, id(99)), false);
    assert.deepEqual(resumeRaBoostOrder(intent.scope, intent.targetKey), intent);
    assert.equal(resumeRaBoostOrder("other-session", intent.targetKey), null);
    assert.equal(readRaBoostOrderId({ ...intent, targetKey: "different event" }), null);
    forgetRaBoostVivaOrder(intent);
    assert.equal(readRaBoostOrderId(intent), null);
  } finally {
    if (original) Object.defineProperty(globalThis, "sessionStorage", original);
    else Reflect.deleteProperty(globalThis, "sessionStorage");
  }
});

test("Node-RED accepts the order field only for the opt-in NEW_GAME preview", () => {
  const request = (query: Record<string, string>, selection: Record<string, unknown>) => entry({
    req: { headers: { authorization: "Bearer fixture-owner" }, query },
    payload: { target: selection, orderId: order },
  }, runtimeGlobal)._subscriptionPricePreview;
  assert.equal(request({ pilotOffer: "ra-boost" }, target).pilotOrderId, order);
  assert.equal(request({}, target).statusCode, 400);
  assert.equal(request({ pilotOffer: "ra-boost" }, { targetKind: "TOURNAMENT", exerciseId: order }).statusCode, 400);
});
