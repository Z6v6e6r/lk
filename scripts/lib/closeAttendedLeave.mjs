import { BSON } from 'mongodb';
import { isDeepStrictEqual as equal } from 'node:util';
import { digest, syncSplitGame } from './splitGameSync.mjs';

const check = ok => { if (!ok) throw Error('ATTENDED_LEAVE_UNVERIFIED'); };
const uuid = v => typeof v === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const one = rows => { check(rows.length === 1); return rows[0]; };

// Same legacy generation as fn_split_leave_retry_hydrate for exactly one
// participant payment, no waitlist, alternate membership IDs or join response.
function generation(payment) {
  const part = value => {
    let h = 2166136261;
    for (let i = 0; i < value.length; i++) h = Math.imul(h ^ value.charCodeAt(i), 16777619);
    return (h >>> 0).toString(36);
  };
  const seed = [payment.bookingId, payment.paymentRef].sort().join('|');
  return part(seed) + part([...seed].reverse().join(''));
}

function originalParticipant(g, op, t, now) {
  const lock = g.membershipMutation;
  const cutoff = now - 86400000;
  check(t.leaveDigest && digest(JSON.stringify([lock, op])) === t.leaveDigest
    && lock.kind === 'LEAVE' && lock.operationKey === op._id && lock.targetId === op.targetClientId
    && op.gameId === t.gameId && op.exerciseId === t.exerciseId && op.mode === 'SELF'
    && op.tenantKey == null && typeof op.targetClientId === 'string' && op.targetClientId
    && op.operationId === `self-leave:${t.gameId}:${op.actorClientId}:${op.membershipVersion}`
    && op._id === `${t.gameId}:${op.operationId}`
    && op.actorClientId === op.targetClientId && op.targetClientId !== g.organizer.id
    && op.source === 'LK' && op.reason === 'PLAYER_LEFT' && op.vivaTargetMode === 'BOOKINGS'
    && op.state === 'STARTED' && op.recoveryAttempts === 20 && op.localApplyAttempts === 0
    && op.transitions.length === 1 && op.transitions[0].state === 'STARTED'
    && op.transitions[0].at === op.createdAt && typeof op.claimToken === 'string' && op.claimToken
    && [lock.startedAt, op.updatedAt, op.lastAttemptAt, op.lastSeenAt, op.claimLeaseUntil]
      .every(value => Date.parse(value) < cutoff)
    && g.booking.endTs < now && !g.metadata.leaveOperations && !g.metadata.joinResponses
    && g.waitlist.length === 0 && !op.subscriptionReturnChecks.length);
  for (const key of ['managedSelfLeaveOwner', 'monetarySelfLeave', 'organizerIntent', 'organizerAdmission',
    'localApplyLeaseUntil', 'bookingDiscovery', 'outcome', 'doneAt', 'lkAppliedAt', 'closedAt']) {
    check(!Object.hasOwn(op, key));
  }
  check([op.vivaVerifiedAt, op.vivaVerification, op.clientSubscriptionId, op.subscriptionReturnState,
    op.subscriptionVisitCount, op.requestedRefundMethod, op.staffActorId].every(v => v == null));
  const player = one(g.participants.filter(p => p.id === op.targetClientId));
  const pay = one(g.metadata.splitPayment.payments.filter(p => p.clientId === op.targetClientId));
  check(player.status === 'CONFIRMED' && !player.membershipId && !player.bookingId && !player.paymentRef
    && g.resultRosterSnapshot.activeRoster.filter(p => (p.clientId || p.id) === player.id).length === 1
    && pay.status === 'PAID' && pay.role === 'PARTICIPANT' && !pay.membershipId
    && !pay.leftAt && !pay.cancelledAt && pay.amount === 0 && pay.amountMinor === 0
    && !pay.transactionId && !pay.paymentUrl && typeof pay.paymentRef === 'string' && pay.paymentRef
    && uuid(pay.bookingId) && equal(pay.bookingIds, [pay.bookingId]) && equal(op.bookingIds, pay.bookingIds)
    && op.membershipVersion === generation(pay));
  return pay;
}

async function attendance(g, op, t, read, now) {
  const pay = originalParticipant(g, op, t, now());
  let seats;
  // Reuse the complete roster, schedule, ownership and payment-link checks.
  const result = await syncSplitGame(g, t, { apply: false, now, read: async path => {
    const response = await read(path);
    if (path.includes('/bookings?')) seats = response.content;
    return response;
  } });
  check(result === 'current');
  const seat = one(seats.filter(s => s.client.id === op.targetClientId));
  check(seat.id === pay.bookingId && seat.isCancelled === false && seat.visitConfirmed === true
    && !seat.cancelled && !seat.canceled && !seat.cancelledAt && !seat.canceledAt && !seat.refundFailedBookingCancelled
    && ![seat.bookingStatus, seat.status, seat.state].some(v => /CANCEL|REFUND/i.test(String(v)))
    && seat.paymentType === 'SUBSCRIPTION' && seat.detailedPaymentType === 'SUBSCRIPTION'
    && uuid(seat.clientSubscriptionId) && uuid(seat.transactionId)
    && Date.parse(seat.createdAt) <= Date.parse(op.createdAt));
  const tx = await read('/api/v1/transactions/' + seat.transactionId);
  check(tx.id === seat.transactionId && tx.client.id === op.targetClientId && tx.status === 'PAID'
    && tx.refundDate == null && tx.refundedAmountMinor == null && !tx.refunded && !tx.refundFailedBookingCancelled
    && tx.refundSum === null && tx.refundedAt === null && equal(tx.transactionRefunds, [])
    && tx.possibleDoublePayment === false && tx.receiptPending === false
    && Date.parse(tx.paymentDate) <= Date.parse(op.createdAt));
  return digest(JSON.stringify([seat.id, seat.client.id, seat.clientSubscriptionId, seat.transactionId, tx.paymentDate]));
}

const cas = doc => ({ _id: doc._id, $expr: { $eq: ['$$ROOT', { $literal: doc }] } });

export async function closeAttendedLeave(t, { client, db, read, now = Date.now, approved, prepare }) {
  const start = now();
  const games = db.collection('lk_games'), operations = db.collection('lk_game_leave_operations');
  const pair = async session => {
    const opts = { session, maxTimeMS: 5000 };
    const game = one(await games.find({ id: t.gameId }, opts).limit(2).toArray());
    const operation = one(await operations.find({ gameId: t.gameId }, opts).limit(2).toArray());
    return { game, operation };
  };
  const original = await pair();
  const { game, operation } = original;
  const bytes = BSON.serialize(original);
  const proof = await attendance(game, operation, t, read, now);
  const plan = digest(JSON.stringify([digest(bytes), proof]));
  if (approved === undefined) return { action: 'would_close_without_removal', plan };
  check(approved === plan);
  await prepare(bytes);
  check(await attendance(game, operation, t, read, now) === proof);
  const at = new Date(now()).toISOString();
  const closure = { state: 'CLOSED_NOT_APPLIED', closedAt: at, updatedAt: at, closureReason: 'ATTENDANCE_CONFIRMED' };
  const transition = { state: closure.state, at, reason: closure.closureReason };
  const expected = {
    game: { ...game, updatedAt: at },
    operation: { ...operation, ...closure, transitions: [...operation.transitions, transition] },
  };
  delete expected.game.membershipMutation;
  delete expected.operation.claimLeaseUntil;
  const session = client.startSession();
  try {
    session.startTransaction({ readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority', j: true },
      readPreference: 'primary', maxCommitTimeMS: 5000 });
    check(equal(await pair(session), original) && now() - start < 30000);
    const opts = { session, upsert: false, maxTimeMS: 5000 };
    const closed = await operations.updateOne(cas(operation), {
      $set: closure, $unset: { claimLeaseUntil: '' }, $push: { transitions: transition },
    }, opts);
    check(closed.modifiedCount === 1);
    const unlocked = await games.updateOne(cas(game), {
      $set: { updatedAt: at }, $unset: { membershipMutation: '' },
    }, opts);
    check(unlocked.modifiedCount === 1 && equal(await pair(session), expected));
    // An ambiguous commit must be resolved by primary readback, never by
    // redispatching a leave, refund or even the transaction body.
    try { await session.commitTransaction(); } catch { /* verify below */ }
  } finally {
    if (session.inTransaction()) await session.abortTransaction();
    await session.endSession();
  }
  check(equal(await pair(), expected));
  return { action: 'closed_without_removal', at };
}
