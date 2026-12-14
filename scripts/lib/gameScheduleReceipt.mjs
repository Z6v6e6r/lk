import { createHash } from 'node:crypto';

// Offline composition only. The existing receipt gate owns the operation lease,
// runtime drain control, majority write and reconciliation of lost replies.
const gateSha = 'aa9e608d74c817e487e852f4112840b0ff8f6253c0f21bb181560a21462d1065';

export function scheduleReceiptRequest(msg) {
  const proof = msg._gamePaymentVerified;
  const lookup = msg._gamePaymentConfirmCtx;
  const ack = msg._gameConfirmWriteAck;
  const record = msg.payload?.$set;
  const previous = lookup?.record;
  const query = msg.query;
  const pending = previous?.status === 'PAYMENT_PENDING' && previous.payment?.paid === false;
  const paid = previous?.status === 'PAID' && previous?.payment?.paid === true;
  if (msg._requestMode !== 'confirm' || msg._confirmReceipt || msg._confirmReceiptPlan
    || proof?.verified !== true || proof.source !== 'viva_transaction_readback'
    || lookup?.step !== 'claim_read' || lookup.transactionStatus !== 'PAID'
    || lookup.claimId !== 'viva_transaction:' + proof.transactionId
    || !ack || ack.step !== 'write_ack' || !query || !record || !previous
    || !Number.isSafeInteger(ack.expectedRevision) || ack.expectedRevision < 1
    || ack.expectedNextRevision !== ack.expectedRevision + 1
    || ack.expectedRevision !== query.revision || query.revision !== previous.revision
    || lookup.expectedRevision !== previous.revision
    || !lookup.expectedUpdatedAt || previous.updatedAt !== lookup.expectedUpdatedAt
    || !Number.isSafeInteger(lookup.amountMinor) || lookup.amountMinor <= 0
    || !lookup.clientId || lookup.clientId !== previous.organizer?.id
    || (!pending && !paid) || previous.archived === true
    || record.status !== 'PAID' || record.payment?.paid !== true
    || msg.payload.$inc?.revision !== 1 || !ack.gameId || !ack.tenantKey
    || ![previous, query, record].every(row => row.tenantKey === ack.tenantKey && row.id === ack.gameId)
    || lookup.tenantKey !== ack.tenantKey
    || ![previous, record].every(row => row.metadata?.schedulePaymentVersion === 1
      && row.payment?.paymentRef === ack.paymentRef && row.metadata.paymentRef === ack.paymentRef)
    || !['paymentRef', 'bookingId', 'exerciseId', 'transactionId'].every(key =>
      typeof ack[key] === 'string' && ack[key] && ack[key] === proof[key] && ack[key] === lookup[key])) {
    throw Error('SCHEDULE_RECEIPT_BINDING_INVALID');
  }
  const { gameId, tenantKey, paymentRef, bookingId, exerciseId, transactionId } = ack;
  // fn_create also sees request query parameters. They cannot extend the
  // booking or redirect a verified payment onto a different exercise.
  const mode = previous.settings?.payMode;
  const exactAmount = amount => typeof amount === 'number' && Number.isFinite(amount)
    && Math.abs(amount * 100 - lookup.amountMinor) < 0.000001;
  const matches = row => {
    const { booking, metadata, payment } = row;
    const split = metadata.splitPayment;
    if (row.settings?.payMode !== mode || row.organizer?.id !== lookup.clientId
      || payment.paymentMethod !== 'WIDGET' || !exactAmount(payment.amount)
      || (payment.amountMinor != null && payment.amountMinor !== lookup.amountMinor)
      || ![booking?.bookingIds, payment.bookingIds, metadata.bookingIds].every(ids =>
        Array.isArray(ids) && ids.length === 1 && ids[0] === bookingId)
      || [booking.bookingId, split?.organizerBookingId].some(id => id != null && id !== bookingId)
      || ![booking.exerciseId, booking.vivaExerciseId].includes(exerciseId)
      || [booking.exerciseId, booking.vivaExerciseId, metadata.exerciseId, metadata.vivaExerciseId,
        split?.exerciseId, split?.vivaExerciseId].some(id => id != null && id !== exerciseId)) return false;
    if (mode === 'self') return metadata.source === 'games_widget' && !split
      && metadata.scheduleTransactionBound === true && payment.transactionId === transactionId;
    if (mode !== 'split' || metadata.source !== 'games_split_widget' || !Array.isArray(split?.payments)
      || (payment.transactionId != null && payment.transactionId !== transactionId)) return false;
    const owners = split.payments.filter(item => String(item?.role || '').trim().toUpperCase() === 'ORGANIZER');
    const owner = owners[0];
    return owners.length === 1 && owner.clientId === lookup.clientId && owner.paymentRef === paymentRef
      && owner.bookingId === bookingId && owner.transactionId === transactionId
      && (owner.bookingIds == null || (Array.isArray(owner.bookingIds)
        && owner.bookingIds.length === 1 && owner.bookingIds[0] === bookingId))
      && exactAmount(owner.amount) && (owner.amountMinor == null || owner.amountMinor === lookup.amountMinor)
      && !split.payments.some(item => item !== owner && (item?.paymentRef === paymentRef
        || item?.transactionId === transactionId || item?.bookingId === bookingId));
  };
  if (!matches(previous) || !matches(record)) throw Error('SCHEDULE_RECEIPT_EVIDENCE_CONFLICT');
  const identity = {
    id: gameId, tenantKey, 'metadata.paymentRef': paymentRef,
    'payment.paymentRef': paymentRef, 'metadata.schedulePaymentVersion': 1,
  };
  // Only immutable provider bindings define the intent. The second probe may
  // have another timestamp/revision and must refer to the first receipt.
  const intent = ['confirm', { ...identity, mode, bookingId, exerciseId, transactionId,
    clientId: lookup.clientId, amountMinor: lookup.amountMinor, currency: 'RUB' }, paymentRef];
  const recoveryOnly = paid || msg.req?.body?.receiptRecovery === 'readback';
  const filter = recoveryOnly ? identity : {
    ...identity, revision: previous.revision, updatedAt: previous.updatedAt,
    archived: { $ne: true }, status: 'PAYMENT_PENDING',
  };
  const clean = {
    req: msg.req, res: msg.res, query: filter, payload: msg.payload,
    _scheduleReceipt: { filter, recoveryOnly },
    _confirmReceiptPlan: {
      namespace: 'padlhub', family: 'game', lookupKind: 'paymentRef', lookupKey: paymentRef,
      operationKind: 'paymentRef', operationKey: paymentRef,
      intent, recoveryOnly, targetId: gameId, game: { id: gameId, tenantKey, paymentRef },
      response: { statusCode: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        payload: { id: gameId, revision: ack.expectedNextRevision } },
    },
  };
  // Keep the DB update identical to the existing game_upsert_args adapter.
  const initial = msg.payload.$setOnInsert;
  if (initial) {
    const insert = { ...initial };
    for (const key of Object.keys(insert)) if (Object.hasOwn(record, key)) delete insert[key];
    clean.payload = { ...msg.payload, $setOnInsert: insert };
  }
  return clean;
}

// Bind the final atomic write to BOTH the _id observed by the receipt gate
// and the revision used to verify payment. A newer edit must never be replaced.
export function protectScheduleWrite(outputs) {
  const write = outputs?.[1];
  if (!write) return outputs;
  if (!Array.isArray(write.payload)) throw Error('SCHEDULE_RECEIPT_WRITE_UNBOUND');
  const [target, update, options] = write.payload;
  const binding = write._scheduleReceipt;
  if (!binding && update?.$set?.metadata?.schedulePaymentVersion !== 1) return outputs;
  if (!binding || binding.recoveryOnly || !Number.isSafeInteger(binding.filter?.revision)
    || binding.filter.status !== 'PAYMENT_PENDING' || target?._id == null
    || options?.upsert !== false || update?.$set?.id !== binding.filter.id
    || update.$set.tenantKey !== binding.filter.tenantKey
    || update.$set.metadata?.schedulePaymentVersion !== 1) {
    throw Error('SCHEDULE_RECEIPT_WRITE_UNBOUND');
  }
  write.payload = [{ $and: [target, binding.filter] }, update, options];
  return outputs;
}

export function gameScheduleReceiptSource(source) {
  if (createHash('sha256').update(source).digest('hex') !== gateSha) throw Error('Receipt gate drift');
  return 'return (' + protectScheduleWrite.toString() + ')((() => {\n' + source + '\n})());\n';
}
