// Owner proofs are outbound-only; do not retain a previous request proof on replies or diagnostics.
if (msg.headers && typeof msg.headers === "object") {
  for (const name of Object.keys(msg.headers)) {
    if (name.toLowerCase() === "x-subscription-owner-evidence") delete msg.headers[name];
  }
}
// Diagnostic observer: optional, no-throw; sourceHash is the uninstrumented business preimage.
const lkDiagnostic = (fields = {}) => {
  try {
    if (msg._gameCreateOwner || msg._quarterCreateCapability || msg._subscriptionBooking?.managedCreateBinding) return;
    if (msg.req?.body?.trainingRegistration || msg._subscriptionBooking?.trainingRegistration || msg.payload?.trainingRegistration) return;
    if (typeof global === "undefined" || typeof global.get !== "function") return;
    const observer = global.get("lkDiagnostics");
    observer?.observe(msg, "booking_router", { sourceHash: "9e9c8ad2d390a44fa2a191ac755709489ec9d36468d7d0382f1f0111b476c063", ...fields });
  } catch { /* Observability cannot alter business execution. */ }
};
lkDiagnostic({ code: "STAGE_ENTER" });
const VIVA_API_BASE = "https://api.vivacrm.ru";
// Exact managed JOIN wire parser shared by the receiver's verifier, read and executor.
// This parser never supplies missing authority or mints an entitlement/usage reference.
const managedJoinV2Object = value => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const managedJoinV2Keys = (value, keys) => managedJoinV2Object(value)
  && Object.keys(value).sort().join(",") === keys.split(",").sort().join(",");
const managedJoinV2Id = value => typeof value === "string"
  && /^[A-Za-z0-9][A-Za-z0-9._:-]{2,199}$/.test(value) && !/[\r\n]/.test(value);
const managedJoinV2Positive = value => Number.isSafeInteger(value) && value > 0;
const managedJoinV2Digest = value => typeof value === "string" && /^sha256:[a-f0-9]{64}$/.test(value) && value.length === 71;
const managedJoinV2Entitlement = value => {
  if (!managedJoinV2Keys(value, "subscriptionInstanceId,expectations") || !managedJoinV2Id(value.subscriptionInstanceId)) return null;
  const e = value.expectations;
  if (!managedJoinV2Keys(e, "schemaVersion,policyVersion,policyDigest,targetSnapshot") || e.schemaVersion !== 1
    || !managedJoinV2Positive(e.policyVersion) || !managedJoinV2Digest(e.policyDigest)
    || !managedJoinV2Keys(e.targetSnapshot, "snapshotId,revision,evidenceRef")
    || !managedJoinV2Id(e.targetSnapshot.snapshotId) || !managedJoinV2Positive(e.targetSnapshot.revision)
    || !managedJoinV2Id(e.targetSnapshot.evidenceRef)) return null;
  return { subscriptionInstanceId: value.subscriptionInstanceId, expectations: {
    schemaVersion: 1, policyVersion: e.policyVersion, policyDigest: e.policyDigest,
    targetSnapshot: { snapshotId: e.targetSnapshot.snapshotId, revision: e.targetSnapshot.revision,
      evidenceRef: e.targetSnapshot.evidenceRef }
  } };
};
const managedJoinV2Request = (value, preflight = false) => {
  if (!managedJoinV2Keys(value, preflight ? "contractVersion,action,target,paymentIntent"
    : "contractVersion,action,target,paymentIntent,entitlement") || value.contractVersion !== 2
    || value.action !== "JOIN_GAME" || value.paymentIntent !== "USE_SUBSCRIPTION"
    || !managedJoinV2Keys(value.target, "id,expectedRevision")
    || typeof value.target.id !== "string"
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value.target.id)
    || !managedJoinV2Positive(value.target.expectedRevision)) return null;
  const entitlement = preflight ? null : managedJoinV2Entitlement(value.entitlement);
  if (!preflight && !entitlement) return null;
  return { contractVersion: 2, action: "JOIN_GAME",
    target: { id: value.target.id, expectedRevision: value.target.expectedRevision },
    paymentIntent: "USE_SUBSCRIPTION", ...(preflight ? {} : { entitlement }) };
};

const SERV2_URL = "https://padlhub.su/seliger";
const DAILY_LIMIT_CODE = "SUBSCRIPTION_CATEGORY_DAILY_LIMIT_REACHED";
const SHARED_LIMIT_FROM = "2026-08-01";
const PREPARED_LEASE_MS = 2 * 60 * 1000;
// Viva normally confirms in seconds; keep the dedupe window short, then reconcile safely.
const PENDING_CONFIRMATION_MS = 15 * 60 * 1000;
const PITER_STATION_ID = "1ea77cbf-bc36-49a1-96d6-f35c216a409b";
const PITER_MANAGED_PRODUCT_ID = "8bf334ba-3050-4017-b40a-7eef2db1eb16";
const MANAGED_ENFORCEMENT_ALLOWLIST_GLOBAL = "subscriptions_managed_enforcement_product_ids";
const MANAGED_ENFORCEMENT_PURCHASE_FROM = "2026-09-01";
const MANAGED_ENFORCEMENT_PURCHASE_TIME_ZONE = "Europe/Moscow";
const MANAGED_RUNTIME_ENVIRONMENT_GLOBAL = "subscriptions_runtime_environment";
const MANAGED_DEV_CANARY_GLOBAL = "subscriptions_managed_enforcement_canary_client_subscription_ids";
const MANAGED_RUNTIME_EXPECTED_ENVIRONMENT = "PROD";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REGIONAL_ACTIVATION_MODE = "FIRST_USE_OR_FIXED_DATE";
const REGIONAL_ACTIVATION_FALLBACK_AT = "2026-09-30T21:00:00.000Z";
const REGIONAL_ACTIVATION_TIME_ZONE = "Europe/Moscow";
const REGIONAL_VALIDITY_DAYS = 365;
const MANAGED_RUNTIME_API_BASE_BY_ENVIRONMENT = Object.freeze({
  PROD: "https://padlhub.su/api",
  // Intentionally unbound until a dedicated DEV CUP origin exposes the complete
  // runtime-context/entitlement/activation contract without proxying production.
  DEV: null,
});

const OUTPUT_HTTP = 0;
const OUTPUT_MONGO_FIND = 1;
const OUTPUT_MONGO_INSERT = 2;
const OUTPUT_MONGO_UPDATE = 3;
const OUTPUT_FINAL = 4;
const OUTPUT_DEBUG = 5;
const OUTPUT_MANAGED_POLICY = 6;

const emit = (index, value = msg) => {
  if (value._subscriptionBooking?.managedCreateBinding && index === OUTPUT_DEBUG) return null;
  if (value._subscriptionBooking?.trainingRegistration && typeof trainingOutput === "function"
    && index !== OUTPUT_FINAL) {
    const restricted = trainingOutput(value._subscriptionBooking, index);
    if (restricted) return restricted;
  }
  const outputs = [null, null, null, null, null, null, null];
  outputs[index] = value;
  return outputs;
};

const isObj = (value) => value && typeof value === "object" && !Array.isArray(value);
const asArray = (value) => (Array.isArray(value) ? value : []);
const toStr = (value) => {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text || null;
};
const normalizeId = (value) => toStr(value)?.toLowerCase() || null;
const normalizePhone = (value) => {
  const digits = String(value || "").replace(/\D/g, "");
  if (!digits) return null;
  if (digits.length === 10) return `7${digits}`;
  if (digits.length === 11 && digits.startsWith("8")) return `7${digits.slice(1)}`;
  return digits;
};
const normalizeDate = (value) => {
  const matched = String(value || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  return matched ? `${matched[1]}-${matched[2]}-${matched[3]}` : null;
};
const isValidDateKey = (value) => {
  const matched = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!matched) return false;
  const year = Number(matched[1]);
  const month = Number(matched[2]);
  const day = Number(matched[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day;
};
const normalizePurchaseDateMoscow = (value) => {
  const text = toStr(value);
  const localDate = normalizeDate(text);
  if (!text || !localDate || !isValidDateKey(localDate)) return null;
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text)) {
    const localTimestamp = text.match(
      /^\d{4}-\d{2}-\d{2}(?:[T ](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?)?$/,
    );
    if (!localTimestamp) return null;
    if (localTimestamp[1] === undefined) return localDate;
    const hour = Number(localTimestamp[1]);
    const minute = Number(localTimestamp[2]);
    const second = Number(localTimestamp[3]);
    return hour <= 23 && minute <= 59 && second <= 59 ? localDate : null;
  }
  const instant = new Date(text);
  if (!Number.isFinite(instant.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: MANAGED_ENFORCEMENT_PURCHASE_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instant);
  const part = (type) => parts.find((item) => item.type === type)?.value;
  const moscowDate = `${part("year")}-${part("month")}-${part("day")}`;
  return isValidDateKey(moscowDate) ? moscowDate : null;
};
const normalizeMarker = (value) => String(value || "")
  .trim()
  .toLowerCase()
  .replace(/ё/g, "е")
  .replace(/[^a-z0-9а-я]+/gi, "");
const isHttpOk = (status) => Number(status) >= 200 && Number(status) < 300;
const readGlobal = (key) => {
  try {
    return toStr(global.get(key));
  } catch (_) {
    return null;
  }
};

const readManagedRuntimeEnvironment = () => {
  const configured = readGlobal(MANAGED_RUNTIME_ENVIRONMENT_GLOBAL);
  const environment = configured === null ? null : configured.toUpperCase();
  if (!["DEV", "PROD"].includes(environment)) {
    return { ok: false, code: "MANAGED_SUBSCRIPTION_ENVIRONMENT_INVALID" };
  }
  if (environment !== MANAGED_RUNTIME_EXPECTED_ENVIRONMENT) {
    return { ok: false, environment, code: "MANAGED_SUBSCRIPTION_RUNTIME_CROSS_ENVIRONMENT" };
  }
  return { ok: true, environment };
};

const readManagedRuntimeApiConfig = () => {
  const identity = readManagedRuntimeEnvironment();
  if (!identity.ok) return identity;
  const expectedApiBase = MANAGED_RUNTIME_API_BASE_BY_ENVIRONMENT[identity.environment];
  if (!expectedApiBase) {
    return {
      ok: false,
      environment: identity.environment,
      code: "MANAGED_SUBSCRIPTION_DEV_RUNTIME_ORIGIN_UNBOUND",
    };
  }
  const configuredApiBase = readGlobal("subscriptions_runtime_api_base_url");
  if (!configuredApiBase) {
    return {
      ok: false,
      environment: identity.environment,
      code: "MANAGED_SUBSCRIPTION_RUNTIME_NOT_CONFIGURED",
    };
  }
  let parsed;
  try {
    parsed = new URL(configuredApiBase);
  } catch (_) {
    return {
      ok: false,
      environment: identity.environment,
      code: "MANAGED_SUBSCRIPTION_RUNTIME_URL_INVALID",
    };
  }
  const transportAllowed = identity.environment === "PROD"
    ? parsed.protocol === "https:"
    : parsed.protocol === "http:" && parsed.hostname === "127.0.0.1";
  const strictUrl = transportAllowed
    && !parsed.username
    && !parsed.password
    && !parsed.search
    && !parsed.hash
    && parsed.pathname === "/api"
    && parsed.href === expectedApiBase;
  if (!strictUrl) {
    return {
      ok: false,
      environment: identity.environment,
      code: "MANAGED_SUBSCRIPTION_RUNTIME_CROSS_ENVIRONMENT",
    };
  }
  return { ok: true, environment: identity.environment, apiBase: expectedApiBase };
};

const readManagedDevCanaries = () => {
  let configured;
  try {
    configured = global.get(MANAGED_DEV_CANARY_GLOBAL);
  } catch (_) {
    configured = undefined;
  }
  if (configured === undefined || configured === null || configured === "") {
    return { ok: true, clientSubscriptionIds: [] };
  }
  if (typeof configured === "string") {
    const text = configured.trim();
    if (!text) return { ok: true, clientSubscriptionIds: [] };
    try {
      configured = JSON.parse(text);
    } catch (_) {
      return { ok: false, code: "MANAGED_SUBSCRIPTION_DEV_CANARY_CONFIG_INVALID" };
    }
  }
  if (!Array.isArray(configured) || ![0, 2].includes(configured.length)) {
    return { ok: false, code: "MANAGED_SUBSCRIPTION_DEV_CANARY_CONFIG_INVALID" };
  }
  const normalized = configured.map(normalizeId);
  if (normalized.some((value) => !value || !UUID_PATTERN.test(value))
    || new Set(normalized).size !== normalized.length) {
    return { ok: false, code: "MANAGED_SUBSCRIPTION_DEV_CANARY_CONFIG_INVALID" };
  }
  return { ok: true, clientSubscriptionIds: normalized };
};

const managedEnvironmentAllowsSubscription = (clientSubscriptionId) => {
  const identity = readManagedRuntimeEnvironment();
  if (!identity.ok) return identity;
  if (identity.environment === "PROD") return { ok: true, environment: "PROD", allowed: true };
  const canaries = readManagedDevCanaries();
  if (!canaries.ok) return canaries;
  return {
    ok: true,
    environment: "DEV",
    allowed: canaries.clientSubscriptionIds.includes(normalizeId(clientSubscriptionId)),
  };
};

const readManagedEnforcementAllowlist = () => {
  let configured;
  try {
    configured = global.get(MANAGED_ENFORCEMENT_ALLOWLIST_GLOBAL);
  } catch (_) {
    configured = undefined;
  }
  if (configured === undefined || configured === null || configured === "") {
    return { ok: true, productIds: [] };
  }
  if (typeof configured === "string") {
    const text = configured.trim();
    if (!text) return { ok: true, productIds: [] };
    try {
      configured = JSON.parse(text);
    } catch (_) {
      return { ok: false, code: "MANAGED_SUBSCRIPTION_ENFORCEMENT_CONFIG_INVALID" };
    }
  }
  if (!Array.isArray(configured)) {
    return { ok: false, code: "MANAGED_SUBSCRIPTION_ENFORCEMENT_CONFIG_INVALID" };
  }
  const normalized = [];
  for (const value of configured) {
    const productId = normalizeId(value);
    if (!productId || !UUID_PATTERN.test(productId)) {
      return { ok: false, code: "MANAGED_SUBSCRIPTION_ENFORCEMENT_CONFIG_INVALID" };
    }
    normalized.push(productId);
  }
  return { ok: true, productIds: [...new Set(normalized)].sort() };
};

const responseHeaders = () => ({
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "Access-Control-Allow-Origin": "*",
});

const finishError = (ctx, statusCode, error, details) => {
  lkDiagnostic({ code: details?.code, httpStatus: statusCode, outcome: "refused" });
  msg._subscriptionBooking = ctx;
  msg.statusCode = statusCode;
  msg.headers = responseHeaders();
  msg.payload = { error, details: details || null };
  delete msg.error;
  return emit(OUTPUT_FINAL);
};

const finishPending = (ctx, message, details) => {
  lkDiagnostic({ code: "OUTCOME_UNKNOWN", outcome: "outcome_unknown" });
  msg._subscriptionBooking = ctx;
  msg.statusCode = 202;
  msg.headers = responseHeaders();
  msg.payload = {
    ok: true,
    state: "PENDING_CONFIRMATION",
    operationId: ctx.operationId,
    exerciseId: ctx.exerciseId,
    message: message || "Запись принята и ожидает подтверждения Viva",
    details: details || null,
  };
  delete msg.error;
  return emit(OUTPUT_FINAL);
};

const finishConfirmed = (ctx, bookingId, statusCode = 200) => {
  const normalizedBookingId = toStr(bookingId);
  if (!normalizedBookingId) {
    return finishPending(ctx, "Запись найдена в Viva без устойчивого bookingId и требует сверки");
  }
  msg._subscriptionBooking = ctx;
  msg.statusCode = statusCode;
  msg.headers = responseHeaders();
  msg.payload = {
    ok: true,
    state: "CONFIRMED",
    operationId: ctx.operationId,
    exerciseId: ctx.exerciseId,
    bookingId: normalizedBookingId,
    clientSubscriptionId: ctx.clientSubscriptionId,
  };
  delete msg.error;
  return emit(OUTPUT_FINAL);
};

const finishReleased = (ctx, details = null) => {
  msg._subscriptionBooking = ctx;
  msg.statusCode = 200;
  msg.headers = responseHeaders();
  msg.payload = {
    ok: true,
    state: "RELEASED",
    operationId: ctx.operationId,
    bookingId: ctx.releaseBookingId,
    details,
  };
  delete msg.error;
  return emit(OUTPUT_FINAL);
};

const finishFullPriceFallback = (ctx, blockers) => {
  msg._subscriptionBooking = ctx;
  msg.statusCode = 200;
  msg.headers = responseHeaders();
  msg.payload = {
    ok: true,
    state: "FULL_PRICE_WITHOUT_SUBSCRIPTION",
    operationId: ctx.operationId,
    exerciseId: ctx.exerciseId,
    clientSubscriptionId: ctx.clientSubscriptionId,
    blockers: asArray(blockers),
  };
  delete msg.error;
  return emit(OUTPUT_FINAL);
};

const finishManagedCreatePreflight = (ctx, state = "PREFLIGHT_ATTEMPT_BOUND") => {
  msg._subscriptionBooking = ctx;
  msg.statusCode = 200;
  msg.headers = responseHeaders();
  msg.payload = {
    ok: true,
    state,
    operationId: ctx.operationId,
    exerciseId: ctx.exerciseId,
    clientSubscriptionId: ctx.clientSubscriptionId,
  };
  delete msg.error;
  return emit(OUTPUT_FINAL);
};

const prepareHttp = (ctx, step, method, url, payload, headers = {}) => {
  ctx.step = step;
  msg._subscriptionBooking = ctx;
  msg.method = method;
  msg.url = url;
  msg.headers = headers;
  msg.payload = payload;
  msg.followRedirects = false;
  msg.maxRedirects = 0;
  delete msg.error;
  // A request's provenance must be its own response: Node-RED sets `msg.responseUrl` on
  // every reply and the gateway/tariff checks compare it with the URL they asked for.
  // Leaving the previous step's value in place made those checks fail on a stale URL
  // (`LK1_EVENT_TARIFF_UNVERIFIED` on every group training and tournament).
  delete msg.responseUrl;
  delete msg.statusCode;
  return emit(OUTPUT_HTTP);
};

const prepareManagedHttp = (ctx, step, method, url, payload, headers = {}) => {
  const output = prepareHttp(ctx, step, method, url, payload, headers);
  msg.followRedirects = false;
  msg.maxRedirects = 0;
  msg.requestTimeout = 10000;
  return output;
};

// Tournament level admission (CUP decision). Node-RED never evaluates levels; it asks CUP for the
// decision of the authenticated player before a NEW booking operation is created. Existing
// operations (retries, confirmations, recovery) are never re-gated. Off unless the operator sets
// global `tournament_level_gate_enabled` to true; CUP must already serve `level-decision`.
// The CUP origin reuses the managed runtime base (no new endpoint literal); an operator override
// must be https. No resolvable base with the gate on fails closed.
const tournamentLevelGateEnabled = () => readGlobal("tournament_level_gate_enabled") === "true";
const tournamentLevelDecisionBase = () => {
  const configured = readGlobal("tournament_level_decision_api_base");
  if (/^https:\/\/[a-z0-9.-]+(?::\d+)?\/[a-z0-9/_-]*$/i.test(configured || "")) {
    return configured.replace(/\/+$/, "");
  }
  return MANAGED_RUNTIME_API_BASE_BY_ENVIRONMENT[MANAGED_RUNTIME_EXPECTED_ENVIRONMENT] || null;
};
const prepareTournamentLevelDecision = (ctx, operationRows) => {
  const base = tournamentLevelDecisionBase();
  if (!base) {
    return finishError(ctx, 503, "Проверка уровня временно недоступна. Попробуйте позже.", {
      code: "LEVEL_CHECK_UNAVAILABLE",
    });
  }
  ctx.tournamentLevelGateRows = operationRows;
  const output = prepareHttp(
    ctx,
    "tournament_level_decision",
    "GET",
    `${base}/tournaments/${encodeURIComponent(ctx.exerciseId)}/level-decision`,
    undefined,
    {
      Authorization: ctx.authHeader,
      Accept: "application/json",
      "X-PadlHub-Auth-Source": "lk-keycloak",
      "X-PadlHub-Tenant-Key": ctx.tenantKey,
      "X-Correlation-Id": ctx.operationId,
    },
  );
  msg.requestTimeout = 8000;
  return output;
};
const TOURNAMENT_LEVEL_REASONS = new Set([
  "LEVEL_NOT_RESTRICTED", "LEVEL_ALLOWED", "LEVEL_ALLOWED_WITH_TOLERANCE", "LEVEL_NOT_ALLOWED",
  "PLAYER_LEVEL_REQUIRED", "PLAYER_LEVEL_UNKNOWN", "LEVEL_CHECK_UNAVAILABLE", "ACTIVITY_LEVEL_INVALID",
  "LEVEL_GATE_DISABLED", "LEVEL_GATE_LEGACY",
]);
/** Returns null to continue, or a finished refusal. Unreadable answers fail closed. */
const applyTournamentLevelDecision = (ctx) => {
  const status = Number(msg.statusCode);
  const body = isObj(msg.payload) ? msg.payload : null;
  if (status === 404 && body && !/^cannot get/i.test(toStr(body.message))) {
    ctx.tournamentLevelDecision = { outcome: "NO_CUP_RULE" };
    return null;
  }
  if (!isHttpOk(status) || !body || typeof body.allowed !== "boolean"
    || !TOURNAMENT_LEVEL_REASONS.has(toStr(body.reasonCode))) {
    return finishError(ctx, 503, "Проверка уровня временно недоступна. Попробуйте позже.", {
      code: "LEVEL_CHECK_UNAVAILABLE",
    });
  }
  const summary = {
    allowed: body.allowed,
    enforced: body.enforced === true,
    reasonCode: toStr(body.reasonCode),
    ruleVersion: toStr(body.ruleVersion) || null,
  };
  ctx.tournamentLevelDecision = summary;
  if (!summary.enforced || summary.allowed) return null;
  const unavailable = summary.reasonCode === "LEVEL_CHECK_UNAVAILABLE";
  return finishError(
    ctx,
    unavailable ? 503 : 409,
    toStr(body.message) || "Запись на этот турнир недоступна по уровню.",
    {
      code: summary.reasonCode,
      levelDecision: {
        ...summary,
        baseRange: isObj(body.baseRange) ? body.baseRange : null,
        levelTolerance: typeof body.levelTolerance === "number" ? body.levelTolerance : 0,
        effectiveRange: isObj(body.effectiveRange) ? body.effectiveRange : null,
        playerLevel: typeof body.playerLevel === "number" ? body.playerLevel : null,
      },
    },
  );
};

const prepareUserGet = (ctx, step, path) => prepareHttp(
  ctx,
  step,
  "GET",
  `${VIVA_API_BASE}${path}`,
  undefined,
  { Authorization: ctx.authHeader, Accept: "application/json" },
);

const prepareManagedRuntimeContext = (ctx, step = "managed_runtime_context") => {
  if (ctx.managedEnforcement?.enabled !== true
    || ctx.managedEnforcement.exactProductId !== PITER_MANAGED_PRODUCT_ID
    || ctx.planKey !== "piter_friendship") {
    const details = { code: "MANAGED_SUBSCRIPTION_ENFORCEMENT_CONTEXT_INVALID" };
    return step === "managed_runtime_recheck"
      ? prepareFailedUpdate(ctx, 409, "Контекст управляемой подписки изменился до записи", details.code)
      : finishError(ctx, 409, "Контекст управляемой подписки не подтверждён", details);
  }
  const runtimeConfig = readManagedRuntimeApiConfig();
  const integrationToken = readGlobal("subscriptions_runtime_context_integration_token");
  if (!runtimeConfig.ok || Buffer.byteLength(integrationToken || "", "utf8") < 32) {
    return finishError(ctx, 503, "Контур правил подписки временно недоступен", {
      code: runtimeConfig.code || "MANAGED_SUBSCRIPTION_RUNTIME_NOT_CONFIGURED",
    });
  }
  return prepareManagedHttp(
    ctx,
    step,
    "POST",
    `${runtimeConfig.apiBase}/internal/subscriptions/runtime-context`,
    { clientSubscriptionId: ctx.clientSubscriptionId },
    {
      Authorization: ctx.authHeader,
      "X-Subscriptions-Integration-Token": integrationToken,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
  );
};

const managedActivationConfig = () => {
  const runtimeConfig = readManagedRuntimeApiConfig();
  return {
    ...runtimeConfig,
    integrationToken: readGlobal("subscriptions_activation_integration_token"),
  };
};

const validManagedActivationConfig = (config, ctx = null) => (
  config.ok === true
  && (!ctx || config.environment === (ctx.managedEnforcement?.environment || ctx.managedEnvironment))
  && Buffer.byteLength(config.integrationToken || "", "utf8") >= 32
);

const managedActivationConfigured = () => {
  const config = managedActivationConfig();
  return validManagedActivationConfig(config);
};

const managedEntitlementConfig = () => {
  const runtimeConfig = readManagedRuntimeApiConfig();
  return {
    ...runtimeConfig,
    integrationToken: readGlobal("subscriptions_entitlement_integration_token"),
  };
};

const validManagedEntitlementConfig = (config, ctx = null) => (
  config.ok === true
  && (!ctx || config.environment === (ctx.managedEnforcement?.environment || ctx.managedEnvironment))
  && Buffer.byteLength(config.integrationToken || "", "utf8") >= 32
);

const managedEntitlementHeaders = (ctx, config) => ({
  Authorization: ctx.authHeader,
  "X-Subscriptions-Integration-Token": config.integrationToken,
  "X-Correlation-Id": ctx.operationId,
  "Content-Type": "application/json",
  Accept: "application/json",
});

// Opt-in backend evidence producer. Never copy the key or proof into operation/context storage.
const managedOwnerEvidence = (ctx, kind, providerBookingId) => {
  const unavailable = { ok: false, code: "SUBSCRIPTION_OWNER_EVIDENCE_NOT_CONFIGURED" };
  try {
    const mode = global.get("subscriptions_owner_evidence_enabled");
    if (mode === undefined || mode === null || mode === false || mode === "false") {
      return kind === "PRECREATE_EXPIRED_NOT_DISPATCHED" ? unavailable : { ok: true, headers: {} };
    }
    if (mode !== true && mode !== "true") return unavailable;
    const secret = global.get("subscriptions_owner_evidence_secret");
    const crypto = global.get("crypto");
    if (typeof secret !== "string" || Buffer.byteLength(secret.trim(), "utf8") < 32
      || typeof crypto?.createHmac !== "function") return unavailable;
    const evidence = ctx.ownerBookingReadback;
    const idPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,199}$/;
    const age = Date.now() - Date.parse(evidence?.observedAt);
    const operation = ctx.releaseOperation;
    if (kind === "BOOKING_CANCELLED" && (!operation
      || operation.tenantKey !== ctx.tenantKey || operation.actorClientId !== ctx.actorClientId
      || normalizeId(operation.exerciseId) !== normalizeId(ctx.exerciseId)
      || normalizeId(operation.clientSubscriptionId) !== normalizeId(ctx.clientSubscriptionId)
      || operation.serviceDate !== ctx.serviceDate)) {
      return { ok: false, code: "SUBSCRIPTION_OWNER_EVIDENCE_READBACK_REQUIRED" };
    }
    if (!evidence || evidence.kind !== kind
      || evidence.operationId !== ctx.managedEntitlementOperationId
      || evidence.bookingId !== providerBookingId
      || evidence.tenantKey !== ctx.tenantKey || evidence.actorClientId !== ctx.actorClientId
      || evidence.exerciseId !== ctx.exerciseId || evidence.subscriptionId !== ctx.clientSubscriptionId
      || !idPattern.test(ctx.managedEntitlementOperationId || "")
      || (["PROVIDER_REJECTED", "PRECREATE_EXPIRED_NOT_DISPATCHED"].includes(kind) ? providerBookingId !== null : !idPattern.test(providerBookingId || ""))
      || !Number.isFinite(age) || age < 0 || age > 60_000) {
      return { ok: false, code: "SUBSCRIPTION_OWNER_EVIDENCE_READBACK_REQUIRED" };
    }
    const claims = kind === "CONFIRMED"
      ? { operationId: ctx.managedEntitlementOperationId, providerBookingId, issuedAt: evidence.observedAt }
      : { operationId: ctx.managedEntitlementOperationId, reason: kind, providerBookingId, issuedAt: evidence.observedAt };
    const encoded = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
    const prefix = kind === "CONFIRMED" ? "v1" : "release-v1";
    const domain = kind === "CONFIRMED" ? "owner-evidence:v1" : "owner-evidence:release:v1";
    const mac = crypto.createHmac("sha256", secret.trim()).update(`${domain}\0${encoded}`).digest("hex");
    return { ok: true, headers: { "X-Subscription-Owner-Evidence": `${prefix}.${encoded}.${mac}` } };
  } catch {
    return unavailable;
  }
};

const recordOwnerReadback = (ctx, kind, bookingId, observedAt = new Date().toISOString()) => {
  ctx.ownerBookingReadback = {
    kind, bookingId, operationId: ctx.managedEntitlementOperationId,
    tenantKey: ctx.tenantKey, actorClientId: ctx.actorClientId,
    exerciseId: ctx.exerciseId, subscriptionId: ctx.clientSubscriptionId,
    observedAt,
  };
};

const ownerEvidenceEnabled = () => {
  try {
    return [true, "true"].includes(global.get("subscriptions_owner_evidence_enabled"));
  } catch { return false; }
};

const managedJoinV2SignerReady = () => {
  try {
    const secret = global.get("subscriptions_owner_evidence_secret");
    return ownerEvidenceEnabled() && typeof secret === "string" && Buffer.byteLength(secret.trim(), "utf8") >= 32
      && typeof global.get("crypto")?.createHmac === "function";
  } catch { return false; }
};
const managedJoinV2MatchesRuntime = ctx => !ctx.managedJoinV2 || (
  ctx.managedEnforcement?.enabled === true && ctx.managedAction === "JOIN_GAME"
  && ctx.managedRuntime?.subscriptionInstanceId === ctx.managedJoinV2.entitlement.subscriptionInstanceId
  && ctx.managedRuntime?.policyDigest === ctx.managedJoinV2.entitlement.expectations.policyDigest
  && ctx.managedRuntime?.policy?.policyVersion === ctx.managedJoinV2.entitlement.expectations.policyVersion
);
const managedJoinV2Pending = ctx => finishPending(ctx, "Управляемая запись требует сверки владельца", {
  code: "MANAGED_JOIN_V2_RECONCILIATION_REQUIRED",
});

const prepareManagedEntitlementReserve = (ctx) => {
  if (ctx.lk2LegacyJoin === true || ctx.managedJoinV2RecoveryOnly || ctx.managedJoinV2RecoveryOperation) return managedJoinV2Pending(ctx);
  if (ctx.managedJoinV2 && (!managedJoinV2MatchesRuntime(ctx) || !managedJoinV2SignerReady()
    || ctx.managedJoinV2FreePolicyDigest !== ctx.managedRuntime?.policyDigest)) {
    return managedJoinV2Pending(ctx);
  }
  const config = managedEntitlementConfig();
  if (!validManagedEntitlementConfig(config, ctx)) {
    return prepareFailedUpdate(
      ctx,
      503,
      "Резерв льготы подписки ещё не настроен",
      config.code || "SUBSCRIPTION_ENTITLEMENT_NOT_CONFIGURED",
    );
  }
  return prepareManagedHttp(
    ctx,
    "managed_entitlement_reserve",
    "POST",
    `${config.apiBase}/internal/subscriptions/entitlements/reserve`,
    {
      subscriptionInstanceId: ctx.managedRuntime.subscriptionInstanceId,
      action: ctx.managedAction,
      target: { targetId: ctx.managedCreateBinding?.targetInput.targetId || ctx.exerciseId },
      ...(ctx.managedCreateBinding ? { expectations: ctx.managedCreateBinding.expectations } : {}),
      ...(ctx.managedJoinV2 ? { expectations: ctx.managedJoinV2.entitlement.expectations } : {}),
    },
    {
      ...managedEntitlementHeaders(ctx, config),
      "Idempotency-Key": ctx.operationId,
    },
  );
};

const prepareManagedEntitlementConfirm = (ctx) => {
  const config = managedEntitlementConfig();
  if (!validManagedEntitlementConfig(config, ctx)) {
    return finishPending(ctx, "Запись подтверждена Viva; льгота ожидает подтверждения ЦУП", {
      code: "SUBSCRIPTION_ENTITLEMENT_NOT_CONFIGURED",
    });
  }
  const proof = managedOwnerEvidence(ctx, "CONFIRMED", ctx.confirmedBookingId);
  if (!proof.ok) return finishPending(ctx, "Подтверждение льготы требует доказательства владельца", { code: proof.code });
  return prepareManagedHttp(
    ctx,
    "managed_entitlement_confirm",
    "POST",
    `${config.apiBase}/internal/subscriptions/entitlements/confirm`,
    {
      operationId: ctx.managedEntitlementOperationId,
      providerBookingId: ctx.confirmedBookingId,
    },
    { ...managedEntitlementHeaders(ctx, config), ...proof.headers },
  );
};

const prepareManagedEntitlementRelease = (ctx, reason, providerBookingId = null) => {
  // A created/adopted exercise is an external side effect. Failure is not proof
  // that it is safe to release its reservation, even before booking creation.
  if (ctx.precreatedEntitlementReserved === true) {
    return preparePrecreatedReconciliation(ctx);
  }
  const config = managedEntitlementConfig();
  if (!validManagedEntitlementConfig(config, ctx) || !toStr(ctx.managedEntitlementOperationId)) {
    return finishPending(ctx, "Резерв льготы требует ручной сверки", {
      code: "SUBSCRIPTION_ENTITLEMENT_RELEASE_NOT_CONFIGURED",
    });
  }
  const proof = managedOwnerEvidence(ctx, reason, providerBookingId);
  if (!proof.ok) return finishPending(ctx, "Освобождение льготы требует доказательства владельца", { code: proof.code });
  const payload = {
    operationId: ctx.managedEntitlementOperationId,
    reason,
  };
  if (providerBookingId) payload.providerBookingId = providerBookingId;
  ctx.entitlementReleaseReason = reason;
  return prepareManagedHttp(
    ctx,
    "managed_entitlement_release",
    "POST",
    `${config.apiBase}/internal/subscriptions/entitlements/release`,
    payload,
    { ...managedEntitlementHeaders(ctx, config), ...proof.headers },
  );
};

const validEntitlementDecision = (ctx, decision) => {
  if (!isObj(decision) || decision.decisionKind !== "ENTITLEMENT"
    || decision.policyVersion !== ctx.managedRuntime?.policy?.policyVersion
    || decision.policyDigest !== ctx.managedRuntime?.policyDigest
    || decision.action !== ctx.managedAction
    || normalizeId(decision.target?.targetId) !== normalizeId(ctx.managedCreateBinding?.targetInput.targetId || ctx.exerciseId)
    || normalizeId(decision.target?.stationId) !== normalizeId(ctx.managedCreateBinding?.targetInput.stationId || ctx.managedTarget?.stationId)
    || toStr(decision.target?.eventTypeId) !== toStr(ctx.managedTarget?.externalEventTypeId)
    || toStr(decision.target?.productTypeId) !== toStr(ctx.managedTarget?.productTypeId)
    || Number(decision.target?.durationMinutes) !== Number(ctx.managedTarget?.durationMinutes)
    || finiteDate(decision.target?.startsAt)?.getTime() !== finiteDate(ctx.managedTarget?.startsAt)?.getTime()
    || !Number.isInteger(decision.usageUnits) || decision.usageUnits < 1
    || !isObj(decision.money) || decision.money.currency !== "RUB") return false;
  return [
    decision.money.basePriceMinor,
    decision.money.discountMinor,
    decision.money.surchargeMinor,
    decision.money.finalPriceMinor,
  ].every((value) => value === null || (Number.isSafeInteger(value) && value >= 0))
    && Number.isSafeInteger(decision.money.finalPriceMinor);
};

const prepareManagedEntitlementBind = (ctx) => {
  const nowIso = new Date().toISOString();
  const isCreatePreflight = ctx.caller === "split_create_preflight";
  return prepareMongoUpdate(ctx, "operation_entitlement_bind", {
    _id: ctx.operationKey,
    operationId: ctx.operationId,
    state: isCreatePreflight ? "PRECREATE_RESERVING" : "PENDING_CONFIRMATION",
    ...(ctx.managedJoinV2 ? { managedJoinV2: ctx.managedJoinV2 } : {}),
    ...(ctx.lk2LegacyJoin === true ? { lk2LegacyJoin: true } : {}),
    $or: [
      { managedEntitlementOperationId: { $exists: false } },
      { managedEntitlementOperationId: null },
      { managedEntitlementOperationId: ctx.managedEntitlementOperationId },
    ],
  }, {
    $set: {
      ...(isCreatePreflight ? {
        state: "PRECREATE_RESERVED",
        precreateReservedAt: nowIso,
      } : {}),
      managedEntitlementOperationId: ctx.managedEntitlementOperationId,
      managedSubscriptionInstanceId: ctx.managedRuntime.subscriptionInstanceId,
      managedEntitlementState: "RESERVED",
      managedDecision: ctx.managedDecision,
      ...(ctx.managedJoinV2 ? { managedJoinV2Recovery: {
        schemaVersion: 1, runtime: ctx.managedRuntime, target: ctx.managedTarget,
        enforcement: ctx.managedEnforcement, activationRequired: ctx.managedActivationRequired === true,
        activationExpectedRevision: ctx.managedActivationExpectedRevision,
        freePolicyDigest: ctx.managedJoinV2FreePolicyDigest,
      } } : {}),
      updatedAt: nowIso,
    },
  });
};

const prepareManagedEntitlementConfirmedUpdate = (ctx) => {
  const nowIso = new Date().toISOString();
  return prepareMongoUpdate(ctx, "operation_entitlement_confirm", {
    _id: ctx.operationKey,
    operationId: ctx.operationId,
    state: "CONFIRMED",
    ...(ctx.managedJoinV2 ? { managedJoinV2: ctx.managedJoinV2 } : {}),
    ...(ctx.managedJoinV2RecoveryOperation ? { managedJoinV2Recovery: ctx.managedJoinV2RecoveryOperation.managedJoinV2Recovery } : {}),
    managedEntitlementOperationId: ctx.managedEntitlementOperationId,
  }, {
    $set: {
      managedEntitlementState: "CONFIRMED",
      managedEntitlementConfirmedAt: nowIso,
      updatedAt: nowIso,
    },
  });
};

const prepareFullPriceFallbackUpdate = (ctx, blockers) => {
  const nowIso = new Date().toISOString();
  ctx.fullPriceFallbackBlockers = asArray(blockers);
  return prepareMongoUpdate(ctx, "operation_full_price_fallback", {
    _id: ctx.operationKey,
    operationId: ctx.operationId,
    state: ctx.caller === "split_create_preflight" ? "PRECREATE_RESERVING" : "PENDING_CONFIRMATION",
  }, {
    $set: {
      state: "RELEASED",
      releaseReason: "FULL_PRICE_WITHOUT_SUBSCRIPTION",
      releasedAt: nowIso,
      updatedAt: nowIso,
    },
    $unset: { pendingUntil: "", leaseUntil: "" },
  });
};

const projectedFirstUseInstance = (instance, lifecycle, evaluatedAt) => {
  const now = finiteDate(evaluatedAt);
  const deadline = finiteDate(lifecycle?.fixedActivationAt);
  const validityDays = lifecycle?.validityDays;
  if (!now || !deadline || !Number.isInteger(validityDays) || validityDays < 1) return null;
  const activeFromMs = Math.min(now.getTime(), deadline.getTime());
  const activeToMs = activeFromMs + validityDays * 24 * 60 * 60 * 1000 - 1;
  if (!Number.isSafeInteger(activeToMs)) return null;
  return {
    ...instance,
    state: "ACTIVE",
    activeFrom: new Date(activeFromMs).toISOString(),
    activeTo: new Date(activeToMs).toISOString(),
    frozenUntil: null,
  };
};

const prepareManagedFirstUseActivation = (ctx, providerBookingId) => {
  if (ctx.managedEnforcement?.enabled !== true
    || ctx.managedEnforcement.exactProductId !== PITER_MANAGED_PRODUCT_ID) {
    return finishPending(ctx, "Запись подтверждена Viva; rollout активации требует повторной проверки", {
      code: "MANAGED_SUBSCRIPTION_ENFORCEMENT_CONTEXT_INVALID",
    });
  }
  const config = managedActivationConfig();
  if (!validManagedActivationConfig(config, ctx)) {
    return finishPending(ctx, "Запись подтверждена Viva; активация подписки ожидает настройки ЦУП", {
      code: "SUBSCRIPTION_ACTIVATION_NOT_CONFIGURED",
    });
  }
  return prepareManagedHttp(
    ctx,
    "managed_first_use_activation",
    "POST",
    `${config.apiBase}/internal/subscriptions/activate-first-use`,
    {
      subscriptionInstanceId: ctx.managedRuntime.subscriptionInstanceId,
      clientSubscriptionId: ctx.clientSubscriptionId,
      providerBookingId,
      expectedInstanceRevision: ctx.managedActivationExpectedRevision,
    },
    {
      Authorization: ctx.authHeader,
      "X-Subscriptions-Integration-Token": config.integrationToken,
      "X-Correlation-Id": ctx.operationId,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
  );
};

const prepareAdminGet = (ctx, step, path) => {
  let serviceToken = null;
  try {
    serviceToken = toStr(global.get("vivacrm_access_token"));
  } catch {
    serviceToken = null;
  }
  if (!serviceToken) {
    return finishError(ctx, 503, "Сервисный токен Viva временно недоступен", {
      code: "VIVA_SERVICE_TOKEN_UNAVAILABLE",
    });
  }
  return prepareHttp(
    ctx,
    step,
    "GET",
    `${VIVA_API_BASE}${path}`,
    undefined,
    { Authorization: `Bearer ${serviceToken}`, Accept: "application/json" },
  );
};

const unwrapRecord = (value) => {
  if (!isObj(value)) return null;
  if (toStr(value.id || value.uuid || value.exerciseId || value.clientId)) return value;
  for (const key of ["data", "payload", "result"]) {
    if (isObj(value[key])) return unwrapRecord(value[key]) || value[key];
  }
  return value;
};

const unwrapManagedRuntimeResponse = (value, expectedEnvironment) => {
  if (!isObj(value)) return null;
  if (value.schemaVersion === 1) return value;
  if (value.schemaVersion !== 2
    || value.environment !== expectedEnvironment
    || !isObj(value.runtimeContext)
    || value.runtimeContext.schemaVersion !== 1) return null;
  const allowedKeys = ["environment", "runtimeContext", "schemaVersion"];
  if (Object.keys(value).some((key) => !allowedKeys.includes(key))) return null;
  return value.runtimeContext;
};

const extractItems = (value, seen = new Set()) => {
  if (Array.isArray(value)) return value;
  if (!isObj(value) || seen.has(value)) return [];
  seen.add(value);
  for (const key of ["content", "items", "records", "bookings", "data", "payload", "result"]) {
    if (Array.isArray(value[key])) return value[key];
    const nested = extractItems(value[key], seen);
    if (nested.length > 0) return nested;
  }
  return [];
};

const hasBookingListShape = (value, seen = new Set()) => {
  if (Array.isArray(value)) return true;
  if (!isObj(value) || seen.has(value)) return false;
  seen.add(value);
  for (const key of ["content", "items", "records", "bookings"]) {
    if (Array.isArray(value[key])) return true;
  }
  return ["data", "payload", "result"].some((key) => hasBookingListShape(value[key], seen));
};

const hasCompleteBookingList = (value, seen = new Set()) => {
  if (Array.isArray(value)) return true;
  if (!isObj(value) || seen.has(value)) return false;
  seen.add(value);
  const listKey = ["content", "items", "records", "bookings"]
    .find((key) => Array.isArray(value[key]));
  if (listKey) {
    const items = value[listKey];
    const total = Number(value.totalElements ?? value.totalCount);
    const page = Number(value.number ?? value.page);
    const totalPages = Number(value.totalPages);
    if (Number.isFinite(total) && total > items.length) return false;
    if (value.last === false || value.hasNext === true) return false;
    if (Number.isFinite(page) && Number.isFinite(totalPages) && page + 1 < totalPages) return false;
    return true;
  }
  return ["data", "payload", "result"].some((key) => hasCompleteBookingList(value[key], seen));
};

// Bounded read-only pagination shared with advisory preview by canonical extraction.
// Never infer a full list from a partial page or silently deduplicate offset drift.
const collectVivaBookingPage = (payload, previous, options) => {
  const fail = error => ({ error });
  const { actorId, binding, baseUrl, method, requestUrl, responseUrl, now, deadlineAt } = options;
  if (typeof actorId !== "string" || !actorId || typeof binding !== "string" || !binding
    || method !== "GET" || !Number.isSafeInteger(now) || !Number.isSafeInteger(deadlineAt)
    || now >= deadlineAt || typeof baseUrl !== "string") return fail("list_incomplete_or_unrecognized");
  const page = previous ? previous.nextPage : 0;
  if (!Number.isSafeInteger(page) || page < 0 || page >= 10
    || previous && (previous.binding !== binding || previous.actorId !== actorId
      || previous.baseUrl !== baseUrl || previous.deadlineAt !== deadlineAt)) return fail("list_incomplete_or_unrecognized");
  const expectedUrl = baseUrl + (page ? `&page=${page}` : "");
  if (requestUrl !== expectedUrl || responseUrl !== undefined && responseUrl !== expectedUrl) {
    return fail("list_incomplete_or_unrecognized");
  }
  if (!isObj(payload) || !Array.isArray(payload.content)
    || payload.number !== page || !Number.isSafeInteger(payload.totalElements) || payload.totalElements < 0
    || !Number.isSafeInteger(payload.totalPages) || payload.totalPages < 1 || payload.totalPages > 10
    || page >= payload.totalPages || payload.totalElements > 10000 || payload.content.length > 1000
    || typeof payload.last !== "boolean" || payload.last !== (page === payload.totalPages - 1)
    || payload.hasNext !== undefined && (typeof payload.hasNext !== "boolean" || payload.hasNext === payload.last)
    || payload.content.length === 0 && !payload.last
    || previous && (payload.totalElements !== previous.total || payload.totalPages !== previous.totalPages)) {
    return fail("list_incomplete_or_unrecognized");
  }
  const rows = previous ? previous.rows.slice() : [];
  const ids = new Set(rows.map(row => normalizeId(bookingId(row))));
  if (rows.length > 10000 || ids.size !== rows.length) return fail("list_incomplete_or_unrecognized");
  for (const row of payload.content) {
    if (!isObj(row)) return fail("row_not_object");
    const id = normalizeId(bookingId(row));
    if (!id) return fail("row_id_missing");
    const owner = bookingClientId(row);
    if (owner && normalizeId(owner) !== normalizeId(actorId)) return fail("row_owner_mismatch");
    if (ids.has(id)) return fail("list_incomplete_or_unrecognized");
    ids.add(id); rows.push(row);
  }
  if (rows.length > payload.totalElements || rows.length > 10000
    || payload.last && rows.length !== payload.totalElements
    || !payload.last && (rows.length >= payload.totalElements || page + 1 >= 10)) return fail("list_incomplete_or_unrecognized");
  return { complete: payload.last, rows, state: { binding, actorId, baseUrl, deadlineAt,
    total: payload.totalElements, totalPages: payload.totalPages, nextPage: page + 1,
    observedAt: previous ? previous.observedAt : new Date(now).toISOString(), rows } };
};

// A bounded GET timeout must never leak into a later booking/payment POST.
const restoreBookingPageTimeout = (ctx) => {
  const previous = ctx.bookingPagesRequestTimeout;
  if (!previous) return;
  if (previous.present) msg.requestTimeout = previous.value;
  else delete msg.requestTimeout;
  delete ctx.bookingPagesRequestTimeout;
};

// Transport stays in the booking owner; the canonical collector above owns no I/O.
const continueBookingPages = (ctx, stage) => {
  const baseUrl = `${VIVA_API_BASE}/end-user/api/v2/${ctx.tenantKey}/bookings`
    + (stage === "history_bookings" ? "/history?includeCanceled=true&size=1000" : "?size=1000");
  const now = Date.now();
  const oldest = Date.parse(ctx.activeBookingsObservedAt);
  const deadlineAt = ctx.bookingsPagesDeadlineAt
    ?? ((Number.isFinite(oldest) && oldest <= now ? oldest : now) + 25000);
  const result = collectVivaBookingPage(msg.payload, ctx.bookingPages, {
    actorId: ctx.actorClientId, binding: JSON.stringify([ctx.tenantKey, ctx.actorClientId, stage]),
    baseUrl, method: msg.method, requestUrl: msg.url, responseUrl: msg.responseUrl, now, deadlineAt,
  });
  if (result.error) { restoreBookingPageTimeout(ctx); delete ctx.bookingPages; delete ctx.bookingsPagesDeadlineAt; return result; }
  ctx.bookingsPagesDeadlineAt = deadlineAt;
  if (stage === "active_bookings") ctx.activeBookingsObservedAt = result.state.observedAt;
  if (result.complete) { restoreBookingPageTimeout(ctx); msg.payload = result.rows; delete ctx.bookingPages; return result; }
  ctx.bookingPages = result.state;
  ctx.bookingPagesRequestTimeout ??= { present: Object.prototype.hasOwnProperty.call(msg, "requestTimeout"), value: msg.requestTimeout };
  const next = prepareUserGet(ctx, stage, baseUrl.slice(VIVA_API_BASE.length) + `&page=${result.state.nextPage}`);
  msg.requestTimeout = Math.min(10000, Math.max(1, deadlineAt - Date.now()));
  return { next };
};

const findArrayForKey = (value, targetKey, seen = new Set()) => {
  if (!value || typeof value !== "object" || seen.has(value)) return [];
  seen.add(value);
  if (isObj(value) && Array.isArray(value[targetKey])) return value[targetKey];
  for (const nested of Array.isArray(value) ? value : Object.values(value)) {
    const found = findArrayForKey(nested, targetKey, seen);
    if (found.length > 0) return found;
  }
  return [];
};

const findOwnedSubscriptions = (exercise, clientSubscriptionId) => {
  const target = normalizeId(clientSubscriptionId);
  return findArrayForKey(exercise, "availableClientSubscriptions")
    .filter((item) => {
      if (!isObj(item)) return false;
      const explicitIds = [
        item.clientSubscriptionId,
        item.subscriptionId,
        item.clientSubId,
        item.clientSubscription?.id,
        item.clientSubscription?.clientSubscriptionId,
        item.clientSub?.id,
      ].map(normalizeId).filter(Boolean);
      if (explicitIds.length > 0) return explicitIds.includes(target);
      return [item.id, item.uuid].map(normalizeId).filter(Boolean).includes(target);
    });
};

const pickName = (value) => {
  if (!isObj(value)) return null;
  for (const key of ["subscriptionName", "productName", "name", "title", "displayName"]) {
    const candidate = toStr(value[key]);
    if (candidate) return candidate;
  }
  for (const key of ["subscription", "product", "template"]) {
    const nested = pickName(value[key]);
    if (nested) return nested;
  }
  return null;
};

const PLAN_PRODUCT_IDS = {
  friendship: "b2e6a9d4-53b5-4f79-87ec-3fb076381e9b",
  friendship_two_hours: "6b98e7e3-5bd3-4e94-9dc3-7723ea52513e",
  sport: "82caad6f-4d19-4d01-852b-932bdbb0f405",
  academy: "9eb8a7a4-c195-492a-95e4-3fb82899ac10",
  ra: "b91e14d1-fe6e-4d0b-be39-3e45ad86b759",
};

const collectPlanMarkers = (value, seen = new Set()) => {
  if (value === null || value === undefined) return [];
  if (typeof value === "string" || typeof value === "number") return [String(value)];
  if (typeof value !== "object" || seen.has(value)) return [];
  seen.add(value);
  if (Array.isArray(value)) return value.flatMap((item) => collectPlanMarkers(item, seen));
  const markers = [
    "productId", "subscriptionProductId", "planKey", "counterKey",
    "name", "title", "productName", "subscriptionName", "subscriptionProductName",
  ].flatMap((key) => collectPlanMarkers(value[key], seen));
  for (const key of ["subscription", "product", "template"]) {
    markers.push(...collectPlanMarkers(value[key], seen));
  }
  return markers;
};

const collectExactProductIds = (value) => {
  if (!isObj(value)) return [];
  const ids = [value.productId, value.subscriptionProductId, value.templateId]
    .map(normalizeId)
    .filter(Boolean);
  const addProductShapeIds = (nested) => {
    if (!isObj(nested)) return;
    ids.push(...[nested.id, nested.uuid, nested.productId].map(normalizeId).filter(Boolean));
  };
  addProductShapeIds(value.product);
  addProductShapeIds(value.template);
  if (isObj(value.subscription)) {
    ids.push(...[value.subscription.productId, value.subscription.subscriptionProductId]
      .map(normalizeId)
      .filter(Boolean));
    addProductShapeIds(value.subscription.product);
    addProductShapeIds(value.subscription.template);
  }
  return ids;
};

const kidsTrainingExcludesSubscription = (exercise, owned) => {
  const direction = exercise?.direction ?? exercise?.exerciseDirection;
  const directionId = Number((isObj(direction) ? (direction.id ?? direction.directionId) : direction)
    ?? exercise?.directionId ?? exercise?.exerciseDirectionId);
  if (![2468, 2975, 3163].includes(directionId)) return false;
  const productIds = owned.length === 1 ? collectExactProductIds(owned[0]) : [];
  const [productId] = productIds;
  if (!productId || productIds.some(id => id !== productId)) return true;
  if (productId === "4d43f97e-c71e-450b-8b99-02db47b4a64f") return false;
  if (productId !== "707b5c25-86e3-4ce7-a509-03fee3d193f1") return true;

  const studioIds = [exercise?.studio?.id, exercise?.studioId].filter(id => id != null);
  return studioIds.length === 0
    || studioIds.some(id => typeof id !== "string" || normalizeId(id) !== "1ea77cbf-bc36-49a1-96d6-f35c216a409b");
};

const collectSubscriptionPurchaseDateEvidence = (value) => {
  const records = Array.isArray(value) ? value.filter(isObj) : isObj(value) ? [value] : [];
  const normalizedDates = records.flatMap((record) => {
    const aliases = [record.purchaseAt, record.purchaseDate]
      .filter((date) => date !== null && date !== undefined && String(date).trim());
    return aliases.length > 0
      ? aliases.map(normalizePurchaseDateMoscow)
      : [null];
  });
  return {
    dates: [...new Set(normalizedDates.filter(Boolean))].sort(),
    invalid: normalizedDates.some((date) => date === null),
  };
};

const resolveManagedEnforcementDecision = (value, clientSubscriptionId) => {
  const allowlist = readManagedEnforcementAllowlist();
  if (!allowlist.ok) return allowlist;
  const records = Array.isArray(value) ? value.filter(isObj) : isObj(value) ? [value] : [];
  const productIdentities = [...new Set(records.flatMap(collectExactProductIds))].sort();
  if (productIdentities.length > 1) {
    return { ok: false, code: "SUBSCRIPTION_PRODUCT_IDENTITY_AMBIGUOUS" };
  }
  const productIdentity = productIdentities[0] || null;
  const exactProductId = productIdentity && UUID_PATTERN.test(productIdentity)
    ? productIdentity
    : null;
  const purchaseDateEvidence = collectSubscriptionPurchaseDateEvidence(value);
  const purchaseDates = purchaseDateEvidence.dates;
  const requiresAuthoritativePurchaseDate = exactProductId === PITER_MANAGED_PRODUCT_ID
    && allowlist.productIds.includes(exactProductId);
  if (requiresAuthoritativePurchaseDate
    && (purchaseDateEvidence.invalid || purchaseDates.length !== 1)) {
    return { ok: false, code: "SUBSCRIPTION_PURCHASE_DATE_UNRESOLVED" };
  }
  const purchaseDate = !purchaseDateEvidence.invalid && purchaseDates.length === 1
    ? purchaseDates[0]
    : null;
  const purchaseDateEligible = Boolean(
    purchaseDate && purchaseDate >= MANAGED_ENFORCEMENT_PURCHASE_FROM,
  );
  const managedProductEligible = exactProductId === PITER_MANAGED_PRODUCT_ID
    && allowlist.productIds.includes(exactProductId)
    && purchaseDateEligible;
  const environmentDecision = managedProductEligible
    ? managedEnvironmentAllowsSubscription(clientSubscriptionId)
    : { ok: true, environment: null, allowed: false };
  if (!environmentDecision.ok) return environmentDecision;
  const enabled = managedProductEligible && environmentDecision.allowed === true;
  return {
    ok: true,
    configuredProductIds: allowlist.productIds,
    exactProductId,
    productIdentity,
    purchaseDate,
    purchaseDateCandidates: purchaseDates,
    purchaseDateEvidenceValid: !purchaseDateEvidence.invalid,
    purchaseDateCutoff: MANAGED_ENFORCEMENT_PURCHASE_FROM,
    purchaseDateTimeZone: MANAGED_ENFORCEMENT_PURCHASE_TIME_ZONE,
    purchaseDateEligible,
    environment: enabled ? environmentDecision.environment : null,
    enabled,
    planKey: enabled ? "piter_friendship" : null,
  };
};

const compatibilityPlanKey = (planKey, managedEnforcement) => {
  if (managedEnforcement?.enabled === true) return managedEnforcement.planKey;
  if (["piter_friendship", "network_friendship"].includes(planKey)) return "friendship";
  return planKey;
};

const resolvePlanKey = (value) => {
  const markers = collectPlanMarkers(value);
  for (const [planKey, productId] of Object.entries(PLAN_PRODUCT_IDS)) {
    if (markers.some((marker) => normalizeId(marker) === productId)) return planKey;
  }
  const normalized = markers.map(normalizeMarker).filter(Boolean);
  if (normalized.some((marker) => marker.includes("friendshiptwohours") || marker.includes("дружба2часа"))) return "friendship_two_hours";
  if (normalized.some((marker) => (
    (marker.includes("котельник") || marker.includes("kotelniki") || marker.includes("kotelnik"))
    && (marker.includes("дружба") || marker.includes("friendship") || marker.includes("druzhba"))
  ))) return "kotelniki_friendship";
  if (normalized.some((marker) => (
    (marker.includes("питер") || marker.includes("piter") || marker.includes("spb"))
    && (marker.includes("дружба") || marker.includes("friendship") || marker.includes("druzhba"))
  ))) return "piter_friendship";
  if (normalized.some((marker) => (
    marker.includes("networkfriendship")
    || marker.includes("friendshipnetwork")
    || marker.includes("паделдружбахаб")
    || marker.includes("padldruzhbahub")
    || marker.includes("padlhubfriendship")
    || (marker.includes("всясеть") && marker.includes("дружба"))
  ))) return "network_friendship";
  if (normalized.some((marker) => marker.includes("friendship") || marker.includes("дружба") || marker.includes("druzhba"))) return "friendship";
  if (normalized.some((marker) => marker.includes("sport") || marker.includes("спорт"))) return "sport";
  if (normalized.some((marker) => marker.includes("academy") || marker.includes("академ"))) return "academy";
  if (normalized.some((marker) => marker === "ра" || marker === "ra" || marker.includes("летопаделра") || marker.includes("padelra"))) return "ra";
  return null;
};

const PLAN_CATEGORIES = {
  friendship: ["open_game", "tournament"],
  // «Дружба 2 часа» carries one event a day, exactly like «Дружба»: a game of
  // 60/90/120 minutes or a «Время на друзей» event. Both categories consume that
  // single daily seat, so a second game — even a second 60-minute one — is refused.
  friendship_two_hours: ["open_game", "tournament"],
  kotelniki_friendship: [],
  network_friendship: [],
  piter_friendship: [],
  sport: ["open_game", "tournament"],
  academy: ["open_game", "group_training"],
  ra: ["open_game", "group_training", "tournament"],
};
const MANAGED_PLAN_KEYS = new Set([
  "kotelniki_friendship",
  "piter_friendship",
]);

const resolveLimitMode = (planKey, serviceDate) => {
  if (!planKey) return "event";
  // Owner decision 2026-09-30: the two-hour plan gives ONE event a day, so it keeps
  // the same daily seat as «Дружба» instead of a per-event operation.
  return serviceDate >= SHARED_LIMIT_FROM ? "shared_day" : "category_day";
};

const buildOperationKey = (ctx) => {
  if (ctx.managedEnforcement?.enabled === true) {
    return [
      ctx.managedEnforcement.environment === "DEV" ? "managed-dev" : "managed",
      ctx.tenantKey,
      ctx.clientSubscriptionId,
      ctx.exerciseId,
      ctx.managedAction,
    ].join(":");
  }
  const dailyKey = `${ctx.tenantKey}:${ctx.clientSubscriptionId}:${ctx.serviceDate}`;
  if (ctx.limitMode === "shared_day") return dailyKey;
  if (ctx.limitMode === "category_day") return `${dailyKey}:${ctx.category}`;
  return `${dailyKey}:${ctx.exerciseId}`;
};

const numericId = (value) => {
  if (isObj(value)) return Number(value.id ?? value.uuid ?? value.value);
  return Number(value);
};
const markerName = (value) => (isObj(value) ? toStr(value.name || value.title || value.label) : toStr(value));

const managedExternalEventTypeId = (value) => {
  const exercise = isObj(value?.exercise) ? value.exercise : value;
  if (!isObj(exercise)) return null;
  const type = exercise.type || exercise.exerciseType || exercise.serviceType || value?.exerciseType;
  const direction = exercise.direction || exercise.exerciseDirection || value?.exerciseDirection;
  const typeId = numericId(type ?? exercise.typeId ?? value?.exerciseTypeId);
  const directionId = numericId(direction ?? exercise.directionId ?? value?.exerciseDirectionId);
  if (!Number.isInteger(directionId) || directionId <= 0 || !Number.isInteger(typeId) || typeId <= 0) {
    return null;
  }
  return `viva:direction:${directionId}:type:${typeId}`;
};

const resolveCategory = (value) => {
  const exercise = isObj(value?.exercise) ? value.exercise : value;
  if (!isObj(exercise)) return null;
  const type = exercise.type || exercise.exerciseType || exercise.serviceType || value?.exerciseType;
  const direction = exercise.direction || exercise.exerciseDirection || value?.exerciseDirection;
  const typeId = numericId(type ?? exercise.typeId ?? value?.exerciseTypeId);
  const directionId = numericId(direction ?? exercise.directionId ?? value?.exerciseDirectionId);
  if (typeId === 2349 && directionId === 6181) return "open_game";
  if (typeId === 2349 && directionId === 6306) return "tournament";
  if (typeId === 2349 && directionId === 6307) return "group_training";
  // The club directions are listed explicitly, like the PRO-training exclusion: direction
  // 6180 «Топократы игра» must keep resolving to `open_game` and 6233 «Топократы тренировка»
  // to `group_training` even if a Viva rename drops the «игра»/«тренировка» token from the
  // label. The shared exercise type 2349 of «Атланты» (direction 6152) is deliberately not
  // added: only the club direction ids are pinned.
  if ([1613].includes(typeId) || [4588, 6180].includes(directionId)) return "open_game";
  if ([839, 1013].includes(typeId) || [2617, 3284, 4769].includes(directionId)) return "tournament";
  if ([605, 847, 963, 1208].includes(typeId) || [6233].includes(directionId)) return "group_training";
  const markers = [markerName(type), markerName(direction), exercise.name, exercise.title]
    .map(normalizeMarker)
    .filter(Boolean);
  if (markers.some((item) => /турнир|tournament|американо|americano|мексикано|mexicano/.test(item))) return "tournament";
  if (markers.some((item) => /трен|training|coach|групп|group|игратренер/.test(item))) return "group_training";
  if (markers.some((item) => /свояигра|открытаяигра|opengame|сплит|split|игра|game/.test(item))) return "open_game";
  return null;
};

function normalizeServiceDateMoscow(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const parts = /^(\d{4})-(\d{2})-(\d{2})(?:[T ]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.\d{1,6})?)?(Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/.exec(text);
  if (!parts) return null;
  const calendar = new Date(`${parts[1]}-${parts[2]}-${parts[3]}T00:00:00Z`);
  if (!Number.isFinite(calendar.getTime()) || calendar.toISOString().slice(0, 10) !== text.slice(0, 10)) return null;
  if (!parts[4] || !parts[7]) return text.slice(0, 10); // Viva local calendar/time is Moscow.
  const instant = new Date(text.replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1'));
  if (!Number.isFinite(instant.getTime())) return null;
  const formatted = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(instant);
  const part = type => formatted.find(row => row.type === type)?.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}
const eventDate = (value) => {
  if (!isObj(value)) return normalizeServiceDateMoscow(value);
  for (const key of [
    "date", "bookingDate", "exerciseDate", "serviceDate", "visitDate", "startsAt", "startAt", "timeFrom", "fromTime",
  ]) {
    const normalized = normalizeServiceDateMoscow(value[key]);
    if (normalized) return normalized;
  }
  for (const key of ["exercise", "event", "tournament"]) {
    const nested = eventDate(value[key]);
    if (nested) return nested;
  }
  return null;
};

const finiteDate = (value) => {
  const date = new Date(String(value || ""));
  return Number.isFinite(date.getTime()) ? date : null;
};

const eventStartsAt = (exercise) => {
  if (!isObj(exercise)) return null;
  for (const value of [exercise.timeFrom, exercise.startsAt, exercise.startAt, exercise.fromTime]) {
    const date = finiteDate(value);
    if (date) return date.toISOString();
  }
  return null;
};

const eventDurationMinutes = (exercise) => {
  if (!isObj(exercise)) return null;
  const explicit = Number(exercise.durationMinutes ?? exercise.duration);
  if (Number.isInteger(explicit) && explicit > 0 && explicit <= 1440) return explicit;
  const from = finiteDate(exercise.timeFrom || exercise.startsAt || exercise.startAt);
  const to = finiteDate(exercise.timeTo || exercise.endsAt || exercise.endAt);
  if (from && to) {
    const minutes = Math.round((to.getTime() - from.getTime()) / 60000);
    if (minutes > 0 && minutes <= 1440) return minutes;
  }
  const parseClock = (value) => {
    const match = String(value || "").match(/(?:^|T)(\d{1,2}):(\d{2})/);
    if (!match) return null;
    return Number(match[1]) * 60 + Number(match[2]);
  };
  const startMinutes = parseClock(exercise.timeFrom || exercise.startsAt);
  const endMinutes = parseClock(exercise.timeTo || exercise.endsAt);
  if (startMinutes === null || endMinutes === null) return null;
  const minutes = endMinutes > startMinutes
    ? endMinutes - startMinutes
    : endMinutes + 1440 - startMinutes;
  return minutes > 0 && minutes <= 1440 ? minutes : null;
};

const exerciseStationId = (exercise) => toStr(
  exercise?.studio?.id || exercise?.studioId || exercise?.station?.id || exercise?.stationId,
);
const exerciseRoomId = (exercise) => toStr(
  exercise?.room?.id || exercise?.roomId || exercise?.court?.id || exercise?.courtId,
);

const precreateRecoveryTarget = (ctx) => {
  const startsAt = finiteDate(ctx.managedTarget?.startsAt);
  const durationMinutes = Number(ctx.managedTarget?.durationMinutes);
  const target = {
    placeholderExerciseId: toStr(ctx.exerciseId),
    actorClientId: toStr(ctx.actorClientId),
    clientSubscriptionId: toStr(ctx.clientSubscriptionId),
    subscriptionInstanceId: toStr(ctx.managedRuntime?.subscriptionInstanceId),
    policyDigest: toStr(ctx.managedRuntime?.policyDigest),
    stationId: toStr(ctx.managedTarget?.stationId),
    roomId: toStr(ctx.managedTarget?.roomId),
    category: toStr(ctx.category),
    externalEventTypeId: toStr(ctx.managedTarget?.externalEventTypeId),
    startsAt: startsAt?.toISOString() || null,
    durationMinutes,
    serviceDate: normalizeDate(ctx.serviceDate),
  };
  if (ctx.caller !== "split_create_preflight" || ctx.managedAction !== "CREATE_GAME"
    || !target.placeholderExerciseId?.startsWith("split-create:")
    || !target.actorClientId || !target.clientSubscriptionId
    || !target.subscriptionInstanceId || !target.policyDigest
    || !target.stationId || !target.roomId || target.category !== "open_game"
    || !target.externalEventTypeId || !target.startsAt || !target.serviceDate
    || !Number.isInteger(durationMinutes) || durationMinutes < 1) return null;
  return target;
};

const exactPrecreateRecoveryTarget = (actual, expected) => isObj(actual) && isObj(expected)
  && Object.keys(expected).every((key) => actual[key] === expected[key])
  && Object.keys(actual).length === Object.keys(expected).length;

const exerciseMatchesPrecreateRecovery = (exercise, target) => {
  const exerciseId = toStr(exercise?.id || exercise?.exerciseId || exercise?.uuid);
  return Boolean(exerciseId && !exerciseId.startsWith("split-create:")
    && normalizeId(exerciseStationId(exercise)) === normalizeId(target.stationId)
    && normalizeId(exerciseRoomId(exercise)) === normalizeId(target.roomId)
    && resolveCategory(exercise) === target.category
    && managedExternalEventTypeId(exercise) === target.externalEventTypeId
    && eventStartsAt(exercise) === target.startsAt
    && eventDurationMinutes(exercise) === target.durationMinutes
    && eventDate(exercise) === target.serviceDate
    && findOwnedSubscriptions(exercise, target.clientSubscriptionId).length === 1);
};

const managedActionForTarget = (ctx) => {
  if (["CREATE_GAME", "JOIN_GAME"].includes(ctx.managedAction)) return ctx.managedAction;
  if (ctx.category === "group_training") return "BOOK_GROUP_TRAINING";
  if (ctx.category === "tournament") return "BOOK_TOURNAMENT";
  return null;
};

const managedTargetCategory = (category) => ({
  open_game: "GAME",
  group_training: "GROUP_TRAINING",
  tournament: "TOURNAMENT",
}[category] || null);

const bookingExercise = (value) => (isObj(value?.exercise) ? value.exercise : null);
const bookingId = (value) => toStr(value?.id || value?.bookingId || value?.uuid);
const bookingExerciseId = (value) => {
  const exercise = bookingExercise(value);
  return toStr(exercise?.id || exercise?.uuid || value?.exerciseId || value?.vivaExerciseId || value?.eventId);
};
const bookingSubscriptionId = (value) => {
  const subscription = isObj(value?.subscription)
    ? value.subscription
    : isObj(value?.clientSubscription)
      ? value.clientSubscription
      : null;
  return toStr(
    value?.clientSubscriptionId
    || value?.subscriptionId
    || value?.clientSubId
    || subscription?.clientSubscriptionId
    || subscription?.subscriptionId
    || subscription?.id
    || subscription?.uuid,
  );
};
const bookingClientId = (value) => toStr(
  value?.clientId
  || value?.client?.id
  || value?.client?.clientId
  || value?.playerId
  || value?.userId,
);
const isSubscriptionBooking = (value) => {
  const paymentType = String(value?.paymentType || value?.paymentMethod || "").trim().toUpperCase();
  return paymentType === "SUBSCRIPTION" || Boolean(bookingSubscriptionId(value));
};
const isInactiveBooking = (value) => {
  if (!isObj(value)) return true;
  const exercise = bookingExercise(value);
  if (
    value.isCancelled === true
    || value.cancelled === true
    || value.canceled === true
    || value.archived === true
    || toStr(value.cancellationDate)
    || toStr(value.cancelledAt)
    || exercise?.isCancelled === true
    || exercise?.cancelled === true
    || exercise?.canceled === true
    || exercise?.archived === true
  ) return true;
  const statuses = [
    value.status,
    value.state,
    value.bookingStatus,
    value.cancellationReason,
    exercise?.status,
    exercise?.state,
    value.transactionStatus?.transactionStatus,
    value.transactionStatus?.cardPaymentStatus?.status,
    value.transactionStatus?.cardPaymentStatus?.originalStatus,
  ];
  return statuses.some((status) => /CANCEL|DECLIN|FAIL|ERROR|EXPIRE|REFUND|REJECT|VOID|ARCHIVE|REMOV/i.test(String(status || "")));
};

// Payment failure, refund, archive and a cancelled exercise do not attest booking cancellation.
const isExplicitlyCancelledBooking = (booking) => {
  const statuses = [booking?.status, booking?.state, booking?.bookingStatus]
    .map((status) => String(status || "").trim().toUpperCase());
  if (statuses.some((status) => ["ACTIVE", "CONFIRMED", "BOOKED", "PENDING", "RESERVED"].includes(status))) return false;
  return booking?.isCancelled === true || booking?.cancelled === true || booking?.canceled === true
    || statuses.some((status) => ["CANCELLED", "CANCELED"].includes(status));
};

const ownerConfirmationOperationMatches = (ctx, operation, booking) => (
  operation?.tenantKey === ctx.tenantKey && operation?.actorClientId === ctx.actorClientId
  && normalizeId(operation?.exerciseId) === normalizeId(ctx.exerciseId)
  && normalizeId(operation?.clientSubscriptionId) === normalizeId(ctx.clientSubscriptionId)
  && operation?.serviceDate === ctx.serviceDate
  && normalizeId(operation?.bookingId || operation?.upstreamBookingId) === normalizeId(bookingId(booking))
);

const recordOwnerConfirmation = (ctx, booking, observedAt) => {
  delete ctx.ownerBookingReadback;
  if (bookingId(booking) && !isInactiveBooking(booking)
    && (!ctx.immediateBookingId || normalizeId(ctx.immediateBookingId) === normalizeId(bookingId(booking)))
    && normalizeId(bookingClientId(booking)) === normalizeId(ctx.actorClientId)
    && normalizeId(bookingExerciseId(booking)) === normalizeId(ctx.exerciseId)
    && normalizeId(bookingSubscriptionId(booking)) === normalizeId(ctx.clientSubscriptionId)) {
    recordOwnerReadback(ctx, "CONFIRMED", bookingId(booking), observedAt || null);
  }
};

const mergeBookings = (activePayload, historyPayload) => {
  const byId = new Map();
  const withoutId = [];
  [...extractItems(activePayload), ...extractItems(historyPayload)].forEach((booking) => {
    if (!isObj(booking)) return;
    const id = bookingId(booking);
    if (!id) {
      withoutId.push(booking);
      return;
    }
    const previous = byId.get(id);
    byId.set(id, previous ? { ...previous, ...booking } : booking);
  });
  return [...byId.values(), ...withoutId];
};

const eventSummary = (booking) => {
  const exercise = bookingExercise(booking) || {};
  const studio = isObj(exercise.studio) ? exercise.studio : isObj(booking.studio) ? booking.studio : {};
  const from = toStr(exercise.timeFrom || booking.timeFrom || booking.fromTime);
  const to = toStr(exercise.timeTo || booking.timeTo || booking.toTime);
  return {
    bookingId: bookingId(booking),
    exerciseId: bookingExerciseId(booking),
    title: toStr(exercise.name || exercise.title || booking.serviceName || booking.title || booking.name) || "событие",
    date: eventDate(booking),
    timeFrom: from,
    timeTo: to,
    timeLabel: [from?.match(/\d{2}:\d{2}/)?.[0], to?.match(/\d{2}:\d{2}/)?.[0]].filter(Boolean).join("–"),
    studioName: toStr(studio.name || booking.studioName || booking.stationName),
    category: resolveCategory(booking),
  };
};

const cancelledBookingRef = (booking) => ({
  bookingId: bookingId(booking),
  exerciseId: bookingExerciseId(booking),
});

const operationHasConfirmedCancellation = (operation, cancelledBookings) => {
  if (!isObj(operation)) return false;
  const operationBookingId = normalizeId(operation.bookingId || operation.upstreamBookingId);
  const operationExerciseId = normalizeId(operation.exerciseId);
  return asArray(cancelledBookings).some((booking) => {
    if (!isObj(booking)) return false;
    const cancelledBookingId = normalizeId(booking.bookingId);
    const cancelledExerciseId = normalizeId(booking.exerciseId);
    if (operationBookingId) return Boolean(cancelledBookingId === operationBookingId);
    return Boolean(operationExerciseId && cancelledExerciseId === operationExerciseId);
  });
};

// mongodb4 collection operations return the driver's flat result, not a
// recursive envelope. No coercion, upsert, partial ACK, or diagnostic counts.
const mongoMatched = (value) => {
  const keys = ["acknowledged", "matchedCount", "modifiedCount", "upsertedCount", "upsertedId"];
  if (!isObj(value) || Object.keys(value).length !== keys.length
    || !keys.every((key) => Object.hasOwn(value, key))
    || value.acknowledged !== true || ![0, 1].includes(value.matchedCount)
    || ![0, 1].includes(value.modifiedCount) || value.modifiedCount > value.matchedCount
    || value.upsertedCount !== 0 || value.upsertedId !== null) return null;
  return value.matchedCount;
};
const mongoInserted = (value, expectedId) => isObj(value)
  && Object.keys(value).length === 2 && value.acknowledged === true
  && typeof value.insertedId === "string" && value.insertedId === expectedId;

const prepareOperationFind = (ctx, query = { _id: ctx.operationKey }) => {
  ctx.step = "operation_find";
  msg._subscriptionBooking = ctx;
  msg.payload = query;
  delete msg.error;
  return emit(OUTPUT_MONGO_FIND);
};

const prepareOperationRelease = (ctx, operation) => {
  const nowIso = new Date().toISOString();
  ctx.releaseOperationKey = toStr(operation._id);
  ctx.releasePreviousState = toStr(operation.state);
  ctx.managedEntitlementOperationId = toStr(operation.managedEntitlementOperationId)
    || ctx.managedEntitlementOperationId
    || null;
  ctx.managedSubscriptionInstanceId = toStr(operation.managedSubscriptionInstanceId)
    || ctx.managedSubscriptionInstanceId
    || null;
  return prepareMongoUpdate(ctx, "operation_release", {
    _id: operation._id,
    state: operation.state,
    exerciseId: ctx.exerciseId,
    clientSubscriptionId: ctx.clientSubscriptionId,
    serviceDate: ctx.serviceDate,
    releasedBookingIds: { $ne: ctx.releaseBookingId },
  }, {
    $set: {
      state: "RELEASED",
      releasedAt: nowIso,
      releaseBookingId: ctx.releaseBookingId,
      updatedAt: nowIso,
    },
    $addToSet: { releasedBookingIds: ctx.releaseBookingId },
    $unset: {
      leaseUntil: "",
      pendingUntil: "",
      failure: "",
      failedAt: "",
    },
  });
};

const prepareMongoUpdate = (ctx, step, query, update) => {
  if (ctx.managedCreateBinding) {
    if (step === "operation_reclaim") {
      if (!ctx.quarterReclaim) return finishPending(ctx, "Исходная операция требует сверки", { code: "GAME_CREATE_OWNER_RECLAIM_REQUIRED" });
      // The private gateway proved the immutable rejected outer receipt first.
      // Match the complete old canonical preimage, never just its terminal state.
      query = { ...ctx.quarterReclaim };
      update.$set.managedCreateBinding = ctx.managedCreateBinding;
      Object.assign(update.$unset, { quarterPrecreateAbort: "", managedCreateReleaseProof: "", providerCreateReceipt: "", providerCreateAttemptId: "",
        precreateRecoveryTarget: "", precreatedEntitlementReserved: "", precreateRecoveredAt: "", createAttemptedAt: "", releaseReason: "" });
    } else query = { ...query, managedCreateBinding: ctx.managedCreateBinding };
    if (step === "operation_confirm") query.state = { $in: ["PENDING_CONFIRMATION", "CONFIRMED"] };
    if (["operation_precreated_promote", "operation_confirm"].includes(step)) {
      query.providerCreateReceipt = ctx.providerCreateReceipt;
      query.exerciseId = ctx.exerciseId;
    }
  }
  ctx.step = step;
  msg._subscriptionBooking = ctx;
  msg.payload = [query, update, {}];
  delete msg.error;
  return emit(OUTPUT_MONGO_UPDATE);
};

const preparePreaccept = (ctx) => {
  const now = new Date();
  const isCreatePreflight = ctx.caller === "split_create_preflight";
  return prepareMongoUpdate(ctx, "operation_preaccept", {
    _id: ctx.operationKey,
    operationId: ctx.operationId,
    state: "PREPARED",
    ...(ctx.managedJoinV2 ? { managedJoinV2: ctx.managedJoinV2 } : {}),
    ...(ctx.lk2LegacyJoin === true ? { lk2LegacyJoin: true } : {}),
  }, {
    $set: {
      state: isCreatePreflight ? "PRECREATE_RESERVING" : "PENDING_CONFIRMATION",
      ...(isCreatePreflight ? {
        precreateLeaseUntil: new Date(now.getTime() + PENDING_CONFIRMATION_MS).toISOString(),
      } : {
        upstreamAttemptedAt: now.toISOString(),
        pendingUntil: new Date(now.getTime() + PENDING_CONFIRMATION_MS).toISOString(),
      }),
      updatedAt: now.toISOString(),
    },
    $inc: { attempts: 1 },
    $unset: { leaseUntil: "" },
  });
};

const preparePrecreatedReservationPromotion = (ctx) => {
  const now = new Date();
  return prepareMongoUpdate(ctx, "operation_precreated_promote", {
    _id: ctx.operationKey,
    operationId: ctx.operationId,
    state: "PRECREATE_ATTEMPTING",
    managedEntitlementOperationId: ctx.managedEntitlementOperationId,
    managedSubscriptionInstanceId: ctx.managedRuntime?.subscriptionInstanceId,
  }, {
    $set: {
      state: "PENDING_CONFIRMATION",
      exerciseId: ctx.exerciseId,
      precreatedEntitlementReserved: true,
      managedDecision: ctx.managedDecision,
      upstreamAttemptedAt: now.toISOString(),
      pendingUntil: new Date(now.getTime() + PENDING_CONFIRMATION_MS).toISOString(),
      updatedAt: now.toISOString(),
    },
    $inc: { attempts: 1 },
    $unset: { precreateLeaseUntil: "", leaseUntil: "" },
  });
};

const preparePrecreatedReconciliation = (ctx) => {
  const nowIso = new Date().toISOString();
  return prepareMongoUpdate(ctx, "operation_precreated_reconciliation", {
    _id: ctx.operationKey,
    operationId: ctx.operationId,
    state: { $in: ["PRECREATE_ATTEMPTING", "PENDING_CONFIRMATION"] },
    managedEntitlementOperationId: ctx.managedEntitlementOperationId,
    managedSubscriptionInstanceId: ctx.managedRuntime?.subscriptionInstanceId,
  }, {
    $set: {
      state: "PRECREATE_RECONCILIATION_REQUIRED",
      exerciseId: ctx.exerciseId,
      precreateReconciliationRequiredAt: nowIso,
      precreateReconciliationCode: "MANAGED_SUBSCRIPTION_PREFLIGHT_CREATE_RECONCILIATION_REQUIRED",
      updatedAt: nowIso,
    },
  });
};

const preparePrecreatedAttempt = (ctx) => {
  const nowIso = new Date().toISOString();
  const recoveryTarget = precreateRecoveryTarget(ctx);
  if (!recoveryTarget) {
    return finishPending(ctx, "Нельзя зафиксировать точную цель восстановления до создания игры", {
      code: "MANAGED_SUBSCRIPTION_PREFLIGHT_RECOVERY_TARGET_UNRESOLVED",
    });
  }
  ctx.precreateRecoveryTarget = recoveryTarget;
  return prepareMongoUpdate(ctx, "operation_precreated_attempt", {
    _id: ctx.operationKey,
    operationId: ctx.operationId,
    state: "PRECREATE_RESERVED",
    managedEntitlementOperationId: ctx.managedEntitlementOperationId,
    managedSubscriptionInstanceId: ctx.managedRuntime?.subscriptionInstanceId,
  }, {
    $set: {
      state: "PRECREATE_ATTEMPTING",
      precreateAttemptBoundAt: nowIso,
      ...(ctx.managedCreateBinding ? { providerCreateAttemptId: ctx.quarterAttemptId } : {}),
      precreateRecoveryTarget: recoveryTarget,
      updatedAt: nowIso,
    },
    $unset: { precreateLeaseUntil: "", leaseUntil: "" },
  });
};

const preparePrecreatedRecoveryBind = (ctx, operation, recoveredExerciseId) => {
  const nowIso = new Date().toISOString();
  ctx.exerciseId = recoveredExerciseId;
  ctx.precreatedEntitlementReserved = true;
  return prepareMongoUpdate(ctx, "operation_precreated_recover", {
    _id: operation._id,
    operationId: ctx.operationId,
    state: "PRECREATE_ATTEMPTING",
    exerciseId: operation.exerciseId,
    actorClientId: ctx.actorClientId,
    clientSubscriptionId: ctx.clientSubscriptionId,
    managedEntitlementOperationId: ctx.managedEntitlementOperationId,
    managedSubscriptionInstanceId: ctx.managedRuntime?.subscriptionInstanceId,
    precreateRecoveryTarget: ctx.precreateRecoveryTarget,
  }, {
    $set: {
      exerciseId: recoveredExerciseId,
      precreateRecoveredAt: nowIso,
      updatedAt: nowIso,
    },
  });
};

const precreateRejectionPending = (ctx) => finishPending(ctx,
  "Подтверждённый отказ создания игры ожидает точной сверки резерва", {
    code: "SUBSCRIPTION_OWNER_EVIDENCE_READBACK_REQUIRED",
  });

// This is evidence on the existing booking operation, never a second usage ledger.
// Reconciliation state also makes an older worker fail closed after rollback.
const precreateRejectionBinding = (ctx) => {
  const target = precreateRecoveryTarget({ ...ctx, caller: "split_create_preflight" });
  if (!target || !toStr(ctx.operationKey) || !toStr(ctx.operationId)
    || ctx.tenantKey !== "iSkq6G" || ctx.exerciseId !== `split-create:${ctx.operationId}`
    || ctx.precreatedEntitlementReserved || !toStr(ctx.planKey)) return null;
  return {
    _id: ctx.operationKey,
    operationId: ctx.operationId,
    tenantKey: ctx.tenantKey,
    actorClientId: ctx.actorClientId,
    clientSubscriptionId: ctx.clientSubscriptionId,
    exerciseId: ctx.exerciseId,
    serviceDate: ctx.serviceDate,
    planKey: ctx.planKey,
    managedSubscriptionInstanceId: ctx.managedRuntime.subscriptionInstanceId,
    managedEnvironment: ctx.managedEnforcement?.environment || ctx.managedEnvironment || "PROD",
    "managedDecision.policyDigest": target.policyDigest,
    precreateRecoveryTarget: target,
    precreatedEntitlementReserved: { $in: [null, false] },
    precreateRecoveredAt: { $exists: false },
    bookingId: { $in: [null, ""] },
    upstreamBookingId: { $in: [null, ""] },
  };
};

const preparePrecreateRejectionRead = (ctx) => {
  ctx.step = "operation_precreate_rejection_read";
  msg._subscriptionBooking = ctx;
  msg.payload = { _id: ctx.operationKey, operationId: ctx.operationId,
    tenantKey: ctx.tenantKey, actorClientId: ctx.actorClientId };
  delete msg.error;
  return emit(OUTPUT_MONGO_FIND);
};

const preparePrecreateEntitlementReadback = (ctx) => {
  const config = managedEntitlementConfig();
  if (!validManagedEntitlementConfig(config, ctx)) return precreateRejectionPending(ctx);
  // An expired observation cannot authorize another release or become a new owner proof.
  delete ctx.ownerBookingReadback;
  delete ctx.entitlementReleaseNext;
  delete ctx.entitlementReleaseReason;
  return prepareManagedHttp(ctx, "managed_precreate_entitlement_readback", "POST",
    `${config.apiBase}/internal/subscriptions/entitlements/readback`, {
      operationId: ctx.managedEntitlementOperationId,
      subscriptionInstanceId: ctx.managedSubscriptionInstanceId,
    }, managedEntitlementHeaders(ctx, config));
};

const preparePrecreateRejectionPersist = (ctx) => {
  const binding = precreateRejectionBinding(ctx);
  const proof = managedOwnerEvidence(ctx, "PROVIDER_REJECTED", null);
  const statusCode = Number(ctx.finalFailure?.statusCode);
  if (!binding || !proof.ok || ![400, 401, 403, 404, 405, 410, 415, 422].includes(statusCode)) {
    return precreateRejectionPending(ctx);
  }
  // Store only normalized facts. Neither a signed header nor an actor token is durable evidence.
  const rejection = {
    schemaVersion: 1,
    reason: "PROVIDER_REJECTED",
    operationId: ctx.operationId,
    entitlementOperationId: ctx.managedEntitlementOperationId,
    providerStatusCode: statusCode,
    observedAt: ctx.ownerBookingReadback.observedAt,
    tenantKey: ctx.tenantKey,
    actorClientId: ctx.actorClientId,
    clientSubscriptionId: ctx.clientSubscriptionId,
    subscriptionInstanceId: binding.managedSubscriptionInstanceId,
    placeholderExerciseId: ctx.exerciseId,
    recoveryTarget: binding.precreateRecoveryTarget,
  };
  return prepareMongoUpdate(ctx, "operation_precreate_rejection_persist", {
    ...binding,
    state: "PRECREATE_ATTEMPTING",
    managedEntitlementOperationId: ctx.managedEntitlementOperationId,
    precreateRejection: { $exists: false },
  }, {
    $set: {
      state: "PRECREATE_RECONCILIATION_REQUIRED",
      precreateReconciliationCode: "VIVA_EXERCISE_CREATE_REJECTED",
      precreateRejection: rejection,
      updatedAt: new Date().toISOString(),
    },
  });
};

const exactPrecreateRejection = (ctx, binding, rejection) => {
  const keys = "actorClientId,clientSubscriptionId,entitlementOperationId,observedAt,operationId,placeholderExerciseId,providerStatusCode,reason,recoveryTarget,schemaVersion,subscriptionInstanceId,tenantKey";
  return Boolean(binding && isObj(rejection)
    && Object.keys(rejection).sort().join(",") === keys
    && exactPrecreateRecoveryTarget(rejection.recoveryTarget, binding.precreateRecoveryTarget)
    && rejection.schemaVersion === 1 && rejection.reason === "PROVIDER_REJECTED"
    && rejection.operationId === ctx.operationId && rejection.tenantKey === ctx.tenantKey
    && rejection.actorClientId === ctx.actorClientId && rejection.clientSubscriptionId === ctx.clientSubscriptionId
    && rejection.subscriptionInstanceId === binding.managedSubscriptionInstanceId
    && rejection.placeholderExerciseId === ctx.exerciseId
    && typeof rejection.entitlementOperationId === "string"
    && /^[A-Za-z0-9][A-Za-z0-9._:-]{2,199}$/.test(rejection.entitlementOperationId)
    && (!ctx.managedEntitlementOperationId || ctx.managedEntitlementOperationId === rejection.entitlementOperationId)
    && [400, 401, 403, 404, 405, 410, 415, 422].includes(rejection.providerStatusCode)
    && finiteDate(rejection.observedAt)
    && Date.parse(rejection.observedAt) <= Date.now()
    && finiteDate(rejection.observedAt).toISOString() === rejection.observedAt);
};

const resumePrecreateRejection = (ctx, operation) => {
  const binding = precreateRejectionBinding(ctx);
  const rejection = operation?.precreateRejection;
  const expectedFields = binding && ["_id", "operationId", "tenantKey", "actorClientId",
    "clientSubscriptionId", "exerciseId", "serviceDate", "planKey", "managedSubscriptionInstanceId", "managedEnvironment"];
  if (!ownerEvidenceEnabled() || !binding || !isObj(operation)
    || !exactPrecreateRejection(ctx, binding, rejection)
    || !expectedFields.every((key) => operation[key] === binding[key])
    || !["PRECREATE_RECONCILIATION_REQUIRED", "RELEASED"].includes(operation.state)
    || operation.precreateReconciliationCode !== "VIVA_EXERCISE_CREATE_REJECTED"
    || (operation.state === "RELEASED" && operation.releaseReason !== "VIVA_EXERCISE_CREATE_REJECTED")
    || operation.precreatedEntitlementReserved || operation.precreateRecoveredAt
    || operation.bookingId || operation.upstreamBookingId
    || operation.managedDecision?.policyDigest !== binding["managedDecision.policyDigest"]
    || !exactPrecreateRecoveryTarget(operation.precreateRecoveryTarget, binding.precreateRecoveryTarget)
    || rejection.entitlementOperationId !== operation.managedEntitlementOperationId) {
    return precreateRejectionPending(ctx);
  }
  ctx.managedEntitlementOperationId = rejection.entitlementOperationId;
  ctx.managedSubscriptionInstanceId = rejection.subscriptionInstanceId;
  ctx.caller = "split_create_abort";
  ctx.durablePrecreateRejection = rejection;
  ctx.finalFailure = { statusCode: rejection.providerStatusCode,
    message: "Viva отклонила создание игры", rawCode: "VIVA_EXERCISE_CREATE_REJECTED" };
  if (operation.state === "RELEASED") {
    // Exact local terminal acknowledgement is a read-only result, not authority for a new proof.
    return finishError(ctx, rejection.providerStatusCode, ctx.finalFailure.message,
      { code: ctx.finalFailure.rawCode });
  }
  if (Date.now() - Date.parse(rejection.observedAt) > 60_000) {
    return preparePrecreateEntitlementReadback(ctx);
  }
  recordOwnerReadback(ctx, "PROVIDER_REJECTED", null, rejection.observedAt);
  if (!managedOwnerEvidence(ctx, "PROVIDER_REJECTED", null).ok) return precreateRejectionPending(ctx);
  ctx.entitlementReleaseNext = "precreate_abort";
  return prepareManagedEntitlementRelease(ctx, "PROVIDER_REJECTED");
};

const preparePrecreateAbortUpdate = (ctx) => {
  const nowIso = new Date().toISOString();
  const binding = ctx.durablePrecreateRejection ? precreateRejectionBinding(ctx) : null;
  if (ctx.durablePrecreateRejection && !binding) return precreateRejectionPending(ctx);
  if (ctx.managedCreateBinding && !ctx.quarterReleaseProof) return precreateRejectionPending(ctx);
  return prepareMongoUpdate(ctx, "operation_precreate_abort", {
    ...(binding || {}),
    _id: ctx.operationKey,
    operationId: ctx.operationId,
    state: ctx.durablePrecreateRejection ? "PRECREATE_RECONCILIATION_REQUIRED" : "PRECREATE_ATTEMPTING",
    managedEntitlementOperationId: ctx.managedEntitlementOperationId,
    ...(ctx.durablePrecreateRejection ? {
      precreateReconciliationCode: "VIVA_EXERCISE_CREATE_REJECTED",
      precreateRejection: ctx.durablePrecreateRejection,
    } : {}),
  }, {
    $set: {
      state: "RELEASED",
      releaseReason: "VIVA_EXERCISE_CREATE_REJECTED",
      ...(ctx.managedCreateBinding ? { managedCreateReleaseProof: ctx.quarterReleaseProof } : {}),
      releasedAt: nowIso,
      updatedAt: nowIso,
    },
    $unset: { precreateLeaseUntil: "", leaseUntil: "" },
  });
};

const prepareOperationReclaim = (ctx, operation, now = new Date()) => prepareMongoUpdate(ctx, "operation_reclaim", {
  _id: ctx.operationKey,
  operationId: operation.operationId ?? null,
  state: operation.state,
}, {
  $set: {
    operationId: ctx.operationId,
    actorClientId: ctx.actorClientId,
    exerciseId: ctx.exerciseId,
    category: ctx.category,
    planKey: ctx.planKey || null,
    limitMode: ctx.limitMode,
    managedEnvironment: ctx.managedEnforcement?.environment || null,
    managedDecision: ctx.managedDecision || null,
    ...(ctx.managedJoinV2 ? { managedJoinV2: ctx.managedJoinV2 } : {}),
    ...(ctx.lk2LegacyJoin === true ? { lk2LegacyJoin: true } : {}),
    activationState: ctx.managedActivationRequired ? "PENDING" : "NOT_REQUIRED",
    state: "PREPARED",
    attempts: 0,
    leaseUntil: new Date(now.getTime() + PREPARED_LEASE_MS).toISOString(),
    updatedAt: now.toISOString(),
  },
  $unset: {
    ...(!ctx.managedJoinV2 ? { managedJoinV2: "" } : {}),
    ...(ctx.lk2LegacyJoin !== true ? { lk2LegacyJoin: "" } : {}),
    bookingId: "",
    confirmedAt: "",
    pendingUntil: "",
    failure: "",
    failedAt: "",
    correlationId: "",
    acceptedAt: "",
    upstreamBookingId: "",
    releaseBookingId: "",
    releasedAt: "",
    managedEntitlementOperationId: "",
    managedSubscriptionInstanceId: "",
    managedEntitlementState: "",
    managedEntitlementConfirmedAt: "",
    managedSelfLeaveCancellation: "",
    managedSelfLeaveReceipt: "",
    precreateRejection: "",
    precreateReconciliationCode: "",
  },
});

const prepareExpiredPendingRelease = (ctx, operation) => {
  const nowIso = new Date().toISOString();
  ctx.expiredPendingOperation = operation;
  return prepareMongoUpdate(ctx, "operation_expired_pending_release", {
    _id: operation._id,
    operationId: operation.operationId,
    state: "PENDING_CONFIRMATION",
    pendingUntil: operation.pendingUntil,
    $and: [
      { $or: [{ bookingId: { $exists: false } }, { bookingId: null }, { bookingId: "" }] },
      { $or: [{ upstreamBookingId: { $exists: false } }, { upstreamBookingId: null }, { upstreamBookingId: "" }] },
    ],
  }, {
    $set: {
      state: "RELEASED",
      releasedAt: nowIso,
      updatedAt: nowIso,
      reconciliation: {
        source: "expired_pending_viva_readback",
        decision: "SAFE_TO_RELEASE",
        reconciledAt: nowIso,
      },
    },
    $unset: { pendingUntil: "", leaseUntil: "" },
  });
};

const prepareExpiredPendingReconciliation = (ctx, operation) => {
  ctx.expiredPendingOperation = operation;
  return prepareAdminGet(
    ctx,
    "expired_pending_reconciliation",
    `/api/v1/exercises/${encodeURIComponent(ctx.exerciseId)}/bookings?showCancelled=true&size=200`,
  );
};

const prepareConfirmedUpdate = (ctx, booking, operation = null) => {
  delete ctx.ownerBookingReadback;
  if (ctx.step === "confirmation_bookings" || ownerConfirmationOperationMatches(ctx, operation, booking)) {
    recordOwnerConfirmation(ctx, booking, ctx.step === "confirmation_bookings"
      ? new Date().toISOString() : ctx.bookingsObservedAt);
  }
  // Refuse before rewriting the stored booking: otherwise the next retry could attest the rewrite.
  if (ctx.managedEntitlementOperationId) {
    const proof = managedOwnerEvidence(ctx, "CONFIRMED", bookingId(booking) || ctx.immediateBookingId || null);
    if (!proof.ok) return finishPending(ctx, "Подтверждение льготы требует доказательства владельца", { code: proof.code });
  }
  const nowIso = new Date().toISOString();
  ctx.confirmedBookingId = bookingId(booking) || ctx.immediateBookingId || null;
  ctx.confirmedSpot = Number(booking?.spot) || ctx.spot || null;
  return prepareMongoUpdate(ctx, "operation_confirm", {
    _id: ctx.operationKey,
    operationId: ctx.operationId,
    ...(ctx.managedJoinV2 ? { managedJoinV2: ctx.managedJoinV2,
      managedEntitlementOperationId: ctx.managedEntitlementOperationId,
      ...(ctx.managedJoinV2RecoveryOperation ? {
        state: ctx.managedJoinV2RecoveryOperation.state,
        managedJoinV2Recovery: ctx.managedJoinV2RecoveryOperation.managedJoinV2Recovery,
        ...(ctx.managedJoinV2RecoveryOperation.bookingId ? { bookingId: ctx.managedJoinV2RecoveryOperation.bookingId } : {}),
      } : { state: "PENDING_CONFIRMATION" }) } : {}),
  }, {
    $set: {
      state: "CONFIRMED",
      bookingId: ctx.confirmedBookingId,
      exerciseId: ctx.exerciseId,
      confirmedAt: nowIso,
      updatedAt: nowIso,
    },
    $unset: { pendingUntil: "", failure: "" },
  });
};

const prepareActivationConfirmedUpdate = (ctx, activation) => {
  const nowIso = new Date().toISOString();
  return prepareMongoUpdate(ctx, "operation_activation_confirm", {
    _id: ctx.operationKey,
    operationId: ctx.activationOperationId || ctx.operationId,
    state: "CONFIRMED",
    activationState: "PENDING",
    ...(ctx.managedJoinV2 ? { managedJoinV2: ctx.managedJoinV2, managedEntitlementOperationId: ctx.managedEntitlementOperationId } : {}),
    ...(ctx.managedJoinV2RecoveryOperation ? { managedJoinV2Recovery: ctx.managedJoinV2RecoveryOperation.managedJoinV2Recovery } : {}),
  }, {
    $set: {
      activationState: "CONFIRMED",
      activationOutcome: activation.outcome,
      activationRevision: activation.revision,
      activationConfirmedAt: nowIso,
      updatedAt: nowIso,
    },
  });
};

const prepareFailedUpdate = (ctx, statusCode, message, rawCode) => {
  if (ctx.precreatedEntitlementReserved === true) {
    return preparePrecreatedReconciliation(ctx);
  }
  const nowIso = new Date().toISOString();
  ctx.finalFailure = { statusCode, message, rawCode: rawCode || null };
  return prepareMongoUpdate(ctx, "operation_fail", {
    _id: ctx.operationKey,
    operationId: ctx.operationId,
  }, {
    $set: {
      state: "FAILED",
      failure: ctx.finalFailure,
      failedAt: nowIso,
      updatedAt: nowIso,
    },
    $unset: { pendingUntil: "" },
  });
};

const extractCorrelationId = (value) => {
  if (!isObj(value)) return null;
  return toStr(value.correlationId || value.requestId || value.operationId)
    || extractCorrelationId(value.data)
    || extractCorrelationId(value.payload);
};

const serviceTokenAvailable = () => {
  try {
    return Boolean(toStr(global.get("vivacrm_access_token")));
  } catch {
    return false;
  }
};

const prepareBookingCreate = (ctx) => {
  if (ctx.managedCreateBinding && (ctx.quarterRecoveryOnly || !ctx.providerCreateReceipt
    || !managedJoinV2SignerReady() || !validEntitlementDecision(ctx, ctx.managedDecision)
    || ctx.managedDecision?.money?.finalPriceMinor !== 0 || ctx.managedDecision?.usageUnits !== 1
    || !serviceTokenAvailable())) {
    return finishPending(ctx, "Создание требует сверки исходной операции", { code: "GAME_CREATE_OWNER_BOOKING_NOT_DISPATCHED" });
  }
  if (ctx.trainingRegistration && (typeof trainingLease !== "function" || !trainingLease(ctx)
    || ctx.trainingRegistration.recoveryOnly || ctx.trainingWriteAllowed !== true
    || ctx.managedEnforcement?.enabled !== false || ctx.lk1 || ctx.managedEntitlementOperationId)) {
    return finishPending(ctx, "Запись на тренировку требует сверки", { code: "TRAINING_REGISTRATION_RECONCILIATION_REQUIRED" });
  }

  if (ctx.managedJoinV2RecoveryOnly || ctx.managedJoinV2RecoveryOperation) return managedJoinV2Pending(ctx);
  if (ctx.lk2LegacyJoin === true && ctx.managedEnforcement?.enabled === true) return managedJoinV2Pending(ctx);
  if (ctx.managedJoinV2 && (!managedJoinV2MatchesRuntime(ctx) || !managedJoinV2SignerReady()
    || !toStr(ctx.managedEntitlementOperationId) || !validEntitlementDecision(ctx, ctx.managedDecision)
    || ctx.managedDecision.money.finalPriceMinor !== 0 || !managedJoinV2Positive(ctx.managedDecision.usageUnits))) {
    return managedJoinV2Pending(ctx);
  }
  if (ctx.managedEnforcement?.enabled === true) {
    const runtimeConfig = readManagedRuntimeApiConfig();
    const environmentGate = managedEnvironmentAllowsSubscription(ctx.clientSubscriptionId);
    const expectedEnvironment = ctx.managedEnforcement.environment || ctx.managedEnvironment;
    if (!runtimeConfig.ok
      || !environmentGate.ok
      || environmentGate.allowed !== true
      || runtimeConfig.environment !== expectedEnvironment
      || environmentGate.environment !== expectedEnvironment) {
      return finishPending(ctx, "Конфигурация DEV/PROD изменилась после резерва; запись Viva не отправлена", {
        code: runtimeConfig.code
          || environmentGate.code
          || "MANAGED_SUBSCRIPTION_ENVIRONMENT_CHANGED_BEFORE_WRITE",
      });
    }
  }
  let serviceToken = null;
  try {
    serviceToken = toStr(global.get("vivacrm_access_token"));
  } catch {
    serviceToken = null;
  }
  if (!serviceToken) {
    if (ctx.managedEntitlementOperationId) {
      ctx.finalFailure = {
        statusCode: 503,
        message: "Сервисный токен Viva временно недоступен",
        rawCode: "VIVA_SERVICE_TOKEN_UNAVAILABLE",
      };
      ctx.entitlementReleaseNext = "persist_failure";
      return prepareManagedEntitlementRelease(ctx, "PROVIDER_REJECTED");
    }
    return prepareFailedUpdate(ctx, 503, "Сервисный токен Viva временно недоступен", "VIVA_SERVICE_TOKEN_UNAVAILABLE");
  }
  const payload = {
    clientId: ctx.actorClientId,
    phone: ctx.actorPhone ? `+${ctx.actorPhone}` : undefined,
    paymentType: "SUBSCRIPTION",
    clientSubscriptionId: ctx.clientSubscriptionId,
    customFields: [],
  };
  if (ctx.spot) payload.spot = ctx.spot;
  const subscriptionVisitCount = Math.floor(Number(ctx.subscriptionVisitCount));
  if (ctx.caller === "split" && subscriptionVisitCount >= 1 && subscriptionVisitCount <= 2) {
    payload.count = subscriptionVisitCount;
  }
  const adminVersion = ctx.caller === "split" ? "v1" : "v2";
  return prepareHttp(
    ctx,
    "booking_create",
    "POST",
    `${VIVA_API_BASE}/api/${adminVersion}/exercises/${encodeURIComponent(ctx.exerciseId)}/bookings`,
    payload,
    {
      Authorization: `Bearer ${serviceToken}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
  );
};

const prepareManagedPolicyEvaluation = (ctx, step) => {
  ctx.step = step;
  const evaluatedAt = new Date().toISOString();
  const policyInstance = ctx.managedActivationRequired
    ? projectedFirstUseInstance(
      ctx.managedRuntime.instance,
      ctx.managedRuntime.policy.lifecycle,
      evaluatedAt,
    )
    : ctx.managedRuntime.instance;
  if (!policyInstance) {
    if (step === "managed_policy_recheck_decision") {
      return prepareFailedUpdate(
        ctx,
        409,
        "Нельзя безопасно рассчитать период первой активации",
        "SUBSCRIPTION_ACTIVATION_RANGE_INVALID",
      );
    }
    return finishError(ctx, 409, "Нельзя безопасно рассчитать период первой активации", {
      code: "SUBSCRIPTION_ACTIVATION_RANGE_INVALID",
    });
  }
  msg._subscriptionBooking = ctx;
  msg._managedSubscriptionPolicyInput = {
    evaluatedAt,
    action: ctx.managedAction,
    policy: ctx.managedRuntime.policy,
    instance: policyInstance,
    target: ctx.managedTarget,
    usage: {
      activeServiceScope: ctx.managedRuntime.policy.activeServicesLimit?.scope
        || "SUBSCRIPTION_BENEFIT_ONLY",
      dailyBucketLocalDate: ctx.serviceDate,
      activeServices: 0,
      dailyUsed: 0,
      weeklyUsed: 0,
      monthlyUsed: 0,
      futureBookings: 0,
      activeServiceStartsAt: [],
    },
  };
  delete msg.error;
  return emit(OUTPUT_MANAGED_POLICY);
};

// Restrictive SELF-return bridge: no client assertion can replace the durable
// leave proof or canonical usage identity. Only this lane reads the leave ledger.
const managedLeavePending = (ctx, code = "MANAGED_SELF_LEAVE_PENDING") => finishPending(ctx,
  "Возврат посещения требует подтверждения CUP", { code });
const managedLeaveBinding = (ctx) => {
  const { leaveClaimToken, ...binding } = ctx.managedSelfLeave;
  return binding;
};
const managedLeaveEqual = (a, b) => isObj(a) && isObj(b)
  && Object.keys(a).sort().join(",") === Object.keys(b).sort().join(",")
  && Object.keys(a).every(key => a[key] === b[key]);
const managedLeaveRowMatches = (ctx, row) => {
  const b = ctx.managedSelfLeave;
  return isObj(row) && row._id === b.bookingOperationKey && row.operationId === b.bookingOperationId
    && row.tenantKey === b.tenantKey && row.actorClientId === b.actorClientId
    && row.exerciseId === b.exerciseId && row.clientSubscriptionId === b.clientSubscriptionId
    && row.serviceDate === b.serviceDate && row.bookingId === b.bookingId
    && (!row.upstreamBookingId || row.upstreamBookingId === b.bookingId)
    && row.managedEntitlementOperationId === b.entitlementOperationId
    && row.managedSubscriptionInstanceId === b.subscriptionInstanceId
    && row.lk1?.visitJob === undefined && ["CONFIRMED", "RELEASED"].includes(row.state);
};
const managedLeaveReceiptMatches = (ctx, value) => isObj(value)
  && Object.keys(value).sort().join(",") === "compensationState,operationId,operationState,providerBookingId,releaseReason,schemaVersion,subscriptionInstanceId"
  && value.schemaVersion === 1 && value.operationId === ctx.managedSelfLeave.entitlementOperationId
  && value.subscriptionInstanceId === ctx.managedSelfLeave.subscriptionInstanceId
  && value.providerBookingId === ctx.managedSelfLeave.bookingId
  && value.operationState === "COMPENSATED" && value.compensationState === "APPLIED"
  && value.releaseReason === "BOOKING_CANCELLED";
const managedLeaveMarkerMatches = (ctx, marker) => isObj(marker)
  && Object.keys(marker).sort().join(",") === "binding,observedAt,schemaVersion"
  && marker.schemaVersion === 1 && managedLeaveEqual(marker.binding, managedLeaveBinding(ctx))
  && typeof marker.observedAt === "string" && Number.isFinite(Date.parse(marker.observedAt))
  && Date.parse(marker.observedAt) <= Date.now();
const managedLeaveQuery = (ctx, operation) => ({
  _id: operation._id, operationId: operation.operationId, tenantKey: ctx.tenantKey,
  actorClientId: ctx.actorClientId, exerciseId: operation.exerciseId,
  clientSubscriptionId: operation.clientSubscriptionId, serviceDate: operation.serviceDate,
  bookingId: operation.bookingId, state: operation.state,
  upstreamBookingId: operation.upstreamBookingId === undefined ? { $exists: false } : operation.upstreamBookingId,
  managedEntitlementOperationId: operation.managedEntitlementOperationId,
  managedSubscriptionInstanceId: operation.managedSubscriptionInstanceId,
});
const managedLeaveFind = (ctx, step) => {
  ctx.step = step;
  msg._subscriptionBooking = ctx;
  msg.payload = { _id: ctx.managedSelfLeave.leaveOperationKey, tenantKey: ctx.tenantKey,
    operationId: ctx.managedSelfLeave.leaveOperationId, mode: "SELF",
    actorClientId: ctx.actorClientId, targetClientId: ctx.actorClientId };
  delete msg.error;
  return emit(7);
};
const managedLeaveAuthorityMatches = (ctx, row) => {
  const b = ctx.managedSelfLeave;
  return isObj(row) && row._id === b.leaveOperationKey && row.operationId === b.leaveOperationId
    && row.tenantKey === ctx.tenantKey && row.tenantKey === b.tenantKey
    && row.mode === "SELF" && row.actorClientId === ctx.actorClientId && row.actorClientId === b.actorClientId
    && row.targetClientId === ctx.actorClientId && row.gameId === b.gameId
    && row.exerciseId === b.exerciseId && row.clientSubscriptionId === b.clientSubscriptionId
    && row.membershipVersion === b.membershipVersion
    && Array.isArray(row.bookingIds) && row.bookingIds.length === 1 && row.bookingIds[0] === b.bookingId
    && ["VIVA_CONFIRMED", "LK_APPLIED"].includes(row.state)
    && row.localApplyClaimToken === b.leaveClaimToken && Date.parse(row.localApplyLeaseUntil) > Date.now()
    && row.subscriptionReturnState === "RETURN_VERIFIED"
    && row.vivaVerification === "active_absent_history_cancelled"
    && [row.vivaConfirmedAt, row.subscriptionReturnVerifiedAt].every(value => typeof value === "string"
      && Number.isFinite(Date.parse(value)) && Date.parse(value) <= Date.now())
    && row.requestedRefundMethod !== "NONE"
    && Array.isArray(row.subscriptionReturnChecks) && row.subscriptionReturnChecks.length === 1
    && row.subscriptionReturnChecks[0].bookingId === b.bookingId
    && row.subscriptionReturnChecks[0].clientSubscriptionId === b.clientSubscriptionId
    && Number.isSafeInteger(row.subscriptionReturnChecks[0].visitsLeftBefore)
    && row.subscriptionReturnChecks[0].visitsLeftBefore >= 0
    && Number.isSafeInteger(row.subscriptionReturnChecks[0].expectedReturnCount)
    && row.subscriptionReturnChecks[0].expectedReturnCount > 0;
};
const managedLeaveReadback = (ctx) => {
  const config = managedEntitlementConfig();
  if (!validManagedEntitlementConfig(config, ctx)) return managedLeavePending(ctx);
  const url = `${config.apiBase}/internal/subscriptions/entitlements/readback`;
  ctx.managedLeaveReadbackUrl = url;
  return prepareManagedHttp(ctx, "managed_leave_readback", "POST", url, {
    operationId: ctx.managedSelfLeave.entitlementOperationId,
    subscriptionInstanceId: ctx.managedSelfLeave.subscriptionInstanceId,
  }, managedEntitlementHeaders(ctx, config));
};
const managedLeaveFinish = (ctx, operation) => finishReleased(ctx, {
  operationFound: true, managedSelfLeave: managedLeaveBinding(ctx), compensation: operation.managedSelfLeaveReceipt,
});
const managedLeavePersistReceipt = (ctx) => {
  const operation = ctx.releaseOperation;
  if (!managedLeaveRowMatches(ctx, operation) || operation.state !== "CONFIRMED"
    || !managedLeaveMarkerMatches(ctx, operation.managedSelfLeaveCancellation)
    || !managedLeaveReceiptMatches(ctx, ctx.managedLeaveReceipt)) return managedLeavePending(ctx);
  ctx.step = "managed_leave_release_ack";
  msg._subscriptionBooking = ctx;
  msg.payload = [{ ...managedLeaveQuery(ctx, operation), managedSelfLeaveCancellation: operation.managedSelfLeaveCancellation }, {
    $set: { state: "RELEASED", releasedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      releaseBookingId: ctx.releaseBookingId, releaseOperationId: ctx.operationId, releaseSource: "GAME_LEAVE",
      managedSelfLeaveReceipt: ctx.managedLeaveReceipt },
    $addToSet: { releasedBookingIds: ctx.releaseBookingId },
    $unset: { leaseUntil: "", pendingUntil: "", failure: "", failedAt: "" },
  }, {}];
  delete msg.error;
  return emit(OUTPUT_MONGO_UPDATE);
};

const ctx = isObj(msg._subscriptionBooking) ? msg._subscriptionBooking : null;
if (!ctx) {
  return finishError({}, 500, "Контекст серверной записи по абонементу потерян", {
    code: "SUBSCRIPTION_BOOKING_CONTEXT_MISSING",
  });
}

if (ctx.managedCreateBinding !== undefined) {
  if (typeof quarterCreateGateway !== "function") return finishPending(ctx, "Владелец CREATE недоступен", { code: "GAME_CREATE_OWNER_GRAPH_UNAVAILABLE" });
  const quarterResult = quarterCreateGateway(ctx);
  if (quarterResult) return quarterResult;
}
if (ctx.step === "operation_find" && !ctx.managedCreateBinding && Array.isArray(msg.payload)
  && msg.payload.some(row => row?.managedCreateBinding !== undefined)) {
  return finishPending(ctx, "Требуется исходная привязка CREATE", { code: "GAME_CREATE_OWNER_BINDING_REQUIRED" });
}

if (msg.req?.body?.trainingRegistration !== undefined && ctx.trainingRegistration === undefined) {
  // An older prepare node cannot silently erase a restrictive training request.
  ctx.trainingRegistration = { invalidMixedVersion: true };
  return finishPending(ctx, "Версии владельца записи не совпали", { code: "TRAINING_REGISTRATION_OWNER_UNAVAILABLE" });
}
if (ctx.trainingRegistration !== undefined) {
  if (typeof trainingOwnerRoute !== "function") return finishPending(ctx, "Владелец записи на тренировку недоступен", { code: "TRAINING_REGISTRATION_OWNER_UNAVAILABLE" });
  const trainingResult = trainingOwnerRoute(ctx);
  if (trainingResult) return trainingResult;
}
// A persisted training operation cannot be reclaimed/reconfirmed by an ordinary
// unbound HTTP or background caller. Existing rows without this marker are unchanged.
if (ctx.step === "operation_find" && !ctx.trainingRegistration && Array.isArray(msg.payload)
  && msg.payload.some(row => row?.trainingRegistrationBinding !== undefined)) {
  return finishPending(ctx, "Требуется исходная привязка записи на тренировку", { code: "TRAINING_REGISTRATION_BINDING_REQUIRED" });
}

if (ctx.lk2LegacyJoin !== undefined && (ctx.lk2LegacyJoin !== true || ctx.managedJoinV2 !== undefined)) return managedJoinV2Pending(ctx);
if (ctx.managedJoinV2 !== undefined && (!managedJoinV2Request(ctx.managedJoinV2)
  || ctx.action !== "book" || !managedJoinV2SignerReady())) return managedJoinV2Pending(ctx);

if (ctx.step === "managed_precreate_abort" && ctx.caller === "split_create_abort") {
  if (!toStr(ctx.managedEntitlementOperationId)) {
    return finishError(ctx, 409, "Предварительный резерв потерян до освобождения", {
      code: "MANAGED_SUBSCRIPTION_PREFLIGHT_RESERVATION_MISSING",
    });
  }
  if (ownerEvidenceEnabled() && ctx.precreatedEntitlementReserved !== true) {
    return preparePrecreateRejectionPersist(ctx);
  }
  ctx.entitlementReleaseNext = "precreate_abort";
  return prepareManagedEntitlementRelease(ctx, "PROVIDER_REJECTED");
}

if (ctx.step === "operation_precreate_rejection_persist") {
  // A lost acknowledgement may hide a committed CAS. Read its exact immutable result, never
  // retry the persistence with a new observation time or dispatch on an ambiguous acknowledgement.
  return preparePrecreateRejectionRead(ctx);
}

if (ctx.step === "operation_precreate_rejection_read") {
  if (msg.error || !Array.isArray(msg.payload) || msg.payload.length !== 1) {
    return precreateRejectionPending(ctx);
  }
  return resumePrecreateRejection(ctx, msg.payload[0]);
}

if (ctx.step === "managed_precreate_entitlement_readback") {
  // This seven-field canonical read is neither a release command response nor signed evidence.
  // Finalization still CAS-matches the original durable marker and every local ownership field.
  const result = msg.payload;
  const marker = ctx.durablePrecreateRejection;
  const config = managedEntitlementConfig();
  const keys = "compensationState,operationId,operationState,providerBookingId,releaseReason,schemaVersion,subscriptionInstanceId";
  if (msg.error || Number(msg.statusCode) !== 200 || !isObj(result)
    || Object.keys(result).sort().join(",") !== keys
    || !ownerEvidenceEnabled() || !validManagedEntitlementConfig(config, ctx)
    || msg.responseUrl !== `${config.apiBase}/internal/subscriptions/entitlements/readback`
    || !exactPrecreateRejection(ctx, precreateRejectionBinding(ctx), marker)
    || result.schemaVersion !== 1 || result.operationId !== ctx.managedEntitlementOperationId
    || result.operationId !== marker.entitlementOperationId
    || result.subscriptionInstanceId !== ctx.managedSubscriptionInstanceId
    || result.subscriptionInstanceId !== marker.subscriptionInstanceId
    || result.operationState !== "FAILED" || result.compensationState !== "APPLIED"
    || result.releaseReason !== "PROVIDER_REJECTED" || result.providerBookingId !== null) {
    return precreateRejectionPending(ctx);
  }
  if (ctx.managedCreateBinding) ctx.quarterReleaseProof = { schemaVersion: 1, observedAt: new Date().toISOString(), readback: result };
  return preparePrecreateAbortUpdate(ctx);
}

if (ctx.managedSelfLeave && ["profile", "active_bookings", "history_bookings"].includes(ctx.step)) {
  const paths = { profile: `/end-user/api/v1/${ctx.tenantKey}/profile`,
    active_bookings: `/end-user/api/v2/${ctx.tenantKey}/bookings?size=1000`,
    history_bookings: `/end-user/api/v2/${ctx.tenantKey}/bookings/history?includeCanceled=true&size=1000` };
  const baseReadUrl = `${VIVA_API_BASE}${paths[ctx.step]}`;
  const pages = ctx.bookingPages;
  const paged = pages && pages.binding === JSON.stringify([ctx.tenantKey, ctx.actorClientId, ctx.step])
    && pages.actorId === ctx.actorClientId && pages.baseUrl === baseReadUrl
    && Number.isSafeInteger(pages.nextPage) && pages.nextPage > 0 && pages.nextPage < 10;
  const expectedReadUrl = baseReadUrl + (paged ? `&page=${pages.nextPage}` : "");
  if (msg.error || msg.statusCode !== 200 || msg.responseUrl !== expectedReadUrl) {
    return managedLeavePending(ctx, "MANAGED_SELF_LEAVE_PROVIDER_READ_INVALID");
  }
}
if (["managed_leave_authority", "managed_leave_final_authority"].includes(ctx.step)) {
  if (msg.error || !Array.isArray(msg.payload) || msg.payload.length !== 1
    || !managedLeaveAuthorityMatches(ctx, msg.payload[0])) return managedLeavePending(ctx, "MANAGED_SELF_LEAVE_AUTHORITY_MISMATCH");
  if (ctx.step === "managed_leave_final_authority") return managedLeavePersistReceipt(ctx);
  ctx.exerciseId = ctx.managedSelfLeave.exerciseId;
  ctx.clientSubscriptionId = ctx.managedSelfLeave.clientSubscriptionId;
  ctx.serviceDate = ctx.managedSelfLeave.serviceDate;
  ctx.step = "managed_leave_operation";
  msg.payload = { _id: ctx.managedSelfLeave.bookingOperationKey, tenantKey: ctx.tenantKey,
    actorClientId: ctx.actorClientId, operationId: ctx.managedSelfLeave.bookingOperationId };
  delete msg.error;
  return emit(OUTPUT_MONGO_FIND);
}
if (["managed_leave_operation", "managed_leave_release_reread"].includes(ctx.step)) {
  if (msg.error || !Array.isArray(msg.payload) || msg.payload.length !== 1
    || !managedLeaveRowMatches(ctx, msg.payload[0])) return managedLeavePending(ctx, "MANAGED_SELF_LEAVE_OPERATION_MISMATCH");
  const operation = msg.payload[0];
  ctx.releaseOperation = operation;
  ctx.managedEnvironment = operation.managedEnvironment;
  ctx.managedEntitlementOperationId = operation.managedEntitlementOperationId;
  ctx.managedSubscriptionInstanceId = operation.managedSubscriptionInstanceId;
  if (operation.state === "RELEASED") {
    return managedLeaveMarkerMatches(ctx, operation.managedSelfLeaveCancellation)
      && managedLeaveReceiptMatches(ctx, operation.managedSelfLeaveReceipt)
      ? managedLeaveFinish(ctx, operation) : managedLeavePending(ctx);
  }
  if (ctx.step === "managed_leave_release_reread") return managedLeavePending(ctx);
  if (operation.managedSelfLeaveCancellation !== undefined) {
    if (!managedLeaveMarkerMatches(ctx, operation.managedSelfLeaveCancellation)) return managedLeavePending(ctx);
    return managedLeaveReadback(ctx);
  }
  // Aggregate visit balance cannot authorize a new per-booking compensation.
  return managedLeavePending(ctx, "RETURN_ATTRIBUTION_UNVERIFIED");
}
if (ctx.step === "managed_leave_marker_ack") {
  // A lost CAS acknowledgement never supplies authority to issue a release.
  if (msg.error || msg.payload?.acknowledged !== true || msg.payload?.matchedCount !== 1
    || msg.payload?.modifiedCount !== 1) return managedLeavePending(ctx);
  ctx.releaseOperation.managedSelfLeaveCancellation = ctx.managedLeaveMarker;
  return managedLeaveReadback(ctx);
}
if (ctx.step === "managed_leave_readback") {
  const receipt = msg.payload;
  if (msg.error || msg.statusCode !== 200 || msg.responseUrl !== ctx.managedLeaveReadbackUrl
    || !isObj(receipt) || Object.keys(receipt).sort().join(",") !== "compensationState,operationId,operationState,providerBookingId,releaseReason,schemaVersion,subscriptionInstanceId"
    || receipt.schemaVersion !== 1 || receipt.operationId !== ctx.managedSelfLeave.entitlementOperationId
    || receipt.subscriptionInstanceId !== ctx.managedSelfLeave.subscriptionInstanceId
    || receipt.providerBookingId !== ctx.managedSelfLeave.bookingId) return managedLeavePending(ctx);
  if (managedLeaveReceiptMatches(ctx, receipt)) {
    ctx.managedLeaveReceipt = receipt;
    return managedLeaveFind(ctx, "managed_leave_final_authority");
  }
  // Existing markers support APPLIED readback only, never a new release attempt.
  return managedLeavePending(ctx, "RETURN_ATTRIBUTION_UNVERIFIED");
}
if (ctx.step === "managed_leave_release_ack") {
  // Read the exact canonical row even on ambiguous Mongo ACK. Never repeat CUP
  // release to repair a local acknowledgement loss.
  ctx.step = "managed_leave_release_reread";
  msg.payload = { ...managedLeaveQuery(ctx, ctx.releaseOperation), state: { $in: ["CONFIRMED", "RELEASED"] } };
  delete msg.error;
  return emit(OUTPUT_MONGO_FIND);
}

if (ctx.step === "profile") {
  if (!isHttpOk(msg.statusCode)) {
    const profileStatus = Number(msg.statusCode);
    const responseStatus = profileStatus >= 400 && profileStatus < 500 ? profileStatus : 502;
    return finishError(ctx, responseStatus, "Не удалось подтвердить профиль Viva", {
      code: "SUBSCRIPTION_BOOKING_PROFILE_UNAVAILABLE",
    });
  }
  const profile = unwrapRecord(msg.payload);
  ctx.actorClientId = toStr(profile?.id || profile?.clientId);
  ctx.actorPhone = normalizePhone(profile?.phone || profile?.phoneNumber || profile?.mobile);
  if (!ctx.actorClientId || !ctx.actorPhone) {
    return finishError(ctx, 502, "Профиль Viva не содержит устойчивую идентичность", {
      code: "SUBSCRIPTION_BOOKING_PROFILE_INCOMPLETE",
    });
  }
  if (ctx.managedSelfLeave) {
    if (ctx.action !== "release" || ctx.managedSelfLeave.actorClientId !== ctx.actorClientId
      || ctx.managedSelfLeave.tenantKey !== ctx.tenantKey) return managedLeavePending(ctx);
    return managedLeaveFind(ctx, "managed_leave_authority");
  }
  if (ctx.managedJoinV2 || ctx.lk2LegacyJoin === true) {
    ctx.step = "managed_join_owner_recovery_find";
    msg._subscriptionBooking = ctx;
    msg.payload = { tenantKey: ctx.tenantKey, actorClientId: ctx.actorClientId, operationId: ctx.operationId };
    delete msg.error;
    return emit(OUTPUT_MONGO_FIND);
  }
  if (ctx.action === "release") {
    return prepareUserGet(ctx, "active_bookings", `/end-user/api/v2/${ctx.tenantKey}/bookings?size=1000`);
  }
  // The composed HUB has already returned any existing operation before
  // lk1_profile_continue. A fresh request must pass before new usage or booking.
  const split = msg._splitCtx;
  if (ctx.caller === "split" && split?.action === "join" && split.quarterRange) {
    if (ctx.actorPhone !== normalizePhone(split.clientPhone)
      || (split.clientId && split.clientId !== ctx.actorClientId)) {
      return finishError(ctx, 403, "Профиль не соответствует участнику", { code: "GAME_LEVEL_ACTOR_MISMATCH" });
    }
    const origin = typeof env === "undefined" ? null : env.get("LK_GAME_RATINGS_ORIGIN");
    if (!["https://padlhub.su/seliger", "https://lk-reserve.89-108-64-209.sslip.io/seliger"].includes(origin)) {
      return finishError(ctx, 503, "Не удалось проверить уровень игрока", { code: "GAME_LEVEL_UNAVAILABLE" });
    }
    return prepareManagedHttp(ctx, "quarter_rating", "GET", origin + "/lk/games/ratings/me",
      undefined, { Authorization: ctx.authHeader, Accept: "application/json", "Cache-Control": "no-store" });
  }
  if (ctx.caller === "split_create_preflight") {
    return prepareUserGet(
      ctx,
      "prospective_subscriptions",
      `/end-user/api/v1/${ctx.tenantKey}/subscriptions?includeFinished=true&size=1000`,
    );
  }
  return prepareUserGet(
    ctx,
    "exercise",
    `/end-user/api/v1/${ctx.tenantKey}/exercises/${encodeURIComponent(ctx.exerciseId)}`,
  );
}

if (ctx.step === "quarter_rating") {
  const split = msg._splitCtx;
  const items = msg.payload?.items;
  const level = msg.payload?.ok === true && Array.isArray(items) && items.length === 1 ? items[0] : null;
  const unavailable = () => finishError(ctx, 503, "Не удалось проверить уровень игрока", { code: "GAME_LEVEL_UNAVAILABLE" });
  if (msg.error || !isHttpOk(msg.statusCode) || !split?.quarterRange || !level
    || level.clientId !== ctx.actorClientId || level.source !== "CUP_CANONICAL") return unavailable();
  if (level.status === "UNRATED") {
    return finishError(ctx, 403, "Сначала определите уровень", { code: "PLAYER_LEVEL_REQUIRED" });
  }
  const rating = level.ratingNumeric;
  if (level.status !== "RATED" || !Number.isFinite(rating) || rating < 1 || rating > 7) return unavailable();
  const score = Math.round(rating * 100000);
  if (score < split.quarterRange.from || score >= split.quarterRange.until) {
    return finishError(ctx, 403, "Ваш уровень вне диапазона игры", { code: "LEVEL_NOT_ALLOWED" });
  }
  split.quarterChecked = true;
  return prepareUserGet(ctx, "exercise", `/end-user/api/v1/${ctx.tenantKey}/exercises/${encodeURIComponent(ctx.exerciseId)}`);
}

if (ctx.step === "managed_join_owner_recovery_find") {
  if (msg.error || !Array.isArray(msg.payload) || msg.payload.length > 1) return managedJoinV2Pending(ctx);
  const operation = msg.payload[0];
  if (!operation && ctx.managedJoinV2RecoveryOnly === true) return managedJoinV2Pending(ctx);
  if (!operation) return prepareUserGet(ctx, "exercise", `/end-user/api/v1/${ctx.tenantKey}/exercises/${encodeURIComponent(ctx.exerciseId)}`);
  const conflict = () => finishError(ctx, 409, "Привязка операции изменилась", { code: "MANAGED_JOIN_V2_BINDING_CONFLICT" });
  if (!isObj(operation) || operation.kind === "BOOKED_OPERATION_ADMISSION"
    || operation.tenantKey !== ctx.tenantKey || operation.actorClientId !== ctx.actorClientId
    || operation.operationId !== ctx.operationId || operation.exerciseId !== ctx.exerciseId
    || operation.clientSubscriptionId !== ctx.clientSubscriptionId) return conflict();
  if (!ctx.managedJoinV2) {
    if (operation.managedJoinV2 !== undefined || (operation.lk2LegacyJoin !== undefined && operation.lk2LegacyJoin !== true)) return conflict();
    // Original legacy attempts retain existing read/reconciliation behavior; this path never upgrades them.
    return prepareUserGet(ctx, "exercise", `/end-user/api/v1/${ctx.tenantKey}/exercises/${encodeURIComponent(ctx.exerciseId)}`);
  }
  if (!managedJoinV2Request(operation.managedJoinV2)
    || JSON.stringify(managedJoinV2Request(operation.managedJoinV2)) !== JSON.stringify(ctx.managedJoinV2)) return conflict();
  const recovery = operation.managedJoinV2Recovery;
  const expected = ctx.managedJoinV2.entitlement;
  if (!managedJoinV2Keys(recovery, "schemaVersion,runtime,target,enforcement,activationRequired,activationExpectedRevision,freePolicyDigest")
    || recovery.schemaVersion !== 1 || typeof recovery.activationRequired !== "boolean"
    || !managedJoinV2Positive(recovery.activationExpectedRevision)
    || recovery.freePolicyDigest !== expected.expectations.policyDigest
    || recovery.runtime?.subscriptionInstanceId !== expected.subscriptionInstanceId
    || recovery.runtime?.policyDigest !== expected.expectations.policyDigest
    || recovery.runtime?.policy?.policyVersion !== expected.expectations.policyVersion
    || recovery.runtime?.instance?.subscriptionInstanceId !== expected.subscriptionInstanceId
    || recovery.runtime?.instance?.policyVersion !== expected.expectations.policyVersion
    || recovery.runtime?.evidence?.instanceRevision !== recovery.activationExpectedRevision
    || recovery.enforcement?.enabled !== true || recovery.enforcement?.environment !== "PROD"
    || recovery.enforcement?.exactProductId !== PITER_MANAGED_PRODUCT_ID
    || recovery.target?.eventId !== ctx.exerciseId || recovery.target?.category !== "GAME"
    || !isValidDateKey(operation.serviceDate) || !toStr(operation._id)
    || operation.managedSubscriptionInstanceId !== expected.subscriptionInstanceId
    || !managedJoinV2Id(operation.managedEntitlementOperationId)
    || !["PENDING_CONFIRMATION", "CONFIRMED"].includes(operation.state)
    || !["RESERVED", "CONFIRMED"].includes(operation.managedEntitlementState)
    || !["PENDING", "NOT_REQUIRED", "CONFIRMED"].includes(operation.activationState)) return managedJoinV2Pending(ctx);
  ctx.managedRuntime = recovery.runtime; ctx.managedTarget = recovery.target; ctx.managedEnforcement = recovery.enforcement;
  ctx.managedAction = "JOIN_GAME"; ctx.managedActivationRequired = recovery.activationRequired && operation.activationState !== "CONFIRMED";
  ctx.managedActivationExpectedRevision = recovery.activationExpectedRevision;
  ctx.managedJoinV2FreePolicyDigest = recovery.freePolicyDigest;
  ctx.managedDecision = operation.managedDecision;
  if (!validEntitlementDecision(ctx, ctx.managedDecision) || ctx.managedDecision.money.finalPriceMinor !== 0) return managedJoinV2Pending(ctx);
  ctx.serviceDate = operation.serviceDate; ctx.operationKey = operation._id; ctx.planKey = operation.planKey;
  ctx.managedEntitlementOperationId = operation.managedEntitlementOperationId;
  ctx.managedSubscriptionInstanceId = operation.managedSubscriptionInstanceId;
  ctx.managedEntitlementConfirmed = operation.managedEntitlementState === "CONFIRMED";
  ctx.managedJoinV2RecoveryOperation = operation;
  ctx.immediateBookingId = toStr(operation.bookingId || operation.upstreamBookingId);
  return prepareUserGet(ctx, "confirmation_bookings", `/end-user/api/v2/${ctx.tenantKey}/bookings?size=1000`);
}

if (ctx.step === "prospective_subscriptions") {
  if (!isHttpOk(msg.statusCode) || !hasBookingListShape(msg.payload)
    || !hasCompleteBookingList(msg.payload)) {
    return finishError(ctx, 502, "Не удалось получить полный список подписок Viva", {
      code: "SUBSCRIPTION_PREFLIGHT_LIST_UNAVAILABLE",
    });
  }
  const selected = extractItems(msg.payload).filter((item) => (
    findOwnedSubscriptions({ availableClientSubscriptions: [item] }, ctx.clientSubscriptionId).length === 1
  ));
  const target = isObj(ctx.prospectiveTarget) ? ctx.prospectiveTarget : null;
  const typeMatch = toStr(target?.externalEventTypeId)?.match(/^viva:direction:(\d+):type:(\d+)$/);
  const startsAt = finiteDate(target?.startsAt);
  const durationMinutes = Number(target?.durationMinutes);
  if (selected.length !== 1 || !target || target.resolutionSource !== "SERVER"
    || normalizeId(target.eventId) !== normalizeId(ctx.exerciseId)
    || !normalizeId(target.stationId) || !normalizeId(target.roomId) || target.category !== "open_game"
    || !typeMatch || !startsAt || !Number.isInteger(durationMinutes) || durationMinutes < 1) {
    return finishError(ctx, 409, "Нельзя однозначно подтвердить подписку и цель создаваемой игры", {
      code: "MANAGED_SUBSCRIPTION_PREFLIGHT_TARGET_UNRESOLVED",
    });
  }
  msg.statusCode = 200;
  msg.payload = {
    id: ctx.exerciseId,
    timeFrom: startsAt.toISOString(),
    timeTo: new Date(startsAt.getTime() + durationMinutes * 60 * 1000).toISOString(),
    directionId: Number(typeMatch[1]),
    typeId: Number(typeMatch[2]),
    studioId: target.stationId,
    roomId: target.roomId,
    studio: { id: target.stationId },
    room: { id: target.roomId },
    availableClientSubscriptions: selected,
  };
  ctx.step = "exercise";
}

if (ctx.step === "exercise") {
  if (!isHttpOk(msg.statusCode)) {
    return finishError(ctx, Number(msg.statusCode) || 502, "Не удалось получить упражнение Viva", {
      code: "SUBSCRIPTION_BOOKING_EXERCISE_UNAVAILABLE",
    });
  }
  const exercise = unwrapRecord(msg.payload);
  const actualExerciseId = toStr(exercise?.id || exercise?.exerciseId || exercise?.uuid);
  if (!exercise || normalizeId(actualExerciseId) !== normalizeId(ctx.exerciseId)) {
    return finishError(ctx, 409, "Упражнение Viva не совпало с целью записи", {
      code: "SUBSCRIPTION_BOOKING_EXERCISE_MISMATCH",
    });
  }
  const ownedSubscriptions = findOwnedSubscriptions(exercise, ctx.clientSubscriptionId);
  if (ownedSubscriptions.length === 0) {
    return finishError(ctx, 409, "Выбранный абонемент недоступен этому пользователю для упражнения", {
      code: "SUBSCRIPTION_NOT_OWNED_OR_UNAVAILABLE",
    });
  }
  if (kidsTrainingExcludesSubscription(exercise, ownedSubscriptions)) {
    return finishError(ctx, 409, "На эту детскую тренировку можно записаться разово или по подходящему детскому абонементу.", {
      code: "KIDS_TRAINING_SUBSCRIPTION_UNAVAILABLE",
    });
  }
  ctx.serviceDate = eventDate(exercise);
  ctx.category = resolveCategory(exercise);
  ctx.studioId = toStr(exercise.studio?.id || exercise.studioId);
  ctx.subscriptionName = ownedSubscriptions.map(pickName).find(Boolean) || null;
  const managedEnforcement = resolveManagedEnforcementDecision(
    ownedSubscriptions,
    ctx.clientSubscriptionId,
  );
  if (!managedEnforcement.ok) {
    const configInvalid = [
      "MANAGED_SUBSCRIPTION_ENFORCEMENT_CONFIG_INVALID",
      "MANAGED_SUBSCRIPTION_ENVIRONMENT_INVALID",
      "MANAGED_SUBSCRIPTION_DEV_CANARY_CONFIG_INVALID",
    ].includes(managedEnforcement.code);
    const purchaseDateUnresolved = managedEnforcement.code === "SUBSCRIPTION_PURCHASE_DATE_UNRESOLVED";
    return finishError(
      ctx,
      configInvalid ? 503 : 409,
      configInvalid
        ? "Конфигурация управляемой подписки временно недоступна"
        : purchaseDateUnresolved
          ? "Нельзя однозначно определить дату продажи выбранной подписки"
          : "Нельзя однозначно определить продукт выбранной подписки",
      { code: managedEnforcement.code },
    );
  }
  ctx.managedEnforcement = {
    source: "SERVER_GLOBAL_ALLOWLIST_AND_VIVA_PURCHASE_DATE",
    configuredProductIds: managedEnforcement.configuredProductIds,
    exactProductId: managedEnforcement.exactProductId,
    productIdentity: managedEnforcement.productIdentity,
    purchaseDate: managedEnforcement.purchaseDate,
    purchaseDateCandidates: managedEnforcement.purchaseDateCandidates,
    purchaseDateEvidenceValid: managedEnforcement.purchaseDateEvidenceValid,
    purchaseDateCutoff: managedEnforcement.purchaseDateCutoff,
    purchaseDateTimeZone: managedEnforcement.purchaseDateTimeZone,
    purchaseDateEligible: managedEnforcement.purchaseDateEligible,
    environment: managedEnforcement.environment,
    enabled: managedEnforcement.enabled,
    planKey: managedEnforcement.planKey,
  };
  const resolvedPlanKey = resolvePlanKey(ownedSubscriptions) || resolvePlanKey(ctx.subscriptionName);
  ctx.planKey = compatibilityPlanKey(resolvedPlanKey, managedEnforcement);
  if (ctx.caller === "split_create_preflight" && managedEnforcement.enabled !== true) {
    return finishManagedCreatePreflight(ctx, "NOT_MANAGED");
  }
  if (ctx.managedJoinV2 && (managedEnforcement.enabled !== true || ctx.category !== "open_game")) return managedJoinV2Pending(ctx);
  if (MANAGED_PLAN_KEYS.has(ctx.planKey)) {
    if (ctx.planKey === "kotelniki_friendship") {
      return finishError(ctx, 409, "Подписка Котельников ещё не подключена к правилам записи", {
        code: "MANAGED_SUBSCRIPTION_PLAN_NOT_ACTIVATED",
        planKey: ctx.planKey,
      });
    }
    ctx.managedAction = managedActionForTarget(ctx);
    ctx.managedTarget = {
      resolutionSource: "SERVER",
      stationId: ctx.studioId,
      roomId: exerciseRoomId(exercise),
      category: managedTargetCategory(ctx.category),
      externalEventTypeId: managedExternalEventTypeId(exercise),
      productTypeId: null,
      eventId: actualExerciseId,
      durationMinutes: eventDurationMinutes(exercise),
      startsAt: eventStartsAt(exercise),
      basePriceMinor: null,
      currency: "RUB",
    };
    if (!ctx.managedAction || !ctx.managedTarget.stationId || !ctx.managedTarget.category
      || !ctx.managedTarget.externalEventTypeId || !ctx.managedTarget.durationMinutes
      || !ctx.managedTarget.startsAt) {
      return finishError(ctx, 409, "Нельзя безопасно определить действие и параметры подписки", {
        code: "MANAGED_SUBSCRIPTION_TARGET_UNRESOLVED",
        planKey: ctx.planKey,
      });
    }
    ctx.limitMode = "shared_day";
    ctx.trackedDailyLimit = true;
    return prepareManagedRuntimeContext(ctx);
  }
  if (!ctx.serviceDate || !ctx.category) {
    return finishError(ctx, 502, "Не удалось определить дату или категорию упражнения Viva", {
      code: "SUBSCRIPTION_BOOKING_TARGET_UNRESOLVED",
    });
  }
  if (ctx.planKey && !PLAN_CATEGORIES[ctx.planKey].includes(ctx.category)) {
    return finishError(ctx, 409, "Этот абонемент не разрешён для выбранной категории", {
      code: "SUBSCRIPTION_CATEGORY_NOT_ALLOWED",
      category: ctx.category,
      planKey: ctx.planKey,
    });
  }

  const nameMarker = normalizeMarker(ctx.subscriptionName);
  const isKnownUntrackedPlan = nameMarker.includes("энерг") || nameMarker.includes("energy");
  if (!ctx.planKey && !isKnownUntrackedPlan) {
    ctx.serverTarget = {
      resolutionSource: "SERVER",
      stationId: ctx.studioId,
      roomId: exerciseRoomId(exercise),
      category: managedTargetCategory(ctx.category),
      externalEventTypeId: managedExternalEventTypeId(exercise),
      productTypeId: null,
      eventId: actualExerciseId,
      durationMinutes: eventDurationMinutes(exercise),
      startsAt: eventStartsAt(exercise),
      basePriceMinor: null,
      currency: "RUB",
    };
    const search = `?type=get_sub_name&phone=${encodeURIComponent(ctx.actorPhone)}&subId=${encodeURIComponent(ctx.clientSubscriptionId)}`;
    return prepareHttp(ctx, "subscription_name", "GET", `${SERV2_URL}${search}`, undefined, {
      Accept: "application/json",
    });
  }
  ctx.limitMode = resolveLimitMode(ctx.planKey, ctx.serviceDate);
  ctx.trackedDailyLimit = ctx.limitMode !== "event";
  return prepareUserGet(ctx, "active_bookings", `/end-user/api/v2/${ctx.tenantKey}/bookings?size=1000`);
}

if (ctx.step === "subscription_name") {
  if (!isHttpOk(msg.statusCode)) {
    return finishError(ctx, 502, "Не удалось подтвердить тип выбранного абонемента", {
      code: "SUBSCRIPTION_PLAN_LOOKUP_FAILED",
    });
  }
  const payload = unwrapRecord(msg.payload) || msg.payload;
  ctx.subscriptionName = toStr(payload?.sertName || payload?.subscriptionName || payload?.name);
  const resolvedPlanKey = resolvePlanKey(payload) || resolvePlanKey(ctx.subscriptionName);
  ctx.planKey = compatibilityPlanKey(resolvedPlanKey, ctx.managedEnforcement);
  if (MANAGED_PLAN_KEYS.has(ctx.planKey)) {
    if (ctx.planKey === "kotelniki_friendship") {
      return finishError(ctx, 409, "Подписка Котельников ещё не подключена к правилам записи", {
        code: "MANAGED_SUBSCRIPTION_PLAN_NOT_ACTIVATED",
        planKey: ctx.planKey,
      });
    }
    ctx.managedAction = managedActionForTarget(ctx);
    ctx.managedTarget = ctx.serverTarget;
    delete ctx.serverTarget;
    if (!ctx.managedAction || !isObj(ctx.managedTarget)
      || !ctx.managedTarget.stationId || !ctx.managedTarget.category
      || !ctx.managedTarget.externalEventTypeId || !ctx.managedTarget.durationMinutes
      || !ctx.managedTarget.startsAt) {
      return finishError(ctx, 409, "Нельзя безопасно определить действие и параметры подписки", {
        code: "MANAGED_SUBSCRIPTION_TARGET_UNRESOLVED",
        planKey: ctx.planKey,
      });
    }
    ctx.limitMode = "shared_day";
    ctx.trackedDailyLimit = true;
    return prepareManagedRuntimeContext(ctx);
  }
  delete ctx.serverTarget;
  if (!ctx.subscriptionName) {
    return finishError(ctx, 502, "Источник не вернул тип выбранного абонемента", {
      code: "SUBSCRIPTION_PLAN_UNRESOLVED",
    });
  }
  if (ctx.planKey && !PLAN_CATEGORIES[ctx.planKey].includes(ctx.category)) {
    return finishError(ctx, 409, "Этот абонемент не разрешён для выбранной категории", {
      code: "SUBSCRIPTION_CATEGORY_NOT_ALLOWED",
      category: ctx.category,
      planKey: ctx.planKey,
    });
  }
  ctx.limitMode = resolveLimitMode(ctx.planKey, ctx.serviceDate);
  ctx.trackedDailyLimit = ctx.limitMode !== "event";
  return prepareUserGet(ctx, "active_bookings", `/end-user/api/v2/${ctx.tenantKey}/bookings?size=1000`);
}

if (ctx.step === "exercise_recheck") {
  if (!isHttpOk(msg.statusCode)) {
    return prepareFailedUpdate(
      ctx,
      409,
      "Не удалось повторно подтвердить доступность подписки перед записью",
      "SUBSCRIPTION_ELIGIBILITY_RECHECK_UNAVAILABLE",
    );
  }
  const exercise = unwrapRecord(msg.payload);
  const direction = exercise?.direction ?? exercise?.exerciseDirection;
  const directionId = Number((isObj(direction) ? (direction.id ?? direction.directionId) : direction)
    ?? exercise?.directionId ?? exercise?.exerciseDirectionId);
  if (directionId === 7583 || Number(exercise?.vivaDirectionId) === 7583
    || managedExternalEventTypeId(exercise) === "viva:direction:7583:type:839") {
    return prepareFailedUpdate(ctx, 409, "На новогодний турнир доступна только разовая оплата без скидок.", "NEW_YEAR_TOURNAMENT_SUBSCRIPTION_UNAVAILABLE");
  }
  if (directionId === 7108) {
    return prepareFailedUpdate(ctx, 409, "На детский турнир можно записаться только с разовой оплатой.", "CHILD_TOURNAMENT_SUBSCRIPTION_UNAVAILABLE");
  }
  const actualExerciseId = toStr(exercise?.id || exercise?.exerciseId || exercise?.uuid);
  const ownedSubscriptions = findOwnedSubscriptions(exercise, ctx.clientSubscriptionId);
  if (kidsTrainingExcludesSubscription(exercise, ownedSubscriptions)) {
    return prepareFailedUpdate(ctx, 409, "На эту детскую тренировку можно записаться разово или по подходящему детскому абонементу.", "KIDS_TRAINING_SUBSCRIPTION_UNAVAILABLE");
  }
  if (!exercise || ownedSubscriptions.length === 0) {
    return prepareFailedUpdate(
      ctx,
      409,
      "Доступность или параметры подписки изменились до записи",
      "SUBSCRIPTION_ELIGIBILITY_CHANGED_BEFORE_WRITE",
    );
  }
  const nextManagedEnforcement = resolveManagedEnforcementDecision(
    ownedSubscriptions,
    ctx.clientSubscriptionId,
  );
  if (!nextManagedEnforcement.ok) {
    const purchaseDateUnresolved = nextManagedEnforcement.code === "SUBSCRIPTION_PURCHASE_DATE_UNRESOLVED";
    return prepareFailedUpdate(
      ctx,
      [
        "MANAGED_SUBSCRIPTION_ENFORCEMENT_CONFIG_INVALID",
        "MANAGED_SUBSCRIPTION_ENVIRONMENT_INVALID",
        "MANAGED_SUBSCRIPTION_DEV_CANARY_CONFIG_INVALID",
      ].includes(nextManagedEnforcement.code) ? 503 : 409,
      purchaseDateUnresolved
        ? "Нельзя повторно подтвердить дату продажи подписки"
        : "Нельзя повторно подтвердить rollout управляемой подписки",
      nextManagedEnforcement.code,
    );
  }
  const previousManagedEnforcement = ctx.managedEnforcement;
  if (!isObj(previousManagedEnforcement)
    || previousManagedEnforcement.productIdentity !== nextManagedEnforcement.productIdentity
    || previousManagedEnforcement.exactProductId !== nextManagedEnforcement.exactProductId) {
    return prepareFailedUpdate(
      ctx,
      409,
      "Продукт подписки изменился до записи",
      "SUBSCRIPTION_PRODUCT_IDENTITY_CHANGED_BEFORE_WRITE",
    );
  }
  if (previousManagedEnforcement.purchaseDate !== nextManagedEnforcement.purchaseDate
    || JSON.stringify(previousManagedEnforcement.purchaseDateCandidates || [])
      !== JSON.stringify(nextManagedEnforcement.purchaseDateCandidates || [])
    || previousManagedEnforcement.purchaseDateEvidenceValid
      !== nextManagedEnforcement.purchaseDateEvidenceValid
    || previousManagedEnforcement.purchaseDateCutoff !== nextManagedEnforcement.purchaseDateCutoff
    || previousManagedEnforcement.purchaseDateTimeZone !== nextManagedEnforcement.purchaseDateTimeZone
    || previousManagedEnforcement.purchaseDateEligible !== nextManagedEnforcement.purchaseDateEligible) {
    return prepareFailedUpdate(
      ctx,
      409,
      "Дата продажи подписки изменилась до записи",
      "SUBSCRIPTION_PURCHASE_DATE_CHANGED_BEFORE_WRITE",
    );
  }
  if (previousManagedEnforcement.enabled !== nextManagedEnforcement.enabled
    || previousManagedEnforcement.planKey !== nextManagedEnforcement.planKey
    || previousManagedEnforcement.environment !== nextManagedEnforcement.environment) {
    return prepareFailedUpdate(
      ctx,
      409,
      "Rollout управляемой подписки изменился до записи",
      "MANAGED_SUBSCRIPTION_ENFORCEMENT_CHANGED_BEFORE_WRITE",
    );
  }
  const resolvedPlanKey = resolvePlanKey(ownedSubscriptions) || resolvePlanKey(ctx.subscriptionName);
  const nextPlanKey = compatibilityPlanKey(resolvedPlanKey, nextManagedEnforcement);
  const nextServiceDate = eventDate(exercise);
  const nextCategory = resolveCategory(exercise);
  const nextStudioId = toStr(exercise?.studio?.id || exercise?.studioId);
  const managedIdentityMatches = previousManagedEnforcement.enabled !== true || (
    nextManagedEnforcement.exactProductId === PITER_MANAGED_PRODUCT_ID
    && ctx.planKey === "piter_friendship"
    && managedExternalEventTypeId(exercise) === ctx.managedTarget?.externalEventTypeId
    && eventDurationMinutes(exercise) === ctx.managedTarget?.durationMinutes
    && eventStartsAt(exercise) === ctx.managedTarget?.startsAt
  );
  if (normalizeId(actualExerciseId) !== normalizeId(ctx.exerciseId)
    || nextPlanKey !== ctx.planKey
    || nextServiceDate !== ctx.serviceDate
    || nextCategory !== ctx.category
    || normalizeId(nextStudioId) !== normalizeId(ctx.studioId)
    || !managedIdentityMatches) {
    return prepareFailedUpdate(
      ctx,
      409,
      "Доступность или параметры подписки изменились до записи",
      "SUBSCRIPTION_ELIGIBILITY_CHANGED_BEFORE_WRITE",
    );
  }
  if (previousManagedEnforcement.enabled === true) {
    return prepareManagedRuntimeContext(ctx, "managed_runtime_recheck");
  }
  return prepareBookingCreate(ctx);
}

if (["managed_runtime_context", "managed_runtime_recheck"].includes(ctx.step)) {
  const isRecheck = ctx.step === "managed_runtime_recheck";
  const rejectRuntime = (statusCode, error, details) => (
    ctx.managedJoinV2 ? managedJoinV2Pending(ctx) : isRecheck
      ? prepareFailedUpdate(ctx, statusCode, error, details?.code)
      : finishError(ctx, statusCode, error, details)
  );
  if (ctx.managedEnforcement?.enabled !== true
    || ctx.managedEnforcement.exactProductId !== PITER_MANAGED_PRODUCT_ID
    || ctx.planKey !== "piter_friendship") {
    return rejectRuntime(409, "Контекст управляемой подписки не подтверждён", {
      code: "MANAGED_SUBSCRIPTION_ENFORCEMENT_CONTEXT_INVALID",
    });
  }
  const currentRuntimeConfig = readManagedRuntimeApiConfig();
  if (!currentRuntimeConfig.ok
    || currentRuntimeConfig.environment !== ctx.managedEnforcement.environment) {
    return rejectRuntime(503, "Окружение правил подписки изменилось", {
      code: currentRuntimeConfig.code || "MANAGED_SUBSCRIPTION_ENVIRONMENT_CHANGED",
    });
  }
  if (!isHttpOk(msg.statusCode)) {
    return rejectRuntime(409, "Опубликованные правила подписки сейчас недоступны", {
      code: "MANAGED_SUBSCRIPTION_RUNTIME_CONTEXT_UNAVAILABLE",
      upstreamStatus: Number(msg.statusCode) || null,
    });
  }
  const runtime = unwrapManagedRuntimeResponse(
    msg.payload,
    ctx.managedEnforcement.environment,
  );
  const policy = runtime?.policy;
  const instance = runtime?.instance;
  if (!runtime || runtime.schemaVersion !== 1
    || normalizeId(runtime.clientSubscriptionId) !== normalizeId(ctx.clientSubscriptionId)
    || !toStr(runtime.subscriptionInstanceId) || !toStr(runtime.policyDigest)
    || !isObj(policy) || !isObj(instance)
    || runtime.subscriptionInstanceId !== instance.subscriptionInstanceId
    || policy.policyVersion !== instance.policyVersion
    || !Number.isInteger(runtime.evidence?.instanceRevision)
    || policy.subscriptionTypeId !== instance.subscriptionTypeId) {
    return rejectRuntime(502, "ЦУП вернул несогласованный контекст подписки", {
      code: "MANAGED_SUBSCRIPTION_RUNTIME_CONTEXT_INVALID",
    });
  }
  const unsupportedUsage = Number(policy.usage?.minHoursBetweenUses || 0) !== 0
    || Number(policy.dailyUsageLimit) !== 1
    || ["60", "90", "120"].some((key) => Number(policy.usageUnitsByDuration?.[key]) !== 1);
  const createDurations = Array.isArray(policy.createGame?.durationsMinutes)
    ? policy.createGame.durationsMinutes.map(Number).sort((left, right) => left - right)
    : [];
  const enabledStationRules = Array.isArray(policy.stationAccessRules)
    ? policy.stationAccessRules.filter((rule) => rule?.enabled === true)
    : [];
  const stationPolicySupported = ctx.planKey === "piter_friendship"
    && enabledStationRules.length > 0 && enabledStationRules.every((rule) => (
      rule.selector?.kind === "STATION_LIST"
      && Array.isArray(rule.selector.stationIds)
      && rule.selector.stationIds.length === 1
      && normalizeId(rule.selector.stationIds[0]) === normalizeId(PITER_STATION_ID)
      && rule.surcharge?.kind === "NONE"
    ));
  const regionalLifecycleSupported = policy.lifecycle?.activationMode === REGIONAL_ACTIVATION_MODE
    && Number.isInteger(policy.lifecycle?.activationWindowDays)
    && policy.lifecycle.activationWindowDays === 0
    && toStr(policy.lifecycle?.fixedActivationAt) === REGIONAL_ACTIVATION_FALLBACK_AT
    && policy.lifecycle?.fixedActivationTimeZone === REGIONAL_ACTIVATION_TIME_ZONE
    && Number.isInteger(policy.lifecycle?.validityDays)
    && policy.lifecycle.validityDays === REGIONAL_VALIDITY_DAYS
    && policy.lifecycle?.allowBookingsAfterExpiry === false;
  const regionalRulesUnsupported = policy.createGame?.enabled !== true
    || createDurations.length !== 3
    || createDurations.some((duration, index) => duration !== [60, 90, 120][index])
    || policy.joinGame?.enabled !== true
    || Number(policy.joinGame?.minDurationMinutes) !== 60
    || Number(policy.joinGame?.maxDurationMinutes) !== 120
    || !stationPolicySupported
    || !regionalLifecycleSupported;
  if (unsupportedUsage || regionalRulesUnsupported) {
    return rejectRuntime(409, "Эта версия правил требует ещё не подключённого счётчика", {
      code: "MANAGED_SUBSCRIPTION_POLICY_UNSUPPORTED",
      policyVersion: policy.policyVersion ?? null,
    });
  }
  const pendingFirstUse = instance.state === "PENDING_ACTIVATION"
    && instance.activeFrom === null
    && instance.activeTo === null;
  if (pendingFirstUse && !managedActivationConfigured()) {
    return rejectRuntime(503, "Активация подписки после первой записи ещё не настроена", {
      code: "SUBSCRIPTION_ACTIVATION_NOT_CONFIGURED",
    });
  }
  if (ctx.managedJoinV2 && (ctx.managedJoinV2.entitlement.subscriptionInstanceId !== runtime.subscriptionInstanceId
    || ctx.managedJoinV2.entitlement.expectations.policyVersion !== policy.policyVersion
    || ctx.managedJoinV2.entitlement.expectations.policyDigest !== runtime.policyDigest)) return managedJoinV2Pending(ctx);
  const nextManagedRuntime = {
    subscriptionInstanceId: runtime.subscriptionInstanceId,
    policyDigest: runtime.policyDigest,
    policy,
    instance,
    evidence: runtime.evidence || null,
  };
  if (isRecheck) {
    const previous = ctx.managedRuntime;
    const identityChanged = !isObj(previous)
      || previous.subscriptionInstanceId !== nextManagedRuntime.subscriptionInstanceId
      || previous.policyDigest !== nextManagedRuntime.policyDigest
      || previous.policy?.policyVersion !== nextManagedRuntime.policy?.policyVersion
      || previous.instance?.subscriptionTypeId !== nextManagedRuntime.instance?.subscriptionTypeId
      || previous.evidence?.instanceRevision !== nextManagedRuntime.evidence?.instanceRevision
      || ctx.managedActivationRequired !== pendingFirstUse;
    if (identityChanged) {
      return prepareFailedUpdate(
        ctx,
        409,
        "Контекст подписки изменился до записи; требуется повторная проверка",
        "MANAGED_SUBSCRIPTION_RUNTIME_CHANGED_BEFORE_WRITE",
      );
    }
    ctx.managedRuntime = nextManagedRuntime;
    ctx.managedActivationExpectedRevision = runtime.evidence.instanceRevision;
    if (ctx.precreatedEntitlementReserved === true) {
      return preparePrecreatedReservationPromotion(ctx);
    }
    return ctx.managedJoinV2 ? prepareManagedPolicyEvaluation(ctx, "managed_join_v2_policy_decision")
      : prepareManagedEntitlementReserve(ctx);
  }
  ctx.managedRuntime = nextManagedRuntime;
  ctx.managedActivationRequired = pendingFirstUse;
  ctx.managedActivationExpectedRevision = runtime.evidence.instanceRevision;
  return prepareUserGet(ctx, "active_bookings", `/end-user/api/v2/${ctx.tenantKey}/bookings?size=1000`);
}

if (ctx.step === "active_bookings") {
  if (!isHttpOk(msg.statusCode)) {
    return finishError(ctx, 502, "Не удалось загрузить активные записи для проверки лимита", {
      code: "SUBSCRIPTION_BOOKINGS_ACTIVE_UNAVAILABLE",
    });
  }
  if (!hasBookingListShape(msg.payload)) {
    return finishError(ctx, 502, "Viva вернула неизвестный формат активных записей", {
      code: "SUBSCRIPTION_BOOKINGS_ACTIVE_SCHEMA_UNRECOGNIZED",
    });
  }
  if (!hasCompleteBookingList(msg.payload) || ctx.bookingPages
    || ctx.bookingsPagesDeadlineAt !== undefined && (!Number.isSafeInteger(ctx.bookingsPagesDeadlineAt) || Date.now() >= ctx.bookingsPagesDeadlineAt)) {
    const page = continueBookingPages(ctx, "active_bookings");
    if (page.next) return page.next;
    if (page.error) return finishError(ctx, 502, "Список активных записей Viva неполон", { code: "SUBSCRIPTION_BOOKINGS_ACTIVE_INCOMPLETE" });
  }
  ctx.activeBookingsPayload = msg.payload;
  ctx.activeBookingsObservedAt ||= new Date().toISOString();
  return prepareUserGet(
    ctx,
    "history_bookings",
    `/end-user/api/v2/${ctx.tenantKey}/bookings/history?includeCanceled=true&size=1000`,
  );
}

if (ctx.step === "history_bookings") {
  if (!isHttpOk(msg.statusCode)) {
    return finishError(ctx, 502, "Не удалось загрузить историю записей для проверки лимита", {
      code: "SUBSCRIPTION_BOOKINGS_HISTORY_UNAVAILABLE",
    });
  }
  if (!hasBookingListShape(msg.payload)) {
    return finishError(ctx, 502, "Viva вернула неизвестный формат истории записей", {
      code: "SUBSCRIPTION_BOOKINGS_HISTORY_SCHEMA_UNRECOGNIZED",
    });
  }
  if (!hasCompleteBookingList(msg.payload) || ctx.bookingPages
    || ctx.bookingsPagesDeadlineAt !== undefined && (!Number.isSafeInteger(ctx.bookingsPagesDeadlineAt) || Date.now() >= ctx.bookingsPagesDeadlineAt)) {
    const page = continueBookingPages(ctx, "history_bookings");
    if (page.next) return page.next;
    if (page.error) return finishError(ctx, 502, "История записей Viva неполна", { code: "SUBSCRIPTION_BOOKINGS_HISTORY_INCOMPLETE" });
  }
  delete ctx.bookingsPagesDeadlineAt;
  const activeBookingsPayload = ctx.activeBookingsPayload;
  // Use the oldest provider receipt; history completion must not renew older active rows.
  const activeObservedMs = Date.parse(ctx.activeBookingsObservedAt);
  ctx.bookingsObservedAt = Number.isFinite(activeObservedMs) && activeObservedMs <= Date.now()
    ? new Date(activeObservedMs).toISOString() : null;
  delete ctx.activeBookingsObservedAt;
  const bookings = mergeBookings(activeBookingsPayload, msg.payload);
  delete ctx.activeBookingsPayload;
  if (ctx.action === "release") {
    const exactBookingId = normalizeId(ctx.releaseBookingId);
    const exactBookings = [
      ...extractItems(activeBookingsPayload),
      ...extractItems(msg.payload),
    ].filter((booking) => isObj(booking) && normalizeId(bookingId(booking)) === exactBookingId);
    if (exactBookings.length === 0) {
      return finishError(ctx, 409, "Отменённая запись не найдена в истории Viva", {
        code: "SUBSCRIPTION_BOOKING_RELEASE_NOT_VERIFIED",
      });
    }
    if (exactBookings.some((booking) => !isInactiveBooking(booking))) {
      return finishError(ctx, 409, "Viva всё ещё считает запись активной", {
        code: "SUBSCRIPTION_BOOKING_RELEASE_STILL_ACTIVE",
      });
    }
    const cancelledBooking = exactBookings.find((booking) => (
      isSubscriptionBooking(booking)
      && bookingSubscriptionId(booking)
      && bookingExerciseId(booking)
      && eventDate(booking)
    ));
    if (!cancelledBooking) {
      return finishError(ctx, 409, "Отменённая запись не содержит точной связи с абонементом", {
        code: "SUBSCRIPTION_BOOKING_RELEASE_TARGET_UNRESOLVED",
      });
    }
    ctx.exerciseId = bookingExerciseId(cancelledBooking);
    ctx.clientSubscriptionId = bookingSubscriptionId(cancelledBooking);
    ctx.serviceDate = eventDate(cancelledBooking);
    delete ctx.ownerBookingReadback;
    if (exactBookings.every((booking) => isExplicitlyCancelledBooking(booking)
      && normalizeId(bookingClientId(booking)) === normalizeId(ctx.actorClientId)
      && normalizeId(bookingExerciseId(booking)) === normalizeId(ctx.exerciseId)
      && normalizeId(bookingSubscriptionId(booking)) === normalizeId(ctx.clientSubscriptionId)
      && eventDate(booking) === ctx.serviceDate)) {
      recordOwnerReadback(ctx, "BOOKING_CANCELLED", ctx.releaseBookingId, ctx.bookingsObservedAt);
    }
    return prepareOperationFind(ctx, {
      tenantKey: ctx.tenantKey,
      actorClientId: ctx.actorClientId,
      serviceDate: ctx.serviceDate,
      exerciseId: ctx.exerciseId,
    });
  }
  let sameExerciseBooking = null;
  let dailyConflict = null;
  let unresolvedBooking = null;
  const cancelledSubscriptionBookings = [];
  for (const booking of bookings) {
    if (!isObj(booking) || !isSubscriptionBooking(booking)) continue;
    if (eventDate(booking) !== ctx.serviceDate) continue;
    const subscriptionId = bookingSubscriptionId(booking);
    if (!subscriptionId) {
      if (ctx.trackedDailyLimit && !isInactiveBooking(booking)) unresolvedBooking = booking;
      continue;
    }
    if (normalizeId(subscriptionId) !== normalizeId(ctx.clientSubscriptionId)) continue;
    if (isInactiveBooking(booking)) {
      cancelledSubscriptionBookings.push(cancelledBookingRef(booking));
      continue;
    }
    if (normalizeId(bookingExerciseId(booking)) === normalizeId(ctx.exerciseId)) {
      sameExerciseBooking = booking;
      continue;
    }
    if (ctx.limitMode === "event") continue;
    const category = resolveCategory(booking);
    if (!category) {
      unresolvedBooking = booking;
      continue;
    }
    const consumesSameLimit = ctx.limitMode === "shared_day"
      ? (ctx.managedEnforcement?.enabled === true || PLAN_CATEGORIES[ctx.planKey].includes(category))
      : category === ctx.category;
    if (consumesSameLimit) {
      dailyConflict = booking;
      break;
    }
  }
  if (dailyConflict && ctx.managedEnforcement?.enabled !== true) {
    const existingEvent = eventSummary(dailyConflict);
    return finishError(ctx, 409, "По этому абонементу уже есть посещение на выбранную дату", {
      code: DAILY_LIMIT_CODE,
      existingEvent,
    });
  }
  if (unresolvedBooking && ctx.managedEnforcement?.enabled !== true) {
    return finishError(ctx, 502, "Нельзя безопасно определить принадлежность существующей записи дневному лимиту", {
      code: "SUBSCRIPTION_DAILY_LIMIT_BOOKING_UNRESOLVED",
    });
  }
  if (!serviceTokenAvailable()) {
    return finishError(ctx, 503, "Сервисный токен Viva временно недоступен", {
      code: "VIVA_SERVICE_TOKEN_UNAVAILABLE",
    });
  }
  ctx.sameExerciseBooking = sameExerciseBooking;
  ctx.cancelledSubscriptionBookings = cancelledSubscriptionBookings;
  ctx.operationKey = buildOperationKey(ctx);
  if (ctx.managedEnforcement?.enabled === true) {
    if (!isObj(ctx.managedRuntime) || !isObj(ctx.managedTarget) || !ctx.managedAction) {
      return finishError(ctx, 502, "Контекст проверки региональной подписки потерян", {
        code: "MANAGED_SUBSCRIPTION_CONTEXT_MISSING",
      });
    }
    return prepareOperationFind(ctx);
  }
  return prepareOperationFind(ctx);
}

if (ctx.step === "managed_join_v2_policy_decision") {
  const decision = msg._managedSubscriptionPolicyDecision;
  if (!ctx.managedJoinV2 || !managedJoinV2MatchesRuntime(ctx) || !isObj(decision)
    || decision.eligible !== true || decision.policyVersion !== ctx.managedRuntime.policy.policyVersion
    || decision.benefit?.kind !== "FREE_ENTITLEMENT" || !managedJoinV2Positive(decision.usageUnits)) return managedJoinV2Pending(ctx);
  ctx.managedJoinV2FreePolicyDigest = ctx.managedRuntime.policyDigest;
  delete msg._managedSubscriptionPolicyDecision; delete msg._managedSubscriptionPolicyInput;
  return prepareManagedEntitlementReserve(ctx);
}

if (["managed_policy_decision", "managed_policy_recheck_decision"].includes(ctx.step)) {
  const isRecheck = ctx.step === "managed_policy_recheck_decision";
  const decision = msg._managedSubscriptionPolicyDecision;
  if (!isObj(decision) || decision.eligible !== true
    || decision.policyVersion !== ctx.managedRuntime?.policy?.policyVersion) {
    if (isRecheck) {
      return prepareFailedUpdate(
        ctx,
        409,
        "Правила подписки не разрешили эту запись",
        "MANAGED_SUBSCRIPTION_POLICY_BLOCKED",
      );
    }
    return finishError(ctx, 409, "Правила подписки не разрешили эту запись", {
      code: "MANAGED_SUBSCRIPTION_POLICY_BLOCKED",
    });
  }
  if (decision.benefit?.kind !== "FREE_ENTITLEMENT") {
    if (isRecheck) {
      return prepareFailedUpdate(
        ctx,
        409,
        "Правила подписки не покрывают это действие",
        "MANAGED_SUBSCRIPTION_BENEFIT_NOT_APPLICABLE",
      );
    }
    return finishError(ctx, 409, "Правила подписки не покрывают это действие", {
      code: "MANAGED_SUBSCRIPTION_BENEFIT_NOT_APPLICABLE",
    });
  }
  ctx.managedDecision = {
    policyVersion: decision.policyVersion,
    policyDigest: ctx.managedRuntime.policyDigest,
    subscriptionInstanceId: ctx.managedRuntime.subscriptionInstanceId,
    usageUnits: decision.usageUnits,
    benefit: decision.benefit || null,
    evaluatedAt: decision.evaluatedAt,
  };
  delete msg._managedSubscriptionPolicyInput;
  delete msg._managedSubscriptionPolicyDecision;
  if (isRecheck) return prepareBookingCreate(ctx);
  return prepareOperationFind(ctx);
}

if (ctx.step === "managed_entitlement_reserve") {
  const result = unwrapRecord(msg.payload);
  if (ctx.managedJoinV2 && (msg.error || Number(msg.statusCode) !== 200
    || msg.responseUrl !== `${managedEntitlementConfig().apiBase}/internal/subscriptions/entitlements/reserve`
    || !isObj(result) || result.schemaVersion !== 1 || result.outcome !== "RESERVED"
    || result.subscriptionInstanceId !== ctx.managedRuntime?.subscriptionInstanceId
    || !managedJoinV2Positive(result.aggregateRevision) || !managedJoinV2Id(result.operationId)
    || !["RESERVED", "CONFIRMED"].includes(result.operationState) || typeof result.replayed !== "boolean"
    || (result.operationState === "CONFIRMED" && result.replayed !== true)
    || !Array.isArray(result.blockers) || result.blockers.length !== 0
    || !validEntitlementDecision(ctx, result.decision)
    || result.decision.money.finalPriceMinor !== 0 || !managedJoinV2Positive(result.decision.usageUnits))) {
    return managedJoinV2Pending(ctx);
  }
  if (!isHttpOk(msg.statusCode) || !result || result.schemaVersion !== 1
    || result.subscriptionInstanceId !== (
      ctx.managedRuntime?.subscriptionInstanceId || ctx.managedSubscriptionInstanceId
    )
    || !Number.isInteger(result.aggregateRevision) || result.aggregateRevision < 1) {
    return prepareFailedUpdate(
      ctx,
      Number(msg.statusCode) >= 400 && Number(msg.statusCode) < 500 ? Number(msg.statusCode) : 502,
      "ЦУП не подтвердил резерв льготы подписки",
      toStr(result?.code || result?.error?.code) || "SUBSCRIPTION_ENTITLEMENT_RESERVE_FAILED",
    );
  }
  if (result.outcome === "FULL_PRICE_WITHOUT_SUBSCRIPTION") {
    const blockers = asArray(result.blockers);
    if (result.operationId !== null || result.operationState !== null || result.decision !== null
      || blockers.length !== 1 || blockers[0]?.code !== "ACTIVE_SERVICES_LIMIT_REACHED") {
      return prepareFailedUpdate(
        ctx,
        502,
        "ЦУП вернул небезопасный переход на полную стоимость",
        "SUBSCRIPTION_FULL_PRICE_FALLBACK_INVALID",
      );
    }
    return prepareFullPriceFallbackUpdate(ctx, blockers);
  }
  if (result.outcome !== "RESERVED" || !toStr(result.operationId)
    || !["RESERVED", "CONFIRMED"].includes(result.operationState)
    || typeof result.replayed !== "boolean"
    || (result.operationState === "CONFIRMED" && result.replayed !== true)
    || asArray(result.blockers).length > 0
    || !validEntitlementDecision(ctx, result.decision)) {
    return prepareFailedUpdate(
      ctx,
      502,
      "ЦУП вернул несогласованный резерв льготы",
      "SUBSCRIPTION_ENTITLEMENT_RESERVE_INVALID",
    );
  }
  ctx.managedEntitlementOperationId = toStr(result.operationId);
  ctx.managedDecision = result.decision;
  ctx.managedEntitlementReplayedConfirmed = result.operationState === "CONFIRMED";
  return prepareManagedEntitlementBind(ctx);
}

if (ctx.step === "operation_entitlement_bind") {
  if (msg.error || Number(mongoMatched(msg.payload) || 0) < 1) {
    return finishPending(ctx, "Льгота зарезервирована в ЦУП; локальная связь требует сверки", {
      code: "SUBSCRIPTION_ENTITLEMENT_BIND_PENDING",
    });
  }
  if (ctx.managedDecision?.money?.finalPriceMinor > 0) {
    ctx.entitlementReleaseNext = "pricing_not_configured";
    return prepareManagedEntitlementRelease(ctx, "PROVIDER_REJECTED");
  }
  if (ctx.managedEntitlementReplayedConfirmed === true) {
    return finishPending(ctx, "Льгота уже подтверждена в ЦУП; запись Viva требует точной сверки", {
      code: "SUBSCRIPTION_ENTITLEMENT_CONFIRMED_RECONCILIATION_REQUIRED",
    });
  }
  if (ctx.caller === "split_create_preflight") {
    return preparePrecreatedAttempt(ctx);
  }
  return prepareBookingCreate(ctx);
}

if (ctx.step === "operation_full_price_fallback") {
  if (msg.error || Number(mongoMatched(msg.payload) || 0) < 1) {
    return finishPending(ctx, "Переход на полную стоимость ожидает локального подтверждения", {
      code: "SUBSCRIPTION_FULL_PRICE_FALLBACK_PENDING",
    });
  }
  return finishFullPriceFallback(ctx, ctx.fullPriceFallbackBlockers);
}

if (ctx.step === "tournament_level_decision") {
  const refusal = applyTournamentLevelDecision(ctx);
  if (refusal) return refusal;
  ctx.tournamentLevelGateChecked = true;
  msg.payload = ctx.tournamentLevelGateRows;
  delete ctx.tournamentLevelGateRows;
  delete msg.error;
  ctx.step = "operation_find";
}

if (ctx.step === "operation_find") {
  if (msg.error || !Array.isArray(msg.payload) || msg.payload.some((row) => !isObj(row))
    || (ctx.action !== "release" && msg.payload.length > 1)) {
    return finishPending(ctx, "Формат ответа Mongo требует сверки", {
      code: "SUBSCRIPTION_BOOKING_OPERATION_READ_INVALID",
    });
  }
  const rows = asArray(msg.payload);
  if (ctx.action === "release") {
    if (ctx.managedSelfLeave && rows.length !== 1) return managedLeavePending(ctx);
    if (rows.length === 0) {
      return finishReleased(ctx, { operationFound: false });
    }
    if (rows.length > 1) {
      return finishError(ctx, 502, "Найдено несколько операций для отменённой записи", {
        code: "SUBSCRIPTION_BOOKING_RELEASE_OPERATION_AMBIGUOUS",
      });
    }
    const releaseOperation = isObj(rows[0]) ? rows[0] : null;
    if (!releaseOperation) {
      return finishError(ctx, 502, "Операция дневного посещения имеет неизвестный формат", {
        code: "SUBSCRIPTION_BOOKING_RELEASE_OPERATION_INVALID",
      });
    }
    if (normalizeId(releaseOperation.clientSubscriptionId) !== normalizeId(ctx.clientSubscriptionId)) {
      return finishError(ctx, 409, "Абонемент отменённой записи не совпал с дневной операцией", {
        code: "SUBSCRIPTION_BOOKING_RELEASE_SUBSCRIPTION_MISMATCH",
      });
    }
    if (ctx.managedSelfLeave) {
      if (!managedLeaveRowMatches(ctx, releaseOperation) || releaseOperation.state !== "CONFIRMED"
        || ctx.exerciseId !== ctx.managedSelfLeave.exerciseId
        || ctx.clientSubscriptionId !== ctx.managedSelfLeave.clientSubscriptionId
        || ctx.serviceDate !== ctx.managedSelfLeave.serviceDate
        || !ctx.ownerBookingReadback || ctx.ownerBookingReadback.kind !== "BOOKING_CANCELLED") return managedLeavePending(ctx);
      ctx.releaseOperation = releaseOperation;
      if (releaseOperation.managedSelfLeaveCancellation !== undefined) {
        if (!managedLeaveMarkerMatches(ctx, releaseOperation.managedSelfLeaveCancellation)) return managedLeavePending(ctx);
        return managedLeaveReadback(ctx);
      }
      // Also stop an in-flight old graph before it creates fresh marker authority.
      return managedLeavePending(ctx, "RETURN_ATTRIBUTION_UNVERIFIED");
    }
    ctx.managedEnvironment = toStr(releaseOperation.managedEnvironment) || "PROD";
    if (asArray(releaseOperation.releasedBookingIds).some((id) => normalizeId(id) === normalizeId(ctx.releaseBookingId))) {
      return finishReleased(ctx, { operationFound: true, alreadyReleased: true });
    }
    const operationBookingId = normalizeId(releaseOperation.bookingId || releaseOperation.upstreamBookingId);
    if (operationBookingId && operationBookingId !== normalizeId(ctx.releaseBookingId)) {
      return finishError(ctx, 409, "Отменённая запись не совпала с подтверждённой операцией", {
        code: "SUBSCRIPTION_BOOKING_RELEASE_OPERATION_MISMATCH",
      });
    }
    if (["FAILED", "RELEASED"].includes(String(releaseOperation.state || ""))) {
      return finishReleased(ctx, { operationFound: true, alreadyReleased: true });
    }
    if (!["PREPARED", "PENDING_CONFIRMATION", "CONFIRMED"].includes(String(releaseOperation.state || ""))) {
      return finishError(ctx, 409, "Операция дневного посещения требует ручной сверки", {
        code: "SUBSCRIPTION_BOOKING_RELEASE_STATE_UNSUPPORTED",
        state: toStr(releaseOperation.state),
      });
    }
    ctx.managedEntitlementOperationId = toStr(releaseOperation.managedEntitlementOperationId);
    ctx.managedSubscriptionInstanceId = toStr(releaseOperation.managedSubscriptionInstanceId);
    if (ctx.managedEntitlementOperationId) {
      ctx.releaseOperation = releaseOperation;
      if (ctx.ownerBookingReadback?.kind === "BOOKING_CANCELLED") {
        ctx.ownerBookingReadback.operationId = ctx.managedEntitlementOperationId;
      }
      ctx.entitlementReleaseNext = "local_operation_release";
      return prepareManagedEntitlementRelease(ctx, "BOOKING_CANCELLED", ctx.releaseBookingId);
    }
    return prepareOperationRelease(ctx, releaseOperation);
  }
  const operation = isObj(rows[0]) ? rows[0] : null;
  if (operation && operation.operationId === ctx.operationId && operation.lk2LegacyJoin !== undefined
    && (operation.lk2LegacyJoin !== true || ctx.lk2LegacyJoin !== true)) {
    return finishError(ctx, 409, "Привязка legacy операции изменилась", { code: "MANAGED_JOIN_V2_BINDING_CONFLICT" });
  }
  if (operation && operation.operationId === ctx.operationId
    && (ctx.managedJoinV2 !== undefined || operation.managedJoinV2 !== undefined)) {
    if (!managedJoinV2Request(operation.managedJoinV2) || !ctx.managedJoinV2
      || JSON.stringify(operation.managedJoinV2) !== JSON.stringify(ctx.managedJoinV2)
      || operation.tenantKey !== ctx.tenantKey || operation.actorClientId !== ctx.actorClientId
      || operation.exerciseId !== ctx.exerciseId || operation.clientSubscriptionId !== ctx.clientSubscriptionId) {
      return finishError(ctx, 409, "Привязка операции изменилась", { code: "MANAGED_JOIN_V2_BINDING_CONFLICT" });
    }
    if (["FAILED", "RELEASED"].includes(operation.state)
      || operationHasConfirmedCancellation(operation, ctx.cancelledSubscriptionBookings)) return managedJoinV2Pending(ctx);
  }

  const operationEnvironment = toStr(operation?.managedEnvironment);
  const expectedOperationEnvironment = ctx.managedEnforcement?.environment;
  const operationEnvironmentMatches = expectedOperationEnvironment === "DEV"
    ? operationEnvironment === "DEV"
    : [null, "PROD"].includes(operationEnvironment);
  if (operation && ctx.managedEnforcement?.enabled === true && !operationEnvironmentMatches) {
    return finishError(ctx, 409, "Окружение операции подписки не совпало", {
      code: "MANAGED_SUBSCRIPTION_OPERATION_ENVIRONMENT_MISMATCH",
    });
  }
  if (ctx.caller === "split_create_preflight" && operation
    && toStr(operation.operationId) === ctx.operationId && operation.precreateRejection) {
    return resumePrecreateRejection(ctx, operation);
  }
  if (ctx.caller === "split_create_preflight" && operation
    && toStr(operation.operationId) === ctx.operationId
    && operation.state === "PRECREATE_RESERVED") {
    const exactReservation = normalizeId(operation.exerciseId) === normalizeId(ctx.exerciseId)
      && normalizeId(operation.clientSubscriptionId) === normalizeId(ctx.clientSubscriptionId)
      && operation.planKey === ctx.planKey
      && operation.managedDecision?.policyDigest === ctx.managedRuntime?.policyDigest
      && toStr(operation.managedEntitlementOperationId)
      && toStr(operation.managedSubscriptionInstanceId) === ctx.managedRuntime?.subscriptionInstanceId;
    if (!exactReservation) {
      return finishPending(ctx, "Предварительный резерв не совпал с текущим контекстом", {
        code: "MANAGED_SUBSCRIPTION_PREFLIGHT_RESERVATION_MISMATCH",
      });
    }
    ctx.managedDecision = operation.managedDecision;
    ctx.managedEntitlementOperationId = toStr(operation.managedEntitlementOperationId);
    ctx.managedSubscriptionInstanceId = toStr(operation.managedSubscriptionInstanceId);
    return preparePrecreatedAttempt(ctx);
  }
  if (ctx.caller === "split_create_preflight" && operation
    && toStr(operation.operationId) === ctx.operationId
    && operation.state === "PRECREATE_ATTEMPTING") {
    const expectedRecoveryTarget = precreateRecoveryTarget(ctx);
    const exactReservation = expectedRecoveryTarget
      && exactPrecreateRecoveryTarget(operation.precreateRecoveryTarget, expectedRecoveryTarget)
      && normalizeId(operation.actorClientId) === normalizeId(ctx.actorClientId)
      && normalizeId(operation.clientSubscriptionId) === normalizeId(ctx.clientSubscriptionId)
      && operation.planKey === ctx.planKey
      && operation.managedDecision?.policyDigest === ctx.managedRuntime?.policyDigest
      && toStr(operation.managedEntitlementOperationId)
      && toStr(operation.managedSubscriptionInstanceId) === ctx.managedRuntime?.subscriptionInstanceId;
    if (!exactReservation) {
      return finishPending(ctx, "Попытка создания игры не совпала с точной целью восстановления", {
        code: "MANAGED_SUBSCRIPTION_PREFLIGHT_RECOVERY_TARGET_MISMATCH",
      });
    }
    ctx.precreateRecoveryTarget = expectedRecoveryTarget;
    ctx.precreatedAttemptOperation = operation;
    ctx.managedDecision = operation.managedDecision;
    ctx.managedEntitlementOperationId = toStr(operation.managedEntitlementOperationId);
    ctx.managedSubscriptionInstanceId = toStr(operation.managedSubscriptionInstanceId);
    return prepareUserGet(
      ctx,
      "precreated_attempt_lookup",
      `/end-user/api/v1/${ctx.tenantKey}/exercises?date=${encodeURIComponent(expectedRecoveryTarget.serviceDate)}&includePast=true&past=true&size=1000`,
    );
  }
  if (ctx.sameExerciseBooking) {
    if (operation
      && ctx.managedActivationRequired
      && operation.state === "CONFIRMED"
      && operation.activationState === "PENDING") {
      const stableBookingId = bookingId(ctx.sameExerciseBooking)
        || toStr(operation.bookingId || operation.upstreamBookingId);
      if (!stableBookingId) {
        return finishPending(ctx, "Активная запись Viva найдена без устойчивого bookingId и требует сверки");
      }
      ctx.confirmedBookingId = stableBookingId;
      ctx.activationOperationId = toStr(operation.operationId);
      ctx.managedEntitlementOperationId = toStr(operation.managedEntitlementOperationId);
      ctx.managedSubscriptionInstanceId = toStr(operation.managedSubscriptionInstanceId);
      if (ctx.managedEntitlementOperationId
        && operation.managedEntitlementState !== "CONFIRMED") {
        delete ctx.ownerBookingReadback;
        if (ownerConfirmationOperationMatches(ctx, operation, ctx.sameExerciseBooking)) {
          recordOwnerConfirmation(ctx, ctx.sameExerciseBooking, ctx.bookingsObservedAt);
        }
        return prepareManagedEntitlementConfirm(ctx);
      }
      return prepareManagedFirstUseActivation(ctx, stableBookingId);
    }
    if (operation && toStr(operation.operationId) === ctx.operationId) {
      const stableBookingId = bookingId(ctx.sameExerciseBooking)
        || toStr(operation.bookingId || operation.upstreamBookingId);
      if (!stableBookingId) {
        return finishPending(ctx, "Активная запись Viva найдена без устойчивого bookingId и требует сверки");
      }
      ctx.immediateBookingId = stableBookingId;
      ctx.managedEntitlementOperationId = toStr(operation.managedEntitlementOperationId);
      ctx.managedSubscriptionInstanceId = toStr(operation.managedSubscriptionInstanceId);
      return prepareConfirmedUpdate(ctx, ctx.sameExerciseBooking, operation);
    }
    return finishError(ctx, 409, "По этому абонементу уже есть запись на выбранное событие", {
      code: DAILY_LIMIT_CODE,
      existingEvent: eventSummary(ctx.sameExerciseBooking),
    });
  }

  const now = new Date();
  const confirmedOperationWasCancelled = operationHasConfirmedCancellation(
    operation,
    ctx.cancelledSubscriptionBookings,
  );
  if (!operation && ctx.action === "book" && ctx.category === "tournament"
    && !ctx.tournamentLevelGateChecked && tournamentLevelGateEnabled()) {
    return prepareTournamentLevelDecision(ctx, rows);
  }
  if (!operation) {
    ctx.step = "operation_insert";
    msg._subscriptionBooking = ctx;
    msg.payload = {
      _id: ctx.operationKey,
      tenantKey: ctx.tenantKey,
      clientSubscriptionId: ctx.clientSubscriptionId,
      serviceDate: ctx.serviceDate,
      operationId: ctx.operationId,
      actorClientId: ctx.actorClientId,
      exerciseId: ctx.exerciseId,
      category: ctx.category,
      planKey: ctx.planKey || null,
      limitMode: ctx.limitMode,
      managedEnvironment: ctx.managedEnforcement?.environment || null,
      managedDecision: ctx.managedDecision || null,
      ...(ctx.managedJoinV2 ? { managedJoinV2: ctx.managedJoinV2 } : {}),
    ...(ctx.lk2LegacyJoin === true ? { lk2LegacyJoin: true } : {}),
      activationState: ctx.managedActivationRequired ? "PENDING" : "NOT_REQUIRED",
      state: "PREPARED",
      attempts: 0,
      leaseUntil: new Date(now.getTime() + PREPARED_LEASE_MS).toISOString(),
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
    delete msg.error;
    return emit(OUTPUT_MONGO_INSERT);
  }

  if (operation.precreatedEntitlementReserved === true
    || operation.state === "PRECREATE_RECONCILIATION_REQUIRED"
    || toStr(operation.precreateReconciliationCode)
      === "MANAGED_SUBSCRIPTION_PREFLIGHT_CREATE_RECONCILIATION_REQUIRED") {
    return finishPending(ctx, "Созданная игра и резерв подписки требуют ручной сверки", {
      code: "MANAGED_SUBSCRIPTION_PREFLIGHT_CREATE_RECONCILIATION_REQUIRED",
    });
  }

  if (toStr(operation.operationId) === ctx.operationId) {
    if (operation.state === "CONFIRMED") {
      if (confirmedOperationWasCancelled) return prepareOperationReclaim(ctx, operation, now);
      return finishPending(
        ctx,
        "Подтверждённая ранее запись не найдена среди активных и требует сверки с Viva",
        { code: "SUBSCRIPTION_BOOKING_CONFIRMED_RECONCILIATION_REQUIRED" },
      );
    }
    if (operation.state === "FAILED") {
      return prepareOperationReclaim(ctx, operation, now);
    }
    if (operation.state === "PENDING_CONFIRMATION") {
      const pendingUntil = Date.parse(String(operation.pendingUntil || ""));
      if (!Number.isFinite(pendingUntil) || pendingUntil > now.getTime()) {
        return finishPending(ctx, "Предыдущая попытка ещё ожидает подтверждения Viva");
      }
      return prepareExpiredPendingReconciliation(ctx, operation);
    }
    if (operation.state === "PRECREATE_RESERVING") {
      const precreateLeaseUntil = Date.parse(String(operation.precreateLeaseUntil || ""));
      if (!Number.isFinite(precreateLeaseUntil) || precreateLeaseUntil > now.getTime()) {
        return finishPending(ctx, "Предварительный резерв подписки ещё выполняется");
      }
      return prepareManagedEntitlementReserve(ctx);
    }
    if (operation.state === "PREPARED") return preparePreaccept(ctx);
  }

  const leaseUntil = Date.parse(String(operation.leaseUntil || ""));
  const pendingUntil = Date.parse(String(operation.pendingUntil || ""));
  if (
    (operation.state === "PENDING_CONFIRMATION" && (!Number.isFinite(pendingUntil) || pendingUntil > now.getTime()))
    || ["PRECREATE_RESERVING", "PRECREATE_RESERVED", "PRECREATE_ATTEMPTING"].includes(operation.state)
    || (operation.state === "PREPARED" && Number.isFinite(leaseUntil) && leaseUntil > now.getTime())
  ) {
    return finishPending(ctx, "Другая операция уже резервирует дневное посещение");
  }

  if (operation.state === "PENDING_CONFIRMATION") {
    return prepareExpiredPendingReconciliation(ctx, operation);
  }

  const reclaimable = ["FAILED", "RELEASED"].includes(String(operation.state || ""))
    || (operation.state === "CONFIRMED" && confirmedOperationWasCancelled)
    || (operation.state === "PREPARED" && (!Number.isFinite(leaseUntil) || leaseUntil <= now.getTime()));
  if (!reclaimable) {
    const details = operation.state === "CONFIRMED"
      ? { code: "SUBSCRIPTION_BOOKING_CONFIRMED_RECONCILIATION_REQUIRED" }
      : null;
    return finishPending(ctx, "Дневное посещение уже обрабатывается или требует сверки с Viva", details);
  }
  return prepareOperationReclaim(ctx, operation, now);
}

if (ctx.step === "expired_pending_reconciliation") {
  const operation = ctx.expiredPendingOperation;
  if (!operation || !isHttpOk(msg.statusCode) || !hasCompleteBookingList(msg.payload)) {
    return finishPending(ctx, "Просроченная операция требует сверки с Viva");
  }
  const actorClientId = normalizeId(operation.actorClientId);
  const clientSubscriptionId = normalizeId(operation.clientSubscriptionId);
  if (!actorClientId || !clientSubscriptionId) {
    return finishPending(ctx, "Просроченная операция не содержит устойчивой идентичности для сверки");
  }
  const actorBookings = extractItems(msg.payload).filter((booking) => (
    isObj(booking) && normalizeId(bookingClientId(booking)) === actorClientId
  ));
  if (actorBookings.some((booking) => !bookingSubscriptionId(booking))) {
    return finishPending(ctx, "Viva вернула запись без связи с абонементом; требуется сверка");
  }
  const exactBookings = actorBookings.filter((booking) => (
    normalizeId(bookingSubscriptionId(booking)) === clientSubscriptionId
  ));
  if (exactBookings.some((booking) => !isInactiveBooking(booking))) {
    return finishPending(ctx, "Просроченная операция подтверждена активной записью Viva");
  }
  ctx.managedEntitlementOperationId = toStr(operation.managedEntitlementOperationId);
  ctx.managedSubscriptionInstanceId = toStr(operation.managedSubscriptionInstanceId);
  if (ctx.managedEntitlementOperationId) {
    ctx.managedEnvironment = toStr(operation.managedEnvironment) || "PROD";
    ctx.entitlementReleaseNext = "expired_pending_release";
    return prepareManagedEntitlementRelease(ctx, "PROVIDER_REJECTED");
  }
  return prepareExpiredPendingRelease(ctx, operation);
}

if (ctx.step === "operation_expired_pending_release") {
  if (msg.error || Number(mongoMatched(msg.payload) || 0) < 1) {
    return finishPending(ctx, "Просроченная операция была изменена параллельно и требует повторной проверки");
  }
  return prepareOperationFind(ctx);
}

if (ctx.step === "operation_insert") {
  if (msg.error || !mongoInserted(msg.payload, ctx.operationKey)) {
    return finishPending(ctx, "Другая операция одновременно заняла дневное посещение");
  }
  return preparePreaccept(ctx);
}

if (ctx.step === "precreated_attempt_lookup") {
  const operation = ctx.precreatedAttemptOperation;
  const recoveryTarget = ctx.precreateRecoveryTarget;
  if (!operation || !recoveryTarget || !isHttpOk(msg.statusCode)
    || !hasBookingListShape(msg.payload) || !hasCompleteBookingList(msg.payload)) {
    return finishPending(ctx, "Список Viva для восстановления создания игры недоступен или неполон", {
      code: "MANAGED_SUBSCRIPTION_PREFLIGHT_CREATE_RECONCILIATION_REQUIRED",
    });
  }
  const matches = extractItems(msg.payload).filter((exercise) => (
    isObj(exercise) && exerciseMatchesPrecreateRecovery(exercise, recoveryTarget)
  ));
  if (matches.length !== 1) {
    return finishPending(ctx, "Созданную игру нельзя однозначно восстановить по точной цели", {
      code: "MANAGED_SUBSCRIPTION_PREFLIGHT_CREATE_RECONCILIATION_REQUIRED",
      recoveryMatchCount: matches.length,
    });
  }
  const recoveredExerciseId = toStr(matches[0].id || matches[0].exerciseId || matches[0].uuid);
  const storedExerciseId = normalizeId(operation.exerciseId);
  if (!recoveredExerciseId || (storedExerciseId !== normalizeId(recoveryTarget.placeholderExerciseId)
    && storedExerciseId !== normalizeId(recoveredExerciseId))) {
    return finishPending(ctx, "Сохранённая операция расходится с найденной игрой Viva", {
      code: "MANAGED_SUBSCRIPTION_PREFLIGHT_RECOVERY_TARGET_MISMATCH",
    });
  }
  delete ctx.precreatedAttemptOperation;
  return preparePrecreatedRecoveryBind(ctx, operation, recoveredExerciseId);
}

if (ctx.step === "operation_precreated_recover") {
  if (msg.error || Number(mongoMatched(msg.payload) || 0) < 1) {
    return finishPending(ctx, "Найденная игра Viva ожидает атомарной локальной привязки", {
      code: "MANAGED_SUBSCRIPTION_PREFLIGHT_RECOVERY_BIND_PENDING",
    });
  }
  return finishManagedCreatePreflight(ctx, "PREFLIGHT_CREATE_RECOVERED");
}

if (ctx.step === "operation_reclaim") {
  if (msg.error || Number(mongoMatched(msg.payload) || 0) < 1) {
    return finishPending(ctx, "Другая операция одновременно заняла дневное посещение");
  }
  return preparePreaccept(ctx);
}

if (ctx.step === "operation_preaccept") {
  if (msg.error || Number(mongoMatched(msg.payload) || 0) < 1) {
    return finishPending(ctx, "Не удалось подтвердить владельца атомарной операции");
  }
  if (ctx.caller === "split_create_preflight") {
    return prepareManagedRuntimeContext(ctx, "managed_runtime_recheck");
  }
  return prepareUserGet(
    ctx,
    "exercise_recheck",
    `/end-user/api/v1/${ctx.tenantKey}/exercises/${encodeURIComponent(ctx.exerciseId)}`,
  );
}

if (ctx.step === "operation_precreated_promote") {
  if (msg.error || Number(mongoMatched(msg.payload) || 0) < 1) {
    return finishPending(ctx, "Предварительный резерв изменился до записи Viva", {
      code: "MANAGED_SUBSCRIPTION_PREFLIGHT_PROMOTION_PENDING",
    });
  }
  return prepareBookingCreate(ctx);
}

if (ctx.step === "operation_precreated_reconciliation") {
  return finishPending(ctx, "Созданная игра требует сверки; резерв подписки сохранён", {
    code: "MANAGED_SUBSCRIPTION_PREFLIGHT_CREATE_RECONCILIATION_REQUIRED",
    localBindingConfirmed: !msg.error && mongoMatched(msg.payload) === 1,
  });
}

if (ctx.step === "operation_precreated_attempt") {
  if (msg.error || Number(mongoMatched(msg.payload) || 0) < 1) {
    return finishPending(ctx, "Не удалось зафиксировать попытку создания игры до Viva", {
      code: "MANAGED_SUBSCRIPTION_PREFLIGHT_ATTEMPT_BIND_PENDING",
    });
  }
  return finishManagedCreatePreflight(ctx);
}

if (ctx.step === "operation_precreate_abort") {
  if (msg.error || Number(mongoMatched(msg.payload) || 0) < 1) {
    if (ctx.durablePrecreateRejection) return preparePrecreateRejectionRead(ctx);
    return finishPending(ctx, "Льгота освобождена, но локальный резерв требует сверки", {
      code: "MANAGED_SUBSCRIPTION_PREFLIGHT_ABORT_BIND_PENDING",
    });
  }
  const failure = ctx.finalFailure || {};
  return finishError(
    ctx,
    Number(failure.statusCode) || 409,
    toStr(failure.message) || "Viva отклонила создание игры",
    { code: toStr(failure.rawCode) || "VIVA_EXERCISE_CREATE_REJECTED" },
  );
}

if (ctx.step === "booking_create") {
  const statusCode = Number(msg.statusCode) || null;
  if (!isHttpOk(statusCode)) {
    const rawMessage = toStr(msg.payload?.message || msg.payload?.error || msg.error?.message);
    if (statusCode && statusCode >= 400 && statusCode < 500 && statusCode !== 408) {
      if (ctx.managedEntitlementOperationId) {
        ctx.finalFailure = {
          statusCode,
          message: rawMessage || "Viva отклонила создание записи",
          rawCode: toStr(msg.payload?.code),
        };
        ctx.entitlementReleaseNext = "persist_failure";
        delete ctx.ownerBookingReadback;
        // Preserve ambiguity for timeout, conflict, throttling, transport errors and unknown responses.
        if (!msg.error && [400, 401, 403, 404, 405, 410, 415, 422].includes(statusCode)) {
          recordOwnerReadback(ctx, "PROVIDER_REJECTED", null);
        }
        return prepareManagedEntitlementRelease(ctx, "PROVIDER_REJECTED");
      }
      return prepareFailedUpdate(
        ctx,
        statusCode,
        rawMessage || "Viva отклонила создание записи",
        toStr(msg.payload?.code),
      );
    }
    return finishPending(ctx, "Результат создания записи в Viva пока неизвестен");
  }
  ctx.correlationId = extractCorrelationId(msg.payload);
  ctx.immediateBookingId = bookingId(msg.payload) || null;
  const nowIso = new Date().toISOString();
  return prepareMongoUpdate(ctx, "operation_accept", {
    _id: ctx.operationKey,
    operationId: ctx.operationId,
    state: "PENDING_CONFIRMATION",
  }, {
    $set: {
      acceptedAt: nowIso,
      correlationId: ctx.correlationId || null,
      upstreamBookingId: ctx.immediateBookingId || null,
      updatedAt: nowIso,
    },
  });
}

if (ctx.step === "operation_accept") {
  if (msg.error || Number(mongoMatched(msg.payload) || 0) < 1) {
    return finishPending(ctx, "Viva приняла запрос; локальное подтверждение ещё выполняется");
  }
  return prepareUserGet(ctx, "confirmation_bookings", `/end-user/api/v2/${ctx.tenantKey}/bookings?size=1000`);
}

if (ctx.step === "confirmation_bookings") {
  if (!isHttpOk(msg.statusCode)) {
    return finishPending(ctx, "Viva приняла запрос; список записей ещё недоступен");
  }
  if (!hasBookingListShape(msg.payload)) {
    return finishPending(ctx, "Viva приняла запрос; формат списка записей требует повторной проверки");
  }
  if (ctx.managedJoinV2) {
    if (msg.error || Number(msg.statusCode) !== 200
      || msg.responseUrl !== `${VIVA_API_BASE}/end-user/api/v2/${ctx.tenantKey}/bookings?size=1000`) return managedJoinV2Pending(ctx);
    const matches = extractItems(msg.payload).filter(booking => isObj(booking) && !isInactiveBooking(booking)
      && normalizeId(bookingExerciseId(booking)) === normalizeId(ctx.exerciseId)
      && normalizeId(bookingSubscriptionId(booking)) === normalizeId(ctx.clientSubscriptionId)
      && normalizeId(bookingClientId(booking)) === normalizeId(ctx.actorClientId)
      && eventDate(booking) === ctx.serviceDate);
    if (!hasCompleteBookingList(msg.payload) || matches.length !== 1
      || !toStr(bookingId(matches[0]))
      || (ctx.immediateBookingId && bookingId(matches[0]) !== ctx.immediateBookingId)) return managedJoinV2Pending(ctx);
    return prepareConfirmedUpdate(ctx, matches[0]);
  }
  const confirmed = extractItems(msg.payload).find((booking) => (
    isObj(booking)
    && !isInactiveBooking(booking)
    && normalizeId(bookingExerciseId(booking)) === normalizeId(ctx.exerciseId)
    && normalizeId(bookingSubscriptionId(booking)) === normalizeId(ctx.clientSubscriptionId)
  ));
  if (!confirmed) {
    return finishPending(ctx, "Viva приняла запрос; запись ещё не появилась в активных");
  }
  if (!bookingId(confirmed) && !ctx.immediateBookingId) {
    return finishPending(ctx, "Viva показала запись без устойчивого bookingId; требуется повторная проверка");
  }
  return prepareConfirmedUpdate(ctx, confirmed);
}

if (ctx.step === "operation_confirm") {
  if (msg.error || Number(mongoMatched(msg.payload) || 0) < 1) {
    return finishPending(ctx, "Запись появилась в Viva; локальное подтверждение ещё выполняется");
  }
  if (ctx.managedEntitlementOperationId && ctx.managedEntitlementConfirmed !== true) {
    return prepareManagedEntitlementConfirm(ctx);
  }
  if (ctx.managedActivationRequired) {
    return prepareManagedFirstUseActivation(ctx, ctx.confirmedBookingId);
  }
  return finishConfirmed(ctx, ctx.confirmedBookingId, 201);
}

if (ctx.step === "managed_entitlement_confirm") {
  if (ctx.managedJoinV2 && (msg.error || Number(msg.statusCode) !== 200
    || msg.responseUrl !== `${managedEntitlementConfig().apiBase}/internal/subscriptions/entitlements/confirm`)) return managedJoinV2Pending(ctx);
  const result = unwrapRecord(msg.payload);
  if (!isHttpOk(msg.statusCode) || !result || result.schemaVersion !== 1
    || result.outcome !== "CONFIRMED"
    || result.operationId !== ctx.managedEntitlementOperationId
    || result.subscriptionInstanceId !== (
      ctx.managedRuntime?.subscriptionInstanceId || ctx.managedSubscriptionInstanceId
    )
    || result.operationState !== "CONFIRMED"
    || !Number.isInteger(result.aggregateRevision) || result.aggregateRevision < 1) {
    return finishPending(ctx, "Запись подтверждена Viva; подтверждение льготы в ЦУП ожидает повтора", {
      code: "SUBSCRIPTION_ENTITLEMENT_CONFIRM_PENDING",
      upstreamStatus: Number(msg.statusCode) || null,
    });
  }
  ctx.managedEntitlementConfirmed = true;
  return prepareManagedEntitlementConfirmedUpdate(ctx);
}

if (ctx.step === "operation_entitlement_confirm") {
  if (msg.error || Number(mongoMatched(msg.payload) || 0) < 1) {
    return finishPending(ctx, "Льгота подтверждена в ЦУП; локальная связь ожидает сверки", {
      code: "SUBSCRIPTION_ENTITLEMENT_CONFIRM_BIND_PENDING",
    });
  }
  if (ctx.managedActivationRequired) {
    return prepareManagedFirstUseActivation(ctx, ctx.confirmedBookingId);
  }
  return finishConfirmed(ctx, ctx.confirmedBookingId, 201);
}

if (ctx.step === "managed_first_use_activation") {
  const activation = unwrapRecord(msg.payload);
  if (!isHttpOk(msg.statusCode)
    || !activation
    || activation.schemaVersion !== 1
    || !["ACTIVATED", "ALREADY_ACTIVE"].includes(activation.outcome)
    || activation.state !== "ACTIVE"
    || activation.subscriptionInstanceId !== ctx.managedRuntime?.subscriptionInstanceId
    || !Number.isInteger(activation.revision)
    || !finiteDate(activation.activeFrom)
    || !finiteDate(activation.activeTo)) {
    return finishPending(ctx, "Запись подтверждена Viva; активация подписки в ЦУП ожидает повтора", {
      code: "SUBSCRIPTION_ACTIVATION_PENDING",
      upstreamStatus: Number(msg.statusCode) || null,
    });
  }
  return prepareActivationConfirmedUpdate(ctx, activation);
}

if (ctx.step === "operation_activation_confirm") {
  if (msg.error || Number(mongoMatched(msg.payload) || 0) < 1) {
    return finishPending(ctx, "Подписка активирована; локальная операция ожидает повторной сверки");
  }
  return finishConfirmed(ctx, ctx.confirmedBookingId, 201);
}

if (ctx.step === "operation_fail") {
  if (ctx.managedEntitlementOperationId
    && ctx.managedEntitlementReleased !== true
    && ctx.entitlementReleaseNext !== "finish_failure") {
    ctx.entitlementReleaseNext = "finish_failure";
    return prepareManagedEntitlementRelease(ctx, "PROVIDER_REJECTED");
  }
  const failure = ctx.finalFailure || {};
  return finishError(
    ctx,
    Number(failure.statusCode) || 409,
    toStr(failure.message) || "Viva отклонила создание записи",
    { code: toStr(failure.rawCode) || "VIVA_SUBSCRIPTION_BOOKING_REJECTED" },
  );
}

if (ctx.step === "managed_entitlement_release") {
  if (ctx.managedSelfLeave) {
    // Neither HTTP 200 nor the release envelope proves applied compensation.
    // Read the canonical operation on both successful and ambiguous responses.
    return managedLeaveReadback(ctx);
  }
  const result = unwrapRecord(msg.payload);
  if (!isHttpOk(msg.statusCode) || !result || result.schemaVersion !== 1
    || result.outcome !== "RELEASED"
    || result.operationId !== ctx.managedEntitlementOperationId
    || result.subscriptionInstanceId !== (
      ctx.managedRuntime?.subscriptionInstanceId || ctx.managedSubscriptionInstanceId
    )
    || !["FAILED", "COMPENSATED"].includes(result.operationState)
    || !Number.isInteger(result.aggregateRevision) || result.aggregateRevision < 1) {
    return finishPending(ctx, "Резерв льготы требует ручной сверки после неуспешного освобождения", {
      code: "SUBSCRIPTION_ENTITLEMENT_RELEASE_PENDING",
      upstreamStatus: Number(msg.statusCode) || null,
    });
  }
  ctx.managedEntitlementReleased = true;
  const next = ctx.entitlementReleaseNext;
  delete ctx.entitlementReleaseNext;
  if (next === "local_operation_release") {
    const operation = ctx.releaseOperation;
    delete ctx.releaseOperation;
    if (!isObj(operation)) {
      return finishPending(ctx, "Льгота освобождена; локальная операция требует сверки", {
        code: "SUBSCRIPTION_BOOKING_RELEASE_OPERATION_MISSING",
      });
    }
    return prepareOperationRelease(ctx, operation);
  }
  if (next === "expired_pending_release") {
    if (!isObj(ctx.expiredPendingOperation)) {
      return finishPending(ctx, "Льгота освобождена; просроченная операция требует сверки", {
        code: "SUBSCRIPTION_EXPIRED_OPERATION_MISSING",
      });
    }
    return prepareExpiredPendingRelease(ctx, ctx.expiredPendingOperation);
  }
  if (next === "persist_failure") {
    const failure = ctx.finalFailure || {};
    return prepareFailedUpdate(
      ctx,
      Number(failure.statusCode) || 409,
      toStr(failure.message) || "Viva отклонила создание записи",
      toStr(failure.rawCode) || "VIVA_SUBSCRIPTION_BOOKING_REJECTED",
    );
  }
  if (next === "precreate_abort") {
    return preparePrecreateAbortUpdate(ctx);
  }
  if (next === "pricing_not_configured") {
    return prepareFailedUpdate(
      ctx,
      409,
      "Доплата по льготе рассчитана, но её точная передача в Viva ещё не подключена",
      "MANAGED_SUBSCRIPTION_PROVIDER_PRICING_NOT_CONFIGURED",
    );
  }
  if (next === "finish_failure") {
    const failure = ctx.finalFailure || {};
    return finishError(
      ctx,
      Number(failure.statusCode) || 409,
      toStr(failure.message) || "Viva отклонила создание записи",
      { code: toStr(failure.rawCode) || "VIVA_SUBSCRIPTION_BOOKING_REJECTED" },
    );
  }
  return finishPending(ctx, "Льгота освобождена; продолжение операции требует сверки", {
    code: "SUBSCRIPTION_ENTITLEMENT_RELEASE_CONTINUATION_MISSING",
  });
}

if (ctx.step === "operation_release") {
  if (msg.error) {
    return finishError(ctx, 502, "Не удалось освободить дневное посещение", {
      code: "SUBSCRIPTION_BOOKING_RELEASE_PERSISTENCE_FAILED",
    });
  }
  if (Number(mongoMatched(msg.payload) || 0) < 1) {
    return finishPending(ctx, "Состояние дневного посещения изменилось; требуется повторная сверка", {
      code: "SUBSCRIPTION_BOOKING_RELEASE_RACE",
    });
  }
  return finishReleased(ctx, {
    operationFound: true,
    previousState: ctx.releasePreviousState || null,
  });
}

return finishError(ctx, 500, "Неизвестный этап серверной записи по абонементу", {
  code: "SUBSCRIPTION_BOOKING_STEP_UNSUPPORTED",
  step: ctx.step || null,
});
