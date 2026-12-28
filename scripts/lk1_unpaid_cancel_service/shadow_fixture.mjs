import assert from 'node:assert/strict';
import { MongoClient } from 'mongodb';

const createdAt = '2024-01-02T02:05:00Z';
const common = { bookingId: 'b', actorClientId: 'a' };
const op = { ...common, _id: 'lk1-product:["t","a","o"]', tenantKey: 't', operationId: 'o',
  exerciseId: 'e', clientSubscriptionId: 's', state: 'CONFIRMED', category: 'group_training',
  createdAt, updatedAt: createdAt, serviceDate: '2099-01-03',
  lk1: { fingerprint: 'example', target: { eventId: 'e', category: 'GROUP_TRAINING',
    stationId: 'st', startsAt: '2099-01-03T11:00:00Z' },
  decision: { subscriptionVisitCount: 0, benefit: { kind: 'PERCENT_DISCOUNT', finalPriceMinor: 100 } },
  transactionIntent: { ...common, studioId: 'st', productId: 'p', chargeMinor: 100 },
  transactionId: 'tx', transactionAttemptedAt: createdAt,
  checkout: { transactionId: 'tx', toPayMinor: 100, paymentUrl: 'https://example.invalid/' } } };
const tx = { id: 'tx', status: 'UNPAID', createDate: createdAt, paymentDueDate: '2024-01-02T02:30:00Z',
  toPayMinor: 100, clientId: 'a', bookingId: 'b', exerciseId: 'e' };
const booking = { id: 'b', paymentType: 'ON_PLACE', isCancelled: false, clientId: 'a', exerciseId: 'e' };

MongoClient.prototype.db = function db(name) {
  assert.equal(name, 'games');
  return { collection(collection) {
    assert.equal(collection, 'lk_subscription_daily_booking_ops');
    return { find(query) {
      assert.equal(query.tenantKey, 't');
      if (process.env.RESUME_FIXTURE && !query.kind && !query["lk1.unpaidCancellation.phase"]) {
        assert.equal(query._id.$gt, "lk1-product:previous");
      }
      const rows = query.kind ? [{ _id: 'lk1-free-cancel-job:fixture' }]
        : query['lk1.unpaidCancellation.phase'] ? [] : [op];
      return { sort() { return this; }, limit() { return this; }, async toArray() { return rows; } };
    } };
  } };
};
globalThis.fetch = async (url, opts) => {
  assert.equal(opts.method, 'GET');
  assert.equal(opts.redirect, 'error');
  assert.equal(opts.body, undefined);
  const payload = new Map([
    ['/api/v1/transactions/tx', tx],
    ['/api/v1/exercises/e/bookings', [booking]],
    ['/api/v1/clients/a/bookings/b/cancel', { bookingId: 'b', cancellationOptions: { cancellationOnly: { available: true } } }],
  ]).get(url.pathname);
  assert.ok(payload);
  return Response.json(payload);
};
if (process.env.HOLD_FIXTURE) {
  const { writeFileSync } = await import("node:fs");
  globalThis.fetch = async () => {
    writeFileSync("/tmp/ready", "1");
    return new Promise(resolve => setTimeout(resolve, 30000));
  };
}
