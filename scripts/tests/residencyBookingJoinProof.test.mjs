import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { RESIDENCY_PRODUCT_ID, residencyPreviewContextFailure, validateResidencyBookingContext } from '../lib/residencyBookingContext.mjs';
import { withResidencyJoinBookingRecovery, withResidencyJoinPreviewRecovery } from '../lib/residencyJoinProof.mjs';
import { composeResidencyJoinProof } from '../patch_nodered_residency_join_proof.mjs';
import { composeResidencyJoinTerm } from '../patch_nodered_residency_join_term.mjs';
import { composeResidencyCreateVerification } from '../patch_nodered_residency_create_verification.mjs';
import { residencyFixture } from './fixtures/residency-booking-context.mjs';

const read = file => fs.readFileSync(new URL(file, import.meta.url), 'utf8');
const id = '00000000-0000-4000-8000-000000000003';
const stationId = '00000000-0000-4000-8000-000000000004';
const roomId = '00000000-0000-4000-8000-000000000005';
const cupUrl = 'https://padlhub.su/api/internal/subscriptions/residency-booking-refresh';
const config = { url: cupUrl, token: 'fixture-integration-token-only' };
const ctxUnavailable = 'RESIDENCY_BOOKING_CONTEXT_UNAVAILABLE';
const proofConflict = 'RESIDENCY_BOOKING_PAYMENT_PROOF_CONFLICT';
const proofTemporary = 'RESIDENCY_BOOKING_CONTEXT_TEMPORARY';
const amountMismatch = { code: 'RESIDENCY_EXACT_PAYMENT_AMOUNT_MISMATCH', unexpected: 'do-not-log' };
const providerUnavailable = { code: 'RESIDENCY_SYNC_PROVIDER_UNAVAILABLE', unexpected: 'do-not-log' };
const node = { warn() {} };
const proofMessage = (statusCode, payload, extra = {}) => ({
  method: 'POST', url: cupUrl, responseUrl: cupUrl, statusCode, payload, ...extra,
});

function previewHarness() {
  const [steps, branch] = read('../nodered_residency_booking_nodes/preview.js').split('// RESIDENCY_PREVIEW_BRANCH');
  const source = withResidencyJoinPreviewRecovery(`
const ctx=msg.context;
const eventRoute=false;
const canonical={managedExternalEventTypeId:()=> 'viva:direction:4588:type:1613'};
const exercise=ctx.exercise;
const quote=(subscriptionId,status,amountMinor,freeMinutes,paidMinutes,reasonCode=null)=>ctx.quotes.push({
  subscriptionId,status,amountMinor,freeMinutes,paidMinutes,reasonCode,expiresAt:Date.now()+60000});
const out=port=>({port,msg});
const stop=code=>({error:code});
const residencySetting=()=>undefined;
const residencyTransportConfig=()=>config;
${steps}
while(ctx.pending.length) {
  const id=ctx.pending.shift(),productId=ctx.metadata[id].productId;
  ${branch}
}
return out(4);`);
  const run = new Function('msg', 'config', 'node', 'RESIDENCY_PRODUCT_ID', 'validateResidencyBookingContext',
    'residencyPreviewContextFailure', source);
  return (...args) => run(...args, residencyPreviewContextFailure);
}

function previewInput() {
  const now=Date.now();
  const evidence=residencyFixture({now,clientSubscriptionId:id});
  const target={stationId,roomId,startsAt:evidence.startsAt,durationMinutes:90};
  const context={step:'next',startedAt:now,existingGame:true,auth:'Bearer fixture-actor',
    target,exercise:{id:'fixture-exercise'},requestedIds:[id],pending:[id],quotes:[],basePriceMinor:150000,
    subscriptions:{[id]:{subscriptionId:id,status:'ACTIVE',visitsLeft:0}},
    metadata:{[id]:{productId:RESIDENCY_PRODUCT_ID}}};
  return {context,evidence};
}

test('one temporary CUP failure still yields the confirmed 30% JOIN quote', () => {
  const {context,evidence}=previewInput();
  const run=previewHarness();
  const logs=[];
  const invoke=msg=>run({...msg,context},config,{warn:line=>logs.push(line)},RESIDENCY_PRODUCT_ID,validateResidencyBookingContext);
  const initial=invoke({});
  assert.equal(initial.port,0);
  const retry=invoke(proofMessage(503,providerUnavailable));
  assert.equal(retry.port,0);
  assert.equal(retry.msg.url,cupUrl);
  assert.equal(retry.msg.followRedirects,false);
  assert.deepEqual(retry.msg.payload,{clientSubscriptionId:id});
  assert.deepEqual(retry.msg.headers,initial.msg.headers);
  const result=invoke(proofMessage(200,evidence));
  assert.equal(result.port,4);
  assert.equal(context.quotes.length,1);
  assert.equal(context.quotes[0].status,'AVAILABLE');
  assert.equal(context.quotes[0].amountMinor,105000);
  assert.equal(context.quotes[0].freeMinutes,0);
  assert.deepEqual(logs,[{event:'residency_join_proof_failed',phase:'preview',reason:proofTemporary,
    status:503,cupCode:providerUnavailable.code,retried:true}]);
});

test('CREATE and JOIN distinguish an out-of-term game from invalid Residency proof', () => {
  const cases = [
    { remainingAtStart: 90, reason: null, amount: 105000 },
    { remainingAtStart: 89, reason: 'SUBSCRIPTION_DATE_NOT_COVERED', amount: null },
    { remainingAtStart: -20, reason: 'SUBSCRIPTION_DATE_NOT_COVERED', amount: null },
    { remainingAtStart: 89, wrongOwner: true, reason: 'RESIDENCY_BOOKING_CONTEXT_INVALID', amount: null },
    { remainingAtStart: 89, wrongStation: true, reason: 'RESIDENCY_BOOKING_CONTEXT_INVALID', amount: null },
    { remainingAtStart: 89, expiredProof: true, reason: 'RESIDENCY_BOOKING_CONTEXT_INVALID', amount: null },
    { remainingAtStart: 120, create: true, reason: null, amount: 105000 },
    { remainingAtStart: 119, create: true, reason: 'SUBSCRIPTION_DATE_NOT_COVERED', amount: null },
    { remainingAtStart: 119, create: true, wrongOwner: true, reason: 'RESIDENCY_BOOKING_CONTEXT_INVALID', amount: null },
    { remainingAtStart: 119, create: true, expiredProof: true, reason: 'RESIDENCY_BOOKING_CONTEXT_INVALID', amount: null },
  ];
  for (const scenario of cases) {
    const {context,evidence}=previewInput();
    const activeTo = Date.parse(context.target.startsAt) + scenario.remainingAtStart * 60000;
    const activeFrom = activeTo - 30 * 86400000;
    evidence.purchasedAt = new Date(activeFrom).toISOString();
    Object.assign(evidence.context.instance, { activeFrom: evidence.purchasedAt, activeTo: new Date(activeTo).toISOString() });
    if (scenario.wrongOwner) evidence.context.clientSubscriptionId = 'different-owner';
    if (scenario.wrongStation) context.target.stationId = '';
    if (scenario.expiredProof) {
      evidence.observedAt = new Date(context.startedAt - 30000).toISOString();
      evidence.validUntil = new Date(context.startedAt - 1).toISOString();
    }
    if (scenario.create) {
      context.existingGame = false;
      context.target.durationMinutes = 120;
    }
    const run = previewHarness();
    const invoke = msg => run({...msg,context}, config, node, RESIDENCY_PRODUCT_ID, validateResidencyBookingContext);
    assert.equal(invoke({}).port, 0);
    assert.equal(invoke(proofMessage(200, evidence)).port, 4);
    assert.equal(context.quotes[0].reasonCode, scenario.reason);
    assert.equal(context.quotes[0].amountMinor, scenario.amount);
  }
});

test('Residency term patch rejects router preimage drift', () => {
  assert.throws(() => composeResidencyJoinTerm(Buffer.from('[]')), /RESIDENCY_JOIN_TERM_PREIMAGE_DRIFT/);
});

test('JOIN payment conflict, wrong response origin and deterministic 503 are never retried', () => {
  for (const [response, reason] of [
    [proofMessage(409,amountMismatch),proofConflict],
    [proofMessage(409,{code:'unrecognized private diagnostic'}),ctxUnavailable],
    [proofMessage(503,providerUnavailable,{responseUrl:'https://invalid.example'}),ctxUnavailable],
    [proofMessage(503,{code:'RESIDENCY_SYNC_PUBLIC_PAYMENT_INELIGIBLE'}),ctxUnavailable],
  ]) {
    const {context}=previewInput();
    const run=previewHarness();
    const invoke=msg=>run({...msg,context},config,node,RESIDENCY_PRODUCT_ID,validateResidencyBookingContext);
    assert.equal(invoke({}).port,0);
    assert.equal(invoke(response).port,4);
    assert.equal(context.quotes[0].status,'UNAVAILABLE');
    assert.equal(context.quotes[0].reasonCode,reason);
    assert.equal(context.quotes[0].amountMinor,null);
  }
});

test('repeated uncertainty, an exhausted request budget and a foreign proof keep JOIN unavailable', () => {
  for (const mode of ['repeat','budget','foreign','unrelated']) {
    const {context,evidence}=previewInput();
    const run=previewHarness();
    const invoke=msg=>run({...msg,context},config,node,RESIDENCY_PRODUCT_ID,validateResidencyBookingContext);
    if (mode==='unrelated') context.existingGame=false;
    assert.equal(invoke({}).port,0);
    if (mode==='repeat') assert.equal(invoke(proofMessage(503,providerUnavailable)).port,0);
    if (mode==='budget') context.startedAt-=27000;
    if (mode==='foreign') evidence.context.clientSubscriptionId='someone-else';
    const refused=mode==='foreign' ? proofMessage(200,evidence) : proofMessage(503,providerUnavailable);
    assert.equal(invoke(refused).port,4);
    assert.equal(context.quotes[0].status,'UNAVAILABLE');
    assert.equal(context.quotes[0].amountMinor,null);
  }
});

test('JOIN gateway revalidates the exact CUP proof and never retries a business operation', () => {
  const source=withResidencyJoinBookingRecovery(read('../nodered_residency_booking_nodes/gateway.js'));
  const run=new Function('msg','node','config','validateResidencyBookingContext',`
const ctx=msg.context;
const identityBound=()=>true;
const RESIDENCY_PRODUCT_ID=ctx.lk1ProductIdentity.productId;
const lk1Stop=(_ctx,code)=>({kind:'pending',code});
const residencySetting=()=>undefined;
const residencyTransportConfig=()=>config;
const prepareManagedHttp=(_ctx,step,method,url,payload,headers)=>({kind:'proof',step,method,url,payload,headers,msg});
const isObj=x=>x!==null&&typeof x==='object';
const resolveCategory=()=> 'open_game';
const managedTargetCategory=()=> 'GAME';
const toStr=x=>x;
const managedExternalEventTypeId=()=> 'viva:direction:4588:type:1613';
const eventStartsAt=exercise=>exercise.startsAt;
const eventDurationMinutes=()=>90;
const finiteDate=value=>new Date(value);
const managedActionForTarget=()=>ctx.managedAction;
${source}
return {kind:'continue',step:ctx.step};`);
  const evidence=residencyFixture({clientSubscriptionId:id});
  const context={step:'residency_context',managedAction:'JOIN_GAME',residencyRequestUrl:cupUrl,
    residencyReturnPhase:'exercise_recheck',residencyExercise:{studioId:stationId,startsAt:evidence.startsAt},
    residencyJoinProofDeadline:Date.now()+18000,authHeader:'Bearer fixture',clientSubscriptionId:id,
    lk1ProductIdentity:{productId:RESIDENCY_PRODUCT_ID}};
  const invoke=(response,ctx=context)=>run({...response,context:ctx},node,config,validateResidencyBookingContext);
  const first=invoke(proofMessage(503,providerUnavailable));
  assert.deepEqual([first.kind,first.step,first.method,first.url],['proof','residency_context','POST',cupUrl]);
  assert.deepEqual(first.payload,{clientSubscriptionId:id});
  assert.equal(invoke(proofMessage(503,providerUnavailable),{...context}).code,proofTemporary);
  assert.equal(invoke(proofMessage(409,amountMismatch),{...context}).code,proofConflict);
  for (const phase of ['exercise','exercise_recheck']) {
    const sameOperation={...context,residencyReturnPhase:phase,operationKey:'possibly-in-flight'};
    assert.equal(invoke(proofMessage(409,amountMismatch),sameOperation).kind,'pending');
  }
  const wrong=structuredClone(evidence);
  wrong.context.clientSubscriptionId='someone-else';
  assert.equal(invoke(proofMessage(200,wrong),{...context}).code,'RESIDENCY_BOOKING_CONTEXT_INVALID');
  assert.deepEqual(invoke(proofMessage(200,evidence)),{kind:'continue',step:'exercise_recheck'});
});

const paidJoin = process.env.RESIDENCY_PAID_JOIN_FIXTURE;
const live = process.env.LK_RESIDENCY_JOIN_PROOF_FLOW;
test('exact installed preview recovers a transient 503 for a 90-minute split-game JOIN',
  {skip:!live && !paidJoin}, () => {
    const candidate = paidJoin ? JSON.parse(fs.readFileSync(paidJoin)) : composeResidencyJoinProof(fs.readFileSync(live)).candidate;
    const compiled = suffix => new Function('msg','global','env','node',candidate
      .find(row=>row.id==='lk_subscription_price_preview_20260908_'+suffix).func);
    const router=compiled('router'), final=compiled('final');
    const settings={subscriptions_residency_preview_enabled:true,subscriptions_runtime_environment:'PROD',
      subscriptions_runtime_api_base_url:'https://padlhub.su/api',subscriptions_runtime_context_integration_token:'fixture-token-'.repeat(4)};
    const runtime={get:key=>settings[key]};
    const env={get:()=>undefined};
    const {context,evidence}=previewInput();
    Object.assign(context,{tenantKey:'iSkq6G',actorClientId:'00000000-0000-4000-8000-000000000001',
      selectionKey:'fixture:join',instanceErrors:{},
      catalog:{[RESIDENCY_PRODUCT_ID]:'Резидентство'},
      exercise:{id:'00000000-0000-4000-8000-000000000006',studioId:stationId,roomId,
        directionId:4588,typeId:1613,timeFrom:context.target.startsAt,
        timeTo:new Date(Date.parse(context.target.startsAt)+5400000).toISOString(),
        availableClientSubscriptions:[]}});
    context.target.targetKind='EXISTING_GAME';
    if (paidJoin) {
      context.basePriceMinor = 262500;
      Object.assign(context.subscriptions[id], {status:'NEW', activationDate:null, expirationDate:null});
    }
    let msg={_subscriptionPricePreview:context};
    for (const outcome of [proofMessage(503,providerUnavailable),proofMessage(200,evidence)]) {
      const step=router(msg,runtime,env,node);
      assert.equal(step.findIndex(Boolean),0);
      assert.equal(step[0].url,cupUrl);
      assert.equal(step[0].method,'POST');
      msg={...step[0],...outcome};
    }
    const completion=router(msg,runtime,env,node);
    assert.equal(completion.findIndex(Boolean),4);
    const quote=final(completion[4],runtime,env,node).payload.quotes[0];
    assert.equal(quote.status,'AVAILABLE');
    assert.equal(quote.basePriceMinor,paidJoin ? 262500 : 150000);
    assert.equal(quote.amountMinor,paidJoin ? 183750 : 105000);
    assert.equal(quote.appliedSubscriptionProductId,RESIDENCY_PRODUCT_ID);
  });

const createVerificationSnapshot = process.env.RESIDENCY_CREATE_VERIFICATION_FIXTURE;
test('exact CREATE preview returns an advisory refusal for CUP 503 or a game beyond the confirmed term',
  { skip: !createVerificationSnapshot }, () => {
    const { candidate } = composeResidencyCreateVerification(fs.readFileSync(createVerificationSnapshot));
    const compile = suffix => new Function('msg', 'global', 'env', 'node', candidate
      .find(row => row.id === 'lk_subscription_price_preview_20260908_' + suffix).func);
    const router = compile('router');
    const final = compile('final');
    const settings = { subscriptions_residency_preview_enabled: true, subscriptions_runtime_environment: 'PROD',
      subscriptions_runtime_api_base_url: 'https://padlhub.su/api', subscriptions_runtime_context_integration_token: 'fixture-token-'.repeat(4) };
    const runtime = { get: key => settings[key] };
    const env = { get: () => undefined };
    const cup503 = { error: { code: 'UPSTREAM_UNAVAILABLE', details: { domainCode: 'RESIDENCY_SYNC_ADMISSION_STOPPED' } } };

    for (const [statusCode, minutesInTerm, expectedReason] of [
      [503, 120, proofTemporary],
      [200, 119, 'SUBSCRIPTION_DATE_NOT_COVERED'],
      [200, 120, null],
    ]) {
      const { context, evidence } = previewInput();
      Object.assign(context, { existingGame: false, tenantKey: 'fixture',
        actorClientId: '00000000-0000-4000-8000-000000000001', selectionKey: 'fixture:create',
        instanceErrors: {}, catalog: { [RESIDENCY_PRODUCT_ID]: 'Резидентство' }, exercise: null });
      Object.assign(context.target, { targetKind: 'NEW_GAME', durationMinutes: 120 });
      const activeTo = Date.parse(context.target.startsAt) + minutesInTerm * 60_000;
      evidence.purchasedAt = new Date(activeTo - 30 * 86_400_000).toISOString();
      Object.assign(evidence.context.instance, { activeFrom: evidence.purchasedAt, activeTo: new Date(activeTo).toISOString() });

      const request = router({ _subscriptionPricePreview: context }, runtime, env, node);
      assert.equal(request.findIndex(Boolean), 0);
      assert.equal(request[0].url, cupUrl);
      const incoming = proofMessage(statusCode, statusCode === 200 ? evidence : cup503);
      const completed = router({ ...request[0], ...incoming }, runtime, env, node);
      assert.equal(completed.findIndex(Boolean), 4);
      assert.equal(completed.filter(Boolean).length, 1);
      const quote = final(completed[4], runtime, env, node).payload.quotes[0];
      assert.equal(quote.reasonCode, expectedReason);
      assert.equal(quote.amountMinor, expectedReason ? null : 105000);
    }
  });
