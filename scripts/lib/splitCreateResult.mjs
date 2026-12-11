// Embedded in a dedicated Node-RED GET reader. Effects are GET/find/reply only.
import { RESIDENCY_PRODUCT_ID, residencyStoredBinding } from './residencyBookingContext.mjs';

export function createSplitCreateResultProtocol() {
  const tenant = 'iSkq6G';
  const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);
  const record = value => !!value && typeof value === 'object' && !Array.isArray(value);
  const explicitRange = range => {
    if (range === null) return null;
    const bound = value => typeof value === 'number' && value >= 1 && value <= 7 && Number(value.toFixed(5)) === value;
    return record(range) && range.schemaVersion === 1 && bound(range.minLevel) && bound(range.maxLevel)
      && range.minLevel <= range.maxLevel ? { schemaVersion: 1, minLevel: range.minLevel, maxLevel: range.maxLevel } : undefined;
  };
  const rangeFrom = op => {
    const saved = op.levelCreateAdmission;
    if (!saved) return undefined;
    const target = op.lk1.target;
    if (saved.schemaVersion !== 1 || saved.tenantKey !== op.tenantKey || saved.actorClientId !== op.actorClientId
      || saved.operationId !== op.operationId || saved.stationId !== target.stationId || saved.roomId !== target.roomId
      || Date.parse(saved.startsAt) !== Date.parse(target.startsAt)
      || Date.parse(saved.endsAt) !== Date.parse(op.lk1.createPayload.timeTo)
      || !text(saved.paymentRef) || (op.createReceipt && saved.paymentRef !== op.createReceipt.paymentRef)) return undefined;
    return explicitRange(saved.levelRestriction);
  };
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
  const cashId = s => `lk1-cash-create:${JSON.stringify([tenant, s.actor, s.binding.operationId])}`;
  const find = (s, stage) => ({ state: { ...s, stage }, effect: { kind: 'find',
    query: { _id: { $in: [`lk1-product:${JSON.stringify([tenant, s.actor, s.binding.operationId])}`, cashId(s)] },
      tenantKey: tenant, actorClientId: s.actor, operationId: s.binding.operationId },
    options: { limit: 2, readConcern: { level: 'majority' }, maxTimeMS: 2000 } } });
  const operationIdValid = value => typeof value === 'string' && /^lk-split-create-[a-z0-9]{1,100}$/.test(value);
  const bindingValid = b => record(b) && operationIdValid(b.operationId)
    && uuid(b.clientSubscriptionId) && uuid(b.studioId) && uuid(b.roomId)
    && /^\d{4}-\d\d-\d\dT\d\d:\d\d:00\+03:00$/.test(b.fromTime)
    && /^\d{4}-\d\d-\d\dT\d\d:\d\d:00\+03:00$/.test(b.toTime)
    && instant(b.toTime) > instant(b.fromTime) && instant(b.toTime) - instant(b.fromTime) <= 4 * 60 * 60_000;
  function cashOperation(s, op, now) {
    const receipt = op?.receipt;
    if (op?._id !== cashId(s) || op.kind !== 'LEVEL_CASH_SPLIT_CREATE_V1' || op.tenantKey !== tenant
      || op.actorClientId !== s.actor || op.operationId !== s.binding.operationId || op.state !== 'RECEIPTED'
      || !text(op.paymentRef) || !bindingValid({ ...op, clientSubscriptionId: s.actor })
      || !record(receipt) || ![receipt.exerciseId, receipt.bookingId, receipt.transactionId].every(uuid)
      || !Number.isSafeInteger(receipt.toPayMinor) || receipt.toPayMinor <= 0
      || !Number.isSafeInteger(receipt.shareAmountMinor) || receipt.shareAmountMinor < 0
      || !(instant(receipt.deadlineAt) > now) || typeof receipt.paymentUrl !== 'string' || receipt.paymentUrl.length > 2048
      || !/^https:\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::443)?(?:[/?#][^\s]*)?$/i.test(receipt.paymentUrl)
      || explicitRange(op.levelRestriction) === undefined) return null;
    return { ...op, exerciseId: receipt.exerciseId, bookingId: receipt.bookingId };
  }
  function validOperation(s, op, now) {
    const b = s.binding, q = op?.lk1, t = q?.target, p = q?.createPayload, d = q?.decision;
    if (!record(op) || op._id !== `lk1-product:${JSON.stringify([tenant, s.actor, b.operationId])}`
      || op.tenantKey !== tenant || op.actorClientId !== s.actor || op.operationId !== b.operationId
      || op.clientSubscriptionId !== b.clientSubscriptionId || op.category !== 'open_game'
      || op.state !== 'CONFIRMED' || !uuid(op.exerciseId) || !uuid(op.bookingId)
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
      || q.cancelledAllowanceRelease || op.releasedAt || op.releaseSource) return false;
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
    if (!receipt || instant(receipt.deadlineAt) <= now) return false;
    const safeUrl = typeof checkout?.paymentUrl === 'string' && checkout.paymentUrl.length <= 2048
      && /^https:\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::443)?(?:[/?#][^\s]*)?$/i.test(checkout.paymentUrl);
    return record(checkout) && record(intent) && safeUrl
      && checkout.toPayMinor === amount && uuid(checkout.transactionId)
      && checkout.transactionId === q.transactionId && Number.isFinite(instant(q.transactionAttemptedAt))
      && intent.bookingId === op.bookingId && intent.actorClientId === s.actor
      && intent.studioId === t.stationId && intent.chargeMinor === amount;
  }
  const paymentConflict = value => value && (value.paid || value.isPaid || value.paidAt || value.paymentDate
    || value.refundedAt || value.chargeback || value.refund || value.refunded || value.partiallyPaid
    || value.partiallyRefunded || value.refundAmountMinor || value.paidAmountMinor || value.refundedAmountMinor
    || value.processingStatus != null || value.possibleDoublePayment
    || (value.receipts != null && (!Array.isArray(value.receipts) || value.receipts.length))
    || [value.paymentStatus, value.transactionStatus].some(status => status != null && status !== 'UNPAID'));
  const bookingPage = s => http(s, 'bookings', `/api/v1/exercises/${encodeURIComponent(s.op.exerciseId)}/bookings?showCancelled=true&page=${s.page}&size=200`);
  function begin(input, now) {
    const s = { binding: { operationId: input?.operationId }, deadline: now + 8000, stage: 'profile' };
    if (!Number.isSafeInteger(now) || !record(input) || Object.keys(input).join(',') !== 'operationId'
      || !operationIdValid(input.operationId)) return reply(s, 'INVALID', 'SPLIT_CREATE_RESULT_REQUEST_INVALID', 400);
    return http(s, 'profile', `/end-user/api/v1/${tenant}/profile`, 'actor');
  }
  function step(s, event, now) {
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
      if (op?.kind === 'LEVEL_CASH_SPLIT_CREATE_V1' || s.cash) {
        const cash = cashOperation(s, op, now);
        if (!cash) return pending(s, 'SPLIT_CREATE_RESULT_NOT_CONFIRMED');
        if (s.stage === 'operation') {
          return http({ ...s, cash: true, op: cash, binding: { operationId: cash.operationId, studioId: cash.studioId,
            roomId: cash.roomId, fromTime: cash.fromTime, toTime: cash.toTime } },
          'exercise', `/api/v1/exercises/${encodeURIComponent(cash.exerciseId)}`);
        }
        if (JSON.stringify(cash) !== JSON.stringify(s.op)) return pending(s, 'SPLIT_CREATE_RESULT_CHANGED');
        const r = cash.receipt;
        return { state: null, effect: { kind: 'reply', status: 200, body: {
          schemaVersion: 1, recovery: 'SPLIT_CREATE_RESULT_V1', state: 'CONFIRMED', mode: 'create',
          operationId: cash.operationId, paymentRef: cash.paymentRef, referenceSource: 'STORED_RECEIPT',
          clientSubscriptionId: '', studioId: cash.studioId, roomId: cash.roomId,
          fromTime: cash.fromTime, toTime: cash.toTime, levelRestriction: explicitRange(cash.levelRestriction),
          exerciseId: r.exerciseId, bookingId: r.bookingId, transactionId: r.transactionId, paymentUrl: r.paymentUrl,
          selectedPaymentMode: 'one_time', settlementState: 'PAYMENT_REQUIRED', toPayMinor: r.toPayMinor,
          toPay: r.toPayMinor / 100, shareAmountMinor: r.shareAmountMinor, shareAmount: r.shareAmountMinor / 100,
          spot: s.booking.spot, deadlineAt: r.deadlineAt, assembleDeadlineAt: r.assembleDeadlineAt,
          directionId: r.directionId, exerciseTypeId: r.exerciseTypeId,
          productId: r.productId, pricingPolicy: r.pricingPolicy, paymentModes: r.paymentModes,
          baseShareAmount: r.baseShareAmount, baseShareAmountMinor: r.baseShareAmountMinor,
          discountAmount: r.discountAmount, discountAmountMinor: r.discountAmountMinor,
          totalAmount: r.totalAmount, oneTimeBaseAmount: r.oneTimeBaseAmount,
          subscriptionProductId: r.subscriptionProductId, subscriptionProductName: r.subscriptionProductName,
          oneTimeProductId: r.oneTimeProductId, oneTimeProductName: r.oneTimeProductName,
        } } };
      }
      if (s.stage === 'operation') s = { ...s, binding: { operationId: s.binding.operationId,
        clientSubscriptionId: op?.clientSubscriptionId, studioId: op?.lk1?.target?.stationId,
        roomId: op?.lk1?.target?.roomId, fromTime: moscow(op?.lk1?.createPayload?.timeFrom),
        toTime: moscow(op?.lk1?.createPayload?.timeTo) } };
      if (!bindingValid(s.binding) || !validOperation(s, op, now)) return pending(s, 'SPLIT_CREATE_RESULT_NOT_CONFIRMED');
      if (s.stage === 'operation') return http({ ...s, op }, 'exercise', `/api/v1/exercises/${encodeURIComponent(op.exerciseId)}`);
      if (op.updatedAt !== s.op.updatedAt || op.bookingId !== s.op.bookingId || op.exerciseId !== s.op.exerciseId
        || JSON.stringify(op.lk1) !== JSON.stringify(s.op.lk1)
        || JSON.stringify(op.createReceipt) !== JSON.stringify(s.op.createReceipt)
        || JSON.stringify(op.levelCreateAdmission) !== JSON.stringify(s.op.levelCreateAdmission)) return pending(s, 'SPLIT_CREATE_RESULT_CHANGED');
      const amount = op.lk1.decision.benefit.finalPriceMinor;
      const checkout = op.lk1.checkout;
      const levelRestriction = rangeFrom(op);
      if (op.levelCreateAdmission && levelRestriction === undefined) return pending(s, 'SPLIT_CREATE_RESULT_RANGE_UNVERIFIED');
      const paymentRef = op.createReceipt?.paymentRef || (levelRestriction !== undefined ? op.levelCreateAdmission.paymentRef : null);
      // Whitelist only. No actor data, quote, credentials, raw provider row or headers.
      return { state: null, effect: { kind: 'reply', status: 200, body: {
        schemaVersion: 1, recovery: 'SPLIT_CREATE_RESULT_V1', state: 'CONFIRMED', mode: 'create',
        operationId: s.binding.operationId, paymentRef,
        referenceSource: paymentRef ? 'STORED_RECEIPT' : 'LEGACY_OPERATION',
        ...(levelRestriction !== undefined ? { levelRestriction } : { levelRestrictionSource: 'LEGACY_OPERATION' }),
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
      if (event.status !== 200 || !Array.isArray(rows) || rows.length > 200) return pending(s, 'SPLIT_CREATE_RESULT_BOOKINGS_UNAVAILABLE');
      const combined = [...s.rows, ...rows];
      const last = Array.isArray(b) ? rows.length < 200 : b.last;
      if (typeof last !== 'boolean' || (!Array.isArray(b) && (b.number !== s.page
        || !Number.isSafeInteger(b.totalElements) || b.totalElements < combined.length
        || (last && b.totalElements !== combined.length)))) return pending(s, 'SPLIT_CREATE_RESULT_BOOKINGS_INCOMPLETE');
      if (!last) return s.page < 4 ? bookingPage({ ...s, page: s.page + 1, rows: combined }) : pending(s, 'SPLIT_CREATE_RESULT_BOOKINGS_INCOMPLETE');
      const exact = combined.filter(x => x?.id === s.op.bookingId || x?.bookingId === s.op.bookingId);
      const x = exact[0];
      if (exact.length !== 1 || cancelled(x) || x.isCancelled !== false
        || !matches([x.id, x.bookingId], s.op.bookingId)
        || !matches([x.clientId, x.client?.id, x.client?.clientId], s.actor)
        || (x.exerciseId && x.exerciseId !== s.op.exerciseId)
        || (x.exercise?.id && x.exercise.id !== s.op.exerciseId)
        || (!s.cash && s.op.lk1.decision.benefit.finalPriceMinor === 0 && s.op.lk1.decision.subscriptionVisitCount === 1
          && (x.clientSubscriptionId !== s.binding.clientSubscriptionId || x.paymentType !== 'SUBSCRIPTION'))
        || ((s.cash || s.op.lk1.decision.benefit.finalPriceMinor > 0) && (x.clientSubscriptionId || x.paymentType !== 'ON_PLACE'))
        || (x.clientSubscriptionId && x.clientSubscriptionId !== s.binding.clientSubscriptionId)) return pending(s, 'SPLIT_CREATE_RESULT_BOOKING_UNVERIFIED');
      const checkout = s.cash ? s.op.receipt : s.op.lk1.checkout;
      if (checkout && ([x, x.cardPaymentInfo, x.cardPaymentStatus, x.transaction].some(paymentConflict)
        || [x.transactionId, x.transaction?.id].some(id => id != null && id !== checkout.transactionId)
        || [x.cardPaymentInfo?.status, x.cardPaymentStatus?.status].some(status => status != null && !['NEW', 'UNPAID'].includes(status))
        || (x.transaction?.status != null && x.transaction.status !== 'UNPAID'))) return pending(s, 'SPLIT_CREATE_RESULT_BOOKING_UNVERIFIED');
      const verified = { ...s, booking: { spot: Number.isSafeInteger(x.spot) ? x.spot : null }, rows: undefined };
      return checkout ? http(verified, s.cash ? 'cash_transaction' : 'subscription_transaction',
        `/api/v1/transactions/${encodeURIComponent(checkout.transactionId)}`)
        : find(verified, 'operation_recheck');
    }
    if (s.stage === 'cash_transaction' || s.stage === 'subscription_transaction') {
      const receipt = s.cash ? s.op.receipt : { ...s.op.lk1.checkout,
        bookingId: s.op.bookingId, deadlineAt: s.op.createReceipt.deadlineAt };
      const transaction = event.body;
      const card = transaction?.cardPaymentInfo;
      const products = transaction?.products;
      const product = Array.isArray(products) && products.length === 1 ? products[0] : null;
      if (event.status !== 200 || !record(transaction) || cancelled(transaction)
        || transaction.id !== receipt.transactionId || !matches([transaction.id, transaction.transactionId], receipt.transactionId)
        || transaction.client?.id !== s.actor || !matches([transaction.clientId, transaction.client.id], s.actor)
        || !Array.isArray(product?.paymentBookingIds) || product.paymentBookingIds.length !== 1
        || !matches([...product.paymentBookingIds, product.bookingId, transaction.bookingId], receipt.bookingId)
        || !matches([transaction.toPay, transaction.toPayMinor, transaction.amountMinor], receipt.toPayMinor)
        || !(instant(transaction.paymentDueDate) > now)
        || (s.cash && instant(transaction.paymentDueDate) !== instant(receipt.deadlineAt))
        || [transaction, card, transaction.cardPaymentStatus, product].some(paymentConflict)
        || [transaction.paymentUrl, transaction.paymentLink, transaction.cardPaymentStatus?.paymentUrl]
          .some(url => url != null && url !== receipt.paymentUrl)
        || [transaction.exerciseId, transaction.exercise?.id].some(id => id != null && id !== s.op.exerciseId)
        || (transaction.currency != null && transaction.currency !== 'RUB')
        || [transaction.bookingIds, transaction.paymentBookingIds, product.bookingIds].some(ids =>
          ids != null && (!Array.isArray(ids) || ids.length !== 1 || ids[0] !== receipt.bookingId))
        || card?.paymentUrl !== receipt.paymentUrl || !['NEW', 'UNPAID'].includes(card.status)
        || transaction.status !== 'UNPAID' || transaction.processingStatus != null || transaction.possibleDoublePayment === true
        || [transaction, card, transaction.cardPaymentStatus].filter(record).some(source =>
          source.paid === true || source.isPaid === true || source.paidAt || source.paymentDate || source.refundedAt
          || source.paidAmountMinor > 0 || source.refundedAmountMinor > 0 || source.receipts?.length > 0)
        || [transaction.state, transaction.paymentStatus, transaction.transactionStatus]
          .some(status => status != null && status !== 'UNPAID')) return pending(s, 'SPLIT_CREATE_RESULT_TRANSACTION_UNVERIFIED');
      return find(s, 'operation_recheck');
    }
    return pending(s, 'SPLIT_CREATE_RESULT_STAGE_INVALID');
  }
  return { begin, step };
}
