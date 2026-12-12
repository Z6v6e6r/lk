import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mongoFailure } from '../lib/lk1UnpaidMongoFailure.mjs';
import { scanLk1UnpaidPage } from '../lib/lk1UnpaidScanCursor.mjs';
import { runLk1FreeCancellationJob } from '../lib/lk1FreeCancellationWorker.mjs';

const network = cause => ({ name: 'MongoNetworkError', cause });
const selection = error => ({ name: 'MongoServerSelectionError',
  reason: { servers: new Map([['fixture', { error }]]) } });

test('Mongo recovery classifies routing errors but stops for nested TLS and authorization failures', () => {
  for (const code of ['EHOSTUNREACH', 'ECONNREFUSED', 'ETIMEDOUT']) {
    assert.equal(mongoFailure(selection(network({ code }))), 'TRANSIENT');
  }
  assert.equal(mongoFailure(selection(network({ code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }))), 'PERMANENT');
  assert.equal(mongoFailure(selection({ name: 'MongoServerError', code: 18 })), 'PERMANENT');
  assert.equal(mongoFailure(network({ name: 'MongoCompatibilityError' })), 'PERMANENT');
  assert.equal(mongoFailure({ name: 'MongoParseError' }), 'PERMANENT');
  assert.equal(mongoFailure({ name: 'TypeError', cause: { code: 'EHOSTUNREACH' } }), null);
});

test('a Mongo failure keeps the cursor before the row and a new scan reloads durable state', async () => {
  let after = null;
  let storedPhase = 'QUEUED';
  const cursor = { afterId: () => after, advance: async (_phase, next) => { after = next; } };
  const error = network({ code: 'ECONNRESET' });
  const scans = { phase: 'FREE', limit: 1, cursor, shouldStop: () => false,
    loadRows: async () => [{ _id: 'fixture-row', phase: storedPhase }],
    visit: async row => {
      if (row.phase === 'QUEUED') {
        storedPhase = 'CANCEL_INTENT';
        throw error;
      }
      assert.equal(row.phase, 'CANCEL_INTENT');
    } };
  await assert.rejects(scanLk1UnpaidPage(scans), failure => failure === error);
  assert.equal(after, null);
  await scanLk1UnpaidPage(scans);
  assert.equal(after, 'fixture-row');
});

test('the free worker exposes Mongo loss before checkpoint and performs no provider request', async () => {
  const error = network({ code: 'EHOSTUNREACH' });
  const job = { _id: 'lk1-free-cancel-job:fixture', kind: 'LK1_FREE_CANCEL_JOB_V1',
    tenantKey: 'fixture', phase: 'QUEUED', binding: { actorClientId: 'fixture-client', bookingId: 'fixture-booking' } };
  await assert.rejects(runLk1FreeCancellationJob({
    job,
    operations: { find() { throw error; } },
    provider: { request() { assert.fail('Unexpected provider request'); } },
    isDatabaseFailure: value => Boolean(mongoFailure(value)),
  }), failure => failure === error);
});
