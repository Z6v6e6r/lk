import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import ts from "typescript";
import { bindFprBroadcast } from "../nodered_fpr_bound_broadcast.mjs";
import { patchFprBoundBroadcast } from "../patch_fpr_bound_broadcast.mjs";
import { buildFprNodeFunction } from "../nodered_fpr6x25.mjs";
import { guardFprBroadcast } from "../nodered_fpr_cancel_broadcast.mjs";
import { createTournamentBroadcastController } from "../../src/components/tournaments/tournamentBroadcastController.ts";
import { SKOLKOVO_TOURNAMENT_BROADCAST_STATION_ID as stationId } from "../../src/components/tournaments/tournamentBroadcast.ts";
import type { TournamentBroadcastState, TournamentBroadcastStateRequest } from "../../src/utils/apiClient.ts";

const tournamentId = "fpr-11111111-2222-4333-8444-555555555555";
const inactive = (extra: Partial<TournamentBroadcastState> = {}): TournamentBroadcastState => ({ tournamentId, stationId, active: false, status: "inactive", ...extra });
type Options = Parameters<typeof createTournamentBroadcastController>[0];
function fixture(overrides: Partial<Options> = {}) {
  const writes: TournamentBroadcastStateRequest[] = [], reads: Array<[string, string | null]> = [];
  let persisted = inactive();
  const controller = createTournamentBroadcastController({
    tournamentId, stationId,
    read: async (id, station) => { reads.push([id, station]); return { data: persisted }; },
    write: async request => {
      writes.push(structuredClone(request));
      persisted = inactive({ active: request.action === "start", status: request.action === "start" ? "active" : "inactive", activeTargets: request.action === "start" ? ["right_arena", "left_arena"] : [] });
      return { data: persisted };
    }, ...overrides,
  });
  return { controller, reads, writes };
}

test("FPR broadcast verifies status, sends only logical screen selectors, and stop never inherits target", async () => {
  const { controller: c, writes } = fixture();
  assert.equal(await c.start("both"), false); assert.equal(writes.length, 0);
  await c.refresh(); assert.equal(c.getSnapshot().verified, true);
  assert.equal(await c.start("both"), true);
  assert.deepEqual(writes[0], { tournamentId, stationId, action: "start", target: "both" });
  assert.equal(c.getSnapshot().active, true);
  assert.equal(await c.stop(), true);
  assert.deepEqual(writes[1], { tournamentId, stationId, action: "stop" });
  assert.equal(c.getSnapshot().needsStop, false);
});

test("screen selection is mandatory only for configured multi-screen stations", async () => {
  const { controller: c, writes } = fixture(); await c.refresh();
  assert.equal(await c.start(), false); assert.equal(writes.length, 0);
  assert.equal(await c.start("unexpected" as "both"), false); assert.equal(writes.length, 0);
  const singleWrites: TournamentBroadcastStateRequest[] = [];
  const singleStation = "a92348a1-1a1a-4b4b-8c8c-d83a3f355932";
  const single = fixture({ stationId: singleStation, read: async () => ({ data: inactive({ stationId: singleStation }) }), write: async request => {
    singleWrites.push(request); return { data: inactive({ stationId: singleStation, active: true, status: "active" }) };
  } }).controller;
  await single.refresh(); assert.equal(await single.start(), true);
  assert.deepEqual(singleWrites, [{ tournamentId, stationId: singleStation, action: "start" }]);
});

test("double click and a simultaneous stop dispatch one device operation", async () => {
  let resolve!: (reply: { data: TournamentBroadcastState }) => void;
  let count = 0;
  const pending = new Promise<{ data: TournamentBroadcastState }>(done => { resolve = done; });
  const c = fixture({ write: async () => { count += 1; return pending; } }).controller;
  await c.refresh(); const first = c.start("both");
  assert.equal(await c.start("both"), false); assert.equal(await c.stop(), false); assert.equal(count, 1);
  resolve({ data: inactive({ active: true, status: "active" }) });
  assert.equal(await first, true); assert.equal(c.getSnapshot().loading, false);
});

test("unconfirmed start plus unavailable status requires explicit stop and never retries start", async () => {
  let reads = 0; const writes: TournamentBroadcastStateRequest[] = [];
  const c = fixture({
    read: async () => { if (++reads > 1) throw new Error("status unavailable"); return { data: inactive() }; },
    write: async request => { writes.push(request); if (request.action === "start") throw new Error("response lost"); return { data: inactive() }; },
  }).controller;
  await c.refresh(); assert.equal(await c.start("both"), false);
  assert.equal(c.getSnapshot().needsStop, true); assert.equal(c.getSnapshot().recoveryRequired, true);
  assert.equal(await c.start("both"), false); assert.equal(writes.length, 1);
  assert.equal(await c.stop(), true); assert.equal(writes.length, 2); assert.equal(writes[1].action, "stop");
});

test("lost start response reconciles actual active state through GET without another POST", async () => {
  let reads = 0, writes = 0;
  const c = fixture({
    read: async () => ({ data: ++reads === 1 ? inactive() : inactive({ active: true, status: "active", activeTargets: ["left_arena"] }) }),
    write: async () => { writes += 1; return { error: { message: "timeout" } }; },
  }).controller;
  await c.refresh(); assert.equal(await c.start("left_arena"), false);
  assert.equal(writes, 1); assert.equal(c.getSnapshot().needsStop, true);
  assert.deepEqual(c.getSnapshot().activeTargets, ["left_arena"]);
  assert.equal(await c.start("right_arena"), false); assert.equal(writes, 1);
});

test("bounded server lease blocks all commands then exposes stop recovery", async () => {
  let clock = Date.parse("2026-10-29T09:00:00Z"), writes = 0;
  const c = fixture({ now: () => clock,
    read: async () => ({ data: inactive({ active: true, status: "starting", operationInProgress: true, operationLeaseUntil: new Date(clock + 1000).toISOString() }) }),
    write: async request => { writes += 1; assert.equal(request.action, "stop"); assert.equal("target" in request, false); return { data: inactive() }; },
  }).controller;
  await c.refresh(); assert.equal(await c.stop(), false); assert.equal(await c.start("both"), false); assert.equal(writes, 0);
  clock += 1001; c.reconcileLease();
  assert.equal(c.getSnapshot().operationInProgress, false); assert.equal(c.getSnapshot().recoveryRequired, true);
  assert.equal(await c.stop(), true); assert.equal(writes, 1);
});

test("disposed view ignores late GET and late POST responses", async () => {
  let resolve!: (reply: { data: TournamentBroadcastState }) => void;
  const pending = new Promise<{ data: TournamentBroadcastState }>(done => { resolve = done; });
  const c = fixture({ read: async () => pending }).controller;
  let updates = 0; c.subscribe(() => { updates += 1; });
  const refresh = c.refresh(); c.dispose(); const before = updates;
  resolve({ data: inactive({ active: true, status: "active" }) }); await refresh;
  assert.equal(updates, before); assert.equal(c.getSnapshot().active, false);
  let finish!: (reply: { data: TournamentBroadcastState }) => void;
  const post = new Promise<{ data: TournamentBroadcastState }>(done => { finish = done; });
  const other = fixture({ write: async () => post }).controller; await other.refresh();
  const command = other.start("both"); other.dispose(); finish({ data: inactive({ active: true, status: "active" }) });
  assert.equal(await command, false); assert.equal(other.getSnapshot().active, false);
});

test("wrong tournament status is rejected and cannot enable start", async () => {
  const { controller: c, writes } = fixture({ read: async () => ({ data: inactive({ tournamentId: "other" }) }) });
  await c.refresh(); assert.equal(c.getSnapshot().verified, false); assert.match(c.getSnapshot().error!, /другого турнира/);
  assert.equal(await c.start("both"), false); assert.equal(writes.length, 0);
});

test("incomplete or inconsistent status cannot turn client station metadata into start authority", async () => {
  for (const data of [
    { tournamentId }, inactive({ stationId: null }), inactive({ stationId: "local-studio:forged" }),
    inactive({ active: false, status: "active" }),
    inactive({ active: true, status: "starting", operationInProgress: true, operationLeaseUntil: "invalid" }),
  ]) {
    const { controller: c, writes } = fixture({ read: async () => ({ data: data as TournamentBroadcastState }) });
    await c.refresh(); assert.equal(c.getSnapshot().verified, false);
    assert.equal(await c.start("both"), false); assert.equal(writes.length, 0);
  }
  const cached = fixture({ initialState: inactive({ active: true, status: "active" }), read: async () => ({ data: { tournamentId } as TournamentBroadcastState }) });
  await cached.controller.refresh();
  assert.equal(cached.controller.getSnapshot().needsStop, true);
  assert.equal(await cached.controller.stop(), true);
});

test("offline mode dispatches no requests; verified server station overrides stale payload station", async () => {
  const offline = fixture({ online: false }); await offline.controller.refresh();
  assert.equal(await offline.controller.start("both"), false); assert.equal(offline.reads.length, 0); assert.equal(offline.writes.length, 0);
  offline.controller.setOnline(true); await offline.controller.refresh(); assert.equal(offline.reads.length, 1);
  const writes: TournamentBroadcastStateRequest[] = [];
  const c = fixture({ stationId: "local-studio:untrusted", read: async (_id, station) => { assert.equal(station, null); return { data: inactive() }; }, write: async request => {
    writes.push(request); return { data: inactive({ active: true, status: "active" }) };
  } }).controller;
  await c.refresh(); assert.equal(await c.start("both"), true); assert.equal(writes[0].stationId, stationId);
});

const legacyRouteSource = fs.readFileSync("scripts/nodered_tournament_broadcast_nodes/fn_tournament_broadcast_route.js", "utf8");
const route = new Function("msg", "env", buildFprNodeFunction(legacyRouteSource, "broadcast_route"));
const deviceEnvironment = { get: (key: string) => ({
  TOURNAMENT_BROADCAST_API_BASE_URL: "https://broadcast.example.test", TOURNAMENT_BROADCAST_BEARER_TOKEN: "server-only-token",
  CUP_STATION_SETTINGS_JSON: JSON.stringify({ [stationId]: { tournamentBroadcastTargets: { right_arena: "box-right", left_arena: "box-left" } } }),
} as Record<string, string>)[key] };
function routeMessage(action: string, host = false, kind = "fpr_6x25") {
  return { payload: [{ tournamentId, tournamentType: kind, organizer: { id: "organizer" }, params: { stationId } }],
    _tournamentBroadcast: { action, tournamentId, profileId: "organizer", hasHostingAccess: host, requestedStationId: stationId, requestedTarget: action === "start" ? "both" : null } };
}

test("FPR creator metadata, forged claim and source alias cannot grant physical screen start or stop", () => {
  for (const action of ["start", "stop"]) {
    const msg = routeMessage(action);
    Object.assign(msg.payload[0].params, { sourceExerciseId: "pretend-authoritative", broadcast: { stationId, active: true, operationId: "forged-claim" } });
    const result = route(msg, deviceEnvironment);
    assert.equal(result[0], null); assert.equal(result[1], null); assert.equal(result[2].statusCode, 403);
    assert.equal(result[2].payload.code, "FPR_BROADCAST_HOST_ACCESS_REQUIRED");
    assert.equal(result[2].headers["Cache-Control"], "no-store");
  }
});

test("server-authorized tournament host starts the exact FPR ID through the existing claimed dispatch", () => {
  const input = routeMessage("start", true);
  Object.assign(input.payload[0].params, { sourceExerciseId: "different-source-event" });
  const result = route(input, deviceEnvironment);
  const message = Array.isArray(result[0]) ? result[0][0] : result[0];
  assert.ok(message); assert.equal(result[2], null);
  assert.equal(message._tournamentBroadcast.tournamentId, tournamentId);
  assert.equal(message._tournamentBroadcast.action, "start");

  const dispatch = new Function("msg", fs.readFileSync("scripts/nodered_tournament_broadcast_nodes/fn_tournament_broadcast_dispatch.js", "utf8"));
  const prepared = dispatch(structuredClone(message));
  assert.ok(prepared[0]); assert.equal(prepared[1], null); assert.equal(prepared[2], null);
  const claimed = dispatch({ ...prepared[0], payload: { acknowledged: true, matchedCount: 1, modifiedCount: 1 } });
  assert.equal(claimed[0], null); assert.equal(claimed[2], null);
  assert.equal(claimed[1].length, 2);
  for (const request of claimed[1]) {
    assert.equal(request.method, "POST");
    assert.match(request.url, /\/tournament\/start$/);
    assert.deepEqual(request.payload, { tournament_id: tournamentId });
  }
});

test("staff FPR stop, owner status and ordinary-format ownership use the unchanged legacy route", () => {
  const legacy = new Function("msg", "env", legacyRouteSource);
  for (const input of [routeMessage("stop", true), routeMessage("status"), routeMessage("start", false, "americano_classic")]) {
    const wrapped = route(structuredClone(input), deviceEnvironment), original = legacy(structuredClone(input), deviceEnvironment);
    // Operation IDs, join IDs and timestamps are generated per independent evaluation.
    const sanitize = (value: unknown) => JSON.parse(JSON.stringify(value, (key, entry) => {
      if (/operationId|operationLeaseUntil|updatedAt/.test(key)) return "generated";
      if (key === "id" && typeof entry === "string" && new RegExp(`^${tournamentId}:command:\\d+$`).test(entry)) return `${tournamentId}:command:generated`;
      return entry;
    }));
    assert.deepEqual(sanitize(wrapped), sanitize(original));
  }
});

test("single-screen FPR with a generation waits for a claim and contains an uncertain start", () => {
  const load = (kind: string) => fs.readFileSync(`scripts/nodered_tournament_broadcast_nodes/fn_tournament_broadcast_${kind}.js`, "utf8");
  const guardedRoute = new Function("msg", "env", guardFprBroadcast(buildFprNodeFunction(legacyRouteSource, "broadcast_route"), "route"));
  const dispatch = new Function("msg", guardFprBroadcast(load("dispatch"), "dispatch"));
  const aggregate = new Function("msg", guardFprBroadcast(load("aggregate"), "aggregate"));
  const persist = new Function("msg", guardFprBroadcast(load("persist"), "persist"));
  const generation = "test-generation";
  const singleStation = "single-station";
  const id = "tournament:" + tournamentId;
  const createInput = (action: string, broadcast?: object) => ({
    payload: [{ _id: id, tournamentId, tournamentType: "fpr_6x25", organizer: { id: "organizer" },
      ratingCommunityId: "test-community", publishedCommunities: [{ communityId: "test-community", role: "RATING_PRIMARY" }],
      params: { stationId: singleStation, fprProtocolGeneration: generation, broadcast } }],
    _tournamentBroadcast: { action, tournamentId, profileId: "organizer", hasHostingAccess: true,
      requestedStationId: singleStation, requestedTarget: null },
  });
  const env = { get: (name: string) => name === "CUP_STATION_SETTINGS_JSON"
    ? JSON.stringify({ [singleStation]: { tournamentBroadcastBoxId: "test-box" } }) : deviceEnvironment.get(name) };
  const routed = guardedRoute(createInput("start"), env)[0];
  assert.equal(routed.url, undefined);
  assert.equal(routed._tournamentBroadcast.selectionRequired, false);
  const [claim, premature] = dispatch(routed);
  assert.equal(premature, null);
  assert.equal(claim.payload[0]._id, id);
  assert.equal(claim.payload[0]["params.fprProtocolGeneration"], generation);
  assert.deepEqual(claim.payload[2].writeConcern, { w: "majority" });
  const starting = claim.payload[1].$set["params.broadcast"];
  assert.equal(guardedRoute(createInput("stop", starting), env)[2].statusCode, 409);
  const inactiveStop = guardedRoute(createInput("stop"), env);
  assert.equal(inactiveStop[0], null);
  assert.equal(inactiveStop[2].statusCode, 200);
  assert.equal(inactiveStop[2].payload.active, false);
  const failedClaim = dispatch({ ...claim, payload: { acknowledged: true, matchedCount: 0, modifiedCount: 0 } });
  assert.equal(failedClaim[1], null);
  assert.equal(failedClaim[2].statusCode, 409);
  const [, [device]] = dispatch({ ...claim, payload: { acknowledged: true, matchedCount: 1, modifiedCount: 1 } });
  assert.match(device.url, /test-box\/tournament\/start$/);
  assert.deepEqual(device.payload, { tournament_id: tournamentId, community_id: "test-community",
    rating_community_id: "test-community", published_communities: [{ community_id: "test-community", role: "RATING_PRIMARY" }] });

  const [success] = aggregate({ ...device, payload: [{ target: "default", ok: true }] });
  const [saved] = persist(success);
  assert.equal(saved.payload[0]["params.broadcast.operationId"], starting.operationId);
  assert.equal(saved.payload[0]["params.fprProtocolGeneration"], generation);
  assert.deepEqual(saved.payload[1].$set["params.broadcast"].activeTargets, []);

  const [, [stop]] = aggregate({ ...device, payload: [{ target: "default", ok: false }] });
  assert.match(stop.url, /test-box\/tournament\/stop$/);
  const [compensated] = aggregate({ ...stop, payload: [{ target: "default", ok: true }] });
  assert.equal(compensated._tournamentBroadcast.nextState.active, false);
  assert.equal(compensated._tournamentBroadcast.finalResponse.statusCode, 502);
  const [uncertain] = aggregate({ ...stop, payload: [{ target: "default", ok: false }] });
  assert.equal(uncertain._tournamentBroadcast.nextState.active, true);

  const active = saved.payload[1].$set["params.broadcast"];
  const activeStop = guardedRoute(createInput("stop", active), env)[0];
  assert.equal(activeStop.url, undefined);
  const [stopClaim, prematureStop] = dispatch(activeStop);
  assert.equal(prematureStop, null);
  assert.equal(stopClaim.payload[0]["params.broadcast.updatedAt"], active.updatedAt);
  assert.equal(stopClaim.payload[0]["params.fprProtocolGeneration"], generation);
  assert.equal(stopClaim.payload[1].$set["params.broadcast"].status, "stopping");
  assert.equal(dispatch({ ...stopClaim, payload: { acknowledged: true, matchedCount: 0, modifiedCount: 0 } })[1], null);
  const [, [claimedStop]] = dispatch({ ...stopClaim, payload: { acknowledged: true, matchedCount: 1, modifiedCount: 1 } });
  assert.match(claimedStop.url, /test-box\/tournament\/stop$/);
  const [stopped] = aggregate({ ...claimedStop, payload: [{ target: "default", ok: true }] });
  const [persistStop] = persist(stopped);
  assert.equal(persistStop.payload[0]["params.broadcast.status"], "stopping");
  assert.equal(persistStop.payload[0]["params.broadcast.operationId"], stopClaim._tournamentBroadcast.operationId);
  assert.equal(persistStop.payload[1].$set["params.broadcast"].active, false);
  const [unknownStop] = aggregate({ ...claimedStop, payload: [{ target: "default", ok: false }] });
  assert.equal(unknownStop._tournamentBroadcast.nextState.active, true);
});

const currentGeneration = "2026-12-02T18:00:00.000Z:0000000000000002";
const previousGeneration = "2026-12-02T17:00:00.000Z:0000000000000001";
const boundStation = "11111111-2222-4333-8444-555555555555";
const actor = { id: "fixture-host", customFields: [
  { id: "e17a32f3-65f7-47c5-bda1-33d79932c884", value: ["проводит турниры"] },
] };
const boundEnv = { get: (name: string) => name === "CUP_STATION_SETTINGS_JSON"
  ? JSON.stringify({ [boundStation]: { tournamentBroadcastBoxId: "fixture-box" } }) : deviceEnvironment.get(name) };
const fprBinding = (generation = currentGeneration) => ({ kind: "fpr_6x25" as const, generation });
const fprRow = (generation: string | undefined = currentGeneration, broadcast?: object) => ({
  _id: "tournament:" + tournamentId, tournamentId, tournamentType: "fpr_6x25", organizer: { id: actor.id },
  params: { stationId: boundStation, fprProtocolGeneration: generation, ...(broadcast ? { broadcast } : {}) },
});
const loadBroadcast = (step: string) => fs.readFileSync("scripts/nodered_tournament_broadcast_nodes/fn_tournament_broadcast_" + step + ".js", "utf8");
const boundSteps = ["prepare", "route", "dispatch", "aggregate", "persist"] as const;
function boundNodes() {
  const localGraph = process.env.FPR_BOUND_GRAPH_FIXTURE;
  const graph = localGraph ? JSON.parse(patchFprBoundBroadcast(fs.readFileSync(localGraph)).output.toString()) : null;
  const suffixes = ["20260719", "20260719", "20260804", "20260804", "20260719"];
  return Object.fromEntries(boundSteps.map((step, index) => {
    let source = loadBroadcast(step);
    if (step === "route") source = buildFprNodeFunction(source, "broadcast_route");
    if (step !== "prepare") source = guardFprBroadcast(source, step);
    const func = graph
      ? graph.find(node => node.id === "lk_tournament_broadcast_" + step + "_" + suffixes[index]).func
      : bindFprBroadcast(source, step);
    return [step, new Function("msg", "env", func)];
  })) as Record<typeof boundSteps[number], (msg: any, env?: object) => any[]>;
}
const authBroadcast = new Function("msg", loadBroadcast("authorize"));
function runIngress(nodes: ReturnType<typeof boundNodes>, action: string, rows: object[], body?: object, query = {}, profile = actor) {
  const [prepared, denied] = nodes.prepare({
    req: { params: { action }, query, headers: { authorization: "Bearer fixture" } },
    payload: body,
  });
  if (denied) return [null, null, denied];
  const [allowed, authDenied] = authBroadcast({ ...prepared, payload: profile, statusCode: 200 });
  return authDenied ? [null, null, authDenied] : nodes.route({ ...allowed, payload: rows }, boundEnv);
}

function bindActualApi(request: (url: string, options: { method: string; auth: boolean; retries: number; body?: string }) => Promise<unknown>) {
  const source = fs.readFileSync("src/utils/apiClient.ts", "utf8");
  const file = ts.createSourceFile("apiClient.ts", source, ts.ScriptTarget.Latest, true);
  const names = ["apiFetchTournamentBroadcastState", "apiSetTournamentBroadcastState"];
  const functions = file.statements.filter(node => ts.isFunctionDeclaration(node) && names.includes(node.name?.text ?? ""));
  assert.equal(functions.length, names.length);
  const compiled = ts.transpileModule(functions.map(node => node.getText(file).replace(/^export /, "")).join("\n"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return new Function("request", "getServ2Origin", compiled + "\nreturn { read: " + names[0] + ", write: " + names[1] + " };")(
    request, () => "http://127.0.0.1:9",
  ) as Pick<Options, "read" | "write">;
}

test("bound FPR controller serializes one original generation for status, start, stop and uncertain ACK recovery", async () => {
  const nodes = boundNodes();
  const wire: Array<{ action: string; raw: object }> = [];
  const deviceOutputs: string[] = [];
  let row = fprRow();
  let nextWrite = "success";
  const api = bindActualApi(async (target, options) => {
    const url = new URL(target);
    const action = url.pathname.split("/").at(-1)!;
    const body = options.body ? JSON.parse(options.body) : undefined;
    const query = Object.fromEntries(url.searchParams);
    wire.push({ action, raw: body ?? query });
    assert.equal(options.auth, true);
    assert.equal(options.retries, action === "status" ? 1 : 0);
    const [routed, , refusal] = runIngress(nodes, action, [row], body, query);
    if (refusal) {
      return refusal.statusCode === 200 ? { data: refusal.payload }
        : { error: { status: refusal.statusCode, message: refusal.payload.message } };
    }
    const [claim, premature] = nodes.dispatch(routed);
    assert.equal(premature, null);
    assert.equal(claim.payload[0]["params.fprProtocolGeneration"], currentGeneration);
    assert.deepEqual(claim.payload[2], { upsert: false, maxTimeMS: 5000, writeConcern: { w: "majority" } });
    const [, devices] = nodes.dispatch({ ...claim, payload: { acknowledged: true, matchedCount: 1, modifiedCount: 1 } });
    assert.equal(devices.length, 1);
    assert.equal(devices[0].method, "POST");
    deviceOutputs.push(action); // Sink only. No request is forwarded.
    if (nextWrite === "lost") {
      const transition = claim.payload[1].$set["params.broadcast"];
      const [persist, compensating, error] = nodes.aggregate({ ...devices[0], payload: [{ target: "default", ok: false }] });
      assert.equal(persist, null); assert.equal(compensating, null); assert.equal(error.statusCode, 502);
      row = fprRow(currentGeneration, { ...transition, operationLeaseUntil: "2000-01-01T00:00:00.000Z" });
      return { error: { status: null, message: "ACK lost" } };
    }
    const [complete] = nodes.aggregate({ ...devices[0], payload: [{ target: "default", ok: true }] });
    const [persist] = nodes.persist(complete);
    assert.equal(persist.payload[0]["params.fprProtocolGeneration"], currentGeneration);
    assert.equal(persist.payload[0]["params.broadcast.operationId"], claim._tournamentBroadcast.operationId);
    row = fprRow(currentGeneration, persist.payload[1].$set["params.broadcast"]);
    return { data: inactive({ ...row.params.broadcast, stationId: boundStation }) };
  });
  const control = createTournamentBroadcastController({ ...api, tournamentId, stationId: boundStation, fprGeneration: currentGeneration });
  await control.refresh();
  assert.equal(await control.start(), true);
  assert.equal(await control.stop(), true);
  nextWrite = "lost";
  assert.equal(await control.start(), false);
  assert.equal(control.getSnapshot().recoveryRequired, true);
  assert.equal(control.getSnapshot().needsStop, true);
  nextWrite = "success";
  assert.equal(await control.stop(), true);
  for (const { action, raw } of wire) {
    if (action === "status") assert.deepEqual(raw, {
      tournamentId, stationId: boundStation, protocolKind: "fpr_6x25", protocolGeneration: currentGeneration,
    });
    else assert.deepEqual(raw, { tournamentId, stationId: boundStation, protocol: fprBinding() });
  }
  assert.deepEqual(deviceOutputs, ["start", "stop", "start", "stop"]);
  assert.deepEqual(wire.map(row => row.action), ["status", "start", "stop", "start", "status", "stop"]);
});

test("bound FPR ingress refuses stale, missing, malformed, unverified and mismatched formats before device output", () => {
  const nodes = boundNodes();
  for (const action of ["start", "stop", "status"]) {
    const tryBinding = (protocol: object | undefined, row = fprRow()) => {
      const ids = { tournamentId, stationId: boundStation };
      const data = protocol as { kind?: string; generation?: string } | undefined;
      const body = action === "status" ? undefined : { ...ids, ...(data ? { protocol } : {}) };
      const query = action !== "status" ? {} : { ...ids, ...(data ? { protocolKind: data.kind, protocolGeneration: data.generation } : {}) };
      const [output, unused, response] = runIngress(nodes, action, [row], body, query);
      assert.equal(output, null);
      assert.equal(unused, null);
      return response.payload.code;
    };
    assert.equal(tryBinding(fprBinding(previousGeneration)), "FPR_BROADCAST_PROTOCOL_CHANGED");
    assert.equal(tryBinding(undefined), "FPR_BROADCAST_PROTOCOL_REQUIRED");
    assert.equal(tryBinding({ kind: "ordinary", generation: currentGeneration }), "FPR_BROADCAST_PROTOCOL_INVALID");
    assert.equal(tryBinding({ kind: "fpr_6x25", generation: { $ne: null } }), "FPR_BROADCAST_PROTOCOL_INVALID");
    const noGeneration = fprRow();
    delete noGeneration.params.fprProtocolGeneration;
    assert.equal(tryBinding(fprBinding(), noGeneration), "FPR_BROADCAST_PROTOCOL_CHANGED");
    assert.equal(tryBinding(fprBinding(), { ...fprRow(), tournamentType: "paired_americano" }), "FPR_BROADCAST_PROTOCOL_CHANGED");
  }
  const [ , , denied ] = runIngress(nodes, "stop", [fprRow()], { tournamentId, protocol: fprBinding() }, {}, { ...actor, customFields: [] });
  assert.equal(denied.statusCode, 403);
});

test("bound FPR controller gates cached receivers and keeps the ordinary HTTP request shape", async () => {
  const requests: Array<{ method: string; data: object }> = [];
  let definiteRefusal = false;
  const api = bindActualApi(async (target, options) => {
    const url = new URL(target);
    const data = options.body ? JSON.parse(options.body) : Object.fromEntries(url.searchParams);
    requests.push({ method: options.method, data });
    if (definiteRefusal && options.method === "POST") return { error: { status: 409, message: "Протокол ФПР изменился" } };
    return { data: inactive({ active: options.method === "GET", status: options.method === "GET" ? "active" : "inactive" }) };
  });
  const cached = createTournamentBroadcastController({ ...api, tournamentId, stationId, fprGeneration: currentGeneration });
  await cached.refresh();
  assert.equal(await cached.stop(), false);
  assert.equal(requests.length, 1);
  const missing = createTournamentBroadcastController({ ...api, tournamentId, stationId, fprGeneration: null });
  await missing.refresh();
  assert.equal(await missing.stop(), false);
  assert.equal(requests.length, 1);
  const ordinary = createTournamentBroadcastController({ ...api, tournamentId, stationId });
  await ordinary.refresh();
  assert.equal(await ordinary.stop(), true);
  assert.deepEqual(requests.slice(1), [
    { method: "GET", data: { tournamentId, stationId } },
    { method: "POST", data: { tournamentId, stationId } },
  ]);
  const bound = createTournamentBroadcastController({ ...api, tournamentId, stationId, fprGeneration: currentGeneration,
    read: async () => ({ data: inactive({ protocol: fprBinding() }) }) });
  await bound.refresh();
  definiteRefusal = true;
  assert.equal(await bound.start("both"), false);
  assert.equal(bound.getSnapshot().protocolReady, false);
  assert.equal(bound.getSnapshot().recoveryRequired, false);
});

test("bound FPR dispatch requires an exact live ACK and leaves ordinary device behavior unchanged", () => {
  const nodes = boundNodes();
  const [routed] = runIngress(nodes, "start", [fprRow()], { tournamentId, protocol: fprBinding() });
  const [claim] = nodes.dispatch(routed);
  assert.deepEqual(claim.payload[0]["params.broadcast"], { $exists: false });
  assert.equal(claim.payload[0]["params.stationId"], boundStation);
  assert.equal(claim.payload[0].tournamentType, "fpr_6x25");
  for (const payload of [
    { acknowledged: true, matchedCount: 0, modifiedCount: 0 },
    { acknowledged: true, matchedCount: 1, modifiedCount: 1, writeConcernError: { code: 64 } },
    [{ acknowledged: true }, { matchedCount: 1, modifiedCount: 1 }],
  ]) assert.equal(nodes.dispatch({ ...claim, payload })[1], null);
  const expiredContext = { ...claim._tournamentBroadcast, operationLeaseUntil: "2000-01-01T00:00:00.000Z" };
  assert.equal(nodes.dispatch({ ...claim, _tournamentBroadcast: expiredContext, payload: { acknowledged: true, matchedCount: 1, modifiedCount: 1 } })[1], null);

  for (const action of ["start", "stop", "status"]) {
    const ordinary = { ...fprRow(), tournamentType: "paired_americano" };
    const [result] = runIngress(nodes, action, [ordinary], { tournamentId }, { tournamentId });
    const messages = Array.isArray(result) ? result : [result];
    for (const message of messages) {
      const output = nodes.dispatch(message)[1];
      assert.equal(output.method, action === "status" ? "GET" : "POST");
      assert.equal(output._tournamentBroadcast.protocol, undefined);
    }
  }
});

test("bound FPR Mongo CAS fences replacement and same-generation state races", {
  skip: !process.env.COMMUNITY_MONTHLY_TEST_MONGO_URI,
}, async t => {
  const { MongoClient } = await import("mongodb");
  const uri = process.env.COMMUNITY_MONTHLY_TEST_MONGO_URI!;
  assert.match(uri, /^mongodb:\/\/(?:127\.0\.0\.1|localhost):\d+\/?$/);
  const client = await MongoClient.connect(uri);
  const db = client.db("bound_fpr_" + crypto.randomUUID().replaceAll("-", ""));
  t.after(async () => { await db.dropDatabase(); await client.close(); });
  const col = db.collection<any>("tournaments");
  const nodes = boundNodes();
  const broadcast = { active: true, status: "active", stationId: boundStation, updatedAt: "2026-12-02T18:14:00.000Z" };
  const id = "tournament:" + tournamentId;
  const old = fprRow(previousGeneration, broadcast);
  await col.insertOne(old);

  async function prepare(action: string, generation: string) {
    const row = await col.findOne({ _id: id });
    assert.ok(row);
    const [routed, , refusal] = runIngress(nodes, action, [row], { tournamentId, protocol: fprBinding(generation) });
    assert.equal(refusal, null);
    const [claim, premature] = nodes.dispatch(routed);
    assert.equal(premature, null);
    return claim;
  }
  async function attempt(claim: any, expectedMatches: number) {
    const [filter, change, options] = claim.payload;
    const receipt = await col.updateOne(filter, change, options);
    assert.equal(receipt.matchedCount, expectedMatches);
    const output = nodes.dispatch({ ...claim, payload: receipt });
    assert.equal(Boolean(output[1]), expectedMatches === 1);
    return output[1];
  }

  const staleStop = await prepare("stop", previousGeneration);
  assert.equal(staleStop.payload[0]["params.broadcast.stationId"], boundStation);
  assert.deepEqual(staleStop.payload[0]["params.broadcast"].$eq, broadcast);
  await col.replaceOne({ _id: id }, fprRow(currentGeneration, broadcast));
  await attempt(staleStop, 0);

  const racedStop = await prepare("stop", currentGeneration);
  await col.updateOne({ _id: id }, { $set: { "params.broadcast.updatedAt": "2026-12-02T18:15:00.000Z" } });
  await attempt(racedStop, 0);

  const admitted = await prepare("stop", currentGeneration);
  const [device] = await attempt(admitted, 1);
  assert.equal(device.method, "POST");
  const [completed] = nodes.aggregate({ ...device, payload: [{ target: "default", ok: true }] });
  const [persist] = nodes.persist(completed);
  const [persistFilter, persisted, persistOptions] = persist.payload;
  await col.replaceOne({ _id: id }, fprRow(previousGeneration));
  assert.equal((await col.updateOne(persistFilter, persisted, persistOptions)).matchedCount, 0);
});
