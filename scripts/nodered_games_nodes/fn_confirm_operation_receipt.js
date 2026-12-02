// Outputs: claim, business write, scoped majority read, terminal receipt, receipt lookup, HTTP.
const concern = { w: "majority", j: true, wtimeoutMS: 5000 };
const majority = { readConcern: { level: "majority" }, readPreference: "primary" };
const activeKey = "lkConfirmReceiptInFlight";
const memoryStore = "confirmReceiptMemory";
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

function track(kind) {
  try {
    const active = global.get(activeKey, memoryStore) ?? {};
    const id = crypto.randomUUID();
    global.set(activeKey, { ...active, [id]: { namespace: context.receipt.namespace, receiptId: context.id, kind } }, memoryStore);
    context.inFlightId = id;
    return true;
  } catch {
    return false;
  }
}

function controlMode() {
  const file = env.get("LK_CONFIRM_RECEIPT_CONTROL_FILE");
  const expectedUid = String(env.get("LK_CONFIRM_RECEIPT_CONTROL_UID") ?? "0");
  if (typeof file !== "string" || !file.startsWith("/") || !/^\d+$/.test(expectedUid)) return "sealed";
  try {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const meta = fs.fstatSync(fd);
      if (!meta.isFile() || meta.nlink !== 1 || meta.uid !== Number(expectedUid)
          || (meta.mode & 0o022) !== 0 || meta.size > 8) return "sealed";
      const current = fs.readFileSync(fd, "utf8");
      if (current === "run\n") return "run";
      if (current === "drain\n") return "drain";
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return "sealed";
  }
  return "sealed";
}

function complete() {
  if (!context?.inFlightId || context.uncertainClaim) return;
  const active = global.get(activeKey, memoryStore);
  delete active[context.inFlightId];
  global.set(activeKey, active, memoryStore);
  delete context.inFlightId;
}

function reply(status, code) {
  complete();
  const headers = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
  if (context?.id) headers["X-LK-Operation-Receipt"] = context.id;
  return [null, null, null, null, null, {
    req: msg.req, res: msg.res, statusCode: status,
    headers, payload: { code },
  }];
}

function lookupReceipt() {
  context.phase = "lookupReceipt";
  msg.payload = [{ _id: context.id }, { ...majority,
    projection: { state: 1, intentHash: 1, targetHash: 1, auditEventId: 1, operation: 1 } }];
  return [null, null, null, null, msg, null];
}

function claim(targetId) {
  context.targetHash = hash([context.receipt.namespace, context.receipt.family, String(targetId)]);
  if (context.recoveryOnly || controlMode() !== "run" || !track("business")) return lookupReceipt();
  context.phase = "claim";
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
  complete();
  const response = context.response;
  return [null, null, null, null, null, {
    req: msg.req, res: msg.res, statusCode: response.statusCode,
    headers: { ...response.headers, "X-LK-Operation-Receipt": context.id }, payload: current ?? response.payload,
  }];
}

function recordAck(kind, recovered = false) {
  context.phase = recovered ? "finishRecovery" : "finish";
  const auditEventId = recovered ? context.reconciliationMarker : context.receipt.auditEventId;
  msg.payload = [{ _id: context.id, state: "ACCEPTED", intentHash: context.intentHash, targetHash: context.targetHash,
    auditEventId: auditEventId === null ? { $type: "null" } : auditEventId }, {
    $set: { state: "ACKED", ackKind: kind, ackedAt: new Date() },
  }, { writeConcern: concern }];
  return [null, null, null, msg, null, null];
}

function businessRead(phase, filter, documents = false) {
  context.phase = phase;
  const options = documents ? majority : { ...majority, projection: { _id: 1 } };
  msg.payload = [filter, context.game ? { ...options, limit: 2 } : options];
  return [null, null, msg, null, null, null];
}

function alreadyAcked() {
  if (context.noWriteRead) return businessRead("duplicateRead", context.noWriteRead, true);
  return reply(409, "LK_CONFIRM_RECEIPT_ACKED");
}

if (msg.error) {
  if (context?.phase === "claim") context.uncertainClaim = true;
  return reply(503, "LK_CONFIRM_OUTCOME_UNVERIFIED");
}
if (!context) {
  if (!plan || !["game", "composite"].includes(plan.family) || !["padlhub", "pade-prime"].includes(plan.namespace)
      || !validPart(plan.lookupKey) || !validPart(plan.operationKey) || !Array.isArray(plan.intent)
      || !["paymentRef", "dedupeKey", "compositeId"].includes(plan.lookupKind)
      || !["paymentRef", "compositeId"].includes(plan.operationKind)) {
    return reply(400, "LK_CONFIRM_ORIGINAL_KEY_REQUIRED");
  }
  if (!plan.response || (plan.noWrite ? plan.family !== "composite" : !msg.query || !result?.$set)) {
    return reply(503, "LK_CONFIRM_OUTCOME_UNVERIFIED");
  }
  const scope = [plan.namespace, plan.family];
  const id = hash([...scope, plan.operationKind, plan.operationKey]);
  const lookupKeyHash = hash([...scope, plan.lookupKind, plan.lookupKey]);
  const intentHash = hash(stableValue(plan.intent));
  const auditEventId = plan.noWrite ? null : result.$set['audit.lastEvent']?.id;
  if ((!plan.noWrite && !validPart(auditEventId)) || !validPart(plan.targetId)) {
    return reply(503, "LK_CONFIRM_OUTCOME_UNVERIFIED");
  }
  context = msg._confirmReceipt = {
    id, intentHash, response: plan.response,
    receipt: { schemaVersion: 2, namespace: plan.namespace, family: plan.family, lookupKind: plan.lookupKind,
      lookupKeyHash, intentHash, auditEventId, operation: plan.noWrite ? "readback" : "write" },
    business: plan.noWrite ? null : [msg.query, result, { upsert: false, writeConcern: concern }],
    noWriteRead: plan.noWrite ? plan.noWriteExpected : null,
    recoveryFilter: plan.recoveryFilter,
    recoveryOnly: plan.recoveryOnly === true,
    game: plan.game,
  };
  delete msg._confirmReceiptPlan;
  if (context.receipt.family === "composite") return claim(plan.targetId);
  if (context.game?.id !== plan.targetId || context.game.paymentRef !== plan.operationKey || plan.noWrite) {
    return reply(503, "LK_CONFIRM_OUTCOME_UNVERIFIED");
  }
  context.phase = "bindGame";
  msg.payload = [context.business[0], { ...majority, limit: 2,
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
  context.recoveryFilter = { _id: row._id, id: row.id, tenantKey: previous(row, "tenantKey"), ...context.business[0] };
  context.business[0] = {
    _id: row._id, id: row.id, tenantKey: previous(row, "tenantKey"), status: previous(row, "status"),
    updatedAt: previous(row, "updatedAt"), "payment.paymentRef": previous(row.payment, "paymentRef"),
    "metadata.paymentRef": previous(row.metadata, "paymentRef"),
  };
  return claim(row._id);
}

if (context.phase === "claim") {
  if (result?.acknowledged === true && result.matchedCount === 1 && result.upsertedCount === 0) return lookupReceipt();
  if (result?.acknowledged !== true || result.upsertedCount !== 1 || result.upsertedId !== context.id) {
    context.uncertainClaim = true;
    return reply(503, "LK_CONFIRM_OUTCOME_UNVERIFIED");
  }
  if (context.noWriteRead) return businessRead("read", context.noWriteRead);
  context.phase = "write";
  msg.payload = context.business;
  return [null, msg, null, null, null, null];
}

if (context.phase === "write") {
  return acknowledgedOne(result) ? recordAck("majority_write") : reply(503, "LK_CONFIRM_OUTCOME_UNVERIFIED");
}

if (context.phase === "read" || context.phase === "duplicateRead") {
  if (result?._id == null) return reply(503, "LK_CONFIRM_OUTCOME_UNVERIFIED");
  return context.phase === "read" ? recordAck("majority_readback") : originalResponse(result);
}

if (context.phase === "lookupReceipt") {
  if (result == null && !context.inFlightId) return reply(503, "LK_CONFIRM_DRAINING");
  if (result?._id !== context.id) return reply(503, "LK_CONFIRM_OUTCOME_UNVERIFIED");
  if (result.intentHash !== context.intentHash || result.targetHash !== context.targetHash) {
    return reply(409, "LK_CONFIRM_RECEIPT_CONFLICT");
  }
  if (result.state === "ACKED") return alreadyAcked();
  if (result.state === "ACCEPTED") {
    context.reconciliationMarker = result.auditEventId;
    if (result.operation === "write" && validPart(result.auditEventId) && context.recoveryFilter) {
      return businessRead("reconcile", { ...context.recoveryFilter, "audit.events.id": result.auditEventId });
    }
    if (result.operation === "readback" && result.auditEventId === null && context.noWriteRead) {
      return businessRead("reconcile", context.noWriteRead);
    }
    return reply(409, "LK_CONFIRM_RECEIPT_PENDING");
  }
}

if (context.phase === "reconcile") {
  const found = context.game ? Array.isArray(result) && result.length === 1 && result[0]?._id != null : result?._id != null;
  if (!found) return reply(409, "LK_CONFIRM_RECEIPT_PENDING");
  if (!context.inFlightId) {
    if (controlMode() === "sealed") return reply(409, "LK_CONFIRM_RECEIPT_PENDING");
    if (!track("recovery")) return reply(503, "LK_CONFIRM_OUTCOME_UNVERIFIED");
  }
  return recordAck("recovered_majority_readback", true);
}

if (context.phase === "finish" && acknowledgedOne(result)) return originalResponse();
if (context.phase === "finishRecovery" && acknowledgedOne(result)) return alreadyAcked();
return reply(503, "LK_CONFIRM_OUTCOME_UNVERIFIED");
