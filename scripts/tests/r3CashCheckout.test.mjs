import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { composeR3CashRouter } from '../patch_r3_commercial_checkout.mjs';

const source = readFileSync(new URL('../nodered_r3_cash_checkout_nodes/journal.js', import.meta.url), 'utf8');
const run = new Function('msg', 'splitCreateTimingCrypto', 'fixture', `
  const ADMIN_API = "https://provider.test/api/v1";
  const END_USER_API = "https://provider.test/user";
  const isOk = status => status >= 200 && status < 300;
  const resolvePaymentMode = value => value === "subscription" ? value : "one_time";
  const normalizePhone = value => value;
  const r3CashRawAdmin = (ctx, method, path, body) => [Object.assign(msg, { method, url: ADMIN_API + path, payload: body })];
  const endUserRequest = (ctx, path) => [Object.assign(msg, { url: END_USER_API + path })];
  const startVivaAuthorization = () => fixture;
  ${source}
  return { start: r3CashStart, handle: r3CashHandle, stage: r3CashStage, result: r3CashResult };
`);
const call = msg => run(msg, crypto);
const actor = 'fixture-actor';
const phone = 'fixture-phone';
const key = 'fixture-operation';
const deadline = '2099-12-01T10:00:00Z';

function ingress(action, body, explicit = true) {
  const msg = { payload: { clientId: actor, clientPhone: phone, paymentRef: key, ...body },
    req: { params: { gameId: 'fixture-game' }, headers: { authorization: 'Bearer fixture',
      ...(explicit ? { 'idempotency-key': key } : {}) } } };
  const handlers = call(msg);
  handlers.start(action);
  msg.statusCode = 200;
  msg.payload = { id: actor, phone };
  return { msg, handlers };
}

test('cash operation key binds action, actor and parameters and accepts the legacy body key', () => {
  const fresh = ingress('create', { roomId: 'fixture-room', day: 'fixture-date' }, false);
  assert.equal(fresh.handlers.handle(null)[5].operation, 'findOne');
  assert.equal(fresh.msg._r3Cash.key, key);
  fresh.msg.payload = null;
  assert.equal(fresh.handlers.handle(null)[5].operation, 'insertOne');
  const persisted = structuredClone(fresh.msg._r3Cash.row);
  for (const [action, edit] of [['join', {}], ['create', { roomId: 'elsewhere' }]]) {
    const changed = ingress(action, edit);
    changed.handlers.handle(null);
    changed.msg.payload = persisted;
    assert.equal(changed.handlers.handle(null)[1].statusCode, 409);
  }
  const differentActor = ingress('create', { clientId: 'foreign-actor' });
  assert.equal(differentActor.handlers.handle(null)[1].statusCode, 403);
  const original = ingress('create', { day: 'fixture-date', roomId: 'fixture-room' });
  original.handlers.handle(null);
  original.msg.payload = persisted;
  assert.ok(original.handlers.handle(null)[6], 'canonical payload ordering retains the original operation');
});

const sale = {
  ctx: { action: 'join', step: 'transaction', clientId: actor, exerciseId: 'exercise', studioId: 'studio',
    bookingId: 'booking', shareAmountMinor: 150000, deadlineAt: deadline },
  payload: { products: [{ id: 'tariff', type: 'SERVICE', discount: 850000, bookingIds: ['booking'] }] },
};
const tx = { id: 'transaction', clientId: actor, bookingIds: ['booking'], exerciseId: 'exercise', studioId: 'studio',
  products: [{ id: 'tariff', type: 'SERVICE', count: 1, discount: 850000, bookingIds: ['booking'] }],
  status: 'UNPAID', toPay: 150000, currency: 'RUB', paymentDueDate: deadline,
  cardPaymentInfo: { status: 'NEW', paymentUrl: 'https://bank.test/fixture' } };
const mongoAck = { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
const booked = { id: 'booking', clientId: actor, exerciseId: 'exercise', studioId: 'studio',
  paymentType: 'ON_PLACE', isCancelled: false, status: 'ACTIVE' };

function armTransaction() {
  const { msg, handlers } = ingress('join', {});
  handlers.handle(null);
  msg.payload = null;
  handlers.handle(null);
  msg.payload = { acknowledged: true, insertedId: msg._r3Cash.id };
  handlers.handle(null);
  const { ctx, payload } = structuredClone(sale);
  msg._r3Cash.row.checkpoints.create_booking = {
    data: { id: booked.id },
    intent: { actor, exerciseId: booked.exerciseId, studioId: booked.studioId },
  };
  assert.match(handlers.stage(ctx, 'POST', '/transactions', payload)[9].url, /clients\/fixture-actor\/bookings\/booking$/);
  msg.payload = booked;
  const update = handlers.handle(ctx)[5];
  return { msg, handlers, ctx, update };
}

test('parallel cash transactions require the winning majority CAS and a restart never repeats POST', () => {
  const winner = armTransaction();
  const cas = structuredClone(winner.update.payload);
  assert.deepEqual(cas[0].inFlight, { $exists: false });
  assert.deepEqual(cas[0]['checkpoints.transaction'], { $exists: false });
  assert.deepEqual(cas[2], { writeConcern: { w: 'majority', j: true } });
  const firstInFlight = cas[1].$set.inFlight;
  const loser = armTransaction();
  loser.msg.payload = { ...mongoAck, matchedCount: 0, modifiedCount: 0 };
  assert.equal(loser.handlers.handle(loser.ctx)[1].statusCode, 202);
  winner.msg.payload = mongoAck;
  assert.equal(winner.handlers.handle(winner.ctx)[9].method, 'POST');

  const restart = armTransaction();
  restart.msg._r3Cash.row.inFlight = firstInFlight;
  const recovery = restart.handlers.stage(restart.ctx, 'POST', '/transactions', sale.payload)[9];
  assert.equal(recovery.method, 'GET');
  assert.match(recovery.url, /transactions\?clientId=/);
  restart.msg.payload = { content: [], last: true, number: 0, totalElements: 0 };
  assert.equal(restart.handlers.handle(restart.ctx)[1].statusCode, 202);

  restart.handlers.stage(restart.ctx, 'POST', '/transactions', sale.payload);
  restart.msg.payload = { content: [tx], last: true, number: 0, totalElements: 1 };
  const checkpoint = restart.handlers.handle(restart.ctx)[5].payload;
  assert.equal(checkpoint[0]['inFlight.nonce'], firstInFlight.nonce);
  assert.equal(checkpoint[1].$set['checkpoints.transaction'].data.id, 'transaction');
});

test('cash recovery refuses a partial page, duplicate payment links and divergent card evidence', () => {
  for (const [rows, last] of [
    [[tx], false], [[tx, { ...tx, id: 'foreign', toPay: 1 }], true],
    [[{ ...tx, cardPaymentStatus: { status: 'CONFIRMED' } }], true],
    [[{ ...tx, clientId: 'foreign' }], true],
  ]) {
    const current = armTransaction();
    current.msg._r3Cash.row.inFlight = structuredClone(current.update.payload[1].$set.inFlight);
    current.handlers.stage(current.ctx, 'POST', '/transactions', sale.payload);
    current.msg.payload = { content: rows, number: 0, totalElements: rows.length, last };
    assert.equal(current.handlers.handle(current.ctx)[1].statusCode, 202);
  }
});

test('late cash settlement returns the same IDs with a zero balance and no link', () => {
  const current = armTransaction();
  const { intent, fingerprint } = current.update.payload[1].$set.inFlight;
  const op = current.msg._r3Cash;
  op.row.checkpoints.transaction = { intent, fingerprint, data: { id: tx.id, status: 'UNPAID' } };
  op.row.result = { transactionId: tx.id, bookingId: 'booking', toPayMinor: 150000, toPay: 1500 };
  op.step = 'result_read';
  current.msg.payload = { ...tx, status: 'PAID', cardPaymentInfo: { status: 'CONFIRMED' } };
  assert.match(current.handlers.handle(current.ctx)[9].url, /bookings\/booking$/);
  current.msg.payload = { ...booked, isCancelled: true };
  assert.equal(current.handlers.handle(current.ctx)[1].statusCode, 202);
  current.msg.payload = { ...booked, paymentType: 'ONE_TIME', transactionId: tx.id, paid: true };
  const response = current.handlers.handle(current.ctx)[1];
  assert.equal(response.statusCode, 201);
  assert.deepEqual(response.payload, { transactionId: tx.id, bookingId: 'booking', toPayMinor: 0, toPay: 0,
    paid: true, paymentUrl: null, paidAmountMinor: 150000, settlementState: 'CONFIRMED' });
});

test('cash source composes over the tracked split router and validates the private preimage', () => {
  const router = readFileSync(new URL('../nodered_games_nodes/fn_split_router.js', import.meta.url), 'utf8');
  assert.doesNotThrow(() => new Function(composeR3CashRouter(router)));
});

test('CREATE resume cannot start a fresh provider operation even with an authenticated owner', () => {
  const request = ingress('resume_create', { roomId: 'fixture-room' });
  assert.equal(request.handlers.handle(null)[5].operation, 'findOne');
  for (const row of [null, { _id: request.msg._r3Cash.id, actor, fingerprint: request.msg._r3Cash.fingerprint, checkpoints: {} }]) {
    request.msg.payload = row;
    assert.equal(request.handlers.handle(null)[1].statusCode, 404);
  }
  request.msg.payload = { _id: request.msg._r3Cash.id, actor, fingerprint: request.msg._r3Cash.fingerprint,
    inFlight: { phase: 'create_exercise' } };
  assert.ok(request.handlers.handle(null)[6], 'only the admitted retry resumes its original operation');
});

test('cash cannot arm a transaction from an archived booking checkpoint', () => {
  const current = armTransaction();
  current.handlers.stage(current.ctx, 'POST', '/transactions', sale.payload);
  current.msg.payload = { ...booked, bookingStatus: 'ARCHIVED' };
  const flow = current.handlers.handle(current.ctx);
  assert.equal(flow[1].statusCode, 202);
  assert.equal(flow[5], undefined);
  assert.equal(flow[9], undefined);
});
