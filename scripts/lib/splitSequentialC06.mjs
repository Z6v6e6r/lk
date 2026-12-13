/** The browser's confirmation constrains the receiver's own quote in integer kopecks. */
export function splitSequentialPriceFence(expected, ctx, decision, split) {
  const target = ctx.lk1?.target;
  const amount = decision?.benefit?.finalPriceMinor;
  if (!expected || typeof expected !== 'object' || Array.isArray(expected)
    || Object.keys(expected).sort().join(',') !== 'amountMinor,basePriceMinor,durationMinutes,startsAt'
    || !target || ctx.caller !== 'split' || !['CREATE_GAME', 'JOIN_GAME'].includes(ctx.managedAction)
    || ctx.clientSubscriptionId !== split?.clientSubscriptionId || ctx.operationId !== split?.operationId
    || !['create', 'join'].includes(split?.action) || target.category !== 'GAME' || target.currency !== 'RUB'
    || decision?.eligible !== true || !Number.isSafeInteger(amount) || amount < 0 || amount > 1_000_000
    || !Number.isSafeInteger(expected.amountMinor) || !Number.isSafeInteger(expected.basePriceMinor)
    || expected.basePriceMinor <= 0 || expected.basePriceMinor > 1_000_000
    || expected.amountMinor !== amount || expected.basePriceMinor !== target.basePriceMinor
    || ![60, 90, 120].includes(expected.durationMinutes) || expected.durationMinutes !== target.durationMinutes
    || typeof expected.startsAt !== 'string' || !Number.isFinite(Date.parse(expected.startsAt))
    || Date.parse(expected.startsAt) !== Date.parse(target.startsAt)
    || ctx.studioId !== target.stationId || split.studioId !== target.stationId
    || split.roomId !== target.roomId
    || (ctx.managedAction === 'CREATE_GAME'
      ? split.action !== 'create' || ctx.lk1BeforeCreate !== true || target.eventId !== `preflight:${ctx.operationId}`
      : split.action !== 'join' || !split.gameId || !split.exerciseId || target.eventId !== split.exerciseId)) return null;
  return { amountMinor: amount, basePriceMinor: target.basePriceMinor, durationMinutes: target.durationMinutes, startsAt: target.startsAt };
}

export function splitSequentialJoinReceipt(ctx, split) {
  if (ctx.managedAction !== 'JOIN_GAME' || split?.action !== 'join'
    || ![split.gameId, split.paymentRef].every(value => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,200}$/.test(value))
    || !Number.isFinite(Date.parse(split.deadlineAt))) return null;
  return { schemaVersion: 1, gameId: split.gameId, paymentRef: split.paymentRef, deadlineAt: split.deadlineAt };
}

/** A read-only recovery state machine. A missing causal booking or payment ID stays pending. */
export function createSplitSequentialJoinResultProtocol() {
  const tenant = 'iSkq6G';
  const safeId = value => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,200}$/.test(value);
  const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
  const opId = value => typeof value === 'string' && /^lk-split-join-[a-z0-9]{1,100}(?::rejoin:[1-9]\d{0,3})?$/.test(value);
  const record = value => !!value && typeof value === 'object' && !Array.isArray(value);
  const same = (values, target) => {
    const known = values.filter(value => value != null);
    return known.length > 0 && known.every(value => value === target);
  };
  const time = value => typeof value === 'string' ? Date.parse(value) : NaN;
  const paymentUrl = value => typeof value === 'string' && value.length <= 2048 && value === value.trim()
    && /^https:\/\/pay\.vivacrm\.ru(?::443)?\/[^\s\\]*$/i.test(value);
  const cancelled = row => [row?.isCancelled, row?.cancelled, row?.canceled, row?.archived].some(v => v === true)
    || /CANCEL|FAIL|REFUND|REJECT|VOID|EXPIRE|ARCHIVE/i.test(String(row?.status || ''));
  const reply = (s, status, code) => ({ state: null, effect: { kind: 'reply', status,
    body: { schemaVersion: 1, recovery: 'SPLIT_JOIN_RESULT_V1', operationId: s?.operationId || null,
      state: status === 202 ? 'PENDING_CONFIRMATION' : 'REFUSED', code } } });
  const pending = (s, code = 'SPLIT_JOIN_RECONCILIATION_REQUIRED') => reply(s, 202, code);
  const http = (s, stage, path, auth = 'service') => ({ state: { ...s, stage },
    effect: { kind: 'http', method: 'GET', path, auth } });
  const key = s => `lk1-product:${JSON.stringify([tenant, s.actor, s.operationId])}`;
  const find = (s, stage) => ({ state: { ...s, stage }, effect: { kind: 'find',
    query: { _id: key(s), tenantKey: tenant, actorClientId: s.actor, operationId: s.operationId },
    options: { limit: 2, readConcern: { level: 'majority' }, maxTimeMS: 2000 } } });
  const bookings = s => http(s, 'bookings', `/api/v1/exercises/${encodeURIComponent(s.op.exerciseId)}/bookings?showCancelled=true&page=${s.page}&size=200`);
  const residencyProduct = '4037a3a3-e551-4f9a-a9db-1410e46b8635';
  const validResidencyBinding = (binding, subscriptionId) => record(binding)
    && Object.keys(binding).sort().join(',') === 'activeFrom,activeTo,clientSubscriptionId,mappingId,policyDigest,policyVersion,providerProductId,publicationId,subscriptionInstanceId'
    && binding.providerProductId === residencyProduct && binding.clientSubscriptionId === subscriptionId
    && safeId(binding.subscriptionInstanceId) && safeId(binding.mappingId) && safeId(binding.publicationId)
    && Number.isSafeInteger(binding.policyVersion) && binding.policyVersion > 0
    && /^sha256:[a-f0-9]{64}$/.test(binding.policyDigest)
    && [30 * 86400000, 30 * 86400000 - 1].includes(time(binding.activeTo) - time(binding.activeFrom));
  function validOperation(s, op) {
    const q = op?.lk1, target = q?.target, receipt = op?.joinReceipt;
    const d = q?.decision, intent = q?.transactionIntent, charge = d?.benefit?.finalPriceMinor;
    const residency = q?.rule?.productId === residencyProduct;
    const c06 = op?.residencyJoinCustody;
    if (residency ? !validResidencyBinding(q.residencyBinding, op.clientSubscriptionId)
      || !record(c06) || c06.schemaVersion !== 1 || !uuid(c06.orderId) || c06.orderId !== receipt?.paymentRef
      || c06.operationId !== s.operationId || c06.gameId !== receipt?.gameId || c06.exerciseId !== op.exerciseId
      || c06.clientSubscriptionId !== op.clientSubscriptionId || c06.providerClientId !== s.actor
      || c06.paymentRef !== receipt?.paymentRef || !uuid(c06.purchaseTransactionId) || !/^[a-f0-9]{64}$/.test(c06.targetDigest)
      : q?.residencyBinding != null) return false;
    if (!record(op) || op._id !== key(s) || op.tenantKey !== tenant || op.actorClientId !== s.actor
      || op.operationId !== s.operationId || op.category !== 'open_game' || op.state !== 'CONFIRMED'
      || !uuid(op.exerciseId) || !uuid(op.bookingId) || (op.upstreamBookingId && op.upstreamBookingId !== op.bookingId)
      || !uuid(op.clientSubscriptionId) || !Number.isFinite(time(op.updatedAt)) || !Number.isFinite(time(op.confirmedAt))
      || !record(q?.rule) || target?.category !== 'GAME' || target.eventId !== op.exerciseId
      || !uuid(target.stationId) || !uuid(target.roomId) || !Number.isFinite(time(target.startsAt))
      || ![60, 90, 120].includes(target.durationMinutes) || !Number.isSafeInteger(target.basePriceMinor)
      || !record(receipt) || receipt.schemaVersion !== 1 || !safeId(receipt.gameId) || !safeId(receipt.paymentRef)
      || !Number.isFinite(time(receipt.deadlineAt)) || !record(op.sequentialQuote)
      || op.sequentialQuote.basePriceMinor !== target.basePriceMinor || op.sequentialQuote.amountMinor !== charge
      || op.sequentialQuote.durationMinutes !== target.durationMinutes
      || time(op.sequentialQuote.startsAt) !== time(target.startsAt)
      || d.eligible !== true || ![0, 1].includes(d.subscriptionVisitCount)
      || !Number.isSafeInteger(charge) || charge < 0 || charge > 1_000_000
      || q.cancelledAllowanceRelease || q.unpaidCancellation || q.freeCancellationReturn || op.releasedAt || op.releaseSource
      || q.fingerprint !== JSON.stringify({ tenantKey: tenant, actorClientId: s.actor,
        clientSubscriptionId: op.clientSubscriptionId, action: 'JOIN_GAME', rule: q.rule,
        purchaseDate: q.purchaseDate, ...(residency ? { residencyBinding: q.residencyBinding } : {}), target })) return false;
    if (charge === 0) return !q.checkout && !q.transactionAttemptedAt && !q.transactionId;
    return uuid(q.transactionId) && Number.isFinite(time(q.transactionAttemptedAt)) && record(intent)
      && uuid(intent.productId) && intent.bookingId === op.bookingId && intent.actorClientId === s.actor
      && intent.studioId === target.stationId && intent.chargeMinor === charge
      && intent.discountMinor === 1_000_000 - charge;
  }
  // Every echoed binding must agree. Nested booking IDs follow the same alias
  // family as the receiving gateway's transaction readback.
  function bookingEchoAgrees(value, bookingId) {
    if (value == null) return true;
    if (Array.isArray(value)) return value.every(item => bookingEchoAgrees(item, bookingId));
    if (!record(value)) return value === bookingId;
    return same([value.id, value.uuid, value.bookingId, value.clientBookingId], bookingId);
  }
  function saleEcho(item, op) {
    const q = op.lk1, intent = q.transactionIntent;
    return record(item) && !cancelled(item) && !item.isCanceled
      && [item.bookingId, item.bookingIds, item.clientBookingId, item.paymentBookingIds]
        .every(value => bookingEchoAgrees(value, op.bookingId))
      && [item.clientId, item.client?.id, item.client?.uuid, item.actorClientId].every(v => v == null || v === op.actorClientId)
      && [item.exerciseId, item.exercise?.id, item.linkedExerciseId].every(v => v == null || v === op.exerciseId)
      && [item.transactionId, item.transactionUuid].every(v => v == null || v === q.transactionId)
      && [item.paymentStatus, item.transactionStatus].every(v => v == null || v === 'PAID')
      && [item.toPay, item.toPayMinor, item.paidAmountMinor].every(v => v == null || v === intent.chargeMinor)
      && [item.productId, item.product?.id].every(v => v == null || v === intent.productId)
      && (item.productType == null || item.productType === 'SERVICE')
      && (item.format == null || item.format === 'BOOKING_PAYMENT')
      && [item.cancelledAt, item.canceledAt, item.cancellationDate, item.refundedAt, item.refundDate, item.refundMethod,
        item.oneTimeRefundMethod, item.transactionRefundMethod, item.groupPayerBookingId].every(v => v == null)
      && [item.refundSum, item.refundAmount, item.refundAmountMinor, item.refundedAmountMinor, item.refundSumMinor]
        .every(v => v == null || v === 0)
      && [item.refunds, item.transactionRefunds].every(v => v == null || (Array.isArray(v) && !v.length))
      && (item.refundStatus == null || item.refundStatus === 'NONE') && !item.isRefunded && !item.refunded;
  }
  // A personal booking can move from ON_PLACE to ONE_TIME after the sale.
  // This form is evidence for reconciliation only, never for a new checkout.
  function personalSale(booking, op) {
    const q = op.lk1;
    const payer = booking.payedBy, sale = payer?.transaction, product = payer?.product;
    return q.rule.productId === residencyProduct && booking.groupPayerBookingId === null && booking.clientSubscriptionId === null
      && booking.transactionId === q.transactionId && sale?.id === q.transactionId
      && sale.paymentMethod === 'SMS' && sale.toPay === q.transactionIntent.chargeMinor
      && product?.id === q.transactionIntent.productId && product.productType === 'SERVICE'
      && product.format === 'BOOKING_PAYMENT'
      && [sale.status, sale.state].every(v => v == null || v === 'PAID')
      && [sale.paid, sale.isPaid, sale.settled].every(v => v == null || v === true)
      && (sale.possibleDoublePayment == null || sale.possibleDoublePayment === false)
      && [booking, payer, sale, product].every(item => saleEcho(item, op));
  }
  function transaction(s, row) {
    const q = s.op.lk1, intent = q.transactionIntent;
    const total = intent.chargeMinor;
    const rows = row?.products;
    const service = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
    const bookingIds = s.oneTime && record(service) && !Object.hasOwn(service, 'bookingIds')
      ? service.paymentBookingIds : service?.bookingIds;
    if (!record(row) || cancelled(row)
      || (q.rule.productId === residencyProduct && [row.refundSum, row.refundAmount].some(value => value != null && value !== 0))
      || !same([row.id, row.transactionId], q.transactionId)
      || !same([row.clientId, row.client?.id, row.client?.uuid, row.client?.clientId], s.actor)
      || !same([row.studioId, row.studio?.id, row.studio?.uuid, row.paymentStudio?.id, row.paymentStudio?.uuid], intent.studioId)
      || !same([row.toPay, row.toPayMinor], total)
      || [row.currency, row.organization?.currency, row.paymentStudio?.organization?.currency, service?.currency,
        ...(Array.isArray(row.paymentLegs) ? row.paymentLegs.map(leg => leg?.currency) : [])]
        .some(currency => currency != null && currency !== 'RUB')
      || !record(service) || service.id !== intent.productId || service.type !== 'SERVICE'
      || !same([service.id, service.productId, service.product?.id], intent.productId)
      || !same([service.type, service.productType], 'SERVICE')
      || service.count !== 1 || service.discount !== intent.discountMinor
      || !Array.isArray(bookingIds) || bookingIds.length !== 1 || bookingIds[0] !== s.op.bookingId
      || (service.pricingDetails != null && !Array.isArray(service.pricingDetails))) return null;
    const bookingFields = ['bookingId', 'bookingIds', 'paymentBookingIds', 'clientBookingId'];
    const bookingBindings = [row, service, ...(service.pricingDetails || [])];
    if (!bookingBindings.every(binding => record(binding)
      && bookingFields.every(name => bookingEchoAgrees(binding[name], s.op.bookingId)))) return null;
    const statuses = [row.status, row.paymentStatus];
    const cardStates = [row.cardPaymentInfo?.status,
      record(row.cardPaymentStatus) ? row.cardPaymentStatus.status : row.cardPaymentStatus];
    // A settled SERVICE is never a payable checkout. Require positive participant
    // evidence from the original authenticated operation and the provider.
    if (q.rule.productId === residencyProduct && row.status === 'PAID') {
      const custody = s.op.residencyJoinCustody;
      // The managed SERVICE dispatch is SMS. Its confirmed online card leg belongs
      // to this participant, independently of the earlier WIDGET purchase.
      const evidence = [row, service, ...(service.pricingDetails || []), row.cardPaymentInfo,
        ...(Array.isArray(row.paymentLegs) ? row.paymentLegs : [])];
      if (s.oneTime) {
        const sold = row.purchasedServices?.[0];
        if (!Array.isArray(service.paymentBookingIds) || service.paymentBookingIds.length !== 1
          || service.paymentBookingIds[0] !== s.op.bookingId || service.linkedExerciseId !== s.op.exerciseId
          || !Array.isArray(row.purchasedServices) || row.purchasedServices.length !== 1
          || sold?.bookingId !== s.op.bookingId || sold.product?.id !== intent.productId || sold.isUsed !== true
          || ![service, sold, sold.product].every(item => saleEcho(item, s.op))) return null;
        evidence.push(sold, sold.product);
      }
      if (record(row.cardPaymentStatus)) evidence.push(row.cardPaymentStatus);
      if (row.bookingSettlement != null) evidence.push(row.bookingSettlement);
      if (evidence.some(item => !record(item) || cancelled(item)
        || [item.transactionId, item.transactionUuid].some(v => v != null && v !== q.transactionId)
        || [item.clientId, item.client?.id].some(v => v != null && v !== s.actor)
        || [item.currency, item.organization?.currency].some(v => v != null && v !== 'RUB')
        || [item.transactionStatus, item.paymentStatus].some(v => v != null && v !== 'PAID')
        || (item.status != null && item.status !== 'PAID'
          && !([row.cardPaymentInfo, row.cardPaymentStatus].includes(item) && item.status === 'CONFIRMED'))
        || [item.refundSum, item.refundAmount, item.refundAmountMinor, item.refundedAmountMinor, item.refundedKopecks].some(v => v != null && v !== 0)
        || [item.cancelledAt, item.canceledAt, item.cancellationDate, item.refundedAt, item.refundDate, item.refundMethod,
          item.declineOutcome, item.declineReason, item.declineMessage, item.transactionRefundMethod].some(v => v != null)
        || (item.refundStatus != null && item.refundStatus !== 'NONE')
        || [item.refunds, item.transactionRefunds, item.paidByOtherSaleBookingIds, item.notRestoredBookingIds]
          .some(v => v != null && (!Array.isArray(v) || v.length))
        || [item.refunded, item.isRefunded, item.possibleDoublePayment, item.isCanceled].some(v => v != null && v !== false)
        || [item.paid, item.isPaid, item.settled].some(v => v != null && v !== true)
        || [item.paidAmountMinor, item.paidMinor, item.paidKopecks].some(v => v != null && v !== total))) return null;
      if (!same([...statuses, row.state, row.transactionStatus], 'PAID')
        || ![row.currency, row.organization?.currency, service.currency].includes('RUB')
        || !same([row.toPay, row.toPayMinor, row.amountMinor, row.totalAmountMinor, row.paidAmountMinor], total)
        || ![row.exerciseId, row.exercise?.id, service.exerciseId].every(id => id == null || id === s.op.exerciseId)
        || row.cardPaymentInfo?.status !== 'CONFIRMED' || !same(cardStates, 'CONFIRMED')
        || !Number.isFinite(time(row.paymentDate)) || time(row.paymentDate) > s.readAt + 5000
        || time(row.paymentDate) < time(q.transactionAttemptedAt) - 5000
        || !Array.isArray(row.paymentLegs) || row.paymentLegs.length !== 1
        || row.paymentLegs[0]?.source !== 'CARD_ONLINE' || row.paymentLegs[0].amountKopecks !== total
        || row.paymentMethod !== 'SMS'
        || custody.purchaseTransactionId === q.transactionId
        || 'lk-split-join-' + custody.orderId.replaceAll('-', '') !== s.operationId
        || q.decision.subscriptionVisitCount !== 0 || total !== q.target.basePriceMinor - Math.floor(q.target.basePriceMinor * 30 / 100)
        || time(q.target.startsAt) < time(q.residencyBinding.activeFrom)
        || time(q.target.startsAt) + q.target.durationMinutes * 60000 > time(q.residencyBinding.activeTo)
        || !s.bookingMatches || (q.checkout && (q.checkout.transactionId !== q.transactionId || q.checkout.toPayMinor !== total))) return null;
      return { paid: true, transactionId: q.transactionId };
    }
    if (s.settled) return null;
    const waiting = same(statuses, 'WAITING');
    const activeCard = ((waiting || same(statuses, 'UNPAID')) && same(cardStates, 'PENDING'))
      || (waiting && same(cardStates, 'NEW'));
    const dueDates = [row.paymentDueDate, row.cardPaymentInfo?.paymentDueDate, row.cardPaymentStatus?.paymentDueDate]
      .filter(value => value != null).map(time);
    // Both the provider link and the original JOIN receipt must still be payable.
    if (!activeCard || !dueDates.length || !(dueDates[0] > s.readAt)
      || !same(dueDates, dueDates[0]) || time(s.op.joinReceipt.deadlineAt) <= s.readAt) return null;
    const links = [row.paymentUrl, row.paymentLink, row.cardPaymentInfo?.paymentUrl,
      row.cardPaymentInfo?.paymentLink, row.cardPaymentStatus?.paymentUrl, row.cardPaymentStatus?.paymentLink]
      .filter(value => value != null);
    if (!links.length || !paymentUrl(links[0]) || !same(links, links[0])
      || (q.checkout && (q.checkout.paymentUrl !== links[0] || q.checkout.toPayMinor !== total
        || q.checkout.transactionId !== q.transactionId))) return null;
    return { paymentUrl: links[0], transactionId: q.transactionId, expiresAt: dueDates[0] };
  }
  function begin(input, now) {
    const s = { operationId: opId(input?.operationId) ? input.operationId : null, deadline: now + 8000, readAt: now };
    if (!Number.isSafeInteger(now) || !record(input) || Object.keys(input).join(',') !== 'operationId'
      || !s.operationId) return reply(s, 400, 'SPLIT_JOIN_RESULT_REQUEST_INVALID');
    return http(s, 'profile', `/end-user/api/v1/${tenant}/profile`, 'actor');
  }
  function step(s, event, now) {
    if (!record(s) || !opId(s.operationId) || !Number.isSafeInteger(now) || now >= s.deadline || event.error) return pending(s);
    if (s.stage === 'profile') {
      if ([401, 403].includes(event.status)) return reply(s, event.status, 'SPLIT_JOIN_RESULT_AUTH_REQUIRED');
      if (event.status !== 200 || !uuid(event.body?.id)) return pending(s);
      return find({ ...s, actor: event.body.id }, 'operation');
    }
    if (s.stage === 'operation') {
      if (!Array.isArray(event.body) || event.body.length !== 1 || !validOperation(s, event.body[0])) return pending(s);
      return bookings({ ...s, op: event.body[0], page: 0, rows: [] });
    }
    if (s.stage === 'bookings') {
      const body = event.body;
      const rows = Array.isArray(body) ? body : body?.content;
      if (event.status !== 200 || !Array.isArray(rows) || rows.length > 200) return pending(s);
      const combined = [...s.rows, ...rows];
      const last = Array.isArray(body) ? rows.length < 200 : body.last;
      if (typeof last !== 'boolean' || (!Array.isArray(body) && (body.number !== s.page
        || !Number.isSafeInteger(body.totalElements) || body.totalElements < combined.length
        || (last && body.totalElements !== combined.length)))) return pending(s);
      if (!last) return s.page < 4 ? bookings({ ...s, page: s.page + 1, rows: combined }) : pending(s);
      const exact = combined.filter(row => row?.id === s.op.bookingId || row?.bookingId === s.op.bookingId);
      const booking = exact[0];
      const lk1 = s.op.lk1;
      const paid = lk1.decision.benefit.finalPriceMinor > 0;
      const oneTime = paid && booking?.paymentType === 'ONE_TIME';
      if (oneTime && !personalSale(booking, s.op)) return pending(s);
      if (exact.length !== 1 || cancelled(booking) || booking.isCancelled !== false
        || !same([booking.id, booking.bookingId], s.op.bookingId)
        || !same([booking.clientId, booking.client?.id, booking.client?.clientId], s.actor)
        || (booking.exerciseId != null && booking.exerciseId !== s.op.exerciseId)
        || (booking.exercise?.id != null && booking.exercise.id !== s.op.exerciseId)
        || (paid && (booking.clientSubscriptionId || (!oneTime && booking.paymentType !== 'ON_PLACE')
          || (lk1.rule.productId !== residencyProduct && (booking.settled === true || booking.bookingSettlement?.status === 'PAID'))))
        || (!paid && lk1.decision.subscriptionVisitCount === 1
          && (booking.clientSubscriptionId !== s.op.clientSubscriptionId || booking.paymentType !== 'SUBSCRIPTION'))
        || (booking.clientSubscriptionId && booking.clientSubscriptionId !== s.op.clientSubscriptionId)) return pending(s);
      const bound = { ...s, rows: undefined, oneTime,
        settled: oneTime || booking.settled === true || booking.bookingSettlement?.status === 'PAID',
        bookingMatches: same([booking.exerciseId, booking.exercise?.id], s.op.exerciseId)
          && booking.settled !== false && (!booking.bookingSettlement?.status || booking.bookingSettlement.status === 'PAID')
          && !cancelled(booking.bookingSettlement) && !booking.isCanceled && !booking.isRefunded
          && [booking.transactionId, booking.bookingSettlement?.transactionId].every(id => id == null || id === lk1.transactionId)
          && [booking.client?.uuid, booking.actorClientId].every(id => id == null || id === s.actor),
        spot: Number.isSafeInteger(booking.spot) ? booking.spot : null };
      return paid ? http(bound, 'transaction', `/api/v1/transactions/${encodeURIComponent(lk1.transactionId)}`)
        : find(bound, 'recheck');
    }
    if (s.stage === 'transaction') {
      const checkout = event.status === 200 && transaction({ ...s, readAt: now }, event.body);
      return checkout ? find({ ...s, checkout }, 'recheck') : pending(s);
    }
    if (s.stage === 'recheck') {
      const op = event.body?.[0];
      if (!Array.isArray(event.body) || event.body.length !== 1 || !validOperation(s, op)
        || JSON.stringify(op) !== JSON.stringify(s.op)) return pending(s);
      const amount = op.lk1.decision.benefit.finalPriceMinor;
      if (s.checkout?.paid === true) {
        return { state: null, effect: { kind: 'reply', status: 200, body: {
          schemaVersion: 1, recovery: 'SPLIT_JOIN_RESULT_V1', mode: 'join', state: 'CONFIRMED', settlementState: 'PAID',
          operationId: s.operationId, gameId: op.joinReceipt.gameId, paymentRef: op.joinReceipt.paymentRef,
          exerciseId: op.exerciseId, bookingId: op.bookingId, clientId: s.actor, transactionId: s.checkout.transactionId,
          toPayMinor: amount, currency: 'RUB', paymentUrl: null, spot: s.spot,
        } } };
      }
      if (amount > 0 && (!(time(op.joinReceipt.deadlineAt) > now) || !(s.checkout?.expiresAt > now))) return pending(s);
      return { state: null, effect: { kind: 'reply', status: 200, body: {
        schemaVersion: 1, recovery: 'SPLIT_JOIN_RESULT_V1', state: 'CONFIRMED', mode: 'join',
        operationId: s.operationId, gameId: op.joinReceipt.gameId, paymentRef: op.joinReceipt.paymentRef,
        deadlineAt: amount ? new Date(Math.min(time(op.joinReceipt.deadlineAt), s.checkout.expiresAt)).toISOString() : op.joinReceipt.deadlineAt,
        exerciseId: op.exerciseId, bookingId: op.bookingId, spot: s.spot,
        clientSubscriptionId: op.clientSubscriptionId,
        selectedPaymentMode: amount ? 'one_time' : 'subscription', settlementState: amount ? 'PAYMENT_REQUIRED' : 'CONFIRMED',
        toPayMinor: amount, toPay: amount / 100, shareAmountMinor: op.lk1.target.basePriceMinor,
        shareAmount: op.lk1.target.basePriceMinor / 100,
        transactionId: s.checkout?.transactionId ?? null, paymentUrl: s.checkout?.paymentUrl ?? null,
        subscriptionVisitCount: op.lk1.decision.subscriptionVisitCount,
      } } };
    }
    return pending(s);
  }
  return { begin, step };
}
