import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createRaBoostReadIo, prepareRaBoostRuntime, startRaBoostRuntime, verifyRaBoostMongoReadAccess } from "./ra-boost-runtime.mjs";
import { residencyFixture } from "../tests/fixtures/residency-booking-context.mjs";
import { RESIDENCY_PRODUCT_ID } from "../lib/residencyBookingContext.mjs";

const id = n => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const [actor, order, acquired, base, station, room, master, service] = Array.from({ length: 8 }, (_, n) => id(n + 1));
const product = "aa5f492e-17d1-4f02-be28-16dad1660f84";
const policyDigest = "sha256:" + "a".repeat(64);
function withUrl(response, url) {
  Object.defineProperty(response, "url", { value: url.href });
  return response;
}
const readBearer = "fixture-viva-read-" + "x".repeat(24);
const contextBearer = "lk-test-residency-read-v1." + "a".repeat(64);
const actorBearer = "Bearer fixture-user";
const quotePath = "/lk/subscriptions/game-price-preview?pilotOffer=ra-boost";
const contextUrl = "http://127.0.0.1:18930/api/internal/subscriptions/residency-booking-context";

test("Mongo startup admits only the three collection reads", async () => {
  const db = "pilot-fixture";
  const privileges = ["lk_subscription_product_identity", "lk_subscription_daily_booking_ops", "lk_games"]
    .map(collection => ({ resource: { db, collection }, actions: ["find"] }));
  const inspect = (authenticatedUserPrivileges, authenticatedUsers = [{ user: "fixture", db }]) => ({ db: name => {
    assert.equal(name, "admin");
    return { command: async command => {
      assert.deepEqual(command, { connectionStatus: 1, showPrivileges: true });
      return { authInfo: { authenticatedUsers, authenticatedUserPrivileges } };
    } };
  } });
  await verifyRaBoostMongoReadAccess(inspect(privileges), db);
  const [first, second, third] = privileges;
  for (const candidate of [
    [first, second],
    [first, second, first],
    [first, second, { ...third, actions: ["find", "insert"] }],
    [first, second, { ...third, resource: { db, collection: "" } }],
    [first, second, { ...third, resource: { ...third.resource, db: "foreign" } }],
    [...privileges, { resource: { cluster: true }, actions: ["inprog"] }],
  ]) await assert.rejects(verifyRaBoostMongoReadAccess(inspect(candidate), db), /Mongo principal/);
  await assert.rejects(verifyRaBoostMongoReadAccess(inspect(privileges, []), db), /Mongo principal/);
});

test("isolated I/O refuses foreign actors, unreviewed URLs and all writes before forwarding", async () => {
  const calls = [];
  const reads = [];
  const io = createRaBoostReadIo({ actors: [actor], vivaAdmin: readBearer, cupToken: contextBearer,
    readCollection: async (name, query) => { reads.push([name, query]); return []; },
    forward: async (url, init) => { calls.push([url.href, init.method]); return withUrl(Response.json({ id: id(99) }), url); },
  });
  const request = (step, method, url, extra = {}) => ({ url, method,
    _subscriptionPricePreview: { pilotRaBoost: true, tenantKey: "iSkq6G", step, actorClientId: actor, auth: actorBearer, ...extra },
  });
  for (const msg of [
    request("pilotTransaction", "POST", "https://api.vivacrm.ru/api/v1/transactions/" + order, { pilotOrderId: order }),
    request("pilotTransaction", "GET", "https://api.vivacrm.ru/api/v1/transactions/" + id(99), { pilotOrderId: order }),
    request("pilotTransaction", "GET", "https://api.vivacrm.ru/api/v1/transactions/" + order, { pilotOrderId: order, actorClientId: id(99) }),
    request("residency_context", "POST", contextUrl.replace(/context$/, "refresh")),
    request("profile", "GET", "https://other.example/end-user/api/v1/iSkq6G/profile"),
  ]) assert.ok((await io.http(msg)).statusCode >= 400);
  assert.deepEqual(calls, []);
  const denied = request("profile", "GET", "https://api.vivacrm.ru/end-user/api/v1/iSkq6G/profile");
  assert.equal((await io.http(denied)).statusCode, 403);
  assert.equal(calls.length, 1);
  const key = JSON.stringify(["instance", "iSkq6G", actor, base]);
  const read = request("metadata", "", "", { requestedIds: [base] });
  assert.equal((await io.find("metadata", { ...read, payload: { _id: { $ne: key } } })).statusCode, 403);
  await io.find("metadata", { ...read, payload: { _id: { $in: [key] } } });
  assert.deepEqual(reads, [["lk_subscription_product_identity", { _id: { $in: [key] } }]]);
});

const sourceFlow = process.env.LK_TEST_RA_BOOST_SOURCE_FLOW;
const nodeRedPackage = process.env.LK_TEST_RA_BOOST_NODERED_PACKAGE;
test("standalone Node-RED recalculates a full slot with read-only CUP and a linked Viva activation",
  { skip: !sourceFlow || !nodeRedPackage }, async (t) => {
    const dir = await mkdtemp(path.join(tmpdir(), "lk-ra-boost-native-"));
    const runDir = path.join(dir, "run");
    t.after(() => rm(dir, { recursive: true, force: true }));
    await prepareRaBoostRuntime(sourceFlow, runDir);
    const flows = JSON.parse(await readFile(path.join(runDir, "flows.json"), "utf8"));
    assert.ok(flows.every(node => !node.initialize && !node.finalize && ["tab", "function", "catch", "http in", "http response"].includes(node.type)));
    assert.equal(flows.filter(node => node.type === "http in").length, 1);
    assert.ok(!JSON.stringify(flows).includes("/residency-booking-refresh"));

    const date = days => new Date(Date.now() + days * 86400000);
    const time = new Date(date(1).getTime() + 10800000).toISOString().slice(0, 10) + "T12:00:00+03:00";
    const target = { targetKind: "NEW_GAME", slotId: "fixture-slot", stationId: station, roomId: room,
      masterServiceId: master, subServiceIds: [service], startsAt: time, durationMinutes: 60, shareCount: 4 };
    const baseRow = { subscriptionId: base, productId: RESIDENCY_PRODUCT_ID, clientId: actor,
      status: "ACTIVE", purchaseDate: date(-4).toISOString(), activationDate: date(-4).toISOString(),
      expirationDate: date(8).toISOString(), visitsLeft: 20 };
    const boostRow = { subscriptionId: acquired, productId: product, clientId: actor, transactionId: order,
      status: "ACTIVE", activationDate: date(-1).toISOString(), expirationDate: date(6).toISOString(), visitsLeft: 20 };
    const providerFacts = { activationDays: 0, type: "GROUP", variant: "DAYS", appliesTo: "CLIENT",
      hasStudioLimitation: false, hasDirectionLimitation: false, hasTypeLimitation: false,
      hasDayLimitation: false, hasTimeRangeLimitation: false, hasDayTimeLimitation: false,
      availableStudios: [], availableTypes: [], availableDirections: [] };
    const calls = [];
    let stage = "pending";
    let verifiedActor = actor;
    let failContext = false;
    let offerVisible = true;
    const tenant = "iSkq6G";
    const forward = async (url, init) => {
      calls.push([url.href, init.method]);
      assert.equal(init.redirect, "error");
      if (url.href === contextUrl) {
        assert.equal(init.method, "POST");
        assert.equal(init.headers["X-Subscriptions-Lk-Test-Residency-Read-Token"], contextBearer);
        assert.equal(init.headers["X-Subscriptions-Integration-Token"], undefined);
        assert.deepEqual(JSON.parse(init.body), { clientSubscriptionId: base });
        return failContext ? new Response(null, { status: 503 })
          : Response.json(residencyFixture({ clientSubscriptionId: base, startsAt: new Date(time).toISOString() }));
      }
      assert.equal(url.origin, "https://api.vivacrm.ru");
      assert.equal(init.method, "GET");
      const p = url.pathname;
      if (p.endsWith("/profile")) return Response.json({ id: verifiedActor });
      if (p.startsWith("/api/v1/transactions/")) return Response.json({
        id: order, client: { id: actor }, status: stage === "pending" ? "UNPAID" : "PAID",
        sum: 880000, discount: 0, toPay: 880000, paymentDate: stage === "pending" ? null : date(-2).toISOString(),
        products: [{ id: product, type: "SUBSCRIPTION", count: 1, cost: 880000, discount: 0 }],
      });
      if (p.startsWith("/api/v1/clients/")) return Response.json({
        content: [{ ...boostRow, status: stage === "paid" ? "NEW" : "ACTIVE" }],
        number: 0, totalPages: 1, totalElements: 1, last: true, numberOfElements: 1,
      });
      if (p.endsWith("/products/subscriptions/" + product)) return Response.json({
        ...providerFacts, id: product, name: "РАбуста", cost: 880000, validityDays: 7, showToUser: offerVisible,
      });
      if (p === `/end-user/api/v1/${tenant}/subscriptions`) return Response.json(stage === "active" ? [baseRow, boostRow] : [baseRow]);
      if (/\/bookings(?:\/history)?$/.test(p)) return Response.json([]);
      if (p.endsWith("/rooms/" + room)) return Response.json({ id: room });
      if (p.endsWith("/studios")) return Response.json([{ id: station }]);
      if (p.endsWith("/subServices")) return Response.json([{ id: service }]);
      if (p.endsWith("/price")) return Response.json({ [service]: { calculation: { fixture: { basePrice: { valueFrom: 5000 }, impacts: [] } } } });
      assert.fail("Unexpected fixture provider read");
    };
    const readCollection = async (name, query) => {
      if (name === "lk_subscription_daily_booking_ops") return [];
      assert.equal(name, "lk_subscription_product_identity");
      assert.equal(query._id.$in.length, 1);
      const key = JSON.parse(query._id.$in[0]);
      if (key[0] === "instance") {
        assert.deepEqual(key, ["instance", tenant, actor, base]);
        return [{ _id: query._id.$in[0], kind: "instance", tenantKey: tenant,
          actorClientId: actor, subscriptionId: base, productId: RESIDENCY_PRODUCT_ID }];
      }
      assert.deepEqual(key, ["product", tenant, RESIDENCY_PRODUCT_ID]);
      return [{ _id: query._id.$in[0], kind: "product", tenantKey: tenant, productId: RESIDENCY_PRODUCT_ID, name: "Резидентство" }];
    };
    const { flowSha256 } = JSON.parse(await readFile(path.join(runDir, "runtime-manifest.json"), "utf8"));
    const runtime = await startRaBoostRuntime({
      directory: runDir, nodeRedPackage, port: 0, readCollection,
      forward: async (url, init) => withUrl(await forward(url, init), url),
      config: { actors: [actor], flowSha256, approvedPolicyDigest: policyDigest, vivaAdmin: readBearer, vivaAdminExpiresAt: Date.now() + 60000, cupToken: contextBearer,
        terms: { tenantKey: tenant, currency: "RUB", state: "PUBLISHED", saleEnabled: true,
          publicationDigest: policyDigest, validUntilMs: Date.now() + 60000, productId: product,
          productAmountMinor: 880000, durationDays: 7, saleMode: "ADDON", providerFacts, baseProducts: { [RESIDENCY_PRODUCT_ID]: "residency" },
          scopes: [{ targetKind: "NEW_GAME", stationId: station, scopeId: master }] } },
    });
    t.after(() => runtime.stop());
    const url = "http://127.0.0.1:" + runtime.http.address().port;
    const request = async (body, route = quotePath) => {
      const response = await fetch(url + route, { method: "POST", signal: AbortSignal.timeout(5000),
        headers: { "content-type": "application/json", authorization: actorBearer }, body: JSON.stringify(body) });
      return { status: response.status, body: await response.json().catch(() => null) };
    };
    assert.equal((await request({ target }, "/lk/subscriptions/game-price-preview")).status, 404);
    assert.equal((await request({ target }, quotePath + "&extra=1")).status, 404);
    verifiedActor = id(99);
    assert.equal((await request({ target, orderId: order })).status, 401);
    assert.ok(calls.every(([url]) => url.endsWith("/profile")));
    verifiedActor = actor;
    const offer = await request({ target });
    assert.equal(offer.body?.pilotOffer?.baseAmountMinor, 87500, JSON.stringify(offer));
    assert.equal(offer.body.pilotOffer.participationAmountMinor, 0);
    assert.equal((await request({ target, orderId: order })).body.pilotCheckout.state, "pending");
    stage = "paid";
    assert.equal((await request({ target, orderId: order })).body.pilotCheckout.state, "paid");
    stage = "active";
    offerVisible = false;
    const active = await request({ target, orderId: order });
    assert.equal(active.body?.pilotCheckout?.state, "active", JSON.stringify(active));
    assert.equal(active.body.pilotCheckout.quote?.amountMinor, 0, JSON.stringify(active));
    failContext = true;
    assert.equal((await request({ target, orderId: order })).body.pilotCheckout.quote, undefined);
    assert.ok(calls.some(([url, method]) => url === contextUrl && method === "POST"));
    assert.ok(calls.every(([url, method]) => url === contextUrl || method === "GET"));
  });
