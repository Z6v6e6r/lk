// Embedded in both the GET reader and the authenticated CREATE ingress.
export function createSplitCreateSuccessorProtocol() {
  const identity = value => {
    const match = typeof value === 'string'
      && /^(lk-split-create-[a-z0-9]{1,100})(?::rejoin:([1-9]\d{0,3}))?$/.exec(value);
    const generation = Number(match?.[2] || 0);
    return match && generation <= 1000 ? { base: match[1], generation } : null;
  };
  const next = value => {
    const id = identity(value);
    return id && id.generation < 1000 ? `${id.base}:rejoin:${id.generation + 1}` : null;
  };
  const previous = value => {
    const id = identity(value);
    return id?.generation > 1 ? `${id.base}:rejoin:${id.generation - 1}`
      : id?.generation === 1 ? id.base : null;
  };
  const binding = op => ({ tenantKey: op.tenantKey, actorClientId: op.actorClientId,
    clientSubscriptionId: op.clientSubscriptionId, bookingId: op.bookingId, exerciseId: op.exerciseId,
    operationKey: op._id, operationId: op.operationId, serviceDate: op.serviceDate, fingerprint: op.lk1.fingerprint });
  const bound = (actual, expected) => !!actual && typeof actual === 'object'
    && Object.keys(actual).length === Object.keys(expected).length
    && Object.keys(expected).every(key => Object.hasOwn(actual, key) && actual[key] === expected[key]);
  const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
  const jobKey = op => {
    const proof = op?.lk1?.seatRelease;
    const quote = op?.lk1;
    const amount = quote?.decision?.benefit?.finalPriceMinor;
    const transactionId = quote?.checkout?.transactionId;
    if (op?.state !== 'RELEASED' || op.category !== 'open_game' || !next(op.operationId)
      || op._id !== `lk1-product:${JSON.stringify([op.tenantKey, op.actorClientId, op.operationId])}`
      || !op.bookingId || !op.exerciseId || typeof op.clientSubscriptionId !== 'string'
      || (op.upstreamBookingId && op.upstreamBookingId !== op.bookingId)
      || !Array.isArray(op.releasedBookingIds) || !op.releasedBookingIds.includes(op.bookingId) || !timestamp(op.releasedAt)
      || !quote?.createPayload || !quote?.fingerprint || quote.target?.eventId !== op.exerciseId
      || quote.decision?.eligible !== true || quote.decision.subscriptionVisitCount !== 1
      || quote.visitJob || quote.unpaidCancellation || quote.freeCancellationReturn
      || !Number.isSafeInteger(amount) || amount <= 0 || amount > 1_000_000
      || amount !== quote.checkout?.toPayMinor || amount !== quote.transactionIntent?.chargeMinor
      || !transactionId || transactionId !== quote.transactionId || !timestamp(quote.transactionAttemptedAt)
      || quote.transactionIntent?.actorClientId !== op.actorClientId || quote.transactionIntent?.bookingId !== op.bookingId
      || quote.transactionIntent?.studioId !== quote.target?.stationId
      || op.createReceipt?.schemaVersion !== 1 || !timestamp(op.createReceipt.deadlineAt)
      || proof?.schemaVersion !== 1 || proof.method !== 'NONE' || proof.visitReturnVerified !== false
      || proof.financialRecoveryRequired !== false || proof.verifiedAt !== op.updatedAt || !timestamp(proof.verifiedAt)
      || Date.parse(proof.verifiedAt) < Date.parse(op.releasedAt)
      || !Number.isSafeInteger(proof.snapshot?.left) || proof.snapshot.left < 1
      || !Number.isSafeInteger(proof.snapshot.missingCredits) || proof.snapshot.missingCredits < 0
      || proof.creditRecoveryRequired !== (proof.snapshot.missingCredits > 0)
      || typeof proof.requestId !== 'string' || !/^[A-Za-z0-9._:-]{8,200}$/.test(proof.requestId)
      || !bound(proof.binding, binding(op))) return null;
    const key = `lk1-free-cancel-job:${JSON.stringify([op.tenantKey, op.actorClientId, op.bookingId, proof.requestId])}`;
    return proof.jobKey === key ? key : null;
  };
  const jobMatches = (op, job) => {
    const key = jobKey(op);
    return !!key && job?._id === key && job.kind === 'LK1_FREE_CANCEL_JOB_V1' && job.tenantKey === op.tenantKey
      && job.clientSubscriptionId === op.clientSubscriptionId.toLowerCase()
      && job.requestId === op.lk1.seatRelease.requestId && bound(job.binding, binding(op))
      && job.mode === 'SEAT_ONLY' && job.method === 'NONE' && job.phase === 'DONE'
      && timestamp(job.completedAt) && Date.parse(job.completedAt) >= Date.parse(op.lk1.seatRelease.verifiedAt);
  };
  const transactionMatches = (op, tx, now) => {
    const quote = op?.lk1;
    const ids = [tx?.clientId, tx?.client?.id, tx?.client?.uuid].filter(value => value != null);
    const product = tx?.products?.[0];
    const unused = value => value == null || value === '';
    return !!jobKey(op) && tx?.id === quote.transactionId && ids.length > 0
      && ids.every(id => id === op.actorClientId) && tx.status === 'UNPAID'
      && [tx.transactionStatus, tx.state].every(status => status == null || status === 'UNPAID')
      && tx.cardPaymentInfo?.status === 'REJECTED' && tx.cardPaymentInfo.declineOutcome === 'EXPIRED'
      && timestamp(tx.paymentDueDate) && Date.parse(tx.paymentDueDate) < now
      && Date.parse(op.createReceipt.deadlineAt) < now
      && tx.toPay === quote.transactionIntent.chargeMinor && tx.possibleDoublePayment !== true
      && [tx.deposit, tx.refundSum, tx.paidAmount, tx.paidAmountMinor].every(value => value == null || value === 0)
      && [tx.paymentDate, tx.paidAt, tx.refundedAt, tx.refundDate].every(unused)
      && (tx.transactionRefunds == null || Array.isArray(tx.transactionRefunds) && tx.transactionRefunds.length === 0)
      && (tx.receipts == null || Array.isArray(tx.receipts) && tx.receipts.every(receipt => receipt?.status === 'new'
        && [receipt.paymentDate, receipt.closedAt, receipt.fiscalDocumentNumber].every(unused)))
      && Array.isArray(tx.products) && tx.products.length === 1 && product?.id === quote.transactionIntent.productId
      && Array.isArray(product.paymentBookingIds) && product.paymentBookingIds.length === 1
      && product.paymentBookingIds[0] === op.bookingId;
  };
  const retryDetails = operationId => ({ code: 'SPLIT_CREATE_RELEASED', operationId, nextOperationId: next(operationId) });
  return { identity, previous, jobKey, jobMatches, transactionMatches, retryDetails };
}
