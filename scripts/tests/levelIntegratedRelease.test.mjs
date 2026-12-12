import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectCallback } from '../level_147/callback.mjs';
import { connectLevel147 } from '../level_147/runtime.mjs';
import { integratedSelector } from '../level_147/release.mjs';
import { installed } from '../level_147/integrated.mjs';
import { sha256, validateReviewedFlowContract } from '../nodered_reviewed_flow_deploy/runtime_contract.mjs';
import { verifyBundle } from '../lk1_unpaid_cancel_service/verify_bundle.mjs';

test('host keeps disabled owners disconnected and never replaces an existing owner', async () => {
  const existing = { shared: () => 'original' };
  const host = await connectLevel147({ game: { mode: 'off' }, training: { mode: 'off' }, existing });
  assert.deepEqual(host, existing);
  const db = { databaseName: 'games', collection: collectionName => ({ dbName: 'games', collectionName,
    findOne: assert.fail, updateOne: assert.fail }) };
  const padelDay = { db, tenantKey: 'fixture' };
  assert.equal(Object.keys(await connectLevel147({ padelDay })).length, 4);
  await assert.rejects(connectLevel147({ padelDay, existing: { padelDayClaimV1: assert.fail } }), /CONFLICT/);
  assert.throws(() => integratedSelector(Buffer.from('foreign')), /DRIFT/);
});

test('one raw HTTP receiver hands two independent legs to its successor without resending UNKNOWN', async t => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'lk1-callback-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  let receipt;
  const leg = name => ({
    deliverOriginal(original, intent) {
      assert.equal(original.leg, name);
      calls.push(name);
      const ack = { state: 'ORIGINAL_ACCEPTED', custodyId: intent.custodyId, fingerprint: intent.fingerprint,
        priorEpoch: intent.epoch, attemptId: intent.attemptId, receiptId: name };
      if (name === 'relay') { receipt = ack; throw Error('Lost ACK'); }
      return ack;
    },
    readOriginal() { assert.equal(name, 'relay'); return receipt; },
  });
  const expiresAt = Date.now() + 60000;
  const deps = { path: join(dir, 'db'), key: randomBytes(32), intervalMs: 60000,
    verify: ({ body }) => body.equals(Buffer.from('fixture')) && { issuer: 'fixture', originalKey: 'original',
      expiresAt, signature: Buffer.from('synthetic') }, relay: leg('relay'), cupSupport: leg('cup-support') };
  assert.throws(() => connectCallback({ ...deps, relay: null }), /RECEIVER_REQUIRED/);
  let owner = connectCallback({ ...deps, epoch: 'one' });
  const server = createServer((req, res) => owner.handle(req, res));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const post = body => fetch('http://127.0.0.1:' + server.address().port + '/vivatest', { method: 'POST', body });
  assert.equal((await post('bad')).status, 403);
  assert.equal((await post('fixture')).status, 200);
  assert.deepEqual((await owner.drain()).map(r => r.state), ['UNKNOWN', 'DELIVERED']);
  await owner.close('two');
  assert.equal((await post('fixture')).status, 503);
  owner = connectCallback({ ...deps, epoch: 'two' });
  assert.equal((await post('fixture')).status, 200);
  assert.equal((await owner.drain())[0].receiptId, 'relay');
  assert.deepEqual(calls, ['relay', 'cup-support']);
  await owner.close();
});

const dir = process.env.LEVEL_INTEGRATED_KIT;
test('integrated graph preserves stock and enforces the paired worker, original reads and mode switches',
  { skip: !dir }, async () => {
    const read = name => readFileSync(join(dir, name));
    const inventory = JSON.parse(read('inventory.json'));
    let liveBytes = readFileSync(process.env.LEVEL_INTEGRATED_LIVE);
    assert.equal(sha256(liveBytes), installed);
    assert.equal(sha256(read('selector.REVIEW_ONLY.cjs')), inventory.candidateSelector);
    for (const phase of ['forward', 'stop']) {
      const candidateBytes = read(phase + '.json');
      const profile = inventory.phases[phase];
      const contract = JSON.parse(read(phase + '.contract.json'));
      validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
      const byId = new Map(JSON.parse(candidateBytes).map(n => [n.id, n]));
      const router = byId.get('lk_subscription_booking_router_20260804').func;
      assert.equal(sha256(candidateBytes), profile.flow);
      assert.equal(sha256(router), profile.gateway);
      assert.match(router, /LK1_PREPARED_ATTEMPTS_EXHAUSTED/);
      assert.match(router, /LK1_CREATE_REPLAY_BOOKING/);
      assert.match(router, /group_confirmation_retry/);
      assert.match(router, /NEW_YEAR_TOURNAMENT_SUBSCRIPTION_UNAVAILABLE/);
      assert.match(byId.get('pd5245_mutation_prepare').func, /checkoutOwner: \{ \$exists: false \}/);
      assert.match(byId.get('level_pd5245_mutation_mongo').func, /padelDayOriginalMutationV1/);
      assert.equal(byId.get('level_game_stop_join_result_in_v1').method, 'get');
      const held = { get: key => key === 'LK_GAME_LEVEL_STOP_NEW' ? 'true' : undefined };
      for (const id of ['a17820b033171104', 'e92e68bf3f08a70c', '8f7bd5b482fe9763']) {
        const run = new Function('msg', 'env', 'global', 'node', byId.get(id).func);
        const msg = { _splitCtx: { action: 'join', step: 'paid_join_claim_insert' } };
        const out = run(msg, held, { get() {} }, { warn() {} });
        assert.equal(out[0], null);
        assert.equal(out[1].statusCode, 503);
        assert.equal(out[1].payload.code, 'SPLIT_JOIN_ORIGINAL_READBACK_REQUIRED');
        assert.equal(out[6], undefined);
      }
      if (phase === 'forward') {
        for (const id of ['8f7bd5b482fe9763', 'lk_level_game_preview_v1_router'])
          assert.match(byId.get(id).func, /result\?\.mode !== levelGameMode\(\).toUpperCase/);
        for (const id of ['lk_level_cup_training_verify', 'lk_level_group_local_v1_router', 'lk_trial_group_20261002_router'])
          assert.match(byId.get(id).func, /LK_TRAINING_LEVEL_STOP_NEW/);
      }
      const folder = join(dir, 'worker-' + phase);
      const report = verifyBundle(folder, { expectedManifestSha: profile.manifestSha256 });
      assert.equal(report.sourceCommit, inventory.sourceCommit);
      const guard = readFileSync(join(folder, 'lib/lk1LiveGatewayGuard.mjs'), 'utf8');
      assert.ok(guard.includes(profile.flow) && guard.includes(profile.gateway));
      const runner = readFileSync(join(folder, 'run_lk1_unpaid_booking_cancellation.mjs'), 'utf8');
      for (const text of ['resumeOnly: true', 'acquireLk1UnpaidScanLock', 'MONGO_UNAVAILABLE', 'ORBIT_ORIGINAL_DISPATCH_UNPROVEN'])
        assert.ok(runner.includes(text));
      liveBytes = candidateBytes;
    }
  });
