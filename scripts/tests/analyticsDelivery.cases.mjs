import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import { analyticsFunctions } from '../patch_live_analytics_delivery.mjs';

const source = analyticsFunctions();
const prepare = new Function('msg', 'nodeCrypto', source.prepare);
const ack = new Function('msg', source.ack);
const event = (id = crypto.randomUUID()) => ({
  event: 'client_error', timestamp: '2026-12-27T06:21:00.000Z',
  payload: { schemaVersion: 1, source: 'browser', eventKind: 'client_error',
    diagnosticEventId: id, requestId: crypto.randomUUID(), code: 'CLIENT_NETWORK_ERROR' },
});

function query(body, route = '/lk/analytics/events') {
  const [reply, db] = prepare({ req: { url: route }, payload: body }, crypto);
  assert.equal(reply, null, 'must wait for Mongo before sending 200');
  return db.payload;
}

test('both routes and ambiguous retries target one immutable Mongo record', () => {
  const body = event();
  const [filter, update, options] = query(body);
  assert.match(filter.lkDeliveryKeyV1, /^[a-f0-9]{64}$/);
  assert.deepEqual(Object.keys(update), ['$setOnInsert']);
  assert.equal(options.upsert, true);
  assert.equal(options.hint, 'lk_analytics_delivery_v1');
  assert.equal(options.writeConcern.w, 'majority');
  assert.deepEqual(query(structuredClone(body), '/lk/analytics/event')[0], filter);
  assert.deepEqual(query(event(body.payload.diagnosticEventId))[0], filter);
  assert.notDeepEqual(query(event())[0], filter);
  const opened = { event: 'subscription_page_opened', eventId: body.payload.diagnosticEventId };
  assert.notDeepEqual(query(opened)[0], filter);
  assert.deepEqual(query(opened)[0], query({ ...opened, timestamp: body.timestamp })[0]);
});

test('legacy retries retain their key and diagnostic envelopes never store untrusted data', () => {
  for (const timestamp of ['2026-12-27T00:00:00Z', '2026-12-27T03:00:00+03:00', '2026-12-27T00:00:00.000Z']) {
    const body = { event: 'client_error', timestamp, page: 'private', payload: { error: 'private' } };
    const [key, update] = query(body);
    assert.deepEqual(query(body)[0], key);
    assert.doesNotMatch(JSON.stringify(update), /private/);
  }
  const input = event();
  input.payload.raw = 'private';
  input.payload.source = 'node_red';
  const record = query(input)[1].$setOnInsert;
  assert.equal(record.payload.source, 'browser');
  assert.doesNotMatch(JSON.stringify(record), /private/);
  const step = { event: 'customer_step_v1', payload: { route: '/lk/subscription-bookings',
    channel: 'LK1', operationId: crypto.randomUUID(), requestId: crypto.randomUUID(),
    step: 'STARTED', attempt: 1, raw: 'private' } };
  assert.doesNotMatch(JSON.stringify(query(step)), /private/);
  assert.deepEqual(query(step)[0], query(step)[0]);
});

test('invalid input cannot select a Mongo filter or bypass the split-leave guard', () => {
  const split = event();
  split.payload.code = 'SPLIT_LEAVE_INITIATED';
  for (const payload of [split, { event: 'customer_step_v1', payload: {} }, null, [], {},
    { ...event(), lkDeliveryKeyV1: 'bad' }, { ...event(), _id: 1 }, { ...event(), $set: {} }]) {
    const [reply, write] = prepare({ payload }, crypto);
    assert.equal(reply.statusCode, 400);
    assert.equal(write, null);
  }
  Object.assign(split.payload, { method: 'POST', stage: 'leave_initiator',
    routeTemplate: '/lk/games/:gameId/split/leave', leaveTrace: { frames: [], actions: [] } });
  assert.ok(query(split)[1].$setOnInsert.payload.leaveTrace);
});

test('only acknowledged inserts and replays return 200, storage failure stays retryable', () => {
  for (const result of [{ matchedCount: 1 }, { upsertedCount: 1 }]) {
    const msg = ack({ payload: { acknowledged: true, ...result } });
    assert.equal(msg.statusCode, 200);
    assert.deepEqual(msg.payload, { ok: true });
  }
  for (const msg of [{ payload: {} }, { payload: { acknowledged: false, matchedCount: 1 } },
    { payload: { acknowledged: true, matchedCount: 0 } }, { error: { message: 'private' } }]) {
    const result = ack(msg);
    assert.equal(result.statusCode, 503);
    assert.equal(result.headers['Retry-After'], '5');
    assert.doesNotMatch(JSON.stringify(result), /private/);
  }
});

// The existing exact-head job owns a Mongo 8 service bound only to loopback.
const isolated = process.env.GITHUB_ACTIONS === 'true' && process.env.GITHUB_JOB === 'lk1-exact-head';
test('MongoDB accepts one concurrent delivery on both routes and keeps historical duplicates intact', {
  skip: !isolated && process.env.LK_ANALYTICS_LOCAL_MONGO !== '1' && 'requires disposable loopback MongoDB',
}, async () => {
  const { MongoClient } = await import('mongodb');
  const { analyticsDeliveryIndex } = await import('../analytics_delivery_index.mjs');
  const client = new MongoClient('mongodb://127.0.0.1:27017', { serverSelectionTimeoutMS: 5000 });
  const db = client.db('test_analytics_' + crypto.randomBytes(10).toString('hex'));
  try {
    await client.connect();
    const events = await db.createCollection('events');
    const old = event();
    await events.insertMany([structuredClone(old), structuredClone(old)]);
    assert.equal((await analyticsDeliveryIndex(events)).ready, false);
    assert.equal((await events.indexes()).length, 1);
    assert.ok((await analyticsDeliveryIndex(events, { apply: true })).ready);
    assert.ok((await analyticsDeliveryIndex(events)).ready);
    const body = event();
    const receipts = await Promise.all(Array.from({ length: 16 }, (_, i) =>
      events.updateOne(...query(body, i % 2 ? '/lk/analytics/events' : '/lk/analytics/event'))));
    assert.equal(receipts.filter(r => r.upsertedCount === 1).length, 1);
    assert.ok(receipts.every(result => ack({ payload: result }).statusCode === 200));
    assert.equal(await events.countDocuments({}), 3);
    assert.equal(await events.countDocuments({ 'payload.diagnosticEventId': body.payload.diagnosticEventId }), 1);
    assert.equal(await events.countDocuments({ lkDeliveryKeyV1: { $exists: false } }), 2);
    await db.dropDatabase();
  } finally { await client.close(); }
});
