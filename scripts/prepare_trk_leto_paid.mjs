import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { letoPayment } from './lib/trkLetoPayment.mjs';
import { letoCheckout } from './lib/trkLetoCheckout.mjs';
import { booking } from './prepare_trk_leto.mjs';
import { buildExactGraphContract, sha256, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

export const before = '1edab92da1d98dadc391b4c23e466538f29b41342cf3955e00d9da0990c89291';
export const preview = 'lk_subscription_price_preview_20260908_router';
export const route = '/lk/subscriptions/trk-leto/purchase';
const checkout = 'lk1_trk_leto_checkout_router';
const pins = new Map([
  [booking[0], 'c61bca48e5f756dbe453f19be3bd36b1a3fd3769a5c57ad2e0aaea03cdcfe69f'],
  [booking[1], 'cbdbd7e4c9fb327f5f7a7274acba86e3a7a1f7719444fb608879ce4547ea114d'],
  [preview, '00b5e2e6bee0fffe44cd6931be7c71866622214e2e95819bc49f0c9947907a0c'],
  [checkout, '40d0445084e14a2a9750ede1dbe629d3520fc1fb77dc100de8acd41c24b80e93'],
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
    assert.equal(sha256(node.func.slice(start,end)),'e0b982dceb85974915915e666df6da6bb56de9587a3cc3ef4533bc79133eda66');
    node.func=node.func.slice(0,start)+letoPayment.toString()+node.func.slice(end);
    assert(node.func.includes('const letoBenefitsEnabled = false;'));
    new Function('msg','node','global','env',node.func);
  }
  const candidateBytes=Buffer.from(JSON.stringify(flow,null,4));
  const contract=buildExactGraphContract({liveBytes,candidateBytes,deploymentId:'trk-leto-network-145',
    allowedChanges:[...pins.keys()].map(id=>({id,fields:['func']})),allowedAdditionIds:[]});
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
