import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { letoPayment } from './lib/trkLetoPayment.mjs';
import { booking, product } from './prepare_trk_leto.mjs';
import { buildExactGraphContract, sha256, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

export const before = 'c06ba6d2b6242ebe2a3f4b1d081e09c950b45a4565c152d9727d25326ae51b19';
export const preview = 'lk_subscription_price_preview_20260908_router';
const pins = new Map([
  [booking[0], '708b642e441b9fbc7a58dec82368f919b296cc68221deec2ba8af3b8f09aa7b8'],
  [booking[1], '9311f75ae7db38b4e60c28a331b9ceed15d949796fb624f7e51541f54599b8db'],
  [preview, '5b7c7bbd52fd49c86db694e2f57ee3734d6069c8318d59ae57807f9f258b0d92'],
]);

// The closed release never turns a successful read into a booking or a credit.
// Only the two GET continuations below can create a proof; no wire consumes client evidence.
function readProof(ctx, msg, api, read, id, now) {
  const wait = ctx.letoRead;
  const fail = () => { delete ctx.letoRead; return { denied:true }; };
  if (!api.account(ctx,id)) return fail();
  if (ctx.step === 'leto_instances' || ctx.step === 'leto_transaction') {
    const body = msg.payload;
    const valid = wait?.id === id && wait.actor === ctx.actorClientId && wait.tenant === ctx.tenantKey
      && now >= wait.started && now - wait.started < 20000
      && api.response(msg,ctx.step === 'leto_instances' ? api.ownerPath(ctx) : api.paymentPath(wait.link?.transaction));
    // Keep provider responses, tokens and fiscal fields out of subsequent nodes.
    for (const key of ['payload','headers','responseUrl','method','url','statusCode','redirectList','error']) delete msg[key];
    if (!valid) return fail();
    if (ctx.step === 'leto_instances') {
      const link = api.instance(ctx,id,body,now);
      if (!link) return fail();
      wait.link = { ...link, started:wait.started };
      return { next:read('leto_transaction',api.paymentPath(link.transaction)) };
    }
    const proof = api.confirm(ctx,id,wait.link,body,now);
    delete ctx.letoRead;
    return proof ? { proof } : { denied:true };
  }
  ctx.letoRead = { tenant:ctx.tenantKey, actor:ctx.actorClientId, id, started:now };
  return { next:read('leto_instances',api.ownerPath(ctx)) };
}

function once(text, key, value) {
  assert.equal(text.split(key).length,2,'Unexpected anchor: '+key.slice(0,55));
  return text.replace(key, () => value);
}
const common = [
  'const leto = (' + letoPayment.toString() + ')();',
  'const letoRead = ' + readProof.toString() + ';',
  'const letoBenefitsEnabled = false;',
  'const letoReady = (c,id) => letoBenefitsEnabled && leto.valid(c.letoProof,c,id,Date.now());',
].join('\n') + '\n';

function patchBooking(text) {
  const ctxAnchor = 'const ctx = isObj(msg._subscriptionBooking) ? msg._subscriptionBooking : null;';
  text = once(text,ctxAnchor,common+ctxAnchor);
  const marker = '  if (ctx.lk1BeforeCreate === true) {';
  text = once(text,marker,`  if (ctx.action !== 'release' && identityBound(ctx) && ctx.lk1ProductIdentity.productId.toLowerCase() === leto.product
    && !letoContinued) {
    delete ctx.letoProof;
    const check = letoRead(ctx,msg,leto,(step,path)=>prepareAdminGet(ctx,step,path),ctx.clientSubscriptionId,Date.now());
    if ('next' in check) return check.next;
    return letoRefuse();
  }
${marker}`);
  const resume = "if (ctx.step === 'lk1_product_identity_return') {";
  text = once(text,resume,`const letoRefuse = () => finishError(ctx,409,"Запись по корпоративной подписке пока закрыта.",{code:"EVENT_NOT_INCLUDED"});
let letoContinued = false;
if (ctx.step === 'leto_instances' || ctx.step === 'leto_transaction') {
  const check = letoRead(ctx,msg,leto,(step,path)=>prepareAdminGet(ctx,step,path),ctx.clientSubscriptionId,Date.now());
  if ('next' in check) return check.next;
  if (ctx.letoRechecking) {
    delete ctx.letoRechecking;
    if (!letoBenefitsEnabled || !check.proof || check.proof.transaction !== ctx.letoProof?.transaction
      || check.proof.receipt !== ctx.letoProof?.receipt || ctx.lk1?.rule?.productId !== leto.product)
      return lk1Stop(ctx,'SUBSCRIPTION_ELIGIBILITY_CHANGED_BEFORE_WRITE');
    ctx.letoProof = check.proof;
    return prepareBookingCreate(ctx,true);
  }
  if (!check.proof || !identityBound(ctx) || ctx.lk1ProductIdentity.productId.toLowerCase() !== leto.product) return letoRefuse();
  ctx.letoProof = check.proof;
  if (!letoReady(ctx,ctx.clientSubscriptionId)) { delete ctx.letoProof; return letoRefuse(); }
  letoContinued = true;
  ctx.step = 'lk1_profile_continue';
}
${resume}`);
  const create = 'const prepareBookingCreate = (ctx) => {';
  text = once(text,create,`const prepareBookingCreate = (ctx, letoRechecked = false) => {
  if (ctx.lk1?.rule?.productId === leto.product || ctx.lk1ProductIdentity?.productId?.toLowerCase?.() === leto.product) {
    if (!identityBound(ctx) || ctx.lk1?.rule?.productId !== leto.product || !letoReady(ctx,ctx.clientSubscriptionId)
      || ctx.lk1.fingerprint !== lk1Fingerprint(ctx,ctx.lk1)) return lk1Stop(ctx,"SUBSCRIPTION_ELIGIBILITY_CHANGED_BEFORE_WRITE");
  }`);
  const last = '  const payload = {\n    clientId: ctx.actorClientId,\n    phone: ctx.actorPhone ?';
  text = once(text,last,`  if (ctx.lk1?.rule?.productId === leto.product && !letoRechecked) {
    ctx.letoRechecking = true;
    const check = letoRead(ctx,msg,leto,(step,path)=>prepareAdminGet(ctx,step,path),ctx.clientSubscriptionId,Date.now());
    if ('next' in check) return check.next;
    return lk1Stop(ctx,"SUBSCRIPTION_ELIGIBILITY_CHANGED_BEFORE_WRITE");
  }
${last}`);
  const fence = 'if ([7608, 7609, 7610].includes(exerciseDirectionId(exercise)))';
  assert.equal(text.split(fence).length,4);
  text = text.replaceAll(fence, 'if ([7608, 7609, 7610].includes(exerciseDirectionId(exercise)) && !letoReady(ctx,ctx.clientSubscriptionId))');
  const fp = 'const lk1Fingerprint = (ctx, quote) => JSON.stringify({';
  text = once(text,fp,`${fp}
  ...(quote.rule?.productId === leto.product ? { letoTransaction:ctx.letoProof?.transaction } : {}),`);
  return text;
}

function patchPreview(text) {
  const anchor = 'const ctx = msg._subscriptionPricePreview;';
  text = once(text,anchor,common+anchor);
  const error = "if (msg.error) return stop('PRICE_PREVIEW_READ_FAILED');";
  text = once(text,error,`const letoCanRead = () => {
  const credential = global.get('vivacrm_access_token');
  const expiry = Number(global.get('vivacrm_token_expires_at'));
  return typeof credential === 'string' && !!credential && Number.isFinite(expiry) && expiry > Date.now()+35000
    && Date.now() - ctx.startedAt < 20000;
};
const letoPreviewGet = (step,path) => {
  const out = http(step,path,true);
  msg.requestTimeout = 2500;
  return out;
};
if (ctx.step === 'leto_instances' || ctx.step === 'leto_transaction') {
  if (Date.now() - ctx.startedAt > 28000) return stop('PRICE_PREVIEW_TIMEOUT');
  const id = ctx.letoRead?.id;
  if (!id || !ctx.requestedIds.includes(id)) return stop('PRICE_PREVIEW_OWNERSHIP_UNRESOLVED');
  if (!letoCanRead()) msg.error = true;
  const check = letoRead(ctx,msg,leto,letoPreviewGet,id,Date.now());
  if ('next' in check) return check.next;
  if (check.proof && letoBenefitsEnabled) ctx.letoProofs[id] = check.proof;
  ctx.step = 'metadata';
  msg.requestTimeout = 10000;
  msg.payload = ctx.letoMetadata;
  delete ctx.letoMetadata;
}
${error}`);
  const start = "if (ctx.step === 'subscriptions') {";
  text = once(text,start,`${start}
  ctx.letoProofs = {}; ctx.letoChecked = false; delete ctx.letoRead; delete ctx.letoMetadata;`);
  const key = `    if (row.productId.toLowerCase() === "${product}"
      || (ctx.exercise && [7608, 7609, 7610].includes(previewDirectionId(canonical, ctx.exercise)))) {`;
  text = once(text,key,`    const isLeto = row.productId.toLowerCase() === leto.product;
    if (isLeto && !ctx.letoChecked && letoCanRead()) {
      // Only one candidate per account. Ambiguity cannot stall other offers.
      ctx.letoChecked = true;
      const candidates = msg.payload.filter(item => item?.productId?.toLowerCase?.() === leto.product
        && ctx.requestedIds.includes(item.subscriptionId));
      if (candidates.length !== 1) { ctx.instanceErrors[id] = 'EVENT_NOT_INCLUDED'; continue; }
      ctx.letoMetadata = msg.payload;
      const check = letoRead(ctx,msg,leto,letoPreviewGet,id,Date.now());
      if ('next' in check) return check.next;
      delete ctx.letoMetadata;
    }
    if (isLeto ? !letoBenefitsEnabled || !leto.valid(ctx.letoProofs?.[id],ctx,id,Date.now())
      : (ctx.exercise && [7608, 7609, 7610].includes(previewDirectionId(canonical, ctx.exercise)))) {`);
  text = once(text,`if (productId.toLowerCase() === "${product}"
      || [7608, 7609, 7610].includes(previewDirectionId(canonical, exercise))) {`,
  `if (productId.toLowerCase() === leto.product
      ? !letoBenefitsEnabled || !leto.valid(ctx.letoProofs?.[id],ctx,id,Date.now())
      : [7608, 7609, 7610].includes(previewDirectionId(canonical, exercise))) {`);
  const usage = 'const usageContext = { tenantKey: ctx.tenantKey, actorClientId: ctx.actorClientId, clientSubscriptionId: id,';
  text = once(text,usage,`${usage}
    ...(productId.toLowerCase() === leto.product ? { letoProof:ctx.letoProofs?.[id] } : {}),`);
  text = once(text,'externalEventTypeId: canonical.managedExternalEventTypeId(exercise) }) } } };',
    '...(productId.toLowerCase() === leto.product ? {stationId:ctx.target.stationId} : {}), externalEventTypeId: canonical.managedExternalEventTypeId(exercise) }) } } };');
  const game = '  const vskClubGame = vskGameType && vskGameType.startsWith(\'viva:direction:6975:\');';
  text = once(text,game,`${game}
  const letoGame = !eventRoute && productId.toLowerCase() === leto.product ? canonical.managedExternalEventTypeId(exercise) : null;`);
  text = once(text,"new Set([vskClubGame ? vskGameType.split", "new Set([letoGame ? letoGame.split(':').at(-1) : vskClubGame ? vskGameType.split");
  return once(text,"new Set([vskClubGame ? '6975'", "new Set([letoGame ? letoGame.split(':')[2] : vskClubGame ? '6975'");
}

function patchRule(text, isPreview) {
  // A station exclusion, malformed roster or stale cohort must not drop this SKU into legacy pricing.
  const gate = `if (productId === "${product}" || extraProductIds.includes("${product}"))`;
  const proof = isPreview
    ? 'leto.valid(ctx.letoProofs?.[letoId],ctx,letoId,Date.now())'
    : 'letoReady(ctx,letoId) && ctx.clientSubscriptionId === letoId';
  text = once(text,gate,`const letoId = record?.subscriptionId || record?.clientSubscriptionId || record?.id;
  if (extraProductIds.includes(leto.product) || (productId === leto.product
    && (extraProductIds.length > 0 || !letoBenefitsEnabled || !(${proof}))))`);
  const missing = 'if (rule === undefined) return { matched: false, ...evidence };';
  text = once(text,missing,`if (rule === undefined && productId === leto.product) return { matched:true,code:'LK1_PRODUCT_RULE_OFF',...evidence };
  ${missing}`);
  const station = 'if (planStation.value === true) {';
  text = once(text,station,`${station}
    if (productId === leto.product) return { matched:true,code:'LK1_PRODUCT_RULE_OFF',...evidence };`);
  return once(text,'if (orbit && legacy)','if ((orbit || productId === leto.product) && legacy)');
}

export function preparePaid(liveBytes) {
  assert.equal(sha256(liveBytes),before);
  const flow = JSON.parse(liveBytes);
  for (const [id,pin] of pins) {
    const node = flow.find(n=>n.id===id);
    assert.equal(sha256(node.func),pin);
    const http = flow.find(n=>n.id===node.wires[0][0]);
    assert(http.type==='http request' && http.ret==='obj' && http.method==='use' && http.wires[0][0]===id);
    const binding = 'lk1ProductBinding: {';
    node.func = once(patchRule(id===preview ? patchPreview(node.func) : patchBooking(node.func),id===preview),binding,`${binding}
      ...(ctx.lk1.rule.productId === leto.product ? { trkLetoPaid:letoReady(ctx,ctx.clientSubscriptionId) } : {}),`);
    new Function('msg','node','global','env',node.func);
  }
  const candidateBytes = Buffer.from(JSON.stringify(flow,null,4));
  const contract = buildExactGraphContract({ liveBytes,candidateBytes,deploymentId:'trk-leto-paid-145',
    allowedChanges:[...pins.keys()].map(id=>({id,fields:['func']})),allowedAdditionIds:[] });
  validateReviewedFlowContract({liveBytes,candidateBytes,contract});
  return { candidateBytes,contract };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file,out] = process.argv.slice(2);
  const { candidateBytes,contract } = preparePaid(fs.readFileSync(file));
  fs.mkdirSync(out,{mode:0o700});
  fs.writeFileSync(out+'/candidate.flow.json',candidateBytes,{mode:0o600,flag:'wx'});
  fs.writeFileSync(out+'/contract.json',JSON.stringify(contract,null,2)+'\n',{mode:0o600,flag:'wx'});
  console.log(sha256(candidateBytes));
}
