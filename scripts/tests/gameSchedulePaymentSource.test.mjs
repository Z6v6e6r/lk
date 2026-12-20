import { readFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';
import test from 'node:test';
import { gameScheduleReceiptSource, scheduleReceiptRequest, protectScheduleWrite } from '../lib/gameScheduleReceipt.mjs';
import { gameSchedulePaymentSource } from '../lib/gameSchedulePaymentSource.mjs';

const read = name => readFileSync(new URL('../nodered_games_nodes/' + name, import.meta.url), 'utf8');
const env = { get: key => key === 'PADLHUB_PLATFORM_TENANT_KEY' ? 'test' : undefined };
const cache = new Map([['vivacrm_access_token', 'fixture'], ['vivacrm_token_expires_at', Date.now() + 300000]]);
function run(node, msg) {
  const name = 'fn_' + node + '.js';
  const handler = new Function('msg', 'global', 'env', gameSchedulePaymentSource(name, read(name)));
  return handler(msg, cache, env);
}

const paymentRef = 'fixture-ref';
const transactionId = 'fixture-payment';
function draft(payMode) {
  const payment = { paymentRef, amount: 375, paymentMethod: 'WIDGET', bookingIds: ['booking'], paid: false };
  const metadata = { paymentRef, schedulePaymentVersion: 1, source: 'games_widget', bookingIds: ['booking'] };
  if (payMode === 'self') {
    payment.transactionId = transactionId;
    metadata.scheduleTransactionBound = true;
  } else {
    metadata.source = 'games_split_widget';
    metadata.splitPayment = { enabled: true, payments: [
      { role: 'ORGANIZER', transactionId, clientId: 'player', bookingId: 'booking', paymentRef, amount: 375 },
    ] };
  }
  return { id: 'fixture-game', tenantKey: 'test', revision: 1, updatedAt: new Date().toISOString(),
    organizer: { id: 'player' }, status: 'PAYMENT_PENDING', payment, settings: { payMode }, metadata,
    booking: { exerciseId: 'exercise', bookingIds: ['booking'] } };
}
const lookup = row => run('game_payment_confirm_router', { payload: [row],
  _gamePaymentConfirmCtx: { step: 'draft_lookup', paymentRef } });
const transaction = { id: transactionId, bookingIds: ['booking'], exerciseId: 'exercise',
  clientId: 'player', status: 'PAID', toPay: 37500, currency: 'RUB' };

test('all schedule candidate functions reject source drift', () => {
  for (const leaf of ['create', 'patch', 'list_normalize', 'get_by_id_resp', 'game_payment_confirm_router', 'game_confirm_write_ack']) {
    const file = 'fn_' + leaf + '.js';
    assert.throws(() => gameSchedulePaymentSource(file, read(file) + ' '), /hash mismatch/);
    new Function('msg', 'global', 'env', gameSchedulePaymentSource(file, read(file)));
  }
});

for (const mode of ['self', 'split']) {
  test(mode + ' requires a successful provider read, matching evidence and a claim', () => {
    const first = lookup(draft(mode))[0];
    assert.equal(first.method, 'GET');
    for (const change of [{ error: {} }, { statusCode: undefined }, { statusCode: 500 },
      ...[{ status: 'FAILED' }, { clientId: 'other' }, { bookingIds: [] }, { toPay: 1 },
        { currency: 'USD' }, { exerciseId: 'other' }].map(delta => ({ payload: { ...transaction, ...delta } }))]) {
      const out = run('game_payment_confirm_router', { ...structuredClone(first), payload: transaction, statusCode: 200, ...change });
      assert.equal(out[1], null);
      assert.equal(out[4], null);
      assert.ok(out[2].statusCode >= 400);
    }
    const result = run('game_payment_confirm_router', { ...first, statusCode: 200, payload: transaction });
    assert.equal(result[1], null);
    assert.equal(result[4]._gamePaymentConfirmCtx.step, 'claim_write');
  });

  test(mode + ' pending draft rejects generic payment, status and metadata replacements', () => {
    for (const payload of [{ status: 'PAID' }, { payment: { paid: true } }, { metadata: {} }]) {
      const out = run('patch', { req: { params: { gameId: 'fixture-game' } }, payload, _organizerGuardSnapshot: { privateGame: draft(mode) } });
      assert.equal(out[0], null);
      assert.equal(out[1].payload.code, 'GAME_PAYMENT_CONFIRM_REQUIRED');
    }
  });
}
test('SELF rejects ambiguous evidence and keeps the lookup id out of public cards', () => {
  const row = draft('self');
  for (const update of [{ tenantKey: 'other' }, { payment: { ...row.payment, amount: 0 } },
    { metadata: { ...row.metadata, splitPayment: {} } }, { payment: { ...row.payment, transactionId: '../other' } }]) {
    assert.equal(lookup({ ...row, ...update })[2].statusCode, 409);
  }
  assert.equal(run('get_by_id_resp', { payload: [row] })[0].payload.payment.transactionId, undefined);
  const list = run('list_normalize', { payload: [row], _lkPaymentRef: paymentRef, _lkIncludePast: true })[0];
  assert.equal(list.payload.games[0].payment.transactionId, undefined);
});

function scheduleConfirmation(mode, query = {}) {
  const row = draft(mode);
  const first = lookup(row)[0];
  const claim = run('game_payment_confirm_router', { ...first, statusCode: 200, payload: transaction })[4];
  const check = run('game_payment_confirm_router', { ...claim, payload: { acknowledged: true } })[5];
  const proof = run('game_payment_confirm_router', { ...check, payload: [claim.payload[1].$setOnInsert] })[1];
  return run('create', { ...proof, req: { path: '/lk/games/payment/confirm', query } })[0];
}

for (const mode of ['self', 'split']) {
  test(mode + ' binds verified organizer payment to the stored game and original booking', () => {
    const message = scheduleConfirmation(mode);
    const plan = scheduleReceiptRequest(message);
    assert.equal(plan.query.revision, 1);
    assert.equal(plan._confirmReceiptPlan.recoveryOnly, false);
    assert.equal(plan._gamePaymentConfirmCtx, undefined);
    assert.deepEqual(plan._confirmReceiptPlan.response.payload, { id: 'fixture-game', revision: 2 });
    assert.throws(() => scheduleReceiptRequest(scheduleConfirmation(mode, { bookingIds: ['extra'] })), /CONFLICT/);
    const changes = [
      item => { item._gamePaymentVerified.verified = false; },
      item => { item._gamePaymentConfirmCtx.expectedRevision += 1; },
      item => { item._gamePaymentConfirmCtx.clientId = 'other'; },
      item => { item._gamePaymentConfirmCtx.amountMinor += 1; },
      item => { item.payload.$set.booking.vivaExerciseId = 'other'; },
      item => { item.payload.$set.organizer.id = 'other'; },
      item => { item.payload.$set.payment.amount += 1; },
      item => { item.payload.$set.payment.bookingIds = ['other']; },
      item => { item.payload.$set.payment.transactionId = 'other'; },
      item => { item.payload.$set.metadata.paymentRef = 'other'; },
      item => { item.query.tenantKey = 'other'; },
    ];
    if (mode === 'split') changes.push(item => {
      const payments = item.payload.$set.metadata.splitPayment.payments;
      payments.push({ ...payments[0] });
    });
    for (const change of changes) {
      const copy = structuredClone(message);
      change(copy);
      assert.throws(() => scheduleReceiptRequest(copy), /SCHEDULE_RECEIPT/);
    }
  });

  test(mode + ' guards the final receipt write and never writes a recovery request', () => {
    const message = scheduleConfirmation(mode);
    const plan = scheduleReceiptRequest(message);
    const gateFilter = { _id: 'stored-id', id: plan.query.id };
    const write = { ...plan, payload: [gateFilter, plan.payload, { upsert: false }] };
    const [, protectedWrite] = protectScheduleWrite([null, write]);
    assert.deepEqual(protectedWrite.payload[0], { $and: [gateFilter, plan.query] });
    assert.equal(protectedWrite.payload[0].$and[1].updatedAt, message._gamePaymentConfirmCtx.expectedUpdatedAt);
    const retry = scheduleReceiptRequest({ ...message, req: { body: { receiptRecovery: 'readback' } } });
    assert.equal(retry._confirmReceiptPlan.recoveryOnly, true);
    assert.deepEqual(retry._confirmReceiptPlan.intent, plan._confirmReceiptPlan.intent);
    assert.throws(() => protectScheduleWrite([null, { ...retry, payload: [gateFilter, retry.payload, { upsert: false }] }]), /UNBOUND/);
    const old = [null, { payload: [gateFilter, { $set: { status: 'PAID' } }, { upsert: false }] }];
    assert.equal(protectScheduleWrite(old), old);
  });
}

test('the receipt rehearsal rejects another gate version', () => {
  assert.throws(() => gameScheduleReceiptSource('return [msg]'), /drift/);
});

test('current participant candidate and organizer receipt gate retain the same write guard', {
  skip: !process.env.LK1_QUARTER_SNAPSHOT,
}, async t => {
  const { composeGameQuarterRelease } = await import('../lib/gameQuarterRelease.mjs');
  const { default: crypto } = await import('node:crypto');
  const { default: fs } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { candidateBytes } = composeGameQuarterRelease(readFileSync(process.env.LK1_QUARTER_SNAPSHOT));
  const graph = JSON.parse(candidateBytes);
  const gate = graph.find(n => n.id === 'ecp60_confirm_receipt_game_gate');
  const processReceipt = new Function('msg', 'global', 'env', 'crypto', 'fs', gameScheduleReceiptSource(gate.func));
  const root = fs.mkdtempSync(join(tmpdir(), 'lk1-receipt-test-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const file = join(root, 'control');
  const settings = { LK_CONFIRM_RECEIPT_CONTROL_FILE: file, LK_CONFIRM_RECEIPT_CONTROL_UID: String(process.getuid()) };
  const shared = new Map();
  const next = msg => processReceipt(msg, shared, { get: key => settings[key] }, crypto, fs);
  const bind = plan => {
    const [, , read] = next(plan);
    return next({ ...read, payload: [{ ...draft('self'), _id: 'stored-id', updatedAt: plan.query.updatedAt }] });
  };
  const verified = scheduleConfirmation('self');
  const prepare = () => scheduleReceiptRequest(structuredClone(verified));
  for (const control of ['sealed', 'drain']) {
    fs.writeFileSync(file, control + '\n', { mode: 0o600 });
    const output = bind(prepare());
    assert.ok(output[4]);
    assert.ok(!output[0] && !output[1]);
  }
  fs.writeFileSync(file, 'run\n');
  const [claim] = bind(prepare());
  const receiptId = claim.payload[0]._id;
  const [, write] = next({ ...claim, payload: { acknowledged: true, upsertedCount: 1, upsertedId: receiptId } });
  assert.equal(write.payload[0].$and[0]._id, 'stored-id');
  assert.equal(write.payload[0].$and[1].revision, 1);
  assert.equal(write.payload[2].upsert, false);
  assert.equal(write.payload[2].writeConcern.w, 'majority');
  const missed = next({ ...write, payload: { acknowledged: true, matchedCount: 0, modifiedCount: 0 } });
  assert.equal(missed[5].statusCode, 503);
  assert.ok(!missed[3]);
});

test('assembled schedule graph routes both aliases through a stored draft, provider proof and the receipt CAS', {
  skip: !process.env.LK1_QUARTER_SNAPSHOT,
}, async t => {
  const { composeScheduleRelease } = await import('../lib/gameScheduleRelease.mjs');
  const snapshot = readFileSync(process.env.LK1_QUARTER_SNAPSHOT);
  const { candidateBytes, contract } = composeScheduleRelease(snapshot);
  const graph = JSON.parse(candidateBytes);
  const get = id => graph.find(node => node.id === id);
  const config = {
    PADLHUB_LEGACY_ROSTER_BRIDGE_ENABLED: 'true', PADLHUB_LEGACY_ROSTER_PATCH_GUARD_ENABLED: 'true',
    PADLHUB_PLATFORM_INTERNAL_API_BASE_URL: 'http://127.0.0.1:3038/internal/api/v1',
    PADLHUB_LEGACY_ROSTER_TOKEN: 'fixture'.repeat(6), LK1_SPLIT_CONFIRM_LOOPBACK_PORT: '1880',
    LK_GAME_RATINGS_ORIGIN: 'https://padlhub.su/seliger',
  };
  const ready = { get: key => config[key] || env.get(key) };
  const runNode = (id, msg, config = ready) => new Function('msg', 'global', 'env', 'node', get(id).func)(msg, cache, config, {});
  const entry = 'e656cff36a8cd210';
  const verify = 'lk1_schedule_v1_verify';
  const gate = 'ecp60_confirm_receipt_game_gate';
  assert.equal(contract.allowedChanges.length, 13);
  assert.equal(contract.allowedAdditions.length, 11);
  assert.throws(() => composeScheduleRelease(Buffer.concat([snapshot, Buffer.from(' ')])), /drift/);
  assert.equal(get(verify).wires[5][0], gate);
  assert.equal(get(entry).wires[5][0], 'lk1_schedule_v1_find');
  assert.equal(get(entry).wires[6][0], 'lk1_schedule_v1_draft');
  assert.equal(get('lk1_schedule_v1_find').wires[0][0], verify);
  assert.equal(runNode('lk1_schedule_v1_version', {}, env).statusCode, 503);
  for (const missing of Object.keys(config)) {
    const partial = { get: key => key === missing ? undefined : ready.get(key) };
    assert.equal(runNode('lk1_schedule_v1_version', {}, partial).statusCode, 503);
  }
  const legacy = draft('split');
  delete legacy.metadata.schedulePaymentVersion;
  const legacyConfirm = runNode(entry, { req: { path: '/lk/games/payment/confirm' }, payload: legacy })[5];
  const unchanged = runNode(verify, { ...legacyConfirm, payload: [legacy] });
  assert.equal(unchanged[1]._scheduleLegacy, true);
  assert.equal(unchanged[1].payload, legacy);
  assert.equal(unchanged[0], null);
  // A covered booking without a redirect keeps the old CREATE handler. It
  // cannot use the schedule receipt path or fabricate transaction proof.
  const covered = structuredClone(legacy);
  Object.assign(covered.payment, { amount: 0, paid: true });
  covered.status = 'PAID';
  const zero = runNode(entry, { req: { path: '/lk/games' }, payload: covered });
  assert.equal(zero[5], undefined);
  assert.equal(zero[6], undefined);
  assert.equal(zero[0]?.payload.$set.payment.amount, 0);
  assert.equal(zero[0]?.payload.$set.metadata.schedulePaymentVersion, undefined);
  assert.equal(runNode('lk1_schedule_v1_version', {}).payload.schedulePaymentVersion, 1);
  for (const mode of ['self', 'split']) {
    await t.test(mode, () => {
      const row = draft(mode);
      delete row.revision;
      delete row.metadata.scheduleTransactionBound;
      const invalid = structuredClone(row);
      if (mode === 'self') delete invalid.payment.transactionId;
      else invalid.metadata.splitPayment.payments.push({ ...invalid.metadata.splitPayment.payments[0] });
      assert.equal(runNode(entry, { req: { path: '/lk/games/drafts' }, payload: invalid })[1].statusCode, 409);
      const result = runNode(entry, { req: { path: '/lk/games/drafts' }, payload: row });
      assert.ok(runNode(entry, { req: { path: '/lk/games/draft' }, payload: row })[6]);
      assert.equal(result[1]?.statusCode, undefined);
      const write = result[6];
      assert.deepEqual(Object.keys(write.payload[1]), ['$setOnInsert']);
      const saved = write.payload[1].$setOnInsert;
      assert.equal(saved.revision, 1);
      assert.equal(saved.metadata.scheduleTransactionBound, mode === 'self' ? true : undefined);
      assert.equal(saved.payment.paid, false);
      assert.equal(runNode('lk1_schedule_v1_ack', { ...write, payload: { acknowledged: false } }).statusCode, 409);
      const ack = runNode('lk1_schedule_v1_ack', { ...write, payload: { acknowledged: true, upsertedCount: 1 } });
      assert.deepEqual(ack.payload, { id: saved.id, revision: 1 });
      for (const path of ['/lk/games/payment/confirm', '/lk/games/confirm']) {
        const lookup = () => runNode(entry, { req: { path }, payload: { paymentRef, paid: true } })[5];
        assert.equal(runNode(verify, { ...lookup(), payload: [] })[2].statusCode, 409);
        assert.equal(runNode(verify, { ...lookup(), payload: [saved, saved] })[2].statusCode, 409);
        assert.equal(runNode(verify, { ...lookup(), payload: [{ ...saved, tenantKey: 'foreign' }] })[2].statusCode, 409);
        const start = () => runNode(verify, { ...lookup(), payload: [saved] })[0];
        assert.equal(start().followRedirects, false);
        const denied = runNode(verify, { ...start(), statusCode: 200, payload: { ...transaction, clientId: 'other' } });
        assert.equal(denied[2].statusCode, 409);
        assert.equal(denied[2].headers.Authorization, undefined);
        const claim = runNode(verify, { ...start(), statusCode: 200, payload: transaction })[3];
        const check = runNode(verify, { ...claim, payload: { acknowledged: true } })[4];
        const plan = runNode(verify, { ...check, payload: [claim.payload[1].$setOnInsert] })[5];
        assert.equal(plan.query.revision, 1);
        assert.equal(plan.payload.$set.payment.paid, true);
        assert.equal(plan._gamePaymentConfirmCtx, undefined);
        assert.equal(plan._scheduleReceipt.recoveryOnly, false);
        assert.equal(plan.headers, undefined);
      }
    });
  }
});
