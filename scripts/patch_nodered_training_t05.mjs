import { buildExactGraphContract, sha256, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

const router = 'lk_subscription_booking_router_20260804';
const checkout = 'lk_level_group_local_v1_router';
const stock = 'a005c01b889b2e236ff8d382807b23d1d9ea95d3b71c3a3c105f31acc436dce4';
const prior = '0433790b4b33ceedec67f4d099a58478c62aeeb447252a5181648f2e299bc78b';
const reviewed = '3bdde5cf94ba098b64aa4873aecee4a0a5f7a66f7c5ebbba39c61dd1b5dca3d7';

function once(source, anchor, replacement) {
  if (source.split(anchor).length !== 2) throw Error('T05_ANCHOR_DRIFT');
  return source.replace(anchor, () => replacement);
}

// Reuse the decision made before the booking. Never sell again to resolve a lost
// reply, or re-evaluate the player to decide the fate of an existing booking.
export function paymentBound(ctx, now) {
  const receipt = ctx.trainingReceipt;
  return !!receipt && receipt.mode === 'enforce'
    && typeof receipt.key === 'string' && !!receipt.key && receipt.key === ctx.operationKey
    && !!receipt.id && receipt.id === ctx.operationId && !!receipt.actor && receipt.actor === ctx.actorClientId
    && !!receipt.tenant && receipt.tenant === ctx.tenantKey && !!receipt.exercise && receipt.exercise === ctx.exerciseId
    && receipt.type === ctx.levelGroupTarget?.typeId && Number.isSafeInteger(receipt.type) && receipt.type > 0
    && receipt.direction === ctx.levelGroupTarget?.directionId && Number.isSafeInteger(receipt.direction) && receipt.direction > 0
    && Number.isSafeInteger(receipt.at) && now >= receipt.at && now - receipt.at < 30000;
}

function fresh(source) {
  const anchor = "|| typeof result.evaluatedAt !== 'string' || !Number.isFinite(Date.parse(result.evaluatedAt))";
  return once(source, anchor, anchor + `
    || Date.now() - Date.parse(result.evaluatedAt) >= 10000
    || Date.parse(result.evaluatedAt) - Date.now() > 1000`);
}

function managed(source) {
  const begin = 'function levelGroupManagedEffect(index, value) {';
  source = once(fresh(source), begin, paymentBound.toString() + '\n' + begin);
  const proof = 'ctx.levelGroupProof = { ...read, operationId: ctx.operationId, readAt: Date.now() };';
  source = once(source, proof, proof + `
    if (read.mode === 'enforce' && outcome.status === 200 && read.requestId === ctx.operationId) {
      ctx.trainingReceipt = { id: read.requestId, key: ctx.operationKey, actor: read.actorClientId,
        exercise: read.exerciseId, tenant: read.tenantKey, type: read.typeId, direction: read.directionId,
        mode: read.mode, at: Date.now() };
    }`);
  // At a closed ingress or after an ambiguous dispatch, preserve the original.
  // Insert after the existing actor, product, target and fingerprint checks.
  const validated = '    if (operation.state === "RELEASED" && lk1HttpRejoinRequest(ctx)) {';
  source = once(source, validated, `    if (ctx.caller === 'http' && action === 'BOOK_GROUP_TRAINING'
      && operation.category === 'group_training' && ['PREPARED', 'PENDING_CONFIRMATION'].includes(operation.state)
      && (env.get('LK_TRAINING_LEVEL_STOP_NEW') === 'true' || operation.levelAdmission
        || (operation.upstreamAttemptedAt && !lk1ReclaimableAttempt(operation)))) {
      return finishPending(ctx, 'Идёт сверка исходной записи. Повторять операцию не нужно.',
        { code: 'TRAINING_ORIGINAL_PENDING' });
    }
` + validated);
  // Check before claiming the one-shot payment intent, and again after the
  // acknowledged CAS. Never emit a second claim on timeout.
  for (const anchor of ['const attemptedAt = new Date().toISOString();\n  ctx.lk1.transactionAttemptedAt = attemptedAt;',
    'const payload = ctx.lk1TransactionPayload;']) {
    source = once(source, anchor, `if (ctx.managedAction === 'BOOK_GROUP_TRAINING'
    && (ctx.category === 'group_training' || ctx.lk1?.target?.category === 'GROUP_TRAINING')
    && (ctx.trainingReceipt || levelGroupMode() === 'enforce')
    && !paymentBound(ctx, Date.now())) {
    return finishPending(ctx, 'Требуется сверка исходной записи', { code: 'TRAINING_PAYMENT_BINDING_REQUIRED' });
  }
  ` + anchor);
  }
  return source;
}

function ordinary(source) {
  const start = "if (resume === 'checkout') {";
  source = once(fresh(source), start, start + `
    ctx.trainingReceipt = { id: ctx.operationId, key: ctx.targetKey, actor: read.actorClientId,
      exercise: read.exerciseId, tenant: read.tenantKey, type: read.typeId, direction: read.directionId,
      mode: read.mode, at: Date.now() };`);
  const dispatch = "ctx.step = 'checkout_post'; msg._subscriptionBooking = ctx;";
  return once(source, dispatch, `if (!paymentBound({ ...ctx, operationKey: ctx.targetKey,
    levelGroupTarget: levelGroupTarget(ctx.exercise, ctx.exerciseId) }, Date.now())) return trialCheckoutPending();
  ` + dispatch) + '\n' + paymentBound.toString();
}

// Offline only. Both inputs are private and immutable. Never install the donor
// graph or replace its shared router unless the incumbent is exactly the same.
export function composeTraining(liveBytes, trainingBytes) {
  if (sha256(liveBytes) !== stock || sha256(trainingBytes) !== reviewed) throw Error('T05_INPUT_DRIFT');
  const current = JSON.parse(liveBytes);
  const training = JSON.parse(trainingBytes);
  const present = new Set(current.map(n => n.id));
  const added = training.filter(n => !present.has(n.id));
  const target = current.find(n => n.id === router);
  const donor = training.find(n => n.id === router);
  if (sha256(target.func) !== prior || added.length !== 17 || added.some(n =>
    !n.id.startsWith('lk_level_group_local_v1_') && !n.id.startsWith(router + '_training_observe'))) {
    throw Error('T05_ROUTE_DRIFT');
  }
  target.func = managed(donor.func);
  target.wires[0] = donor.wires[0];
  const writer = added.find(n => n.id === checkout);
  writer.func = ordinary(writer.func);
  const nodes = current.concat(added);
  const ids = new Set(nodes.map(n => n.id));
  if (ids.size !== nodes.length || [target, ...added].some(n =>
    [n.z, n.clientNode, ...(n.scope || []), ...(n.wires || []).flat()].some(id => id && !ids.has(id)))) {
    throw Error('T05_GRAPH_DRIFT');
  }
  const candidateBytes = Buffer.from(JSON.stringify(nodes, null, 4));
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: 'training-t05',
    allowedChanges: [{ id: router, fields: ['func', 'wires'] }], allowedAdditionIds: added.map(n => n.id) });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract };
}
