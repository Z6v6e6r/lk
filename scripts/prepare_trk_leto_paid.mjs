import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { letoPayment } from './lib/trkLetoPayment.mjs';
import { letoCheckout } from './lib/trkLetoCheckout.mjs';
import { booking } from './prepare_trk_leto.mjs';
import { buildExactGraphContract, sha256, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

export const before = '894ba638cfd98492912273ec252a0a41cc0f6d02315a4bd2a8b97467f29bf81b';
export const preview = 'lk_subscription_price_preview_20260908_router';
export const route = '/lk/subscriptions/trk-leto/purchase';
const checkout = 'lk1_trk_leto_checkout_router';
const pins = new Map([
  [booking[0], '5aa097f5aa0c540bbd45428cd175ef884884e9b30b823e87b86d98c17c20165a'],
  [booking[1], 'd6e9124923ab4938b5c916ece51a03ca6b333d9348917bc59905596f899d4f5a'],
  [preview, '9a1ece8b7d2bab304c8b51bcb4aee16f3d4c8257a743ad44e946e5443321fdf2'],
  [checkout, 'be8a130167581609d3ac397c8d68a7e6f54b17407dbf919e24079468fe64d96c'],
]);

export function preparePaid(liveBytes) {
  assert.equal(sha256(liveBytes),before);
  const flow = JSON.parse(liveBytes);
  for (const [id,pin] of pins) {
    const node=flow.find(n=>n.id===id);
    assert.equal(sha256(node.func),pin);
    if (id===checkout) {
      node.func='const api = ('+letoPayment.toString()+')();\nreturn ('+letoCheckout.toString()+')(msg,global,nodeCrypto,nodeUrl,api,false);';
      new Function('msg','global','nodeCrypto','nodeUrl',node.func);
      continue;
    }
    const start=node.func.indexOf('function letoPayment()');
    const end=node.func.indexOf(')();\nconst letoRead = function readProof',start);
    assert.equal(sha256(node.func.slice(start,end)),'75cd075a6c0ea953439eed61965b80ce892d09f299eafcff8d16252721e39110');
    node.func=node.func.slice(0,start)+letoPayment.toString()+node.func.slice(end);
    assert(node.func.includes('const letoBenefitsEnabled = false;'));
    new Function('msg','node','global','env',node.func);
  }
  const router=flow.find(n=>n.id===checkout);
  const catcher=flow.find(n=>n.id==='lk1_trk_leto_checkout_catch');
  const insert=flow.find(n=>n.id==='lk1_trk_leto_checkout_insert');
  const findId='lk1_trk_leto_checkout_find';
  assert(!flow.some(n=>n.id===findId || n.scope?.includes?.(findId) || n.wires?.flat?.().includes(findId)));
  assert(insert.type==='mongodb4' && insert.operation==='insertOne' && insert.collection==='lk_trk_leto_checkout_ops');
  assert.deepEqual(insert.wires,[[checkout]]);
  assert.deepEqual(router.wires[1],[]);
  assert.equal(catcher.z,router.z);
  assert.equal(insert.z,router.z);
  router.wires[1]=[findId];
  catcher.scope.push(findId);
  flow.push({...insert,id:findId,name:'LK1 TRK Leto find',operation:'find'});
  const candidateBytes=Buffer.from(JSON.stringify(flow,null,4));
  const contract=buildExactGraphContract({liveBytes,candidateBytes,deploymentId:'trk-leto-repeat-145',
    allowedChanges:[...[...pins.keys()].map(id=>({id,fields:id===checkout?['func','wires']:['func']})),
      {id:catcher.id,fields:['scope']}],allowedAdditionIds:[findId]});
  validateReviewedFlowContract({liveBytes,candidateBytes,contract});
  return {candidateBytes,contract};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file,out] = process.argv.slice(2);
  const { candidateBytes,contract } = preparePaid(fs.readFileSync(file));
  fs.mkdirSync(out,{mode:0o700});
  fs.writeFileSync(out+'/candidate.flow.json',candidateBytes,{mode:0o600,flag:'wx'});
  fs.writeFileSync(out+'/contract.json',JSON.stringify(contract,null,2)+'\n',{mode:0o600,flag:'wx'});
  console.log(sha256(candidateBytes));
}
