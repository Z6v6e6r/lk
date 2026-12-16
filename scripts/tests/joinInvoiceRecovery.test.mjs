import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { runtime, prepareJoinRecovery, composeJoinRecovery } from '../prepare_join_invoice_recovery.mjs';

const live = process.env.JOIN_INVOICE_WORKSPACE;
const candidate = live && prepareJoinRecovery(live);
const execute = new Function('msg', 'global', 'node', 'flow', 'env', candidate?.gateway ?? `
const ctx=msg._subscriptionBooking, isObj=v=>v && typeof v==='object' && !Array.isArray(v);
const VIVA_API_BASE='https://api.vivacrm.ru', lk1GameCapacityJoin=c=>c.caller==='split' && c.managedAction==='JOIN_GAME';
const lk1Fingerprint=()=>msg.fingerprint, lk1MongoMatched=v=>v?.matchedCount;
const send=i=>Object.assign(Array(5).fill(null),{[i]:msg});
const prepareAdminGet=(ctx,step,path)=>{ctx.step=step; msg.method='GET';msg.url=VIVA_API_BASE+path;return send(0)};
const prepareMongoUpdate=(ctx,step,q,u)=>{ctx.step=step; msg.payload=[q,u];return send(3)};
const finishPending=(ctx,message,details)=>{msg.payload={message,details,state:'PENDING_CONFIRMATION'};return send(4)};
const lk1Finish=ctx=>{msg.payload={...ctx.lk1.checkout,state:'CONFIRMED'};return send(4)};
const lk1GameExpiredBookingPath=op=>'/api/v1/exercises/'+op.exerciseId+'/bookings';
const lk1GameEmptyPaymentList=x=>!x||x.length===0,lk1GameHasMoneyEvidence=x=>!!x.paid,lk1GameHasBookingSettlement=x=>!!x.settled;
const lk1ReconciledDraftReceipts=lk1GameEmptyPaymentList,lk1ReconciledTransaction=()=>({reason:'NOT_DUE'}),isNodeRedHttpsCheckout=()=>true;
${runtime}
return joinInvoiceStart(msg.payload[0]);`);
const page = (...content) => ({ number:0, last:true, totalPages:content.length ? 1 : 0, totalElements:content.length, content });
const ack = {acknowledged:true, matchedCount:1, modifiedCount:1, upsertedCount:0, upsertedId:null};
function fixture() {
  const operationId='lk-split-join-example', actorClientId=randomUUID(), exerciseId=randomUUID(),
    clientSubscriptionId=randomUUID(), bookingId=randomUUID(), studioId=randomUUID(), productId=randomUUID(),
    tenantKey='demo', category='open_game', id=randomUUID(), time=ms=>new Date(Date.now()+ms).toISOString();
  const identity={tenantKey,actorClientId,clientSubscriptionId}, action='JOIN_GAME';
  const ctx={...identity, exerciseId, category, operationId, managedAction:action, caller:'split',action:'book',
    step:'lk1_ingress_operation_find',lk1IngressReplay:true,studioId};
  const split={action:'join',operationId,clientId:actorClientId,exerciseId,clientSubscriptionId,gameId:'fixture'};
  const rule={productId:randomUUID()},target={category:'GAME',stationId:studioId,eventId:exerciseId,startsAt:time(86400000)};
  const fingerprint=JSON.stringify({...identity,action,rule,target});
  const lk1={fingerprint,rule,target,decision:{eligible:true,subscriptionVisitCount:0,benefit:{kind:'PERCENT_DISCOUNT',finalPriceMinor:122500}},
    transactionAttemptedAt:time(-10000),transactionIntent:{productId,actorClientId,studioId,bookingId,chargeMinor:122500,discountMinor:877500}};
  const op={...identity,exerciseId,operationId,category,bookingId,upstreamBookingId:bookingId,state:'CONFIRMED',lk1,
    _id:'lk1-product:'+JSON.stringify([tenantKey,actorClientId,operationId]),updatedAt:time(-12000)};
  const tx={id,status:'UNPAID',paymentMethod:'SMS',paymentStudio:{id:studioId},client:{id:actorClientId},
    paymentLegs:[{source:'CARD_ONLINE',amountKopecks:122500}],discount:877500,toPay:122500,createDate:time(-9000),paymentDueDate:time(600000),
    cardPaymentInfo:{status:'NEW',paymentUrl:'https://pay.vivacrm.ru/fixture'},
    products:[{cost:1000000,type:'SERVICE',count:1,id:productId,discount:877500,paymentBookingIds:[bookingId]}]};
  const row={id:bookingId,client:{id:actorClientId},paymentType:'ON_PLACE',detailedPaymentType:'ON_PLACE',
    isCancelled:false,amountDue:{state:'UNPAID',transactionIds:[id],paidKopecks:0}};
  const msg={_subscriptionBooking:ctx,_splitCtx:split,fingerprint}, warnings=[];
  const run=payload=>{
    msg.payload=payload;
    if(msg.method==='GET'){msg.responseUrl=msg.url;msg.statusCode=200;}
    const out=execute(msg,{get:k=>k==='vivacrm_access_token'?'synthetic':undefined},{warn:m=>warnings.push(m)}, {}, {get(){}});
    assert.ok(out);assert.ok(!out[2]);if(out[0])assert.equal(out[0].method,'GET');
    return out;
  };
  return {run,op,tx,row,ctx,msg,warnings};
}
function pending(out) {
  assert.equal(out[4]?.payload.state,'PENDING_CONFIRMATION');
  assert.equal(out[4].payload.paymentUrl,undefined);
  assert.ok(!out[0]&&!out[3]);
}
test('recover only one exact open invoice, check seat last and wait for majority CAS',()=>{
  for (const known of [true,false]) {
    const {op,run,tx,row}=fixture();
    if(known) op.lk1.transactionId=tx.id;
    assert.ok(run([op])[0]);
    assert.ok(run(page(tx))[0]);
    assert.ok(run(tx)[0]);
    const [where,update,opts]=run(page(row))[3].payload;
    assert.equal(where.state,'CONFIRMED');assert.deepEqual(where.lk1,op.lk1);
    assert.equal(where.bookingId,row.id);
    assert.equal(update.$set['lk1.transactionId'],tx.id);
    if(live)assert.equal(opts.writeConcern.w,'majority');
    const result=run(ack)[4].payload;
    assert.equal(result.paymentUrl,tx.cardPaymentInfo.paymentUrl);assert.equal(result.toPayMinor,122500);
  }
});
test('unknown, incomplete, duplicate, foreign or already settled invoices give no checkout',()=>{
  for(const change of [
    ()=>page(), f=>page(f.tx,{...f.tx,id:randomUUID()}), f=>({...page(f.tx),last:false}),
    f=>page({...f.tx,client:{id:randomUUID()}}), f=>page({...f.tx,toPay:1}),
    f=>page({...f.tx,status:'PAID'}), f=>page({...f.tx,paymentDueDate:new Date(0).toISOString()}),
    f=>page({...f.tx,cardPaymentInfo:null}),f=>page({...f.tx,paymentInfo:{status:'PAID'}}),
    f=>page({...f.tx,paymentLegs:[{source:'CARD_ONLINE',amountKopecks:1}]}),
    f=>page({...f.tx,cardPaymentInfo:{status:'REJECTED'}}), f=>page({...f.tx,paymentStudio:{id:randomUUID()}}),
    f=>page({...f.tx,products:[{...f.tx.products[0],paymentBookingIds:[randomUUID()]}]}),
  ]) {const f=fixture();f.run([f.op]);pending(f.run(change(f)));}
});
test('refuse unsafe URL, cancelled or settled booking, stale completion and lost CAS',()=>{
  for(const mode of ['url','cancel','actor','paid','other','cas','drift']) {
    const f=fixture();f.run([f.op]);f.run(page(f.tx));
    if(mode==='url') {f.tx.cardPaymentInfo.paymentUrl='https://other.invalid/';pending(f.run(f.tx));continue;}
    f.run(f.tx);
    if(mode==='cancel') f.row.isCancelled=true;
    if(mode==='actor') f.row.client.id=randomUUID();
    if(mode==='paid') f.row.amountDue.paidKopecks=1;
    if(mode==='other') f.row.amountDue.transactionIds=[randomUUID()];
    if(mode==='drift') f.ctx.actorClientId=randomUUID();
    if(mode==='cas'){f.run(page(f.row));pending(f.run({...ack,matchedCount:0,modifiedCount:0}));}
    else pending(f.run(page(f.row)));
  }
});
test('reject foreign and changed operation intent',()=>{
  for(const mode of ['other','amount','booking','known']) {
    const f=fixture();
    if(mode==='other')f.op.actorClientId=randomUUID();
    if(mode==='amount')f.op.lk1.transactionIntent.chargeMinor=1;
    if(mode==='booking')f.op.lk1.transactionIntent.bookingId=randomUUID();
    if(mode==='known'){f.op.lk1.transactionId=randomUUID();f.run([f.op]);pending(f.run(page(f.tx)));}
    else pending(f.run([f.op]));
  }
});
test('pinned composition refuses drift',()=>assert.throws(()=>composeJoinRecovery(Buffer.from('[]')),/drift/));
test('live gateway logs bounded failure only', {skip:!live}, ()=>{
  const f=fixture();f.ctx.step='lk1_transaction_create';f.ctx.lk1=f.op.lk1;f.msg.statusCode=409;
  pending(f.run({code:'CONFLICT',message:'private'}));
  assert.deepEqual(JSON.parse(f.warnings.at(-1)),{event:'JOIN_INVOICE_CREATE_UNVERIFIED',status:409,code:'CONFLICT'});
});

test('refuse contradictory evidence on the seat even with a valid bill',()=>{
  for (const patch of [{freeVisitId:randomUUID()},{paymentMethod:'SUBSCRIPTION'},{bookingStatus:'CANCELLED'},{bookingId:randomUUID()},{transactionStatus:'PAID'},
    {amountDue:{state:'UNPAID',paidKopecks:0,transactionIds:[]}}, {paymentInfo:{status:'PAID'}}]) {
    const f=fixture();f.run([f.op]);f.run(page(f.tx));f.run(f.tx);
    pending(f.run(page({...f.row,...patch})));
  }
});
test('recovered checkout replays require fresh paid-state and ownership checks, without rewriting', {skip:!live}, ()=>{
  const f=fixture();f.op.lk1.transactionId=f.tx.id;
  f.op.lk1.checkout={recovered:true,transactionId:f.tx.id,paymentUrl:f.tx.cardPaymentInfo.paymentUrl,toPayMinor:f.tx.toPay};
  f.run([f.op]);f.run(page(f.tx));f.run(f.tx);
  assert.ok(f.run(page(f.row))[1]);pending(f.run([{...f.op,state:'RELEASED'}]));
});

test('confirmed booking without a bill remains pending through the deployed response mapper', { skip: !live }, () => {
  const graph=JSON.parse(candidate.candidateBytes);
  const body=id=>new Function('msg','global','node','flow','env',graph.find(n=>n.id===id).func);
  const finalize=body('lk_subscription_booking_finalize_20260804');
  const globals={get(){}, set(){}};
  const f=fixture();f.run([f.op]);
  const out=finalize(f.run(page())[4], globals, {}, {}, {})[1];
  assert.equal(out.statusCode,202);
  assert.equal(out.payload.details.code,'JOIN_INVOICE_NOT_FOUND');
  assert.equal(out.payload.state,'PENDING_CONFIRMATION');
  assert.equal(out.payload.paymentUrl,undefined);
  const g=fixture();g.run([g.op]);g.run(page(g.tx));g.run(g.tx);g.run(page(g.row));
  const response=finalize(g.run(ack)[4], globals, {}, {}, {})[1];
  assert.equal(response.payload.settlementState,'PAYMENT_REQUIRED');
  assert.equal(response.payload.paymentUrl,g.tx.cardPaymentInfo.paymentUrl);
  assert.equal(response.payload.toPayMinor,g.tx.toPay);
  assert.equal(response.payload.paid,false);
});
