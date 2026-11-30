/**
 * P0.4/P0.5 evidence on the isolated stand: a real Node-RED process, a real
 * (loopback, disposable) MongoDB and a synthetic Viva provider. No production,
 * provider or shared-state access.
 *
 * Run with RA_BOOST_MONGO_URI pointing at an isolated loopback MongoDB; without it
 * every case is skipped rather than silently passing.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { MongoClient } from 'mongodb';
import {
  actorId, amountMinor, baseSubscription, instance, orderId, productId, secondOrderId,
  startStand, tenant, transaction,
} from './support/raBoostStand.mjs';

const uri = process.env.RA_BOOST_MONGO_URI;
if (uri && !/^mongodb:\/\/127\.0\.0\.1:2701[89]\//.test(uri))
  throw new Error('RA Boost stand requires an isolated loopback MongoDB');

const lockId = 'ra-boost:v1:' + crypto.createHash('sha256')
  .update([tenant, actorId, productId].join('\0')).digest('hex');
const iso = (offset) => new Date(Date.now() + offset).toISOString();
const day = 86_400_000;

async function counts(dbName) {
  const client = new MongoClient(uri, { directConnection: true, serverSelectionTimeoutMS: 5000 });
  await client.connect();
  try {
    const db = client.db(dbName);
    return {
      locks: await db.collection('lk_ra_boost_checkout_ops').countDocuments(),
      ledger: await db.collection('lk_subscription_daily_booking_ops').countDocuments(),
    };
  } finally { await client.close(); }
}

async function locks(dbName) {
  const client = new MongoClient(uri, { directConnection: true, serverSelectionTimeoutMS: 5000 });
  await client.connect();
  try { return await client.db(dbName).collection('lk_ra_boost_checkout_ops').find({}).toArray(); }
  finally { await client.close(); }
}

async function stand(t, options = {}) {
  const dbName = 'ra_boost_stand_' + crypto.randomUUID().replaceAll('-', '');
  const instance = await startStand({ mongoUri: uri, dbName, ...options });
  t.after(async () => {
    await instance.stop();
    const client = new MongoClient(uri, { directConnection: true, serverSelectionTimeoutMS: 5000 });
    await client.connect();
    await client.db(dbName).dropDatabase();
    await client.close();
  });
  return { stand: instance, dbName };
}

const paid = (over = {}) => transaction({ status: 'PAID', paymentDate: iso(-30_000), ...over });
const skip = !uri;

test('a standalone purchase runs through the real graph and records one lock', { skip }, async (t) => {
  const { stand: s, dbName } = await stand(t);
  const result = await s.purchase();
  assert.equal(result.statusCode, 200, JSON.stringify(result.payload));
  assert.equal(result.payload.status, 'AWAITING_PAYMENT');
  assert.equal(result.payload.orderId, orderId);
  assert.equal(result.payload.amountMinor, amountMinor);
  assert.equal(s.state.posts.length, 1);
  const rows = await locks(dbName);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]._id, lockId);
  assert.equal(rows[0].state, 'HELD');
  assert.equal(rows[0].orderId, orderId);
  assert.match(rows[0].attemptNonce, /^[a-f0-9-]{36}$/);
});

test('a purchase and activation never write the daily booking ledger', { skip }, async (t) => {
  const { stand: s, dbName } = await stand(t);
  s.state.transactions.set(orderId, paid());
  s.state.instances = [instance()];
  await s.purchase();
  assert.equal((await s.status()).payload.status, 'ACTIVE');
  // Rights come from the instance; the purchase must not create, reset or extend a
  // daily allowance row of its own.
  assert.deepEqual(await counts(dbName), { locks: 1, ledger: 0 });
});

test('payment and activation move the lock PENDING -> PAID -> ACTIVE with server instants', { skip }, async (t) => {
  const { stand: s, dbName } = await stand(t);
  await s.purchase();
  assert.equal((await s.status()).payload.status, 'PENDING');

  s.state.transactions.set(orderId, paid());
  const pending = await s.status();
  assert.equal(pending.statusCode, 200);
  assert.equal(pending.payload.status, 'PAID');
  assert.equal((await locks(dbName))[0].state, 'PAID');

  s.state.instances = [instance()];
  const active = await s.status();
  assert.equal(active.payload.status, 'ACTIVE');
  assert.equal(typeof active.payload.activatedAt, 'number');
  assert.equal(typeof active.payload.expiresAt, 'number');
  assert.equal((await locks(dbName))[0].state, 'ACTIVE');
});

test('a real Node-RED restart resumes the lock from MongoDB without a second order', { skip }, async (t) => {
  const { stand: s } = await stand(t);
  await s.purchase();
  await s.restart();
  const status = await s.status();
  assert.equal(status.statusCode, 200);
  assert.equal(status.payload.status, 'PENDING');
  const resumed = await s.purchase();
  assert.equal(resumed.payload.status, 'AWAITING_PAYMENT');
  assert.equal(resumed.payload.orderId, orderId);
  assert.equal(s.state.posts.length, 1);
});

test('two concurrent purchases create exactly one provider order', { skip }, async (t) => {
  const { stand: s, dbName } = await stand(t);
  const [first, second] = await Promise.all([
    s.purchase({ key: 'stand-key-alpha' }), s.purchase({ key: 'stand-key-bravo' }),
  ]);
  assert.equal(s.state.posts.length, 1);
  for (const result of [first, second]) {
    if (result.payload?.orderId) assert.equal(result.payload.orderId, orderId);
  }
  assert.ok([first, second].some((r) => r.statusCode === 200 && r.payload.status === 'AWAITING_PAYMENT'));
  const rows = await locks(dbName);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].state, 'HELD');
});

test('an UNKNOWN create is reconciled on the original key without a second order', { skip }, async (t) => {
  const { stand: s, dbName } = await stand(t);
  s.state.createStatus = 500;
  const unknown = await s.purchase();
  assert.equal(unknown.statusCode, 202);
  assert.equal(unknown.payload.status, 'UNKNOWN');
  assert.equal((await locks(dbName))[0].state, 'UNRESOLVED');

  s.state.createStatus = 200;
  const recovered = await s.purchase();
  assert.equal(recovered.statusCode, 200);
  assert.equal(recovered.payload.status, 'AWAITING_PAYMENT');
  assert.equal(recovered.payload.orderId, orderId);
  assert.equal(s.state.posts.length, 1);
});

test('a paid order without an active instance stays PAID', { skip }, async (t) => {
  const { stand: s, dbName } = await stand(t);
  await s.purchase();
  s.state.transactions.set(orderId, paid());
  const status = await s.status();
  assert.equal(status.payload.status, 'PAID');
  assert.notEqual(status.payload.status, 'ACTIVE');
  assert.equal((await locks(dbName))[0].state, 'PAID');
});

test('new orders can be closed while an existing attempt stays serviceable', { skip }, async (t) => {
  const closed = await stand(t, { newOrders: false });
  const blocked = await closed.stand.purchase();
  assert.equal(blocked.statusCode, 503);
  assert.equal(blocked.payload.code, 'RA_BOOST_NEW_ORDERS_DISABLED');
  assert.equal(closed.stand.state.posts.length, 0);

  const { stand: s } = await stand(t);
  await s.purchase();
  s.setEnv('LK1_RA_BOOST_CHECKOUT_NEW_ORDERS_ENABLED', 'false');
  await s.restart();
  const status = await s.status();
  assert.equal(status.statusCode, 200);
  assert.equal(status.payload.status, 'PENDING');
  const resumed = await s.purchase();
  assert.equal(resumed.payload.status, 'AWAITING_PAYMENT');
});

test('an expired instance releases the lock so the next week can be bought', { skip }, async (t) => {
  const { stand: s, dbName } = await stand(t);
  await s.purchase();
  s.state.transactions.set(orderId, paid({ paymentDate: iso(-8 * day) }));
  s.state.instances = [instance({ activationDate: iso(-8 * day), expirationDate: iso(-day) })];
  const status = await s.status();
  assert.equal(status.statusCode, 200);
  assert.equal(status.payload.status, 'CLOSED');
  assert.equal((await locks(dbName))[0].state, 'CLOSED');

  const renew = await s.purchase({ key: 'stand-renewal-key' });
  assert.equal(renew.statusCode, 200);
  assert.equal(renew.payload.status, 'AWAITING_PAYMENT');
  assert.equal(renew.payload.orderId, secondOrderId);
  assert.equal(s.state.posts.length, 2);
});

test('a refund closes the attempt and never grants rights', { skip }, async (t) => {
  const { stand: s, dbName } = await stand(t);
  await s.purchase();
  s.state.transactions.set(orderId, paid());
  s.state.instances = [instance()];
  assert.equal((await s.status()).payload.status, 'ACTIVE');

  s.state.transactions.set(orderId, transaction({
    status: 'REFUND', paymentDate: iso(-30_000), refundSum: amountMinor,
    transactionRefunds: [{ id: 'ffffffff-ffff-4fff-8fff-ffffffffffff' }],
  }));
  const closed = await s.status();
  assert.equal(closed.payload.status, 'CLOSED');
  assert.equal((await locks(dbName))[0].state, 'CLOSED');
});

test('a frozen instance reports locked rights and keeps the lock', { skip }, async (t) => {
  const { stand: s, dbName } = await stand(t);
  await s.purchase();
  s.state.transactions.set(orderId, paid());
  s.state.instances = [instance({ isFrozen: true })];
  const status = await s.status();
  assert.equal(status.statusCode, 200);
  assert.equal(status.payload.status, 'UNKNOWN');
  assert.equal(status.payload.code, 'RA_BOOST_RIGHTS_LOCKED');
  assert.equal((await locks(dbName))[0].state, 'PAID');
});

test('an active pass blocks a repeat purchase and reports ALREADY_ACTIVE', { skip }, async (t) => {
  const { stand: s } = await stand(t);
  await s.purchase();
  s.state.transactions.set(orderId, paid());
  s.state.instances = [instance()];
  assert.equal((await s.status()).payload.status, 'ACTIVE');
  const posts = s.state.posts.length;
  const repeat = await s.purchase({ key: 'stand-repeat-key' });
  assert.equal(repeat.statusCode, 200);
  assert.equal(repeat.payload.status, 'ALREADY_ACTIVE');
  assert.equal(repeat.payload.orderId, orderId);
  assert.equal(s.state.posts.length, posts);
});

test('standalone sells without a base subscription while add-on requires one', { skip }, async (t) => {
  const { stand: standalone } = await stand(t, { mode: 'STANDALONE' });
  standalone.state.subscriptions = [];
  const sold = await standalone.purchase();
  assert.equal(sold.statusCode, 200);
  assert.equal(sold.payload.status, 'AWAITING_PAYMENT');

  const { stand: addon } = await stand(t, { mode: 'ADDON' });
  addon.state.subscriptions = [];
  const refused = await addon.purchase();
  assert.equal(refused.statusCode, 409);
  assert.equal(refused.payload.code, 'RA_BOOST_BASE_SUBSCRIPTION_REQUIRED');
  assert.equal(addon.state.posts.length, 0);

  addon.state.subscriptions = [baseSubscription()];
  const withBase = await addon.purchase();
  assert.equal(withBase.statusCode, 200);
  assert.equal(withBase.payload.status, 'AWAITING_PAYMENT');
});

test('a standalone pass combines with an active РА subscription without a second order', { skip }, async (t) => {
  const { stand: s } = await stand(t, { mode: 'STANDALONE' });
  s.state.subscriptions = [baseSubscription()];
  const result = await s.purchase();
  assert.equal(result.statusCode, 200);
  assert.equal(s.state.posts.length, 1);
});

test('status never discloses another account order', { skip }, async (t) => {
  const { stand: s } = await stand(t);
  await s.purchase();
  const foreign = await s.status(secondOrderId);
  assert.equal(foreign.statusCode, 404);
  assert.equal(foreign.payload.code, 'RA_BOOST_ORDER_NOT_FOUND');
});

test('a request that is not a POST JSON with a bearer token is refused at the edge', { skip }, async (t) => {
  const { stand: s } = await stand(t);
  const anonymous = await s.purchase({ token: null });
  assert.equal(anonymous.statusCode, 401);
  assert.equal(anonymous.payload.code, 'RA_BOOST_AUTH_REQUIRED');
  assert.equal(s.state.posts.length, 0);
});
