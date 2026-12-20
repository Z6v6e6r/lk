import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { paymentBound, composeTraining, inputs, activeRouter } from '../patch_nodered_training_t05.mjs';
import { bindTrainingWorker, trainingFlow, trainingRouter, trainingWarm, trainingReverse } from '../lk1_unpaid_cancel_service/training_t05.mjs';
import { acquireScanLock } from '../lk1_unpaid_cancel_service/training_lock.mjs';
import { sha256 } from '../nodered_reviewed_flow_deploy/runtime_contract.mjs';

const original = { operationKey: 'key', operationId: 'original', actorClientId: 'member',
  tenantKey: 'local', exerciseId: 'class', levelGroupTarget: { typeId: 1, directionId: 2 },
  trainingReceipt: { key: 'key', id: 'original', actor: 'member', exercise: 'class', tenant: 'local',
    type: 1, direction: 2, mode: 'enforce', at: 100 } };

test('T05 payment follows the admitted operation and exact direction only', () => {
  assert.equal(paymentBound(original, 100), true);
  for (const key of Object.keys(original)) assert.equal(paymentBound({ ...original, [key]: null }, 100), false);
  for (const key of Object.keys(original.trainingReceipt)) {
    const trainingReceipt = { ...original.trainingReceipt, [key]: 'other' };
    assert.equal(paymentBound({ ...original, trainingReceipt }, 101), false);
  }
  assert.equal(paymentBound(original, 99), false);
  assert.equal(paymentBound(original, 30100), false);
});
test('T05 rejects unknown inputs and missing worker state', async () => {
  assert.throws(() => composeTraining(Buffer.of(0), Buffer.of(0)), /T05_INPUT_DRIFT/);
  assert.throws(() => bindTrainingWorker(new Map([['lib/lk1LiveGatewayGuard.mjs', '']]), {}), /T05_WORKER_PREIMAGE/);
  await assert.rejects(acquireScanLock('/tmp/foo', '/tmp'), /SCAN_LOCK_CONFIG/);
});
test('T05 exact graph is bound to the receiver and preserves all unrelated nodes',
  { skip: !process.env.T05_BASE || !process.env.T05_DONOR }, () => {
    const base = readFileSync(process.env.T05_BASE);
    const donor = readFileSync(process.env.T05_DONOR);
    const { candidateBytes, contract, warmBytes, switchContract } = composeTraining(base, donor);
    assert.equal(sha256(candidateBytes), trainingFlow);
    const nodes = JSON.parse(candidateBytes);
    const after = nodes.find(n => n.id === activeRouter);
    assert.equal(sha256(after.func), trainingRouter);
    const before = JSON.parse(base), warm = JSON.parse(warmBytes);
    assert.equal(sha256(warmBytes), trainingWarm);
    assert.equal(sha256(JSON.stringify(before, null, 4)), trainingReverse);
    assert.deepEqual(warm.slice(0, before.length), before);
    assert.equal(nodes.length, before.length + 18);
    assert.equal(switchContract.allowedChanges.length, 10);
    assert.deepEqual(switchContract.allowedAdditions, []);
    for (const n of nodes) {
      if (inputs.includes(n.id)) {
        assert.equal(n.wires.flat().filter(id => id === activeRouter).length, 1);
        n.wires = n.wires.map(port => port.map(id => id === activeRouter ? 'lk_subscription_booking_router_20260804' : id));
      }
    }
    assert.deepEqual(nodes, warm);
    assert.equal(after.initialize, '');
    for (const id of [activeRouter, 'lk_level_group_local_v1_router']) {
      const body = nodes.find(n => n.id === id).func;
      assert(body.includes('const trainingStopNew719 = true;'));
      assert(!body.includes("env.get('LK_TRAINING_LEVEL_STOP_NEW')"));
      const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
      assert.doesNotThrow(() => new AsyncFunction('msg', 'global', 'env', 'node', body));
    }
    assert.ok(contract);
    assert.throws(() => composeTraining(base, Buffer.concat([donor, Buffer.of(10)])), /T05_INPUT_DRIFT/);
  });

import { isDeepStrictEqual } from 'node:util';
import { fixture } from './fixtures/lk1FreeCancellationFixtures.mjs';
import { lk1FreeBinding, lk1FreeJobKey, lk1FreeLockKey, lk1FreeNativeOperation, lk1FreeServiceDate } from '../lib/lk1FreeCancellation.mjs';
import { trainingReconciledSeat } from '../lk1_unpaid_cancel_service/training_free.mjs';

const proof = readFileSync(new URL('../nodered_lk1_hub_nodes/daily_visit_pre_dispatch_release.js', import.meta.url), 'utf8')
  .split('const lk1PreDispatchContext =')[0];
const helpers = { lk1FreeBinding, lk1FreeJobKey, lk1FreeLockKey, lk1FreeNativeOperation, isDeepStrictEqual,
  ...new Function('lk1FreeServiceDate', proof + ';return {lk1PreDispatchAt,lk1PreDispatchReleaseId}')(lk1FreeServiceDate) };

function reconciled() {
  const { op } = fixture();
  const releasedAt = '2099-11-11T12:00:00.000Z', reclaimedAt = '2099-11-11T11:15:00.000Z';
  delete op.bookingId;
  Object.assign(op, { category: 'group_training', state: 'RELEASED', releasedAt, updatedAt: releasedAt,
    releaseReason: 'RECONCILE_HUNG_DAILY_CLAIM', attempts: 2, reclaimCount: 1, reclaimedAt,
    previousFailureAt: '2099-11-01T11:01:00.000Z', previousFailure: { statusCode: 409, rawCode: 'CONFLICT' },
    reconciliation: { source: 'hung_claim_reconciler', decision: 'SAFE_TO_RELEASE', observedState: 'PREPARED',
      observedUpdatedAt: reclaimedAt, reconciledAt: releasedAt } });
  op.lk1.target.category = 'GROUP_TRAINING';
  op.lk1.dailyVisitPolicyVersion = 1;
  const binding = lk1FreeBinding(op), requestId = 'synthetic-request';
  const { tenantKey, clientSubscriptionId, serviceDate } = op;
  const job = { kind: 'LK1_FREE_CANCEL_JOB_V1', mode: 'SEAT_ONLY', phase: 'QUEUED', tenantKey, binding,
    method: 'NONE', requestId, clientSubscriptionId, durableReadbacks: 1, reservationKey: null,
    _id: lk1FreeJobKey(binding, requestId), createdAt: '2099-11-11T10:00:00.000Z', updatedAt: '2099-11-11T10:00:00.000Z' };
  const lock = { _id: lk1FreeLockKey(binding), kind: 'LK1_FREE_CANCEL_LOCK_V1', tenantKey, ownerJobKey: job._id };
  const guard = { _id: 'lk1-daily-visit:' + JSON.stringify([tenantKey, clientSubscriptionId, serviceDate]),
    kind: 'LK1_DAILY_VISIT_V1', tenantKey, clientSubscriptionId, serviceDate,
    ownerOperationKey: op._id, ownerOperationId: op.operationId };
  return { op, job, lock, guard };
}

test('FREE requires exact evidence twice and never sends or writes', async () => {
  for (const change of [null, f => delete f.job.reservationKey, f => f.job.phase = 'CANCEL_INTENT', f => f.job.method = 'SERVICE',
    f => f.op.upstreamAttemptedAt = f.op.createdAt, f => f.op.previousFailure.statusCode = 503,
    f => f.op.bookingId = 'booking', f => f.op.lk1.transactionIntent = {}, f => f.op.lk1.decision.benefit.finalPriceMinor = 1,
    f => f.op.reconciliation.observedState = 'PENDING_CONFIRMATION', f => f.op.reconciliation.decision = 'UNKNOWN',
    f => f.job.binding.actorClientId = 'other', f => f.job.requestId = 'new-request-id',
    f => f.guard.ownerOperationId = 'other', f => f.lock.ownerJobKey = 'other',
    f => f.op.reclaimCount++, f => f.job.dispatchAt = f.job.createdAt, 'drift', 'missing']) {
    const f = reconciled();
    if (typeof change === 'function') change(f);
    const before = structuredClone(f);
    let reads = 0;
    const operations = { find(query, options) {
      assert.equal(options.readConcern.level, 'majority');
      assert.equal(options.readPreference, 'primary');
      assert.equal(query._id.$in.length, 4);
      const rows = structuredClone(Object.values(f));
      if (++reads === 2 && change === 'drift') rows[0].updatedAt = 'changed';
      if (change === 'missing') rows.pop();
      return { limit: () => ({ toArray: async () => rows }) };
    } };
    assert.equal(await trainingReconciledSeat(f.job, operations, [f.op], helpers), !change, String(change));
    assert.deepEqual(f, before);
    if (!change) assert.equal(reads, 2);
  }
});

import { trainingOriginalBytes, trainingPacket } from '../lk1_unpaid_cancel_service/training_native.mjs';

test('T05 native load and wire-only transition have exact inverse and reject foreign disk bytes',
  { skip: !process.env.T05_BASE || !process.env.T05_DONOR }, () => {
    const source = readFileSync(process.env.T05_BASE);
    const { candidateBytes, warmBytes } = composeTraining(source, readFileSync(process.env.T05_DONOR));
    const bundle = { source, warm: warmBytes, candidate: candidateBytes };
    const live = JSON.parse(source);
    for (const action of ['load', 'activate', 'revert', 'unload']) {
      const p = trainingPacket(bundle, action);
      assert.equal(sha256(JSON.stringify(live)), p.from);
      assert.equal(p.wires.length, ['activate', 'revert'].includes(action) ? 10 : 0);
      for (const w of p.wires) {
        assert.equal(live[w.i].id, w.id);
        live[w.i].wires = w.wires;
      }
      live.push(...p.append);
      live.length = p.length;
      assert.equal(sha256(JSON.stringify(live)), p.to);
    }
    const disk = Buffer.from(JSON.stringify(live, null, 4));
    assert.deepEqual(trainingOriginalBytes({ backup: source, disk, live }), source);
    assert.throws(() => trainingOriginalBytes({ backup: source, disk: disk.subarray(1), live }));
    assert.throws(() => trainingOriginalBytes({ backup: source, disk, live: live.slice(1) }));
    assert.throws(() => trainingPacket({ ...bundle, source: disk }, 'load'));
  });
