import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { letoPayment } from '../lib/trkLetoPayment.mjs';
import { preparePaid, preview } from '../prepare_trk_leto_paid.mjs';
import { preparePiter } from '../prepare_trk_leto_piter_visit.mjs';
import { booking, evaluators, product } from '../prepare_trk_leto.mjs';

const api = letoPayment();
const fixtureId = n => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
const actor = fixtureId(1), id = fixtureId(2), transaction = fixtureId(3), seller = 'c10a9972-c8dd-43c3-beaa-b1672856ad9f';
const studio = '3266d827-2662-4540-9376-daac10f3875e';
const piterSeller = 'a905ae22-981e-4fdc-8d70-1232c9647d63';
const piterStudio = '1ea77cbf-bc36-49a1-96d6-f35c216a409b';
const tenantKey = 'iSkq6G';
const identity = { actorClientId:actor, tenantKey, subscriptionId:id, productId:product, name:'fixture' };
const now = Date.parse('2030-01-03T11:00:00Z');
const receipt = { id:fixtureId(4), organizationId:seller, type:'SUBSCRIPTION_SELL', status:'done', total:680000,
  fiscalDocumentAttribute:123, fnNumber:'123', fiscalDocumentNumber:1 };
const right = { subscriptionId:id, product:{id:product}, paymentMethod:'WIDGET', transactionId:transaction, receipts:[receipt],
  cost:680000, status:'ACTIVE', activationDate:'2030-01-02T09:00:00', expirationDate:'2030-01-31', variant:'BY_VISITS',
  visitsTotal:30, visitsLeft:27, appliesTo:'BOOKING', hasStudioLimitation:false };
const page = { number:0, totalPages:1, totalElements:1, last:true, content:[right] };
const tx = { id:transaction, client:{id:actor}, organization:{id:seller}, paymentStudio:{id:studio}, status:'PAID', paymentMethod:'WIDGET',
  paymentDate:'2030-01-02T08:30:00.991721+03:00', receiptPending:false, receipts:[receipt],
  transactionFormat:'SUBSCRIPTION', sum:680000, discount:0, toPay:680000, deposit:0, processingStatus:null,
  possibleDoublePayment:false, transactionRefunds:[], paymentLegs:[{source:'CARD_ONLINE',amountKopecks:680000}],
  cardPaymentInfo:{status:'CONFIRMED'}, products:[{type:'SUBSCRIPTION',count:1,cost:680000,discount:0,id:product}] };

test('Exact paid instance is private, short lived and bound to tenant, account, SKU and transaction',()=>{
  const link=api.instance(identity,id,page,now);
  const proof=api.confirm(identity,id,link,tx,now+1);
  assert(api.valid(proof,identity,id,now+2));
  assert(!JSON.stringify(proof).includes('fnNumber'));
  for (const diff of [{actorClientId:fixtureId(9)},{tenantKey:'other'}]) {
    assert(!api.valid(proof,{...identity,...diff},id,now+2));
    assert(!api.confirm({...identity,...diff},id,link,tx,now+1));
  }
  assert(!api.valid(proof,identity,fixtureId(9),now+2));
  assert(!api.valid(proof,identity,id,now+20000));
  assert(!api.valid(proof,identity,id,now-1));
  assert(!api.valid(link,identity,id,now+1));
  assert(!api.valid({trkLetoPaid:true},identity,id,now));
});
test('Reject partial, ambiguous, inactive, refunded, gifted and cross-owner holdings',()=>{
  for (const diff of [{numberOfElements:0},{totalPages:2},{last:false},{number:1},{totalElements:2},{content:[null]},
    {totalElements:2,content:[right,right]},{totalElements:2,content:[right,{...right,subscriptionId:fixtureId(8)}]}]) {
    assert.equal(api.instance(identity,id,{...page,...diff},now),null);
  }
  for(const diff of [{status:'NEW'},{status:'EXPIRED'},{state:'HOLD'},{clientId:fixtureId(8)},{client:{id:fixtureId(9)}},
    {receiptPending:true},{visitsLeft:0},{isFrozen:true},{holdUntil:'2030-01-05'},{expirationDate:'2030-01-01'},{activationDate:'2030-02-01'},
    {transactionId:null},{purchaseTransactionId:fixtureId(9)},{paymentMethod:'NO_PAYMENT'},{cost:0},{refundSum:1},
    {refundedAt:'2030-01-02'},{receipts:[]},{receipts:[{...receipt,organizationId:fixtureId(9)}]},
    {receipts:[{...receipt,transactionId:fixtureId(9)}]},{hasStudioLimitation:true},{productId:fixtureId(8)},{product:{id:fixtureId(9)}}]) {
    assert.equal(api.instance(identity,id,{...page,content:[{...right,...diff}]},now),null);
  }
});
test('Only missing receipt metadata is optional. Reject conflicting data from either GET',()=>{
  const minimal = {id:receipt.id,type:'SUBSCRIPTION_SELL',status:'done',total:680000};
  const link = r=>api.instance(identity,id,{...page,content:[{...right,receipts:[r]}]},now);
  const check = (a,b,extra={})=>api.confirm(identity,id,link(a),{...tx,receipts:[b],...extra},now+1);
  for(const copy of [minimal,{...minimal,organizationId:null,fnNumber:null,fiscalDocumentNumber:null,
    fiscalDocumentAttribute:null},{...minimal,fnNumber:'123'},receipt]){
    const proof=check(copy,copy);
    assert(api.valid(proof,identity,id,now+2));
    assert(!('fiscalValues' in proof));
  }
  assert(check(receipt,minimal));
  assert(check(minimal,receipt));
  for (const diff of [{organizationId:piterSeller},{paymentStudioId:piterStudio},{sellerOrganization:{id:piterSeller}},
    {product:{uuid:fixtureId(9)}},{paymentOrganization:{uuid:piterSeller}},{paymentStudio:{organization:{uuid:piterSeller}}},
    {clientId:fixtureId(9)},{transactionUuid:fixtureId(9)},{transaction:{uuid:fixtureId(9)}},{receiptId:fixtureId(9)},
    {errorCode:'FAILED'},{errorRetryable:true},{receiptPending:true},{status:'new'},{type:'SUBSCRIPTION_REFUND'},
    {total:679999},{refunded:true},{fnNumber:'bad'},{fiscalDocumentNumber:0},{fiscalDocumentAttribute:'?'}]){
    const invalid={...minimal,...diff};
    assert.equal(check(invalid,minimal),null);
    assert.equal(check(minimal,invalid),null);
  }
  assert.equal(check(receipt,{...receipt,fnNumber:'456'}),null);
  for(const k of ['id','type','status','total']) assert.equal(check(minimal,{...minimal,[k]:undefined}),null);
  for(const diff of [{organization:{id:piterSeller}},{paymentStudio:{id:piterStudio}},
    {createDate:'2030-01-03T08:30:00+03:00'},{subscriptionProductId:fixtureId(9)},
    {paymentLegs:[{...tx.paymentLegs[0],clientSubscriptionId:fixtureId(9)}]},
    {cardPaymentInfo:{status:'CONFIRMED',subscriptionId:fixtureId(9)}},
    {cardPaymentInfo:{status:'CONFIRMED',declineOutcome:'FAILED'}},
    {organization:null},{paymentStudio:null},{status:'UNPAID'},{transactionRefunds:[{}]},
    {cardPaymentInfo:{status:'REJECTED'}},{paymentStudio:{id:studio,organizationId:piterSeller}},
    {cardPaymentInfo:{status:'CONFIRMED',clientId:fixtureId(9)}},{cardPaymentInfo:{status:'CONFIRMED',transactionId:fixtureId(8)}}])
    assert.equal(check(minimal,minimal,diff),null);
});
test('Fail closed on payment, receipt, seller or response provenance drift',()=>{
  const link=api.instance(identity,id,page,now);
  const badReceipt=diff=>({receipts:[{...receipt,...diff}]});
  const badLine=diff=>({products:[{...tx.products[0],...diff}]});
  for (const diff of [{organization:{id:fixtureId(87)}},{paymentStudio:null},{paymentStudio:{id:fixtureId(8)}},
    {paymentStudioId:fixtureId(9)},{paymentStudio:{id:studio,organizationId:fixtureId(8)}},
    badReceipt({merchantOrganizationId:fixtureId(9)}),badReceipt({organization:{id:fixtureId(9)}}),
    {status:'UNPAID'},{paid:false},{isPaid:false},{refundDate:'2030-01-03'},{transactionUuid:fixtureId(9)},
    {organization:{id:seller,currency:'USD'}},{paymentLegs:[{...tx.paymentLegs[0],status:'REFUNDED'}]},
    badReceipt({refunded:true}),badLine({status:'REFUNDED'}),{cancellationDate:'2030-01-03'},{status:'PARTIALLY_PAID'},{status:'REFUNDED'},{paymentStatus:'WAITING'},
    {id:fixtureId(8)},{clientId:fixtureId(9)},{client:null},{organization:{id:fixtureId(8)}},{organization:null},
    {paymentDate:'2030-02-30T00:00:00Z'},{paymentDate:'2031-02-01T10:00:00Z'},{paymentDate:null},{sum:6800},
    {toPay:0},{discount:1},{currency:'USD'},{paymentMethod:'NO_PAYMENT'},{deposit:1},{paymentLegs:[]},
    {paymentLegs:[{...tx.paymentLegs[0],organizationId:fixtureId(9)}]},
    {paymentLegs:[{...tx.paymentLegs[0],status:'PARTIALLY_PAID'}]},{cardPaymentInfo:{status:'CONFIRMED',refunded:true}},
    {processingStatus:'STARTED'},{possibleDoublePayment:true},{cardPaymentInfo:{status:'REJECTED'}},
    {refundSum:1},{refundedAt:'2030-01-02'},{transactionRefunds:[{}]},{receiptPending:true},{receipts:[]},
    {receipts:[receipt,receipt]},badReceipt({id:fixtureId(9)}),badReceipt({total:6800}),badReceipt({status:'failed'}),
    badReceipt({type:'SUBSCRIPTION_REFUND'}),badReceipt({organizationId:fixtureId(9)}),
    badLine({refunded:true}),badLine({id:fixtureId(8)}),badLine({count:2}),badLine({cost:0}),badLine({discount:1}),
    {products:[...tx.products,...tx.products]}]) assert.equal(api.confirm(identity,id,link,{...tx,...diff},now+1),null);
  const path=api.paymentPath(transaction), url='https://api.vivacrm.ru'+path;
  const reply={payload:tx,url,responseUrl:url,method:'GET',statusCode:200};
  assert(api.response(reply,path));
  for (const diff of [{responseUrl:'https://example.invalid'},{redirectList:[{}]},{method:'POST'},{statusCode:500},{error:{}}])
    assert(!api.response({...reply,...diff},path));
});

test('Private full routers use two server GETs, ignore forged identity, and grant benefits only on matching payment',
  {skip:!process.env.TRK_LETO_SOURCE},()=>{
    const raw=fs.readFileSync(process.env.TRK_LETO_SOURCE);
    const { candidateBytes,contract }=preparePaid(raw);
    assert.equal(contract.allowedChanges.length,4);
    assert.equal(contract.allowedAdditions.length,0);
    const prior=JSON.parse(raw);
    const next=JSON.parse(candidateBytes);
    const lookup=next.find(n=>n.id==='lk1_trk_leto_checkout_find');
    assert.equal(lookup.operation,'find');
    assert.equal(lookup.collection,'lk_trk_leto_checkout_ops');
    assert.deepEqual(lookup.wires,[['lk1_trk_leto_checkout_router']]);
    for(const n of next) if(contract.allowedChanges.some(c=>c.id===n.id)){
      const old=prior.find(x=>x.id===n.id);
      if(n.id==='lk1_trk_leto_checkout_router') {
        assert.deepEqual(n.wires[1],[lookup.id]);

        const run=new Function('msg','global','nodeCrypto','nodeUrl',n.func);
        const output=run({req:{method:'POST',headers:{}}},null,null,null);
        assert(output.slice(0,4).every(x=>x===null));
        assert.equal(output[4].statusCode,409);
        assert.equal(output[4].payload.providerAttempted,false);
      }
      n.func=old.func;
    }
    assert.deepEqual(next,prior);
    const nodes=new Map(JSON.parse(candidateBytes).map(n=>[n.id,n]));
    const planRules=JSON.parse(nodes.get(booking[0]).initialize.split('const lk1DesiredPlanRules = ')[1].split(';')[0]);
    const globals={get:k=>k==='subscriptions_lk1_plan_rules'?planRules:k==='vivacrm_access_token'?'synthetic':k==='vivacrm_token_expires_at'?now+900000:undefined,set:()=>{}};
    const node={warn:()=>{},error:()=>{},status:()=>{},send:()=>assert.fail()};
    class Clock extends Date { static now(){return now;} }
    for (const name of [...booking,preview]) {
      const isPreview=name===preview;
      const source=nodes.get(name).func;
      assert(source.includes('const letoBenefitsEnabled = true;'));
      const run=new Function('msg','node','global','env','flow','context','Date',source);
      for(const scenario of ['paid','forged','refund','redirect','missing','other']) {
        const sku=scenario==='other'?fixtureId(6):product;
        const selected={...identity,productId:sku};
        const ctx={actorClientId:actor,tenantKey,clientSubscriptionId:id,startedAt:now,caller:'http',action:'book',
          step:isPreview?'metadata':'lk1_profile_continue',lk1ProductIdentity:selected,
          subscriptions:{[id]:{subscriptionId:id,productId:sku,status:'ACTIVE',purchaseDate:'2030-01-02'}},target:{},requestedIds:[id],letoProofs:{},letoChecked:false};
        const msg={_msgid:'synthetic',req:{headers:{},method:'POST',body:{trkLetoPaid:true,transactionId:fixtureId(8)}},
          [isPreview?'_subscriptionPricePreview':'_subscriptionBooking']:ctx,
          payload:isPreview?[{...selected,kind:'instance',_id:JSON.stringify(['instance',tenantKey,actor,id])}]:{},statusCode:200};
        if(isPreview && scenario==='paid') {
          const mixed=structuredClone(msg);
          const c=mixed._subscriptionPricePreview, foreign=fixtureId(9);
          c.requestedIds.push(foreign);
          c.subscriptions[foreign]={subscriptionId:foreign,productId:fixtureId(6),status:'ACTIVE'};
          mixed.payload.push({...mixed.payload[0],subscriptionId:foreign,productId:fixtureId(6),_id:JSON.stringify(['instance',tenantKey,actor,foreign])});
          run(mixed,node,{...globals,get:()=>undefined},globals,globals,globals,Clock);
          assert.equal(c.step,'catalog');assert.equal(c.instanceErrors[id],'EVENT_NOT_INCLUDED');
          assert(!c.instanceErrors[foreign] && !c.error);
        }
        const step=()=>run(msg,node,globals,globals,globals,globals,Clock);
        let outputs=step();
        if(scenario==='other'){
          assert(!msg.url?.includes('/api/v1/clients/')); assert(!ctx.letoRead); continue;
        }
        assert.equal(outputs[0],msg);
        assert.equal(msg.url,'https://api.vivacrm.ru'+api.ownerPath(identity));
        assert.equal(msg.method,'GET');assert.equal(msg.followRedirects,false);
        msg.statusCode=200;msg.responseUrl=msg.url;msg.payload=scenario==='missing'?{...page,content:[]}:page;
        outputs=step();
        if(scenario!=='missing'){
          assert.equal(outputs[0],msg);assert.equal(msg.method,'GET');
          assert.equal(msg.url,'https://api.vivacrm.ru'+api.paymentPath(transaction));assert.equal(msg.followRedirects,false);
          msg.statusCode=200;msg.responseUrl=scenario==='redirect'?'https://example.invalid':msg.url;
          msg.payload=scenario==='refund'?{...tx,refundSum:1}:scenario==='forged'?{...tx,client:{id:fixtureId(8)}}:tx;
          outputs=step();
        }
        if(scenario==='paid'){
          assert(!ctx.letoRead);
          assert.equal(ctx.step,isPreview?'catalog':'exercise');
          const proof=isPreview?ctx.letoProofs[id]:ctx.letoProof;
          assert(api.valid(proof,ctx,id,now));
          if(!isPreview){
            const makeFingerprint=new Function('leto','RESIDENCY_PRODUCT_ID',
              source.slice(source.indexOf('const lk1Fingerprint ='),source.indexOf('const lk1DiscountOwned ='))+';return lk1Fingerprint;');
            const fingerprint=makeFingerprint(api,fixtureId(9));
            const quote={rule:{productId:product},target:{eventId:fixtureId(7)},letoTransaction:proof.transaction};
            const before=fingerprint(ctx,quote);
            assert.equal(JSON.parse(before).letoTransaction,transaction);
            assert.equal(fingerprint({...ctx,letoProof:undefined},quote),before);
            assert.notEqual(fingerprint(ctx,{...quote,letoTransaction:fixtureId(8)}),before);
          }
          continue;
        }
        assert(!ctx.letoRead && !ctx.letoProof);
        if(isPreview){assert.equal(ctx.instanceErrors[id],'EVENT_NOT_INCLUDED');assert.equal(outputs[1],msg);}
        else {assert.equal(msg.statusCode,409);assert.equal(msg.payload.details.code,'EVENT_NOT_INCLUDED');assert.equal(outputs[4],msg);}
        assert(!JSON.stringify(msg).includes('fiscalDocumentAttribute'));
      }
    }
  });

import crypto from 'node:crypto';
import * as url from 'node:url';
import { letoCheckout } from '../lib/trkLetoCheckout.mjs';

const user = {id:actor,phone:'+7'+'0'.repeat(10)};
const session = {get:k=>k.endsWith('_at') ? Date.now()+60000 : 'service'.repeat(5)};
const location = {id:studio,organization:{id:seller}};
const organization = {id:seller,currency:'RUB',receiptsEnabled:true,taxation:{mainForOnlinePayments:true,mainStudioId:studio},
  onlineTillEnabled:true,onlineTill:{fiscalServiceProvider:'ORANGE_DATA'},
  onlinePaymentEnabled:true,terminal:{acquiring:'TINKOFF'}};
const terms = {id:product,cost:680000,visits:30,activationDays:0,validityDays:30,validityMonths:null,
  freezingDays:0,renewalAvailable:false,variant:'BY_VISITS',appliesTo:'BOOKING',hasStudioLimitation:false,
  hasDirectionLimitation:true,hasTypeLimitation:true,hasDayLimitation:false,hasDayTimeLimitation:false,
  hasTimeRangeLimitation:false,timeLimitation:'NONE',availableDirections:[4588,7291,7608,7610].map(id=>({id})),
  availableTypes:[839,1613,2349].map(id=>({id}))};
const empty = {last:true,number:0,totalPages:0,content:[],totalElements:0};
const origin = 'https://padlhub.ru';
const invoice = {id:transaction,toPay:680000,paid:false,paymentUrl:'https://pay.vivacrm.ru/fixture'};
function purchase(changes={},enabled=true,body={}) {
  let msg={req:{method:'POST',headers:{origin,authorization:'Bearer '+'fixture'.repeat(5)}},
    payload:{amountMinor:680000,...(body.action?{}:{returnUrl:origin+'/trk-leto?phCheckoutReturn=trk-leto'}),...body}};
  const calls=[];
  const samples={profile:user,product:terms,adminProduct:{...terms,showToUser:true},location,seller:organization,rights:empty,orders:empty,created:invoice,
    saved:{acknowledged:true,matchedCount:1,modifiedCount:1},
    verify:{...tx,createDate:new Date(Date.now()-10000).toISOString(),paymentDate:null,status:'UNPAID',receipts:[],paymentDueDate:new Date(Date.now()+300000).toISOString(),
      cardPaymentInfo:{status:'NEW',paymentUrl:invoice.paymentUrl}}};
  for(let i=0;i<30;i++){
    const out=letoCheckout(msg,session,crypto,url,api,enabled);
    assert.equal(out.filter(Boolean).length,1);
    if(out[4]) return {calls,response:out[4]};

    msg=out.find(Boolean);
    const phase=msg._letoOrder.phase;
    if(out[0]){
      assert.equal(msg.followRedirects,false);
      assert.equal(msg.headers.Authorization,'Bearer '+(['profile','product','created'].includes(phase)?'fixture':'service').repeat(5));
      assert.equal(msg.method,phase==='created'?'POST':'GET');
      if(phase==='orders') assert.equal(msg.url,'https://api.vivacrm.ru/api/v1/transactions?studioId='+studio+'&clientIds='+actor+'&productIds='+product+'&size=200&page=0');
      if(msg.method==='POST') calls.push([msg.url,msg.payload]);
      msg.statusCode=200;msg.responseUrl=msg.url;
    }
    if(phase==='find'){
      msg.payload=changes.prior ? [{...changes.prior,_id:msg._letoOrder.key}] : [];
      continue;
    }
    const sample=phase==='detail'?changes.detail:phase==='renewed'||phase==='recovered'?samples.saved:phase==='claimed'?{acknowledged:true,insertedId:msg.payload[0]._id}:samples[phase];
    assert(sample);
    msg.payload={...sample,...changes[phase]};
    if(changes.dropBuyer===phase) delete msg.req.headers.authorization;
    if(changes.interrupt===phase) msg.error={message:'timeout'};
  }
  assert.fail('Unexpected retry');
}

test('Leto checkout accepts the complete Piter extension and rejects either half alone', () => {
  const availableDirections = [{id:5550}, ...terms.availableDirections];
  const availableTypes = [{id:1013}, ...terms.availableTypes];
  const extended = {availableDirections, availableTypes};
  assert.equal(purchase({product:extended, adminProduct:extended}).calls.length, 1);
  for (const product of [{availableTypes}, {availableDirections},
    {...extended, availableDirections:[{id:5551}, ...terms.availableDirections]}]) {
    assert.equal(purchase({product}).calls.length, 0);
  }
});

test('Closed checkout does no work. Only an authenticated network WIDGET order can release the exact bank URL',()=>{
  const closed=purchase({},false);
  assert.equal(closed.response.payload.providerAttempted,false);
  assert.equal(closed.calls.length,0);
  const success=purchase();
  assert.equal(success.response.payload.paymentUrl,invoice.paymentUrl);
  assert.equal(success.calls.length,1);
  const [[path,request]]=success.calls;
  assert.equal(path,'https://api.vivacrm.ru/end-user/api/v1/iSkq6G/transactions');
  for(const key of ['clientId','studioId','organizationId','deposit','offlineTillId']) assert(!(key in request));
  assert.equal(request.id,product);
  assert.equal(request.clientPhone,user.phone);
  assert.equal(request.paymentMethod,'WIDGET');
  assert.equal(request.count,1);
  assert.deepEqual(request.products,[{type:'SUBSCRIPTION',id:product,count:1}]);
  for(const body of [{studioId:fixtureId(9)},{promoCode:'x'},{paymentMethod:'SMS'},{amountMinor:1},
    {returnUrl:'https://other.invalid/trk-leto?phCheckoutReturn=trk-leto'}]) assert.equal(purchase({},true,body).calls.length,0);
  for(const diff of [{product:{onlyInternalSale:true}},{adminProduct:{onlyInternalSale:true}},{adminProduct:{showToUser:false}},{location:{organization:{id:fixtureId(8)}}}, {seller:{onlineTillEnabled:false}},
    {seller:{taxation:{mainForOnlinePayments:true,mainStudioId:piterStudio}}},
    {seller:{taxation:{mainForOnlinePayments:false,mainStudioId:studio}}},{seller:{id:piterSeller}},
    {seller:{onlineTill:null}},{dropBuyer:'claimed'},{dropBuyer:'profile'},
    {product:{hasStudioLimitation:true}},{profile:{clientId:fixtureId(9)}},{claimed:{acknowledged:false}},
    {orders:{totalElements:1}},{rights:{content:[right],totalElements:1}},
    {rights:{content:[{product:{uuid:product}}],totalElements:1}}]){
    assert.equal(purchase(diff).calls.length,0);
  }
  for(const diff of [{verify:{organization:{id:piterSeller}}},{verify:{paymentStudio:{id:piterStudio}}},{verify:{isPaid:true}},{verify:{isRefunded:true}},{verify:{receipts:[receipt]}},
    {verify:{paymentLegs:[{...tx.paymentLegs[0],status:'REFUNDED'}]}},{verify:{paymentDueDate:'2030-01-03T11:00:00'}},
    {verify:{cardPaymentInfo:{status:'NEW',paymentUrl:invoice.paymentUrl,declineReason:'OTHER'}}},
    {verify:{productId:fixtureId(9)}},{verify:{transactionUuid:fixtureId(9)}},{verify:{organization:{id:fixtureId(9)}}},{verify:{paymentStudio:null}},{verify:{paymentStudioId:fixtureId(8)}},
    {verify:{clientId:fixtureId(8)}},{verify:{toPay:1}},{verify:{paymentMethod:'SMS'}},{verify:{products:[]}},
    {verify:{cardPaymentInfo:{status:'NEW',paymentUrl:'https://pay.vivacrm.ru/other'}}},
    {saved:{matchedCount:0}},{created:{paymentUrl:'https://other.invalid'}},{interrupt:'created'},{interrupt:'verify'}]){
    const result=purchase(diff);
    assert.equal(result.calls.length,1);
    assert.equal(result.response.statusCode,503);
    assert(!JSON.stringify(result.response.payload).includes('paymentUrl'));
  }
});

const daysAgo = days => new Date(Date.now()-days*86400000).toISOString();
const old = fixtureId(50);
const prior = {state:'ORDER',order:old,claim:fixtureId(51)};
const orders = {...page,content:[{id:old}]};
const active = {...right,transactionId:old,activationDate:daysAgo(2),expirationDate:daysAgo(-25).slice(0,10)};
const settled = {...tx,id:old,createDate:daysAgo(3),paymentDate:daysAgo(2)};
const ended = {...active,status:'EXPIRED',activationDate:daysAgo(40),expirationDate:daysAgo(10).slice(0,10)};
const returned = {...active,status:'REFUNDED',refundedAt:daysAgo(1),refundSum:680000};
const refund = {...settled,status:'REFUND',refundedAt:daysAgo(1),refundSum:680000};
const expiredTx = {...settled,createDate:daysAgo(41),paymentDate:daysAgo(40)};
const history = (r,t) => ({prior,orders,rights:{...page,content:[r]},detail:t});
const bill = {...settled,status:'UNPAID',paymentDate:null,paymentDueDate:daysAgo(-1),receipts:[],
  cardPaymentInfo:{status:'NEW',paymentUrl:invoice.paymentUrl}};

test('Only a confirmed end or full refund permits an atomic replacement of the prior claim',()=>{
  for(const [r,t] of [[ended,expiredTx],[returned,refund]]){
    const changes=history(r,t);
    const result=purchase(changes);
    assert.equal(result.calls.length,1);
    assert.equal(result.response.payload.paymentUrl,invoice.paymentUrl);
    const status=purchase(changes,true,{action:'resume',transactionId:old});
    assert.equal(status.calls.length,0);
    assert.equal(status.response.payload.state,r.status);
    assert.equal(purchase({...changes,renewed:{matchedCount:0}}).calls.length,0);
    assert.equal(purchase({...changes,created:{id:old}}).response.statusCode,503);
  }
  for(const [r,t] of [[{...ended,receiptPending:true},expiredTx],
    [returned,{...refund,paymentLegs:[{...tx.paymentLegs[0],transactionRefunds:[{status:'PENDING',sum:1}]}]}],
    [ended,settled],[{...ended,activationDate:daysAgo(-1)},expiredTx],[ended,{...expiredTx,receipts:[]}],
    [ended,{...expiredTx,products:[{...tx.products[0],status:'REFUNDED'}]}],
    [returned,{...refund,refunded:false}],[returned,{...refund,transactionRefunds:[{sum:680000,status:'UNKNOWN'}]}],
    [returned,{...refund,transactionRefunds:Array(2).fill({sum:680000,status:'CONFIRMED'})}],
    [returned,{...refund,paymentLegs:[{...tx.paymentLegs[0],refundStatus:'PARTIAL'}]}],[{...ended,expirationDate:daysAgo(-1).slice(0,10)},expiredTx],
    [{...ended,isFrozen:true},expiredTx],[ended,{...expiredTx,isPaid:false}],
    [returned,{...refund,refundSum:1}],[{...returned,refundSum:340000},refund],[returned,{...refund,refundPending:true}],
    [returned,{...refund,transactionRefunds:[{sum:1}]}],[returned,{...refund,refundedAt:daysAgo(-1)}],
    [returned,{...refund,refundStatus:'PARTIAL'}],[active,refund],[returned,settled],[active,{...settled,receipts:[]}]]){
    const result=purchase(history(r,t));
    assert.equal(result.calls.length,0);assert.equal(result.response.statusCode,503);
  }
});

test('Two active rights for different orders invalidate both, one paid right prevents a new invoice',()=>{
  const second={...right,subscriptionId:fixtureId(88),transactionId:fixtureId(89)};
  for(const other of [second,{...second,productId:product.toUpperCase()}]){
    const both={...page,totalElements:2,content:[right,other]};
    for(const instance of [id,other.subscriptionId]) assert.equal(api.instance(identity,instance,both,now),null);
  }
  const one=purchase(history(active,settled));
  assert.equal(one.calls.length,0);assert.equal(one.response.payload.state,'ACTIVE');
  assert.equal(one.response.payload.paymentUrl,undefined);
});

test('Recovery binds one unpaid order without a second create. A status check never returns a bank link',()=>{
  const changes={orders,detail:bill,prior};
  for(const action of ['status','resume',undefined]){
    const result=purchase(changes,true,action?{action,transactionId:old}:{});
    assert.equal(result.calls.length,0);assert.equal(result.response.payload.state,'UNPAID');
    assert.equal(result.response.payload.paymentUrl,action==='status'?undefined:invoice.paymentUrl);
  }
  const lost={state:'DISPATCHING',claim:prior.claim,seen:[],at:Date.parse(bill.createDate)-1000};
  const found=purchase({...changes,prior:lost},true,{action:'resume'});
  assert.equal(found.response.payload.transactionId,old);assert.equal(found.calls.length,0);
  for(const diff of [{prior:lost,recovered:{matchedCount:0}},{prior:{...lost,at:Date.now()}},{prior:{...lost,at:lost.at-100000}},{prior:{...lost,seen:[old]}},
    {orders:empty},{orders:{...orders,last:false}},{detail:{...bill,client:{id:fixtureId(9)}}},
    {detail:{...bill,paymentDueDate:daysAgo(1)}},{detail:{...bill,cardPaymentInfo:{status:'NEW',paymentUrl:'https://other.invalid'}}}]){
    const result=purchase({...changes,...diff});assert.equal(result.calls.length,0);assert.equal(result.response.statusCode,503);
  }
  for(const body of [{action:'status',transactionId:transaction},{action:'resume',returnUrl:origin},{action:'cancel'}]){
    const result=purchase(changes,true,body);
    assert.equal(result.calls.length,0);assert(!result.response.payload.paymentUrl);
  }
  assert.equal(purchase({...changes,adminProduct:{showToUser:false}},true,{action:'resume'}).response.statusCode,409);
  assert.equal(purchase({...changes,detail:{...bill,subscriptionId:id}},true,{action:'resume'}).response.statusCode,503);
  for (const diff of [{refundPending:true},{refunded:true},{transactionRefunds:[{sum:1}]},{refundStatus:'PARTIAL'}]) {
    assert.equal(purchase({...history(ended,expiredTx),orders:{...orders,content:[{id:old,...diff}]}}).calls.length,0);
  }
  assert.equal(purchase({...changes,orders:{...orders,content:[{id:old,paid:true}]}}).response.statusCode,503);
  assert.equal(purchase({...history(ended,expiredTx),rights:{...page,totalElements:2,content:[ended,
    {...ended,product:{id:fixtureId(56)},subscriptionId:fixtureId(57)}]}}).calls.length,0);
  const expiredBill={...bill,paymentDueDate:daysAgo(1),cardPaymentInfo:{status:'REJECTED',declineOutcome:'EXPIRED',declineReason:'OTHER',declineMessage:null}};
  const result=purchase({...changes,detail:expiredBill},true,{action:'status'});
  assert.equal(result.calls.length,0);assert.equal(result.response.payload.state,'INVOICE_EXPIRED');
});

test('Piter preview, daily lock, Viva method and confirmed booking agree on one visit or 50%',
  { skip: !process.env.TRK_LETO_PITER_SOURCE }, () => {
    const { candidateBytes } = preparePiter(fs.readFileSync(process.env.TRK_LETO_PITER_SOURCE));
    const nodes = new Map(JSON.parse(candidateBytes).map(n => [n.id, n]));
    const rules = JSON.parse(nodes.get(booking[0]).initialize.split('const lk1DesiredPlanRules = ')[1].split(';')[0]);
    const globals = new Map([['subscriptions_lk1_plan_rules', rules], ['vivacrm_access_token', 'synthetic'],
      ['vivacrm_token_expires_at', now + 60000], ['TOURNAMENT_OWNER_API_BASE', 'https://fixture.invalid/api'],
      ['TOURNAMENT_OWNER_INTEGRATION_TOKEN', 'synthetic']]);
    class Clock extends Date {
      constructor(...args) { super(...(args.length ? args : [now])); }
      static now() { return now; }
    }
    const run = (name, msg) => new Function('msg', 'node', 'global', 'env', 'flow', 'context', 'Date',
      'tournamentOwnerUrl', nodes.get(name).func)(msg, { warn() {}, status() {}, error() {} },
      globals, globals, globals, globals, Clock, { URL });
    const proof = api.confirm(identity, id, api.instance(identity, id, page, now), tx, now);
    const live = { ...right, productId: product, purchaseDate: '2030-01-02', hasTypeLimitation: true,
      hasDirectionLimitation: true, availableDirections: ['5550', '4588', '7291', '7608', '7610'].map(id => ({ id })),
      availableTypes: ['839', '1013', '1613', '2349'].map(id => ({ id })) };
    const exercise = { id: fixtureId(30), studio: { id: fixtureId(80) }, room: { id: fixtureId(31) },
      timeFrom: '2030-01-08T19:30:00+03:00', timeTo: '2030-01-08T21:00:00+03:00',
      type: { id: 1013 }, direction: { id: 5550 }, availableClientSubscriptions: [] };
    const price = { id: fixtureId(32), cost: 200000, type: 'SERVICE', exerciseId: exercise.id };
    for (const mode of ['visit', 'used', 'lost', 'stale']) {
      const prior = mode === 'used' || mode === 'stale' ? [{ id: fixtureId(42), clientSubscriptionId: id,
        paymentType: 'SUBSCRIPTION', exercise: { ...exercise, id: fixtureId(43), direction: { id: 7610 },
          type: { id: 2349 }, timeFrom: '2030-01-08T10:00:00+03:00', timeTo: '2030-01-08T11:00:00+03:00' } }] : [];
      const ctx = { tenantKey, actorClientId: actor, startedAt: now, step: 'next', eventCategory: 'TOURNAMENT',
        target: { startsAt: exercise.timeFrom, durationMinutes: 90, stationId: exercise.studio.id, roomId: exercise.room.id },
        exerciseId: exercise.id, exercise, metadata: { [id]: identity }, catalog: { [product]: 'fixture' },
        requestedIds: [id], pending: [id], quotes: [], letoProofs: { [id]: proof }, basePriceMinor: price.cost,
        priceProductId: price.id, operations: [], activeBookings: [], bookings: prior,
        ruleProductIds: [product], subscriptions: { [id]: live } };
      const request = { _subscriptionPricePreview: ctx, _msgid: 'synthetic' };
      run(preview, request);
      run(evaluators[2], request);
      run(preview, request);
      const [quote] = ctx.quotes;
      assert.deepEqual([quote.status, quote.amountMinor, quote.discountPercent],
        prior.length ? ['AVAILABLE', 100000, 50] : ['AVAILABLE', 0, 100]);
      for (const [index, route] of booking.entries()) {
        const c = { actorClientId: actor, tenantKey, clientSubscriptionId: id, startedAt: now, caller: 'http',
          action: 'book', step: 'exercise', lk1ProductIdentity: { ...identity }, letoProof: proof, exerciseId: exercise.id,
          operationId: fixtureId(34), authHeader: 'Bearer synthetic', expectedTournamentDiscount: {
            basePriceMinor: price.cost, amountMinor: mode === 'stale' ? 0 : quote.amountMinor, productId: price.id,
            startsAt: exercise.timeFrom, durationMinutes: 90, discountPercent: mode === 'stale' ? 100 : quote.discountPercent } };
        const msg = { _subscriptionBooking: c, _msgid: 'synthetic', req: { headers: {}, method: 'POST', body: {} } };
        const update = { acknowledged: true, matchedCount: 1, modifiedCount: 1, upsertedCount: 0, upsertedId: null };
        const booked = { id: fixtureId(50), clientId: actor, exerciseId: exercise.id, exercise,
          ...(prior.length ? { paymentType: 'ON_PLACE' } : { paymentType: 'SUBSCRIPTION', clientSubscriptionId: id }) };
        let guard, accepted = false, writes = 0;
        for (let i = 0; i < 45; i++) {
          const selected = mode === 'lost' && accepted ? { ...live, availableDirections: live.availableDirections.slice(1) } : live;
          const responses = { exercise, lk1_money_owned_subscriptions: { ...page, content: [selected] }, lk1_event_tariff: [price],
            lk1_operation_find: [], active_bookings: empty, history_bookings: prior.length ? { ...page, content: prior } : empty,
            lk1_usage_operations: [], lk1_policy_decision: null, operation_insert: { acknowledged: true, insertedId: c.operationKey },
            lk1_free_cancel_booking_gate: [], lk1_daily_visit_claim: update, lk1_daily_visit_read: [guard],
            tournament_admission: { schemaVersion: 1, state: 'ADMITTED', actorClientId: actor, exerciseId: exercise.id,
              requestOperationId: c.operationId, clientSubscriptionId: id, operationId: fixtureId(38) },
            operation_preaccept: update, exercise_recheck: exercise, product_owned_recheck: { ...page, content: [selected] },
            leto_instances: page, leto_transaction: tx, tournament_dispatch_saved: update, booking_create: booked,
            operation_accept: update, confirmation_bookings: { ...page, content: [booked] }, operation_confirm: update,
            tournament_completion: { state: 'COMPLETED', requestOperationId: c.operationId, bookingId: booked.id } };
          const step = c.step;
          assert(Object.hasOwn(responses, step), step);
          if (step === 'operation_preaccept') accepted = true;
          if (step === 'lk1_daily_visit_claim') guard = { ...msg.payload[0], ...msg.payload[1].$setOnInsert };
          if (step === 'booking_create') {
            writes++;
            assert.equal(msg.payload.paymentType, booked.paymentType);
            assert.equal(msg.payload.clientSubscriptionId, booked.clientSubscriptionId);
          }
          Object.assign(msg, { statusCode: 200, payload: responses[step], responseUrl: msg.url });
          if (step === 'lk1_policy_decision') run(evaluators[index], msg);
          run(route, msg);
          if (c.step === step || ['tournament_abort_saved', 'lk1_tournament_payment_products'].includes(c.step)) break;
        }
        assert.equal(writes, ['stale', 'lost'].includes(mode) ? 0 : 1);
        assert.equal(!!guard, !prior.length);
        if (mode === 'visit') {
          assert.deepEqual([msg.payload.state, msg.payload.toPayMinor, msg.payload.subscriptionVisitCount], ['CONFIRMED', 0, 1]);
        } else if (mode === 'used') {
          assert.equal(c.step, 'lk1_tournament_payment_products');
          assert.equal(c.lk1.decision.subscriptionVisitCount, 0);
        } else if (mode === 'stale') assert.equal(msg.statusCode, 409);
        else if (index === 0) assert.equal(c.step, 'tournament_abort_saved');
        else assert.equal(msg.statusCode, 202);
      }
    }
  });
