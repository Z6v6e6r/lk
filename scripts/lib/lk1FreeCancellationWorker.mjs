import { lk1FreeBegin, lk1FreeStep, lk1FreeJobKey, lk1FreeSame, lk1FreeBinding,
  lk1FreeNativeOperation } from './lk1FreeCancellation.mjs';

// The hung-claim reconciler releases the local claim, without proving a Viva
// cancellation or a visit return. Leave both the job and its lock for review.
function releasedBeforeBooking(job, op) {
  const b = job.binding;
  if (job.mode !== 'SEAT_ONLY' || job.method !== 'NONE' || job.phase !== 'QUEUED'
    || b.bookingId !== null || job.reservationKey !== null || !job.requestId
    || job.tenantKey !== b.tenantKey || job._id !== lk1FreeJobKey(b, job.requestId)
    || op?.state !== 'RELEASED' || op.releaseReason !== 'RECONCILE_HUNG_DAILY_CLAIM'
    || op.reconciliation?.source !== 'hung_claim_reconciler'
    || op.reconciliation.decision !== 'SAFE_TO_RELEASE' || op.reconciliation.observedState !== 'PREPARED'
    || op.reconciliation.reconciledAt !== op.releasedAt || op.updatedAt !== op.releasedAt
    || !Number.isFinite(Date.parse(op.releasedAt)) || !op.lk1 || !lk1FreeSame(b, lk1FreeBinding(op))) return false;
  const dispatch = ['bookingId', 'upstreamBookingId', 'acceptedAt', 'visitJob', 'transactionId',
    'transactionAttemptedAt', 'transactionIntent', 'checkout', 'bookingAttemptedAt', 'createAttemptedAt'];
  return dispatch.every(key => op[key] == null && op.lk1[key] == null)
    && lk1FreeNativeOperation({ ...op, bookingId: 'unbound-reconciled-claim' });
}

export async function runLk1FreeCancellationJob({ job, operations, provider,
  shouldStop = () => false, now = () => new Date().toISOString(), isDatabaseFailure = () => false }) {
  if (shouldStop()) return { state: 'STOPPED' };
  if (job?.kind !== 'LK1_FREE_CANCEL_JOB_V1' || !job.binding) return { state: 'INVALID_JOB' };
  const begun = lk1FreeBegin({ tenantKey: job.tenantKey, actorClientId: job.binding.actorClientId,
    bookingId: job.binding.bookingId, verifyOnly: true, job });
  let effect = begun.effect;
  for (let hop = 0; hop < 100; hop++) {
    if (shouldStop()) return { state: 'STOPPED' };
    if (effect.kind === 'reply') return { state: effect.payload.state, reason: effect.payload.details?.code };
    let input;
    try {
      if (effect.kind === 'find') input = { payload: await operations.find(effect.query).limit(1001).toArray() };
      else if (effect.kind === 'update') input = { payload: await operations.updateOne(effect.query, effect.change, effect.options) };
      else if (effect.kind === 'http') input = await provider.request(effect, shouldStop);
      else return { state: 'INVALID_EFFECT' };
    } catch (error) {
      if (['find', 'update'].includes(effect.kind) && isDatabaseFailure(error)) throw error;
      input = { error: true };
    }
    if (shouldStop()) return { state: 'STOPPED' };
    if (hop === 0 && effect.kind === 'find' && Array.isArray(input.payload) && input.payload.length === 1
      && releasedBeforeBooking(job, input.payload[0])) {
      return { state: 'PRECHECK_REQUIRED', reason: 'LK1_SEAT_RECONCILED_WITHOUT_BOOKING' };
    }
    effect = lk1FreeStep(begun.state, input, now());
  }
  return { state: 'PENDING_CONFIRMATION', reason: 'LK1_FREE_CANCEL_HOP_LIMIT' };
}

export function createLk1FreeCancellationProvider({ token, fetchImpl = fetch,
  baseUrl = 'https://api.vivacrm.ru' }) {
  const base = new URL(baseUrl);
  if (base.href !== 'https://api.vivacrm.ru/' && !(base.protocol === 'http:'
    && ['127.0.0.1', '[::1]'].includes(base.hostname) && base.pathname === '/' && !base.search && !base.hash)) throw Error('VIVA_ORIGIN_INVALID');
  return { async request(effect, shouldStop = () => false) {
    if (!['GET', 'PUT'].includes(effect.method) || !effect.path.startsWith('/api/v1/')) throw Error('VIVA_REQUEST_INVALID');
    const credential = await token();
    if (!credential || /[\r\n]/.test(credential)) throw Error('VIVA_TOKEN_UNAVAILABLE');
    if (shouldStop()) return { error: true };
    const r = await fetchImpl(new URL(effect.path, base), { method: effect.method, redirect: 'error',
      signal: AbortSignal.timeout(15000), headers: { Authorization: `Bearer ${credential}`,
        Accept: 'application/json', 'Content-Type': 'application/json' },
      ...(effect.body ? { body: JSON.stringify(effect.body) } : {}) });
    if (r.status === 401) token.invalidate?.();
    let payload; try { payload = await r.json(); } catch { payload = null; }
    return { status: r.status, payload };
  } };
}
