import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import * as url from 'node:url';
import { composeRaBoostCheckout, upgradeRaBoostCheckout, RA_BOOST_PURCHASE_PATH, raBoostCheckoutSource } from '../patch_nodered_ra_boost_checkout.mjs';

const sku = 'aa5f492e-17d1-4f02-be28-16dad1660f84';
const actor = '00000000-0000-4000-8000-000000000001';
const rightId = '00000000-0000-4000-8000-000000000002';
const priorOrder = '00000000-0000-4000-8000-000000000003';
const orderId = '00000000-0000-4000-8000-000000000004';
const bank = 'https://pay.vivacrm.ru/fixture';
const testCredential = crypto.randomBytes(20).toString('hex');
const testPhone = '7' + '0'.repeat(9) + '1';
const site = 'https://padlhub.ru';
const basePrice = 880000;
const productLine = { id:sku, type:'SUBSCRIPTION', count:1 };
const catalog = {
  id:sku, cost:basePrice, discountPrice:basePrice, visits:7, validityDays:7, validityMonths:null,
  activationDays:1, freezingDays:0, hasStudioLimitation:false, hasDayLimitation:false,
  hasDayTimeLimitation:false, hasTimeRangeLimitation:false, hasDirectionLimitation:true, hasTypeLimitation:true,
  availableDirections:[2617,2680,2744,3070,3284,3685,3686,3687,3935,4588,4790,5278,5280,5502,5503,5504,5505,5506,5507,5549,5550,5551,6181,6306,6326,6859,6977,7291,7692,7694].map(id=>({id})),
  availableTypes:[605,839,847,1013,1613,2349].map(id=>({id})),
};
const elapsed = () => new Date(Date.now() - 86400000 * 2).toISOString();
const future = () => new Date(Date.now() + 86400000 * 2).toISOString();
const moscowDay = (delta) => new Date(Date.now() + 10800000 + delta * 86400000).toISOString().slice(0,10);
const right = (status, visitsLeft, expires = elapsed(), fields = {}) => ({
  id:rightId, productId:sku, transactionId:priorOrder, status, visitsTotal:7, visitsLeft, validFrom:elapsed(), activeTo:expires, ...fields,
});
const paidHistory = { id:priorOrder, clientId:actor, products:[productLine], status:'PAID' };
const expiredUnpaid = { ...paidHistory, status:'UNPAID', paymentDueDate:elapsed(), processingStatus:null,
  possibleDoublePayment:false, receiptPending:false, receipts:[], purchasedServices:[], executedSurcharges:[],
  paidByOtherSaleBookingIds:[], transactionRefunds:[],
  cardPaymentInfo:{ status:'REJECTED', declineOutcome:'EXPIRED', declineReason:'OTHER', declineMessage:null },
};
const page = (rows, index = 0, emptyPageCount = 0) => {
  const content = rows.slice(index * 100, index * 100 + 100);
  return { content, number:index, size:100, numberOfElements:content.length,
    totalElements:rows.length, totalPages:Math.ceil(rows.length/100) || emptyPageCount, last:index * 100 + 100 >= rows.length };
};
const run = new Function('msg','env','global','nodeCrypto','nodeUrl',raBoostCheckoutSource());

function memoryStore() {
  let row;
  return {
    current:() => row,
    find:async () => row ? [{...row}] : [],
    insertOne:async document => {
      if (row) throw Error('duplicate fixture');
      row = {...document};
      return { acknowledged:true };
    },
    updateOne:async (match, changes) => {
      if (!row || !Object.entries(match).every(([key,want]) => typeof want === 'object' ? row[key] > want.$gt : row[key] === want)) {
        return { acknowledged:true, matchedCount:0, modifiedCount:0 };
      }
      Object.assign(row, changes.$set);
      for (const key of Object.keys(changes.$unset ?? {})) delete row[key];
      return { acknowledged:true, matchedCount:1, modifiedCount:1 };
    },
  };
}

function stand(options = {}) {
  const store = options.store ?? memoryStore();
  const calls = [];
  let enabled = options.enabled ?? true;
  const create = () => calls.filter(({url:address,method}) => method === 'POST' && address.endsWith('/transactions'));
  const env = { get:() => enabled ? 'true' : 'false' };
  const global = { get:key => key === 'vivacrm_access_token' ? 'synthetic-service-auth-token' : Date.now() + 600000 };
  const request = async ({ body = {}, headers = {}, query = {}, lookup = false } = {}) => {
    let msg = { payload:lookup ? { action:'lookup', ...body } : { amountMinor:basePrice, returnUrl:site + '/sub_hab?phCheckoutReturn=ra-boost', ...body },
      req:{ method:'POST', query, headers:{ origin:site, authorization:'Bearer ' + testCredential, ...headers } } };
    for (let hop = 0; hop < 70; hop++) {
      const output = run(msg,env,global,crypto,url);
      const port = output.findIndex(Boolean);
      msg = output[port];
      if (port === 4) return { status:msg.statusCode, ...msg.payload };
      if (port === 0) {
        const address = new URL(msg.url);
        assert.equal(address.origin,'https://api.vivacrm.ru');
        assert.equal(msg.followRedirects,false);
        calls.push({url:msg.url, method:msg.method, body:msg.payload});
        msg.responseUrl = msg.url;
        msg.statusCode = 200;
        const phase = msg._raBoostPurchase.phase;
        const index = Number(address.searchParams.get('page'));
        const amount = msg._raBoostPurchase.amountMinor;
        const cardPaid = amount === 0;
        if (phase === 'profile') msg.payload = { id:options.actor ?? actor, phone:'+' + testPhone };
        else if (phase === 'rights') {
          assert.equal(address.pathname,`/api/v1/clients/${actor}/subscriptions`);
          assert.equal(address.searchParams.get('includeFinished'),'true');
          msg.payload = options.badPage ?? page(options.rights ?? [],index,options.emptyPageCount);
        } else if (phase === 'history') {
          assert.equal(address.pathname,`/api/v1/clients/${actor}/transactions`);
          assert.equal(address.searchParams.get('sort'),'createDate,desc');
          msg.payload = page(options.history ?? [],index,options.emptyPageCount);
        } else if (phase === 'product') msg.payload = options.catalog ?? catalog;
        else if (phase === 'promo') msg.payload = { sum:basePrice, discount:basePrice - amount, toPay:amount, ...options.preview };
        else if (phase === 'created') {
          assert.equal(msg.payload.clientPhone,testPhone);
          assert.equal(msg.payload.paymentMethod,'WIDGET');
          assert.deepEqual(msg.payload.products,[productLine]);
          assert.equal(msg.payload.successUrl,site + '/sub_hab?phCheckoutReturn=ra-boost');
          if (options.loseAck) msg.error = {message:'synthetic lost ACK'};
          msg.payload = { transactionId:orderId, paid:cardPaid, toPay:amount, paymentUrl:cardPaid ? null : bank, ...options.created };
        } else if (phase === 'verify') {
          assert.equal(address.pathname,`/api/v1/transactions/${orderId}`);
          msg.payload = { id:orderId, clientId:actor, products:[productLine], sum:basePrice, discount:basePrice - amount || null,
            toPay:amount, status:cardPaid ? 'PAID' : 'UNPAID', paymentMethod:'WIDGET', paymentDueDate:future(),
            cardPaymentInfo:cardPaid ? null : {paymentUrl:bank,status:'NEW'}, ...options.readback };
        } else assert.fail('Unexpected provider request ' + phase);
      } else {
        const method = [null, 'find', 'updateOne', 'insertOne'][port];
        try {
          const result = await store[method](...msg.payload);
          msg.payload = method === 'find' && typeof result.toArray === 'function' ? await result.toArray() : result;
        } catch { msg.error = { message:'synthetic Mongo failure' }; }
        if (msg._raBoostPurchase.phase === 'dispatchClaimed' && options.disableAfterFence) enabled = false;
      }
    }
    assert.fail('Checkout never returned');
  };
  return { request, create, calls, store, enable:() => { enabled = true; } };
}

for (const [status, count, promo] of [['ACTIVE',7,false], ['ACTIVE',0,false], ['NO_VISITS',0,true]]) {
  test(`${status} with ${count} visits blocks before Viva create${promo?' with a promo':''}`, async () => {
    const fixture = stand({rights:[right(status,count,future())]});
    const body = promo ? {amountMinor:750000,promoCode:'FIXTURE'} : {};
    assert.deepEqual(await fixture.request({body}), {status:409,code:'RA_BOOST_ALREADY_ACTIVE',providerAttempted:false});
    assert.equal(fixture.create().length,0);
    assert.equal(fixture.store.current().state,'IDLE');
  });
}

for (const [visits, expiry, coupon] of [[0,elapsed(),null],[7,elapsed(),'discount'],[4,moscowDay(-1),'free']]) {
  test(`confirmed expiry with ${visits} visits permits a new purchase${coupon?' with '+coupon:' regular'}`, async () => {
    const fixture = stand({rights:[right('EXPIRED',visits,expiry)],history:[paidHistory]});
    const amount = coupon === 'free' ? 0 : coupon ? 750000 : basePrice;
    const body = coupon ? {amountMinor:amount,promoCode:'FIXTURE'} : {};
    assert.deepEqual(await fixture.request({body}),{status:200,transactionId:orderId,toPay:amount,paid:amount === 0,paymentUrl:amount === 0 ? null : bank});
    assert.equal(fixture.create().length,1);
    assert.equal(fixture.create()[0].body.promoCode,coupon ? 'FIXTURE' : undefined);
    assert.equal(fixture.store.current().orderId,orderId);
  });
}

for (const [name, rightRow, history = [paidHistory]] of [
  ['still valid',right('EXPIRED',0,future())],
  ['date-only expiry still today Moscow',right('EXPIRED',0,moscowDay(0))],
  ['missing date',right('EXPIRED',0,null)],
  ['contradictory status aliases',right('EXPIRED',0,elapsed(),{state:'ACTIVE'})],
  ['released even with past expiry',right('EXPIRED',0,elapsed(),{isCancelled:true})],
  ['cancelled right',right('CANCELLED',0)],
  ['unactivated right',right('NEW',7)],
  ['order not found',right('EXPIRED',0),[]],
  ['paid order contradicts bank state',right('EXPIRED',0),[{...paidHistory,cardPaymentInfo:{status:'PROCESSING'}}]],
]) {
  test(`no create when prior right is ${name}`,async () => {
    const fixture = stand({rights:[rightRow],history});
    const response = await fixture.request();
    assert.equal(response.providerAttempted,false);
    assert.equal(fixture.create().length,0);
  });
}

test('valid empty pagination opens first purchase, but incomplete rights or foreign history do not',async () => {
  for (const emptyPageCount of [0,1]) assert.equal((await stand({emptyPageCount}).request()).status,200);
  for (const options of [{badPage:{...page([]),totalElements:1}}, {history:[{...paidHistory,clientId:orderId}]}]) {
    const fixture = stand(options);
    assert.equal((await fixture.request()).providerAttempted,false);
    assert.equal(fixture.create().length,0);
  }
  const otherRights = Array.from({length:100},()=>({productId:actor}));
  const lateActive = stand({rights:[...otherRights,right('NO_VISITS',0,future())]});
  assert.equal((await lateActive.request()).code,'RA_BOOST_ALREADY_ACTIVE');
  assert.equal(lateActive.create().length,0);
});

test('client history may contain a pending unrelated transaction, but ambiguous RA Boost evidence denies',async () => {
  const otherOrder = { ...paidHistory, id:orderId, status:'UNPAID', products:[{ ...productLine, id:actor }] };
  const fixture = stand({rights:[right('EXPIRED',0)],history:[otherOrder,paidHistory]});
  assert.equal((await fixture.request()).status,200);
  assert.equal(fixture.create().length,1);
  for (const row of [{ ...otherOrder, productId:sku.toUpperCase() }, { ...otherOrder, products:[] },
    { ...otherOrder, subscriptionProductId:sku }, { ...otherOrder, clientId:priorOrder },
    { ...otherOrder, products:[{ ...productLine,id:sku + ' ' }] },
    { ...otherOrder, products:[productLine], product:{id:actor} },
    { ...otherOrder, products:[{ ...productLine,id:sku.toUpperCase() }] }]) {
    const contradiction = stand({history:[row]});
    assert.equal((await contradiction.request()).providerAttempted,false);
    assert.equal(contradiction.create().length,0);
  }
});

test('known terminal unpaid invoice opens checkout, ambiguous and refunded history holds it',async () => {
  assert.equal((await stand({history:[expiredUnpaid]}).request()).status,200);
  for (const row of [{...expiredUnpaid,receiptPending:true}, {...expiredUnpaid,refundedAt:elapsed()}, paidHistory]) {
    const fixture = stand({history:[row]});
    assert.equal((await fixture.request()).code,'RA_BOOST_PREVIOUS_ATTEMPT_PENDING');
    assert.equal(fixture.create().length,0);
  }
});

test('rejects spoofed buyer or return data and catalog/quote drift before create',async () => {
  for (const data of [{body:{clientId:actor}}, {body:{returnUrl:'https://fixture.invalid/sub_hab?phCheckoutReturn=ra-boost'}},
    {headers:{origin:'https://fixture.invalid'}}, {headers:{authorization:'Bearer invalid'}}, {query:{sku}}]) {
    const fixture = stand();
    assert.equal((await fixture.request(data)).providerAttempted,false);
    assert.equal(fixture.calls.length,0);
  }
  for (const options of [{catalog:{...catalog,visits:8}},
    {catalog:{...catalog,hasDirectionLimitation:false}},
    {catalog:{...catalog,hasTypeLimitation:false}},
    {preview:{toPay:1}}, {enabled:false}]) {
    const fixture = stand(options);
    assert.equal((await fixture.request({body:{amountMinor:750000,promoCode:'FIXTURE'}})).providerAttempted,false);
    assert.equal(fixture.create().length,0);
  }
});

test('accepts Viva direction and type scope changes without a hardcoded whitelist',async () => {
  const product={...catalog,availableDirections:[...catalog.availableDirections,{id:999999}].slice(1),
    availableTypes:[...catalog.availableTypes,{id:999999}].slice(1)};
  const fixture=stand({catalog:product});
  assert.deepEqual(await fixture.request(),{status:200,transactionId:orderId,toPay:basePrice,paid:false,paymentUrl:bank});
  assert.equal(fixture.create().length,1);
});

test('bind only the expected email campaign to a newly created order', async () => {
  const url = site + '/sub_hab?phCheckoutReturn=ra-boost&utm_source=unisender&utm_medium=email&utm_content=ra_boost&utm_campaign=ph_202612_gifts';
  for (const returnUrl of [url,url.replace('email','other'),url.replace('gifts','bad%40data'),url.replace('ra_boost','gift_cup')]) {
    const f = stand();
    const result = await f.request({body:{returnUrl}});
    assert.equal(result.status,200);
    assert.deepEqual(f.store.current()['mailOrders.'+orderId],returnUrl===url ? {campaign:'ph_202612_gifts',amount:basePrice} : undefined);
    assert.ok(!JSON.stringify(result).includes('gifts'));
  }
});

function waiting(amount = basePrice) {
  return {
    status:'WAITING', createDate:elapsed(), paymentMethod:'WIDGET', possibleDoublePayment:false, receiptPending:false,
    cardPaymentInfo:{status:'NEW',paymentId:'fixture-payment',paymentUrl:bank},
    paymentLegs:[{source:'CARD_ONLINE',amountKopecks:amount}], deposit:0,
    products:[{...productLine,cost:basePrice,discount:basePrice-amount}], discount:basePrice-amount,
    receipts:[], purchasedServices:[], executedSurcharges:[], paidByOtherSaleBookingIds:[], transactionRefunds:[],
  };
}

test('a fresh WAITING WIDGET invoice returns the verified bank link once, including a quoted discount', async () => {
  for (const amount of [basePrice,750000]) {
    const body = amount === basePrice ? {} : {amountMinor:amount,promoCode:'FIXTURE'};
    const f = stand({readback:waiting(amount), created:amount === basePrice ? {} :
      {paymentUrl:undefined,cardPaymentInfo:{paymentUrl:bank}}});
    assert.deepEqual(await f.request({body}),{status:200,transactionId:orderId,toPay:amount,paid:false,paymentUrl:bank});
    assert.equal(f.create().length,1);
    assert.equal(f.store.current().state,'ORDER');
  }
});

test('WAITING never releases a previous order or overrides conflicting card, money or owner evidence',async () => {
  for (const change of [{clientId:priorOrder},{paymentMethod:'SMS'},{paymentDate:elapsed()},
    {state:'PAID'},{paid:true},{receiptPending:true},{acquiringRrnCode:'present'},{transactionRefunds:[{}]},
    {paymentLegs:[{source:'CARD_ONLINE',amountKopecks:1}]},{possibleDoublePayment:true},{paymentDueDate:elapsed()},
    {createDate:future()},{createDate:'2026-01-01T10:00:00'},{paymentAttempts:[]},{paymentInfo:{}},
    {paymentLegs:[{...waiting().paymentLegs[0],paid:true}]},{transactionUuid:actor},{productId:actor},
    {products:[{...waiting().products[0],status:'REFUNDED'}]},
    {products:[{...waiting().products[0],processingStatus:'CANCELLATION_PENDING'}]},
    {cardPaymentInfo:{...waiting().cardPaymentInfo,status:'CONFIRMED'}},
    {paymentUrl:bank+'x'},
    {cardPaymentInfo:{...waiting().cardPaymentInfo,paymentUrl:bank+'x'}},
    {cardPaymentInfo:{...waiting().cardPaymentInfo,paymentId:undefined}},
    {cardPaymentInfo:{...waiting().cardPaymentInfo,alternate:true}},
    {cardPaymentInfo:{...waiting().cardPaymentInfo,declineOutcome:'EXPIRED'}}]) {
    const f = stand({readback:{...waiting(),...change}});
    assert.deepEqual(await f.request(),{status:503,code:'RA_BOOST_PROVIDER_UNKNOWN'});
    assert.equal(f.store.current().orderId,orderId);
  }
  const conflict = stand({created:{cardPaymentInfo:{paymentUrl:bank+'x'}},readback:waiting()});
  assert.equal((await conflict.request()).status,503);
  const pending = stand({history:[{...expiredUnpaid,status:'WAITING'}]});
  assert.equal((await pending.request()).status,409);
  assert.equal(pending.create().length,0);
});

test('lookup is scoped to the authenticated buyer and cannot create, claim or return a bank URL',async () => {
  const store = memoryStore();
  const initial = stand({store,readback:{paymentDueDate:elapsed()}});
  assert.equal((await initial.request()).status,503);
  const before = {...store.current()};
  const readOnly = { find:store.find };
  const f = stand({store:readOnly});
  assert.deepEqual(await f.request({lookup:true}),{status:200,action:'lookup',productId:sku,transactionId:orderId});
  assert.deepEqual(f.calls.map(c=>c.method),['GET']);
  assert.deepEqual(store.current(),before);
  assert.equal((await stand({store:readOnly,actor:priorOrder}).request({lookup:true})).status,503);
  assert.equal((await stand().request({lookup:true})).status,503);
  for (const patch of [{state:'CHECKING'},{state:'DISPATCHING'},{state:'IDLE'},{kind:'other'},{orderId:'invalid'},{orderId:[orderId]}]) {
    const g = stand({store:{find:()=>[{...before,...patch}]}});
    assert.equal((await g.request({lookup:true})).status,503);
    assert.equal(g.create().length,0);
  }
  for (const body of [{action:'other'},{orderId},{clientId:actor},{returnUrl:site},{amountMinor:basePrice}]) {
    assert.equal((await f.request({lookup:true,body})).status,400);
  }
  assert.equal((await f.request({lookup:true,headers:{authorization:''}})).status,401);
  assert.equal(f.calls.length,1);
  const stopped = stand({store:readOnly,enabled:false});
  assert.equal((await stopped.request()).status,503);
  assert.equal((await stopped.request({lookup:true})).transactionId,orderId);
  assert.deepEqual(stopped.calls.map(c=>c.method),['GET']);
});

test('lost Viva create acknowledgement stays DISPATCHING and cannot be resolved from a stale order',async () => {
  const store = memoryStore();
  await stand({store}).request();
  const f = stand({store,loseAck:true,history:[{...expiredUnpaid,id:orderId}]});
  assert.equal((await f.request()).status,503);
  assert.equal(store.current().state,'DISPATCHING');
  assert.equal(store.current().orderId,undefined);
  assert.deepEqual(await f.request({lookup:true}),{status:503,code:'RA_BOOST_PROVIDER_UNKNOWN'});
  assert.equal((await f.request()).status,409);
  assert.equal(f.create().length,1);
});

test('lost create and failed readback retain custody and do not dispatch a second create',async () => {
  for (const options of [{loseAck:true}, {readback:{clientId:orderId}}, {readback:{paymentDueDate:elapsed()}},
    {readback:{cardPaymentInfo:{paymentUrl:bank,status:'REJECTED'}}}]) {
    const fixture = stand(options);
    assert.equal((await fixture.request()).code,'RA_BOOST_PROVIDER_UNKNOWN');
    assert.equal((await fixture.request()).code,'RA_BOOST_PREVIOUS_ATTEMPT_PENDING');
    assert.equal(fixture.create().length,1);
  }
});

test('disabled feature after the fence restores the previous journal order before reporting an unsent request',async () => {
  const store = memoryStore();
  await stand({store}).request();
  const fixture = stand({store, disableAfterFence:true, history:[{...expiredUnpaid,id:orderId}]});
  assert.equal((await fixture.request()).providerAttempted,false);
  assert.equal(fixture.create().length,0);
  assert.equal(store.current().orderId,orderId);
  assert.equal(store.current().state,'ORDER');
});

const baseline = [
  {id:'mongo-client',type:'mongodb4-client'},
  {id:'existing-tab',type:'tab'},
  {id:'existing-route',type:'http in',z:'existing-tab',url:'/lk/subscriptions/product',method:'get'},
  {id:'lk_subscription_booking_find_20260804',type:'mongodb4',z:'existing-tab',clientNode:'mongo-client',collection:'lk_subscription_daily_booking_ops',operation:'find'},
];
const bytes = rows => Buffer.from(JSON.stringify(rows));
test('composes exact purchase ingress and only adds isolated nodes using the existing Mongo client',() => {
  const {candidate} = composeRaBoostCheckout(bytes(baseline),'rb05-fixture');
  assert.throws(()=>upgradeRaBoostCheckout(bytes(candidate),'rb05-upgrade'),/PREIMAGE_DRIFT/);
  assert.deepEqual(candidate.slice(0,baseline.length),baseline);
  assert.deepEqual(candidate.filter(n=>n.url===RA_BOOST_PURCHASE_PATH).map(n=>n.method),['post','options']);
  const mongo = candidate.filter(n=>n.collection==='lk_ra_boost_checkout_ops');
  assert.deepEqual(mongo.map(n=>n.operation),['find','updateOne','insertOne']);
  assert.ok(mongo.every(n=>n.clientNode==='mongo-client'));
  assert.throws(()=>composeRaBoostCheckout(bytes([...baseline,{id:'alias',type:'http in',url:'/lk/subscriptions/*'}]),'rb05-fixture'),/OVERLAP/);
  assert.throws(()=>composeRaBoostCheckout(bytes(baseline.slice(0,-1)),'rb05-fixture'),/STORE_ANCHOR/);
});

const mongoUrl = process.env.LK_STOREFRONT_CLOSURE_TEST_MONGO_URI;
if (process.env.GITHUB_ACTIONS === 'true' && mongoUrl !== 'mongodb://127.0.0.1:27017') throw Error('RB-05 requires disposable CI Mongo');
if (mongoUrl && !/^mongodb:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(mongoUrl)) throw Error('Use an isolated loopback Mongo fixture');

test('disposable Mongo admits one provider create from parallel checkout requests', {skip:!mongoUrl}, async t => {
  const {MongoClient} = await import('mongodb');
  const client = new MongoClient(mongoUrl,{directConnection:true,serverSelectionTimeoutMS:5000});
  await client.connect();
  const db = client.db('rb05_fixture_' + crypto.randomUUID().replaceAll('-',''));
  t.after(async()=>{try{await db.dropDatabase();}finally{await client.close();}});
  const store = db.collection('checkout_ops');
  const fresh = stand({store, rights:[right('EXPIRED',0)], history:[paidHistory]});
  const results = await Promise.all(Array.from({length:8},()=>fresh.request()));
  assert.equal(results.filter(result=>result.status===200).length,1);
  assert.equal(results.filter(result=>result.code==='RA_BOOST_PREVIOUS_ATTEMPT_PENDING').length,7);
  assert.equal(fresh.create().length,1);
  const [record] = await store.find().toArray();
  assert.equal(record.orderId,orderId);
  assert.deepEqual(Object.keys(record).sort(),['_id','claim','kind','orderId','state']);
});
