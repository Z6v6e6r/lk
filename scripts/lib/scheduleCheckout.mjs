// Functions in this file also run inside the Node-RED function sandbox.
import { zavidovoPeriod } from '../../src/utils/zavidovoBooking.ts';
import { openingRoute, openingVerify } from './zavidovoPayment.mjs';

export function scheduleSlot(row) {
  const b = row.booking, p = row.payment;
  const start = Date.parse(b.timeFromIso), end = Date.parse(b.timeToIso);
  const split = row.settings.payMode === 'split';
  const owner = split && row.metadata.splitPayment?.payments?.[0];
  const id = split ? owner?.transactionId : p.transactionId;
  return zavidovoPeriod(b.studioId, b.date) === 'ordinary'
    && b.timeFromIso === b.date + 'T' + b.timeFrom + ':00+03:00'
    && b.timeToIso.endsWith('T' + b.timeTo + ':00+03:00')
    && end > start && end - start === b.durationMinutes * 60000
    && b.durationMinutes <= 1440 && b.durationMinutes % 30 === 0
    && [b.roomId, b.studioId, b.exerciseId, b.bookingIds[0], row.organizer.id, id]
      .every(x => typeof x === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(x))
    && (!split || (owner.role === 'ORGANIZER' && owner.clientId === row.organizer.id
      && owner.bookingId === b.bookingIds[0] && owner.paymentRef === p.paymentRef && owner.amount === p.amount))
    && p.amount > 0 && Number.isSafeInteger(Math.round(p.amount * 100))
    && Math.abs(p.amount * 100 - Math.round(p.amount * 100)) < 0.000001;
}

export function scheduleInvoice(row, tx, draft) {
  const b = row.booking, p = row.payment, split = row.settings.payMode === 'split';
  const organizer = split && row.metadata.splitPayment.payments[0];
  const id = split ? organizer.transactionId : p.transactionId;
  const item = tx?.products?.[0], leg = tx?.paymentLegs?.[0], card = tx?.cardPaymentInfo;
  const due = Math.round(p.amount * 100), discount = tx?.discount ?? 0;
  const agrees = (want, ...values) => values.every(x => x == null || x === want);
  if (!scheduleSlot(row) || tx?.id !== id || !agrees(id, tx.transactionId, tx.transaction_id)
    || tx.client?.id !== row.organizer.id || !agrees(row.organizer.id, tx.clientId, tx.client.uuid)
    || tx.paymentStudio?.id !== b.studioId || !agrees(b.studioId, tx.studioId, tx.studio?.id)
    || tx.transactionFormat !== 'BOOKING_PAYMENT_SERVICE' || tx.paymentMethod !== (split ? 'SMS' : 'WIDGET')
    || !Array.isArray(tx.products) || tx.products.length !== 1 || item?.count !== 1
    || item.type !== (split ? 'SERVICE' : 'ADVANCE_SUB_SERVICE')
    || !Array.isArray(item.paymentBookingIds) || item.paymentBookingIds.length !== 1
    || item.paymentBookingIds[0] !== b.bookingIds[0]
    || !agrees(b.bookingIds[0], tx.bookingId, tx.clientBookingId, item.bookingId, item.clientBookingId)
    || [tx.bookingIds, tx.paymentBookingIds, item.bookingIds].some(ids => ids != null
      && (!Array.isArray(ids) || ids.length !== 1 || ids[0] !== b.bookingIds[0]))
    || !agrees(b.exerciseId, item.linkedExerciseId, item.originalExerciseId, tx.exerciseId, tx.exercise?.id)
    || (item.pricingDetails != null && (!Array.isArray(item.pricingDetails) || item.pricingDetails.some(x =>
      !x || !agrees(b.bookingIds[0], x.clientBookingId, x.bookingId))))
    || !agrees(tx.toPay, tx.toPayMinor) || card?.declineOutcome
    || /FAILED|PARTIAL|CANCEL|REJECT|REFUND|DECLIN/.test(String(leg?.status || '').toUpperCase())
    || !agrees('RUB', tx.currency, item.currency) || !Number.isSafeInteger(tx.sum)
    || !Number.isSafeInteger(discount) || discount < 0 || tx.sum - discount !== due
    || item.cost !== tx.sum || (item.discount ?? 0) !== discount
    || !agrees(due, tx.amountMinor, tx.totalAmountMinor, tx.paidAmountMinor)
    || !Array.isArray(tx.paymentLegs) || tx.paymentLegs.length !== 1 || leg?.amountKopecks !== due
    || leg.source !== 'CARD_ONLINE' || tx.deposit || tx.possibleDoublePayment
    || !agrees(tx.status, tx.state, tx.paymentStatus, tx.transactionStatus)
    || [tx, item, card, leg].some(x => !x || x.refund || x.refunded || x.refundedAt || x.refundDate
      || x.refundSum || x.refundedAmountMinor || x.refundedKopecks || x.transactionRefunds?.length)) return false;
  if (!draft) return tx.status === 'PAID' && Number.isFinite(Date.parse(tx.paymentDate))
    && (tx.toPay === due || tx.toPay === 0)
    && ['PAID', 'SUCCESS', 'SUCCEEDED', 'COMPLETED', 'CONFIRMED', 'CAPTURED', 'APPROVED', 'DEPOSITED'].includes(card.status);
  return (split ? ['UNPAID', 'WAITING'].includes(tx.status) : tx.status === 'WAITING')
    && !tx.paymentDate && !tx.paid && !tx.settled && tx.toPay === due
    && ['NEW', 'UNPAID'].includes(card.status) && !card.declineOutcome && Date.parse(tx.paymentDueDate) > Date.now()
    && /^https:\/\/pay\.vivacrm\.ru\/[a-zA-Z0-9_-]{1,512}$/.test(p.paymentUrl)
    && card.paymentUrl === p.paymentUrl && agrees(p.paymentUrl, tx.paymentUrl, tx.paymentLink, card.paymentLink,
      tx.cardPaymentStatus?.paymentUrl, tx.cardPaymentStatus?.paymentLink)
    && (!split || organizer.paymentUrl === p.paymentUrl);
}

export function scheduleBooking(row, y, visits) {
  const b = row.booking, split = row.metadata.splitPayment;
  const duration = /^PT(?:(\d+)H)?(?:(\d+)M)?$/.exec(y?.exerciseDuration);
  const tx = split ? split.payments[0].transactionId : row.payment.transactionId;
  if (!duration || Number(duration[1] || 0) * 60 + Number(duration[2] || 0) !== b.durationMinutes
    || y.id !== b.bookingIds[0] || y.exerciseId !== b.exerciseId || y.client?.id !== row.organizer.id
    || y.room?.id !== b.roomId || y.studio?.id !== b.studioId || Date.parse(y.exerciseDate) !== Date.parse(b.timeFromIso)
    || y.isCancelled !== false || y.cancelled || y.cancelledAt || y.cancellationDate || y.refunded || y.refundDate) return false;
  // A visit can have its own sale id. In this case the separate invoice is
  // bound by the confirmed operation, its SERVICE product and the exact seat.
  if ([y.paymentTransactionId, y.transaction?.id, ...(y.amountDue?.transactionIds || [])].some(v => v != null && v !== tx)) return false;
  if (visits === 1) {
    if (y.paymentType !== 'SUBSCRIPTION') return false;
    return y.clientSubscriptionId === split.clientSubscriptionId && !y.isFamilyBooking;
  }
  return !y.clientSubscriptionId && (y.transactionId === tx
    || (split && y.paymentType === 'ON_PLACE' && !y.transactionId && (visits === 0 || split.selectedPaymentMode === 'one_time')));
}

export function scheduleOperation(row, op, draft) {
  const b = row.booking, s = row.metadata.splitPayment, owner = s.payments[0];
  const q = op?.lk1, i = q?.transactionIntent, t = q?.target;
  const amount = Math.round(row.payment.amount * 100);
  return op?.state === 'CONFIRMED' && !op.releasedAt && !op.releaseSource
    && op.tenantKey === row.tenantKey && op.actorClientId === row.organizer.id
    && op.bookingId === b.bookingIds[0] && op.exerciseId === b.exerciseId
    && op.clientSubscriptionId === s.clientSubscriptionId && !!op.clientSubscriptionId
    && op.createReceipt?.paymentRef === row.payment.paymentRef && op.operationId?.startsWith('lk-split-create-')
    && !q.unpaidCancellation && !q.cancelledAllowanceRelease && !q.freeCancellationReturn
    && t?.category === 'GAME' && t.stationId === b.studioId && t.roomId === b.roomId && t.eventId === b.exerciseId
    && Date.parse(t.startsAt) === Date.parse(b.timeFromIso) && t.durationMinutes === b.durationMinutes
    && q.decision?.eligible === true && [0, 1].includes(q.decision.subscriptionVisitCount)
    && q.decision.benefit?.finalPriceMinor === amount && i?.chargeMinor === amount
    && i.studioId === b.studioId && i.actorClientId === row.organizer.id && i.bookingId === op.bookingId
    && typeof i.productId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(i.productId)
    && i.discountMinor === 1_000_000 - amount
    && (q.transactionId == null || q.transactionId === owner.transactionId)
    && (q.checkout != null ? q.transactionId === owner.transactionId && q.checkout.transactionId === owner.transactionId
      && q.checkout.toPayMinor === amount && (!draft || q.checkout.paymentUrl === row.payment.paymentUrl)
      : q.decision.subscriptionVisitCount === 1 && Number.isFinite(Date.parse(q.transactionAttemptedAt)));

}

export function courtRoute(msg, schedule, legacy, deny) {
  const b = msg.payload || {};
  const path = String(msg.req?.path || msg.req?.url || '').split('?')[0];
  const refs = [b.paymentRef, b.payment?.paymentRef, b.metadata?.paymentRef, b.id, b.gameId, b.recordId,
    msg.req?.query?.paymentRef, msg.req?.query?.phPaymentRef];
  if (b.metadata?.schedulePaymentVersion == null || refs.some(x => /^(pay_)?zav1-/i.test(String(x || '').trim()))) {
    return openingRoute(msg, schedule, legacy, deny);
  }
  if (b.metadata.schedulePaymentVersion !== 1 || !/^[a-zA-Z0-9_-]{12,128}$/.test(b.paymentRef)
    || b.paymentRef !== b.metadata.paymentRef || b.paymentRef !== b.payment?.paymentRef
    || Object.keys(msg.req?.query || {}).length) return deny();
  if (path === '/lk/games/payment/confirm') return schedule();
  if (!/^\/lk\/games\/drafts?$/.test(path) || b.id || b.gameId || b.recordId
    || b.status !== 'PAYMENT_PENDING' || b.payment.paid !== false || b.invite?.inviteUrl || b.inviteUrl) return deny();
  const draft = schedule()?.[6]?.payload;
  const row = draft?.[1]?.$setOnInsert;
  if (!row || !scheduleSlot(row) || row.tenantKey !== 'iSkq6G') return deny();
  if (row.settings.payMode === 'split') {
    const s = row.metadata.splitPayment;
    if (!['one_time', 'subscription'].includes(s.selectedPaymentMode)
      || (s.selectedPaymentMode === 'subscription' && !/^[a-zA-Z0-9_-]{1,128}$/.test(s.clientSubscriptionId || ''))
      || s.payments[0].status !== 'PAYMENT_PENDING') return deny();
  }
  draft[0] = { _id: 'schedule1:' + row.tenantKey + ':' + row.booking.bookingIds[0], id: row.id,
    status: 'PAYMENT_PENDING', 'metadata.paymentRef': row.metadata.paymentRef,
    ...(row.settings.payMode === 'self' ? { 'payment.transactionId': row.payment.transactionId } : {}) };
  return [null, null, null, null, null, null, { req: msg.req, res: msg.res,
    _gamePaymentConfirmCtx: { step: 'profile', ordinary: true, paymentRef: b.paymentRef, pending: draft, record: row } }];
}

export function courtVerify(msg, verify, deny) {
  const ctx = msg._gamePaymentConfirmCtx;
  if (!ctx || msg.error) return deny();
  if (!ctx.ordinary) {
    const row = msg.payload?.[0];
    if (ctx.step !== 'draft_lookup' || !String(row?._id).startsWith('schedule1:')) return openingVerify(msg, verify, deny);
    if (msg.payload.length !== 1 || row.metadata?.schedulePaymentVersion !== 1 || !scheduleSlot(row)
      || row._id !== 'schedule1:' + row.tenantKey + ':' + row.booking.bookingIds[0]
      || row.payment.paymentRef !== ctx.paymentRef || row.metadata.paymentRef !== ctx.paymentRef
      || row.tenantKey !== 'iSkq6G' || row.archived) return deny();
    ctx.record = row;
    ctx.ordinary = true;
    ctx.step = 'profile';
  }
  const row = ctx.record, b = row.booking, split = row.metadata.splitPayment;
  const send = (step, url, authorization) => {
    ctx.step = step;
    return [{ req: msg.req, res: msg.res, _gamePaymentConfirmCtx: ctx, _scheduleOriginal: msg._scheduleOriginal,
      url, method: 'GET', headers: { Authorization: authorization, Accept: 'application/json' },
      requestTimeout: 8000, followRedirects: false, maxRedirects: 0 }];
  };
  if (ctx.step === 'profile') {
    const auth = msg.req?.headers?.authorization;
    if (!/^Bearer [^\s]{8,8192}$/.test(auth || '')) return deny();
    return send('actor', 'https://api.vivacrm.ru/end-user/api/v1/iSkq6G/profile', auth);
  }
  if (['actor', 'transaction_lookup', 'booking'].includes(ctx.step) && msg.statusCode !== 200) return deny();
  if (ctx.step === 'actor') {
    const profile = msg.payload?.data || msg.payload;
    const phone = value => String(value || '').replace(/\D/g, '').slice(-10);
    if (profile?.id !== row.organizer.id || !phone(profile.phone) || phone(profile.phone) !== phone(row.organizer.phone)) return deny();
    if (split?.selectedPaymentMode === 'subscription') {
      ctx.step = 'operation';
      return [null, null, null, null, null, null, null, { req: msg.req, res: msg.res,
        _gamePaymentConfirmCtx: ctx, _scheduleOriginal: msg._scheduleOriginal, limit: 2,
        payload: { tenantKey: row.tenantKey, actorClientId: row.organizer.id, bookingId: b.bookingIds[0],
          exerciseId: b.exerciseId, clientSubscriptionId: split.clientSubscriptionId, category: 'open_game' } }];
    }
  }
  if (ctx.step === 'operation') {
    if (!Array.isArray(msg.payload) || msg.payload.length !== 1 || !scheduleOperation(row, msg.payload[0], !!ctx.pending)) return deny();
    ctx.visits = msg.payload[0].lk1.decision.subscriptionVisitCount;
    ctx.product = msg.payload[0].lk1.transactionIntent.productId;
    if (!msg.payload[0].lk1.checkout) ctx.recoverSince = Date.parse(msg.payload[0].lk1.transactionAttemptedAt);
  }
  if (ctx.step === 'operation' || ctx.step === 'actor') {
    ctx.step = 'draft_lookup';
    msg.payload = [row];
    return verify();
  }
  if (ctx.step === 'transaction_lookup') {
    const tx = msg.payload;
    if (!scheduleInvoice(row, tx, !!ctx.pending) || (ctx.product && tx.products[0].id !== ctx.product)) return deny();
    ctx.invoice = { id: tx.id, status: tx.status, amountMinor: tx.sum - (tx.discount ?? 0),
      clientId: tx.client.id, bookingIds: [b.bookingIds[0]], exerciseId: b.exerciseId, currency: 'RUB' };
    ctx.page = 0;
    if (ctx.recoverSince != null) {
      // The subscription operation can be committed before the invoice response is stored.
      // Bind only the single provider bill for this seat, never whichever id the caller sent.
      if (!(Date.parse(tx.createDate) >= ctx.recoverSince - 5000 && Date.parse(tx.createDate) <= Date.now() + 5000)) return deny();
      return send('invoices', 'https://api.vivacrm.ru/api/v1/transactions?studioId=' + b.studioId
        + '&clientIds=' + row.organizer.id + '&productIds=' + ctx.product + '&size=100&sort=createDate,DESC&page=0',
      'Bearer ' + ctx.token);
    }
  }
  if (ctx.step === 'invoices') {
    const page = msg.payload, rows = page?.content;
    if (msg.statusCode !== 200 || !Array.isArray(rows) || rows.length > 100 || page.number !== 0
      || page.totalPages !== 1 || page.last !== true || page.hasNext || page.totalElements !== rows.length
      || rows.some(t => !t?.id || t.client?.id !== row.organizer.id || !Array.isArray(t.products)
        || t.products.some(p => !Array.isArray(p?.paymentBookingIds)))) return deny();
    const found = rows.filter(t => t.products.some(p => p.paymentBookingIds.includes(b.bookingIds[0])));
    if (found.length !== 1 || found[0].id !== ctx.invoice.id) return deny();
    ctx.step = 'transaction_lookup';
  }
  if (ctx.step === 'booking' || ctx.step === 'transaction_lookup') {
    if (ctx.step === 'booking') {
      const result = msg.payload;
      if (!Array.isArray(result?.content) || result.number !== ctx.page) return deny();
      const matches = result.content.filter(y => y.id === b.bookingIds[0]);
      if (matches.length) {
        if (matches.length !== 1 || !scheduleBooking(row, matches[0], ctx.visits)) return deny();
        if (ctx.pending) {
          const insert = ctx.pending[1].$setOnInsert;
          insert.payment.paymentUrl = null;
          if (split) insert.metadata.splitPayment.payments[0].paymentUrl = null;
          return [null, null, null, null, null, null, { req: msg.req, res: msg.res, _scheduleId: row.id, _scheduleRechecked: true, payload: ctx.pending }];
        }
        ctx.step = 'transaction_lookup';
        msg.payload = ctx.invoice;
        delete ctx.invoice;
        return verify();
      }
      if (++ctx.page >= result.totalPages || ctx.page >= 20) return deny();
    }
    return send('booking', 'https://api.vivacrm.ru/api/v1/clients/' + row.organizer.id
      + '/bookings?includeCanceled=true&size=100&page=' + ctx.page, 'Bearer ' + ctx.token);
  }
  return verify();
}
