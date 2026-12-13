import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildCandidate } from '../patch_live_confirm_operation_receipts.mjs';

const run = new Function('msg', 'crypto', 'fs', 'env', 'global', readFileSync(new URL('../nodered_games_nodes/fn_confirm_operation_receipt.js', import.meta.url), 'utf8'));
let mode = 'run';
const memory = new Map();
const fs = { constants: { O_RDONLY: 0, O_NOFOLLOW: 1, O_NONBLOCK: 2 }, openSync: () => 1,
  fstatSync: () => ({ isFile: () => true, nlink: 1, uid: 0, mode: 0o600, size: 6 }),
  readFileSync: () => `${mode}\n`, closeSync: () => {} };
const call = (msg) => run(msg, crypto, fs, { get: (name) => name.endsWith('_FILE') ? '/fixture/control' : undefined }, {
  get: (key) => memory.get(key), set: (key, value) => memory.set(key, value),
});
const major = { w: 'majority', j: true, wtimeoutMS: 5000 };
const ack = { acknowledged: true, matchedCount: 1, modifiedCount: 1, upsertedCount: 0 };
const match = { acknowledged: true, matchedCount: 1, upsertedCount: 0 };
function plan(family, { noWrite = false, lookupKey = 'synthetic-key', fields = { slot: 'one', roster: ['a'] }, namespace = 'padlhub', recoveryOnly = false } = {}) {
  const composite = family === 'composite';
  const kind = composite ? 'compositeId' : 'paymentRef';
  return {
    query: { id: 'target' }, payload: { $set: { status: 'fixture', 'audit.lastEvent': { id: 'synthetic-audit' } } },
    _confirmReceiptPlan: { family, namespace, recoveryOnly, lookupKind: kind, lookupKey, operationKind: kind, operationKey: 'key-001',
      intent: composite ? ['target', 'synthetic-id'] : ['confirm', fields, lookupKey], targetId: 'target', noWrite,
      noWriteExpected: { _id: 'synthetic-id', id: 'target', status: 'NOT_READY_FOR_PAYMENT' },
      recoveryFilter: { _id: 'synthetic-id', id: 'target' },
      game: composite ? undefined : { id: 'target', tenantKey: 'fixture', paymentRef: 'key-001' },
      response: { statusCode: 200, headers: {}, payload: { id: 'target' } } },
  };
}
function start(msg) {
  let initial = call(msg);
  if (msg._confirmReceipt.phase === 'bindGame') {
    assert.ok(initial[2]);
    msg.payload = [{ _id: 'bound-row', id: 'target', tenantKey: 'fixture', status: 'DRAFT', payment: { paymentRef: 'key-001' } }];
    initial = call(msg);
  }
  assert.ok(initial[0]);
  assert.equal(initial[5], null);
  return initial[0];
}
function newClaim(msg) {
  msg.payload = { acknowledged: true, upsertedCount: 1, upsertedId: msg._confirmReceipt.id, matchedCount: 0 };
  return call(msg);
}

test('requires exact source and rejects an unknown graph', () => {
  assert.throws(() => buildCandidate(Buffer.from('[]')), /frozen/);
});

test('game records stable hashes and a correlation marker before business and ACK before success', () => {
  const msg = start(plan('game'));
  const id = msg._confirmReceipt.id;
  const journal = msg.payload[1].$setOnInsert;
  assert.equal(journal.state, 'ACCEPTED');
  assert.equal(journal.auditEventId, 'synthetic-audit');
  assert.match(journal.targetHash, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(journal), /key-001|synthetic-key|roster/);
  assert.deepEqual(msg.payload[2], { upsert: true, writeConcern: major });
  const business = newClaim(msg)[1];
  assert.equal(business._confirmReceipt.phase, 'write');
  assert.deepEqual(business.payload[2], { upsert: false, writeConcern: major });
  assert.equal(business.payload[0]._id, 'bound-row');
  assert.equal(business.payload[0]['payment.paymentRef'], 'key-001');
  business.payload = ack;
  const terminal = call(business)[3];
  assert.deepEqual(terminal.payload[0], { _id: id, state: 'ACCEPTED', intentHash: terminal._confirmReceipt.intentHash,
    targetHash: terminal._confirmReceipt.targetHash, auditEventId: 'synthetic-audit' });
  assert.equal(terminal.payload[1].$set.ackKind, 'majority_write');
  terminal.payload = ack;
  assert.deepEqual(call(terminal)[5], { req: undefined, res: undefined, statusCode: 200,
    headers: { 'X-LK-Operation-Receipt': id }, payload: { id: 'target' } });
});

test('missing or ambiguous Mongo results never send success and never re-issue a business write', () => {
  const badClaim = start(plan('game'));
  badClaim.payload = { acknowledged: true, upsertedCount: 1, upsertedId: 'different' };
  assert.equal(call(badClaim)[5].statusCode, 503);
  for (const result of [{ ...ack, matchedCount: 0 }, { ...ack, modifiedCount: 0 }, { ...ack, acknowledged: false }, null]) {
    const write = newClaim(start(plan('composite')))[1];
    write.payload = result;
    const failed = call(write);
    assert.equal(failed[3], null);
    assert.equal(failed[5].statusCode, 503);
  }
  const brokenFinish = newClaim(start(plan('game')))[1];
  brokenFinish.payload = ack;
  const terminal = call(brokenFinish)[3];
  terminal.error = { message: 'do not expose this' };
  assert.deepEqual(call(terminal)[5].payload, { code: 'LK_CONFIRM_OUTCOME_UNVERIFIED' });
});

test('game duplicate observes durable pending/ACKED, conflicts on changed intent, never writes', () => {
  function duplicate(result, fields) {
    const msg = start(plan('game', { fields }));
    const id = msg._confirmReceipt.id;
    msg.payload = match;
    const read = call(msg);
    assert.equal(read[1], null);
    assert.deepEqual(read[4].payload[1].readConcern, { level: 'majority' });
    msg.payload = { _id: id, intentHash: msg._confirmReceipt.intentHash, targetHash: msg._confirmReceipt.targetHash, ...result };
    return call(msg)[5];
  }
  assert.equal(duplicate({ state: 'ACCEPTED' }).payload.code, 'LK_CONFIRM_RECEIPT_PENDING');
  assert.equal(duplicate({ state: 'ACKED' }).payload.code, 'LK_CONFIRM_RECEIPT_ACKED');
  assert.equal(duplicate({ state: 'ACKED', targetHash: 'different-row' }).payload.code, 'LK_CONFIRM_RECEIPT_CONFLICT');
  const old = start(plan('game', { fields: { roster: ['a'], slot: 'one' } }));
  assert.equal(duplicate({ state: 'ACKED', intentHash: old._confirmReceipt.intentHash }, { slot: 'one', roster: ['b'] }).payload.code,
    'LK_CONFIRM_RECEIPT_CONFLICT');
  const reordered = start(plan('game', { fields: { slot: 'one', roster: ['a'] } }));
  assert.equal(old._confirmReceipt.intentHash, reordered._confirmReceipt.intentHash);
});

test('composite no-op requires majority read and durable receipt; acknowledged repeats read current record without writing', () => {
  const first = newClaim(start(plan('composite', { noWrite: true })));
  assert.equal(first[1], null);
  assert.deepEqual(first[2].payload[0], { _id: 'synthetic-id', id: 'target', status: 'NOT_READY_FOR_PAYMENT' });
  first[2].payload = { _id: 'synthetic-id' };
  const terminal = call(first[2])[3];
  assert.equal(terminal.payload[1].$set.ackKind, 'majority_readback');
  const repeat = start(plan('composite', { noWrite: true, lookupKey: 'another-alias-key' }));
  assert.equal(repeat._confirmReceipt.id, terminal._confirmReceipt.id);
  repeat.payload = match;
  assert.ok(call(repeat)[4]);
  repeat.payload = { _id: repeat._confirmReceipt.id, intentHash: repeat._confirmReceipt.intentHash, targetHash: repeat._confirmReceipt.targetHash, state: 'ACKED' };
  const read = call(repeat);
  assert.equal(read[1], null);
  assert.equal(read[3], null);
  repeat.payload = { _id: 'synthetic-id', id: 'target', status: 'NOT_READY_FOR_PAYMENT' };
  assert.deepEqual(call(repeat)[5].payload, repeat.payload);
});


test('game refuses missing, ambiguous or mismatched rows before durable acceptance', () => {
  const row = { _id: 'row', id: 'target', tenantKey: 'fixture', payment: { paymentRef: 'key-001' } };
  const cases = [[], [row, { ...row, _id: 'duplicate' }], [{ ...row, tenantKey: 'wrong' }],
    [{ ...row, metadata: { paymentRef: 'different' } }]];
  for (const match of cases) {
    const msg = plan('game');
    assert.ok(call(msg)[2]);
    msg.payload = match;
    const out = call(msg);
    assert.equal(out[0], null);
    assert.equal(out[1], null);
    assert.equal(out[5].payload.code, 'LK_CONFIRM_TARGET_UNVERIFIED');
  }
});


test('lost write ACK is recovered using the accepted audit marker and the exact target', () => {
  const msg = start(plan('game'));
  const context = msg._confirmReceipt;
  msg.payload = match;
  assert.ok(call(msg)[4]);
  msg.payload = { _id: context.id, intentHash: context.intentHash, targetHash: context.targetHash,
    operation: 'write', state: 'ACCEPTED', auditEventId: 'original-accepted-audit' };
  const recoveredRead = call(msg);
  assert.equal(recoveredRead[1], null);
  assert.equal(recoveredRead[2].payload[0]['audit.events.id'], 'original-accepted-audit');
  msg.payload = [{ _id: 'bound-row' }];
  const finish = call(msg)[3];
  assert.equal(finish.payload[0].auditEventId, 'original-accepted-audit');
  assert.equal(finish.payload[1].$set.ackKind, 'recovered_majority_readback');
  msg.payload = ack;
  assert.equal(call(msg)[5].payload.code, 'LK_CONFIRM_RECEIPT_ACKED');
});

test('closed gate and explicit recovery only look up an existing receipt and cannot create it', () => {
  for (const [currentMode, recoveryOnly] of [['drain', false], ['run', true]]) {
    mode = currentMode;
    try {
      const msg = plan('composite', { recoveryOnly });
      const outputs = call(msg);
      assert.equal(outputs[0], null);
      assert.equal(outputs[1], null);
      assert.ok(outputs[4]);
      msg.payload = null;
      assert.equal(call(msg)[5].payload.code, 'LK_CONFIRM_DRAINING');
    } finally { mode = 'run'; }
  }
});

test('same source key is independent across exact project scopes', () => {
  const main = start(plan('composite'));
  const prime = start(plan('composite', { namespace: 'pade-prime' }));
  assert.notEqual(main._confirmReceipt.id, prime._confirmReceipt.id);
  assert.equal(prime.payload[1].$setOnInsert.namespace, 'pade-prime');
});
