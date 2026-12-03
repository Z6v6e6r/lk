"use strict";

// Node-RED transport for the LK1 residency lifecycle.
//
// The node is a thin boundary: it verifies the LK bearer, builds the Viva/CUP/Mongo
// adapters, and delegates every decision to the lifecycle + HTTP contract modules.
// It never logs a token, phone, provider id, order id or raw provider body.

const crypto = require("node:crypto");
const { constants } = require("node:fs");
const fs = require("node:fs/promises");
const { isAbsolute } = require("node:path");
const { createVivaAccessVerifier, resolveVivaActor } = require("./lib/viva-keycloak-access.cjs");
const DEFAULT_VIVA = "https://api.vivacrm.ru";
const DEFAULT_KEYCLOAK = "https://kc.vivacrm.ru/realms/clients/protocol/openid-connect/userinfo";
const DEFAULT_PRODUCT = "4037a3a3-e551-4f9a-a9db-1410e46b8635";
const COLLECTION = "lk_residency_lifecycle_orders";

// A payment attempt must be journaled before the provider POST is attempted. The same
// options object is used by the integration test so the write guarantee is verified, not
// assumed.
const MONGO_CLIENT_OPTIONS = Object.freeze({
  readPreference: "primary", retryReads: true, retryWrites: true, serverSelectionTimeoutMS: 10_000,
  writeConcern: { w: "majority", j: true, wtimeoutMS: 5_000 },
});

function readEnv(env, name, fallback) {
  const value = env && typeof env.get === "function" ? env.get(name) : env ? env[name] : undefined;
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

const RETURN_TARGET_KEY = /^[a-z][a-z0-9_-]{0,31}$/;
const PILOT_USER = /^[A-Za-z0-9._:@-]{1,128}:[A-Za-z0-9._:@-]{1,256}$/;
const CREATE_AUDIENCES = new Set(["pilot", "all"]);
const PILOT_ACCESS_PATH = "/lk/residency/pilot-access";

/**
 * Personal pilot access is an allowlist of verified `tenantId:userId` claims. It is
 * configuration, never a request parameter: the URL/localStorage switch only chooses the
 * UI, the server decides from the Keycloak userinfo identity.
 */
function readPilotUsers(raw, tenantKey) {
  if (typeof raw !== "string" || !raw.trim()) return { users: new Set(), error: null };
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return { users: null, error: "PILOT_USERS" }; }
  if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > 500) return { users: null, error: "PILOT_USERS" };
  const users = new Set();
  for (const entry of parsed) {
    if (typeof entry !== "string" || !PILOT_USER.test(entry) || users.has(entry)) return { users: null, error: "PILOT_USERS" };
    if (!entry.startsWith(tenantKey + ":")) return { users: null, error: "PILOT_USERS" };
    users.add(entry);
  }
  return { users, error: null };
}

function returnUrl(value) {
  if (typeof value !== "string" || !value) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.hash) return null;
    return parsed.toString();
  } catch { return null; }
}

/**
 * Server-side return targets. A caller selects a configured *key*; an arbitrary redirect
 * from a browser is never accepted.
 */
function readReturnTargets(env, successUrl, failUrl) {
  const raw = readEnv(env, "LK_RESIDENCY_LIFECYCLE_RETURN_TARGETS", "");
  if (!raw) return { targets: { widget: { successUrl, failUrl } }, error: null };
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return { targets: null, error: "RETURN_TARGETS" }; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { targets: null, error: "RETURN_TARGETS" };
  const targets = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (!RETURN_TARGET_KEY.test(key) || !value || typeof value !== "object") return { targets: null, error: "RETURN_TARGETS" };
    const resolvedSuccess = returnUrl(value.successUrl);
    const resolvedFail = returnUrl(value.failUrl);
    if (!resolvedSuccess || !resolvedFail) return { targets: null, error: "RETURN_TARGETS" };
    targets[key] = { successUrl: resolvedSuccess, failUrl: resolvedFail };
  }
  if (!Object.keys(targets).length) return { targets: null, error: "RETURN_TARGETS" };
  return { targets, error: null };
}

const GAME_BANK_RETURN = "https://padlhub.ru/lk_new?phResidencyLifecycleReturn=1&phResidencyLifecycleGameReturn=1";
const TRAINING_BANK_RETURN = "https://padlhub.ru/lk_new?phResidencyLifecycleReturn=1&phResidencyLifecycleTrainingReturn=1";

function readConfig(env) {
  const enabled = readEnv(env, "LK_RESIDENCY_LIFECYCLE_ENABLED", "false") === "true";
  const vivaBaseUrl = readEnv(env, "LK_RESIDENCY_LIFECYCLE_VIVA_API_URL", DEFAULT_VIVA);
  const cupBaseUrl = readEnv(env, "LK_RESIDENCY_LIFECYCLE_CUP_API_URL", "");
  const cupIntegrationToken = readEnv(env, "LK_RESIDENCY_LIFECYCLE_CUP_INTEGRATION_TOKEN", "");
  const successUrl = readEnv(env, "LK_RESIDENCY_LIFECYCLE_SUCCESS_URL", "https://lk2.padlhub.su/user/api/v1/subscription-payment-return");
  const failUrl = readEnv(env, "LK_RESIDENCY_LIFECYCLE_FAIL_URL", successUrl);
  const tenantKey = readEnv(env, "LK_RESIDENCY_LIFECYCLE_TENANT_KEY", "iSkq6G");
  const productId = readEnv(env, "LK_RESIDENCY_LIFECYCLE_PRODUCT_ID", DEFAULT_PRODUCT);
  const expectedClientId = readEnv(env, "LK_RESIDENCY_LIFECYCLE_EXPECTED_CLIENT_ID", "widget");
  const keycloakUserinfoUrl = readEnv(env, "LK_RESIDENCY_LIFECYCLE_KEYCLOAK_USERINFO_URL", DEFAULT_KEYCLOAK);
  const allowOrigin = readEnv(env, "LK_RESIDENCY_LIFECYCLE_ALLOW_ORIGIN", "*");
  const rateLimit = Number(readEnv(env, "LK_RESIDENCY_LIFECYCLE_RATE_LIMIT_PER_MINUTE", "20"));
  const returnTargets = readReturnTargets(env, successUrl, failUrl);
  const createAudience = readEnv(env, "LK_RESIDENCY_LIFECYCLE_CREATE_AUDIENCE", "pilot");
  const pilotUsers = readPilotUsers(readEnv(env, "LK_RESIDENCY_LIFECYCLE_PILOT_USERS", ""), tenantKey);
  return {
    pilotControlFile: readEnv(env, "LK_RESIDENCY_LIFECYCLE_PILOT_CONTROL_FILE", ""),
    groupPilotControlFile: readEnv(env, "LK_RESIDENCY_GROUP_PILOT_CONTROL_FILE", ""),
    previewOnly: readEnv(env, "LK_RESIDENCY_LIFECYCLE_PREVIEW_ONLY", "false") === "true",
    createEnabled: readEnv(env, "LK_RESIDENCY_LIFECYCLE_CREATE_ENABLED", "false") === "true",
    createAudience: CREATE_AUDIENCES.has(createAudience) ? createAudience : null,
    pilotUsers: pilotUsers.users,
    pilotUsersError: pilotUsers.error,
    joinOriginalTarget: readEnv(env, "LK_RESIDENCY_LIFECYCLE_SEQUENTIAL_JOIN_ORIGINAL_TARGET", "false") === "true"
      && returnTargets.targets?.lk1game?.successUrl === GAME_BANK_RETURN
      && returnTargets.targets?.lk1game?.failUrl === GAME_BANK_RETURN
      && CREATE_AUDIENCES.has(createAudience),
    createOriginalTarget: readEnv(env, "LK_RESIDENCY_LIFECYCLE_SEQUENTIAL_CREATE_ORIGINAL_TARGET", "false") === "true"
      && returnTargets.targets?.lk1game?.successUrl === GAME_BANK_RETURN
      && returnTargets.targets?.lk1game?.failUrl === GAME_BANK_RETURN
      && CREATE_AUDIENCES.has(createAudience),
    groupOnly: readEnv(env, "LK_RESIDENCY_LIFECYCLE_GROUP_ONLY", "false") === "true",
    groupFirstCup: readEnv(env, "LK_RESIDENCY_GROUP_FIRST_CUP_ENABLED", "false") === "true",
    trainingOriginalTarget: readEnv(env, "LK_RESIDENCY_LIFECYCLE_SEQUENTIAL_TRAINING_ORIGINAL_TARGET", "false") === "true",
    returnTargets: returnTargets.targets,
    returnTargetsError: returnTargets.error,
    defaultReturnTarget: readEnv(env, "LK_RESIDENCY_LIFECYCLE_DEFAULT_RETURN_TARGET", "widget"),
    enabled,
    mongoUri: readEnv(env, "LK_RESIDENCY_LIFECYCLE_MONGO_URI", ""),
    databaseName: readEnv(env, "LK_RESIDENCY_LIFECYCLE_MONGO_DB", ""),
    vivaBaseUrl,
    raBoostContextEnabled: readEnv(env, "LK_RA_BOOST_CONTEXT_ENABLED", "false") === "true",
    cupBaseUrl,
    cupIntegrationToken,
    successUrl,
    failUrl,
    tenantKey,
    productId,
    expectedClientId,
    keycloakUserinfoUrl,
    allowOrigin,
    rateLimit: Number.isFinite(rateLimit) ? Math.max(1, Math.min(120, Math.floor(rateLimit))) : 20,
    ensureIndexes: readEnv(env, "LK_RESIDENCY_LIFECYCLE_ENSURE_INDEXES", "false") === "true",
    // The old published checkout posts directly to Viva; this guard reads the provider's
    // transaction list before a new order and on reconcile. On by default: an incomplete
    // read must not release a second financial command.
    externalGuard: readEnv(env, "LK_RESIDENCY_LIFECYCLE_EXTERNAL_GUARD", "true") === "true",
    externalLookbackMs: Number(readEnv(env, "LK_RESIDENCY_LIFECYCLE_EXTERNAL_LOOKBACK_MS", String(30 * 86400000))),
    // Enrollment only: the operator enables this, the pilot account logs in once and
    // opens the page, and the verified tenant:user is written to the server log. It is
    // off by default and never enabled by a request parameter.
    identityLog: readEnv(env, "LK_RESIDENCY_LIFECYCLE_IDENTITY_LOG", "false") === "true",
    timeoutMs: Number(readEnv(env, "LK_RESIDENCY_LIFECYCLE_TIMEOUT_MS", "8000")),
    paymentTtlMs: Number(readEnv(env, "LK_RESIDENCY_LIFECYCLE_PAYMENT_TTL_MS", "1200000")),
    dispatchLeaseMs: Number(readEnv(env, "LK_RESIDENCY_LIFECYCLE_DISPATCH_LEASE_MS", "120000")),
  };
}

async function readPilotMode(filePath) {
  if (!isAbsolute(filePath)) return "off";
  let file;
  try {
    file = await fs.open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 9) return "off";
    const buffer = Buffer.alloc(10);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    const value = buffer.toString("utf8", 0, bytesRead);
    if (value === "preview\n" || value === "preview") return "preview";
    if (value === "checkout\n" || value === "checkout") return "checkout";
    return "off";
  } catch {
    return "off";
  } finally {
    await file?.close().catch(() => {});
  }
}

function createAdmissionPolicies(config) {
  const pilotIncludes = ({ tenantId, userId }) => config.pilotUsers?.has(tenantId + ":" + userId);
  const policyInvalid = { allowed: false, statusCode: 503, code: "RESIDENCY_CREATE_POLICY_INVALID",
    message: "Residency pilot access is not configured" };
  const notAllowed = { allowed: false, statusCode: 403, code: "RESIDENCY_CREATE_NOT_ALLOWED",
    message: "Residency pilot access is not enabled for this account" };

  return {
    async pilotPolicy(actor, { sequential = false } = {}) {
      if (config.pilotUsersError) return policyInvalid;
      const groupPilot = config.groupOnly && sequential;
      const mode = await readPilotMode(groupPilot ? config.groupPilotControlFile : config.pilotControlFile);
      const publicSequence = sequential && config.createAudience === "all" && actor.tenantId === config.tenantKey
        && !config.previewOnly && config.createEnabled && mode === "checkout";
      if (!pilotIncludes(actor) && !publicSequence) return notAllowed;
      if (mode === "off" || ((config.previewOnly || (config.groupOnly && !groupPilot)) && mode !== "preview")) {
        return { allowed: false, statusCode: 503, code: "RESIDENCY_PILOT_CLOSED", message: "Residency pilot is closed" };
      }
      return { allowed: true, canCreate: mode === "checkout" && config.createEnabled && Boolean(config.createAudience) };
    },
    async createPolicy(actor) {
      const control = config.groupOnly ? config.groupPilotControlFile : config.pilotControlFile;
      if (!config.createEnabled || await readPilotMode(control) !== "checkout") {
        return { allowed: false, statusCode: 503, code: "RESIDENCY_ORDERS_DISABLED",
          message: "New residency orders are disabled" };
      }
      if (!config.createAudience || config.pilotUsersError) return policyInvalid;
      if (config.createAudience === "all" || pilotIncludes(actor)) return { allowed: true };
      return notAllowed;
    },
  };
}

function runtimeConfigError(config) {
  if (!config || !config.mongoUri || !config.databaseName) return "STORAGE";
  if (config.returnTargetsError) return "RETURN_TARGETS";
  if (!config.returnTargets || !config.returnTargets[config.defaultReturnTarget] || ["lk1game", "lk1training"].includes(config.defaultReturnTarget)) return "RETURN_TARGETS";
  if (!/^https:\/\//.test(config.vivaBaseUrl) || !/^https:\/\//.test(config.successUrl) || !/^https:\/\//.test(config.failUrl)) return "VIVA_URL";
  if (!/^https:\/\//.test(config.keycloakUserinfoUrl)) return "KEYCLOAK_URL";
  if (!config.cupBaseUrl || !/^https:\/\//.test(config.cupBaseUrl) || config.cupIntegrationToken.length < 32) return "CUP";
  return null;
}

function bearer(req) {
  const value = req && req.headers && (req.headers.authorization || req.headers.Authorization);
  if (typeof value !== "string" || !/^Bearer [A-Za-z0-9._~+/=-]{16,4096}$/.test(value)) return null;
  return value.slice(7);
}

async function readUserinfo(fetchImpl, url, token, timeoutMs) {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), Math.max(1000, Math.min(5000, timeoutMs))) : null;
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "application/json", Authorization: "Bearer " + token },
      redirect: "error",
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!response || response.status !== 200) return null;
    const raw = await response.text();
    if (typeof raw !== "string" || raw.length === 0 || raw.length > 65536) return null;
    try { return JSON.parse(raw); } catch { return null; }
  } catch { return null; } finally { if (timer) clearTimeout(timer); }
}

function correlationId(req) {
  const raw = String(req?.headers?.["x-correlation-id"] || "").trim();
  return /^[A-Za-z0-9._:-]{8,128}$/.test(raw) ? raw : null;
}

module.exports = function registerResidencyLifecycleApi(RED) {
  function ResidencyLifecycleStoreNode(config) {
    RED.nodes.createNode(this, config);
    const node = this;
    const verifyAccess = createVivaAccessVerifier((...args) => globalThis.fetch(...args));
    const envNames = {
      enabled: String(config.enabledEnv || "LK_RESIDENCY_LIFECYCLE_ENABLED").trim(),
      mongoUri: String(config.mongoUriEnv || "LK_RESIDENCY_LIFECYCLE_MONGO_URI").trim(),
      databaseName: String(config.databaseNameEnv || "LK_RESIDENCY_LIFECYCLE_MONGO_DB").trim(),
    };
    let runtimePromise = null;
    let closing = false;
    const inFlight = new Set();
    const assertOpen = () => {
      if (closing) throw Object.assign(new Error("Residency lifecycle is closing"), { code: "RESIDENCY_LIFECYCLE_CLOSING", statusCode: 503 });
    };

    node.getRuntime = async function getRuntime() {
      assertOpen();
      const env = {
        get: (name) => {
          if (name === "LK_RESIDENCY_LIFECYCLE_ENABLED") return readEnv(process.env, envNames.enabled, "false");
          if (name === "LK_RESIDENCY_LIFECYCLE_MONGO_URI") return readEnv(process.env, envNames.mongoUri, "");
          if (name === "LK_RESIDENCY_LIFECYCLE_MONGO_DB") return readEnv(process.env, envNames.databaseName, "");
          return process.env[name];
        },
      };
      const config = readConfig(env);
      if (!config.enabled) {
        const error = new Error("Residency lifecycle is disabled");
        error.code = "RESIDENCY_LIFECYCLE_DISABLED";
        error.statusCode = 503;
        throw error;
      }
      const configError = runtimeConfigError(config);
      if (configError) {
        const error = new Error("Residency lifecycle is not configured: " + configError);
        error.code = "RESIDENCY_LIFECYCLE_NOT_CONFIGURED";
        error.statusCode = 503;
        throw error;
      }
      if (!runtimePromise) {
        runtimePromise = Promise.all([
          import("mongodb"),
          import("./lib/residency-lifecycle.mjs"),
          import("./lib/residency-lifecycle-http.mjs"),
          import("./lib/residency-lifecycle-provider.mjs"),
          import("./lib/residency-lifecycle-store.mjs"),
          import("./lib/ra-boost-return-context.mjs"),
          import("./lib/residency-group-quote.mjs"),
          import("./lib/residency-group-checkout.mjs"),
        ]).then(async ([{ MongoClient }, core, http, provider, storeModule, raBoost, groupQuote, groupCheckout]) => {
          const client = new MongoClient(config.mongoUri, MONGO_CLIENT_OPTIONS);
          try {
            await client.connect();
            const collection = client.db(config.databaseName).collection(COLLECTION);
            let indexes = [];
            try { indexes = await collection.indexes(); }
            catch (error) {
              if (error?.code !== 26 && error?.codeName !== "NamespaceNotFound") throw error;
            }
            for (const spec of storeModule.RESIDENCY_LIFECYCLE_INDEXES) {
              const installed = indexes.find((index) => index.name === spec.options.name);
              if (installed && storeModule.indexSpecMatches(installed, spec)) continue;
              if (installed && !config.ensureIndexes) {
                // A same-named index with a different key/predicate is not the reviewed guard.
                const error = new Error("Residency lifecycle index does not match the reviewed contract");
                error.code = "RESIDENCY_LIFECYCLE_INDEXES_MISMATCH";
                error.statusCode = 503;
                throw error;
              }
              if (!installed && !config.ensureIndexes) {
                const error = new Error("Residency lifecycle indexes are missing");
                error.code = "RESIDENCY_LIFECYCLE_INDEXES_MISSING";
                error.statusCode = 503;
                throw error;
              }
              if (installed) {
                const error = new Error("Residency lifecycle index does not match the reviewed contract");
                error.code = "RESIDENCY_LIFECYCLE_INDEXES_MISMATCH";
                error.statusCode = 503;
                throw error;
              }
              await collection.createIndex(spec.keys, spec.options);
            }
            const store = storeModule.createMongoResidencyLifecycleStore({ collection });
            const globalContext = () => node.context().global;
            if (config.pilotUsersError || !config.createAudience) {
              node.warn(JSON.stringify({ event: "residency_lifecycle_create_policy_invalid",
                reason: config.pilotUsersError || "AUDIENCE" }));
            }
            const createPorts = (actor) => provider.createVivaCupResidencyPorts({
                fetch: globalThis.fetch,
                config: {
                  vivaBaseUrl: config.vivaBaseUrl,
                  createOriginalTarget: config.createOriginalTarget,
                  groupFirstCup: config.groupOnly && config.groupFirstCup,
                  cupBaseUrl: config.cupBaseUrl,
                  cupIntegrationToken: config.cupIntegrationToken,
                  tenantKey: config.tenantKey,
                  productId: config.productId,
                  successUrl: config.successUrl,
                  failUrl: config.failUrl,
                  timeoutMs: config.timeoutMs,
                  paymentTtlMs: config.paymentTtlMs,
                },
                clock: { now: () => Date.now() },
                actorToken: actor.actorToken,
                readGames: config.joinOriginalTarget ? id => client.db(config.databaseName).collection("lk_games")
                  .find({ id }, { readConcern: { level: "majority" }, limit: 2, maxTimeMS: 2000 }).toArray() : undefined,
                getAdminToken: () => {
                  const context = globalContext();
                  const expiresAt = Number(context.get("vivacrm_token_expires_at") || 0);
                  if (Number.isFinite(expiresAt) && expiresAt > 0 && expiresAt <= Date.now() + 30_000) return "";
                  const value = context.get("vivacrm_access_token");
                  return typeof value === "string" ? value : "";
                },
                now: () => new Date(),
              });
            const checkout = groupCheckout.createResidencyGroupCheckout({ store, orders: collection,
              operations: client.db(config.databaseName).collection(groupCheckout.GROUP_BOOKING_OPERATIONS) });
            const createLifecycle = (actor, checkoutOverrides) => {
                const ports = createPorts(actor);
                return core.createResidencyLifecycle({
                  clock: { now: () => Date.now() },
                  config: {
                    returnTargets: config.returnTargets,
                    defaultReturnTarget: config.defaultReturnTarget,
                    trainingOriginalTarget: config.trainingOriginalTarget,
                    createOriginalTarget: config.createOriginalTarget && config.externalGuard,
                    joinOriginalTarget: config.joinOriginalTarget && config.externalGuard,
                    requireOriginalForSequentialReturn: true,
                    dispatchLeaseMs: config.dispatchLeaseMs,
                    externalGuardRequired: config.externalGuard,
                    groupFirstCup: config.groupOnly && config.groupFirstCup,
                    externalLookbackMs: config.externalLookbackMs,
                  },
                  ids: {
                    orderId: (tenantId, keyHash) => {
                      const hex = crypto.createHash("sha256").update(tenantId + "\0" + keyHash).digest("hex");
                      return hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-4" + hex.slice(13, 16)
                        + "-8" + hex.slice(17, 20) + "-" + hex.slice(20, 32);
                    },
                    eventId: () => crypto.randomUUID(),
                  },
                  sha256: (value) => crypto.createHash("sha256").update(value).digest("hex"),
                  store,
                  catalog: ports.catalog,
                  payments: ports.payments,
                  activation: ports.activation,
                  discounts: ports.discounts,
                  status: ports.status,
                  external: ports.external,
                  targets: ports.targets,
                  readGroupCheckout: (binding, receipt) => node.groupCheckoutEnabled()
                    ? checkout.readPayment(binding, receipt, ports.targets.readGroupCheckoutPayment) : null,
                  ...checkoutOverrides,
                });
            };
            const api = http.createResidencyLifecycleApi({
              allowOrigin: config.allowOrigin,
              previewOnly: config.previewOnly,
              groupOnly: config.groupOnly,
              ...createAdmissionPolicies(config),
              readRaBoostContext: raBoost.createRaBoostReturnContext({ enabled: config.raBoostContextEnabled,
                fetch: globalThis.fetch, cupBaseUrl: config.cupBaseUrl,
                cupIntegrationToken: config.cupIntegrationToken, timeoutMs: config.timeoutMs,
                ownsProviderClient: (actor, id) => createPorts(actor).targets.owns(id) }),
              sequentialTraining: config.trainingOriginalTarget && config.externalGuard
                && (config.createAudience === "pilot" || (config.createAudience === "all" && node.groupCheckoutEnabled()
                  && readEnv(process.env, "LK_RESIDENCY_GROUP_QUOTE_ENABLED", "false") === "true"))
                && config.returnTargets?.lk1training?.successUrl === TRAINING_BANK_RETURN
                && config.returnTargets?.lk1training?.failUrl === TRAINING_BANK_RETURN,
              sequentialGames: (config.joinOriginalTarget || config.createOriginalTarget) && config.externalGuard,
              sequentialJoinOnly: config.joinOriginalTarget && !config.createOriginalTarget,
              sequentialCreateOnly: config.createOriginalTarget && !config.joinOriginalTarget,
              sequentialCreateReturn: config.createOriginalTarget,
              createLifecycle,
            });
            const quoteCollection = client.db(config.databaseName).collection(groupQuote.GROUP_QUOTE_COLLECTION);
            return { client, collection, api, config, store, createLifecycle, createPorts,
              groupCheckout: checkout,
              groupQuoteSelector: groupQuote.groupQuoteSelector, quoteCollection, quoteIndex: groupQuote.GROUP_QUOTE_TTL_INDEX,
              groupQuotes: groupQuote.createResidencyGroupQuoteStore({ collection: quoteCollection }) };
          } catch (error) {
            await client.close().catch(() => {});
            throw error;
          }
        }).catch((error) => { runtimePromise = null; throw error; });
      }
      return runtimePromise;
    };

    async function authenticate(req, config) {
      const token = bearer(req);
      if (!token) return null;
      const claims = await readUserinfo(globalThis.fetch, config.keycloakUserinfoUrl, token, config.timeoutMs);
      const actor = await resolveVivaActor(claims, token, config.expectedClientId, config.tenantKey, verifyAccess);
      return actor ? { ...actor, actorToken: token } : null;
    }

    function allowRequest(context, actor, bucket, limit) {
      const minute = Math.floor(Date.now() / 60000);
      const key = bucket + crypto.createHash("sha256").update(actor.userId).digest("hex").slice(0, 16);
      const stored = context.get(key);
      const attempts = stored?.minute === minute ? stored.attempts : 0;
      if (attempts >= limit) return false;
      context.set(key, { minute, attempts: attempts + 1 });
      return true;
    }

    function groupQuoteError(statusCode, code) {
      return Object.assign(new Error(code), { statusCode, code });
    }

    node.beginGroupQuote = async function beginGroupQuote(req, body) {
      assertOpen();
      if (readEnv(process.env, "LK_RESIDENCY_GROUP_QUOTE_ENABLED", "false") !== "true") {
        throw groupQuoteError(404, "RESIDENCY_GROUP_QUOTE_NOT_FOUND");
      }
      const runtime = await node.getRuntime();
      const selector = runtime.groupQuoteSelector(body);
      const actor = await authenticate(req, runtime.config);
      if (!actor) throw groupQuoteError(401, "RESIDENCY_AUTH_REQUIRED");
      // The order store is a global config node. Its own context is available even
      // when Node-RED gives it no per-flow context.
      if (!allowRequest(node.context(), actor, "residency-group-quote:", runtime.config.rateLimit)) {
        throw groupQuoteError(429, "RESIDENCY_RATE_LIMITED");
      }
      const indices = await runtime.quoteCollection.indexes().catch(() => []);
      if (!indices.some(index => index.name === runtime.quoteIndex && index.expireAfterSeconds === 0
        && Object.keys(index.key).length === 1 && index.key.expiresAt === 1 && !index.partialFilterExpression)) {
        throw groupQuoteError(503, "RESIDENCY_GROUP_QUOTE_STORE_UNAVAILABLE");
      }
      const authority = await runtime.createLifecycle(actor).getGroupQuoteAuthority({ ...actor, orderId: selector.orderId });
      if (!authority) throw groupQuoteError(409, "RESIDENCY_GROUP_QUOTE_UNCONFIRMED");
      if (selector.quoteId) await runtime.groupQuotes.readForScope(authority, selector.quoteId);
      return { authority, quoteId: selector.quoteId };
    };

    node.completeGroupQuote = async function completeGroupQuote(input, ctx) {
      assertOpen();
      const runtime = await node.getRuntime();
      const { authority, quoteId } = input;
      const { scope } = authority;
      const latest = await runtime.store.getOrder(scope.tenantId, scope.userId, scope.orderId,
        { readConcern: { level: "majority" }, maxTimeMS: 2000 });
      if (!latest || latest.revision !== authority.orderRevision || latest.requestHash !== scope.orderRequestHash) {
        throw groupQuoteError(409, "RESIDENCY_GROUP_QUOTE_UNCONFIRMED");
      }
      const result = await runtime.groupQuotes.complete(authority, ctx, quoteId);
      const confirmed = await runtime.store.getOrder(scope.tenantId, scope.userId, scope.orderId,
        { readConcern: { level: "majority" }, maxTimeMS: 2000 });
      if (!confirmed || confirmed.revision !== authority.orderRevision || Date.parse(result.quote.expiresAt) <= Date.now()) {
        throw groupQuoteError(409, "RESIDENCY_GROUP_QUOTE_UNCONFIRMED");
      }
      return result;
    };

    node.groupCheckoutEnabled = () => readEnv(process.env, "LK_RESIDENCY_GROUP_CHECKOUT_ENABLED", "false") === "true";

    node.inspectGroupCheckout = async function inspectGroupCheckout(req, body) {
      const runtime = await node.getRuntime();
      const selector = runtime.groupQuoteSelector(body);
      const actor = await authenticate(req, runtime.config);
      if (!actor) throw groupQuoteError(401, "RESIDENCY_AUTH_REQUIRED");
      return runtime.createLifecycle(actor).getGroupCheckoutStart({ ...actor, orderId: selector.orderId });
    };

    node.beginGroupCheckout = async function beginGroupCheckout(req, proof, orderRevision) {
      const runtime = await node.getRuntime();
      const actor = await authenticate(req, runtime.config);
      if (!node.groupCheckoutEnabled() || !actor || actor.tenantId !== proof.scope.tenantId
        || actor.userId !== proof.scope.userId) return null;
      return runtime.groupCheckout.begin(proof, orderRevision, overrides => runtime.createLifecycle(actor, overrides));
    };

    node.readGroupCheckoutAuthority = async function readGroupCheckoutAuthority(req, data) {
      const runtime = await node.getRuntime();
      const { scope } = data.proof;
      const actor = await authenticate(req, runtime.config);
      if (!node.groupCheckoutEnabled() || !actor || actor.tenantId !== scope.tenantId || actor.userId !== scope.userId) return null;
      const lookup = { tenantId: actor.tenantId, userId: actor.userId, orderId: scope.orderId };
      return runtime.createLifecycle(actor).getGroupQuoteAuthority(lookup);
    };

    node.advanceGroupCheckout = async function advanceGroupCheckout(msg) {
      const runtime = await node.getRuntime();
      const { proof } = msg._residencyGroupCheckout;
      const actor = await authenticate(msg.req, runtime.config);
      if (!node.groupCheckoutEnabled() || !actor || actor.tenantId !== proof.scope.tenantId
        || actor.userId !== proof.scope.userId) return false;
      const lifecycle = runtime.createLifecycle(actor);
      const query = { tenantId: actor.tenantId, userId: actor.userId, orderId: proof.scope.orderId };
      return runtime.groupCheckout.advance(msg._residencyGroupCheckout, msg._subscriptionBooking,
        msg._subscriptionBooking.step, async () => ({
          authority: await lifecycle.getGroupQuoteAuthority(query),
          order: await runtime.store.getOrder(query.tenantId, query.userId, query.orderId,
            { readConcern: { level: "majority" }, maxTimeMS: 2000 }),
        }));
    };

    node.finishGroupCheckout = async function finishGroupCheckout(msg) {
      const runtime = await node.getRuntime();
      const actor = await authenticate(msg.req, runtime.config);
      const { scope } = msg._residencyGroupCheckout.proof;
      if (!node.groupCheckoutEnabled() || !actor || actor.tenantId !== scope.tenantId
        || actor.userId !== scope.userId) return false;
      return runtime.groupCheckout.finish(msg._residencyGroupCheckout, msg._subscriptionBooking, msg.payload,
        runtime.createPorts(actor).targets);
    };

    node.authorizeJoinContinuation = async function authorizeJoinContinuation(msg) {
      const runtime = await node.getRuntime();
      if (!runtime.config.joinOriginalTarget || !runtime.config.externalGuard) {
        throw groupQuoteError(404, "RESIDENCY_JOIN_LINK_UNAVAILABLE");
      }
      const actor = await authenticate(msg.req, runtime.config);
      if (!actor) throw groupQuoteError(401, "RESIDENCY_AUTH_REQUIRED");
      const operationIds = new URL(msg.req.originalUrl || msg.req.url, "http://local.invalid").searchParams.getAll("operationId");
      if (operationIds.length !== 1 || !msg.payload || !Object.hasOwn(msg.payload, "residencyOrderId")) {
        throw groupQuoteError(400, "RESIDENCY_JOIN_OPERATION_INVALID");
      }
      return runtime.createLifecycle(actor).claimJoinBooking({
        tenantId: actor.tenantId, userId: actor.userId, orderId: msg.payload.residencyOrderId,
        gameId: msg.req?.params?.gameId, operationId: operationIds[0],
      }, msg.payload);
    };

    node.authorizeCreateContinuation = async function authorizeCreateContinuation(msg) {
      const runtime = await node.getRuntime();
      if (!runtime.config.createOriginalTarget || !runtime.config.externalGuard) {
        throw Object.assign(new Error("Create continuation disabled"), { statusCode: 404, code: "RESIDENCY_CREATE_LINK_UNAVAILABLE" });
      }
      const token = bearer(msg.req);
      const claims = token && await readUserinfo(globalThis.fetch, runtime.config.keycloakUserinfoUrl, token, runtime.config.timeoutMs);
      const actor = token && await resolveVivaActor(claims, token, runtime.config.expectedClientId, runtime.config.tenantKey, verifyAccess);
      if (!actor) throw Object.assign(new Error("Authentication required"), { statusCode: 401, code: "RESIDENCY_AUTH_REQUIRED" });
      const operationIds = new URL(msg.req.originalUrl || msg.req.url, "http://local.invalid").searchParams.getAll("operationId");
      if (operationIds.length !== 1 || !msg.payload || !Object.hasOwn(msg.payload, "residencyOrderId")) {
        throw Object.assign(new Error("Missing original order"), { statusCode: 400, code: "RESIDENCY_CREATE_OPERATION_INVALID" });
      }
      return runtime.createLifecycle({ ...actor, actorToken: token }).claimCreateContinuation({
        tenantId: actor.tenantId, userId: actor.userId, orderId: msg.payload.residencyOrderId, operationId: operationIds[0],
      }, msg.payload);
    };

    node.handleHttpMessage = async function handleHttpMessage(msg) {
      assertOpen();
      const startedAt = Date.now();
      const req = msg.req || {};
      const requestPath = String(req.originalUrl || req.url || msg.url || "");
      const runtime = await node.getRuntime();
      if (String(req.method || msg.method || "").toUpperCase() === "OPTIONS") {
        return runtime.api.handle({ method: "OPTIONS", path: requestPath,
          headers: req.headers || msg.headers || {}, body: null, actor: null });
      }
      const correlation = correlationId(req);
      const actor = await authenticate(req, runtime.config);
      if (!actor) {
        if (bearer(req)) node.warn(JSON.stringify({ event: "residency_lifecycle_auth_denied", correlationId: correlation, durationMs: Date.now() - startedAt }));
        return { statusCode: 401, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer", "Access-Control-Allow-Origin": runtime.config.allowOrigin },
        body: { code: "RESIDENCY_AUTH_REQUIRED", message: "Authentication required" } };
      }
      if (runtime.config.identityLog) {
        node.warn(JSON.stringify({ event: "residency_lifecycle_identity", tenantId: actor.tenantId,
          userId: actor.userId, identity: actor.tenantId + ":" + actor.userId, correlationId: correlation }));
      }
      const bucket = requestPath.split("?")[0] === PILOT_ACCESS_PATH ? "residency-pilot-access:" : "residency-lifecycle:";
      try {
        if (!allowRequest(node.context().flow, actor, bucket, runtime.config.rateLimit)) {
          return { statusCode: 429, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer", "Access-Control-Allow-Origin": runtime.config.allowOrigin },
          body: { code: "RESIDENCY_RATE_LIMITED", message: "Too many requests" } };
        }
      } catch { /* rate limiting must not block the request if flow context is unavailable */ }
      const operation = runtime.api.handle({
        method: String(req.method || msg.method || "").toUpperCase(),
        path: requestPath,
        headers: req.headers || msg.headers || {},
        body: msg.payload,
        actor,
      });
      inFlight.add(operation);
      try {
        const result = await operation;
        node.warn(JSON.stringify({ event: "residency_lifecycle_request", code: result.statusCode, correlationId: correlation, durationMs: Date.now() - startedAt }));
        return result;
      } finally { inFlight.delete(operation); }
    };

    node.on("close", async (_removed, done) => {
      closing = true;
      try {
        await Promise.allSettled([...inFlight]);
        const runtime = runtimePromise ? await runtimePromise : null;
        await runtime?.client?.close?.();
        done();
      } catch (error) { done(error); }
    });
  }

  function ResidencyLifecycleHttpNode(config) {
    RED.nodes.createNode(this, config);
    const node = this;
    const store = RED.nodes.getNode(config.store);
    node.on("input", async (msg, send, done) => {
      const emit = typeof send === "function" ? send : node.send.bind(node);
      try {
        if (!store) throw Object.assign(new Error("Residency lifecycle store is not configured"), { code: "RESIDENCY_LIFECYCLE_NOT_CONFIGURED", statusCode: 503 });
        const result = await store.handleHttpMessage(msg);
        msg.statusCode = result.statusCode;
        msg.headers = result.headers;
        msg.payload = result.body;
        emit(msg);
        done?.();
      } catch (error) {
        const code = String(error?.code || "RESIDENCY_INTERNAL");
        const statusCode = Number(error?.statusCode || 500);
        msg.statusCode = statusCode >= 400 && statusCode < 600 ? statusCode : 500;
        msg.headers = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
        msg.payload = { code, message: statusCode < 500 && statusCode !== 503 ? String(error?.message || "Request failed") : "Request could not be completed" };
        node.warn(JSON.stringify({ event: "residency_lifecycle_failed", code, statusCode }));
        emit(msg);
        done?.();
      }
    });
  }

  function ResidencyGroupQuoteNode(config) {
    RED.nodes.createNode(this, config);
    const node = this;
    const store = RED.nodes.getNode(config.store);
    node.on("input", async (msg, send, done) => {
      const emit = typeof send === "function" ? send : node.send.bind(node);
      if (config.stage === "prepare") delete msg._residencyGroupQuote;
      const preparing = config.stage === "prepare";
      const scoped = preparing ? msg.payload && Object.hasOwn(msg.payload, "residencyOrderId") : msg._residencyGroupQuote;
      if (!scoped) {
        emit([msg, null]);
        done?.();
        return;
      }
      try {
        if (!store) throw Object.assign(new Error("Group quote store unavailable"), { statusCode: 503 });
        if (preparing) {
          const input = await store.beginGroupQuote(msg.req, msg.payload);
          msg._residencyGroupQuote = input;
          msg.payload = { target: { targetKind: "GROUP_TRAINING", exerciseId: input.authority.scope.target.exerciseId },
            subscriptionIds: [input.authority.scope.clientSubscriptionId] };
          emit([msg, null]);
          done?.();
          return;
        }
        const proof = await store.completeGroupQuote(scoped, msg._subscriptionPricePreview);
        if (msg._residencyGroupCheckoutRequest === true && config.stage === "finish") {
          msg._residencyGroupCheckoutQuote = { proof, orderRevision: scoped.authority.orderRevision };
          delete msg._residencyGroupQuote;
          delete msg._subscriptionPricePreview;
          emit([null, null, msg]);
          done?.();
          return;
        }
        msg.payload = { schemaVersion: 1, orderId: proof.scope.orderId, quoteId: proof.quoteId, quote: proof.quote,
          quoteSha256: proof.quoteSha256, revision: proof.revision };
        msg.statusCode = 200;
      } catch (error) {
        const status = Number(error?.statusCode);
        msg.statusCode = Number.isInteger(status) && status >= 400 && status < 500 ? status : 503;
        const code = typeof error?.code === "string" && /^RESIDENCY_[A-Z_]{1,80}$/.test(error.code)
          ? error.code : "RESIDENCY_GROUP_QUOTE_UNAVAILABLE";
        msg.payload = { error: { code } };
      }
      delete msg._residencyGroupQuote;
      delete msg._subscriptionPricePreview;
      msg.headers = { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
      emit([null, msg]);
      done?.();
    });
  }

  function ResidencyGroupCheckoutNode(config) {
    RED.nodes.createNode(this, config);
    const node = this;
    const store = RED.nodes.getNode(config.store);
    node.on("input", async (msg, send, done) => {
      const ctx = msg._subscriptionBooking;
      const data = msg._residencyGroupCheckout;
      const reply = (statusCode, body) => {
        msg.statusCode = statusCode;
        msg.payload = body;
        msg.headers = { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*",
          "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
        send([null, msg, null]);
      };
      const pending = operationId => reply(202, { schemaVersion: 1, state: "UNKNOWN", operationId: operationId ?? null });
      try {
        switch (config.stage) {
          case "entry": {
            delete msg._residencyGroupCheckoutRequest;
            delete msg._residencyGroupCheckout;
            if (!msg.payload || !Object.hasOwn(msg.payload, "residencyOrderId")) {
              send([msg, null, null]);
              break;
            }
            if (!store?.groupCheckoutEnabled()) {
              reply(404, { code: "RESIDENCY_GROUP_CHECKOUT_DISABLED" });
              break;
            }
            if (!msg.payload.quoteId || msg.req?.headers?.["idempotency-key"] || msg.req?.query?.operationId !== undefined) {
              reply(400, { code: "RESIDENCY_GROUP_CHECKOUT_INVALID" });
              break;
            }
            const existing = await store.inspectGroupCheckout(msg.req, msg.payload);
            if (existing.operationId) { pending(existing.operationId); break; }
            if (existing.unavailable) {
              reply(410, { code: "RESIDENCY_GROUP_TARGET_UNAVAILABLE" });
              break;
            }
            msg._residencyGroupCheckoutRequest = true;
            send([null, null, msg]);
            break;
          }
          case "claim": {
            const { proof, orderRevision } = msg._residencyGroupCheckoutQuote;
            const claim = await store.beginGroupCheckout(msg.req, proof, orderRevision);
            if (!claim?.attemptId) { pending(claim?.operationId); break; }
            msg._residencyGroupCheckout = claim;
            const { scope, quote } = proof;
            msg.payload = { operationId: claim.operationId, exerciseId: scope.target.exerciseId,
              clientSubscriptionId: scope.clientSubscriptionId,
              expectedGroupDiscount: { startsAt: scope.target.startsAt, durationMinutes: scope.target.durationMinutes,
                productId: quote.productId, basePriceMinor: quote.basePriceMinor, amountMinor: quote.amountMinor,
                discountPercent: quote.discountPercent } };
            delete msg._residencyGroupCheckoutQuote;
            send([msg, null, null]);
            break;
          }
          case "dispatch": {
            if (data && ctx?.step === "residency_context") {
              const authority = await store.readGroupCheckoutAuthority(msg.req, data);
              if (!authority || authority.orderRevision !== data.orderRevision) { pending(data.operationId); break; }
              msg.payload = authority.evidence;
              msg.statusCode = 200;
              msg.responseUrl = msg.url;
              send([null, null, msg]);
              break;
            }
            const nativeEffect = msg.method === "POST" && ["booking_create", "lk1_transaction_create"].includes(ctx?.step);
            if (data && !nativeEffect && msg.method !== "GET"
              && !(msg.method === "POST" && ctx?.step === "lk1_group_payment_products")) {
              pending(data.operationId);
              break;
            }
            if (!data || !nativeEffect) { send([msg, null, null]); break; }
            if (!(await store.advanceGroupCheckout(msg))) { pending(data.operationId); break; }
            send([msg, null, null]);
            break;
          }
          case "finish": {
            if (!data) { send([msg, null, null]); break; }
            if (msg.statusCode === 409 && msg.payload?.details?.code === "RESIDENCY_GROUP_ALREADY_BOOKED"
              && ctx?.operationId === data.operationId) {
              reply(409, { code: "RESIDENCY_GROUP_ALREADY_BOOKED" });
              break;
            }
            const checkout = await store.finishGroupCheckout(msg);
            if (checkout) {
              reply(200, { schemaVersion: 1, state: "PAYMENT_REQUIRED", operationId: data.operationId,
                amountMinor: checkout.amountMinor, paymentUrl: checkout.paymentUrl });
            } else pending(data.operationId);
            break;
          }
          default:
            reply(503, { code: "RESIDENCY_GROUP_CHECKOUT_UNAVAILABLE" });
        }
      } catch (error) {
        if (config.stage === "entry" && [400, 401, 404].includes(error?.statusCode)) {
          reply(error.statusCode, { code: error.code });
        } else if (config.stage === "dispatch" && !data) reply(503, { code: "RESIDENCY_GROUP_CHECKOUT_UNAVAILABLE" });
        else pending(data?.operationId);
      } finally { done?.(); }
    });
  }

  RED.nodes.registerType("padlhub-residency-group-checkout", ResidencyGroupCheckoutNode);

  function ResidencyJoinOwnerNode(config) {
    RED.nodes.createNode(this, config);
    const store = RED.nodes.getNode(config.store);
    this.on("input", async (msg, send, done) => {
      let forwarded = false;
      try {
        const result = await store.authorizeJoinContinuation(msg);
        if (result.claim) {
          msg._residencyJoinCustody = result.claim;
          delete msg.payload.residencyOrderId;
          forwarded = true;
          send([msg, null]);
          return;
        }
        msg.statusCode = 202;
        msg.payload = result;
      } catch (error) {
        const statusCode = Number(error?.statusCode);
        msg.statusCode = [400, 401, 404, 409].includes(statusCode) ? statusCode : 503;
        msg.payload = { code: msg.statusCode === 503 ? "RESIDENCY_JOIN_LINK_UNAVAILABLE" : error.code };
      } finally {
        if (!forwarded) {
          msg.headers = { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" };
          send([null, msg]);
        }
        done?.();
      }
    });
  }

  RED.nodes.registerType("padlhub-residency-join-owner", ResidencyJoinOwnerNode);

  function ResidencyCreateOwnerNode(config) {
    RED.nodes.createNode(this, config);
    const store = RED.nodes.getNode(config.store);
    this.on("input", async (msg, send, done) => {
      let forwarded = false;
      try {
        const claim = await store.authorizeCreateContinuation(msg);
        if (claim.granted === true) {
          delete msg.payload.residencyOrderId;
          forwarded = true;
          send([msg, null]);
          return;
        }
        msg.statusCode = 202;
        msg.payload = claim;
      } catch (error) {
        const statusCode = Number(error?.statusCode);
        msg.statusCode = [400, 401, 404, 409].includes(statusCode) ? statusCode : 503;
        msg.payload = { code: msg.statusCode === 503 ? "RESIDENCY_CREATE_LINK_UNAVAILABLE" : error.code };
      } finally {
        if (!forwarded) {
          msg.headers = { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" };
          send([null, msg]);
        }
        done?.();
      }
    });
  }

  RED.nodes.registerType("padlhub-residency-create-owner", ResidencyCreateOwnerNode);


  RED.nodes.registerType("padlhub-residency-lifecycle-store", ResidencyLifecycleStoreNode);
  RED.nodes.registerType("padlhub-residency-lifecycle-http", ResidencyLifecycleHttpNode);
  RED.nodes.registerType("padlhub-residency-group-quote", ResidencyGroupQuoteNode);
  module.exports.ResidencyLifecycleStoreNode = ResidencyLifecycleStoreNode;
};

module.exports.readConfig = readConfig;
module.exports.createAdmissionPolicies = createAdmissionPolicies;
module.exports.MONGO_CLIENT_OPTIONS = MONGO_CLIENT_OPTIONS;
module.exports.runtimeConfigError = runtimeConfigError;
module.exports.bearer = bearer;
module.exports.readUserinfo = readUserinfo;
