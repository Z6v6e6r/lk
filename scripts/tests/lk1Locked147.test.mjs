import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { lk1FreeJobKey, lk1FreeBinding, lk1FreeStep } from '../lib/lk1FreeCancellation.mjs';
import { runLk1FreeCancellationJob } from '../lib/lk1FreeCancellationWorker.mjs';
import { readSource } from '../lk1_unpaid_cancel_service/build_bundle.mjs';
import { bindLocked147 } from '../lk1_unpaid_cancel_service/locked_147.mjs';

const now = () => '2099-01-02T03:00:00Z';
const createdAt = '2099-01-02T02:05:00Z';
const cohortFrom = '2099-01-01T00:00:00Z';
const common = { bookingId: 'b', actorClientId: 'a' };
const op = {
  ...common, _id: 'lk1-product:["t","a","o"]', tenantKey: 't', operationId: 'o', exerciseId: 'e',
  clientSubscriptionId: 's', state: 'CONFIRMED', category: 'group_training', createdAt, updatedAt: createdAt,
  serviceDate: '2099-01-03',
  lk1: {
    fingerprint: 'example',
    target: { eventId: 'e', category: 'GROUP_TRAINING', stationId: 'st', startsAt: '2099-01-03T11:00:00Z' },
    decision: { subscriptionVisitCount: 0, benefit: { kind: 'PERCENT_DISCOUNT', finalPriceMinor: 100 } },
    transactionIntent: { ...common, studioId: 'st', productId: 'p', chargeMinor: 100 },
    transactionId: 'tx', transactionAttemptedAt: createdAt,
    checkout: { transactionId: 'tx', toPayMinor: 100, paymentUrl: 'https://example.invalid/' },
  },
};
const tx = { id: 'tx', status: 'UNPAID', createDate: createdAt, paymentDueDate: '2099-01-02T02:30:00Z',
  toPayMinor: 100, clientId: 'a', bookingId: 'b', exerciseId: 'e' };
const bk = { id: 'b', paymentType: 'ON_PLACE', isCancelled: false, clientId: 'a', exerciseId: 'e' };

test('free seat reconciled before booking stays read-only and requires review', async () => {
  const operation = { ...op, bookingId: null, state: 'RELEASED', releasedAt: createdAt,
    releaseReason: 'RECONCILE_HUNG_DAILY_CLAIM',
    reconciliation: { source: 'hung_claim_reconciler', decision: 'SAFE_TO_RELEASE',
      reconciledAt: createdAt, observedState: 'PREPARED' },
    lk1: { target: op.lk1.target, fingerprint: 'fixture', rule: { productId: 'p' },
      decision: { eligible: true, subscriptionVisitCount: 1, benefit: { finalPriceMinor: 0 } } } };
  const binding = lk1FreeBinding(operation);
  const job = { _id: lk1FreeJobKey(binding, 'test'), tenantKey: 't', kind: 'LK1_FREE_CANCEL_JOB_V1',
    mode: 'SEAT_ONLY', method: 'NONE', binding, requestId: 'test', reservationKey: null, phase: 'QUEUED' };
  const calls = [];
  const operations = {
    find(query) {
      calls.push(query);
      return { limit() { return this; }, toArray: async () => [operation] };
    },
    updateOne() { calls.push('write'); },
  };
  const provider = { request() { calls.push('HTTP'); } };
  const check = () => runLk1FreeCancellationJob({ job, operations, provider, now });
  assert.deepEqual(await check(), { state: 'PRECHECK_REQUIRED', reason: 'LK1_SEAT_RECONCILED_WITHOUT_BOOKING' });
  assert.deepEqual(calls, [{ _id: operation._id }]);
  assert.equal(job.phase, 'QUEUED');
  operation.lk1.transactionId = 'payment-evidence';
  assert.equal((await check()).reason, 'LK1_FREE_CANCEL_OPERATION_UNSUPPORTED');
  delete operation.lk1.transactionId;
  job.binding = { ...binding, fingerprint: 'changed' };
  assert.equal((await check()).reason, 'LK1_FREE_CANCEL_OPERATION_UNSUPPORTED');
  assert.equal(calls.length, 3);
});

test('a stale owner prevents takeover until independently resolved', () => {
  const lock = { _id: 'subscription-lock', ownerJobKey: 'prior' };
  const owner = phase => lk1FreeStep({ stage: 'lock_owner', lock, job: { _id: 'next' } },
    { payload: [{ _id: 'prior', phase }] }, createdAt);
  assert.equal(owner('QUEUED').payload.details.code, 'LK1_FREE_CANCEL_OTHER_RETURN_PENDING');
  const next = owner('DECLINED');
  assert.equal(next.kind, 'update');
  assert.deepEqual(next.query, { _id: lock._id, ownerJobKey: 'prior' });
  assert.equal(next.change.$set.ownerJobKey, 'next');
});

const profile = new URL('../lk1_unpaid_cancel_service/deployed_147/', import.meta.url);
test('locked profile refuses unexpected changes before binding', () => {
  const files = JSON.parse(readFileSync(new URL('reference.json', profile))).files;
  assert.throws(() => bindLocked147(new Map(), files), /LOCKED_147_SOURCE_DRIFT/);
});

test('147 checks the original payment after the final options read and before the PUT', async () => {
  const files = JSON.parse(readFileSync(new URL('reference.json', profile))).files;
  const payload = new Map();
  for (const file of Object.keys(files)) {
    const bytes = readSource(file, true);
    files[file] = createHash('sha256').update(bytes).digest('hex');
    payload.set(file, bytes);
  }
  const worker = 'lib/lk1UnpaidBookingCancellation.mjs';
  const altered = new Map(payload);
  altered.set(worker, Buffer.from('drift'));
  assert.throws(() => bindLocked147(altered, files), /LOCKED_147_BYTES_DRIFT/);
  bindLocked147(payload, files);
  const { reconcileLk1UnpaidBooking } = await import('data:text/javascript;base64,' + payload.get(worker).toString('base64'));
  for (const paidAt of [1, 2, 3, 4, Infinity]) {
    let reads = 0, puts = 0;
    const provider = {
      readTransaction: async () => ({ ...tx, status: ++reads >= paidAt ? 'PAID' : 'UNPAID' }),
      readBooking: async () => ({ ...bk, isCancelled: puts > 0 }),
      readCancelOptions: async () => ({ bookingId: op.bookingId, cancellationOptions: { cancellationOnly: { available: true } } }),
      cancelBooking: async () => { puts++; return { status: 200 }; },
    };
    const operations = { updateOne: async () => ({ acknowledged: true, matchedCount: 1, modifiedCount: 1 }) };
    const result = await reconcileLk1UnpaidBooking({ op: structuredClone(op), operations, provider,
      now, cohortFrom, mode: 'ENFORCE_NEW' });
    assert.equal(puts, paidAt <= 3 ? 0 : 1);
    assert.equal(result.state, paidAt === 1 ? 'SKIPPED' : paidAt === Infinity ? 'CANCELLED' : 'REVIEW');
    if (paidAt !== Infinity) assert.equal(result.reason, 'PAID');
  }
});
