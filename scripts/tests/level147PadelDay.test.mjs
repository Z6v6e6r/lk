import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { connectPadelDay } from '../level_147/padelDay.mjs';

const tenantKey = 'synthetic';
const clientId = 'synthetic-actor';
const exerciseId = 'synthetic-event';
const guardId = 'synthetic-guard';
const idempotencyKey = 'synthetic-operation';
const targetKey = 'trial-group-target-v2:' + JSON.stringify([tenantKey, clientId, exerciseId]);
const eventDate = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
const claim = { productId: 'synthetic-product', amountMinor: 100, tenant: tenantKey, clientId, exerciseId, eventDate, guardId, idempotencyKey, targetKey };
const guard = { _id: tenantKey + ':direction-5245:' + clientId, tenantKey, clientId, exerciseId, eventDate, guardId,
  idempotencyKey, dispatch: 'OPEN', checkoutOwner: 'LK1_GROUP_V1', status: 'LOCKED', createdAt: new Date(),
  updatedAt: new Date(), expiresAt: new Date(Date.now() + 300000) };
const transport = async url => ({ status: 200, url, json: async () => ({ id: clientId }) });
const command = { guardId, idempotencyKey, authorization: 'Bearer fixture', transactionId: 'untrusted' };

test('only the original authenticated actor and a verified group journal can confirm', async () => {
  let reads = 0;
  const db = { databaseName: 'games', collection: collectionName => ({
    dbName: 'games', collectionName, updateOne: () => assert.fail('unexpected write'),
    findOne: async () => { reads++; return collectionName === 'lk_trial_group_checkout_ops' ? null :
      { ...guard, dispatch: 'CLAIMED', targetKey }; },
  }) };
  const emit = async provider => connectPadelDay({ db, tenantKey, transport: provider })
    .padelDayOriginalMutationV1({ ...command, action: 'confirm' });
  assert.equal((await emit(async () => ({ status: 401 }))).statusCode, 403);
  assert.equal(reads, 0);
  assert.equal((await emit(transport)).statusCode, 409);
  assert.equal(reads, 4);
  const host = connectPadelDay({ db, tenantKey, transport });
  assert.equal(await host.padelDayClaimV1({ ...claim, targetKey: 'foreign' }), false);
  assert.equal((await host.padelDayOriginalMutationV1({ ...command, action: 'release' })).statusCode, 409);
});

const root = process.env.LEVEL_147_PD_FIXTURE;
const port = process.env.LEVEL_147_DISPOSABLE_PORT;
test('TRAINING-PD uses the existing local writer and protects the same guard after lost ACK and STOP',
  { skip: !root || !port }, async t => {
    assert.match(port, /^[1-9]\d{3,4}$/);
    const { MongoClient } = await import('mongodb');
    const client = new MongoClient('mongodb://127.0.0.1:' + port, { directConnection: true, retryWrites: false });
    t.after(() => client.close());
    await client.connect();
    const db = client.db('games');
    // Dedicated, newly started loopback fixture only. Never touch an existing games DB.
    assert.equal((await db.listCollections().toArray()).length, 0);
    const locks = db.collection('lk_padel_day_transactions');
    const ops = db.collection('lk_trial_group_checkout_ops');
    await locks.insertOne({ ...guard });
    const host = connectPadelDay({ db, tenantKey, transport });
    const env = { LK_PADEL_DAY_LEVEL_ENABLED: 'true', VIVA_TENANT_KEY: tenantKey, LK_TRAINING_LEVEL_MODE: 'enforce',
      LK_TRAINING_LEVEL_CUP_ORIGIN: 'http://127.0.0.1:21001', LK_TRAINING_LEVEL_CUP_TOKEN: randomUUID(),
      LK_TRAINING_LEVEL_VIVA_TENANT: tenantKey, LK_TRAINING_LEVEL_GROUP_TYPE_IDS: '1279',
      LK_TRAINING_LEVEL_VIVA_FIXTURE_ORIGIN: 'http://127.0.0.1:21002' };
    const exercise = { id: exerciseId, type: { id: 1279 }, direction: { id: 5245 },
      studio: { id: 'synthetic-station' }, timeFrom: new Date(Date.now() + 86400000).toISOString(),
      timeTo: new Date(Date.now() + 90000000).toISOString() };
    const product = { id: 'synthetic-product', cost: 100, name: 'Synthetic service', type: 'SERVICE' };
    const routers = {};
    for (const phase of ['forward', 'stop']) {
      const graph = JSON.parse(readFileSync(join(root, phase + '.json')));
      const source = graph.find(n => n.id === 'lk_level_group_local_v1_router').func;
      routers[phase] = new (Object.getPrototypeOf(async () => {}).constructor)('msg', 'global', 'node', 'env', source);
    }
    let sent = 0, insertAck;
    async function run(phase, recovery, patch = {}) {
      const msg = { req: { headers: { authorization: command.authorization }, query: { operationId: idempotencyKey } },
        payload: { exerciseId, source: 'one-time', productId: product.id, padelDayGuardId: guardId,
          padelDayRecovery: recovery, padelDayAmount: 100, ...patch } };
      for (let i = 0; i < 20; i++) {
        const out = await routers[phase](msg, { get: key => host[key] }, { warn() {} }, { get: k => env[k] });
        if (out[4]) return [msg.statusCode, msg.payload];
        if (out[1]) msg.payload = await ops.find(...msg.payload).toArray();
        else if (out[2]) {
          msg.payload = await ops.insertOne(...msg.payload);
          insertAck = structuredClone(msg);
        }
        else if (out[3]) msg.payload = await ops.updateOne(...msg.payload);
        else {
          assert.ok(out[0]);
          msg.responseUrl = msg.url;
          msg.statusCode = 200;
          if (msg.url.endsWith('/profile')) msg.payload = { id: clientId, phone: 'synthetic-phone' };
          else if (msg.url.includes('/bookings?')) msg.payload = { last: true, content: [], totalElements: 0 };
          else if (msg.url.includes('/exercises/')) msg.payload = exercise;
          else if (msg.url.includes('/products/')) msg.payload = [product];
          else if (msg.url.endsWith('/evaluate')) {
            assert.equal(msg.payload.directionId, 5245);
            msg.payload = { schemaVersion: 2, targetScope: 'DIRECTION', requestId: msg.payload.requestId,
              tenantId: tenantKey, typeId: 1279, directionId: 5245, enforced: true, shadow: false,
              decision: 'ALLOW', code: 'ELIGIBLE', retryable: false, rule: { minLevel: 3, maxLevel: 5.5 },
              evaluatedAt: new Date().toISOString() };
          } else if (msg.url.endsWith('/transactions')) {
            assert.equal((await locks.findOne({})).dispatch, 'CLAIMED');
            assert.equal((await ops.findOne({})).padelDayGuardId, guardId);
            sent++;
            msg.payload = { id: 'original-transaction' };
          } else if (msg.url.endsWith('/original-transaction/status')) {
            msg.payload = { id: 'original-transaction', clientId, toPay: 100, status: 'UNPAID',
              paymentDueDate: new Date(Date.now() + 60000).toISOString(),
              cardPaymentInfo: { paymentUrl: 'https://pay.vivacrm.ru/fixture' } };
          } else assert.fail('unrecognized transport');
        }
      }
      assert.fail('checkout loop');
    }
    const recovered = await host.padelDayResumeV1(claim);
    assert.equal(recovered.guardId, guardId);
    assert.equal(recovered.idempotencyKey, idempotencyKey);
    assert.equal(recovered.recoveryOnly, false);
    assert.equal(await host.padelDayResumeV1({ ...claim, clientId: 'other' }), null);
    assert.equal((await run('forward', false, { padelDayAmount: 101 }))[0], 409);
    assert.equal((await run('stop', false))[0], 409);
    assert.equal((await run('forward', true))[0], 202);
    assert.equal((await run('forward', false, { padelDayGuardId: 'other' }))[0], 202);
    assert.equal(sent, 0);
    const concurrent = await Promise.all([run('forward', false), run('forward', false)]);
    assert.ok(concurrent.some(([status]) => status === 200), JSON.stringify(concurrent));
    assert.equal((await run('stop', true))[1].id, 'original-transaction');
    assert.equal(sent, 1);
    if (process.env.LEVEL_INTEGRATED_KIT) {
      for (const [key, value] of [['LK_PADEL_DAY_LEVEL_ENABLED', 'false'], ['LK_TRAINING_LEVEL_STOP_NEW', 'true']]) {
        const late = structuredClone(insertAck);
        const result = await routers.forward(late, { get: key => host[key] }, { warn() {} },
          { get: k => k === key ? value : env[k] });
        assert.ok(!result[0] && result[4]);
        assert.equal(late.statusCode, 202);
      }
    }
    const original = await host.padelDayResumeV1(claim);
    assert.equal(original.recoveryOnly, true);
    assert.equal(original.productId, claim.productId);
    const tx = { id: 'original-transaction', clientId, status: 'UNPAID', toPay: 100,
      paymentUrl: 'https://pay.vivacrm.ru/fixture', paymentDueDate: new Date(Date.now() + 30000).toISOString() };
    for (const change of [{ status: 'PAID' }, { state: 'REFUNDED' }, { toPay: 99 }, { currency: 'USD' },
      { id: 'other' }, { paymentDueDate: guard.createdAt.toISOString() }, { clientId: 'other' },
      { cardPaymentInfo: { paymentUrl: tx.paymentUrl + 'other' } }, { cardPaymentStatus: { status: 'PAID' } }])
      assert.equal(await host.padelDayPaymentV1({ ...claim, transactionId: tx.id, tx: { ...tx, ...change } }), null);
    const mutate = action => host.padelDayOriginalMutationV1({ ...command, action });
    assert.equal((await mutate('release')).statusCode, 409);
    assert.equal((await mutate('confirm')).statusCode, 200);
    assert.equal((await mutate('confirm')).statusCode, 200);
    assert.equal((await locks.findOne({})).transactionId, 'original-transaction');
    assert.equal((await mutate('release')).statusCode, 409);
    assert.equal(await ops.countDocuments(), 1);
    const actor = 'synthetic-second';
    const second = { ...guard, clientId: actor, _id: tenantKey + ':direction-5245:' + actor };
    await locks.insertOne(second);
    const other = connectPadelDay({ db, tenantKey, now: () => guard.expiresAt.getTime() + 1, transport: async url =>
      ({ status: 200, url, json: async () => ({ id: actor }) }) });
    assert.equal((await other.padelDayResumeV1({ ...claim, clientId: actor })).recoveryOnly, true);
    const close = () => other.padelDayOriginalMutationV1({ ...command, action: 'release' });
    assert.equal((await close()).statusCode, 200);
    assert.equal((await close()).statusCode, 200);
    assert.equal(await host.padelDayClaimV1({ ...claim, clientId: actor,
      targetKey: 'trial-group-target-v2:' + JSON.stringify([tenantKey, actor, exerciseId]) }), false);
  });
