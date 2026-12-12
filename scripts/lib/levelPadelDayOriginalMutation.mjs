// Original PadelDay CAS. The runtime binds the verifier, original journal and storage.
const originalFields = [
  "_id", "tenantKey", "clientId", "exerciseId", "eventDate", "guardId", "idempotencyKey",
];
const locatorFields = ["transactionId", "bookingId"];
const storageFields = [
  ...originalFields, "status", "createdAt", "updatedAt", "expiresAt", ...locatorFields, "paymentUrl",
];
const pendingStates = new Set(["LOCKED", "PAYMENT_PENDING"]);
const decisions = new Set(["PAYMENT_PENDING", "PAID", "TERMINAL_NO_EFFECT"]);
const collation = { locale: "simple" };
const readOptions = { readPreference: "primary", readConcern: { level: "majority" }, collation };
const writeOptions = { upsert: false, writeConcern: { w: "majority", j: true }, collation };

function text(value, max = 180) {
  return typeof value === "string" && value.length > 0 && value.length <= max
    && value.trim() === value && ![...value].some(character => {
      const codePoint = character.codePointAt(0);
      return codePoint < 32 || codePoint === 127;
    });
}

function instant(value) {
  return value instanceof Date && Number.isFinite(value.getTime());
}

function sameValue(a, b) {
  return a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b;
}

function exactFields(left, right, fields) {
  return Boolean(left && right && fields.every(field =>
    Object.hasOwn(left, field) === Object.hasOwn(right, field) && sameValue(left[field], right[field])));
}

function validRow(row) {
  return Boolean(row && originalFields.every(field => text(row[field], 320))
    && (pendingStates.has(row.status) || row.status === "RELEASED")
    && ["createdAt", "updatedAt", "expiresAt"].every(field => instant(row[field]))
    && locatorFields.every(field => !Object.hasOwn(row, field) || row[field] === null || text(row[field]))
    && (!Object.hasOwn(row, "paymentUrl") || row.paymentUrl === null || text(row.paymentUrl, 8192))
    && row.createdAt <= row.updatedAt);
}

function scopeFor(tenantKey, actor, guardId, idempotencyKey) {
  if (actor?.tenantKey !== tenantKey || !text(actor.clientId, 120)
    || !text(actor.exerciseId) || !text(actor.eventDate, 10)
    || !/^\d{4}-\d{2}-\d{2}$/.test(actor.eventDate)) return null;
  return {
    _id: `${tenantKey}:direction-5245:${actor.clientId}`,
    tenantKey, clientId: actor.clientId, exerciseId: actor.exerciseId, eventDate: actor.eventDate,
    guardId, idempotencyKey,
  };
}

function provenOriginal(proof, scope, row) {
  if (!proof || !exactFields(proof.scope, scope, originalFields) || !decisions.has(proof.state)
    || !text(proof.receiptId) || !instant(proof.observedAt) || proof.observedAt < row.createdAt
    || !proof.locators || typeof proof.locators !== "object" || Array.isArray(proof.locators)
    || !locatorFields.every(field => !Object.hasOwn(proof.locators, field) || text(proof.locators[field]))) return false;

  if (proof.state !== "TERMINAL_NO_EFFECT") {
    return text(proof.operationRef)
      && locatorFields.some(field => text(proof.locators[field]))
      && (proof.state !== "PAID" || text(proof.locators.transactionId));
  }

  // This asserts a durable dispatch fence and separate payment and booking facts.
  // The trusted owner must actually establish them before producing this receipt.
  if (proof.dispatchClosed !== true || proof.payment !== "NO_EFFECT" || proof.booking !== "NO_EFFECT") return false;
  if (proof.dispatch === "NEVER_DISPATCHED") {
    return proof.operationRef === undefined && locatorFields.every(field => proof.locators[field] === undefined);
  }
  return proof.dispatch === "DISPATCHED_TERMINAL" && text(proof.operationRef);
}

function comparator(row) {
  const clauses = [];
  for (const field of storageFields) {
    const ref = `$${field}`;
    const value = row[field];
    const type = !Object.hasOwn(row, field) ? "missing" : value === null ? "null"
      : value instanceof Date ? "date" : "string";
    clauses.push({ $eq: [{ $type: ref }, type] });
    if (type !== "missing" && type !== "null") clauses.push({ $eq: [ref, { $literal: value }] });
  }
  // Expression equality avoids array traversal. BSON null and a missing field compare separately.
  return { _id: row._id, $expr: { $and: clauses } };
}

function planTransition(action, scope, row, proof) {
  if (!validRow(row) || !exactFields(row, scope, originalFields) || !provenOriginal(proof, scope, row)) return null;
  if (locatorFields.some(field => row[field] != null && row[field] !== proof.locators[field])) return null;

  const release = action === "release";
  if (release !== (proof.state === "TERMINAL_NO_EFFECT")) return null;
  const status = release ? "RELEASED" : "PAYMENT_PENDING";
  if (!pendingStates.has(row.status) && row.status !== status) return null;

  const set = {};
  if (status !== row.status) set.status = status;
  // Release retains every existing locator. The trusted owner keeps any additional proof locators.
  if (!release) {
    for (const field of locatorFields) {
      if (row[field] == null && text(proof.locators[field])) set[field] = proof.locators[field];
    }
  }
  if (Object.keys(set).length === 0) return { status };

  set.updatedAt = new Date(Math.max(proof.observedAt.getTime(), row.updatedAt.getTime() + 1));
  if (!instant(set.updatedAt)) return null;
  return { status, filter: comparator(row), set, postimage: { ...row, ...set } };
}

function hold() {
  return { statusCode: 409, body: { ok: false, code: "PADEL_DAY_ORIGINAL_HOLD" } };
}

function unavailable() {
  return { statusCode: 503, body: { ok: false, code: "PADEL_DAY_ORIGINAL_COMMIT_UNKNOWN" } };
}

function success(status, evidence) {
  // evidence is fixture telemetry. It never contains or appears alongside locators in the public body.
  return { statusCode: 200, body: { ok: true, status }, evidence };
}

export function createOriginalTransition({ tenantKey, verifyActor, lookupOriginal, readOne, updateOne }) {
  if (!text(tenantKey, 120) || ![verifyActor, lookupOriginal, readOne, updateOne].every(fn => typeof fn === "function")) {
    throw new TypeError("All trusted boundary adapters are required");
  }

  return async function transition(request, serverContext) {
    const { action, guardId, idempotencyKey } = request ?? {};
    if (!["confirm", "release"].includes(action) || !text(guardId) || !text(idempotencyKey)) {
      return { statusCode: 400, body: { ok: false, code: "PADEL_DAY_ORIGINAL_INVALID" } };
    }

    try {
      const actor = await verifyActor(serverContext);
      const scope = scopeFor(tenantKey, actor, guardId, idempotencyKey);
      if (!scope) return { statusCode: 403, body: { ok: false, code: "PADEL_DAY_ORIGINAL_UNBOUND" } };

      // Missing includes a TTL deletion. This path cannot insert or dispatch anything.
      const current = await readOne({ _id: scope._id }, structuredClone(readOptions));
      if (!validRow(current) || !exactFields(current, scope, originalFields)) return hold();
      const proof = await lookupOriginal({ ...scope });
      const plan = planTransition(action, scope, current, proof);
      if (!plan) return hold();
      if (!plan.filter) {
        const observed = await readOne({ _id: scope._id }, structuredClone(readOptions));
        return exactFields(observed, current, storageFields)
          ? success(plan.status, "ORIGINAL_MAJORITY_READ") : unavailable();
      }

      let ack;
      try {
        ack = await updateOne(plan.filter, { $set: plan.set }, structuredClone(writeOptions));
      } catch {
        // The driver can throw after commit. Never reissue this update on the same invocation.
      }
      if (ack?.acknowledged === true && ack.matchedCount === 1 && ack.modifiedCount === 1) {
        return success(plan.status, "MAJORITY_ACK");
      }
      if (ack?.acknowledged === true && (ack.matchedCount !== 0 || ack.modifiedCount !== 0)) {
        return unavailable();
      }
      const observed = await readOne({ _id: scope._id }, structuredClone(readOptions));
      return exactFields(observed, plan.postimage, storageFields)
        ? success(plan.status, "EXACT_MAJORITY_READBACK") : unavailable();
    } catch {
      return unavailable();
    }
  };
}

// Install through the server-owned Node-RED functionGlobalContext after verifying
// the identity and original-journal adapters. Browser locators are never trusted.
export function createPadelDayMutation({ tenantKey, verifyOriginalActor, lookupOriginal, collection }) {
  if (typeof verifyOriginalActor !== "function" || collection?.dbName !== "games"
      || collection.collectionName !== "lk_padel_day_transactions"
      || typeof collection.findOne !== "function" || typeof collection.updateOne !== "function") {
    throw new TypeError("PadelDay requires actor verification and the original guard collection");
  }
  const transition = createOriginalTransition({
    tenantKey,
    verifyActor: verifyOriginalActor,
    lookupOriginal,
    readOne: (filter, options) => collection.findOne(filter, options),
    updateOne: (filter, update, options) => collection.updateOne(filter, update, options),
  });

  return async function mutate({ authorization, action, guardId, idempotencyKey }) {
    return transition({ action, guardId, idempotencyKey }, { authorization, guardId, idempotencyKey });
  };
}
