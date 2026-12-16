import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { letoPayment } from '../lib/trkLetoPayment.mjs';
import { preparePaid, preview } from '../prepare_trk_leto_paid.mjs';
import { booking, product } from '../prepare_trk_leto.mjs';

const api = letoPayment();
const fixtureId = n => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
const actor = fixtureId(1), id = fixtureId(2), transaction = fixtureId(3), seller = 'a905ae22-981e-4fdc-8d70-1232c9647d63';
const studio = '1ea77cbf-bc36-49a1-96d6-f35c216a409b';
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
    {visitsLeft:0},{isFrozen:true},{holdUntil:'2030-01-05'},{expirationDate:'2030-01-01'},{activationDate:'2030-02-01'},
    {transactionId:null},{purchaseTransactionId:fixtureId(9)},{paymentMethod:'NO_PAYMENT'},{cost:0},{refundSum:1},
    {refundedAt:'2030-01-02'},{receipts:[]},{receipts:[{...receipt,organizationId:fixtureId(9)}]},
    {receipts:[{...receipt,transactionId:fixtureId(9)}]},{hasStudioLimitation:true},{productId:fixtureId(8)},{product:{id:fixtureId(9)}}]) {
    assert.equal(api.instance(identity,id,{...page,content:[{...right,...diff}]},now),null);
  }
});
test('Fail closed on payment, receipt, seller or response provenance drift',()=>{
  const link=api.instance(identity,id,page,now);
  const badReceipt=diff=>({receipts:[{...receipt,...diff}]});
  const badLine=diff=>({products:[{...tx.products[0],...diff}]});
  for (const diff of [{organization:{id:fixtureId(87)}},{paymentStudio:null},{paymentStudio:{id:fixtureId(8)}},
    {paymentStudioId:fixtureId(9)},{paymentStudio:{id:studio,organizationId:fixtureId(8)}},
    badReceipt({organizationId:undefined,paymentOrganizationId:seller}),badReceipt({merchantOrganizationId:fixtureId(9)}),badReceipt({organizationId:undefined}),badReceipt({organization:{id:fixtureId(9)}}),badReceipt({fnNumber:null}),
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
    badReceipt({type:'SUBSCRIPTION_REFUND'}),badReceipt({fnNumber:null}),badReceipt({organizationId:fixtureId(9)}),
    badLine({refunded:true}),badLine({id:fixtureId(8)}),badLine({count:2}),badLine({cost:0}),badLine({discount:1}),
    {products:[...tx.products,...tx.products]}]) assert.equal(api.confirm(identity,id,link,{...tx,...diff},now+1),null);
  const path=api.paymentPath(transaction), url='https://api.vivacrm.ru'+path;
  const reply={payload:tx,url,responseUrl:url,method:'GET',statusCode:200};
  assert(api.response(reply,path));
  for (const diff of [{responseUrl:'https://example.invalid'},{redirectList:[{}]},{method:'POST'},{statusCode:500},{error:{}}])
    assert(!api.response({...reply,...diff},path));
});

test('Private full routers use two server GETs, ignore forged identity, and keep the sales hold',
  {skip:!process.env.TRK_LETO_SOURCE},()=>{
    const raw=fs.readFileSync(process.env.TRK_LETO_SOURCE);
    const { candidateBytes,contract }=preparePaid(raw);
    assert.equal(contract.allowedChanges.length,3);
    const nodes=new Map(JSON.parse(candidateBytes).map(n=>[n.id,n]));
    const globals={get:k=>k==='vivacrm_access_token'?'synthetic':k==='vivacrm_token_expires_at'?now+900000:undefined,set:()=>{}};
    const node={warn:()=>{},error:()=>{},status:()=>{},send:()=>assert.fail()};
    class Clock extends Date { static now(){return now;} }
    for (const name of [...booking,preview]) {
      const isPreview=name===preview;
      const source=nodes.get(name).func;
      assert(source.includes('const letoBenefitsEnabled = false;'));
      const run=new Function('msg','node','global','env','flow','context','Date',source);
      for(const scenario of ['paid','forged','refund','redirect','missing','other']) {
        const sku=scenario==='other'?fixtureId(6):product;
        const selected={...identity,productId:sku};
        const ctx={actorClientId:actor,tenantKey,clientSubscriptionId:id,startedAt:now,caller:'http',action:'book',
          step:isPreview?'metadata':'lk1_profile_continue',lk1ProductIdentity:selected,
          subscriptions:{[id]:{subscriptionId:id,productId:sku,status:'ACTIVE'}},target:{},requestedIds:[id],letoProofs:{},letoChecked:false};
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
const session = {get:k=>k.endsWith('_at') ? Date.now()+60000 : 'fixture'.repeat(5)};
const location = {id:studio,organization:{id:seller}};
const organization = {id:seller,currency:'RUB',receiptsEnabled:true,acquiringTillEnabled:true,
  onlinePaymentEnabled:true,terminal:{acquiring:'TINKOFF'}};
const terms = {id:product,cost:680000,visits:30,activationDays:0,validityDays:30,validityMonths:null,
  freezingDays:0,renewalAvailable:false,variant:'BY_VISITS',appliesTo:'BOOKING',hasStudioLimitation:false,
  hasDirectionLimitation:true,hasTypeLimitation:true,hasDayLimitation:false,hasDayTimeLimitation:false,
  hasTimeRangeLimitation:false,timeLimitation:'NONE',availableDirections:[4588,7291,7608,7610].map(id=>({id})),
  availableTypes:[839,1613,2349].map(id=>({id}))};
const empty = {last:true,number:0,content:[],totalElements:0};
const origin = 'https://padlhub.ru';
const invoice = {id:transaction,toPay:680000,paid:false,paymentUrl:'https://pay.vivacrm.ru/fixture'};
function purchase(changes={},enabled=true,body={}) {
  let msg={req:{method:'POST',headers:{origin,authorization:'Bearer '+'fixture'.repeat(5)}},
    payload:{amountMinor:680000,returnUrl:origin+'/trk-leto?phCheckoutReturn=trk-leto',...body}};
  const calls=[];
  const samples={profile:user,product:terms,adminProduct:{...terms,showToUser:true},location,seller:organization,rights:empty,orders:empty,created:invoice,
    saved:{acknowledged:true,matchedCount:1,modifiedCount:1},
    verify:{...tx,createDate:new Date(Date.now()-10000).toISOString(),paymentDate:null,status:'UNPAID',receipts:[],paymentDueDate:new Date(Date.now()+300000).toISOString(),
      cardPaymentInfo:{status:'NEW',paymentUrl:invoice.paymentUrl}}};
  for(let i=0;i<13;i++){
    const out=letoCheckout(msg,session,crypto,url,api,enabled);
    assert.equal(out.filter(Boolean).length,1);
    if(out[4]) return {calls,response:out[4]};
    assert(!out[1]);
    msg=out.find(Boolean);
    const phase=msg._letoOrder.phase;
    if(out[0]){
      assert.equal(msg.followRedirects,false);
      assert.equal(msg.method,phase==='created'?'POST':'GET');
      if(msg.method==='POST') calls.push([msg.url,msg.payload]);
      msg.statusCode=200;msg.responseUrl=msg.url;
    }
    const sample=phase==='claimed'?{acknowledged:true,insertedId:msg.payload[0]._id}:samples[phase];
    assert(sample);
    msg.payload={...sample,...changes[phase]};
    if(changes.interrupt===phase) msg.error={message:'timeout'};
  }
  assert.fail('Unexpected retry');
}

test('Closed checkout does no work. Only an authenticated Piter WIDGET order can release the exact bank URL',()=>{
  const closed=purchase({},false);
  assert.equal(closed.response.payload.providerAttempted,false);
  assert.equal(closed.calls.length,0);
  const success=purchase();
  assert.equal(success.response.payload.paymentUrl,invoice.paymentUrl);
  assert.equal(success.calls.length,1);
  const [[path,request]]=success.calls;
  assert.equal(path,'https://api.vivacrm.ru/api/v1/transactions');
  assert.equal(request.studioId,studio);
  assert.equal(request.paymentMethod,'WIDGET');
  assert.equal(request.clientId,actor);
  assert.deepEqual(request.products,[{type:'SUBSCRIPTION',id:product,count:1}]);
  for(const body of [{studioId:fixtureId(9)},{promoCode:'x'},{paymentMethod:'SMS'},{amountMinor:1},
    {returnUrl:'https://other.invalid/trk-leto?phCheckoutReturn=trk-leto'}]) assert.equal(purchase({},true,body).calls.length,0);
  for(const diff of [{adminProduct:{showToUser:false}},{location:{organization:{id:fixtureId(8)}}},{seller:{acquiringTillEnabled:false}},
    {product:{hasStudioLimitation:true}},{profile:{clientId:fixtureId(9)}},{claimed:{acknowledged:false}},
    {orders:{totalElements:1}},{rights:{content:[right],totalElements:1}},
    {rights:{content:[{product:{uuid:product}}],totalElements:1}}]){
    assert.equal(purchase(diff).calls.length,0);
  }
  for(const diff of [{verify:{isPaid:true}},{verify:{isRefunded:true}},{verify:{receipts:[receipt]}},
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
