import { createHash } from 'node:crypto';
import { buildExactGraphContract, validateReviewedFlowContract } from '../nodered_reviewed_flow_deploy/runtime_contract.mjs';
import { beginVisitCheck, routeVisitLookup, fullVisitReturn, leaveEvidence, checkLeaveVisits } from './splitLeaveVisitGuard.mjs';

export function composeSplitLeaveVisitGuard(liveBytes) {
  if (createHash('sha256').update(liveBytes).digest('hex') !== 'e7dce48be2be9f54ac99666623323d7668fa1bf1090da0d1dfce33a3db2fb809') {
    throw Error('Split leave baseline drift');
  }
  const graph = JSON.parse(liveBytes);
  const start = 'lk_split_leave_operation_start_build_20260801';
  const route = 'lk_split_leave_operation_route_20260801';
  const provider = '9878400d518ebcbd';
  const changes = [];
  function before(id, anchor, code) {
    const n = graph.find(node => node.id === id);
    if (n?.func.split(anchor).length !== 2) throw Error('Split leave guard anchor drift');
    n.func = n.func.replace(anchor, () => code + '\n' + anchor);
  }
  function insert(id, ports, target, anchor, code) {
    const n = graph.find(node => node.id === id);
    if (n?.type !== 'function' || n.outputs !== ports || n.wires.length !== ports
      || !graph.some(row => row.id === target && row.z === n.z)) {
      throw Error('Split leave route drift');
    }
    before(id, anchor, code);
    n.wires.push([target]);
    n.outputs++;
    new Function('msg', 'global', 'env', 'node', 'context', n.func);
    changes.push({ id, fields: ['func', 'outputs', 'wires'] });
  }
  insert(start, 2, 'lk_split_leave_operation_find_20260801', 'msg.payload = [\n  { _id: operationKey },', `
const admission = (${beginVisitCheck})(ctx, bookingIds, msg);
if (admission === 'lookup') return [null, null, msg];
if (admission === 'reject') {
  msg.statusCode = 409;
  msg.headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  msg.payload = { ok: false, state: 'CONFLICT', message: 'Не удалось подтвердить запись участника',
    operationId: ctx.operationId, gameId: ctx.gameId, ...(ctx.mode === 'STAFF_TARGET'
      ? { status: 'CONFLICT', playerId: ctx.targetClientId, visitAction: ctx.requestedRefundMethod === 'SERVICE' ? 'RETURN_VISIT' : 'NO_RETURN' } : {}) };
  delete msg._splitLeaveCtx;
  return [null, msg];
}`);
  before(route, '    if (sameSelfActor) {', `
    if (sameSelfActor && Date.parse(operation.claimLeaseUntil) > Date.now()) {
      return respond(202, 'IN_PROGRESS', 'Выход уже выполняется');
    }`);
  before(route, 'ctx.clientSubscriptionId = operation.clientSubscriptionId', `
if (['SELF', 'STAFF_TARGET'].includes(ctx.mode) && operation.claimToken !== ctx.claimToken) {
  // A concurrent upsert or replay must hydrate from the winning record only.
  delete ctx.autoVisitMethods;
  ctx.clientSubscriptionId = null;
  ctx.subscriptionVisitCount = null;
}`);
  insert(route, 5, provider, 'if (ctx?.step === "find_absent_self_leave")', `
if (ctx?.visitLookup === true) {
  const result = (${routeVisitLookup})(ctx, msg);
  if (result === 'reject') return respond(409, 'CONFLICT', 'Не удалось проверить операцию выхода');
  if (result === 'check') return [null, null, null, null, null, msg];
}`);
  before(provider, '    ctx.subscriptionVisitCount = visitCounts[0]', `
    if (ctx.mode !== 'ORGANIZER_TARGET' && ctx.subscriptionVisitCount && exactTargetRows.some(row => {
      const current = evidence.count(row);
      return (current != null && current !== ctx.subscriptionVisitCount)
        || !evidence.validSeat(row, rowBookingId(row), ctx.clientSubscriptionId);
    })) return fail(ctx, 409, 'CONFLICT', 'Изменились данные записи по абонементу');`);
  before(provider, '  ctx.expectedReturnCount = expectedReturnCount;\n  ctx.subscriptionVisitCount', `
  if (ctx.mode !== 'ORGANIZER_TARGET' && !evidence.validSubscription(msg.payload,
    ctx.currentBookingId, expectedReturnCount, clientSubscriptionId)) {
    return fail(ctx, 409, 'CONFLICT', 'Не подтверждены данные списания по абонементу');
  }`);
  before(provider, '  ctx.currentRefundMethod = selected.refundMethod;', `
  if (ctx.autoVisitMethods && usesEndUser(ctx)) {
    const expected = ctx.autoVisitMethods.find(item => item.id === bookingId);
    if (!expected || expected.method !== resolveOptions(msg.payload, null)?.refundMethod
      || expected.method !== selected.refundMethod) {
      return fail(ctx, 409, 'CONFLICT', 'Изменился способ возврата по записи');
    }
  }`);
  before(provider, '  if (asArray(ctx.subscriptionReturnChecks).length > 0) {', `
  if (ctx.mode !== 'ORGANIZER_TARGET' && ctx.requestedRefundMethod === 'SERVICE'
    && asArray(ctx.initialBookingIds).length > 1 && !asArray(ctx.subscriptionReturnChecks).length) {
    return markReturnPendingAndApply(ctx, 'subscription_return_baseline_missing');
  }`);
  before(provider, '  const verified = checks.every((check) => {', `
  if (ctx.mode !== 'ORGANIZER_TARGET' && ctx.requestedRefundMethod === 'SERVICE'
    && asArray(ctx.initialBookingIds).length > 1
    && !(${fullVisitReturn})(ctx, checks,
      subscriptionVisitsLeft(exactSubscriptionRow(msg.payload, ctx.clientSubscriptionId)))) {
    return markReturnPendingAndApply(ctx, 'subscription_return_not_observed');
  }`);
  insert(provider, 6, start, 'if (ctx.localReconciliation && !["start_verify_active"', `
const evidence = (${leaveEvidence})(ctx, {
  complete: completeBookingPage, rows: responseRows, bookingId: rowBookingId,
  subscriptionId: rowClientSubscriptionId, instanceId: subscriptionInstanceId, cancelled: isCancelled,
});
if (ctx.visitCheck) return (${checkLeaveVisits})(ctx, msg, {
  evidence,
  historyUrl: usesEndUser(ctx) ? END_USER_V2 + '/bookings/history?includeCanceled=true&size=1000'
    : ADMIN_API + '/exercises/' + encodeURIComponent(ctx.exerciseId) + '/bookings?showCancelled=true&page=0&size=200',
  activeUrl: usesEndUser(ctx) ? END_USER_V2 + '/bookings?size=1000'
    : ADMIN_API + '/exercises/' + encodeURIComponent(ctx.exerciseId) + '/bookings?showCancelled=false&page=0&size=200',
  optionsUrl: id => cancelProbeUrl(ctx, id, ctx.targetClientId),
  subscriptionsUrl: subscriptionListUrl(ctx), serviceHeader: serviceAuthHeader, complete: completeBookingPage,
  rows: responseRows, bookingId: rowBookingId, clientId: rowClientId, exerciseId: rowExerciseId,
  subscriptionId: rowClientSubscriptionId, instanceId: subscriptionInstanceId, cancelled: isCancelled,
  resolveOptions, upstream, fail,
});`);
  const candidateBytes = Buffer.from(JSON.stringify(graph, null, 2) + '\n');
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: 'lk1-split-leave-visit-guard',
    allowedChanges: changes, allowedAdditionIds: [] });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract };
}
