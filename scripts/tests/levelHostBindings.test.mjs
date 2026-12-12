import test from 'node:test';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import { createTrainingBookingOwner } from '../lib/levelTrainingBookingOwner.mjs';
import { bindWholeCourtTarget, wholeCourtCommandIds } from '../lib/levelWholeCourtTarget.mjs';

test('whole court matches LK2 UUIDv8 vectors and only the server checkout target', async () => {
  const target = { tenantId: '11111111-1111-4111-8111-111111111111', actorId: '22222222-2222-4222-8222-222222222222',
    providerClientId: 'client', stationId: 'station', roomId: 'court', amountMinor: 400000,
    startsAt: '2035-01-02T10:00:00.000Z', endsAt: '2035-01-02T11:00:00.000Z' };
  const bind = (extra, enabled = 'true') => bindWholeCourtTarget({ LK1_WHOLE_COURT_CHECKOUT_ENABLED: enabled,
    LK1_WHOLE_COURT_CHECKOUT_TARGET: JSON.stringify({ ...target, ...extra }) });
  const owner = bind();
  const actor = await owner.lookupActor('iSkq6G', 'client');
  assert.equal(await owner.lookupActor('iSkq6G', 'other'), null);
  assert.equal(await owner.lookupActor('other', 'client'), null);
  assert.deepEqual(wholeCourtCommandIds(actor, '33333333-3333-4333-8333-333333333333'), {
    draftId: 'dc878e2b-5352-8dbf-966d-af492aa8a798', operationId: 'b85bf624-39c8-80fb-9df2-052833355e59' });
  const draft = { ...target, initialQuote: { amountMinor: target.amountMinor, currency: 'RUB' } };
  assert.ok(owner.acceptsDraft(draft));
  for (const key of ['actorId', 'tenantId', 'stationId', 'roomId', 'providerClientId', 'startsAt', 'endsAt', 'initialQuote'])
    assert.equal(owner.acceptsDraft({ ...draft, [key]: 'other' }), false);
  assert.throws(() => bind({}, 'false'));
  for (const extra of [{ nonce: randomUUID() }, { amountMinor: 0 }, { startsAt: '2035-01-02T10:00:00.001Z' },
    { startsAt: '2035-01-02T20:00:00.000Z', endsAt: '2035-01-02T21:00:00.000Z' }]) assert.throws(() => bind(extra));
});

function setup(amount = 275000, fault) {
  const now = Date.parse('2035-01-02T09:00:00.000Z'), at = new Date(now).toISOString();
  const target = { tenantKey: 'iSkq6G', actorClientId: 'client', stationId: 'studio', typeId: 605, directionId: 1001,
    subscriptionId: 'sub', clientSubscriptionId: 'pass', subscriptionProductId: 'pass-product', exerciseId: 'exercise',
    visits: amount ? 0 : 1, quote: { productId: 'service', basePriceMinor: 550000, amountMinor: amount,
      startsAt: '2035-01-02T10:00:00.000Z', durationMinutes: 60 } };
  const signed = { ...target, until: now + 30000, binding: randomUUID(), operationId: randomUUID(), date: '2035-01-02' };
  const epoch = 'owner-v1', entitlementId = 'reserved';
  const assignment = { owner: 'CUP', exclusive: true, legacyFenced: true, epoch, target,
    expiresAt: new Date(now + (fault === 'expired' ? -1 : 30000)).toISOString() };
  const intent = { ...signed, entitlementId, epoch };
  const row = { _id: 'cup-training-v1:' + JSON.stringify(['iSkq6G', 'client', signed.operationId]),
    kind: 'CUP_TRAINING_V1', operationId: entitlementId, binding: signed.binding, phase: 'DISPATCHED', providerIntent: intent,
    seat: 'lk1-training-seat-v1:' + JSON.stringify(['iSkq6G', 'client', 'exercise']) };
  const seat = { _id: row.seat, kind: 'CUP_TRAINING_SEAT_V1', ownerOperationKey: row._id, ownerBinding: signed.binding };
  const matches = (obj, q) => Object.entries(q).every(([key, expected]) => {
    const value = key.split('.').reduce((v, k) => v?.[k], obj);
    return expected?.$exists === false ? value === undefined : isDeepStrictEqual(value, expected);
  });
  const db = { collection: () => ({
    async findOne(q) {
      if (q.$or) return fault === 'collision' ? { _id: 'other' } : null;
      return structuredClone([row, seat].find(obj => matches(obj, q)));
    },
    async updateOne(q, update, options) {
      assert.deepEqual(options.writeConcern, { w: 'majority', j: true });
      if (!matches(row, q)) return { matchedCount: 0 };
      for (const [k, v] of Object.entries(update.$set)) {
        if (k === 'provider') row.provider = v;
        else row.provider[k.split('.')[1]] = v;
      }
      return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
    },
  }) };
  const response = (url, data) => Object.defineProperty(Response.json(data), 'url', { value: url });
  const booking = { id: 'booking', clientId: 'client', studioId: 'studio', exerciseId: 'exercise',
    status: 'ACTIVE', cancelled: false, ...(amount ? { paymentType: 'ON_PLACE' }
      : { paymentType: 'SUBSCRIPTION', clientSubscriptionId: 'pass', count: 1 }) };
  const product = { id: 'service', cost: fault === 'price' ? 550001 : 550000, type: 'SERVICE' };
  const calls = [];
  let proof, paid = false, lost = false;
  const adminFetch = async (url, opt) => {
    const path = new URL(url).pathname;
    assert.equal(opt.headers.authorization, undefined);
    if (opt.method === 'POST') {
      calls.push(path.split('/').pop());
      if (path.endsWith('/bookings')) return response(url, { id: booking.id });
      if (path.endsWith('/by-booking')) return response(url, { data: { services: [product] },
        ...(fault === 'duplicate' ? { content: [product] } : {}), last: fault !== 'partial' });
      assert.equal(path, '/api/v1/transactions');
      assert.equal(JSON.parse(opt.body).products[0].discount, 550000 - amount);
      if (fault === 'lost-tx') throw Error('lost');
      booking.transactionId = 'transaction';
      return response(url, { id: 'transaction' });
    }
    if (path.endsWith('/bookings')) {
      if (!calls.length) return response(url, fault === 'existing' ? [booking] : []);
      if (fault === 'lost-read' && !lost) { lost = true; throw Error('lost'); }
      return response(url, [{ ...booking, pendingPayments: fault === 'pending' ? [{}] : [] }]);
    }
    assert.equal(path, '/api/v1/transactions/transaction');
    return response(url, { id: 'transaction', clientId: 'client', studioId: 'studio', exerciseId: 'exercise',
      status: paid ? 'PAID' : 'UNPAID', currency: 'RUB', paidAmountMinor: paid ? amount : 0, toPay: paid ? 0 : amount,
      createdAt: at, paymentDueDate: new Date(now + 60000).toISOString(),
      cardPaymentInfo: { status: paid ? 'PAID' : 'NEW', paymentUrl: 'https://pay.vivacrm.ru/fixture' },
      products: [{ ...product, count: 1, discount: 550000 - amount, bookingIds: [booking.id] }] });
  };
  const owner = createTrainingBookingOwner({ db, assignment, adminFetch, now: () => now,
    readReconciliation: async () => proof,
    vivaFetch: async url => response(url, { id: 'client', phone: '1' + '0'.repeat(10) }) });
  const input = { signed, authorization: 'Bearer ' + randomUUID(), event: { capacity: fault === 'full' ? 0 : 8 },
    entitlementId, deadline: now + 9000, intent };
  return { owner, input, calls, row, pay: () => { paid = true; },
    reconcile: patch => { proof = { epoch, receipt: { ...signed, entitlementId, dispatchFenced: true, state: 'CANCELLED',
      bookingId: booking.id, transactionId: 'transaction', noOutstandingPayment: true, returnVerified: true,
      paymentClosed: true, paymentReconciled: true, ...patch } }; } };
}

test('book and charge once under contention, read and reconcile only the original transaction', async () => {
  const f = setup();
  await f.owner.authorize(f.input);
  const responses = await Promise.allSettled([f.owner.book(f.input), f.owner.book(f.input)]);
  assert.equal(responses.filter(r => r.status === 'fulfilled').length, 1);
  assert.deepEqual(f.calls, ['bookings', 'by-booking', 'transactions']);
  assert.ok(!JSON.stringify(f.row).includes(f.input.authorization));
  assert.equal((await f.owner.readOriginal(f.input)).state, 'AWAITING_PAYMENT');
  f.pay();
  assert.equal((await f.owner.readOriginal(f.input)).state, 'CONFIRMED');
  for (const patch of [{ transactionId: 'other' }, { paymentClosed: false }, { returnVerified: false },
    { state: 'REJECTED', bookingId: null, transactionId: null, noEffect: true }]) {
    f.reconcile(patch);
    await assert.rejects(f.owner.readOriginal(f.input));
  }
  f.reconcile({});
  assert.equal((await f.owner.readOriginal(f.input)).state, 'CANCELLED');
});

test('hold on ownership or capacity drift and on inconclusive payment evidence', async () => {
  for (const fault of ['collision', 'expired', 'existing', 'full']) {
    const f = setup(275000, fault);
    await assert.rejects(f.owner.authorize(f.input));
    assert.deepEqual(f.calls, []);
  }
  for (const fault of ['lost-tx', 'price', 'pending', 'duplicate', 'partial']) {
    const f = setup(275000, fault);
    await assert.rejects(f.owner.book(f.input));
    await assert.rejects(f.owner.book(f.input));
    await assert.rejects(f.owner.readOriginal(f.input));
    assert.equal(f.calls.filter(v => v === 'bookings').length, 1);
    assert.equal(f.calls.filter(v => v === 'transactions').length, fault === 'lost-tx' ? 1 : 0);
  }
  const f = setup(0, 'lost-read');
  await assert.rejects(f.owner.book(f.input));
  assert.equal((await f.owner.readOriginal(f.input)).state, 'CONFIRMED');
  assert.deepEqual(f.calls, ['bookings']);
});
