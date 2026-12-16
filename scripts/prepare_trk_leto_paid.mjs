import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { letoPayment } from './lib/trkLetoPayment.mjs';
import { letoCheckout } from './lib/trkLetoCheckout.mjs';
import { booking } from './prepare_trk_leto.mjs';
import { buildExactGraphContract, sha256, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

export const before = 'ba521aefea2ff1600e9907dfbbb91ba0744fe0a276cf2d76c80c50dcb9055123';
export const preview = 'lk_subscription_price_preview_20260908_router';
export const route = '/lk/subscriptions/trk-leto/purchase';
const checkout = 'lk1_trk_leto_checkout_router';
const pins = new Map([
  [booking[0], '909b906fcaeeffc4e60c18955a1d24264ca5d37c0b65933ec42eee5513a1ae97'],
  [booking[1], 'be06d8aaa3c5438f9adf86b5ad3cb6fb6ab0b7d55690a516005fbb551cba9199'],
  [preview, 'e60fd56e8fb0026305d184f39c5b2a779ea47f6f4241afc7e8118f918483fff2'],
  [checkout, '5436bde73de8c1b962c682ed4ba5b5831c582360fdc38bcc583faa959044e44f'],
]);

function once(source,from,to) {
  assert.equal(source.split(from).length,2,from);
  return source.replace(from,()=>to);
}

function enableBooking(source) {
  // Replays precede the new proof lookup. Only compare the stored order there.
  // A new provider write still needs a fresh proof for that very same order.
  let s=once(source,'letoTransaction:ctx.letoProof?.transaction','letoTransaction:quote.letoTransaction');
  s=once(s,'rule: configured.rule, purchaseDate: dates.dates[0], target,',`rule: configured.rule, purchaseDate: dates.dates[0], target,
    ...(configured.rule.productId===leto.product ? {letoTransaction:ctx.letoProof?.transaction} : {}),`);
  const replay='!action || quote.fingerprint !== lk1Fingerprint(identity, quote)';
  assert.equal(s.split(replay).length,3);
  s=s.replaceAll(replay,`!action || (quote.rule.productId===leto.product && !leto.uuid(quote.letoTransaction))
      || quote.fingerprint !== lk1Fingerprint(identity, quote)`);
  s=once(s,'|| ctx.lk1.fingerprint !== lk1Fingerprint(ctx,ctx.lk1)) return lk1Stop(ctx,"SUBSCRIPTION_ELIGIBILITY_CHANGED_BEFORE_WRITE");',
    `|| ctx.lk1.letoTransaction!==ctx.letoProof.transaction
      || ctx.lk1.fingerprint !== lk1Fingerprint(ctx,ctx.lk1)) return lk1Stop(ctx,"SUBSCRIPTION_ELIGIBILITY_CHANGED_BEFORE_WRITE");`);
  // Re-read the entitlement for a separate event/game payment. Carry only the
  // validated profile binding across the two GETs, never the whole response.
  const profile='if (ctx.step === "lk1_payment_profile_recheck" || (paymentRoute && ctx.step === paymentRoute.profileStep)) {';
  s=once(s,profile,`let letoPaymentChecked = false;
if (ctx.letoPaymentProfile && (ctx.step==='leto_instances' || ctx.step==='leto_transaction')) {
  const check=letoRead(ctx,msg,leto,(step,path)=>prepareAdminGet(ctx,step,path),ctx.clientSubscriptionId,Date.now());
  if ('next' in check) return check.next;
  const saved=ctx.letoPaymentProfile;
  delete ctx.letoPaymentProfile;
  if (!check.proof || ctx.lk1?.rule?.productId!==leto.product || check.proof.transaction!==ctx.lk1.letoTransaction
    || check.proof.receipt!==ctx.letoProof?.receipt || check.proof.transaction!==ctx.letoProof?.transaction)
    return lk1Stop(ctx,"SUBSCRIPTION_ELIGIBILITY_CHANGED_BEFORE_WRITE");
  ctx.letoProof=check.proof;
  ctx.step=saved.step;
  msg.payload={id:saved.id,phone:saved.phone};
  msg.statusCode=200;
  letoPaymentChecked=true;
}
${profile}`);
  const config='const configured = lk1Config([{ productId: ctx.lk1.rule.productId, purchaseDate: ctx.lk1.purchaseDate }],';
  s=once(s,config,`const isLetoPayment=ctx.lk1.rule.productId===leto.product;
  if (isLetoPayment && !letoPaymentChecked) {
    ctx.letoPaymentProfile={step:ctx.step,id:profile.id || profile.clientId,phone:profile.phone || profile.phoneNumber};
    const check=letoRead(ctx,msg,leto,(step,path)=>prepareAdminGet(ctx,step,path),ctx.clientSubscriptionId,Date.now());
    if ('next' in check) return check.next;
    delete ctx.letoPaymentProfile;
    return lk1Stop(ctx,"SUBSCRIPTION_ELIGIBILITY_CHANGED_BEFORE_WRITE");
  }
  if (isLetoPayment && ctx.lk1.fingerprint!==lk1Fingerprint(ctx,ctx.lk1))
    return lk1Stop(ctx,"SUBSCRIPTION_ELIGIBILITY_CHANGED_BEFORE_WRITE");
  const configured = lk1Config([{ productId: ctx.lk1.rule.productId, purchaseDate: ctx.lk1.purchaseDate,
    ...(isLetoPayment ? {subscriptionId:ctx.clientSubscriptionId} : {}) }],`);
  const dispatch='if (ctx.step === "lk1_payment_attempt_saved") {';
  s=once(s,dispatch,`${dispatch}
  if (ctx.lk1?.rule?.productId===leto.product && (!letoReady(ctx,ctx.clientSubscriptionId)
    || ctx.letoProof.transaction!==ctx.lk1.letoTransaction || ctx.lk1.fingerprint!==lk1Fingerprint(ctx,ctx.lk1)))
    return lk1Stop(ctx,"SUBSCRIPTION_ELIGIBILITY_CHANGED_BEFORE_WRITE");`);
  return s.replaceAll('Запись по корпоративной подписке пока закрыта.', 'Не удалось подтвердить оплату или право на запись по корпоративной подписке.');
}

export function preparePaid(liveBytes) {
  assert.equal(sha256(liveBytes),before);
  const flow = JSON.parse(liveBytes);
  for (const [id,pin] of pins) {
    const node=flow.find(n=>n.id===id);
    assert.equal(sha256(node.func),pin);
    if (id===checkout) {
      node.func='const api = ('+letoPayment.toString()+')();\nreturn ('+letoCheckout.toString()+')(msg,global,nodeCrypto,nodeUrl,api,true);';
      new Function('msg','global','nodeCrypto','nodeUrl',node.func);
      continue;
    }
    const start=node.func.indexOf('function letoPayment()');
    const end=node.func.indexOf(')();\nconst letoRead = function readProof',start);
    assert.equal(sha256(node.func.slice(start,end)),'8dfced3075197c0c28d85b08ec6720841cb4c0e8e68466b8f8cc183603b741f5');
    node.func=node.func.slice(0,start)+letoPayment.toString()+node.func.slice(end);
    node.func=once(node.func,'const letoBenefitsEnabled = false;','const letoBenefitsEnabled = true;');
    if (booking.includes(id)) node.func=enableBooking(node.func);
    new Function('msg','node','global','env',node.func);
  }
  const router=flow.find(n=>n.id===checkout);
  const find=flow.find(n=>n.id==='lk1_trk_leto_checkout_find');
  assert(find?.operation==='find' && find.collection==='lk_trk_leto_checkout_ops');
  assert.deepEqual(router.wires[1],[find.id]);
  assert.deepEqual(find.wires,[[checkout]]);
  const candidateBytes=Buffer.from(JSON.stringify(flow,null,4));
  const contract=buildExactGraphContract({liveBytes,candidateBytes,deploymentId:'trk-leto-open-145',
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
