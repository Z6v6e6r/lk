import { patchCancelledCreate } from '../patch_live_split_create_cancelled.mjs';
import { readFileSync } from 'node:fs';
import { friendshipInvoiceFixture } from './helpers/friendshipInvoice.mjs';
import { reportCreateInvoiceFailure, prepareFriendshipInvoice, composeFriendshipInvoice } from '../prepare_friendship_create_invoice.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createSplitCreateResultProtocol } from '../lib/splitCreateResult.mjs';
import { RESIDENCY_PRODUCT_ID } from '../lib/residencyBookingContext.mjs';
import { composeSplitCreateResultFlow, splitCreateResultNode, SPLIT_CREATE_RESULT_IDS } from '../lib/splitCreateResultFlow.mjs';
import { splitCreateTiming, SPLIT_CREATE_TIMING_TARGETS, SPLIT_CREATE_RECEIPT_ANCHOR, SPLIT_CREATE_RECEIPT_FIELD } from '../lib/splitCreateTiming.mjs';

const id = n => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`;
const now = Date.parse('2035-01-01T09:00:00Z');
function fixture(amount = 0) {
  const binding = { operationId: 'lk-split-create-synthetic', paymentRef: 'synthetic-ref',
    clientSubscriptionId: id(2), studioId: id(3), roomId: id(4),
    fromTime: '2035-01-02T07:00:00+03:00', toTime: '2035-01-02T08:00:00+03:00' };
  const target = { eventId: id(5), category: 'GAME', stationId: id(3), roomId: id(4),
    startsAt: binding.fromTime, durationMinutes: 60, basePriceMinor: 75000 };
  const createPayload = { directionId: 4588, typeId: 1613, timeFrom: binding.fromTime,
    timeTo: binding.toTime, roomId: id(4), maxClientsCount: 4, trainers: [], requirements: '' };
  const quote = { rule: { planKey: 'synthetic-plan' }, purchaseDate: '2035-01-01', target, createPayload,
    decision: { eligible: true, subscriptionVisitCount: amount ? 0 : 1, benefit: { finalPriceMinor: amount } } };
  quote.fingerprint = JSON.stringify({ tenantKey: 'iSkq6G', actorClientId: id(1), clientSubscriptionId: id(2),
    action: 'CREATE_GAME', rule: quote.rule, purchaseDate: quote.purchaseDate, createPayload,
    target: { ...target, eventId: `preflight:${binding.operationId}` } });
  if (amount) Object.assign(quote, { transactionId: id(7), transactionAttemptedAt: new Date(now).toISOString(),
    transactionIntent: { bookingId: id(6), actorClientId: id(1), studioId: id(3), chargeMinor: amount },
    checkout: { transactionId: id(7), toPayMinor: amount, paymentUrl: 'https://payments.example.test/synthetic' } });
  const op = { _id: `lk1-product:${JSON.stringify(['iSkq6G', id(1), binding.operationId])}`,
    tenantKey: 'iSkq6G', actorClientId: id(1), operationId: binding.operationId, clientSubscriptionId: id(2),
    category: 'open_game', state: 'CONFIRMED', exerciseId: id(5), bookingId: id(6),
    createReceipt: { schemaVersion: 1, paymentRef: binding.paymentRef, deadlineAt: new Date(now + 25 * 60000).toISOString(),
      assembleDeadlineAt: new Date(Date.parse(binding.fromTime) - 24 * 60 * 60000).toISOString() },
    confirmedAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(), lk1: quote };
  const exercise = { id: id(5), studio: { id: id(3) }, room: { id: id(4) },
    timeFrom: binding.fromTime, timeTo: binding.toTime, canceled: false };
  const booking = { id: id(6), client: { id: id(1), phone: 'PRIVATE_PHONE' }, isCancelled: false,
    paymentType: amount ? 'ON_PLACE' : 'SUBSCRIPTION', ...(amount ? {} : { clientSubscriptionId: id(2) }), spot: 1 };
  return { binding, op, exercise, booking };
}
function run(f, mutate = () => {}) {
  const p = createSplitCreateResultProtocol(), effects = [];
  let next = p.begin({ operationId: f.binding.operationId }, now);
  for (let count = 0; count < 15; count++) {
    effects.push(next.effect);
    if (next.effect.kind === 'reply') return { ...next.effect, effects };
    const stage = next.state.stage;
    let body = stage === 'profile' ? { id: id(1) } : ['operation', 'operation_recheck'].includes(stage)
      ? [structuredClone(f.op)] : stage === 'exercise' ? structuredClone(f.exercise)
        : { content: [structuredClone(f.booking)], last: true, number: 0, totalElements: 1 };
    const event = { status: 200, body };
    mutate(stage, event, next.state);
    next = p.step(next.state, event, now + count);
  }
  assert.fail('unbounded protocol');
}
test('late confirmed free create: only profile/exercise/bookings GETs and majority reads, whitelisted result', () => {
  const r = run(fixture());
  assert.equal(r.status, 200);
  assert.equal(r.body.state, 'CONFIRMED');
  assert.equal(r.body.toPayMinor, 0);
  assert.equal(r.body.paymentRef, 'synthetic-ref');
  assert.equal(r.body.shareAmount, 750);
  assert.equal(r.body.shareAmountMinor, 75000);
  assert.equal(r.body.deadlineAt, fixture().op.createReceipt.deadlineAt);
  for (const e of r.effects) {
    assert.ok(['http', 'find', 'reply'].includes(e.kind));
    if (e.kind === 'http') assert.equal(e.method, 'GET');
    if (e.kind === 'find') { assert.equal(e.options.readConcern.level, 'majority'); assert.equal(e.options.limit, 2); }
  }
  assert.doesNotMatch(JSON.stringify(r.body), /PRIVATE_PHONE|fingerprint|purchaseDate|actorClientId|Bearer/);
});
test('paid overage returns only the persisted bound checkout', () => {
  const r = run(fixture(75000));
  assert.equal(r.status, 200);
  assert.equal(r.body.toPayMinor, 75000);
  assert.equal(r.body.settlementState, 'PAYMENT_REQUIRED');
});
test('paid Residency recovery preserves its bound checkout and refuses an expired or changed receipt', () => {
  const f = fixture(105_000);
  const q = f.op.lk1;
  q.rule.productId = RESIDENCY_PRODUCT_ID;
  q.residencyBinding = {
    providerProductId: RESIDENCY_PRODUCT_ID, subscriptionInstanceId: 'subscription:synthetic',
    clientSubscriptionId: f.binding.clientSubscriptionId, policyVersion: 2, policyDigest: 'sha256:' + 'a'.repeat(64),
    mappingId: 'mapping:synthetic', publicationId: 'publication:synthetic',
    activeFrom: '2034-12-30T00:00:00.000Z', activeTo: '2035-01-29T00:00:00.000Z',
  };
  const { createPayload, target, ...binding } = JSON.parse(q.fingerprint);
  q.fingerprint = JSON.stringify({ ...binding, rule: q.rule, residencyBinding: q.residencyBinding, createPayload, target });
  const result = run(f);
  assert.equal(result.status, 200);
  assert.equal(result.body.toPay, 1_050);
  assert.equal(result.body.subscriptionVisitCount, 0);
  assert.equal(result.body.paymentUrl, q.checkout.paymentUrl);
  assert.equal(run(f, (stage, event) => {
    if (stage === 'operation') event.body[0].lk1.residencyBinding.publicationId = 'publication:other';
  }).status, 202);
  f.op.createReceipt.deadlineAt = new Date(now - 1).toISOString();
  assert.equal(run(f).status, 202);
});
for (const [name, change] of Object.entries({
  'foreign actor': f => { f.op.actorClientId = id(9); },
  'foreign tenant': f => { f.op.tenantKey = 'foreign'; },
  'changed operation': f => { f.op.operationId += 'x'; },
  'changed subscription': f => { f.op.clientSubscriptionId = id(9); },
  'changed room': f => { f.op.lk1.target.roomId = id(9); },
  'changed date': f => { f.op.lk1.target.startsAt = '2035-01-03T07:00:00+03:00'; },
  'changed duration': f => { f.op.lk1.target.durationMinutes = 90; },
  'changed payload': f => { f.op.lk1.createPayload.maxClientsCount = 6; },
  'tampered fingerprint': f => { f.op.lk1.fingerprint = 'untrusted'; },
  'unconfirmed operation': f => { f.op.state = 'PENDING_CONFIRMATION'; },
  'released operation': f => { f.op.state = 'RELEASED'; },
  'missing booking': f => { delete f.op.bookingId; },
  'cancellation in progress': f => { f.op.lk1.unpaidCancellation = { phase: 'INTENT' }; },
  'receipt schema': f => { f.op.createReceipt.schemaVersion = 99; },
  'receipt invalid deadline': f => { f.op.createReceipt.deadlineAt = 'bad'; },
  'receipt changed assembly deadline': f => { f.op.createReceipt.assembleDeadlineAt = '2035-01-03T04:00:00Z'; },
  'cancelled exercise': f => { f.exercise.canceled = true; },
  'exercise conflicting studio': f => { f.exercise.studioId = id(9); },
  'cancelled booking': f => { f.booking.isCancelled = true; },
  'foreign booking owner': f => { f.booking.clientId = id(9); },
  'foreign provider subscription': f => { f.booking.clientSubscriptionId = id(9); },
})) test(`${name} never becomes success`, () => {
  const f = fixture(); change(f);
  assert.equal(run(f).status, 202);
});
for (const [name, change] of Object.entries({
  'checkout amount': f => { f.op.lk1.checkout.toPayMinor++; },
  'checkout URL': f => { f.op.lk1.checkout.paymentUrl = 'javascript:alert(1)'; },
  'checkout transaction': f => { f.op.lk1.checkout.transactionId = id(9); },
  'checkout booking': f => { f.op.lk1.transactionIntent.bookingId = id(9); },
  'checkout actor': f => { f.op.lk1.transactionIntent.actorClientId = id(9); },
})) test(`paid ${name} mismatch cannot replay`, () => {
  const f = fixture(10000); change(f);
  assert.equal(run(f).status, 202);
});
test('missing operation, incomplete/duplicate provider list, concurrent release, read failure and deadline stay unknown', () => {
  for (const mutate of [
    (stage, e) => { if (stage === 'operation') e.body = []; },
    (stage, e) => { if (stage === 'bookings') e.body.last = false; },
    (stage, e) => { if (stage === 'bookings') { e.body.content.push(e.body.content[0]); e.body.totalElements++; } },
    (stage, e) => { if (stage === 'operation_recheck') e.body[0].state = 'RELEASED'; },
    (stage, e) => { if (stage === 'operation_recheck') e.body[0].updatedAt += 'x'; },
    (stage, e) => { if (stage === 'bookings') e.error = true; },
  ]) assert.equal(run(fixture(), mutate).status, 202);
  const p = createSplitCreateResultProtocol();
  assert.equal(p.step(p.begin({ operationId: fixture().binding.operationId }, now).state, {}, now + 8000).effect.status, 202);
});
test('bad input and unverified actor cannot reach database', () => {
  const p = createSplitCreateResultProtocol();
  assert.equal(p.begin({ ...fixture().binding, actorClientId: id(1) }, now).effect.status, 400);
  for (const status of [401, 403, 503]) {
    const r = p.step(p.begin({ operationId: fixture().binding.operationId }, now).state, { status, body: { id: id(1) } }, now);
    assert.equal(r.effect.kind, 'reply');
    assert.notEqual(r.effect.status, 200);
  }
});
test('adapter permits no caller-supplied effects, clears credentials on reply, handles OPTIONS and catches reads', () => {
  const p = createSplitCreateResultProtocol(), global = { get: () => null };
  const msg = { req: { method: 'GET', url: '/lk/games/split/create-result', headers: { authorization: 'Bearer synthetic-user' }, query: { operationId: fixture().binding.operationId } } };
  assert.equal(splitCreateResultNode(msg, global, p)[0], msg);
  assert.equal(msg.method, 'GET');
  msg.error = { message: 'PRIVATE_BODY' };
  const r = splitCreateResultNode(msg, global, p)[2];
  assert.equal(r.statusCode, 202);
  assert.equal(r.headers.Authorization, undefined);
  assert.equal(r._splitCreateResult, undefined);
  assert.doesNotMatch(JSON.stringify(r.payload), /synthetic-user|PRIVATE_BODY/);
  assert.equal(splitCreateResultNode({ req: { method: 'OPTIONS' } }, global, p)[2].statusCode, 204);
});
test('timing logger records only a fresh server trace, stage and elapsed time and cannot throw', () => {
  const rows = [], trace = '11111111-1111-4111-8111-111111111111';
  const msg = { req: { method: 'POST', url: '/lk/games/split/create', body: { token: 'PRIVATE_BODY' } },
    _splitCtx: { action: 'create', step: 'pricing_policy', token: 'PRIVATE_TOKEN' } };
  const global = { get: () => ({ randomUUID: () => trace }) };
  splitCreateTiming(msg, global, { warn: x => rows.push(x) }, true, ['split:pricing_policy'], { randomUUID: () => trace });
  splitCreateTiming(msg, global, { warn: x => rows.push(x) }, false, ['split:pricing_policy']);
  assert.equal(rows.length, 1);
  assert.equal(JSON.parse(rows[0]).trace, trace);
  assert.doesNotMatch(rows[0], /PRIVATE|token|url|body/);
  assert.doesNotThrow(() => splitCreateTiming(msg, { get: () => { throw Error('bad'); } }, {}, true, []));
});
test('candidate adds isolated GET reader and timing wrappers while preserving original business sources', () => {
  const flow = [{ id: 'tab', type: 'tab', label: 'Games' },
    { id: 'create', type: 'http in', z: 'tab', method: 'post', url: '/lk/games/split/create', wires: [[SPLIT_CREATE_TIMING_TARGETS[0]]] },
    { id: 'lk_subscription_booking_find_20260804', type: 'mongodb4', clientNode: 'db', wires: [[]] },
    { id: 'db', type: 'mongodb4-client', dbName: 'games' },
    ...SPLIT_CREATE_TIMING_TARGETS.map(id => ({ id, type: 'function', z: 'tab',
      func: (id === 'lk_subscription_booking_router_20260804' ? `if (false) { const record = {\n${SPLIT_CREATE_RECEIPT_ANCHOR}\n}; }\n` : '')
        + 'msg.payload = { business: true }; return msg;', outputs: 1, wires: [[]] }))];
  const bytes = Buffer.from(JSON.stringify(flow)), sha = createHash('sha256').update(bytes).digest('hex');
  const r = composeSplitCreateResultFlow(bytes, sha), result = JSON.parse(r.candidateBytes);
  assert.equal(r.nodes.length, 6);
  for (const n of flow) {
    const next = result.find(x => x.id === n.id);
    if (SPLIT_CREATE_TIMING_TARGETS.includes(n.id)) {
      assert.ok(next.func.replace(SPLIT_CREATE_RECEIPT_FIELD, '').includes(n.func));
      assert.deepEqual(new Function('msg', 'global', 'node', next.func)({}, {}, {}), { payload: { business: true } });
    } else assert.deepEqual(next, n);
  }
  assert.throws(() => composeSplitCreateResultFlow(bytes, '0'.repeat(64)), /preimage/);
  assert.throws(() => composeSplitCreateResultFlow(r.candidateBytes, createHash('sha256').update(r.candidateBytes).digest('hex')), /collision/);
  const reader = result.find(n => n.id === SPLIT_CREATE_RESULT_IDS.handler);
  assert.equal(new Function('msg', 'global', reader.func)({ req: { method: 'OPTIONS' } }, {})[2].statusCode, 204);
});

test('legacy free rows keep no invented payment deadline; legacy paid rows remain unresolved', () => {
  const free = fixture(); delete free.op.createReceipt;
  const r = run(free);
  assert.equal(r.status, 200); assert.equal(r.body.paymentRef, null);
  assert.equal(r.body.referenceSource, 'LEGACY_OPERATION'); assert.equal(r.body.deadlineAt, null);
  const paid = fixture(10000); delete paid.op.createReceipt;
  assert.equal(run(paid).status, 202);
});

const friendship = () => friendshipInvoiceFixture(fixture(30625), id, now);

function readFriendship(f, mutate = () => {}) {
  return run(f, (stage, event) => {
    if (stage === 'invoices') event.body = { number: 0, last: true, totalElements: 1, totalPages: 1, content: [structuredClone(f.tx)] };
    if (stage === 'invoice') event.body = structuredClone(f.tx);
    mutate(stage, event);
  });
}

test('90 minute Friendship CREATE uses the single current SERVICE bill with or without a lost acknowledgement', () => {
  for (const stored of [false, true]) {
    const f = friendship();
    if (stored) Object.assign(f.op.lk1, { transactionId: f.tx.id, checkout: {
      transactionId: f.tx.id, paymentUrl: f.tx.cardPaymentInfo.paymentUrl, toPayMinor: 30625 } });
    const before = structuredClone(f);
    const r = readFriendship(f);
    assert.equal(r.status, 200, r.body.code);
    assert.equal(r.body.toPay, 306.25);
    assert.equal(r.body.shareAmountMinor, 131250);
    assert.equal(r.body.subscriptionVisitCount, 1);
    assert.equal(r.body.settlementState, 'PAYMENT_REQUIRED');
    assert.equal(r.body.transactionId, f.tx.id);
    assert.equal(r.body.paymentUrl, f.tx.cardPaymentInfo.paymentUrl);
    assert.equal(r.body.paymentRef, f.binding.paymentRef);
    assert.deepEqual(f, before);
    assert.deepEqual(r.effects.map(x => x.method ?? x.kind), ['GET','find','GET','GET','GET','GET','find','reply']);
    assert.ok(r.effects[4].path.includes('clientIds=' + id(1)));
    assert.equal(r.effects[5].path, '/api/v1/transactions/' + id(7));
  }
});

test('confirmed subscription without a bill stays reserved for support without a second write', () => {
  const f = friendship();
  const r = readFriendship(f, (stage, e) => {
    if (stage === 'invoices') e.body = { content: [], number: 0, last: true, totalPages: 0, totalElements: 0 };
  });
  assert.equal(r.status, 202);
  assert.equal(r.body.code, 'SPLIT_CREATE_INVOICE_NOT_FOUND');
  assert.equal(r.body.paymentUrl, undefined);
  assert.equal(f.op.state, 'CONFIRMED');
  const failed = readFriendship(f, (stage, e) => { if (stage === 'invoices') e.error = true; });
  assert.equal(failed.body.code, 'SPLIT_CREATE_INVOICE_REVIEW');
  assert.ok(r.effects.every(e => e.method === 'GET' || ['find', 'reply'].includes(e.kind)));
});

test('copay never offers a stale, foreign, ambiguous, settled or altered bill', () => {
  for (const change of [
    f => { f.op.lk1.decision.gameMinutes.paidOverageMinutes--; },
    f => { f.op.lk1.transactionIntent.discountMinor++; },
    f => { f.op.lk1.transactionId = id(9); },
    f => { f.op.lk1.unpaidCancellation = {}; },
    f => { f.op.createReceipt.deadlineAt = new Date(now - 1).toISOString(); },
    f => { f.booking.clientSubscriptionId = id(9); },
    f => { f.booking.paymentType = 'ON_PLACE'; },
    f => { f.booking.isCancelled = true; },
    f => { f.booking.cancellationDate = new Date(now).toISOString(); },
    f => { f.booking.amountDue.paidKopecks = 30625; },
    f => { f.booking.amountDue.transactionIds = [id(9)]; },
    f => { f.booking.receipts = [{}]; },
    f => { f.booking.visitConfirmed = true; },
    f => { f.tx.isPaid = true; },
    f => { f.tx.cardPaymentInfo.isPaid = true; },
    f => { f.tx.receiptPending = true; },
    f => { f.tx.paymentStudio.id = id(9); },
    f => { f.tx.client.id = id(9); },
    f => { f.tx.toPay++; },
    f => { f.tx.products[0].paymentBookingIds = [id(9)]; },
    f => { f.tx.products[0].id = id(9); },
    f => { f.tx.cardPaymentInfo.paymentUrl = 'https://pay.vivacrm.ru.example.org/fixture'; },
    f => { f.tx.cardPaymentInfo.status = 'REJECTED'; },
    f => { f.tx.paymentDueDate = new Date(now).toISOString(); },
    f => { f.tx.status = 'PAID'; },
    f => { f.tx.refundSum = 1; },
    f => { f.tx.possibleDoublePayment = true; },
  ]) {
    const f = friendship(); change(f);
    const r = readFriendship(f);
    assert.equal(r.status, 202, String(change));
    assert.equal(r.body.paymentUrl, undefined);
  }
  for (const [at, mutate] of [
    ['bookings', e => { e.body.content.push(null); e.body.totalElements++; }],
    ['invoices', e => { e.body.last = false; }],
    ['invoices', e => { e.body.content.push({ ...e.body.content[0], id: id(9) }); e.body.totalElements++; }],
    ['invoice', e => { e.body.id = id(9); }],
    ['invoice', e => { e.error = true; }],
    ['operation_recheck', e => { e.body[0].state = 'RELEASED'; }],
    ['operation_recheck', e => { e.body[0].lk1.transactionId = id(9); }],
  ]) {
    const r = readFriendship(friendship(), (stage, e) => { if (stage === at) mutate(e); });
    assert.equal(r.status, 202, String(mutate));
    assert.equal(r.body.transactionId, undefined);
  }
});

test('expired deadline keeps support available after verifying the active seat', () => {
  const f = friendship();
  f.op.createReceipt.deadlineAt = new Date(now).toISOString();
  const r = readFriendship(f);
  assert.equal(r.status, 202);
  assert.equal(r.body.code, 'SPLIT_CREATE_INVOICE_REVIEW');
  assert.equal(r.effects.filter(e => e.path?.includes('transactions')).length, 0);
});

test('CREATE failure logs only allowlisted HTTP evidence, never personal or payment data', () => {
  const warnings = [], node = { warn: line => warnings.push(JSON.parse(line)) };
  const ctx = { caller: 'split', managedAction: 'CREATE_GAME', lk1: friendship().op.lk1 };
  const message = { statusCode: 409, _splitCreateTiming: { trace: 'PRIVATE' } };
  reportCreateInvoiceFailure(ctx, message, node, { code: 'CONFLICT', message: 'PRIVATE' }, []);
  reportCreateInvoiceFailure(ctx, { statusCode: 201 }, node, { code: 'PRIVATE' }, ['PRIVATE', 'PRIVATE']);
  reportCreateInvoiceFailure({ ...ctx, managedAction: 'JOIN_GAME' }, message, node, {}, []);
  assert.deepEqual(warnings, [
    { event: 'CREATE_INVOICE_UNVERIFIED', reason: 'HTTP', status: 409, code: 'CONFLICT', trace: null },
    { event: 'CREATE_INVOICE_UNVERIFIED', reason: 'CONFLICTING_IDS', status: 201, code: 'UNKNOWN', trace: null },
  ]);
});

const workspace = process.env.FRIENDSHIP_INVOICE_WORKSPACE;
test('installed CREATE keeps the fourth output, rejects drift and stops after one uncertain POST',
  { skip: !workspace }, () => {
    const { candidateBytes, contract } = prepareFriendshipInvoice(workspace);
    assert.equal(contract.allowedChanges.length, 2);
    assert.throws(() => composeFriendshipInvoice(candidateBytes), /preimage drift/);
    const graph = JSON.parse(candidateBytes);
    const reader = graph.find(n => n.id === SPLIT_CREATE_RESULT_IDS.handler);
    assert.equal(reader.outputs, 4);
    assert.ok(reader.func.includes(createSplitCreateResultProtocol.toString()));
    const fn = graph.find(n => n.id === 'lk_subscription_booking_router_20260804');
    const run = new Function('msg', 'global', 'node', 'env', 'splitCreateTimingCrypto', fn.func);
    const f = friendship(), warnings = [];
    const ctx = { ...f.op, caller: 'split', action: 'book', managedAction: 'CREATE_GAME',
      step: 'lk1_transaction_create', operationKey: f.op._id, confirmedBookingId: f.op.bookingId };
    const msg = { _subscriptionBooking: ctx, _splitCtx: { action: 'create' }, statusCode: 409,
      payload: { code: 'CONFLICT', message: 'PRIVATE' }, method: 'POST' };
    const out = run(msg, { get() {} }, { warn: line => warnings.push(line) }, { get() {} }, {});
    assert.equal(out[4]?.payload.state, 'PENDING_CONFIRMATION');
    assert.equal(out[4]?.payload.details.code, 'LK1_TRANSACTION_OUTCOME_UNKNOWN');
    assert.equal(out.filter(Boolean).length, 1);
    assert.ok(warnings.some(x => x.includes('CREATE_INVOICE_UNVERIFIED')));
    assert.doesNotMatch(warnings.join(''), /PRIVATE/);
  });

function releasedCreate() {
  const f = fixture();
  Object.assign(f.op, { state: 'RELEASED', releasedAt: f.op.updatedAt, releaseReason: 'DEAD_HOLD_PROVIDER_CANCELLED',
    reconciliation: { decision: 'PROVIDER_BOOKING_CANCELLED', observedState: 'CONFIRMED', reconciledAt: f.op.updatedAt } });
  Object.assign(f.exercise, { canceled: true, clientsCount: 0 });
  Object.assign(f.booking, { exerciseId: f.op.exerciseId, isCancelled: true, cancelled: true,
    exerciseDate: f.binding.fromTime, exerciseDateTo: f.binding.toTime, visitConfirmed: false });
  return f;
}
function releasedRead(f, change = () => {}) {
  return run(f, (stage, e) => {
    if (stage === 'cancel_booking') e.body = structuredClone(f.booking);
    change(stage, e);
  });
}
test('cancelled CREATE requires the exact two provider reads and an unchanged majority read', () => {
  const f = releasedCreate(), r = releasedRead(f);
  assert.equal(r.status, 409);
  const { paymentRef, ...identity } = f.binding;
  assert.ok(!JSON.stringify(r.body).includes(paymentRef));
  assert.deepEqual(r.body, { ...identity, state: 'CANCELLED', code: 'SPLIT_CREATE_CANCELLED',
    schemaVersion: 1, recovery: 'SPLIT_CREATE_RESULT_V1' });
  assert.deepEqual(r.effects.map(x => x.method || x.kind), ['GET', 'find', 'GET', 'GET', 'find', 'reply']);
  assert.ok(r.effects[3].path.endsWith('/clients/' + id(1) + '/bookings/' + id(6)));
  for (const [stage, mutate] of [
    ['exercise', e => { e.body.canceled = false; }],
    ['exercise', e => { e.body.clientsCount = 1; }],
    ['exercise', e => { e.body.isCanceled = false; }],
    ['exercise', e => { e.body.room.id = id(7); }],
    ['exercise', e => { e.body.status = 'ACTIVE'; }],
    ['cancel_booking', e => { e.status = 404; }],
    ['cancel_booking', e => { e.body.client.clientId = id(8); }],
    ['cancel_booking', e => { e.body.bookingId = id(8); }],
    ['cancel_booking', e => { e.body.isCanceled = false; }],
    ['cancel_booking', e => { e.body.bookingStatus = 'ACTIVE'; }],
    ['cancel_booking', e => { e.body.isCancelled = false; }],
    ['cancel_booking', e => { e.body.visitConfirmed = true; }],
    ['cancel_booking', e => { e.body.clientSubscriptionId = id(7); }],
    ['operation', e => { e.body[0].lk1.transactionIntent = {}; }],
    ['operation', e => { e.body[0].actorClientId = id(8); }],
    ['operation', e => { e.body[0].state = 'PREPARED'; }],
    ['operation_recheck', e => { e.body[0].state = 'CONFIRMED'; }],
    ['operation_recheck', e => { e.body[0].bookingId = id(8); }],
  ]) {
    const out = releasedRead(f, (k, e) => { if (k === stage) mutate(e); });
    assert.equal(out.status, 202, stage + String(mutate));
  }
});

test('CREATE preflight never copies HTTP framing, cookies or credentials into the response', () => {
  const source = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
  const [router, final, reader] = patchCancelledCreate(source('nodered_lk1_hub_nodes/gateway.js'),
    source('nodered_subscription_booking_nodes/fn_subscription_booking_finalize.js'),
    'const protocol = (function createSplitCreateResultProtocol() {})();\nreturn (function splitCreateResultNode() {})();');
  assert.match(reader, /SPLIT_CREATE_CANCELLED/);
  const probe = router.slice(router.indexOf("if (['lk1_ingress_operation_find'"), router.indexOf("if (ctx.step === 'lk1_usage_operations'"));
  const invoke = new Function('ctx', 'msg', 'lk1SeatStart', probe);
  const seat = () => 'seat recovery';
  const msg = { payload: [{}] };
  assert.equal(invoke({ step: 'lk1_ingress_operation_find', caller: 'split_create_readonly_preflight' }, msg, seat), undefined);
  assert.equal(invoke({ step: 'lk1_ingress_operation_find', caller: 'split' }, msg, seat), 'seat recovery');
  const finalize = new Function('msg', final);
  for (const statusCode of [202, 409]) {
    const [, response] = finalize({ _subscriptionBooking: { caller: 'split_create_readonly_preflight',
      step: 'lk1_ingress_operation_find', lk1IngressReplay: true }, statusCode,
      payload: { state: 'PENDING_CONFIRMATION' },
      headers: { 'transfer-encoding': 'chunked', 'Content-Length': '112', 'Set-Cookie': 'fixture', authorization: 'fixture' } });
    assert.equal(response.statusCode, statusCode);
    assert.deepEqual(Object.keys(response.headers).sort(), ['Access-Control-Allow-Origin', 'Cache-Control', 'Content-Type']);
  }
});
