// The same narrow change is used for composed sources and the quota-aware installed graph.
function replaceOnce(source, before, after) {
  if (source.split(before).length !== 2) throw Error('MONTHLY_INVOICE_SOURCE_DRIFT');
  return source.replace(before, () => after);
}

export function monthlyPollRecovery(source) {
  return replaceOnce(source,
    'paymentPolling.timestamp(record.expiresAt) !== null && Date.parse(record.expiresAt) <= Date.now()',
    `((paymentPolling.timestamp(record.expiresAt) !== null && Date.parse(record.expiresAt) <= Date.now())
    || (record.expiresAt === null && record.paymentUrl === null && record.status === 'PAYMENT_PENDING'
      && typeof record.createdAt === 'string' && Date.parse(record.createdAt) + 26 * 60000 <= Date.now()))`);
}

// Only a GET of the transaction already claimed by the ledger may complete a partial observation.
// WAITING is permitted for an active card only. Never change the expiry verifier's contract.
// These helpers are defined by the containing Node-RED function.
const readbackSource = String.raw`function monthlyInvoiceReadback(operation, t, now) {
  const r = operation.request;
  if (!dcrManagedEnabled() || r.productId !== DCR_MONTHLY_FRIENDSHIP || !dcrUUID(operation.transactionId)
    || t?.id !== operation.transactionId || (t.transactionUuid != null && t.transactionUuid !== t.id)
    || t.paymentMethod !== r.providerPayload.paymentMethod || t.sum !== r.providerProductCostMinor
    || t.discount !== r.discountMinor || t.toPay !== r.amountMinor
    || !dcrDate(t.createDate) || !dcrDate(t.paymentDueDate)
    || Date.parse(t.paymentDueDate) <= Date.parse(operation.attemptedAt)
    || (t.paymentUrl != null && t.paymentUrl !== t.cardPaymentInfo?.paymentUrl)
    || [t,t.products?.[0]].some(row => !row || row.canceled || row.cancelled || row.refunded
      || row.canceledAt || row.cancelledAt || row.cancellationDate || row.refundDate || row.refundedAt
      || row.refundedAmount || row.refundSum || (row.refundStatus != null && row.refundStatus !== 'NONE')
      || (row.refunds != null && (!Array.isArray(row.refunds) || row.refunds.length)))) return null;
  const active = Date.parse(t.paymentDueDate) > now;
  const waiting = active && dcrExact([t.status,t.state,t.transactionStatus,t.paymentStatus]) === 'WAITING'
    && t.status === 'WAITING';
  const invoice = waiting ? { ...t, status:'UNPAID', state:null, transactionStatus:null, paymentStatus:null } : t;
  if (!dcrUnpaidInvoice(invoice,{id:r.clientId,phone:dcrPhone(r.clientPhone)},now,r.productId,true,active,r.amountMinor)) return null;
  return {statusCode:200, transactionId:t.id, amountMinor:t.toPay, paymentUrl:t.cardPaymentInfo.paymentUrl,
    expiresAt:new Date(Date.parse(t.paymentDueDate)).toISOString()};
}`;

export function monthlyAtomicRecovery(source) {
  let s = replaceOnce(source, 'function proveMonthlyFriendshipExpiry(',
    readbackSource + '\nfunction proveMonthlyFriendshipExpiry(');
  // Persist the original partial evidence first. The projection makes a failed GET recoverable by ref.
  const reply = 'return reply(null, 200, ctx.monthlyOperation);';
  s = replaceOnce(s, reply, `const op = ctx.monthlyOperation;
      if (op.state === 'PROVIDER_UNKNOWN' && dcrUUID(op.transactionId) && !ctx.monthlyInvoiceRead
        && ctx.monthlyObservation?.response?.transactionId === op.transactionId
        && ctx.monthlyObservation.response.amountMinor === op.request.amountMinor && dcrManagedEnabled()) {
        ctx.monthlyInvoiceRead = true;
        return http('monthly_transaction','GET','/transactions/' + op.transactionId);
      }
      ${reply}`);
  const original = 'const original = c.lookup(ctx.monthlyLedger, ctx.paymentRef);';
  s = replaceOnce(s, original, `${original}
      if (original.state === 'PROVIDER_UNKNOWN' && msg.statusCode === 200) {
        const observedAt = now();
        const invoice = monthlyInvoiceReadback(original,msg.payload,Date.parse(observedAt));
        if (invoice) {
          ctx.monthlyInvoiceRead = true;
          ctx.monthlyInvoiceFact = msg.payload;
          delete ctx.monthlyObservation;
          return cas('monthly_result_ack',c.result(ctx.monthlyLedger,original.request,invoice,observedAt),
            { writeConcern:{w:'majority',j:true} });
        }
      }`);
  const project = 'return project(saved);';
  s = replaceOnce(s, project, `if (ctx.monthlyInvoiceFact && saved.state === 'PAYMENT_PENDING') {
        const observedAt = now();
        const receipt = verifyExpired(saved,ctx.monthlyInvoiceFact,observedAt);
        delete ctx.monthlyInvoiceFact;
        if (receipt) return cas('monthly_expiry_ack',c.releaseExpired(ledgers[0],ctx.paymentRef,receipt,observedAt),
          { writeConcern:{w:'majority',j:true} });
      }
      ${project}`);
  return s;
}
