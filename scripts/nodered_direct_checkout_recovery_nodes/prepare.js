if (Object.prototype.hasOwnProperty.call(msg.payload || {}, 'directCheckoutRecoveryVersion')) {
  const body=msg.payload,authorization=msg.req?.headers?.authorization;
  const subHab = body.directCheckoutRecoveryVersion === 4;
  const allowed = ['directCheckoutRecoveryVersion', 'transactionId', ...(subHab ? ['productId', 'amountMinor', 'includeLink'] : [])];
  if(!dcrObject(body)||!dcrVersion(body.directCheckoutRecoveryVersion)||!dcrUUID(body.transactionId)
    ||Object.keys(body).some(k=>!allowed.includes(k))
    ||subHab && (!dcrSubHabProduct(body.productId) || !dcrAmount(body.amountMinor) || typeof body.includeLink !== 'boolean'))
    return dcrResponse(msg,400,{ok:false,code:'INVALID_CHECKOUT_RECOVERY'},1,3);
  if(typeof authorization!=='string'||!/^Bearer [A-Za-z0-9._~-]{20,8000}$/.test(authorization))
    return dcrResponse(msg,401,{ok:false,code:'CHECKOUT_AUTH_REQUIRED'},1,3);
  return [{_msgid:msg._msgid,req:msg.req,res:msg.res,
    _directCheckoutRecovery:{version:body.directCheckoutRecoveryVersion,stage:'PREPARED',transactionId:body.transactionId,token:authorization.slice(7),startedAt:Date.now(),
      ...(subHab ? { productId: body.productId, amountMinor: body.amountMinor, includeLink: body.includeLink } : {})},
    query:{_id:{$in:[]}},payload:[{_id:{$in:[]}}]},null,null];
}
