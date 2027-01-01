import fs from 'node:fs';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { addCommunityPolicyAuth, COMMUNITY_AUTH_SUBFLOW } from './communityPolicyAuth.mjs';
import { stationLifetimeRuntimeSource } from './stationMembershipReceiverSource.mjs';

export const historyNodeIds = Object.fromEntries(['router','canonical','legacy','community','count','catch','summariesIn','summariesAuth','summariesBegin','summariesRouter','summariesCommunity','summariesCount','summariesCatch'].map(key => [key, 'station_history_v2_' + key]));
export const historyRuntimeSource = () => stationLifetimeRuntimeSource() + '\n' + fs.readFileSync(new URL('./stationMessageHistory.mjs', import.meta.url), 'utf8').replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
const streamHistorySource = () => ['stationMessageStream.mjs','stationStreamHistory.mjs'].map(name=>fs.readFileSync(new URL('./'+name,import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace(/^export /gm,'')).join('\n');
const sha = value => crypto.createHash('sha256').update(value).digest('hex');

/** Add only the opt-in reader to an already authenticated community graph. No runtime apply. */
export function patchStationMessageHistory(bytes, { expectedFlowSha256, mongoClientId }) {
  if (sha(bytes) !== expectedFlowSha256) throw Error('HISTORY_GRAPH_PREIMAGE');
  const flow = JSON.parse(bytes), ids = new Set(Object.values(historyNodeIds));
  if (!Array.isArray(flow) || new Set(flow.map(node => node.id)).size !== flow.length) throw Error('HISTORY_GRAPH_INVALID');
  const referencesReserved = value => typeof value === 'string' ? ids.has(value) : value && typeof value === 'object' ? Object.values(value).some(referencesReserved) : false;
  if (flow.some(referencesReserved)) throw Error('HISTORY_RESERVED_REFERENCE');
  // Verify existing auth definitions/custody; this patch does not inject unrelated authorization.
  if (JSON.stringify(addCommunityPolicyAuth(structuredClone(flow))) !== JSON.stringify(flow)) throw Error('HISTORY_AUTH_GRAPH_REQUIRED');
  const byId = new Map(flow.map(node => [node.id,node]));
  if (byId.get(mongoClientId)?.type !== 'mongodb4-client') throw Error('HISTORY_MONGO_CLIENT_REQUIRED');
  const only = (predicate, code) => { const matches = flow.filter(predicate); if (matches.length !== 1) throw Error(code); return matches[0]; };
  const ingress = only(node => node.type === 'http in' && node.method === 'get' && node.url === '/lk/communities/:communityId/messages' && node.d !== true, 'HISTORY_INGRESS_REQUIRED');
  const oneTarget = node => { if (node.wires?.length !== 1 || node.wires[0]?.length !== 1) throw Error('HISTORY_WIRE_DRIFT'); const target=byId.get(node.wires[0][0]); if (!target) throw Error('HISTORY_WIRE_DRIFT'); return target; };
  const auth = oneTarget(ingress);
  if (auth.type !== 'subflow:' + COMMUNITY_AUTH_SUBFLOW) throw Error('HISTORY_AUTH_INGRESS_REQUIRED');
  const prepare = oneTarget(auth);
  const query = only(node => node.type === 'function' && node.name === 'Build community chat query' && node.d !== true, 'HISTORY_QUERY_REQUIRED');
  if (prepare.type !== 'function' || prepare.name !== 'Prepare chat messages request' || !prepare.func.includes('msg._communityChat = {') || !query.func.includes('COMMUNITY_TYPED_ACCESS_GUARD')) throw Error('HISTORY_SOURCE_DRIFT');
  if (prepare.outputs !== 3 || query.outputs !== 3 || prepare.wires?.length !== 3 || query.wires?.length !== 3 || prepare.wires[0]?.length !== 1 || query.wires[0]?.length !== 1 || query.wires[1]?.length !== 1) throw Error('HISTORY_WIRE_DRIFT');
  const communityStore=byId.get(prepare.wires[0][0]), messageStore=byId.get(query.wires[0][0]), response=byId.get(query.wires[1][0]);
  for (const [node,collection] of [[communityStore,'lk_communities'],[messageStore,'lk_community_chat_messages']]) {
    if (node?.type !== 'mongodb4' || node.operation !== 'find' || node.collection !== collection || node.clientNode !== mongoClientId || node.mode !== 'collection' || node.output !== 'toArray') throw Error('HISTORY_STORE_DRIFT');
  }
  const legacyRender=oneTarget(messageStore);
  const legacyFilter=".filter((item) => item && item.archived !== true && (item.stationMessageOwner !== 1 || item.state === 'COMMITTED'))";
  if(legacyRender.type!=='function'||!legacyRender.func.includes(legacyFilter))throw Error('HISTORY_LEGACY_RENDER_DRIFT');
  legacyRender.func=legacyRender.func.replace(legacyFilter,legacyFilter.replace('item &&','item && item.recordType !== \'READ_COMMAND\' &&'));
  if (oneTarget(communityStore).id !== query.id || response?.type !== 'http response' || prepare.wires[1]?.length !== 1 || prepare.wires[1][0] !== response.id) throw Error('HISTORY_WIRE_DRIFT');
  // Node-RED observers can receive a message without an ordinary incoming wire.
  // Accept only explicit, understood scopes: null/missing/all or unfamiliar modes
  // are not evidence of isolation, even when the supplied whole-flow SHA matches.
  const privateNodes=new Set([prepare.id,communityStore.id,query.id,...ids]);
  const observerFields=new Set(['id','type','z','g','name','scope','uncaught','wires','x','y','d','l','info']);
  for (const node of flow.filter(node=>node.type==='catch' || node.type==='complete')) {
    if (Object.keys(node).some(key=>!observerFields.has(key)) ||
      !Array.isArray(node.scope) || node.scope.length===0 || new Set(node.scope).size!==node.scope.length ||
      node.scope.some(target=>typeof target!=='string' || !byId.has(target) || privateNodes.has(target))) throw Error('HISTORY_OBSERVER_SCOPE_UNSAFE');
  }
  // Neither an unrelated preimage nor an alternate executable ingress may reach the v2 router.
  for (const [target,allowed] of [[prepare.id,auth.id],[communityStore.id,prepare.id],[query.id,communityStore.id]]) {
    for (const node of flow) if (node.id !== allowed && ((node.wires || []).flat().includes(target) || (node.links || []).includes(target) || (Array.isArray(node.scope) && node.scope.includes(target)))) throw Error('HISTORY_INGRESS_BYPASS');
  }
  const originalPrepare=prepare.func, originalQuery=query.func, runtime=historyRuntimeSource()+'\n'+streamHistorySource();
  const errorSource=String.raw`
const historyError=(status,code)=>{delete msg._stationHistory;delete msg._stationHistoryRequest;delete msg.error;msg.statusCode=status;msg.headers={'Content-Type':'application/json','Cache-Control':'no-store'};msg.payload={historyVersion:2,error:code};return msg;};
`;
  prepare.func=runtime+'\n'+errorSource+String.raw`
delete msg._stationHistoryRequest; delete msg._stationHistory;
if (Object.prototype.hasOwnProperty.call(msg.req?.query || {},'historyVersion')) {
  try { msg._stationHistoryRequest=msg.req.query.historyVersion==='3'?streamHistoryRequest(msg.req?.params?.communityId,msg.req.query):historyRequest(msg.req?.params?.communityId,msg.req.query); }
  catch { return [null,historyError(400,'HISTORY_REQUEST_INVALID'),null]; }
}
`+'const prepared=(function(){\n'+originalPrepare+'\n}).call(this);\n'+String.raw`
if (!msg._stationHistoryRequest) return prepared;
if (!prepared?.[0]) return [null,historyError(400,'HISTORY_REQUEST_INVALID'),null];
msg.payload=[msg.payload,{limit:2,maxTimeMS:HISTORY_MAX_TIME_MS}];
return [msg,null,null];
`;
  query.func=runtime+'\n'+errorSource+'\nconst originalCommunityRows=msg.payload;\nconst originalResult=(function(){\n'+originalQuery+'\n}).call(this);\n'+String.raw`
if (!msg._stationHistoryRequest && Array.isArray(originalCommunityRows) && originalCommunityRows.some(c=>c?.stationMembershipLifetime?.chatType) && (originalCommunityRows.length!==1 || !historyActorAllowed(originalCommunityRows[0],msg._verifiedCommunityActor))) return [null,historyError(403,'HISTORY_ACCESS_DENIED'),null,null];
if (!msg._stationHistoryRequest) {if(originalResult?.[0]&&msg.payload&&typeof msg.payload==='object')msg.payload.recordType={$ne:'READ_COMMAND'};return originalResult;}
if (!originalResult?.[0]) return [null,historyError([401,403,404,503].includes(msg.statusCode)?msg.statusCode:403,'HISTORY_ACCESS_DENIED'),null,null];
if (!Array.isArray(originalCommunityRows) || originalCommunityRows.length !== 1 || originalCommunityRows[0].id !== msg._stationHistoryRequest.communityId || !historyActorAllowed(originalCommunityRows[0],msg._verifiedCommunityActor)) return [null,historyError(403,'HISTORY_ACCESS_DENIED'),null,null];
try {
  msg._stationHistory={request:msg._stationHistoryRequest,identity:historyMongoIdentity(originalCommunityRows[0]),mongoId:originalCommunityRows[0]._id,stage:'canonical'};
  if(msg._stationHistory.request.historyVersion===3){
    msg._stationHistory.snapshot=streamHistorySnapshot(originalCommunityRows[0],msg._verifiedCommunityActor);
    msg._stationHistory.request=streamHistoryBind(msg._stationHistory.request,msg._stationHistory.snapshot);
  }
  msg.payload=msg._stationHistory.snapshot?streamHistoryFindArguments(msg._stationHistory.request):historyFindArguments(msg._stationHistory.request);
  return [null,null,null,msg];
} catch {return [null,historyError(503,'HISTORY_UNAVAILABLE'),null,null];}
`;
  query.outputs=4; query.wires=[...query.wires,[historyNodeIds.canonical]];
  const finalAcl='(function(){\n'+originalQuery+'\n}).call(this)';
  const router=runtime+'\n'+errorSource+String.raw`
const context=msg._stationHistory;
if (!context || msg.error || !Array.isArray(msg.payload)) return [null,null,historyError(503,'HISTORY_UNAVAILABLE')];
try {
  if (context.stage==='canonical') {
    if(msg.payload.length>context.request.limit+1)throw Error('HISTORY_STORE_INVALID');
    context.canonical=msg.payload;
    if(context.snapshot&&context.request.mode==='STREAM'){context.legacy=[];context.stage='count';msg.payload=streamUnreadArguments([context.snapshot],msg._verifiedCommunityActor.id);return [null,null,null,msg];}
    context.stage='legacy';
    msg.payload=context.snapshot?streamHistoryFindArguments(context.request,true):historyFindArguments(context.request,true);return [msg,null,null];
  }
  if (context.stage==='legacy'&&context.snapshot){context.legacy=msg.payload;context.stage='count';msg.payload=streamUnreadArguments([context.snapshot],msg._verifiedCommunityActor.id);return [null,null,null,msg];}
  if(context.stage==='count'){
    const counts=streamUnreadCounts([context.snapshot],msg.payload);
    context.page=streamHistoryPage(context.request,context.snapshot,context.canonical,context.legacy,counts.get(context.snapshot.communityId));
    delete context.canonical;delete context.legacy;context.stage='access';
    msg.payload=[{_id:context.mongoId,id:context.request.communityId},{limit:2,maxTimeMS:HISTORY_MAX_TIME_MS}];return [null,msg,null];
  }
  if (context.stage==='legacy') {
    context.page=historyPage(context.request,context.canonical,msg.payload);delete context.canonical;context.stage='access';
    msg.payload=[{_id:context.mongoId,id:context.request.communityId},{limit:2,maxTimeMS:HISTORY_MAX_TIME_MS}];return [null,msg,null];
  }
  if (context.stage!=='access' || msg.payload.length!==1 || JSON.stringify(historyMongoIdentity(msg.payload[0]))!==JSON.stringify(context.identity) || !historyActorAllowed(msg.payload[0],msg._verifiedCommunityActor)) return [null,null,historyError(403,'HISTORY_ACCESS_DENIED')];
  if(context.snapshot&&!streamSnapshotUnchanged(context.snapshot,msg.payload[0],msg._verifiedCommunityActor))return [null,null,historyError(503,'HISTORY_UNAVAILABLE')];
  const authorized=`+finalAcl+String.raw`;
  if(!authorized?.[0])return [null,null,historyError(403,'HISTORY_ACCESS_DENIED')];
  const page=context.page;
  for(const row of page.messages){
    delete row.authorPhone;
    if(/^phone:|^\+?\d{10,15}$/i.test(row.authorId||''))delete row.authorId;
  }
  delete msg._stationHistory;delete msg._stationHistoryRequest;delete msg.error;
  msg.statusCode=200;msg.headers={'Content-Type':'application/json','Cache-Control':'no-store'};msg.payload=page;return [null,null,msg];
} catch {return [null,null,historyError(503,'HISTORY_UNAVAILABLE')];}
`;
  for (const node of [prepare,query]) node.libs=[...(node.libs || []).filter(lib => lib.var !== 'nodeCrypto'),{var:'nodeCrypto',module:'crypto'}];
  const z=query.z;
  flow.push({id:historyNodeIds.router,type:'function',z,name:'Read bounded station history v2 and v3',func:router,outputs:4,libs:[{var:'nodeCrypto',module:'crypto'}],wires:[[historyNodeIds.legacy],[historyNodeIds.community],[response.id],[historyNodeIds.count]]});
  for (const key of ['canonical','legacy','community']) flow.push({id:historyNodeIds[key],type:'mongodb4',z,clientNode:mongoClientId,collection:key==='community'?'lk_communities':'lk_community_chat_messages',operation:'find',mode:'collection',output:'toArray',handleDocId:false,maxTimeMS:String(3000),wires:[[historyNodeIds.router]]});
  flow.push({id:historyNodeIds.count,type:'mongodb4',z,clientNode:mongoClientId,collection:'lk_community_chat_messages',operation:'aggregate',mode:'collection',output:'toArray',handleDocId:false,maxTimeMS:'3000',wires:[[historyNodeIds.router]]});
  flow.push({id:historyNodeIds.catch,type:'catch',z,scope:['canonical','legacy','community','count'].map(key=>historyNodeIds[key]),uncaught:false,wires:[[historyNodeIds.router]]});
  const summaryRoute='/lk/communities/station-stream-summaries';
  for(const node of flow.filter(n=>n.type==='http in'&&['post','all'].includes(String(n.method).toLowerCase()))){
    const parts=String(node.url||'').replace(/\/$/,'').split('/'),expected=summaryRoute.split('/');
    if(parts.some(p=>/[*()?]/.test(p))||parts.length===expected.length&&parts.every((p,i)=>p.startsWith(':')||p===expected[i]))throw Error('STREAM_SUMMARIES_ROUTE_COLLISION');
  }
  const summaryError=String.raw`
const summaryError=(status,code)=>{delete msg._stationSummaries;delete msg.error;msg.statusCode=status;msg.headers={'Content-Type':'application/json','Cache-Control':'no-store'};msg.payload={error:code};return msg;};
`;
  const summaryBegin=runtime+'\n'+summaryError+String.raw`
delete msg._stationSummaries;
const body=msg.payload,actor=msg._verifiedCommunityActor;
if(!actor?.id||msg._communityPolicyAuthFailure)return [null,summaryError(msg._communityPolicyAuthFailure==='INVALID'?401:msg._communityPolicyAuthFailure==='UNAVAILABLE'?503:403,'HISTORY_ACCESS_DENIED')];
if(msg.req?.headers?.['x-padlhub-community-stream-contract']!=='station-stream.v1'||Object.keys(msg.req?.query||{}).length||!smKeys(body,['communityIds'])||!Array.isArray(body.communityIds)||body.communityIds.length<1||body.communityIds.length>50||body.communityIds.some(id=>!smChatCommunityId(id)||/[\r\n]/.test(id))||new Set(body.communityIds).size!==body.communityIds.length)return [null,summaryError(400,'HISTORY_REQUEST_INVALID')];
msg._stationSummaries={communityIds:body.communityIds.slice(),stage:'initial',preview:msg.req?.headers?.['x-padlhub-community-preview']==='v1'};
msg.payload=[{id:{$in:body.communityIds}},{limit:51,maxTimeMS:3000}];return [msg,null];
`;
  const summaryRouter=runtime+'\n'+summaryError+'\nconst authorizeCommunity=(community)=>{const check={req:{method:"GET"},payload:[community],_verifiedCommunityActor:msg._verifiedCommunityActor,_communityChat:{communityId:community.id,clientId:msg._verifiedCommunityActor.id,phone:null}};return Boolean((function(msg){\n'+originalQuery+'\n})(check)?.[0]);};\n'+String.raw`
const context=msg._stationSummaries;
if(!context||msg.error||!Array.isArray(msg.payload))return [null,null,summaryError(503,'HISTORY_UNAVAILABLE')];
try{
 if(context.stage==='initial'||context.stage==='final'){
  if(msg.payload.length!==context.communityIds.length||new Set(msg.payload.map(c=>c.id)).size!==context.communityIds.length||msg.payload.some(c=>!context.communityIds.includes(c.id)||!authorizeCommunity(c)))return [null,null,summaryError(403,'HISTORY_ACCESS_DENIED')];
  const rows=context.communityIds.map(id=>msg.payload.find(c=>c.id===id));
  const proof=rows.map(c=>smHash('station-stream-summary-snapshot:v1',{...c,_id:historyMongoIdentity(c)}));
  const items=rows.map(c=>streamSummaryClassification(c,msg._verifiedCommunityActor,true));
  if(context.stage==='final'){
   if(!smEqual(proof,context.proof))return [null,null,summaryError(503,'HISTORY_UNAVAILABLE')];
   const output=items.map(item=>item.availability==='AVAILABLE'?{...item,unreadCount:context.counts[item.communityId],...(context.previews && Object.hasOwn(context.previews,item.communityId)?{lastMessage:context.previews[item.communityId]}:{})}:item);
   delete msg._stationSummaries;msg.statusCode=200;msg.headers={'Content-Type':'application/json','Cache-Control':'no-store'};msg.payload={contractVersion:1,contract:'station-stream-summaries',items:output};return [null,null,msg];
  }
  context.proof=proof;context.snapshots=rows.filter(c=>items.find(i=>i.communityId===c.id).availability==='AVAILABLE').map(c=>streamHistorySnapshot(c,msg._verifiedCommunityActor));
  context.stage='count';msg.payload=(context.preview?streamOverviewArguments:streamUnreadArguments)(context.snapshots,msg._verifiedCommunityActor.id);return [null,msg,null];
 }
 if(context.stage!=='count')throw Error('HISTORY_UNAVAILABLE');
 if(context.preview)Object.assign(context,streamOverviewRows(context.snapshots,msg.payload));
 else context.counts=Object.fromEntries(streamUnreadCounts(context.snapshots,msg.payload));
 context.stage='final';
 msg.payload=[{id:{$in:context.communityIds}},{limit:51,maxTimeMS:3000}];return [msg,null,null];
}catch(error){return [null,null,summaryError(error?.message==='HISTORY_ACCESS_DENIED'?403:503,error?.message==='HISTORY_ACCESS_DENIED'?'HISTORY_ACCESS_DENIED':'HISTORY_UNAVAILABLE')];}
`;
  flow.push({id:historyNodeIds.summariesIn,type:'http in',z,method:'post',url:summaryRoute,upload:false,wires:[[historyNodeIds.summariesAuth]]},
   {id:historyNodeIds.summariesAuth,type:'subflow:'+COMMUNITY_AUTH_SUBFLOW,z,wires:[[historyNodeIds.summariesBegin]]},
   {id:historyNodeIds.summariesBegin,type:'function',z,name:'Read authorized station stream summaries',func:summaryBegin,libs:[{var:'nodeCrypto',module:'crypto'}],outputs:2,wires:[[historyNodeIds.summariesCommunity],[response.id]]},
   {id:historyNodeIds.summariesRouter,type:'function',z,name:'Bind coherent station stream summaries',func:summaryRouter,libs:[{var:'nodeCrypto',module:'crypto'}],outputs:3,wires:[[historyNodeIds.summariesCommunity],[historyNodeIds.summariesCount],[response.id]]},
   {id:historyNodeIds.summariesCommunity,type:'mongodb4',z,clientNode:mongoClientId,collection:'lk_communities',operation:'find',mode:'collection',output:'toArray',handleDocId:false,maxTimeMS:'3000',wires:[[historyNodeIds.summariesRouter]]},
   {id:historyNodeIds.summariesCount,type:'mongodb4',z,clientNode:mongoClientId,collection:'lk_community_chat_messages',operation:'aggregate',mode:'collection',output:'toArray',handleDocId:false,maxTimeMS:'3000',wires:[[historyNodeIds.summariesRouter]]},
   {id:historyNodeIds.summariesCatch,type:'catch',z,scope:[historyNodeIds.summariesCommunity,historyNodeIds.summariesCount],uncaught:false,wires:[[historyNodeIds.summariesRouter]]});
  const allIds=new Set(flow.map(node=>node.id));
  for(const node of flow) {
    for(const target of [...(node.wires || []).flat(),...(node.links || []),...(Array.isArray(node.scope)?node.scope:[])])if(!allIds.has(target))throw Error('HISTORY_DANGLING_REFERENCE');
    if(node.type==='function')new vm.Script('(function(msg,nodeCrypto){'+node.func+'\n})');
  }
  return flow;
}
