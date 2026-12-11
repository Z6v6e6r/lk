if (Object.prototype.hasOwnProperty.call(msg, '_directCheckoutRecovery')) {
  const ctx=msg._directCheckoutRecovery;
  const respond=(status,payload)=>dcrResponse(msg,status,payload,2,5);
  const unavailable=()=>respond(409,{ok:false,code:'CHECKOUT_RECOVERY_UNAVAILABLE'});
  if(!dcrObject(ctx)||!dcrVersion(ctx.version)||!(ctx.version===5 ? dcrCloseRequest(ctx) : dcrProduct(ctx.productId))
    ||ctx.version===4&&(!dcrSubHabProduct(ctx.productId)||!dcrAmount(ctx.amountMinor))
    ||ctx.version===2&&ctx.productId!==DCR_RA_PRODUCT||ctx.version===3&&ctx.productId!==DCR_ORBIT_PRODUCT||!dcrUUID(ctx.transactionId)||!Number.isSafeInteger(ctx.startedAt)
    ||Date.now()<ctx.startedAt||Date.now()-ctx.startedAt>15000)return unavailable();
  // A bodyless ACK or failed expire request is never proof; reconcile the same transaction.
  if (ctx.version===5 && ctx.stage==='CANCEL_SENT') {
    return dcrRequest(msg,ctx,'TRANSACTION','https://api.vivacrm.ru/api/v1/transactions/'+ctx.transactionId,'GET',
      {Authorization:'Bearer '+ctx.closeServiceToken,Accept:'application/json'},undefined);
  }
  if (msg.error||Number(msg.statusCode)!==200||msg.responseUrl!==ctx.expectedUrl||!dcrObject(msg.payload)) return unavailable();
  const data=msg.payload;
  if(ctx.stage==='PROFILE') {
    const id=dcrExact([data.id,data.clientId]),phone=dcrPhone(data.phone);
    if(!dcrUUID(id)||!phone)return respond(401,{ok:false,code:'CHECKOUT_AUTH_REQUIRED'});
    const username=env.get('VIVA_SERVICE_USERNAME'),password=env.get('VIVA_SERVICE_PASSWORD'),clientId=env.get('VIVA_SERVICE_CLIENT_ID')||'React-auth-dev';
    const tokenUrl=env.get('VIVA_SERVICE_TOKEN_URL')||'https://kc.vivacrm.ru/realms/prod/protocol/openid-connect/token';
    if(typeof username!=='string'||!username||typeof password!=='string'||!password||typeof clientId!=='string'||tokenUrl!=='https://kc.vivacrm.ru/realms/prod/protocol/openid-connect/token')return unavailable();
    const {token,...next}=ctx;
    return dcrRequest(msg,{...next,actor:{id,phone}},'SERVICE_TOKEN',tokenUrl,'POST',{'Content-Type':'application/x-www-form-urlencoded',Accept:'application/json'},
      'grant_type=password&client_id='+encodeURIComponent(clientId)+'&username='+encodeURIComponent(username)+'&password='+encodeURIComponent(password));
  }
  if(ctx.stage==='SERVICE_TOKEN') {
    const token=data.access_token;
    if(typeof token!=='string'||!/^[A-Za-z0-9._~-]{20,8000}$/.test(token))return unavailable();
    return dcrRequest(msg,ctx.version===5 ? {...ctx,closeServiceToken:token} : ctx,'TRANSACTION',
      'https://api.vivacrm.ru/api/v1/transactions/'+ctx.transactionId,'GET',
      {Authorization:'Bearer '+token,Accept:'application/json'},undefined);
  }
  if(ctx.stage==='TRANSACTION') {
    const t=dcrObject(data.data)?data.data:data;
    const now=Date.now();
    if(t.id!==ctx.transactionId)return unavailable();
    if (ctx.version === 5) return dcrHandleStorefrontClosure(msg,ctx,t,now,respond);
    const archiveEnabled = ctx.version === 3 || ctx.version === 4;
    const subHabAmount = ctx.version === 4 ? ctx.amountMinor : undefined;
    if((ctx.version === 3 || (ctx.version === 4 && ctx.includeLink === true))&&dcrUnpaidInvoice(t,ctx.actor,now,ctx.productId,true,true,subHabAmount)) {
      return respond(200,{ok:true,directCheckoutActive:{version:ctx.version,productId:ctx.productId,transactionId:ctx.transactionId,
        ...(subHabAmount === undefined ? {} : { amountMinor: subHabAmount }),
        state:'PROVIDER_CARD_ACTIVE_UNPAID',paid:false,expiresAt:t.paymentDueDate,paymentUrl:t.cardPaymentInfo.paymentUrl,
        verifiedAt:new Date(now).toISOString()}});
    }
    const closed=ctx.version!==1?dcrUnpaidInvoice(t,ctx.actor,now,ctx.productId,true,false,subHabAmount):dcrFacts(t,ctx.actor,ctx.proof,ctx.cutoff,now,ctx.productId);
    if(!closed)return unavailable();
    if(archiveEnabled) {
      const ownerBinding=dcrSha(dcrDomain(ctx.productId)+ctx.transactionId+'\0'+ctx.actor.id);
      const identity={_id:ctx.transactionId,productId:ctx.productId,ownerBinding,amountMinor:t.toPay,state:'PROVIDER_CARD_EXPIRED_UNPAID'};
      const verifiedAt=new Date(now).toISOString();
      return [null,null,null,null,null,{_msgid:msg._msgid,req:msg.req,res:msg.res,
        _orbitArchive:{transactionId:ctx.transactionId,productId:ctx.productId,verifiedAt,
          ...(ctx.version === 4 ? { version: 4, amountMinor: subHabAmount } : {})},
        payload:[identity,{$setOnInsert:{...identity,paymentDueDate:t.paymentDueDate,archivedAt:verifiedAt}},{upsert:true,writeConcern:{w:'majority',j:true}}]}];
    }
    return respond(200,{ok:true,directCheckoutClosure:{version:ctx.version,productId:ctx.productId,transactionId:ctx.transactionId,
      state:'PROVIDER_CARD_EXPIRED_UNPAID',...(ctx.version===1?{operationId:ctx.operationId}:{}),paid:false,closed:true,verifiedAt:new Date(now).toISOString()}});
  }
  return unavailable();
}
