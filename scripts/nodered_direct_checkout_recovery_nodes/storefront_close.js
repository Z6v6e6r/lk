// Port seven goes to the existing sales collection, then the acknowledgement node.
function dcrHandleStorefrontClosure(msg, ctx, transaction, now, respond) {
  const unknown = () => respond(409,{ok:false,code:'CHECKOUT_CLOSURE_UNCONFIRMED'});
  const activeProof = () => respond(200,{ok:true,directCheckoutActive:{
    version:5,productId:ctx.productId,transactionId:ctx.transactionId,amountMinor:ctx.amountMinor,
    ...(ctx.paymentRef ? {paymentRef:ctx.paymentRef} : {}),
    state:'PROVIDER_CARD_ACTIVE_UNPAID',paid:false,paymentUrl:transaction.cardPaymentInfo.paymentUrl,
    expiresAt:transaction.paymentDueDate,verifiedAt:new Date(now).toISOString(),
  }});
  const operation = ctx.monthlyOwnerOperation;
  if (operation) {
    // This branch can reveal the original link. Only the aggregate owner can close the hold.
    return ctx.action === 'resume' && !ctx.closeClaim && !dcrCancelEnabled()
      && operation.clientId === ctx.actor.id && operation.phone === ctx.actor.phone
      && operation.sum === transaction.sum && operation.discount === transaction.discount && operation.method === transaction.paymentMethod
      && operation.paymentUrl === transaction.cardPaymentInfo?.paymentUrl
      && Date.parse(operation.expiresAt) === Date.parse(transaction.paymentDueDate)
      && dcrUnpaidInvoice(transaction,ctx.actor,now,ctx.productId,true,true,ctx.amountMinor)
      ? activeProof() : unknown();
  }
  const row = ctx.monthlySale;
  if (ctx.paymentRef && (!dcrMonthlyRow(row, ctx) || row.clientId != null && row.clientId !== ctx.actor.id
    || dcrPhone(row.clientPhone) !== ctx.actor.phone || Date.parse(row.expiresAt) !== Date.parse(transaction.paymentDueDate)
    || row.status !== 'FAILED' && row.paymentUrl !== transaction.cardPaymentInfo?.paymentUrl
    || row.amountMinor != null && row.amountMinor !== ctx.amountMinor
    || row.providerProductCostMinor != null && row.providerProductCostMinor !== transaction.sum
    || row.discountMinor != null && row.discountMinor !== transaction.discount
    || transaction.discount !== 0 && (row.providerProductCostMinor == null || row.discountMinor == null))) return unknown();

  const active = dcrUnpaidInvoice(transaction,ctx.actor,now,ctx.productId,true,true,ctx.amountMinor);
  const expired = dcrUnpaidInvoice(transaction,ctx.actor,now,ctx.productId,true,false,ctx.amountMinor);
  const terminal = expired || Boolean(ctx.closeClaim) && dcrUnpaidInvoice(transaction,ctx.actor,now,ctx.productId,true,false,ctx.amountMinor,true);
  if (!active && !terminal) return unknown();
  const binding = dcrClosureBinding(transaction,ctx);
  const claimIdentity = {_id:dcrClaimId(ctx.transactionId),documentType:'VIVA_SUBSCRIPTION_LINK_CLOSE_V1',
    productId:ctx.productId,transactionId:ctx.transactionId,amountMinor:ctx.amountMinor,paymentRef:ctx.paymentRef ?? null,...binding};
  const matchClaim = dcrObject(ctx.closeClaim)
    && Object.keys(claimIdentity).every(key => ctx.closeClaim[key] === claimIdentity[key]);
  if (ctx.closeClaim && !matchClaim) return unknown();
  const verifiedAt = new Date(now).toISOString();
  const write = (type,payload) => [null,null,null,null,null,null,
    {_msgid:msg._msgid,req:msg.req,res:msg.res,_storefrontCloseWrite:{type,ctx,verifiedAt},_storefrontCloseClaim:type === 'CLAIM' ? claimIdentity : undefined,payload}];
  const options = {writeConcern:{w:'majority',j:true}};
  if (terminal && (expired || matchClaim)) {
    if (!row) {
      // The confirmed provider terminal state is enough for a direct purchase.
      // Keep the existing archive as the durable receipt.
      const identity = {_id:ctx.transactionId,productId:ctx.productId,
        ownerBinding:dcrSha(dcrDomain(ctx.productId)+ctx.transactionId+'\0'+ctx.actor.id),
        amountMinor:ctx.amountMinor,state:'PROVIDER_CARD_EXPIRED_UNPAID'};
      return [null,null,null,null,null,{_msgid:msg._msgid,req:msg.req,res:msg.res,
        _orbitArchive:{version:5,transactionId:ctx.transactionId,productId:ctx.productId,amountMinor:ctx.amountMinor,verifiedAt},
        payload:[identity,{$setOnInsert:{...identity,paymentDueDate:transaction.paymentDueDate,archivedAt:verifiedAt}},{...options,upsert:true}]}];
    }
    const receipt = {version:2,state:'PROVIDER_EXPIRED_UNPAID',transactionId:ctx.transactionId,paymentRef:ctx.paymentRef,
      amountMinor:ctx.amountMinor,productId:ctx.productId,...binding};
    if (row.status === 'FAILED') {
      return Object.keys(receipt).every(key => row.storefrontClosure?.[key] === receipt[key])
        ? respond(200,dcrClosureProof(ctx,verifiedAt)) : unknown();
    }
    // The full observed row fences every concurrent settlement/projection field.
    const exact = {_id:row._id,$expr:{$eq:['$$ROOT',{$literal:row}]}};
    const terminalReceipt = expired && !matchClaim ? {
      version:1,state:receipt.state,transactionId:ctx.transactionId,paymentRef:ctx.paymentRef,
      operationId:ctx.transactionId,closureKind:'PROVIDER_CARD_EXPIRED_UNPAID',expireAcknowledged:false,
      terminalCardStatus:'REJECTED',declineOutcome:'EXPIRED',verifiedAt,
      paymentIdSha256:dcrSha(transaction.cardPaymentInfo.paymentId),paymentUrlSha256:dcrSha(transaction.cardPaymentInfo.paymentUrl),
    } : undefined;
    return write('RELEASE',[exact,{$set:{status:'FAILED',updatedAt:verifiedAt,paymentUrl:null,
      storefrontClosure:{...receipt,verifiedAt},...(terminalReceipt ? {checkoutReset:terminalReceipt} : {})}},options]);
  }
  if (row?.status === 'FAILED') return unknown();
  if (matchClaim) return respond(200,{ok:true,checkoutCancellationPending:{
    version:5,productId:ctx.productId,transactionId:ctx.transactionId,amountMinor:ctx.amountMinor,
    ...(ctx.paymentRef ? {paymentRef:ctx.paymentRef} : {}),verifiedAt,
  }});
  if (active && ctx.action === 'resume') return activeProof();
  if (!active || ctx.action !== 'cancel' || !dcrCancelEnabled()) return unknown();
  if (transaction.paymentMethod !== 'WIDGET') return respond(200,{ok:true,checkoutCancellationUnavailable:{
    version:5,productId:ctx.productId,transactionId:ctx.transactionId,amountMinor:ctx.amountMinor,paymentRef:ctx.paymentRef,verifiedAt,
  }});
  // Only an acknowledged insert authorizes one expire call. Every later request is read-only.
  return write('CLAIM',[claimIdentity,{$setOnInsert:{...claimIdentity,claimedAt:verifiedAt}},{...options,upsert:true}]);
}
