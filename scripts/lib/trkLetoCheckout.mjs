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
      || data?.amountMinor!==amount || typeof auth!=='string' || !auth) return refuse();
    const mode=data.action===undefined?'create':data.action;
    if (mode==='resume' || mode==='status'){
      if (Object.keys(data).some(k=>!['action','amountMinor','transactionId'].includes(k))
        || (data.transactionId!==undefined && !uuid(data.transactionId))) return refuse();
      return send({until:Date.now()+30000,mode,requested:data.transactionId},'profile',tenant+'/profile');
    }
    if (mode!=='create' || typeof data.returnUrl!=='string' || Object.keys(data).length!==2) return refuse();
    let url;
    try { url = new nodeUrl.URL(data.returnUrl); } catch { return refuse(); }
    if (url.origin !== origin || url.username || url.password || !/^\/trk-leto\/?$/.test(url.pathname)
      || url.searchParams.get('phCheckoutReturn') !== 'trk-leto') return refuse();
    return send({until:Date.now()+30000,mode,returnUrl:origin+url.pathname+'?phCheckoutReturn=trk-leto'},
      'profile',tenant+'/profile');
  }
  const {phase,actor,key,claim,order} = state;
  if (msg.error || Date.now() >= state.until) return pending();
  if (!['find','claimed','renewed','saved','recovered'].includes(phase) && (msg.responseUrl !== state.url || msg.url !== state.url
    || msg.method !== state.method || msg.redirectList?.length || !data || Array.isArray(data)
    || !(msg.statusCode === 200 || (phase === 'created' && msg.statusCode === 201)))) return pending();
  const majority = {writeConcern:{w:'majority',j:true}};
  const hash = value => nodeCrypto.createHash('sha256').update(value).digest('hex');
  const save = (next,phase,match,change) => out(2,{...base,_letoOrder:{...next,phase},
    payload:[match,change,majority]});
  const updated = () => data?.acknowledged===true && data.matchedCount===1 && data.modifiedCount===1;
  const complete = page => Array.isArray(page.content) && page.last===true && page.number===0
    && !page.hasNext && page.totalElements===page.content.length && page.content.length<=200
    && same(page.content.length,page.numberOfElements) && same(0,page.pageable?.pageNumber)
    && (page.totalPages===1 || (!page.content.length && page.totalPages===0))
    && page.content.every(r=>r && typeof r==='object' && !Array.isArray(r));
  const orderId = t => exact([t.id,t.uuid,t.transactionId,t.transactionUuid]);
  const matches = t => {
    const line = t.products?.[0], leg=t.paymentLegs?.[0];
    return api.merchant(t) && api.consistentRoute(t) && exact(owners(t))===actor
      && t.paymentMethod==='WIDGET' && t.transactionFormat==='SUBSCRIPTION' && t.processingStatus==null
      && t.receiptPending===false && t.possibleDoublePayment===false && !t.refundPending
      && same('RUB',t.currency,t.organization?.currency,line?.currency,leg?.currency)
      && t.sum===amount && t.toPay===amount && t.deposit===0 && t.discount===0 && same(1,t.productsCount)
      && Array.isArray(t.products) && t.products.length===1 && line?.type==='SUBSCRIPTION'
      && exact([line.id,line.uuid,line.productId,line.product?.id,line.product?.uuid,t.productId,t.subscriptionProductId])===product
      && line.count===1 && line.cost===amount && line.discount===0
      && Array.isArray(t.paymentLegs) && t.paymentLegs.length===1 && leg?.source==='CARD_ONLINE'
      && leg.amountKopecks===amount && Array.isArray(t.transactionRefunds) && Array.isArray(t.receipts)
      && [line,leg,t.cardPaymentInfo].every(r=>r && api.consistentRoute(r) && same(actor,...owners(r))
        && same(orderId(t),...api.transactions(r)) && !r.refundPending && !r.receiptPending);
  };
  const clean = r => !r.refunded && !r.isRefunded && !r.refundSum && !r.refundedAmount && !r.refundDate
    && !r.refundedAt && !r.refundPending && !r.cancelled && !r.canceled && !r.cancelledAt && !r.cancellationDate
    && !r.voided && !r.isVoided && same('NONE',r.refundStatus)
    && [r.refunds,r.transactionRefunds].every(v=>v==null || (Array.isArray(v)&&!v.length));
  const unpaid = t => {
    const card=t.cardPaymentInfo, created=api.time(t.createDate,true), due=api.time(t.paymentDueDate,true);
    if (!matches(t) || t.status!=='UNPAID' || !same('UNPAID',t.state,t.transactionStatus,t.paymentStatus,
      t.products[0].status,t.paymentLegs[0].status) || !(created<=Date.now() && due>created)
      || t.acquiringAuthCode || t.acquiringRrnCode || ![t,card,t.products[0],t.paymentLegs[0]].every(r=>
        clean(r) && !r.paid && !r.isPaid && !r.paymentDate && !r.paidAt && !r.paidAmount && !r.paidAmountMinor
        && !r.amountPaidMinor && !r.paidAmountKopecks && !r.used && !r.subscriptionId && !r.clientSubscriptionId && !r.clientSubscription?.id
        && (r.receipts==null || (Array.isArray(r.receipts)&&!r.receipts.length)))) return null;
    if (card.status==='REJECTED' && card.declineOutcome==='EXPIRED' && card.declineReason==='OTHER'
      && card.declineMessage===null && due<=Date.now()) return {kind:'INVOICE_EXPIRED'};
    if (!['NEW','UNPAID'].includes(card.status) || due<=Date.now() || card.declineOutcome!=null
      || card.declineReason!=null || card.declineMessage!=null || typeof card.paymentUrl!=='string'
      || card.paymentUrl.length>4096 || !/^https:\/\/pay\.vivacrm\.ru\/[A-Za-z0-9_/?=&.%~-]+$/.test(card.paymentUrl)) return null;
    return {kind:'UNPAID',bank:card.paymentUrl,due};
  };
  const historyFact = t => {
    const id=orderId(t),now=Date.now();
    const right=state.rights.find(r=>exact(api.transactions(r))===id);
    const summary=state.summaries[state.facts.length];
    if (['status','sum','toPay','paymentMethod','transactionFormat','refundPending','refundSum','receiptPending',
      'possibleDoublePayment','processingStatus','paymentDate','refundedAt','createDate',
      'paid','isPaid','refunded','isRefunded','refundStatus','refundedAmount'].some(k=>summary[k]!=null && summary[k]!==t[k])
      || ['transactionRefunds','refunds'].some(k=>summary[k]!=null && (!Array.isArray(summary[k])
        || JSON.stringify(summary[k])!==JSON.stringify(t[k] ?? [])))
      || !same(t.status,summary.state,summary.transactionStatus,summary.paymentStatus)
      || !same(t.cardPaymentInfo?.status,summary.cardPaymentInfo?.status)
      || !matches(t) || !same(t.status,t.state,t.transactionStatus,t.paymentStatus)) return null;
    if (!right) return unpaid(t);
    const instance=exact(api.instances(right));
    if (!instance || right.receiptPending || !same(instance,t.subscriptionId,t.clientSubscriptionId,t.products[0].clientSubscriptionId)
      || !(api.time(t.paymentDate,true)<=now) || !same(right.status,right.state,right.subscriptionStatus)
      || right.paymentMethod!=='WIDGET' || right.cost!==amount || !same('RUB',right.currency)
      || right.hasStudioLimitation!==false || !api.consistentRoute(right)) return null;
    const original=r=>Array.isArray(r.receipts) && r.receipts.length===1 ? r.receipts[0] : null;
    const sale=original(t),copy=original(right);
    if (!api.saleReceipt(sale,actor,id,instance) || !api.saleReceipt(copy,actor,id,instance)
      || sale.type!=='SUBSCRIPTION_SELL' || sale.status!=='done' || sale.total!==amount || sale.id!==copy.id
      || api.fiscalFields.some(k=>sale[k]!=null && copy[k]!=null && String(sale[k])!==String(copy[k]))
      || !same(instance,t.products[0].subscriptionId,t.paymentLegs[0].clientSubscriptionId)
      || !(api.time(t.createDate,true)<=api.time(t.paymentDate,true))) return null;
    if (['REFUND','REFUNDED'].includes(t.status)){
      if (!api.fullReturn(right,now) || t.refundSum!==amount || !same(amount,t.refundedAmount)
        || !(api.time(t.refundedAt,true)<=now && api.time(t.refundedAt,true)>=api.time(t.paymentDate,true))
        || api.time(right.refundedAt,false)<api.time(t.paymentDate,true)
        || !['CONFIRMED','REFUNDED','REFUND'].includes(t.cardPaymentInfo.status)
        || t.transactionRefunds.length>1 || t.transactionRefunds.some(r=>!r || r.pending
          || !['REFUND','REFUNDED','FULL','COMPLETED','CONFIRMED'].includes(r.status)
          || !same(amount,r.sum,r.amount,r.refundSum) || ![r.sum,r.amount,r.refundSum].includes(amount)
          || !same(id,...api.transactions(r)) || !same(actor,...owners(r)) || !api.consistentRoute(r))
        || [right,t.products[0],t.paymentLegs[0],t.cardPaymentInfo].some(r=>r.transactionRefunds!=null
          && (!Array.isArray(r.transactionRefunds) || r.transactionRefunds.length))
        || [t,right,t.products[0],t.paymentLegs[0],t.cardPaymentInfo].some(r=>!same(true,r.refunded,r.isRefunded)
          || !same(amount,r.refundSum,r.refundedAmount) || (r.refunds!=null && (!Array.isArray(r.refunds) || r.refunds.length))
          || /PENDING|PARTIAL|FAIL|REJECT|CANCEL/i.test(r.status)
          || r.refundStatus!=null && !['REFUND','REFUNDED','FULL','COMPLETED'].includes(r.refundStatus))) return null;
      return {kind:'REFUNDED'};
    }
    if (t.status!=='PAID' || t.cardPaymentInfo.status!=='CONFIRMED'
      || ![t,t.products[0],t.paymentLegs[0],t.cardPaymentInfo].every(api.alive)
      || !same(true,t.paid,t.isPaid,right.paid,right.isPaid)
      || ![right,t,t.products[0],t.paymentLegs[0],t.cardPaymentInfo].every(clean)) return null;
    if (api.expired(right,now) && api.time(t.paymentDate,true)<=Date.parse(right.expirationDate+'T23:59:59.999+03:00')) return {kind:'EXPIRED'};
    const ctx={actorClientId:actor,tenantKey:'iSkq6G'};
    const link=api.instance(ctx,instance,state.rightPage,now);
    return api.confirm(ctx,instance,link,t,now) ? {kind:'ACTIVE'} : null;
  };
  const respond = (s,fact) => {
    const payload={productId:product,transactionId:fact.id,toPay:amount,state:fact.kind};
    if (fact.kind==='UNPAID'){
      if (!(fact.due>Date.now())) return pending();
      return reply(200,{...payload,paid:false,...(s.mode==='status'?{}:{paymentUrl:fact.bank})});
    }
    return reply(200,payload);
  };
  const evaluate = s => {
    const {prior,facts,requested,mode}=s;
    const find=id=>facts.find(f=>f.id===id);
    const live=facts.filter(f=>['ACTIVE','UNPAID'].includes(f.kind));
    if (live.length>1 || requested && !find(requested)) return pending();
    if (prior?.state==='DISPATCHING'){
      // Reconcile exactly one new, independently verified order. Never retry by age.
      const fresh=facts.filter(f=>!prior.seen.includes(f.id));
      if (fresh.length!==1 || !(fresh[0].created>=prior.at && fresh[0].created<=prior.at+30000) || prior.seen.some(id=>!find(id))
        || (requested && requested!==fresh[0].id) || (live.length && live[0]!==fresh[0])) return pending();
      return save({...s,recovered:fresh[0]},'recovered',{_id:key,claim:prior.claim,state:'DISPATCHING'},
        {$set:{state:'ORDER',order:fresh[0].id},$unset:{seen:''}});
    }
    if (prior && !find(prior.order)) return pending();
    if (requested && ['REFUNDED','EXPIRED','INVOICE_EXPIRED'].includes(find(requested).kind)) return respond(s,find(requested));
    if (live.length){
      if (prior && prior.order!==live[0].id || requested && requested!==live[0].id) return pending();
      return respond(s,live[0]);
    }
    if (mode!=='create'){
      const match=find(requested || prior?.order);
      return match ? respond(s,match) : pending();
    }
    const nonce=nodeCrypto.randomUUID(), fields={claim:nonce,state:'DISPATCHING',at:Date.now(),seen:facts.map(f=>f.id)};
    const next={actor,key,claim:nonce,phone:s.phone,returnUrl:s.returnUrl,until:s.until,previousIds:fields.seen};
    if (prior) return save(next,'renewed',{_id:key,claim:prior.claim,state:'ORDER',order:prior.order},
      {$set:fields,$unset:{order:''}});
    return out(3,{...base,_letoOrder:{...next,phase:'claimed'},payload:[{_id:key,...fields},majority]});
  };
  switch (phase) {
    case 'profile': {
      const id = exact([data.id,data.uuid,data.clientId]);
      const phone = String(data.phone || data.phoneNumber || '').replace(/[^0-9]/g,'');
      if (!id || !/^7\d{10}$/.test(phone) || ![data.phone,data.mobile,data.phoneNumber]
        .every(v=>v==null || String(v).replace(/[^0-9]/g,'')===phone)) return refuse();
      const key=hash('iSkq6G:'+product+':'+id);
      return out(1,{...base,_letoOrder:{...state,actor:id,key,phone:'+'+phone,phase:'find'},
        payload:[{_id:key},{limit:1}]});
    }
    case 'find': {
      if (!Array.isArray(data) || data.length>1) return pending();
      const prior=data[0];
      if (data.length && (!prior || prior._id!==key || !uuid(prior.claim)
        || (prior.state==='ORDER' ? !uuid(prior.order) : prior.state!=='DISPATCHING'
          || prior.order!=null || !Number.isSafeInteger(prior.at) || !Array.isArray(prior.seen)
          || prior.at<=0 || prior.at>Date.now() || prior.seen.length>200 || !prior.seen.every(uuid)))) return pending();
      const next={...state,prior};
      return state.mode!=='status' ? send(next,'product',tenant+'/products/subscriptions/'+product)
        : send(next,'rights',api.ownerPath({actorClientId:actor}));
    }
    case 'product': {
      const scope = (rows,ids) => Array.isArray(rows) && rows.length === ids.length
        && ids.every(id=>rows.some(row=>row?.id===id));
      const originalScope = scope(data.availableDirections,[4588,7291,7608,7610])
        && scope(data.availableTypes,[839,1613,2349]);
      const piterScope = scope(data.availableDirections,[4588,5550,7291,7608,7610])
        && scope(data.availableTypes,[839,1013,1613,2349]);
      if (data.onlyInternalSale===true || data.showToUser===false || exact([data.id,data.uuid,data.productId])!==product || data.cost!==amount
        || !same(amount,data.discountPrice) || !same('RUB',data.currency) || data.visits!==30
        || data.activationDays!==0 || data.validityDays!==30 || data.validityMonths!==null || data.freezingDays!==0
        || data.renewalAvailable!==false || data.variant!=='BY_VISITS' || data.appliesTo!=='BOOKING'
        || data.hasStudioLimitation!==false || data.hasDirectionLimitation!==true || data.hasTypeLimitation!==true
        || data.hasDayLimitation!==false || data.hasDayTimeLimitation!==false || data.hasTimeRangeLimitation!==false
        || data.timeLimitation!=='NONE' || !(originalScope || piterScope)) return refuse();
      return send(state,'adminProduct','/api/v1/products/subscriptions/'+product);
    }
    case 'adminProduct': {
      if (data.id!==product || data.onlyInternalSale===true || data.showToUser!==true || data.cost!==amount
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
      if (!complete(data)) return pending();
      const rights=[],orders=new Set(),ids=new Set();
      for (const r of data.content){
        const sku=exact(api.sku(r));
        if (!sku) return pending();
        if (sku!==product) {
          if (sku.toLowerCase()===product) return pending();
          continue;
        }
        const id=exact(api.instances(r)),tx=exact(api.transactions(r));
        if (!id || !tx || !same(actor,...owners(r)) || orders.has(tx) || ids.has(id)) return pending();
        rights.push(r);orders.add(tx);ids.add(id);
      }
      if (data.content.some(r=>!rights.includes(r) && (api.instances(r).some(id=>ids.has(id))
        || api.transactions(r).some(id=>orders.has(id))))) return pending();
      return send({...state,rights,rightPage:data},
        'orders','/api/v1/transactions?studioId='+studio+'&clientIds='+actor+'&productIds='+product+'&size=200&page=0');
    }
    case 'orders': {
      if (!complete(data)) return pending();
      const ids=data.content.map(orderId);
      if (!ids.every(uuid) || new Set(ids).size!==ids.length
        || data.content.some(t=>!same(actor,...owners(t)) || !api.consistentRoute(t))
        || state.rights.some(r=>!ids.includes(exact(api.transactions(r))))) return pending();
      const next={...state,ids,summaries:data.content,facts:[]};
      return ids.length ? send(next,'detail',api.paymentPath(ids[0])) : evaluate(next);
    }
    case 'detail': {
      const id=orderId(data);
      if (!id || id!==state.ids[state.facts.length]) return pending();
      const fact=historyFact(data);
      if (!fact) return pending();
      const facts=[...state.facts,{...fact,id,created:api.time(data.createDate,true)}];
      const next={...state,facts};
      return facts.length===state.ids.length ? evaluate(next) : send(next,'detail',api.paymentPath(state.ids[facts.length]));
    }
    case 'recovered': {
      if (!updated() || state.requested && state.requested!==state.recovered.id) return pending();
      // Recovery never dispatches, including a terminal order just linked after a timeout.
      return respond(state,state.recovered);
    }
    case 'claimed':
    case 'renewed': {
      if (phase==='claimed' ? data?.acknowledged!==true || data.insertedId!==key : !updated()) return pending();
      // Same network WIDGET contract as apiBuySubscroption. No station or merchant override.
      const line = {type:'SUBSCRIPTION',id:product,count:1};
      const url = state.returnUrl;
      return send(state,'created',tenant+'/transactions',{clientPhone:state.phone,paymentMethod:'WIDGET',
        products:[line],...line,baseRedirectUrl:url,redirectUrl:url,returnUrl:url,successUrl:url,
        successRedirectUrl:url,failUrl:url,failRedirectUrl:url,failureRedirectUrl:url});
    }
    case 'created': {
      const id = exact([data.id,data.transactionId,data.uuid,data.transactionUuid]);
      if (!id || state.previousIds.includes(id) || data.toPay!==amount || data.paid!==false || typeof data.paymentUrl!=='string'
        || !/^https:\/\/pay\.vivacrm\.ru\/[^\s]+$/.test(data.paymentUrl) || data.paymentUrl.length>4096
        || !api.consistentRoute(data)) return pending();
      return out(2,{...base,_letoOrder:{...state,phase:'saved',order:id,bank:data.paymentUrl},
        payload:[{_id:key,claim,state:'DISPATCHING'},{$set:{state:'ORDER',order:id},$unset:{seen:''}},majority]});
    }
    case 'saved':
      if (!data?.acknowledged || data.modifiedCount!==1 || data.matchedCount!==1 || !uuid(order)) return pending();
      return send(state,'verify','/api/v1/transactions/'+order);
    case 'verify': {
      const fact=unpaid(data);
      if (orderId(data)!==order || fact?.kind!=='UNPAID' || fact.bank!==state.bank) return pending();
      return respond(state,{...fact,id:order});
    }
    default: return pending();
  }
}
