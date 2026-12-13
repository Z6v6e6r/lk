import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createSplitSequentialJoinResultProtocol, splitSequentialPriceFence } from '../lib/splitSequentialC06.mjs';
import { composeSplitSequentialC06, JOIN_RESULT_PATH } from '../lib/splitSequentialC06Flow.mjs';

const id = n => `12345678-2222-4444-8111-${String(n).padStart(12, '0')}`;
const tenantKey = 'iSkq6G', actorClientId = id(1), clientSubscriptionId = id(2);
const stationId = id(3), roomId = id(4), exerciseId = id(5), bookingId = id(6), transactionId = id(7), productId = id(8);
const operationId = 'lk-split-join-c06synthetic';
const now = Date.parse('2035-01-02T00:00:00Z');
const at = new Date(now).toISOString();
const startsAt = '2035-01-02T08:00:00.000Z';
const deadlineAt = '2035-01-02T00:25:00.000Z';
const amountMinor = 96261, basePriceMinor = 137515, durationMinutes = 60;
const quote = { amountMinor, basePriceMinor, durationMinutes, startsAt };
const target = { category: 'GAME', eventId: exerciseId, stationId, roomId, durationMinutes, startsAt, basePriceMinor, currency: 'RUB' };
const decision = { eligible: true, benefit: { finalPriceMinor: amountMinor }, subscriptionVisitCount: 0 };
const split = { action: 'join', operationId, clientSubscriptionId, studioId: stationId, roomId, exerciseId, gameId: 'original-game', paymentRef: 'original-ref', deadlineAt };
const ctx = { caller: 'split', tenantKey, actorClientId, clientSubscriptionId, operationId,
  exerciseId, studioId: stationId, managedAction: 'JOIN_GAME', lk1: { target }, sequentialQuote: quote };

function op({ charge = amountMinor, known = true, checkout = false } = {}) {
  const rule = { productId }, purchaseDate = '2035-01-01';
  const fingerprint = JSON.stringify({ tenantKey, actorClientId, clientSubscriptionId, action: 'JOIN_GAME', rule, purchaseDate, target });
  return { _id: `lk1-product:${JSON.stringify([tenantKey, actorClientId, operationId])}`,
    state: 'CONFIRMED', category: 'open_game', operationId, tenantKey, actorClientId, clientSubscriptionId,
    exerciseId, bookingId, updatedAt: at, confirmedAt: at, sequentialQuote: { ...quote, amountMinor: charge },
    joinReceipt: { schemaVersion: 1, gameId: split.gameId, paymentRef: split.paymentRef, deadlineAt },
    lk1: { target, rule, purchaseDate, fingerprint,
      decision: { eligible: true, benefit: { finalPriceMinor: charge }, subscriptionVisitCount: charge === 0 ? 1 : 0 },
      ...(charge > 0 ? { transactionAttemptedAt: at,
        transactionIntent: { productId, bookingId, actorClientId, studioId: stationId, chargeMinor: charge, discountMinor: 1_000_000 - charge },
        ...(known ? { transactionId } : {}),
        ...(checkout ? { checkout: { transactionId, toPayMinor: charge, paymentUrl: 'https://pay.vivacrm.ru/fixture' } } : {}),
      } : {}),
    } };
}
const booking = { id: bookingId, clientId: actorClientId, exerciseId, isCancelled: false, paymentType: 'ON_PLACE' };
const transaction = { id: transactionId, clientId: actorClientId, studioId: stationId, toPay: amountMinor,
  status: 'UNPAID', organization: { currency: 'RUB' }, paymentDueDate: deadlineAt,
  cardPaymentInfo: { status: 'PENDING', paymentUrl: 'https://pay.vivacrm.ru/fixture' }, paymentBookingIds: [bookingId],
  products: [{ id: productId, type: 'SERVICE', count: 1, bookingIds: [bookingId], discount: 1_000_000 - amountMinor }] };
const event = body => ({ status: 200, body });

function readOperation(row = op(), actor = actorClientId) {
  const p = createSplitSequentialJoinResultProtocol();
  const profile = p.begin({ operationId }, now);
  assert.equal(profile.effect.method, 'GET');
  assert.equal(profile.effect.auth, 'actor');
  const read = p.step(profile.state, event({ id: actor }), now + 1);
  assert.equal(read.effect.kind, 'find');
  assert.equal(read.effect.query.actorClientId, actor);
  assert.equal(read.effect.options.readConcern.level, 'majority');
  return { p, found: p.step(read.state, event(row ? [row] : []), now + 2) };
}

test('CREATE and JOIN fence the exact eligible server amount and target before claiming', () => {
  assert.deepEqual(splitSequentialPriceFence(quote, ctx, decision, split), quote);
  for (const mismatch of [{ amountMinor: amountMinor + 1 }, { amountMinor: amountMinor - 1 },
    { basePriceMinor: basePriceMinor + 1 }, { startsAt: '2035-01-02T08:01:00Z' },
    { durationMinutes: 90 }, { extra: 'unexpected' }]) {
    assert.equal(splitSequentialPriceFence({ ...quote, ...mismatch }, ctx, decision, split), null);
  }
  assert.equal(splitSequentialPriceFence(quote, ctx, decision, { ...split, clientSubscriptionId: id(90) }), null);
  assert.equal(splitSequentialPriceFence(quote, ctx, decision, { ...split, roomId: id(90) }), null);
  const create = { ...ctx, managedAction: 'CREATE_GAME', lk1BeforeCreate: true,
    lk1: { target: { ...target, eventId: `preflight:${operationId}` } } };
  assert.deepEqual(splitSequentialPriceFence(quote, create, decision, { ...split, action: 'create' }), quote);
  assert.equal(splitSequentialPriceFence(quote, { ...create, lk1BeforeCreate: false }, decision, { ...split, action: 'create' }), null);
});

test('owner recovers the original JOIN payment reference using only GET and majority reads', () => {
  const row = op();
  const { p, found } = readOperation(row);
  assert.match(found.effect.path, /\/bookings\?showCancelled=true&page=0&size=200$/);
  const toTx = p.step(found.state, event([booking]), now + 3);
  assert.equal(toTx.effect.method, 'GET');
  assert.equal(toTx.effect.path, `/api/v1/transactions/${transactionId}`);
  const reload = p.step(toTx.state, event(transaction), now + 4);
  assert.equal(reload.effect.kind, 'find');
  const result = p.step(reload.state, event([row]), now + 5);
  assert.equal(result.effect.status, 200);
  assert.deepEqual({ paymentRef: result.effect.body.paymentRef, transactionId: result.effect.body.transactionId,
    bookingId: result.effect.body.bookingId, toPayMinor: result.effect.body.toPayMinor,
    gameId: result.effect.body.gameId }, { paymentRef: 'original-ref', transactionId, bookingId, toPayMinor: amountMinor, gameId: 'original-game' });
});

test('unproven or conflicting provider evidence stays pending without a write effect', () => {
  for (const row of [null, op({ known: false }), { ...op(), joinReceipt: undefined },
    { ...op(), state: 'PENDING_CONFIRMATION', bookingId: null }]) {
    assert.equal(readOperation(row).found.effect.status, 202);
  }
  assert.equal(readOperation(op(), id(90)).found.effect.status, 202);
  const { p, found } = readOperation(op());
  const deniedBooking = p.step(found.state, event([{ ...booking, isCancelled: true }]), now + 3);
  assert.equal(deniedBooking.effect.status, 202);
  assert.equal(p.step(found.state, event([booking, booking]), now + 3).effect.status, 202);
  const toTx = p.step(found.state, event([booking]), now + 3);
  for (const body of [
    { ...transaction, status: 'PAID' }, { ...transaction, clientId: id(90) }, { ...transaction, toPay: 1 },
    { ...transaction, paymentBookingIds: [id(90)] }, { ...transaction, toPayMinor: 1 },
    { ...transaction, currency: 'USD' }, { ...transaction, bookingId: id(90) },
    { ...transaction, client: { id: actorClientId, uuid: id(90) } },
    { ...transaction, products: [{ ...transaction.products[0], bookingIds: [id(90)] }] },
    { ...transaction, products: [{ ...transaction.products[0], pricingDetails: [{clientBookingId: id(90)}] }] },
    { ...transaction, products: [{ ...transaction.products[0], productId: id(90) }] },
  ]) assert.equal(p.step(toTx.state, event(body), now + 4).effect.status, 202);
  const reread = p.step(toTx.state, event(transaction), now + 4);
  assert.equal(p.step(reread.state, event([{ ...op(), releasedAt: at }]), now + 5).effect.status, 202);
});

test('known JOIN returns only a valid active provider handoff and keeps the original paymentRef', () => {
  const row = op({ checkout: true });
  const { p, found } = readOperation(row);
  const toTx = p.step(found.state, event([booking]), now + 3);
  for (const [status, cardState] of [['UNPAID', 'PENDING'], ['WAITING', 'PENDING'], ['WAITING', 'NEW']]) {
    const live = { ...transaction, status, studioId: undefined, paymentStudio: { id: stationId, organization: { currency: 'RUB' } },
      cardPaymentInfo: { ...transaction.cardPaymentInfo, status: cardState } };
    const recheck = p.step(toTx.state, event(live), now + 4);
    assert.equal(recheck.effect.kind, 'find');
    const response = p.step(recheck.state, event([row]), now + 5);
    assert.equal(response.effect.status, 200);
    assert.equal(response.effect.body.paymentRef, split.paymentRef);
    assert.equal(response.effect.body.paymentUrl, live.cardPaymentInfo.paymentUrl);
  }
});

test('invalid card state, currency, expiry, provider host or settled booking cannot return a JOIN payment link', () => {
  const row = op();
  const { p, found } = readOperation(row);
  const toTx = p.step(found.state, event([booking]), now + 3);
  const card = transaction.cardPaymentInfo;
  for (const changes of [
    { cardPaymentInfo: { ...card, status: 'FAILED' } },
    { cardPaymentInfo: { ...card, status: 'REJECTED' } },
    { cardPaymentInfo: { ...card, status: 'NEW' } },
    { cardPaymentInfo: { paymentUrl: card.paymentUrl } },
    { cardPaymentStatus: 'FAILED' },
    { cardPaymentStatus: { status: 'FAILED' } },
    { organization: { currency: 'USD' } },
    { paymentStudio: { organization: { currency: 'USD' } } },
    { paymentStudio: { id: id(90) } },
    { paymentLegs: [{ currency: 'USD' }] },
    { products: [{ ...transaction.products[0], currency: 'USD' }] },
    { paymentDueDate: null },
    { paymentDueDate: at },
    { cardPaymentInfo: { ...card, paymentDueDate: at } },
    { cardPaymentInfo: { ...card, paymentUrl: 'https://pay.vivacrm.ru.foreign.invalid/fixture' } },
    { cardPaymentInfo: { ...card, paymentUrl: card.paymentUrl + '\n' } },
  ]) {
    const result = p.step(toTx.state, event({ ...transaction, ...changes }), now + 4);
    assert.equal(result.effect.status, 202, JSON.stringify(changes));
    assert.equal(result.effect.body.paymentUrl, undefined);
  }
  for (const settled of [{ settled: true }, { bookingSettlement: { status: 'PAID' } }]) {
    const result = p.step(found.state, event([{ ...booking, ...settled }]), now + 3);
    assert.equal(result.effect.status, 202);
  }
  const due = new Date(now + 5).toISOString();
  const recheck = p.step(toTx.state, event({ ...transaction, paymentDueDate: due }), now + 4);
  assert.equal(recheck.effect.kind, 'find');
  assert.equal(p.step(recheck.state, event([row]), now + 5).effect.status, 202);
});

test('zero-cost JOIN verifies the original subscription booking and uses no transaction read', () => {
  const row = op({ charge: 0 });
  const { p, found } = readOperation(row);
  const visit = { ...booking, paymentType: 'SUBSCRIPTION', clientSubscriptionId };
  const reread = p.step(found.state, event([visit]), now + 3);
  assert.equal(reread.effect.kind, 'find');
  const result = p.step(reread.state, event([row]), now + 4);
  assert.equal(result.effect.status, 200);
  assert.equal(result.effect.body.toPayMinor, 0);
  assert.equal(result.effect.body.transactionId, null);
  assert.equal(result.effect.body.subscriptionVisitCount, 1);
});

const graphPath = process.env.C06_TEST_GRAPH;
test('exact composed graph routes new clients only to the gated writer and GET-only JOIN recovery',
  { skip: !graphPath && 'Set C06_TEST_GRAPH to the private exact #60 graph' }, () => {
    const source = readFileSync(graphPath);
    const { candidateBytes, contract, nodes } = composeSplitSequentialC06(source);
    assert.throws(() => composeSplitSequentialC06(Buffer.concat([source, Buffer.from(' ')])), /preimage/);
    const flow = JSON.parse(candidateBytes);
    assert.equal(contract.allowedChanges.length, 5);
    for (const path of ['/lk/games/split/sequential-create', '/lk/games/:gameId/split/sequential-join', JOIN_RESULT_PATH]) {
      assert.equal(nodes.filter(n => n.url === path).length, 1);
    }
    const nodeById = id => flow.find(n => n.id === id);
    const global = { get: () => undefined, set: () => {} }, node = { warn() {}, error() {}, status() {} };
    for (const [action, prepareId, path] of [
      ['create', 'f3f9a60354d394da', '/lk/games/split/sequential-create'],
      ['join', 'e92e68bf3f08a70c', '/lk/games/original-game/split/sequential-join'],
    ]) {
      const prepare = new Function('msg', 'global', 'node', 'env', nodeById(prepareId).func);
      const mark = new Function('msg', nodeById(`lk_c06_sequential_split_${action}_20261202_marker`).func);
      for (const [url, body, enabled, dedicated] of [
        [path, { sequentialQuote: quote, paymentMode: 'subscription' }, undefined, true],
        [path, { paymentMode: 'subscription' }, 'true', true],
        [path + '/', { paymentMode: 'subscription' }, undefined, true],
        [path.toUpperCase(), { paymentMode: 'subscription' }, 'true', true],
        [path.replace('sequential-', ''), { sequentialQuote: quote, paymentMode: 'subscription' }, 'true', false],
      ]) {
        const msg = { payload: action === 'join' ? [{ id: 'original-game' }] : body, _splitJoinBody: body,
          req: { method: 'POST', url } };
        if (dedicated) mark(msg);
        prepare(msg, global, node, { get: () => enabled });
        assert.equal(msg.statusCode, 409);
        assert.equal(msg.payload.details.code, 'SPLIT_SEQUENCE_CLOSED');
        assert.equal(msg.method, undefined);
      }
    }
    const handler = new Function('msg', 'global', 'env', nodeById('lk_c06_join_result_handler_20261202').func);
    const closedResult = handler({ req: { method: 'GET', url: JOIN_RESULT_PATH } },
      { get: () => assert.fail('closed result reads no credentials') }, { get: () => undefined });
    assert.equal(closedResult[2].statusCode, 404);
    assert.equal(closedResult[2].payload.code, 'SPLIT_JOIN_RESULT_CLOSED');
    const enabled = { get: () => 'true' };
    for (const tokenExpires of [undefined, Date.now() + 1000]) {
      const fixtureGlobal = { get: key => key === 'vivacrm_access_token' && tokenExpires ? 'synthetic-only-token' : tokenExpires };
      const msg = { req: { method: 'GET', url: JOIN_RESULT_PATH, query: { operationId },
        headers: { authorization: 'Bearer fixture-only' } } };
      assert.equal(handler(msg, fixtureGlobal, enabled)[0].method, 'GET');
      msg.payload = { id: actorClientId }; msg.statusCode = 200;
      assert.equal(handler(msg, fixtureGlobal, enabled)[1].payload[0].actorClientId, actorClientId);
      msg.payload = [op()]; msg.statusCode = 200;
      const outputs = handler(msg, fixtureGlobal, enabled);
      assert.equal(outputs[0], null);
      assert.equal(outputs[1], null);
      assert.equal(outputs[2].statusCode, 202);
      assert.equal(outputs[2].payload.code, 'SPLIT_JOIN_RESULT_SERVICE_UNAVAILABLE');
      assert.equal(outputs[2].payload.operationId, operationId);
    }
    const gateway = new Function('msg', 'global', 'node', 'env', nodeById('lk_subscription_booking_router_20260804').func);
    const finalize = new Function('msg', 'global', 'node', 'env', nodeById('lk_subscription_booking_finalize_20260804').func);
    const begin = expected => ({ _splitCtx: split, _managedSubscriptionPolicyDecision: decision,
      _subscriptionBooking: { ...structuredClone(ctx), action: 'book', category: 'open_game',
        step: 'lk1_policy_decision', operationKey: 'fixture-key', sequentialQuote: expected } });
    const good = begin(quote);
    gateway(good, global, node, { get: () => undefined });
    assert.equal(good._subscriptionBooking.step, 'operation_insert');
    assert.equal(good.payload[0].joinReceipt.paymentRef, 'original-ref');
    assert.deepEqual(good.payload[0].sequentialQuote, quote);
    const changed = begin({ ...quote, amountMinor: amountMinor + 1 });
    gateway(changed, global, node, { get: () => undefined });
    assert.equal(changed.statusCode, 409);
    assert.equal(changed.payload.details.code, 'SPLIT_SEQUENCE_QUOTE_CHANGED');
    assert.deepEqual(changed.payload.details.quote, quote);
    assert.equal(changed._subscriptionBooking.step, 'lk1_policy_decision');
    assert.equal(changed.method, undefined);
    assert.equal(finalize(changed, global, node, { get: () => undefined })[1].statusCode, 409);
  });

test('A1 composes one graph, preserving FPR first refusal, ordinary CREATE custody and the exact inverse',
  { skip: !graphPath && 'Requires the private A1 preimage' }, async () => {
    const { composeResidencySequentialCheckout } = await import('../patch_nodered_residency_sequential_checkout.mjs');
    const source = readFileSync(graphPath);
    const { candidateBytes, contract } = composeResidencySequentialCheckout(source);
    assert.throws(() => composeResidencySequentialCheckout(Buffer.concat([source, Buffer.from(' ')])), /preimage/);
    const before = JSON.parse(source), after = JSON.parse(candidateBytes);
    assert.ok(candidateBytes.equals(Buffer.from(JSON.stringify(after, null, 4))));
    const nodes = new Map(after.map(n => [n.id, n]));
    assert.equal(nodes.size, before.length + 21);
    assert.equal(contract.allowedChanges.length, 10);
    const fpr = 'lk_residency_fpr_v5_gateway_20261205';
    assert.deepEqual(nodes.get('lk_subscription_booking_post_20260804').wires, [[fpr]]);
    assert.deepEqual(nodes.get(fpr).wires[0], ['lk_residency_group_checkout_entry']);
    assert.deepEqual(nodes.get(fpr).wires[1], before.find(n => n.id === fpr).wires[1]);
    assert.deepEqual(nodes.get('lk_residency_group_checkout_entry').wires[0], ['lk_subscription_booking_prepare_20260804']);
    for (const kind of ['create', 'join']) {
      const owner = nodes.get('lk_residency_c06_' + kind + '_owner_20261203');
      assert.equal(nodes.get(owner.store).type, 'padlhub-residency-c06-store');
    }
    const result = nodes.get('lk_split_create_result_handler_20261113').func;
    assert.ok(result.includes('const residencyStoredBinding = '));
    assert.ok(result.includes('residency_transaction'));
    const additions = new Set(contract.allowedAdditions.map(n => n.id));
    const restored = after.filter(n => !additions.has(n.id));
    for (const { id, fields } of contract.allowedChanges) {
      const original = before.find(n => n.id === id);
      for (const field of fields) nodes.get(id)[field] = original[field];
    }
    assert.ok(Buffer.from(JSON.stringify(restored, null, 4)).equals(source), 'inverse must restore the exact disk bytes');
  });
function residencyJoin() {
  const orderId = id(21);
  const operationId = 'lk-split-join-' + orderId.replaceAll('-', '');
  const row = op({ checkout: true });
  row.operationId = operationId;
  row._id = 'lk1-product:' + JSON.stringify([tenantKey, actorClientId, operationId]);
  row.joinReceipt.paymentRef = orderId;
  row.joinReceipt.deadlineAt = at;
  row.residencyJoinCustody = { schemaVersion: 1, orderId, gameId: split.gameId, exerciseId, operationId,
    providerClientId: actorClientId, clientSubscriptionId, paymentRef: orderId, purchaseTransactionId: id(22), targetDigest: 'a'.repeat(64) };
  const q = row.lk1;
  q.rule.productId = '4037a3a3-e551-4f9a-a9db-1410e46b8635';
  q.residencyBinding = { providerProductId: q.rule.productId, clientSubscriptionId, subscriptionInstanceId: id(23),
    mappingId: 'fixture', publicationId: 'fixture', policyVersion: 1, policyDigest: 'sha256:' + 'b'.repeat(64),
    activeFrom: at, activeTo: new Date(now + 30 * 86400000).toISOString() };
  q.fingerprint = JSON.stringify({ tenantKey, actorClientId, clientSubscriptionId, action: 'JOIN_GAME',
    rule: q.rule, purchaseDate: q.purchaseDate, residencyBinding: q.residencyBinding, target });
  const p = createSplitSequentialJoinResultProtocol();
  const next = (stage, value) => p.step(stage.state, event(value), now + 1);
  const profile = p.begin({ operationId }, now);
  const lookup = next(profile, { id: actorClientId });
  const found = next(lookup, [row]);
  assert.equal(found.effect.kind, 'http');
  const paid = { ...transaction, status: 'PAID', paymentMethod: 'SMS', paymentDate: at,
    paymentLegs: [{ source: 'CARD_ONLINE', amountKopecks: amountMinor }], cardPaymentInfo: { status: 'CONFIRMED' } };
  return { row, next, found, paid };
}

test('ONE_TIME JOIN binds a paid personal SERVICE to the original order and never reopens a bill', () => {
  const { row, next, found, paid } = residencyJoin();
  const payedBy = { product: { id: productId, productType: 'SERVICE', format: 'BOOKING_PAYMENT' },
    transaction: { id: transactionId, toPay: amountMinor, paymentMethod: 'SMS' } };
  const seat = { ...booking, paymentType: 'ONE_TIME', transactionId, clientSubscriptionId: null, groupPayerBookingId: null, payedBy };
  const product = { id: productId, type: 'SERVICE', count: 1, discount: 1_000_000 - amountMinor,
    paymentBookingIds: [bookingId], linkedExerciseId: exerciseId };
  const sold = { product: { id: productId }, bookingId, isUsed: true };
  const tx = { ...paid, products: [product], purchasedServices: [sold] };
  const bill = next(found, [seat]);
  assert.equal(bill.effect.method, 'GET');
  const read = next(bill, tx);
  assert.equal(read.effect.kind, 'find');
  const reply = next(read, [row]).effect.body;
  assert.equal(reply.settlementState, 'PAID');
  assert.equal(reply.clientId, actorClientId);
  assert.equal(reply.bookingId, bookingId);
  assert.equal(reply.paymentUrl, null);
  for (const change of [{ groupPayerBookingId: id(90) }, { transactionId: id(91) }, { cancelledAt: at },
    { payedBy: { ...payedBy, transaction: { ...payedBy.transaction, id: id(92) } } },
    { payedBy: { ...payedBy, product: { ...payedBy.product, id: id(93) } } },
    { clientSubscriptionId: undefined }, { clientSubscriptionId: '' }, { groupPayerBookingId: undefined },
    ...[{ paid: false }, { isPaid: false }, { settled: false }, { state: 'UNPAID' }, { possibleDoublePayment: true },
      { status: 'WAITING' }, { paymentStatus: 'REFUNDED' }, { client: { id: id(93) } },
      { linkedExerciseId: id(94) }, { oneTimeRefundMethod: 'CARD' }, { refundAmount: 1 }]
      .map(change => ({ payedBy: { ...payedBy, transaction: { ...payedBy.transaction, ...change } } })),
    { payedBy: null }, { clientId: id(94) }, { exerciseId: id(95) }]) {
    assert.equal(next(found, [{ ...seat, ...change }]).effect.status, 202);
  }
  for (const change of [{ paymentBookingIds: [id(96)] }, { paymentBookingIds: [bookingId, bookingId] },
    { bookingIds: [id(97)] }, { bookingIds: null }, { bookingIds: [] }, { linkedExerciseId: id(98) }]) {
    assert.equal(next(bill, { ...tx, products: [{ ...product, ...change }] }).effect.status, 202);
  }
  for (const purchasedServices of [[], [sold, sold], [{ ...sold, bookingId: id(99) }],
    [{ ...sold, exerciseId: id(99) }], [{ ...sold, clientBookingId: id(99) }], [{ ...sold, bookingIds: [id(99)] }],
    [{ ...sold, product: { id: productId, format: 'OTHER' } }], [{ ...sold, product: { id: productId, productType: 'OTHER' } }],
    [{ ...sold, refunded: true }], [{ ...sold, product: { id: id(100) } }]]) {
    assert.equal(next(bill, { ...tx, purchasedServices }).effect.status, 202);
  }
  // An unexpired invoice is still unusable once Viva reports a one-time sale.
  const current = structuredClone(row);
  current.joinReceipt.deadlineAt = deadlineAt;
  const open = next({ state: { ...found.state, op: current } }, [seat]);
  assert.equal(open.effect.method, 'GET');
  assert.equal(next(open, transaction).effect.status, 202);
  assert.equal(next(readOperation().found, [seat]).effect.status, 202);
});

test('original Residency JOIN accepts only its exact paid SERVICE, including after the checkout deadline', () => {
  const { row, next, found, paid } = residencyJoin();
  const bill = next(found, [{ ...booking, settled: true }]);
  assert.equal(bill.effect.method, 'GET');
  const reread = next(bill, paid);
  assert.equal(reread.effect.kind, 'find');
  const reply = next(reread, [row]).effect;
  assert.equal(reply.status, 200);
  assert.equal(reply.body.paymentUrl, null);
  assert.equal(reply.body.settlementState, 'PAID');
  assert.equal(reply.body.clientId, actorClientId);
  assert.equal(reply.body.paymentRef, row.joinReceipt.paymentRef);
  assert.equal(reply.body.transactionId, transactionId);
  assert.equal(next(reread, [{ ...row, releasedAt: at }]).effect.status, 202);
  for (const change of [{ paymentMethod: 'WIDGET' }, { transactionRefunds: [{}] }, { possibleDoublePayment: true },
    { products: [{ ...paid.products[0], refunded: true }] }, { paymentLegs: [{ ...paid.paymentLegs[0], refundAmount: 1 }] },
    { paymentDate: null }, { paymentLegs: [] }, { paymentLegs: [{ source: 'CARD_ONLINE', amountKopecks: 79000 }] },
    { id: id(22) }, { clientId: id(24) }, { exerciseId: id(25) }, { refundSum: 1 }, { paidAmountMinor: 79000 },
    { currency: 'USD' }, { paymentStatus: 'REFUNDED' }, { status: 'UNKNOWN' }, { cardPaymentInfo: { status: 'PENDING' } },
    { products: [{ ...paid.products[0], bookingIds: [id(29)] }] }]) {
    assert.equal(next(bill, { ...paid, ...change }).effect.status, 202);
  }
});

test('JOIN recovery never offers an invoice past its provider deadline', () => {
  const row = op({ checkout: true });
  const { p, found } = readOperation(row);
  const toTx = p.step(found.state, event([booking]), now + 3);
  const paymentDueDate = new Date(now + 60000).toISOString();
  const check = p.step(toTx.state, event({ ...transaction, paymentDueDate }), now + 4);
  assert.equal(p.step(check.state, event([row]), now + 5).effect.body.deadlineAt, paymentDueDate);
});
