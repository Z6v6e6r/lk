// Only the legacy self-service group flow may re-read after a durable provider ACK.
const groupReadScope = ctx => ctx.caller === "http" && ctx.action === "book"
  && ctx.category === "group_training" && !ctx.lk1 && !ctx.lk2LegacyJoin
  && !ctx.managedJoinV2 && !ctx.managedActivationRequired && !ctx.managedEntitlementOperationId
  && !ctx.managedCreateBinding && !ctx.trainingRegistration && !ctx.immediateBookingId
  && [ctx.tenantKey, ctx.operationKey, ctx.operationId, ctx.actorClientId, ctx.exerciseId,
    ctx.clientSubscriptionId, ctx.serviceDate, ctx.correlationId, ctx.authHeader]
    .every(value => typeof value === "string" && value.trim());
const groupReadBinding = ctx => JSON.stringify([ctx.tenantKey, ctx.operationKey, ctx.operationId,
  ctx.actorClientId, ctx.exerciseId, ctx.clientSubscriptionId, ctx.serviceDate, ctx.correlationId]);
const groupReadPath = ctx => "/end-user/api/v2/" + ctx.tenantKey + "/bookings?size=1000";
const groupReadPending = ctx => finishPending(ctx, "Viva приняла запрос, подтверждение записи ещё не получено");
const groupReadAliases = (expected, aliases) => aliases.every(value => value === undefined
  || (typeof value === "string" && value === expected));
const groupReadResult = ctx => {
  const proof = ctx.groupRead;
  delete ctx.groupRead;
  const url = VIVA_API_BASE + groupReadPath(ctx);
  const retry = ctx.step === "group_confirmation_retry";
  // The HTTP request node routes transport errors away from this function. The
  // request object is shared by Node-RED clones and lives only for this request.
  if (retry) {
    if (msg.req?.lkGroupReadWaiting !== true) return null;
    delete msg.req.lkGroupReadWaiting;
  }
  if (!proof || (retry ? proof.retried !== true : proof.retried !== undefined)
    || typeof proof.acceptedAt !== "string" || !Number.isFinite(Date.parse(proof.acceptedAt))
    || new Date(proof.acceptedAt).toISOString() !== proof.acceptedAt
    || !groupReadScope(ctx) || proof.binding !== groupReadBinding(ctx) || proof.authHeader !== ctx.authHeader
    || msg.error || msg.statusCode !== 200 || msg.method !== "GET" || msg.url !== url || msg.responseUrl !== url
    || msg.followRedirects !== false || msg.maxRedirects !== 0 || !hasCompleteBookingList(msg.payload)
    || !hasBookingListShape(msg.payload)) return groupReadPending(ctx);
  const rows = extractItems(msg.payload);
  if (!Array.isArray(msg.payload) && (!Array.isArray(msg.payload.content)
    || msg.payload.number !== 0 || msg.payload.last !== true || msg.payload.totalElements !== rows.length
    || (msg.payload.hasNext !== undefined && msg.payload.hasNext !== false)
    || (msg.payload.totalPages !== 1 && !(rows.length === 0 && msg.payload.totalPages === 0)))) return groupReadPending(ctx);
  if (rows.length >= 1000 || rows.some(row => !isObj(row) || !bookingExerciseId(row)
    || !groupReadAliases(ctx.actorClientId, [row.clientId, row.userId, row.playerId, row.client?.id, row.client?.clientId])
    || (row.client !== undefined && !isObj(row.client)))) return groupReadPending(ctx);
  const matches = rows.filter(row => normalizeId(bookingExerciseId(row)) === normalizeId(ctx.exerciseId));
  if (!matches.length && !retry) {
    const req = msg.req;
    if (!req || !Object.isExtensible(req) || req.lkGroupReadWaiting !== undefined) return groupReadPending(ctx);
    ctx.groupRead = { ...proof, retried: true };
    const output = prepareUserGet(ctx, "group_confirmation_retry", groupReadPath(ctx));
    // Keep an independent message for a missing callback. The first of the
    // response and timer takes the flag before returning 202 or starting CAS.
    output[OUTPUT_HTTP] = { ...msg, _subscriptionBooking: { ...ctx }, requestTimeout: 3000 };
    delete ctx.groupRead;
    return new Promise(resolve => setTimeout(() => {
      req.lkGroupReadWaiting = true;
      setTimeout(() => {
        if (req.lkGroupReadWaiting !== true) return;
        delete req.lkGroupReadWaiting;
        node.send(groupReadPending(ctx));
      }, 3500);
      resolve(output);
    }, 1500));
  }
  const row = matches[0];
  const sub = row?.clientSubscription;
  if (!retry || matches.length !== 1 || !bookingId(row) || row.isCancelled !== false || isInactiveBooking(row)
    || rows.some(other => other !== row && [other.id, other.bookingId, other.uuid]
      .some(id => normalizeId(id) === normalizeId(bookingId(row))))
    || !groupReadAliases(bookingId(row), [row.id, row.bookingId, row.uuid])
    || !groupReadAliases(ctx.exerciseId, [row.exercise?.id, row.exercise?.uuid, row.exerciseId, row.vivaExerciseId, row.eventId])
    || !groupReadAliases(ctx.clientSubscriptionId, [row.clientSubscriptionId, row.subscriptionId, row.clientSubId,
      sub?.id, sub?.clientSubscriptionId, sub?.subscriptionId, sub?.uuid, row.subscription?.id,
      row.subscription?.clientSubscriptionId, row.subscription?.subscriptionId, row.subscription?.uuid])
    || (row.isFamilyBooking !== undefined && row.isFamilyBooking !== false)
    || row.familyMember != null || row.clientOneTimeId != null
    || row.paymentType !== "SUBSCRIPTION" || !groupReadAliases("SUBSCRIPTION", [row.paymentMethod])
    || normalizeId(bookingSubscriptionId(row)) !== normalizeId(ctx.clientSubscriptionId)
    || eventDate(row) !== ctx.serviceDate
    || [row.exercise, row.event, row.tournament].some(item => isObj(item)
      && eventDate(item) && eventDate(item) !== ctx.serviceDate)) return groupReadPending(ctx);
  ctx.groupReadConfirmedAt = proof.acceptedAt;
  return prepareConfirmedUpdate(ctx, row);
};
