import test from 'node:test';
import assert from 'node:assert/strict';
import {messageDb, uid} from './helpers/stationMessageHarness.mjs';
import {communityChatAdoptionPlan} from '../lib/stationMessageStream.mjs';
import {beginStationMessage, beginStationMessageStatus, runStationMessage} from '../lib/stationMessageOwner.mjs';
import {smId, smChatCommunityId, smTransition} from '../lib/stationMembershipLifetime.mjs';
import {beginStationRead, runStationRead} from '../lib/stationMessageRead.mjs';
import {historyActorAllowed,historyPage,historyRequest} from '../lib/stationMessageHistory.mjs';
import {streamHistoryRequest,streamHistorySnapshot,streamSummaryClassification} from '../lib/stationStreamHistory.mjs';

const actor = {id:'player-a'}, other = {id:'player-b'};
function example(type) {
  const db=messageDb(), c=db.tables.get('lk_communities')[0];
  if (type) c.communityType=type;
  else { delete c.communityType; delete c.typeSettingsRevision; }
  c.members.push(other);
  return {db,c};
}
for(const type of [undefined, 'FRIENDS','CORPORATE','LEAGUE','EVENT']) {
  test('shared LK1/LK2 chat, archive, read and removal: '+(type??'legacy'), async()=>{
    const {db,c}=example(type);
    if (!type) c.id='group-игра-Ёж-42';
    const communityId=c.id;
    assert.equal(streamSummaryClassification(c,actor,true).availability,'NOT_STATION');
    const before=structuredClone(c),plan=communityChatAdoptionPlan(c,uid(77));
    assert.deepEqual(c,before);
    assert.deepEqual(plan.filter.$expr.$eq[1].$literal,c);
    Object.assign(c,plan.update.$set);
    assert.equal(streamSummaryClassification(c,actor,true).availability,'AVAILABLE');
    const send=(requiredContract,n,text='Synthetic')=>runStationMessage(db,beginStationMessage({
      communityId,actor,requestId:uid(n),text,requiredContract,
    }));
    const first=await send(false,1);
    assert.equal(first.response.status,200);
    const second=await send(true,2);
    assert.equal(second.response.body.outcome,'CONFIRMED');
    assert.deepEqual((await send(true,2)).response.body,second.response.body);
    assert.equal((await send(true,2,'Changed')).response.body.outcome,'UNKNOWN');
    assert.equal(db.tables.get('lk_community_chat_messages').length,2);
    assert.equal(streamHistorySnapshot(c,other).publishedThroughSequence,2);
    const receipt=await runStationRead(db,beginStationRead({communityId,actor:other,body:{
      requestId:uid(3),streamId:uid(77),membershipEpoch:0,throughSequence:2,
    }}));
    assert.equal(receipt.response.body.outcome,'CONFIRMED');
    assert.equal(streamHistorySnapshot(c,other).readThroughSequence,2);
    assert.equal(streamHistorySnapshot(c,actor).readThroughSequence,0);
    assert.equal(historyActorAllowed(c,{id:'stranger'}),false);
    c.stationMembershipLifetime=smTransition(c,actor.id,'BANNED');
    c.members=[other];c.bannedMembers=[actor];
    assert.throws(()=>streamHistorySnapshot(c,actor));
    assert.equal((await send(true,4)).response.status,403);
    assert.equal((await runStationMessage(db,beginStationMessageStatus({communityId,actor,requestId:uid(2)}))).response.status,403);
    c.communityType='STATION';
    assert.equal(historyActorAllowed(c,other),false);
  });
}
test('legacy Russian slugs are exact chat keys, never player identifiers or paths',()=>{
  const id='group-игра-Ёж-42';
  assert.equal(smId(id),false);
  assert.equal(smChatCommunityId('a'+'я'.repeat(199)),true);
  assert.equal(historyRequest(id,{historyVersion:'2'}).communityId,id);
  assert.equal(streamHistoryRequest(id,{historyVersion:'3'}).communityId,id);
  assert.equal(streamHistoryRequest(id,{historyVersion:'3',mode:'ARCHIVE',streamId:uid(77),membershipEpoch:'0'}).communityId,id);
  assert.equal(beginStationRead({communityId:id,actor,requestId:uid(1),statusOnly:true}).ctx.communityId,id);
  assert.throws(()=>beginStationMessage({communityId:id,actor:{id},text:'x'}));
  assert.throws(()=>communityChatAdoptionPlan({...example().c,id,members:[{id}]},uid(77)));
  for (const communityId of [null,12,'',{},'я','a'+'я'.repeat(200),'.','..','g/я','g%2Fя','g?я','g#я','g\\я','g я','gя\n','g\u0000','g\u202eя','gе\u0308']) {
    assert.equal(smChatCommunityId(communityId),false);
    assert.throws(()=>communityChatAdoptionPlan({...example().c,id:communityId},uid(77)));
    assert.throws(()=>historyRequest(communityId,{historyVersion:'2'}));
    assert.throws(()=>streamHistoryRequest(communityId,{historyVersion:'3'}));
    assert.throws(()=>beginStationMessage({communityId,actor,text:'x'}));
    assert.throws(()=>beginStationMessageStatus({communityId,actor,requestId:uid(1)}));
    assert.throws(()=>beginStationRead({communityId,actor,requestId:uid(1),statusOnly:true}));
  }
});

test('legacy history gets stable UUIDs and duplicate times do not collapse rows',()=>{
  const page=()=>historyPage({before:null,limit:10,communityId:'group'},[],['first','second'].map(id=>({
    _id:id,id,communityId:'group',createdTs:1712000000000,text:'Same',authorName:'Synthetic',authorId:'player-a'
  })));
  assert.deepEqual(page(),page());
  assert.equal(new Set(page().messages.map(m=>m.publicId)).size,2);
});
test('no type conversion, implicit enrollment, duplicate, anonymous or banned actors',()=>{
  for (const change of [{communityType:'UNKNOWN'},{communityType:'STATION'},{archived:true},
    {members:[actor,actor]},{members:[{}]},{bannedMembers:[actor]},{communityMessageOutbox:[]}]) {
    assert.throws(()=>communityChatAdoptionPlan({...example('FRIENDS').c,...change},uid(77)));
  }
});

import {createHash} from 'node:crypto';
import {patchSharedCommunityChat} from '../lib/sharedCommunityChatGraph.mjs';
import {EVENT_BARRIER} from '../lib/communityRosterWrites.mjs';
test('rejects unknown graph, wrong tab and incomplete installed graph',()=>{
 const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
 assert.throws(()=>patchSharedCommunityChat('[]','unknown'),/PREIMAGE/);
 assert.throws(()=>patchSharedCommunityChat('[]',sha('[]')),/SCOPE/);
 const bytes=JSON.stringify([{id:'station_history_v2_router',z:'tab'},{id:'entry',method:'get',url:'/lk/communities/:communityId/messages',z:'tab'}]);
 assert.throws(()=>patchSharedCommunityChat(bytes,sha(bytes)),/COVERAGE/);
});
test('a pending group roster write must wait for acknowledgement and fail CAS across adoption',()=>{
 const write={query:{id:'group'},payload:{$set:{members:[]}}};
 const msg={_communityPolicyPreimage:{id:'group',members:[actor]}};
 const result=new Function('msg','outcome',EVENT_BARRIER)(msg,[write,{statusCode:200},null,null,null,null]);
 assert.deepEqual(result,[write,null,null,null,null,null]);
 assert.deepEqual(write.query.stationMembershipLifetime,{$exists:false});
 assert.deepEqual(write.query.communityType,{$exists:false});
 assert.equal(write._communityRosterDeferred[0].statusCode,200);
});
