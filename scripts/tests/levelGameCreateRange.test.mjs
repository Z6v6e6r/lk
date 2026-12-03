import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { patchLevelHubCreateRange } from '../lib/levelGameBookingSources.mjs';

const source = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const hub = source('nodered_lk1_hub_nodes/gateway.js');
const hooks = source('nodered_lk1_hub_nodes/gateway_hooks.js');
const policy = hub.slice(hub.indexOf('if (ctx.step === "lk1_policy_decision")'), hub.indexOf('\nconst paymentRoute ='));
const confirmedReplay = hub.slice(hub.indexOf('    ctx.lk1 = JSON.parse(JSON.stringify(quote));'),
  hub.indexOf('    ctx.exerciseId = operation.exerciseId;', hub.indexOf('    ctx.lk1 = JSON.parse(JSON.stringify(quote));')));
const confirmedRace = hub.slice(hub.indexOf('      if (ctx.lk1BeforeCreate === true) ctx.exerciseId = operation.exerciseId;'),
  hub.indexOf('      return lk1Checkout(ctx);', hub.indexOf('      if (ctx.lk1BeforeCreate === true) ctx.exerciseId = operation.exerciseId;')));
const preaccept = hooks.split('// HUB_PREACCEPT\n')[1].split('// HUB_BOOKING')[0];
const composed = patchLevelHubCreateRange(`
const ctx = msg._subscriptionBooking;
const isObj = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const lk1Stop = (_, code) => ({ kind: 'hold', code });
const prepareMongoUpdate = (_, step, query, update) => ({ kind: 'claim', step, query, update });
const PREPARED_LEASE_MS = 60_000;
const OUTPUT_MONGO_INSERT = 2;
const OUTPUT_FINAL = 4;
const emit = index => ({ kind: 'insert', index, ...msg });
function preparePreaccept(ctx) {
  const now = new Date();
  ${preaccept}
  return lk1Stop(ctx, 'fixture-not-create');
}
${policy}
if (ctx.step === "lk1_create_attempt_saved") return preparePreaccept(ctx);
if (ctx.step === "fixture_confirmed_replay") {
  const quote = msg.payload;
  ${confirmedReplay}
}
if (ctx.step === "fixture_confirmed_race") {
  const operation = msg.payload;
  ${confirmedRace}
}
if (ctx.step === "fixture_existing") {
  const operation = msg.payload;
  // The actual branch is selected only after the HUB owner has checked the original operation.
    if (operation.state === "PREPARED") return preparePreaccept(ctx);
}
`);
const runHub = new Function('msg', composed);
const normalizedDay = '2099-12-01';
const rule = { schemaVersion: 1, minLevel: 3, maxLevel: 5 };
const slot = { studioId: 'fixture-station', roomId: 'fixture-room', date: normalizedDay, timeFrom: '12:00', timeTo: '13:00' };
const start = normalizedDay + 'T09:00:00.000Z';
const end = normalizedDay + 'T10:00:00.000Z';

function fresh() {
  const operationId = randomUUID();
  const tenantKey = 'fixture-tenant', actorClientId = 'fixture-actor';
  const evaluatedAt = Date.now();
  return {
    _subscriptionBooking: { caller: 'split', managedAction: 'CREATE_GAME', lk1BeforeCreate: true,
      tenantKey, actorClientId, operationId, exerciseId: 'preflight:' + operationId,
      operationKey: 'lk1-product:' + JSON.stringify([tenantKey, actorClientId, operationId]),
      category: 'open_game', step: 'lk1_policy_decision',
      lk1: { target: { category: 'GAME', stationId: slot.studioId, roomId: slot.roomId, startsAt: start, durationMinutes: 60 } },
      lk1CreatePayload: { roomId: slot.roomId, timeFrom: start, timeTo: end } },
    _managedSubscriptionPolicyDecision: { eligible: true, benefit: { finalPriceMinor: 100 }, subscriptionVisitCount: 1 },
    _splitCtx: { action: 'create', operationId, clientId: actorClientId, levelGameTenant: tenantKey, paymentRef: randomUUID(),
      verifiedStudioId: slot.studioId, verifiedRoomId: slot.roomId, date: slot.date, fromTime: slot.timeFrom,
      toTime: slot.timeTo, levelGameRange: { rule }, levelGameProof: { resume: 'create', tenantId: tenantKey,
        clientId: actorClientId, operationId, evaluatedAt, mode: 'ENFORCE', policyRevision: 7,
        createTarget: JSON.stringify([slot.studioId, slot.roomId, slot.date, slot.timeFrom, slot.timeTo, rule]) } },
  };
}

test('the real HUB source fragments insert and claim one immutable CREATE admission', () => {
  const input = fresh();
  const output = runHub(input);
  assert.equal(output.kind, 'insert');
  const record = output.payload[0];
  assert.equal(record.state, 'PREPARED');
  assert.equal(record.levelCreateAdmission.policyRevision, 7);
  assert.deepEqual(record.levelCreateAdmission.levelRestriction, rule);
  assert.equal(record.levelCreateAdmission.anchor, undefined);
  assert.equal(record.levelCreateAdmission.paymentRef, input._splitCtx.paymentRef);
  const ctx = output._subscriptionBooking;
  const claim = runHub({ _splitCtx: input._splitCtx, _subscriptionBooking: { ...ctx, step: 'lk1_create_attempt_saved' } });
  assert.equal(claim.kind, 'claim');
  assert.deepEqual(claim.query.levelCreateAdmission, record.levelCreateAdmission);
  assert.equal(Object.hasOwn(claim.update.$set, 'levelCreateAdmission'), false);
  assert.equal(runHub({ _subscriptionBooking: { ...ctx, step: 'lk1_create_attempt_saved',
    levelCreateAdmission: undefined } }).code, 'LK1_CREATE_LEVEL_ADMISSION_NOT_OWNED');
  const resumed = structuredClone(input);
  resumed._subscriptionBooking.step = 'fixture_existing';
  delete resumed._subscriptionBooking.levelCreateAdmission;
  resumed.payload = record;
  const recovered = runHub(resumed);
  assert.equal(recovered.kind, 'claim');
  assert.deepEqual(recovered.query.levelCreateAdmission, record.levelCreateAdmission);
  const stale = structuredClone(resumed);
  stale.payload.levelCreateAdmission.evaluatedAt = '2026-01-01T10:00:00.000Z';
  assert.equal(runHub(stale).kind, 'claim');
  const drift = structuredClone(resumed);
  drift.payload.levelCreateAdmission.levelRestriction.maxLevel = 6;
  assert.equal(runHub(drift).code, 'LK1_CREATE_LEVEL_ADMISSION_NOT_OWNED');
  for (const change of [
    input => { input._splitCtx.levelGameProof.evaluatedAt -= 11_000; },
    input => { input._subscriptionBooking.lk1.target.roomId = 'foreign'; },
    input => { input._splitCtx.levelGameRange.rule = null; },
  ]) {
    const invalid = fresh();
    change(invalid);
    assert.deepEqual(runHub(invalid), { kind: 'hold', code: 'LK1_CREATE_LEVEL_ADMISSION_UNAVAILABLE' });
  }
});


test('a confirmed split CREATE replay returns to original readback with no new checkout', () => {
  for (const step of ['fixture_confirmed_replay', 'fixture_confirmed_race']) {
    const msg = fresh();
    msg._subscriptionBooking.step = step;
    msg._splitCtx.levelGameRange.rule = { ...rule, maxLevel: 6 };
    const out = runHub(msg);
    assert.equal(out.index, 4);
    assert.equal(out.statusCode, 202);
    assert.equal(out.payload.details.code, 'SPLIT_CREATE_RESULT_READBACK_REQUIRED');
    assert.equal(out.payload.paymentRef, undefined);
    assert.equal(out.payload.levelRestriction, undefined);
  }
});

test('FutureVisibility binds first publication to the receipt range, including zero HUB', async () => {
  const { levelFutureGameRangeSource } = await import('../lib/levelGameBookingSources.mjs');
  const run = new Function('msg', levelFutureGameRangeSource());
  for (const cash of [true, false]) {
    const tenantKey = 'fixture-tenant', actorClientId = 'fixture-actor', paymentRef = 'fixture-ref';
    const fromTime = '2035-02-01T10:00:00+03:00', toTime = '2035-02-01T11:00:00+03:00';
    const evidence = { exerciseId: 'fixture-exercise', actorBookingId: 'fixture-booking',
      studioId: 'fixture-station', roomId: 'fixture-room', date: '2035-02-01', timeFrom: '10:00', timeTo: '11:00', settled: !cash };
    const base = { tenantKey, actorClientId, operationId: 'fixture-original' };
    const op = cash ? { ...base, kind: 'LEVEL_CASH_SPLIT_CREATE_V1', state: 'RECEIPTED', paymentRef,
      studioId: evidence.studioId, roomId: evidence.roomId, levelRestriction: rule, fromTime, toTime,
      receipt: { exerciseId: evidence.exerciseId, bookingId: evidence.actorBookingId } }
      : { ...base, state: 'CONFIRMED', exerciseId: evidence.exerciseId, bookingId: evidence.actorBookingId,
        lk1: { target: { stationId: evidence.studioId, roomId: evidence.roomId, startsAt: fromTime },
          createPayload: { timeTo: toTime } },
        levelCreateAdmission: { ...base, schemaVersion: 1, paymentRef, levelRestriction: rule,
          stationId: evidence.studioId, roomId: evidence.roomId, startsAt: fromTime, endsAt: toTime } };
    const message = (levelRestriction, ref = paymentRef) => ({
      _futureGameAuth: { verified: true, mode: cash ? 'draft' : 'create', tenantKey, actorClientId, providerEvidence: evidence },
      payload: { settings: { payMode: 'split', levelRestriction }, payment: { paymentRef: ref } },
    });
    const exact = run(message(rule))[2];
    assert.ok(exact);
    assert.equal(exact.payload[0].tenantKey, tenantKey);
    assert.deepEqual(run({ ...exact, payload: [op] })[0].payload.settings.levelRestriction, rule);
    for (const request of [message({ ...rule, maxLevel: 6 }), message(rule, 'different-ref')]) {
      const read = run(request)[2];
      assert.equal(run({ ...read, payload: [op] })[1].statusCode, 409);
    }
    const missing = run(message(rule))[2];
    assert.equal(run({ ...missing, payload: [] })[1].statusCode, 409);
  }
});

test('cash split draft, paid confirmation and court move preserve stored bounds and confirmed roster in Mongo', {
  skip: !process.env.LK_LEVEL_SAVED_RANGE_TEST_MONGO_URI,
}, async () => {
  const uri = process.env.LK_LEVEL_SAVED_RANGE_TEST_MONGO_URI;
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/);
  const { MongoClient } = await import('mongodb');
  const { patchLevelGameCreate } = await import('../lib/levelGameBookingSources.mjs');
  const mongo = new MongoClient(uri, { directConnection: true, serverSelectionTimeoutMS: 5000 });
  const db = mongo.db('lk_level_saved_range_' + randomUUID().replaceAll('-', ''));
  try {
    await mongo.connect();
    const games = db.collection('lk_games');
    const create = new Function('msg', 'global', 'flow', 'node', 'env',
      patchLevelGameCreate(source('nodered_games_nodes/fn_create.js')));
    const args = new Function('msg', source('nodered_games_nodes/fn_game_upsert_args.js'));
    const run = message => create(message, { get() {} }, { get() {} }, { warn() {} },
      { get: key => key === 'PADLHUB_PLATFORM_TENANT_KEY' ? 'iSkq6G' : undefined });
    const paymentRef = randomUUID();
    const levelRestriction = { schemaVersion: 1, minLevel: 1.5, maxLevel: 2.5 };
    const game = {
      id: 'fixture-cash-split', tenantKey: 'iSkq6G', paymentRef, organizer: { id: 'fixture-actor', name: 'Организатор' },
      participants: [{ id: 'fixture-existing', status: 'CONFIRMED' }],
      booking: { ...slot, exerciseId: 'fixture-exercise', bookingIds: ['fixture-booking'] },
      payment: { amount: 125, paymentRef, paid: false, bookingIds: ['fixture-booking'] },
      settings: { levelRestriction, payMode: 'split' },
    };
    const draft = run({ req: { path: '/lk/games/drafts', query: {} }, payload: game });
    const draftWrite = await games.updateOne(...args(draft[0]).payload);
    assert.equal(draftWrite.upsertedCount, 1);
    const original = await games.findOne({ id: game.id });
    assert.equal(original.status, 'PAYMENT_PENDING');
    assert.deepEqual(original.settings.levelRestriction, levelRestriction);
    const confirm = run({
      req: { path: '/lk/games/confirm', query: {} },
      _gamePaymentVerified: { verified: true, source: 'viva_transaction_readback',
        paymentRef, transactionId: 'fixture-tx', exerciseId: 'fixture-exercise', bookingId: 'fixture-booking' },
      payload: { ...original, status: 'PAID', expectedRevision: original.revision,
        settings: { ...original.settings, levelRestriction: { ...levelRestriction, maxLevel: 6 } } },
    });
    const confirmWrite = args(confirm[0]).payload;
    const updated = await games.updateOne(...confirmWrite);
    assert.equal(updated.modifiedCount, 1);
    const confirmed = await games.findOne({ id: game.id });
    assert.equal(confirmed.status, 'PAID');
    assert.deepEqual(confirmed.settings.levelRestriction, levelRestriction);
    assert.deepEqual(confirmed.participants, original.participants);
    const replay = await games.updateOne(...confirmWrite);
    assert.equal(replay.modifiedCount, 0);
    assert.deepEqual(await games.findOne({ id: game.id }), confirmed);
    const move = new Function('msg', 'global', source('nodered_games_nodes/fn_viva_game_projection_sync_resolve.js'));
    const runId = 'fixture-court-move';
    const { _id, id, tenantKey, status, revision, updatedAt, booking } = confirmed;
    const moveInput = {
      _vivaProjectionSync: { runId, tenantKey, mode: 'ENFORCE' },
      _vivaProjectionSyncGroup: { date: booking.date, page: 0, pageSize: 200, maxPages: 1,
        games: [{ _id, id, tenantKey, status, revision, updatedAt, ...booking, exerciseId: booking.vivaExerciseId }] },
      statusCode: 200,
      payload: [{ id: booking.vivaExerciseId, studioId: booking.studioId, roomId: 'moved-room', roomName: 'Новый корт',
        date: booking.date, timeFrom: booking.timeFrom, timeTo: booking.timeTo, status: 'ACTIVE' }],
    };
    const [moves] = move(moveInput, {
      get: key => key === 'lk_viva_game_projection_sync_run_state' ? { runId, pendingDates: 1 } : undefined,
      set() {},
    });
    assert.equal(moves?.length, 1);
    assert.equal((await games.updateOne(...moves[0].payload)).modifiedCount, 1);
    const moved = await games.findOne({ id: game.id });
    assert.equal(moved.booking.roomId, 'moved-room');
    assert.deepEqual(moved.settings.levelRestriction, levelRestriction);
    assert.deepEqual(moved.participants, confirmed.participants);
  } finally {
    await db.dropDatabase().catch(() => undefined);
    await mongo.close();
  }
});
