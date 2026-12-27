if (msg._quarterCreateCapability !== undefined) {
  const c = msg._quarterCreateCapability, o = msg._gameCreateOwner;
  if (c.version === 1 && c.stage === "gateway_finalize" && o?.step === "capability_return" && c.nonce === o.capabilityNonce
    && msg.payload?.code === "QUARTER_CREATE_FINALIZER_REQUIRED") c.stage = "complete";
  delete msg._subscriptionBooking;
  return [null, msg];
}
// The private owner inspects exact durable canonical state; raw provider callbacks never escape.
if (msg._gameCreateOwner && msg.payload?.state !== "PREFLIGHT_ATTEMPT_BOUND") return [null, msg];
if (msg._trainingRegistrationCapability !== undefined) {
  const accepted = msg._trainingRegistrationCapability.version === 1 && msg._trainingRegistrationCapability.stage === "finalize"
    && msg.req?.method === "GET" && (msg.req.originalUrl || msg.req.url) === "/lk/subscription-bookings"
    && msg.req.headers?.["x-training-registration-owner-contract"] === "1"
    && msg.payload?.code === "TRAINING_REGISTRATION_FINALIZER_REQUIRED";
  delete msg._trainingRegistrationCapability; delete msg._subscriptionBooking; delete msg.error;
  msg.statusCode = accepted ? 200 : 404;
  msg.headers = { "Content-Type": "application/json", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
  msg.payload = accepted ? { contractVersion: 1, owner: "LK1_SUBSCRIPTION_BOOKING_OWNER", policy: "TRAINING_LEGACY_V1" }
    : { code: "TRAINING_REGISTRATION_OWNER_UNAVAILABLE" };
  return [null, msg];
}
// Diagnostic observer: optional, no-throw; sourceHash is the uninstrumented business preimage.
const lkDiagnostic = (fields = {}) => {
  try {
    if (msg._gameCreateOwner) return;
    if (msg.req?.body?.trainingRegistration || msg._subscriptionBooking?.trainingRegistration || msg.payload?.trainingRegistration) return;
    if (typeof global === "undefined" || typeof global.get !== "function") return;
    const observer = global.get("lkDiagnostics");
    observer?.observe(msg, "booking_finalize", { sourceHash: "5346d6374741c264a7cd553b425e0510d9988079e7149ff42525ea90c26969e0", ...fields });
  } catch { /* Observability cannot alter business execution. */ }
};
lkDiagnostic({ code: "STAGE_ENTER" });
const ctx = msg._subscriptionBooking && typeof msg._subscriptionBooking === "object"
  ? msg._subscriptionBooking
  : null;
const payload = msg.payload && typeof msg.payload === "object" ? msg.payload : {};
// Training returns only the narrow canonical callback. Never forward provider headers,
// actor/service credentials, diagnostics context or a composed monetary response.
if (ctx?.trainingRegistration) {
  const fields = ["schemaVersion", "authority", "operationId", "admissionId", "attemptId", "requestSha256", "preparationSha256", "state", "actorClientId", "exerciseId", "clientSubscriptionId", "bookingId", "confirmedAt"];
  const binding = ctx.trainingRegistration;
  const callback = payload.schemaVersion === 1 && payload.authority === "LK1_SUBSCRIPTION"
    && Object.keys(payload).sort().join(",") === [...fields].sort().join(",")
    && payload.state === "CONFIRMED" && payload.operationId === ctx.operationId
    && payload.admissionId === binding.admissionId && payload.attemptId === binding.attemptId
    && payload.requestSha256 === binding.requestSha256 && payload.preparationSha256 === binding.preparationSha256
    && payload.actorClientId === ctx.actorClientId && payload.exerciseId === ctx.exerciseId && payload.clientSubscriptionId === ctx.clientSubscriptionId;
  msg.payload = callback ? Object.fromEntries(fields.map(key => [key, payload[key]])) : { schemaVersion: 1, authority: "LK1_SUBSCRIPTION",
    operationId: ctx.operationId, state: "UNKNOWN", code: "TRAINING_REGISTRATION_RECONCILIATION_REQUIRED" };
  msg.statusCode = 200;
  msg.headers = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
  for (const key of ["_subscriptionBooking", "_managedSubscriptionPolicyInput", "_splitCtx", "_splitCleanupAuth", "authHeader", "token", "error", "url", "method", "responseUrl", "requestTimeout"]) delete msg[key];
  if (msg.req?.headers) {
    for (const key of Object.keys(msg.req.headers)) if (/authorization|token|delegation|owner-evidence/i.test(key)) delete msg.req.headers[key];
  }
  return [null, msg];
}


msg.headers = {
  ...(ctx?.caller !== "split_create_readonly_preflight" && msg.headers && typeof msg.headers === "object" ? msg.headers : {}),
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "Access-Control-Allow-Origin": "*",
};

const responseStatus = Number(msg.statusCode) || 0;
if (["split", "split_create_preflight"].includes(ctx?.caller)
  && ctx.precreatedEntitlementReserved === true && responseStatus >= 400) {
  msg.statusCode = 202;
  msg.payload = {
    ok: true,
    state: "PENDING_CONFIRMATION",
    operationId: ctx.operationId || null,
    details: { code: "MANAGED_SUBSCRIPTION_PREFLIGHT_CREATE_RECONCILIATION_REQUIRED" },
  };
  return [null, msg];
}

if (ctx?.caller === "split_create_preflight"
  && ["PREFLIGHT_ATTEMPT_BOUND", "PREFLIGHT_CREATE_RECOVERED", "NOT_MANAGED", "FULL_PRICE_WITHOUT_SUBSCRIPTION"].includes(payload.state)) {
  const splitCtx = msg._splitCtx && typeof msg._splitCtx === "object" ? msg._splitCtx : {};
  splitCtx.managedCreatePreflightDone = true;
  if (["PREFLIGHT_ATTEMPT_BOUND", "PREFLIGHT_CREATE_RECOVERED"].includes(payload.state)) {
    splitCtx.managedCreateReservation = { ...ctx };
    splitCtx.managedCreateAttemptBound = true;
    if (payload.state === "PREFLIGHT_CREATE_RECOVERED") {
      splitCtx.managedCreateRecoveredExerciseId = ctx.exerciseId;
    }
  } else {
    delete splitCtx.managedCreateReservation;
    delete splitCtx.managedCreateAttemptBound;
  }
  if (payload.state === "FULL_PRICE_WITHOUT_SUBSCRIPTION") {
    splitCtx.subscriptionGuardDone = true;
    splitCtx.paymentMode = "one_time";
    splitCtx.selectedPaymentMode = "one_time";
    splitCtx.bookingPaymentType = "ON_PLACE";
    splitCtx.fullPriceFallback = {
      source: "ACTIVE_SERVICES_LIMIT_REACHED",
      blockers: Array.isArray(payload.blockers) ? payload.blockers : [],
    };
  }
  splitCtx.step = "managed_create_preflight_complete";
  msg._splitCtx = splitCtx;
  msg.statusCode = 200;
  msg.payload = { ok: true, state: payload.state };
  delete msg._subscriptionBooking;
  return [msg, null];
}

if (ctx?.caller === "split" && payload.state === "FULL_PRICE_WITHOUT_SUBSCRIPTION") {
  const splitCtx = msg._splitCtx && typeof msg._splitCtx === "object" ? msg._splitCtx : {};
  splitCtx.subscriptionGuardDone = true;
  splitCtx.paymentMode = "one_time";
  splitCtx.selectedPaymentMode = "one_time";
  splitCtx.bookingPaymentType = "ON_PLACE";
  splitCtx.fullPriceFallback = {
    source: "ACTIVE_SERVICES_LIMIT_REACHED",
    blockers: Array.isArray(payload.blockers) ? payload.blockers : [],
  };
  splitCtx.step = "subscription_full_price_fallback";
  msg._splitCtx = splitCtx;
  msg.statusCode = 200;
  msg.payload = {
    ok: true,
    state: "FULL_PRICE_WITHOUT_SUBSCRIPTION",
    blockers: splitCtx.fullPriceFallback.blockers,
  };
  delete msg._subscriptionBooking;
  return [msg, null];
}

if (ctx?.caller === "split" && payload.state === "CONFIRMED" && payload.bookingId) {
  const splitCtx = msg._splitCtx && typeof msg._splitCtx === "object" ? msg._splitCtx : {};
  splitCtx.subscriptionGuardDone = true;
  splitCtx.step = "create_booking";
  splitCtx.clientId = ctx.actorClientId || splitCtx.clientId || null;
  splitCtx.clientPhone = ctx.actorPhone || splitCtx.clientPhone || null;
  splitCtx.studioId = ctx.studioId || splitCtx.studioId || null;
  splitCtx.spot = ctx.confirmedSpot || splitCtx.spot || null;
  msg._splitCtx = splitCtx;
  msg.statusCode = 201;
  msg.payload = {
    id: payload.bookingId,
    bookingId: payload.bookingId,
    exerciseId: ctx.exerciseId,
    clientSubscriptionId: ctx.clientSubscriptionId,
    paymentType: "SUBSCRIPTION",
    spot: splitCtx.spot,
    client: {
      id: splitCtx.clientId,
      phone: splitCtx.clientPhone,
    },
    studio: {
      id: splitCtx.studioId,
    },
  };
  delete msg._subscriptionBooking;
  return [msg, null];
}

if (ctx?.caller === "split") {
  const splitCtx = msg._splitCtx && typeof msg._splitCtx === "object" ? msg._splitCtx : {};
  const ambiguousOrAcceptedSteps = new Set([
    "booking_create",
    "operation_accept",
    "confirmation_bookings",
    "operation_confirm",
    "managed_entitlement_confirm",
    "managed_first_use_activation",
    "operation_activation_confirm",
  ]);
  const terminalFailure = responseStatus >= 400
    && typeof payload.error === "string"
    && (ctx.step === "operation_fail" || !ambiguousOrAcceptedSteps.has(ctx.step));
  const ownsCreatedExercise = splitCtx.action === "create"
    && splitCtx.ownsExercise === true
    && Boolean(String(splitCtx.exerciseId || ctx.exerciseId || "").trim());
  if (terminalFailure && ownsCreatedExercise) {
    splitCtx.exerciseId = String(splitCtx.exerciseId || ctx.exerciseId).trim();
    splitCtx.bookingFailure = {
      statusCode: responseStatus,
      payload: {
        error: typeof payload.error === "string"
          ? payload.error
          : "Правила подписки не разрешили создание игры",
        details: payload.details && typeof payload.details === "object"
          ? payload.details
          : null,
      },
      source: "MANAGED_SUBSCRIPTION_GATEWAY",
    };
    splitCtx.step = "subscription_gateway_rejected";
    msg._splitCtx = splitCtx;
    msg.statusCode = 200;
    msg.payload = { reconciliationRequired: true };
    delete msg._subscriptionBooking;
    return [msg, null];
  }
}

return [null, msg];
