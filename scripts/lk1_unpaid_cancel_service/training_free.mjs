// Compiled into the 147 TRAINING bundle with the gateway's pre-dispatch proof.
// Only a read-only disposition. No job completion, lock transfer or provider call.
export async function trainingReconciledSeat(job, operations, observed, {
  lk1FreeBinding, lk1FreeJobKey, lk1FreeLockKey, lk1FreeNativeOperation,
  lk1PreDispatchAt, lk1PreDispatchReleaseId, isDeepStrictEqual,
}) {
  const b = job?.binding;
  const only = (row, keys) => row && Object.keys(row).every(k => keys.split(' ').includes(k));
  if (job?.kind !== 'LK1_FREE_CANCEL_JOB_V1' || job.mode !== 'SEAT_ONLY'
    || job.method !== 'NONE' || job.phase !== 'QUEUED' || job.reservationKey !== null
    || !only(job, '_id kind binding phase method mode tenantKey clientSubscriptionId requestId reservationKey durableReadbacks createdAt updatedAt')
    || typeof job.requestId !== 'string' || !/^[A-Za-z0-9._:-]{8,200}$/.test(job.requestId)
    || !lk1PreDispatchAt(job.createdAt) || job.updatedAt !== job.createdAt
    || !Number.isSafeInteger(job.durableReadbacks) || job.durableReadbacks < 1
    || b?.bookingId !== null || job.tenantKey !== b.tenantKey
    || typeof b.clientSubscriptionId !== 'string' || job.clientSubscriptionId !== b.clientSubscriptionId.toLowerCase()
    || job._id !== lk1FreeJobKey(b, job.requestId) || !Array.isArray(observed) || observed.length !== 1) return false;

  const op = observed[0];
  const conflict = op?.previousFailure;
  const previousRefusal = only(conflict, 'statusCode rawCode message')
    && conflict.statusCode === 409 && conflict.rawCode === 'CONFLICT'
    && lk1PreDispatchAt(op.previousFailureAt) && op.createdAt <= op.previousFailureAt
    && op.previousFailureAt <= op.reclaimedAt && op.reclaimedAt === op.reconciliation?.observedUpdatedAt
    && op.attempts === 2 && op.reclaimCount === 1;
  if (op?.category !== 'group_training' || !op.lk1 || !isDeepStrictEqual(b, lk1FreeBinding(op))
    || !only(op, '_id actorClientId attempts category clientSubscriptionId createdAt exerciseId lk1 operationId previousFailure previousFailureAt reclaimCount reclaimedAt reconciliation releaseReason releasedAt serviceDate state tenantKey updatedAt')
    || !only(op.lk1, 'dailyVisitPolicyVersion decision fingerprint purchaseDate rule target')
    || !only(op.reconciliation, 'decision observedState observedUpdatedAt reconciledAt source')
    || !previousRefusal
    || !lk1PreDispatchAt(op.createdAt) || op.createdAt > job.createdAt || job.createdAt >= op.releasedAt
    || op.createdAt > op.reconciliation.observedUpdatedAt
    || lk1PreDispatchReleaseId(op) !== 'reconciled-prepared:' + op.operationId
    || !lk1FreeNativeOperation({ ...op, bookingId: 'unbound-refusal' })) return false;

  const lock = { _id: lk1FreeLockKey(b), kind: 'LK1_FREE_CANCEL_LOCK_V1',
    tenantKey: b.tenantKey, ownerJobKey: job._id };
  const guard = { _id: 'lk1-daily-visit:' + JSON.stringify([b.tenantKey, job.clientSubscriptionId, b.serviceDate]),
    kind: 'LK1_DAILY_VISIT_V1', tenantKey: b.tenantKey, clientSubscriptionId: job.clientSubscriptionId,
    serviceDate: b.serviceDate, ownerOperationKey: op._id, ownerOperationId: op.operationId };
  const expected = [job, op, lock, guard];
  for (let pass = 0; pass < 2; pass++) {
    const rows = await operations.find({ _id: { $in: expected.map(row => row._id) } },
      { readConcern: { level: 'majority' }, readPreference: 'primary', maxTimeMS: 5000 }).limit(5).toArray();
    if (rows.length !== 4 || !expected.every(row => rows.some(actual => isDeepStrictEqual(actual, row)))) return false;
  }
  return true;
}
