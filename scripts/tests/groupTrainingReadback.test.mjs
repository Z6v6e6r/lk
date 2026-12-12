import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { composeGroupTrainingReadback, patchGroupTrainingReadback, routerId } from '../patch_nodered_group_training_readback.mjs';

const fixture = process.env.LK_GROUP_TRAINING_READBACK_FLOW;
const source = fs.readFileSync(new URL('../nodered_subscription_booking_nodes/fn_subscription_booking_router.js', import.meta.url), 'utf8');
const booking = { id: 'seat', exercise: { id: 'training', date: '2099-12-10' },
  clientSubscriptionId: 'subscription', paymentType: 'SUBSCRIPTION', isCancelled: false };
const ack = { acknowledged: true, matchedCount: 1, modifiedCount: 1, upsertedCount: 0, upsertedId: null };
const list = content => ({ content, totalElements: content.length, number: 0, totalPages: 1, last: true });
const host = { get() {} };
function harness(code, changes = {}) {
  const delays = [], deadlines = [], sent = [];
  const execute = new Function('msg', 'node', 'global', 'env', 'context', 'setTimeout', code);
  let ctx = { step: 'booking_create', caller: 'http', action: 'book', category: 'group_training',
    tenantKey: 'fixture', operationId: 'operation', operationKey: 'key', actorClientId: 'actor',
    authHeader: 'Bearer fixture-only', exerciseId: 'training', clientSubscriptionId: 'subscription',
    serviceDate: '2099-12-10', ...changes };
  let msg = { req: {}, _subscriptionBooking: ctx, statusCode: 202, payload: { correlationId: 'receipt' } };
  const run = () => execute(msg, { warn() {}, error() {}, send(out) { sent.push(out); } }, host, host, host,
    (callback, delay) => {
      if (delay === 3500) deadlines.push(callback);
      else { delays.push(delay); callback(); }
    });
  const reply = (rows, overrides) => {
    Object.assign(msg, { statusCode: 200, responseUrl: msg.url, payload: list(rows), headers: {} }, overrides);
    return run();
  };
  run();
  assert.equal(ctx.step, 'operation_accept');
  const acceptedAt = msg.payload[1].$set.acceptedAt;
  msg.payload = ack;
  assert.equal(run()[0], msg);
  assert.equal(msg.method, 'GET');
  return { get ctx() { return ctx; }, get msg() { return msg; }, run, reply, delays, acceptedAt,
    next(request) { msg = request; ctx = msg._subscriptionBooking; }, deadlines, sent };
}
async function retry(code) {
  const h = harness(code);
  const url = h.msg.url;
  const first = h.msg;
  const request = (await h.reply([]))[0];
  assert.notEqual(request, first);
  assert.equal(request.req, first.req);
  h.next(request);
  assert.equal(h.deadlines.length, 1);
  assert.deepEqual(h.delays, [1500]);
  assert.equal(h.msg.method, 'GET');
  assert.equal(h.msg.url, url);
  assert.equal(h.ctx.step, 'group_confirmation_retry');
  assert.equal(h.msg.payload, undefined);
  assert.equal(h.msg.requestTimeout, 3000);
  assert.equal(h.msg.responseUrl, undefined);
  return h;
}

function scenarios(code, label) {
  test(label + ' missing HTTP callback yields one pending response and discards late results', async () => {
    const h = await retry(code);
    h.deadlines[0]();
    assert.equal(h.sent.length, 1);
    const pending = h.sent[0][4];
    assert.equal(pending.statusCode, 202);
    assert.equal(pending.payload.state, 'PENDING_CONFIRMATION');
    assert.equal(pending.headers.Authorization, undefined);
    assert.equal(await h.reply([booking]), null);
    h.deadlines[0]();
    assert.equal(h.sent.length, 1);
    assert.equal(h.ctx.step, 'group_confirmation_retry');
  });
  test(label + ' delayed booking confirms once under original pending receipt', async () => {
    const h = await retry(code);
    await h.reply([booking]);
    assert.equal(h.ctx.step, 'operation_confirm');
    h.deadlines[0]();
    assert.equal(h.sent.length, 0);
    const [query, update] = h.msg.payload;
    assert.equal(query._id, 'key');
    assert.equal(query.operationId, 'operation');
    assert.equal(query.state, 'PENDING_CONFIRMATION');
    assert.equal(query.correlationId, 'receipt');
    assert.equal(query.acceptedAt, h.acceptedAt);
    assert.equal(query.clientSubscriptionId, 'subscription');
    assert.equal(query.actorClientId, 'actor');
    assert.equal(query.exerciseId, 'training');
    assert.equal(update.$set.bookingId, 'seat');
    assert.equal(update.$set.state, 'CONFIRMED');
    h.msg.payload = { ...ack, matchedCount: 0, modifiedCount: 0 };
    h.run();
    assert.equal(h.msg.statusCode, 202);
    assert.deepEqual(h.delays, [1500]);
  });
  test(label + ' delayed booking with a durable acknowledgement completes and exposes only the booking', async () => {
    const h = await retry(code);
    await h.reply([booking]);
    assert.equal(JSON.stringify(h.msg.payload).includes('fixture-only'), false);
    h.msg.payload = ack;
    assert.equal(h.run()[4], h.msg);
    assert.equal(h.msg.payload.state, 'CONFIRMED');
    assert.equal(h.msg.payload.bookingId, 'seat');
    assert.equal(JSON.stringify(h.msg.payload).includes('fixture-only'), false);
  });
  test(label + ' failed, conflicting, cancelled or incomplete retry stays pending without dispatch', async () => {
    for (const [rows, overrides = {}, change = {}] of [
      [[]], [[booking, booking]], [[booking, { ...booking, isCancelled: true }]],
      [[booking, { ...booking, exercise: { id: 'other' } }]], [[{ ...booking, paymentMethod: 'CARD' }]],
      [[{ ...booking, isFamilyBooking: 'true' }]], [[booking], { payload: { ...list([booking]), totalPages: 0 } }],
      [[booking], { payload: { ...list([booking]), hasNext: 'true' } }],
      [[booking], {}, { groupRead: null }], [[{ ...booking, clientId: 'other' }]], [[{ ...booking, exerciseId: 'other' }]],
      [[{ ...booking, clientSubscriptionId: 'other' }]], [[{ ...booking, isCancelled: true }]],
      [[{ ...booking, isFamilyBooking: true }]], [[{ ...booking, paymentType: 'ON_PLACE' }]],
      [[{ ...booking, serviceDate: '2099-12-10', exercise: { id: 'training', date: '2099-12-11' } }]],
      [[{ ...booking, id: null }]], [[{ ...booking, exerciseDate: '2099-12-11' }]],
      [[booking], { statusCode: 503 }], [[booking], { responseUrl: 'https://example.invalid' }],
      [[booking], { payload: { ...list([booking]), last: false } }], [[booking], {}, { operationId: 'other' }],
      [[booking], {}, { authHeader: 'Bearer other-fixture' }], [[booking], { error: {} }],
    ]) {
      const h = await retry(code);
      Object.assign(h.ctx, change);
      const output = await h.reply(rows, overrides);
      assert.equal(output[4], h.msg);
      assert.equal(h.msg.statusCode, 202);
      assert.equal(h.msg.payload.state, 'PENDING_CONFIRMATION');
      assert.deepEqual(h.delays, [1500]);
    }
  });
  test(label + ' invalid retry proof and zero modification never produce success', async () => {
    for (const change of [{ acceptedAt: null }, { retried: false }, { binding: 'other' }]) {
      const h = await retry(code);
      Object.assign(h.ctx.groupRead, change);
      assert.equal((await h.reply([booking]))[4], h.msg);
      assert.equal(h.msg.statusCode, 202);
    }
    const h = await retry(code);
    await h.reply([booking]);
    h.msg.payload = { ...ack, modifiedCount: 0 };
    assert.equal(h.run()[4], h.msg);
    assert.equal(h.msg.statusCode, 202);
  });
  test(label + ' immediate success and tournament pending do not schedule another request', async () => {
    const h = harness(code);
    await h.reply([booking]);
    assert.equal(h.ctx.step, 'operation_confirm');
    assert.deepEqual(h.delays, []);
    const tournament = harness(code, { category: 'tournament' });
    await tournament.reply([]);
    assert.equal(tournament.msg.statusCode, 202);
    assert.deepEqual(tournament.delays, []);
  });
}
scenarios(patchGroupTrainingReadback(source), 'maintained router');
test('patch refuses reapplication, missing anchors and a foreign graph', () => {
  assert.throws(() => patchGroupTrainingReadback(patchGroupTrainingReadback(source)), /Already patched/);
  assert.throws(() => patchGroupTrainingReadback(''), /anchor drift/);
  assert.throws(() => composeGroupTrainingReadback(Buffer.from('[]')), /preimage drift/);
});
if (fixture) {
  const live = fs.readFileSync(fixture);
  const { candidateBytes } = composeGroupTrainingReadback(live);
  const original = JSON.parse(live).find(row => row.id === routerId).func;
  test('installed legacy group router stops after one empty self-list', async () => {
    const h = harness(original);
    await h.reply([]);
    assert.equal(h.msg.statusCode, 202);
    assert.deepEqual(h.delays, []);
  });
  scenarios(JSON.parse(candidateBytes).find(row => row.id === routerId).func, 'installed candidate');
}
