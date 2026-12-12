import { randomUUID } from 'node:crypto';
import { lk1FreeBinding, lk1FreeBooking, lk1FreeLockKey, lk1FreeServiceDate, lk1FreeSubscription } from './lk1FreeCancellation.mjs';

// LK1 money bookings are Viva ON_PLACE carriers, but only a durable LK1 SMS
// checkout can make one eligible for automatic unpaid cancellation.
const text = value => typeof value === 'string' ? value.trim() : '';
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const same = (values, expected) => values.filter(value => value !== undefined && value !== null && value !== '')
  .every(value => text(record(value) ? value.id : value) === expected);
const iso = value => {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.\d{1,9})?(Z|[+-]\d\d:\d\d)$/.exec(value);
  if (!match) return null;
  const [, year, month, day, hour, minute, second, zone] = match;
  const calendar = new Date(Date.UTC(+year, +month - 1, +day));
  if (calendar.getUTCFullYear() !== +year || calendar.getUTCMonth() !== +month - 1
    || calendar.getUTCDate() !== +day || +hour > 23 || +minute > 59 || +second > 59
    || (zone !== 'Z' && (+zone.slice(1, 3) > 23 || +zone.slice(4) > 59))) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
};
export const isValidLk1ZonedInstant = value => iso(value) !== null;
const nowIso = () => new Date().toISOString();
const writeOptions = { writeConcern: { w: 'majority', j: true } };

export function buildLk1UnpaidScanQuery({ tenantKey, cohortFrom, afterId = null, phase = 'ALL' }) {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(tenantKey || '') || iso(cohortFrom) === null) {
    throw new Error('COHORT_OR_TENANT_INVALID');
  }
  if (!['ALL', 'INTENT', 'UNCLAIMED'].includes(phase)) throw new Error('SCAN_PHASE_INVALID');
  return { tenantKey, state: 'CONFIRMED', createdAt: { $gte: new Date(cohortFrom).toISOString() },
    category: { $in: ['group_training', 'tournament'] },
    'lk1.checkout.toPayMinor': { $gt: 0 },
    $and: [{ $or: [
      { 'lk1.decision.subscriptionVisitCount': 0 },
      { 'lk1.rule.productId': '0812fb95-970a-43ad-8475-eb3c1f48f5dd',
        'lk1.decision.subscriptionVisitCount': 1,
        'lk1.decision.benefit.kind': 'PARTIAL_PRICE_PERCENT_DISCOUNT' },
    ] }],
    ...(afterId ? { _id: { $gt: afterId } } : {}),
    ...(phase === 'INTENT' ? { 'lk1.unpaidCancellation.phase': 'INTENT' }
      : phase === 'UNCLAIMED' ? { 'lk1.unpaidCancellation': { $exists: false } }
        : { $or: [{ 'lk1.unpaidCancellation': { $exists: false } },
          { 'lk1.unpaidCancellation.phase': 'INTENT' }] }),
  };
}

export function eligibleLk1UnpaidOperation(op, cohortFrom, now = nowIso(), allowStarted = false) {
  const cutoff = iso(cohortFrom), current = iso(now);
  if (cutoff === null || current === null) return { reason: 'CONFIG_INVALID' };
  if (!record(op) || op.state !== 'CONFIRMED' || !['group_training', 'tournament'].includes(op.category)) {
    return { reason: 'OUT_OF_SCOPE' };
  }
  // The live durable operation does not store an action. If an action alias is
  // present, it still has to agree with the category and target binding below.
  const expectedAction = op.category === 'group_training' ? 'BOOK_GROUP_TRAINING' : 'BOOK_TOURNAMENT';
  if ((op.action && op.action !== expectedAction)
    || (op.managedAction && op.managedAction !== expectedAction)) return { reason: 'OUT_OF_SCOPE' };
  if (iso(op.createdAt) === null || iso(op.createdAt) < cutoff) return { reason: 'BEFORE_COHORT' };
  const lk1 = op.lk1, intent = lk1?.transactionIntent, checkout = lk1?.checkout;
  if (!text(op.tenantKey) || !text(op.actorClientId) || !text(op.operationId)
    || op._id !== `lk1-product:${JSON.stringify([op.tenantKey, op.actorClientId, op.operationId])}`
    || !text(op.bookingId) || !text(op.exerciseId) || !text(op.clientSubscriptionId)
    || (op.upstreamBookingId && op.upstreamBookingId !== op.bookingId)
    || !text(lk1?.fingerprint) || lk1?.target?.eventId !== op.exerciseId
    || lk1?.target?.category !== (op.category === 'group_training' ? 'GROUP_TRAINING' : 'TOURNAMENT')
    || iso(lk1?.target?.startsAt) === null || (!allowStarted && iso(lk1.target.startsAt) <= current)
    || (!isOrbitVisitWithSurcharge(op)
      && (lk1?.decision?.subscriptionVisitCount !== 0 || lk1?.decision?.benefit?.kind !== 'PERCENT_DISCOUNT'))
    || lk1?.visitJob || !record(intent) || !record(checkout)
    || !text(lk1.transactionId) || checkout.transactionId !== lk1.transactionId
    || !text(lk1.transactionAttemptedAt) || !Number.isSafeInteger(checkout.toPayMinor)
    || checkout.toPayMinor <= 0 || checkout.toPayMinor !== intent.chargeMinor
    || checkout.toPayMinor !== lk1.decision.benefit.finalPriceMinor
    || intent.bookingId !== op.bookingId || intent.actorClientId !== op.actorClientId
    || intent.studioId !== lk1.target.stationId || !text(intent.productId)
    || !/^https:\/\//.test(text(checkout.paymentUrl))) return { reason: 'BINDING_INVALID' };
  return { reason: 'ELIGIBLE' };
}

// BEGIN Orbit visit-return contract (also embedded in the Node-RED booking writers).
export function isOrbitVisitWithSurcharge(op) {
  const quote = op?.lk1, decision = quote?.decision, visit = decision?.gameMinutes;
  const base = decision?.benefit?.basePriceMinor, duration = quote?.target?.durationMinutes;
  if (!Number.isSafeInteger(base) || base <= 0 || base > 1_000_000
    || base !== quote?.target?.basePriceMinor || !Number.isSafeInteger(duration) || duration <= 0) return false;
  const overageBase = Math.floor(base * visit?.paidOverageMinutes / duration);
  const charge = overageBase - Math.floor(overageBase / 2);
  return quote?.rule?.productId === '0812fb95-970a-43ad-8475-eb3c1f48f5dd'
    && ['group_training', 'tournament'].includes(op.category)
    && decision?.eligible === true && decision.subscriptionVisitCount === 1
    && decision.benefit?.kind === 'PARTIAL_PRICE_PERCENT_DISCOUNT'
    && decision.benefit.currency === 'RUB'
    && visit?.localDate === op.serviceDate && op.serviceDate === lk1FreeServiceDate(quote.target.startsAt)
    && Number.isSafeInteger(visit.freeMinutes) && visit.freeMinutes >= 1 && visit.freeMinutes <= 60
    && Number.isSafeInteger(visit.paidOverageMinutes) && visit.paidOverageMinutes > 0
    && visit.freeMinutes + visit.paidOverageMinutes === quote.target?.durationMinutes
    && visit.discountPercent === 50 && decision.eventDiscountPercent === 50
    && Number.isSafeInteger(charge) && charge > 0
    && decision.benefit.finalPriceMinor === charge && quote.transactionIntent?.discountMinor === base - charge;
}

function validOrbitVisitSnapshot(snapshot, targetPresent) {
  return snapshot?.targetPresent === targetPresent && Number.isSafeInteger(snapshot.left)
    && Number.isSafeInteger(snapshot.total) && snapshot.left >= 0 && snapshot.left <= snapshot.total
    && typeof snapshot.other === 'string';
}

export function lk1OrbitVisitReturnVerified(op) {
  if (!isOrbitVisitWithSurcharge(op) || op.state !== 'RELEASED'
    || op.phase !== 'DONE' || op.releaseReason !== 'LK1_ORBIT_UNPAID_VISIT_RETURN_VERIFIED'
    || op.releaseBookingId !== op.bookingId || !op.releasedBookingIds?.includes(op.bookingId)
    || op.lk1.visitJob || !op.lk1.transactionAttemptedAt) return false;
  const proof = op.lk1.orbitVisitReturn, intent = op.lk1.unpaidCancellation;
  return proof?.schemaVersion === 1 && proof.method === 'SERVICE' && proof.count === 1
    && intent?.phase === 'CANCELLED' && intent.bookingId === op.bookingId
    && /^[a-f0-9-]{36}$/.test(intent.id || '')
    && Number.isFinite(Date.parse(intent.dispatchAt)) && intent.transactionId === op.lk1.checkout?.transactionId
    && intent.visitReturnBaseline != null
    && proof.bookingId === op.bookingId && proof.transactionId === intent.transactionId
    && proof.clientSubscriptionId === op.clientSubscriptionId
    && proof.verifiedAt === op.releasedAt && intent.verifiedAt === op.releasedAt
    && Number.isFinite(Date.parse(proof.verifiedAt))
    && validOrbitVisitSnapshot(proof.before, true) && validOrbitVisitSnapshot(proof.after, false)
    && proof.before.left === intent.visitReturnBaseline.left
    && proof.before.total === intent.visitReturnBaseline.total
    && proof.before.other === intent.visitReturnBaseline.other
    && intent.visitReturnBaseline.targetPresent === true
    && proof.after.left === proof.before.left + 1
    && proof.after.total === proof.before.total && proof.after.other === proof.before.other;
}
// END Orbit visit-return contract

function collectIds(value) {
  if (value === undefined || value === null || value === '') return [];
  if (Array.isArray(value)) return value.flatMap(collectIds);
  if (record(value)) return ['id', 'uuid', 'bookingId', 'clientBookingId'].flatMap(key => collectIds(value[key]));
  return [text(value)];
}

// Extra provider evidence must never make cancellation or release more permissive.
// Self-contained because both Node-RED readers embed the same predicate.
export function unpaidEvidenceConflict(value, checkout, { booking = false, cancellation = false, orbit = false } = {}) {
  const inspect = (v, kind, depth) => {
    if (depth > 4 || !v || typeof v !== 'object' || Array.isArray(v)) return true;
    const card = kind === 'card';
    const allowed = card ? ['NEW', 'UNPAID'] : ['UNPAID'];
    if (cancellation && card) {
      allowed.push('EXPIRED', 'CANCELLED');
      if (['CANCELLED', 'EXPIRED'].includes(v.declineOutcome)) allowed.push('REJECTED');
    }
    const statuses = [v.paymentStatus, v.originalStatus, v.transactionStatus];
    if (kind !== 'booking') statuses.push(v.status, v.state);
    if (statuses.some(status => status != null && !allowed.includes(status))) return true;
    if ((v.transactionId != null && v.transactionId !== checkout?.transactionId)
      || (kind === 'transaction' && v.id != null && v.id !== checkout?.transactionId)
      || (v.currency != null && v.currency !== 'RUB')
      || [v.amountMinor, v.totalAmountMinor, v.toPay, v.toPayMinor].some(n => n != null && n !== checkout?.toPayMinor)
      || [v.paymentLink, v.paymentUrl].some(url => url != null && url !== checkout?.paymentUrl)
      || v.deposit || v.possibleDoublePayment || v.processingStatus != null || v.chargeback
      || v.chargebackAt || v.reversed || v.partiallyPaid || v.refund || v.refunded || v.refundDate
      || v.refundedAt || v.refundStatus || v.partiallyRefunded || v.paid || v.isPaid || v.paymentDate
      || v.paidAt || v.receiptPending || v.paidAmount || v.paidAmountMinor || v.refundAmountMinor
      || v.refundedAmountMinor || v.refundedAmount || v.refundAmount || v.refundSum || v.settledAmountMinor
      || v.settledAmount || (v.transactionRefunds != null && (!Array.isArray(v.transactionRefunds) || v.transactionRefunds.length))) return true;
    if (v.receipts != null && (!Array.isArray(v.receipts) || v.receipts.some(receipt =>
      !orbit || depth !== 0 || receipt?.status !== 'new' || (receipt.type != null && receipt.type !== 'SERVICE_SELL')
        || receipt.paymentStatus != null || receipt.transactionStatus != null || receipt.transaction != null
        || receipt.cardPaymentInfo != null || receipt.cardPaymentStatus != null || receipt.url || receipt.fnNumber
        || receipt.errorCode || receipt.errorText || inspect({ ...receipt, status: 'UNPAID' }, 'draft', 1)
        || receipt.printedAt || receipt.closedAt
        || receipt.fiscalReceiptNumber || receipt.fiscalDocumentNumber || receipt.fiscalDocumentAttribute))) return true;
    return [v.cardPaymentInfo, v.cardPaymentStatus].some(c => c != null && inspect(c, 'card', depth + 1))
      || (v.transaction != null && inspect(v.transaction, 'transaction', depth + 1))
      || [v.products, v.pricingDetails].some(rows => rows != null
        && (!Array.isArray(rows) || rows.some(row => inspect(row, 'line', depth + 1))));
  };
  return inspect(value, booking ? 'booking' : 'transaction', 0);
}

export function classifyLk1Transaction(op, transaction, now = nowIso(), graceMs = 60_000) {
  if (!record(transaction)) return { reason: 'TRANSACTION_UNAVAILABLE' };
  const intent = op.lk1.transactionIntent, expectedId = op.lk1.checkout.transactionId;
  const ids = [transaction.id, transaction.transactionId].filter(value => value !== undefined);
  const amounts = [transaction.toPay, transaction.toPayMinor].filter(value => value !== undefined);
  const statuses = [transaction.status, transaction.state, transaction.paymentStatus, transaction.transactionStatus]
    .filter(value => value !== undefined && value !== null && value !== '').map(value => text(value).toUpperCase());
  const clientIds = [transaction.clientId, transaction.client?.id, transaction.client?.uuid].filter(value => value !== undefined);
  const exerciseIds = [transaction.exerciseId, transaction.exercise?.id].filter(value => value !== undefined);
  const bookingIds = [transaction.bookingId, transaction.bookingIds, transaction.paymentBookingIds,
    ...(Array.isArray(transaction.products) ? transaction.products.flatMap(product => [product.bookingId, product.bookingIds,
      product.paymentBookingIds, product.clientBookingId, ...(Array.isArray(product.pricingDetails)
        ? product.pricingDetails.flatMap(detail => [detail.bookingId, detail.clientBookingId]) : [])]) : [])]
    .flatMap(collectIds);
  if (!ids.length || !same(ids, expectedId) || !amounts.length
    || amounts.some(value => !Number.isSafeInteger(value) || value !== intent.chargeMinor)
    || statuses.length === 0 || new Set(statuses).size !== 1
    || !same(clientIds, op.actorClientId) || !same(bookingIds, op.bookingId)
    || !same(exerciseIds, op.exerciseId)
    || (transaction.currency !== undefined && transaction.currency !== 'RUB')
    || (transaction.products !== undefined && (!Array.isArray(transaction.products) || transaction.products.length !== 1
      || (transaction.products[0].id !== undefined && transaction.products[0].id !== intent.productId)
      || (transaction.products[0].discount !== undefined && transaction.products[0].discount !== intent.discountMinor)))) {
    return { reason: 'TRANSACTION_BINDING_INVALID' };
  }
  const status = statuses[0];
  if (status === 'PAID') return { reason: 'PAID' };
  if (status !== 'UNPAID') return { reason: 'TRANSACTION_NOT_UNPAID' };
  if ([transaction.paymentDate, transaction.paidAt, transaction.refundDate, transaction.refundedAt]
    .some(value => value !== undefined && value !== null && value !== '')) return { reason: 'PAYMENT_OR_REFUND_EVIDENCE' };
  const unsafeCard = [transaction.cardPaymentInfo, transaction.cardPaymentStatus].some(card => {
    if (card?.status === undefined || card.status === null || card.status === '') return false;
    const status = text(card.status).toUpperCase();
    // Viva closes an unpaid card attempt as REJECTED/CANCELLED or
    // REJECTED/EXPIRED. The outcome must belong to this same envelope.
    return !['NEW', 'UNPAID', 'EXPIRED'].includes(status)
      && !(status === 'REJECTED' && ['CANCELLED', 'EXPIRED'].includes(card.declineOutcome));
  });
  if (unsafeCard) {
    return { reason: 'PAYMENT_CARD_STATE_UNSAFE' };
  }
  for (const source of [transaction, transaction.cardPaymentInfo, transaction.cardPaymentStatus]) {
    if (!record(source)) continue;
    if ([source.paymentDate, source.paidAt, source.refundDate, source.refundedAt, source.refund]
      .some(value => value !== undefined && value !== null && value !== '')
      || [source.paidAmountMinor, source.paidAmount, source.refundedAmountMinor]
        .some(value => value !== undefined && value !== null && value !== 0)) {
      return { reason: 'PAYMENT_OR_REFUND_EVIDENCE' };
    }
  }
  if (unpaidEvidenceConflict(transaction, op.lk1.checkout, { cancellation: true, orbit: op.lk1.rule?.productId === '0812fb95-970a-43ad-8475-eb3c1f48f5dd' })
    || (transaction.transaction != null && (transaction.transaction.status !== 'UNPAID'
      || transaction.transaction.id !== expectedId
      || (transaction.transaction.transactionId != null && transaction.transaction.transactionId !== expectedId)))) {
    return { reason: 'PAYMENT_OR_REFUND_EVIDENCE' };
  }
  const due = iso(transaction.paymentDueDate), created = iso(transaction.createDate), current = iso(now);
  if (due === null || created === null || due < created || current === null
    || (transaction.createdAt !== undefined && iso(transaction.createdAt) !== created)
    || !Number.isSafeInteger(graceMs) || graceMs < 60_000) return { reason: 'DEADLINE_INVALID' };
  // The operator-confirmed Viva payment link lives for 25 minutes. The Admin
  // paymentDueDate can be earlier, so require both bounds plus clock slack.
  const earliestCancel = Math.max(due + graceMs, created + 25 * 60_000 + graceMs);
  return current >= earliestCancel ? { reason: 'DUE', deadlineAt: transaction.paymentDueDate }
    : { reason: 'NOT_DUE' };
}

export function classifyLk1Booking(op, booking) {
  if (!record(booking)) return { reason: 'BOOKING_UNAVAILABLE' };
  const ids = [booking.id, booking.bookingId].filter(value => value !== undefined);
  const owners = [booking.clientId, booking.client?.id, booking.client?.clientId].filter(value => value !== undefined);
  const exercises = [booking.exerciseId, booking.exercise?.id].filter(value => value !== undefined);
  // Viva's exercise-scoped bookings list omits exerciseId on each row. The
  // adapter adds this proof only after finding one exact row in that list.
  const scopedExercise = booking.__lk1ScopedExerciseId;
  if (!ids.length || !same(ids, op.bookingId) || !owners.length || !same(owners, op.actorClientId)
    || (exercises.length ? !same(exercises, op.exerciseId) : scopedExercise !== op.exerciseId)
    || booking.isSubscriptionBooking === true || booking.clientSubscriptionId
    || (booking.paymentType !== 'ON_PLACE' && booking.paymentMethod !== 'ON_PLACE')
    || (booking.paymentType !== undefined && booking.paymentType !== 'ON_PLACE')
    || (booking.paymentMethod !== undefined && booking.paymentMethod !== 'ON_PLACE')) return { reason: 'BOOKING_BINDING_INVALID' };
  if (unpaidEvidenceConflict(booking, op.lk1?.checkout, { booking: true }) || booking.cardPaymentInfo || booking.cardPaymentStatus
    || [booking.transactionId, booking.transaction?.id, booking.transaction?.transactionId]
      .some(id => id != null && id !== op.lk1?.checkout?.transactionId)
    || (booking.transaction != null && booking.transaction.status !== 'UNPAID')) {
    return { reason: 'BOOKING_PAYMENT_STATE_UNSAFE' };
  }
  if ((booking.transactionStatus !== undefined && booking.transactionStatus !== null)
    || (booking.paymentStatus !== undefined && booking.paymentStatus !== null)
    || (booking.pendingPayments !== undefined && (!Array.isArray(booking.pendingPayments)
      || booking.pendingPayments.length !== 0))
    || booking.paid === true || booking.paymentDate || booking.paidAt) {
    return { reason: 'BOOKING_PAYMENT_STATE_UNSAFE' };
  }
  const flags = [booking.isCancelled, booking.cancelled, booking.canceled]
    .filter(value => value !== undefined && value !== null);
  if (flags.some(value => typeof value !== 'boolean')) return { reason: 'BOOKING_STATE_INVALID' };
  const statuses = [booking.status, booking.bookingStatus, booking.state]
    .filter(value => value !== undefined && value !== null && value !== '')
    .map(value => text(value).toUpperCase());
  if (statuses.some(value => !['ACTIVE', 'CONFIRMED', 'BOOKED', 'CANCELLED', 'CANCELED'].includes(value))) return { reason: 'BOOKING_STATE_INVALID' };
  const evidence = [...flags, ...statuses.map(value => ['CANCELLED', 'CANCELED'].includes(value))];
  for (const field of ['cancellationDate', 'cancelledAt', 'canceledAt']) {
    if (booking[field] !== undefined && booking[field] !== null && booking[field] !== '') {
      // Admin Viva returns cancellationDate without a timezone. It is only
      // corroborating metadata for an explicit canceled flag, never a deadline.
      const localCancellationDate = field === 'cancellationDate'
        && booking.isCancelled === true && typeof booking[field] === 'string'
        && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?$/.test(booking[field])
        && iso(`${booking[field]}Z`) !== null;
      if (iso(booking[field]) === null && !localCancellationDate) return { reason: 'BOOKING_STATE_INVALID' };
      evidence.push(true);
    }
  }
  if (!evidence.length || new Set(evidence).size !== 1) return { reason: 'BOOKING_STATE_INVALID' };
  return { reason: evidence[0] ? 'CANCELLED' : 'ACTIVE' };
}

const intentQuery = (op, attemptedAt) => ({ _id: op._id, state: 'CONFIRMED', bookingId: op.bookingId,
  'lk1.transactionId': op.lk1.transactionId,
  'lk1.checkout.transactionId': op.lk1.checkout.transactionId,
  'lk1.unpaidCancellation.bookingId': op.bookingId,
  'lk1.unpaidCancellation.transactionId': op.lk1.checkout.transactionId,
  'lk1.unpaidCancellation.phase': 'INTENT', 'lk1.unpaidCancellation.attemptedAt': attemptedAt });
const matched = ack => ack?.acknowledged === true && ack.matchedCount === 1 && ack.modifiedCount === 1;

function cancelledAllowanceProof(op, at) {
  return { schemaVersion: 1, proofId: op.operationId,
    bookingId: op.bookingId, transactionId: op.lk1.checkout.transactionId,
    amountMinor: op.lk1.checkout.toPayMinor, bookingState: 'CANCELLED',
    transactionState: 'UNPAID_EXPIRED', verifiedAt: at };
}

async function releaseConfirmed(op, operations, attemptedAt, now, shouldStop) {
  if (shouldStop()) return { state: 'STOPPED_AFTER_INTENT' };
  const at = now();
  const ack = await operations.updateOne({ ...intentQuery(op, attemptedAt),
    tenantKey: op.tenantKey, actorClientId: op.actorClientId, clientSubscriptionId: op.clientSubscriptionId,
    exerciseId: op.exerciseId, 'lk1.checkout': op.lk1.checkout,
    'lk1.transactionIntent': op.lk1.transactionIntent, 'lk1.decision': op.lk1.decision }, { $set: {
    state: 'RELEASED', releaseReason: 'LK1_UNPAID_CHECKOUT_EXPIRED', releasedAt: at, updatedAt: at,
    'lk1.unpaidCancellation.phase': 'CANCELLED', 'lk1.unpaidCancellation.verifiedAt': at,
    'lk1.cancelledAllowanceRelease': cancelledAllowanceProof(op, at),
  } }, writeOptions);
  return { state: matched(ack) ? 'CANCELLED' : 'RETRY_STORE' };
}

async function markReview(op, operations, attemptedAt, reason, now, shouldStop) {
  if (shouldStop()) return { state: 'STOPPED_AFTER_INTENT' };
  const ack = await operations.updateOne(intentQuery(op, attemptedAt), { $set: {
    'lk1.unpaidCancellation.phase': 'REVIEW', 'lk1.unpaidCancellation.reason': reason,
    updatedAt: now(),
  } }, writeOptions);
  return { state: matched(ack) ? 'REVIEW' : 'RETRY_STORE', reason };
}

function expiredOrbitSurcharge(op, transaction, at) {
  const state = classifyLk1Transaction(op, transaction, at);
  if (state.reason !== 'DUE') return state;
  const card = transaction.cardPaymentInfo, product = transaction.products?.[0];
  const owner = [transaction.clientId, transaction.client?.id, transaction.client?.uuid];
  const competingPayment = ['cardPaymentStatus', 'payments', 'cardPayments', 'paymentAttempts',
    'payment', 'paymentInfo', 'processingStatus', 'acquiringAuthCode', 'acquiringRrnCode']
    .some(field => transaction[field] != null);
  if (!owner.includes(op.actorClientId)
    || transaction.products?.length !== 1 || product?.id !== op.lk1.transactionIntent.productId
    || JSON.stringify(product.paymentBookingIds) !== JSON.stringify([op.bookingId])
    || card?.status !== 'REJECTED' || !['EXPIRED', 'CANCELLED'].includes(card.declineOutcome)
    || competingPayment || transaction.possibleDoublePayment === true || transaction.deposit
    || transaction.receiptPending === true || transaction.paid === true
    || (transaction.transactionRefunds != null
      && (!Array.isArray(transaction.transactionRefunds) || transaction.transactionRefunds.length > 0))
    || transaction.receipts?.some(receipt => receipt?.status !== 'new' || receipt.printedAt
      || receipt.closedAt || receipt.fiscalReceiptNumber || receipt.fiscalDocumentNumber || receipt.fiscalDocumentAttribute)) {
    return { reason: 'ORBIT_SURCHARGE_CLOSURE_UNVERIFIED' };
  }
  return state;
}

function classifyCancellableLk1Transaction(op, transaction, at) {
  return op.lk1.rule?.productId === '0812fb95-970a-43ad-8475-eb3c1f48f5dd'
    ? expiredOrbitSurcharge(op, transaction, at)
    : classifyLk1Transaction(op, transaction, at);
}

async function claimOrbitVisitLock(operations, binding, intentId) {
  const operationKey = binding.operationKey;
  const stillOurs = { _id: operationKey, tenantKey: binding.tenantKey, state: 'CONFIRMED',
    phase: 'ORBIT_VISIT_RETURN_ACTIVE', 'lk1.unpaidCancellation.id': intentId };
  if (!await operations.findOne(stillOurs)) return false;
  const _id = lk1FreeLockKey(binding);
  const identity = { _id, kind: 'LK1_FREE_CANCEL_LOCK_V1', tenantKey: binding.tenantKey };
  const ownership = { ownerJobKey: operationKey, orbitIntentId: intentId };
  const verifyOwnership = async () => {
    if (await operations.findOne(stillOurs)) return Boolean(await operations.findOne({ ...identity, ...ownership }));
    await operations.deleteOne({ ...identity, ...ownership }, writeOptions);
    return false;
  };
  await operations.updateOne({ _id }, { $setOnInsert: { ...identity, ...ownership } },
    { ...writeOptions, upsert: true });
  const lock = await operations.findOne(identity);
  if (!lock || typeof lock.ownerJobKey !== 'string') return false;
  if (lock.ownerJobKey === operationKey && lock.orbitIntentId === intentId) return verifyOwnership();
  if (lock.ownerJobKey !== operationKey) {
    const owner = await operations.findOne({ _id: lock.ownerJobKey, tenantKey: binding.tenantKey });
    if (!owner || !['DONE', 'DECLINED'].includes(owner.phase)) return false;
  }
  if (!await operations.findOne(stillOurs)) return false;
  const ack = await operations.updateOne({ ...identity, ownerJobKey: lock.ownerJobKey,
    orbitIntentId: lock.orbitIntentId ?? { $exists: false } }, { $set: ownership }, writeOptions);
  return matched(ack) && verifyOwnership();
}

function pendingOrbitVisitOperation(operations, op) {
  return operations.findOne({ tenantKey: op.tenantKey, clientSubscriptionId: op.clientSubscriptionId,
    _id: { $ne: op._id }, operationId: { $type: 'string' },
    $or: [{ state: { $nin: ['CONFIRMED', 'RELEASED', 'FAILED'] } },
      { 'lk1.visitJob': { $exists: true },
        'lk1.visitJob.phase': { $nin: ['DEBIT_CONFIRMED', 'RETURN_CONFIRMED', 'DEBIT_REJECTED', 'CANCELLED_BEFORE_DEBIT'] } }],
  });
}

async function yieldOrbitVisitLock(operations, op, intent, binding, now, shouldStop) {
  if (shouldStop()) return { state: 'STOPPED_AFTER_INTENT' };
  const filter = { ...intentQuery(op, intent.attemptedAt), 'lk1.unpaidCancellation.id': intent.id,
    'lk1.unpaidCancellation.dispatchAt': { $exists: false } };
  if (op.phase !== 'ORBIT_VISIT_RETURN_YIELDING') {
    const ack = await operations.updateOne({ ...filter, phase: 'ORBIT_VISIT_RETURN_ACTIVE' },
      { $set: { phase: 'ORBIT_VISIT_RETURN_YIELDING', updatedAt: now() } }, writeOptions);
    if (!matched(ack)) return { state: 'RETRY_STORE' };
  }
  if (shouldStop()) return { state: 'STOPPED_AFTER_INTENT' };
  await operations.deleteOne({ _id: lk1FreeLockKey(binding), kind: 'LK1_FREE_CANCEL_LOCK_V1',
    tenantKey: binding.tenantKey, ownerJobKey: binding.operationKey, orbitIntentId: intent.id }, writeOptions);
  if (shouldStop()) return { state: 'STOPPED_AFTER_INTENT' };
  const ack = await operations.updateOne({ ...filter, phase: 'ORBIT_VISIT_RETURN_YIELDING' },
    { $set: { updatedAt: now() }, $unset: { phase: '', 'lk1.unpaidCancellation': '' } }, writeOptions);
  return { state: matched(ack) ? 'PRECHECK_REQUIRED' : 'RETRY_STORE', reason: 'ORBIT_VISIT_OTHER_OPERATION_PENDING' };
}

async function reconcileOrbitVisitReturn({ op, operations, provider, mode, now, shouldStop }) {
  const binding = lk1FreeBinding(op);
  const checkTransaction = async () => expiredOrbitSurcharge(op, await provider.readTransaction(op), now());
  const checkBooking = async () => {
    const row = await provider.readBooking(op);
    if (row?.paid === true || row?.isPaid === true || row?.paidAt || row?.paymentDate
      || row?.refundedAt || row?.refundDate || row?.paidAmountMinor || row?.refundedAmountMinor) return null;
    return lk1FreeBooking(row, binding);
  };
  const checkVisits = async () => lk1FreeSubscription(await provider.readSubscriptions(op), binding, op.lk1.rule.productId);
  const canCancel = async () => {
    const options = await provider.readCancelOptions(op);
    return options?.bookingId === op.bookingId && options.cancellationOptions?.subscription?.available === true
      && options.cancellationOptions.money?.available !== true
      && options.cancellationOptions.currency?.available !== true && options.cancellationOptions.deposit?.available !== true;
  };

  let intent = op.lk1.unpaidCancellation;
  if (op.phase === 'ORBIT_VISIT_RETURN_YIELDING' && intent?.phase === 'INTENT'
    && intent.bookingId === op.bookingId && intent.transactionId === op.lk1.checkout.transactionId
    && !intent.dispatchAt && /^[a-f0-9-]{36}$/.test(intent.id || '') && iso(intent.attemptedAt) !== null) {
    return yieldOrbitVisitLock(operations, op, intent, binding, now, shouldStop);
  }
  const stopped = { state: intent ? 'STOPPED_AFTER_INTENT' : 'STOPPED' };
  const transaction = await checkTransaction();
  if (shouldStop()) return stopped;
  if (transaction.reason !== 'DUE') {
    if (op.phase === 'ORBIT_VISIT_RETURN_ACTIVE' && intent?.phase === 'INTENT'
      && !intent.dispatchAt && /^[a-f0-9-]{36}$/.test(intent.id || '') && iso(intent.attemptedAt) !== null) {
      return yieldOrbitVisitLock(operations, op, intent, binding, now, shouldStop);
    }
    return { state: 'SKIPPED', reason: transaction.reason };
  }

  if (!intent) {
    if ((await checkBooking())?.cancelled !== false || !await canCancel()) {
      return { state: 'SKIPPED', reason: 'ORBIT_VISIT_RETURN_UNAVAILABLE' };
    }
    if (!validOrbitVisitSnapshot(await checkVisits(), true)) {
      return { state: 'SKIPPED', reason: 'ORBIT_VISIT_BASELINE_UNVERIFIED' };
    }
    if (shouldStop()) return stopped;
    if (await pendingOrbitVisitOperation(operations, op)) {
      return { state: 'PRECHECK_REQUIRED', reason: 'ORBIT_VISIT_OTHER_OPERATION_PENDING' };
    }
    if (shouldStop()) return stopped;
    if (mode === 'SHADOW') return { state: 'ELIGIBLE' };
    if (op.phase !== undefined) return { state: 'PRECHECK_REQUIRED', reason: 'ORBIT_VISIT_OPERATION_PHASE_CONFLICT' };
    const attemptedAt = now();
    intent = { id: randomUUID(), phase: 'INTENT', attemptedAt, deadlineAt: transaction.deadlineAt,
      transactionId: op.lk1.checkout.transactionId, bookingId: op.bookingId };
    const ack = await operations.updateOne({ _id: op._id, state: 'CONFIRMED', bookingId: op.bookingId,
      updatedAt: op.updatedAt, 'lk1.checkout.transactionId': intent.transactionId, lk1: op.lk1,
      phase: { $exists: false }, 'lk1.unpaidCancellation': { $exists: false } }, { $set: {
      phase: 'ORBIT_VISIT_RETURN_ACTIVE', updatedAt: attemptedAt, 'lk1.unpaidCancellation': intent,
    } }, writeOptions);
    if (!matched(ack)) return { state: 'RETRY_STORE' };
  }

  if (intent.bookingId !== op.bookingId || intent.transactionId !== op.lk1.checkout.transactionId
    || !/^[a-f0-9-]{36}$/.test(intent.id || '') || iso(intent.attemptedAt) === null
    || (op.lk1.unpaidCancellation && op.phase !== 'ORBIT_VISIT_RETURN_ACTIVE')) {
    return { state: 'PRECHECK_REQUIRED', reason: 'ORBIT_VISIT_INTENT_UNVERIFIED' };
  }
  if (shouldStop()) return { state: 'STOPPED_AFTER_INTENT' };
  if (!await claimOrbitVisitLock(operations, binding, intent.id)) {
    return { state: 'PRECHECK_REQUIRED', reason: 'ORBIT_SUBSCRIPTION_RETURN_BUSY' };
  }
  if (shouldStop()) return { state: 'STOPPED_AFTER_INTENT' };
  const query = { ...intentQuery(op, intent.attemptedAt), phase: 'ORBIT_VISIT_RETURN_ACTIVE',
    'lk1.unpaidCancellation.id': intent.id,
    tenantKey: op.tenantKey, actorClientId: op.actorClientId, exerciseId: op.exerciseId,
    clientSubscriptionId: op.clientSubscriptionId, 'lk1.decision': op.lk1.decision,
    'lk1.transactionIntent': op.lk1.transactionIntent };

  let before = intent.visitReturnBaseline, dispatchAt = intent.dispatchAt;
  if (!dispatchAt) {
    const active = (await checkBooking())?.cancelled === false;
    before = active ? await checkVisits() : null;
    const available = active && validOrbitVisitSnapshot(before, true) && await canCancel();
    if (shouldStop()) return { state: 'STOPPED_AFTER_INTENT' };
    if (await pendingOrbitVisitOperation(operations, op)) {
      return yieldOrbitVisitLock(operations, op, intent, binding, now, shouldStop);
    }
    const current = await checkTransaction();
    if (shouldStop()) return { state: 'STOPPED_AFTER_INTENT' };
    if (!available || current.reason !== 'DUE' || iso(op.lk1.target.startsAt) <= iso(now())) {
      const ack = await operations.updateOne({ ...query, 'lk1.unpaidCancellation.dispatchAt': { $exists: false } },
        { $set: { phase: 'DECLINED', updatedAt: now(), 'lk1.unpaidCancellation.phase': 'REVIEW',
          'lk1.unpaidCancellation.reason': 'ORBIT_VISIT_PRECHECK_CHANGED' } }, writeOptions);
      return { state: matched(ack) ? 'REVIEW' : 'RETRY_STORE', reason: 'ORBIT_VISIT_PRECHECK_CHANGED' };
    }
    dispatchAt = now();
    const ack = await operations.updateOne({ ...query, 'lk1.unpaidCancellation.dispatchAt': { $exists: false } },
      { $set: { updatedAt: dispatchAt, 'lk1.unpaidCancellation.dispatchAt': dispatchAt,
        'lk1.unpaidCancellation.visitReturnBaseline': before } }, writeOptions);
    if (!matched(ack)) return { state: 'RETRY_STORE' };
    if (shouldStop()) return { state: 'STOPPED_AFTER_INTENT' };
    // Only the winner of the dispatch CAS may send the return command. Recovery reads only.
    try {
      await provider.returnSubscriptionVisit(op, () => shouldStop() || iso(op.lk1.target.startsAt) <= iso(now()));
    } catch { /* Reconcile by reads. */ }
  }

  if (iso(dispatchAt) === null || !validOrbitVisitSnapshot(before, true)) {
    return { state: 'PRECHECK_REQUIRED', reason: 'ORBIT_VISIT_INTENT_UNVERIFIED' };
  }
  if (shouldStop()) return { state: 'STOPPED_AFTER_INTENT' };
  if (!(await checkBooking())?.cancelled) return { state: 'PRECHECK_REQUIRED', reason: 'ORBIT_CANCEL_OUTCOME_PENDING' };
  const after = await checkVisits();
  if (!validOrbitVisitSnapshot(after, false) || after.left !== before.left + 1
    || after.total !== before.total || after.other !== before.other) {
    return { state: 'PRECHECK_REQUIRED', reason: 'ORBIT_VISIT_RETURN_UNVERIFIED' };
  }
  if ((await checkTransaction()).reason !== 'DUE') return { state: 'PRECHECK_REQUIRED', reason: 'ORBIT_SURCHARGE_CLOSURE_CHANGED' };
  if (shouldStop()) return { state: 'STOPPED_AFTER_INTENT' };
  const at = now();
  const proof = { schemaVersion: 1, method: 'SERVICE', count: 1, bookingId: op.bookingId,
    clientSubscriptionId: op.clientSubscriptionId, transactionId: intent.transactionId, before, after, verifiedAt: at };
  const ack = await operations.updateOne({ ...query, 'lk1.unpaidCancellation.dispatchAt': dispatchAt,
    'lk1.unpaidCancellation.visitReturnBaseline': before }, { $set: {
    state: 'RELEASED', phase: 'DONE', releaseReason: 'LK1_ORBIT_UNPAID_VISIT_RETURN_VERIFIED', releasedAt: at, updatedAt: at,
    releaseBookingId: op.bookingId, 'lk1.orbitVisitReturn': proof, 'lk1.unpaidCancellation.phase': 'CANCELLED',
    'lk1.unpaidCancellation.verifiedAt': at,
  }, $addToSet: { releasedBookingIds: op.bookingId } }, writeOptions);
  return { state: matched(ack) ? 'CANCELLED' : 'RETRY_STORE' };
}

// One attempt per operation. The majority-committed INTENT precedes the Viva PUT.
// A crash or unknown PUT response is reconciled by exact readback, never a second PUT.
export async function reconcileLk1UnpaidBooking({ op, operations, provider, cohortFrom,
  mode = 'SHADOW', now = nowIso, shouldStop = () => false }) {
  if (!['SHADOW', 'ENFORCE_NEW'].includes(mode)) return { state: 'OFF' };
  if (shouldStop()) return { state: 'STOPPED' };
  const prior = op?.lk1?.unpaidCancellation;
  const eligible = eligibleLk1UnpaidOperation(op, cohortFrom, now(), prior?.phase === 'INTENT');
  if (eligible.reason !== 'ELIGIBLE') return { state: 'SKIPPED', reason: eligible.reason };
  if (prior && prior.phase !== 'INTENT') return { state: 'SKIPPED', reason: 'ALREADY_HANDLED' };
  if (prior && mode === 'SHADOW') return { state: 'SKIPPED', reason: 'INTENT_REQUIRES_ENFORCE_OR_REVIEW' };
  if (prior && (iso(prior.attemptedAt) === null || prior.bookingId !== op.bookingId
    || prior.transactionId !== op.lk1.checkout.transactionId)) {
    return { state: 'PRECHECK_REQUIRED', reason: 'UNPAID_INTENT_BINDING_UNVERIFIED' };
  }
  if (isOrbitVisitWithSurcharge(op)) {
    return reconcileOrbitVisitReturn({ op, operations, provider, mode, now, shouldStop });
  }
  const tx = classifyCancellableLk1Transaction(op, await provider.readTransaction(op), now());
  if (shouldStop()) return { state: prior ? 'STOPPED_AFTER_INTENT' : 'STOPPED' };
  if (prior) {
    if (tx.reason !== 'DUE') return markReview(op, operations, prior.attemptedAt, tx.reason, now, shouldStop);
    const booking = classifyLk1Booking(op, await provider.readBooking(op));
    if (shouldStop()) return { state: 'STOPPED_AFTER_INTENT' };
    if (booking.reason === 'CANCELLED') {
      const finalTx = classifyCancellableLk1Transaction(op, await provider.readTransaction(op), now());
      if (shouldStop()) return { state: 'STOPPED_AFTER_INTENT' };
      return finalTx.reason === 'DUE'
        ? releaseConfirmed(op, operations, prior.attemptedAt, now, shouldStop)
        : markReview(op, operations, prior.attemptedAt, finalTx.reason, now, shouldStop);
    }
    if (booking.reason === 'ACTIVE') return markReview(op, operations, prior.attemptedAt, 'CANCEL_OUTCOME_UNKNOWN', now, shouldStop);
    return { state: 'PRECHECK_REQUIRED', reason: booking.reason };
  }
  if (tx.reason !== 'DUE') return { state: 'SKIPPED', reason: tx.reason };
  const booking = classifyLk1Booking(op, await provider.readBooking(op));
  if (shouldStop()) return { state: 'STOPPED' };
  if (booking.reason === 'CANCELLED') return releaseAlreadyCancelledLk1Allowance({
    op, operations, provider, cohortFrom, mode, now, shouldStop });
  if (booking.reason !== 'ACTIVE') return { state: 'SKIPPED', reason: booking.reason };
  const options = await provider.readCancelOptions(op);
  if (shouldStop()) return { state: 'STOPPED' };
  if ((options?.bookingId !== undefined && options.bookingId !== op.bookingId)
    || options?.cancellationOptions?.cancellationOnly?.available !== true) {
    return { state: 'SKIPPED', reason: 'CANCELLATION_ONLY_UNAVAILABLE' };
  }
  if (mode === 'SHADOW') return { state: 'ELIGIBLE' };
  if (shouldStop()) return { state: 'STOPPED' };
  const attemptedAt = now();
  const ack = await operations.updateOne({ _id: op._id, state: 'CONFIRMED', bookingId: op.bookingId,
    updatedAt: op.updatedAt, 'lk1.checkout.transactionId': op.lk1.checkout.transactionId,
    'lk1.unpaidCancellation': { $exists: false } }, { $set: {
    updatedAt: attemptedAt, 'lk1.unpaidCancellation': {
      phase: 'INTENT', attemptedAt, deadlineAt: tx.deadlineAt,
      transactionId: op.lk1.checkout.transactionId, bookingId: op.bookingId,
    },
  } }, writeOptions);
  if (!matched(ack)) return { state: 'RETRY_STORE' };
  if (shouldStop()) return { state: 'STOPPED_AFTER_INTENT' };
  // Re-read after the durable intent so a payment arriving during the first probe
  // prevents the provider write. Booking cancellation is a single-attempt command.
  const freshTx = classifyCancellableLk1Transaction(op, await provider.readTransaction(op), now());
  if (shouldStop()) return { state: 'STOPPED_AFTER_INTENT' };
  if (freshTx.reason !== 'DUE') return markReview(op, operations, attemptedAt, freshTx.reason, now, shouldStop);
  const freshBooking = classifyLk1Booking(op, await provider.readBooking(op));
  if (shouldStop()) return { state: 'STOPPED_AFTER_INTENT' };
  if (freshBooking.reason === 'CANCELLED') {
    const finalTx = classifyCancellableLk1Transaction(op, await provider.readTransaction(op), now());
    if (shouldStop()) return { state: 'STOPPED_AFTER_INTENT' };
    return finalTx.reason === 'DUE'
      ? releaseConfirmed(op, operations, attemptedAt, now, shouldStop)
      : markReview(op, operations, attemptedAt, finalTx.reason, now, shouldStop);
  }
  if (freshBooking.reason !== 'ACTIVE') return markReview(op, operations, attemptedAt, freshBooking.reason, now, shouldStop);
  const freshOptions = await provider.readCancelOptions(op);
  if (shouldStop()) return { state: 'STOPPED_AFTER_INTENT' };
  if ((freshOptions?.bookingId !== undefined && freshOptions.bookingId !== op.bookingId)
    || freshOptions?.cancellationOptions?.cancellationOnly?.available !== true) {
    return markReview(op, operations, attemptedAt, 'CANCELLATION_ONLY_UNAVAILABLE', now, shouldStop);
  }
  if (iso(op.lk1.target.startsAt) <= iso(now())) {
    return markReview(op, operations, attemptedAt, 'SERVICE_STARTED', now, shouldStop);
  }
  if (shouldStop()) return { state: 'STOPPED_AFTER_INTENT' };
  try {
    const result = await provider.cancelBooking(op, shouldStop);
    if (result?.stopped) return { state: 'STOPPED_AFTER_INTENT' };
  } catch { /* Readback resolves known success. */ }
  if (shouldStop()) return { state: 'STOPPED_AFTER_INTENT' };
  const after = classifyLk1Booking(op, await provider.readBooking(op));
  if (shouldStop()) return { state: 'STOPPED_AFTER_INTENT' };
  if (after.reason !== 'CANCELLED') return markReview(op, operations, attemptedAt, 'CANCEL_OUTCOME_UNKNOWN', now, shouldStop);
  const finalTx = classifyCancellableLk1Transaction(op, await provider.readTransaction(op), now());
  if (shouldStop()) return { state: 'STOPPED_AFTER_INTENT' };
  if (finalTx.reason !== 'DUE') return markReview(op, operations, attemptedAt, finalTx.reason, now, shouldStop);
  return releaseConfirmed(op, operations, attemptedAt, now, shouldStop);
}

// Reconcile an already cancelled zero-visit booking without another provider
// cancellation, charge, visit adjustment or erasure of its original checkout.
export async function releaseAlreadyCancelledLk1Allowance({ op, operations, provider, cohortFrom,
  mode = 'SHADOW', now = nowIso, shouldStop = () => false, backup = async () => {} }) {
  if (!['SHADOW', 'ENFORCE_NEW'].includes(mode)) return { state: 'OFF' };
  if (shouldStop()) return { state: 'STOPPED' };
  const eligible = eligibleLk1UnpaidOperation(op, cohortFrom, now(), true);
  if (eligible.reason !== 'ELIGIBLE' || isOrbitVisitWithSurcharge(op) || op.lk1?.unpaidCancellation
    || op.lk1?.cancelledAllowanceRelease || !/^\d{4}-\d\d-\d\d$/.test(op.serviceDate || '')
    || op.serviceDate !== op.lk1.target.startsAt.slice(0, 10)
    || iso(op.updatedAt) === null) return { state: 'SKIPPED', reason: 'CANCELLED_RELEASE_BINDING_INVALID' };
  const verify = async () => {
    const tx = classifyCancellableLk1Transaction(op, await provider.readTransaction(op), now());
    if (tx.reason !== 'DUE') return tx.reason;
    const booking = classifyLk1Booking(op, await provider.readBooking(op));
    return booking.reason === 'CANCELLED' ? null : booking.reason;
  };
  const first = await verify();
  if (first) return { state: 'SKIPPED', reason: first };
  if (mode === 'SHADOW') return { state: 'WOULD_RELEASE_CANCELLED' };
  await backup(op);
  if (shouldStop()) return { state: 'STOPPED' };
  const fresh = await verify();
  if (fresh) return { state: 'SKIPPED', reason: fresh };
  if (shouldStop()) return { state: 'STOPPED' };
  const at = now();
  const ack = await operations.updateOne({ _id: op._id, state: 'CONFIRMED', updatedAt: op.updatedAt,
    tenantKey: op.tenantKey, actorClientId: op.actorClientId, operationId: op.operationId,
    clientSubscriptionId: op.clientSubscriptionId, exerciseId: op.exerciseId,
    serviceDate: op.serviceDate, bookingId: op.bookingId, lk1: op.lk1 }, { $set: {
    state: 'RELEASED', releaseReason: 'CANCELLED_UNPAID_BOOKING', releasedAt: at, updatedAt: at,
    'lk1.cancelledAllowanceRelease': cancelledAllowanceProof(op, at),
  } }, writeOptions);
  return { state: matched(ack) ? 'RELEASED_CANCELLED' : 'RETRY_STORE' };
}

export function createLk1VivaCancellationProvider({ token, baseUrl = 'https://api.vivacrm.ru',
  fetchImpl = fetch, timeoutMs = 15000 }) {
  const base = new URL(baseUrl);
  if (!(base.origin === 'https://api.vivacrm.ru'
    || (base.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(base.hostname)))
    || base.pathname !== '/' || base.search || base.hash || base.username || base.password) throw new Error('VIVA_ORIGIN_INVALID');
  async function request(method, path, body, shouldStop) {
    const credential = await token();
    if (!text(credential) || /[\r\n]/.test(credential)) throw new Error('VIVA_TOKEN_UNAVAILABLE');
    if (method === 'PUT' && shouldStop?.()) return { status: 0, stopped: true };
    const response = await fetchImpl(new URL(path, base), { method, redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs), headers: { Authorization: `Bearer ${credential}`, Accept: 'application/json',
        'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    if (response.status === 401) token.invalidate?.();
    let payload;
    try { payload = await response.json(); } catch { payload = null; }
    return { status: response.status, payload };
  }
  const bookingPath = op => `/api/v1/clients/${encodeURIComponent(op.actorClientId)}/bookings/${encodeURIComponent(op.bookingId)}`;
  return {
    async readTransaction(op) {
      const result = await request('GET', `/api/v1/transactions/${encodeURIComponent(op.lk1.checkout.transactionId)}`);
      if (result.status !== 200 || !record(result.payload)) throw new Error('TRANSACTION_READ_UNAVAILABLE');
      return result.payload;
    },
    async readBooking(op) {
      // Client-scoped GET can omit owner/exercise fields. The inclusive exercise
      // list is the authoritative row for exact owner, target and cancel state.
      const rows = [];
      for (let page = 0; page < 10; page += 1) {
        const response = await request('GET', `/api/v1/exercises/${encodeURIComponent(op.exerciseId)}/bookings?showCancelled=true&page=${page}&size=200`);
        const body = response.payload, items = Array.isArray(body) ? body : body?.content;
        if (response.status !== 200 || !Array.isArray(items) || items.length > 200) throw new Error('BOOKING_PAGE_UNAVAILABLE');
        rows.push(...items);
        const last = Array.isArray(body) ? items.length < 200 : body.last;
        if (typeof last !== 'boolean' || (body.totalElements !== undefined && body.totalElements < rows.length)
          || (last && body.totalElements !== undefined && body.totalElements !== rows.length)
          || (!last && items.length !== 200)) throw new Error('BOOKING_PAGE_INCOMPLETE');
        if (!last) continue;
        const exact = rows.filter(row => row?.id === op.bookingId || row?.bookingId === op.bookingId);
        if (exact.length !== 1) throw new Error('BOOKING_NOT_UNIQUELY_FOUND');
        return { ...exact[0], __lk1ScopedExerciseId: op.exerciseId };
      }
      throw new Error('BOOKING_PAGE_LIMIT');
    },
    async readCancelOptions(op) {
      const result = await request('GET', `${bookingPath(op)}/cancel`);
      if (result.status !== 200 || !record(result.payload)) throw new Error('CANCEL_OPTIONS_UNAVAILABLE');
      return result.payload;
    },
    async readSubscriptions(op) {
      const result = await request('GET',
        `/api/v1/clients/${encodeURIComponent(op.actorClientId)}/subscriptions?includeFinished=true&size=200&page=0`);
      if (result.status !== 200 || !(record(result.payload) || Array.isArray(result.payload))) throw new Error('SUBSCRIPTION_READ_UNAVAILABLE');
      return result.payload;
    },
    async returnSubscriptionVisit(op, shouldStop) {
      return request('PUT', `${bookingPath(op)}/cancel`, { refundMethod: 'SERVICE', cancelExercise: false }, shouldStop);
    },
    async cancelBooking(op, shouldStop) {
      return request('PUT', `${bookingPath(op)}/cancel`, { refundMethod: 'NONE', cancelExercise: false }, shouldStop);
    },
  };
}
