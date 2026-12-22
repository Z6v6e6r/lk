import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { hasDeterministicSubscriptionDecision, splitCreateDraftMode } from '../../src/utils/subscriptionDecisionContract.ts';
import { courtVerify, scheduleBooking, scheduleInvoice, scheduleOperation } from '../lib/scheduleCheckout.mjs';
import { composeScheduleCheckout, courtLookupSource } from '../lib/scheduleCheckoutRelease.mjs';
import { zavidovoCheckout } from '../../src/utils/zavidovoCheckout.ts';

const ref = 'court1-synthetic-123456';
const url = 'https://pay.vivacrm.ru/synthetic';
const organizer = { id: 'player', name: 'Test', phone: '7' + '1'.repeat(10) };
const from = '2099-12-21T21:30:00+03:00', to = '2099-12-21T22:30:00+03:00';
const env = { get: k => k === 'LK1_BOOKED_OPERATION_OWNER_TENANT_KEY' ? 'iSkq6G' : 'fixture' };
const cache = new Map([['vivacrm_access_token', 'test'], ['vivacrm_token_expires_at', Date.now() + 300000]]);
function fixture(mode, splitAmount = 787.5) {
  const self = mode === 'self';
  const amount = self ? 6000 : splitAmount;
  const cents = amount * 100;
  const payment = { paymentRef: ref, amount, paid: false, paymentMethod: 'WIDGET', paymentUrl: url, bookingIds: ['seat'] };
  const metadata = { paymentRef: ref, bookingIds: ['seat'], schedulePaymentVersion: 1, source: self ? 'games_widget' : 'games_split_widget' };
  if (self) payment.transactionId = 'tx';
  else metadata.splitPayment = { selectedPaymentMode: mode, enabled: true, clientSubscriptionId: mode === 'subscription' ? 'sub' : null,
    payments: [{ role: 'ORGANIZER', clientId: organizer.id, status: 'PAYMENT_PENDING', paymentRef: ref, amount, amountMinor: cents,
      bookingId: 'seat', transactionId: 'tx', paymentUrl: url }] };
  const row = { paymentRef: ref, organizer, participants: [organizer], status: 'PAYMENT_PENDING',
    settings: { payMode: self ? 'self' : 'split' }, payment, metadata,
    booking: { studioId: 'club', roomId: 'court', date: '2099-12-21', timeFrom: '21:30', timeTo: '22:30',
      timeFromIso: from, timeToIso: to, durationMinutes: 60, bookingIds: ['seat'], exerciseId: 'event' } };
  const gross = self ? cents : 1000000;
  const tx = { id: 'tx', status: self ? 'WAITING' : 'UNPAID', transactionFormat: 'BOOKING_PAYMENT_SERVICE',
    paymentMethod: self ? 'WIDGET' : 'SMS', client: { id: 'player' }, paymentStudio: { id: 'club' },
    sum: gross, discount: gross - cents, toPay: cents, paymentLegs: [{ source: 'CARD_ONLINE', amountKopecks: cents }],
    products: [{ id: 'service', type: self ? 'ADVANCE_SUB_SERVICE' : 'SERVICE', cost: gross, discount: gross - cents,
      count: 1, paymentBookingIds: ['seat'], linkedExerciseId: null }],
    createDate: new Date().toISOString(), paymentDueDate: new Date(Date.now() + 600000).toISOString(),
    cardPaymentInfo: { status: 'NEW', paymentUrl: url } };
  const booking = { id: 'seat', exerciseId: 'event', client: { id: 'player' }, studio: { id: 'club' },
    room: { id: 'court' }, transactionId: 'tx', exerciseDate: from, exerciseDuration: 'PT1H', isCancelled: false, paymentType: 'RESERVED' };
  const op = { state: 'CONFIRMED', actorClientId: 'player', tenantKey: 'iSkq6G', operationId: 'lk-split-create-test',
    clientSubscriptionId: 'sub', bookingId: 'seat', exerciseId: 'event', createReceipt: { paymentRef: ref },
    lk1: { target: { category: 'GAME', stationId: 'club', roomId: 'court', eventId: 'event', startsAt: from, durationMinutes: 60 },
      decision: { eligible: true, subscriptionVisitCount: 1, benefit: { finalPriceMinor: cents } },
      transactionIntent: { actorClientId: 'player', studioId: 'club', bookingId: 'seat', productId: 'service', chargeMinor: cents, discountMinor: gross - cents },
      transactionId: 'tx', checkout: { transactionId: 'tx', toPayMinor: cents, paymentUrl: url } } };
  if (mode === 'one_time') Object.assign(booking, { paymentType: 'ON_PLACE', transactionId: null });
  if (mode === 'subscription') Object.assign(booking, { paymentType: 'SUBSCRIPTION', transactionId: 'sale', clientSubscriptionId: 'sub' });
  return { row, tx, booking, op };
}
const paid = tx => ({ ...tx, status: 'PAID', paymentDate: new Date().toISOString(), cardPaymentInfo: { status: 'CONFIRMED' } });

for (const mode of ['self', 'one_time', 'subscription']) {
  test(mode + ' binds amount in kopecks, owner, seat and transaction before draft and claim', () => {
    const { row, tx, booking } = fixture(mode);
    assert.ok(scheduleInvoice(row, tx, true));
    for (const key of ['paymentUrl', 'paymentLink']) {
      assert.equal(scheduleInvoice(row, { ...tx, cardPaymentStatus: { [key]: url + 'other' } }, true), false);
    }
    assert.ok(scheduleBooking(row, booking, mode === 'subscription' ? 1 : 0));
    if (mode === 'subscription') {
      assert.equal(scheduleBooking(row, { ...booking, paymentType: 'ONE_TIME', transactionId: 'tx' }, 1), false);
      assert.equal(scheduleBooking(row, { ...booking, paymentTransactionId: 'another' }, 1), false);
    }
    assert.ok(scheduleInvoice(row, paid(tx), false));
    assert.equal(scheduleInvoice(row, tx, false), false);
    for (const change of [{ refundSum: 1 }, { toPayMinor: 3 }, { paymentLegs: [{...tx.paymentLegs[0], status: 'FAILED'}] }, { clientId: 'other' }, { discount: tx.discount + 1 },
      { transactionRefunds: [{}] }, { exerciseId: 'other' }, { currency: 'USD' }, { paymentLegs: [] },
      { products: [tx.products[0], tx.products[0]] }, { paymentStudio: { id: 'other' } }, { cardPaymentInfo: { status: 'NEW' } }]) {
      assert.equal(scheduleInvoice(row, { ...paid(tx), ...change }, false), false);
    }
    for (const change of [{ room: { id: 'other' } }, { exerciseDuration: 'PT2H' }, { isCancelled: true }]) {
      assert.equal(scheduleBooking(row, { ...booking, ...change }, 1), false);
    }
  });
}

test('the original subscription decision and checkout must match even when a sale id differs', () => {
  const { row, op } = fixture('subscription');
  row.tenantKey = 'iSkq6G';
  assert.ok(scheduleOperation(row, op, true));
  for (const change of [{ releasedAt: 'today' }, { state: 'RELEASED' }, { clientSubscriptionId: 'other' },
    { createReceipt: { paymentRef: 'different' } }, { lk1: { ...op.lk1, transactionId: 'different' } }]) {
    assert.ok(!scheduleOperation(row, { ...op, ...change }, true));
  }
});

test('court resolver refuses anonymous requests, opening slots, conflicts and foreign links', () => {
  const lookup = new Function('msg', 'env', 'global', 'context', courtLookupSource());
  const { tx, booking } = fixture('self');
  function resolve(change, invoice = tx) {
    const context = new Map();
    const run = m => lookup(m, env, cache, context);
    let [msg, answer] = run({ req: { headers: { authorization: 'Bearer fixture-only' } },
      payload: { clientId: organizer.id, studioId: 'club', roomId: 'court', from, to, amountMinor: 600000, ...change } });
    for (const payload of [organizer, { content: [booking], totalElements: 1, number: 0, last: true, totalPages: 1 }, invoice]) {
      if (msg) [msg, answer] = run({ ...msg, payload, statusCode: 200 });
    }
    return answer;
  }
  assert.equal(lookup({ req: { headers: {} } }, env, cache, new Map())[1].statusCode, 401);
  assert.equal(resolve({}).payload.state, 'READY');
  assert.equal(resolve({ amountMinor: 1 }).statusCode, 409);
  assert.equal(resolve({ roomId: 'other' }).statusCode, 409);
  assert.equal(resolve({ studioId: '35a83a42-cf68-4c1c-ba1a-7fb5f1c744e9', from: from.replace('2099','2026'), to: to.replace('2099','2026') }).statusCode, 409);
  assert.equal(resolve({}, { ...tx, cardPaymentInfo: { status: 'NEW', paymentUrl: 'https://example.invalid' } }).statusCode, 409);
});

test('court checkout recovers a lost reply once, keeping the callback apart from Zavidovo', async () => {
  const memory = new Map();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: k => memory.get(k) ?? null, setItem: (k,v) => memory.set(k,v) } });
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: (_, _options, call) => call(true) } });
  let calls = 0;
  const args = { clientId: 'player', roomId: 'court', studioId: 'club', ordinary: true, rubles: 6000,
    paymentRef: ref, from, to, available: () => true, current: () => true,
    submit: async () => { calls++; throw Error('lost'); },
    lookup: async () => ({ status: 200, data: calls ? { state: 'READY', bookingId: 'seat', exerciseId: 'event',
      transactionId: 'tx', amountMinor: 600000, paymentUrl: url, createdAt: Date.now(),
      paymentDueDate: new Date(Date.now() + 600000).toISOString() } : { state: 'CLEAR', checkedAt: Date.now() } }) };
  assert.equal((await zavidovoCheckout(args)).data?.paymentUrl, url);
  assert.equal((await zavidovoCheckout({ ...args, paymentRef: ref + '-retry' })).data?.openingRef, ref);
  assert.ok((await zavidovoCheckout({ ...args, ordinary: false })).error);
  assert.equal(calls, 1);
});

const snapshot = process.env.LK_SCHEDULE_CHECKOUT_SNAPSHOT;
test('combined installed graph protects both paid modes and routes through the existing receipt gate', { skip: !snapshot }, () => {
  const bytes = readFileSync(snapshot);
  const { candidateBytes, contract } = composeScheduleCheckout(bytes);
  assert.throws(() => composeScheduleCheckout(candidateBytes), /drift/);
  const graph = JSON.parse(candidateBytes);
  assert.equal(contract.allowedChanges.length, 3);
  assert.equal(contract.allowedAdditions.length, 8);
  const run = (id, msg) => new Function('msg', 'global', 'env', 'node', 'context', graph.find(n => n.id === id).func)(msg, cache, env, {}, new Map());
  assert.equal(run('schedule_ready', {}).payload.schedulePaymentVersion, null);
  assert.equal(run('schedule_ready', { req: { query: { checkoutClient: '2' } } }).payload.schedulePaymentVersion, 1);
  assert.equal(run('lk1_schedule_v1_version', {}).payload.zavidovoPaymentVersion, 1);
  const enter = (path, payload) => run('e656cff36a8cd210', { req: { headers: { authorization: 'Bearer fixture-only' }, path }, payload: structuredClone(payload) });
  const step = (msg, payload) => run('lk1_schedule_v1_verify', { ...msg, statusCode: 200, payload });
  for (const mode of ['self', 'one_time', 'subscription']) {
    const { row, tx, booking, op } = fixture(mode);
    const resolve = (msg, invoice) => {
      const afterProfile = step(msg, organizer);
      const read = mode === 'subscription' ? step(afterProfile[7], [op])[0] : afterProfile[0];
      assert.ok(read.url.endsWith('/transactions/tx'));
      const seat = step(read, invoice)[0];
      return step(seat, { number: 0, content: [booking] });
    };
    const draft = enter('/lk/games/drafts', row)[6];
    assert.ok(draft, mode);
    const profile = step(draft)[0];
    assert.equal(step(structuredClone(profile), { ...organizer, id: 'other' })[2].statusCode, 409);
    if (mode === 'subscription') {
      const lost = structuredClone(op);
      delete lost.lk1.checkout;
      delete lost.lk1.transactionId;
      lost.lk1.transactionAttemptedAt = tx.createDate;
      const read = step(step(structuredClone(profile), organizer)[7], [lost])[0];
      const bills = step(read, tx)[0];
      assert.ok(bills.url.includes('/transactions?'));
      const list = { content: [tx], number: 0, last: true, totalPages: 1, totalElements: 1 };
      assert.equal(step(structuredClone(bills), { ...list, content: [tx, tx], totalElements: 2 })[2].statusCode, 409);
      const seat = step(bills, list)[0];
      assert.ok(step(seat, { number: 0, content: [booking] })[6]);
    }
    const write = resolve(profile, tx)[6];
    if (mode === 'self') assert.equal(write.payload[0]['payment.transactionId'], tx.id);
    const saved = { ...write.payload[0], ...write.payload[1].$setOnInsert };
    assert.ok(!JSON.stringify(saved).includes(url));
    const retry = { ...write, payload: { acknowledged: true, upsertedCount: 0, matchedCount: 1 } };
    assert.equal(run('lk1_schedule_v1_ack', retry).payload.id, saved.id);
    assert.equal(run('lk1_schedule_v1_ack', { ...retry, _scheduleRechecked: false }).statusCode, 409);
    const begin = () => step(enter('/lk/games/payment/confirm', { ...row, gameId: saved.id })[5], [saved])[0];
    if (mode !== 'subscription') Object.assign(booking, { paymentType: 'ONE_TIME', transactionId: 'tx' });
    const claim = resolve(begin(), paid(tx))[3];
    assert.equal(claim.payload[0]._id, 'viva_transaction:tx');
    const read = step(claim, { acknowledged: true })[4];
    const plan = step(read, [claim.payload[1].$setOnInsert])[5];
    assert.equal(plan.query.status, 'PAYMENT_PENDING');
    assert.equal(plan.payload.$set.status, 'PAID');
    assert.equal(plan._confirmReceiptPlan.targetId, saved.id);
  }
});

test('a separate one_time surcharge on a subscription seat requires the original visit before draft insertion', () => {
  const { row, tx, booking, op } = fixture('subscription', 1137.5);
  row.tenantKey = op.tenantKey;
  row.booking.durationMinutes = op.lk1.target.durationMinutes = 120;
  row.booking.timeTo = '23:30';
  row.booking.timeToIso = from.replace('21:30', '23:30');
  booking.exerciseDuration = 'PT2H';
  const raw = { ...op.lk1.checkout, operationId: op.operationId, exerciseId: op.exerciseId,
    clientSubscriptionId: op.clientSubscriptionId, bookingId: op.bookingId, paymentRef: ref,
    subscriptionVisitCount: 1, state: 'CONFIRMED', mode: 'create', selectedPaymentMode: 'one_time',
    settlementState: 'PAYMENT_REQUIRED', toPay: 1137.5 };
  const result = { ...raw, raw };
  assert.ok(hasDeterministicSubscriptionDecision(result, 'subscription', {
    action: 'create', paymentRef: ref, operationId: op.operationId,
  }));
  function draft(mode, operation = op) {
    const record = structuredClone(row);
    record.metadata.splitPayment.selectedPaymentMode = mode;
    const ctx = { step: 'actor', ordinary: true, record, pending: [{}, { $setOnInsert: record }] };
    const step = payload => courtVerify({ _gamePaymentConfirmCtx: ctx, statusCode: 200, payload },
      () => 'verified', () => 'denied');
    const lookup = step(organizer);
    if (Array.isArray(lookup) && lookup[7]) {
      assert.equal(lookup[7].payload.clientSubscriptionId, op.clientSubscriptionId);
      if (step([operation]) !== 'verified') return 'denied';
    }
    ctx.step = 'transaction_lookup';
    if (!Array.isArray(step(tx))) return 'denied';
    return step({ number: 0, content: [booking] });
  }
  assert.equal(draft(raw.selectedPaymentMode), 'denied');
  const mode = splitCreateDraftMode(result, 'subscription', 'sub');
  assert.equal(mode, 'subscription');
  assert.equal(draft(mode)[6].payload[1].$setOnInsert.payment.amount, 1137.5);
  assert.equal(draft(mode, { ...op, clientSubscriptionId: 'foreign' }), 'denied');
  assert.equal(draft(mode, { ...op, state: 'RELEASED' }), 'denied');
  assert.equal(splitCreateDraftMode({ ...result, raw: { data: raw } }, 'subscription', 'sub'), mode);
  for (const change of [{ subscriptionVisitCount: 0 }, { subscriptionVisitCount: undefined },
    { mode: 'join' }, { state: 'FULL_PRICE_WITHOUT_SUBSCRIPTION' }, { state: 'PENDING_CONFIRMATION' }]) {
    assert.equal(splitCreateDraftMode({ ...result, raw: { ...raw, ...change } }, 'subscription', 'sub'), 'one_time');
  }
  assert.equal(splitCreateDraftMode(result, 'one_time', 'sub'), 'one_time');
  assert.equal(splitCreateDraftMode(result, 'subscription', null), 'one_time');
  assert.equal(splitCreateDraftMode(result, 'subscription', 'other'), 'one_time');
  assert.equal(splitCreateDraftMode({ ...result, toPayMinor: 0 }, 'subscription', 'sub'), 'one_time');
  assert.equal(splitCreateDraftMode({ ...result, selectedPaymentMode: 'subscription' }, 'subscription', 'sub'), mode);
});
