import test from 'node:test';
import assert from 'node:assert/strict';
import { bindSubhubWorker, composeSubhub147 } from '../lk1_unpaid_cancel_service/subhub_147.mjs';

test('subhub rejects a stale graph before interpreting private inputs', () => {
  assert.throws(() => composeSubhub147(Buffer.from('[]')), /SUBHUB_GRAPH_PREIMAGE/);
});

test('subhub refuses to bind an unreviewed gateway and preserves the payload', () => {
  const file = 'lib/lk1LiveGatewayGuard.mjs';
  const original = Buffer.from('unreviewed');
  const payload = new Map([[file, original]]);
  const files = {};
  assert.throws(() => bindSubhubWorker(payload, files), /SUBHUB_WORKER_PREIMAGE/);
  assert.equal(payload.get(file), original);
  assert.deepEqual(files, {});
});
