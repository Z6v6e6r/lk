import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { composeZavidovoPayment } from '../lib/gameScheduleRelease.mjs';
import { openingBooking, openingInvoice } from '../lib/zavidovoPayment.mjs';

const studioId = '35a83a42-cf68-4c1c-ba1a-7fb5f1c744e9';
const roomId = '82bae79d-8df6-4690-a8af-41264f0b7117';
const paymentRef = 'zav1-fixture-checkout';
const url = 'https://pay.vivacrm.ru/fixture';
const organizer = { id: 'player', phone: '7' + '0'.repeat(10), name: 'Test' };
const exerciseDate = '2026-12-20T15:00:00+03:00';
const payload = {
  status: 'PAYMENT_PENDING', organizer, participants: [organizer], paymentRef,
  payment: { paid: false, paymentUrl: url, transactionId: 'tx', bookingIds: ['booking'],
    paymentMethod: 'WIDGET', amount: 1000, paymentRef },
  booking: { studioId, roomId, bookingIds: ['booking'], exerciseId: 'event', date: '2026-12-20',
    timeFrom: '15:00', timeTo: '16:00', timeFromIso: exerciseDate,
    timeToIso: '2026-12-20T16:00:00+03:00', durationMinutes: 60 },
  settings: { payMode: 'self' },
  metadata: { paymentRef, source: 'games_widget', bookingIds: ['booking'], schedulePaymentVersion: 1 },
};
const tx = { id: 'tx', paymentLegs: [{ source: 'CARD_ONLINE', amountKopecks: 100000 }], sum: 100000, toPay: 100000, client: { id: 'player' }, paymentStudio: { id: studioId },
  products: [{ paymentBookingIds: ['booking'], linkedExerciseId: null }], transactionFormat: 'BOOKING_PAYMENT_SERVICE',
  paymentMethod: 'WIDGET', status: 'WAITING', paymentDueDate: new Date(Date.now() + 600000).toISOString(),
  cardPaymentInfo: { status: 'NEW', paymentUrl: url } };
const booking = { id: 'booking', client: tx.client, studio: tx.paymentStudio, room: { id: roomId }, exerciseDate,
  isCancelled: false, cancelled: false, exerciseDuration: 'PT1H', cost: null, transactionId: 'tx', exerciseId: 'event' };
const paid = { ...tx, status: 'PAID', toPay: 0, paymentDate: new Date().toISOString(), cardPaymentInfo: { status: 'PAID' } };
test('opening checks the transaction sum and the exact reservation even when cost and linkedExerciseId are null', () => {
  assert.ok(openingBooking(payload, booking));
  assert.ok(openingInvoice(payload, tx, true));
  assert.ok(openingInvoice(payload, paid, false));
  assert.ok(!openingInvoice(payload, tx, false));
  for (const change of [{ toPay: 50000 }, { discount: 1 }, { paymentLegs: [{ source: 'CARD_ONLINE', amountKopecks: 50000 }] },
    { cardPaymentInfo: { status: 'FAILED' } }, { cardPaymentInfo: { status: 'CHARGEBACK' } }]) {
    assert.ok(!openingInvoice(payload, { ...paid, ...change }, false));
  }
  assert.ok(!openingInvoice(payload, paid, true));
  for (const change of [{ id: 'other' }, { sum: 1000 }, { currency: 'EUR' }, { client: { id: 'other' } },
    { refundSum: 1 }, { products: [] }, { products: [{ paymentBookingIds: ['booking','other'] }] }]) {
    assert.ok(!openingInvoice(payload, { ...tx, ...change }, true));
    assert.ok(!openingInvoice(payload, { ...paid, ...change }, false));
  }
  for (const change of [{ paymentDueDate: '2020-01-01T00:00:00Z' },
    { cardPaymentInfo: { ...tx.cardPaymentInfo, status: 'REJECTED' } },
    { cardPaymentInfo: { ...tx.cardPaymentInfo, paymentUrl: url + 'other' } }]) {
    assert.ok(!openingInvoice(payload, { ...tx, ...change }, true));
  }
  for (const change of [{ exerciseId: 'other' }, { transactionId: 'other' }, { room: {} }, { client: {} },
    { isCancelled: true }, { exerciseDuration: 'PT90M' }, { exerciseDate: '' }]) {
    assert.ok(!openingBooking(payload, { ...booking, ...change }));
  }
});

const file = process.env.ZAVIDOVO_PAYMENT_FLOW;
test('private graph: authenticated draft, waiting refusal, PAID claim and exact confirmation receipt', { skip: !file }, () => {
  const { candidateBytes, contract } = composeZavidovoPayment(readFileSync(file));
  assert.equal(contract.allowedChanges.length, 5);
  const graph = JSON.parse(candidateBytes);
  const cache = new Map([['vivacrm_access_token', 'test'], ['vivacrm_token_expires_at', Date.now() + 600000]]);
  const env = { get: key => key === 'LK1_BOOKED_OPERATION_OWNER_TENANT_KEY' ? 'iSkq6G' : undefined };
  const run = (id, msg) => {
    const node = graph.find(n => n.id === id);
    return new Function('msg', 'global', 'env', 'node', node.func)(msg, cache, env, {});
  };
  const enter = (path, body) => run('e656cff36a8cd210', {
    req: { path: '/lk/games/' + path, headers: { authorization: 'Bearer fixture-only' } }, payload: structuredClone(body) });
  const step = (msg, data) => run('lk1_schedule_v1_verify', { ...msg, payload: data, statusCode: 200 });
  const request = enter('drafts', payload)[6];
  assert.ok(request);
  const profile = step(request)[0];
  assert.equal(profile.method, 'GET');
  assert.equal(step(structuredClone(profile), { id: 'else' })[2].statusCode, 409);
  const invoice = step(profile, organizer)[0];
  assert.ok(invoice?.url.endsWith('/transactions/tx'));
  const bookings = step(invoice, tx)[0];
  assert.ok(bookings.url.includes('/clients/player/bookings'));
  const page = { number: 0, totalPages: 1, content: [booking] };
  const write = step(bookings, page)[6];
  const row = { ...write.payload[0], ...write.payload[1].$setOnInsert };
  assert.equal(row.payment.paid, false);
  assert.equal(row.metadata.zavidovoPaymentDueDate, tx.paymentDueDate);
  const retry = structuredClone(payload);
  retry.payment.transactionId = 'replacement';
  retry.paymentRef = retry.payment.paymentRef = retry.metadata.paymentRef = 'zav1-replacement-attempt';
  const other = enter('drafts', retry)[6];
  assert.deepEqual(other._gamePaymentConfirmCtx.pending[0], write.payload[0]);
  assert.equal(row.payment.paymentUrl, null);
  assert.equal(row.revision, 1);
  assert.deepEqual(Object.keys(write.payload[1]), ['$setOnInsert']);
  const callback = () => {
    const lookup = enter('payment/confirm', { ...payload, gameId: row.id, status: 'PAID' })[5];
    assert.ok(lookup);
    return step(lookup, [row])[0];
  };
  assert.equal(step(callback(), tx)[2].statusCode, 409);
  const read = step(callback(), paid)[0];
  const claim = step(read, page)[3];
  assert.equal(claim.payload[0]._id, 'viva_transaction:tx');
  const owner = claim.payload[1].$setOnInsert;
  const lookup = step(claim, { acknowledged: true })[4];
  const receipt = step(lookup, [owner])[5];
  assert.ok(receipt?._confirmReceiptPlan);
  assert.equal(receipt.payload.$set.id, row.id);
  assert.equal(receipt.payload.$set.payment.paid, true);
  assert.equal(receipt.query.revision, 1);
  assert.equal(receipt.query.status, 'PAYMENT_PENDING');
});
