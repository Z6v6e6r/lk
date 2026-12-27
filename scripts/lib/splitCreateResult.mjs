// Embedded in a dedicated Node-RED GET reader. Effects are GET/find/reply only.
import { RESIDENCY_PRODUCT_ID, residencyStoredBinding } from './residencyBookingContext.mjs';

export function createSplitCreateResultProtocol() {
  const tenant = 'iSkq6G';
  const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);
  const record = value => !!value && typeof value === 'object' && !Array.isArray(value);
  const text = value => typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= 200 && !/[\r\n]/.test(value);
  const instant = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? Date.parse(value) : NaN;
  const moscow = value => Number.isFinite(instant(value))
    ? new Date(instant(value) + 3 * 60 * 60_000).toISOString().slice(0, 19) + '+03:00' : null;
  const cancelled = row => [row?.isCancelled, row?.cancelled, row?.canceled, row?.archived].some(v => v === true)
    || /CANCEL|FAIL|REFUND|REJECT|VOID|EXPIRE|ARCHIVE/i.test(String(row?.status || ''));
  const matches = (values, expected) => values.filter(v => v != null).length > 0
    && values.filter(v => v != null).every(v => v === expected);
  const reply = (s, state, code, status = 202) => ({ state: null, effect: { kind: 'reply', status,
    body: { schemaVersion: 1, recovery: 'SPLIT_CREATE_RESULT_V1', operationId: s?.binding?.operationId || null,
      state, code } } });
  const pending = (s, code) => reply(s, 'PENDING_CONFIRMATION', code);
  const http = (s, stage, path, auth = 'service') => ({ state: { ...s, stage }, effect: { kind: 'http', method: 'GET', path, auth } });
  const find = (s, stage) => ({ state: { ...s, stage }, effect: { kind: 'find',
    query: { _id: `lk1-product:${JSON.stringify([tenant, s.actor, s.binding.operationId])}`,
      tenantKey: tenant, actorClientId: s.actor, operationId: s.binding.operationId },
    options: { limit: 2, readConcern: { level: 'majority' }, maxTimeMS: 2000 } } });
  const operationIdValid = value => typeof value === 'string' && /^lk-split-create-[a-z0-9]{1,100}$/.test(value);
  const bindingValid = b => record(b) && operationIdValid(b.operationId)
    && uuid(b.clientSubscriptionId) && uuid(b.studioId) && uuid(b.roomId)
    && /^\d{4}-\d\d-\d\dT\d\d:\d\d:00\+03:00$/.test(b.fromTime)
    && /^\d{4}-\d\d-\d\dT\d\d:\d\d:00\+03:00$/.test(b.toTime)
    && instant(b.toTime) > instant(b.fromTime) && instant(b.toTime) - instant(b.fromTime) <= 4 * 60 * 60_000;
  // The Viva subscription pays for the seat. The SERVICE invoice pays only for
  // extra minutes. The booking's transactionId belongs to the subscription sale.
  const mixed = q => q?.rule?.productId === 'b2e6a9d4-53b5-4f79-87ec-3fb076381e9b'
    && q.decision?.subscriptionVisitCount === 1 && q.decision.benefit?.finalPriceMinor > 0;
  function validMixedIntent(op, now) {
    const q = op.lk1, d = q.decision, t = q.target, i = q.transactionIntent;
    const m = d.gameMinutes, b = d.benefit, a = b.finalPriceMinor;
    if (b.kind !== 'PARTIAL_PRICE_PERCENT_DISCOUNT' || b.currency !== 'RUB'
      || t.currency !== 'RUB' || b.basePriceMinor !== t.basePriceMinor
      || !Number.isSafeInteger(m?.freeMinutes) || m.freeMinutes <= 0
      || !Number.isSafeInteger(q.rule.freeGameMinutesPerDay) || m.freeMinutes > q.rule.freeGameMinutesPerDay
      || !Number.isSafeInteger(m.paidOverageMinutes) || m.paidOverageMinutes <= 0
      || m.freeMinutes + m.paidOverageMinutes !== t.durationMinutes
      || !Number.isSafeInteger(m.discountPercent) || m.discountPercent < 0 || m.discountPercent > 100
      || m.discountPercent !== q.rule.gameOverageDiscountPercent) return false;
    const extra = Math.floor(t.basePriceMinor * m.paidOverageMinutes / t.durationMinutes);
    return a === extra - Math.floor(extra * m.discountPercent / 100)
      && !q.visitJob && !q.seatRelease && !op.releaseBookingId && !op.createReceipt.card
      && op.bookingId === op.upstreamBookingId && !op.transactionId && !op.checkout
      && instant(t.startsAt) > now
      && instant(q.transactionAttemptedAt) >= instant(op.confirmedAt)
      && instant(q.transactionAttemptedAt) <= now + 5000
      && record(i) && uuid(i.productId) && i.bookingId === op.bookingId
      && i.actorClientId === op.actorClientId && i.studioId === t.stationId
      && i.chargeMinor === a && i.discountMinor === 1_000_000 - a
      && (q.transactionId === undefined || uuid(q.transactionId))
      && (q.checkout === undefined || (record(q.checkout) && uuid(q.transactionId)
        && q.checkout.transactionId === q.transactionId && q.checkout.toPayMinor === a
        && typeof q.checkout.paymentUrl === 'string'));
  }
  const agree = (expected, ...aliases) => aliases.every(x => x == null || x === expected);
  const empty = list => list == null || (Array.isArray(list) && list.length === 0);
  const unsettled = x => record(x) && ![x.paid, x.isPaid, x.settled, x.paymentDate, x.paidAt,
    x.paidAmount, x.paidAmountMinor, x.paidKopecks, x.refundedKopecks, x.refund, x.refunded,
    x.refundedAmountMinor, x.refundDate, x.refundedAt, x.refundSum, x.deposit, x.receiptPending].some(Boolean);
  function mixedSeat(x, s) {
    const due = x.amountDue;
    return x.clientSubscriptionId === s.binding.clientSubscriptionId && x.paymentType === 'SUBSCRIPTION'
      && x.detailedPaymentType === 'SUBSCRIPTION' && !x.isFamilyBooking && !x.familyMember && !x.clientOneTimeId
      && agree(s.actor, x.client?.uuid, x.client?.clientId, x.userId, x.playerId)
      && !x.visitConfirmed && !x.cancellationDate && !x.cancelledAt && !x.refundMethod && !x.oneTimeRefundMethod
      && [x.bookingStatus, x.status, x.state, x.paymentStatus, x.transactionStatus, x.paymentInfo, x.payment,
        x.bookingSettlement, x.executorSettlement].every(v => v == null)
      && unsettled(x) && empty(x.receipts) && empty(x.linkedProducts)
      && (due == null || (unsettled(due) && due.state === 'SUBSCRIPTION'
        && due.paidKopecks === 0 && !due.dueKopecks && !due.surchargeKopecks
        && Array.isArray(due.transactionIds) && due.transactionIds.length <= 1));
  }
  const inWindow = (op, now) => instant(op.createReceipt.deadlineAt) > now + 5000;
  function openInvoice(op, tx, now) {
    const q = op.lk1, i = q.transactionIntent, p = tx?.products?.[0], card = tx?.cardPaymentInfo;
    const amount = i.chargeMinor, leg = tx?.paymentLegs?.[0];
    return uuid(tx?.id) && agree(tx.id, tx.transactionId, q.transactionId)
      && tx.client?.id === op.actorClientId && agree(op.actorClientId, tx.clientId, tx.client.uuid, tx.client.clientId)
      && tx.paymentStudio?.id === i.studioId && agree(i.studioId, tx.studioId, tx.studio?.id)
      && agree(op.exerciseId, tx.exerciseId, tx.exercise?.id, p?.linkedExerciseId, p?.originalExerciseId)
      && agree(op.bookingId, tx.bookingId, tx.clientBookingId, p?.bookingId, p?.clientBookingId)
      && [tx.bookingIds, tx.paymentBookingIds, p?.bookingIds].every(ids => ids == null
        || (Array.isArray(ids) && ids.length === 1 && ids[0] === op.bookingId))
      && Array.isArray(tx.products) && tx.products.length === 1 && p?.type === 'SERVICE'
      && p.id === i.productId && p.count === 1 && p.cost === 1_000_000 && p.discount === i.discountMinor
      && !p.refunded && !p.used && Array.isArray(p.paymentBookingIds)
      && p.paymentBookingIds.length === 1 && p.paymentBookingIds[0] === op.bookingId
      && (p.pricingDetails == null || (Array.isArray(p.pricingDetails)
        && p.pricingDetails.every(x => record(x) && agree(op.bookingId, x.clientBookingId, x.bookingId))))
      && tx.status === 'UNPAID' && agree('UNPAID', tx.state, tx.paymentStatus, tx.transactionStatus)
      && tx.paymentMethod === 'SMS' && tx.toPay === amount && agree(amount, tx.toPayMinor)
      && agree('RUB', tx.currency) && tx.sum === p.cost && tx.discount === i.discountMinor
      && Array.isArray(tx.paymentLegs) && tx.paymentLegs.length === 1
      && leg?.source === 'CARD_ONLINE' && leg.amountKopecks === amount
      && !tx.possibleDoublePayment && !tx.processingStatus && !tx.acquiringAuthCode && !tx.acquiringRrnCode
      && !tx.payment && !tx.paymentInfo && !tx.cardPaymentStatus && !tx.deposit
      && [tx.payments, tx.paymentAttempts, tx.cardPayments, tx.transactionRefunds,
        tx.executedSurcharges, tx.paidByOtherSaleBookingIds, tx.receipts].every(empty)
      && record(card) && ['NEW', 'UNPAID'].includes(card.status) && !card.declineOutcome
      && unsettled(tx) && unsettled(card) && unsettled(p)
      && instant(tx.createDate) >= instant(q.transactionAttemptedAt) - 5000
      && instant(tx.createDate) <= now + 5000 && instant(tx.paymentDueDate) > now + 5000;
  }
  function invoiceList(s, event, now) {
    const page = event.body, rows = page?.content, op = s.op;
    const review = () => pending(s, 'SPLIT_CREATE_INVOICE_REVIEW');
    if (event.status !== 200 || !Array.isArray(rows) || rows.length > 100
      || page.number !== 0 || page.last !== true || page.hasNext === true
      || page.totalElements !== rows.length || page.totalPages !== (rows.length ? 1 : 0)
      || rows.some(t => !uuid(t?.id) || t.client?.id !== s.actor || !Array.isArray(t.products)
        || t.products.some(p => !Array.isArray(p?.paymentBookingIds)))
      || new Set(rows.map(t => t.id)).size !== rows.length) return review();
    const found = rows.filter(t => t.products.some(p => p.paymentBookingIds.includes(op.bookingId)));
    if (!found.length) return pending(s, 'SPLIT_CREATE_INVOICE_NOT_FOUND');
    if (found.length !== 1 || !openInvoice(op, found[0], now)
      || !s.booking.billIds.every(id => id === found[0].id)) return review();
    return http({ ...s, invoiceId: found[0].id }, 'invoice', '/api/v1/transactions/' + found[0].id);
  }
  const cancellationAgrees = x => matches([x.isCancelled, x.isCanceled, x.cancelled, x.canceled], true)
    && [x.bookingStatus, x.status, x.state].every(v => v == null || /^CANCELLED$|^CANCELED$/i.test(v));
  function validOperation(s, op, now) {
    const b = s.binding, q = op?.lk1, t = q?.target, p = q?.createPayload, d = q?.decision;
    // A released zero-charge visit may be retired only after two provider
    // proofs and a second majority read. Never treat release as a refund.
    const released = op?.state === 'RELEASED' && op.releaseReason === 'DEAD_HOLD_PROVIDER_CANCELLED'
      && op.reconciliation?.decision === 'PROVIDER_BOOKING_CANCELLED'
      && op.reconciliation.observedState === 'CONFIRMED' && op.reconciliation.reconciledAt === op.releasedAt
      && Number.isFinite(instant(op.releasedAt)) && op.releasedAt === op.updatedAt
      && d?.subscriptionVisitCount === 1 && d.benefit?.finalPriceMinor === 0
      && !q.transactionIntent && !q.seatRelease && !op.transactionId && !op.transactionIntent && !op.checkout;
    if (!record(op) || op._id !== `lk1-product:${JSON.stringify([tenant, s.actor, b.operationId])}`
      || op.tenantKey !== tenant || op.actorClientId !== s.actor || op.operationId !== b.operationId
      || op.clientSubscriptionId !== b.clientSubscriptionId || op.category !== 'open_game'
      || (!released && op.state !== 'CONFIRMED') || !uuid(op.exerciseId) || !uuid(op.bookingId)
      || (op.upstreamBookingId && op.upstreamBookingId !== op.bookingId)
      || !text(op.updatedAt) || !Number.isFinite(instant(op.confirmedAt))
      || !record(q) || !record(q.rule) || !record(t) || !record(p)
      || t.category !== 'GAME' || t.eventId !== op.exerciseId || t.stationId !== b.studioId || t.roomId !== b.roomId
      || instant(t.startsAt) !== instant(b.fromTime) || !Number.isFinite(instant(t.startsAt))
      || t.durationMinutes !== (instant(b.toTime) - instant(b.fromTime)) / 60_000
      || !Number.isSafeInteger(t.basePriceMinor) || t.basePriceMinor < 0 || t.basePriceMinor > 1_000_000
      || instant(p.timeFrom) !== instant(b.fromTime) || instant(p.timeTo) !== instant(b.toTime)
      || p.roomId !== b.roomId || ![2, 4].includes(p.maxClientsCount)
      || !record(d) || d.eligible !== true || ![0, 1].includes(d.subscriptionVisitCount)
      || !Number.isSafeInteger(d.benefit?.finalPriceMinor) || d.benefit.finalPriceMinor < 0
      || d.benefit.finalPriceMinor > 1_000_000 || q.unpaidCancellation || q.freeCancellationReturn
      || q.cancelledAllowanceRelease || (!released && op.releasedAt) || op.releaseSource) return false;
    const receipt = op.createReceipt;
    if (receipt && (!record(receipt) || receipt.schemaVersion !== 1 || !text(receipt.paymentRef)
      || !Number.isFinite(instant(receipt.deadlineAt))
      || instant(receipt.assembleDeadlineAt) !== instant(b.fromTime) - 24 * 60 * 60_000)) return false;
    const residencyBinding = q.rule.productId === RESIDENCY_PRODUCT_ID ? residencyStoredBinding(q, b.clientSubscriptionId) : undefined;
    if (residencyBinding === null || (residencyBinding && (d.subscriptionVisitCount !== 0
      || instant(b.fromTime) < instant(residencyBinding.activeFrom)
      || instant(b.toTime) > instant(residencyBinding.activeTo)))) return false;
    const fingerprint = JSON.stringify({ tenantKey: tenant, actorClientId: s.actor,
      clientSubscriptionId: b.clientSubscriptionId, action: 'CREATE_GAME', rule: q.rule,
      purchaseDate: q.purchaseDate, residencyBinding, createPayload: p, target: { ...t, eventId: `preflight:${b.operationId}` } });
    if (q.fingerprint !== fingerprint) return false;
    const amount = d.benefit.finalPriceMinor, checkout = q.checkout, intent = q.transactionIntent;
    if (amount === 0) return !checkout && !q.transactionId && !q.transactionAttemptedAt && !q.visitJob;
    if (!receipt || (residencyBinding && instant(receipt.deadlineAt) <= now)) return false;
    if (mixed(q)) return validMixedIntent(op, now);
    const safeUrl = typeof checkout?.paymentUrl === 'string' && checkout.paymentUrl.length <= 2048
      && /^https:\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::443)?(?:[/?#][^\s]*)?$/i.test(checkout.paymentUrl);
    return record(checkout) && record(intent) && safeUrl
      && checkout.toPayMinor === amount && uuid(checkout.transactionId)
      && checkout.transactionId === q.transactionId && Number.isFinite(instant(q.transactionAttemptedAt))
      && intent.bookingId === op.bookingId && intent.actorClientId === s.actor
      && intent.studioId === t.stationId && intent.chargeMinor === amount;
  }
  const bookingPage = s => http(s, 'bookings', `/api/v1/exercises/${encodeURIComponent(s.op.exerciseId)}/bookings?showCancelled=true&page=${s.page}&size=200`);
  function begin(input, now) {
    const s = { binding: { operationId: input?.operationId }, deadline: now + 8000, stage: 'profile' };
    if (!Number.isSafeInteger(now) || !record(input) || Object.keys(input).join(',') !== 'operationId'
      || !operationIdValid(input.operationId)) return reply(s, 'INVALID', 'SPLIT_CREATE_RESULT_REQUEST_INVALID', 400);
    return http(s, 'profile', `/end-user/api/v1/${tenant}/profile`, 'actor');
  }
  function step(s, event, now) {
    // At these two stages the authenticated seat already passed a fresh read.
    if (['invoices', 'invoice'].includes(s?.stage) && (event.error || now >= s.deadline)) {
      return pending(s, 'SPLIT_CREATE_INVOICE_REVIEW');
    }
    if (!record(s) || !operationIdValid(s.binding?.operationId) || !Number.isSafeInteger(now) || now >= s.deadline) return pending(s, 'SPLIT_CREATE_RESULT_READ_TIMEOUT');
    if (event.error) return pending(s, 'SPLIT_CREATE_RESULT_READ_UNAVAILABLE');
    if (s.stage === 'profile') {
      if (event.status === 401 || event.status === 403) return reply(s, 'UNAUTHORIZED', 'SPLIT_CREATE_RESULT_AUTH_REQUIRED', event.status);
      if (event.status !== 200 || !uuid(event.body?.id)) return pending(s, 'SPLIT_CREATE_RESULT_PROFILE_UNAVAILABLE');
      return find({ ...s, actor: event.body.id }, 'operation');
    }
    if (s.stage === 'operation' || s.stage === 'operation_recheck') {
      if (!Array.isArray(event.body) || event.body.length !== 1) return pending(s, 'SPLIT_CREATE_RESULT_NOT_CONFIRMED');
      const op = event.body[0];
      if (s.stage === 'operation') s = { ...s, binding: { operationId: s.binding.operationId,
        clientSubscriptionId: op?.clientSubscriptionId, studioId: op?.lk1?.target?.stationId,
        roomId: op?.lk1?.target?.roomId, fromTime: moscow(op?.lk1?.createPayload?.timeFrom),
        toTime: moscow(op?.lk1?.createPayload?.timeTo) } };
      if (!bindingValid(s.binding) || !validOperation(s, op, now)) return pending(s, 'SPLIT_CREATE_RESULT_NOT_CONFIRMED');
      if (s.stage === 'operation') return http({ ...s, op }, 'exercise', `/api/v1/exercises/${encodeURIComponent(op.exerciseId)}`);
      if (op.state !== s.op.state || op.updatedAt !== s.op.updatedAt || op.bookingId !== s.op.bookingId || op.exerciseId !== s.op.exerciseId
        || JSON.stringify(op.lk1) !== JSON.stringify(s.op.lk1)
        || JSON.stringify(op.createReceipt) !== JSON.stringify(s.op.createReceipt)) return pending(s, 'SPLIT_CREATE_RESULT_CHANGED');
      if (op.state === 'RELEASED') {
        if (!s.cancelVerified || JSON.stringify(op) !== JSON.stringify(s.op)) return pending(s, 'SPLIT_CREATE_RESULT_CHANGED');
        return { state: null, effect: { kind: 'reply', status: 409, body: {
          schemaVersion: 1, recovery: 'SPLIT_CREATE_RESULT_V1', state: 'CANCELLED',
          code: 'SPLIT_CREATE_CANCELLED', ...s.binding,
        } } };
      }
      const amount = op.lk1.decision.benefit.finalPriceMinor;
      const checkout = s.invoice || op.lk1.checkout;
      if (mixed(op.lk1) && (!inWindow(op, now) || !s.invoice || !(s.due > now + 5000))) return pending(s, 'SPLIT_CREATE_INVOICE_REVIEW');
      // Whitelist only. No actor data, quote, credentials, raw provider row or headers.
      return { state: null, effect: { kind: 'reply', status: 200, body: {
        schemaVersion: 1, recovery: 'SPLIT_CREATE_RESULT_V1', state: 'CONFIRMED', mode: 'create',
        operationId: s.binding.operationId, paymentRef: op.createReceipt?.paymentRef || null,
        referenceSource: op.createReceipt ? 'STORED_RECEIPT' : 'LEGACY_OPERATION',
        clientSubscriptionId: s.binding.clientSubscriptionId, studioId: s.binding.studioId, roomId: s.binding.roomId,
        fromTime: s.binding.fromTime, toTime: s.binding.toTime,
        exerciseId: op.exerciseId, bookingId: op.bookingId, spot: s.booking.spot || null,
        selectedPaymentMode: 'subscription', settlementState: amount ? 'PAYMENT_REQUIRED' : 'CONFIRMED',
        toPayMinor: amount, toPay: amount / 100,
        // Nominal participant share is the stored target tariff, never the organizer's benefit/surcharge.
        shareAmountMinor: op.lk1.target.basePriceMinor, shareAmount: op.lk1.target.basePriceMinor / 100,
        paymentUrl: checkout?.paymentUrl || null, transactionId: checkout?.transactionId || null,
        subscriptionVisitCount: op.lk1.decision.subscriptionVisitCount,
        deadlineAt: op.createReceipt?.deadlineAt || null,
        assembleDeadlineAt: new Date(instant(s.binding.fromTime) - 24 * 60 * 60_000).toISOString(),
        directionId: op.lk1.createPayload.directionId, exerciseTypeId: op.lk1.createPayload.typeId,
      } } };
    }
    if (s.stage === 'invoices') return invoiceList(s, event, now);
    if (s.stage === 'invoice') {
      const t = event.body, url = t?.cardPaymentInfo?.paymentUrl;
      if (event.status !== 200 || t?.id !== s.invoiceId || !openInvoice(s.op, t, now)
        || typeof url !== 'string' || url.length > 2048 || !/^https:\/\/pay\.vivacrm\.ru\/[A-Za-z0-9_/?=&.%~-]+$/.test(url)
        || !agree(url, t.paymentUrl, t.paymentLink, t.cardPaymentInfo.paymentLink, s.op.lk1.checkout?.paymentUrl)) {
        return pending(s, 'SPLIT_CREATE_INVOICE_REVIEW');
      }
      return find({ ...s, due: instant(t.paymentDueDate),
        invoice: { transactionId: t.id, paymentUrl: url } }, 'operation_recheck');
    }
    if (s.stage === 'cancel_booking') {
      const x = event.body, b = s.binding;
      if (event.status !== 200 || !record(x) || x.id !== s.op.bookingId
        || !matches([x.id, x.bookingId, x.uuid], s.op.bookingId)
        || !matches([x.client?.id, x.clientId, x.client?.clientId], s.actor) || x.clientSubscriptionId !== b.clientSubscriptionId
        || (x.detailedPaymentType != null && x.detailedPaymentType !== 'SUBSCRIPTION')
        || !matches([x.exerciseId, x.exercise?.id], s.op.exerciseId) || x.paymentType !== 'SUBSCRIPTION'
        || x.isCancelled !== true || !cancellationAgrees(x)
        || x.visitConfirmed !== false || x.refundFailedBookingCancelled === true
        || instant(x.exerciseDate) !== instant(b.fromTime) || instant(x.exerciseDateTo) !== instant(b.toTime)) {
        return pending(s, 'SPLIT_CREATE_RESULT_BOOKING_UNVERIFIED');
      }
      return find({ ...s, cancelVerified: true }, 'operation_recheck');
    }
    if (s.stage === 'exercise' && s.op.state === 'RELEASED') {
      const x = event.body, b = s.binding;
      if (event.status !== 200 || !record(x) || x.id !== s.op.exerciseId
        || !matches([x.id, x.uuid, x.exerciseId], s.op.exerciseId) || !cancellationAgrees(x) || x.clientsCount !== 0
        || !matches([x.studioId, x.studio?.id], b.studioId) || !matches([x.roomId, x.room?.id], b.roomId)
        || instant(x.timeFrom) !== instant(b.fromTime) || instant(x.timeTo) !== instant(b.toTime)) {
        return pending(s, 'SPLIT_CREATE_RESULT_EXERCISE_UNVERIFIED');
      }
      return http(s, 'cancel_booking', `/api/v1/clients/${s.actor}/bookings/${s.op.bookingId}`);
    }
    if (s.stage === 'exercise') {
      const x = event.body, b = s.binding;
      if (event.status !== 200 || !record(x) || x.id !== s.op.exerciseId || cancelled(x)
        || ![x.isCancelled, x.cancelled, x.canceled].includes(false)
        || !matches([x.studioId, x.studio?.id], b.studioId) || !matches([x.roomId, x.room?.id], b.roomId)
        || instant(x.timeFrom) !== instant(b.fromTime) || instant(x.timeTo) !== instant(b.toTime)) return pending(s, 'SPLIT_CREATE_RESULT_EXERCISE_UNVERIFIED');
      return bookingPage({ ...s, page: 0, rows: [] });
    }
    if (s.stage === 'bookings') {
      const b = event.body, rows = Array.isArray(b) ? b : b?.content;
      if (event.status !== 200 || !Array.isArray(rows) || rows.length > 200 || rows.some(x => !record(x))) return pending(s, 'SPLIT_CREATE_RESULT_BOOKINGS_UNAVAILABLE');
      const combined = [...s.rows, ...rows];
      const last = Array.isArray(b) ? rows.length < 200 : b.last;
      if (typeof last !== 'boolean' || (!Array.isArray(b) && (b.number !== s.page
        || !Number.isSafeInteger(b.totalElements) || b.totalElements < combined.length
        || (last && b.totalElements !== combined.length)))) return pending(s, 'SPLIT_CREATE_RESULT_BOOKINGS_INCOMPLETE');
      if (!last) return s.page < 4 ? bookingPage({ ...s, page: s.page + 1, rows: combined }) : pending(s, 'SPLIT_CREATE_RESULT_BOOKINGS_INCOMPLETE');
      const exact = combined.filter(x => x?.id === s.op.bookingId || x?.bookingId === s.op.bookingId);
      const x = exact[0];
      const copay = mixed(s.op.lk1);
      if (exact.length !== 1 || cancelled(x) || x.isCancelled !== false
        || !matches([x.id, x.bookingId], s.op.bookingId)
        || !matches([x.clientId, x.client?.id, x.client?.clientId], s.actor)
        || (x.exerciseId && x.exerciseId !== s.op.exerciseId)
        || (x.exercise?.id && x.exercise.id !== s.op.exerciseId)
        || (s.op.lk1.decision.benefit.finalPriceMinor === 0 && s.op.lk1.decision.subscriptionVisitCount === 1
          && (x.clientSubscriptionId !== s.binding.clientSubscriptionId || x.paymentType !== 'SUBSCRIPTION'))
        || (copay && (!mixedSeat(x, s)
          || combined.filter(row => !cancelled(row) && [row.clientId, row.client?.id].includes(s.actor)).length !== 1))
        || (!copay && s.op.lk1.decision.benefit.finalPriceMinor > 0 && (x.clientSubscriptionId || x.paymentType !== 'ON_PLACE'))
        || (x.clientSubscriptionId && x.clientSubscriptionId !== s.binding.clientSubscriptionId)) return pending(s, 'SPLIT_CREATE_RESULT_BOOKING_UNVERIFIED');
      const verified = { ...s, booking: { spot: Number.isSafeInteger(x.spot) ? x.spot : null }, rows: undefined };
      if (copay) {
        if (!inWindow(s.op, now)) return pending(s, 'SPLIT_CREATE_INVOICE_REVIEW');
        verified.booking.billIds = [x.paymentTransactionId, x.transaction?.id,
          ...(x.amountDue?.transactionIds || [])].filter(v => v != null);
        const i = s.op.lk1.transactionIntent;
        return http(verified, 'invoices', '/api/v1/transactions?studioId=' + i.studioId
          + '&clientIds=' + s.actor + '&productIds=' + i.productId + '&size=100&sort=createDate,DESC&page=0');
      }
      return find(verified, 'operation_recheck');
    }
    return pending(s, 'SPLIT_CREATE_RESULT_STAGE_INVALID');
  }
  return { begin, step };
}
