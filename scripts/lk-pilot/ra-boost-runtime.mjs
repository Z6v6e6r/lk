import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { MongoClient } from "mongodb";
import { composePilotRaBoostPreviewArtifacts } from "../patch_nodered_subscription_price_preview.mjs";

const prefix = "lk_subscription_price_preview_20260908_";
const tabId = "lk_test_ra_boost_readonly";
const route = "/lk/subscriptions/game-price-preview";
const viva = "https://api.vivacrm.ru";
const cupContext = "http://127.0.0.1:18930/api/internal/subscriptions/residency-booking-context";
const isCupReadToken = value => typeof value === "string" && /^lk-test-residency-read-v1\.[a-f0-9]{64}$/.test(value);
const boostProductId = "aa5f492e-17d1-4f02-be28-16dad1660f84";
const credentialMarker = "lk-test-isolated-transport";
const digest = value => createHash("sha256").update(value).digest("hex");
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const isUuid = value => typeof value === "string" && uuid.test(value);
const token = value => typeof value === "string" && /^[!-~]{24,16384}$/.test(value);
const nodeId = name => prefix + name;

const shape = {
  post: ["http in", [["entry"]]],
  entry: ["function", [["router"]]],
  router: ["function", [["http"], ["metadata"], ["operations"], ["evaluate"], ["final"], ["games"]]],
  evaluate: ["function", [["router"], ["router"]]],
  final: ["function", [["response"]]],
  http: ["http request", [["router"]]],
  metadata: ["mongodb4", [["router"]]],
  operations: ["mongodb4", [["router"]]],
  games: ["mongodb4", [["router"]]],
  catch: ["catch", [["error"]]],
  error: ["function", [["final"]]],
  response: ["http response", []],
};
const collections = { metadata: "lk_subscription_product_identity", operations: "lk_subscription_daily_booking_ops", games: "lk_games" };
const catchScope = ["entry", "router", "evaluate", "http", "metadata", "operations", "games"].map(nodeId);
const allowedLibs = {
  router: [{ var: "preview350Crypto", module: "crypto" }, { var: "preview350Performance", module: "perf_hooks" }],
  final: [{ var: "preview389Crypto", module: "crypto" }, { var: "preview389Performance", module: "perf_hooks" }],
};

function readOnlyResidencyConfiguration(source) {
  const start = "function residencyTransportConfig(read, mode='booking') {";
  const next = "\n// Durable operation identity";
  const from = source.indexOf(start);
  const end = source.indexOf(next, from);
  if (from < 0 || end < 0 || source.indexOf(start, from + 1) >= 0
    || !source.slice(from, end).includes("/residency-booking-refresh")) throw new Error("Unexpected Residency preview source");
  return source.slice(0, from) + `function residencyTransportConfig(_read, mode = 'booking') {
  return mode === 'preview' && global.get('lkTestResidencyContextAvailable')
    ? {url:${JSON.stringify(cupContext)},token:'isolated-read-only-context'} : null;
}
` + source.slice(end);
}

export function buildIsolatedRaBoostFlow(sourceBytes) {
  const { candidate } = composePilotRaBoostPreviewArtifacts(sourceBytes, "lk-test-ra-boost-isolation");
  const byId = new Map(candidate.map(node => [node.id, node]));
  const nodes = [{ id: tabId, type: "tab", label: "LK test RA Boost read-only", disabled: false }];
  for (const [name, [type, edges]] of Object.entries(shape)) {
    const id = nodeId(name);
    const source = byId.get(id);
    const wires = edges.map(edge => edge.map(nodeId));
    if (source?.type !== type || source.d || JSON.stringify(source.wires) !== JSON.stringify(wires)) {
      throw new Error("Unexpected quote graph at " + name);
    }
    if (name === "post" && (source.url !== route || source.method !== "post")) throw new Error("Unexpected quote HTTP contract");
    if (name === "catch" && JSON.stringify(source.scope) !== JSON.stringify(catchScope)) throw new Error("Unexpected catch scope");
    if (type === "mongodb4" && (source.operation !== "find" || source.collection !== collections[name])) {
      throw new Error("Unexpected quote database operation");
    }
    if (type === "function" && JSON.stringify(source.libs ?? []) !== JSON.stringify(allowedLibs[name] ?? [])) {
      throw new Error("Unexpected quote function libraries");
    }
    const node = { id, type, name: source.name, z: tabId, wires };
    if (type === "http in") Object.assign(node, { url: route, method: "post", upload: false });
    if (type === "catch") node.scope = catchScope;
    if (type === "http request" || type === "mongodb4") {
      node.type = "function";
      Object.assign(node, { func: name === "http" ? "return await global.get('lkTestQuoteIo').http(msg);"
        : `return await global.get('lkTestQuoteIo').find(${JSON.stringify(name)}, msg);`, outputs: 1, libs: [] });
    } else if (type === "function") {
      Object.assign(node, { func: name === "router" || name === "evaluate" ? readOnlyResidencyConfiguration(source.func) : source.func,
        outputs: source.outputs, libs: source.libs ?? [] });
      // The production initializer attaches global diagnostics and timers. The
      // isolated graph uses its own failure handling and has no startup hooks.
    }
    nodes.push(node);
  }
  return nodes;
}

function hasOnlyQuery(url, names) {
  return [...url.searchParams.keys()].every(key => names.includes(key) && url.searchParams.getAll(key).length === 1);
}

function vivaRequest(url, ctx) {
  const v1 = "/end-user/api/v1/iSkq6G";
  const v2 = "/end-user/api/v2/iSkq6G";
  const service = `${v1}/products/master-services/${ctx.target?.masterServiceId}`;
  const step = ctx.step;
  const path = url.pathname;
  if (step === "profile") return path === v1 + "/profile" && !url.search;
  if (step === "pilotTransaction") return isUuid(ctx.pilotOrderId) && path === "/api/v1/transactions/" + ctx.pilotOrderId && !url.search;
  if (step === "pilotInstances") return path === `/api/v1/clients/${ctx.actorClientId}/subscriptions`
    && url.search === `?includeFinished=true&size=200&page=${ctx.pilotInstancePages?.page}`;
  if (step === "subscriptions") return path === v1 + "/subscriptions" && url.search === "?includeFinished=true&size=1000";
  if (step === "activeBookings" || step === "historyBookings") {
    const history = step === "historyBookings";
    return path === v2 + "/bookings" + (history ? "/history" : "")
      && hasOnlyQuery(url, history ? ["includeCanceled", "size", "page"] : ["size", "page"])
      && url.searchParams.get("size") === "1000" && (!history || url.searchParams.get("includeCanceled") === "true")
      && (!url.searchParams.has("page") || /^\d{1,2}$/.test(url.searchParams.get("page")));
  }
  if (step === "room") return path === `/api/v1/studios/${ctx.target?.stationId}/rooms/${ctx.target?.roomId}` && !url.search;
  if (step === "studios") return path === service + "/studios" && !url.search;
  if (step === "subservices") return path === service + "/subServices"
    && hasOnlyQuery(url, ["studioId", "showAll"]) && url.searchParams.get("studioId") === ctx.target?.stationId
    && url.searchParams.get("showAll") === "true";
  if (step === "price") return path === service + "/price"
    && hasOnlyQuery(url, ["studioId", "roomId", "subServiceIds", "fromTime", "toTime", "fromDate"])
    && url.searchParams.get("studioId") === ctx.target?.stationId && url.searchParams.get("roomId") === ctx.target?.roomId;
  if (step === "pilotRaBoostProduct") return path === v1 + "/products/subscriptions/" + ctx.pilotRaBoostPolicy?.productId && !url.search;
  if (step === "exercise" || step === "groupExercise") return path.startsWith(v1 + "/exercises/")
    && isUuid(path.slice((v1 + "/exercises/").length)) && !url.search;
  if (step === "groupTariff") return path === v2 + "/products/one-times" && url.search === "?exerciseId=" + ctx.exerciseId;
  // The installed court-window helper builds this URL from its verified target.
  return step === "courtWindow" && url.href === ctx.courtWindowUrl
    && /^\/end-user\/api\/v1\/iSkq6G\/products\/master-services\/[a-f0-9-]{36}\/price$/i.test(path)
    && hasOnlyQuery(url, ["studioId", "roomId", "subServiceIds", "fromTime", "toTime", "fromDate"]);
}

function expectedQuery(name, msg, ctx) {
  const query = msg.payload;
  if (name === "metadata" && ctx.step === "metadata") return {
    _id: { $in: ctx.requestedIds.map(id => JSON.stringify(["instance", "iSkq6G", ctx.actorClientId, id])) },
  };
  if (name === "metadata" && ctx.step === "catalog") return {
    _id: { $in: [...new Set(Object.values(ctx.metadata).map(row => JSON.stringify(["product", "iSkq6G", row.productId])))] },
  };
  if (name === "operations" && ctx.step === "operations") return {
    tenantKey: "iSkq6G", actorClientId: ctx.actorClientId, "lk1.rule.productId": { $in: ctx.ruleProductIds },
  };
  if (name === "games" && ctx.step === "game" && ctx.existingGame && query?.id === ctx.target?.gameId) return { id: ctx.target.gameId };
  return null;
}

const rejected = (msg, statusCode = 503) => {
  delete msg.error;
  delete msg.responseUrl;
  delete msg.headers;
  msg.payload = null;
  msg.statusCode = statusCode;
  return msg;
};

export async function verifyRaBoostMongoReadAccess(client, database) {
  const { authInfo } = await client.db("admin").command({ connectionStatus: 1, showPrivileges: true });
  const privileges = authInfo?.authenticatedUserPrivileges;
  const expected = new Set(Object.values(collections));
  if (authInfo?.authenticatedUsers?.length !== 1 || !Array.isArray(privileges)
    || privileges.length !== expected.size || !privileges.every(({ resource, actions }) =>
      resource?.db === database && resource.cluster !== true && resource.anyResource !== true
      && Array.isArray(actions) && actions.length === 1 && actions[0] === "find"
      && expected.delete(resource.collection))) {
    throw new Error("Mongo principal must have only find on the three pilot collections");
  }
}

export function createRaBoostReadIo({ actors, vivaAdmin, cupToken, readCollection, forward = fetch }) {
  const admitted = new Set(actors);
  if (!admitted.size || [...admitted].some(id => !isUuid(id))) throw new Error("Explicit Viva client IDs required");
  const authorized = ctx => ctx?.pilotRaBoost === true && ctx.tenantKey === "iSkq6G" && admitted.has(ctx.actorClientId);
  return {
    async http(msg) {
      const ctx = msg._subscriptionPricePreview;
      if (ctx?.pilotRaBoost !== true || ctx.tenantKey !== "iSkq6G") return rejected(msg, 403);
      try {
        const url = new URL(msg.url);
        if (url.username || url.password || url.hash || (url.port && url.href !== cupContext) || msg.url !== url.href) return rejected(msg);
        const profile = ctx.step === "profile";
        if (!profile && !authorized(ctx)) return rejected(msg, 403);
        let init;
        if (msg.method === "GET" && url.origin === viva && vivaRequest(url, ctx)) {
          const admin = ["pilotTransaction", "pilotInstances", "room"].includes(ctx.step);
          const authorization = admin ? `Bearer ${vivaAdmin}` : ctx.auth;
          if (admin && !token(vivaAdmin)) return rejected(msg);
          init = { method: "GET", headers: { Authorization: authorization, Accept: "application/json" } };
        } else if (ctx.step === "residency_context" && msg.method === "POST" && url.href === cupContext
          && isCupReadToken(cupToken) && isUuid(ctx.residencyPending?.id) && ctx.residencyPending.id === msg.payload?.clientSubscriptionId) {
          init = { method: "POST", headers: { Authorization: ctx.auth, "X-Subscriptions-Lk-Test-Residency-Read-Token": cupToken,
            "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ clientSubscriptionId: ctx.residencyPending.id }) };
        } else return rejected(msg);
        const response = await forward(url, { ...init, redirect: "error", signal: AbortSignal.timeout(8_000) });
        if (response.url !== url.href) return rejected(msg);
        if (!response.ok) return rejected(msg, response.status);
        const chunks = [];
        let bytes = 0;
        for await (const chunk of response.body ?? []) {
          bytes += chunk.length;
          if (bytes > 5 * 1024 * 1024) throw new Error("Read response exceeds bound");
          chunks.push(chunk);
        }
        const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (profile) {
          const owner = payload?.id || payload?.clientId ? payload : payload?.data ?? payload;
          const identity = owner?.id || owner?.clientId;
          if (!admitted.has(identity) || [owner?.id, owner?.clientId].some(id => id != null && id !== identity)) {
            return rejected(msg, 403);
          }
        }
        delete msg.headers;
        msg.payload = payload;
        msg.statusCode = response.status;
        msg.responseUrl = url.href;
        return msg;
      } catch { return rejected(msg); }
    },
    async find(name, msg) {
      const ctx = msg._subscriptionPricePreview;
      const query = authorized(ctx) && expectedQuery(name, msg, ctx);
      if (!query || JSON.stringify(query) !== JSON.stringify(msg.payload)) return rejected(msg, 403);
      try {
        const data = await readCollection(collections[name], query);
        if (!Array.isArray(data) || data.length > 1000) throw new Error("Read snapshot exceeds bound");
        msg.payload = data;
        return msg;
      } catch { return { ...rejected(msg), error: { message: "LK test read failed" } }; }
    },
  };
}

export async function prepareRaBoostRuntime(sourcePath, directory) {
  const bytes = await readFile(sourcePath);
  const contents = JSON.stringify(buildIsolatedRaBoostFlow(bytes), null, 2) + "\n";
  await mkdir(directory, { mode: 0o700 });
  await writeFile(path.join(directory, "flows.json"), contents, { mode: 0o600 });
  await writeFile(path.join(directory, "runtime-manifest.json"), JSON.stringify({
    sourceSha256: digest(bytes), flowSha256: digest(contents), nodeRedVersion: "4.0.9",
  }) + "\n", { mode: 0o600 });
}

export async function startRaBoostRuntime({ directory, nodeRedPackage, port = 18928, config, readCollection, forward }) {
  const data = await readFile(path.join(directory, "flows.json"));
  const manifest = JSON.parse(await readFile(path.join(directory, "runtime-manifest.json"), "utf8"));
  if (manifest.flowSha256 !== digest(data) || config.flowSha256 !== manifest.flowSha256) {
    throw new Error("Isolated quote graph integrity check failed");
  }
  const terms = config.terms;
  const source = await readFile(new URL("../nodered_subscription_price_preview_nodes/raBoost.js", import.meta.url), "utf8");
  const readTerms = new Function(source + "\nreturn readPilotRaBoostPolicy;")();
  if (!Array.isArray(config.actors) || !readTerms(JSON.stringify(terms), "iSkq6G", Date.now())
    || terms.productId !== boostProductId || terms.productAmountMinor !== 880000 || terms.durationDays !== 7
    || config.approvedPolicyDigest !== terms.publicationDigest) {
    throw new Error("Confirmed RA Boost preview configuration required");
  }
  if (!token(config.vivaAdmin) || !Number.isSafeInteger(config.vivaAdminExpiresAt)
    || config.vivaAdminExpiresAt <= Date.now() + 30_000) throw new Error("Valid read credential required");

  const require = createRequire(import.meta.url);
  if (!path.isAbsolute(nodeRedPackage) || require(path.join(nodeRedPackage, "package.json")).version !== "4.0.9") {
    throw new Error("Node-RED 4.0.9 required");
  }
  const RED = require(nodeRedPackage);
  const quoteIo = createRaBoostReadIo({
    actors: config.actors, vivaAdmin: config.vivaAdmin, cupToken: config.cupToken, readCollection, forward,
  });
  let ready = false;
  const http = createServer((req, res) => {
    if (req.method !== "POST" || req.url !== route + "?pilotOffer=ra-boost") {
      res.writeHead(404).end();
      return;
    }
    if (!ready) {
      res.writeHead(503).end();
      return;
    }
    RED.httpNode(req, res);
  });
  const listening = once(http, "listening");
  http.listen(port, "127.0.0.1");
  await listening;

  let userDir;
  let initialized = false;
  const stop = async () => {
    ready = false;
    await new Promise(resolve => http.close(resolve));
    try { if (initialized) await RED.stop(); }
    finally { if (userDir) await rm(userDir, { recursive: true, force: true }); }
  };
  try {
    userDir = await mkdtemp(path.join(tmpdir(), "lk-test-nodered-"));
    await writeFile(path.join(userDir, "flows.json"), data, { mode: 0o600, flag: "wx" });
    process.env.LK_TEST_RA_BOOST_PUBLISHED_TERMS = JSON.stringify(terms);
    RED.init(http, {
      userDir, flowFile: "flows.json", httpNodeRoot: "/", httpAdminRoot: false, disableEditor: true,
      functionGlobalContext: {
        lkTestQuoteIo: quoteIo,
        lkTestResidencyContextAvailable: isCupReadToken(config.cupToken),
        vivacrm_access_token: credentialMarker,
        vivacrm_token_expires_at: config.vivaAdminExpiresAt,
      },
    });
    initialized = true;
    const started = once(RED.events, "flows:started", { signal: AbortSignal.timeout(8_000) });
    await Promise.all([RED.start(), started]);
    ready = true;
    return { http, stop };
  } catch (error) {
    await stop();
    throw error;
  }

}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, first, second] = process.argv.slice(2);
  if (command === "prepare" && first && second) {
    await prepareRaBoostRuntime(first, second);
  } else if (command === "start" && first && second) {
    const config = {
      ...JSON.parse(await readFile(second, "utf8")),
      vivaAdmin: process.env.LK_TEST_RA_BOOST_VIVA_READ_TOKEN,
      vivaAdminExpiresAt: Number(process.env.LK_TEST_RA_BOOST_VIVA_READ_TOKEN_EXPIRES_AT),
      cupToken: process.env.LK_TEST_RA_BOOST_CUP_CONTEXT_TOKEN,
    };
    const uri = process.env.LK_TEST_RA_BOOST_MONGO_READ_URI;
    // Keep the dedicated read credentials in the I/O closures, outside the
    // environment inherited by Node-RED Function nodes.
    delete process.env.LK_TEST_RA_BOOST_MONGO_READ_URI;
    delete process.env.LK_TEST_RA_BOOST_VIVA_READ_TOKEN;
    delete process.env.LK_TEST_RA_BOOST_CUP_CONTEXT_TOKEN;
    if (!/^mongodb(?:\+srv)?:\/\//.test(uri ?? "") || !/^[a-zA-Z0-9_-]{1,63}$/.test(config.database ?? "")) {
      throw new Error("Dedicated Mongo read connection required");
    }
    const client = new MongoClient(uri, { maxPoolSize: 3, serverSelectionTimeoutMS: 3_000 });
    const readCollection = (name, filter) => client.db(config.database).collection(name).find(filter, { limit: 1001, maxTimeMS: 4_000 }).toArray();
    let runtime;
    try {
      await verifyRaBoostMongoReadAccess(client, config.database);
      runtime = await startRaBoostRuntime({ directory: first, nodeRedPackage: config.nodeRedPackage, config, readCollection });
    } catch (error) {
      await client.close();
      throw error;
    }
    const stop = async () => { await runtime.stop(); await client.close(); };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  } else throw new Error("Usage: ra-boost-runtime.mjs prepare SOURCE_FLOW NEW_DIR | start RUN_DIR CONFIG_JSON");
}
