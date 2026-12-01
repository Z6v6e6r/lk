import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { composeR3CashRouter } from '../patch_r3_commercial_checkout.mjs';

const nodeSource = name => readFileSync(new URL('../nodered_r3_cash_checkout_nodes/' + name + '.js', import.meta.url), 'utf8');
const source = ['journal', 'join_roster', 'join_release', 'join_return'].map(nodeSource).join('\n');
const run = new Function('msg', 'splitCreateTimingCrypto', 'fixture', `
  const r3CashUrl = { URL };
  const ADMIN_API = "https://provider.test/api/v1";
  const END_USER_API = "https://provider.test/user";
  const isOk = status => status >= 200 && status < 300;
  const resolvePaymentMode = value => value === "subscription" ? value : "one_time";
  const normalizePhone = value => value && "+" + value.replace(/^\\+/, "");
  const r3CashRawAdmin = (ctx, method, path, body) => [Object.assign(msg, { method, url: ADMIN_API + path, payload: body })];
  const endUserRequest = (ctx, path) => [Object.assign(msg, { url: END_USER_API + path })];
  const startVivaAuthorization = () => fixture;
  ${source}
  return { start: r3CashStart, handle: r3CashHandle, stage: r3CashStage, result: r3CashResult, project: r3JoinProjectRoster, redirects: r3JoinRedirects };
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
  msg.responseUrl = msg.url;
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
const binding = "DIRECT_POST_ACK_V1";
const respond = (msg, payload, statusCode = 200) => Object.assign(msg, { payload, statusCode, responseUrl: msg.url });
const booked = { spot: 2, id: 'booking', clientId: actor, exerciseId: 'exercise', studioId: 'studio',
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
    data: { id: booked.id, spot: 2 }, binding,
    intent: { actor, exerciseId: booked.exerciseId, studioId: booked.studioId },
  };
  assert.match(handlers.stage(ctx, 'POST', '/transactions', payload)[9].url, /clients\/fixture-actor\/bookings\/booking$/);
  respond(msg, booked);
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
  const unbound = restart.handlers.stage(restart.ctx, 'POST', '/transactions', sale.payload);
  assert.equal(unbound[1].statusCode, 202);
  assert.equal(unbound[9], undefined);

  respond(winner.msg, { id: tx.id });
  const saved = winner.handlers.handle(winner.ctx)[5].payload;
  assert.equal(saved[0]['inFlight.nonce'], firstInFlight.nonce);
  assert.equal(saved[1].$set['inFlight.providerAckId'], tx.id);
  restart.msg._r3Cash.row.inFlight = { ...firstInFlight, providerAckId: tx.id };
  const read = restart.handlers.stage(restart.ctx, 'POST', '/transactions', sale.payload)[9];
  assert.equal(read.method, 'GET');
  assert.equal(read.url, 'https://provider.test/api/v1/transactions/transaction');
  for (const bad of [{ ...tx, id: 'foreign' }, { ...tx, clientId: 'foreign' },
    { ...tx, cardPaymentStatus: { status: 'CONFIRMED' } }]) {
    respond(restart.msg, bad);
    assert.equal(restart.handlers.handle(restart.ctx)[1].statusCode, 202);
  }
  respond(restart.msg, tx);
  const checkpoint = restart.handlers.handle(restart.ctx)[5].payload;
  assert.equal(checkpoint[0]['inFlight.providerAckId'], tx.id);
  assert.equal(checkpoint[1].$set['checkpoints.transaction'].binding, binding);
});

const page = (rows, extra = {}) => ({ content: rows, number: 0, last: true, totalElements: rows.length, ...extra });
const exercise = { id: 'other-exercise', roomId: 'court', studioId: 'studio', directionId: 1, typeId: 2,
  timeFrom: '2099-12-01T10:00:00Z', timeTo: '2099-12-01T11:00:00Z' };

function startExercise() {
  const current = ingress('create', {});
  const { msg, handlers } = current;
  handlers.handle(null);
  msg.payload = null;
  handlers.handle(null);
  msg.payload = { acknowledged: true, insertedId: msg._r3Cash.id };
  handlers.handle(null);
  const ctx = { step: 'create_exercise', verifiedStudioId: 'studio', date: '2099-12-01' };
  const body = { roomId: exercise.roomId, timeFrom: exercise.timeFrom, timeTo: exercise.timeTo, directionId: 1, typeId: 2 };
  const stage = () => handlers.stage(ctx, 'POST', '/exercises', body);
  const handle = () => handlers.handle(ctx);
  stage();
  return { msg, stage, handle, ctx };
}

test('cash CREATE with a competing Viva exercise after an empty baseline holds without adopting or retrying', () => {
  const active = startExercise();
  active.msg.payload = null;
  assert.equal(active.handle()[9].method, 'GET');
  respond(active.msg, page([]));
  assert.equal(active.handle()[5].operation, 'insertOne');
  active.msg.payload = { acknowledged: true, insertedId: active.msg._r3Cash.scope };
  const inFlight = structuredClone(active.handle()[5].payload[1].$set.inFlight);
  active.msg.payload = mongoAck;
  assert.equal(active.handle()[9].method, 'POST');
  active.msg.error = { code: 'ACK_LOST' };
  assert.equal(active.handle()[1].statusCode, 202);
  const restarted = startExercise();
  restarted.msg._r3Cash.row.inFlight = inFlight;
  // The competing channel's exact singleton is neither queried nor attached.
  respond(restarted.msg, page([exercise]));
  const out = restarted.stage();
  assert.equal(out[1].statusCode, 202);
  assert.equal(out[5], undefined);
  assert.equal(out[9], undefined);
});

test('cash CREATE rejects partial, conflicting and occupied Viva baseline reads', () => {
  const cases = [page([], { last: false }), page([], { totalElements: 1 }), page([], { bookings: [exercise] }),
    page([exercise]), page([exercise, { ...exercise, id: 'second-match' }]),
    page([{ ...exercise, roomId: undefined }]), page([{ ...exercise, timeTo: undefined }])];
  for (const body of cases) {
    const active = startExercise();
    active.msg.payload = null;
    active.handle();
    respond(active.msg, body);
    assert.equal(active.handle()[1].statusCode, 202);
  }
});

test('cash rejects redirected or incomplete direct ACK and holds all historic list-derived checkpoints', () => {
  const current = armTransaction();
  current.msg.payload = mongoAck;
  current.handlers.handle(current.ctx);
  respond(current.msg, { id: tx.id });
  current.msg.responseUrl = 'https://provider.test/other';
  assert.equal(current.handlers.handle(current.ctx)[1].statusCode, 202);
  respond(current.msg, { id: tx.id, transactionId: 'other' });
  assert.equal(current.handlers.handle(current.ctx)[1].statusCode, 202);
  const historical = ingress('join', {});
  historical.handlers.handle(null);
  const op = historical.msg._r3Cash;
  historical.msg.payload = { _id: op.id, actor, fingerprint: op.fingerprint, checkpoints: {
    create_booking: { data: { id: booked.id } }, transaction: { data: { id: tx.id } },
  }, result: { transactionId: tx.id } };
  assert.equal(historical.handlers.handle(null)[1].statusCode, 202);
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
  respond(current.msg, { ...booked, bookingStatus: 'ARCHIVED' });
  const flow = current.handlers.handle(current.ctx);
  assert.equal(flow[1].statusCode, 202);
  assert.equal(flow[5], undefined);
  assert.equal(flow[9], undefined);
});

const nativeGame = () => ({ _id: 'game-document', id: 'fixture-game', tenantKey: 'fixture-tenant', status: 'PAID', revision: 3,
  updatedAt: '2026-01-01T00:00:00Z', settings: { isPrivate: false }, invite: { maxPlayers: 4 },
  booking: { vivaExerciseId: 'exercise', studioId: 'studio', timeFromIso: '2099-12-01T12:00:00Z' },
  organizer: { id: 'host', phone: '+fixture-host' }, participants: [{ id: 'host', phone: '+fixture-host' }], waitlist: [],
  metadata: { bookingIds: ['host-booking'], splitPayment: { enabled: true, shareCount: 4, bookingIds: ['host-booking'],
    payments: [{ clientId: 'host', phone: '+fixture-host', status: 'PAID', spot: 1 }] } },
});
function nativeOperation() {
  const current = armTransaction();
  const { msg } = current;
  const op = msg._r3Cash;
  const { intent, fingerprint } = current.update.payload[1].$set.inFlight;
  op.row.checkpoints.create_booking.game = { documentId: 'game-document', tenantKey: 'fixture-tenant' };
  op.row.checkpoints.transaction = { intent, fingerprint, binding, data: { id: tx.id, status: 'UNPAID', paymentUrl: tx.cardPaymentInfo.paymentUrl } };
  op.row.result = { gameId: op.gameId, paymentRef: op.paymentRef, transactionId: tx.id, bookingId: booked.id,
    exerciseId: booked.exerciseId, toPayMinor: 150000, toPay: 1500, paymentUrl: tx.cardPaymentInfo.paymentUrl, deadlineAt: deadline };
  op.rosterResult = op.row.result;
  op.rosterBookingSpot = 2;
  const game = nativeGame();
  game.r3CashJoinHolds = [{ id: op.id, actor, fingerprint: op.row.fingerprint, exerciseId: booked.exerciseId, spot: 2 }];
  return { ...current, op, game };
}
const applyProjection = (game, { update }) => ({ ...game, ...update.$set, revision: game.revision + (update.$inc?.revision ?? 0) });

test('native JOIN publishes one seat, exact booking and paid amount after replay and late PAID', () => {
  const { op, game, handlers } = nativeOperation();
  const pendingWrite = handlers.project(op, game);
  assert.deepEqual(pendingWrite.filter.r3CashJoinHolds, game.r3CashJoinHolds);
  const pendingGame = applyProjection(game, pendingWrite);
  assert.equal(pendingGame.waitlist.length, 1);
  assert.equal(pendingGame.waitlist[0].status, 'PENDING');
  assert.equal(pendingGame.metadata.splitPayment.payments[1].status, 'PAYMENT_PENDING');
  assert.equal(pendingGame.r3CashJoinHolds.length, 0);
  assert.deepEqual(handlers.project(op, pendingGame), { existing: true });
  op.rosterResult = { ...op.rosterResult, paid: true, toPayMinor: 0, toPay: 0, paidAmountMinor: 150000, paymentUrl: null };
  const settled = handlers.project(op, pendingGame);
  assert.equal(settled.filter.revision, pendingGame.revision);
  assert.equal(settled.filter.membershipMutation, null);
  assert.deepEqual(settled.update.$unset, { resultRosterSnapshot: '' });
  const confirmed = applyProjection(pendingGame, settled);
  assert.deepEqual(confirmed.waitlist, []);
  const [member] = confirmed.participants.filter(row => row.id === actor);
  assert.equal(member.status, 'CONFIRMED');
  const [payment] = confirmed.metadata.splitPayment.payments.filter(row => row.clientId === actor);
  assert.deepEqual([member.bookingId, member.spot, member.membershipId], [payment.bookingId, payment.spot, payment.membershipId]);
  assert.deepEqual([payment.transactionId, payment.amountMinor, payment.status, payment.paymentUrl], [tx.id, 150000, 'PAID', null]);
  assert.deepEqual(handlers.project(op, confirmed), { existing: true });
  op.rosterResult = op.row.result;
  assert.equal(handlers.project(op, confirmed), null, 'a stale UNPAID response cannot reopen confirmed cash');
});

test('native JOIN holds an active closure, ambiguous owner, changed seat and a parallel foreign reference', () => {
  const { op, game, handlers } = nativeOperation();
  const pendingGame = applyProjection(game, handlers.project(op, game));
  op.rosterResult = { ...op.rosterResult, paid: true, toPayMinor: 0, toPay: 0, paidAmountMinor: 150000, paymentUrl: null };
  for (const edit of [
    value => { value.membershipMutation = { kind: 'LEAVE' }; },
    value => { value.canonicalRosterClosedBookingIds = [booked.id]; },
    value => { value.tenantKey = 'foreign-tenant'; },
    value => { value.metadata.splitPayment.payments.push({ clientId: 'another', spot: 2, status: 'PAID' }); },
    value => { value.metadata.splitPayment.payments.push({ clientId: 'another', transactionId: tx.id, spot: 3, status: 'PAID' }); },
    value => { value.waitlist.push({ id: actor, phone, status: 'PENDING', spot: 2 }); },
  ]) {
    const altered = structuredClone(pendingGame);
    edit(altered);
    assert.equal(handlers.project(op, altered), null);
  }
  op.rosterBookingSpot = 3;
  assert.equal(handlers.project(op, pendingGame), null);
});

test('native JOIN reconcile admits only the original actor, game and paid checkout journal', () => {
  const { op } = nativeOperation();
  const resume = ingress('reconcile_join', {});
  assert.equal(resume.handlers.handle(null)[5].operation, 'findOne');
  for (const historical of [null, { ...op.row, gameId: 'other-game' }, { ...op.row, actor: 'other-actor' }]) {
    resume.msg.payload = historical;
    assert.equal(resume.handlers.handle(null)[1].statusCode, 404);
  }
  resume.msg.payload = { ...op.row, result: null, inFlight: { phase: "create_booking" } };
  const pending = resume.handlers.handle(null);
  assert.equal(pending[1].statusCode, 202);
  assert.equal(pending[5], undefined);
  assert.equal(pending[9], undefined);
});

test('generic game PATCH cannot forge, promote or remove a native JOIN payment', () => {
  const guard = new Function('msg', 'body', 'privateGame', `
    const asArray = value => Array.isArray(value) ? value : [];
    const isObj = value => value !== null && typeof value === 'object' && !Array.isArray(value);
    const toStr = value => typeof value === 'string' ? value : null;
    ${nodeSource('generic_patch_fence')}
    return 'continue';`);
  const { op, game, handlers } = nativeOperation();
  const pendingGame = applyProjection(game, handlers.project(op, game));
  const clean = () => structuredClone({ metadata: pendingGame.metadata, waitlist: pendingGame.waitlist });
  assert.equal(guard({}, clean(), pendingGame), 'continue');
  for (const edit of [body => { body.metadata.splitPayment.payments[1].status = 'PAID'; },
    body => { body.waitlist = []; }, body => { body.metadata.splitPayment.payments[1].transactionId = 'other'; }]) {
    const update = clean(); edit(update);
    assert.equal(guard({}, update, pendingGame)[1].statusCode, 409);
  }
  assert.equal(guard({}, clean(), game)[1].statusCode, 409);
});

test('native JOIN generates its bank return on the server and preserves cached callback parameters', () => {
  const { op, handlers } = nativeOperation();
  const original = 'https://cabinet.test/return?keep=1&paymentRef=fixture-operation';
  const result = handlers.redirects(op, { successUrl: original, failUrl: original, failureRedirectUrl: original });
  const enriched = new URL(result.successUrl);
  assert.equal(enriched.searchParams.get('splitCashJoinGame'), op.gameId);
  assert.equal(enriched.searchParams.get('paymentRef'), op.paymentRef);
  assert.equal(enriched.searchParams.get('keep'), '1');
  assert.equal(result.successUrl, result.failUrl);
  assert.equal(result.successUrl, result.failureRedirectUrl);
  assert.equal(handlers.redirects(op, result).successUrl, result.successUrl);
  assert.equal(handlers.redirects(op, { successUrl: 'file:///local' }), null);
});

function openBankReturn(gameId = undefined) {
  const current = ingress('return_join', gameId === undefined ? {} : { gameId });
  const query = current.handlers.handle(null)[5];
  assert.equal(query.operation, 'find');
  assert.equal(query.payload[0].$or[1].paymentRef, key);
  return current;
}

test('bank return recognizes unmarked historical JOIN without trusting its prior payment status', () => {
  const known = openBankReturn();
  const op = known.msg._r3Cash;
  known.msg.payload = [{ _id: op.id, actor, checkpoints: { create_booking: { data: { id: 'legacy' } } },
    result: { mode: 'join', gameId: 'fixture-game', paymentRef: key, paid: true } }];
  const result = known.handlers.handle(null);
  assert.equal(result[1].statusCode, 202);
  assert.equal(result[5], undefined);
  assert.equal(result[9], undefined);
});

test('bank return fails closed on foreign, ambiguous and mismatched marked references', () => {
  for (const [hint, rows, status] of [
    ['different-game', [{ actor }], 404], [undefined, [{ actor: 'someone-else' }], 404], [undefined, [{ actor }, { actor }], 202],
  ]) {
    const current = openBankReturn(hint);
    current.msg.payload = rows.map(row => ({ _id: current.msg._r3Cash.id,
      action: 'join', gameId: 'fixture-game', paymentRef: key, ...row }));
    const result = current.handlers.handle(null);
    assert.equal(result[1].statusCode, status);
    assert.equal(result[9], undefined);
  }
  const missing = openBankReturn();
  missing.msg.payload = [];
  assert.equal(missing.handlers.handle(null)[10].operation, 'find');
  assert.equal(missing.msg.payload[0]['metadata.splitPayment.payments'].$elemMatch.paymentRef, key);
  missing.msg.payload = [{ _id: 'legacy-game' }];
  assert.equal(missing.handlers.handle(null)[1].statusCode, 202);
  missing.msg.payload = [];
  assert.deepEqual(missing.handlers.handle(null)[1].payload, { state: 'NOT_JOIN' });
});

function releaseReturn({ ageMs = 16 * 60 * 1000, rowUpdate = {} } = {}) {
  const current = openBankReturn();
  const { msg, handlers } = current;
  const op = msg._r3Cash;
  const row = { _id: op.id, actor, fingerprint: 'fixture-durable-fingerprint', action: 'join',
    gameId: 'fixture-game', paymentRef: key, checkpoints: {}, createdAt: new Date(Date.now() - ageMs).toISOString(), ...rowUpdate };
  const hold = { id: op.id, actor, fingerprint: row.fingerprint, exerciseId: booked.exerciseId, spot: 2 };
  const game = nativeGame();
  game.r3CashJoinHolds = [hold, { id: 'other-hold', actor: 'other-actor', fingerprint: 'other', exerciseId: booked.exerciseId, spot: 3 }];
  msg.payload = [row];
  return { op, game, hold, row, msg, handlers };
}

test('expired JOIN release seals the existing dispatch latch before its exact game CAS', () => {
  const { msg, handlers, row, game, hold } = releaseReturn();
  assert.equal(handlers.handle(null)[10].operation, 'find');
  msg.payload = [game];
  assert.equal(handlers.handle(null)[5].operation, 'findOne');
  msg.payload = row;
  const scopeQuery = handlers.handle(null)[5].payload[0];
  msg.payload = { ...scopeQuery, owner: row._id };
  const [filter, update, options] = handlers.handle(null)[5].payload;
  assert.deepEqual(filter, { _id: row._id, actor, fingerprint: row.fingerprint, action: 'join', gameId: row.gameId,
    checkpoints: { $eq: {} }, inFlight: { $exists: false }, result: { $exists: false } });
  assert.deepEqual(options, { writeConcern: { w: 'majority', j: true } });
  assert.equal(update.$set.inFlight.phase, 'join_hold_released');
  msg.payload = { ...mongoAck, matchedCount: 0, modifiedCount: 0 };
  const lost = handlers.handle(null);
  assert.equal(lost[1].statusCode, 202);
  assert.equal(lost[10], undefined);
  msg.payload = mongoAck;
  const [gameFilter, gameUpdate] = handlers.handle(null)[10].payload;
  assert.deepEqual(gameFilter.r3CashJoinHolds, game.r3CashJoinHolds);
  assert.deepEqual(gameUpdate.$set.r3CashJoinHolds, [
    { ...hold, state: 'RELEASED', releasedAt: update.$set.inFlight.releasedAt }, game.r3CashJoinHolds[1],
  ]);
  assert.equal(gameUpdate.$set.metadata, undefined);
  msg.payload = mongoAck;
  assert.equal(handlers.handle(null)[1].payload.state, 'RELEASED');
});

test('JOIN cleanup does not release a young, dispatched or checkpointed checkout', () => {
  const young = releaseReturn({ ageMs: 2000 });
  for (const current of [young, releaseReturn({ rowUpdate: { result: { transactionId: 'old' } } }),
    releaseReturn({ rowUpdate: { inFlight: { phase: 'create_booking' } } }),
    releaseReturn({ rowUpdate: { checkpoints: { create_booking: { binding, data: { id: 'booked' } } } } }),
  ]) {
    const { msg, handlers, game, row } = current;
    const first = handlers.handle(null);
    if (!first[10]) {
      assert.equal(first[1].statusCode, 202);
      continue;
    }
    msg.payload = [game]; handlers.handle(null);
    msg.payload = row;
    const held = handlers.handle(null);
    assert.equal(held[1].statusCode, 202);
    assert.equal(held[5], undefined);
    assert.equal(held[9], undefined);
  }
});

test('JOIN release resumes after a lost game CAS acknowledgement and preserves the tombstone', () => {
  const { msg, row, handlers, game, hold } = releaseReturn();
  row.inFlight = { ...hold, phase: 'join_hold_released', documentId: game._id, releasedAt: '2026-01-01T10:00:00Z' };
  handlers.handle(null);
  msg.payload = [game]; handlers.handle(null);
  msg.payload = row;
  assert.equal(handlers.handle(null)[10].operation, 'updateOne');
  msg.payload = { ...mongoAck, matchedCount: 0, modifiedCount: 0 };
  assert.equal(handlers.handle(null)[1].statusCode, 202);
  const restart = releaseReturn();
  restart.msg.payload = [row]; restart.handlers.handle(null);
  restart.game.r3CashJoinHolds[0] = { ...hold, state: 'RELEASED', releasedAt: row.inFlight.releasedAt };
  restart.msg.payload = [restart.game]; restart.handlers.handle(null);
  restart.msg.payload = row;
  const result = restart.handlers.handle(null);
  assert.equal(result[1].payload.state, 'RELEASED');
  assert.equal(result[9], undefined);
  assert.equal(result[10], undefined);
});

test('legacy JOIN hold uses the newer game timestamp and does not expire from an old journal alone', () => {
  const { msg, handlers, row, game } = releaseReturn();
  game.updatedAt = new Date().toISOString();
  handlers.handle(null);
  msg.payload = [game]; handlers.handle(null);
  msg.payload = row;
  const result = handlers.handle(null);
  assert.equal(result[1].statusCode, 202);
  assert.equal(result[5], undefined);
});
