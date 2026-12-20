import { lk1FreeNativeOperation } from '../lib/lk1FreeCancellation.mjs';

// Functions embedded by the pinned graph composer. No imports or ambient credentials.
export function organizerOwner(c, rows) {
  if (c.mode !== 'ORGANIZER_TARGET' || c.initialBookingIds?.length !== 1 || rows?.length !== 1) return null;
  const op = rows[0], count = op?.lk1?.decision?.subscriptionVisitCount;
  if (op?.tenantKey !== 'iSkq6G' || op.category !== 'open_game' || op.state !== 'CONFIRMED'
      || op.actorClientId !== c.targetClientId || op.exerciseId !== c.exerciseId
      || op.bookingId !== c.initialBookingIds[0] || !op.clientSubscriptionId || !op.operationId
      || (op.upstreamBookingId != null && op.upstreamBookingId !== op.bookingId)
      || op.lk1?.visitJob || op.lk1?.transactionIntent || op.lk1?.unpaidCancellation
      || op.lk1?.freeCancellationReturn || op.lk1?.seatRelease || op.managedJoinV2
      || op.transactionId || op.visitJob || op.managedEntitlementOperationId || op.lk2LegacyJoin
      || op.transactionAttemptedAt || op.transactionIntent || op.checkout || op.releaseBookingId) return null;
  const legacy = !op.lk1 && op.planKey === 'friendship' && op.limitMode === 'shared_day'
    && op.upstreamBookingId === op.bookingId && !!op.confirmedAt;
  if (!legacy && !lk1FreeNativeOperation(op)) return null;
  return { bookingId: op.bookingId, operationId: op.operationId, subscription: op.clientSubscriptionId,
    count: legacy ? null : count, product: legacy ? null : op.lk1.rule.productId };
}

export function sameOrganizerOwner(a, b) {
  return !!a && !!b && ['bookingId', 'operationId', 'subscription', 'count', 'product'].every(k => a[k] === b[k]);
}

export function organizerBinding(c) {
  return { _id: c.operationKey, operationId: c.operationId, gameId: c.gameId, exerciseId: c.exerciseId,
    mode: 'ORGANIZER_TARGET', actorClientId: c.actorClientId, targetClientId: c.targetClientId,
    membershipVersion: c.membershipVersion };
}

export function organizerCurrent(c, game) {
  const org = [game?.organizer?.id, game?.organizer?.clientId, game?.metadata?.organizerId].filter(Boolean);
  const event = [game?.booking?.vivaExerciseId, game?.metadata?.vivaExerciseId,
    game?.metadata?.splitPayment?.vivaExerciseId, game?.booking?.exerciseId].filter(Boolean);
  const members = [...(game?.participants || []), ...(game?.waitlist || [])]
    .filter(x => (x.clientId || x.playerId || x.userId || x.id) === c.targetClientId
      && !/CANCEL|DECLIN|FAIL|ERROR|EXPIRE|REFUND|REJECT|VOID|CLOSE|ARCHIVE|LEFT|REMOV/i.test(x.status || ''));
  return game?.id === c.gameId && !game.archived && !/CANCEL|ARCHIVE|REMOV/i.test(game.status || '') && !!game.updatedAt
    && game.updatedAt === c.organizerAdmission?.updatedAt && org.length && org.every(x => x === c.actorClientId)
    && c.actorClientId !== c.targetClientId && event.length && event.every(x => x === c.exerciseId)
    && members.length === 1 && (!members[0].bookingId || members[0].bookingId === c.initialBookingIds[0]);
}

export function organizerPage(page) {
  return Array.isArray(page?.content) && page.content.length < 200 && page.last === true
    && page.totalElements === page.content.length && (page.number ?? 0) === 0
    && !page.next && !page.hasNext && (page.totalPages ?? 1) <= 1
    && page.content.every(x => x && typeof x === 'object' && !Array.isArray(x));
}

export function organizerBooking(row, c, cancelled) {
  const owner = c.organizerAdmission.owner;
  const agrees = (values, id) => values.every(x => x == null || x === id);
  return row?.id === owner.bookingId && agrees([row.bookingId, row.uuid], row.id)
    && (row.client?.id || row.clientId) === c.targetClientId
    && agrees([row.client?.id, row.clientId, row.client?.clientId], c.targetClientId)
    && agrees([row.exercise?.id, row.exerciseId], c.exerciseId)
    && agrees([row.clientSubId, row.subscription?.subscriptionId, row.subscription?.clientSubscriptionId], owner.subscription)
    && row.clientSubscriptionId === owner.subscription && row.paymentType === 'SUBSCRIPTION'
    && row.isCancelled === cancelled && agrees([row.cancelled, row.canceled], cancelled)
    && (cancelled || !(row.cancellationDate || row.cancelledAt || row.canceledAt || row.visitConfirmed))
    && !row.refundFailedBookingCancelled && !row.isFamilyBooking && !row.freeVisitId && !row.groupPayerBookingId;
}

// A legacy BY_VISITS booking has no count. Accept a single visit only if every
// consumption is accounted for by a distinct, paid-by-subscription booking.
export function organizerSnapshot(page, c, after) {
  const owner = c.organizerAdmission.owner;
  if (!organizerPage(page)) return null;
  const matches = page.content.filter(s => s.subscriptionId === owner.subscription);
  if (matches.length !== 1) return null;
  const s = matches[0], bookings = s.bookings;
  if (s.variant !== 'BY_VISITS' || s.status !== 'ACTIVE' || !Array.isArray(bookings)
      || !Number.isSafeInteger(s.visitsTotal) || !Number.isSafeInteger(s.visitsLeft)
      || typeof s.product?.id !== 'string' || !s.product.id || (owner.product && owner.product !== s.product.id)
      || [s.id, s.clientSubscriptionId].some(id => id != null && id !== owner.subscription)
      || s.visitsLeft < 0 || s.visitsLeft > s.visitsTotal
      || [s.clientId, s.client?.id].some(id => id != null && id !== c.targetClientId)) return null;
  const ids = new Set(), other = [];
  let units = 0;
  for (const b of bookings) {
    if (typeof b?.id !== 'string' || !b.id || ids.has(b.id) || !b.exerciseId
        || [b.bookingId, b.uuid].some(v => v != null && v !== b.id)
        || b.paymentType !== 'SUBSCRIPTION'
        || b.clientSubscriptionId !== owner.subscription || b.isCancelled !== false
        || b.cancelled || b.canceled || b.cancelledAt || b.freeVisitId || b.isFamilyBooking || b.groupPayerBookingId
        || (b.client?.id || b.clientId) !== c.targetClientId || b.clientId && b.clientId !== c.targetClientId) return null;
    ids.add(b.id);
    const target = b.id === owner.bookingId, count = target ? owner.count ?? 1 : b.count ?? b.visitsCount ?? b.visitCount ?? 1;
    if (count !== 1
        || [b.count, b.visitsCount, b.visitCount].some(n => n != null && n !== count)) return null;
    units += count;
    if (target) {
      if (after || b.exerciseId !== c.exerciseId || !organizerBooking(b, c, false)) return null;
    } else {
      if (b.exerciseId === c.exerciseId) return null;
      other.push(JSON.stringify([b.id, b.exerciseId, count]));
    }
  }
  if (ids.has(owner.bookingId) === after || s.visitsTotal - s.visitsLeft !== units) return null;
  return { product: s.product.id, total: s.visitsTotal, left: s.visitsLeft, other: JSON.stringify(other.sort()) };
}

export function organizerRouter(c, msg, api) {
  if (c.mode !== 'ORGANIZER_TARGET' || c.operationState !== 'STARTED') return null;
  const { fail, upstream, cancelProbeUrl, cancelUrl, startSubscriptionReadback, startActiveVerification,
    toOperationStart, toLocalApply, resolveOptions, ADMIN_API } = api;
  const owner = c.organizerAdmission?.owner, intent = c.organizerIntent;
  const stop = () => fail(c, 409, 'CONFLICT',
    'Возврат занятия требует сверки. Повторная отмена заблокирована.', 'VISIT_REVIEW_REQUIRED');
  const pending = () => {
    if (c.organizerChecks >= 3) return stop();
    const out = fail(c, 202, 'IN_PROGRESS', 'Проверяем возврат занятия. Повторно отменять запись не нужно.');
    msg.payload.ok = true;
    return out;
  };
  const ok = () => !msg.error && msg.statusCode === 200 && typeof msg.url === 'string'
    && msg.url.startsWith(ADMIN_API + '/') && msg.responseUrl === msg.url;
  if (!owner) {
    // Older operations may already have reached the provider. Never grant them
    // a fresh SERVICE dispatch from retry hydration or from a new client body.
    if (intent || c.step?.startsWith('organizer_')) return stop();
    if (c.step === 'verify_active' && api.responseRows(msg.payload).some(r =>
      (r?.client?.id === c.targetClientId || r?.clientId === c.targetClientId || c.initialBookingIds?.includes(r?.id))
      && (r.paymentType === 'SUBSCRIPTION' || r.clientSubscriptionId))) return stop();
    if (c.step === 'cancel_probe' && (c.clientSubscriptionId || c.requestedRefundMethod === 'SERVICE'
        || msg.payload?.cancellationOptions?.subscription?.available
        || resolveOptions(msg.payload, c.requestedRefundMethod)?.refundMethod === 'SERVICE')) return stop();
    return null;
  }
  const id = owner.bookingId, target = c.targetClientId, count = owner.count ?? 1;
  if (intent && (intent.bookingId !== id || intent.subscription !== owner.subscription || intent.count !== count)) return stop();
  if (!organizerCurrent(c, c.game) || c.initialBookingIds?.length !== 1 || c.initialBookingIds[0] !== id
      || c.localAlreadyApplied || c.rejoinDetected || c.localMutationDisabled
      || c.requestedRefundMethod && c.requestedRefundMethod !== 'SERVICE'
      || c.clientSubscriptionId && c.clientSubscriptionId !== owner.subscription
      || c.subscriptionVisitCount != null && c.subscriptionVisitCount !== count) return stop();
  if (c.step === 'start_verify_active') return startActiveVerification(c);
  if (c.step === 'verify_active' || c.step === 'verify_history') {
    if (!ok() || !organizerPage(msg.payload)) return intent ? pending() : stop();
    const rows = msg.payload.content;
    const matches = rows.filter(r => r.id === id || r.bookingId === id);
    const active = rows.filter(r => r.isCancelled !== true && (r.clientId === target || r.client?.id === target));
    if (intent) {
      if (active.length) return pending();
      if (c.step === 'verify_active') {
        if (matches.length) return pending();
        c.step = 'verify_history';
        return upstream(c, 'GET', ADMIN_API + '/exercises/' + encodeURIComponent(c.exerciseId)
          + '/bookings?showCancelled=true&page=0&size=200');
      }
      if (matches.length !== 1 || !organizerBooking(matches[0], c, true)) return pending();
      return startSubscriptionReadback(c, 'organizer_after');
    }
    if (c.backgroundRetry || c.step !== 'verify_active' || matches.length !== 1 || active.length !== 1
        || active[0] !== matches[0] || !organizerBooking(matches[0], c, false)
        || [matches[0].count, matches[0].visitsCount, matches[0].visitCount].some(n => n != null && n !== count)) return stop();
    c.step = 'organizer_options';
    return upstream(c, 'GET', cancelProbeUrl(c, id, target));
  }
  if (c.step === 'organizer_options') {
    if (!ok() || msg.payload?.cancellationOptions?.subscription?.available !== true
        || msg.payload.bookingId !== id) return stop();
    return startSubscriptionReadback(c, 'organizer_before');
  }
  if (c.step === 'organizer_before' && !intent) {
    const before = ok() && organizerSnapshot(msg.payload, c, false);
    if (!before) return stop();
    c.organizerProposed = { before, count, bookingId: id, subscription: owner.subscription };
    c.step = 'organizer_reserve';
    return toOperationStart(c);
  }
  if (c.step === 'organizer_send' && intent && c.organizerWon === true) {
    delete c.organizerWon;
    if (!(Date.parse(c.organizerLease) > Date.now()) || c.backgroundRetry) return stop();
    c.step = 'organizer_result';
    msg.followRedirects = false;
    return upstream(c, 'PUT', cancelUrl(c, id, target), { refundMethod: 'SERVICE', cancelExercise: false });
  }
  if (c.step === 'organizer_result' && intent) {
    // Even timeout/5xx may hide a completed cancellation.
    delete msg.error;
    return startActiveVerification(c);
  }
  if (c.step === 'organizer_after' && intent) {
    const after = ok() && organizerSnapshot(msg.payload, c, true);
    if (!after || intent.subscription !== owner.subscription || intent.bookingId !== id || intent.count !== count
        || after.product !== intent.before?.product || after.total !== intent.before.total || after.other !== intent.before.other
        || after.left !== intent.before.left + count) return pending();
    c.vivaVerification = 'active_absent_history_cancelled';
    c.vivaVerifiedAt = c.subscriptionReturnVerifiedAt = new Date().toISOString();
    c.subscriptionReturnState = 'RETURN_VERIFIED';
    c.clientSubscriptionId = owner.subscription;
    c.subscriptionVisitCount = count;
    c.subscriptionReturnChecks = [{ bookingId: id, clientSubscriptionId: owner.subscription,
      visitsLeftBefore: intent.before.left, visitsLeftAfter: after.left, expectedReturnCount: count }];
    c.successMessage = c.refundMessage = 'Возврат на абонемент подтверждён.';
    return toLocalApply(c);
  }
  return stop();
}

// Offline only. The caller must separately establish that no provider mutation
// was dispatched for this exact old operation. Never clear a lease or enqueue it.
// A fresh authenticated organizer request must still win the original claim.
export function planLegacyAdmission({ operation: o, game, owners, active, subscriptions, options,
  noDispatch, now }) {
  const reject = () => { throw Error('Legacy removal needs reconciliation'); };
  if (!o?._id || !o.claimToken || !o.membershipVersion || !o.actorClientId || !o.targetClientId
      || o.mode !== 'ORGANIZER_TARGET' || o.state !== 'STARTED' || o.reason !== 'REMOVED_BY_ORGANIZER'
      || o._id !== game?.id + ':' + o.operationId || o.gameId !== game.id || o.vivaTargetMode !== 'BOOKINGS'
      || o.operationId !== ['organizer-leave', o.gameId, o.actorClientId, o.targetClientId, o.membershipVersion].join(':')
      || !Number.isSafeInteger(now) || !(Date.parse(o.claimLeaseUntil) <= now)
      || o.recoveryAttempts !== 20 || o.transitions?.length !== 1 || o.transitions[0].state !== 'STARTED'
      || o.subscriptionReturnChecks?.length !== 0 || o.subscriptionReturnState || o.subscriptionVisitCount
      || o.clientSubscriptionId || o.vivaVerifiedAt || o.vivaVerification || o.organizerIntent || o.organizerAdmission
      || o.requestedRefundMethod || o.managedSelfLeaveOwner || o.bookingIds?.length !== 1
      || game.membershipMutation?.operationKey !== o._id || game.membershipMutation.kind !== 'LEAVE'
      || game.membershipMutation.targetId !== o.targetClientId) reject();
  const c = { ...o, operationKey: o._id, initialBookingIds: o.bookingIds };
  const owner = organizerOwner(c, owners);
  if (!owner || owner.count !== null || !organizerPage(active) || options?.bookingId !== owner.bookingId
      || options.cancellationOptions?.subscription?.available !== true) reject();
  c.organizerAdmission = { owner, updatedAt: game.updatedAt, discovered: true };
  const rows = active.content.filter(r => r.clientId === o.targetClientId || r.client?.id === o.targetClientId || r.id === owner.bookingId);
  if (!organizerCurrent(c, game) || rows.length !== 1 || !organizerBooking(rows[0], c, false)
      || !organizerSnapshot(subscriptions, c, false)) reject();
  if (noDispatch?.operationKey !== o._id || noDispatch.bookingId !== owner.bookingId
      || noDispatch.claimToken !== o.claimToken || noDispatch.verified !== true) reject();
  return [{ ...organizerBinding(c), state: 'STARTED', claimToken: o.claimToken, claimLeaseUntil: o.claimLeaseUntil,
    recoveryAttempts: o.recoveryAttempts, lastSeenAt: o.lastSeenAt, updatedAt: o.updatedAt, transitions: o.transitions,
    bookingIds: o.bookingIds, organizerIntent: { $exists: false }, organizerAdmission: { $exists: false },
    subscriptionReturnChecks: [], subscriptionReturnState: null, requestedRefundMethod: null, vivaVerifiedAt: null },
  { $set: { organizerAdmission: c.organizerAdmission, organizerChecks: 0 } },
  { upsert: false, writeConcern: { w: 'majority' } }];
}
