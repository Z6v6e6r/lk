import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { paymentBound, composeTraining } from '../patch_nodered_training_t05.mjs';
import { bindTrainingWorker, trainingFlow, trainingRouter } from '../lk1_unpaid_cancel_service/training_t05.mjs';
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
    const { candidateBytes, contract } = composeTraining(base, donor);
    assert.equal(sha256(candidateBytes), trainingFlow);
    const nodes = JSON.parse(candidateBytes);
    const after = nodes.find(n => n.id === 'lk_subscription_booking_router_20260804');
    assert.equal(sha256(after.func), trainingRouter);
    const before = JSON.parse(base);
    assert.equal(nodes.length, before.length + 17);
    const index = nodes.indexOf(after);
    assert.deepEqual(after.wires.slice(1), before[index].wires.slice(1));
    nodes[index] = before[index];
    assert.deepEqual(nodes.slice(0, before.length), before);
    assert.ok(contract);
    assert.throws(() => composeTraining(base, Buffer.concat([donor, Buffer.of(10)])), /T05_INPUT_DRIFT/);
  });
