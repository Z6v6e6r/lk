import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { composeR3CashRouter } from '../patch_r3_commercial_checkout.mjs';
import { composeSyntheticCashRoster } from '../build_r3_native_join_fixture.mjs';

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const body = read('../nodered_r3_native_join_nodes/cash_roster.js');
const run = new Function('msg', 'fixtureEnabled', `
  const readEnv = () => fixtureEnabled ? "fixture-only" : undefined;
  const r3CashRecord = value => Boolean(value && typeof value === "object" && !Array.isArray(value));
  const r3CashResponse = (status, data) => ({ status, data });
  const r3CashPending = () => r3CashResponse(202);
  const r3CashConflict = () => r3CashResponse(409);
  const r3CashMatched = () => msg.payload?.acknowledged === true && msg.payload?.matchedCount === 1 && msg.payload?.modifiedCount === 1;
  const r3CashStage = (ctx, method, path, body) => ({ method, path, body });
  const normalizePhone = value => value == null ? null : "+" + String(value).replace(/\\D/g, "");
  const r3CashDbOptions = { writeConcern: { w: "majority", j: true } };
  const r3CashEcho = (values, expected) => values.filter(value => value !== undefined).every(value => value === expected);
  ${body}
  return { enabled: r3JoinEnabled, reserve: r3JoinReserve, handle: r3JoinHandle, confirm: r3JoinConfirm };
`);
const actor = 'fixture-guest';
const owner = 'fixture-owner';
const exercise = 'fixture-exercise';
const bookingId = 'guest-booking';
const transactionId = 'guest-transaction';

function fixture() {
  const ops = { id: 'operation:fixture-key', actor, gameId: 'fixture-game', fingerprint: 'fixture-intent',
    body: { clientPhone: '+fixture-phone' },
    row: { checkpoints: {
      create_booking: { data: { id: bookingId }, intent: { actor, exerciseId: exercise } },
      transaction: { data: { id: transactionId }, intent: { actor, bookingId, amount: 150000 } },
    } } };
  const game = { _id: 'mongo-fixture', id: ops.gameId, tenantKey: null, archived: false, status: 'PAID',
    booking: { exerciseId: exercise, vivaExerciseId: exercise },
    payment: { paid: true, bookingIds: ['owner-booking'], paymentRef: 'owner-payment-ref' },
    organizer: { id: owner }, settings: { isPrivate: false }, invite: { maxPlayers: 2 },
    participants: [{ id: owner }], waitlist: [], updatedAt: '2026-12-01T10:00:00Z',
    metadata: { bookingIds: ['owner-booking'], splitPayment: {
      enabled: true, shareCount: 2, vivaExerciseId: exercise, organizerBookingId: 'owner-booking',
      payments: [{ role: 'ORGANIZER', status: 'PAYMENT_PENDING', clientId: owner,
        bookingId: 'owner-booking', paymentRef: 'owner-payment-ref', spot: 1 }],
    } } };
  const msg = { _r3Cash: ops };
  const handlers = run(msg, true);
  const ctx = { exerciseId: exercise, gameId: ops.gameId };
  const paid = { paid: true, toPayMinor: 0, paidAmountMinor: 150000, bookingId, transactionId,
    exerciseId: exercise, spot: 2, paymentRef: 'guest-payment-ref' };
  const reserve = () => {
    handlers.reserve(ctx, 'POST', '/fixture/bookings', { mode: 'fixture' });
    msg.payload = [game];
    return handlers.handle(ctx);
  };
  return { ops, game, msg, handlers, ctx, paid, reserve };
}

test('the synthetic roster wiring is default off and composes only behind the exact flag', () => {
  const router = read('../nodered_games_nodes/fn_split_router.js');
  const source = composeSyntheticCashRoster(composeR3CashRouter(router));
  assert.doesNotThrow(() => new Function(source));
  assert.equal(run({}, false).enabled(), false);
  assert.throws(() => composeSyntheticCashRoster(router), /source drift/);
});

test('native JOIN holds a single free spot with majority CAS before a Viva booking may dispatch', () => {
  const f = fixture();
  const request = f.reserve()[10];
  assert.equal(request.operation, 'updateOne');
  assert.equal(request.payload[0].updatedAt, f.game.updatedAt);
  assert.deepEqual(request.payload[0].lk1SyntheticCashJoin, { $exists: false });
  assert.equal(request.payload[1].$set.lk1SyntheticCashJoin[0].spot, 2);
  assert.deepEqual(request.payload[2], { writeConcern: { w: 'majority', j: true } });
  f.msg.payload = { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
  assert.equal(f.handlers.handle(f.ctx).status, 202);
  f.msg.payload = { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
  assert.equal(f.handlers.handle(f.ctx).body.spot, 2);
});

test('a different actor or stale spot cannot bypass an existing native hold', () => {
  const f = fixture();
  const first = f.reserve()[10];
  f.game.lk1SyntheticCashJoin = first.payload[1].$set.lk1SyntheticCashJoin;
  f.ops.id = 'operation:second-key';
  f.ops.actor = 'different-guest';
  assert.equal(f.reserve().status, 409);
  f.game.tenantKey = 'wrong-tenant';
  assert.equal(f.reserve().status, 202);
});

test('only exact paid evidence can move the held seat and its payment to the same roster CAS', () => {
  const f = fixture();
  f.game.lk1SyntheticCashJoin = f.reserve()[10].payload[1].$set.lk1SyntheticCashJoin;
  assert.equal(f.handlers.confirm({ ...f.paid, paidAmountMinor: 1 }).status, 202);
  assert.equal(f.handlers.confirm({ ...f.paid, transactionId: 'another-tx' }).status, 202);
  f.handlers.confirm(f.paid);
  f.msg.payload = [f.game];
  const write = f.handlers.handle(f.ctx)[10];
  const [filter, { $set }, writeConcern] = write.payload;
  assert.equal(filter.lk1SyntheticCashJoin[0].state, 'HELD');
  assert.equal($set.lk1SyntheticCashJoin[0].state, 'PARTICIPANT');
  assert.equal($set.participants[1].bookingId, bookingId);
  assert.equal($set['metadata.splitPayment.payments'][1].amountMinor, 150000);
  assert.equal($set['metadata.splitPayment.payments'][1].paymentUrl, null);
  assert.deepEqual(writeConcern, { writeConcern: { w: 'majority', j: true } });

  f.msg.error = { message: 'synthetic write ACK lost' };
  assert.equal(f.handlers.handle(f.ctx).status, 202);
  delete f.msg.error;
  f.game.lk1SyntheticCashJoin = $set.lk1SyntheticCashJoin;
  f.game.participants = $set.participants;
  f.game.metadata.splitPayment.payments = $set['metadata.splitPayment.payments'];
  f.handlers.confirm(f.paid);
  f.msg.payload = [f.game];
  const replay = f.handlers.handle(f.ctx);
  assert.equal(replay.status, 201);
  assert.equal(replay.data.canonicalConfirmed, true);
  assert.equal(replay.data.replayed, true);
  f.game.canonicalRosterClosedBookingIds = [bookingId];
  f.handlers.confirm(f.paid);
  f.msg.payload = [f.game];
  assert.equal(f.handlers.handle(f.ctx).status, 202);
});

test('historical PAID without a native hold cannot create a participant by replay', () => {
  const f = fixture();
  f.handlers.confirm(f.paid);
  f.msg.payload = [f.game];
  assert.equal(f.handlers.handle(f.ctx).status, 202);
  assert.equal(f.game.participants.length, 1);
  assert.equal(f.game.metadata.splitPayment.payments.length, 1);
});
