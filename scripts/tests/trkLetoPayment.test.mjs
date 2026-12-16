import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { letoPayment } from '../lib/trkLetoPayment.mjs';
import { preparePaid, preview } from '../prepare_trk_leto_paid.mjs';
import { booking, product } from '../prepare_trk_leto.mjs';

const api = letoPayment();
const fixtureId = n => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
const actor = fixtureId(1), id = fixtureId(2), transaction = fixtureId(3), seller = 'c10a9972-c8dd-43c3-beaa-b1672856ad9f';
const tenantKey = 'iSkq6G';
const identity = { actorClientId:actor, tenantKey, subscriptionId:id, productId:product, name:'fixture' };
const now = Date.parse('2030-01-03T11:00:00Z');
const receipt = { id:fixtureId(4), type:'SUBSCRIPTION_SELL', status:'done', total:680000,
  fiscalDocumentAttribute:123, fnNumber:'123', fiscalDocumentNumber:1 };
const right = { subscriptionId:id, product:{id:product}, paymentMethod:'WIDGET', transactionId:transaction, receipts:[receipt],
  cost:680000, status:'ACTIVE', activationDate:'2030-01-02T09:00:00', expirationDate:'2030-01-31', variant:'BY_VISITS',
  visitsTotal:30, visitsLeft:27, appliesTo:'BOOKING', hasStudioLimitation:false };
const page = { number:0, totalPages:1, totalElements:1, last:true, content:[right] };
const tx = { id:transaction, client:{id:actor}, organization:{id:seller}, status:'PAID', paymentMethod:'WIDGET',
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
  for (const diff of [{status:'UNPAID'},{paid:false},{isPaid:false},{refundDate:'2030-01-03'},{transactionUuid:fixtureId(9)},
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
