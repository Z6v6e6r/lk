import { composeMonthlyFriendshipPromo, monthlyPromoSource } from '../compose_monthly_friendship_promo.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import fs from 'node:fs';
import { monthlyFriendshipSource, monthlyCapacitySource } from '../lib/monthlyFriendshipSource.mjs';
import { monthlyFriendshipCustody as c } from '../lib/monthlyFriendshipCustody.mjs';
import { monthlyOpeningDigest, withMonthlyFriendshipQuota } from '../lib/monthlyFriendshipQuota.mjs';
import { composeMonthlyFriendshipQuota } from '../compose_monthly_friendship_quota.mjs';

const at = '2026-11-02T12:00:00.000Z';
const phone = '+7' + '9990000000';
class Clock extends Date { constructor(...args) { super(...(args.length ? args : [at])); } static now() { return Date.parse(at); } }
const scope = { tenant_id: 'fixture-tenant', counterKey: 'friendship', inventoryId: 'fixture-monthly' };
const fixtureContext = (patch = {}) => ({ action: 'purchase', step: 'piter_reserve_start', ...scope,
  paymentRef: 'fixture-payment', clientId: 'fixture-client', clientPhone: phone, productId: 'fixture-monthly-product', productName: 'Monthly fixture',
  campaignKey: 'fixture-campaign', priceMinor: 980000, productCostMinor: 980000, providerProductCostMinor: 980000,
  discountMinor: 0, releasePhase: null, dailyDropDate: null, totalLimit: 1, stagedRelease: false,
  transactionPayload: { clientPhone: phone, paymentMethod: 'CARD', deposit: 0, offlineTillId: null,
    products: [{ id: 'fixture-monthly-product', type: 'SUBSCRIPTION', count: 1, customAmount: null, discount: 0 }],
    successUrl: 'https://example.test/return', failUrl: 'https://example.test/return' }, token: 'fixture-service-token', ...patch });
const compile = name => vm.runInNewContext('(function(msg,global,env,node){' + monthlyFriendshipSource(name) + '\n})', { URL, Date: Clock, Intl, Buffer });
const atomic = compile('atomic'), purchase = compile('purchase_router');
const clone = x => JSON.parse(JSON.stringify(x));
const stable = c.stable;
const path = (row, key) => key.split('.').reduce((value, k) => value?.[k], row);
function matches(row, query) {
  return Object.entries(query).every(([key, value]) => {
    if (key === '$or') return value.some(part => matches(row, part));
    const current = path(row, key);
    if (value && !Array.isArray(value) && typeof value === 'object' && Object.hasOwn(value, '$exists')) return (current !== undefined) === value.$exists;
    if (value && !Array.isArray(value) && typeof value === 'object' && Object.hasOwn(value, '$lte')) return current <= value.$lte;
    return stable(current) === stable(value);
  });
}
function harness({ enabled = true, closureEnabled = false, rows = [], router = atomic } = {}) {
  const values = new Map([['monthly_friendship_custody_binding', { version: 1, enabled, tenantId: scope.tenant_id, inventoryId: scope.inventoryId }]]);
  const globals = { get: key => values.get(key) }, store = clone(rows), posts = [];
  const run = msg => {
    const output = router(msg, globals, { get: key => closureEnabled
      && ['LK1_SUB_HAB_CHECKOUT_RECOVERY','LK1_SUB_HAB_CHECKOUT_CLOSURE'].includes(key) ? 'true' : undefined }, { warn: () => undefined });
    const port = output.findIndex(x => x !== null); assert.ok(port >= 0); return { port, msg: output[port] };
  };
  const io = edge => {
    const { port, msg } = edge; const payload = msg.payload;
    if (port === 0) { msg.payload = clone(store.filter(row => matches(row, payload))); return msg; }
    if (port === 1 || port === 2) {
      const [query, update, options] = payload; let row = store.find(r => matches(r, query));
      if (!row && options.upsert && store.some(r => r._id === query._id)) { msg.error = { code: 11000 }; msg.payload = null; return msg; }
      if (!row && options.upsert) {
        row = clone(update.$setOnInsert || update.$set); store.push(row);
        msg.payload = { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedCount: 1 }; return msg;
      }
      if (!row) { msg.payload = { acknowledged: true, matchedCount: 0, modifiedCount: 0 }; return msg; }
      const before = stable(row); Object.assign(row, clone(update.$set || {}));
      msg.payload = { acknowledged: true, matchedCount: 1, modifiedCount: before === stable(row) ? 0 : 1 }; return msg;
    }
    throw Error('unexpected I/O');
  };
  const advance = (msg, { stop, provider, max = 60 } = {}) => {
    for (let n = 0; n < max; n++) {
      const edge = run(msg);
      if (stop?.(edge)) return edge;
      if (edge.port === 3) return edge;
      if (edge.port === 4) {
        if (msg.method === 'POST') posts.push(clone({ url: msg.url, payload: msg.payload }));
        if (!provider && !msg.url.includes('/clients?')) return edge;
        const response = msg.url.includes('/clients?') ? { statusCode: 200, body: { number: 0, totalPages: 1, totalElements: 1, last: true, numberOfElements: 1, content: [{ id: msg._summerSubscriptionCtx.clientId || 'fixture-client', phone }] } } : provider(msg); msg.payload = response.body; msg.statusCode = response.statusCode;
        msg.responseUrl = msg.url;
        const routed = purchase(msg, globals, { get: () => undefined }, { warn: () => undefined });
        assert.equal(routed[4], msg);
      } else io(edge);
    }
    throw Error('step bound exceeded');
  };
  return { run, io, advance, globals, values, store, posts };
}
const creation = () => ({ statusCode: 201, body: { id: 'fixture-tx', toPay: 980000,
  paymentUrl: 'https://bank.example.test/pay', paymentDueDate: '2026-11-02T12:30:00.000Z' } });
const start = patch => ({ _summerSubscriptionCtx: fixtureContext(patch) });

test('composed monthly graph persists intent and dispatch before exactly one POST, then reads back result', () => {
  const h = harness(); const result = h.advance(start(), { provider: creation });
  assert.equal(result.port, 3); assert.equal(result.msg.payload.status, 'PAYMENT_PENDING');
  assert.equal(h.posts.length, 1);
  const ledger = h.store.find(r => r.documentType === c.kind); assert.equal(c.validate(ledger), true);
  assert.equal(ledger.operations[0].generation, 1); assert.equal(h.store.filter(r => r.monthlyCustody).length, 1);
  const repeat = h.advance(start()); assert.equal(repeat.msg.payload.status, 'PAYMENT_PENDING'); assert.equal(h.posts.length, 1);
});
test('two concurrent web/native contenders for last slot commit only one reservation and POST', () => {
  const h = harness({ rows: [c.initial(scope, at)] }); const a = start(), b = start({ clientId: 'other', paymentRef: 'other-ref' });
  h.io(h.advance(a, { stop: e => e.port === 0 })); h.io(h.advance(b, { stop: e => e.port === 0 })); // Same inventory snapshot.
  const reserveA = h.run(a), reserveB = h.run(b); assert.equal(reserveA.port, 1); assert.equal(reserveB.port, 1);
  h.io(reserveA); h.io(reserveB);
  assert.equal(h.advance(a, { provider: creation }).msg.payload.status, 'PAYMENT_PENDING');
  const rejected = h.advance(b); assert.equal(rejected.msg.statusCode, 409); assert.equal(h.posts.length, 1);
});
test('committed dispatch with lost ACK never sends or repairs POST and blocks fresh key after TTL', () => {
  const h = harness();
  const edge = h.advance(start(), { stop: e => e.port === 1 && e.msg._summerSubscriptionCtx.step === 'monthly_dispatch_ack' });
  h.io(edge); edge.msg.error = { code: 'ACK_LOST' }; edge.msg.payload = null;
  assert.equal(h.advance(edge.msg).msg.payload.status, 'PROVIDER_UNKNOWN'); assert.equal(h.posts.length, 0);
  assert.equal(h.advance(start()).msg.payload.status, 'PROVIDER_UNKNOWN'); assert.equal(h.posts.length, 0);
  const bypass = h.advance(start({ paymentRef: 'new-ref' })); assert.notEqual(bypass.msg.payload.status, 'PAYMENT_PENDING'); assert.equal(h.posts.length, 0);
});
test('transport timeout never triggers legacy payment-method fallback or a second POST', () => {
  const h = harness(); const result = h.advance(start(), { provider: () => ({ statusCode: 500, body: { message: 'payment method not implemented' } }) });
  assert.equal(result.msg.payload.status, 'PROVIDER_UNKNOWN'); assert.equal(h.posts.length, 1);
  assert.equal(h.advance(start()).msg.payload.status, 'PROVIDER_UNKNOWN'); assert.equal(h.posts.length, 1);
});
test('disabled binding and wrong day fail closed before provider invocation', () => {
  const disabled = harness({ enabled: false }); assert.equal(disabled.advance(start()).msg.statusCode, 503); assert.equal(disabled.posts.length, 0);
  const day = harness(); assert.equal(day.advance(start({ releasePhase: 'daily', dailyDropDate: '2026-11-01' })).msg.statusCode, 503); assert.equal(day.posts.length, 0);
});
test('strict readback requires exact transaction and complete unique linked instance; no payment command', () => {
  const h = harness(); h.advance(start(), { provider: creation });
  const paid = { id: 'fixture-tx', status: 'PAID', client: { id: 'fixture-client' },
    products: [{ id: 'fixture-monthly-product', count: 1, cost: 980000, discount: 0 }], sum: 980000, discount: 0, toPay: 980000, paymentDate: at };
  const instance = { id: 'fixture-issued', transactionId: 'fixture-tx', productId: 'fixture-monthly-product', status: 'ACTIVE' };
  const response = h.advance(start({ step: 'monthly_confirm_start', monthlyScope: scope }), { provider: msg => ({ statusCode: 200,
    body: msg.url.includes('/transactions/') ? paid : { number: 0, totalPages: 1, totalElements: 1, last: true, numberOfElements: 1, content: [instance] } }) });
  assert.equal(response.msg.payload.status, 'PAID'); assert.equal(response.msg.payload.clientSubscriptionId, 'fixture-issued'); assert.equal(h.posts.length, 1);
});
test('partial instance pages do not expose PAID or release the hold', () => {
  const h = harness(); h.advance(start(), { provider: creation });
  const response = h.advance(start({ step: 'monthly_confirm_start', monthlyScope: scope }), { provider: msg => ({ statusCode: 200,
    body: msg.url.includes('/transactions/') ? { id: 'fixture-tx', status: 'PAID', client: { id: 'fixture-client' },
      products: [{ id: 'fixture-monthly-product', count: 1, cost: 980000, discount: 0 }], sum: 980000, discount: 0, toPay: 980000, paymentDate: at }
      : { number: 0, totalPages: 1, totalElements: 1, last: true, numberOfElements: 1, content: [] } }) });
  assert.equal(response.msg.payload.status, 'PROVIDER_UNKNOWN');
  assert.equal(h.store.find(r => r.documentType === c.kind).operations[0].state, 'PAYMENT_PENDING'); assert.equal(h.posts.length, 1);
});
test('capacity probe reuses launch/daily calendar and does not expire new custody holds', () => {
  const probe = vm.runInNewContext(monthlyCapacitySource() + '\nmonthlyCapacityProbe;', { Date: Clock, Intl });
  const ctx = fixtureContext();
  const pending = { ...scope, productId: ctx.productId, status: 'PAYMENT_PENDING', createdAt: '2026-01-01T00:00:00.000Z', expiresAt: '2026-01-01T01:00:00.000Z' };
  assert.equal(probe({ _summerSubscriptionCtx: clone(ctx), payload: [pending] }, { get: () => undefined }).ok, true);
  const held = probe({ _summerSubscriptionCtx: clone(ctx), payload: [{ ...pending, monthlyCustodyHold: true }] }, { get: () => undefined });
  assert.equal(held[1].statusCode, 409);
});
test('legacy monthly storefront without clientId resolves exact provider client before reservation', () => {
  const h = harness(); const result = h.advance(start({ clientId: null }), { provider: creation });
  assert.equal(result.msg.payload.status, 'PAYMENT_PENDING'); assert.equal(h.posts.length, 1);
  assert.equal(h.store.find(r => r.documentType === c.kind).operations[0].request.clientId, 'fixture-client');
});
test('unattributed UNKNOWN uses non-success HTTP so legacy storefront cannot interpret absent amount as free settlement', () => {
  const h = harness(); const msg = start({ step: 'monthly_dispatch_ack' });
  msg.error = { code: 'lost' }; const result = h.advance(msg);
  assert.equal(result.msg.statusCode, 503); assert.equal(result.msg.payload.ok, false); assert.equal(h.posts.length, 0);
});
test('daily date changes exactly at Moscow 10:00 and forced daily start preserves existing capacity rules', () => {
  const source = monthlyCapacitySource();
  function probeAt(now, ctx, rows) {
    class At extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return Date.parse(now); } }
    const probe = vm.runInNewContext(source + '\nmonthlyCapacityProbe;', { Date: At, Intl });
    return probe({ _summerSubscriptionCtx: clone(ctx), payload: rows }, { get: () => undefined });
  }
  const ctx = fixtureContext({ stagedRelease: true, launchLimit: 3, dailyLimit: 1, dailyDropDate: '2026-11-02',
    forcedDailyDropStartsAt: '2026-11-02T07:00:00.000Z' });
  const launch = probeAt('2026-11-02T06:59:59.999Z', ctx, []);
  assert.equal(launch.context.releasePhase, 'launch'); assert.equal(launch.context.remainingBefore, 3);
  const daily = probeAt('2026-11-02T07:00:00.000Z', ctx, []);
  assert.equal(daily.context.releasePhase, 'daily'); assert.equal(daily.context.remainingBefore, 1);
  const hold = { ...scope, productId: ctx.productId, status: 'PAYMENT_PENDING', releasePhase: 'launch',
    monthlyCustodyHold: true, createdAt: '2026-10-31T12:00:00.000Z' };
  assert.equal(probeAt('2026-11-02T07:00:00.000Z', ctx, [hold])[1].statusCode, 409);
});
test('actual confirmation resolver and token response enter strict monthly readback', () => {
  const h = harness(); h.advance(start(), { provider: creation });
  const record = clone(h.store.find(r => r.monthlyCustody));
  const msg = { _summerSubscriptionCtx: { action: 'confirm', step: 'resolve_record', counterKey: 'friendship',
    inventoryId: scope.inventoryId, paymentRef: 'fixture-payment' }, payload: [record], _paymentPollingAdmitted: true };
  const resolver = compile('confirm_resolve');
  const token = resolver(msg, h.globals, { get: key => key === 'VIVACRM_TOKEN_REQUEST_BODY' ? 'grant_type=fixture' : undefined }, { warn: () => undefined });
  assert.equal(token[0], msg); assert.equal(msg._summerSubscriptionCtx.monthlyAfterToken, true);
  assert.deepEqual(clone(msg._summerSubscriptionCtx.monthlyScope), scope);
  msg.statusCode = 200; msg.payload = { access_token: 'fixture-service-token' };
  const routed = purchase(msg, h.globals, { get: () => undefined }, { warn: () => undefined });
  assert.equal(routed[4], msg); assert.equal(msg._summerSubscriptionCtx.step, 'monthly_confirm_start');
  const edge = h.advance(msg); assert.equal(edge.port, 4); assert.match(edge.msg.url, /\/transactions\/fixture-tx$/); assert.equal(edge.msg.method, 'GET');
});
test('duplicate unrelated subscription IDs make the paginated snapshot incomplete', () => {
  const h = harness(); h.advance(start(), { provider: creation });
  const unrelated = { id: 'unrelated', productId: 'other', transactionId: 'other-tx', status: 'ACTIVE' };
  const response = h.advance(start({ step: 'monthly_confirm_start', monthlyScope: scope }), { provider: msg => ({ statusCode: 200,
    body: msg.url.includes('/transactions/') ? { id: 'fixture-tx', status: 'PAID', client: { id: 'fixture-client' },
      products: [{ id: 'fixture-monthly-product', count: 1, cost: 980000, discount: 0 }], sum: 980000, discount: 0, toPay: 980000, paymentDate: at }
      : { number: 0, totalPages: 1, totalElements: 3, last: true, numberOfElements: 3, content: [unrelated, unrelated,
        { id: 'fixture-issued', productId: 'fixture-monthly-product', transactionId: 'fixture-tx', status: 'ACTIVE' }] } }) });
  assert.equal(response.msg.payload.status, 'PROVIDER_UNKNOWN'); assert.equal(h.posts.length, 1);
});
const receiveCreation = (msg, id = 'fixture-tx') => {
  msg.statusCode = 201; msg.responseUrl = msg.url; msg.payload = { ...creation().body, id }; return msg;
};
test('another buyer changing the aggregate while A response CAS waits cannot lose A transaction', () => {
  const h = harness();
  const a = h.advance(start({ totalLimit: 2 })); assert.equal(a.port, 4); receiveCreation(a.msg);
  const resultCas = h.advance(a.msg, { stop: e => e.port === 1 && e.msg._summerSubscriptionCtx.step === 'monthly_result_ack' });
  const b = h.advance(start({ totalLimit: 2, clientId: 'fixture-second', paymentRef: 'fixture-second-payment' })); assert.equal(b.port, 4);
  h.io(resultCas); assert.equal(resultCas.msg.payload.matchedCount, 0);
  const recovered = h.advance(resultCas.msg); assert.equal(recovered.msg.payload.transactionId, 'fixture-tx');
  assert.equal(recovered.msg.payload.status, 'PAYMENT_PENDING'); assert.equal(h.posts.length, 2);
  const l = h.store.find(r => r.documentType === c.kind); assert.equal(l.operations.length, 2);
  assert.equal(l.operations.find(o => o.request.paymentRef === 'fixture-payment').transactionId, 'fixture-tx');
  assert.equal(l.operations.find(o => o.request.paymentRef === 'fixture-second-payment').state, 'DISPATCHING');
});
test('restart after immutable provider observation recovers the exact response without another POST', () => {
  const h = harness(); const sent = h.advance(start()); receiveCreation(sent.msg);
  const boundary = h.advance(sent.msg, { stop: e => e.port === 0 && e.msg._summerSubscriptionCtx.step === 'monthly_result_readback' });
  assert.equal(boundary.port, 0); assert.equal(h.store.find(r => r.documentType === c.kind).operations[0].state, 'DISPATCHING');
  const observation = h.store.find(r => r.documentType === 'MONTHLY_FRIENDSHIP_PROVIDER_OBSERVATION_V1');
  assert.equal(observation.response.transactionId, 'fixture-tx'); assert.equal(JSON.stringify(observation).includes('fixture-service-token'), false);
  assert.equal(observation.paymentRef, undefined); assert.equal(observation.inventoryId, undefined);
  const recovery = h.advance(start()); assert.equal(recovery.msg.payload.transactionId, 'fixture-tx');
  assert.equal(recovery.msg.payload.status, 'PAYMENT_PENDING'); assert.equal(h.posts.length, 1);
});
test('old transaction already owned by a legacy purchase cannot bind a fresh paymentRef', () => {
  const h = harness({ rows: [{ _id: 'legacy-old-sale', inventoryId: 'previous-inventory', counterKey: 'friendship',
    paymentRef: 'legacy-ref', transactionId: 'fixture-tx', status: 'PAID', clientSubscriptionId: 'legacy-issued' }] });
  const result = h.advance(start(), { provider: creation });
  assert.equal(result.msg.statusCode, 409); assert.equal(result.msg.payload.code, 'MONTHLY_FRIENDSHIP_IDENTITY_ALREADY_OWNED');
  assert.equal(h.store.find(r => r.documentType === c.kind).operations[0].transactionId, null); assert.equal(h.posts.length, 1);
});
test('contradictory provider page metadata cannot prove client uniqueness or issuance', () => {
  for (const patch of [{ last: false }, { numberOfElements: 2 }]) {
    const h = harness(); const first = h.run(start()); assert.equal(first.port, 4);
    first.msg.statusCode = 200; first.msg.responseUrl = first.msg.url;
    first.msg.payload = { number: 0, totalPages: 1, totalElements: 1, numberOfElements: 1, last: true,
      content: [{ id: 'fixture-client', phone }], ...patch };
    assert.equal(h.advance(first.msg).msg.payload.code, 'MONTHLY_FRIENDSHIP_CLIENT_LOOKUP_INCOMPLETE'); assert.equal(h.posts.length, 0);
    const paid = harness(); paid.advance(start(), { provider: creation });
    const outcome = paid.advance(start({ step: 'monthly_confirm_start', monthlyScope: scope }), { provider: msg => ({ statusCode: 200,
      body: msg.url.includes('/transactions/') ? { id: 'fixture-tx', status: 'PAID', client: { id: 'fixture-client' },
        products: [{ id: 'fixture-monthly-product', count: 1, cost: 980000, discount: 0 }], sum: 980000, discount: 0, toPay: 980000, paymentDate: at }
      : { number: 0, totalPages: 1, totalElements: 1, numberOfElements: 1, last: true,
        content: [{ id: 'fixture-issued', productId: 'fixture-monthly-product', transactionId: 'fixture-tx', status: 'ACTIVE' }], ...patch } }) });
    assert.equal(outcome.msg.payload.code, 'MONTHLY_FRIENDSHIP_INSTANCE_SNAPSHOT_INCOMPLETE'); assert.equal(paid.posts.length, 1);
  }
});
test('failed response ID never claims transaction ownership; valid 2xx without URL retains its identity', () => {
  const failed = harness(); failed.advance(start(), { provider: () => ({ statusCode: 500, body: { id: 'not-attributable', toPay: 980000 } }) });
  const observation = failed.store.find(r => r.documentType === 'MONTHLY_FRIENDSHIP_PROVIDER_OBSERVATION_V1');
  assert.equal(observation.response.transactionId, null);
  assert.equal(failed.store.some(r => r.documentType === 'MONTHLY_FRIENDSHIP_IDENTITY_V1'), false);
  const attributable = harness(); attributable.advance(start(), { provider: () => ({ statusCode: 201, body: { id: 'attributable', toPay: 980000 } }) });
  assert.equal(attributable.store.find(r => r.documentType === c.kind).operations[0].transactionId, 'attributable');
  assert.equal(attributable.store.find(r => r.documentType === 'MONTHLY_FRIENDSHIP_IDENTITY_V1').identityValue, 'attributable');
});

test('monthly owner frees an expired provider-terminal reserve through the aggregate, then reads it back', () => {
  const request = {
    ...scope,paymentRef:'fixture-payment',clientId:'00000000-0000-4000-8000-000000000033',clientPhone:phone,
    productId:'b2e6a9d4-53b5-4f79-87ec-3fb076381e9b',productName:'Fixture',campaignKey:'fixture-campaign',
    amountMinor:980000,providerProductCostMinor:980000,discountMinor:0,releasePhase:null,dailyDropDate:null,counterEpoch:null,
    providerPayload:{clientPhone:phone,paymentMethod:'WIDGET',deposit:0,offlineTillId:null,
      products:[{id:'b2e6a9d4-53b5-4f79-87ec-3fb076381e9b',type:'SUBSCRIPTION',count:1,customAmount:null,discount:0}]},
  };
  const time = Date.parse(at);
  const createdAt=new Date(time-3600000).toISOString();
  const expiresAt=new Date(time-60000).toISOString();
  const id='00000000-0000-4000-8000-000000000055';
  const paymentUrl='https://pay.vivacrm.ru/fixture';
  const l = c.initial(scope,createdAt);
  const reserved=c.reserve(l,request,{...scope,ledgerRevision:l.revision,remaining:1},createdAt).next;
  const dispatched=c.dispatch(reserved,request,createdAt).next;
  const pending=c.result(dispatched,request,{statusCode:200,transactionId:id,amountMinor:980000,paymentUrl,expiresAt},createdAt).next;
  const h=harness({closureEnabled:true,rows:[pending]});
  const transaction={
    id,status:'UNPAID',client:{id:request.clientId,phone},products:[{id:request.productId,type:'SUBSCRIPTION',count:1,cost:980000,discount:0}],
    sum:980000,toPay:980000,discount:0,deposit:0,createDate:createdAt,paymentDueDate:expiresAt,processingStatus:null,
    possibleDoublePayment:false,receiptPending:false,paymentMethod:'CARD',transactionFormat:'SUBSCRIPTION',
    paymentLegs:[{source:'CARD_ONLINE',amountKopecks:980000}],purchasedServices:[],receipts:[],executedSurcharges:[],
    paidByOtherSaleBookingIds:[],transactionRefunds:[],cardPaymentInfo:{paymentId:'fixture-payment-id',paymentUrl,status:'REJECTED',
      declineOutcome:'EXPIRED',declineReason:'OTHER',declineMessage:null},
  };
  const confirmation=()=>start({step:'monthly_confirm_start',monthlyScope:scope,clientId:request.clientId,productId:request.productId});
  // The earlier SMS response may have contained only a UUID and amount.
  const unknown=c.result(dispatched,request,{statusCode:201,transactionId:id,amountMinor:980000},createdAt).next;
  const partial=harness({closureEnabled:true,rows:[unknown]});
  const readOnly=()=>({statusCode:200,body:{...transaction,paymentMethod:'WIDGET'}});
  const expired=partial.advance(confirmation(),{provider:readOnly});
  assert.equal(expired.msg.payload.checkoutReset?.transactionId,id);
  assert.equal(partial.posts.length,0);
  assert.equal(c.countingRows(partial.store,scope).length,0);
  assert.equal(c.countingRows(h.store,scope).length,1);
  const stale=h.advance(confirmation(),{provider:()=>({statusCode:200,body:{...transaction,processingStatus:'PROCESSING'}})});
  assert.equal(stale.msg.payload.checkoutReset,undefined);
  assert.equal(c.countingRows(h.store,scope).length,1);
  const result=h.advance(confirmation(),{provider:()=>({statusCode:200,body:transaction})});
  assert.equal(result.msg.payload.status,'FAILED');
  assert.equal(result.msg.payload.checkoutReset.transactionId,id);
  assert.equal(result.msg.payload.paymentUrl,null);
  assert.equal(h.store.find(row=>row.documentType===c.kind).operations[0].state,'CLOSED_UNPAID');
  assert.equal(c.countingRows(h.store,scope).length,0);
  assert.equal(h.posts.length,0);
  const replay=h.advance(confirmation(),{provider:()=>({statusCode:200,body:transaction})});
  assert.deepEqual(clone(replay.msg.payload.checkoutReset),clone(result.msg.payload.checkoutReset));
});

test('public polling keeps durable admission for the expired monthly owner while legacy links still archive locally', () => {
  const confirm = compile('confirm_resolve'), poll = compile('poll_admit');
  const ackSource = fs.readFileSync(new URL('../nodered_games_nodes/fn_tournament_subscription_poll_ack.js',import.meta.url), 'utf8');
  const ack = new Function('msg', ackSource);
  const h = harness({closureEnabled:true});
  const env = { get: key => key === 'VIVACRM_TOKEN_REQUEST_BODY' ? 'grant_type=fixture'
    : ['LK1_SUB_HAB_CHECKOUT_RECOVERY','LK1_SUB_HAB_CHECKOUT_CLOSURE'].includes(key) ? 'true' : undefined };
  const ctx = {action:'confirm',step:'resolve_record',counterKey:'friendship',inventoryId:scope.inventoryId,paymentRef:'fixture-payment'};
  const ledgerId = c.id(scope.tenant_id, scope.inventoryId);
  const record = {
    _id: ledgerId + ':' + ctx.paymentRef, paymentRef:ctx.paymentRef, transactionId:'fixture-tx',
    counterKey:'friendship',inventoryId:scope.inventoryId,clientId:'fixture-client',clientPhone:phone,
    productId:'b2e6a9d4-53b5-4f79-87ec-3fb076381e9b',createdAt:'2026-11-02T11:00:00.000Z',expiresAt:'2026-11-02T11:30:00.000Z',
    status:'PAYMENT_PENDING',monthlyCustody:{version:1,ledgerId,tenantId:scope.tenant_id},
  };
  const node = {warn:()=>undefined};
  const admit = row => {
    const input={_summerSubscriptionCtx:{...ctx},payload:[row]};
    const selected=confirm(input,h.globals,env,node);
    assert.ok(selected[4]);
    return poll(selected[4],h.globals,env,node);
  };
  const noLink={...record,expiresAt:null,paymentUrl:null};
  assert.equal(admit(noLink)[0]._paymentPollingClaim.dispatch,true);
  const early=admit({...noLink,createdAt:'2026-11-02T11:50:00.000Z'})[0];
  assert.equal(early?.payload[1]?.$set?.paymentPolling?.nextMonthlyCheckAt,undefined);
  const claimed = admit(record)[0];
  assert.ok(claimed._paymentPollingClaim.dispatch);
  assert.equal(claimed.payload[0].transactionId,record.transactionId);
  assert.equal(claimed.payload[2].upsert,false);
  const saved={...record,paymentPolling:clone(claimed.payload[1].$set.paymentPolling)};
  const [proven] = ack({...claimed,payload:saved});
  const [token] = confirm(proven,h.globals,env,node);
  assert.equal(token._summerSubscriptionCtx.monthlyAfterToken,true);
  assert.equal(token._summerSubscriptionCtx.step,'token_confirm');
  assert.equal(admit(saved)[1]._paymentPollingStopped,true);
  const legacy={...record,_id:'legacy',monthlyCustody:undefined};
  assert.equal(admit(legacy)[0]._paymentPollingClaim.dispatch,false);
  assert.equal(admit({...record,expiresAt:'2026-11-02T12:15:00.000Z'})[0]._paymentPollingClaim.dispatch,false);
  assert.equal(admit({...record,monthlyCustody:{...record.monthlyCustody,tenantId:'foreign'}})[0]._paymentPollingClaim.dispatch,false);
});

function openingFixture(day = '2026-12-15', refundRestoresCapacity = true) {
  const inventoryId = 'ab_leto_20260910_epoch_friendship';
  const productId = 'b2e6a9d4-53b5-4f79-87ec-3fb076381e9b';
  const uid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
  const owner = { version: 1, tenantId: scope.tenant_id, owner: 'fixture', enabled: true,
    inventoryId, productId, costMinor: 980000, ledgerId: c.id(scope.tenant_id, inventoryId), writer: 'piter_atomic_router_20260903' };
  const epoch = { startedAt: '2026-12-10T21:00:00.000Z', limit: 7, active: uid(1),
    refunded: uid(2), expired: [uid(3),uid(4),uid(5)], refundRestoresCapacity };
  const digest = monthlyOpeningDigest({ ...owner, epoch });
  const values = { monthly_friendship_custody_binding: owner, subscription_counter_epoch_started_at: '2026-09-11T04:39:55.976Z',
    summer_subscription_sales_20260909_enabled: true };
  const globals = { get: key => values[key] };
  const env = { get: key => key === 'LK1_MONTHLY_FRIENDSHIP_BINDING' ? JSON.stringify({ ...owner, epoch })
    : key === 'VIVACRM_TOKEN_REQUEST_BODY' ? 'fixture-only' : undefined };
  const ctx = fixtureContext({ inventoryId, productId, stagedRelease: true, dailyLimit: 7, launchLimit: 150,
    dailyDropDate: day, forcedDailyDropStartsAt: values.subscription_counter_epoch_started_at,
    dailyCapEnabled: false, releasePhase: 'daily', saleType: 'summer_campaign', planKey: 'friendship' });
  ctx.transactionPayload.products[0].id = productId;
  const legacy = { counterKey: 'friendship', inventoryId, productId, createdAt: epoch.startedAt, status: 'PAID' };
  const ledger = c.initial({ ...scope, inventoryId }, '2026-12-15T08:00:00.000Z');
  const rows = [ledger, ...Array.from({ length: 11 }, (_, i) => ({ ...legacy, transactionId: uid(20+i),
    createdAt: '2026-12-10T20:59:59.999Z' })), { ...legacy, transactionId: epoch.refunded },
    ...epoch.expired.map(transactionId => ({ ...legacy, transactionId, status: 'FAILED' }))];
  class Today extends Date {
    constructor(...args) { super(...(args.length ? args : [day + 'T09:00:00Z'])); }
    static now() { return Date.parse(day + 'T09:00:00Z'); }
  }
  const run = (name, msg) => {
    const source = withMonthlyFriendshipQuota(name, monthlyFriendshipSource(name), digest);
    const fn = vm.runInNewContext('(function(msg,global,env,node){' + source + '\n})', { URL, Buffer, Intl, Date: Today });
    return fn(msg, globals, env, { warn: () => {} });
  };
  const status = () => run('status_response', { payload: rows, _summerSubscriptionCtx: {
    counters: [clone(ctx)], singleCounter: true, selectedCounterKey: 'friendship' } })[0].payload;
  const limit = () => run('purchase_limit', { payload: rows, _summerSubscriptionCtx: clone(ctx) });
  const reserve = (n, promo = false) => {
    const request = { ...scope, inventoryId, productId, productName: ctx.productName, campaignKey: ctx.campaignKey,
      paymentRef: 'quota-' + n, clientId: 'client-' + n, clientPhone: phone, amountMinor: 980000,
      providerProductCostMinor: 980000, discountMinor: 0, releasePhase: 'daily', dailyDropDate: day,
      counterEpoch: null, providerPayload: ctx.transactionPayload };
    if (promo) {
      request.amountMinor = 882000;
      request.discountMinor = 98000;
      request.providerPayload = clone(request.providerPayload);
      request.providerPayload.promoCode = 'FIXTURE10';
      delete request.providerPayload.products[0].discount;
      values.summer_subscription_friendship_promo_enabled = true;
    }
    const msg = { payload: rows, _summerSubscriptionCtx: { ...clone(ctx), step: 'monthly_found',
      productCostMinor: request.amountMinor, priceMinor: request.amountMinor, discountMinor: request.discountMinor,
      clientId: request.clientId, paymentRef: request.paymentRef, monthlyRequest: request } };
    return run('atomic', msg);
  };
  return { rows, epoch, owner, values, ctx, status, limit, reserve };
}

test('seven-place Friendship quota resets for the next 10:00 Moscow daily window', () => {
  const a = openingFixture();
  assert.equal(a.status().paidCount, 0);
  assert.equal(a.status().reservedCount, 0);
  assert.equal(a.status().remainingCount, 7);
  assert.equal(a.status().dailyDropActive, true);
  assert.equal(a.status().dailyLimit, 7);
  assert.equal(a.status().dailyDropDate, '2026-12-15');
  assert.equal(a.limit()[0]._summerSubscriptionCtx.remainingBefore, 7);
  const [query, update] = a.reserve(1)[1].payload;
  a.rows[0] = { ...query, ...update.$set };
  assert.equal(a.status().reservedCount, 1);
  assert.equal(a.status().remainingCount, 6);
  // The next window starts at 10:00 Moscow: the previous day's hold is not carried.
  const next = openingFixture('2026-12-16');
  next.rows[0] = a.rows[0];
  const status = next.status();
  assert.equal(status.paidCount, 0);
  assert.equal(status.reservedCount, 0);
  assert.equal(status.remainingCount, 7);
  assert.equal(status.dailyDropActive, true);
  assert.equal(status.dailyDropDate, '2026-12-16');
  assert.equal(next.limit()[0]._summerSubscriptionCtx.remainingBefore, 7);
  next.epoch.refundRestoresCapacity = false;
  assert.equal(next.status().canPurchase, false);
});

test('paid seats leave the daily window at the Moscow 10:00 boundary', () => {
  const f = openingFixture('2026-12-15');
  const [query, update] = f.reserve(1)[1].payload;
  f.rows[0] = { ...query, ...update.$set };
  const op = f.rows[0].operations[0];
  Object.assign(op, { state: 'PAID', generation: 1, attemptedAt: '2026-12-15T09:00:05.000Z',
    transactionId: '00000000-0000-4000-8000-000000000101',
    subscriptionId: '00000000-0000-4000-8000-000000000102',
    confirmedAt: '2026-12-15T09:01:00.000Z', paidAt: '2026-12-15T09:01:00.000Z' });
  assert.equal(f.status().paidCount, 1);
  assert.equal(f.status().remainingCount, 6);
  assert.equal(f.limit()[0]._summerSubscriptionCtx.remainingBefore, 6);
  const next = openingFixture('2026-12-16');
  next.rows[0] = f.rows[0];
  assert.equal(next.status().paidCount, 0);
  assert.equal(next.status().remainingCount, 7);
});

test('same last slot is fenced by ledger CAS and a fresh probe rejects oversell', () => {
  const f = openingFixture();
  for (let n = 0; n < 7; n++) {
    const [query, update] = f.reserve(n)[1].payload;
    assert.equal(stable(query), stable(f.rows[0]));
    if (n === 6) assert.equal(stable(f.reserve(7)[1].payload[0]), stable(query));
    f.rows[0] = { ...query, ...update.$set };
  }
  assert.equal(f.status().canPurchase, false);
  assert.equal(f.status().remainingCount, 0);
  assert.equal(f.limit()[1].statusCode, 409);
  assert.equal(f.reserve(7)[3].statusCode, 409);
});

test('monthly status and create both fail closed on missing custody, unknown receipt or scope drift', () => {
  for (const change of [
    f => { f.rows.push({ ...f.rows.at(-1), transactionId: 'new-legacy' }); },
    f => { f.epoch.active = f.epoch.active.replace(/1$/, '9'); },
    f => { f.rows.shift(); }, f => { f.rows.pop(); }, f => { f.rows.push(f.rows.at(-1)); },
    f => { f.rows.at(-1).status = 'PAYMENT_PENDING'; }, f => { f.epoch.active = f.epoch.refunded; },
    f => { f.owner.enabled = false; }, f => { f.owner.tenantId = 'other'; },
    f => { f.epoch.startedAt = at; }, f => { f.epoch.limit = 8; },
    f => { delete f.epoch.refundRestoresCapacity; }, f => { f.ctx.productId = 'wrong'; },
  ]) {
    const f = openingFixture();
    change(f);
    assert.equal(f.status().canPurchase, false);
    assert.equal(f.limit()[1].statusCode, 503);
  }
  assert.throws(() => composeMonthlyFriendshipQuota(Buffer.from('[]'), 'drift'), /GRAPH_DRIFT/);
  assert.throws(() => withMonthlyFriendshipQuota('atomic', '', '0'.repeat(64)), /ANCHOR_DRIFT/);
});

test('promo shares the ordinary monthly quota and a claim cannot dispatch after reconciliation drift', () => {
  const f = openingFixture();
  const [query, update] = f.reserve(1, true)[1].payload;
  f.rows[0] = { ...query, ...update.$set };
  assert.equal(f.status().reservedCount, 1);
  assert.equal(f.limit()[0]._summerSubscriptionCtx.remainingBefore, 6);
  assert.equal(f.reserve(1, true)[1].payload[1].$set.operations[0].state, 'DISPATCHING');
  f.rows.pop();
  assert.equal(f.reserve(1, true)[3].statusCode, 503);
});

test('monthly SMS partial create recovers only the claimed invoice by GET, never by another POST', () => {
  const id = '00000000-0000-4000-8000-000000000055';
  const clientId = '00000000-0000-4000-8000-000000000033';
  const productId = 'b2e6a9d4-53b5-4f79-87ec-3fb076381e9b';
  const url = 'https://pay.vivacrm.ru/fixture';
  const request = {clientId,productId,transactionPayload:{...fixtureContext().transactionPayload,
    paymentMethod:'SMS', products:[{id:productId,type:'SUBSCRIPTION',count:1,customAmount:null,discount:0}]}};
  const tx = {id,client:{id:clientId,phone},status:'WAITING',transactionFormat:'SUBSCRIPTION',
    paymentMethod:'SMS',products:[{id:productId,type:'SUBSCRIPTION',count:1,cost:980000,discount:0}],
    processingStatus:null,possibleDoublePayment:false,receiptPending:false,createDate:at,
    paymentDueDate:'2026-11-02T15:20:00.123456+03:00',deposit:0,sum:980000,toPay:980000,discount:0,
    transactionRefunds:[],purchasedServices:[],receipts:[],executedSurcharges:[],paidByOtherSaleBookingIds:[],
    paymentLegs:[{source:'CARD_ONLINE',amountKopecks:980000}],
    cardPaymentInfo:{status:'NEW',paymentId:'fixture',paymentUrl:url}};
  for (const patch of [null,{status:'PAID'},{clientId:id},{refundSum:1},{toPay:1},{id:clientId},
    {state:'UNPAID'},{paymentMethod:'WIDGET'},{paymentUrl:'https://pay.vivacrm.ru/other'},
    {paymentLegs:[]},{processingStatus:'BUSY'},{cardPaymentInfo:{...tx.cardPaymentInfo,status:'REJECTED'}}]) {
    const h = harness({closureEnabled:true});
    let gets = 0;
    const edge = h.advance(start(request),{provider:m=>{
      if (m.method==='POST') return {statusCode:201,body:{id,toPay:980000}};
      assert.equal(m.url,'https://api.vivacrm.ru/api/v1/transactions/'+id);
      gets++;
      return {statusCode:200,body:{...tx,...patch}};
    }});
    assert.equal(h.posts.length,1); assert.equal(gets,1);
    const saved=h.store.find(r=>r.documentType===c.kind).operations[0];
    assert.equal(saved.transactionId,id);
    if (patch) {
      assert.equal(saved.state,'PROVIDER_UNKNOWN'); assert.ok(!edge.msg.payload.paymentUrl);
    } else {
      assert.equal(saved.state,'PAYMENT_PENDING');
      assert.equal(saved.expiresAt,'2026-11-02T12:20:00.123Z');
      const replay = h.advance(start(request));
      assert.equal(replay.msg.payload.transactionId,id);
      assert.equal(replay.msg.payload.paymentUrl,url);
      assert.equal(h.posts.length,1);
      assert.equal(edge.msg.payload.paymentUrl,url);
    }
  }
});

const promoRouter = vm.runInNewContext('(function(msg,global,env,node){'
  + monthlyPromoSource('atomic', monthlyFriendshipSource('atomic')) + '\n})', { URL, Date: Clock, Intl, Buffer });
const promoProduct = 'b2e6a9d4-53b5-4f79-87ec-3fb076381e9b';
const promoRef = 'zero-00000000-0000-4000-8000-000000000022';

test('admin promo uses the ordinary SMS channel from preview through one guarded create and invoice readback', () => {
  const prepare = new Function('msg', 'global', 'env', monthlyPromoSource('prepare',
    fs.readFileSync('scripts/nodered_games_nodes/fn_tournament_subscription_purchase_prepare.js', 'utf8')));
  const quote = { productId: promoProduct, sumMinor: 980000, discountMinor: 98000, toPayMinor: 882000 };
  const globals = { get: key => ['summer_subscription_ab_leto_20260903_release_enabled',
    'summer_subscription_friendship_promo_enabled'].includes(key) ? true : undefined };
  const prepared = prepare({ payload: { counterKey: 'friendship', clientPhone: phone,
    paymentMethod: 'CASH', transactionPaymentMethod: 'WIDGET', promoCode: 'TEST10', expectedPromoQuote: quote } },
    globals, { get: () => undefined })[0]._summerSubscriptionCtx;
  assert.equal(prepared.transactionPaymentMethod, 'SMS');
  const id = '00000000-0000-4000-8000-000000000055';
  const clientId = '00000000-0000-4000-8000-000000000033';
  for (const mode of ['active', 'wrongDiscount', 'wrongMethod', 'rejected', 'lost']) {
    const h = harness({ closureEnabled: true, router: promoRouter });
    h.values.set('summer_subscription_friendship_promo_enabled', true);
    const msg = start({ step: 'load_products', clientId, productId: promoProduct, paymentRef: promoRef,
      promoCode: prepared.promoCode, expectedPromoQuote: prepared.expectedPromoQuote,
      transactionPaymentMethod: prepared.transactionPaymentMethod });
    msg.statusCode = 200;
    msg.payload = [{ id: promoProduct, name: 'Monthly', cost: 980000, type: 'SUBSCRIPTION' }];
    const preview = purchase(msg, h.globals)[0];
    assert.equal(preview.url, 'https://api.vivacrm.ru/api/v1/transactions/preview');
    const payload = clone(preview.payload);
    assert.equal(payload.paymentMethod, 'SMS');
    assert.equal(payload.promoCode, 'TEST10');
    assert.equal('discount' in payload.products[0], false);
    preview.statusCode = 200;
    preview.payload = { sumKopecks: 980000, discountKopecks: 98000, toPayKopecks: 882000 };
    const accepted = purchase(preview, h.globals)[4];
    const replay = clone(accepted);
    const url = 'https://pay.vivacrm.ru/fixture';
    const result = h.advance(accepted, { provider: m => {
      if (m.method === 'POST') {
        assert.deepEqual(clone(m.payload), payload);
        if (mode === 'lost') m.error = { code: 'TIMEOUT' };
        if (['lost', 'rejected'].includes(mode)) return { statusCode: 422, body: { message: 'do not persist' } };
        return { statusCode: 201, body: { id, toPay: 882000 } };
      }
      assert.equal(m.url, 'https://api.vivacrm.ru/api/v1/transactions/' + id);
      return { statusCode: 200, body: { id, client: { id: clientId, phone }, status: 'WAITING',
        transactionFormat: 'SUBSCRIPTION', paymentMethod: mode === 'wrongMethod' ? 'WIDGET' : 'SMS',
        products: [{ id: promoProduct, type: 'SUBSCRIPTION', count: 1, cost: 980000, discount: 98000 }],
        processingStatus: null, possibleDoublePayment: false, receiptPending: false, createDate: at,
        paymentDueDate: '2026-11-02T15:20:00.123456+03:00', deposit: 0, sum: 980000, toPay: 882000,
        discount: mode === 'wrongDiscount' ? 0 : 98000, transactionRefunds: [], purchasedServices: [],
        receipts: [], executedSurcharges: [], paidByOtherSaleBookingIds: [],
        paymentLegs: [{ source: 'CARD_ONLINE', amountKopecks: 882000 }],
        cardPaymentInfo: { status: 'NEW', paymentId: 'fixture', paymentUrl: url } } };
    } });
    assert.equal(result.msg.payload.paymentUrl ?? null, mode === 'active' ? url : null, mode);
    const observation = h.store.find(r => r.documentType === 'MONTHLY_FRIENDSHIP_PROVIDER_OBSERVATION_V1');
    assert.equal(observation.response.statusCode, mode === 'lost' ? 0 : mode === 'rejected' ? 422 : 201);
    assert.ok(!JSON.stringify(h.store).includes('do not persist'));
    h.advance(replay);
    assert.equal(h.posts.length, 1);
  }
  assert.throws(() => composeMonthlyFriendshipPromo(Buffer.from('[]'), 'test'), /GRAPH_DRIFT/);
  assert.throws(() => monthlyPromoSource('prepare', ''), /SOURCE_DRIFT/);
});

test('confirmation of an archived no-invoice attempt is read-only and requires exact operator evidence', () => {
  const confirm = new Function('msg', 'global', 'env', 'node', monthlyPromoSource('confirm', monthlyFriendshipSource('confirm_resolve')));
  const prepare = new Function('msg', 'global', 'env',
    fs.readFileSync('scripts/nodered_games_nodes/fn_tournament_subscription_confirm_prepare.js', 'utf8'));
  const ctx = prepare({ payload: { counterKey: 'friendship', planType: 'friendship', paymentRef: promoRef } },
    { get: key => key === 'subscription_counter_epoch_started_at' ? at : undefined }, { get: () => undefined })[0]._summerSubscriptionCtx;
  assert.equal(ctx.productId, null);
  const owner = { version: 1, enabled: true, inventoryId: ctx.inventoryId, productId: promoProduct,
    tenantId: scope.tenant_id, ledgerId: c.id(scope.tenant_id, ctx.inventoryId) };
  const row = { ...ctx, productId: promoProduct, _id: owner.ledgerId + ':' + promoRef, inventoryId: ctx.inventoryId + ':no-invoice',
    tenant_id: scope.tenant_id, clientId: 'fixture', amountMinor: 882000, createdAt: at, updatedAt: at, status: 'FAILED',
    transactionId: null, paidAt: null, expiresAt: null, paymentUrl: null, clientSubscriptionId: null,
    paymentPolling: { reason: 'OPERATOR_VERIFIED_NO_INVOICE', status: 'FAILED', archivedAt: at },
    operatorRecovery: { version: 1, state: 'VERIFIED_NO_INVOICE', paymentRef: promoRef, productId: promoProduct,
      originalInventoryId: ctx.inventoryId, amountMinor: 882000, ledgerId: owner.ledgerId, verifiedAt: at, revision: 3 } };
  const run = (payload, patch = {}) => confirm({ payload, _summerSubscriptionCtx: { ...ctx, ...patch } },
    { get: key => key === 'monthly_friendship_custody_binding' ? owner : undefined }, { get: () => undefined }, {});
  const out = run([row]);
  assert.equal(out.filter(Boolean).length, 1);
  assert.equal(out[1].payload.checkoutReset.state, 'VERIFIED_NO_INVOICE');
  assert.equal(out[1].payload.checkoutReset.amountMinor, 882000);
  assert.equal(out[1].payload.clientId, undefined);
  for (const patch of [{ transactionId: 'other' }, { paidAt: at }, { inventoryId: ctx.inventoryId },
    { amountMinor: 1 }, { clientSubscriptionId: 'issued' }, { monthlyCustody: {} }, { paymentRef: 'other' }])
    assert.equal(run([{ ...row, ...patch }])[1].statusCode, 409);
  assert.equal(run([row], { productId: 'foreign' })[1].statusCode, 409);
  assert.equal(run([row, row])[1].statusCode, 409);
  assert.ok(run([{ ...row, operatorRecovery: undefined }])[4]);
});
