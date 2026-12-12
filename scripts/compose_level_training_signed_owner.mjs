import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  trainingOwnerIds,
  trainingOwnerLayoutY,
  trainingOwnerRoutes,
  trainingRegistrationOwnerNodes,
} from './patch_nodered_training_registration_owner.mjs';
import {
  trainingBookingPreludeSource,
  trainingSelectorSourceHash,
} from './lib/trainingRegistrationOwnerSource.mjs';
import {
  buildExactGraphContract,
  validateReviewedFlowContract,
} from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

export const trainingSignedOwnerParent =
  '3ce7d4e381dc8aa7ca46995109d3a1b83ed388a2dc3e191b734ab032bf0a38ef';
// Exact outputs of the reviewed GAME r2 + DIRECTION/FPR composition.
export const combinedParents = {
  forward: '7cdece499708013d0ccf0bea7654f30b5259068ecbe7c5ddcf37c46b9eb2dbac',
  stop: '7a36ba258937bf68c914c9fe9ad9f164e5049b380d06db8299427e06061f859f',
};
const suffix = '_20260804';
export const trainingCanonicalId = name => 'lk_subscription_booking_' + name + suffix;
const fprId = 'lk_residency_fpr_v5_gateway_20261205';
const probeId = 'lk_subscription_booking_owner_probe_get_20261023';
const sha256 = value => createHash('sha256').update(value).digest('hex');
const optionsSource = readFileSync(new URL(
  './nodered_subscription_booking_nodes/fn_subscription_booking_options.js', import.meta.url,
), 'utf8');

function replaceOnce(source, anchor, replacement) {
  if (source.split(anchor).length !== 2) throw Error('Training owner hook drift');
  return source.replace(anchor, () => replacement);
}

function bindTrainingOwner(source) {
  // The canonical router is timing-wrapped. The owner helpers must share the
  // business function's scope with its emit, lease and provider bindings.
  const probe = 'if (msg._subscriptionBooking?.step === "booked_operation_contract_probe") {';
  let prelude = replaceOnce(trainingBookingPreludeSource(), `      return prepareUserGet(
        ctx,
        'exercise',
        '/end-user/api/v1/iSkq6G/exercises/' + encodeURIComponent(ctx.exerciseId),
      );`, `      ctx.step = 'lk1_product_identity';
      msg._subscriptionProduct = {
        caller: 'booking', step: 'start',
        tenantKey: ctx.tenantKey, actorClientId: ctx.actorClientId,
        subscriptionId: ctx.clientSubscriptionId, authHeader: ctx.authHeader,
        requestId: msg._msgid, startedAt: Date.now()
      };
      return emit(7);`);
  prelude = replaceOnce(prelude, "  if (['exercise', 'exercise_recheck'].includes(ctx.step)) {", `
  if (ctx.step === 'lk1_product_identity_return') {
    if (b.recoveryOnly || msg.statusCode !== 200 || !identityBound(ctx)) return trainingPending(ctx);
    const path = '/end-user/api/v1/iSkq6G/exercises/' + encodeURIComponent(ctx.exerciseId);
    return prepareUserGet(ctx, 'exercise', path);
  }
  if (['exercise', 'exercise_recheck'].includes(ctx.step)) {
    const owned = rawOwnedSubscriptions(msg.payload, ctx.clientSubscriptionId);
    const productIds = owned.length === 1 ? collectExactProductIds(owned[0]) : [];
    if (!identityBound(ctx) || productIds.length !== 1 || productIds[0] !== normalizeId(ctx.lk1ProductIdentity.productId)) {
      return trainingPending(ctx);
    }`);
  source = replaceOnce(source, probe, prelude + '\n' + probe);
  const gate = `  if (value._subscriptionBooking?.trainingRegistration && typeof trainingOutput === "function"
    && index !== OUTPUT_FINAL) {
    const restricted = trainingOutput(value._subscriptionBooking, index);`;
  return replaceOnce(source, gate, `  if (value._subscriptionBooking?.trainingRegistration && index !== OUTPUT_FINAL) {
    const trainingCtx = value._subscriptionBooking;
    const product = value._subscriptionProduct;
    const identityRead = index === 7 && trainingCtx.step === 'lk1_product_identity'
      && !trainingCtx.trainingRegistration.recoveryOnly && trainingLease(trainingCtx)
      && product?.caller === 'booking' && product.step === 'start'
      && product.tenantKey === trainingCtx.tenantKey && product.actorClientId === trainingCtx.actorClientId
      && product.subscriptionId === trainingCtx.clientSubscriptionId && product.authHeader === trainingCtx.authHeader;
    const directionRead = index === OUTPUT_HTTP && value === msg && trainingLease(trainingCtx)
      && levelGroupPrivateReadAllowed(trainingCtx);
    if (!identityRead && !directionRead
      && ![OUTPUT_HTTP, OUTPUT_MONGO_FIND, OUTPUT_MONGO_INSERT, OUTPUT_MONGO_UPDATE].includes(index)) {
      return trainingPending(trainingCtx);
    }
    const restricted = identityRead || directionRead ? null : trainingOutput(trainingCtx, index);`);
}

// A separately reviewed overlay for the exact local DIRECTION/FPR parent.
// It never rewires the existing FPR or booking effect path.
export function composeLevelTrainingSignedOwner(liveBytes, deploymentId) {
  if (![trainingSignedOwnerParent, ...Object.values(combinedParents)].includes(sha256(liveBytes))) throw Error('Training owner parent digest mismatch');
  const graph = JSON.parse(liveBytes);
  const nodes = new Map(graph.map(node => [node.id, node]));
  if (nodes.size !== graph.length) throw Error('Training owner parent node collision');

  const get = name => nodes.get(trainingCanonicalId(name));
  const options = get('options');
  const prepare = get('prepare');
  const router = get('router');
  const mongo = get('find');
  const newIds = new Set(Object.values(trainingOwnerIds));
  if (graph.some(node => newIds.has(node.id) || newIds.has(node.z) || trainingOwnerRoutes.includes(node.url)
      || [node.wires, node.scope, node.links].some(edges => Array.isArray(edges) && edges.flat().some(id => newIds.has(id))))) {
    throw Error('Training owner namespace collision');
  }

  const wiredOnlyTo = (node, id) => JSON.stringify(node?.wires) === JSON.stringify([[id]]);
  if (!wiredOnlyTo(get('post'), fprId) || !wiredOnlyTo(nodes.get(probeId), options.id)
    || nodes.get(fprId)?.wires?.[0]?.join() !== prepare.id || options.outputs !== 2 || prepare.outputs !== 2
    || router.outputs !== 9 || mongo.collection !== 'lk_subscription_daily_booking_ops'
    || !wiredOnlyTo(mongo, router.id) || router.libs.some(library => library.var === 'nodeCrypto')) {
    throw Error('Training owner FPR topology mismatch');
  }

  const replacements = [
    { ...options, func: optionsSource, outputs: 3, wires: [...options.wires, [prepare.id]] },
    { ...prepare, outputs: 3, wires: [...prepare.wires, [router.id]] },
    { ...router, func: bindTrainingOwner(router.func), libs: [...router.libs, { var: 'nodeCrypto', module: 'crypto' }] },
  ];
  const additions = trainingRegistrationOwnerNodes({ mongo, z: router.z, y: trainingOwnerLayoutY(graph, router.z) });
  for (const node of [...replacements, ...additions].filter(node => node.type === 'function')) {
    new Function('msg', 'env', 'global', 'flow', 'node', 'nodeCrypto', node.func);
  }
  const byId = new Map(replacements.map(node => [node.id, node]));
  const candidate = [...graph.map(node => byId.get(node.id) || node), ...additions];
  const candidateBytes = Buffer.from(JSON.stringify(candidate, null, 4));
  const contract = buildExactGraphContract({
    liveBytes,
    candidateBytes,
    deploymentId,
    allowedChanges: [
      { id: options.id, fields: ['func', 'outputs', 'wires'] },
      { id: prepare.id, fields: ['outputs', 'wires'] },
      { id: router.id, fields: ['func', 'libs'] },
    ],
    allowedAdditionIds: additions.map(node => node.id),
  });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidate, candidateBytes, contract, selectorSourceSha256: trainingSelectorSourceHash };
}
