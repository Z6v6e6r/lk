import { createHash, createHmac, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { unpaidEvidenceConflict } from './lk1UnpaidBookingCancellation.mjs';

const read = { readConcern: { level: 'majority' }, readPreference: 'primary', collation: { locale: 'simple' } };
const write = { writeConcern: { w: 'majority', j: true }, collation: { locale: 'simple' } };
const id = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{2,199}$/.test(value);
const positive = n => Number.isSafeInteger(n) && n > 0;
const requireMatch = ok => { if (!ok) throw Error('TRAINING_CUP_RECONCILIATION_REQUIRED'); };
const fresh = (at, now) => Number.isFinite(Date.parse(at)) && Date.parse(at) <= now && now - Date.parse(at) < 10000;

// The actor and canonical snapshot come from the server. No caller-supplied
// origin, entitlement id, price override, proof, payment or return URL.
export function createCupTrainingOwner({ db, origin, tokens, tenantKey, typeIds, resolveTarget,
  dispatchOnce, readOriginal, now = Date.now, transport = fetch }) {
  requireMatch(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) && Number(new URL(origin).port || 80) <= 65535
    && [resolveTarget, dispatchOnce, readOriginal].every(fn => typeof fn === 'function')
    && id(tenantKey) && Array.isArray(typeIds) && typeIds.length && typeIds.every(positive)
    && ['direction', 'context', 'entitlement', 'evidence'].every(k => typeof tokens?.[k] === 'string'
      && /^[!-~]{32,512}$/.test(tokens[k])));
  const ops = db.collection('lk_subscription_daily_booking_ops');
  async function post(path, headers, body) {
    const url = origin + '/api/internal/' + path;
    const r = await transport(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(6000),
      headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    requireMatch(r.status === 200 && !r.redirected && r.url === url
      && /^application\/json\b/i.test(r.headers.get('content-type')));
    return r.json();
  }
  return async function cupTraining({ signed, authorization, stop }) {
    const s = structuredClone(signed);
    const unknown = { status: 'UNKNOWN', operationId: s.operationId };
    try {
      requireMatch(s.tenantKey === tenantKey && typeIds.includes(s.typeId) && s.until > now());
      const q = s.quote;
      const key = 'lk1-training-seat-v1:' + JSON.stringify([tenantKey, s.actorClientId.toLowerCase(), s.exerciseId.toLowerCase()]);
      const attempt = 'cup-training-v1:' + JSON.stringify([tenantKey, s.actorClientId, s.operationId]);
      const match = { _id: attempt, kind: 'CUP_TRAINING_V1', binding: s.binding, seat: key };
      const headers = { authorization, 'x-correlation-id': s.operationId,
        'x-subscriptions-integration-token': tokens.entitlement };
      const entitlement = (action, body, extra) => post('subscriptions/entitlements/' + action, { ...headers, ...extra }, body);
      const writable = () => !stop && !s.originalOnly && s.until > now();
      const active = () => writable() && Date.parse(q.startsAt) > now();
      const direction = async () => {
        const requestId = randomUUID(), started = now();
        const result = await post('training-eligibility/evaluate', { 'x-cup-training-eligibility-token': tokens.direction },
          { requestId, clientId: s.actorClientId, targetScope: 'DIRECTION', vivaTypeId: s.typeId, directionId: s.directionId });
        const rule = result.rule;
        requireMatch(result.schemaVersion === 2 && result.targetScope === 'DIRECTION' && result.tenantId === tenantKey
          && result.typeId === s.typeId && result.directionId === s.directionId && result.requestId === requestId
          && result.enforced === true && result.shadow === false && result.decision === 'ALLOW' && result.retryable === false
          && Date.parse(result.evaluatedAt) >= started - 1000 && fresh(result.evaluatedAt, now()) && ((result.code === 'UNRESTRICTED' && rule === null)
            || (result.code === 'ELIGIBLE' && Number.isFinite(rule?.minLevel) && Number.isFinite(rule?.maxLevel)
              && rule.minLevel >= 1 && rule.minLevel <= rule.maxLevel && rule.maxLevel <= 7)));
        return Date.parse(result.evaluatedAt) + 10000;
      };
      const transition = async (phase, next, fields = {}, guard = {}) => {
        const ack = await ops.updateOne({ ...match, phase, ...guard }, { $set: { phase: next, ...fields } }, write);
        requireMatch(ack.acknowledged === true && ack.matchedCount === 1 && ack.modifiedCount === 1);
      };
      const seat = { _id: key, kind: 'CUP_TRAINING_SEAT_V1', ownerOperationKey: attempt, ownerBinding: s.binding };
      const refused = async () => {
        // Only a definitive no-reservation result can free this owner's seat.
        // On a lost acknowledgement replay the same conditional delete.
        if (writable()) requireMatch((await ops.deleteOne(seat, write)).acknowledged === true);
        return { ...unknown, status: 'REFUSED' };
      };
      let row = await ops.findOne({ _id: attempt }, read);
      if (!row) {
        if (!active()) return unknown;
        const runtime = await post('subscriptions/runtime-context', { ...headers, 'x-subscriptions-integration-token': tokens.context },
          { clientSubscriptionId: s.clientSubscriptionId });
        const instance = runtime.instance;
        requireMatch(runtime.schemaVersion === 1 && runtime.clientSubscriptionId === s.clientSubscriptionId
          && id(runtime.subscriptionInstanceId) && instance.subscriptionInstanceId === runtime.subscriptionInstanceId
          && instance.state === 'ACTIVE' && !instance.frozenUntil && !instance.noShowBlockedUntil
          && Date.parse(instance.activeFrom) <= Date.parse(q.startsAt)
          && Date.parse(instance.activeTo) >= Date.parse(q.startsAt) + q.durationMinutes * 60000
          && positive(instance.policyVersion) && runtime.policy?.policyVersion === instance.policyVersion
          && /^sha256:[a-f0-9]{64}$/.test(runtime.policyDigest));
        const target = await resolveTarget({ signed: structuredClone(s), authorization, runtime: structuredClone(runtime) });
        requireMatch(target?.subscriptionInstanceId === runtime.subscriptionInstanceId && target.owner === 'CUP' && target.binding === s.binding && target.tenantKey === tenantKey
          && target.actorClientId === s.actorClientId && target.subscriptionId === s.subscriptionId
          && target.clientSubscriptionId === s.clientSubscriptionId && target.subscriptionProductId === s.subscriptionProductId
          && target.exerciseId === s.exerciseId && target.stationId === s.stationId && target.typeId === s.typeId
          && target.directionId === s.directionId && target.visits === s.visits && isDeepStrictEqual(target.quote, q)
          && target.available === true && target.existingBooking === false && fresh(target.observedAt, now())
          && positive(target.usageUnits) && id(target.snapshot?.snapshotId) && id(target.snapshot.evidenceRef)
          && positive(target.snapshot.revision) && id(target.subscriptionInstanceId));
        const initialExpiry = await direction();
        requireMatch(active() && fresh(target.observedAt, now()) && now() < initialExpiry);
        const expectations = { schemaVersion: 1, policyVersion: instance.policyVersion,
          policyDigest: runtime.policyDigest, targetSnapshot: target.snapshot };
        const subscriptionInstanceId = runtime.subscriptionInstanceId;
        const grant = await ops.updateOne({ _id: key }, { $setOnInsert: seat }, { ...write, upsert: true });
        requireMatch(grant.acknowledged === true && grant.upsertedCount === 1 && grant.upsertedId === key
          && await ops.findOne(seat, read) && now() < initialExpiry && active());
        // A late concurrent request may have read before another request
        // reached NO_ENTITLEMENT and returned the seat.
        if (await ops.findOne({ ...match, phase: 'NO_ENTITLEMENT' }, read)) return await refused();
        const receipt = await ops.insertOne({ ...match, phase: 'RESERVING', subscriptionInstanceId, expectations,
          usageUnits: target.usageUnits }, { writeConcern: write.writeConcern });
        requireMatch(receipt.acknowledged === true && receipt.insertedId === attempt && active() && now() < initialExpiry && fresh(target.observedAt, now()));
        const reserved = await entitlement('reserve', { subscriptionInstanceId, action: 'BOOK_GROUP_TRAINING',
          target: { targetId: s.exerciseId }, expectations }, { 'idempotency-key': s.operationId });
        const d = reserved.decision, t = d?.target, money = d?.money;
        // A proven fallback reserves nothing. Never convert it to an automatic full-price charge.
        if (reserved.schemaVersion === 1 && reserved.subscriptionInstanceId === subscriptionInstanceId
          && reserved.outcome === 'FULL_PRICE_WITHOUT_SUBSCRIPTION' && reserved.replayed === false
          && reserved.operationId === null && reserved.operationState === null && reserved.decision === null
          && positive(reserved.aggregateRevision) && Array.isArray(reserved.blockers) && reserved.blockers.length === 1
          && reserved.blockers[0].code === 'ACTIVE_SERVICES_LIMIT_REACHED') {
          await transition('RESERVING', 'NO_ENTITLEMENT');
          return await refused();
        }
        requireMatch(reserved.schemaVersion === 1 && reserved.subscriptionInstanceId === subscriptionInstanceId
          && reserved.outcome === 'RESERVED' && reserved.operationState === 'RESERVED' && reserved.replayed === false
          && id(reserved.operationId) && positive(reserved.aggregateRevision) && Array.isArray(reserved.blockers) && !reserved.blockers.length);
        const operationId = reserved.operationId;
        let validUntil;
        await transition('RESERVING', 'RESERVED', { operationId });
        try {
          requireMatch(d?.decisionKind === 'ENTITLEMENT' && d.action === 'BOOK_GROUP_TRAINING'
            && d.policyVersion === expectations.policyVersion && d.policyDigest === expectations.policyDigest
            && d.usageUnits === target.usageUnits && t?.targetId === s.exerciseId && t.stationId === s.stationId
            && t.eventTypeId === 'viva:direction:' + s.directionId + ':type:' + s.typeId
            && t.productTypeId === (target.productTypeId ?? null) && t.durationMinutes === q.durationMinutes
            && Date.parse(t.startsAt) === Date.parse(q.startsAt) && money?.currency === 'RUB'
            && money.basePriceMinor === q.basePriceMinor && money.finalPriceMinor === q.amountMinor
            && money.surchargeMinor === 0 && money.discountMinor === q.basePriceMinor - q.amountMinor);
          validUntil = Math.min(await direction(), Date.parse(target.observedAt) + 10000);
          requireMatch(active() && fresh(target.observedAt, now()));
        } catch {
          await transition('RESERVED', 'HELD_BEFORE_DISPATCH');
          return unknown;
        }
        await transition('RESERVED', 'DISPATCHED');
        requireMatch(active() && now() < validUntil);
        await dispatchOnce({ signed: structuredClone(s), entitlementId: operationId, authorization, validUntil });
        row = await ops.findOne(match, read);
      }
      if (row?.kind === match.kind && row.binding === s.binding && row.seat === key && row.phase === 'NO_ENTITLEMENT')
        return await refused();
      requireMatch(row?.kind === match.kind && row.binding === s.binding && row.seat === key
        && ['HELD_BEFORE_DISPATCH', 'DISPATCHED', 'AWAITING_PAYMENT', 'CONFIRMING', 'RELEASING', 'CONFIRMED', 'RELEASED'].includes(row.phase)
        && id(row.operationId) && id(row.subscriptionInstanceId) && s.until > now());
      const { operationId, subscriptionInstanceId } = row;
      const original = await readOriginal({ signed: structuredClone(s), entitlementId: operationId, authorization });
      requireMatch(original?.binding === s.binding && original.entitlementId === operationId
        && original.actorClientId === s.actorClientId && original.exerciseId === s.exerciseId
        && original.clientSubscriptionId === s.clientSubscriptionId && original.operationId === s.operationId
        && original.visits === s.visits && original.amountMinor === q.amountMinor && original.currency === 'RUB'
        && fresh(original.observedAt, now()) && new Date(original.observedAt).toISOString() === original.observedAt
        && original.verified === true && original.complete === true);
      const { bookingId, transactionId } = original;
      const readback = async () => {
        const result = await entitlement('readback', { operationId, subscriptionInstanceId });
        requireMatch(result?.schemaVersion === 1 && result.operationId === operationId
          && result.subscriptionInstanceId === subscriptionInstanceId);
        return result;
      };
      const current = await readback();
      const noPayment = original.transaction == null && !original.paymentUrl && !original.paymentLink
        && !original.paid && !original.isPaid && !original.settled && !original.paidAmountMinor && !original.paidAmount
        && !original.settledAmountMinor && !original.paidAt && !original.paymentDate && !original.processingStatus
        && !original.cardPaymentInfo && !original.cardPaymentStatus && !original.transactionStatus
        && !original.paymentStatus && !original.possibleDoublePayment && !original.receipts?.length;
      const rejected = noPayment && original.state === 'REJECTED' && original.dispatchFenced === true && original.noEffect === true
        && bookingId === null && transactionId === null;
      if (row.phase === 'HELD_BEFORE_DISPATCH') requireMatch(rejected);
      const cancelled = noPayment && original.state === 'CANCELLED' && original.dispatchFenced === true
        && original.noOutstandingPayment === true && original.returnVerified === true && id(bookingId);
      if (cancelled) requireMatch(q.amountMinor === 0 ? transactionId === null
        : id(transactionId) && original.paymentReconciled === true && original.paymentClosed === true);
      const release = rejected || cancelled;
      const reason = rejected ? 'PROVIDER_REJECTED' : 'BOOKING_CANCELLED';
      const action = release ? 'release' : 'confirm';
      if (row.bookingId !== undefined) requireMatch(row.bookingId === bookingId && row.transactionId === transactionId);
      const terminal = release ? 'RELEASED' : 'CONFIRMED';
      const cupState = release ? (cancelled ? 'COMPENSATED' : 'FAILED') : 'CONFIRMED';
      if (!release) {
        requireMatch(!original.cancelled && !original.canceled && !original.refunded && !original.chargeback
          && !original.reversed && !original.refund && !original.partiallyPaid && !original.partiallyRefunded
          && !original.processingStatus && !original.possibleDoublePayment && !original.refundedAt && !original.refundAmountMinor
          && !original.refundedAmountMinor && !original.transactionRefunds?.length && !original.chargebackAt);
        const tx = original.transaction;
        if (q.amountMinor > 0) {
          // A normalized original is a closed projection from the verified owner,
          // never a best-effort interpretation of an arbitrary provider object.
          const allowed = ['id', 'status', 'toPayMinor', 'paidAmountMinor', 'bookingId', 'clientId',
            'paymentDueDate', 'paymentUrl', 'currency'];
          requireMatch(tx?.id === transactionId && tx.bookingId === bookingId && tx.clientId === s.actorClientId
            && tx.currency === 'RUB' && Object.keys(tx).every(k => allowed.includes(k)));
        } else requireMatch(tx == null);
        const linkHash = tx?.paymentUrl && createHash('sha256').update(tx.paymentUrl).digest('hex');
        if (row.linkHash && linkHash) requireMatch(row.linkHash === linkHash);
        requireMatch(id(bookingId) && (q.amountMinor === 0 ? transactionId === null : id(transactionId)));
        if (original.state === 'AWAITING_PAYMENT') {
          requireMatch([original.paymentClosed, original.paymentReconciled, original.noOutstandingPayment,
            original.returnVerified, original.noEffect].every(v => v === undefined || v === false));
          requireMatch(!original.settled && !original.paidAmountMinor && !original.paid && !original.isPaid
            && !original.paidAmount && !original.paidAt && !original.paymentDate && !original.settledAmountMinor
            && !original.transactionStatus && !original.cardPaymentInfo && !original.cardPaymentStatus
            && !original.paymentStatus && !original.receipts?.length);
          requireMatch(current.operationState === 'RESERVED' && current.providerBookingId === null
            && current.compensationState === 'NONE' && current.releaseReason === null
            && ['DISPATCHED', 'AWAITING_PAYMENT'].includes(row.phase) && q.amountMinor > 0 && tx?.id === transactionId && tx.status === 'UNPAID'
            && tx.toPayMinor === q.amountMinor && tx.bookingId === bookingId && tx.clientId === s.actorClientId
            && /^https:\/\/pay\.vivacrm\.ru\/[^\s\\]+$/.test(tx.paymentUrl) && Date.parse(tx.paymentDueDate) > now()
            && Date.parse(q.startsAt) > now() && !unpaidEvidenceConflict(tx, { transactionId, toPayMinor: q.amountMinor, paymentUrl: tx.paymentUrl }));
          if (row.phase === 'DISPATCHED') {
            requireMatch(active());
            await transition('DISPATCHED', 'AWAITING_PAYMENT', { bookingId, transactionId, linkHash });
          } else requireMatch(row.linkHash === linkHash);
          const pinned = await ops.findOne({ ...match, phase: 'AWAITING_PAYMENT', bookingId, transactionId, linkHash }, read);
          requireMatch(pinned && s.until > now() && fresh(original.observedAt, now()));
          return { ...unknown, status: 'AWAITING_PAYMENT', bookingId, transactionId, amountMinor: q.amountMinor,
            paymentUrl: tx.paymentUrl, currency: 'RUB' };
        }
        requireMatch(original.state === 'CONFIRMED' && original.settled === true && original.paidAmountMinor === q.amountMinor
          && (!q.amountMinor || (tx.status === 'PAID' && tx.toPayMinor === 0 && tx.paidAmountMinor === q.amountMinor)));
      }
      const pending = release ? 'RELEASING' : 'CONFIRMING';
      const from = cancelled && row.phase === 'CONFIRMED' ? 'CONFIRMED'
        : ['AWAITING_PAYMENT', 'HELD_BEFORE_DISPATCH'].includes(row.phase) ? row.phase : 'DISPATCHED';
      let result = current;
      if (current.operationState !== cupState) {
        requireMatch(writable() && row.phase === from && current.compensationState === 'NONE' && current.releaseReason === null
          && (from === 'CONFIRMED' ? current.operationState === 'CONFIRMED' && current.providerBookingId === bookingId
            : current.operationState === 'RESERVED' && current.providerBookingId === null));
        // The first upstream attempt claims provider under DISPATCHED.
        // Never race that claim with a no-effect release.
        await transition(from, pending, { bookingId, transactionId }, rejected ? { provider: { $exists: false } } : {});
        const body = release ? { operationId, reason, providerBookingId: bookingId } : { operationId, providerBookingId: bookingId };
        const encoded = Buffer.from(JSON.stringify({ ...body, issuedAt: original.observedAt })).toString('base64url');
        const domain = release ? 'owner-evidence:release:v1' : 'owner-evidence:v1';
        const mac = createHmac('sha256', tokens.evidence).update(domain + '\0' + encoded).digest('hex');
        requireMatch(writable() && fresh(original.observedAt, now()));
        const ack = await entitlement(action, body, { 'x-subscription-owner-evidence': (release ? 'release-v1.' : 'v1.') + encoded + '.' + mac });
        requireMatch(ack.schemaVersion === 1 && ack.outcome === terminal && ack.operationState === cupState
          && ack.operationId === operationId && ack.subscriptionInstanceId === subscriptionInstanceId
          && positive(ack.aggregateRevision) && typeof ack.replayed === 'boolean');
        result = await readback();
      } else {
        requireMatch([pending, terminal].includes(row.phase) && row.bookingId === bookingId && row.transactionId === transactionId);
      }
      requireMatch(result.operationState === cupState && result.providerBookingId === bookingId
        && result.compensationState === (release ? 'APPLIED' : 'NONE') && result.releaseReason === (release ? reason : null));
      if (row.phase !== terminal && writable()) await transition(pending, terminal);
      return { status: terminal, operationId: s.operationId, bookingId, transactionId, paymentUrl: null,
        amountMinor: 0, currency: 'RUB', usageUnits: release ? 0 : row.usageUnits, subscriptionVisitCount: release ? 0 : s.visits };
    } catch { return unknown; }
  };
}
