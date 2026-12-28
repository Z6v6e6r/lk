import { isDeepStrictEqual } from 'node:util';
import { gameCancellationBegin, gameCancellationStep } from './gameCancellationReconciliation.mjs';
import { openingSlot } from './zavidovoPayment.mjs';
import { scheduleSlot } from './scheduleCheckout.mjs';
import { zavidovoPeriod, zavidovoCourt } from '../../src/utils/zavidovoBooking.ts';

const studio = '35a83a42-cf68-4c1c-ba1a-7fb5f1c744e9';
const tenant = 'iSkq6G';
const valid = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
const same = (value, ...aliases) => aliases.every(x => x == null || x === value);
const single = (ids, expected) => Array.isArray(ids) && ids.length === 1 && ids[0] === expected;
const past = (stamp, now) => typeof stamp === 'string' && Date.parse(stamp) <= now;

export function zavidovoCandidates(now) {
  // Retain the opening cohort and a rolling window for later full-court sales.
  const day = new Date(now + 3 * 3600000 - 7 * 86400000).toISOString().slice(0, 10);
  return { tenantKey: tenant, 'booking.studioId': studio,
    $or: [{ 'booking.date': { $gte: '2026-12-20', $lt: '2026-12-26' } },
      { 'booking.date': { $gte: day > '2026-12-26' ? day : '2026-12-26' } }],
    'metadata.schedulePaymentVersion': 1, 'settings.payMode': 'self',
    archived: false, status: { $in: ['PAID', 'PAYMENT_PENDING'] } };
}

// Transfers can be off-grid. Validate the original opening price only for
// cancellation reconciliation, keeping checkout on its half-hour grid.
function movedOpeningSlot(g) {
  const b = g.booking;
  if (g.status !== 'PAID' || !g.payment.paid || !Array.isArray(g.audit?.events)) return false;
  const moves = g.audit.events.map(e => e?.payload?.scheduleCorrection).filter(Boolean);
  if (moves.length !== 1) return false;
  const { before, after } = moves[0];
  if (!before || !after || !['roomId', 'timeFromIso', 'timeToIso', 'slotId'].every(k => after[k] === b[k])) return false;

  const day = Date.parse(b.date + 'T00:00:00+03:00');
  const times = [before.timeFromIso, before.timeToIso, after.timeFromIso, after.timeToIso];
  if (!times.every(t => typeof t === 'string' && Number.isFinite(Date.parse(t)) && Date.parse(t) % 60000 === 0)) return false;
  const [oldStart, oldEnd, start, end] = times.map(Date.parse);
  const duration = b.durationMinutes * 60000;
  const inHours = (from, to) => from >= day + 7 * 3600000 && to <= day + 86400000 && to - from === duration;
  if (!inHours(oldStart, oldEnd) || !inHours(start, end) || !zavidovoCourt(b.roomId)
    || b.startTs !== start || b.endTs !== end) return false;

  // Moscow is UTC+3 throughout the opening period. Midnight is the end of day.
  const clock = ts => new Date(ts - day).toISOString().slice(11, 16);
  if (clock(start) !== b.timeFrom || clock(end) !== b.timeTo) return false;
  return openingSlot({ ...g, booking: { ...b, roomId: before.roomId, timeFrom: clock(oldStart),
    timeTo: clock(oldEnd), timeFromIso: before.timeFromIso, timeToIso: before.timeToIso } });
}

function eligible(g) {
  const b = g.booking, p = g.payment, m = g.metadata, actor = g.organizer?.id;
  const seat = b?.bookingIds?.[0], ref = m?.paymentRef;
  if (b?.studioId !== studio || g.tenantKey !== tenant || g.settings?.payMode !== 'self'
    || m?.schedulePaymentVersion !== 1 || m.scheduleTransactionBound !== true || m.source !== 'games_widget'
    || m.splitPayment != null || m.cancellationReconciliation != null || m.cancelledInViva
    || g.archived !== false || g.membershipMutation !== undefined || g.result != null
    || !Number.isSafeInteger(g.revision) || g.revision < 1 || !Number.isFinite(Date.parse(g.updatedAt))
    || ![actor, seat, b.exerciseId, b.roomId, p?.transactionId, ref].every(valid)
    || !same(actor, m.organizerId) || !same(seat, b.bookingId) || !same(b.exerciseId, b.vivaExerciseId, m.vivaExerciseId)
    || ![b.bookingIds, m.bookingIds, p.bookingIds].every(ids => single(ids, seat))
    || g.id !== 'pay_' + ref || p.paymentRef !== ref || !same(ref, g.paymentRef)
    || p.paymentMethod !== 'WIDGET' || !['PAID', 'PAYMENT_PENDING'].includes(g.status)
    || p.paid !== (g.status === 'PAID')) return false;
  const opening = zavidovoPeriod(studio, b.date) === 'opening';
  return g._id === (opening ? 'zav1:' : 'schedule1:') + tenant + ':' + seat
    && ref.startsWith(opening ? 'zav1-' : 'court1-') && (opening ? (openingSlot(g) || movedOpeningSlot(g)) : scheduleSlot(g));
}

function terminal(g, tx, claim, now) {
  const p = g.payment, b = g.booking, seat = b.bookingIds[0], actor = g.organizer.id;
  const product = tx?.products?.[0], leg = tx?.paymentLegs?.[0], due = Math.round(p.amount * 100);
  if (!tx || tx.id !== p.transactionId || !same(tx.id, tx.transactionId, tx.transaction_id)
    || tx.client?.id !== actor || !same(actor, tx.clientId, tx.client.uuid)
    || tx.paymentStudio?.id !== studio || !same(studio, tx.studioId, tx.studio?.id)
    || tx.transactionFormat !== 'BOOKING_PAYMENT_SERVICE' || tx.paymentMethod !== 'WIDGET'
    || !Array.isArray(tx.products) || tx.products.length !== 1 || product?.count !== 1
    || product.type !== 'ADVANCE_SUB_SERVICE' || !single(product.paymentBookingIds, seat)
    || !same(seat, tx.bookingId, tx.clientBookingId, product.bookingId, product.clientBookingId)
    || !same(b.exerciseId, tx.exerciseId, tx.exercise?.id, product.linkedExerciseId, product.originalExerciseId)
    || [tx.paymentBookingIds, tx.bookingIds, product.bookingIds].some(ids => ids != null && !single(ids, seat))
    || !same('RUB', tx.currency, product.currency) || !Number.isSafeInteger(due) || due <= 0
    || tx.sum !== due || product.cost !== due || !same(0, tx.discount, product.discount, tx.deposit)
    || tx.possibleDoublePayment || tx.receiptPending || tx.refundFailedBookingCancelled
    || tx.paidByOtherSaleBookingIds?.length || !Array.isArray(tx.paymentLegs) || tx.appliedPromotions?.length || tx.paymentLegs?.length !== 1
    || leg?.amountKopecks !== due || leg.source !== 'CARD_ONLINE'
    || !same(tx.status, tx.transactionStatus, tx.state, tx.paymentStatus)) return null;
  if (g.status === 'PAYMENT_PENDING') {
    const noMoney = [tx, product, leg, tx.cardPaymentInfo].every(row => row
      && !row.paid && !row.paidAt && !row.settled && !row.paymentDate && !row.settledAt
      && !row.paidAmountMinor && !row.paidAmount && !row.refund && !row.refunded
      && !row.refundedAt && !row.refundDate && !row.refundSum && !row.refundedAmountMinor
      && !row.transactionRefunds?.length && !row.receiptPending && !row.receipts?.length);
    return noMoney && claim == null && !p.paidAt && tx.status === 'UNPAID' && tx.cardPaymentInfo?.status === 'REJECTED'
      && ['EXPIRED', 'CANCELLED'].includes(tx.cardPaymentInfo.declineOutcome)
      && (leg.status == null || ['REJECTED', 'UNPAID', 'CANCELLED'].includes(leg.status))
      && tx.toPay === due && past(tx.paymentDueDate, now) && Array.isArray(tx.receipts)
      && Array.isArray(tx.transactionRefunds) && !tx.transactionRefunds.length ? 'REJECTED' : null;
  }
  const r = tx.transactionRefunds?.[0];
  return claim?._id === 'viva_transaction:' + tx.id && claim.gameId === g.id && claim.clientId === actor
    && claim.transactionId === tx.id && claim.paymentRef === p.paymentRef
    && claim.bookingId === seat && claim.exerciseId === b.exerciseId
    && tx.status === 'REFUND' && tx.cardPaymentInfo?.status === 'CONFIRMED' && past(tx.paymentDate, now)
    && past(tx.refundedAt, now) && Date.parse(tx.refundedAt) >= Date.parse(tx.paymentDate)
    && !tx.cardPaymentInfo.declineOutcome && tx.refundSum === due && Array.isArray(tx.transactionRefunds) && tx.transactionRefunds.length === 1
    && r?.status === 'COMPLETED' && r.refundSum === due && r.totalRefunded === due
    && past(r.refundDate, now) && Date.parse(r.refundDate) >= Date.parse(tx.paymentDate)
    && !r.refundFailedBookingCancelled ? 'REFUND' : null;
}

// Transfers may move the exercise after payment. The immutable claim, seat and
// invoice must still agree. Verify the current court/time against Viva itself.
function sameExercise(g, seat, ex) {
  const b = g.booking, start = Date.parse(seat.exerciseDate), end = Date.parse(seat.exerciseDateTo);
  return ex?.id === b.exerciseId && same(b.exerciseId, ex.exerciseId)
    && ex.studio?.id === studio && same(studio, ex.studioId)
    && valid(seat.room?.id) && ex.room?.id === seat.room.id && same(seat.room.id, seat.roomId, ex.roomId)
    && Date.parse(ex.timeFrom) === start && Date.parse(ex.timeTo) === end
    && end - start === b.durationMinutes * 60000
    && (g.status === 'PAID' || (b.roomId === seat.room.id && Date.parse(b.timeFromIso) === start));
}

export async function syncZavidovoGame(g, { read, findClaim, update, reload, now = Date.now, apply = false }) {
  if (!eligible(g)) return 'excluded';
  const start = now(), iso = () => new Date(now()).toISOString();
  const { state } = gameCancellationBegin({ gameId: g.id, actorClientId: g.organizer.id });
  const step = payload => gameCancellationStep(state, { payload, status: 200 }, iso());
  let effect = step([g]);
  if (effect.kind !== 'http') return 'unverified';
  const seat = await read(effect.path);
  effect = step(seat);
  if (effect.payload?.state === 'ACTIVE' && seat?.isCancelled === false) return 'active';
  const id = g.payment.transactionId;
  if (effect.kind !== 'http' || seat.isCancelled !== true || seat.transactionId !== id
    || !same(id, seat.paymentTransactionId, seat.transaction?.id) || seat.studio?.id !== studio
    || !same(studio, seat.studioId) || seat.clientSubscriptionId || seat.isFamilyBooking
    || seat.refundFailedBookingCancelled || !past(seat.cancelledAt, now())) return 'unverified';
  const tx = await read('/api/v1/transactions/' + id);
  const outcome = terminal(g, tx, await findClaim('viva_transaction:' + id), now());
  if (!outcome || !sameExercise(g, seat, await read('/api/v1/exercises/' + g.booking.exerciseId))) return 'unverified';
  while (effect.kind === 'http') {
    const page = await read(effect.path);
    if (!Array.isArray(page?.content) || page.number !== state.page || !Number.isSafeInteger(page.totalPages)
      || page.totalPages !== Math.ceil(page.totalElements / 200) || page.last !== (page.number + 1 === page.totalPages)
      || page.content.some(r => !r || r.isCancelled !== true || (r.id === seat.id
        && (r.transactionId !== id || r.client?.id !== g.organizer.id)))) return 'unverified';
    effect = step(page);
  }
  if (effect.kind !== 'update' || now() - start > 30000) return 'unverified';
  if (!apply) return outcome;
  const proof = { ...state.proof, paymentOutcome: outcome };
  effect.change.$set['metadata.cancellationReconciliation'] = proof;
  // Match the entire original document, including the roster and payment, as a
  // literal. Never interpret stored participant or metadata keys as operators.
  const filter = { _id: g._id, tenantKey: tenant, id: g.id, revision: g.revision, status: g.status,
    membershipMutation: { $exists: false }, $expr: { $eq: ['$$ROOT', { $literal: g }] } };
  const expected = { ...g, status: 'CANCELLED', archived: true, revision: g.revision + 1,
    updatedAt: effect.change.$set.updatedAt,
    metadata: { ...g.metadata, cancelledInViva: true, cancellationReconciliation: proof } };
  try { await update(filter, effect.change, effect.options); } catch { /* Reconcile an unknown write by reading only. */ }
  return isDeepStrictEqual(await reload(g._id), expected) ? 'synced_' + outcome : 'conflict';
}
