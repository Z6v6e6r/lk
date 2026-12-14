import { unpaidEvidenceConflict } from '../lib/lk1UnpaidBookingCancellation.mjs';
import { createPadelDayMutation } from '../lib/levelPadelDayOriginalMutation.mjs';

const read = { readPreference: 'primary', readConcern: { level: 'majority' }, collation: { locale: 'simple' }, maxTimeMS: 3000 };
const write = { writeConcern: { w: 'majority', j: true }, collation: read.collation, upsert: false };
const valid = value => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,200}$/.test(value);
const ack = result => result?.acknowledged === true && result.matchedCount === 1 && result.modifiedCount === 1;
const owner = 'LK1_GROUP_V1';
const target = s => 'trial-group-target-v2:' + JSON.stringify([s.tenantKey, s.clientId, s.exerciseId]);

// Only the installed group writer can acquire the dispatch fence. The browser
// never supplies a transaction, a booking, an actor, a receipt or a release fact.
export function connectPadelDay({ db, tenantKey, transport = fetch, now = Date.now }) {
  if (db.databaseName !== 'games' || !valid(tenantKey)) throw Error('PADEL_DAY_HOST_INVALID');
  const collection = db.collection('lk_padel_day_transactions');
  const journal = db.collection('lk_trial_group_checkout_ops');
  const guard = clientId => tenantKey + ':direction-5245:' + clientId;
  async function resume({ tenant, clientId, exerciseId, eventDate }) {
    if (tenant !== tenantKey || !valid(clientId) || !valid(exerciseId)) throw Error('PADEL_DAY_ACTOR_INVALID');
    const row = await collection.findOne({ _id: guard(clientId), tenantKey, clientId, exerciseId, eventDate,
      checkoutOwner: owner, status: { $in: ['LOCKED', 'PAYMENT_PENDING'] } }, read);
    if (!row) return null;
    if (!valid(row.guardId) || !valid(row.idempotencyKey)) throw Error('PADEL_DAY_ORIGINAL_INVALID');
    return { checkoutOwner: owner, guardId: row.guardId, idempotencyKey: row.idempotencyKey,
      recoveryOnly: row.dispatch !== 'OPEN' || !(row.expiresAt > new Date(now())), productId: row.productId, amountMinor: row.amountMinor };
  }
  async function payment({ clientId, exerciseId, guardId, idempotencyKey, transactionId, tx }) {
    if (![clientId, exerciseId, guardId, idempotencyKey, transactionId].every(valid)) return null;
    const row = await collection.findOne({ _id: guard(clientId), tenantKey, clientId, exerciseId, guardId,
      idempotencyKey, checkoutOwner: owner, dispatch: 'CLAIMED', targetKey: target({ tenantKey, clientId, exerciseId }),
      status: { $in: ['LOCKED', 'PAYMENT_PENDING'] } }, read);
    const amount = row?.amountMinor;
    const link = tx?.paymentUrl ?? tx?.cardPaymentInfo?.paymentUrl;
    if (!row || (row.transactionId != null && row.transactionId !== transactionId)
      || tx?.id !== transactionId || tx.clientId !== clientId || tx.status !== 'UNPAID'
      || !Number.isSafeInteger(amount) || amount <= 0 || (tx.toPayMinor ?? tx.toPay) !== amount
      || ![tx.paymentDueDate, tx.cardPaymentInfo?.paymentDueDate].some(v => Date.parse(v) > now())
      || [tx.paymentDueDate, tx.cardPaymentInfo?.paymentDueDate].some(v => v != null && !(Date.parse(v) > now()))
      || typeof link !== 'string' || !/^https:\/\/pay\.vivacrm\.ru\/[^\s\\]+$/.test(link)
      || unpaidEvidenceConflict(tx, { transactionId, toPayMinor: amount, paymentUrl: link })) return null;
    const op = await journal.findOne({ _id: row.targetKey, tenantKey, actorClientId: clientId, exerciseId,
      operationId: idempotencyKey, padelDayGuardId: guardId, transactionId, schemaVersion: 2,
      generation: 1, revision: 2, state: 'CREATED' }, read);
    if (!op || op.levelAdmission?.typeId !== 1279 || op.levelAdmission.directionId !== 5245
      || op.levelAdmission.mode !== 'enforce') return null;
    return { id: transactionId, state: 'AWAITING_PAYMENT', paymentUrl: link, amountMinor: amount };
  }
  async function claim({ tenant, clientId, exerciseId, eventDate, guardId, idempotencyKey, targetKey, productId, amountMinor }) {
    if (tenant !== tenantKey || ![clientId, exerciseId, guardId, idempotencyKey].every(valid)
      || !valid(productId) || !Number.isSafeInteger(amountMinor) || amountMinor <= 0
      || !/^\d{4}-\d{2}-\d{2}$/.test(eventDate) || targetKey !== target({ tenantKey, clientId, exerciseId })) return false;
    const at = new Date(now());
    return ack(await collection.updateOne({
      _id: guard(clientId), tenantKey, clientId, exerciseId, eventDate, guardId, idempotencyKey,
      checkoutOwner: owner, status: 'LOCKED', dispatch: 'OPEN', expiresAt: { $gt: at },
    }, { $set: { dispatch: 'CLAIMED', targetKey, productId, amountMinor, updatedAt: at } }, write));
  }
  async function verifyOriginalActor({ authorization, guardId, idempotencyKey }) {
    if (!valid(guardId) || !valid(idempotencyKey) || !/^Bearer [^\s,]+$/i.test(authorization)) return null;
    const url = 'https://api.vivacrm.ru/end-user/api/v1/' + tenantKey + '/profile';
    const response = await transport(url, { headers: { authorization }, redirect: 'error', signal: AbortSignal.timeout(4000) });
    if (response.status !== 200 || response.redirected || response.url !== url) return null;
    const { id: clientId } = await response.json();
    if (!valid(clientId)) return null;
    const row = await collection.findOne({ _id: guard(clientId), tenantKey, clientId,
      checkoutOwner: owner, guardId, idempotencyKey }, read);
    return row && { tenantKey, clientId, exerciseId: row.exerciseId, eventDate: row.eventDate };
  }
  function mutation(action) {
    return createPadelDayMutation({ tenantKey, collection, verifyOriginalActor, async lookupOriginal(scope) {
      const match = { ...scope, checkoutOwner: owner };
      const row = await collection.findOne(match, read);
      if (!row) return null;
      const observedAt = new Date(now());
      const proof = { scope, receiptId: scope.guardId, observedAt };
      if (action === 'release') {
        // A release can win only BEFORE the writer. Closing OPEN and claiming
        // it contend on one document. Never infer absence from a timeout/4xx.
        if (row.transactionId != null || row.bookingId != null || row.targetKey != null) return null;
        if (row.dispatch === 'OPEN') {
          if (!ack(await collection.updateOne({ ...match, status: 'LOCKED', dispatch: 'OPEN' },
            { $set: { dispatch: 'CLOSED' } }, write))) return null;
        } else if (row.dispatch !== 'CLOSED') return null;
        return { ...proof, state: 'TERMINAL_NO_EFFECT', dispatchClosed: true, dispatch: 'NEVER_DISPATCHED',
          payment: 'NO_EFFECT', booking: 'NO_EFFECT', locators: {} };
      }
      if (row.dispatch !== 'CLAIMED' || row.targetKey !== target(scope)) return null;
      const op = await journal.findOne({ _id: row.targetKey, tenantKey, actorClientId: scope.clientId,
        exerciseId: scope.exerciseId, operationId: scope.idempotencyKey, padelDayGuardId: scope.guardId,
        schemaVersion: 2, generation: 1, revision: 2, state: 'CREATED' }, read);
      if (!valid(op?.transactionId) || op.levelAdmission?.typeId !== 1279
        || op.levelAdmission.directionId !== 5245 || op.levelAdmission.mode !== 'enforce') return null;
      return { ...proof, operationRef: scope.idempotencyKey, state: 'PAYMENT_PENDING',
        locators: { transactionId: op.transactionId } };
    } });
  }
  const confirm = mutation('confirm'), release = mutation('release');
  return Object.freeze({ padelDayClaimV1: claim, padelDayResumeV1: resume, padelDayPaymentV1: payment,
    padelDayOriginalMutationV1: input => input.action === 'release' ? release(input) : confirm(input) });
}
