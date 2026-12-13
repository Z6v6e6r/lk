import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readGroupBookingBinding } from "./residency-group-booking-receipt.mjs";

export const GROUP_BOOKING_OPERATIONS = "lk_subscription_daily_booking_ops";
const NATIVE_ROUTE = "RESIDENCY_GROUP_NATIVE_V1";
const TYPE = "RESIDENCY_GROUP_CUSTODY_V1";
const READ = { readConcern: { level: "majority" }, maxTimeMS: 2000 };
const WRITE = { writeConcern: { w: "majority", j: true, wtimeoutMS: 5000 } };
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

function digest(value) {
  return createHash("sha256").update(JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item)).digest("hex");
}

export function groupCheckoutKey(tenant, holder, exercise) {
  if (![tenant, holder, exercise].every(id => typeof id === "string" && id.length && id.trim() === id)) {
    throw new Error("GROUP_TARGET_INVALID");
  }
  // The provider router compares both IDs via normalizeId. Tenant keys retain case.
  return "lk1-group-c06:" + digest([tenant, holder.toLowerCase(), exercise.toLowerCase()]);
}

function owner(ctx, proof, operationId) {
  const { scope } = proof;
  return ctx?.caller === "http" && ctx.operationId === operationId
    && ctx.tenantKey === scope.tenantId && ctx.actorClientId === scope.providerClientId
    && ctx.exerciseId === scope.target.exerciseId && ctx.clientSubscriptionId === scope.clientSubscriptionId
    && ctx.category === "group_training" && ctx.managedAction === "BOOK_GROUP_TRAINING";
}

function hasTerms(ctx, proof) {
  const { target, decision } = ctx.lk1 ?? {};
  return target?.category === "GROUP_TRAINING" && target.eventId === proof.scope.target.exerciseId
    && target.stationId === proof.scope.target.stationId
    && Date.parse(target.startsAt) === Date.parse(proof.scope.target.startsAt)
    && target.durationMinutes === proof.scope.target.durationMinutes
    && target.priceProductId === proof.quote.productId && target.basePriceMinor === proof.quote.basePriceMinor
    && decision?.subscriptionVisitCount === 0 && decision.benefit?.finalPriceMinor === proof.quote.amountMinor;
}

export function createResidencyGroupCheckout({ operations, orders, store, now = Date.now }) {
  const readOrder = scope => store.getOrder(scope.tenantId, scope.userId, scope.orderId, READ);
  const seal = data => ({ _id: data.key, kind: TYPE, attemptId: data.attemptId, operationId: data.operationId,
    orderId: data.proof.scope.orderId, quoteId: data.proof.quoteId, quoteSha256: data.proof.quoteSha256,
    sourceRevision: data.proof.revision });

  // The unique _id is also used by begin(). This selects a single route for the
  // occurrence. Native idempotency, cancellation and rebooking still own that route.
  // Never expire a route on timeout: a provider write may already be in flight.
  async function admitNative({ tenantId, providerClientId, exerciseId }) {
    const key = groupCheckoutKey(tenantId, providerClientId, exerciseId);
    let result;
    try {
      result = await operations.updateOne({ _id: key, kind: NATIVE_ROUTE },
        { $setOnInsert: { nativeSelectedAt: new Date(now()) } }, { ...WRITE, upsert: true });
    } catch (error) {
      if (error?.code === 11000) return false;
      throw error;
    }
    if (result?.acknowledged !== true || !(result.matchedCount === 1 || result.upsertedId === key)) {
      throw new Error("GROUP_ROUTE_ACK_UNKNOWN");
    }
    return true;
  }

  async function begin(proof, orderRevision, createLifecycle) {
    const { scope, quote } = proof;
    const result = await readOrder(scope);
    if (!result || result.requestHash !== scope.orderRequestHash || Date.parse(quote.expiresAt) <= now()) return null;
    const bound = readGroupBookingBinding(result, now(), digest);
    if (bound) return { operationId: bound.binding.operationId };
    if (result.revision !== orderRevision || Object.hasOwn(result, "groupC06")) return null;

    const data = { proof, key: groupCheckoutKey(scope.tenantId, scope.providerClientId, scope.target.exerciseId),
      operationId: "lk-subscription-" + randomBytes(7).toString("hex"), attemptId: randomUUID() };
    const exact = seal(data);
    // Let the native booking history decide whether an earlier completed
    // operation still has an active booking. An unresolved legacy write holds the target.
    const previous = await operations.findOne({
      tenantKey: scope.tenantId, actorClientId: scope.providerClientId, exerciseId: scope.target.exerciseId,
      $or: [
        { state: { $nin: ["CONFIRMED", "FAILED", "RELEASED"] } },
        { state: "CONFIRMED", "lk1.transactionAttemptedAt": { $exists: true },
          "lk1.checkout.transactionId": { $in: [null, ""] } },
      ],
    }, READ);
    if (previous) return null;
    let inserted;
    try {
      inserted = await operations.insertOne({ ...exact, phase: "CLAIMING", orderRevision,
        target: scope.target, issuedInstance: scope.clientSubscriptionId, createdAt: new Date(now()) }, WRITE);
    } catch (error) {
      if (error?.code === 11000 && await operations.findOne({ _id: data.key, kind: NATIVE_ROUTE }, READ)) {
        return { nativeOwner: true };
      }
      return null;
    }
    if (inserted?.acknowledged !== true) return null;

    let claimAcknowledged = false;
    const claimStore = { ...store, async claimGroupBooking(order, binding) {
      if (order.revision !== orderRevision) return false;
      claimAcknowledged = await store.claimGroupBooking(order, binding);
      return claimAcknowledged;
    } };
    const lifecycle = createLifecycle({ store: claimStore,
      groupBookingQuote: { async readForClaim() { return { ...proof, noPriorOperation: true }; } } });
    const claim = await lifecycle.claimGroupBooking({ ...scope, operationId: data.operationId, quoteSha256: proof.quoteSha256 });
    if (!claimAcknowledged || claim.operationId !== data.operationId) return { operationId: claim.operationId };
    const current = await readOrder(scope);
    const owned = current && readGroupBookingBinding(current, now(), digest);
    if (!owned || current.revision !== orderRevision + 1 || owned.binding.operationId !== data.operationId
      || digest(owned.binding.quote) !== digest(quote)) return { operationId: data.operationId };
    const update = await operations.updateOne({ ...exact, phase: "CLAIMING", orderRevision },
      { $set: { phase: "CLAIMED", bindingSha256: owned.bindingSha256, orderRevision: current.revision } }, WRITE);
    if (update?.acknowledged !== true || update.modifiedCount !== 1) return { operationId: data.operationId };
    return { ...data, bindingSha256: owned.bindingSha256, orderRevision: current.revision };
  }

  async function advance(data, ctx, step, readAuthority) {
    const { proof } = data;
    const booking = step === "booking_create";
    if (!owner(ctx, proof, data.operationId) || !hasTerms(ctx, proof)) return false;
    const until = Math.min(Date.parse(proof.quote.expiresAt), Date.parse(proof.cutoffAt), Date.parse(proof.cupValidUntil));
    if (!(until > now())) return false;
    const latest = await readAuthority();
    const bound = latest?.order && readGroupBookingBinding(latest.order, now(), digest);
    const authority = latest?.authority;
    const context = authority?.evidence?.context;
    const evidence = context?.evidence;
    const { sources } = proof;
    if (!bound || latest.order.revision !== data.orderRevision || bound.bindingSha256 !== data.bindingSha256
      || authority?.orderRevision !== data.orderRevision || digest(authority.scope) !== digest(proof.scope)
      || context?.policyDigest !== proof.quote.policyDigest || context?.policy?.policyVersion !== sources.policyVersion
      || context?.subscriptionInstanceId !== sources.subscriptionInstanceId
      || evidence?.instanceRevision !== sources.instanceRevision || evidence?.mappingRevision !== sources.mappingRevision
      || evidence?.mappingId !== sources.mappingId || evidence?.publicationId !== sources.publicationId
      || Date.parse(authority.evidence.validUntil) <= now()) return false;
    const criteria = { ...seal(data), bindingSha256: data.bindingSha256,
      phase: booking ? "CLAIMED" : "BOOKING_SENT", orderRevision: booking ? data.orderRevision : data.orderRevision - 1,
      $expr: { $lt: ["$$NOW", new Date(until)] } };
    const next = { phase: booking ? "BOOKING_SENT" : "TRANSACTION_SENT", orderRevision: data.orderRevision };
    if (!booking) {
      if (typeof ctx.confirmedBookingId !== "string" || !UUID.test(ctx.confirmedBookingId)
        || ctx.lk1.transactionIntent?.bookingId !== ctx.confirmedBookingId
        || ctx.lk1.transactionIntent?.chargeMinor !== proof.quote.amountMinor) return false;
      next.bookingId = ctx.confirmedBookingId;
    }
    const updated = await operations.updateOne(criteria, { $set: next }, WRITE);
    if (updated?.acknowledged !== true || updated.modifiedCount !== 1) return false;

    // The effect grant is on the order itself so concurrent lifecycle changes
    // cannot pass a stale revision copied into the separate custody document.
    const marker = booking ? "groupC06.bookingDispatch" : "groupC06.transactionDispatch";
    const grant = await orders.updateOne({
      _id: proof.scope.orderId, tenantId: proof.scope.tenantId, userId: proof.scope.userId,
      requestHash: proof.scope.orderRequestHash, revision: data.orderRevision,
      state: "ACTIVE", "payment.status": "PAID", "activation.state": "ACTIVE",
      "groupC06.binding": bound.binding, [marker]: { $exists: false },
      ...(!booking ? { "groupC06.bookingDispatch.attemptId": data.attemptId } : {}),
      $expr: { $lt: ["$$NOW", new Date(until)] },
    }, {
      $set: { [marker]: { attemptId: data.attemptId, quoteId: proof.quoteId, ...(next.bookingId ? { bookingId: next.bookingId } : {}) } },
      $inc: { revision: 1 },
    }, WRITE);
    if (grant?.acknowledged !== true || grant.modifiedCount !== 1) return false;
    data.orderRevision += 1;
    return true;
  }

  async function finish(data, ctx, body, targets) {
    const { proof } = data;
    const bookingId = body?.bookingId;
    const transactionId = body?.transactionId;
    if (!owner(ctx, proof, data.operationId) || !hasTerms(ctx, proof) || body?.state !== "CONFIRMED"
      || typeof bookingId !== "string" || !UUID.test(bookingId)
      || ctx.immediateBookingId !== bookingId || ctx.confirmedBookingId !== bookingId
      || body.toPayMinor !== proof.quote.amountMinor || ctx.lk1.transactionId !== transactionId
      || typeof transactionId !== "string" || !transactionId
      || ctx.lk1.checkout?.paymentUrl !== body.paymentUrl) return false;
    const exact = { ...seal(data), phase: "TRANSACTION_SENT", bindingSha256: data.bindingSha256,
      orderRevision: data.orderRevision - 1, bookingId };
    const operation = await operations.findOne({ _id: ctx.operationKey, state: "CONFIRMED",
      tenantKey: proof.scope.tenantId, actorClientId: proof.scope.providerClientId, operationId: data.operationId,
      exerciseId: proof.scope.target.exerciseId, clientSubscriptionId: proof.scope.clientSubscriptionId,
      bookingId, upstreamBookingId: bookingId, "lk1.checkout.transactionId": transactionId,
      "lk1.checkout.toPayMinor": proof.quote.amountMinor }, READ);
    if (!operation || await targets.readGroupBooking({ providerClientId: proof.scope.providerClientId,
      exerciseId: proof.scope.target.exerciseId, startsAt: proof.scope.target.startsAt, bookingId }) !== true) return false;
    const checkout = await targets.readGroupCheckoutPayment({ bookingId, transactionId,
      providerClientId: proof.scope.providerClientId, productId: proof.quote.productId,
      amountMinor: proof.quote.amountMinor, paymentUrl: body.paymentUrl });
    if (!checkout) return null;
    const persisted = await operations.updateOne(exact, { $set: { phase: "RECEIPTED", transactionId } }, WRITE);
    if (persisted?.acknowledged !== true || persisted.modifiedCount !== 1) return false;
    const latest = await readOrder(proof.scope);
    const bound = latest && readGroupBookingBinding(latest, now(), digest);
    if (!bound || bound.bindingSha256 !== data.bindingSha256 || latest.revision !== data.orderRevision
      || latest.groupC06.transactionDispatch?.attemptId !== data.attemptId
      || latest.groupC06.transactionDispatch?.bookingId !== bookingId) return false;
    const receipt = { schemaVersion: 1, bindingSha256: bound.bindingSha256, bookingId,
      observedAt: new Date(now()).toISOString(), operationId: data.operationId };
    const updated = await orders.updateOne({ _id: latest.orderId, tenantId: latest.tenantId, userId: latest.userId,
      revision: latest.revision, requestHash: latest.requestHash, "groupC06.binding": bound.binding,
      "groupC06.receipt": { $exists: false } }, {
      $set: { "groupC06.receipt": receipt }, $inc: { revision: 1 },
    }, WRITE);
    return updated?.acknowledged === true && updated.modifiedCount === 1 ? checkout : null;
  }
  async function readPayment(binding, receipt, readProvider) {
    const key = groupCheckoutKey(binding.tenantId, binding.providerClientId, binding.target.exerciseId);
    const filters = { _id: key, kind: TYPE, phase: "RECEIPTED", orderId: binding.orderId,
      operationId: binding.operationId, bindingSha256: receipt.bindingSha256, bookingId: receipt.bookingId };
    const effect = await operations.findOne(filters, READ);
    if (!effect?.transactionId) return null;
    const native = await operations.findOne({
      _id: "lk1-product:" + JSON.stringify([binding.tenantId, binding.providerClientId, binding.operationId]),
      state: "CONFIRMED", exerciseId: binding.target.exerciseId, clientSubscriptionId: binding.clientSubscriptionId,
      bookingId: receipt.bookingId, "lk1.transactionId": effect.transactionId,
      "lk1.checkout.transactionId": effect.transactionId, "lk1.checkout.toPayMinor": binding.quote.amountMinor,
      "lk1.unpaidCancellation": { $exists: false },
    }, READ);
    if (!native?.lk1?.checkout?.paymentUrl) return null;
    return readProvider({ bookingId: receipt.bookingId, transactionId: effect.transactionId,
      providerClientId: binding.providerClientId, productId: binding.quote.productId,
      amountMinor: binding.quote.amountMinor, paymentUrl: native.lk1.checkout.paymentUrl });
  }

  return { admitNative, begin, advance, finish, readPayment };
}
