import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { directRecoveryPrefix, liveRaRecoveryPrefix, liveOrbitRecoveryPrefix, patchDirectRecoveryBody, verifyDirectTopology } from '../patch_direct_checkout_recovery.mjs';
const common=fs.readFileSync(new URL('../nodered_direct_checkout_recovery_nodes/common.js',import.meta.url),'utf8');
const tools=new Function('Buffer',common.replace('__DIRECT_CHECKOUT_LIVE_RA__','false').replace('__DIRECT_CHECKOUT_LIVE_ORBIT__','false')+'; return { dcrSha,dcrFacts,dcrOwner,dcrDomain,DCR_PRODUCT,DCR_RA_PRODUCT };')(Buffer);
const id='00000000-0000-4000-8000-000000000001',client='00000000-0000-4000-8000-000000000002',operationId='00000000-0000-4000-8000-000000000003';
const phone='+'+'7'+'9000000000';
const transaction={id,status:'UNPAID',client:{id:client,phone},products:[{id:tools.DCR_PRODUCT,type:'SUBSCRIPTION',count:1,cost:1980000,discount:0,used:false,refunded:false}],sum:1980000,discount:0,toPay:1980000,deposit:0,createDate:'2026-10-31T00:00:00Z',paymentDueDate:'2026-10-31T00:20:00Z',processingStatus:null,possibleDoublePayment:false,receiptPending:false,acquiringAuthCode:null,acquiringRrnCode:null,paymentMethod:'WIDGET',paymentLegs:[{source:'CARD',amountKopecks:1980000}],purchasedServices:[],receipts:[],executedSurcharges:[],paidByOtherSaleBookingIds:[],transactionRefunds:[],cardPaymentInfo:{paymentId:'fixture-payment-1',paymentUrl:'https://pay.vivacrm.ru/SYNTHETICcheckout000000000',status:'REJECTED',declineOutcome:'EXPIRED',declineReason:'OTHER',declineMessage:null}};
const sha=s=>crypto.createHash('sha256').update(s).digest('hex'),domain=tools.dcrDomain(tools.DCR_PRODUCT);
const proof={ownerBinding:sha(domain+id+'\0'+client+'\0'+tools.dcrOwner(transaction).phone),paymentBinding:sha(domain+id+'\0'+transaction.cardPaymentInfo.paymentId+'\0'+transaction.cardPaymentInfo.paymentUrl),legsBinding:sha(domain+id+'\0'+JSON.stringify({paymentMethod:transaction.paymentMethod,paymentLegs:transaction.paymentLegs,discountMinor:transaction.discount,toPayMinor:transaction.toPay})),createdAt:transaction.createDate,expiresAt:transaction.paymentDueDate};
const config={schemaVersion:1,productId:tools.DCR_PRODUCT,cutoff:'2026-11-01T12:00:00.000Z',observedAt:'2026-11-01T12:26:00.000Z',operationId,proofs:{[sha(domain+id)]:proof}};
const run=(kind,msg,settings={},configs=[config],liveRa=false,storage=new Map())=>new Function('msg','env','Buffer','context',
 (liveRa?liveRaRecoveryPrefix:directRecoveryPrefix)(kind,...configs)+'; return "legacy";')(
 msg,{get:key=>settings[key]??({VIVA_SERVICE_USERNAME:'fixture-user',VIVA_SERVICE_PASSWORD:'fixture-password',VIVA_SERVICE_CLIENT_ID:'fixture-client'})[key]},Buffer,
 {get:key=>storage.get(key),set:(key,value)=>storage.set(key,value)});
const incoming=body=>({_msgid:'fixture',req:{headers:{authorization:'Bearer '+'u'.repeat(32)}},res:{fixture:true},payload:body});
function start(){const prepared=run('prepare',incoming({directCheckoutRecoveryVersion:1,transactionId:id}))[0];assert.deepEqual(prepared.payload,[{_id:{$in:[]}}]);assert.deepEqual(prepared.query,{_id:{$in:[]}});prepared.payload=[];return run('resolve',prepared)[0];}
function reply(request,payload,status=200){return {...request,payload,statusCode:status,responseUrl:request.url};}
function throughProfile(){const first=start();return run('router',reply(first,{id:client,phone}))[0];}
function throughToken(){return run('router',reply(throughProfile(),{access_token:'s'.repeat(32)}))[0];}
test('sandbox SHA-256 matches standard and random UTF-8 vectors at padding boundaries',()=>{
 const values=['','abc','abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq','Привет 🎾', 'a'.repeat(1000000), ...[1,55,56,63,64,65,127,128,129,4096].map(n=>'x'.repeat(n)),...Array.from({length:100},()=>crypto.randomBytes(150).toString('utf8'))];
 for(const x of values)assert.equal(tools.dcrSha(x),sha(x));
});
test('exact bounded closure uses current actor and terminal card with no writes or credential response',()=>{
 const profile=start();assert.equal(profile.method,'GET');assert.equal(profile.url,'https://api.vivacrm.ru/end-user/api/v1/iSkq6G/profile');
 const auth=throughProfile();assert.equal(auth.method,'POST');assert.equal(auth._directCheckoutRecovery.token,undefined);
 const read=throughToken();assert.equal(read.method,'GET');assert.equal(read.url,'https://api.vivacrm.ru/api/v1/transactions/'+id);
 for(const request of [profile,auth,read]){assert.equal(request.followRedirects,false);assert.equal(request.requestTimeout,4000);assert.equal(request.cookies,undefined);}
 const result=run('router',reply(read,transaction));assert.ok(result.every((v,i)=>i===2||v===null));
 const response=result[2];assert.equal(response.payload.directCheckoutClosure.closed,true);assert.equal(response.payload.directCheckoutClosure.transactionId,id);
 assert.equal(response.headers['Cache-Control'],'no-store');assert.deepEqual(Object.keys(response).sort(),['_msgid','req','res','statusCode','headers','payload'].sort());
 assert.ok(!JSON.stringify(response.payload).includes(phone));assert.equal(response._directCheckoutRecovery,undefined);assert.equal(response.url,undefined);
});
test('unsupported present version, malformed ID and missing credentials never fall into legacy',()=>{
 for(const body of [{directCheckoutRecoveryVersion:null,transactionId:id},{directCheckoutRecoveryVersion:3,transactionId:id},{directCheckoutRecoveryVersion:1,transactionId:'foreign'},{directCheckoutRecoveryVersion:1,transactionId:id,clientPhone:phone}]){const result=run('prepare',incoming(body));assert.equal(result[0],null);assert.equal(result[1].statusCode,400);assert.equal(result[2],null);}
 const noAuth=incoming({directCheckoutRecoveryVersion:1,transactionId:id});delete noAuth.req.headers.authorization;assert.equal(run('prepare',noAuth)[1].statusCode,401);
 assert.equal(run('prepare',incoming({paymentRef:'legacy'})),'legacy');assert.equal(run('resolve',{payload:[]}),'legacy');assert.equal(run('router',{payload:{}}),'legacy');
});
test('unknown reference is rejected before profile; invalid private states never reach legacy or writes',()=>{
 const x=run('prepare',incoming({directCheckoutRecoveryVersion:1,transactionId:'00000000-0000-4000-8000-000000000099'}))[0];assert.equal(run('resolve',x)[0],null);
 for(const privateState of [null,{}, {...start()._directCheckoutRecovery,stage:'UNEXPECTED'}, {...start()._directCheckoutRecovery,startedAt:Date.now()-16000}]){
  const msg={payload:{},_directCheckoutRecovery:privateState,statusCode:200};
  const a=run('router',msg);assert.ok(a.every((v,i)=>i===2||v===null));assert.notEqual(a[2].statusCode,200);
 }
});
test('redirects, changed response URL, errors and unknown HTTP outcomes do not prove closure',()=>{
 for(const change of [{statusCode:302},{statusCode:401},{statusCode:'ETIMEDOUT'},{responseUrl:'https://foreign.example'},{error:{message:'fixture'}},{payload:'malformed'}]){
  const read=throughToken(),result=run('router',{...reply(read,transaction),...change});assert.equal(result[0],null);assert.notEqual(result[2].statusCode,200);
 }
});
test('paid, refunded, changed payment/owner/product/money and fresh transactions retain their guards',()=>{
 const changes=[t=>{t.status='PAID'},t=>{t.state='PAID'},t=>{t.paymentDate='2026-11-01T00:00:00Z'},t=>{t.refundSum=1},t=>{t.paidAmountMinor=1},t=>{t.deposit=1},t=>{t.client.id='00000000-0000-4000-8000-000000000099'},t=>{t.client.phone='invalid'},t=>{t.clientId='foreign'},t=>{t.products[0].id='foreign'},t=>{t.products.push(t.products[0])},t=>{t.products[0].used=true},t=>{t.clientSubscriptionId='issued'},t=>{t.products[0].clientSubscriptionId='issued'},t=>{t.toPay=1},t=>{t.discount=1},t=>{t.cardPaymentInfo.status='NEW'},t=>{t.cardPaymentInfo.declineOutcome='DECLINED'},t=>{t.cardPaymentInfo.paymentId='changed'},t=>{t.cardPaymentInfo.paymentUrl+='changed'},t=>{t.paymentMethod='SMS'},t=>{t.paymentMethod='CASH'},t=>{t.processingStatus='PENDING'},t=>{t.receiptPending=true},t=>{t.receipts.push({})},t=>{t.paymentLegs.push({source:'CASH',amountKopecks:1})},t=>{t.paymentAttempts=[{status:'PAID'}]},t=>{t.createDate=new Date().toISOString()},t=>{t.paymentDueDate=new Date(Date.now()+60000).toISOString()}];
 for(const mutate of changes){const t=structuredClone(transaction);mutate(t);const result=run('router',reply(throughToken(),t));assert.equal(result[0],null);assert.notEqual(result[2].statusCode,200);assert.equal(result[2].payload.directCheckoutClosure,undefined);}
});
test('actor and card fingerprints bind to random transaction, tenant and product',()=>{
 assert.notEqual(proof.ownerBinding,sha(tools.dcrOwner(transaction).phone));
 const other=structuredClone(transaction);other.id='00000000-0000-4000-8000-000000000099';assert.equal(tools.dcrFacts(other,{id:client,phone:tools.dcrOwner(transaction).phone},proof,config.cutoff,Date.now()),false);
 const p=structuredClone(proof);p.ownerBinding='a'.repeat(64);assert.equal(tools.dcrFacts(transaction,tools.dcrOwner(transaction),p,config.cutoff,Date.now()),false);
});
test('source overlays preserve legacy bytes and reject source drift',()=>{
 for(const kind of ['prepare','resolve','router']){const source='return ["legacy"];',result=patchDirectRecoveryBody(kind,source,config,sha(source));assert.equal(result.slice(directRecoveryPrefix(kind,config).length),source);assert.throws(()=>patchDirectRecoveryBody(kind,source+'\n',config,sha(source)));}
});

test('live preparation rejects changed writes, debug wiring and catch custody', () => {
 const commonTab = { z: 'f9575c8726e29196' };
 const flow = [
  { id: 'f9575c8726e29196', type: 'tab', disabled: false },
  { ...commonTab, id: '80379d333be8dfca', type: 'http in', method: 'post', url: '/lk/tournaments/summer-subscription/confirm', wires: [['1da9af2cb4f7db52']] },
  { ...commonTab, id: '1da9af2cb4f7db52', wires: [['a1ca8b5eca626475'], ['10fe94a32b8adc35'], ['03cc3ac17f7e154a']] },
  { ...commonTab, id: 'a1ca8b5eca626475', type: 'mongodb4', mode: 'collection', operation: 'find', collection: 'lk_tournament_subscription_sales', wires: [['ca022fd14027a5b0']] },
  { ...commonTab, id: 'ca022fd14027a5b0', wires: [['fdc3f25f39199546'], ['10fe94a32b8adc35'], ['03cc3ac17f7e154a'], ['piter_atomic_router_20260903'], ['subscription_poll_admit_20260914']] },
  { ...commonTab, id: 'fdc3f25f39199546', type: 'http request', method: 'use', ret: 'obj', url: '', authType: '', senderr: true, persist: false, insecureHTTPParser: false, wires: [['566ae4b886c37ae5']] },
  { ...commonTab, id: '566ae4b886c37ae5', wires: [['fdc3f25f39199546'], ['57ec7b72ef16e3a3'], ['10fe94a32b8adc35'], ['03cc3ac17f7e154a'], ['piter_atomic_router_20260903']] },
 ];
 flow.push({ ...commonTab, id: '10fe94a32b8adc35', type: 'http response', wires: [] });
 assert.doesNotThrow(() => verifyDirectTopology(flow,sha('[]')));
 assert.doesNotThrow(() => verifyDirectTopology([...flow,{...commonTab,type:'catch',scope:['unrelated-node']}],sha('[]')));
 for (const mutate of [f => { f[3].operation = 'updateOne'; }, f => { f[4].wires[0] = ['debug']; }, f => { f.push({ ...commonTab, type: 'catch', scope: null }); }, f => { f[5].httpProxy = 'foreign'; }, f => { f.push({ ...commonTab, type: 'catch', scope: ['1da9af2cb4f7db52'] }); }, f => { f[7].type = 'debug'; }]) {
  const changed = structuredClone(flow); mutate(changed); assert.throws(() => verifyDirectTopology(changed,sha('[]')));
 }
});

test('expired promo invoices require their own exact frozen discount and amount', () => {
 const promo = structuredClone(transaction); promo.products[0].discount = 990000; promo.discount = 990000; promo.toPay = 990000;
 assert.equal(tools.dcrFacts(promo,tools.dcrOwner(promo),proof,config.cutoff,Date.now()),false);
 const frozen = { ...proof, legsBinding: sha(domain+id+'\0'+JSON.stringify({paymentMethod:promo.paymentMethod,paymentLegs:promo.paymentLegs,discountMinor:promo.discount,toPayMinor:promo.toPay})) };
 assert.equal(tools.dcrFacts(promo,tools.dcrOwner(promo),frozen,config.cutoff,Date.now()),true);
 promo.products[0].discount = 1000000; promo.discount = 1000000; promo.toPay = 980000;
 assert.equal(tools.dcrFacts(promo,tools.dcrOwner(promo),frozen,config.cutoff,Date.now()),false);
});

test('RA uses its own frozen proof and preserves Friendship 2.0 on the same endpoint', () => {
 const raTransaction = structuredClone(transaction);
 const raId = '00000000-0000-4000-8000-000000000004';
 const productId = tools.DCR_RA_PRODUCT;
 Object.assign(raTransaction, {
  id: raId, products: [{...transaction.products[0], id: productId, cost: 2380000}],
  sum: 2380000, toPay: 2380000, paymentLegs: [{source: 'CARD_ONLINE', amountKopecks: 2380000}],
 });
 const raDomain = tools.dcrDomain(productId);
 const raProof = {
  ...proof,
  ownerBinding: sha(raDomain+raId+'\0'+client+'\0'+tools.dcrOwner(raTransaction).phone),
  paymentBinding: sha(raDomain+raId+'\0'+raTransaction.cardPaymentInfo.paymentId+'\0'+raTransaction.cardPaymentInfo.paymentUrl),
  legsBinding: sha(raDomain+raId+'\0'+JSON.stringify({paymentMethod: raTransaction.paymentMethod,
   paymentLegs: raTransaction.paymentLegs, discountMinor: 0, toPayMinor: raTransaction.toPay})),
 };
 const raConfig = {...config, productId, proofs: {[sha(raDomain+raId)]: raProof}};
 const route = (transactionId, providerTx) => {
  const prepared = run('prepare', incoming({directCheckoutRecoveryVersion: 1, transactionId}))[0];
  const profile = run('resolve', prepared, {}, [config, raConfig])[0];
  const token = run('router', reply(profile, {id: client, phone}))[0];
  const read = run('router', reply(token, {access_token: 's'.repeat(32)}))[0];
  return run('router', reply(read, providerTx))[2];
 };
 assert.equal(route(id, transaction).payload.directCheckoutClosure.productId, tools.DCR_PRODUCT);
 assert.equal(route(raId, raTransaction).payload.directCheckoutClosure.productId, productId);
 for (const mutate of [
  t => { t.products[0].id = tools.DCR_PRODUCT; },
  t => { t.products[0].id = '3b4806f1-6f9a-46df-a7d7-45075b4e7274'; },
  t => { t.paymentMethod = 'SMS'; },
  t => { t.paymentLegs[0].amountKopecks--; },
  t => { t.status = 'PAID'; },
  t => { t.cardPaymentInfo.declineOutcome = 'DECLINED'; },
 ]) {
  const changed = structuredClone(raTransaction);
  mutate(changed);
  assert.equal(route(raId, changed).statusCode, 409);
 }
 const candidate = run('prepare', incoming({directCheckoutRecoveryVersion: 1, transactionId: raId}))[0];
 assert.equal(run('resolve', candidate, {}, [config])[1].statusCode, 404);
});


test('live RA recovery verifies exact recent full-price and promo invoices beyond the frozen cutoff', () => {
 const live = (kind, msg, storage) => run(kind, msg, {}, [config], true, storage);
 const tx = structuredClone(transaction);
 tx.transactionFormat = 'SUBSCRIPTION';
 const due = new Date(Date.now() - 10 * 60_000).toISOString();
 tx.createDate = new Date(Date.now() - 30 * 60_000).toISOString();
 tx.paymentDueDate = due;
 tx.products = [{ ...tx.products[0], id: tools.DCR_RA_PRODUCT, cost: 2380000, discount: 238000 }];
 tx.sum = 2380000;
 tx.discount = 238000;
 tx.toPay = 2142000;
 tx.paymentLegs = [{ source: 'CARD_ONLINE', amountKopecks: tx.toPay }];
 const input = incoming({ directCheckoutRecoveryVersion: 2, transactionId: id });
 assert.equal(run('prepare', input)[1].statusCode, 400);
 const prepared = live('prepare', input)[0];
 const profile = live('resolve', { ...prepared, payload: [] })[0];
 assert.equal(profile.method, 'GET');
 assert.equal(profile._directCheckoutRecovery.productId, tools.DCR_RA_PRODUCT);
 const auth = live('router', reply(profile, { id: client, phone }))[0];
 const read = live('router', reply(auth, { access_token: 's'.repeat(32) }))[0];
 const result = live('router', reply(read, tx));
 assert.ok(result.every((v,i)=>i===2||v===null));
 assert.equal(result[2].statusCode, 200);
 assert.equal(result[2].payload.directCheckoutClosure.version, 2);
 assert.equal(result[2].payload.directCheckoutClosure.transactionId, id);
 assert.equal(result[2].payload.directCheckoutClosure.productId, tools.DCR_RA_PRODUCT);
 assert.equal(result[2].payload.directCheckoutClosure.operationId, undefined);
 assert.ok(!JSON.stringify(result[2].payload).includes(tx.cardPaymentInfo.paymentUrl));
 const fullPrice = structuredClone(tx);
 fullPrice.discount = fullPrice.products[0].discount = 0;
 fullPrice.toPay = fullPrice.paymentLegs[0].amountKopecks = fullPrice.sum;
 assert.equal(live('router', reply(read, fullPrice))[2].statusCode, 200);
 for (const mut of [
  t=>{t.id = '00000000-0000-4000-8000-000000000099'},
  t=>{t.client.id = '00000000-0000-4000-8000-000000000099'},
  t=>{t.client.phone = phone.replace(/0$/, '1')},
  t=>{t.products[0].id = tools.DCR_PRODUCT},
  t=>{t.products[0].id = '3b4806f1-6f9a-46df-a7d7-45075b4e7274'},
  t=>{t.status = 'PAID'}, t=>{t.processingStatus = 'PENDING'},
  t=>{t.receipts.push({})}, t=>{t.purchasedServices.push({})}, t=>{t.refundedAt = due},
  t=>{t.cardPaymentInfo.status = 'WAITING'}, t=>{t.cardPaymentInfo.declineOutcome = 'DECLINED'},
  t=>{t.paymentLegs[0].amountKopecks--}, t=>{t.paymentLegs.push({source:'CASH',amountKopecks:1})},
  t=>{t.paymentMethod = 'SMS'}, t=>{t.transactionFormat = 'SERVICE'},
  t=>{t.paymentLegs[0].paid = true}, t=>{t.currency = 'USD'}, t=>{t.toPay++}, t=>{t.discount++},
  t=>{t.paymentDueDate = new Date(Date.now() + 60_000).toISOString()},
  t=>{t.paymentDueDate = '2026-01-01T00:00:00Z'},
  t=>{t.createDate = due},
 ]) {
  const unsafe = structuredClone(tx);
  mut(unsafe);
  const denied = live('router', reply(read, unsafe));
  assert.ok(denied.every((v,i)=>i===2||v===null));
  assert.equal(denied[2].statusCode, 409);
 }
});


test('new RA provider reads have a bounded process-wide admission budget', () => {
 const store = new Map();
 const runLive = (kind, msg) => run(kind, msg, {}, [config], true, store);
 const input = incoming({directCheckoutRecoveryVersion: 2, transactionId: id});
 const prepared = runLive('prepare', input)[0];
 const clock = Date.now;
 try {
  Date.now = () => prepared._directCheckoutRecovery.startedAt;
  for (let i = 0; i < 6; i++) assert.ok(runLive('resolve', prepared)[0]);
  const denied = runLive('resolve', prepared);
  assert.equal(denied[0], null);
  assert.equal(denied[1].statusCode, 429);
  Date.now = () => prepared._directCheckoutRecovery.startedAt + 1000;
  assert.ok(runLive('resolve', prepared)[0]);
 } finally {
  Date.now = clock;
 }
});

test('Orbit v3 resumes the original unpaid link without writes and archives only confirmed expiry', () => {
 const tx = {
  ...transaction, transactionFormat: 'SUBSCRIPTION',
  products: [{ ...transaction.products[0], id: '0812fb95-970a-43ad-8475-eb3c1f48f5dd' }],
  paymentLegs: [{ source: 'CARD_ONLINE', amountKopecks: 0 }],
 };
 function stage(kind, msg) {
  return new Function('msg', 'env', 'Buffer', 'context', liveOrbitRecoveryPrefix(kind,config))(
   msg, { get: key => ({ VIVA_SERVICE_USERNAME: 'fixture', VIVA_SERVICE_PASSWORD: 'fixture' })[key] }, Buffer,
   { get: () => undefined, set: () => {} });
 }
 const prepared = stage('prepare', incoming({ directCheckoutRecoveryVersion: 3, transactionId: id }))[0];
 const profile = stage('resolve', {...prepared, payload: []})[0];
 const service = stage('router', reply(profile, { id: client, phone }))[0];
 const request = stage('router', reply(service, { access_token: 's'.repeat(32) }))[0];
 assert.equal(request.method, 'GET');
 for (const price of [1480000,1490000,1500000]) {
  const invoice = structuredClone(tx);
  invoice.sum = invoice.toPay = invoice.products[0].cost = invoice.paymentLegs[0].amountKopecks = price;
  const routed = stage('router', reply(request, invoice));
  if (price === 1500000) {
   assert.equal(routed[2].statusCode, 409);
  } else {
   const write = routed[5];
   assert.ok(routed.slice(0, 5).every(value => value === null));
   assert.equal(write.payload[0]._id, id);
   assert.equal(write.payload[0].amountMinor, price);
   assert.deepEqual(write.payload[2], { upsert: true, writeConcern: { w: 'majority', j: true } });
   assert.doesNotMatch(JSON.stringify(write.payload), /fixture-payment|pay\.vivacrm|9000000000/);
   const ackSource = fs.readFileSync(new URL('../nodered_direct_checkout_recovery_nodes/orbit_archive_ack.js', import.meta.url), 'utf8');
   const ack = new Function('msg', ackSource);
   for (const payload of [
    { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedCount: 1, upsertedId: id },
    { acknowledged: true, matchedCount: 1, modifiedCount: 0, upsertedCount: 0, upsertedId: null },
   ]) assert.equal(ack({ ...write, payload }).payload.directCheckoutClosure.archived, true);
   assert.equal(ack({ ...write, payload: { acknowledged: false } }).statusCode, 503);
   const active = structuredClone(invoice);
   active.cardPaymentInfo = { ...active.cardPaymentInfo, status: 'NEW', declineOutcome: null, declineReason: null };
   active.paymentDueDate = new Date(Date.now() + 60000).toISOString();
   for (const status of ['NEW', 'UNPAID']) {
    active.cardPaymentInfo.status = status;
    const outputs = stage('router', reply(request, active));
    assert.equal(outputs[2].statusCode, 200);
    assert.ok(outputs.every((value, port) => port === 2 || value === null));
    const { verifiedAt, ...proof } = outputs[2].payload.directCheckoutActive;
    assert.ok(Number.isFinite(Date.parse(verifiedAt)));
    assert.deepEqual(proof, { version: 3, productId: tx.products[0].id, transactionId: id,
     state: 'PROVIDER_CARD_ACTIVE_UNPAID', paid: false, expiresAt: active.paymentDueDate,
     paymentUrl: active.cardPaymentInfo.paymentUrl });
   }
   for (const change of [
    t => { t.id = operationId; }, t => { t.client.id = operationId; },
    t => { t.status = 'PAID'; }, t => { t.cardPaymentInfo.status = 'PENDING'; },
    t => { t.cardPaymentInfo.paymentUrl = 'https://example.test/other'; },
    t => { t.paymentDueDate = new Date(Date.now() - 1).toISOString(); },
    t => { t.toPay--; }, t => { t.products[0].id = tools.DCR_RA_PRODUCT; },
   ]) {
    const invalid = structuredClone(active);
    change(invalid);
    const outputs = stage('router', reply(request, invalid));
    assert.equal(outputs[2].statusCode, 409);
    assert.deepEqual(outputs[2].payload, {ok:false,code:'CHECKOUT_RECOVERY_UNAVAILABLE'});
    assert.ok(outputs.every((value, port) => port === 2 || value === null));
   }
  }
  for (const mutation of [
   value => { value.status = 'PAID'; },
   value => { value.cardPaymentInfo.declineOutcome = 'DECLINED'; },
   value => { value.paymentDueDate = new Date(Date.now() + 60000).toISOString(); },
   value => { value.client.id = operationId; },
   value => { value.products[0].id = tools.DCR_RA_PRODUCT; },
  ]) {
   const changed = structuredClone(invoice);
   mutation(changed);
   assert.equal(stage('router', reply(request, changed))[2].statusCode, 409);
  }
 }
});

test('sub_hab proof uses exact product, owner and amount for each direct price, including coupons', () => {
 const products = [
  tools.DCR_PRODUCT, tools.DCR_RA_PRODUCT, '4037a3a3-e551-4f9a-a9db-1410e46b8635',
  'aa5f492e-17d1-4f02-be28-16dad1660f84', 'dfa72adf-233b-4285-8d69-e5eab4234fbe',
 ];
 const settings = { LK1_SUB_HAB_CHECKOUT_RECOVERY: 'true', VIVA_SERVICE_USERNAME: 'fixture', VIVA_SERVICE_PASSWORD: 'fixture' };
 const runners = Object.fromEntries(['prepare', 'resolve', 'router'].map(kind =>
  [kind, new Function('msg', 'env', 'Buffer', 'context', liveOrbitRecoveryPrefix(kind, config))]));
 const runStage = (kind, msg, env = settings) => runners[kind](msg, { get: key => env[key] }, Buffer,
  { get: () => undefined, set: () => {} });
 const acknowledge = new Function('msg', fs.readFileSync(new URL('../nodered_direct_checkout_recovery_nodes/orbit_archive_ack.js', import.meta.url), 'utf8'));
 for (const productId of products) {
  const request = incoming({ directCheckoutRecoveryVersion: 4, transactionId: id, productId, amountMinor: 75000, includeLink: true });
  assert.equal(runStage('prepare', request, {})[1].statusCode, 400);
  const prepared = runStage('prepare', request)[0];
  const profile = runStage('resolve', {...prepared, payload: []})[0];
  const token = runStage('router', reply(profile, { id: client, phone }))[0];
  const read = runStage('router', reply(token, { access_token: 's'.repeat(32) }))[0];
  assert.equal(read.method, 'GET');
  const invoice = structuredClone(transaction);
  invoice.products = [{ ...invoice.products[0], id: productId, cost: 79000, discount: 4000 }];
  Object.assign(invoice, {
   sum: 79000, discount: 4000, toPay: 75000, transactionFormat: 'SUBSCRIPTION',
   createDate: new Date(Date.now() - 60000).toISOString(),
   paymentDueDate: new Date(Date.now() + 60000).toISOString(),
   paymentLegs: [{ source: 'CARD_ONLINE', amountKopecks: 75000 }],
  });
  const expired = structuredClone(invoice);
  expired.paymentDueDate = new Date(Date.now() - 1000).toISOString();
  Object.assign(invoice.cardPaymentInfo, { status: 'NEW', declineOutcome: null, declineReason: null });
  const active = runStage('router', reply(read, invoice));
  assert.equal(active[2].payload.directCheckoutActive.amountMinor, 75000);
  assert.equal(active[2].payload.directCheckoutActive.paymentUrl, invoice.cardPaymentInfo.paymentUrl);
  assert.equal(active[5], undefined);
  const statusOnly = runStage('router', reply({ ...read, _directCheckoutRecovery: { ...read._directCheckoutRecovery, includeLink: false } }, invoice));
  assert.equal(statusOnly[2].statusCode, 409);
  assert.equal(statusOnly[2].payload.directCheckoutActive, undefined);
  const terminal = runStage('router', reply(read, expired));
  assert.equal(terminal[2], null);
  const write = terminal[5];
  assert.equal(write.payload[0].productId, productId);
  assert.equal(write.payload[0].amountMinor, 75000);
  assert.equal(acknowledge({ ...write, payload: { acknowledged: false } }).statusCode, 503);
  const archived = acknowledge({ ...write, payload: { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedCount: 1, upsertedId: id } });
  assert.equal(archived.payload.directCheckoutClosure.version, 4);
  assert.equal(archived.payload.directCheckoutClosure.amountMinor, 75000);
  assert.equal(archived.payload.directCheckoutClosure.archived, true);
  for (const unsafe of [
   t => { t.client.id = operationId; },
   t => { t.products[0].id = operationId; },
   t => { t.products[0].discount++; t.discount++; t.toPay--; t.paymentLegs[0].amountKopecks--; },
   t => { t.status = 'PAID'; },
   t => { t.cardPaymentInfo.status = 'NEW'; t.cardPaymentInfo.declineOutcome = null; t.cardPaymentInfo.declineReason = null; },
  ]) {
   const changed = structuredClone(expired);
   unsafe(changed);
   const rejected = runStage('router', reply(read, changed));
   assert.equal(rejected[2].statusCode, 409);
   assert.equal(rejected[5], undefined);
  }
 }
 for (const body of [
  { productId: operationId, amountMinor: 75000 },
  { productId: products[0], amountMinor: 0 },
  { productId: products[0], amountMinor: 75000, action: 'cancel' },
 ]) assert.equal(runStage('prepare', incoming({ directCheckoutRecoveryVersion: 4, transactionId: id, ...body }))[1].statusCode, 400);
});
