import crypto from 'node:crypto';
import { monthlyFriendshipApi } from './lib/monthlyFriendshipApi.mjs';
import { monthlyFriendshipApiSource } from './lib/monthlyFriendshipApiSource.mjs';
import { monthlyFriendshipSource } from './lib/monthlyFriendshipSource.mjs';
import { composeMonthlyFriendshipCustody, monthlyFriendshipIds } from './compose_monthly_friendship_custody.mjs';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
export const monthlyApiIds = Object.freeze(Object.fromEntries(['quote','purchase','read','reconcile','router','find','update','projection','http','response','catch']
  .map(k => [k,'monthly_friendship_api_' + k + '_20261102'])));
// Adds only a closed private ingress over the SAME owner collection/kernel.
// It never imports, enables, dispatches or changes the existing legacy graph.
export function composeMonthlyFriendshipApi(liveBytes, deploymentId) {
  return composeApi(liveBytes, deploymentId, false);
}

// The retained route must be generated from the exact reviewed graph in one
// process. A check of the downstream API profile alone cannot prove lineage.
export function composeRetainedMonthlyFriendshipOwner(liveBytes, deploymentId) {
  if (sha(liveBytes) !== 'ab2af12dee6cb832142b831e0a8b27215e009d9aac255d74c257f93377d9c01a')
    throw Error('MONTHLY_RETAINED_GRAPH_PREIMAGE_DRIFT');
  const custody = composeMonthlyFriendshipCustody(liveBytes, deploymentId + '-custody');
  return { custody, api: composeApi(custody.candidateBytes, deploymentId + '-api', true) };
}

function composeApi(liveBytes, deploymentId, requireRetained) {
  const flow = JSON.parse(Buffer.from(liveBytes).toString('utf8')), ids = monthlyApiIds;
  if (!Array.isArray(flow) || flow.some(n => !n || typeof n.id !== 'string' || !n.id) || new Set(flow.map(n => n.id)).size !== flow.length) throw Error('MONTHLY_API_GRAPH_INVALID');
  const get = (id,type) => { const n=flow.find(x=>x.id===id);if(n?.type!==type)throw Error('MONTHLY_API_PREREQUISITE:'+id);return n; };
  const owner = get(monthlyFriendshipIds.atomic,'function'), z=owner.z;
  const ownerSources = ['status_response', 'purchase_limit', 'confirm_resolve', 'purchase_router', 'atomic']
    .map(name => {
      const node = get(monthlyFriendshipIds[name], 'function');
      if (node.z !== z || typeof node.func !== 'string') throw Error('MONTHLY_API_OWNER_SOURCE_DRIFT:' + name);
      if (['atomic', 'purchase_limit', 'status_response'].includes(name)
        && (!Array.isArray(node.libs)
          || node.libs.filter(lib => lib?.var === 'nodeUrl').map(lib => lib.module).join(',') !== 'url'))
        throw Error('MONTHLY_API_OWNER_MODULE_DRIFT:' + name);
      return { name, digest: sha(node.func), standardDigest: sha(monthlyFriendshipSource(name)) };
    });
  const retainedOwnerDigests = {
    confirm_resolve: '9f804cee4fd8cba28d84f163a886508ec1e5e0f89942d2b57683913e91150204',
    purchase_router: 'de09d8614337eb554547f2c870cff5a28b40ceac8e52e1773daea7b68d017acd',
  };
  // The prepare node is deliberately outside the monthly custody mutation. It
  // distinguishes the retained checkout plan even if both downstream bodies drift.
  const confirmPrepare = flow.find(node => node.id === '1da9af2cb4f7db52');
  const checkoutRecovery = '// BEGIN bounded direct checkout recovery prepare';
  const retained = requireRetained || (typeof confirmPrepare?.func === 'string' && confirmPrepare.func.includes(checkoutRecovery))
    || ownerSources.some(({ name, digest }) => retainedOwnerDigests[name] === digest);
  if (retained && (confirmPrepare?.z !== z || typeof confirmPrepare.func !== 'string'
    || sha(confirmPrepare.func) !== '16d646b57177841c22aaf0fc59b3c3e2b9da635772f56e5ca98ef8c0b9527f65')) {
    throw Error('MONTHLY_API_OWNER_SOURCE_DRIFT:confirm_prepare');
  }
  const drift = ownerSources.find(({ name, digest, standardDigest }) =>
    digest !== (retained ? retainedOwnerDigests[name] ?? standardDigest : standardDigest));
  if (drift) throw Error('MONTHLY_API_OWNER_SOURCE_DRIFT:' + drift.name);
  const find=get(monthlyFriendshipIds.find,'mongodb4');
  if(find.z!==z || !find.clientNode || find.collection!=='lk_tournament_subscription_sales' || find.operation!=='find'
    || find.output!=='toArray' || find.handleDocId!==false || JSON.stringify(find.wires)!==JSON.stringify([[owner.id]]))throw Error('MONTHLY_API_STORAGE_DRIFT');
  const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  if(owner.outputs !== 5 || !same(owner.wires, [[monthlyFriendshipIds.find],[monthlyFriendshipIds.update],[monthlyFriendshipIds.projection],[monthlyFriendshipIds.response],[monthlyFriendshipIds.http]])) throw Error('MONTHLY_API_OWNER_TOPOLOGY_DRIFT');
  for(const key of ['update','projection']) {
    const n=get(monthlyFriendshipIds[key],'mongodb4');
    if(n.z!==z || n.clientNode!==find.clientNode || n.collection!==find.collection || n.operation!=='updateOne'
      || n.output!=='toArray' || n.handleDocId!==false || !same(n.wires,[[owner.id]]))throw Error('MONTHLY_API_STORAGE_DRIFT');
  }
  const reserved=new Set(Object.values(ids)),routes=monthlyFriendshipApi.modes.map(m=>monthlyFriendshipApi.prefix+m);
  if(flow.some(n=>reserved.has(n.id)||reserved.has(n.z)||routes.includes(n.url)
    || [n.wires,n.links,n.scope].some(v=>Array.isArray(v)&&v.flat().some(x=>reserved.has(x)))))throw Error('MONTHLY_API_ROUTE_COLLISION');
  const source=monthlyFriendshipApiSource();new Function('msg','env','global','node','nodeCrypto',source);
  flow.push(...monthlyFriendshipApi.modes.map(mode=>({id:ids[mode],type:'http in',z,name:'Private monthly '+mode,url:monthlyFriendshipApi.prefix+mode,method:'post',upload:false,wires:[[ids.router]]})),
    {id:ids.router,type:'function',z,name:'Monthly actor-bound owner',func:source,outputs:5,
      libs:[{var:'nodeCrypto',module:'crypto'},{var:'nodeUrl',module:'url'}],initialize:'',finalize:'',wires:[[ids.find],[ids.update],[ids.projection],[ids.response],[ids.http]]},
    ...[['find','find'],['update','updateOne'],['projection','updateOne']].map(([key,operation])=>({...structuredClone(find),id:ids[key],name:'Monthly private '+key,operation,wires:[[ids.router]]})),
    {id:ids.http,type:'http request',z,name:'Monthly bounded transport',method:'use',ret:'obj',url:'',paytoqs:'ignore',requestTimeout:'10000',senderr:true,persist:false,authType:'',insecureHTTPParser:false,wires:[[ids.router]]},
    {id:ids.response,type:'http response',z,name:'Monthly private receipt',statusCode:'',headers:{},wires:[]},
    {id:ids.catch,type:'catch',z,name:'Monthly storage/transport uncertainty',uncaught:false,scope:[ids.find,ids.update,ids.projection,ids.http],wires:[[ids.router]]});
  const candidateBytes=Buffer.from(JSON.stringify(flow,null,2)+'\n');
  const contract=buildExactGraphContract({liveBytes,candidateBytes,deploymentId,allowedChanges:[],allowedAdditionIds:Object.values(ids)});
  validateReviewedFlowContract({liveBytes,candidateBytes,contract});return {candidate:flow,candidateBytes,contract};
}
