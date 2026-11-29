import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { once } from "node:events";
import test from "node:test";
import { isPilotPostBodyAllowed, readPilotTarget } from "./policy.mjs";
import { createPilotServer } from "./server.mjs";

const lk = "https://padlhub.su";
const viva = "https://api.vivacrm.ru/end-user/api/v1/iSkq6G";
const quotes = lk + "/lk/subscriptions/game-price-preview";
const eventTariffs = viva.replace("/v1/", "/v2/") + "/products/one-times";
const exerciseId = "00000000-0000-4000-8000-000000000001";
const eventTariffQuery = "?exerciseId=" + exerciseId;

test("pilot opens the established browse and tariff contracts", () => {
  for (const url of [
    lk + "/lk/games?public=true&limit=20&_ts=1", lk + "/lk/games/123abc", lk + "/api/tournaments/123abc/registration/me",
    lk + "/lk/onboarding/stations", lk + "/api/tournaments?date=2026-11-25",
    viva + "/exercises?date=2026-11-25", viva + "/studios?size=1000",
    "https://api.vivacrm.ru/api/v1/time?timeZone=Europe%2FMoscow",
    viva + "/products/master-services/123abc/price", viva + "/products/master-services/123abc/meta",
    viva + "/products/master-services/123abc/subServices?studioId=123&showAll=true",
    viva + "/products/master-services/123abc/studios",
    eventTariffs + eventTariffQuery,
  ]) assert.ok(readPilotTarget(url, "GET"), url);
  for (const url of [quotes, viva + "/transactions/preview", viva + "/products/master-services/123abc/timeslots"]) {
    assert.ok(readPilotTarget(url, "POST"), url);
  }
});

test("pilot rejects writes, side-effecting reads and unreviewed routes", () => {
  for (const [method, target] of [
    ["POST", lk + "/lk/games/split/cleanup"],
    ["POST", lk + "/lk/games/123abc/split/join"],
    ["GET", lk + "/api/tournaments?refresh=if-stale"],
    ["GET", lk + "/lk/onboarding/stations?includeInactive=true"],
    ["POST", lk + "/lk/onboarding/stations"],
    ["POST", viva + "/products/master-services/123abc/subServices"],
    ["GET", viva + "/products/master-services/123abc/subServices?studioId=123&showAll=false"],
    ["GET", viva.replace("/v1/", "/v2/") + "/products/master-services/123abc/meta"],
    ["GET", lk + "/lk/games/by-phone?phone=70000000000"],
    ["GET", lk + "/lk/games/by-phone"],
    ["GET", lk + "/lk/games?public=true&profileId=someone"],
    ["GET", lk + "/lk/games?public=true&public=false"],
    ["GET", lk + "/lk/games?limit=20"],
    ["GET", lk + "/lk/subscriptions/product?subId=test"],
    ["GET", lk + "/lk/games/123.%2Fxyz"],
    ["GET", "https://unexpected.example/api/tournaments"],
    ["POST", viva + "/transactions"],
    ["POST", viva + "/products/master-services/123abc/pay"],
    ["DELETE", viva + "/bookings/123abc"],
    ["POST", eventTariffs + eventTariffQuery],
    ["GET", eventTariffs],
    ["GET", eventTariffs + "?exerciseId=fixture"],
    ["GET", eventTariffs + eventTariffQuery + "&exerciseId=" + exerciseId],
    ["GET", eventTariffs + eventTariffQuery + "&clientId=fixture"],
    ["GET", eventTariffs.replace("/v2/", "/v1/") + eventTariffQuery],
    ["GET", eventTariffs.replace("iSkq6G", "tenant") + eventTariffQuery],
    ["GET", eventTariffs.replace("api.vivacrm.ru", "unexpected.example") + eventTariffQuery],
  ]) assert.equal(readPilotTarget(target, method), null, target);
  assert.equal(isPilotPostBodyAllowed(new URL(quotes), { action: "checkout" }), false);
  assert.equal(isPilotPostBodyAllowed(new URL(quotes), { target: { targetKind: "GROUP_TRAINING_RESIDENCY_PURCHASE", exerciseId: "x" } }), false);
  assert.ok(isPilotPostBodyAllowed(new URL(quotes), { target: { targetKind: "GROUP_TRAINING", exerciseId: "x" } }));
});

test("gateway forwards a vetted query once and never follows payment redirects", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "lk-pilot-http-"));
  const version = "a".repeat(24);
  await writeFile(path.join(directory, "release.json"), JSON.stringify({ version }));
  const calls = [];
  const pageOrigin = "https://padlhub.ru";
  const server = createPilotServer({ directory, pageOrigin, forward: async (url, init) => {
    calls.push([url.href, init]);
    if (url.pathname.endsWith("/games")) return Response.redirect("https://bank.example/invoice");
    return Response.json({ quotes: [] });
  }});
  t.after(async () => {
    server.close();
    await rm(directory, { recursive: true, force: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const local = `http://127.0.0.1:${server.address().port}`;
  const run = (method, target, body, origin = pageOrigin) => fetch(local + "/lk-pilot-api", {
    method, headers: { origin, "x-lk-pilot-target": target, "content-type": "application/json", authorization: "Bearer fixture" },
    body: body && JSON.stringify(body),
  });

  assert.equal((await run("POST", viva + "/transactions", { value: 1 })).status, 405);
  assert.equal((await run("POST", quotes, { action: "create" })).status, 405);
  assert.equal((await run("GET", lk + "/lk/games", null, "https://unexpected.example")).status, 403);
  assert.equal(calls.length, 0);
  assert.equal((await run("POST", quotes, { target: { targetKind: "TOURNAMENT", exerciseId: "fixture" } })).status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].headers.authorization, "Bearer fixture");
  assert.equal((await run("GET", lk + "/lk/games?public=true")).status, 502);
  assert.equal(calls[1][1].redirect, "manual");
  assert.equal((await run("POST", eventTariffs + eventTariffQuery, {})).status, 405);
  assert.equal((await run("GET", eventTariffs + eventTariffQuery + "&clientId=fixture")).status, 405);
  assert.equal(calls.length, 2);
  assert.equal((await run("GET", eventTariffs + eventTariffQuery)).status, 200);
  assert.equal(calls.length, 3);
  assert.equal(calls[2][0], eventTariffs + eventTariffQuery);
  assert.equal(calls[2][1].method, "GET");
  assert.equal((await fetch(local + `/lk-pilot/${version}/release.json`)).status, 200);
  assert.equal((await fetch(local + `/lk-pilot/${"b".repeat(24)}/release.json`)).status, 404);
});

test("gateway gives an exact game subscription quote more time and aborts abandoned reads", async (t) => {
  const deadlines = [];
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, "timeout", ms => {
    deadlines.push(ms);
    return timeout(ms);
  });
  let activate;
  const activated = new Promise(resolve => { activate = resolve; });
  let abort;
  const aborted = new Promise(resolve => { abort = resolve; });
  const pageOrigin = "https://padlhub.ru";
  const server = createPilotServer({ directory: tmpdir(), pageOrigin, forward: async (url, init) => {
    if (url.href === quotes) return Response.json({ quotes: [] });
    activate();
    await new Promise(resolve => init.signal.addEventListener("abort", resolve, { once: true }));
    abort();
    return Response.json({});
  }});
  t.after(() => server.close());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const endpoint = `http://127.0.0.1:${server.address().port}/lk-pilot-api`;
  const headers = { origin: pageOrigin, "x-lk-pilot-target": quotes, "content-type": "application/json" };
  const response = await fetch(endpoint, { method:"POST", headers, body: JSON.stringify({
    target: { targetKind: "EXISTING_GAME", gameId: "fixture", startsAt: "2026-11-27T12:00:00+03:00", durationMinutes: 120 },
  }) });
  assert.equal(response.status, 200);
  await response.json();
  const request = new AbortController();
  const pending = fetch(endpoint, { signal: request.signal, headers: { ...headers, "x-lk-pilot-target": lk+"/lk/games?public=true" } });
  const rejected = assert.rejects(pending, { name: "AbortError" });
  await activated;
  request.abort();
  await Promise.all([rejected, aborted]);
  assert.deepEqual(deadlines, [29_000, 8_000]);
});

test("RA Boost pilot request forwards only the advisory action and a normal target", () => {
  const url = quotes + "?pilotOffer=ra-boost";
  const target = { targetKind: "GROUP_TRAINING", exerciseId };
  assert.equal(readPilotTarget(url, "POST")?.href, url);
  assert.equal(readPilotTarget(url + "&pilotOffer=ra-boost", "POST"), null);
  assert.equal(readPilotTarget(url + "&force=true", "POST"), null);
  assert.equal(readPilotTarget(quotes + "?pilotOffer=purchase", "POST"), null);
  assert.equal(readPilotTarget(viva + "/transactions?pilotOffer=ra-boost", "POST"), null);
  assert.ok(isPilotPostBodyAllowed(new URL(url), { target }));
  assert.equal(isPilotPostBodyAllowed(new URL(url), { target, subscriptionIds: [] }), false);
  const orderId = "00000000-0000-4000-8000-000000000005";
  const gameTarget = { targetKind: "NEW_GAME", slotId: "fixture", stationId: orderId, roomId: orderId,
    masterServiceId: orderId, subServiceIds: [orderId], startsAt: "2026-11-30T12:00:00+03:00",
    durationMinutes: 60, shareCount: 4 };
  assert.ok(isPilotPostBodyAllowed(new URL(url), { target: gameTarget, orderId }));
  assert.equal(isPilotPostBodyAllowed(new URL(url), { target, orderId }), false);
  assert.equal(isPilotPostBodyAllowed(new URL(quotes), { target: gameTarget, orderId }), false);
  assert.equal(isPilotPostBodyAllowed(new URL(url), { target: gameTarget, orderId: "wrong" }), false);
  assert.equal(isPilotPostBodyAllowed(new URL(url), { target: gameTarget, orderId, activate: true }), false);
  assert.equal(isPilotPostBodyAllowed(new URL(url), { target: { ...target, offerAmount: 0 } }), false);
});

test("only opt-in Boost requests reach the fixed isolated loopback, without a shared fallback", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "lk-ra-isolated-route-"));
  const order = "00000000-0000-4000-8000-000000000005";
  const target = { targetKind: "NEW_GAME", slotId: "fixture", stationId: order, roomId: order,
    masterServiceId: order, subServiceIds: [order], startsAt: "2026-11-30T12:00:00+03:00",
    durationMinutes: 60, shareCount: 4 };
  const shared = [], isolated = [];
  const args = { directory, pageOrigin: "https://padlhub.ru",
    forward: async (url, init) => { shared.push([url.href, init]); return Response.json({}); } };
  const enabled = createPilotServer({ ...args, boostForward: async (url, init) => {
    isolated.push([url, init]);
    return Response.json({});
  } });
  const disabled = createPilotServer(args);
  for (const server of [enabled, disabled]) {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
  }
  t.after(async () => {
    await Promise.all([enabled, disabled].map(server => new Promise(resolve => server.close(resolve))));
    await rm(directory, { recursive: true, force: true });
  });
  const request = (server, url, body) => fetch("http://127.0.0.1:" + server.address().port + "/lk-pilot-api", {
    method: "POST", headers: { origin: args.pageOrigin, "x-lk-pilot-target": url,
      "content-type": "application/json", authorization: "Bearer fixture" }, body: JSON.stringify(body),
  });
  const boost = quotes + "?pilotOffer=ra-boost";
  assert.equal((await request(disabled, boost, { target })).status, 503);
  assert.equal((await request(enabled, boost, { target, orderId: order, purchase: true })).status, 405);
  assert.equal((await request(enabled, boost + "&other=1", { target })).status, 405);
  assert.equal((await request(enabled, boost, { target, orderId: order })).status, 200);
  assert.equal((await request(enabled, quotes, { target })).status, 200);
  assert.equal(shared.length, 1);
  assert.equal(shared[0][0], quotes);
  assert.equal(isolated.length, 1);
  assert.equal(isolated[0][0], "http://127.0.0.1:18928/lk/subscriptions/game-price-preview?pilotOffer=ra-boost");
  assert.deepEqual(JSON.parse(isolated[0][1].body), { target, orderId: order });
  assert.equal(isolated[0][1].redirect, "manual");
});
