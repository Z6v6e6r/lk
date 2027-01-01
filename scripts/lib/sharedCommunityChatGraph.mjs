import { createHash } from 'node:crypto';
import { Script } from 'node:vm';
import { EVENT_BARRIER } from './communityRosterWrites.mjs';
import { stationLifetimeRuntimeSource } from './stationMembershipReceiverSource.mjs';
import { streamOverviewArguments, streamOverviewRows } from './stationStreamHistory.mjs';
import { readFileSync } from 'node:fs';

// Exact embedded fragments from LK1 58cbbb25, independent of the operator-approved
// checksum of the complete graph. Preserve installed Node-RED compatibility shims.
const pins = {
  "roster": [
    "const preimage = msg._communityPolicyPreimage;",
    18858,
    "5399b2a1443bedb469f483fb265129500fbb20fbabab76ff6450f67122eb41b1"
  ],
  "stationMembershipLifetime": [
    "const crypto = typeof nodeCrypto === 'undefined' ? null : nodeCrypt",
    14590,
    "6cf7c2937291b6d699fc90ad09f991f5717d9a1a1110c04fb4dfd20d52bda33d"
  ],
  "stationMessageHistory": [
    "// Read-only STATION history. No candidate, outbox, event or receip",
    10397,
    "f31b67346777b916344d3cc5437c3d837b2207beac640486aeb02f8043b29d00"
  ],
  "stationMessageRead": [
    "const srMessages='lk_community_chat_messages',srCommunities='lk_com",
    11125,
    "a55a65cd404f4fc7916c2901a41e7723983e62d626bf0722b49a85fa0f9526f2"
  ]
};
const sha = value => createHash('sha256').update(value).digest('hex');
const runtime = name => readFileSync(new URL('./'+name+'.mjs',import.meta.url),'utf8')
  .replace(/^import .*;\n/gm,'').replace(/^export /gm,'').trim();
function replacePinned(source,name,next) {
  const [prefix,size,hash]=pins[name], start=source.indexOf(prefix);
  if(start<0 || start!==source.lastIndexOf(prefix) || sha(source.slice(start,start+size))!==hash) throw Error('CHAT_PATCH_DRIFT_'+name);
  return source.slice(0,start)+next.trim()+source.slice(start+size);
}
const streamIdEdit = ['!smId(intent.communityId)', '!smChatCommunityId(intent.communityId)'];
const senderEdits = [
  ["if(!smId(communityId)||!smId(actor?.id))", "if(!smChatCommunityId(communityId)||!smId(actor?.id))"],
  ["if(!smId(communityId)||!smId(actor?.id)||!smUuid(requestId))", "if(!smChatCommunityId(communityId)||!smId(actor?.id)||!smUuid(requestId))"],
  [
    "c.archived!==true && c.communityType==='STATION' && p.state==='ACTIVE'",
    "c.archived!==true && smChatOwner(c) && p.state==='ACTIVE'"
  ],
  [
    "policyRevision:c.typeSettingsRevision,publicId:uuid(ctx.key)",
    "policyRevision:c.typeSettingsRevision??null,publicId:uuid(ctx.key)"
  ],
  [
    "ctx.candidate.epoch || c.typeSettingsRevision!==ctx.candidate.policyRevision)return errorResult(",
    "ctx.candidate.epoch || (c.typeSettingsRevision??null)!==(ctx.candidate.policyRevision??null))return errorResult("
  ],
  [
    "const filter={_id:c._id,id:c.id,communityType:'STATION',archived:{$ne:true},typeSettingsRevision:ctx.candidate.policyRevision,...smFence(c)};",
    "const filter={_id:c._id,id:c.id,...smChatFence(c),archived:{$ne:true},...smFence(c)};"
  ]
];
const summaryEdits = [
  ["if(!smId(communityId)||/", "if(!smChatCommunityId(communityId)||/"],
  [
    "  if(community.communityType!=='STATION'){",
    "  if(!smChatOwner(community)){"
  ]
];
const routerEdits = [
  ["body.communityIds.some(id=>!smId(id)", "body.communityIds.some(id=>!smChatCommunityId(id)"],
  [
    "if (!msg._stationHistoryRequest) {if(originalResult?.[0]&&msg.payload&&typeof msg.payload==='object')msg.payload.recordType={$ne:'READ_COMMAND'};return originalResult;}",
    "if (!msg._stationHistoryRequest && Array.isArray(originalCommunityRows) && originalCommunityRows.some(c=>c?.stationMembershipLifetime?.chatType) && (originalCommunityRows.length!==1 || !historyActorAllowed(originalCommunityRows[0],msg._verifiedCommunityActor))) return [null,historyError(403,'HISTORY_ACCESS_DENIED'),null,null];\nif (!msg._stationHistoryRequest) {if(originalResult?.[0]&&msg.payload&&typeof msg.payload==='object')msg.payload.recordType={$ne:'READ_COMMAND'};return originalResult;}"
  ],
  [
    "  const page=context.page;delete msg._stationHistory;delete msg._stationHistoryRequest;delete msg.error;",
    "  const page=context.page;\n  for(const row of page.messages){\n    delete row.authorPhone;\n    if(/^phone:|^\\+?\\d{10,15}$/i.test(row.authorId||''))delete row.authorId;\n  }\n  delete msg._stationHistory;delete msg._stationHistoryRequest;delete msg.error;"
  ],
  [
    "msg._stationSummaries={communityIds:body.communityIds.slice(),stage:'initial'};",
    "msg._stationSummaries={communityIds:body.communityIds.slice(),stage:'initial',preview:msg.req?.headers?.['x-padlhub-community-preview']==='v1'};"
  ],
  [
    "   const output=items.map(item=>item.availability==='AVAILABLE'?{...item,unreadCount:context.counts[item.communityId]}:item);",
    "   const output=items.map(item=>item.availability==='AVAILABLE'?{...item,unreadCount:context.counts[item.communityId],...(context.previews && Object.hasOwn(context.previews,item.communityId)?{lastMessage:context.previews[item.communityId]}:{})}:item);"
  ],
  [
    "  context.stage='count';msg.payload=streamUnreadArguments(context.snapshots,msg._verifiedCommunityActor.id);return [null,msg,null];",
    "  context.stage='count';msg.payload=(context.preview?streamOverviewArguments:streamUnreadArguments)(context.snapshots,msg._verifiedCommunityActor.id);return [null,msg,null];"
  ],
  [
    " context.counts=Object.fromEntries(streamUnreadCounts(context.snapshots,msg.payload));context.stage='final';",
    " if(context.preview)Object.assign(context,streamOverviewRows(context.snapshots,msg.payload));\n else context.counts=Object.fromEntries(streamUnreadCounts(context.snapshots,msg.payload));\n context.stage='final';"
  ]
];
function change(source,edits) {
  for(const [before,after] of edits) {
    if(source.split(before).length!==2)throw Error('CHAT_PATCH_ANCHOR_DRIFT');
    source=source.replace(before,()=>after);
  }
  return source;
}

// Offline only. No database or Node-RED connection, no read or write of snapshots.
export function patchSharedCommunityChat(bytes,expectedFlowSha256) {
  if(sha(bytes)!==expectedFlowSha256)throw Error('CHAT_PATCH_PREIMAGE');
  const graph=JSON.parse(bytes);
  if(!Array.isArray(graph)||new Set(graph.map(n=>n.id)).size!==graph.length)throw Error('CHAT_PATCH_GRAPH');
  const tab=graph.find(n=>n.id==='station_history_v2_router')?.z;
  const scope=graph.filter(n=>n.z===tab);
  if(!tab||!scope.some(n=>n.url==='/lk/communities/:communityId/messages' && n.method==='get'))throw Error('CHAT_PATCH_SCOPE');
  const counts={roster:0,owner:0,history:0,guard:0};
  const seen=new Set();
  for(const node of scope){
    if(node.type!=='function')continue;
    let code=node.func;
    if(code.includes('STATION_LIFETIME_ROSTER_V1')){
      if(!scope.some(n=>n.id===node.id+'-typed-roster-ack'&&n.func?.includes('msg.payload.matchedCount !== 1')))throw Error('CHAT_PATCH_ACK');
      code=replacePinned(code,'roster',EVENT_BARRIER);
      counts.roster++;
    }else if(code.includes('function smLifetime(')){
      code=replacePinned(code,'stationMembershipLifetime',stationLifetimeRuntimeSource());
      code=replacePinned(code,'stationMessageHistory',runtime('stationMessageHistory'));
      code=change(code,[streamIdEdit]);
      if(code.includes('function beginStationMessage(')){
        code=replacePinned(code,'stationMessageRead',runtime('stationMessageRead'));
        code=change(code,senderEdits);
        counts.owner++;
      }else if(code.includes('function streamHistoryRequest(')){
        code=change(code,summaryEdits);
        code=streamOverviewArguments.toString()+'\n'+streamOverviewRows.toString()+'\n'+code;
        counts.history++;
      }else throw Error('CHAT_PATCH_UNKNOWN_READER');
    }
    if(code.includes('// COMMUNITY_TYPED_ACCESS_GUARD')){
      const target=code.match(/msg\._typedCommunity = \['STATION','CORPORATE','LEAGUE','EVENT'\]\.includes\((sourceCommunity|community)\?\.communityType\);/);
      if(!target)throw Error('CHAT_PATCH_POLICY');
      code=change(code,[[target[0],target[0].slice(0,-1)+' || Boolean('+target[1]+'?.stationMembershipLifetime?.chatType);'],
        ["if (msg._typedCommunity && String(msg.req?.method || 'GET').toUpperCase() !== 'GET') msg._communityPolicyPreimage", "if (String(msg.req?.method || 'GET').toUpperCase() !== 'GET') msg._communityPolicyPreimage"]]);
      counts.guard++;
    }
    for(const edit of routerEdits){
      if(!code.includes(edit[0]))continue;
      if(seen.has(edit))throw Error('CHAT_PATCH_DUPLICATE');
      seen.add(edit);
      code=change(code,[edit]);
    }
    if(code!==node.func){
      new Script('(function(msg,nodeCrypto,env){'+code+'\n})');
      node.func=code;
    }
  }
  if(seen.size!==routerEdits.length||counts.roster!==3||counts.owner!==9||counts.history!==5||counts.guard!==18)throw Error('CHAT_PATCH_COVERAGE');
  return graph;
}
