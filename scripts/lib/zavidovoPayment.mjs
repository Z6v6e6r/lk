import { zavidovoPeriod, zavidovoCourt, zavidovoOpeningAmount } from '../../src/utils/zavidovoBooking.ts';

// These functions also run inside Node-RED. Only an authenticated, verified
// draft can supply the booking for a later confirmation.
export function openingRoute(msg, schedule, legacy, deny) {
  const b = msg.payload || {};
  const path = String(msg.req?.path || msg.req?.url || '').split('?')[0];
  const refs = [b.paymentRef, b.payment?.paymentRef, b.metadata?.paymentRef, msg.req?.query?.paymentRef,
    msg.req?.query?.phPaymentRef, b.id, b.gameId, b.recordId];
  const opening = refs.some(x => /^(pay_)?zav1-/i.test(String(x || '').trim()));
  if (!opening && b.metadata?.schedulePaymentVersion == null) {
    const out = legacy();
    if (out?.[0]?.query) out[0].query = { ...out[0].query, 'metadata.schedulePaymentVersion': { $exists: false } };
    return out;
  }
  if (!/^zav1-[\w-]{12,64}$/.test(b.paymentRef) || b.metadata?.paymentRef !== b.paymentRef
    || b.payment?.paymentRef !== b.paymentRef || b.metadata.schedulePaymentVersion !== 1
    || b.settings?.payMode !== 'self' || b.metadata.source !== 'games_widget'
    || b.metadata.splitPayment != null || Object.keys(msg.req?.query || {}).length
    || !/^\/lk\/games\/(drafts|payment\/confirm)$/.test(path)) return deny();
  if (path.endsWith('/confirm')) return schedule();
  if (b.id || b.gameId || b.recordId || b.invite?.inviteUrl || b.inviteUrl
    || b.status !== 'PAYMENT_PENDING' || b.payment.paid !== false) return deny();
  const out = schedule();
  const pending = out?.[6];
  if (!pending) return deny();
  const row = pending.payload[1].$setOnInsert;
  if (!openingSlot(row)) return deny();
  // One primary key per provider booking, including duplicate or delayed drafts.
  const key = 'zav1:' + row.tenantKey + ':' + row.booking.bookingIds[0];
  pending.payload[0] = { _id: key };
  const ctx = { step: 'profile', paymentRef: b.paymentRef, pending: pending.payload, record: row };
  return [null, null, null, null, null, null, {
    req: msg.req, res: msg.res, _gamePaymentConfirmCtx: ctx,
  }];
}

export function openingSlot(row) {
  const b = row.booking, p = row.payment;
  const amount = zavidovoOpeningAmount(b.timeFrom, b.timeTo);
  const start = Date.parse(b.date + 'T' + b.timeFrom + '+03:00');
  return zavidovoPeriod(b.studioId, b.date) === 'opening' && !!zavidovoCourt(b.roomId)
    && amount > 0 && p.amount === amount && b.durationMinutes === amount * 60 / 1000
    && Date.parse(b.timeFromIso) === start && Date.parse(b.timeToIso) === start + b.durationMinutes * 60000
    && [row.organizer.id, p.transactionId, b.exerciseId, b.bookingIds[0]]
      .every(x => typeof x === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(x));
}

export function openingInvoice(row, tx, draft) {
  const b = row.booking, p = row.payment, item = tx?.products?.[0];
  if (!openingSlot(row) || tx?.id !== p.transactionId || tx.client?.id !== row.organizer.id
    || tx.paymentStudio?.id !== b.studioId || tx.paymentMethod !== 'WIDGET'
    || tx.transactionFormat !== 'BOOKING_PAYMENT_SERVICE' || tx.products?.length !== 1
    || item?.paymentBookingIds?.length !== 1 || item.paymentBookingIds[0] !== b.bookingIds[0]
    || (item.linkedExerciseId != null && item.linkedExerciseId !== b.exerciseId)
    || tx.sum !== p.amount * 100 || (tx.currency != null && tx.currency !== 'RUB')
    || [tx.discount, item.discount, tx.deposit].some(value => (value ?? 0) !== 0)
    || tx.appliedPromotions?.length || tx.paymentLegs?.length !== 1 || tx.paymentLegs[0].amountKopecks !== tx.sum
    || tx.paymentLegs[0].source !== 'CARD_ONLINE'
    || [tx.paidAmountMinor, tx.amountMinor, tx.totalAmountMinor].some(n => n != null && n !== tx.sum)
    || tx.refunded || tx.refundDate || item.refunded || tx.refundedAt || tx.transactionRefunds?.length || (tx.refundSum ?? 0) !== 0) return false;
  if (!draft) return tx.status === 'PAID' && !!tx.paymentDate && Number.isFinite(Date.parse(tx.paymentDate))
    && (tx.toPay === tx.sum || tx.toPay === 0)
    && ['PAID', 'SUCCESS', 'SUCCEEDED', 'COMPLETED', 'CONFIRMED', 'CAPTURED', 'APPROVED', 'DEPOSITED'].includes(tx.cardPaymentInfo?.status);
  return tx.status === 'WAITING' && !tx.paymentDate && tx.toPay === tx.sum
    && tx.cardPaymentInfo?.status === 'NEW' && Date.parse(tx.paymentDueDate) > Date.now()
    && /^https:\/\/pay\.vivacrm\.ru\/[a-zA-Z0-9_-]{1,512}$/.test(p.paymentUrl)
    && tx.cardPaymentInfo.paymentUrl === p.paymentUrl;
}

export function openingBooking(row, y) {
  const b = row.booking;
  const duration = /^PT(?:(\d+)H)?(?:(\d+)M)?$/.exec(y?.exerciseDuration);
  return duration && Number(duration[1] || 0) * 60 + Number(duration[2] || 0) === b.durationMinutes
    && y.id === b.bookingIds[0] && y.exerciseId === b.exerciseId && y.client?.id === row.organizer.id
    && y.room?.id === b.roomId && y.studio?.id === b.studioId && y.transactionId === row.payment.transactionId
    && Date.parse(y.exerciseDate) === Date.parse(b.timeFromIso)
    && y.isCancelled === false && !y.cancelled && !y.cancelledAt && !y.cancellationDate;
}

export function openingVerify(msg, verify, deny) {
  const ctx = msg._gamePaymentConfirmCtx;
  if (!ctx || msg.error) return deny();
  const row = ctx.record;
  const send = (step, url, authorization) => {
    ctx.step = step;
    return [{ req: msg.req, res: msg.res, _gamePaymentConfirmCtx: ctx, url, method: 'GET',
      headers: { Authorization: authorization, Accept: 'application/json' },
      requestTimeout: 8000, followRedirects: false, maxRedirects: 0 }];
  };
  if (ctx.step === 'profile') {
    const auth = msg.req?.headers?.authorization;
    if (!/^Bearer [^\s]{8,8192}$/.test(auth || '')) return deny();
    return send('actor', 'https://api.vivacrm.ru/end-user/api/v1/iSkq6G/profile', auth);
  }
  if (ctx.step === 'draft_lookup') {
    const saved = msg.payload?.[0];
    if (!saved || saved.metadata?.schedulePaymentVersion !== 1 || !openingSlot(saved)
      || saved.settings.payMode !== 'self' || saved.metadata.paymentRef !== ctx.paymentRef
      || saved._id !== 'zav1:' + saved.tenantKey + ':' + saved.booking.bookingIds[0]) return deny();
  }
  if (['actor','transaction_lookup','booking'].includes(ctx.step) && msg.statusCode !== 200) return deny();
  if (ctx.step === 'actor') {
    const profile = msg.payload?.data || msg.payload;
    const phone = value => String(value || '').replace(/\D/g, '').slice(-10);
    if (profile?.id !== row.organizer.id || !phone(profile.phone)
      || phone(profile.phone) !== phone(row.organizer.phone)) return deny();
    ctx.step = 'draft_lookup';
    msg.payload = [row];
  } else if (ctx.step === 'transaction_lookup') {
    if (!openingInvoice(row, msg.payload, !!ctx.pending)) return deny();
    if (ctx.pending) ctx.pending[1].$setOnInsert.metadata.zavidovoPaymentDueDate = msg.payload.paymentDueDate;
    ctx.invoice = { id: msg.payload.id, status: msg.payload.status, amountMinor: msg.payload.sum,
      clientId: msg.payload.client.id, bookingIds: msg.payload.products[0].paymentBookingIds };
    ctx.page = 0;
  }
  if (ctx.step === 'booking' || ctx.step === 'transaction_lookup') {
    if (ctx.step === 'booking') {
      const result = msg.payload;
      if (!Array.isArray(result?.content) || result.number !== ctx.page) return deny();
      const matches = result.content.filter(y => y.id === row.booking.bookingIds[0]);
      if (matches.length) {
        if (matches.length !== 1 || !openingBooking(row, matches[0])) return deny();
        if (ctx.pending) {
          const insert = ctx.pending[1].$setOnInsert;
          // Payment links are for the organizer's checkout only. Never publish one in a list.
          insert.payment.paymentUrl = null;
          return [null,null,null,null,null,null,{ req: msg.req, res: msg.res, _scheduleId: row.id, payload: ctx.pending }];
        }
        ctx.step = 'transaction_lookup';
        // The studio's fixed tariff is RUB. The exercise comes from the exact
        // transaction-linked booking, as Viva leaves linkedExerciseId empty.
        msg.payload = { ...ctx.invoice, exerciseId: row.booking.exerciseId, currency: 'RUB' };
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

export function openingCapability(msg, env) {
  const ok = env.get('LK1_BOOKED_OPERATION_OWNER_TENANT_KEY') === 'iSkq6G'
    && !!env.get('VIVA_SERVICE_USERNAME') && !!env.get('VIVA_SERVICE_PASSWORD');
  return { req: msg.req, res: msg.res, statusCode: ok ? 200 : 503,
    headers: { 'Cache-Control': 'no-store' }, payload: { zavidovoPaymentVersion: ok ? 1 : null } };
}

export const openingHelpers = [zavidovoPeriod, zavidovoCourt, zavidovoOpeningAmount,
  openingSlot, openingInvoice, openingBooking].map(fn => fn.toString()).join('\n');
