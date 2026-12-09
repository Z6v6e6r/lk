import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { storefrontClosureAck, storefrontClosurePrefix } from '../patch_direct_checkout_recovery.mjs';

const id = '00000000-0000-4000-8000-000000000022';
const clientId = '00000000-0000-4000-8000-000000000033';
const otherId = '00000000-0000-4000-8000-000000000044';
const phone = '+'+'7'+'9000000000';
const resident = '4037a3a3-e551-4f9a-a9db-1410e46b8635';
const friendship = 'b2e6a9d4-53b5-4f79-87ec-3fb076381e9b';
const ref = 'zero-' + otherId;
const link = 'https://pay.vivacrm.ru/synthetic-invoice';
const amount = 79000;
const purchasedAt = new Date(Date.now() - 3_600_000).toISOString();
const future = () => new Date(Date.now() + 60_000).toISOString();
const past = () => new Date(Date.now() - 60_000).toISOString();
const stages = Object.fromEntries(['prepare','resolve','router'].map(name =>
  [name,new Function('msg','env','Buffer','context','global',storefrontClosurePrefix(name))]));
const writeAck = new Function('msg','env','Buffer','context',storefrontClosureAck());
const archiveAck = new Function('msg',fs.readFileSync(new URL('../nodered_direct_checkout_recovery_nodes/orbit_archive_ack.js',import.meta.url),'utf8'));

function invoice(productId, paymentDueDate = future(), expired = false) {
  return { id,status:'UNPAID',client:{id:clientId,phone},
    products:[{id:productId,type:'SUBSCRIPTION',count:1,cost:amount+1000,discount:1000}],
    sum:amount+1000,discount:1000,toPay:amount,deposit:0,createDate:purchasedAt,paymentDueDate,
    processingStatus:null,possibleDoublePayment:false,receiptPending:false,paymentMethod:'WIDGET',transactionFormat:'SUBSCRIPTION',
    paymentLegs:[{source:'CARD_ONLINE',amountKopecks:amount}],purchasedServices:[],receipts:[],executedSurcharges:[],paidByOtherSaleBookingIds:[],transactionRefunds:[],
    cardPaymentInfo:{paymentId:'test-provider-invoice',paymentUrl:link,status:expired?'REJECTED':'NEW',
      declineOutcome:expired?'EXPIRED':null,declineReason:expired?'OTHER':null,declineMessage:null} };
}
function managedRow(expiresAt) {
  return {_id:'synthetic-managed-sale',counterKey:'friendship',inventoryId:'synthetic-inventory',productId:friendship,
    transactionId:id,paymentRef:ref,clientId,clientPhone:phone,toPayMinor:amount,amountMinor:amount,providerProductCostMinor:amount+1000,discountMinor:1000,expiresAt,paymentUrl:link,
    status:'PAYMENT_PENDING',updatedAt:purchasedAt };
}
function stand(flags = {}, monthlyBinding) {
  const values = {LK1_SUB_HAB_CHECKOUT_RECOVERY:'true',LK1_SUB_HAB_CHECKOUT_CLOSURE:'true',LK1_VIVA_SUBSCRIPTION_LINK_CANCEL:'true',
    VIVA_SERVICE_USERNAME:'fixture-user',VIVA_SERVICE_PASSWORD:'fixture-password',...flags};
  const env = { get: key => values[key] };
  const ctx = { get: () => undefined, set: () => {} };
  const global = {get:key => key === 'monthly_friendship_custody_binding' ? monthlyBinding : undefined};
  const run = (kind,msg) => stages[kind](msg,env,Buffer,ctx,global);
  const acknowledge = (msg,payload) => writeAck({ ...msg,payload },env,Buffer,ctx);
  const reply = (msg,payload,statusCode=200) => ({...msg,payload,statusCode,responseUrl:msg.url});
  const prepare = (productId, action, paymentRef, other = {}) => run('prepare',{
    req:{headers:{authorization:'Bearer '+'a'.repeat(32)}},res:{},
    payload:{directCheckoutRecoveryVersion:5,transactionId:id,productId,amountMinor:amount,
      ...(paymentRef ? {paymentRef} : {}),action,...other},
  });
  const start = (productId,action,rows = [],paymentRef,actor=clientId) => {
    const [prepared] = prepare(productId,action,paymentRef);
    const [profile] = run('resolve',{...prepared,payload:rows});
    assert.equal(profile.method,'GET');
    const [token] = run('router',reply(profile,{id:actor,phone}));
    const [read] = run('router',reply(token,{access_token:'s'.repeat(32)}));
    assert.equal(read.method,'GET');
    return read;
  };
  return {run,acknowledge,reply,prepare,start};
}
const inserted = _id => ({acknowledged:true,upsertedId:_id,upsertedCount:1,matchedCount:0,modifiedCount:0});
const updated = {acknowledged:true,upsertedId:null,upsertedCount:0,matchedCount:1,modifiedCount:1};

test('isolated provider fixture requires one durable claim, then an exact terminal readback after /expire', () => {
  const f = stand();
  const original = invoice(resident);
  const look = f.start(resident,'cancel');
  const first = f.run('router',f.reply(look,original));
  assert.equal(first[0],null);
  const write = first[6];
  const [identity,mutation,options] = write.payload;
  assert.equal(options.writeConcern.w,'majority');
  assert.equal(mutation.$setOnInsert._id,identity._id);
  assert.doesNotMatch(JSON.stringify(write.payload), /Bearer|test-provider-invoice|pay\.vivacrm|9000000000/);
  assert.equal(f.acknowledge(write,{acknowledged:false})[0],null);
  assert.equal(f.acknowledge(write,{...updated,modifiedCount:0})[0],null);
  const [expire] = f.acknowledge(write,inserted(identity._id));
  assert.equal(expire.method,'POST');
  assert.equal(expire.url,look.url+'/expire');
  const [readback] = f.run('router',{...expire,error:{code:'ETIMEDOUT'}});
  assert.equal(readback.method,'GET');
  assert.equal(readback.url,look.url);
  const stillActive = f.run('router',f.reply(readback,original));
  assert.equal(stillActive[2].payload.checkoutCancellationPending.version,5);
  assert.equal(stillActive[6],undefined);
  for(const unsafe of [
    t=>{t.status='PAID';}, t=>{t.cardPaymentInfo.paymentId='other';},
    t=>{t.paymentDueDate=new Date(Date.parse(t.paymentDueDate)+1000).toISOString();},
    t=>{t.client.id=otherId;}, t=>{t.processingStatus='PROCESSING';},
  ]) {
    const changed=invoice(resident,original.paymentDueDate,true);
    unsafe(changed);
    const denied=f.run('router',f.reply(readback,changed));
    assert.equal(denied[2].statusCode,409);
    assert.equal(denied[5],undefined);
  }
  const exact=invoice(resident,original.paymentDueDate,true);
  const archive=f.run('router',f.reply(readback,exact))[5];
  assert.ok(archive);
  assert.equal(archiveAck({...archive,payload:{acknowledged:false}}).statusCode,503);
  const proof=archiveAck({...archive,payload:inserted(id)});
  assert.equal(proof.payload.checkoutClosure.archived,true);
  assert.equal(proof.payload.checkoutClosure.amountMinor,amount);
  const restart=f.start(resident,'resume',[mutation.$setOnInsert]);
  assert.equal(f.run('router',f.reply(restart,original))[2].payload.checkoutCancellationPending.version,5);
  assert.ok(f.run('router',f.reply(restart,exact))[5]);
  assert.equal(f.run('router',f.reply(f.start(resident,'status'),exact))[2].statusCode,409);
});

test('isolated monthly checkout releases the exact legacy reserve only after CAS acknowledgement', () => {
  const f = stand();
  const expiredAt=past();
  const tx={...invoice(friendship,expiredAt,true),paymentMethod:'SMS'};
  const row={...managedRow(expiredAt),clientId:null,hubLk1Sale:null};
  const read=f.start(friendship,'status',[row],ref);
  const result=f.run('router',f.reply(read,tx));
  assert.equal(result[0],null);
  assert.equal(result[2],null);
  const [query,update,options]=result[6].payload;
  assert.equal(query._id,row._id);
  assert.deepEqual(query.$expr.$eq,['$$ROOT',{$literal:row}]);
  assert.equal(options.writeConcern.w,'majority');
  assert.equal(update.$set.status,'FAILED');
  assert.equal(update.$set.paymentUrl,null);
  assert.equal(update.$set.checkoutReset.version,1);
  assert.equal(f.acknowledge(result[6],{...updated,matchedCount:0,modifiedCount:0})[1].statusCode,409);
  const [,response]=f.acknowledge(result[6],updated);
  assert.equal(response.payload.checkoutClosure.reservationReleased,true);
  assert.equal(response.payload.checkoutClosure.paymentRef,ref);
  assert.equal(response.payload.checkoutClosure.amountMinor,amount);
  const replay=f.start(friendship,'status',[{...row,...update.$set}],ref);
  const confirmed=f.run('router',f.reply(replay,tx));
  assert.equal(confirmed[2].payload.checkoutClosure.reservationReleased,true);
  assert.equal(confirmed[6],undefined);
  const staleDeadline=future();
  const closedRow={...row,...update.$set,expiresAt:staleDeadline};
  for (const action of ['cancel','resume']) {
    const stale=f.start(friendship,action,[closedRow],ref);
    const denied=f.run('router',f.reply(stale,invoice(friendship,staleDeadline)));
    assert.equal(denied[2].statusCode,409);
    assert.equal(denied[6],undefined);
  }
  assert.equal(f.run('router',f.reply(read,invoice(friendship,expiredAt)))[2].statusCode,409);
  assert.equal(f.run('router',f.reply(read,{...tx,createDate:new Date(Date.now()-120000).toISOString()}))[2].statusCode,409);
  const currentRow=managedRow(future());
  for (const paymentMethod of ['SMS','CARD']) {
    const currentInvoice={...invoice(friendship,currentRow.expiresAt),paymentMethod};
    const active=f.start(friendship,'cancel',[currentRow],ref);
    const unavailable=f.run('router',f.reply(active,currentInvoice));
    assert.equal(unavailable[6],undefined);
    assert.equal(unavailable[2].payload.checkoutCancellationUnavailable.paymentRef,ref);
    const resume=f.start(friendship,'resume',[currentRow],ref);
    assert.equal(f.run('router',f.reply(resume,currentInvoice))[2].payload.directCheckoutActive.paymentUrl,link);
  }
  const widget=f.start(friendship,'cancel',[currentRow],ref);
  assert.ok(f.run('router',f.reply(widget,invoice(friendship,currentRow.expiresAt)))[6]);
  assert.equal(f.run('router',f.reply(read,{...tx,status:'PAID'}))[2].statusCode,409);
  assert.equal(f.run('router',f.reply(f.start(friendship,'status',[row],ref,otherId),tx))[2].statusCode,409);
  for (const otherRow of [{...row,monthlyCustody:{}},{...row,hubLk1Sale:{legacy:false}},{...row,status:'PAID'},{...row,toPayMinor:5}]) {
    const [prepared]=f.prepare(friendship,'status',ref);
    assert.equal(f.run('resolve',{...prepared,payload:[otherRow]})[1].statusCode,404);
  }
});

test('feature controls reject the provider command before any I/O and leave status available', () => {
  const f=stand({LK1_VIVA_SUBSCRIPTION_LINK_CANCEL:'false'});
  assert.equal(f.prepare(resident,'cancel')[1].statusCode,400);
  assert.ok(f.prepare(resident,'status')[0]);
  assert.equal(f.prepare(friendship,'status')[1].statusCode,400);
  assert.equal(f.prepare(resident,'status',ref)[1].statusCode,400);
  assert.equal(stand({LK1_SUB_HAB_CHECKOUT_CLOSURE:'false'}).prepare(resident,'status')[1].statusCode,400);
});

test('with early cancellation disabled, explicit resume reads the bound monthly aggregate and exact active invoice', () => {
  const binding = {version:1,enabled:false,tenantId:'test-tenant',inventoryId:'synthetic-inventory'};
  const ledgerId = 'monthly-friendship:test-tenant:synthetic-inventory';
  const f = stand({LK1_VIVA_SUBSCRIPTION_LINK_CANCEL:'false'},binding);
  const active = invoice(friendship);
  const operation = {state:'PAYMENT_PENDING',generation:1,transactionId:id,paidAt:null,confirmedAt:null,subscriptionId:null,
    expiresAt:active.paymentDueDate,paymentUrl:link,request:{paymentRef:ref,productId:friendship,amountMinor:amount,
      tenant_id:binding.tenantId,inventoryId:binding.inventoryId,counterKey:'friendship',
      clientId,clientPhone:phone,providerProductCostMinor:amount+1000,discountMinor:1000,providerPayload:{paymentMethod:'WIDGET'}}};
  const ledger = {_id:ledgerId,documentType:'MONTHLY_FRIENDSHIP_CUSTODY_V1',schemaVersion:1,counterKey:'friendship',
    tenant_id:binding.tenantId,inventoryId:binding.inventoryId,operations:[operation]};
  const projection = {...managedRow(active.paymentDueDate), monthlyCustody:{version:1,ledgerId}};
  delete projection.toPayMinor;
  const [prepared] = f.prepare(friendship,'resume',ref);
  assert.deepEqual(prepared.query.$or.at(-1),{_id:ledgerId,documentType:ledger.documentType,
    operations:{$elemMatch:{$or:[{'request.paymentRef':ref},{transactionId:id}]}}});
  const read = f.start(friendship,'resume',[projection,ledger],ref);
  const result = f.run('router',f.reply(read,active));
  assert.equal(result[2].payload.directCheckoutActive.paymentUrl,link);
  assert.equal(result[2].payload.directCheckoutActive.paymentRef,ref);
  assert.ok(result.every((item,index) => index === 2 || !item));
  const wrongOwner = f.start(friendship,'resume',[ledger],ref,otherId);
  const expired = {...active,cardPaymentInfo:{...active.cardPaymentInfo,status:'REJECTED',declineOutcome:'EXPIRED',declineReason:'OTHER'}};
  for (const [request,transaction] of [[wrongOwner,active],[read,expired],[read,{...active,status:'PAID'}],
    [read,{...active,paymentMethod:'SMS'}],[read,{...active,cardPaymentInfo:{...active.cardPaymentInfo,paymentUrl:link+'-changed'}}]]) {
    const denied = f.run('router',f.reply(request,transaction));
    assert.equal(denied[2].statusCode,409);
    assert.ok(denied.every((item,index) => index === 2 || !item));
  }
  for (const rows of [[projection],
    [{...ledger,operations:[{...operation,transactionId:otherId}]}],
    [{...ledger,operations:[{...operation,request:{...operation.request,paymentRef:'zero-'+id}}]}],
    [{...ledger,operations:[{...operation,state:'CLOSED_UNPAID'}]}],
    [ledger,{...projection,monthlyCustody:{version:1,ledgerId:'other-ledger'}}],
    [ledger,{_id:'storefront-viva-close:'+id}]]) {
    assert.equal(f.run('resolve',{...prepared,payload:rows})[1].statusCode,404);
  }
  assert.equal(f.prepare(friendship,'status',ref)[0].query.$or.some(query => query._id === ledgerId),false);
  assert.equal(f.prepare(friendship,'cancel',ref)[1].statusCode,400);
});

const mongoUrl = process.env.LK_STOREFRONT_CLOSURE_TEST_MONGO_URI;
if (process.env.GITHUB_ACTIONS === 'true' && mongoUrl !== 'mongodb://127.0.0.1:27017') throw Error('Checkout closure requires existing CI Mongo fixture');
if (mongoUrl && !/^mongodb:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(mongoUrl)) throw Error('Use an isolated loopback Mongo fixture');

test('disposable Mongo: exact stale sale loses CAS, hold releases once, concurrent claims dispatch once', {skip:!mongoUrl}, async t => {
  const { MongoClient,ObjectId } = await import('mongodb');
  const { randomUUID } = await import('node:crypto');
  const client = new MongoClient(mongoUrl,{directConnection:true,serverSelectionTimeoutMS:5000});
  await client.connect();
  const db = client.db('storefront_closure_fixture_'+randomUUID().replaceAll('-',''));
  t.after(async()=>{try{await db.dropDatabase();}finally{await client.close();}});
  const sales=db.collection('isolated_sales');
  const f=stand(), expiresAt=past();
  const legacy={...managedRow(expiresAt),_id:new ObjectId(),clientId:null,hubLk1Sale:null};
  await sales.insertOne(legacy);
  const saved=await sales.findOne({_id:legacy._id});
  const provider=invoice(friendship,expiresAt,true);
  const stale=f.run('router',f.reply(f.start(friendship,'status',[saved],ref),provider))[6];
  await sales.updateOne({_id:legacy._id},{$set:{status:'PAID',paidAt:new Date().toISOString()}});
  assert.equal((await sales.updateOne(...stale.payload)).matchedCount,0);
  assert.equal((await sales.findOne({_id:legacy._id})).status,'PAID');
  const next={...legacy,_id:new ObjectId()};
  await sales.insertOne(next);
  const fresh=f.run('router',f.reply(f.start(friendship,'status',[await sales.findOne({_id:next._id})],ref),provider))[6];
  const releases=await Promise.all([sales.updateOne(...fresh.payload),sales.updateOne(...fresh.payload)]);
  assert.equal(releases.reduce((count,row)=>count+row.modifiedCount,0),1);
  const result=await sales.findOne({_id:next._id});
  assert.equal(result.status,'FAILED');
  assert.equal(result.paymentUrl,null);

  const active=invoice(resident);
  const claim=f.run('router',f.reply(f.start(resident,'cancel'),active))[6];
  const receipts=await Promise.allSettled(Array.from({length:4},()=>sales.updateOne(...claim.payload)));
  let dispatches=0;
  for(const receipt of receipts) {
    if(receipt.status==='rejected') {assert.equal(receipt.reason.code,11000);continue;}
    if(f.acknowledge(claim,receipt.value)[0]) dispatches++;
  }
  assert.equal(dispatches,1);
});
