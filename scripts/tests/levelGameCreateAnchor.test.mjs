import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { composeLevelGameAnchorPublication } from '../lib/levelGameAnchorPublication.mjs';
import { patchLevelGameCreate, patchLevelHubCreateAnchor } from '../lib/levelGameBookingSources.mjs';
import { PAYMENT_NODE_IDS } from '../patch_live_game_payment_confirmation.mjs';
import { TRIAL_BOOKING_ID } from '../prepare_trial_group_eligibility_candidate.mjs';

const source = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const hub = source('nodered_lk1_hub_nodes/gateway.js');
const hooks = source('nodered_lk1_hub_nodes/gateway_hooks.js');
const policy = hub.slice(hub.indexOf('if (ctx.step === "lk1_policy_decision")'), hub.indexOf('\nconst paymentRoute ='));
const preaccept = hooks.split('// HUB_PREACCEPT\n')[1].split('// HUB_BOOKING')[0];
const composed = patchLevelHubCreateAnchor(`
const ctx = msg._subscriptionBooking;
const isObj = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const lk1Stop = (_, code) => ({ kind: 'hold', code });
const prepareMongoUpdate = (_, step, query, update) => ({ kind: 'claim', step, query, update });
const PREPARED_LEASE_MS = 60_000;
const OUTPUT_MONGO_INSERT = 2;
const emit = index => ({ kind: 'insert', index, ...msg });
function preparePreaccept(ctx) {
  const now = new Date();
  ${preaccept}
  return lk1Stop(ctx, 'fixture-not-create');
}
${policy}
if (ctx.step === "lk1_create_attempt_saved") return preparePreaccept(ctx);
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
        createTarget: JSON.stringify([slot.studioId, slot.roomId, slot.date, slot.timeFrom, slot.timeTo, rule]),
        anchor: { schemaVersion: 1, organizerClientId: actorClientId, ratingNumeric: 4, scale: 'padel-rating-grade-v1',
          source: 'CUP_CANONICAL', capturedAt: new Date(evaluatedAt).toISOString() } } },
  };
}

test('the real HUB source fragments insert and claim one immutable CREATE admission', () => {
  const input = fresh();
  const output = runHub(input);
  assert.equal(output.kind, 'insert');
  const record = output.payload[0];
  assert.equal(record.state, 'PREPARED');
  assert.equal(record.levelCreateAdmission.policyRevision, 7);
  assert.deepEqual(record.levelCreateAdmission.anchor, input._splitCtx.levelGameProof.anchor);
  assert.equal(record.levelCreateAdmission.paymentRef, input._splitCtx.paymentRef);
  const ctx = output._subscriptionBooking;
  const claim = runHub({ _subscriptionBooking: { ...ctx, step: 'lk1_create_attempt_saved' } });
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
  assert.equal(runHub(stale).code, 'LK1_CREATE_LEVEL_ADMISSION_NOT_OWNED');
  for (const change of [
    input => { input._splitCtx.levelGameProof.anchor.organizerClientId = 'foreign'; },
    input => { input._splitCtx.levelGameProof.evaluatedAt -= 11_000; },
    input => { input._subscriptionBooking.lk1.target.roomId = 'foreign'; },
    input => { input._splitCtx.levelGameRange.rule = null; },
  ]) {
    const invalid = fresh();
    change(invalid);
    assert.deepEqual(runHub(invalid), { kind: 'hold', code: 'LK1_CREATE_LEVEL_ADMISSION_UNAVAILABLE' });
  }
});

const gameCreate = new Function('msg', 'global', 'flow', 'node', 'env',
  patchLevelGameCreate(source('nodered_games_nodes/fn_create.js')));
const makeWriteArgs = new Function('msg', source('nodered_games_nodes/fn_game_upsert_args.js'));
const publicationPreimage = [
  { id: 'create', z: 'tab', type: 'function', wires: [['game-args'], ['answer']] },
  { id: TRIAL_BOOKING_ID, type: 'function', func: composed, wires: [[], [], ['op-insert']] },
  { id: 'game-args', type: 'function', func: source('nodered_games_nodes/fn_game_upsert_args.js'), wires: [['game-write']] },
  { id: 'game-write', type: 'mongodb4', collection: 'lk_games', operation: 'updateOne',
    wires: [['game-revision-ack']] },
  { id: 'game-revision-ack', type: 'function', outputs: 4, wires: [['answer'], [], [], [PAYMENT_NODE_IDS.confirmWriteAck]],
    func: source('nodered_legacy_command_prerequisite_nodes/fn_create_revision_ack.js') },
  { id: PAYMENT_NODE_IDS.confirmWriteAck, type: 'function', func: source('nodered_games_nodes/fn_game_confirm_write_ack.js') },
  { id: 'op-insert', type: 'mongodb4', mode: 'collection', collection: 'lk_subscription_daily_booking_ops',
    operation: 'insertOne', clientNode: 'mongo' },
  { id: 'mongo', type: 'mongodb4-client' },
];
const publicationPins = { operationInsertId: 'op-insert', gameWriteArgsId: 'game-args' };
const nodes = composeLevelGameAnchorPublication(publicationPreimage, 'create', publicationPins);
const prepare = new Function('msg', nodes.find(node => node.id.endsWith('v1_prepare')).func);
const attachNode = nodes.find(node => node.id.endsWith('v1_attach'));
const attach = msg => new Function('msg', 'anchorBindingCrypto', attachNode.func)(msg, { createHash });

test('publication retains the actual unified payment ACK and rejects a different branch', () => {
  const stable = nodes.find(node => node.id === 'game-revision-ack');
  assert.deepEqual(stable, publicationPreimage.find(node => node.id === stable.id));
  const direct = structuredClone(publicationPreimage);
  direct.find(node => node.id === 'game-write').wires = [[PAYMENT_NODE_IDS.confirmWriteAck]];
  assert.doesNotThrow(() => composeLevelGameAnchorPublication(direct, 'create', publicationPins));
  const wrong = structuredClone(publicationPreimage);
  wrong.find(node => node.id === stable.id).wires[3] = ['answer'];
  assert.throws(() => composeLevelGameAnchorPublication(wrong, 'create', publicationPins), /graph drift/);
});

function confirmed(original = runHub(fresh()).payload[0]) {
  const op = structuredClone(original);
  const transactionId = 'fixture-transaction', exerciseId = 'fixture-exercise', bookingId = 'fixture-booking';
  op.state = 'CONFIRMED';
  op.exerciseId = exerciseId;
  op.bookingId = bookingId;
  op.lk1.transactionId = transactionId;
  op.lk1.target.eventId = exerciseId;
  const message = { _action: 'confirm', _gamePaymentConfirmCtx: { clientId: op.actorClientId },
    _gamePaymentVerified: { verified: true, source: 'viva_transaction_readback',
      paymentRef: op.levelCreateAdmission.paymentRef, bookingId, exerciseId, transactionId },
    payload: { id: 'fixture-game', tenantKey: op.tenantKey, expectedRevision: 2, status: 'PAID',
      paymentRef: op.levelCreateAdmission.paymentRef, booking: { ...slot, exerciseId, bookingIds: [bookingId] },
      organizer: { id: op.actorClientId, name: 'Fixture' }, payment: { paid: true },
      settings: { levelRestriction: rule } } };
  const write = runGameCreate(message);
  assert.ok(write?._levelCreatePublish);
  return { op, write, message };
}

function runGameCreate(message) {
  return gameCreate(message, { get() {} }, { get() {} }, { warn() {} },
    { get: key => key === 'PADLHUB_PLATFORM_TENANT_KEY' ? 'fixture-tenant' : undefined })[0];
}

test('only an exact server-verified payment may project the original anchor before the game revision CAS', () => {
  const { op, write, message } = confirmed();
  const wrapped = prepare(structuredClone(write))[0];
  assert.equal(wrapped.payload[0]['levelCreateAdmission.paymentRef'], op.levelCreateAdmission.paymentRef);
  const projected = attach({ ...wrapped, payload: [op] });
  assert.deepEqual(projected.query, write.query);
  assert.deepEqual(projected.payload.$set['settings.levelAnchor'], op.levelCreateAdmission.anchor);
  assert.equal(projected.payload.$set['settings.levelAnchorOrigin'], 'LK1_HUB_VERIFIED_PAYMENT_V1');
  const { minLevel, maxLevel } = rule;
  const binding = createHash('sha256').update(JSON.stringify([
    op.tenantKey, op.actorClientId, op.levelCreateAdmission.paymentRef, op.exerciseId, op.bookingId,
    op.lk1.transactionId, slot.studioId, slot.roomId, start, end, minLevel, maxLevel,
  ])).digest('hex');
  assert.equal(projected.payload.$set['settings.levelAnchorBinding'], binding);
  assert.equal(projected._recordForResponse.settings.levelAnchor.ratingNumeric, 4);
  for (const rows of [[{ ...op, actorClientId: 'foreign' }], [{ ...op, lk1: { ...op.lk1, transactionId: 'foreign' } }],
    [{ ...op, levelCreateAdmission: { ...op.levelCreateAdmission, roomId: 'foreign' } }], [op, op], []]) {
    const pending = prepare(structuredClone(write))[0];
    const settled = attach({ ...pending, payload: rows });
    assert.deepEqual(settled.payload, write.payload);
  }
  const pending = prepare(structuredClone(write))[0];
  assert.deepEqual(attach({ ...pending, error: true, payload: null }).payload, write.payload);
  message._gamePaymentConfirmCtx.clientId = 'different';
  assert.equal(runGameCreate(message)._levelCreatePublish, undefined);
  message.payload.settings.levelAnchor = op.levelCreateAdmission.anchor;
  message._gamePaymentConfirmCtx.clientId = op.actorClientId;
  assert.equal(runGameCreate(message)._levelCreatePublish, undefined);
});

test('a later verified PAID confirmation repairs a missing anchor with an anchor-only CAS', () => {
  const { op, message } = confirmed();
  message._gamePaymentConfirmCtx.record = {
    id: message.payload.id, tenantKey: op.tenantKey, revision: 2, status: 'PAID', payment: { paid: true },
  };
  const write = runGameCreate(message);
  const resolved = attach({ ...prepare(write)[0], payload: [op] });
  assert.equal(resolved.query.status, 'PAID');
  assert.equal(resolved.query.revision, 2);
  assert.deepEqual(resolved.query['settings.levelAnchor'], { $exists: false });
  assert.deepEqual(resolved.payload, {
    $set: {
      'settings.levelAnchor': op.levelCreateAdmission.anchor,
      'settings.levelAnchorOrigin': 'LK1_HUB_VERIFIED_PAYMENT_V1',
      'settings.levelAnchorBinding': resolved._recordForResponse.settings.levelAnchorBinding,
    },
    $inc: { revision: 1 },
  });
});

test('a verified paid CREATE with no individual restriction seals explicit null bounds', () => {
  const { op, message } = confirmed();
  op.levelCreateAdmission.levelRestriction = null;
  message.payload.settings.levelRestriction = null;
  const write = runGameCreate(message);
  const resolved = attach({ ...prepare(write)[0], payload: [op] });
  const { tenantKey, actorClientId, exerciseId, bookingId, lk1, levelCreateAdmission } = op;
  const digest = createHash('sha256').update(JSON.stringify([
    tenantKey, actorClientId, levelCreateAdmission.paymentRef, exerciseId, bookingId,
    lk1.transactionId, slot.studioId, slot.roomId, start, end, null, null,
  ])).digest('hex');
  assert.equal(resolved.payload.$set['settings.levelAnchorBinding'], digest);
  assert.deepEqual(resolved.payload.$set['settings.levelAnchor'], levelCreateAdmission.anchor);
});

const mongoUri = process.env.LEVEL_WHOLE_COURT_REPLICA_TEST_URI;
if (mongoUri && !/^mongodb:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(mongoUri)) {
  throw new Error('CREATE anchor test requires a disposable loopback Mongo replica');
}
test('physical Mongo retains the pre-effect anchor and publishes it once at confirmed revision', {
  skip: !mongoUri,
}, async () => {
  const { MongoClient } = await import('mongodb');
  const open = async () => {
    const client = new MongoClient(mongoUri, { directConnection: true, serverSelectionTimeoutMS: 5000 });
    const hello = await client.db('admin').command({ hello: 1 });
    if (hello.setName !== 'levelcourt' || hello.isWritablePrimary !== true) {
      await client.close();
      throw new Error('CREATE anchor physical test needs the named disposable replica');
    }
    return client;
  };
  const dbName = 'level_game_anchor_test_' + randomUUID().replaceAll('-', '');
  let client = await open();
  try {
    const commands = runHub(fresh());
    const record = commands.payload[0];
    let operations = client.db(dbName).collection('lk_subscription_daily_booking_ops');
    await operations.insertOne(record, commands.payload[1]);
    const claim = runHub({ _subscriptionBooking: { ...commands._subscriptionBooking, step: 'lk1_create_attempt_saved' } });
    const modifiedAnchor = { ...record.levelCreateAdmission, policyRevision: 8 };
    assert.equal((await operations.updateOne({ ...claim.query, levelCreateAdmission: modifiedAnchor },
      claim.update)).matchedCount, 0);
    assert.equal((await operations.updateOne(claim.query, claim.update)).modifiedCount, 1);
    assert.equal((await operations.updateOne(claim.query, claim.update)).matchedCount, 0);
    await client.close();

    client = await open();
    operations = client.db(dbName).collection('lk_subscription_daily_booking_ops');
    const afterRestart = await operations.findOne({ _id: record._id });
    assert.deepEqual(afterRestart.levelCreateAdmission, record.levelCreateAdmission);
    assert.equal(afterRestart.state, 'PENDING_CONFIRMATION');
    const { op, write, message } = confirmed(afterRestart);
    // Disposable provider confirmation fixture. The tested game write still
    // consumes the same stored anchor, original payment and revision.
    await operations.replaceOne({ _id: op._id }, op);
    const games = client.db(dbName).collection('lk_games');
    await games.insertOne({ tenantKey: op.tenantKey, id: write.query.id, revision: 2, status: 'PAYMENT_PENDING',
      payment: { paymentRef: op.levelCreateAdmission.paymentRef }, settings: { levelRestriction: rule } });
    const missingRead = attach({ ...prepare(write)[0], error: true, payload: null });
    const settlementArgs = makeWriteArgs(missingRead).payload;
    assert.equal((await games.updateOne(...settlementArgs)).modifiedCount, 1);
    const paid = await games.findOne({ id: message.payload.id });
    assert.equal(paid.status, 'PAID');
    assert.equal(paid.settings.levelAnchor, undefined);
    message.payload = { ...paid, expectedRevision: paid.revision };
    message._gamePaymentConfirmCtx.record = paid;
    const wrapped = prepare(runGameCreate(message))[0];
    const rows = await operations.find(wrapped.payload[0], wrapped.payload[1]).toArray();
    const confirmedWrite = attach({ ...wrapped, payload: rows });
    const args = makeWriteArgs(confirmedWrite).payload;
    assert.deepEqual(args[2], { upsert: false });
    assert.equal((await games.updateOne(...args)).modifiedCount, 1);
    assert.equal((await games.updateOne(...args)).matchedCount, 0);
    const game = await games.findOne({ id: message.payload.id });
    assert.equal(game.revision, 4);
    assert.deepEqual(game.payment, paid.payment);
    assert.deepEqual(game.settings.levelAnchor, record.levelCreateAdmission.anchor);
  } finally {
    try { await client.db(dbName).dropDatabase(); } finally { await client.close(); }
  }
});
