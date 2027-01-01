import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { composePrivateGames, ids, validatePrivateGameGraph } from '../compose_private_game_access.mjs';
import { assertGameAccessIndexes, gameAccessIndexes } from '../lib/privateGameIndexes.mjs';
import { acknowledgeCard, acceptsGamePatch, privateAdmission, routeCardAccess } from '../lib/privateGameAccess.mjs';
import { gameSubscriptions, restrictPrivateJoin } from '../../src/components/games/privateGameAccess.ts';
import { RESIDENCY_PRODUCT_ID } from '../lib/residencyBookingContext.mjs';
import { journey, productId } from './helpers/splitCreateJourney.mjs';

const blocked = 'PRIVATE_GAME_SUBSCRIPTION_UNAVAILABLE';
test('only new private games lose ordinary subscriptions, never residency', () => {
  const options = [{ subscriptionId: 'regular' }, { subscriptionId: 'resident', residencyGameCandidate: true }];
  for (const isPrivate of [true,false]) for (const marker of [undefined, 'standard', 'openOnly']) {
    const restricted = restrictPrivateJoin({ settings: { isPrivate }, gameAccessV1: marker });
    assert.deepEqual(gameSubscriptions(options, restricted), isPrivate && marker ? options.slice(1) : options);
  }
  assert.equal(options.length, 2);
});
test('create requires explicit visibility and rejects conflicting or spoofed signals', () => {
  const check = (body, resident = false) => privateAdmission({}, { action: 'create' }, body, resident);
  for (const value of [null, 0, 'false', undefined]) assert.equal(check({ createPrivate: value }), 'GAME_VISIBILITY_REQUIRED');
  assert.equal(check({ createPrivate: false, createCard: { isPrivate: true } }), 'GAME_VISIBILITY_REQUIRED');
  assert.equal(check({ createPrivate: true, residencyGameCandidate: true }), blocked);
  assert.equal(check({ createPrivate: true }, true), null);
  assert.equal(check({ createCard: { isPrivate: false } }), null);
  assert.equal(check({ createPrivate: false }), null);
  for (const action of ['release','cancel-free']) {
    assert.equal(privateAdmission({ action }, { action: 'join', privateJoinRestricted: true }, {}, false), null);
  }
  for (const restricted of [true,false]) for (const resident of [true,false]) {
    assert.equal(privateAdmission({}, { action: 'join', privateJoinRestricted: restricted }, {}, resident),
      restricted && !resident ? blocked : null);
  }
});
test('composer rejects source drift', () => assert.throws(() => composePrivateGames(Buffer.from('[]')), /drift/));

const bytes = process.env.LK_PRIVATE_GAME_SOURCE && fs.readFileSync(process.env.LK_PRIVATE_GAME_SOURCE);
const graph = bytes && composePrivateGames(bytes);
const exact = (name, fn) => test(name, { skip: !graph }, fn);
exact('only the pinned guards, legacy acknowledgement and read branches change', () => {
  const before = JSON.parse(bytes);
  const changed = before.filter((n,i) => JSON.stringify(n) !== JSON.stringify(graph[i]));
  assert.deepEqual(changed.map(n => n.id).sort(), [...Object.values(ids),'5eaf4c087c0cc668'].sort());
  for (const node of graph.slice(before.length)) {
    assert.ok(node.type === 'catch' || node.type === 'mongodb4' && node.operation === 'find');
  }
  for (const n of graph.filter(x => Object.values(ids).includes(x.id))) {
    assert.doesNotThrow(() => new Function('msg', n.func));
  }
});
exact('create denies before effects, preserves public, legacy card and unacknowledged operation paths', () => {
  for (const [options, code] of [[{},blocked],[{ legacy:true,visibility:true },blocked],
    [{ legacy:true },'GAME_VISIBILITY_REQUIRED'],[{ visibility:false },'GAME_VISIBILITY_REQUIRED']]) {
    const h = journey(graph, options);
    assert.equal(h.status,409);
    assert.equal(h.body.details.code,code);
    assert.deepEqual(h.effects,[]);
    assert.equal(h.row,undefined);
  }
  for (const options of [{cardPrivate:false}, {legacy:true,visibility:false}, {cardPrivate:false,lostCardAck:true}]) {
    const h = journey(graph, options);
    assert.equal(h.status,200);
    assert.deepEqual(h.row.gameAccessKeys, ['exercise:' + h.event.id, 'booking:' + h.booking.id]);
    if (!options.legacy) assert.equal(h.card.gameAccessV1,'openOnly');
    assert.equal(h.effects.filter(x => x === 'booking_create').length,1);
  }
  const lost = journey(graph, { cardPrivate:false,lost:'lk1_create_attempt_saved' });
  assert.equal(lost.status,202);
  assert.deepEqual(lost.effects,[]);
});
exact('JOIN derives restriction from the stored game, not a request flag', () => {
  const { card, run } = journey(graph, {cardPrivate:false});
  for (const [flag, hidden, expected] of [['standard',true,true],[undefined,true,false],['openOnly',false,false]]) {
    const game = structuredClone(card);
    game.settings.isPrivate = hidden;
    game.gameAccessV1 = flag;
    const body = { clientPhone: game.organizer.phone, paymentMode:'subscription', privateJoinRestricted:!expected,
      clientSubscriptionId:game.metadata.splitPayment.clientSubscriptionId };
    const [, msg] = run(ids.join, { req:{body,headers:{}}, payload:[game], _splitJoinBody:body, _splitJoinGameId:game.id });
    assert.equal(msg._splitCtx?.privateJoinRestricted,expected);
  }
});
exact('PATCH protects new subscribed organizers without freezing legacy or ordinary games', () => {
  const { card, run } = journey(graph, {cardPrivate:false});
  for (const flag of [undefined,'openOnly','standard']) {
    const game = { ...card,gameAccessV1:flag };
    const [index, msg] = run(ids.patch,{ payload:[game],_organizerGuardBody:{ settings:{isPrivate:true} } });
    assert.equal(index,flag==='openOnly'?1:0);
    if (index===1) assert.equal(msg.payload.code,blocked);
  }
});

test('card lookup holds every output, covers paid drafts and refuses unknown storage', () => {
  for (const draft of [true,false]) for (const result of [[],[{gameAccessKeys:['exercise:one']}],null,[{}]]) {
    const row = { booking:{exerciseId:'one',bookingIds:['seat']}, settings:{isPrivate:true,payMode:'split'} };
    const insert = draft ? row : {};
    const out = [];
    if (draft) out[6] = { _gamePaymentConfirmCtx:{ pending:[{},{$setOnInsert:row}] } };
    else out[0] = { query:{},payload:{$set:row,$setOnInsert:insert} };
    const msg = {req:{}};
    const dispatch = routeCardAccess;
    const read = dispatch(msg,()=>out);
    assert.deepEqual(read.filter(Boolean),[read[7]]);
    assert.deepEqual(read[7].payload[0].gameAccessKeys.$in,['exercise:one','booking:seat']);
    const done = dispatch({...read[7],payload:result},assert.fail);
    assert.equal(msg.req._lkGameAccess,undefined);
    if (!result || result[0] && !result[0].gameAccessKeys) assert.equal(done[1].statusCode,503);
    else if (result.length) assert.equal(done[1].statusCode,409);
    else { assert.equal(done,out); assert.equal(insert.gameAccessV1,'standard'); }
  }
});

exact('legacy upsert, direct exercise lookup and product admission use authoritative data', () => {
  const {card,run,row,req} = journey(graph,{cardPrivate:false});
  for (const hidden of [true,false]) {
    const body = structuredClone(card);
    delete body.id; delete body.gameAccessV1; delete body.gameAccessExercise; delete body.metadata.createDigest;
    body.settings.isPrivate = hidden;
    body.metadata.splitPayment.selectedPaymentMode = 'one_time';
    delete body.metadata.splitPayment.clientSubscriptionId;
    const [branch,m] = run(ids.create,{payload:body,req:{body,path:'/lk/games',query:{}}});
    assert.equal(branch,7);
    const [index,write] = run(ids.create,{...m,payload:[{gameAccessKeys:row.gameAccessKeys}]});
    assert.equal(index,hidden?1:0);
    if (hidden) assert.equal(write.statusCode,409);
    else assert.equal(write.payload.$setOnInsert.gameAccessV1,'openOnly');
  }
  for(const resident of [false,true]) {
    const ctx = {step:'lk1_product_identity_return',action:'book',caller:'split',managedAction:'JOIN_GAME',
      clientSubscriptionId:row.clientSubscriptionId,exerciseId:row.exerciseId,actorClientId:row.actorClientId,
      tenantKey:row.tenantKey,authHeader:'Bearer synthetic',operationId:row.operationId,
      lk1ProductIdentity:{ productId:resident?RESIDENCY_PRODUCT_ID:productId,subscriptionId:row.clientSubscriptionId,
        name:'fixture',actorClientId:row.actorClientId,tenantKey:row.tenantKey }};
    const [i,m]=run(ids.booking,{_subscriptionBooking:ctx,_splitCtx:{action:'join',privateJoinRestricted:true},req,statusCode:200});
    if (resident) assert.equal(i,0);
    else {assert.equal(i,4);assert.equal(m.payload.details.code,blocked);}
  }
});

exact('legacy confirmation binds new card visibility before receipt claim and preserves old payments', () => {
  const { card, run } = journey(graph, {cardPrivate:false});
  for (const hidden of [true,false]) {
    const body = structuredClone(card);
    body.action = 'confirm';
    body.paymentRef = card.payment.paymentRef;
    body.settings.isPrivate = hidden;
    const [branch, write] = run(ids.create, {payload:body, req:{body,path:'/lk/games/payment/confirm',query:{}}});
    assert.equal(branch,4);
    assert.equal(write.query.$or[0]['metadata.paymentRef'], body.paymentRef);
    const [legacy,unbound,bound] = write.query.$and[0].$or;
    assert.deepEqual(legacy, {gameAccessV1:{$exists:false}});
    assert.deepEqual(unbound, {gameAccessV1:'standard', gameAccessExercise:{$exists:false}, 'settings.isPrivate':hidden});
    assert.deepEqual(bound.gameAccessV1,hidden?'standard':{$in:['standard','openOnly']});
    assert.equal(bound.gameAccessExercise,card.gameAccessExercise);
    assert.equal(bound['settings.isPrivate'],hidden);
  }
});

exact('full-court confirmation binds the recovered exercise only to the same marked booking', () => {
  const {card,run} = journey(graph,{cardPrivate:false});
  const body = structuredClone(card);
  delete body.metadata.splitPayment;
  body.settings.payMode = 'self';
  body.paymentRef = body.payment.paymentRef;
  body.action = 'confirm';
  const receipt = new Function('msg','global','env','crypto','fs',graph.find(n=>n.id===ids.receipt).func);
  const simulated = {
    constants:fs.constants, openSync:()=>1, closeSync:()=>{}, readFileSync:()=>'run\n',
    fstatSync:()=>({isFile:()=>true,nlink:1,uid:0,mode:0o600,size:4}),
  };
  const next = msg=>receipt(msg,new Map(),{get:k=>k.endsWith('_FILE')?'/fixture':'0'},crypto,simulated);
  const draft = structuredClone(body);
  draft._id = 'draft';
  draft.gameAccessV1 = 'standard';
  delete draft.gameAccessExercise;
  for (const part of [draft.booking,draft.metadata]) {
    delete part.exerciseId;
    delete part.vivaExerciseId;
  }
  for (const scenario of ['marked','legacy','wrong seat','wrong owner','conflicting exercise']) {
    const stored = structuredClone(draft);
    if (scenario==='legacy') delete stored.gameAccessV1;
    if (scenario==='wrong seat') stored.booking.bookingIds=['other'];
    if (scenario==='wrong owner') stored.organizer.id='other';
    const [,plan] = run(ids.create,{payload:structuredClone(body),req:{body,path:'/lk/games/payment/confirm',query:{}}});
    if (scenario==='conflicting exercise') plan.payload.$set.metadata.exerciseId='other';
    const read = next(plan)[2];
    assert.equal(read.payload[1].projection.gameAccessV1,1);
    const out = next({...read,payload:[stored]});
    if (!['marked','legacy'].includes(scenario)) {
      assert.equal(out[5].statusCode,409);
      assert.ok(!out[0]);
      continue;
    }
    const claim = out[0];
    const write = next({...claim,payload:{acknowledged:true,upsertedCount:1,upsertedId:claim.payload[0]._id}})[1];
    const [target,update] = write.payload;
    if (scenario==='legacy') {
      assert.ok(!Object.hasOwn(update.$set,'gameAccessExercise'));
      assert.ok(!Object.hasOwn(target,'gameAccessV1'));
      continue;
    }
    assert.equal(target.gameAccessV1,'standard');
    assert.deepEqual(target.gameAccessExercise,{$exists:false});
    assert.deepEqual(target['booking.bookingIds'],draft.booking.bookingIds);
    assert.equal(update.$set.gameAccessExercise,card.gameAccessExercise);
    assert.ok(acceptsGamePatch({...stored,...update.$set},{metadata:{exerciseId:card.gameAccessExercise}}));
  }
});

exact('generic subscription booking checks the exercise, missing Mongo evidence stops before booking', () => {
  const {run,row,req,event}=journey(graph,{cardPrivate:false});
  const ctx = {step:'exercise',action:'book',caller:'http',managedAction:'JOIN_GAME',
    clientSubscriptionId:row.clientSubscriptionId,exerciseId:event.id,actorClientId:row.actorClientId,
    tenantKey:row.tenantKey,authHeader:'Bearer synthetic',operationId:row.operationId,
    lk1ProductIdentity:{ productId,subscriptionId:row.clientSubscriptionId,
      name:'fixture',actorClientId:row.actorClientId,tenantKey:row.tenantKey }};
  for (const caller of ['http','split']) {
    const input = { _subscriptionBooking:{...ctx,caller},req,statusCode:200,payload:event };
    if (caller === 'split') {
      delete input._subscriptionBooking.action;
      input._splitCtx = {action:'join'};
    }
    const [i,m]=run(ids.booking,input);
  assert.equal(i,10);
    assert.equal(m.payload[0].gameAccessExercise,event.id);
    for (const payload of [[{}],null]) {
      const [branch,result]=run(ids.booking,{...structuredClone(m),payload});
      assert.equal(branch,4);
      assert.equal(result.statusCode,payload?409:503);
      assert.equal(result.payload.details.code,payload?blocked:'PRIVATE_GAME_ACCESS_UNKNOWN');
    }
  }
});

test('partial settings retain visibility and stored exercise aliases cannot diverge', () => {
  const game = {gameAccessV1:'standard', gameAccessExercise:'original', settings:{isPrivate:true}};
  const patch = {settings:{ratingGame:false}};
  assert.ok(acceptsGamePatch(game,patch));
  assert.equal(patch.settings.isPrivate,true);
  for (const key of ['exercise_id','viva_exercise_id','exerciseId','vivaExerciseId']) {
    for (const body of [{metadata:{splitPayment:{[key]:'other'}}},{booking:{[key]:'other'}},{metadata:{[key]:'other'}}]) {
      assert.equal(acceptsGamePatch(game,body),false);
    }
  }
  assert.ok(acceptsGamePatch(game,{metadata:{viva_exercise_id:'ORIGINAL'}}));
});

test('both lookup indexes must be present and usable before release',async () => {
  const db = (overrides = {}, stage = 'IXSCAN') => ({collection:collection => {
    const item = gameAccessIndexes.find(index => index.collection === collection);
    return {indexes:async()=>[{...item,...overrides}],find:(_,options)=>({limit:()=>({
      explain:async()=>({queryPlanner:{winningPlan:{stage,indexName:options.hint}}}),
    })})};
  }});
  await assertGameAccessIndexes(db());
  for (const invalid of [{name:'wrong'},{sparse:false},{unique:true},{hidden:true},{key:{other:1}}]) {
    await assert.rejects(assertGameAccessIndexes(db(invalid)),/not ready/);
  }
  await assert.rejects(assertGameAccessIndexes(db({},'COLLSCAN')),/lookup plan/);
});

test('legacy upsert cannot acknowledge a refused or lost write or run autojoin early', () => {
  for (const result of [{matchedCount:1,upsertedCount:0},{matchedCount:0,upsertedCount:1},
    {matchedCount:0,upsertedCount:0},{acknowledged:false,matchedCount:1,upsertedCount:0},null]) {
    const req = {}, reply = {}, autojoin = {};
    const [write,...early] = acknowledgeCard({req},()=>[{req},reply,null,autojoin]);
    assert.deepEqual(early,[]);
    const returned = acknowledgeCard({...write,payload:{acknowledged:true,...result}},assert.fail);
    assert.equal(req._lkGameSave,undefined);
    if (result?.acknowledged!==false && (result?.matchedCount || result?.upsertedCount)) {
      assert.equal(returned[1],reply);
      assert.equal(returned[3],autojoin);
    } else {
      assert.equal(returned[1].statusCode,503);
      assert.equal(returned[3],undefined);
    }
  }
});

exact('JOIN closes between first eligibility and provider recheck, no booking dispatched',()=>{
  const {run,row,req,event}=journey(graph,{cardPrivate:false});
  for (const caller of ['http','split']) {
    const ctx = {step:'exercise_recheck',action:'book',caller,managedAction:'JOIN_GAME',
      clientSubscriptionId:row.clientSubscriptionId,exerciseId:event.id,actorClientId:row.actorClientId,
      tenantKey:row.tenantKey,operationKey:'synthetic-join',operationId:row.operationId,
      lk1ProductIdentity:{ productId,subscriptionId:row.clientSubscriptionId,
        name:'fixture',actorClientId:row.actorClientId,tenantKey:row.tenantKey }};
    const input={_subscriptionBooking:ctx,req,statusCode:200,payload:event};
    if (caller==='split') { delete ctx.action;input._splitCtx={action:'join'}; }
    const [branch,m]=run(ids.booking,input);
    assert.equal(branch,10);
    for(const result of [[{}],null]) {
      const [index,write]=run(ids.booking,{...structuredClone(m),payload:result});
      assert.equal(index,3);
      assert.equal(write.payload[1].$set.state,'FAILED');
      assert.equal(write.payload[1].$set.failure.statusCode,result?409:503);
      assert.equal(write._subscriptionBooking.step,'operation_fail');
    }
  }
});

exact('complete graph rejects broken cross-tab links, unsafe lookups and unrelated changes',()=>{
  const before=JSON.parse(bytes);
  const links=graph.findIndex(n=>n.links?.length && n.z!==graph.find(t=>t.id===n.links[0])?.z);
  assert.ok(links>=0);
  for(const [index,patch] of [[links,{links:['missing']}],
    [graph.findIndex(n=>n.id==='lk_game_access_operation'),{operation:'deleteOne'}],
    [graph.findIndex(n=>n.type==='http in'),{method:'changed'}],
    [graph.findIndex(n=>n.id==='5eaf4c087c0cc668'),{wires:[[]]}]]) {
    const candidate=graph.slice();
    candidate[index]={...graph[index],...patch};
    assert.throws(()=>validatePrivateGameGraph(before,candidate),/unresolved target|Unexpected game access/);
  }
});

exact('LK1 refusal precedes the daily visit claim and never abandons an already owned visit',()=>{
  const {run,row,req,event}=journey(graph,{cardPrivate:false});
  const ctx={step:'lk1_policy_decision',caller:'split',managedAction:'JOIN_GAME',
    clientSubscriptionId:row.clientSubscriptionId,exerciseId:event.id,actorClientId:row.actorClientId,
    operationKey:'synthetic-join',operationId:row.operationId,tenantKey:row.tenantKey,
    lk1:structuredClone(row.lk1),lk1ProductIdentity:{productId,subscriptionId:row.clientSubscriptionId,
      name:'fixture',actorClientId:row.actorClientId,tenantKey:row.tenantKey}};
  const input={_subscriptionBooking:ctx,_splitCtx:{action:'join'},req,statusCode:200,
    _managedSubscriptionPolicyDecision:row.lk1.decision,payload:event};
  const [branch,m]=run(ids.booking,structuredClone(input));
  assert.equal(branch,10);
  for(const payload of [[{}],null]) {
    const [index,reply]=run(ids.booking,{...structuredClone(m),payload});
    assert.equal(index,4);
    assert.equal(reply.statusCode,payload?409:503);
    assert.equal(reply._subscriptionBooking?.lk1DailyVisitOwned,undefined);
  }
  const [next,save]=run(ids.booking,{...structuredClone(m),payload:[]});
  assert.equal(next,2);
  assert.equal(save.payload[0].state,'PREPARED');
  Object.assign(ctx,{step:'exercise_recheck',productRecheckReady:true,lk1DailyVisitOwned:true});
  const [after,result]=run(ids.booking,input);
  assert.notEqual(after,10);
  assert.notEqual(result?._subscriptionBooking?.step,'operation_fail');
});
