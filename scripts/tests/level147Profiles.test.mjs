import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { sha256, validateReviewedFlowContract } from '../nodered_reviewed_flow_deploy/runtime_contract.mjs';
import { compose, gateway, serialize, stock, transition } from '../level_147/compose.mjs';
import { preserveCohort, requireHandoffCursor } from '../level_147/worker.mjs';

test('worker leaves one-visit checkouts alone and retains original intent recovery', async () => {
  const runner = `async (phase, op, operations, visit) => {
        const query = { tenantKey: 'fixture' };
        const hooks = {
        visit: async op => {
          visit(op);
        }
        };
        await hooks.visit(op);
          return operations.find(query).sort({ _id: 1 }).limit(limit).toArray();
  }`;
  const reports = [];
  const run = new Function('limit', 'process', 'label', 'return ' + preserveCohort(runner))(
    1, { stdout: { write: line => reports.push(JSON.parse(line)) } }, () => 'fixture');
  assert.throws(() => preserveCohort(runner + runner), /DRIFT/);
  const operations = { find(query) { return { sort: () => ({ limit: () => ({ toArray: () => query }) }) }; } };
  for (const phase of ['INTENT', 'FREE', 'UNCLAIMED']) {
    for (const visits of [0, 1, [0], null, undefined]) {
      const row = { lk1: { decision: { subscriptionVisitCount: visits } } };
      const seen = [];
      const query = await run(phase, row, operations, op => seen.push(op));
      assert.deepEqual(seen, phase !== 'FREE' && visits !== 0 ? [] : [row]);
      assert.deepEqual(query, phase === 'UNCLAIMED'
        ? { tenantKey: 'fixture', 'lk1.decision.subscriptionVisitCount': 0 } : { tenantKey: 'fixture' });
    }
  }
  assert.equal(reports.length, 4);
  assert.ok(reports.every(r => r.reason === 'ORBIT_ORIGINAL_DISPATCH_UNPROVEN'));
  for (const dispatchAt of ['', 'invalid', '2026-01-01T10:00:00Z']) {
    const row = { lk1: { decision: { subscriptionVisitCount: 1 }, unpaidCancellation: { phase: 'INTENT', dispatchAt } } };
    const seen = [];
    await run('INTENT', row, operations, op => seen.push(op));
    assert.deepEqual(seen, dispatchAt.includes('T10') ? [row] : []);
  }
});

test('release rejects foreign input, partial images and reordered nodes', () => {
  const a = { id: 'a', type: 'function', func: 'return msg;', wires: [[]] };
  const b = { ...a, id: 'b' };
  const before = serialize([a, b]);
  const after = serialize([{ ...a, func: 'return null;' }, b]);
  const other = serialize([b, a]);
  assert.throws(() => compose({ live: before }), /LEVEL_INPUT_DRIFT/);
  assert.throws(() => transition(before, other, 'level-test', sha256(before), sha256(other)), /LEVEL_ORDER_DRIFT/);
  assert.throws(() => transition(before, after.subarray(1), 'level-test', sha256(before), sha256(after)), /LEVEL_INPUT_DRIFT/);
});

test('147 worker cannot initialize a new position during takeover', async t => {
  const relative = 'lib/lk1UnpaidScanCursor.mjs';
  const base = readFileSync(new URL('../' + relative, import.meta.url), 'utf8');
  const source = requireHandoffCursor(relative, base);
  assert.throws(() => requireHandoffCursor(relative, source), /DRIFT/);
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'level-takeover-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const module = join(dir, 'cursor.mjs');
  writeFileSync(module, source, { mode: 0o600 });
  const { openLk1UnpaidScanCursor: open } = await import(pathToFileURL(module));
  const file = join(dir, 'fixture.json');
  const config = { file, tenantKey: 'fixture', cohortFrom: '2026-01-01T00:00:00.000Z', resumeOnly: true };
  await assert.rejects(open(config), { code: 'ENOENT' });
  writeFileSync(file, JSON.stringify({ schema: 1, tenantKey: config.tenantKey, cohortFrom: config.cohortFrom,
    intentAfterId: null, unclaimedAfterId: null }), { mode: 0o600 });
  await assert.rejects(open(config), /SCAN_CURSOR_FILE_INVALID/);
  const original = JSON.stringify({ schema: 1, tenantKey: config.tenantKey, cohortFrom: config.cohortFrom,
    intentAfterId: 'lk1-product:initial', freeCancelAfterId: 'lk1-free-cancel-job:active', unclaimedAfterId: 'lk1-product:later' });
  writeFileSync(file, original, { mode: 0o600 });
  const resumed = await open(config);
  assert.deepEqual(['INTENT', 'FREE', 'UNCLAIMED'].map(resumed.afterId),
    ['lk1-product:initial', 'lk1-free-cancel-job:active', 'lk1-product:later']);
  await assert.rejects(open({ ...config, tenantKey: 'other' }), /COHORT_DRIFT/);
  await assert.rejects(open({ ...config, cohortFrom: '2026-01-02T00:00:00.000Z' }), /COHORT_DRIFT/);
  assert.equal(readFileSync(file, 'utf8'), original);
});

const root = process.env.LEVEL_147_KITS;
test('private kits isolate GAME, TRAINING, Padel Day and both worker phases', { skip: !root }, () => {
  const read = (...parts) => readFileSync(join(root, ...parts));
  const live = read('live/input/source.flow.json');
  assert.equal(sha256(live), stock);
  const original = new Map(JSON.parse(live).map(n => [n.id, n]));
  // The HTTP ACK and both downstream handlers run on separate branches.
  // Pin the entire reachable graph, including both result handlers.
  const callback = new Set(['d43da5a4c297e1b1']);
  for (const id of callback) {
    for (const target of original.get(id).wires.flat()) callback.add(target);
  }
  assert.equal(callback.size, 11);
  const manifests = new Set();
  for (const name of ['GAME', 'TRAINING', 'TRAINING-PD', 'GAME-TRAINING']) {
    const combined = name === 'GAME-TRAINING';
    const game = combined || name === 'GAME';
    const file = path => read('kit', name, path);
    const inventory = JSON.parse(file('inventory.json'));
    assert.equal(inventory.newCancellations, 'ZERO_VISITS_ONLY');
    assert.equal(sha256(file('selector.REVIEW_ONLY.cjs')), inventory.candidateSelector);
    let liveBytes = live;
    for (const phase of ['forward', 'stop']) {
      const candidateBytes = file(phase + '.json');
      const contract = JSON.parse(file(phase + '.contract.json'));
      validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
      const nodes = new Map(JSON.parse(candidateBytes).map(n => [n.id, n]));
      const activeCallbacks = [...nodes.values()].filter(n => n.type === 'http in' && n.url === '/vivatest'
        && !n.d && !nodes.get(n.z).disabled);
      assert.deepEqual(activeCallbacks.map(n => [n.method, n.id]), [['post', 'd43da5a4c297e1b1']]);
      for (const id of callback) assert.ok(isDeepStrictEqual(nodes.get(id), original.get(id)), id);
      for (const id of ['cup_level_authorize', 'c831f19741603796']) {
        assert.ok(isDeepStrictEqual(nodes.get(id), original.get(id)), id);
      }
      const pin = inventory.phases[phase];
      assert.equal(sha256(candidateBytes), pin.flow);
      assert.equal(sha256(nodes.get(gateway).func), pin.gateway);
      assert.ok(file('selector.REVIEW_ONLY.cjs').includes(pin.flow));
      assert.equal(nodes.has('lk_level_game_preview_v1_get'), game);
      assert.equal(nodes.has('lk_level_cup_training_verify'), name !== 'GAME');
      assert.equal(nodes.has('pd5245_level_evaluate'), name === 'TRAINING-PD');
      for (const [id, n] of original) {
        if (id === '6cffa6278ef875e4' || (id.startsWith('pd5245_') && name !== 'TRAINING-PD')
          || (!game && ['8f7bd5b482fe9763', 'a17820b033171104', 'f3f9a60354d394da'].includes(id)))
          assert.ok(isDeepStrictEqual(nodes.get(id), n), id);
      }
      if (!game && phase === 'stop') {
        const changes = ['lk_level_cup_training_verify', gateway];
        if (name === 'TRAINING-PD') changes.push('pd5245_profile_resolve', 'lk_level_group_local_v1_router');
        assert.deepEqual(contract.allowedChanges.map(n => n.id).sort(), changes.sort());
      }
      if (name === 'TRAINING-PD') {
        assert.equal(Object.keys(inventory.host).length, 4);
        for (const [path, digest] of Object.entries(inventory.host)) assert.equal(sha256(file(path)), digest);
      }
      const folder = 'worker-' + phase + '/';
      assert.equal(inventory.cursor, 'EXISTING_ONLY');
      assert.equal(inventory.padelDay, name === 'TRAINING-PD' ? 'ORIGINAL_ONLY' : 'UNCHANGED');
      assert.equal(inventory.callback, 'UNCHANGED');
      assert.match(file(folder + 'run_lk1_unpaid_booking_cancellation.mjs').toString(), /resumeOnly: true/);
      assert.match(file(folder + 'lib/lk1UnpaidScanCursor.mjs').toString(), /if \(resumeOnly \|\|/);
      assert.match(file(folder + 'lib/lk1UnpaidScanCursor.mjs').toString(), /resumeOnly \|\| saved.freeCancelAfterId/);
      if (combined) {
        for (const [other, ids] of [
          ['GAME', ['8f7bd5b482fe9763', 'a17820b033171104', 'f3f9a60354d394da', 'lk_split_create_result_handler_20261113']],
          ['TRAINING', ['lk_level_managed_training_verify', 'lk_level_cup_training_verify']],
        ]) {
          const ref = new Map(JSON.parse(read('kit', other, phase + '.json')).map(n => [n.id, n]));
          for (const id of ids) assert.ok(ref.has(id) && isDeepStrictEqual(nodes.get(id), ref.get(id)), id);
        }
      }
      const manifest = file(folder + 'manifest.json');
      assert.equal(sha256(manifest), pin.manifestSha256);
      manifests.add(pin.manifestSha256);
      for (const [path, digest] of Object.entries(JSON.parse(manifest).files)) assert.equal(sha256(file(folder + path)), digest);
      const guard = file(folder + 'lib/lk1LiveGatewayGuard.mjs').toString();
      assert.ok(guard.includes(pin.flow) && guard.includes(pin.gateway));
      assert.match(nodes.get(gateway).func, /ORBIT_VISIT_RETURN_ACTIVE/);
      assert.match(nodes.get(gateway).func, /lk1OrbitVisitReturnVerified\(owner\)/);
      liveBytes = candidateBytes;
    }
  }
  assert.equal(manifests.size, 8);
});

test('frozen cutover fails closed on moved cursor, replaced payment, missing journal or partial read', async () => {
  const { captureFrozen, verifyFrozen } = await import('../level_147/continuity.mjs');
  const cursor = Buffer.from(JSON.stringify({ schema: 1, tenantKey: 'fixture', cohortFrom: '2026-01-01T00:00:00Z',
    intentAfterId: null, unclaimedAfterId: null, freeCancelAfterId: null }));
  const db = { databaseName: 'games',
    listCollections: ({ name }) => ({ toArray: async () => name.$in.map(id => ({ name: id })) }),
    collection: () => ({ find: (query, options) => {
      assert.deepEqual(query, {});
      assert.equal(options.raw, true);
      assert.equal(options.readConcern.level, 'majority');
      assert.deepEqual(options.sort, { _id: 1 });
      return [Buffer.from([5, 0, 0, 0, 0])];
    } }),
  };
  const readCursor = async () => cursor;
  for (const freeCancelAfterId of [undefined, 'lk1-product:wrong-queue']) {
    const incomplete = Buffer.from(JSON.stringify({ ...JSON.parse(cursor), freeCancelAfterId }));
    await assert.rejects(captureFrozen({ db, readCursor: async () => incomplete }), /CURSOR_UNAVAILABLE/);
  }
  const snapshot = await captureFrozen({ db, readCursor });
  assert.equal(verifyFrozen(snapshot, structuredClone(snapshot)).journalsUnchanged, true);
  let reads = 0;
  await assert.rejects(captureFrozen({ db, readCursor: async () => reads++ ? Buffer.from('moved') : cursor }), /CURSOR_MOVED/);
  const changed = structuredClone(snapshot);
  changed.collections.lk_games.digest = 'b'.repeat(64);
  assert.throws(() => verifyFrozen(snapshot, changed), /RECONCILIATION_REQUIRED/);
  changed.collections.lk_games = null;
  assert.throws(() => verifyFrozen(changed, changed), /INCOMPLETE_READBACK/);
  assert.throws(() => verifyFrozen({}, {}), /INCOMPLETE_READBACK/);
  const missing = { ...db, listCollections: () => ({ toArray: async () => [] }) };
  await assert.rejects(captureFrozen({ db: missing, readCursor }), /COLLECTION_MISSING/);
});
