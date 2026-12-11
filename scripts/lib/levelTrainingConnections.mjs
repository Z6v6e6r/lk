import { isDeepStrictEqual } from 'node:util';
import { createVivaFetch } from './vivaUserAgent.mjs';

const requireFact = ok => { if (!ok) throw Error('TRAINING_OWNER_UNVERIFIED'); };
const equal = (expected, ...values) => {
  const given = values.filter(v => v != null);
  return given.length > 0 && given.every(v => v === expected);
};
const iso = value => typeof value === 'string' && Number.isFinite(Date.parse(value))
  && new Date(value).toISOString() === value;
const read = { readPreference: 'primary', readConcern: { level: 'majority' }, collation: { locale: 'simple' }, maxTimeMS: 3000 };
const write = { writeConcern: { w: 'majority', j: true }, collation: { locale: 'simple' } };
const instant = (v, now) => iso(v) && Date.parse(v) <= now && now - Date.parse(v) < 10000;
const originalKey = s => 'cup-training-v1:' + JSON.stringify([s.tenantKey, s.actorClientId, s.operationId]);
const onePage = data => {
  if (Array.isArray(data) && data.length < 200) return data;
  requireFact(data?.number === 0 && data.last === true && (data.hasNext === undefined || data.hasNext === false)
    && (data.first === undefined || data.first === true)
    && (data.totalPages === undefined || data.totalPages === 1 || (data.totalPages === 0 && data.totalElements === 0))
    && (data.totalCount === undefined || data.totalCount === data.totalElements)
    && Array.isArray(data.content) && data.totalElements === data.content.length && data.content.length <= 200);
  return data.content;
};

// The grant is supplied by the single booking owner. A matching product alone
// cannot transfer a customer away from the existing LK1 policy/discount path.
export function createTrainingConnections({ db, origin, tokens, subscriptions, writer, vivaFetch = fetch,
  transport = fetch, now = Date.now }) {
  requireFact(typeof subscriptions?.runtimeLatestCanonicalTargetSnapshot === 'function'
    && typeof subscriptions.runtimeInstanceByProviderIdentity === 'function'
    && ['authorize', 'book', 'readOriginal'].every(key => typeof writer?.[key] === 'function')
    && /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) && /^[!-~]{32,512}$/.test(tokens?.quote ?? ''));
  const ops = db.collection('lk_subscription_daily_booking_ops');
  const get = createVivaFetch(vivaFetch);
  async function actorGet(path, authorization) {
    const url = 'https://api.vivacrm.ru/end-user/api/' + path;
    const r = await get(url, { method: 'GET', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(4500),
      headers: { authorization, accept: 'application/json' } });
    requireFact(r.status === 200 && r.url === url && !r.redirected && /^application\/json\b/i.test(r.headers.get('content-type')));
    return r.json();
  }
  async function inspect(s, authorization) {
    const started = now();
    requireFact(s.visits === 0 || (s.visits === 1 && s.quote.amountMinor === 0));
    const [profile, event, tariffs, bookings] = await Promise.all([
      actorGet('v1/' + s.tenantKey + '/profile', authorization),
      actorGet('v1/' + s.tenantKey + '/exercises/' + encodeURIComponent(s.exerciseId), authorization),
      actorGet('v2/' + s.tenantKey + '/products/one-times?exerciseId=' + encodeURIComponent(s.exerciseId), authorization),
      actorGet('v2/' + s.tenantKey + '/bookings?size=1000', authorization),
    ]);
    const q = s.quote;
    requireFact(equal(s.actorClientId, profile?.id, profile?.clientId, profile?.data?.id, profile?.data?.clientId)
      && equal(s.exerciseId, event.id, event.exerciseId, event.uuid) && equal(s.stationId, event.studioId, event.studio?.id)
      && equal(s.typeId, event.typeId, event.type?.id) && equal(s.directionId, event.directionId, event.direction?.id)
      && [event.isCancelled, event.cancelled, event.canceled, event.archived, event.deleted]
        .every(v => v === undefined || v === false)
      && [event.cancelledAt, event.cancellationDate, event.cancellationReason].every(v => v == null || v === '')
      && [event.status, event.state].every(v => v == null || ['ACTIVE','SCHEDULED','CONFIRMED','BOOKED'].includes(v))
      && equal(Date.parse(q.startsAt), ...[event.timeFrom, event.fromTime, event.startsAt, event.startAt].filter(v => v != null).map(Date.parse))
      && equal(Date.parse(q.startsAt) + q.durationMinutes * 60000,
        ...[event.timeTo, event.toTime, event.endsAt, event.endAt].filter(v => v != null).map(Date.parse)));
    const owned = event.availableClientSubscriptions.filter(row =>
      [row.clientSubscriptionId, row.clientSubscription?.id, row.subscriptionId].includes(s.clientSubscriptionId));
    const [sub] = owned;
    requireFact(owned.length === 1 && equal(s.clientSubscriptionId, sub.clientSubscriptionId, sub.clientSubscription?.id, sub.subscriptionId)
      && equal(s.subscriptionProductId, sub.productId, sub.product?.id, sub.clientSubscription?.productId)
      && [sub.clientId, sub.client?.id, sub.clientSubscription?.clientId].every(v => v == null || v === s.actorClientId));
    // A provider snapshot is evidence only if the entire active list is known.
    for (const row of onePage(bookings)) {
      const exerciseId = row.exerciseId ?? row.exercise?.id;
      requireFact(typeof exerciseId === 'string' && exerciseId.length > 0
        && equal(exerciseId, row.exerciseId, row.exercise?.id, row.exercise?.uuid, row.vivaExerciseId)
        && [row.clientId, row.client?.id].every(v => v == null || v === s.actorClientId)
        && exerciseId.toLowerCase() !== s.exerciseId.toLowerCase());
    }
    const products = onePage(tariffs);
    const [p] = products;
    requireFact(products.length === 1 && equal(q.productId, p.id, p.productId)
      && equal(q.basePriceMinor, p.cost, p.price, p.amount)
      && [p.exerciseId, p.exercise?.id].every(v => v == null || v === s.exerciseId)
      && (p.trialCost == null || (Number.isSafeInteger(p.trialCost) && p.trialCost >= 0))
      && equal('SERVICE', p.type, p.productType));
    const grant = await writer.authorize({ signed: structuredClone(s), authorization, event });
    requireFact(grant?.exclusive === true && grant.owner === 'CUP' && grant.binding === s.binding
      && grant.stationId === s.stationId && grant.typeId === s.typeId && grant.directionId === s.directionId
      && grant.operationId === s.operationId && grant.available === true && grant.existingBooking === false && grant.visits === s.visits
      && grant.subscriptionId === s.subscriptionId && grant.actorClientId === s.actorClientId
      && grant.clientSubscriptionId === s.clientSubscriptionId && grant.exerciseId === s.exerciseId
      && grant.subscriptionProductId === s.subscriptionProductId && grant.tenantKey === s.tenantKey
      && isDeepStrictEqual(grant.quote, q) && instant(grant.observedAt, now())
      && Date.parse(grant.observedAt) >= started - 1000 && now() >= started && now() - started < 10000);
    return grant;
  }
  return {
    async resolveTarget({ signed: s, authorization, runtime }) {
      const q = s.quote;
      const [grant, instance, t] = await Promise.all([
        inspect(s, authorization),
        subscriptions.runtimeInstanceByProviderIdentity({ tenantId: s.tenantKey, providerClientId: s.actorClientId,
          clientSubscriptionId: s.clientSubscriptionId }),
        subscriptions.runtimeLatestCanonicalTargetSnapshot({ tenantId: s.tenantKey, targetId: s.exerciseId,
          action: 'BOOK_GROUP_TRAINING' }),
      ]);
      requireFact(instance?.subscriptionInstanceId === runtime.subscriptionInstanceId && instance.state === 'ACTIVE'
        && instance.provider === 'VIVA' && instance.providerProductId === s.subscriptionProductId
        && instance.tenantId === s.tenantKey && instance.providerClientId === s.actorClientId
        && instance.clientSubscriptionId === s.clientSubscriptionId && instance.policyDigest === runtime.policyDigest
        && instance.revision === runtime.evidence?.instanceRevision && instance.mappingId === runtime.evidence.mappingId
        && t?.tenantId === s.tenantKey && t.targetId === s.exerciseId && t.state === 'ACTIVE'
        && t.action === 'BOOK_GROUP_TRAINING' && t.category === 'GROUP_TRAINING' && t.stationId === s.stationId
        && t.externalEventTypeId === 'viva:direction:' + s.directionId + ':type:' + s.typeId
        && t.durationMinutes === q.durationMinutes && t.startsAt === q.startsAt && t.currency === 'RUB'
        && t.basePriceMinor === q.basePriceMinor && Date.parse(t.expiresAt) > now());
      const url = origin + '/api/internal/subscriptions/shadow-quote';
      const r = await transport(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { authorization, 'x-correlation-id': s.operationId, 'x-subscriptions-integration-token': tokens.quote,
          'content-type': 'application/json' },
        body: JSON.stringify({ subscriptionInstanceId: instance.subscriptionInstanceId, action: t.action,
          target: { targetId: t.targetId, snapshotRevision: t.revision } }) });
      requireFact(r.status === 200 && !r.redirected && r.url === url && /^application\/json\b/i.test(r.headers.get('content-type')));
      const result = await r.json();
      const d = result.decision;
      requireFact(result.quoteKind === 'SHADOW' && result.nonBinding === true && result.requiresReservationRecheck === true
        && result.eligible === true && Array.isArray(result.blockers) && !result.blockers.length
        && result.subscriptionInstanceId === instance.subscriptionInstanceId && result.policyDigest === runtime.policyDigest
        && result.policyVersion === instance.policyVersion && instant(result.evaluatedAt, now())
        && d?.decisionKind === 'ENTITLEMENT' && d.action === t.action && d.policyDigest === result.policyDigest
        && d.policyVersion === result.policyVersion && d.usageUnits === result.usageUnits
        && result.usageUnits === runtime.policy.usageUnitsByDuration[String(t.durationMinutes)]
        && d.target.targetId === t.targetId && d.target.stationId === t.stationId && d.target.eventTypeId === t.externalEventTypeId
        && d.target.startsAt === t.startsAt && d.target.durationMinutes === t.durationMinutes && d.target.productTypeId === t.productTypeId
        && d.money.currency === 'RUB' && d.money.basePriceMinor === q.basePriceMinor && d.money.surchargeMinor === 0
        && d.money.finalPriceMinor === q.amountMinor && d.money.discountMinor === q.basePriceMinor - q.amountMinor);
      return { ...grant, stationId: t.stationId, typeId: s.typeId, directionId: s.directionId,
        subscriptionInstanceId: instance.subscriptionInstanceId, productTypeId: t.productTypeId,
        usageUnits: result.usageUnits, snapshot: { snapshotId: t.snapshotId, revision: t.revision, evidenceRef: t.evidenceRef } };
    },
    async dispatchOnce({ signed: s, entitlementId, authorization, validUntil }) {
      const grant = await inspect(s, authorization);
      const query = { _id: originalKey(s), binding: s.binding, operationId: entitlementId, kind: 'CUP_TRAINING_V1',
        phase: 'DISPATCHED', providerIntent: { $exists: false } };
      const intent = { operationId: s.operationId, entitlementId, actorClientId: s.actorClientId,
        tenantKey: s.tenantKey, binding: s.binding, subscriptionId: s.subscriptionId, clientSubscriptionId: s.clientSubscriptionId,
        subscriptionProductId: s.subscriptionProductId, typeId: s.typeId, directionId: s.directionId, quote: structuredClone(s.quote),
        ...(grant.epoch ? { epoch: grant.epoch } : {}),
        exerciseId: s.exerciseId, stationId: s.stationId, visits: s.visits, productId: s.quote.productId,
        baseMinor: s.quote.basePriceMinor, chargeMinor: s.quote.amountMinor,
        discountMinor: s.quote.basePriceMinor - s.quote.amountMinor, currency: 'RUB' };
      const deadline = Math.min(validUntil, s.until, Date.parse(s.quote.startsAt), Date.parse(grant.observedAt) + 10000);
      requireFact(now() < deadline);
      const ack = await ops.updateOne(query, { $set: { providerIntent: intent } }, write);
      requireFact(ack.acknowledged && ack.matchedCount === 1 && ack.modifiedCount === 1 && now() < deadline);
      // The incumbent writer owns its booking/payment journal, not another public booking call.
      await writer.book({ signed: structuredClone(s), authorization, binding: s.binding, intent, deadline,
        ...(s.visits === 1 ? { clientSubscriptionId: s.clientSubscriptionId } : {}),
        paymentType: s.visits === 1 ? 'SUBSCRIPTION' : 'ON_PLACE' });
    },
    async readOriginal({ signed: s, entitlementId, authorization }) {
      const row = await ops.findOne({ _id: originalKey(s), binding: s.binding, kind: 'CUP_TRAINING_V1',
        operationId: entitlementId }, read);
      requireFact(row);
      const receipt = await writer.readOriginal({ signed: structuredClone(s), authorization, binding: s.binding, entitlementId, operationId: s.operationId });
      // A raw provider response with additional payment/cancellation flags
      // is ambiguous. Require a normalized receipt from the original owner.
      const fields = ['tenantKey', 'binding', 'operationId', 'actorClientId', 'clientSubscriptionId',
        'subscriptionId', 'subscriptionProductId', 'stationId', 'exerciseId', 'typeId', 'directionId',
        'date', 'visits', 'quote', 'originalOnly', 'until', 'entitlementId', 'verified', 'complete',
        'observedAt', 'state', 'currency', 'bookingId', 'transactionId', 'amountMinor', 'paidAmountMinor',
        'settled', 'dispatchFenced', 'noEffect', 'noOutstandingPayment', 'returnVerified',
        'paymentReconciled', 'paymentClosed', 'transaction'];
      requireFact(receipt && Object.keys(receipt).every(key => fields.includes(key))
        && (receipt.state === 'REJECTED' || receipt.noEffect !== true)
        && (receipt.typeId === undefined || receipt.typeId === s.typeId)
        && (receipt.directionId === undefined || receipt.directionId === s.directionId)
        && receipt.tenantKey === s.tenantKey && receipt.stationId === s.stationId
        && receipt.subscriptionId === s.subscriptionId && receipt.subscriptionProductId === s.subscriptionProductId
        && isDeepStrictEqual(receipt.quote, s.quote) && instant(receipt.observedAt, now()));
      if (receipt.state !== 'REJECTED') {
        requireFact(row.providerIntent?.operationId === s.operationId && row.providerIntent.entitlementId === entitlementId
          && row.providerIntent.chargeMinor === s.quote.amountMinor && row.providerIntent.productId === s.quote.productId);
      }
      return receipt;
    },
  };
}
