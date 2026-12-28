import { buildLk1UnpaidScanQuery, classifyLk1Booking, classifyLk1Transaction,
  eligibleLk1UnpaidOperation, isValidLk1ZonedInstant, reconcileLk1UnpaidBooking
} from './deployed_147/lk1UnpaidBookingCancellation.mjs';

// Compare instants before sort/limit. Keep missing, unzoned and unreadable
// timestamps visible for triage. INTENT recovery must include started events.
export function futureScanQuery(options, at = new Date()) {
  const query = buildLk1UnpaidScanQuery(options);
  if (options.phase !== 'UNCLAIMED') return query;
  const field = '$lk1.target.startsAt';
  const zoned = { $regexMatch: { input: { $cond: [{ $eq: [{ $type: field }, 'string'] }, field, ''] },
    regex: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,9})?(Z|[+-]\\d{2}:\\d{2})$' } };
  const instant = { $convert: { input: field, to: 'date', onError: null, onNull: null } };
  return { ...query, $expr: { $let: { vars: { start: instant },
    in: { $or: [{ $not: [zoned] }, { $eq: ['$$start', null] }, { $gt: ['$$start', at] }] } } } };
}

function refundProof(op, tx, booking, at) {
  const amount = op.lk1.checkout.toPayMinor;
  const product = tx?.products?.[0], refunds = tx?.transactionRefunds;
  const refund = Array.isArray(refunds) && refunds.length === 1 ? refunds[0] : null;
  const target = op.lk1.target;
  if (classifyLk1Transaction(op, tx, at).reason !== 'TRANSACTION_NOT_UNPAID'
    || tx.status !== 'REFUND' || tx.client?.id !== op.actorClientId || tx.id !== op.lk1.transactionId
    || tx.toPay !== amount || tx.refundSum !== amount || tx.possibleDoublePayment !== false
    || !Array.isArray(tx.paidByOtherSaleBookingIds) || tx.paidByOtherSaleBookingIds.length
    || !Array.isArray(tx.notRestoredBookingIds) || tx.notRestoredBookingIds.length
    || tx.processingStatus || !isValidLk1ZonedInstant(tx.paymentDate) || !isValidLk1ZonedInstant(tx.refundedAt)
    || Date.parse(tx.paymentDate) > Date.parse(tx.refundedAt) || Date.parse(tx.refundedAt) > Date.parse(at)
    || refund?.status !== 'COMPLETED' || typeof refund.id !== 'string' || !refund.id.trim()
    || refund.failure || refund.refundFailedBookingCancelled || refund.refundSum !== amount
    || refund.totalRefunded !== amount || !isValidLk1ZonedInstant(refund.refundDate)
    || Date.parse(refund.refundDate) !== Date.parse(tx.refundedAt)
    || product?.id !== op.lk1.transactionIntent.productId || product.refunded !== true
    || product.refundStatus !== 'FULL' || product.linkedExerciseId !== op.exerciseId
    || !Array.isArray(product.paymentBookingIds) || product.paymentBookingIds.length !== 1
    || product.paymentBookingIds[0] !== op.bookingId || !Array.isArray(product.pricingDetails) || product.pricingDetails.length !== 1
    || product.pricingDetails[0]?.clientBookingId !== op.bookingId
    || booking?.paymentType !== 'ONE_TIME' || booking.paymentMethod != null
    || booking.isFamilyBooking || booking.isCancelled !== true || !booking.cancellationDate
    || booking.id !== op.bookingId || booking.client?.id !== op.actorClientId
    || booking.__lk1ScopedExerciseId !== op.exerciseId || booking.transactionId !== tx.id
    || booking.amountDue != null || !isValidLk1ZonedInstant(booking.exerciseDate)
    || Date.parse(booking.exerciseDate) !== Date.parse(target.startsAt)
    || classifyLk1Booking(op, booking, 'ONE_TIME').reason !== 'CANCELLED') return null;
  return { schemaVersion: 1, proofId: op.operationId, bookingId: op.bookingId, transactionId: tx.id,
    amountMinor: amount, bookingState: 'CANCELLED', transactionState: 'REFUND', refundId: refund.id,
    refundMinor: refund.refundSum, refundStatus: refund.status, refundedAt: tx.refundedAt };
}

async function releaseRefund({ op, provider, operations, mode, shouldStop, now, cohortFrom }, tx) {
  const unsafe = { state: 'PRECHECK_REQUIRED', reason: 'REFUND_UNVERIFIED' };
  const l = op.lk1;
  if (op.activationState === 'PENDING' || op.tournamentAbort !== undefined
    || ['visitJob', 'createAttemptedAt', 'bookingAttemptedAt', 'transactionAttemptedAt', 'transactionId',
      'transactionIntent', 'checkout', 'managedSubscriptionInstanceId', 'managedEntitlementOperationId',
      'managedJoinV2', 'lk2LegacyJoin'].some(key => op[key] != null)
    || l.unpaidCancellation !== undefined || l.cancelledAllowanceRelease || l.freeCancellationReturn
    || l.seatRelease || op.releaseReason || op.releasedAt || l.decision.gameMinutes?.freeMinutes
    || l.decision.courtMinutes?.freeMinutes || !isValidLk1ZonedInstant(op.updatedAt)
    || op.serviceDate !== l.target.startsAt.slice(0, 10)
    || !/^lk-subscription-[a-z0-9]+(:rejoin:[1-9]\d{0,2})?$/.test(op.operationId)) return unsafe;
  const previous = op.operationId.match(/^(.+):rejoin:(\d+)$/);
  if (previous && (op.rejoinPredecessor?.rootOperationId !== previous[1]
    || op.rejoinPredecessor.operationId !== (previous[2] === '1' ? previous[1]
      : previous[1] + ':rejoin:' + (Number(previous[2]) - 1)))) return unsafe;
  const proof = refundProof(op, tx, await provider.readBooking(op), now());
  if (!proof) return unsafe;
  if (shouldStop()) return { state: 'STOPPED' };
  if (mode === 'SHADOW') return { state: 'WOULD_RELEASE_REFUNDED' };
  if (mode !== 'ENFORCE_NEW') return unsafe;
  const fresh = await provider.readTransaction(op);
  if (shouldStop()) return { state: 'STOPPED' };
  const booking = await provider.readBooking(op);
  if (shouldStop()) return { state: 'STOPPED' };
  const at = now();
  if (eligibleLk1UnpaidOperation(op, cohortFrom, at).reason !== 'ELIGIBLE'
    || JSON.stringify(refundProof(op, fresh, booking, at)) !== JSON.stringify(proof)) return unsafe;
  const ack = await operations.updateOne({ _id: op._id, state: 'CONFIRMED',
    $expr: { $eq: ['$$ROOT', { $literal: op }] } }, { $set: {
    state: 'RELEASED', releaseReason: 'CANCELLED_REFUNDED_BOOKING', releasedAt: at, updatedAt: at,
    'lk1.cancelledAllowanceRelease': { ...proof, verifiedAt: at },
  } }, { writeConcern: { w: 'majority', j: true } });
  return { state: ack?.acknowledged && ack.matchedCount === 1 && ack.modifiedCount === 1
    ? 'RELEASED_REFUNDED' : 'RETRY_STORE' };
}

// Observe the original reads without caching any response across the INTENT.
// Leave all payment rechecks and the one-attempt command in the locked worker.
export async function visitFuture(options, observe = () => {}) {
  const { op, provider, now = () => new Date().toISOString(), shouldStop = () => false } = options;
  if (op.lk1?.unpaidCancellation || !['SHADOW', 'ENFORCE_NEW'].includes(options.mode)) {
    return reconcileLk1UnpaidBooking(options);
  }
  let first, seenBooking = false, paidElsewhere = false;
  const wrapped = {
    readTransaction: async row => {
      const tx = await provider.readTransaction(row);
      first ??= tx;
      return tx;
    },
    readBooking: async row => {
      const booking = await provider.readBooking(row);
      const at = now();
      if (!seenBooking && classifyLk1Transaction(op, first, at).reason === 'DUE'
        && classifyLk1Booking(op, booking).reason === 'ACTIVE' && Date.parse(op.lk1.target.startsAt) > Date.parse(at)) {
        observe(Math.max(Date.parse(first.paymentDueDate) + 60_000, Date.parse(first.createDate) + 26 * 60_000));
      }
      if (!seenBooking && booking?.paymentType === 'ONE_TIME' && booking.isCancelled === false
        && booking.id === op.bookingId && booking.client?.id === op.actorClientId
        && booking.__lk1ScopedExerciseId === op.exerciseId && booking.amountDue?.state === 'PAID'
        && booking.amountDue.dueKopecks === 0 && booking.amountDue.paidKopecks === op.lk1.checkout.toPayMinor
        && typeof booking.transactionId === 'string' && booking.transactionId.trim()
        && booking.transactionId !== op.lk1.transactionId) paidElsewhere = true;
      seenBooking = true;
      return booking;
    },
    readCancelOptions: row => provider.readCancelOptions(row),
    cancelBooking: (row, stop) => provider.cancelBooking(row, stop),
  };
  const result = await reconcileLk1UnpaidBooking({ ...options, provider: wrapped });
  if (paidElsewhere && result.reason === 'BOOKING_BINDING_INVALID') {
    return { state: 'SKIPPED', reason: 'BOOKING_PAID_OTHER_TRANSACTION' };
  }
  if (result.reason === 'TRANSACTION_NOT_UNPAID' && first?.status === 'REFUND' && !shouldStop()) {
    return releaseRefund({ ...options, now, shouldStop }, first);
  }
  return result;
}

export function scanMonitor(clock = Date.now) {
  let pass, previousStart;
  return {
    begin(afterId) {
      if (!pass) pass = { start: clock(), resumed: afterId !== null, pages: 0, rows: 0,
        activeOverdue: 0, oldest: null, cancelled: 0, refunded: 0, unknown: 0, started: 0, paidElsewhere: 0 };
      pass.pages++;
    },
    observe(deadline) {
      pass.activeOverdue++;
      pass.oldest = Math.min(pass.oldest ?? deadline, deadline);
    },
    result(result) {
      pass.rows++;
      if (result.state === 'CANCELLED') pass.cancelled++;
      else if (result.state === 'RELEASED_REFUNDED') pass.refunded++;
      else if (result.reason === 'BOOKING_PAID_OTHER_TRANSACTION') pass.paidElsewhere++;
      else if (result.reason === 'SERVICE_STARTED') pass.started++;
      else if (!(result.state === 'SKIPPED' && ['PAID', 'NOT_DUE'].includes(result.reason))
        && !['RELEASED_CANCELLED', 'WOULD_RELEASE_CANCELLED', 'WOULD_RELEASE_REFUNDED', 'ELIGIBLE'].includes(result.state)) pass.unknown++;
    },
    interrupted() { pass = undefined; previousStart = undefined; },
    report(complete, openIntents, openReviews) {
      const { start, oldest, ...fields } = pass;
      const at = clock(), durationMs = at - start;
      const intervalMs = previousStart === undefined ? null : start - previousStart;
      const partial = !complete || pass.resumed;
      const summary = { state: partial ? 'SCAN_PARTIAL' : 'SCAN_COMPLETE', partial,
        ...fields, openIntents, openReviews, durationMs, intervalMs, oldestOverdueMs: oldest === null ? null : at - oldest,
        slow: Math.max(durationMs, intervalMs ?? 0) > 300_000 };
      if (complete) { previousStart = pass.resumed ? undefined : start; pass = undefined; }
      return summary;
    },
  };
}
