import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { openingHelpers } from '../lib/zavidovoPayment.mjs';
import { composeInvoiceLookup, invoiceLookup } from '../lib/zavidovoInvoiceLookup.mjs';

const studioId = '35a83a42-cf68-4c1c-ba1a-7fb5f1c744e9';
const roomId = '82bae79d-8df6-4690-a8af-41264f0b7117';
const from = '2026-12-20T15:00:00+03:00', to = '2026-12-20T16:00:00+03:00';
const slot = { studioId, roomId, from, to, clientId: 'player', preflight: true };
const auth = { headers: { authorization: 'Bearer fixture-only' } };
const client = { id: 'player' };
const booking = { id: 'b', client, studio: { id: studioId }, room: { id: roomId }, exerciseDate: from,
  exerciseDuration: 'PT1H', cost: null, paymentType: 'RESERVED', isCancelled: false, cancelled: false,
  transactionId: 't', exerciseId: 'e' };
const tx = { id: 't', client, paymentStudio: booking.studio, paymentMethod: 'WIDGET', status: 'WAITING',
  sum: 100000, toPay: 100000, paymentLegs: [{ source: 'CARD_ONLINE', amountKopecks: 100000 }],
  products: [{ paymentBookingIds: ['b'], linkedExerciseId: null }], transactionFormat: 'BOOKING_PAYMENT_SERVICE',
  createDate: '2026-12-18T18:00:00Z', paymentDueDate: '2026-12-18T18:20:00Z',
  cardPaymentInfo: { status: 'NEW', paymentUrl: 'https://pay.vivacrm.ru/fixture' } };
const page = (...content) => ({ number: 0, last: true, totalPages: content.length ? 1 : 0, totalElements: content.length, content });
const env = { get: () => 'iSkq6G' };
const cache = { get: k => k.endsWith('_at') ? Date.parse(tx.paymentDueDate) : 'fixture-service' };
class Clock extends Date { static now() { return Date.parse(tx.createDate); } }
const lookup = new Function('msg', 'env', 'global', 'Date', 'context', openingHelpers + '\nreturn (' + invoiceLookup.toString() + ')(msg,env,global,context)');
const limits = new Map();
const run = msg => lookup(msg, env, cache, Clock, limits);
function resolve(pages, invoice = tx, profile = client, preflight = true) {
  let [next, response] = run({ req: auth, payload: { ...slot, preflight, transactionId: 'ignore-me' } });
  for (const payload of [profile, ...pages, invoice]) {
    if (!next) break;
    assert.equal(next.method, 'GET');
    assert.equal(next.followRedirects, false);
    assert.ok(!next.url.includes('ignore-me'));
    [next, response] = run({ ...next, statusCode: 200, payload });
  }
  assert.equal(response.headers['Cache-Control'], 'private, no-store');
  assert.doesNotMatch(JSON.stringify(response.payload), /fixture-service|fixture-only|player/);
  return response.payload;
}
test.beforeEach(() => limits.clear());
test('concurrent clients cannot both dispatch, but can still check an existing invoice', () => {
  assert.equal(resolve([page()], tx, client, false).state, 'PENDING');
  assert.equal(resolve([page()]).state, 'CLEAR');
  assert.equal(resolve([page()]).state, 'PENDING');
  assert.equal(resolve([page(booking)]).state, 'READY');
  for (let i = 0; i < 12; i++) resolve([page()]);
  assert.equal(resolve([page()]).state, 'UNKNOWN');
});
test('exact authenticated player, court, time and amount yield the original link even without a browser booking DTO', () => {
  const result = resolve([page(booking)]);
  assert.deepEqual(result, { state: 'READY', bookingId: 'b', exerciseId: 'e', transactionId: 't', amountMinor: 100000,
    createdAt: Clock.now(), paymentDueDate: tx.paymentDueDate, paymentUrl: tx.cardPaymentInfo.paymentUrl });
  assert.equal(resolve([page()]).state, 'CLEAR');
  const first = { ...page({ ...booking, id: 'earlier', exerciseDate: '2026-12-20T14:00:00+03:00' }), totalElements: 2, totalPages: 2, last: false };
  const last = { ...page(booking), number: 1, totalElements: 2, totalPages: 2 };
  assert.equal(resolve([first, last]).state, 'READY');
  assert.equal(resolve([first, { ...last, content: first.content }]).state, 'UNKNOWN');
});
test('unverified profile, missing pages and conflicting bookings never authorize submission', () => {
  assert.equal(run({ payload: slot })[1].statusCode, 401);
  for (const change of [{ roomId: 'other' }, { studioId: 'other' }, { to: from }, { clientId: null }]) {
    assert.equal(run({ req: auth, payload: { ...slot, ...change } })[1].statusCode, 409);
  }
  assert.equal(resolve([page()], tx, { id: 'other' }).state, 'UNKNOWN');
  const [profile] = run({ req: auth, payload: slot });
  assert.equal(run({ ...profile, statusCode: 401, payload: client })[1].statusCode, 503);
  assert.equal(run({ ...profile, error: {}, payload: client })[1].statusCode, 503);
  for (const response of [{ ...page(), totalElements: 1 }, { ...page(), last: false }, page(booking, booking),
    page({ ...booking, client: {} }), page({ ...booking, exerciseDuration: null })]) {
    assert.deepEqual(resolve([response]), { state: 'UNKNOWN' });
  }
  for (const item of [{ room: {} }, { paymentType: 'PAID' }, { exerciseDuration: 'PT2H' }, { transactionId: '' }]) {
    assert.deepEqual(resolve([page({ ...booking, ...item })]), { state: 'BLOCKED' });
  }
  assert.deepEqual(resolve([page(booking, { ...booking, id: 'duplicate' })]), { state: 'BLOCKED' });
});
test('expired, paid, foreign, refunded or ambiguous invoices disclose no link', () => {
  for (const change of [{ paymentDueDate: tx.createDate }, { status: 'PAID' }, { id: 'other' },
    { client: {} }, { paymentStudio: {} }, { sum: 1 }, { paymentLegs: [] }, { products: [] },
    { refunded: true }, { createDate: null }, { cardPaymentInfo: { status: 'NEW', paymentUrl: 'https://example.invalid/' } }]) {
    assert.deepEqual(resolve([page(booking)], { ...tx, ...change }), { state: 'BLOCKED' });
  }
});
const snapshot = process.env.ZAVIDOVO_RESOLVE_FLOW;
test('exact reviewed graph adds only four resolver nodes', { skip: !snapshot }, () => {
  const before = readFileSync(snapshot);
  const { candidateBytes, contract } = composeInvoiceLookup(before);
  assert.equal(contract.allowedChanges.length, 0);
  assert.equal(contract.allowedAdditions.length, 4);
  assert.deepEqual(JSON.parse(candidateBytes).slice(0, -4), JSON.parse(before));
  assert.throws(() => composeInvoiceLookup(candidateBytes), /drift/);
});
