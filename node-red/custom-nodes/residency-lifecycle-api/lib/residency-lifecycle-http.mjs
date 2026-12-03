// Transport-neutral HTTP contract for the LK1 residency lifecycle.
//
// The Node-RED gateway (or a future owner service) verifies the LK bearer and passes
// the authenticated actor here. This module owns routing, request validation, stable
// error codes and cache/privacy headers; the lifecycle engine owns the state machine.

import { ResidencyLifecycleError } from "./residency-lifecycle.mjs";

const MAX_BODY_BYTES = 16 * 1024;
const IDEMPOTENCY_MIN = 16;
const IDEMPOTENCY_MAX = 128;

const ROUTES = Object.freeze([
  { method: "GET", pattern: /^\/lk\/residency\/pilot-access$/, name: "pilotAccess" },
  { method: "GET", pattern: /^\/lk\/residency\/catalog$/, name: "catalog" },
  { method: "GET", pattern: /^\/lk\/residency\/status$/, name: "status" },
  { method: "POST", pattern: /^\/lk\/residency\/orders$/, name: "create", idempotent: true },
  { method: "GET", pattern: /^\/lk\/residency\/orders$/, name: "orders" },
  { method: "GET", pattern: /^\/lk\/residency\/orders\/([0-9a-f-]{36})$/, name: "order", params: ["orderId"] },
  { method: "GET", pattern: /^\/lk\/residency\/orders\/([0-9a-f-]{36})\/payment$/, name: "payment", params: ["orderId"] },
  { method: "POST", pattern: /^\/lk\/residency\/orders\/([0-9a-f-]{36})\/reconcile$/, name: "reconcile", idempotent: true, params: ["orderId"] },
  { method: "POST", pattern: /^\/lk\/residency\/orders\/([0-9a-f-]{36})\/cancel$/, name: "cancel", idempotent: true, params: ["orderId"] },
]);

const baseHeaders = (origin) => ({
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
  "Access-Control-Allow-Origin": origin,
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Idempotency-Key, X-Correlation-ID, X-Residency-Return-Target",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  Vary: "Origin",
});

function normalizedHeaders(headers) {
  const out = {};
  for (const [key, value] of Object.entries(headers || {})) {
    if (typeof value === "string") out[key.toLowerCase()] = value;
    else if (Array.isArray(value)) out[key.toLowerCase()] = value.join(",");
  }
  return out;
}

function parseBody(body, headers) {
  if (body === undefined || body === null || body === "") return {};
  if (Buffer.isBuffer(body)) {
    if (body.length > MAX_BODY_BYTES) throw new ResidencyLifecycleError(413, "RESIDENCY_REQUEST_TOO_LARGE", "Request body is too large");
    body = body.toString("utf8");
  }
  if (typeof body !== "string") {
    if (typeof body === "object" && !Array.isArray(body)) return body;
    throw new ResidencyLifecycleError(400, "RESIDENCY_REQUEST_INVALID", "Invalid request body");
  }
  if (Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES) throw new ResidencyLifecycleError(413, "RESIDENCY_REQUEST_TOO_LARGE", "Request body is too large");
  const contentType = headers["content-type"] || "";
  if (contentType && !/^application\/json\b/i.test(contentType)) {
    throw new ResidencyLifecycleError(415, "RESIDENCY_CONTENT_TYPE_INVALID", "application/json is required");
  }
  let parsed;
  try { parsed = JSON.parse(body); } catch { throw new ResidencyLifecycleError(400, "RESIDENCY_REQUEST_INVALID", "Invalid JSON"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ResidencyLifecycleError(400, "RESIDENCY_REQUEST_INVALID", "A JSON object is required");
  }
  return parsed;
}

function readIdempotencyKey(headers) {
  const value = headers["idempotency-key"];
  if (typeof value !== "string" || value.length < IDEMPOTENCY_MIN || value.length > IDEMPOTENCY_MAX
    || /\s/.test(value) || value.trim() !== value) {
    throw new ResidencyLifecycleError(400, "RESIDENCY_IDEMPOTENCY_KEY_REQUIRED", "A 16-128 character Idempotency-Key is required");
  }
  return value;
}

function correlationId(headers) {
  const value = headers["x-correlation-id"];
  if (typeof value === "string" && /^[A-Za-z0-9._:-]{8,128}$/.test(value)) return value;
  return "corr:" + cryptoRandomId();
}

function cryptoRandomId() {
  // Node 18+; the gateway already runs on a modern Node runtime.
  return globalThis.crypto?.randomUUID?.() || "00000000-0000-4000-8000-000000000000";
}

/**
 * @param {object} deps
 * @param {(actor: {tenantId: string, userId: string, providerClientId?: string, actorToken?: string}) => object} deps.createLifecycle
 * @param {string} [deps.allowOrigin]
 * @param {function} [deps.createPolicy] Authorization for a new lifecycle order.
 * @param {function} [deps.pilotPolicy] Authorization for entry to the pilot screen.
 */
export function createResidencyLifecycleApi({ createLifecycle, allowOrigin = "*", createPolicy, pilotPolicy, previewOnly = false, groupOnly = false, sequentialTraining = false, sequentialGames = false, sequentialCreateReturn = false, sequentialJoinOnly = false, sequentialCreateOnly = false, sequentialTournament = false, readRaBoostContext }) {
  if (typeof createLifecycle !== "function") throw new Error("RESIDENCY_CREATE_LIFECYCLE_REQUIRED");
  if (typeof allowOrigin !== "string" || !allowOrigin) throw new Error("RESIDENCY_ORIGIN_INVALID");
  // Missing policy is a closed gate, never "allow everyone". Only the Node-RED transport
  // passes a policy built from verified configuration; unit tests pass an explicit one.
  const unavailable = () => ({
    allowed: false, statusCode: 503, code: "RESIDENCY_CREATE_POLICY_INVALID",
    message: "Residency pilot access is not configured",
  });

  function respond(statusCode, payload, correlation, origin) {
    return { statusCode, headers: { ...baseHeaders(origin), "X-Correlation-ID": correlation }, body: payload };
  }

  function errorResponse(error, correlation, origin) {
    if (error instanceof ResidencyLifecycleError) {
      const body = { code: error.code, message: error.message };
      if (error.details && typeof error.details === "object") body.details = error.details;
      return respond(error.statusCode, body, correlation, origin);
    }
    const status = Number(error?.statusCode);
    if (Number.isInteger(status) && status >= 400 && status <= 599 && typeof error?.code === "string") {
      const message = status < 500 ? String(error.message || "Request failed") : "Upstream request could not be completed";
      return respond(status, { code: error.code, message }, correlation, origin);
    }
    return respond(500, { code: "RESIDENCY_INTERNAL", message: "Internal error" }, correlation, origin);
  }

  async function handle(request) {
    const method = String(request?.method || "").toUpperCase();
    const rawPath = String(request?.path || "");
    const path = rawPath.split("?")[0];
    const query = new URLSearchParams(rawPath.includes("?") ? rawPath.slice(rawPath.indexOf("?") + 1) : "");
    const headers = normalizedHeaders(request?.headers);
    const origin = allowOrigin;
    const correlation = correlationId(headers);
    if (method === "OPTIONS") {
      return { statusCode: 204, headers: { ...baseHeaders(origin), "X-Correlation-ID": correlation }, body: null };
    }
    const route = ROUTES.find((candidate) => candidate.method === method && candidate.pattern.test(path));
    if (!route) return respond(404, { code: "RESIDENCY_ROUTE_NOT_FOUND", message: "Route not found" }, correlation, origin);

    const actor = request.actor;
    if (!actor || typeof actor !== "object" || typeof actor.tenantId !== "string" || typeof actor.userId !== "string"
      || !actor.tenantId || !actor.userId) {
      return respond(401, { code: "RESIDENCY_AUTH_REQUIRED", message: "Authentication required" }, correlation, origin);
    }
    const returnTarget = headers["x-residency-return-target"];
    const groupReturn = groupOnly && returnTarget === "lk1training";
    const groupAttempt = groupReturn && route.name === "orders" && query.get("state") === "attempt";
    const groupCatalogCheck = groupReturn && ["catalog", "status"].includes(route.name);
    const preservedPreview = groupOnly && !groupAttempt && !groupCatalogCheck && ["catalog", "status", "orders"].includes(route.name);
    if (groupCatalogCheck && !sequentialTraining) {
      return respond(404, { code: "RESIDENCY_ROUTE_NOT_FOUND", message: "Route not found" }, correlation, origin);
    }
    if (groupOnly && ((route.name === "order" && !groupReturn) || route.name === "payment")) {
      return respond(404, { code: "RESIDENCY_ROUTE_NOT_FOUND", message: "Route not found" }, correlation, origin);
    }

    if (route.name === "order" && ["lk1game", "lk1tournament"].includes(returnTarget) && rawPath.includes("?")) {
      return respond(404, { code: "RESIDENCY_ROUTE_NOT_FOUND", message: "Route not found" }, correlation, origin);
    }
    if (route.name === "order" && query.getAll("state").includes("ra-boost")) {
      if (!readRaBoostContext || query.size !== 1) {
        return respond(404, { code: "RESIDENCY_ROUTE_NOT_FOUND", message: "Route not found" }, correlation, origin);
      }
      try {
        const [, purchaseKey] = route.pattern.exec(path);
        return respond(200, await readRaBoostContext({ actor, purchaseKey }), correlation, origin);
      } catch (error) { return errorResponse(error, correlation, origin); }
    }
    if (previewOnly && !["pilotAccess", "catalog", "status", "orders"].includes(route.name)) {
      return route.name === "create"
        ? respond(503, { code: "RESIDENCY_ORDERS_DISABLED", message: "New residency orders are disabled" }, correlation, origin)
        : respond(404, { code: "RESIDENCY_ROUTE_NOT_FOUND", message: "Route not found" }, correlation, origin);
    }
    // In checkout mode, existing orders and bank returns bypass the hot admission switch.
    if (previewOnly || preservedPreview || groupCatalogCheck || route.name === "create" || route.name === "pilotAccess") {
      const policy = route.name === "create" ? createPolicy : pilotPolicy;
      const sequential = (groupCatalogCheck && sequentialTraining)
        || (route.name === "pilotAccess" && query.size === 1 && query.get("purpose") === "sequential"
          && (sequentialTraining || sequentialGames || sequentialTournament));
      let decision;
      try { decision = await (policy ?? unavailable)({ tenantId: actor.tenantId, userId: actor.userId }, { sequential }); }
      catch { decision = unavailable(); }
      if (!decision || decision.allowed !== true) {
        return respond(Number.isInteger(decision?.statusCode) ? decision.statusCode : 503, {
          code: typeof decision?.code === "string" ? decision.code : "RESIDENCY_CREATE_NOT_ALLOWED",
          message: typeof decision?.message === "string" ? decision.message : "New residency orders are not allowed",
        }, correlation, origin);
      }
      if (route.name === "pilotAccess") {
        const canCreate = !previewOnly && decision.canCreate === true && (!groupOnly || sequential);
        return respond(200, { schemaVersion: 1, canCreate,
          ...(canCreate && sequentialTraining ? { sequentialTraining: true } : {}),
          ...(!groupOnly && !previewOnly && sequentialGames && decision.canCreate === true ? { sequentialGames: true, ...(sequentialJoinOnly ? { sequentialJoinOnly: true } : {}), ...(sequentialCreateOnly ? { sequentialCreateOnly: true } : {}) } : {}) }, correlation, origin);
      }
    }
    let lifecycle;
    try { lifecycle = createLifecycle(actor); }
    catch { return errorResponse(new Error("factory"), correlation, origin); }

    try {
      const match = route.pattern.exec(path);
      const params = {};
      for (let index = 0; route.params && index < route.params.length; index += 1) params[route.params[index]] = match[index + 1];
      if (route.idempotent) readIdempotencyKey(headers);

      if (route.name === "catalog") return respond(200, await lifecycle.catalog({ tenantId: actor.tenantId, userId: actor.userId }), correlation, origin);
      if (route.name === "status") return respond(200, await lifecycle.status({ tenantId: actor.tenantId, userId: actor.userId }), correlation, origin);
      if (route.name === "create") {
        const body = parseBody(request.body, headers);
        if (Object.keys(body).some((key) => !["mode", "expectedTotalMinor", "expectedProductId", "selection", "expectedActivityPriceMinor"].includes(key))) {
          throw new ResidencyLifecycleError(400, "RESIDENCY_REQUEST_INVALID", "Unknown request fields");
        }
        if (groupOnly && (returnTarget !== "lk1training" || body.mode !== "NEW" || body.selection?.kind !== "GROUP_TRAINING")) {
          throw new ResidencyLifecycleError(503, "RESIDENCY_ORDERS_DISABLED", "Only the GROUP training purchase is configured");
        }
        if (headers["x-residency-return-target"] === "lk1game" && !sequentialGames) {
          throw new ResidencyLifecycleError(503, "RESIDENCY_ORDERS_DISABLED", "Sequential games are not configured");
        }
        if (headers["x-residency-return-target"] === "lk1training" && !sequentialTraining) {
          throw new ResidencyLifecycleError(503, "RESIDENCY_ORDERS_DISABLED", "Sequential training is not configured");
        }
        if (returnTarget === "lk1tournament" && !sequentialTournament) {
          throw new ResidencyLifecycleError(503, "RESIDENCY_ORDERS_DISABLED", "Sequential tournament is not configured");
        }
        const result = await lifecycle.createOrder({
          tenantId: actor.tenantId, userId: actor.userId,
          idempotencyKey: readIdempotencyKey(headers),
          mode: body.mode || "NEW",
          expectedTotalMinor: body.expectedTotalMinor,
          expectedProductId: body.expectedProductId,
          returnTarget: headers["x-residency-return-target"] || undefined,
          selection: body.selection,
          expectedActivityPriceMinor: body.expectedActivityPriceMinor,
        });
        return respond(200, { schemaVersion: 1, order: result.order, idempotentReplay: result.idempotentReplay === true,
          recoveryRequired: result.order.recovery.required === true, recovery: result.order.recovery }, correlation, origin);
      }
      if (route.name === "orders") {
        const state = query.get("state");
        const limit = query.get("limit");
        for (const key of query.keys()) {
          if (!["state", "limit"].includes(key)) {
            throw new ResidencyLifecycleError(400, "RESIDENCY_REQUEST_INVALID", "Unknown query parameters");
          }
        }
        if (limit !== null && limit !== "20") {
          throw new ResidencyLifecycleError(400, "RESIDENCY_REQUEST_INVALID", "limit must be 20");
        }
        if (state === "attempt") {
          if (previewOnly || preservedPreview || query.getAll("state").length !== 1 || limit !== null) {
            throw new ResidencyLifecycleError(400, "RESIDENCY_REQUEST_INVALID", "Invalid purchase attempt request");
          }
          const result = await lifecycle.readPurchaseAttempt({
            tenantId: actor.tenantId, userId: actor.userId, idempotencyKey: readIdempotencyKey(headers),
            returnTarget: headers["x-residency-return-target"] || "lk1training",
          });
          return respond(200, result, correlation, origin);
        }
        const result = await lifecycle.listOrders({ tenantId: actor.tenantId, userId: actor.userId, state });
        return respond(200, result, correlation, origin);
      }
      if (route.name === "order") {
        const states = query.getAll("state");
        if (states.includes("group-booking-result")) {
          const operationIds = query.getAll("operationId");
          if (returnTarget !== "lk1training" || query.size !== 2 || states.length !== 1 || operationIds.length !== 1) {
            return respond(404, { code: "RESIDENCY_ROUTE_NOT_FOUND", message: "Route not found" }, correlation, origin);
          }
          const result = await lifecycle.getGroupBookingResult({ tenantId: actor.tenantId, userId: actor.userId,
            orderId: params.orderId, operationId: operationIds[0] });
          return respond(result.state === "UNKNOWN" ? 202 : 200, result, correlation, origin);
        }
        if (["lk1training", "lk1game", "lk1tournament"].includes(returnTarget)) {
          const createReturn = returnTarget === "lk1game";
          const activity = await lifecycle.getActivityReturn({ tenantId: actor.tenantId, userId: actor.userId,
            orderId: params.orderId, returnTarget, ...(createReturn ? { verifyCreateRight: sequentialCreateReturn === true } : {}) });
          const bankStatus = createReturn || returnTarget === "lk1tournament";
          const view = bankStatus ? { ...activity, payment: { ...activity.payment, paymentUrl: null, instruction: null } } : activity;
          return respond(200, view, correlation, origin);
        }
        const result = await lifecycle.getOrder({ tenantId: actor.tenantId, userId: actor.userId, orderId: params.orderId });
        return respond(200, result.order, correlation, origin);
      }
      if (route.name === "payment") {
        const result = await lifecycle.getPayment({ tenantId: actor.tenantId, userId: actor.userId, orderId: params.orderId });
        return respond(200, result, correlation, origin);
      }
      if (route.name === "reconcile") {
        const body = parseBody(request.body, headers);
        if (Object.keys(body).some((key) => key !== "eventId")) {
          throw new ResidencyLifecycleError(400, "RESIDENCY_REQUEST_INVALID", "Unknown request fields");
        }
        const result = await lifecycle.reconcile({
          tenantId: actor.tenantId, userId: actor.userId, orderId: params.orderId,
          idempotencyKey: readIdempotencyKey(headers),
          ...(groupOnly ? { requireTrainingOrder: true } : {}),
          eventId: typeof body.eventId === "string" ? body.eventId : undefined,
        });
        return respond(200, { schemaVersion: 1, order: result.order, idempotentReplay: result.idempotentReplay === true,
          reviewRequired: result.order.recovery.state === "REVIEW_REQUIRED",
          retryable: result.retryable === true || result.order.recovery.retryable === true,
          recovery: result.order.recovery }, correlation, origin);
      }
      if (route.name === "cancel") {
        parseBody(request.body, headers);
        const result = await lifecycle.cancel({
          tenantId: actor.tenantId, userId: actor.userId, orderId: params.orderId,
          idempotencyKey: readIdempotencyKey(headers),
          ...(groupOnly ? { requireTrainingOrder: true } : {}),
        });
        return respond(200, { schemaVersion: 1, order: result.order, idempotentReplay: result.idempotentReplay === true,
          recovery: result.order.recovery }, correlation, origin);
      }
      return respond(404, { code: "RESIDENCY_ROUTE_NOT_FOUND", message: "Route not found" }, correlation, origin);
    } catch (error) {
      return errorResponse(error, correlation, origin);
    }
  }

  return { handle, routes: ROUTES.map(({ method, name, idempotent }) => ({ method, name, idempotent: idempotent === true })) };
}
