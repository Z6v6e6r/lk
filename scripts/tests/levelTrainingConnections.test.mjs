import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTrainingConnections } from '../lib/levelTrainingConnections.mjs';
import { exercise, fixture } from './helpers/trainingRegistrationOwnerHarness.mjs';

const origin = 'http://127.0.0.1:8123';
const iso = n => new Date(n).toISOString();
const now = Date.parse(exercise.timeFrom) - 60000;
const response = (url, data) => Object.defineProperty(Response.json(data), 'url', { value: url });
function setup(amount = 275000) {
  const tenantKey = 'iSkq6G', actorClientId = fixture.ids.providerClientId;
  const event = structuredClone(exercise);
  const signed = { tenantKey, actorClientId, exerciseId: event.id, stationId: event.studio.id,
    directionId: 1001, typeId: 605, operationId: randomUUID(), binding: randomUUID(), until: now + 50000,
    subscriptionId: fixture.ids.subscriptionId, clientSubscriptionId: fixture.ids.providerClientSubscriptionId,
    subscriptionProductId: event.availableClientSubscriptions[0].productId, visits: amount ? 0 : 1,
    quote: { productId: 'service-1', startsAt: event.timeFrom, durationMinutes: 60, amountMinor: amount,
      basePriceMinor: 550000, discountPercent: amount ? 50 : 100 } };
  const runtime = { subscriptionInstanceId: 'instance-1', policyDigest: 'digest',
    evidence: { instanceRevision: 4, mappingId: 'mapping-1' }, policy: { usageUnitsByDuration: { 60: 2 } } };
  const instance = { ...runtime, state: 'ACTIVE', provider: 'VIVA', providerProductId: signed.subscriptionProductId,
    tenantId: tenantKey, providerClientId: actorClientId, clientSubscriptionId: signed.clientSubscriptionId,
    revision: 4, mappingId: 'mapping-1', policyVersion: 3 };
  const target = { tenantId: tenantKey, targetId: event.id, stationId: signed.stationId, state: 'ACTIVE',
    action: 'BOOK_GROUP_TRAINING', category: 'GROUP_TRAINING', externalEventTypeId: 'viva:direction:1001:type:605',
    durationMinutes: 60, startsAt: event.timeFrom, currency: 'RUB', basePriceMinor: 550000,
    productTypeId: null, snapshotId: 'snapshot-1', revision: 2, evidenceRef: 'ref', expiresAt: iso(now + 60000) };
  const bookings = { content: [], number: 0, last: true, totalElements: 0 };
  const product = { id: 'service-1', type: 'SERVICE', cost: 550000, trialCost: 1 };
  const grant = { ...signed, owner: 'CUP', exclusive: true, available: true, existingBooking: false, observedAt: iso(now) };
  const facts = { ...signed, observedAt: iso(now), state: 'CONFIRMED' };
  const calls = [];
  const row = { _id: 'cup-training-v1:' + JSON.stringify([tenantKey, actorClientId, signed.operationId]),
    kind: 'CUP_TRAINING_V1', operationId: 'reserved-1', phase: 'DISPATCHED', binding: signed.binding };
  const ops = {
    async updateOne(q, update, options) {
      assert.deepEqual(options.writeConcern, { w: 'majority', j: true });
      const { providerIntent, ...original } = q;
      assert.deepEqual(providerIntent, { $exists: false });
      if (row.providerIntent || !Object.keys(original).every(k => original[k] === row[k])) return { matchedCount: 0 };
      Object.assign(row, update.$set);
      return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
    },
    async findOne() { return row; },
  };
  const connection = createTrainingConnections({ origin, tokens: { quote: randomUUID() }, now: () => now,
    db: { collection: () => ops }, subscriptions: { runtimeInstanceByProviderIdentity: async () => instance,
      runtimeLatestCanonicalTargetSnapshot: async () => target },
    writer: { authorize: async () => grant, book: async data => calls.push(data), readOriginal: async () => facts },
    vivaFetch: async (url, options) => {
      assert.equal(options.method, 'GET');
      return response(url, url.endsWith('/profile') ? { id: actorClientId } : url.includes('/exercises/') ? event
        : url.includes('/products/') ? [product] : bookings);
    },
    transport: async (url, options) => {
      assert.equal(url, origin + '/api/internal/subscriptions/shadow-quote');
      assert.deepEqual(JSON.parse(options.body).target, { targetId: event.id, snapshotRevision: 2 });
      const decision = { decisionKind: 'ENTITLEMENT', action: target.action, policyDigest: 'digest', policyVersion: 3,
        usageUnits: 2, target: { ...target, eventTypeId: target.externalEventTypeId },
        money: { currency: 'RUB', basePriceMinor: 550000, surchargeMinor: 0, finalPriceMinor: amount, discountMinor: 550000 - amount } };
      return response(url, { quoteKind: 'SHADOW', nonBinding: true, requiresReservationRecheck: true, eligible: true,
        blockers: [], subscriptionInstanceId: 'instance-1', policyDigest: 'digest', policyVersion: 3,
        evaluatedAt: iso(now), decision, usageUnits: 2 });
    },
  });
  const input = { signed, runtime, authorization: 'Bearer fixture', validUntil: now + 9000, entitlementId: 'reserved-1' };
  return { connection, input, event, bookings, product, target, grant, instance, row, calls, facts };
}

test('CUP units are independent of provider visits and only the persisted intent can dispatch', async () => {
  for (const amount of [0, 275000]) {
    const { connection, input, calls, row } = setup(amount);
    assert.equal((await connection.resolveTarget(input)).usageUnits, 2);
    const pending = await Promise.allSettled([connection.dispatchOnce(input), connection.dispatchOnce(input)]);
    assert.equal(pending.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].intent.chargeMinor, amount);
    assert.equal(calls[0].paymentType, amount ? 'ON_PLACE' : 'SUBSCRIPTION');
    assert.equal(calls[0].clientSubscriptionId, amount ? undefined : input.signed.clientSubscriptionId);
    assert.deepEqual(row.providerIntent, calls[0].intent);
    assert.equal((await connection.readOriginal(input)).state, 'CONFIRMED');
  }
});

test('rejects cancelled, incomplete, colliding, unowned and stale evidence before reserve', async () => {
  for (const [key, patch] of [
    ['event', { isCancelled: true }], ['event', { archived: true }], ['event', { cancelledAt: iso(now) }],
    ['event', { uuid: 'different' }], ['event', { fromTime: iso(now) }], ['bookings', { totalPages: 2 }],
    ['bookings', { totalCount: 1 }], ['bookings', { first: false }], ['bookings', { hasNext: 1 }],
    ['bookings', { content: [{ exerciseId: exercise.id }], totalElements: 1 }],
    ['product', { cost: 1 }], ['target', { expiresAt: iso(now) }], ['instance', { providerClientId: 'foreign' }],
    ['grant', { exclusive: false }], ['grant', { observedAt: iso(now - 11000) }],
    ['grant', { subscriptionId: 'foreign' }], ['grant', { operationId: 'foreign' }],
  ]) {
    const f = setup();
    Object.assign(f[key], patch);
    await assert.rejects(f.connection.resolveTarget(f.input), /UNVERIFIED/);
    assert.equal(f.calls.length, 0);
  }
});

test('post-reserve cancellation prevents dispatch and raw monetary aliases cannot become a receipt', async () => {
  const f = setup();
  await f.connection.resolveTarget(f.input);
  f.event.isCancelled = true;
  await assert.rejects(f.connection.dispatchOnce(f.input));
  assert.equal(f.calls.length, 0);
  for (const field of ['refunded', 'originalStatus', 'settledAmount', 'chargeback']) {
    f.facts.state = 'REJECTED';
    f.facts[field] = true;
    await assert.rejects(f.connection.readOriginal(f.input));
    delete f.facts[field];
  }
});
