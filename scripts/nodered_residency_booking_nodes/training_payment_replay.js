// A confirmed operation proves the booking and the original quote. A replay
// needs current provider evidence before it can return any payment instruction.
const residencyTrainingReplayBooking = "lk1_residency_training_replay_booking";
const residencyTrainingReplayTransaction = "lk1_residency_training_replay_transaction";
const residencyTrainingReplayStop = () => lk1Stop(ctx, "RESIDENCY_TRAINING_PAYMENT_RECONCILIATION_REQUIRED");
const residencyTrainingAliases = (values, expected, required = false) => {
  const supplied = values.filter(value => value != null && value !== "");
  return (!required || supplied.length > 0) && supplied.every(value => value === expected);
};
const residencyTrainingBookingEchoes = value => {
  if (value == null || value === "") return [];
  if (Array.isArray(value)) return value.flatMap(residencyTrainingBookingEchoes);
  if (!isObj(value)) return [value];
  const ids = [value.id, value.uuid, value.bookingId, value.clientBookingId].flatMap(residencyTrainingBookingEchoes);
  return ids.length ? ids : [value];
};
const residencyTrainingPaymentStatuses = value => [value.status, value.state, value.paymentStatus,
  value.transaction?.status, value.transaction?.paymentStatus,
  isObj(value.transactionStatus) ? value.transactionStatus.transactionStatus : value.transactionStatus,
  value.transactionStatus?.status];
const residencyTrainingCardStates = (cards, field) => cards.map(card => card[field])
  .filter(value => value != null && value !== "")
  .map(value => typeof value === "string" ? value.trim().toUpperCase() : value);
const residencyTrainingPendingCardStates = ["NEW", "PENDING", "CREATED"];
const residencyTrainingPaidCardStates = ["CONFIRMED", "PAID", "SUCCESS", "SUCCEEDED", "CAPTURED", "COMPLETED", "APPROVED"];
const residencyTrainingRefunded = value => value.refunded || value.refund || value.refundedAt || value.refundDate
  || value.refundSum || value.refundStatus || value.refundedAmountMinor
  || (value.transactionRefunds != null && (!Array.isArray(value.transactionRefunds) || value.transactionRefunds.length));
const residencyTrainingRead = (step, path) => readGlobal("vivacrm_access_token")
  ? prepareAdminGet(ctx, step, path) : residencyTrainingReplayStop();
const residencyTrainingBookingPath = () => `/api/v1/clients/${encodeURIComponent(ctx.actorClientId)}/bookings/${encodeURIComponent(ctx.confirmedBookingId)}`;
const residencyTrainingTransactionPath = () => `/api/v1/transactions/${encodeURIComponent(ctx.lk1.checkout.transactionId)}`;
const residencyTrainingResponseMatches = path => !msg.error && Number(msg.statusCode) === 200
  && msg.method === "GET" && msg.url === VIVA_API_BASE + path && msg.responseUrl === msg.url;
const residencyTrainingTime = value => typeof value === "string" && /(?:Z|[+-]\d\d:\d\d)$/.test(value)
  ? Date.parse(value) : NaN;
const residencyTrainingCheckoutScope = (operation, quote) => ctx.caller === "http"
  && operation.category === "group_training" && quote.rule?.productId === RESIDENCY_PRODUCT_ID
  && quote.decision?.benefit?.finalPriceMinor > 0;
const residencyTrainingReplayStart = operation => {
  const { checkout, transactionIntent: intent, target, decision } = ctx.lk1;
  ctx.lk1IngressReplay = true;
  if (!isObj(checkout) || !isObj(intent) || target.category !== "GROUP_TRAINING"
    || decision.subscriptionVisitCount !== 0 || isObj(ctx.lk1.unpaidCancellation)
    || !residencyStoredBinding(ctx.lk1, ctx.clientSubscriptionId)
    || operation.exerciseId !== ctx.exerciseId || target.eventId !== ctx.exerciseId
    || !isNodeRedHttpsCheckout(checkout.paymentUrl) || !toStr(checkout.transactionId)
    || checkout.transactionId !== ctx.lk1.transactionId || !ctx.lk1.transactionAttemptedAt
    || checkout.toPayMinor !== decision.benefit.finalPriceMinor || intent.chargeMinor !== checkout.toPayMinor
    || intent.bookingId !== ctx.confirmedBookingId || intent.actorClientId !== ctx.actorClientId
    || intent.studioId !== target.stationId) return residencyTrainingReplayStop();
  return residencyTrainingRead(residencyTrainingReplayBooking, residencyTrainingBookingPath());
};

if (ctx.step === residencyTrainingReplayBooking) {
  const booking = unwrapRecord(msg.payload);
  if (!residencyTrainingResponseMatches(residencyTrainingBookingPath()) || !isObj(booking)) return residencyTrainingReplayStop();
  const transactionId = ctx.lk1.checkout.transactionId;
  const aliases = residencyTrainingAliases;
  if (!aliases([booking.id, booking.bookingId, booking.uuid], ctx.confirmedBookingId, true)
    || !aliases([booking.exercise?.id, booking.exercise?.uuid, booking.exerciseId, booking.vivaExerciseId, booking.eventId], ctx.exerciseId, true)
    || !aliases([booking.clientId, booking.client?.id, booking.client?.uuid, booking.client?.clientId], ctx.actorClientId, true)
    || !aliases([booking.studioId, booking.studio?.id], ctx.lk1.target.stationId)
    || !aliases([booking.transactionId, booking.transaction?.id, booking.transactionStatus?.transactionId], transactionId)
    || !aliases([booking.cancelled, booking.canceled, booking.isCancelled], false, true)
    || !aliases([booking.status, booking.state, booking.bookingStatus], "ACTIVE")
    || booking.cancelledAt || booking.canceledAt || booking.cancellationDate
    || isInactiveBooking(booking) || isSubscriptionBooking(booking) || residencyTrainingRefunded(booking)
    || !["ON_PLACE", "ONE_TIME"].includes(booking.paymentType)) return residencyTrainingReplayStop();
  const bookingPaymentStatuses = residencyTrainingPaymentStatuses(booking).slice(2);
  const bookingCards = [booking.cardPaymentStatus, booking.transactionStatus?.cardPaymentStatus].filter(isObj);
  if (bookingCards.some(residencyTrainingRefunded)) return residencyTrainingReplayStop();
  ctx.residencyTrainingBookingSettled = booking.paid === true || Boolean(booking.paymentDate || booking.paidAt)
    || (booking.visitConfirmed != null && booking.visitConfirmed !== false)
    || !aliases(bookingPaymentStatuses, "UNPAID")
    || !aliases(residencyTrainingCardStates(bookingCards, "status"), "NEW")
    || residencyTrainingCardStates(bookingCards, "originalStatus")
      .some(value => !residencyTrainingPendingCardStates.includes(value));
  return residencyTrainingRead(residencyTrainingReplayTransaction, residencyTrainingTransactionPath());
}

if (ctx.step === residencyTrainingReplayTransaction) {
  const tx = unwrapRecord(msg.payload);
  if (!residencyTrainingResponseMatches(residencyTrainingTransactionPath()) || !isObj(tx)) return residencyTrainingReplayStop();
  const { checkout, transactionIntent: intent, target } = ctx.lk1;
  const aliases = residencyTrainingAliases;
  const line = Array.isArray(tx.products) && tx.products.length === 1 ? tx.products[0] : null;
  const cards = [tx.cardPaymentInfo, tx.cardPaymentStatus, tx.transactionStatus?.cardPaymentStatus].filter(isObj);
  const statusAliases = residencyTrainingPaymentStatuses(tx);
  const bookingEchoes = [tx.bookingId, tx.bookingIds, tx.paymentBookingIds,
    line?.bookingId, line?.bookingIds, line?.paymentBookingIds, line?.clientBookingId,
    ...asArray(line?.pricingDetails).flatMap(detail => [detail?.bookingId, detail?.clientBookingId])]
    .flatMap(residencyTrainingBookingEchoes);
  if (!aliases([tx.id, tx.transactionId], checkout.transactionId, true)
    || !aliases([tx.clientId, tx.client?.id, tx.client?.uuid, tx.client?.clientId], ctx.actorClientId, true)
    || !aliases([tx.exerciseId, tx.exercise?.id], ctx.exerciseId)
    || !aliases([tx.studioId, tx.studio?.id], target.stationId)
    || !aliases(bookingEchoes, ctx.confirmedBookingId, true)
    || !aliases([tx.currency], "RUB")
    || !aliases([tx.toPay, tx.toPayMinor], checkout.toPayMinor, true)
    || !aliases([tx.sum, line?.cost], intent.baseMinor)
    || !aliases([tx.discount], intent.discountMinor)
    || !isObj(line) || line.id !== intent.productId || line.type !== "SERVICE" || line.count !== 1
    || line.discount !== intent.discountMinor
    || [tx, line, ...cards].some(residencyTrainingRefunded)) {
    return residencyTrainingReplayStop();
  }
  if (aliases(statusAliases, "PAID", true)
    && ["status", "originalStatus"].every(field => residencyTrainingCardStates(cards, field)
      .every(value => residencyTrainingPaidCardStates.includes(value)))
    && [tx, ...cards].every(record => record.paid !== false && !record.cancelled && !record.canceled && !record.deposit
      && aliases([record.paidAmount, record.paidAmountMinor, record.settledAmount, record.settledAmountMinor], checkout.toPayMinor))) {
    finishConfirmed(ctx, ctx.confirmedBookingId);
    msg.payload = { ...msg.payload, paymentUrl: null, transactionId: checkout.transactionId,
      toPayMinor: 0, toPay: 0, paidAmountMinor: checkout.toPayMinor, paid: true,
      settlementState: "CONFIRMED",
      subscriptionVisitCount: ctx.lk1.decision.subscriptionVisitCount, gameMinutes: null };
    return emit(OUTPUT_FINAL);
  }

  const now = Date.now();
  const createdAt = residencyTrainingTime(tx.createDate ?? tx.createdAt);
  const expiresAt = Math.min(createdAt + 20 * 60_000, residencyTrainingTime(tx.paymentDueDate),
    residencyTrainingTime(target.startsAt));
  const urls = [tx.paymentUrl, tx.paymentLink, ...cards.flatMap(value => [value.paymentUrl, value.paymentLink])];
  if (!aliases(statusAliases, "UNPAID", true) || ctx.residencyTrainingBookingSettled
    || [tx, ...cards].some(record => record.paid === true || record.paidAt || record.paymentDate
      || record.paidAmount || record.paidAmountMinor || record.settledAmount || record.settledAmountMinor
      || record.deposit || record.cancelled || record.canceled)
    || !aliases(residencyTrainingCardStates(cards, "status"), "NEW", true)
    || residencyTrainingCardStates(cards, "originalStatus")
      .some(value => !residencyTrainingPendingCardStates.includes(value))
    || !aliases(urls, checkout.paymentUrl, true)
    || (tx.createdAt != null && residencyTrainingTime(tx.createdAt) !== createdAt)
    || !(createdAt <= now && expiresAt > now)) return residencyTrainingReplayStop();
  return lk1Finish(ctx);
}
