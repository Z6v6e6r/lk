import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { patchJoinSettlement } from '../patch_live_lk1_join_settlement.mjs';

const routerId = 'lk_subscription_booking_router_20260804';
const finalId = 'lk_subscription_booking_finalize_20260804';
const splitId = '8f7bd5b482fe9763';
const tenant = 'fixture-tenant';
const actor = 'fixture-actor';
const subscription = 'fixture-subscription';
const bookingId = 'fixture-booking';
const transactionId = 'fixture-transaction';
const gameId = 'fixture-legacy-game';
const exerciseId = 'fixture-exercise';
const operationId = 'lk-split-join-fixture';
const reservationId = 'ac6bd04b-054a-4d44-b988-92103d6d1d45';
const price = 70000;
const paymentUrl = 'https://example.invalid/pay';
const residencyProduct = '4037a3a3-e551-4f9a-a9db-1410e46b8635';
const envValues = {
  PADLHUB_PLATFORM_INTERNAL_API_BASE_URL: 'https://canonical.example.invalid/internal/api/v1',
  PADLHUB_PLATFORM_TENANT_KEY: 'fixture-platform',
  PADLHUB_LEGACY_ROSTER_TOKEN: 'synthetic-token-with-at-least-32-characters',
  PADLHUB_LEGACY_ROSTER_BRIDGE_ENABLED: 'true',
};
const ownerUrl = envValues.PADLHUB_PLATFORM_INTERNAL_API_BASE_URL
  + '/fixture-platform/legacy-games/' + gameId + '/roster-commands';
const provider = {
  id: bookingId, clientId: actor, clientSubscriptionId: subscription, exerciseId, status: 'ACTIVE',
};
const platformBody = { legacyGameId: gameId, clientId: actor, bookingId, transactionId, exerciseId, amountMinor: price };
const journal = [];
const ack = matchedCount => ({ acknowledged: true, matchedCount, modifiedCount: matchedCount, upsertedCount: 0, upsertedId: null });
const globals = () => ({
  get: key => key === 'vivacrm_access_token' ? 'synthetic-viva-admin' : undefined,
  set() {},
});
const compile = body => new Function('msg', 'env', 'global', 'node', 'context', body);
const sandbox = fn => msg => fn(msg, { get: key => envValues[key] }, globals(),
  { id: 'synthetic-function', warn() {}, error() {} }, { get() {}, set() {} });

function runner(graph) {
  const index = new Map(graph.map(node => [node.id, node]));
  const router = index.get(routerId).func;
  const start = router.indexOf('function residencyStoredBinding(');
  const end = router.indexOf('\n}', start) + 2;
  const source = 'const RESIDENCY_PRODUCT_ID = ' + JSON.stringify(residencyProduct) + ';\n'
    + '\nconst residencyProofId = v => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{2,199}$/.test(v);\n'
    + router.slice(start, end) + '\n'
    + router.slice(router.indexOf('const lk1Fingerprint = '), router.indexOf('const lk1DiscountOwned = '));
  return {
    route: sandbox(compile(router)),
    finalize: sandbox(compile(index.get(finalId).func)),
    split: sandbox(compile(index.get(splitId).func)),
    confirm: sandbox(compile(index.get('legacy_payment_confirm_canonical_prepare_20260816').func)),
    project: sandbox(compile(index.get('legacy_roster_bridge_response_20260816').func)),
    fingerprint: sandbox(compile(source + '\nreturn lk1Fingerprint(msg.identity, msg.quote);')),
  };
}

function fixture(nodes, cohort = 'residency', action = 'JOIN_GAME') {
  const category = { BOOK_GROUP_TRAINING: 'group_training', BOOK_TOURNAMENT: 'tournament' }[action] || 'open_game';
  const actionIsGame = category === 'open_game';
  const isCreate = action === 'CREATE_GAME';
  const amount = cohort === 'visit' ? 0 : price;
  const ctx = {
    caller: isCreate ? 'split_create_readonly_preflight' : (actionIsGame ? 'split' : 'http'),
    action: 'book', managedAction: actionIsGame ? action : undefined, category,
    tenantKey: tenant, actorClientId: actor, actorPhone: '12025550113',
    operationId, clientSubscriptionId: subscription, exerciseId, lk1IngressReplay: true,
    step: 'lk1_ingress_operation_find', authHeader: 'Bearer synthetic-user',
  };
  if (isCreate) {
    ctx.lk1CreatePayload = { roomId: 'fixture-room' };
    ctx.prospectiveTarget = { studioId: 'fixture-studio', roomId: 'fixture-room',
      timeFrom: '2099-01-01T12:00:00.000Z', timeTo: '2099-01-01T13:00:00.000Z' };
  }
  const quote = {
    rule: { productId: cohort === 'residency' ? residencyProduct : 'fixture-product',
      ...(!actionIsGame ? { groupTrainingDiscountPercent: 30, tournamentDiscountPercent: 30 } : {}) },
    target: { eventId: exerciseId, stationId: 'fixture-studio', roomId: 'fixture-room',
      startsAt: '2099-01-01T12:00:00.000Z', durationMinutes: 60,
      ...(!actionIsGame ? { category: category.toUpperCase(), priceProductId: 'fixture-event-tariff', basePriceMinor: 100000 } : {}) },
    decision: { eligible: true, subscriptionVisitCount: ['visit', 'paid-visit'].includes(cohort) ? 1 : 0,
      benefit: { finalPriceMinor: amount } },
    ...(isCreate ? { createPayload: ctx.lk1CreatePayload } : {}),
    ...(cohort === 'residency' ? { residencyBinding: {
      providerProductId: residencyProduct, subscriptionInstanceId: 'fixture-instance',
      clientSubscriptionId: subscription, policyVersion: 1, policyDigest: 'sha256:' + 'a'.repeat(64),
      mappingId: 'fixture-mapping', publicationId: 'fixture-publication',
      activeFrom: '2098-12-15T00:00:00.000Z', activeTo: '2099-01-14T00:00:00.000Z',
    } } : {}),
    ...(amount ? {
      transactionAttemptedAt: '2026-11-30T09:00:00.000Z', transactionId,
      transactionIntent: { bookingId, actorClientId: actor, studioId: 'fixture-studio', chargeMinor: amount,
        ...(!actionIsGame ? { productId: 'fixture-event-tariff', productType: 'SERVICE', baseMinor: 100000, discountMinor: 30000 } : {}) },
      checkout: { transactionId, toPayMinor: amount, paymentUrl },
    } : {}),
  };
  quote.fingerprint = nodes.fingerprint({ _subscriptionBooking: {}, identity: { ...ctx, managedAction: action }, quote });
  const row = {
    _id: 'lk1-product:' + JSON.stringify([tenant, actor, operationId]), operationId,
    tenantKey: tenant, actorClientId: actor, clientSubscriptionId: subscription, exerciseId,
    category, state: 'CONFIRMED', bookingId, updatedAt: '2026-11-30T09:00:00.000Z',
    ...(amount ? { settlementState: 'PAYMENT_REQUIRED' } : {}), lk1: quote,
  };
  const split = actionIsGame ? { action: isCreate ? 'create' : 'join', exerciseId, operationId, gameId,
    clientSubscriptionId: subscription, paymentRef: operationId } : undefined;
  return { row, ctx, split };
}

function request(nodes, f, modifications = {}) {
  return nodes.route({
    _subscriptionBooking: structuredClone(f.ctx), _splitCtx: structuredClone(f.split),
    payload: [structuredClone(f.row)], ...modifications,
  });
}

function afterProvider(nodes, f, providerRow = provider) {
  const result = request(nodes, f);
  assert.equal(result[0]?.method, 'GET', JSON.stringify(result[4]?.payload));
  assert.match(result[0].url, /\/exercises\/.+\/bookings/);
  return nodes.route({ ...result[0], statusCode: 200, payload: [providerRow] });
}

function finalize(nodes, out) {
  assert.ok(out[4], JSON.stringify(out.map(Boolean)));
  return nodes.finalize(out[4])[1];
}

function receipt(nodes, read, state, options = {}) {
  assert.equal(read?.payload?.command, 'READ_PAID_JOIN_SETTLEMENT');
  assert.equal(read.url, ownerUrl);
  assert.deepEqual(read.payload, { command: 'READ_PAID_JOIN_SETTLEMENT',
    ...Object.fromEntries(Object.entries(platformBody).filter(([key]) => key !== 'legacyGameId')) });
  return nodes.route({ ...read, statusCode: 200, responseUrl: read.url,
    payload: { ...platformBody, state, ...(state === 'CONFIRMED' ? { reservationId } : {}) }, ...options });
}

function saveRow(out, row) {
  const [query, change, options] = out[3].payload;
  assert.deepEqual(options.writeConcern, { w: 'majority', j: true });
  assert.equal(query.actorClientId, row.actorClientId);
  assert.equal(query._id, row._id);
  assert.equal(query.state, row.state);
  assert.equal(query.operationId, row.operationId);
  assert.deepEqual(query['lk1.checkout'], row.lk1.checkout);
  assert.equal(query.updatedAt, row.updatedAt);
  assert.deepEqual(query['lk1.unpaidCancellation'], { $exists: false });
  assert.deepEqual(query['lk1.joinSettlement'], { $exists: false });
  const marker = change.$set['lk1.joinSettlement'];
  return { ...row, updatedAt: change.$set.updatedAt, settlementState: change.$set.settlementState,
    lk1: { ...row.lk1, joinSettlement: marker } };
}

function assertPaid(message) {
  assert.equal(message.statusCode, 200);
  assert.deepEqual(Object.fromEntries(['bookingId','transactionId','reservationId','toPayMinor','paymentUrl','paid','settlementState','canonicalConfirmed']
    .map(key => [key, message.payload[key]])), {
    bookingId, transactionId, reservationId, toPayMinor: 0, paymentUrl: null,
    paid: true, settlementState: 'CONFIRMED', canonicalConfirmed: true,
  });
}

for (const [baseline, path] of [['ab2af12d', process.env.JOIN_PRODUCTION_GRAPH], ['exact-v4', process.env.JOIN_V4_GRAPH]]) {
  assert.ok(path, `Missing ${baseline} graph path`);
  const original = readFileSync(path);
  const beforeGraph = JSON.parse(original);
  const { candidate, receipt: composition } = patchJoinSettlement(original);
  const afterGraph = JSON.parse(candidate);
  const before = runner(beforeGraph);
  const after = runner(afterGraph);

  test(`${baseline} exact changed bodies, stable graph topology and apply gate`, () => {
    assert.deepEqual(beforeGraph.map(node => node.id), afterGraph.map(node => node.id));
    for (const [i, node] of afterGraph.entries()) {
      const originalNode = beforeGraph[i];
      const actual = { ...node };
      if (composition.changed.some(change => change.id === node.id)) actual.func = originalNode.func;
      assert.deepEqual(actual, originalNode);
    }
    assert.equal(createHash('sha256').update(candidate).digest('hex'), composition.candidateSha256);
    assert.throws(() => patchJoinSettlement(candidate), /requires the exact/);
  });

  test(`${baseline} JOIN checkout → confirmed callback → stale replay BEFORE and AFTER`, () => {
    const data = fixture(before);
    const payment = {
      operationType: 'TRANSACTION', operationId: transactionId, bookingId, exerciseId,
      clientPhoneE164: '+12025550113', verifiedAt: '2026-11-30T09:02:00.000Z', amountMinor: price, currency: 'RUB',
    };
    const callback = before.confirm({
      _legacyPaymentConfirm: { operationType: 'TRANSACTION', operationId: transactionId, bookingId,
        expectedExerciseId: exerciseId, gameId, idempotencyKey: 'synthetic-callback-id',
        reservationId, authorization: 'Bearer synthetic-user' },
      _verifiedPaymentEvidence: payment,
    })[0];
    assert.equal(callback.payload.command, 'CONFIRM_PAYMENT');
    assert.equal(callback.payload.evidence.amountMinor, price);
    const canonicalProjection = {
      commandId: '77738668-da06-45e6-bc1a-ed3ee0a83786',
      projection: { legacyGameId: gameId, canonicalGameId: 'fixture-canonical-game',
        relation: 'PARTICIPANT', aggregateRevision: 2, reservationId,
        player: { userId: 'fixture-canonical-actor', displayName: 'Fixture Actor', phoneE164: '+12025550113' } },
    };
    for (const replayed of [false, true]) {
      const projected = before.project({ ...callback, statusCode: 200, payload: { ...canonicalProjection, replayed } })[0];
      assert.equal(projected._legacyRosterProjection.replayed, replayed);
      assert.equal(projected._legacyRosterProjection.reservationId, reservationId);
    }
    const red = finalize(before, afterProvider(before, data));
    assert.equal(red.payload.toPayMinor, price);
    assert.equal(red.payload.settlementState, 'PAYMENT_REQUIRED');
    const matched = receipt(after, afterProvider(after, data)[0], 'CONFIRMED');
    const settled = saveRow(matched, data.row);
    assert.equal(settled.settlementState, 'CONFIRMED');
    assert.deepEqual(settled.lk1.checkout, data.row.lk1.checkout);
    const green = finalize(after, after.route({ ...matched[3], payload: ack(1) }));
    assertPaid(green);
    journal.push({ baseline, before: red.payload, after: green.payload,
      ledgerBefore: data.row.settlementState, ledgerAfter: settled.settlementState, replayFinanceWrites: 0 });
  });

  test(`${baseline} restart, concurrent callbacks and replay, CAS loss and lost acknowledgement`, () => {
    const f = fixture(after);
    const stillUnpaid = afterProvider(after, f)[0];
    const vivaRead = receipt(after, stillUnpaid, 'PENDING')[0];
    assert.equal(vivaRead.method, 'GET');
    assert.match(vivaRead.url, /transactions\/fixture-transaction$/);
    const providerResponse = { ...vivaRead, statusCode: 200, responseUrl: vivaRead.url };
    const boundTransaction = { id: transactionId, clientId: actor, bookingId, exerciseId, toPayMinor: price, currency: 'RUB' };
    const pending = finalize(after, after.route({ ...structuredClone(providerResponse),
      payload: { ...boundTransaction, status: 'UNPAID' } }));
    assert.equal(pending.payload.settlementState, 'PAYMENT_REQUIRED');
    assert.equal(pending.payload.toPayMinor, price);
    const callbackInFlight = finalize(after, after.route({ ...structuredClone(providerResponse),
      payload: { ...boundTransaction, status: 'PAID', paidAmountMinor: price } }));
    assert.equal(callbackInFlight.statusCode, 202);
    assert.equal(callbackInFlight.payload.paymentUrl, undefined);
    const first = receipt(after, afterProvider(after, f)[0], 'CONFIRMED')[3];
    const second = receipt(after, afterProvider(after, f)[0], 'CONFIRMED')[3];
    const row = saveRow([null, null, null, first], f.row);
    assertPaid(finalize(after, after.route({ ...first, payload: ack(1) })));
    for (const state of [{ ...second, payload: ack(0) }, { ...second, payload: null, error: { code: 'ACK_LOST' } }]) {
      const readback = after.route(structuredClone(state))[1];
      assert.equal(readback.payload.settlementState, 'CONFIRMED');
      assert.deepEqual(readback.payload['lk1.joinSettlement'], row.lk1.joinSettlement);
      assertPaid(finalize(after, after.route({ ...readback, payload: [row] })));
    }
    const restarted = runner(afterGraph);
    const check = receipt(restarted, afterProvider(restarted, { ...f, row })[0], 'CONFIRMED');
    assert.equal(check[3], null);
    assertPaid(finalize(restarted, restarted.route({ ...check[1], payload: [row] })));
    const disappeared = afterProvider(restarted, { ...f, row }, { ...provider, status: 'CANCELLED' });
    assert.equal(finalize(restarted, disappeared).statusCode, 202);
    assert.equal(disappeared[3], null);

  });

  test(`${baseline} owner mismatch, untrusted receipt, outage then recovery, unpaid cancellation conflict`, () => {
    const f = fixture(after);
    const wrong = request(after, { ...f, row: { ...f.row, actorClientId: 'other-client' } });
    assert.notEqual(finalize(after, wrong).payload.settlementState, 'CONFIRMED');
    const providerMismatch = afterProvider(after, f, { ...provider, clientId: 'other-client' });
    assert.equal(finalize(after, providerMismatch).statusCode, 202);
    for (const overrides of [{ statusCode: 503 }, { responseUrl: 'https://untrusted.example.invalid' },
      { payload: { ...platformBody, state: 'CONFIRMED', reservationId, transactionId: 'other-transaction' } }]) {
      const result = receipt(after, afterProvider(after, f)[0], 'CONFIRMED', overrides);
      assert.equal(finalize(after, result).statusCode, 202);
      assert.equal(result[3], null);
    }
    const result = receipt(after, afterProvider(after, f)[0], 'CONFIRMED');
    const readback = after.route({ ...structuredClone(result[3]), payload: ack(0) })[1];
    assert.equal(finalize(after, after.route({ ...readback, payload: [] })).statusCode, 202);
    assertPaid(finalize(after, after.route({ ...result[3], payload: ack(1) })));
  });

  test(`${baseline} JOIN nonresident, subscription visit and subscription with copay`, () => {
    for (const cohort of ['ordinary', 'visit', 'paid-visit']) {
      const f = fixture(after, cohort);
      const result = afterProvider(after, f);
      if (cohort === 'visit') {
        assert.deepEqual(finalize(after, result).payload, finalize(before, afterProvider(before, f)).payload);
        assert.equal(finalize(after, afterProvider(after, f)).payload.toPayMinor, 0);
      } else {
        const update = receipt(after, result[0], 'CONFIRMED');
        assert.equal(saveRow(update, f.row).lk1.decision.subscriptionVisitCount, cohort === 'ordinary' ? 0 : 1);
        assertPaid(finalize(after, after.route({ ...update[3], payload: ack(1) })));
      }
    }
  });
  test(`${baseline} CREATE, GROUP_TRAINING, tournament retain response`, () => {
    for (const action of ['CREATE_GAME', 'BOOK_GROUP_TRAINING', 'BOOK_TOURNAMENT']) {
      const f = fixture(after, 'ordinary', action);
      const lhs = finalize(before, request(before, f));
      const rhs = finalize(after, request(after, f));
      // The unowned tournament request still fails at the independent admission fence.
      assert.equal(lhs.statusCode, action === 'BOOK_TOURNAMENT' ? 202 : 200, action + ': ' + JSON.stringify(lhs.payload));
      if (action === 'BOOK_TOURNAMENT') assert.equal(lhs.payload.details.code, 'TOURNAMENT_ADMISSION_UNRESOLVED');
      else assert.equal(lhs.payload.toPayMinor, 70000);
      assert.equal(rhs.statusCode, lhs.statusCode);
      assert.deepEqual(rhs.payload, lhs.payload);
    }
    if (baseline === 'exact-v4') {
      const make = () => ({ statusCode: 200, payload: { state: 'CONFIRMED', paid: true, toPayMinor: 50000 },
        _subscriptionBooking: { lk1IngressReplay: true, step: 'lk1_residency_training_replay_transaction',
          lk1: { checkout: { toPayMinor: 50000, paymentUrl, transactionId } } } });
      assert.deepEqual(after.finalize(make())[1].payload, before.finalize(make())[1].payload);
    }
  });

  if (baseline === 'exact-v4') test('exact-v4 owner shortcut with URL null retains ids and clears due amount', () => {
    const input = () => ({
      _splitCtx: { action: 'join', operationId, exerciseId, gameId },
      _guardedPaidJoin: { phase: 'reserve', key: operationId, phoneE164: '+12025550113', url: ownerUrl, next: { branch: 0 } },
      requestTimeout: 7000, method: 'POST', url: ownerUrl, responseUrl: ownerUrl, statusCode: 200,
      req: { headers: { authorization: 'Bearer synthetic-user' } },
      payload: { reservationId, confirmed: true, clientId: actor, clientPhoneE164: '+12025550113',
        checkout: { ok: true, mode: 'join', operationId, paymentRef: operationId, gameId, exerciseId,
          bookingId, transactionId, paymentUrl: null, settlementState: 'PAYMENT_REQUIRED', toPayMinor: price, toPay: 700 } },
    });
    const red = before.split(input())[1];
    assert.equal(red.payload.toPayMinor, price);
    assert.equal(red.payload.paymentUrl, null);
    assert.equal(red.payload.settlementState, 'PAYMENT_REQUIRED');
    const read = after.split(input())[5];
    assert.equal(read.payload.command, 'READ_PAID_JOIN_SETTLEMENT');
    const green = after.split({ ...read, responseUrl: ownerUrl, statusCode: 200,
      payload: { ...platformBody, state: 'CONFIRMED', reservationId } })[1];
    assertPaid(green);
    journal.push({ baseline: 'exact-v4 shortcut', before: red.payload, after: green.payload, replayFinanceWrites: 0 });
  });
}

test.after(() => {
  if (process.env.JOIN_REPLAY_EVIDENCE) writeFileSync(process.env.JOIN_REPLAY_EVIDENCE, JSON.stringify(journal, null, 2) + '\n');
});
