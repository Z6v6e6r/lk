// Outputs: claim, business write, majority no-op read, terminal receipt, duplicate read, HTTP.
const concern = { w: "majority", j: true, wtimeoutMS: 5000 };
const validPart = (value) => typeof value === "string" && value.length > 0 && value.length <= 2048;
const hash = (parts) => crypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const stableValue = (value) => {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
  }
  return value;
};
const result = msg.payload;
let context = msg._confirmReceipt;
const plan = msg._confirmReceiptPlan;

function reply(status, code) {
  const headers = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
  if (context?.id) headers["X-LK-Operation-Receipt"] = context.id;
  return [null, null, null, null, null, {
    req: msg.req, res: msg.res, statusCode: status,
    headers, payload: { code },
  }];
}

function claim(targetId) {
  context.phase = "claim";
  context.targetHash = hash([context.receipt.family, String(targetId)]);
  msg.payload = [{ _id: context.id }, { $setOnInsert: {
    ...context.receipt, targetHash: context.targetHash,
    acceptedAt: new Date(), state: "ACCEPTED",
  } }, { upsert: true, writeConcern: concern }];
  return [msg, null, null, null, null, null];
}

function acknowledgedOne(value) {
  return value?.acknowledged === true && value.matchedCount === 1 && value.modifiedCount === 1;
}

function originalResponse(current) {
  const response = context.response;
  return [null, null, null, null, null, {
    req: msg.req, res: msg.res, statusCode: response.statusCode,
    headers: { ...response.headers, "X-LK-Operation-Receipt": context.id }, payload: current ?? response.payload,
  }];
}

function recordAck(kind) {
  context.phase = "finish";
  msg.payload = [{ _id: context.id, state: "ACCEPTED" }, {
    $set: { state: "ACKED", ackKind: kind, ackedAt: new Date() },
  }, { writeConcern: concern }];
  return [null, null, null, msg, null, null];
}

if (msg.error) return reply(503, "LK_CONFIRM_OUTCOME_UNVERIFIED");
if (!context) {
  if (!plan || !["game", "composite"].includes(plan.family) || !validPart(plan.lookupKey)
      || !validPart(plan.operationKey) || !Array.isArray(plan.intent) || !["paymentRef", "dedupeKey", "compositeId"].includes(plan.lookupKind)
      || !["paymentRef", "dedupeKey", "compositeId"].includes(plan.operationKind)) {
    return reply(400, "LK_CONFIRM_ORIGINAL_KEY_REQUIRED");
  }
  if (!plan.response || (plan.noWrite ? plan.family !== "composite" : !msg.query || !result?.$set)) {
    return reply(503, "LK_CONFIRM_OUTCOME_UNVERIFIED");
  }
  const id = hash([plan.family, plan.operationKind, plan.operationKey]);
  const lookupKeyHash = hash([plan.family, plan.lookupKind, plan.lookupKey]);
  const intentHash = hash(stableValue(plan.intent));
  const auditEventId = plan.noWrite ? null : result.$set['audit.lastEvent']?.id;
  if ((!plan.noWrite && !validPart(auditEventId)) || !validPart(plan.targetId)) {
    return reply(503, "LK_CONFIRM_OUTCOME_UNVERIFIED");
  }
  const targetId = plan.targetId;
  context = msg._confirmReceipt = {
    id, intentHash, response: plan.response,
    receipt: { schemaVersion: 1, family: plan.family, lookupKind: plan.lookupKind, lookupKeyHash, intentHash, auditEventId },
    business: plan.noWrite ? null : [msg.query, result, { upsert: false, writeConcern: concern }],
    noWriteRead: plan.noWrite ? plan.noWriteExpected : null,
    game: plan.game,
  };
  delete msg._confirmReceiptPlan;
  if (context.receipt.family === "composite") return claim(targetId);
  if (context.game?.id !== targetId || context.game.paymentRef !== plan.operationKey || plan.noWrite) {
    return reply(503, "LK_CONFIRM_OUTCOME_UNVERIFIED");
  }
  context.phase = "bindGame";
  msg.payload = [context.business[0], { readConcern: { level: "majority" }, readPreference: "primary", limit: 2,
    projection: { _id: 1, id: 1, tenantKey: 1, status: 1, updatedAt: 1, "payment.paymentRef": 1, "metadata.paymentRef": 1 } }];
  return [null, null, msg, null, null, null];
}

if (context.phase === "bindGame") {
  const row = Array.isArray(result) && result.length === 1 ? result[0] : null;
  const references = [row?.payment?.paymentRef, row?.metadata?.paymentRef].filter((value) => value != null && value !== "");
  if (row?._id == null || row.id !== context.game.id || (row.tenantKey ?? null) !== context.game.tenantKey
      || references.length === 0 || !references.every((value) => value === context.game.paymentRef)) {
    return reply(409, "LK_CONFIRM_TARGET_UNVERIFIED");
  }
  const previous = (record, field) => !Object.hasOwn(record ?? {}, field) ? { $exists: false }
    : record[field] === null ? { $type: "null" } : record[field];
  context.business[0] = {
    _id: row._id, id: row.id, tenantKey: previous(row, "tenantKey"), status: previous(row, "status"),
    updatedAt: previous(row, "updatedAt"), "payment.paymentRef": previous(row.payment, "paymentRef"),
    "metadata.paymentRef": previous(row.metadata, "paymentRef"),
  };
  return claim(row._id);
}

if (context.phase === "claim") {
  if (result?.acknowledged === true && result.matchedCount === 1 && result.upsertedCount === 0) {
    context.phase = "duplicate";
    msg.payload = [{ _id: context.id }, { projection: { state: 1, intentHash: 1, targetHash: 1 },
      readConcern: { level: "majority" }, readPreference: "primary" }];
    return [null, null, null, null, msg, null];
  }
  if (result?.acknowledged !== true || result.upsertedCount !== 1 || result.upsertedId !== context.id) {
    return reply(503, "LK_CONFIRM_OUTCOME_UNVERIFIED");
  }
  if (context.noWriteRead) {
    context.phase = "read";
    msg.payload = [context.noWriteRead, { readConcern: { level: "majority" }, readPreference: "primary", projection: { _id: 1 } }];
    return [null, null, msg, null, null, null];
  }
  context.phase = "write";
  msg.payload = context.business;
  return [null, msg, null, null, null, null];
}

if (context.phase === "write") {
  return acknowledgedOne(result)
    ? recordAck("majority_write") : reply(503, "LK_CONFIRM_OUTCOME_UNVERIFIED");
}

if (context.phase === "read" || context.phase === "duplicateRead") {
  if (result?._id == null) return reply(503, "LK_CONFIRM_OUTCOME_UNVERIFIED");
  return context.phase === "read" ? recordAck("majority_readback") : originalResponse(result);
}

if (context.phase === "duplicate" && result?._id === context.id) {
  if (result.intentHash !== context.intentHash || result.targetHash !== context.targetHash) {
    return reply(409, "LK_CONFIRM_RECEIPT_CONFLICT");
  }
  if (result.state === "ACKED" && context.noWriteRead) {
    context.phase = "duplicateRead";
    msg.payload = [context.noWriteRead, { readConcern: { level: "majority" }, readPreference: "primary" }];
    return [null, null, msg, null, null, null];
  }
  if (result.state === "ACKED") return reply(409, "LK_CONFIRM_RECEIPT_ACKED");
  if (result.state === "ACCEPTED") return reply(409, "LK_CONFIRM_RECEIPT_PENDING");
}

if (context.phase === "finish" && acknowledgedOne(result)) return originalResponse();
return reply(503, "LK_CONFIRM_OUTCOME_UNVERIFIED");
