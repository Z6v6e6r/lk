import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { residencyPilotQuote } from "./residency-v3-quote.mjs";

const [packet, nodeRedDir, invocation] = process.argv.slice(2);
const rehearsal = invocation === "rehearse";
const require = createRequire(import.meta.url);
const { createVivaAccessVerifier } = require("../../node-red/custom-nodes/residency-lifecycle-api/lib/viva-keycloak-access.cjs");
assert.equal(require(path.join(nodeRedDir, "package.json")).version, "4.0.9");
const RED = require(nodeRedDir);
const origin = "https://padlhub.ru";
const tenant = "iSkq6G";
const profileUrl = "https://api.vivacrm.ru/end-user/api/v1/" + tenant + "/profile";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const read = name => readFile(path.join(packet, name), "utf8").then(JSON.parse);
const config = await read("case.json");
const draftBytes = await readFile(path.join(packet, "draft-v3.json"));
assert.equal(createHash("sha256").update(draftBytes).digest("hex"), config.draftSha256);
const draft = JSON.parse(draftBytes);
assert.match(config.ownerSubject, uuid);
assert.match(config.route, /^\/lk-pilot\/residency-v3-[a-f0-9]{16}\/api$/);
assert.ok(config.expiresAt > Date.now() && config.expiresAt <= Date.now() + 30 * 60_000);
const [fpr, pro] = config.events;
assert.equal(config.events.length, 2);
assert.equal(fpr.category, "TOURNAMENT");
assert.equal(pro.category, "GROUP_TRAINING");
assert.equal(residencyPilotQuote(draft, fpr, { state: "active", activatedAt: Date.now() }, Date.now()).amountMinor, 275_000);
assert.equal(residencyPilotQuote(draft, pro, { state: "active", activatedAt: Date.now() }, Date.now()).reason, "PRO_EXCLUDED");

const verifyAccess = createVivaAccessVerifier(fetch);
let actor;
let verifiedBearer;
let identityUntil = 0;
async function owner(header) {
  if (rehearsal) return header === "Bearer lk-test-owner";
  if (typeof header !== "string" || !header.startsWith("Bearer ") || header.length > 16384) return false;
  const digest = createHash("sha256").update(header).digest("hex");
  if (digest === verifiedBearer && Date.now() < identityUntil) return true;
  if (!await verifyAccess(header.slice(7), { userId: config.ownerSubject, tenantId: tenant, clientId: "widget" })) return false;
  const { exp } = JSON.parse(Buffer.from(header.split(".")[1], "base64url").toString("utf8"));
  const validUntil = Math.min(config.expiresAt, exp * 1000, Date.now() + 20_000);
  if (!Number.isFinite(validUntil) || Date.now() >= validUntil) return false;
  const response = await fetch(profileUrl, { headers: { Authorization: header, Accept: "application/json", "User-Agent": "PadlHub-LK/1.0" },
    redirect: "error", signal: AbortSignal.timeout(6000) });
  if (!response.ok || response.url !== profileUrl || !response.headers.get("content-type")?.includes("application/json")) return false;
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body ?? []) {
    bytes += chunk.byteLength;
    if (bytes > 131_072) return false;
    chunks.push(chunk);
  }
  let row;
  try { row = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return false; }
  const profile = row?.id || row?.clientId ? row : row?.data;
  const id = profile?.id || profile?.clientId;
  if (!uuid.test(id ?? "") || [profile.id, profile.clientId].some(value => value != null && value !== id) || (actor && actor !== id)) return false;
  if (Date.now() >= validUntil) return false;
  actor = id;
  verifiedBearer = digest;
  identityUntil = validUntil;
  return true;
}

const headers = { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const send = (res, code, value) => res.writeHead(code, headers).end(JSON.stringify(value));
const userDir = await mkdtemp(path.join(tmpdir(), "lk-test-residency-v3-"));
let ready = false;
const state = async () => {
  const phase = await read("phase.json");
  if (Date.now() >= config.expiresAt || phase.state === "closed") return null;
  assert.ok(["pending", "paid", "active"].includes(phase.state));
  return phase;
};
const server = createServer(async (req, res) => {
  if (req.url !== config.route || req.headers.origin !== origin) return send(res, 403, { code: "LK_TEST_RESIDENCY_SCOPE" });
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  if (req.method === "OPTIONS" && req.headers["access-control-request-method"] === "GET") {
    return res.writeHead(204, { "Access-Control-Allow-Methods": "GET", "Access-Control-Allow-Headers": "Authorization" }).end();
  }
  if (req.method !== "GET" || req.headers["transfer-encoding"] || Number(req.headers["content-length"] ?? 0) !== 0) {
    return send(res, 405, { code: "LK_TEST_RESIDENCY_METHOD" });
  }
  try {
    if (!ready || !await state()) return send(res, 410, { code: "LK_TEST_RESIDENCY_CLOSED" });
    if (!await owner(req.headers.authorization)) return send(res, 403, { code: "LK_TEST_RESIDENCY_SCOPE" });
    RED.httpNode(req, res);
  } catch { if (!res.headersSent) send(res, 503, { code: "LK_TEST_RESIDENCY_UNAVAILABLE" }); }
});
const close = async () => {
  ready = false;
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  try { await RED.stop(); } finally { await rm(userDir, { recursive: true, force: true }); }
};
try {
  await writeFile(path.join(userDir, "flows.json"), JSON.stringify([
    { id: "rv3-tab", type: "tab", label: "lk-test Residency v3", disabled: false },
    { id: "rv3-in", z: "rv3-tab", type: "http in", url: config.route, method: "get", x: 120, y: 80, wires: [["rv3-quote"]] },
    { id: "rv3-quote", z: "rv3-tab", type: "function", name: "Isolated Residency preview", x: 340, y: 80,
      func: "return await global.get('residencyTestRead')(msg);", outputs: 1, wires: [["rv3-out"]] },
    { id: "rv3-out", z: "rv3-tab", type: "http response", x: 560, y: 80, wires: [] },
  ]), { mode: 0o600 });
  RED.init(server, { userDir, flowFile: "flows.json", httpAdminRoot: false, disableEditor: true, apiMaxLength: "4kb",
    functionGlobalContext: { residencyTestRead: async msg => {
      const done = (statusCode, payload) => Object.assign(msg, { statusCode, headers, payload });
      try {
        const phase = await state();
        if (!phase) return done(410, { code: "LK_TEST_RESIDENCY_CLOSED" });
        const now = Date.now();
        const events = config.events.map(event => ({ ...event, quote: residencyPilotQuote(draft, event, phase, now) }));
        console.info("authorized lk-test Residency read", phase.state, events.map(event => event.quote.amountMinor).join(","));
        return done(200, { version: draft.version, state: phase.state, activatedAt: phase.activatedAt ?? null,
          issuedAt: now, expiresAt: config.expiresAt, events });
      } catch { return done(503, { code: "LK_TEST_RESIDENCY_UNAVAILABLE" }); }
    } },
  });
  const started = once(RED.events, "flows:started", { signal: AbortSignal.timeout(10_000) });
  await Promise.all([RED.start(), started]);
  const listening = once(server, "listening");
  server.listen(rehearsal ? 0 : 18931, "127.0.0.1");
  await listening;
  ready = true;
  console.info("lk-test Residency listener", server.address().port);
  setTimeout(() => void close(), config.expiresAt - Date.now()).unref();
  process.once("SIGINT", close);
  process.once("SIGTERM", close);
} catch (error) { await close(); throw error; }
