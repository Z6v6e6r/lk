import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { composeResidencyTrainingPaymentReplayFinalizer } from '../lib/residencyTrainingPaymentReplaySources.mjs';

const readback = readFileSync(new URL('../nodered_residency_booking_nodes/training_payment_replay.js', import.meta.url), 'utf8');
const run = new Function('ctx', 'msg', `
  const VIVA_API_BASE = 'https://provider.test';
  const isObj = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
  const unwrapRecord = value => value;
  const asArray = value => Array.isArray(value) ? value : [];
  const isInactiveBooking = value => value.status === 'CANCELLED';
  const isSubscriptionBooking = value => value.paymentType === 'SUBSCRIPTION';
  const lk1Stop = (_, code) => ({ status: 202, code });
  const readGlobal = () => 'fixture';
  const prepareAdminGet = (_, step, path) => ({ step, path });
  const lk1Finish = () => ({ status: 200, paid: false, paymentUrl: ctx.lk1.checkout.paymentUrl });
  const finishConfirmed = (_, bookingId) => { msg.payload = { state: "CONFIRMED", bookingId }; };
  const emit = () => msg.payload;
  const OUTPUT_FINAL = 4;
  ${readback}
`);
function training() {
  const cutoff = new Date(Date.now() + 8 * 60_000).toISOString();
  const ctx = { step: 'lk1_residency_training_replay_booking', actorClientId: 'owner', confirmedBookingId: 'booking',
    exerciseId: 'exercise', lk1: {
      target: { stationId: 'station', startsAt: cutoff }, decision: { subscriptionVisitCount: 0 },
      checkout: { transactionId: 'transaction', toPayMinor: 275000, paymentUrl: 'https://bank.test/checkout' },
      transactionIntent: { productId: 'tariff', baseMinor: 550000, discountMinor: 275000 },
    } };
  const booking = { id: 'booking', clientId: 'owner', exerciseId: 'exercise', studioId: 'station',
    isCancelled: false, status: 'ACTIVE', paymentType: 'ON_PLACE', transactionId: 'transaction' };
  const tx = { id: 'transaction', clientId: 'owner', bookingIds: ['booking'], toPay: 275000, sum: 550000,
    discount: 275000, currency: 'RUB', status: 'PAID', cardPaymentInfo: { status: 'CONFIRMED' },
    products: [{ id: 'tariff', type: 'SERVICE', count: 1, discount: 275000 }],
    createDate: new Date().toISOString(), paymentDueDate: cutoff };
  const invoke = (path, payload, response = {}) => run(ctx, {
    url: 'https://provider.test' + path, responseUrl: 'https://provider.test' + path,
    method: 'GET', statusCode: 200, payload, ...response,
  });
  return { ctx, booking, tx,
    readBooking: (body = booking) => invoke('/api/v1/clients/owner/bookings/booking', body),
    readTransaction: (body = tx, response) => {
      ctx.step = 'lk1_residency_training_replay_transaction';
      return invoke('/api/v1/transactions/transaction', body, response);
    } };
}
test('Viva PAID training keeps the original booking and transaction and clears the payable amount', () => {
  const f = training();
  assert.equal(f.readBooking().path, '/api/v1/transactions/transaction');
  assert.deepEqual(f.readTransaction(), { state: 'CONFIRMED', bookingId: 'booking',
    settlementState: 'CONFIRMED', transactionId: 'transaction', paymentUrl: null, toPayMinor: 0,
    toPay: 0, paidAmountMinor: 275000, paid: true, subscriptionVisitCount: 0, gameMinutes: null });
});

test('training replay keeps one existing unpaid link and holds conflicting or stale readback', () => {
  const f = training();
  assert.equal(f.readBooking().path, '/api/v1/transactions/transaction');
  const unpaid = { ...f.tx, status: 'UNPAID', cardPaymentInfo: { status: 'NEW', paymentUrl: 'https://bank.test/checkout' } };
  assert.deepEqual(f.readTransaction(unpaid), { status: 200, paid: false, paymentUrl: 'https://bank.test/checkout' });
  assert.equal(f.readTransaction({ ...unpaid, paymentDueDate: '2000-01-01T10:00:00Z' }).status, 202);
  for (const edit of [
    { clientId: 'foreign' }, { bookingIds: ['foreign'] }, { toPay: 1 }, { refundSum: 1 },
    { cardPaymentInfo: { status: 'CONFIRMED', originalStatus: 'pending' } },
  ]) assert.equal(f.readTransaction({ ...f.tx, ...edit }).status, 202);
  assert.equal(f.readTransaction(f.tx, { statusCode: 503 }).status, 202);
  assert.equal(f.readTransaction(f.tx, { responseUrl: 'https://foreign.test/transaction' }).status, 202);
  const other = training();
  assert.equal(other.readBooking({ ...other.booking, isCancelled: true }).status, 202);
  assert.equal(other.readBooking({ ...other.booking, clientId: 'foreign' }).status, 202);
});

test('finalizer retains split JOIN settlement and never adds back a PAID training link', () => {
  const fragment = readFileSync(new URL('../nodered_lk1_hub_nodes/finalize.js', import.meta.url), 'utf8')
    .replace('      paymentUrl: payload.paymentUrl || checkout?.paymentUrl || null,',
      '      paymentUrl: settledJoinReplay ? null : (payload.paymentUrl || checkout?.paymentUrl || null),')
    .replace('      selectedPaymentMode: toPayMinor > 0 ? "one_time" : "subscription",',
      '      selectedPaymentMode: settledJoinReplay || toPayMinor > 0 ? "one_time" : "subscription",');
  const finalize = new Function('ctx', 'responseStatus', 'payload', 'msg', 'settledJoinReplay',
    composeResidencyTrainingPaymentReplayFinalizer(fragment));
  const response = { state: 'CONFIRMED', paid: true, toPayMinor: 0, paymentUrl: null };
  const ctx = { step: 'lk1_residency_training_replay_transaction', lk1IngressReplay: true,
    lk1: { checkout: { paymentUrl: 'https://bank.test/checkout', toPayMinor: 275000 } } };
  const result = finalize(ctx, 200, response, {}, false)[1].payload;
  assert.equal(result.paymentUrl, null);
  assert.equal(result.settlementState, 'CONFIRMED');
  assert.equal(result.selectedPaymentMode, 'one_time');
});
