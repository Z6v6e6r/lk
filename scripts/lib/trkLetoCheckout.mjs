// Serialized into a dedicated Node-RED function. No enablement from env, request or browser.
export function letoCheckout(msg, global, nodeCrypto, nodeUrl, api, enabled) {
  const state = msg._letoOrder;
  const origin = msg.req?.headers?.origin;
  const allowed = ['https://padlhub.ru','https://www.padlhub.ru'].includes(origin);
  const out = (port, data) => Array.from({length:5}, (_,i) => i === port ? data : null);
  const base = {req:msg.req,res:msg.res,_msgid:msg._msgid};
  const reply = (statusCode,payload) => out(4,{...base,statusCode,payload,headers:{
    'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',Vary:'Origin',
    ...(allowed ? {'Access-Control-Allow-Origin':origin} : {}),
  }});
  const refuse = () => reply(409,{code:'TRK_LETO_UNAVAILABLE',providerAttempted:false});
  const pending = () => reply(503,{code:'TRK_LETO_ORDER_UNVERIFIED'});
  if (!enabled) return refuse();
  const {seller,studio,product,amount,exact,uuid,same,owners} = api;
  const tenant = '/end-user/api/v1/iSkq6G';
  const send = (s,phase,path,payload) => {
    const buyer = path.startsWith(tenant+'/');
    if (payload && (!buyer || path!==tenant+'/transactions')) return pending();
    const auth = buyer ? msg.req?.headers?.authorization : 'Bearer ' + (global.get('vivacrm_access_token') || '');
    if (typeof auth!=='string' || !/^Bearer [A-Za-z0-9._~+/=-]{20,8192}$/.test(auth)
      || (!buyer && !(Number(global.get('vivacrm_token_expires_at')) > Date.now()+15000))) return pending();
    const url = 'https://api.vivacrm.ru' + path;
    const method = payload ? 'POST' : 'GET';
    return out(0,{...base,_letoOrder:{...s,phase,url,method},url,method,followRedirects:false,
      requestTimeout:5000,headers:{Authorization:auth,Accept:'application/json',
        ...(payload ? {'Content-Type':'application/json'} : {})},payload});
  };
  const data = msg.payload;
  if (!state) {
    const auth = msg.req?.headers?.authorization;
    if (!allowed || msg.req.method !== 'POST' || Object.keys(msg.req.query || {}).length
      || data?.amountMinor !== amount || typeof data.returnUrl !== 'string'
      || Object.keys(data).length !== 2 || typeof auth !== 'string' || !auth) return refuse();
    let url;
    try { url = new nodeUrl.URL(data.returnUrl); } catch { return refuse(); }
    if (url.origin !== origin || url.username || url.password || !/^\/trk-leto\/?$/.test(url.pathname)
      || url.searchParams.get('phCheckoutReturn') !== 'trk-leto') return refuse();
    return send({until:Date.now()+30000,returnUrl:origin+url.pathname+'?phCheckoutReturn=trk-leto'},
      'profile',tenant+'/profile');
  }
  const {phase,actor,key,claim,order} = state;
  if (msg.error || Date.now() >= state.until) return pending();
  if (!['claimed','saved'].includes(phase) && (msg.responseUrl !== state.url || msg.url !== state.url
    || msg.method !== state.method || msg.redirectList?.length || !data || Array.isArray(data)
    || !(msg.statusCode === 200 || (phase === 'created' && msg.statusCode === 201)))) return pending();
  const majority = {writeConcern:{w:'majority',j:true}};
  switch (phase) {
    case 'profile': {
      const id = exact([data.id,data.uuid,data.clientId]);
      const phone = String(data.phone || data.phoneNumber || '').replace(/[^0-9]/g,'');
      if (!id || !/^7\d{10}$/.test(phone) || ![data.phone,data.mobile,data.phoneNumber]
        .every(v=>v==null || String(v).replace(/[^0-9]/g,'')===phone)) return refuse();
      return send({...state,actor:id,phone:'+'+phone},'product',tenant+'/products/subscriptions/'+product);
    }
    case 'product': {
      const scope = (rows,ids) => Array.isArray(rows) && rows.length === ids.length
        && ids.every(id=>rows.some(row=>row?.id===id));
      if (exact([data.id,data.uuid,data.productId])!==product || data.cost!==amount
        || !same(amount,data.discountPrice) || !same('RUB',data.currency) || data.visits!==30
        || data.activationDays!==0 || data.validityDays!==30 || data.validityMonths!==null || data.freezingDays!==0
        || data.renewalAvailable!==false || data.variant!=='BY_VISITS' || data.appliesTo!=='BOOKING'
        || data.hasStudioLimitation!==false || data.hasDirectionLimitation!==true || data.hasTypeLimitation!==true
        || data.hasDayLimitation!==false || data.hasDayTimeLimitation!==false || data.hasTimeRangeLimitation!==false
        || data.timeLimitation!=='NONE' || !scope(data.availableDirections,[4588,7291,7608,7610])
        || !scope(data.availableTypes,[839,1613,2349])) return refuse();
      return send(state,'adminProduct','/api/v1/products/subscriptions/'+product);
    }
    case 'adminProduct': {
      if (data.id!==product || data.showToUser!==true || data.cost!==amount
        || data.hasStudioLimitation!==false || data.validityDays!==30) return refuse();
      return send(state,'location','/api/v1/studios/'+studio);
    }
    case 'location':
      if (data.id!==studio || exact([data.organization?.id,data.organizationId])!==seller) return refuse();
      return send(state,'seller','/api/v1/organizations/'+seller);
    case 'seller':
      if (data.id!==seller || data.currency!=='RUB' || data.onlinePaymentEnabled!==true || data.receiptsEnabled!==true
        || data.taxation?.mainForOnlinePayments!==true || data.taxation.mainStudioId!==studio
        || data.onlineTillEnabled!==true || data.onlineTill?.fiscalServiceProvider!=='ORANGE_DATA'
        || data.terminal?.acquiring!=='TINKOFF') return refuse();
      return send(state,'rights',api.ownerPath({actorClientId:actor}));
    case 'rights': {
      // First purchase only. An ambiguous attempt or prior order needs independent reconciliation.
      if (data.last!==true || data.number!==0 || !Array.isArray(data.content)
        || data.totalElements!==data.content.length || data.content.some(r=>{
          const sku = r && exact([r.product?.id,r.productId,r.product?.uuid,r.subscriptionProductId]);
          return !sku || sku===product;
        })) return refuse();
      return send(state,'orders','/api/v1/transactions?clientIds='+actor+'&productIds='+product+'&size=1&page=0');
    }
    case 'orders': {
      if (data.totalElements!==0 || data.number!==0 || data.last!==true || !Array.isArray(data.content) || data.content.length) return refuse();
      const id = nodeCrypto.createHash('sha256').update('iSkq6G:'+product+':'+actor).digest('hex');
      const nonce = nodeCrypto.randomUUID();
      return out(3,{...base,_letoOrder:{...state,phase:'claimed',key:id,claim:nonce},
        payload:[{_id:id,claim:nonce,state:'DISPATCHING',at:Date.now()},majority]});
    }
    case 'claimed': {
      if (data?.acknowledged!==true || data.insertedId!==key) return pending();
      // Same network WIDGET contract as apiBuySubscroption. No station or merchant override.
      const line = {type:'SUBSCRIPTION',id:product,count:1};
      const url = state.returnUrl;
      return send(state,'created',tenant+'/transactions',{clientPhone:state.phone,paymentMethod:'WIDGET',
        products:[line],...line,baseRedirectUrl:url,redirectUrl:url,returnUrl:url,successUrl:url,
        successRedirectUrl:url,failUrl:url,failRedirectUrl:url,failureRedirectUrl:url});
    }
    case 'created': {
      const id = exact([data.id,data.transactionId,data.uuid,data.transactionUuid]);
      if (!id || data.toPay!==amount || data.paid!==false || typeof data.paymentUrl!=='string'
        || !/^https:\/\/pay\.vivacrm\.ru\/[^\s]+$/.test(data.paymentUrl) || data.paymentUrl.length>4096
        || !api.consistentRoute(data)) return pending();
      return out(2,{...base,_letoOrder:{...state,phase:'saved',order:id,bank:data.paymentUrl},
        payload:[{_id:key,claim,state:'DISPATCHING'},{$set:{state:'ORDER',order:id}},majority]});
    }
    case 'saved':
      if (!data?.acknowledged || data.modifiedCount!==1 || data.matchedCount!==1 || !uuid(order)) return pending();
      return send(state,'verify','/api/v1/transactions/'+order);
    case 'verify': {
      const card = data.cardPaymentInfo, line = data.products?.[0], leg = data.paymentLegs?.[0];
      const inconsistent = r => !r || r.paid || r.isPaid || r.refunded || r.isRefunded || r.refundPending
        || r.refundSum || r.refundedAmount || r.refundDate || r.refundedAt || r.cancelled || r.canceled
        || r.voided || r.isVoided || r.cancelledAt || r.cancellationDate || r.clientSubscriptionId || r.clientSubscription?.id
        || r.paidAmount || r.paidAmountMinor || r.paidAmountKopecks || r.used || r.receiptPending
        || !same('NONE',r.refundStatus) || !same(actor,...owners(r)) || !same(order,r.transactionId,r.transactionUuid)
        || [r.refunds,r.transactionRefunds,r.receipts].some(v=>v!=null && (!Array.isArray(v)||v.length));
      if ([data,card,line,leg].some(inconsistent) || !same('UNPAID',line.status,leg.status)
        || !api.merchant(data) || exact(owners(data))!==actor || exact([data.id,data.uuid,data.transactionId,data.transactionUuid])!==order
        || data.transactionFormat!=='SUBSCRIPTION' || data.paymentMethod!=='WIDGET' || data.status!=='UNPAID'
        || !same('UNPAID',data.state,data.transactionStatus,data.paymentStatus) || data.processingStatus!=null
        || data.paymentDate || data.paidAt || data.paid || data.possibleDoublePayment!==false
        || !same('RUB',data.currency,data.organization?.currency,line?.currency,leg?.currency)
        || data.sum!==amount || data.toPay!==amount || data.deposit!==0 || data.discount!==0
        || !Array.isArray(data.products) || data.products.length!==1 || line?.type!=='SUBSCRIPTION'
        || exact([line.id,line.uuid,line.productId,line.product?.id,line.product?.uuid,data.productId,data.subscriptionProductId])!==product || line.count!==1
        || line.cost!==amount || line.discount!==0 || !Array.isArray(data.paymentLegs) || data.paymentLegs.length!==1
        || leg?.source!=='CARD_ONLINE' || leg.amountKopecks!==amount
        || ![data,leg,line,card].every(api.consistentRoute)
        || !Array.isArray(data.transactionRefunds) || data.transactionRefunds.length || data.refundSum || data.refundedAt
        || !['NEW','UNPAID'].includes(card?.status) || card.paymentUrl!==state.bank || card.declineOutcome!=null
        || card.declineReason!=null || card.declineMessage!=null || data.receiptPending!==false
        || !Array.isArray(data.receipts) || !same(1,data.productsCount)
        || !(api.time(data.createDate,true)<=Date.now() && api.time(data.paymentDueDate,true)>Date.now())) return pending();
      return reply(200,{transactionId:order,toPay:amount,paid:false,paymentUrl:state.bank});
    }
    default: return pending();
  }
}
