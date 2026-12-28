import test from 'node:test';
import assert from 'node:assert/strict';
import { syncZavidovoGame, zavidovoCandidates } from '../lib/zavidovoCancellationSync.mjs';

const studioId = '35a83a42-cf68-4c1c-ba1a-7fb5f1c744e9';
const roomId = '82bae79d-8df6-4690-a8af-41264f0b7117';
const stamp = '2026-12-19T13:00:00Z';
const clock = Date.parse('2026-12-21T00:00:00Z');

function fixture(paid = true, ordinary = false) {
  const date = ordinary ? '2026-12-26' : '2026-12-20';
  const from = date + 'T15:00:00+03:00', to = date + 'T16:00:00+03:00';
  const ref = (ordinary ? 'court1-' : 'zav1-') + 'fixture-checkout';
  const game = { _id: (ordinary ? 'schedule1:' : 'zav1:') + 'iSkq6G:seat', id: 'pay_' + ref,
    tenantKey: 'iSkq6G', status: paid ? 'PAID' : 'PAYMENT_PENDING', revision: 2, archived: false,
    organizer: { id: 'actor' }, updatedAt: stamp, settings: { payMode: 'self' }, participants: [],
    booking: { exerciseId: 'event', date, studioId, roomId, bookingIds: ['seat'], timeFromIso: from,
      timeToIso: to, timeFrom: '15:00', timeTo: '16:00', durationMinutes: 60 },
    payment: { paid, paymentRef: ref, transactionId: 'tx', bookingIds: ['seat'], amount: 1000, paymentMethod: 'WIDGET' },
    metadata: { paymentRef: ref, schedulePaymentVersion: 1, scheduleTransactionBound: true,
      bookingIds: ['seat'], source: 'games_widget' } };
  const seat = { id: 'seat', client: { id: 'actor' }, exerciseId: 'event', transactionId: 'tx',
    studio: { id: studioId }, room: { id: roomId }, exerciseDate: from, exerciseDateTo: to,
    isCancelled: true, cancelled: true, cancelledAt: stamp };
  const claim = paid ? { _id: 'viva_transaction:tx', bookingId: 'seat', gameId: game.id, transactionId: 'tx',
    clientId: 'actor', exerciseId: 'event', paymentRef: ref } : null;
  const ex = { id: 'event', room: { id: roomId }, studio: { id: studioId }, timeFrom: from, timeTo: to };
  const tx = { id: 'tx', client: { id: 'actor' }, paymentStudio: { id: studioId }, sum: 100000, toPay: 100000,
    transactionFormat: 'BOOKING_PAYMENT_SERVICE', paymentMethod: 'WIDGET', paymentDueDate: stamp,
    paymentLegs: [{ amountKopecks: 100000, source: 'CARD_ONLINE' }], receipts: [],
    products: [{ count: 1, type: 'ADVANCE_SUB_SERVICE', cost: 100000, paymentBookingIds: ['seat'] }],
    ...(paid ? { status: 'REFUND', refundSum: 100000, paymentDate: stamp, refundedAt: stamp,
      transactionRefunds: [{ status: 'COMPLETED', refundSum: 100000, totalRefunded: 100000, refundDate: stamp }],
      cardPaymentInfo: { status: 'CONFIRMED' } } : { status: 'UNPAID', transactionRefunds: [],
      cardPaymentInfo: { status: 'REJECTED', declineOutcome: 'EXPIRED' } }) };
  const page = { number: 0, totalPages: 1, last: true, totalElements: 1, content: [structuredClone(seat)] };
  const ctx = { game, seat, claim, tx, ex, page, writes: 0, saved: null, calls: [], time: clock };
  ctx.run = (apply = true) => syncZavidovoGame(game, { apply, now: () => ctx.time,
    read: async path => {
      ctx.calls.push(path);
      if (path === '/api/v1/clients/actor/bookings/seat') return seat;
      if (path === '/api/v1/transactions/tx') return tx;
      if (path === '/api/v1/exercises/event') return ex;
      assert.equal(path, '/api/v1/exercises/event/bookings?showCancelled=true&size=200&page=0');
      if (ctx.delay) ctx.time += 31000;
      return page;
    },
    findClaim: async key => { assert.equal(key, 'viva_transaction:tx'); return ctx.claim; },
    update: async (filter, change, options) => {
      ctx.writes++;
      ctx.request = { filter, change, options };
      if (ctx.race) return;
      ctx.saved = structuredClone(game);
      for (const [k, v] of Object.entries(change.$set)) {
        if (k.startsWith('metadata.')) ctx.saved.metadata[k.slice(9)] = v;
        else ctx.saved[k] = v;
      }
      ctx.saved.revision += change.$inc.revision;
      if (ctx.lost) throw Error('lost');
    },
    reload: async () => ctx.saved });
  return ctx;
}

for (const paid of [true, false]) {
  const outcome = paid ? 'REFUND' : 'REJECTED';
  test(outcome + ' requires proof and preserves the payment, even on lost ACK', async () => {
    const f = fixture(paid);
    assert.equal(await f.run(false), outcome);
    assert.equal(f.writes, 0);
    f.lost = true;
    assert.equal(await f.run(), 'synced_' + outcome);
    assert.equal(f.writes, 1);
    assert.equal(f.saved.status, 'CANCELLED');
    assert.equal(f.saved.archived, true);
    assert.deepEqual(f.saved.payment, f.game.payment);
    assert.equal(f.saved.metadata.cancellationReconciliation.paymentOutcome, outcome);
    assert.deepEqual(f.request.filter.$expr.$eq, ['$$ROOT', { $literal: f.game }]);
    assert.deepEqual(f.request.options, { upsert: false, writeConcern: { w: 'majority', j: true } });
    assert.equal(await syncZavidovoGame(f.saved, {}), 'excluded');
  });
}
test('a moved paid reservation requires the original claim and the current exercise', async () => {
  const f = fixture();
  f.seat.room.id = f.ex.room.id = 'moved';
  f.seat.exerciseDate = f.ex.timeFrom = '2026-12-20T16:00:00+03:00';
  f.seat.exerciseDateTo = f.ex.timeTo = '2026-12-20T17:00:00+03:00';
  assert.equal(await f.run(), 'synced_REFUND');
  assert.deepEqual(f.saved.booking, f.game.booking);
});
test('later self checkout remains scoped to this studio and its own key', async () => {
  const f = fixture(true, true);
  assert.equal(zavidovoCandidates(clock)['booking.studioId'], studioId);
  assert.equal(await f.run(), 'synced_REFUND');
});
test('active or replaced, wrong party, partial refund, stale or incomplete evidence cannot archive', async () => {
  for (const change of [
    f => f.seat.isCancelled = false, f => f.seat.client.id = 'another', f => f.seat.transactionId = 'another',
    f => f.seat.clientSubscriptionId = 'sub', f => f.tx.status = 'PAID', f => f.tx.refundSum--,
    f => f.tx.transactionRefunds[0].status = 'PENDING', f => f.tx.transactionRefunds[0].totalRefunded--,
    f => f.claim = null, f => f.claim.bookingId = 'different', f => f.tx.paymentStudio.id = 'different',
    f => f.ex.room.id = 'moved', f => f.tx.products[0].paymentBookingIds.push('another'),
    f => f.page.last = false, f => f.page.totalElements++, f => f.page.number++, f => f.delay = true,
    f => { f.page.totalElements++; f.page.content.push({ id: 'new', isCancelled: false }); },
  ]) {
    const f = fixture(); change(f); await f.run(); assert.equal(f.writes, 0, String(change));
  }
});
test('ambiguous refusals and conflicting money evidence fail closed', async () => {
  for (const change of [
    f => f.tx.cardPaymentInfo.declineOutcome = 'UNKNOWN', f => f.tx.cardPaymentInfo.paid = true,
    f => f.tx.paidAt = stamp, f => f.tx.paidAmountMinor = 1, f => f.tx.receipts.push({ status: 'paid' }),
    f => f.tx.receiptPending = true, f => f.tx.paymentLegs[0].settled = true, f => f.claim = {},
    f => f.tx.paymentDueDate = '2099-12-25T00:00:00Z', f => f.tx.products[0].refundSum = 1,
  ]) {
    const f = fixture(false); change(f); assert.equal(await f.run(), 'unverified', String(change)); assert.equal(f.writes, 0);
  }
});
test('no provider reads for other clubs, split games, modified bindings or membership mutations', async () => {
  for (const change of [
    f => f.game.booking.studioId = 'other', f => f.game.metadata.splitPayment = {}, f => f.game.tenantKey = 'other',
    f => f.game.membershipMutation = {}, f => f.game._id = 'foreign', f => f.game.metadata.bookingIds = ['other'],
  ]) {
    const f = fixture(); change(f); assert.equal(await f.run(), 'excluded'); assert.equal(f.calls.length, 0);
  }
});
test('a concurrent modification wins without retry', async () => {
  const f = fixture(); f.race = true;
  assert.equal(await f.run(), 'conflict');
  assert.equal(f.writes, 1);
});

function movedOpening() {
  const f = fixture();
  const b = f.game.booking;
  const before = { roomId, timeFromIso: b.timeFromIso, timeToIso: b.timeToIso, slotId: 'original' };
  const timeFromIso = '2026-12-20T14:45:00+03:00', timeToIso = '2026-12-20T15:45:00+03:00';
  const after = { roomId, timeFromIso, timeToIso, slotId: 'moved' };
  Object.assign(b, after, { timeFrom: '14:45', timeTo: '15:45', startTs: Date.parse(timeFromIso), endTs: Date.parse(timeToIso) });
  f.game.audit = { events: [{ payload: { scheduleCorrection: { before, after } } }] };
  f.seat.exerciseDate = f.ex.timeFrom = timeFromIso;
  f.seat.exerciseDateTo = f.ex.timeTo = timeToIso;
  return f;
}

test('off-grid opening transfer retains refund, replacement and concurrency safeguards', async () => {
  const f = movedOpening();
  assert.equal(await f.run(false), 'REFUND');
  assert.equal(f.writes, 0);
  assert.equal(await f.run(), 'synced_REFUND');
  assert.deepEqual(f.saved.booking, f.game.booking);
  for (const change of [
    x => x.tx.refundSum--,
    x => { x.page.totalElements++; x.page.content.push({ id: 'new', isCancelled: false }); },
  ]) {
    const x = movedOpening();
    change(x);
    assert.equal(await x.run(), 'unverified');
    assert.equal(x.writes, 0);
  }
  const race = movedOpening();
  race.race = true;
  assert.equal(await race.run(), 'conflict');
  assert.equal(race.writes, 1);
});

test('reject off-grid opening games without a single matching, tariff-preserving paid move', async () => {
  for (const change of [
    g => { delete g.audit; }, g => g.audit.events.push(g.audit.events[0]),
    g => g.audit.events[0].payload.scheduleCorrection.after.roomId = 'other',
    g => g.audit.events[0].payload.scheduleCorrection.before.timeFromIso = g.booking.timeFromIso,
    g => g.payment.amount++, g => g.booking.durationMinutes--, g => g.booking.startTs++,
    g => g.booking.roomId = 'invalid', g => g.booking.timeFrom = '14:46',
    g => { g.status = 'PAYMENT_PENDING'; g.payment.paid = false; },
  ]) {
    const x = movedOpening();
    change(x.game);
    assert.equal(await x.run(), 'excluded');
    assert.equal(x.calls.length, 0);
  }
});
