// A confirmed operation proves the booking and the original quote. A replay
// needs current provider evidence before it can return any payment instruction.
const levelManagedTrainingReplayBooking = "lk1_managed_training_replay_booking";
const levelManagedTrainingReplayTransaction = "lk1_managed_training_replay_transaction";
const levelManagedTrainingReplayStop = () => lk1Stop(ctx, "TRAINING_PAYMENT_RECONCILIATION_REQUIRED");
const levelManagedTrainingAliases = (values, expected, required = false) => {
  const supplied = values.filter(value => value != null && value !== "");
  return (!required || supplied.length > 0) && supplied.every(value => value === expected);
};
const levelManagedTrainingBookingEchoes = value => {
  if (value == null || value === "") return [];
  if (Array.isArray(value)) return value.flatMap(levelManagedTrainingBookingEchoes);
  if (!isObj(value)) return [value];
  const ids = [value.id, value.uuid, value.bookingId, value.clientBookingId].flatMap(levelManagedTrainingBookingEchoes);
  return ids.length ? ids : [value];
};
const levelManagedTrainingPaymentStatuses = value => [value.status, value.state, value.paymentStatus,
  value.transaction?.status, value.transaction?.paymentStatus,
  isObj(value.transactionStatus) ? value.transactionStatus.transactionStatus : value.transactionStatus,
  value.transactionStatus?.status];
const levelManagedTrainingCardStates = (cards, field) => cards.map(card => card[field])
  .filter(value => value != null && value !== "")
  .map(value => typeof value === "string" ? value.trim().toUpperCase() : value);
const levelManagedTrainingPendingCardStates = ["NEW", "PENDING", "CREATED"];
const levelManagedTrainingPaidCardStates = ["CONFIRMED", "PAID", "SUCCESS", "SUCCEEDED", "CAPTURED", "COMPLETED", "APPROVED"];
const levelManagedTrainingRefunded = value => value.possibleDoublePayment || value.processingStatus != null
  || value.refundAmountMinor || value.refundAmount || value.partiallyPaid || value.partiallyRefunded
  || value.chargeback || value.chargebackAt || value.reversed || value.refunded || value.refund || value.refundedAt || value.refundDate
  || value.refundSum || value.refundStatus || value.refundedAmountMinor
  || (value.transactionRefunds != null && (!Array.isArray(value.transactionRefunds) || value.transactionRefunds.length));
const levelManagedTrainingPaymentEvidence = value => value.paid === true || value.isPaid === true
  || value.paidAt || value.paymentDate || value.paidAmount || value.paidAmountMinor
  || value.settledAmount || value.settledAmountMinor
  || (value.receipts != null && (!Array.isArray(value.receipts) || value.receipts.length));
const levelManagedTrainingRead = (step, path) => readGlobal("vivacrm_access_token")
  ? prepareAdminGet(ctx, step, path) : levelManagedTrainingReplayStop();
const levelManagedTrainingBookingPath = () => `/api/v1/exercises/${encodeURIComponent(ctx.exerciseId)}/bookings?showCancelled=true&page=0&size=200`;
const levelManagedTrainingTransactionPath = () => `/api/v1/transactions/${encodeURIComponent(ctx.lk1.checkout.transactionId)}`;
const levelManagedTrainingResponseMatches = path => !msg.error && Number(msg.statusCode) === 200
  && msg.method === "GET" && msg.url === VIVA_API_BASE + path && msg.responseUrl === msg.url;
const levelManagedTrainingTime = value => typeof value === "string" && /(?:Z|[+-]\d\d:\d\d)$/.test(value)
  ? Date.parse(value) : NaN;
const levelManagedTrainingReplayStart = operation => {
  const { checkout, transactionIntent: intent, target, decision } = ctx.lk1;
  ctx.lk1IngressReplay = true;
  if (decision.benefit.finalPriceMinor === 0) {
    if (checkout || intent || ctx.lk1.transactionId || ctx.lk1.transactionAttemptedAt || ctx.lk1.unpaidCancellation)
      return levelManagedTrainingReplayStop();
    return levelManagedTrainingRead(levelManagedTrainingReplayBooking, levelManagedTrainingBookingPath());
  }
  if (!isObj(checkout) || !isObj(intent) || target.category !== "GROUP_TRAINING"
    || ![0, 1].includes(decision.subscriptionVisitCount) || isObj(ctx.lk1.unpaidCancellation)
    || (ctx.lk1.rule.productId === RESIDENCY_PRODUCT_ID && !residencyStoredBinding(ctx.lk1, ctx.clientSubscriptionId))
    || operation.exerciseId !== ctx.exerciseId || target.eventId !== ctx.exerciseId
    || !isNodeRedHttpsCheckout(checkout.paymentUrl) || !/^https:\/\/pay\.vivacrm\.ru(?::443)?\/[^\s\\]+$/.test(checkout.paymentUrl) || !toStr(checkout.transactionId)
    || checkout.transactionId !== ctx.lk1.transactionId || !ctx.lk1.transactionAttemptedAt
    || checkout.toPayMinor !== decision.benefit.finalPriceMinor || intent.chargeMinor !== checkout.toPayMinor
    || intent.bookingId !== ctx.confirmedBookingId || intent.actorClientId !== ctx.actorClientId
    || intent.studioId !== target.stationId) return levelManagedTrainingReplayStop();
  return levelManagedTrainingRead(levelManagedTrainingReplayBooking, levelManagedTrainingBookingPath());
};

if (ctx.step === levelManagedTrainingReplayBooking) {
  // A client-scoped GET may omit both owner and exercise. Use the same
  // inclusive exercise scope as the cancellation worker. Reject incomplete pages.
  if (!levelManagedTrainingResponseMatches(levelManagedTrainingBookingPath())) return levelManagedTrainingReplayStop();
  const page = msg.payload;
  const rows = Array.isArray(page) ? page : page?.content;
  if (!Array.isArray(rows) || rows.length > 200 || (Array.isArray(page) ? rows.length === 200
    : page.last !== true || page.number !== 0 || page.totalElements !== rows.length || page.hasNext === true))
    return levelManagedTrainingReplayStop();
  const exact = rows.filter(row => [row?.id, row?.bookingId, row?.uuid].includes(ctx.confirmedBookingId));
  if (exact.length !== 1) return levelManagedTrainingReplayStop();
  const booking = exact[0];
  const transactionId = ctx.lk1.checkout?.transactionId;
  const aliases = levelManagedTrainingAliases;
  if (!aliases([booking.id, booking.bookingId, booking.uuid], ctx.confirmedBookingId, true)
    || !aliases([booking.exercise?.id, booking.exercise?.uuid, booking.exerciseId, booking.vivaExerciseId, booking.eventId], ctx.exerciseId)
    || !aliases([booking.clientId, booking.client?.id, booking.client?.uuid, booking.client?.clientId], ctx.actorClientId, true)
    || !aliases([booking.studioId, booking.studio?.id], ctx.lk1.target.stationId)
    || !aliases([booking.transactionId, booking.transaction?.id, booking.transactionStatus?.transactionId], transactionId)
    || !aliases([booking.cancelled, booking.canceled, booking.isCancelled], false, true)
    || !aliases([booking.status, booking.state, booking.bookingStatus], "ACTIVE")
    || booking.cancelledAt || booking.canceledAt || booking.cancellationDate
    || isInactiveBooking(booking) || levelManagedTrainingRefunded(booking)
    || booking.waitlist === true || booking.waitingList === true) return levelManagedTrainingReplayStop();
  const visits = ctx.levelManaged.visits;
  const subscriptionIds = [booking.clientSubscriptionId, booking.subscriptionId, booking.clientSubId,
    ...[booking.subscription, booking.clientSubscription].flatMap(s => [s?.id, s?.clientSubscriptionId, s?.subscriptionId])];
  if (visits === 1 ? booking.paymentType !== "SUBSCRIPTION"
      || !aliases(subscriptionIds, ctx.clientSubscriptionId, true) || !aliases([booking.count], 1)
    : booking.paymentType !== "ON_PLACE" || isSubscriptionBooking(booking)
      || subscriptionIds.some(x => x != null && x !== "")) return levelManagedTrainingReplayStop();
  if (!transactionId) {
    if (booking.transaction != null || booking.transactionStatus?.transactionId != null
      || booking.paymentUrl || booking.paymentLink || booking.cardPaymentInfo || booking.cardPaymentStatus
      || levelManagedTrainingPaymentEvidence(booking)) return levelManagedTrainingReplayStop();
    if (!aliases([booking.toPay, booking.toPayMinor], 0, visits === 0)) return levelManagedTrainingReplayStop();
    return lk1Finish(ctx);
  }
  const bookingPaymentStatuses = levelManagedTrainingPaymentStatuses(booking).slice(2);
  const bookingCards = [booking.cardPaymentInfo, booking.cardPaymentStatus, booking.transactionStatus?.cardPaymentStatus].filter(isObj);
  const bookingRecords = [booking, booking.transaction, booking.transactionStatus, ...bookingCards].filter(isObj);
  if (bookingRecords.some(levelManagedTrainingRefunded)) return levelManagedTrainingReplayStop();
  ctx.levelManagedTrainingBookingSettled = unpaidEvidenceConflict(booking, ctx.lk1.checkout, { booking: true })
    || bookingRecords.some(levelManagedTrainingPaymentEvidence)
    || (booking.visitConfirmed != null && booking.visitConfirmed !== false)
    || !aliases(bookingPaymentStatuses, "UNPAID")
    || !aliases(levelManagedTrainingCardStates(bookingCards, "status"), "NEW")
    || levelManagedTrainingCardStates(bookingCards, "originalStatus")
      .some(value => !levelManagedTrainingPendingCardStates.includes(value));
  return levelManagedTrainingRead(levelManagedTrainingReplayTransaction, levelManagedTrainingTransactionPath());
}

if (ctx.step === levelManagedTrainingReplayTransaction) {
  const tx = unwrapRecord(msg.payload);
  if (!levelManagedTrainingResponseMatches(levelManagedTrainingTransactionPath()) || !isObj(tx)) return levelManagedTrainingReplayStop();
  const { checkout, transactionIntent: intent, target } = ctx.lk1;
  const aliases = levelManagedTrainingAliases;
  const line = Array.isArray(tx.products) && tx.products.length === 1 ? tx.products[0] : null;
  const cards = [tx.cardPaymentInfo, tx.cardPaymentStatus, tx.transactionStatus?.cardPaymentStatus].filter(isObj);
  const paymentRecords = [tx, ...cards, line, tx.transaction, tx.transactionStatus].filter(isObj);
  const statusAliases = [...levelManagedTrainingPaymentStatuses(tx), tx.transactionStatus?.originalStatus,
    tx.transactionStatus?.paymentStatus, tx.transactionStatus?.state, tx.transaction?.state, tx.originalStatus,
    line?.paymentStatus, line?.transactionStatus, line?.status, ...cards.map(card => card.paymentStatus)];
  const bookingEchoes = [tx.bookingId, tx.bookingIds, tx.paymentBookingIds,
    line?.bookingId, line?.bookingIds, line?.paymentBookingIds, line?.clientBookingId,
    ...asArray(line?.pricingDetails).flatMap(detail => [detail?.bookingId, detail?.clientBookingId])]
    .flatMap(levelManagedTrainingBookingEchoes);
  const settled = aliases(statusAliases, "PAID", true);
  const due = aliases([tx.toPay, tx.toPayMinor], checkout.toPayMinor, true)
    || (settled && aliases([tx.toPay, tx.toPayMinor], 0, true)
      && aliases([tx.paidAmountMinor, tx.paidAmount], checkout.toPayMinor, true));
  if (!aliases([tx.id, tx.transactionId], checkout.transactionId, true)
    || !aliases([tx.transactionStatus?.transactionId, tx.transaction?.id, tx.transaction?.transactionId,
      ...cards.map(card => card.transactionId)], checkout.transactionId)
    || !aliases([tx.amountMinor, tx.totalAmountMinor], checkout.toPayMinor)
    || !aliases([tx.clientId, tx.client?.id, tx.client?.uuid, tx.client?.clientId], ctx.actorClientId, true)
    || !aliases([tx.exerciseId, tx.exercise?.id], ctx.exerciseId)
    || !aliases([tx.studioId, tx.studio?.id], target.stationId)
    || !aliases(bookingEchoes, ctx.confirmedBookingId, true)
    || !aliases([tx.currency], "RUB")
    || !due
    || !aliases([tx.sum, line?.cost], intent.baseMinor)
    || !aliases([tx.discount], intent.discountMinor)
    || !isObj(line) || line.id !== intent.productId || line.type !== "SERVICE" || line.count !== 1
    || line.discount !== intent.discountMinor
    || paymentRecords.some(levelManagedTrainingRefunded)) {
    return levelManagedTrainingReplayStop();
  }
  if (aliases(statusAliases, "PAID", true)
    && ["status", "state", "originalStatus"].every(field => levelManagedTrainingCardStates(cards, field)
      .every(value => levelManagedTrainingPaidCardStates.includes(value)))
    && paymentRecords.every(record => record.isPaid !== false && record.paid !== false && !record.cancelled && !record.canceled && !record.deposit
      && aliases([record.amountMinor, record.totalAmountMinor, record.paidAmount, record.paidAmountMinor, record.settledAmount, record.settledAmountMinor], checkout.toPayMinor))) {
    finishConfirmed(ctx, ctx.confirmedBookingId);
    msg.payload = { ...msg.payload, paymentUrl: null, transactionId: checkout.transactionId,
      toPayMinor: 0, toPay: 0, paidAmountMinor: checkout.toPayMinor, paid: true,
      settlementState: "CONFIRMED",
      subscriptionVisitCount: ctx.lk1.decision.subscriptionVisitCount, gameMinutes: null };
    return emit(OUTPUT_FINAL);
  }

  const now = Date.now();
  const createdAt = levelManagedTrainingTime(tx.createDate ?? tx.createdAt);
  const expiresAt = Math.min(createdAt + 20 * 60_000, levelManagedTrainingTime(tx.paymentDueDate),
    levelManagedTrainingTime(target.startsAt));
  const urls = [tx.paymentUrl, tx.paymentLink, ...cards.flatMap(value => [value.paymentUrl, value.paymentLink])];
  if (unpaidEvidenceConflict(tx, checkout) || !aliases(statusAliases, "UNPAID", true) || ctx.levelManagedTrainingBookingSettled
    || paymentRecords.some(record => levelManagedTrainingPaymentEvidence(record)
      || record.deposit || record.cancelled || record.canceled)
    || !aliases(levelManagedTrainingCardStates(cards, "status"), "NEW", true)
    || levelManagedTrainingCardStates(cards, "originalStatus")
      .some(value => !levelManagedTrainingPendingCardStates.includes(value))
    || !aliases(urls, checkout.paymentUrl, true)
    || (tx.createdAt != null && levelManagedTrainingTime(tx.createdAt) !== createdAt)
    || !(createdAt <= now && expiresAt > now)) return levelManagedTrainingReplayStop();
  return lk1Finish(ctx);
}
