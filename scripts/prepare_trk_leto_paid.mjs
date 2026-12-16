import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { letoPayment } from './lib/trkLetoPayment.mjs';
import { letoCheckout } from './lib/trkLetoCheckout.mjs';
import { booking } from './prepare_trk_leto.mjs';
import { buildExactGraphContract, sha256, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

export const before = '020008fe0cbe9e6b9c6449c0ea89fbf817f3ee784b4b98322a26a71db3b773b0';
export const preview = 'lk_subscription_price_preview_20260908_router';
export const route = '/lk/subscriptions/trk-leto/purchase';
const pins = new Map([
  [booking[0], 'c0f3d2eb3e94bd01995e68763214267735f891d579d7c7b6623d09587e465345'],
  [booking[1], 'c4c0a205fdc1ed6f720cb4f3646ac9461bf494d2e653cd06116da85d0aedf015'],
  [preview, 'e2d44be412967878bf8ac1551b2eebbc33b6a4ab6f8f693f078face5d3d05ade'],
]);

// Retain the proven HTTP, Mongo, CORS and catch settings. All wires stay on the new tab.
function checkout(flow) {
  const prior = 'lk1_rb05_checkout_', next = 'lk1_trk_leto_checkout_';
  const collection = 'lk_trk_leto_checkout_ops';
  const template = flow.filter(n=>n.id.startsWith(prior));
  assert.equal(sha256(JSON.stringify(template)), 'd5450a1088976920d7586488275b85048943476be4375350fd47d3b4a8da891a');
  assert(!flow.some(n=>n.id.startsWith(next) || n.collection===collection || n.url===route));
  const map = id => id.replace(prior,next);
  const added = structuredClone(template.filter(n=>n.id!==prior+'find'));
  for (const n of added) {
    n.id=map(n.id);
    if (n.type==='tab') { n.label='LK1 TRK Leto checkout'; continue; }
    n.z=next+'tab';
    n.name='LK1 TRK Leto '+n.id.slice(next.length);
    if (n.type==='http in') n.url=route;
    if (n.type==='mongodb4') n.collection=collection;
    if (n.scope) n.scope=n.scope.filter(id=>id!==prior+'find').map(map);
    n.wires=n.wires.map(w=>w.filter(id=>id!==prior+'find').map(map));
    if (n.id===next+'router') {
      n.func='const api = ('+letoPayment.toString()+')();\nreturn ('+letoCheckout.toString()+')(msg,global,nodeCrypto,nodeUrl,api,false);';
      new Function('msg','global','nodeCrypto','nodeUrl',n.func);
    }
    for (const ref of [...n.wires.flat(),...(n.scope || [])]) assert(ref.startsWith(next));
  }
  return added;
}

export function preparePaid(liveBytes) {
  assert.equal(sha256(liveBytes),before);
  const flow = JSON.parse(liveBytes);
  for (const [id,pin] of pins) {
    const node=flow.find(n=>n.id===id);
    assert.equal(sha256(node.func),pin);
    const start=node.func.indexOf('function letoPayment()');
    const end=node.func.indexOf(')();\nconst letoRead = function readProof',start);
    assert.equal(sha256(node.func.slice(start,end)),'63ab7dbe218d3ee18f3ed73b2dd8d113c5d7caa572c8fd331285d9d3b638ba11');
    node.func=node.func.slice(0,start)+letoPayment.toString()+node.func.slice(end);
    assert(node.func.includes('const letoBenefitsEnabled = false;'));
    new Function('msg','node','global','env',node.func);
  }
  const added=checkout(flow);
  const candidateBytes=Buffer.from(JSON.stringify([...flow,...added],null,4));
  const contract=buildExactGraphContract({liveBytes,candidateBytes,deploymentId:'trk-leto-piter-145',
    allowedChanges:[...pins.keys()].map(id=>({id,fields:['func']})),allowedAdditionIds:added.map(n=>n.id)});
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
