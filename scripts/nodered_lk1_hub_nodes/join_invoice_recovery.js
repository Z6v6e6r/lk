// A confirmed booking and an SMS invoice are separate Viva operations. Recovery
// can only read Viva and attach an existing checkout to the exact original row.
const joinInvoicePending = (code) => finishPending(ctx,
  "Оплата участия не подтверждена. Не оплачивайте старые счета. Если ссылка не появилась, напишите в поддержку.",
  { code });
const joinInvoiceId = value => typeof value === "string"
  && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const joinInvoiceScope = op => {
  const quote = op?.lk1, intent = quote?.transactionIntent;
  return lk1GameCapacityJoin(ctx) && ctx.lk1IngressReplay === true
    && op.state === "CONFIRMED" && op.category === "open_game"
    && op.tenantKey === ctx.tenantKey && op.operationId === ctx.operationId
    && op._id === `lk1-product:${JSON.stringify([ctx.tenantKey, ctx.actorClientId, ctx.operationId])}`
    && op.actorClientId === ctx.actorClientId && op.exerciseId === ctx.exerciseId
    && op.clientSubscriptionId === ctx.clientSubscriptionId
    && quote?.fingerprint === lk1Fingerprint(ctx, quote)
    && quote.target.category === "GAME" && quote.target.eventId === op.exerciseId
    && Date.parse(quote.target.startsAt) > Date.now()
    && quote.decision.eligible === true && quote.decision.subscriptionVisitCount === 0
    && quote.decision.benefit.kind === "PERCENT_DISCOUNT"
    && !quote.visitJob && !quote.unpaidCancellation && !quote.seatRelease && !quote.freeCancellationReturn
    && !op.releaseBookingId && !op.releasedAt && !op.checkout && !op.transactionId
    && (quote.checkout === undefined || (quote.checkout?.recovered === true
      && quote.checkout.transactionId === quote.transactionId && quote.checkout.toPayMinor === intent?.chargeMinor))
    && (quote.transactionId === undefined || joinInvoiceId(quote.transactionId))
    && Number.isFinite(Date.parse(quote.transactionAttemptedAt))
    && isObj(intent) && intent.actorClientId === op.actorClientId
    && intent.studioId === quote.target.stationId && intent.bookingId === op.bookingId
    && op.upstreamBookingId === op.bookingId
    && [op.actorClientId, op.exerciseId, op.bookingId, intent.studioId, intent.productId].every(joinInvoiceId)
    && Number.isSafeInteger(intent.chargeMinor) && intent.chargeMinor > 0
    && intent.chargeMinor === quote.decision.benefit.finalPriceMinor
    && intent.discountMinor === 1000000 - intent.chargeMinor;
};
const joinInvoiceRead = (step, path) => {
  ctx.joinInvoice.url = VIVA_API_BASE + path;
  return prepareAdminGet(ctx, "join_invoice_" + step, path);
};
const joinInvoiceStart = op => {
  if (!joinInvoiceScope(op)) return joinInvoicePending("JOIN_INVOICE_REVIEW");
  const intent = op.lk1.transactionIntent;
  ctx.lk1 = op.lk1;
  ctx.joinInvoice = { op, started: Date.now() };
  return joinInvoiceRead("list", "/api/v1/transactions?studioId=" + intent.studioId
    + "&clientIds=" + op.actorClientId + "&productIds=" + intent.productId
    + "&size=100&sort=createDate,DESC&page=0");
};
const joinInvoiceMatches = (op, tx) => {
  const t = op.lk1.transactionIntent, product = tx?.products?.[0];
  return joinInvoiceId(tx?.id) && (op.lk1.transactionId === undefined || tx.id === op.lk1.transactionId)
    && isObj(tx.cardPaymentInfo) && tx.paymentInfo == null && tx.payment == null
    && tx.client?.id === op.actorClientId && tx.paymentStudio?.id === t.studioId
    && [tx.studioId, tx.studio?.id].every(id => id == null || id === t.studioId)
    && [tx.clientId, tx.client?.clientId, tx.client?.uuid].every(id => id == null || id === op.actorClientId)
    && Array.isArray(tx.paymentLegs) && tx.paymentLegs.length === 1
    && tx.paymentLegs[0]?.source === "CARD_ONLINE" && tx.paymentLegs[0].amountKopecks === t.chargeMinor
    && Object.keys(tx.paymentLegs[0]).every(k => ["source", "amountKopecks"].includes(k))
    && tx.paymentMethod === "SMS" && tx.status === "UNPAID"
    && tx.toPay === t.chargeMinor && tx.discount === t.discountMinor
    && Array.isArray(tx.products) && tx.products.length === 1 && product?.id === t.productId
    && (product.pricingDetails == null || (Array.isArray(product.pricingDetails) && product.pricingDetails.every(isObj)))
    && product.cost === 1000000 && !product.refunded && !product.used
    && [product.linkedExerciseId, product.originalExerciseId].every(v => v == null || v === op.exerciseId)
    && product.count === 1 && product.type === "SERVICE" && product.discount === t.discountMinor
    && Array.isArray(product.paymentBookingIds) && product.paymentBookingIds.length === 1
    && product.paymentBookingIds[0] === op.bookingId
    && !tx.possibleDoublePayment && !tx.processingStatus && !tx.acquiringAuthCode && !tx.acquiringRrnCode
    && !lk1GameHasMoneyEvidence(tx) && !lk1GameHasMoneyEvidence(tx.cardPaymentInfo)
    && !tx.cardPaymentStatus && ["NEW", "UNPAID"].includes(tx.cardPaymentInfo?.status)
    && !tx.cardPaymentInfo.declineOutcome && lk1ReconciledDraftReceipts(tx.receipts)
    && [tx.payments, tx.cardPayments, tx.paymentAttempts, tx.transactionRefunds,
      tx.executedSurcharges, tx.paidByOtherSaleBookingIds].every(lk1GameEmptyPaymentList)
    && Date.parse(tx.createDate) >= Date.parse(op.lk1.transactionAttemptedAt) - 5000
    && Date.parse(tx.createDate) <= Date.now() + 5000 && Date.parse(tx.paymentDueDate) > Date.now() + 5000
    && lk1ReconciledTransaction({ ...op, lk1: { ...op.lk1, checkout: { transactionId: tx.id } } }, tx, new Date().toISOString()).reason === "NOT_DUE";
};
const joinInvoiceBooking = (op, row, id) => row?.id === op.bookingId && row.client?.id === op.actorClientId
  && [row.bookingId, row.uuid].every(v => v == null || v === op.bookingId)
  && [row.bookingStatus, row.status, row.state, row.paymentStatus, row.transactionStatus,
    row.paymentInfo, row.payment, row.refund, row.clientSubscription, row.subscriptionId].every(v => v == null)
  && [row.clientId, row.client?.uuid, row.client?.clientId, row.playerId, row.userId].every(v => v == null || v === op.actorClientId)
  && [row.exerciseId, row.exercise?.id].every(v => v == null || v === op.exerciseId)
  && row.isCancelled === false && !row.cancelled && !row.canceled && !row.cancellationDate && !row.cancelledAt
  && !row.freeVisitId && !row.isFamilyBooking && !row.familyMember
  && (row.paymentMethod == null || row.paymentMethod === "ON_PLACE")
  && row.paymentType === "ON_PLACE" && row.detailedPaymentType === "ON_PLACE"
  && row.amountDue?.state === "UNPAID" && row.amountDue.paidKopecks === 0
  && Array.isArray(row.amountDue.transactionIds) && row.amountDue.transactionIds.length <= 1
  && row.amountDue.transactionIds.every(v => v === id)
  // Some exercise DTOs do not echo pending IDs. In that case the fresh bill
  // must be linked by its own product and by the booking's top-level ID.
  && (row.amountDue.transactionIds[0] === id || row.transactionId === id)
  && !lk1GameHasMoneyEvidence(row) && !lk1GameHasBookingSettlement(row, id)
  && !row.clientSubscriptionId && !row.clientOneTimeId;

if (ctx.step?.startsWith("join_invoice_")) {
  const recovery = ctx.joinInvoice, op = recovery?.op;
  const stop = () => joinInvoicePending("JOIN_INVOICE_REVIEW");
  if (!op || !joinInvoiceScope(op) || msg.error || Date.now() - recovery.started > 15000) return stop();
  if (ctx.step === "join_invoice_saved" || ctx.step === "join_invoice_verified") {
    const matched = ctx.step === "join_invoice_saved"
      ? lk1MongoMatched(msg.payload) === 1 && msg.payload.modifiedCount === 1
      : Array.isArray(msg.payload) && msg.payload.length === 1 && msg.payload[0]?._id === op._id
        && msg.payload[0].state === "CONFIRMED" && msg.payload[0].bookingId === op.bookingId
        && msg.payload[0].updatedAt === op.updatedAt && JSON.stringify(msg.payload[0].lk1) === JSON.stringify(op.lk1)
        && joinInvoiceScope(msg.payload[0]);
    if (!matched || !(Date.parse(recovery.due) > Date.now())) return stop();
    ctx.lk1 = { ...op.lk1, transactionId: recovery.id, checkout: recovery.checkout };
    ctx.confirmedBookingId = op.bookingId;
    delete ctx.joinInvoice;
    return lk1Finish(ctx);
  }
  if (msg.method !== "GET" || msg.statusCode !== 200 || msg.url !== recovery.url
    || msg.responseUrl !== recovery.url) return stop();
  const data = msg.payload;
  if (ctx.step === "join_invoice_detail") {
    if (data?.id !== recovery.id || !joinInvoiceMatches(op, data)) return stop();
    const url = data.cardPaymentInfo.paymentUrl;
    if (typeof url !== "string" || !/^https:\/\/pay\.vivacrm\.ru\/[A-Za-z0-9_/?=&.%~-]+$/.test(url)
      || !isNodeRedHttpsCheckout(url)
      || [data.paymentLink, data.paymentUrl, data.cardPaymentInfo.paymentLink].some(v => v != null && v !== url)) return stop();
    if (op.lk1.checkout && op.lk1.checkout.paymentUrl !== url) return stop();
    recovery.checkout = { recovered: true, transactionId: data.id, paymentUrl: url, toPayMinor: data.toPay };
    recovery.due = data.paymentDueDate;
    return joinInvoiceRead("booking", lk1GameExpiredBookingPath(op, 0));
  }
  if (!Array.isArray(data?.content) || data.number !== 0 || data.last !== true || data.hasNext === true
    || data.totalElements !== data.content.length || data.totalPages !== (data.content.length ? 1 : 0)
    || data.content.some(row => !joinInvoiceId(row?.id))
    || new Set(data.content.map(row => row.id)).size !== data.content.length) return stop();
  if (ctx.step === "join_invoice_list") {
    if (data.content.some(tx => tx.client?.id !== op.actorClientId || !Array.isArray(tx.products)
      || tx.products.some(p => !Array.isArray(p?.paymentBookingIds)))) return stop();
    const matches = data.content.filter(tx => tx.products.some(p => p.paymentBookingIds.includes(op.bookingId)));
    if (!matches.length) return joinInvoicePending("JOIN_INVOICE_NOT_FOUND");
    if (matches.length !== 1 || !joinInvoiceMatches(op, matches[0])) return stop();
    recovery.id = matches[0].id;
    return joinInvoiceRead("detail", "/api/v1/transactions/" + recovery.id);
  }
  if (ctx.step !== "join_invoice_booking" || !recovery.checkout || Date.parse(recovery.due) <= Date.now()) return stop();
  const actors = data.content.filter(row => row.client?.id === op.actorClientId && row.isCancelled !== true);
  if (actors.length !== 1 || !joinInvoiceBooking(op, actors[0], recovery.id)) return stop();
  // Never create a second bill, reclaim a released seat or overwrite a competing completion.
  const query = {
    _id: op._id, operationId: op.operationId, tenantKey: op.tenantKey, category: op.category,
    actorClientId: op.actorClientId, clientSubscriptionId: op.clientSubscriptionId, exerciseId: op.exerciseId,
    state: "CONFIRMED", upstreamBookingId: op.bookingId, bookingId: op.bookingId, lk1: op.lk1,
    updatedAt: op.updatedAt, releasedAt: { $exists: false }, releaseBookingId: { $exists: false },
  };
  if (op.lk1.checkout) {
    ctx.step = "join_invoice_verified";
    msg.payload = [query, { readConcern: { level: "majority" } }];
    return emit(OUTPUT_MONGO_FIND);
  }
  return prepareMongoUpdate(ctx, "join_invoice_saved", query,
    { $set: { "lk1.transactionId": recovery.id, "lk1.checkout": recovery.checkout } });
}
