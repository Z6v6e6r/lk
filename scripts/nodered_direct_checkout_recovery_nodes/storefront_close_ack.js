const write = msg._storefrontCloseWrite;
const result = msg.payload;
const closeCtx = write?.ctx;
const valid = closeCtx?.version === 5 && dcrCloseRequest(closeCtx) && dcrUUID(closeCtx.transactionId)
  && Date.now() >= closeCtx.startedAt && Date.now() - closeCtx.startedAt < 15000
  && !msg.error && result?.acknowledged === true;
const response = (status,payload) => ({
  _msgid:msg._msgid,req:msg.req,res:msg.res,statusCode:status,
  headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'},payload,
});
if (valid && write.type === 'RELEASE' && closeCtx.paymentRef && result.matchedCount === 1
  && result.modifiedCount === 1 && result.upsertedCount === 0) {
  return [null,response(200,dcrClosureProof(closeCtx,write.verifiedAt))];
}
if (valid && write.type === 'CLAIM' && closeCtx.action === 'cancel' && dcrCancelEnabled()
  && Date.now() < Date.parse(msg._storefrontCloseClaim?.originalDeadline)
  && typeof closeCtx.closeServiceToken === 'string' && /^[A-Za-z0-9._~-]{20,8000}$/.test(closeCtx.closeServiceToken)
  && result.upsertedId === dcrClaimId(closeCtx.transactionId) && result.upsertedCount === 1
  && result.matchedCount === 0 && result.modifiedCount === 0) {
  const [http] = dcrRequest(msg,{...closeCtx,closeClaim:msg._storefrontCloseClaim},'CANCEL_SENT',
    'https://api.vivacrm.ru/api/v1/transactions/'+closeCtx.transactionId+'/expire','POST',
    {Authorization:'Bearer '+closeCtx.closeServiceToken,Accept:'application/json'},undefined);
  return [http,null];
}
return [null,response(409,{ok:false,code:'CHECKOUT_CLOSURE_UNCONFIRMED'})];
