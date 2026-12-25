import { checkGroupBooking } from './residencyBookingPaidGroup.test.mjs';
import { composeResidencyPaidGroup } from '../patch_nodered_residency_paid_group.mjs';
import './residencyBookingCreateAdmission.test.mjs';
import './residencyBookingJoinProof.test.mjs';
import './residencyGameSubscriptions.test.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {RESIDENCY_PRODUCT_ID,validateResidencyBookingContext,residencyTransportConfig,residencySetting,isResidencyTrialTrainingExercise} from '../lib/residencyBookingContext.mjs';
import {composeResidencyEvaluator,composeResidencyGateway,composeResidencyPreview} from '../lib/residencyBookingSources.mjs';
import {extractSubscriptionPricePreviewSource} from '../lib/subscriptionPricePreviewSources.mjs';
import path from 'node:path';
import os from 'node:os';
import {execFileSync} from 'node:child_process';
import {composeResidencyFlow,RESIDENCY_TARGETS,assertResidencyOutputPath} from '../patch_nodered_residency_booking.mjs';
import {residencyFixture} from './fixtures/residency-booking-context.mjs';
import {composeResidencyPaidJoin,withPaidJoinWindow} from '../patch_nodered_residency_paid_join.mjs';
import {composeResidencyRefreshFlow,refreshResidencyFunction} from '../patch_nodered_residency_refresh.mjs';
import {composeResidencyTrialExclusion,RESIDENCY_TRIAL_TARGETS} from '../patch_nodered_residency_trial_exclusion.mjs';
import {composeFriendshipSpecialArtifacts} from '../patch_live_friendship_special_residency_preview.mjs';
import {composeResidencyGroupDiscoveryArtifacts,includeFirstUseResidencyInGroupDiscovery} from '../patch_live_residency_group_quote_discovery.mjs';
const evaluator=composeResidencyEvaluator(fs.readFileSync(new URL('../nodered_lk1_hub_nodes/evaluator.js',import.meta.url),'utf8'));
function input(category='GAME',durationMinutes=60,basePriceMinor=100000) {
  const now=Date.now(),evidence=residencyFixture({now,tournaments:category==='TOURNAMENT'});
  const target={resolutionSource:'SERVER',category,stationId:'station:fixture',externalEventTypeId:category==='GAME'?'viva:direction:4588:type:1613':category==='TOURNAMENT'?'viva:direction:5280:type:1013':'viva:direction:6307:type:2349',
    durationMinutes,startsAt:evidence.startsAt,basePriceMinor,currency:'RUB',priceSource:'VIVA_EXISTING_TARIFF'};
  const action=category==='GAME'?'JOIN_GAME':category==='TOURNAMENT'?'BOOK_TOURNAMENT':'BOOK_GROUP_TRAINING';
  const rule=validateResidencyBookingContext(evidence,'instance:fixture',now,target,action).rule;
  delete evidence.startsAt;
  return {evaluatedAt:new Date(now).toISOString(),action,target,residencyContext:evidence,
    lk1Policy:Object.fromEntries(Object.entries(rule).filter(([k])=>k!=='productId')),
    lk1ProductBinding:{policyProductId:RESIDENCY_PRODUCT_ID,ownedProductId:RESIDENCY_PRODUCT_ID,clientSubscriptionId:'instance:fixture'},
    usage:{activeServiceScope:'SUBSCRIPTION_BENEFIT_ONLY',activeServices:0,usedOrReservedFreeMinutesToday:0,dailyBucketLocalDate:new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Moscow',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(target.startsAt)),freeFirstEvent:{covered:false}}};
}
const decide=i=>{const msg={_managedSubscriptionPolicyInput:i};new Function('msg',evaluator)(msg);return msg._managedSubscriptionPolicyDecision;};

test('Residency trial-training exclusion matches only the first trial direction or its exact title',()=>{
  assert.equal(isResidencyTrialTrainingExercise({direction:{id:3108}}),true);
  assert.equal(isResidencyTrialTrainingExercise({directionId:3108}),true);
  assert.equal(isResidencyTrialTrainingExercise({externalEventTypeId:'viva:direction:3108:type:605'}),true);
  assert.equal(isResidencyTrialTrainingExercise({direction:{id:9999,name:'Первая пробная тренировка'}}),true);
  for(const value of [{direction:{id:3107}},{direction:{id:4971}},{direction:{id:5506}},
    {direction:{id:9999,name:'Пробная групповая тренировка'}},null]) assert.equal(isResidencyTrialTrainingExercise(value),false);
});

test('the Residency evaluator refuses the first trial training while the ordinary group discount stays',()=>{
  const i=input('GROUP_TRAINING');
  i.residencyContext.context.policy.benefitRules.find(rule=>rule.category==='GROUP_TRAINING')
    .externalEventTypeIds.push('viva:direction:3108:type:605');
  i.target.externalEventTypeId='viva:direction:3108:type:605';i.target.directionId=3108;
  const blocked=decide(i);
  assert.equal(blocked.eligible,false);
  assert.ok(blocked.blockers.some(blocker=>blocker.code==='RESIDENCY_BOOKING_CONTEXT_INVALID'));
  const control=decide(input('GROUP_TRAINING'));
  assert.equal(control.eligible,true);
  assert.equal(control.benefit.finalPriceMinor,50000);
});

test('the trial direction does not suppress eligible games or tournaments',()=>{
  for (const category of ['GAME','TOURNAMENT']) {
    const i=input(category);
    const expected=decide(input(category));
    assert.equal(expected.eligible,true);
    i.target.externalEventTypeId='viva:direction:3108:type:605';
    i.target.directionId=3108;
    i.residencyContext.context.policy.benefitRules.find(rule=>rule.category===category)
      .externalEventTypeIds.push(i.target.externalEventTypeId);
    const actual=decide(i);
    assert.equal(actual.eligible,true);
    assert.equal(actual.benefit.finalPriceMinor,expected.benefit.finalPriceMinor);
  }
});

test('the Residency gateway refuses the first trial training before any context request is prepared',()=>{
  const source=fs.readFileSync(new URL('../nodered_residency_booking_nodes/gateway.js',import.meta.url),'utf8');
  const start=source.indexOf('const residencyEnsure =');
  const end=source.indexOf('// RESIDENCY_STEPS');
  assert.ok(start>=0&&end>start,'residencyEnsure source is present');
  const make=()=>new Function('residencyIdentity','resolveCategory','isProTrainingExercise','isResidencyTrialTrainingExercise',
    'lk1Stop','residencyConfig','isObj','validateResidencyBookingContext','residencyTarget','managedActionForTarget',
    'prepareManagedHttp',`${source.slice(start,end)}\nreturn residencyEnsure;`)(()=>true,()=> 'group_training',()=>false,
    isResidencyTrialTrainingExercise,(_ctx,code)=>({code}),()=>{throw Error('residencyConfig must not run');},
    value=>!!value,()=>{throw Error('context validation must not run');},()=> ({}),()=> 'BOOK_GROUP_TRAINING',
    (...args)=>({http:args[1]}));
  const trial=make();
  assert.deepEqual(trial({}, {direction:{id:3108},type:{id:605}}, 'exercise'), {code:'RESIDENCY_TRIAL_TRAINING_EXCLUDED'});
  assert.deepEqual(trial({}, {externalEventTypeId:'viva:direction:3108:type:605'}, 'exercise_recheck'),
    {code:'RESIDENCY_TRIAL_TRAINING_EXCLUDED'});
  const ordinary=new Function('residencyIdentity','resolveCategory','isProTrainingExercise','isResidencyTrialTrainingExercise',
    'lk1Stop','residencyConfig','isObj','validateResidencyBookingContext','residencyTarget','managedActionForTarget',
    'prepareManagedHttp',`${source.slice(start,end)}\nreturn residencyEnsure;`)(()=>true,()=> 'group_training',()=>false,
    isResidencyTrialTrainingExercise,(_ctx,code)=>({code}),()=>({}),value=>!!value,()=>{throw Error('context validation must not run');},
    ()=> ({}),()=> 'BOOK_GROUP_TRAINING',(...args)=>({http:args[1]}));
  assert.deepEqual(ordinary({}, {direction:{id:6307},type:{id:2349}}, 'exercise'), {http:'residency_context'});
});

test('Residency trial-exclusion generation patch rejects any other live source',()=>{
  assert.throws(()=>composeResidencyTrialExclusion(Buffer.from('[]')),/RESIDENCY_TRIAL_PREIMAGE_DRIFT/);
  assert.equal(RESIDENCY_TRIAL_TARGETS.length,4);
});
const trialLive=process.env.RESIDENCY_TRIAL_LIVE_FIXTURE;
test('live Residency trial exclusion changes only the four reviewed function bodies',{skip:!trialLive},()=>{
  const before=JSON.parse(fs.readFileSync(trialLive));
  const packet=composeResidencyTrialExclusion(fs.readFileSync(trialLive));
  assert.equal(packet.candidate.length,before.length);
  const changed=packet.candidate.map((node,index)=>JSON.stringify(node)!==JSON.stringify(before[index])?node.id:null).filter(Boolean);
  assert.deepEqual(changed.sort(),RESIDENCY_TRIAL_TARGETS.map(target=>target.id).sort());
  for(const target of RESIDENCY_TRIAL_TARGETS) {
    const next=packet.candidate.find(node=>node.id===target.id).func;
    assert.ok(next.includes('function isResidencyTrialTrainingExercise(exercise)'));
    assert.ok(next.includes('RESIDENCY_TRIAL_TRAINING_DIRECTION_IDS'));
  }
  assert.ok(packet.candidate.find(node=>node.id==='lk_subscription_booking_router_20260804').func
    .includes("RESIDENCY_TRIAL_TRAINING_EXCLUDED"));
  assert.ok(packet.candidate.find(node=>node.id==='lk_subscription_price_preview_20260908_router').func
    .includes("quote(id,'UNAVAILABLE',null,0,0,'RESIDENCY_TRIAL_TRAINING_EXCLUDED')"));
  for(const id of ['lk_subscription_managed_policy_20260820','lk_subscription_price_preview_20260908_evaluate'])
    assert.ok(packet.candidate.find(node=>node.id===id).func.includes("residencyInput.target?.category==='GROUP_TRAINING' && isResidencyTrialTrainingExercise(residencyInput.target)"));
});
const testUuid = (number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;

test('ordinary group discovery includes only the exact, owned, unactivated Residency product', () => {
  const source = fs.readFileSync(new URL('../nodered_subscription_price_preview_nodes/router.js', import.meta.url), 'utf8');
  const booking = fs.readFileSync(new URL('../nodered_subscription_booking_nodes/fn_subscription_booking_router.js', import.meta.url), 'utf8');
  const roots = ['isObj', 'collectExactProductIds'];
  const helpers = extractSubscriptionPricePreviewSource({ source: booking, roots }).source;
  const canonical = new Function(`${helpers}; return {${roots.join(',')}};`)();
  canonical.identityMoneyOwned = () => assert.fail('discovery must stop before entitlement evaluation');
  const run = new Function('msg', 'global', 'canonical', 'RESIDENCY_PRODUCT_ID', includeFirstUseResidencyInGroupDiscovery(source));
  assert.throws(() => includeFirstUseResidencyInGroupDiscovery('different router'), /anchor drift/);
  assert.throws(() => composeResidencyGroupDiscoveryArtifacts(Buffer.from('[]')), /graph preimage drift/);
  const actorClientId = testUuid(1);
  const residency = { clientId: actorClientId, subscriptionId: testUuid(2), status: 'NEW', activationDate: null,
    product: { id: RESIDENCY_PRODUCT_ID } };
  const active = { ...residency, subscriptionId: testUuid(3), status: 'ACTIVE', product: { id: testUuid(20) } };
  const list = [residency, active, { ...residency, subscriptionId: testUuid(4), product: { id: testUuid(20) } },
    { ...residency, subscriptionId: testUuid(5), productId: testUuid(20) },
    { ...residency, subscriptionId: testUuid(6), product: undefined },
    { ...residency, subscriptionId: testUuid(7), activationDate: '2026-12-01T10:00:00Z' },
    { ...residency, subscriptionId: testUuid(8), status: 'REFUNDED' }];
  const execute = (category, rows, requestedIds) => {
    const ctx = { step: 'subscriptions', startedAt: Date.now(), tenantKey: 'fixture', actorClientId,
      eventCategory: category, requestedIds };
    const msg = { payload: { content: rows, totalElements: rows.length, last: true }, statusCode: 200,
      _subscriptionPricePreview: ctx };
    run(msg, { get: () => undefined }, canonical, RESIDENCY_PRODUCT_ID);
    return ctx;
  };
  assert.deepEqual(execute('GROUP_TRAINING', list).requestedIds, [residency.subscriptionId, active.subscriptionId]);
  assert.deepEqual(execute('TOURNAMENT', list).requestedIds, [active.subscriptionId]);
  assert.deepEqual(execute('GROUP_TRAINING', list, [active.subscriptionId]).requestedIds, [active.subscriptionId]);
  assert.equal(execute('GROUP_TRAINING', [{ ...residency, clientId: testUuid(30) }]).error, 'PRICE_PREVIEW_OWNERSHIP_UNRESOLVED');
  assert.equal(execute('GROUP_TRAINING', [residency, residency]).error, 'PRICE_PREVIEW_OWNERSHIP_UNRESOLVED');
});

for (const [groupDiscoveryFlow, booking] of [
  [process.env.LK_RESIDENCY_GROUP_DISCOVERY_FLOW, false],
  [process.env.RESIDENCY_PAID_GROUP_FIXTURE, true],
]) test(booking ? 'NEW residency group keeps the quoted discount through booking recheck'
  : 'ordinary LK group request quotes a NEW residency only after an exact CUP context',
  { skip: !groupDiscoveryFlow }, () => {
    const before = fs.readFileSync(groupDiscoveryFlow);
    const packet = booking ? composeResidencyPaidGroup(before) : composeResidencyGroupDiscoveryArtifacts(before);
    const graph = JSON.parse(packet.candidateBytes);
    const original = JSON.parse(before);
    const changed = graph.filter((row, index) => JSON.stringify(row) !== JSON.stringify(original[index]));
    assert.deepEqual(changed.map(row => row.id), [booking ? 'lk_subscription_booking_router_20260804' : 'lk_subscription_price_preview_20260908_router']);
    const fn = name => new Function('msg', 'global', 'env', 'node', graph.find(row =>
      row.id === 'lk_subscription_price_preview_20260908_' + name).func);
    const entry = fn('entry'), router = fn('router'), final = fn('final');
    const settings = { subscriptions_residency_preview_enabled: true, subscriptions_runtime_environment: 'PROD',
      subscriptions_runtime_api_base_url: 'https://padlhub.su/api', subscriptions_runtime_context_integration_token: 'fixture-token-'.repeat(4) };
    const runtime = { get: key => settings[key] };
    const env = { get: () => undefined };
    const node = { log() {}, warn() {} };
    const tenantKey = 'iSkq6G', actorClientId = testUuid(1), subscriptionId = testUuid(2);
    const exerciseId = testUuid(3), studioId = testUuid(4), roomId = testUuid(5), tariffId = testUuid(6);
    const evidence = residencyFixture({ clientSubscriptionId: subscriptionId });
    const startsAt = evidence.startsAt;
    delete evidence.startsAt;
    const owned = { clientId: actorClientId, subscriptionId, product: { id: RESIDENCY_PRODUCT_ID },
      status: 'NEW', activationDate: null, purchaseDate: evidence.purchasedAt };
    const exercise = { id: exerciseId, studioId, roomId, directionId: 6307, typeId: 2349, timeFrom: startsAt,
      timeTo: new Date(Date.parse(startsAt) + 3600000).toISOString(), availableClientSubscriptions: [] };
    if (booking) {
      exercise.directionId = 3685;
      exercise.typeId = 605;
      const group = evidence.context.policy.benefitRules.find(rule => rule.category === 'GROUP_TRAINING');
      group.externalEventTypeIds = ['viva:direction:3685:type:605'];
    }
    const key = (...parts) => JSON.stringify(parts);
    const reads = {
      profile: { id: actorClientId }, groupExercise: exercise, subscriptions: [owned],
      metadata: [{ _id: key('instance', tenantKey, actorClientId, subscriptionId), tenantKey,
        kind: 'instance', actorClientId, subscriptionId, productId: RESIDENCY_PRODUCT_ID }],
      catalog: [{ _id: key('product', tenantKey, RESIDENCY_PRODUCT_ID), tenantKey,
        kind: 'product', productId: RESIDENCY_PRODUCT_ID, name: 'Резидентство' }],
      activeBookings: [], historyBookings: [], operations: [],
      groupTariff: [{ id: tariffId, productType: 'SERVICE', cost: 550000 }],
    };
    function quote(approved) {
      const request = { req: { headers: { authorization: 'Bearer fixture' } },
        payload: { target: { targetKind: 'GROUP_TRAINING', exerciseId } } };
      let msg = entry(request, runtime, env, node);
      assert.equal(msg._subscriptionPricePreview.requestedIds, undefined);
      let cupReads = 0;
      for (let hop = 0; hop < 40; hop++) {
        const outputs = router(msg, runtime, env, node);
        const output = outputs.findIndex(Boolean);
        msg = outputs[output];
        if (output === 4) return { response: final(msg, runtime, env, node), cupReads };
        const { step } = msg._subscriptionPricePreview;
        if (step === 'residency_context') {
          assert.equal(output, 0);
          assert.equal(msg.method, 'POST');
          assert.equal(new URL(msg.url).pathname, '/api/internal/subscriptions/residency-booking-refresh');
          assert.deepEqual(msg.payload, { clientSubscriptionId: subscriptionId });
          cupReads++;
          msg.statusCode = approved ? 200 : 503;
          msg.payload = approved ? evidence : {};
          msg.responseUrl = msg.url;
          continue;
        }
        assert.ok(Object.hasOwn(reads, step), `unexpected read stage ${step}`);
        if (output === 0) {
          assert.equal(msg.method, 'GET', 'the preview may only read Viva');
          msg.statusCode = 200;
          msg.responseUrl = msg.url;
        } else assert.ok(output === 1 || output === 2);
        msg.payload = reads[step];
      }
      assert.fail('group quote did not complete');
    }
    const allowed = quote(true);
    assert.equal(allowed.cupReads, 1);
    assert.equal(allowed.response.statusCode, 200);
    const [discount] = allowed.response.payload.quotes;
    assert.equal(discount.subscriptionId, subscriptionId);
    assert.equal(discount.amountMinor, 275000);
    assert.equal(discount.discountPercent, 50);
    assert.equal(discount.freeMinutes, 0);
    if (booking) checkGroupBooking(graph, { settings, reads, exercise, owned, evidence, discount, tenantKey });
    const denied = quote(false);
    assert.equal(denied.cupReads, 1);
    assert.equal(denied.response.payload.quotes[0].status, 'UNAVAILABLE');
    assert.equal(denied.response.payload.quotes[0].amountMinor, null);
  });
test('residency prices all supported durations without a visit, including rounded minor amounts',()=>{
  for(const category of ['GAME','GROUP_TRAINING','TOURNAMENT']) for(const minutes of [60,90,120]) for(const price of [100000,12345]) {
    const i=input(category,minutes,price),r=decide(i);
    assert.equal(r.eligible,true,JSON.stringify(r.blockers));assert.equal(r.subscriptionVisitCount,0);
    assert.equal(r.benefit.finalPriceMinor,price-Math.floor(price*(category==='GAME'?30:50)/100));
    if(category==='GAME') assert.equal(r.gameMinutes.freeMinutes,0);
  }
});
test('residency cannot be granted by the local plan table or by a forged free-first snapshot',()=>{
  const i=input();delete i.residencyContext;assert.equal(decide(i).eligible,false);
  const j=input();j.usage.freeFirstEvent={covered:true,usedEventsToday:0,visitsLeft:100};assert.equal(decide(j).eligible,false);
});
test('all stations includes stations absent from any historic dictionary snapshot',()=>{const i=input();i.target.stationId='station:newly-added';assert.equal(decide(i).eligible,true);});
test('invalid, expired, foreign or changed policy evidence always refuses',()=>{
  for(const mutate of [
    v=>{v.providerProductId='other-product';},v=>{v.context.clientSubscriptionId='other-instance';},
    v=>{v.runtimeCompatibility.capabilityDigest='sha256:'+'b'.repeat(64);},v=>{v.validUntil=new Date(Date.now()-1).toISOString();},
    v=>{v.context.instance.state='FROZEN';},v=>{v.context.instance.activeTo=new Date(Date.now()).toISOString();},
    v=>{v.context.policy.benefitRules[0].kind='FREE_ENTITLEMENT';},v=>{v.context.policy.benefitRules[1].percentage=60;},
    v=>{v.context.policy.status='DRAFT';},v=>{v.context.policy.lifecycle.validityDays=365;},
    v=>{v.context.policy.benefitRules[0].allStations=false;},v=>{v.context.policy.benefitRules[0].externalEventTypeIds=[];}
  ]) {const i=input();mutate(i.residencyContext);assert.equal(decide(i).eligible,false);}
  for(const change of [{stationId:''},{externalEventTypeId:'other:event'},{startsAt:'invalid'}]) {
    const i=input();Object.assign(i.target,change);assert.equal(decide(i).eligible,false);
  }
});
test('transport is default-off and cannot redirect the integration credential to another origin',()=>{
  assert.equal(residencyTransportConfig(()=>undefined),null);
  const config={subscriptions_residency_booking_enabled:true,subscriptions_runtime_environment:'PROD',subscriptions_runtime_api_base_url:'https://padlhub.su/api',subscriptions_runtime_context_integration_token:'fixture-token-'.repeat(4)};
  assert.ok(residencyTransportConfig(k=>config[k]));
  for(const url of ['https://evil.example/api','https://padlhub.su/api?x=1','http://padlhub.su/api']) assert.equal(residencyTransportConfig(k=>k==='subscriptions_runtime_api_base_url'?url:config[k]),null);
});
test('residency-only environment fallback preserves explicit global denial and cannot read arbitrary secrets',()=>{
  const env={SUBSCRIPTIONS_RESIDENCY_BOOKING_ENABLED:'true',SUBSCRIPTIONS_RUNTIME_ENVIRONMENT:'PROD',
    SUBSCRIPTIONS_RUNTIME_API_BASE_URL:'https://padlhub.su/api',SUBSCRIPTIONS_RUNTIME_CONTEXT_INTEGRATION_TOKEN:'synthetic-token-'.repeat(3)};
  const read=globals=>key=>residencySetting(key,k=>globals[k],k=>env[k]);
  assert.equal(residencyTransportConfig(read({})).url,'https://padlhub.su/api/internal/subscriptions/residency-booking-refresh');
  for(const value of [false,'false','',0,'invalid']) assert.equal(residencyTransportConfig(read({subscriptions_residency_booking_enabled:value})),null);
  assert.equal(residencyTransportConfig(read({subscriptions_runtime_api_base_url:'https://evil.example/api'})),null);
  assert.equal(residencySetting('OTHER_SECRET',()=>{throw Error('must not read');},()=>{throw Error('must not read');}),undefined);
});
test('preview-only transport never enables booking and explicit preview denial wins',()=>{
  const config={subscriptions_residency_booking_enabled:false,subscriptions_residency_preview_enabled:true,
    subscriptions_runtime_environment:'PROD',subscriptions_runtime_api_base_url:'https://padlhub.su/api',
    subscriptions_runtime_context_integration_token:'synthetic-token-'.repeat(3)};
  const read=k=>config[k];
  assert.ok(residencyTransportConfig(read,'preview'));
  assert.equal(residencyTransportConfig(read),null);
  assert.equal(residencyTransportConfig(read,'unreviewed-mode'),null);
  config.subscriptions_residency_booking_enabled=true;
  config.subscriptions_residency_preview_enabled=false;
  assert.equal(residencyTransportConfig(read,'preview'),null);
  assert.ok(residencyTransportConfig(read));
  const env={SUBSCRIPTIONS_RESIDENCY_PREVIEW_ENABLED:'true'};
  assert.equal(residencySetting('subscriptions_residency_preview_enabled',()=>false,k=>env[k]),false);
});
test('private candidate output refuses this and other Git worktrees before writing',()=>{
  const external=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'residency-output-test-'));
  try {
    const other=path.join(external,'other-checkout');
    fs.mkdirSync(other);
    execFileSync('git',['init','--quiet',other]);
    for(const parent of [process.cwd(),other,path.join(other,'.git')]) {
      assert.throws(()=>assertResidencyOutputPath(path.join(parent,'residency-private-should-not-exist')),/outside every Git/);
    }
    assert.equal(assertResidencyOutputPath(path.join(external,'private-candidate')),path.join(external,'private-candidate'));
  } finally {fs.rmSync(external,{recursive:true,force:true});}
});
test('candidate rejects unreviewed function preimages before composing anything',()=>{
  assert.throws(()=>composeResidencyFlow([]),/PREIMAGE_DRIFT/);
});
const live=process.env.RESIDENCY_LIVE_FIXTURE;
const refreshLive=process.env.RESIDENCY_REFRESH_LIVE_FIXTURE;
const friendshipLive=process.env.FRIENDSHIP_SPECIAL_LIVE_FLOW;
test('refresh rejects unknown generations before constructing a candidate',()=>{
  assert.throws(()=>composeResidencyRefreshFlow([]),/PREIMAGE_DRIFT/);
  assert.throws(()=>refreshResidencyFunction('unrelated body','gateway',2),/SOURCE_DRIFT/);
});
test('private live snapshot composes only four function bodies, preserving graph and configuration',{skip:!live&&!refreshLive},()=>{
  const flow=JSON.parse(fs.readFileSync(refreshLive||live));const packet=refreshLive?composeResidencyRefreshFlow(flow):composeResidencyFlow(flow);
  assert.equal(packet.candidate.length,flow.length);
  const changed=[];for(let n=0;n<flow.length;n++) {
    const before=flow[n],after=packet.candidate[n];
    if(JSON.stringify(before)!==JSON.stringify(after)) {changed.push(before.id);assert.deepEqual({...after,func:before.func},before);}
  }
  assert.deepEqual(changed.sort(),RESIDENCY_TARGETS.map(t=>t.id).sort());
  for(const compose of [composeResidencyGateway,composeResidencyPreview]) assert.throws(()=>compose('unrelated body'),/anchor drift/);
});

test('paid JOIN refuses unknown router generations and missing ownership anchors', () => {
  assert.throws(() => composeResidencyPaidJoin(Buffer.from('[]')), /PREIMAGE_DRIFT/);
  assert.throws(() => withPaidJoinWindow(''), /anchor drift/);
});

test('NEW JOIN needs a fresh CUP term for the entire game and both money reads', () => {
  const {target, residencyContext} = input('GAME', 90, 262500);
  const source = withPaidJoinWindow(`
    const residencyNewCreateWindow = (ctx, row, exercise) => { return 'create'; };
    const accepted = (ctx, row, exercise) => !residencyNewCreateWindow(ctx, row, exercise) ? false : true;
    const read = (ctx, subscription, exercise) => {
      const residencyPurchaseWindow = residencyNewCreateWindow(ctx, subscription, exercise);
      return residencyPurchaseWindow;
    };
    return {accepted,read};
  `);
  const {accepted, read} = new Function('residencyIdentity', 'lk1GameCapacityJoin', 'resolveCategory',
    'residencyTarget', 'validateResidencyBookingContext', source)(
    ctx => ctx.resident, ctx => ctx.bound, () => 'open_game', () => target, validateResidencyBookingContext);
  const ctx = {step:'lk1_money_owned_subscriptions', managedAction:'JOIN_GAME', exerciseId:'exercise',
    clientSubscriptionId:'instance:fixture', resident:true, bound:true, residencyContext};
  const exercise = {id:ctx.exerciseId};
  const row = {status:'NEW', activationDate:null, expirationDate:null};
  assert.equal(accepted(ctx,row,exercise), true);
  assert.equal(read(ctx,row,exercise).activeTo, residencyContext.context.instance.activeTo);
  assert.equal(read({...ctx,managedAction:'CREATE_GAME'},row,exercise), 'create');
  for (const change of [{bound:false}, {resident:false}, {exerciseId:'other'}, {clientSubscriptionId:'other'},
    {residencyContext:null}, {residencyContext:{...residencyContext,validUntil:new Date(0).toISOString()}}]) {
    assert.equal(accepted({...ctx,...change},row,exercise), false);
    assert.equal(read({...ctx,...change},row,exercise), null);
  }
  target.startsAt = new Date(Date.parse(residencyContext.context.instance.activeTo) - 89*60000).toISOString();
  assert.equal(read(ctx,row,exercise), null);
});

const paidJoin = process.env.RESIDENCY_PAID_JOIN_FIXTURE;
for(const envOnly of [false,true]) for(const tournament of friendshipLive && !paidJoin?[false,true]:[false])
for(const status of paidJoin?['NEW','ACTIVE']:['ACTIVE']) test('actual composed gateway uses owned discount-only residency: '+status+' / '+(tournament?'tournament / ':'game / ')+(envOnly?'private environment':'globals'),
  {skip:!paidJoin&&!friendshipLive&&((!live&&!refreshLive)||(envOnly&&!refreshLive))},()=>{
  const flow=paidJoin?null:JSON.parse(fs.readFileSync(friendshipLive||refreshLive||live));
  const preparedFlow=paidJoin?composeResidencyPaidJoin(fs.readFileSync(paidJoin)).candidate
    :friendshipLive?JSON.parse(composeFriendshipSpecialArtifacts(fs.readFileSync(friendshipLive)).candidateBytes):refreshLive?composeResidencyRefreshFlow(flow).candidate:null;
  const body=preparedFlow?preparedFlow.find(n=>n.id===RESIDENCY_TARGETS[0].id).func:composeResidencyGateway(flow.find(n=>n.id===RESIDENCY_TARGETS[0].id).func);
  const run=new Function('msg','node','env','global',body);
  const evaluatorBody=preparedFlow?preparedFlow.find(n=>n.id===RESIDENCY_TARGETS[2].id).func:composeResidencyEvaluator(flow.find(n=>n.id===RESIDENCY_TARGETS[2].id).func);
  const globals={vivacrm_access_token:'fixture-admin',vivacrm_token_expires_at:Date.now()+60000,subscriptions_residency_booking_enabled:true,subscriptions_runtime_environment:'PROD',
    subscriptions_runtime_api_base_url:'https://padlhub.su/api',subscriptions_runtime_context_integration_token:'fixture-token-'.repeat(4)};
  const environment={};
  if(envOnly) for(const key of Object.keys(globals).filter(k=>k.startsWith('subscriptions_'))) {
    environment[key.toUpperCase()]=globals[key];delete globals[key];
  }
  const runtimeEnv={get:k=>environment[k]},host={get:k=>globals[k]};
  const now=Date.now(),station='00000000-0000-4000-8000-000000000002',room='00000000-0000-4000-8000-000000000003';
  const evidence=residencyFixture({now,tournaments:tournament});
  const action=tournament?'BOOK_TOURNAMENT':'JOIN_GAME';
  if(envOnly) evidence.context.instance.homeStationId=null;
  const exercise={id:'exercise:fixture',studio:{id:station},room:{id:room},direction:{id:tournament?5280:4588},type:{id:tournament?1013:1613},
    timeFrom:evidence.startsAt,timeTo:new Date(Date.parse(evidence.startsAt)+3600000).toISOString(),availableClientSubscriptions:[]};
  const owned={subscriptionId:'instance:fixture',clientId:'client:fixture',productId:RESIDENCY_PRODUCT_ID,product:{id:RESIDENCY_PRODUCT_ID},
    status:'ACTIVE',purchaseDate:evidence.purchasedAt,activationDate:evidence.context.instance.activeFrom,expirationDate:evidence.context.instance.activeTo,visitsLeft:0};
  delete evidence.startsAt;
  const ctx={step:'exercise',caller:'split',action:'book',managedAction:action,tenantKey:'iSkq6G',actorClientId:'client:fixture',clientSubscriptionId:'instance:fixture',
    operationId:'operation:residency-fixture',exerciseId:exercise.id,authHeader:'Bearer fixture-token',
    lk1ProductIdentity:{tenantKey:'iSkq6G',actorClientId:'client:fixture',subscriptionId:'instance:fixture',productId:RESIDENCY_PRODUCT_ID,name:'Резидентство',purchaseDate:owned.purchaseDate,subscription:owned},
    lk1TariffProof:{source:'VIVA_EXISTING_TARIFF',amountMinor:100000,stationId:station,roomId:room,durationMinutes:60,startsAt:exercise.timeFrom,observedAt:now}};
  const split = paidJoin ? {} : undefined;
  if (paidJoin) {
    delete ctx.action; // Native split JOIN has no explicit action on the booking envelope.
    Object.assign(split, { action:'join', operationId:ctx.operationId, exerciseId:ctx.exerciseId,
      clientId:ctx.actorClientId, clientSubscriptionId:ctx.clientSubscriptionId });
    exercise.timeTo = new Date(Date.parse(exercise.timeFrom) + 90 * 60000).toISOString();
    Object.assign(ctx.lk1TariffProof, { amountMinor:262500, durationMinutes:90 });
    if (status === 'NEW') Object.assign(owned, { status, activationDate:null, expirationDate:null });
  }
  let msg={_subscriptionBooking:ctx,_splitCtx:split,payload:exercise,statusCode:200};
  let reads=0;const trace=[];
  for(let hop=0;hop<35;hop++) {
    const outputs=run(msg,{warn(){},error(){}},runtimeEnv,host);
    const index=outputs.findIndex(Boolean);trace.push([ctx.step,index,ctx.lk1MoneyReadbackPhase]);assert.ok(index>=0);
    msg=outputs[index];
    if(index===4) assert.fail('Gateway stopped: '+JSON.stringify(msg.payload)+' trace='+JSON.stringify(trace));
    if(ctx.step==='lk1_policy_decision' && msg._managedSubscriptionPolicyInput) {
      new Function('msg',evaluatorBody)(msg);
      assert.equal(msg._managedSubscriptionPolicyDecision.eligible,true,JSON.stringify(msg._managedSubscriptionPolicyDecision.blockers));
      assert.equal(msg._managedSubscriptionPolicyDecision.subscriptionVisitCount,0);
      assert.equal(msg._managedSubscriptionPolicyDecision.benefit.finalPriceMinor,paidJoin?183750:tournament?50000:70000);
      assert.ok(reads>=1);
      // Let the real router persist its PREPARED intent (mocked Mongo output only).
      const prepared=run(msg,{warn(){},error(){}},runtimeEnv,host).find(Boolean);
      assert.equal(prepared._subscriptionBooking.lk1.decision.subscriptionVisitCount,0);
      const saved=structuredClone(prepared._subscriptionBooking);
      // The installed timing wrapper nests the router declarations in try/finally.
      const source = paidJoin ? body.slice(body.indexOf('\ntry {\n') + 7, body.lastIndexOf('\n} finally {')) : body;
      const extracted=extractSubscriptionPricePreviewSource({source,label:'residency replay',roots:['lk1Fingerprint','lk1ReplayIdentityMatches']});
      const replay=new Function(extracted.source+';return {lk1Fingerprint,lk1ReplayIdentityMatches};')();
      const retry={tenantKey:ctx.tenantKey,actorClientId:ctx.actorClientId,clientSubscriptionId:ctx.clientSubscriptionId,
        operationId:ctx.operationId,managedAction:action,caller:'split',exerciseId:ctx.exerciseId};
      const operation={_id:ctx.operationKey,tenantKey:ctx.tenantKey,actorClientId:ctx.actorClientId,
        operationId:ctx.operationId,clientSubscriptionId:ctx.clientSubscriptionId,exerciseId:ctx.exerciseId,category:tournament?'tournament':'open_game',lk1:saved.lk1};
      for(const state of ['CONFIRMED','PENDING_CONFIRMATION']) {
        operation.state=state;
        globals.subscriptions_residency_booking_enabled=false;
        assert.equal(replay.lk1ReplayIdentityMatches(retry,operation),true);
        globals.subscriptions_residency_booking_enabled=true;
        const expired=structuredClone(evidence);expired.validUntil=new Date(Date.now()-60000).toISOString();
        assert.equal(replay.lk1ReplayIdentityMatches({...retry,residencyContext:expired},operation),true);
      }
      assert.equal(replay.lk1ReplayIdentityMatches(retry,{...operation,lk1:{...operation.lk1,residencyBinding:undefined}}),false);

      function recheck(change) {
        const state=structuredClone(saved);state.step='exercise_recheck';
        const fresh = structuredClone(owned);
        let current={_subscriptionBooking:state,_splitCtx:structuredClone(split),payload:exercise,statusCode:200};
        const proof=structuredClone(evidence);if(change) change(proof,state,fresh,current._splitCtx);
        for(let n=0;n<20;n++) {
          const out=run(current,{warn(){},error(){}},runtimeEnv,host);const port=out.findIndex(Boolean);current=out[port];
          if(port===4 || (state.step==='booking_create' && current.method==='POST')) return {port,message:current};
          if(state.step==='residency_context') current={...current,payload:proof,statusCode:200,responseUrl:current.url};
          else if(['lk1_money_owned_subscriptions','product_owned_recheck'].includes(state.step)) current={...current,payload:{content:[fresh],totalElements:1},statusCode:200,responseUrl:current.url};
          else assert.fail('Unexpected prewrite step: '+state.step+'/'+JSON.stringify(current.payload));
        }
        assert.fail('Prewrite did not terminate');
      }
      if (paidJoin && status === 'NEW') {
        for (const change of [
          proof => { proof.context.instance.state = 'PENDING'; },
          proof => { proof.context.clientSubscriptionId = 'other'; },
          (_, state) => { state.action = 'release'; },
          (_, state, row, join) => { join.operationId = 'other'; },
          (_, state, row, join) => { join.ownsExercise = true; },
          ...[{clientId:'other'}, {productId:station}, {holdUntil:evidence.purchasedAt},
            {isFrozen:true}, {activationDate:evidence.purchasedAt}, {refundedAt:evidence.purchasedAt},
            {status:'CANCELLED'}].map(fields => (_, state, row) => Object.assign(row, fields)),
        ]) assert.equal(recheck(change).port,4, String(change));
      }
      const allowed=recheck();
      assert.equal(allowed.message._subscriptionBooking.step,'booking_create',JSON.stringify(allowed.message.payload));
      assert.equal(allowed.message.payload.paymentType,'ON_PLACE');
      assert.equal(allowed.message.payload.clientSubscriptionId,undefined);
      globals.subscriptions_residency_booking_enabled=false;
      globals.subscriptions_residency_preview_enabled=true;
      assert.equal(recheck().port,4,'preview-only must not admit a new provider write');
      delete globals.subscriptions_residency_preview_enabled;
      if(envOnly) delete globals.subscriptions_residency_booking_enabled;
      else globals.subscriptions_residency_booking_enabled=true;
      for(const change of [
        proof=>{proof.context.policyDigest='sha256:'+'b'.repeat(64);},
        proof=>{proof.validUntil=new Date(Date.now()-1).toISOString();},
        (_proof,state)=>{state.lk1TariffProof.amountMinor=100001;}
      ]) assert.equal(recheck(change).port,4);
      return;
    }
    if(ctx.step==='residency_context') {reads++;msg={...msg,payload:structuredClone(evidence),statusCode:200,responseUrl:msg.url};}
    else if(ctx.step==='lk1_money_owned_subscriptions') msg={...msg,payload:{content:[owned],totalElements:1},statusCode:200,responseUrl:msg.url};
    else if(ctx.step==='lk1_operation_find' || ctx.step==='lk1_usage_operations') msg={...msg,payload:[]};
    else if(['active_bookings','history_bookings'].includes(ctx.step)) msg={...msg,payload:{content:[],totalElements:0},statusCode:200,responseUrl:msg.url};
    else assert.fail('Unexpected gateway step/output: '+ctx.step+'/'+index+'/'+JSON.stringify(msg.payload));
  }
  assert.fail('Gateway did not reach its decision: '+JSON.stringify(trace));
});
