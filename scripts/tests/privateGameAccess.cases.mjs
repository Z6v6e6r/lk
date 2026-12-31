import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { composePrivateGames, ids } from '../compose_private_game_access.mjs';
import { assertGameAccessIndexes, gameAccessIndexes } from '../lib/privateGameIndexes.mjs';
import { acceptsGamePatch, privateAdmission, routeCardAccess } from '../lib/privateGameAccess.mjs';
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
exact('only the pinned guards and read-only lookups change', () => {
  const before = JSON.parse(bytes);
  const changed = before.filter((n,i) => JSON.stringify(n) !== JSON.stringify(graph[i]));
  assert.deepEqual(changed.map(n => n.id).sort(), Object.values(ids).sort());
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
