import { createHash } from "node:crypto";
import { buildExactGraphContract, validateReviewedFlowContract } from "./nodered_reviewed_flow_deploy/runtime_contract.mjs";

const PREFIX = "lk_subscription_price_preview_20260908_";
const STORE_ID = "lk_residency_lifecycle_store_20261118";
const SOURCE_SHAS = new Set([
  "66c64e44ea3ee971168e519203349e86bd4890799737e3aaa0e9a8d272174005",
  // The installed FPR cancellation graph retains all GROUP route and store nodes.
  "b0162bb7648d67dfc0d6be3b30edf3ced1b22cf2a98cb1c4fcbbe41cfea5558e",
  // The confirmation-receipt release also leaves every GROUP input node intact.
  "339b1cb39b9245d984a2c0ba57c766aaa2b39dbdc3b4649bfd832d33d263f03c",
]);
const ROUTER_SHA = "3351a43c0fa18e2ad1a6971e697228b6b8854d7bbd195e1379cc78d297e5c2a0";
const PATH = "/lk/subscriptions/game-price-preview";
const digest = value => createHash("sha256").update(value).digest("hex");

function replaceOnce(source, anchor, next) {
  if (source.split(anchor).length !== 2) throw new Error("GROUP quote router anchor drift");
  return source.replace(anchor, () => next);
}

function addQuoteMode(source) {
  const context = "if (!ctx) return null;";
  source = replaceOnce(source, context, context + `
const groupQuote = msg._residencyGroupQuote?.authority;
if (groupQuote && ctx.step === 'start') {
  ctx.residencyContexts = { [groupQuote.scope.clientSubscriptionId]: groupQuote.evidence };
}`);
  const completed = "if (ctx.done) return out(4);";
  source = replaceOnce(source, completed, completed + `
if (groupQuote && ctx.step === 'residency_context') return stop('RESIDENCY_GROUP_QUOTE_CONTEXT_UNAVAILABLE', 409);`);
  const holder = "  ctx.actorClientId = profile.id || profile.clientId;";
  source = replaceOnce(source, holder, holder + `
  if (groupQuote && (ctx.tenantKey !== groupQuote.scope.tenantId
    || ctx.actorClientId !== groupQuote.scope.providerClientId)) return stop('RESIDENCY_GROUP_QUOTE_OWNER_MISMATCH', 404);`);
  const target = "  ctx.exercise = exercise;\n  const proTraining =";
  source = replaceOnce(source, target, `  if (groupQuote) {
    const saved = groupQuote.scope.target;
    if (canonical.isProTrainingExercise(exercise) || ctx.exerciseId !== saved.exerciseId
      || start !== Date.parse(saved.startsAt) || duration !== saved.durationMinutes
      || (exercise.studio?.id || exercise.studioId) !== saved.stationId
      || canonical.exerciseRoomId(exercise) !== saved.roomId
      || canonical.managedExternalEventTypeId(exercise) !== 'viva:direction:' + saved.directionId + ':type:' + saved.typeId) {
      return stop('RESIDENCY_GROUP_QUOTE_TARGET_MISMATCH', 409);
    }
  }
` + target);
  const tariff = "  ctx.basePriceMinor = paidAmounts[0]; ctx.priceProductId = productIds[0];";
  source = replaceOnce(source, tariff, tariff + `
  if (groupQuote) {
    if (product.currency != null && product.currency !== 'RUB') return stop('LK1_EVENT_TARIFF_UNVERIFIED');
    const revisions = [product.revision, product.updatedAt].filter(value => value != null);
    if (revisions.some(value => !Number.isSafeInteger(value)
      && (typeof value !== 'string' || value.length > 128 || /[\\u0000-\\u001f\\u007f]/.test(value)))) return stop('LK1_EVENT_TARIFF_UNVERIFIED');
    ctx.residencyGroupTariff = { productId: ctx.priceProductId, basePriceMinor: ctx.basePriceMinor,
      productTypes: [...new Set(types)].sort(), revision: product.revision ?? null, updatedAt: product.updatedAt ?? null };
  }`);
  const ordinaryGuard = "  if (!config) {quote(id,'UNAVAILABLE',null,0,0,'RESIDENCY_BOOKING_NOT_CONFIGURED');continue;}";
  const residencyBranch = "if (productId.toLowerCase()===RESIDENCY_PRODUCT_ID) {";
  source = replaceOnce(source, residencyBranch, `if (groupQuote && productId.toLowerCase() !== RESIDENCY_PRODUCT_ID) {
  return stop('RESIDENCY_GROUP_QUOTE_CONTEXT_UNAVAILABLE', 409);
}
` + residencyBranch);
  source = replaceOnce(source, ordinaryGuard,
    "  if (!config && !groupQuote) {quote(id,'UNAVAILABLE',null,0,0,'RESIDENCY_BOOKING_NOT_CONFIGURED');continue;}");
  const evidence = "  const evidence=ctx.residencyContexts?.[id];";
  return replaceOnce(source, evidence, evidence + `
  if (groupQuote && (!evidence || id !== groupQuote.scope.clientSubscriptionId)) {
    return stop('RESIDENCY_GROUP_QUOTE_CONTEXT_UNAVAILABLE', 409);
  }`);
}

export function composeResidencyGroupQuoteArtifacts(sourceBytes) {
  if (!SOURCE_SHAS.has(digest(sourceBytes))) throw new Error("GROUP quote requires the reviewed native graph");
  const flow = JSON.parse(sourceBytes);
  if (!Array.isArray(flow) || new Set(flow.map(node => node.id)).size !== flow.length) throw new Error("Invalid GROUP quote preimage");
  const find = id => flow.find(node => node.id === id);
  const stage = name => PREFIX + name;
  const post = find(stage("post")), router = find(stage("router")), error = find(stage("error"));
  const hasWire = (wires, target) => JSON.stringify(wires) === JSON.stringify([target]);
  if (post?.type !== "http in" || post.method !== "post" || post.url !== PATH
    || post.d || !hasWire(post.wires?.[0], stage("entry"))
    || router?.type !== "function" || router.d || router.z !== post.z || router.outputs !== 6
    || digest(router.func) !== ROUTER_SHA || !hasWire(router.wires?.[4], stage("final"))
    || error?.type !== "function" || error.d || error.z !== post.z || !hasWire(error.wires?.[0], stage("final"))
    || find(STORE_ID)?.type !== "padlhub-residency-lifecycle-store"
    || find(stage("response"))?.type !== "http response"
    || ["group_quote_prepare", "group_quote_finish"].some(name => find(stage(name)))) {
    throw new Error("GROUP quote native graph preimage drift");
  }
  router.func = addQuoteMode(router.func);
  new Function("msg", "node", "global", "env", "flow", router.func);
  post.wires[0] = [stage("group_quote_prepare")];
  router.wires[4] = error.wires[0] = [stage("group_quote_finish")];
  const added = [
    { id: stage("group_quote_prepare"), type: "padlhub-residency-group-quote", z: post.z,
      name: "GROUP order quote authority", store: STORE_ID, stage: "prepare", x: 470, y: 920,
      wires: [[stage("entry")], [stage("response")]] },
    { id: stage("group_quote_finish"), type: "padlhub-residency-group-quote", z: post.z,
      name: "GROUP quote receipt", store: STORE_ID, stage: "finish", x: 1090, y: 1080,
      wires: [[stage("final")], [stage("response")]] },
  ];
  const candidateBytes = Buffer.from(JSON.stringify(flow.concat(added), null, 2) + "\n");
  const contract = buildExactGraphContract({
    liveBytes: sourceBytes, candidateBytes, deploymentId: "residency-group-quote",
    allowedChanges: [
      { id: post.id, fields: ["wires"] },
      { id: router.id, fields: ["func", "wires"] },
      { id: error.id, fields: ["wires"] },
    ],
    allowedAdditionIds: added.map(node => node.id),
  });
  validateReviewedFlowContract({ liveBytes: sourceBytes, candidateBytes, contract });
  return { candidateBytes, contract };
}
