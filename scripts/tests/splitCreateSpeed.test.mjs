import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { composeCreateSpeed, ids } from '../compose_split_create_speed.mjs';
import { startCreateReads, receiveCreateReads, consumeActive, reuseCreateList } from '../lib/splitCreateReads.mjs';
import { cardStorage, createCardIntent } from '../lib/splitCreateCard.mjs';
import { journey } from './helpers/splitCreateJourney.mjs';
import { gameQuarterAdmission, getEventAllowedLevelLabel } from '../../src/utils/levelAdmission.ts';

const pair = () => startCreateReads({ _msgid:'unique', method:'GET', url:'/subscriptions',
  req:{method:'POST',originalUrl:'/lk/games/split/create'},
  _splitCtx:{ action:'create', operationId:'op',clientSubscriptionId:'sub' },
  _subscriptionBooking:{ caller:'split',lk1BeforeCreate:true,operationId:'op', actorClientId:'actor',
    tenantKey:'tenant', clientSubscriptionId:'sub', step:'prospective_subscriptions',managedAction:'CREATE_GAME' } }, '/active','nonce',20)
  .map(m=>({...m,statusCode:200,responseUrl:m.url,payload:m.url}));

test('read pair tolerates reordering, preserves lowest clock and never accepts a duplicate',()=>{
  const [a,b]=pair();
  assert.equal(receiveCreateReads(a,30),false);
  assert.equal(Object.keys(a.req).includes('_lkCreatePair'),false);
  assert.equal(receiveCreateReads(b,50),true);
  assert.equal(b.payload,'/subscriptions');
  b._subscriptionBooking.step='lk1_operation_find';
  assert.equal(consumeActive(b,b._subscriptionBooking,60),true);
  assert.equal(Date.parse(b._subscriptionBooking.activeBookingsObservedAt),20);
  assert.equal(b.payload,'/active');
  assert.equal(consumeActive(b,b._subscriptionBooking,61),false);
  const [x,y]=pair();
  assert.equal(receiveCreateReads(y,25),false);
  assert.equal(receiveCreateReads(x,30),true);
  x._subscriptionBooking.step='lk1_operation_find';
  assert.equal(consumeActive(x,x._subscriptionBooking,2021),false);
  const [one,two]=pair();
  const copy={...one};
  assert.equal(receiveCreateReads(one,35),false);
  assert.equal(receiveCreateReads(copy,36),true);
  assert.equal(copy.statusCode,503);
  assert.equal(receiveCreateReads(two,37),false);
});
test('mixed identity, late, redirect and failed reads cannot reach pricing or admission',()=>{
  for (const change of [m=>m._subscriptionBooking.actorClientId='foreign',m=>m.statusCode=500,
    m=>m.responseUrl='/other',m=>m.method='POST',m=>m.error={},m=>m._splitCtx.operationId='other',()=>{}]) {
    const [a,b]=pair(); change(a);
    assert.equal(receiveCreateReads(a,change.length?30:11000),true);
    assert.equal(a.statusCode,503);
    assert.equal(receiveCreateReads(b,40),false);
  }
});
test('advisory snapshot is single-use, exact and never accepted for a write',()=>{
  const ctx={caller:'split_create_readonly_preflight',managedAction:'CREATE_GAME',actorClientId:'a',
    tenantKey:'t',operationId:'o',clientSubscriptionId:'s'};
  const msg={_msgid:'r',_splitCtx:{action:'create',operationId:'o',clientSubscriptionId:'s'}};
  const proof=()=>({_lkCreateList:{request:'r',actor:'a',tenant:'t',operation:'o',selected:'s',at:10,row:{}}});
  const req=proof();
  assert.ok(reuseCreateList(req,ctx,30,msg));
  assert.equal(reuseCreateList(req,ctx,31,msg),false);
  for (const drift of [{lk1BeforeCreate:true},{caller:'split'},{actorClientId:'foreign'},{tenantKey:'x'},
    {clientSubscriptionId:'z'},{operationId:'q'}]) assert.equal(reuseCreateList(proof(),{...ctx,...drift},30,msg),false);
  assert.equal(reuseCreateList(proof(),ctx,1011,msg),false);
});
test('card projection requires verified actor, server-admitted free CREATE and original reference',()=>{
  const ctx={caller:'split',managedAction:'CREATE_GAME',lk1BeforeCreate:true,actorClientId:'a',tenantKey:'t',
    operationId:'o',actorPhone:'fixture',cardProfile:{name:'true'},clientSubscriptionId:'s'};
  const s={action:'create',operationId:'o',clientId:'a',clientSubscriptionId:'s',paymentRef:'ref',shareCount:4,maxClientsCount:4};
  const msg={_splitCtx:s,req:{body:{paymentRef:'ref',createCard:{version:1,isPrivate:true,ratingGame:false,name:'spoof',paid:true}}}};
  const intent=(c={},amount=0)=>createCardIntent(msg,{...ctx,...c},{eligible:true,benefit:{finalPriceMinor:amount}},'id');
  assert.equal(intent().display.name,'true');
  assert.equal(intent({},1),null);
  for(const drift of [{actorClientId:'b'},{managedAction:'JOIN_GAME'},{lk1BeforeCreate:false},{caller:'http'}]) assert.equal(intent(drift),null);
  msg.req.body.paymentRef='other';
  assert.equal(intent(),null);
});
test('a numeric whole-grade card is joinable only within its declared grade', () => {
  // The graph builder embeds the function without its module scope.
  const create = new Function('return (' + createCardIntent + ')')();
  const ctx = { caller: 'split', managedAction: 'CREATE_GAME', lk1BeforeCreate: true, actorClientId: 'player',
    actorPhone: 'fixture', tenantKey: 'tenant', cardProfile: {}, operationId: 'op', clientSubscriptionId: 'pass' };
  const split = { action: 'create', operationId: 'op', clientId: 'player', clientSubscriptionId: 'pass',
    paymentRef: 'ref', shareCount: 4, maxClientsCount: 4 };
  const precise = { touched: true, minGrade: 2.5, maxGrade: 2.5, minLevel: 'D+', maxLevel: 'D+',
    minLabel: 'D+', maxLabel: 'D+' };
  const card = (range, fields = {}) => {
    const createCard = { version: 1, isPrivate: false, ratingGame: true, minRating: null, maxRating: null,
      ratingRangePrecise: range, ...fields };
    const msg = { _splitCtx: split, req: { body: { paymentRef: 'ref', createCard } } };
    const before = structuredClone(msg);
    const intent = create(msg, ctx, { eligible: true, benefit: { finalPriceMinor: 0 } }, 'server-id');
    assert.deepEqual(msg, before);
    return { settings: intent.settings, metadata: intent.meta, size: JSON.stringify(intent).length };
  };
  const game = card(precise);
  assert.equal(getEventAllowedLevelLabel(game), 'D+1–D+4');
  assert.deepEqual(game.settings, { ratingGame: true, payMode: 'split', isPrivate: false, minRating: 'D+', maxRating: 'D+' });
  assert.deepEqual([1.99999, 2, 2.5, 2.99999, 3].map(n => gameQuarterAdmission(game, n)),
    ['outside', 'allow', 'allow', 'allow', 'outside']);
  assert.deepEqual(card(precise, { minRating: 2.5, maxRating: 2.5 }), game);
  // Presets identify grades, not admission cutoffs. The D preset itself is already in D+.
  for (const [grade, preset, from, until] of [
    ['D', 2, 1, 2], ['D+', 2.5, 2, 3], ['C', 3, 3, 3.5], ['C+', 3.5, 3.5, 4],
    ['B', 4.2, 4, 4.7], ['B+', 5, 4.7, 5.5], ['A', 6, 5.5, 7],
  ]) {
    const whole = card({ touched: true, minGrade: preset, maxGrade: preset, minLevel: grade, maxLevel: grade,
      minLabel: grade, maxLabel: grade });
    assert.equal(gameQuarterAdmission(whole, from), 'allow', grade);
    assert.equal(gameQuarterAdmission(whole, until - 0.00001), 'allow', grade);
    assert.equal(gameQuarterAdmission(whole, until), grade === 'A' ? 'allow' : 'outside', grade);
    if (from > 1) assert.equal(gameQuarterAdmission(whole, from - 0.00001), 'outside', grade);
  }
  const plus = { touched: true, minGrade: 5, maxGrade: 5, minLevel: 'B+', maxLevel: 'B+',
    minLabel: 'B+', maxLabel: 'B+' };
  // A conflicting label of equal length leaves the old serialized shape intact.
  const oldSize = card({ ...plus, maxLabel: 'C+' }, { participantComment: 'x' }).size;
  assert.equal(card(plus, { participantComment: 'x'.repeat(12001 - oldSize) }).size, 12000);
  const narrower = { touched: true, minGrade: 'D+', maxGrade: 'D+', minLevel: 2, maxLevel: 3,
    minLabel: 'D+ 2', maxLabel: 'D+ 3' };
  assert.equal(gameQuarterAdmission(card(narrower, { minRating: 'D+', maxRating: 'D+' }), 2.1), 'outside');
  for (const change of [{ maxGrade: 3 }, { minLevel: 2 }, { maxLabel: 'D+ 3' }, { minGrade: 2.7, maxGrade: 2.7 }]) {
    assert.equal(gameQuarterAdmission(card({ ...precise, ...change }), 2.5), 'invalid');
  }
  assert.equal(gameQuarterAdmission(card(precise, { maxRating: 'C' }), 2.5), 'invalid');
  assert.equal(gameQuarterAdmission(card(precise, { ratingGame: false }), 2.5), 'invalid');
});
test('card upsert is insert-only, majority confirmed, no repeated autojoin or success after failed acknowledgement',()=>{
  const record={id:'g',metadata:{splitPayment:{}},booking:{},settings:{},organizer:{}};
  const start=()=>({_createCard:{step:'insert',record,result:{operationId:'operation'}}});
  for(const matchedCount of [0,1]) {
    const m=start();
    const [write]=cardStorage(m);
    assert.deepEqual(Object.keys(write.payload[1]),['$setOnInsert']);
    assert.equal(write.payload[2].writeConcern.w,'majority');
    write.payload={acknowledged:true,matchedCount,upsertedCount:1-matchedCount};
    const [,read]=cardStorage(write);
    assert.equal(read.payload[1].readConcern.level,'majority');
    assert.equal(cardStorage({...read,payload:[]})[2].statusCode,202);
    const result=cardStorage({...read,payload:[{_id:'g'}]});
    assert.equal(result[2].payload.serverCardId,'g');
    assert.equal(Boolean(result[3]),!matchedCount);
  }
  const [lost]=cardStorage(start());
  const [,probe]=cardStorage({...lost,error:{}});
  assert.deepEqual(probe.payload[0],{_id:'g'});
  probe._createCard.deadline=0;
  assert.equal(cardStorage({...probe,payload:[]})[2].statusCode,202);
});
test('builder refuses an unreviewed graph',()=>assert.throws(()=>composeCreateSpeed(Buffer.from('[]')),/drift/));

const fixture=process.env.LK_CREATE_SPEED_SOURCE;
const bytes=fixture && fs.readFileSync(fixture);
const graph=bytes && composeCreateSpeed(bytes);
const exact=(name,fn)=>test(name,{skip:!graph},fn);
exact('pinned real graph: unchanged provider effects, price, limit, and confirmed card before first 200',()=>{
  const original=JSON.parse(bytes);
  const changes=original.filter((n,i)=>JSON.stringify(n)!==JSON.stringify(graph[i]));
  assert.deepEqual(changes.map(n=>n.id).sort(),[ids.booking,ids.product,ids.split,ids.read].sort());
  assert.equal(graph.length-original.length,4);
  const before=journey(original), after=journey(graph);
  assert.equal(before.status,200);
  assert.equal(after.status,200);
  assert.deepEqual(before.effects,['create_exercise','booking_create']);
  assert.deepEqual(after.effects,[...before.effects,'insertCard']);
  assert.deepEqual(after.body.gameMinutes,before.body.gameMinutes);
  assert.equal(after.body.subscriptionVisitCount,1);
  assert.equal(after.body.toPayMinor,0);
  assert.equal(after.body.serverCardId,after.card.id);
  assert.equal(after.card.organizer.name,'Test');
  assert.equal(after.card.settings.isPrivate,true);
  assert.equal(after.card.metadata.gameTitle,'Game');
  assert.equal(after.card.metadata.splitPayment.shareAmountMinor,125000);
  assert.equal(after.card.booking.endTs-after.card.booking.startTs,3600000);
  assert.equal(after.card.resultRosterSnapshot != null,true);
  const count=(r,k)=>r.trace.filter(x=>x[2]===k).length;
  assert.equal(count(before,'owned'),4);
  assert.equal(count(after,'owned'),3);
  assert.equal(count(before,'prospective_subscriptions'),3);
  assert.equal(count(after,'prospective_subscriptions'),1);
  assert.equal(count(after,'product_owned_recheck'),1);
  const legacy=journey(graph,{legacy:true});
  assert.equal(legacy.body.serverCardId,undefined);
  assert.deepEqual(legacy.effects,before.effects);
});
exact('pre-write revocation, incomplete history and CAS uncertainty never create a second booking',()=>{
  for(const [options,effects] of [
    [{revoked:true},['create_exercise']],
    [{lost:'lk1_create_attempt_saved'},[]],
    [{lost:'lk1_create_booking_bound'},['create_exercise']],
    [{lost:'operation_confirm'},['create_exercise','booking_create']],
    [{noInsert:'always'},['create_exercise','booking_create','insertCard','insertCard']],
    [{history:{content:[],last:false,totalElements:5}},[]],
  ]) {
    const r=journey(graph,options);
    assert.deepEqual(r.effects,effects);
    assert.notEqual(r.status,200);
    assert.equal(r.body.serverCardId,undefined);
  }
});

function recover(h, tamper=false) {
  const operation=structuredClone(h.row);
  if(tamper)operation.createReceipt.card.settings.isPrivate=false;
  let m={req:{method:'GET',originalUrl:'/lk/games/split/create-result',headers:h.req.headers,query:h.req.query}};
  for(let i=0;i<10;i++){
    const [idx,msg]=h.run(ids.read,m);
    if(idx===2)return msg;
    if(idx===3){
      const [index,read]=h.run(ids.card,msg);
      assert.equal(index,1);
      if(!h.card)return h.run(ids.card,{...read,payload:[]})[1];
      const query=read.payload[0];
      for(const [key,value] of Object.entries(query)){
        const actual=key==='_id'?h.card.id:key.split('.').reduce((x,k)=>x[k],h.card);
        if(value?.$type)assert.equal(typeof actual,value.$type);
        else assert.equal(actual,value,key);
      }
      return h.run(ids.card,{...read,payload:[{_id:h.card.id}]})[1];
    }
    const step=msg._splitCreateResult.state.stage;
    if(idx===0)assert.equal(msg.method,'GET');
    m={...msg,statusCode:200,responseUrl:msg.url,payload:idx===1?[operation]:
      step==='profile'?{id:operation.actorClientId}:step==='exercise'?{...h.event,isCancelled:false}:[h.booking]};
  }
  throw Error('unbounded recovery');
}
exact('lost client response: authenticated GET checks original booking and card without a second write',()=>{
  const h=journey(graph,{lostCardAck:true});
  assert.equal(h.status,200);
  assert.equal(h.effects.filter(x=>x==='insertCard').length,1);
  const result=recover(h);
  assert.equal(result.statusCode,200,result.payload.code);
  assert.equal(result.payload.serverCardId,h.card.id);
  assert.equal(recover(h,true).statusCode,202);
  h.booking.isCancelled=true;
  assert.equal(recover(h).statusCode,202);
});

exact('history is requested only after active has completed, including reversed responses',()=>{
  let activeReceived=false, historySent=false;
  const h=journey(graph,{reverse:true,observe(id,index,step,msg,pair){
    if (pair && step==='prospective_subscriptions') {
      assert.equal(historySent,false);
      activeReceived=true;
    }
    if (step==='history_bookings') {
      assert.ok(activeReceived);
      assert.match(msg.url,/history[?]includeCanceled=true&size=1000$/);
      historySent=true;
    }
  }});
  assert.ok(historySent);
  assert.equal(h.status,200);
});

exact('a missing insert is repaired once on original POST, never on a result GET',()=>{
  const repaired=journey(graph,{noInsert:'first'});
  assert.equal(repaired.status,200);
  assert.deepEqual(repaired.effects,['create_exercise','booking_create','insertCard','insertCard']);
  const unavailable=journey(graph,{noInsert:'always'});
  assert.equal(unavailable.status,202);
  assert.equal(unavailable.card,null);
  assert.equal(recover(unavailable).statusCode,202);
});
