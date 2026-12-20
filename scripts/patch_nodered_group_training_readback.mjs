import fs from 'node:fs';
import { buildExactGraphContract, validateReviewedFlowContract, sha256 } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

export const routerId = 'lk_subscription_booking_router_20260804';
const preimage = '250d63a1337b7c155c277cad6580f8c57527473c4fb47ad1201ea35cbb79f494';
const helpers = fs.readFileSync(new URL('./nodered_group_training_readback_nodes/readback.js', import.meta.url), 'utf8');

export function patchGroupTrainingReadback(source) {
  if (source.includes('const groupReadScope =')) throw new Error('Already patched');
  function before(anchor, code) {
    if (source.split(anchor).length !== 2) throw new Error('Group readback anchor drift: ' + anchor.slice(0, 40));
    source = source.replace(anchor, () => code + anchor);
  }
  before('const prepareConfirmedUpdate = (ctx, booking, operation = null) => {', helpers + '\n');
  before('  return prepareMongoUpdate(ctx, "operation_accept", {',
    '  if (groupReadScope(ctx)) ctx.groupAcceptedAt = nowIso;\n');
  before('  return prepareUserGet(ctx, "confirmation_bookings", `/end-user/api/v2/${ctx.tenantKey}/bookings?size=1000`);\n}\n\nif (ctx.step === "confirmation_bookings") {',
    `  if (ctx.groupAcceptedAt && groupReadScope(ctx) && msg.payload.modifiedCount === 1) {
    ctx.groupRead = { acceptedAt: ctx.groupAcceptedAt, binding: groupReadBinding(ctx), authHeader: ctx.authHeader };
    delete ctx.groupAcceptedAt;
  }
`);
  before('if (ctx.step === "confirmation_bookings") {',
    'if (ctx.step === "group_confirmation_retry") return groupReadResult(ctx);\n');
  before('    return finishPending(ctx, "Viva приняла запрос; запись ещё не появилась в активных");',
    '    if (ctx.groupRead) return groupReadResult(ctx);\n');
  before('    ...(ctx.managedJoinV2 ? { managedJoinV2: ctx.managedJoinV2,\n      managedEntitlementOperationId: ctx.managedEntitlementOperationId,',
    `    ...(ctx.groupReadConfirmedAt ? {
      tenantKey: ctx.tenantKey, actorClientId: ctx.actorClientId, exerciseId: ctx.exerciseId,
      clientSubscriptionId: ctx.clientSubscriptionId, serviceDate: ctx.serviceDate, category: "group_training",
      state: "PENDING_CONFIRMATION", acceptedAt: ctx.groupReadConfirmedAt, correlationId: ctx.correlationId,
      upstreamBookingId: null, bookingId: null, activationState: "NOT_REQUIRED",
    } : {}),
`);
  before('if (ctx.step === "operation_confirm") {',
    `if (ctx.step === "operation_confirm" && ctx.groupReadConfirmedAt
    && (msg.error || mongoMatched(msg.payload) !== 1 || msg.payload.modifiedCount !== 1)) {
  return groupReadPending(ctx);
}
`);
  return source;
}

export function composeGroupTrainingReadback(liveBytes) {
  if (sha256(liveBytes) !== preimage) throw new Error('Group readback flow preimage drift');
  const candidate = JSON.parse(liveBytes);
  const router = candidate.find(row => row.id === routerId);
  if (router?.type !== 'function') throw new Error('Missing booking router');
  router.func = patchGroupTrainingReadback(router.func);
  new Function('msg', 'node', 'env', 'global', 'context', router.func);
  const candidateBytes = Buffer.from(JSON.stringify(candidate));
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: 'legacy-group-training-readback',
    allowedChanges: [{ id: routerId, fields: ['func'] }], allowedAdditionIds: [] });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract };
}
