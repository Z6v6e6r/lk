// Only the local token gate can mint this proof. A Viva response, an expired
// lease, or a generic FAILED state says nothing about whether Viva wrote a booking.
const lk1PreDispatchReason = "LK1_BOOKING_NOT_DISPATCHED";
const lk1PreDispatchTokenError = "VIVA_SERVICE_TOKEN_UNAVAILABLE";
const lk1PreDispatchEffectFields = [
  "bookingId", "upstreamBookingId", "acceptedAt", "confirmedAt", "correlationId",
  "createAttemptedAt", "bookingAttemptedAt", "transactionAttemptedAt", "transactionId",
  "transactionIntent", "checkout", "visitJob", "managedCreateBinding",
  "managedEntitlementOperationId", "managedSubscriptionInstanceId", "managedJoinV2",
  "lk2LegacyJoin", "precreatedEntitlementReserved", "providerCreateReceipt", "providerCreateAttemptId",
  "tournamentAdmission", "tournamentProviderPhase", "tournamentAbort",
  "releaseBookingId", "releasedBookingIds", "freeCancellationReturn", "seatRelease",
  "unpaidCancellation", "cancelledAllowanceRelease",
];
const lk1PreDispatchAt = value => typeof value === "string" && Number.isFinite(Date.parse(value))
  && new Date(value).toISOString() === value;
const lk1PreDispatchBinding = value => [value.tenantKey, value.actorClientId, value.clientSubscriptionId,
  value.operationId, value.exerciseId, value.serviceDate, value.lk1.fingerprint];
const lk1PreDispatchTarget = value => {
  const category = { group_training: "GROUP_TRAINING", tournament: "TOURNAMENT" }[value?.category];
  return !!category && value.lk1?.target?.category === category && value.lk1.target.eventId === value.exerciseId
    && lk1FreeServiceDate(value.lk1.target.startsAt) === value.serviceDate
    && value.lk1.dailyVisitPolicyVersion === 1 && value.lk1.decision?.eligible === true
    && value.lk1.decision.subscriptionVisitCount === 1
    && lk1PreDispatchBinding(value).every(field => typeof field === "string" && field.trim() !== "");
};
const lk1PreDispatchOperationKey = value =>
  `lk1-product:${JSON.stringify([value.tenantKey, value.actorClientId, value.operationId])}`;

const lk1PreDispatchReleaseId = operation => {
  if (operation?.state !== "RELEASED" || !lk1PreDispatchTarget(operation)
    || operation._id !== lk1PreDispatchOperationKey(operation) || !lk1PreDispatchAt(operation.releasedAt)
    || operation.updatedAt !== operation.releasedAt || operation.activationState === "PENDING"
    || operation.pendingUntil != null || operation.leaseUntil != null || operation.precreateLeaseUntil != null
    || lk1PreDispatchEffectFields.some(key => operation[key] != null || operation.lk1[key] != null)) return null;

  const proof = operation.lk1.dailyVisitPreDispatchRelease;
  if (operation.releaseReason === lk1PreDispatchReason && proof?.schemaVersion === 1
    && proof.source === "local_booking_token_gate" && lk1PreDispatchAt(proof.preacceptedAt)
    && proof.preacceptedAt === operation.upstreamAttemptedAt && proof.preacceptedAt <= operation.releasedAt
    && proof.releasedAt === operation.releasedAt && operation.failedAt === operation.releasedAt
    && operation.failure?.statusCode === 503 && operation.failure.rawCode === lk1PreDispatchTokenError
    && JSON.stringify(proof.binding) === JSON.stringify(lk1PreDispatchBinding(operation))) {
    return `pre-dispatch:${operation.operationId}`;
  }

  // The legacy reconciler released this exact PREPARED operation under CAS
  // after provider readback. A reconciled booking or pending dispatch is different.
  const legacy = operation.reconciliation;
  if (operation.releaseReason === "RECONCILE_HUNG_DAILY_CLAIM"
    && legacy?.source === "hung_claim_reconciler" && legacy.observedState === "PREPARED"
    && legacy.decision === "SAFE_TO_RELEASE" && legacy.reconciledAt === operation.releasedAt
    && lk1PreDispatchAt(legacy.observedUpdatedAt) && legacy.observedUpdatedAt <= operation.releasedAt
    && legacy.observedBookingId == null && operation.upstreamAttemptedAt == null && proof == null) {
    return `reconciled-prepared:${operation.operationId}`;
  }
  return null;
};

const lk1PreDispatchContext = ctx => ctx.caller === "http" && ctx.action === "book"
  && lk1PreDispatchTarget(ctx) && ctx.operationKey === lk1PreDispatchOperationKey(ctx)
  && ctx.lk1DailyVisitOwned === true && !ctx.trainingRegistration
  && ctx.managedEnforcement?.enabled !== true && !ctx.managedRuntime && !ctx.managedDecision
  && !ctx.managedEntitlementOperationId && !ctx.precreatedEntitlementReserved
  && !ctx.managedCreateBinding && !ctx.managedJoinV2 && !ctx.lk2LegacyJoin
  && !ctx.tournamentAdmission && !ctx.tournamentDispatchGranted && !ctx.confirmedBookingId
  && !lk1PreDispatchEffectFields.some(key => ctx.lk1[key] != null);

const lk1PreDispatchResponse = ctx => {
  const identity = lk1HttpRejoinIdentity(ctx.operationId);
  const message = "Запись не была отправлена. Дневное посещение освобождено. Повторите запись.";
  if (!identity || identity.generation >= 1000) {
    return finishError(ctx, 503, message, { code: lk1PreDispatchTokenError });
  }
  const nextOperationId = `${identity.base}:rejoin:${identity.generation + 1}`;
  ctx.lk1PreDispatchResponseBinding = JSON.stringify([ctx.tenantKey, ctx.actorClientId,
    ctx.clientSubscriptionId, ctx.exerciseId, ctx.operationId, nextOperationId]);
  return finishError(ctx, 409, message, {
    code: "SUBSCRIPTION_BOOKING_RELEASED", operationId: ctx.operationId,
    nextOperationId,
  });
};

const lk1PreDispatchRelease = ctx => {
  const at = ctx.lk1PreDispatchPreaccept;
  if (!lk1PreDispatchContext(ctx) || ctx.lk1PreDispatchPreacceptAck !== true || !lk1PreDispatchAt(at)) return null;
  const releasedAt = new Date().toISOString();
  if (releasedAt < at) return lk1Stop(ctx, "LK1_PRE_DISPATCH_RELEASE_UNVERIFIED");
  const proof = { schemaVersion: 1, source: "local_booking_token_gate", preacceptedAt: at,
    releasedAt, binding: lk1PreDispatchBinding(ctx) };
  ctx.lk1PreDispatchProof = proof;
  const absent = Object.fromEntries(lk1PreDispatchEffectFields.flatMap(key =>
    [[key, { $exists: false }], [`lk1.${key}`, { $exists: false }]]));
  // One durable transition releases the owner's claim. The guard still has
  // the old owner, and the next writer must take it over with the existing CAS.
  return prepareMongoUpdate(ctx, "lk1_pre_dispatch_release_saved", {
    ...absent,
    _id: ctx.operationKey, tenantKey: ctx.tenantKey, actorClientId: ctx.actorClientId,
    clientSubscriptionId: ctx.clientSubscriptionId, operationId: ctx.operationId,
    exerciseId: ctx.exerciseId, serviceDate: ctx.serviceDate, category: ctx.category,
    state: "PENDING_CONFIRMATION", updatedAt: at, upstreamAttemptedAt: at,
    pendingUntil: new Date(Date.parse(at) + PENDING_CONFIRMATION_MS).toISOString(),
    activationState: { $ne: "PENDING" }, "lk1.fingerprint": ctx.lk1.fingerprint,
    "lk1.target.eventId": ctx.exerciseId, "lk1.target.startsAt": ctx.lk1.target.startsAt,
    "lk1.target.category": ctx.lk1.target.category,
    "lk1.dailyVisitPolicyVersion": 1, "lk1.decision.eligible": true,
    "lk1.decision.subscriptionVisitCount": 1, "lk1.dailyVisitPreDispatchRelease": { $exists: false },
  }, {
    $set: { state: "RELEASED", releaseReason: lk1PreDispatchReason, releasedAt, updatedAt: releasedAt,
      failedAt: releasedAt, failure: { statusCode: 503, rawCode: lk1PreDispatchTokenError,
        message: "Сервисный токен Viva временно недоступен" }, "lk1.dailyVisitPreDispatchRelease": proof },
    $unset: { pendingUntil: "", leaseUntil: "", precreateLeaseUntil: "" },
  });
};
