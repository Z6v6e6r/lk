// The transaction and ON_PLACE booking have different owners from the visit.
// Read the private HUB journal through the existing find output. No debit here.
const ctx = msg._splitCtx;
const finish = (visit) => {
  delete msg._visitProof;
  if (visit) msg._visitProof = visit;
  msg._visitReadDone = true;
  msg.headers = {};
  msg.payload = null;
  return [null, null, null, null, msg];
};
if (msg.error || !ctx.hubTenant) return finish();
const key = 'lk1-product:' + JSON.stringify([ctx.hubTenant, ctx.clientId, ctx.reservationId]);
if (ctx.step === 'confirm_visit_booking') {
  const b = msg.payload;
  if (msg.statusCode !== 200 || b?.id !== ctx.bookingId || b.paymentType !== 'ON_PLACE'
    || b.isCancelled !== false || b.cancelled !== false
    || (b.clientId ?? b.client?.id) !== ctx.clientId
    || (b.exerciseId ?? b.exercise?.id) !== ctx.expectedExerciseId) return finish();
  ctx.step = 'read_visit_receipt';
  msg.headers = {};
  msg.payload = { _id: key, operationId: ctx.reservationId, tenantKey: ctx.hubTenant,
    actorClientId: ctx.clientId, exerciseId: ctx.expectedExerciseId, bookingId: ctx.bookingId };
  return [null, msg];
}
const row = Array.isArray(msg.payload) && msg.payload.length === 1 ? msg.payload[0] : null;
const job = row?.lk1?.visitJob;
const receipt = job?.debitReceipt;
if (ctx.step !== 'read_visit_receipt' || row?._id !== key || row.operationId !== ctx.reservationId
  || row.state !== 'CONFIRMED' || row.action !== 'JOIN_GAME' || row.bookingPaymentType !== 'ON_PLACE'
  || row.tenantKey !== ctx.hubTenant || row.actorClientId !== ctx.clientId
  || row.exerciseId !== ctx.expectedExerciseId || row.bookingId !== ctx.bookingId
  || row.lk1?.decision?.subscriptionVisitCount !== 1 || job?.operationKey !== key
  || job.operationId !== row.operationId || job.phase !== 'DEBIT_CONFIRMED' || job.cancellation
  || receipt?.outcome !== 'APPLIED' || job.count !== 1
  || ['tenantKey','actorClientId','exerciseId','bookingId','clientSubscriptionId'].some(k => row[k] !== job[k])) return finish();
try {
  // Replaying the same receipt is a pure validation, including adapter and idempotency key.
  __subscriptionVisitLifecycle.recordVisitOutcome(job, 'DEBIT', receipt, receipt.verifiedAt);
} catch (_) { return finish(); }
return finish({ clientSubscriptionId: job.clientSubscriptionId, count: job.count,
  ...(receipt.paidAt ? {paidAt:receipt.paidAt} : {}) });
