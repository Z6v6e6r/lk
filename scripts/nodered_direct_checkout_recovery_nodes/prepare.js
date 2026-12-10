if (Object.prototype.hasOwnProperty.call(msg.payload || {}, 'directCheckoutRecoveryVersion')) {
  const body=msg.payload,authorization=msg.req?.headers?.authorization;
  const subHab = body.directCheckoutRecoveryVersion === 4;
  const closure = body.directCheckoutRecoveryVersion === 5;
  const allowed = ['directCheckoutRecoveryVersion', 'transactionId', ...(subHab ? ['productId', 'amountMinor', 'includeLink'] : closure ? ['productId','amountMinor','paymentRef','action'] : [])];
  if(!dcrObject(body)||!dcrVersion(body.directCheckoutRecoveryVersion)||!dcrUUID(body.transactionId)
    ||Object.keys(body).some(k=>!allowed.includes(k))
    ||closure && (!dcrCloseRequest(body) || body.action === 'cancel' && !dcrCancelEnabled())
    ||subHab && (!dcrSubHabProduct(body.productId) || !dcrAmount(body.amountMinor) || typeof body.includeLink !== 'boolean'))
    return dcrResponse(msg,400,{ok:false,code:'INVALID_CHECKOUT_RECOVERY'},1,3);
  if(typeof authorization!=='string'||!/^Bearer [A-Za-z0-9._~-]{20,8000}$/.test(authorization))
    return dcrResponse(msg,401,{ok:false,code:'CHECKOUT_AUTH_REQUIRED'},1,3);
  if (closure) {
    // Limit indexed sales/claim lookups before they hit MongoDB.
    try {
      const second = Math.floor(Date.now()/1000);
      const bucket = context.get('storefrontClosureIngress');
      const count = bucket?.second === second ? bucket.count : 0;
      if (count >= 6) return dcrResponse(msg,429,{ok:false,code:'CHECKOUT_RECOVERY_BUSY'},1,3);
      context.set('storefrontClosureIngress',{second,count:count+1});
    } catch { return dcrResponse(msg,503,{ok:false,code:'CHECKOUT_RECOVERY_UNAVAILABLE'},1,3); }
  }
  const monthlyOwnerLedgerId = closure && body.paymentRef && body.action === 'resume' && !dcrCancelEnabled()
    ? dcrMonthlyOwnerLedgerId(global.get('monthly_friendship_custody_binding')) : null;
  const query = closure ? {$or:[
    {_id:dcrClaimId(body.transactionId), documentType:'VIVA_SUBSCRIPTION_LINK_CLOSE_V1'},
    ...(body.paymentRef ? [{counterKey:'friendship',paymentRef:body.paymentRef,transactionId:body.transactionId}] : []),
    ...(monthlyOwnerLedgerId ? [{_id:monthlyOwnerLedgerId,documentType:'MONTHLY_FRIENDSHIP_CUSTODY_V1',
      operations:{$elemMatch:{$or:[{'request.paymentRef':body.paymentRef},{transactionId:body.transactionId}]}}}] : []),
  ]} : {_id:{$in:[]}};
  return [{_msgid:msg._msgid,req:msg.req,res:msg.res,
    _directCheckoutRecovery:{version:body.directCheckoutRecoveryVersion,stage:'PREPARED',transactionId:body.transactionId,token:authorization.slice(7),startedAt:Date.now(),
      ...(subHab ? { productId: body.productId, amountMinor: body.amountMinor, includeLink: body.includeLink } : {}),
      ...(closure ? { productId: body.productId, amountMinor: body.amountMinor, action: body.action, paymentRef: body.paymentRef, monthlyOwnerLedgerId } : {})},
    query,payload:[query]},null,null];
}
