// Only the four ordinary POST inputs reach this writer after profile and booking readback.
const fail = (statusCode, code) => {
  const response = {
    ...msg, statusCode,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    payload: { ok: false, code, retryable: statusCode >= 500, gameId: gameId || null },
  };
  delete response._futureGameAuth;
  delete response._futureGameOperationId;
  return [null, response, null, null];
};
const auth = msg._futureGameAuth;
const evidence = auth?.providerEvidence;
const tenantKey = toStr(env.get("VIVA_TENANT_KEY"));
const suppliedTenant = toStr(body.tenantKey);
if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(tenantKey || "")) return fail(503, "GAME_TENANT_CONFIG_MISMATCH");
if (suppliedTenant && suppliedTenant !== tenantKey) return fail(403, "GAME_TENANT_MISMATCH");
if (!(auth?.verified === true && auth.tenantKey === tenantKey && auth.mode === mode
  && evidence?.source === "viva_end_user_bookings" && evidence.exerciseId === vivaExerciseId
  && typeof evidence.actorBookingId === "string" && bookingIds.includes(evidence.actorBookingId)
  && (!organizerNorm.id || auth.actorClientId === organizerNorm.id)
  && (!organizerNorm.phoneNorm || auth.actorPhoneNorm === organizerNorm.phoneNorm))) {
  return fail(409, "GAME_BOOKING_EVIDENCE_REQUIRED");
}
if (mode === "create" && evidence.settled !== true) return fail(409, "GAME_AUTH_BOOKING_NOT_SETTLED");

const range = levelGameReadRule(settings);
if (!range) return fail(400, "LEVEL_RULE_INVALID");
const validId = (id, max = 180) => typeof id === "string" && id.length > 0 && id.length <= max;
const attemptId = msg._msgid;
if (!validId(gameId) || !validId(dedupeKey, 360) || (paymentRef && !validId(paymentRef))
  || !validId(attemptId, 128)) return fail(400, "GAME_WRITE_IDENTITY_INVALID");
const originalOperationId = msg._futureGameOperationId;
const requestedOperation = toStr(body.operationId);
if ((originalOperationId != null && !validId(originalOperationId))
  || (requestedOperation && requestedOperation !== originalOperationId)) return fail(409, "LEVEL_OPERATION_MISMATCH");
const operationId = originalOperationId ?? paymentRef ?? evidence.actorBookingId;
const operationKind = originalOperationId != null ? "createReceipt" : paymentRef ? "paymentRef" : "bookingId";
const persistentId = "lk_game_v1:" + tenantKey.length + ":" + tenantKey + ":dedupe:" + dedupeKey.length + ":" + dedupeKey;

// The ordinary and compatibility views use the same verified range.
record.tenantKey = tenantKey;
delete record.metadata.levelRosterOwner;
record.settings.levelRestriction = range.rule;
record.settings.minRating = range.rule === null ? null : String(range.rule.minLevel);
record.settings.maxRating = range.rule === null ? null : String(range.rule.maxLevel);
const { updatedAt: _updatedAt, payment: { paidAt: _paidAt, ...stablePayment }, ...stableRecord } = record;
const stableJson = (value) => JSON.stringify(value, (_key, item) => isObj(item)
  ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]]))
  : item);
const intentHash = crypto.createHash("sha256").update(stableJson([
  mode, operationKind, operationId, evidence.actorBookingId, { ...stableRecord, payment: stablePayment },
])).digest("hex");
const document = {
  ...record, _id: persistentId, createdAt: nowIso, revision: 1, resultRosterSnapshot,
  audit: { version: 1, updatedAt: nowIso, lastEvent: auditEvent, events: [auditEvent] },
  futureVisibilityWrite: { version: 1, operationKind, operationId, attemptId, intentHash },
};
const alternatives = [{ _id: persistentId }, { tenantKey, id: gameId }, { dedupeKey }];
if (paymentRef) alternatives.push({ "payment.paymentRef": paymentRef }, { "metadata.paymentRef": paymentRef });
msg._futureGameOrdinaryWrite = {
  step: "identity", document, mode, canInsert: body.expectedRevision == null,
  active: Date.now() >= Date.parse(FUTURE_GAME_WRITES_NOT_BEFORE),
};
msg.payload = [
  { $or: alternatives },
  { readConcern: { level: "majority" }, readPreference: "primary", limit: 2, maxTimeMS: 5000 },
];
delete msg._futureGameAuth;
delete msg._futureGameOperationId;
return [msg, null, null, null];
