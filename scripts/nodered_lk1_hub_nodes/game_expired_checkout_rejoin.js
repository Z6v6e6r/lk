const lk1GameLeaveOperationKey = (op) => {
  const gameId = msg._splitCtx?.gameId;
  return op?.releaseSource === "GAME_LEAVE" && op.releaseReason == null && op.reconciliation == null
    && typeof gameId === "string" && gameId.length > 0
    && typeof op.releaseOperationId === "string" && op.releaseOperationId.length > 0
    && op.releaseBookingId === op.bookingId && Array.isArray(op.releasedBookingIds)
    && op.releasedBookingIds.length === 1 && op.releasedBookingIds[0] === op.bookingId
    ? `${gameId}:${op.releaseOperationId}` : null;
};
const lk1GameConfirmedReplayRelease = (op) => op.releaseReason === "CONFIRMED_BOOKING_GONE"
  && op.reconciliation?.source === "hub_confirmed_replay_provider_readback"
  && op.reconciliation.decision === "SAFE_TO_RELEASE"
  && op.reconciliation.observedBookingId === op.bookingId
  && op.reconciliation.reconciledAt === op.releasedAt;

const lk1GameExpiredCheckoutCandidate = (op) => {
  const quote = op?.lk1, payment = quote?.checkout, intent = quote?.transactionIntent;
  const amount = quote?.decision?.benefit?.finalPriceMinor;
  return op?.state === "RELEASED" && op.category === "open_game"
    && !!lk1RejoinIdentity(op.operationId)
    && typeof op.bookingId === "string" && !!op.bookingId
    && (!op.upstreamBookingId || op.upstreamBookingId === op.bookingId)
    && Date.parse(op.releasedAt) === Date.parse(op.updatedAt)
    && (lk1GameConfirmedReplayRelease(op) || !!lk1GameLeaveOperationKey(op))
    && quote?.target?.category === "GAME" && quote.target.eventId === op.exerciseId
    && quote.decision?.subscriptionVisitCount === 0 && !quote.visitJob && !op.visitJob
    && !op.managedEntitlementOperationId && !op.managedJoinV2 && !op.lk2LegacyJoin
    && !quote.unpaidCancellation && !quote.seatRelease && !quote.freeCancellationReturn
    && quote.decision.benefit?.kind === "PERCENT_DISCOUNT"
    && Number.isSafeInteger(amount) && amount > 0
    && typeof quote.transactionId === "string" && !!quote.transactionId
    && Number.isFinite(Date.parse(quote.transactionAttemptedAt))
    && quote.transactionId === payment?.transactionId
    && intent?.actorClientId === op.actorClientId && intent?.bookingId === op.bookingId
    && !!intent.studioId && intent.studioId === quote.target.stationId && !!intent.productId
    && intent.chargeMinor === amount && payment.toPayMinor === amount;
};
const lk1GameExpiredCheckoutProof = (op) => {
  if (!lk1GameExpiredCheckoutCandidate(op)) return null;
  const proof = op.lk1.gameExpiredCheckout;
  const leaveKey = lk1GameLeaveOperationKey(op);
  const releaseMatches = leaveKey
    ? proof?.schemaVersion === 2 && proof.leaveOperationKey === leaveKey
    : proof?.schemaVersion === 1;
  return releaseMatches && proof.bookingState === "CANCELLED"
    && proof.transactionState === "UNPAID_EXPIRED" && proof.bookingId === op.bookingId
    && proof.transactionId === op.lk1.transactionId && proof.amountMinor === op.lk1.checkout.toPayMinor
    && Date.parse(proof.verifiedAt) >= Date.parse(op.releasedAt) ? proof : null;
};
const lk1GameRejoinBookingId = (op) => lk1GameExpiredCheckoutProof(op)?.bookingId ?? op.releaseBookingId;
const lk1GameMayRejoin = (op) => lk1ReleasedWithoutPayment(op) || !!lk1GameExpiredCheckoutProof(op);

const lk1GameHasMoneyEvidence = (value) => [value.paymentDate, value.paidAt, value.refundDate, value.refundedAt,
  value.refund, value.refundSum, value.deposit, value.paidAmountMinor, value.paidAmount, value.refundedAmountMinor,
  value.paid, value.isPaid, value.receiptPending].some(Boolean);
const lk1GameEmptyPaymentList = (value) => value == null || Array.isArray(value) && value.length === 0;
const lk1GameExpiredCheckoutMatches = (op, tx) => {
  const intent = op.lk1.transactionIntent, product = tx?.products?.[0];
  const owners = [tx?.clientId, tx?.client?.id, tx?.client?.uuid].filter(id => id != null);
  return tx?.id === op.lk1.transactionId && (tx.transactionId == null || tx.transactionId === tx.id)
    && owners.length > 0 && owners.every(id => id === op.actorClientId)
    && Array.isArray(tx.products) && tx.products.length === 1 && product?.id === intent.productId
    && Array.isArray(product.paymentBookingIds) && product.paymentBookingIds.length === 1
    && product.paymentBookingIds[0] === op.bookingId
    && tx.toPay === intent.chargeMinor && (tx.toPayMinor == null || tx.toPayMinor === tx.toPay)
    && [tx.discount, product.discount].every(n => n == null || n === intent.discountMinor)
    && [tx.exerciseId, tx.exercise?.id].every(id => id == null || id === op.exerciseId)
    && [tx.bookingId, product.bookingId].every(id => id == null || id === op.bookingId)
    && (tx.currency == null || tx.currency === "RUB")
    && tx.status === "UNPAID" && [tx.transactionStatus, tx.paymentStatus, tx.state].every(s => s == null || s === tx.status)
    && tx.cardPaymentInfo?.status === "REJECTED" && tx.cardPaymentInfo.declineOutcome === "EXPIRED"
    && (tx.possibleDoublePayment == null || tx.possibleDoublePayment === false)
    && !lk1GameHasMoneyEvidence(tx) && !lk1GameHasMoneyEvidence(tx.cardPaymentInfo)
    && [tx.cardPaymentStatus, tx.payment, tx.paymentInfo, tx.processingStatus,
      tx.acquiringAuthCode, tx.acquiringRrnCode].every(value => value == null)
    && [tx.payments, tx.cardPayments, tx.paymentAttempts, tx.transactionRefunds, tx.executedSurcharges,
      tx.paidByOtherSaleBookingIds].every(lk1GameEmptyPaymentList)
    && (tx.receipts == null || Array.isArray(tx.receipts) && tx.receipts.every(row => row?.status === "new"
      && ![row.printedAt, row.closedAt, row.fiscalReceiptNumber, row.fiscalDocumentNumber,
        row.fiscalDocumentAttribute].some(Boolean)));
};

// A closed card attempt still leaves a possible settlement on the booking itself.
const lk1GameHasBookingSettlement = (row, transactionId) =>
  [row.paid, row.isPaid, row.settled].some(value => value != null && value !== false)
  || [row.refundMethod, row.oneTimeRefundMethod].some(value => value != null && value !== "")
  || row.bookingSettlement != null || row.executorSettlement != null
  || !lk1GameEmptyPaymentList(row.receipts)
  || [row.transactionId, row.paymentTransactionId, row.transaction?.id]
    .some(value => value != null && value !== transactionId)
  || (row.amountDue != null && (!isObj(row.amountDue)
    || [row.amountDue.paidKopecks, row.amountDue.refundedKopecks].some(value => value != null && value !== 0)));

const lk1GameExpiredBookingPage = (op, page, scan) => {
  if (!Array.isArray(page?.content) || page.content.length > 200 || typeof page.last !== "boolean"
    || (!page.last && page.content.length !== 200) || (page.number != null && page.number !== scan.page)
    || !Number.isSafeInteger(page.totalElements) || page.totalElements < 1
    || (scan.total != null && page.totalElements !== scan.total)) return false;
  scan.total = page.totalElements;
  for (const row of page.content) {
    if (!isObj(row)) return false;
    const ids = [row.id, row.bookingId].filter(id => id != null);
    const actors = [row.clientId, row.client?.id, row.client?.clientId, row.client?.uuid].filter(id => id != null);
    const cancelled = row.isCancelled === true && [row.cancelled, row.canceled].every(flag => flag == null || flag === true)
      && [row.status, row.bookingStatus, row.state].every(s => s == null || ["CANCELLED", "CANCELED"].includes(s));
    if (ids.includes(op.bookingId)) {
      if (scan.matched || ids.some(id => id !== op.bookingId) || !actors.length || actors.some(id => id !== op.actorClientId)
        || !cancelled || row.paymentType !== "ON_PLACE" || (row.paymentMethod != null && row.paymentMethod !== "ON_PLACE")
        || lk1GameHasMoneyEvidence(row) || lk1GameHasBookingSettlement(row, op.lk1.transactionId)
        || !lk1GameEmptyPaymentList(row.pendingPayments)
        || row.paymentStatus != null || row.transactionStatus != null
        || [row.exerciseId, row.exercise?.id].some(id => id != null && id !== op.exerciseId)
        || [row.clientSubscriptionId, row.clientSubscription?.id].some(id => id != null && id !== op.clientSubscriptionId)) return false;
      scan.matched = true;
    } else if ((!actors.length || actors.includes(op.actorClientId)) && !cancelled) {
      return false;
    }
  }
  scan.count += page.content.length;
  return page.last ? scan.count === scan.total && scan.matched : scan.count < scan.total;
};

const lk1GameCompletedLeaveMatches = (op, leave) => {
  const key = lk1GameLeaveOperationKey(op);
  const confirmedAt = Date.parse(leave?.vivaConfirmedAt);
  const releasedAt = Date.parse(op.releasedAt);
  const appliedAt = Date.parse(leave?.lkAppliedAt);
  const doneAt = Date.parse(leave?.doneAt);
  const claimReleased = leave?.dailyLimitReleaseOutcome === "RELEASED"
    || (leave?.dailyLimitReleaseOutcome === "ALREADY_RELEASED" && leave.dailyLimitReleasedAt === op.releasedAt);
  return !!key && leave?._id === key && leave.gameId === msg._splitCtx.gameId
    && leave.operationId === op.releaseOperationId
    // Older LEAVE documents inherit the tenant from the exact daily-limit owner key below.
    && (leave.tenantKey === undefined || leave.tenantKey === op.tenantKey)
    && leave.actorClientId === op.actorClientId && leave.targetClientId === op.actorClientId
    && leave.exerciseId === op.exerciseId && leave.mode === "SELF" && leave.source === "LK"
    && leave.reason === "PLAYER_LEFT" && leave.state === "DONE" && leave.outcome === "REMOVED"
    && leave.vivaVerification === "active_absent_history_cancelled"
    && confirmedAt <= releasedAt && releasedAt <= appliedAt && appliedAt <= doneAt && doneAt <= Date.now()
    && leave.dailyLimitOperationKey === op._id && claimReleased
    && Array.isArray(leave.bookingIds) && leave.bookingIds.length === 1 && leave.bookingIds[0] === op.bookingId
    && leave.subscriptionReturnState == null;
};

const lk1GameExpiredCheckoutGet = (ctx, step, path) => {
  ctx.lk1GameExpiredCheckoutUrl = VIVA_API_BASE + path;
  return prepareAdminGet(ctx, step, path);
};
const lk1GameExpiredTransactionPath = (op) => `/api/v1/transactions/${encodeURIComponent(op.lk1.transactionId)}`;
const lk1GameExpiredBookingPath = (op, page) =>
  `/api/v1/exercises/${encodeURIComponent(op.exerciseId)}/bookings?showCancelled=true&page=${page}&size=200`;
const lk1StartGameExpiredCheckout = (ctx, op) => {
  if (!lk1GameExpiredCheckoutCandidate(op) || op.lk1.gameExpiredCheckout !== undefined) return null;
  ctx.lk1GameExpiredCheckoutOperation = op;
  const leaveKey = lk1GameLeaveOperationKey(op);
  if (!leaveKey) return lk1GameExpiredCheckoutGet(ctx, "lk1_game_expired_checkout", lk1GameExpiredTransactionPath(op));

  ctx.step = "lk1_game_expired_checkout_leave";
  msg._subscriptionBooking = ctx;
  msg.payload = { _id: leaveKey };
  delete msg.error;
  // The existing eighth router output reads lk_game_leave_operations by _id.
  return emit(7);
};

if (ctx.step === "lk1_game_expired_checkout_leave") {
  const op = ctx.lk1GameExpiredCheckoutOperation;
  if (!op || msg.error || !Array.isArray(msg.payload) || msg.payload.length !== 1
    || !lk1GameCompletedLeaveMatches(op, msg.payload[0])) {
    return lk1Stop(ctx, "LK1_RELEASE_RECONCILIATION_REQUIRED");
  }
  return lk1GameExpiredCheckoutGet(ctx, "lk1_game_expired_checkout", lk1GameExpiredTransactionPath(op));
}

if (["lk1_game_expired_checkout", "lk1_game_expired_booking", "lk1_game_expired_checkout_final"].includes(ctx.step)) {
  const op = ctx.lk1GameExpiredCheckoutOperation;
  if (!op || msg.error || msg.statusCode !== 200 || msg.method !== "GET"
    || msg.url !== ctx.lk1GameExpiredCheckoutUrl || msg.responseUrl !== ctx.lk1GameExpiredCheckoutUrl) {
    return lk1Stop(ctx, "LK1_RELEASE_RECONCILIATION_REQUIRED");
  }
  if (ctx.step === "lk1_game_expired_checkout") {
    if (!lk1GameExpiredCheckoutMatches(op, msg.payload)) return lk1Stop(ctx, "LK1_RELEASE_RECONCILIATION_REQUIRED");
    ctx.lk1GameExpiredBookingScan = { page: 0, count: 0, matched: false };
    return lk1GameExpiredCheckoutGet(ctx, "lk1_game_expired_booking", lk1GameExpiredBookingPath(op, 0));
  }
  if (ctx.step === "lk1_game_expired_booking") {
    const scan = ctx.lk1GameExpiredBookingScan;
    if (!scan || !lk1GameExpiredBookingPage(op, msg.payload, scan)) return lk1Stop(ctx, "LK1_RELEASE_RECONCILIATION_REQUIRED");
    if (!msg.payload.last) {
      if (++scan.page >= 10) return lk1Stop(ctx, "LK1_RELEASE_RECONCILIATION_REQUIRED");
      return lk1GameExpiredCheckoutGet(ctx, "lk1_game_expired_booking", lk1GameExpiredBookingPath(op, scan.page));
    }
    delete ctx.lk1GameExpiredBookingScan;
    return lk1GameExpiredCheckoutGet(ctx, "lk1_game_expired_checkout_final", lk1GameExpiredTransactionPath(op));
  }
  if (!lk1GameExpiredCheckoutMatches(op, msg.payload)) return lk1Stop(ctx, "LK1_RELEASE_RECONCILIATION_REQUIRED");
  const leaveKey = lk1GameLeaveOperationKey(op);
  const proof = { schemaVersion: leaveKey ? 2 : 1, bookingState: "CANCELLED", transactionState: "UNPAID_EXPIRED",
    bookingId: op.bookingId, transactionId: op.lk1.transactionId,
    amountMinor: op.lk1.checkout.toPayMinor, verifiedAt: new Date().toISOString(),
    ...(leaveKey ? { leaveOperationKey: leaveKey } : {}) };
  const out = prepareMongoUpdate(ctx, "lk1_game_expired_checkout_saved",
    { _id: op._id, $expr: { $eq: ["$$ROOT", { $literal: op }] } },
    { $set: { "lk1.gameExpiredCheckout": proof } });
  msg.payload[2] = { writeConcern: { w: "majority", j: true } };
  return out;
}

if (ctx.step === "lk1_game_expired_checkout_saved") {
  const key = ctx.lk1GameExpiredCheckoutOperation?._id;
  delete ctx.lk1GameExpiredCheckoutOperation;
  delete ctx.lk1GameExpiredCheckoutUrl;
  if (!key || msg.error || msg.payload?.acknowledged !== true || msg.payload.matchedCount !== 1
    || msg.payload.modifiedCount !== 1 || msg.payload.writeConcernError) {
    return lk1Stop(ctx, "LK1_RELEASE_RECONCILIATION_REQUIRED");
  }
  return lk1Find(ctx, "lk1_ingress_operation_find", { _id: key });
}
