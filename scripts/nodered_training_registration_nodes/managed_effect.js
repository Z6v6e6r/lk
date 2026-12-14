// This binding is introduced only by the signed Node-RED ingress, never by
// reading a user-provided field from the public booking body.
function levelManagedQuoteMatches(ctx, signed, quote) {
  const target = quote?.target;
  const decision = quote?.decision;
  const expected = signed.quote;
  return ctx.caller === 'http' && ctx.action === 'book' && ctx.category === 'group_training'
    && ctx.managedAction === 'BOOK_GROUP_TRAINING' && ctx.tenantKey === signed.tenantKey
    && ctx.actorClientId === signed.actorClientId && ctx.clientSubscriptionId === signed.clientSubscriptionId
    && ctx.exerciseId === signed.exerciseId && ctx.operationId === signed.operationId
    && target?.category === 'GROUP_TRAINING' && target.eventId === signed.exerciseId
    && target.stationId === signed.stationId && target.priceProductId === expected.productId
    && target.basePriceMinor === expected.basePriceMinor && target.durationMinutes === expected.durationMinutes
    && Date.parse(target.startsAt) === Date.parse(expected.startsAt)
    && quote.rule?.productId === signed.subscriptionProductId && decision?.eligible === true
    && decision.subscriptionVisitCount === signed.visits && decision.benefit?.finalPriceMinor === expected.amountMinor
    && lk1EventPaymentQuoteBinding(ctx, quote)?.chargeMinor === expected.amountMinor;
}
// Distinct signed operation IDs can still compete for the same provider seat.
// Use the existing collection's unique _id. Neither a timeout nor a changed
// subscription frees this claim. Reconciliation must retain both originals.
function levelManagedSeatKey(signed) {
  return 'lk1-training-seat-v1:' + JSON.stringify([signed.tenantKey,
    signed.actorClientId.toLowerCase(), signed.exerciseId.toLowerCase()]);
}
function levelManagedSeatClaim(value) {
  const ctx = value._subscriptionBooking;
  const signed = ctx.levelManaged;
  const id = levelManagedSeatKey(signed);
  signed.pendingInsert = value.payload;
  ctx.step = 'lk1_managed_training_seat_claim';
  value.payload = [{ _id: id }, { $setOnInsert: {
    kind: 'SIGNED_TRAINING_SEAT_V1', ownerOperationKey: ctx.operationKey,
    ownerBinding: signed.binding, createdAt: new Date().toISOString(),
  } }, { upsert: true, writeConcern: { w: 'majority', j: true } }];
  return emit(OUTPUT_MONGO_UPDATE, value);
}
function levelManagedGate(index, value) {
  const ctx = value._subscriptionBooking;
  const signed = ctx?.levelManaged;
  if (!signed || index === OUTPUT_FINAL) return null;
  if (index === OUTPUT_DEBUG) return [null, null, null, null, null, null, null, null, null];
  const hold = () => finishPending(ctx, 'Требуется сверка исходной записи', { code: 'TRAINING_ORIGINAL_REQUIRED' });
  if (ctx.actorClientId !== signed.actorClientId || ctx.tenantKey !== signed.tenantKey
    || ctx.operationId !== signed.operationId || ctx.exerciseId !== signed.exerciseId
    || ctx.clientSubscriptionId !== signed.clientSubscriptionId) return hold();
  if (index === OUTPUT_MONGO_FIND || (index === OUTPUT_HTTP && value.method === 'GET')) return null;
  if (signed.originalOnly || signed.replay) return hold();
  if (index === OUTPUT_MANAGED_POLICY || index === 7) return null;
  if (index === OUTPUT_HTTP && levelGroupPrivateReadAllowed(ctx)) return null;
  if (!levelManagedQuoteMatches(ctx, signed, ctx.lk1)) return hold();
  const target = ctx.levelGroupTarget;
  const initial = index === OUTPUT_MONGO_INSERT && ctx.step === 'operation_insert';
  const seat = index === OUTPUT_MONGO_UPDATE && ctx.step === 'lk1_managed_training_seat_claim';
  const booking = index === OUTPUT_HTTP && ctx.step === 'booking_create';
  const payment = index === OUTPUT_HTTP && ctx.step === 'lk1_transaction_create';
  if ((initial || seat || booking || payment) && (levelManagedStopped || signed.until <= Date.now()
    || levelGroupMode() !== 'enforce' || target?.typeId !== signed.typeId || target.directionId !== signed.directionId
    || target.category !== 'group_training' || Date.parse(signed.quote.startsAt) <= Date.now())) return hold();
  if (seat || (initial && signed.seatKey)) {
    const age = Date.now() - signed.evaluatedAt;
    if (!(age >= 0 && age < 10000)) return hold();
  }
  if (initial) {
    const [row, options] = value.payload;
    if (row.operationId !== signed.operationId || row._id !== ctx.operationKey
      || options?.writeConcern?.w !== 'majority' || options.writeConcern.j !== true
      || !levelManagedQuoteMatches(ctx, signed, row.lk1)) return hold();
    row.levelManagedBinding = signed.binding;
    signed.claimKey = row._id;
    return null;
  }
  if (!signed.claimKey || signed.claimKey !== ctx.operationKey) return hold();
  if (seat) {
    const [query, update, options] = value.payload;
    const row = update.$setOnInsert;
    if (signed.seatKey || !signed.pendingInsert || query._id !== levelManagedSeatKey(signed)
      || !options?.upsert || row?.kind !== 'SIGNED_TRAINING_SEAT_V1'
      || row.ownerOperationKey !== signed.claimKey || row.ownerBinding !== signed.binding
      || options?.writeConcern?.w !== 'majority' || options.writeConcern.j !== true) return hold();
    return null;
  }
  if (signed.seatKey !== levelManagedSeatKey(signed)) return hold();
  if (index === OUTPUT_MONGO_UPDATE) {
    const query = value.payload[0];
    if (query._id === signed.claimKey) query.levelManagedBinding = signed.binding;
    return null;
  }
  if (payment) {
    const intent = ctx.lk1.transactionIntent;
    const body = value.payload;
    const product = body?.products?.[0];
    if (signed.quote.amountMinor <= 0 || !ctx.confirmedBookingId || !ctx.lk1.transactionAttemptedAt
      || ctx.lk1.transactionId || ctx.lk1.checkout || value.method !== 'POST'
      || value.url !== VIVA_API_BASE + '/api/v1/transactions'
      || intent?.chargeMinor !== signed.quote.amountMinor || intent.baseMinor !== signed.quote.basePriceMinor
      || intent.discountMinor !== intent.baseMinor - intent.chargeMinor || intent.productId !== signed.quote.productId
      || intent.actorClientId !== signed.actorClientId || intent.bookingId !== ctx.confirmedBookingId
      || intent.studioId !== signed.stationId || body?.studioId !== intent.studioId || body.paymentMethod !== 'SMS'
      || normalizePhone(body.clientPhone) !== normalizePhone(ctx.actorPhone) || body.deposit !== 0
      || !Array.isArray(body.products) || body.products.length !== 1 || product?.id !== intent.productId
      || product.type !== 'SERVICE' || product.count !== 1 || product.discount !== intent.discountMinor
      || product.customAmount !== null || !Array.isArray(product.bookingIds) || product.bookingIds.length !== 1
      || product.bookingIds[0] !== intent.bookingId) return hold();
    return null;
  }
  if (booking || (index === OUTPUT_HTTP && ctx.step === 'lk1_group_payment_products' && signed.quote.amountMinor > 0)) return null;
  return hold();
}
