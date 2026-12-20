import { lk1FreeNativeOperation, lk1FreeObject, lk1FreeServiceDate, lk1FreeText } from './lib/lk1FreeCancellation.mjs';
import { buildExactGraphContract, validateReviewedFlowContract, sha256 } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';
import { organizerOwner, sameOrganizerOwner, organizerCurrent, organizerBinding, organizerPage,
  organizerBooking, organizerSnapshot, organizerRouter } from './nodered_organizer_handoff_nodes/organizer_return.mjs';

const leave = key => 'lk_split_leave_' + key + '_20260801';
const embed = (...functions) => functions.map(f => f.toString()).join('\n') + '\n';
const inject = (src, anchor, code) => {
  if (src.split(anchor).length !== 2) throw Error('Organizer return anchor drift: ' + anchor);
  return src.replace(anchor, () => code + '\n' + anchor);
};

// Reuse the existing owner lookup, operation updateOne -> find and membership
// gate. Only a majority-acknowledged CAS winner with the matching readback may send.
export const edits = {
  cancellation_sync_20261114_count_prepare: s => inject(s, 'return [msg, null];', `
if (c.mode === "ORGANIZER_TARGET") {
  const id = c.initialBookingIds[0];
  msg.payload = { tenantKey: "iSkq6G", $or: [{ bookingId: id }, { upstreamBookingId: id }] };
}`),
  cancellation_sync_20261114_count_resolve: s => inject(s, 'if (!msg.error && rows.length === 1)', embed(organizerOwner, lk1FreeServiceDate) + `
const lk1FreeObject = ${lk1FreeObject};
const lk1FreeText = ${lk1FreeText};
const lk1FreeNativeOperation = ${lk1FreeNativeOperation};
if (c.mode === "ORGANIZER_TARGET") {
  c.organizerLookupFailed = !!msg.error || !Array.isArray(msg.payload) || rows.length > 1;
  c.organizerOwner = c.organizerLookupFailed ? null : organizerOwner(c, rows);
  if (!c.organizerOwner) { delete msg.error; msg.payload = undefined; return msg; }
}`),

  [leave('operation_start_build')]: s => inject(s, 'const operationKey =', embed(organizerBinding, sameOrganizerOwner) + `
if (ctx.mode === "ORGANIZER_TARGET" && ctx.game?.membershipMutation
    && ctx.game.membershipMutation.operationKey !== ctx.gameId + ":" + ctx.operationId) {
  msg.statusCode = 409;
  msg.payload = { ok: false, state: "CONFLICT", message: "Другая операция изменяет состав игры. Дождитесь сверки." };
  return [null, msg];
}
if (ctx.step === "organizer_reserve") {
  const admission = ctx.organizerAdmission;
  if (!ctx.claimToken || !ctx.organizerProposed || ctx.backgroundRetry || ctx.mode !== "ORGANIZER_TARGET"
      || !sameOrganizerOwner(admission?.owner, ctx.organizerOwner)) {
    msg.statusCode = 409; msg.payload = { ok: false, state: "CONFLICT", message: "Требуется сверка исходной записи" };
    return [null, msg];
  }
  msg.payload = [{ ...organizerBinding(ctx), state: "STARTED", bookingIds,
    organizerAdmission: admission, claimToken: ctx.claimToken, claimLeaseUntil: { $gt: nowIso },
    organizerIntent: { $exists: false },
    $expr: { $gt: [{ $toDate: "$claimLeaseUntil" }, "$$NOW"] } },
    { $set: { organizerIntent: ctx.organizerProposed, updatedAt: nowIso, organizerChecks: 0 } },
    { upsert: false, writeConcern: { w: "majority" } }];
  return [msg, null];
}`).replace('      subscriptionReturnChecks: [],', `      ...(ctx.mode === "ORGANIZER_TARGET" && ctx.organizerOwner ? {
        organizerAdmission: { owner: ctx.organizerOwner, updatedAt: ctx.game.updatedAt,
          discovered: ctx.organizerBookingDiscovery === true }, organizerChecks: 0,
      } : {}),
      ...(ctx.mode === "ORGANIZER_TARGET" && bookingIds.length === 1 ? {
        organizerForeground: true, organizerDiscovered: ctx.organizerBookingDiscovery === true, organizerSubscriptionSeen: ctx.organizerSubscriptionSeen === true,
      } : {}),
      subscriptionReturnChecks: [],`),

  [leave('operation_find_build')]: s => inject(s, 'const acknowledged =', `
if (ctx?.step === "organizer_reserve") {
  if (msg.error || msg.payload?.acknowledged !== true || msg.payload.matchedCount !== 1 || msg.payload.modifiedCount !== 1) {
    msg.statusCode = 202; msg.payload = { ok: true, state: "IN_PROGRESS", message: "Требуется сверка возврата" };
    return [null, msg];
  }
  ctx.organizerWon = true;
}`),

  [leave('operation_route')]: s => inject(s, 'if (ctx.mode === "STAFF_TARGET" && (\n  String(operation.mode', embed(organizerBinding, sameOrganizerOwner) + `
if (ctx.mode === "ORGANIZER_TARGET" && operation.organizerAdmission) {
  ctx.subscriptionReturnVerifiedAt = operation.subscriptionReturnVerifiedAt || null;
}
if (ctx.mode === "ORGANIZER_TARGET" && operation.state === "STARTED") {
  const review = () => respond(409, "CONFLICT", "Требуется ручная сверка возврата занятия. Повторная отмена заблокирована.");
  if (ctx.organizerLookupFailed || msg.error || rows.length !== 1 || Object.entries(organizerBinding(ctx)).some(([k,v]) => !v || operation[k] !== v)
      || JSON.stringify(operation.bookingIds) !== JSON.stringify(ctx.initialBookingIds)) return review();
  if (operation.organizerDiscovered) ctx.organizerBookingDiscovery = true;
  ctx.organizerChecks = operation.organizerChecks || 0;
  ctx.organizerAdmission = operation.organizerAdmission;
  ctx.organizerIntent = operation.organizerIntent;
  if (ctx.step === "organizer_nonvisit_gate") {
    if (ctx.organizerIntent || ctx.organizerAdmission || ctx.organizerOwner || ctx.backgroundRetry
        || !ctx.organizerPreflight || ctx.claimToken !== operation.claimToken
        || !(Date.parse(operation.claimLeaseUntil) > Date.now())) return review();
    ctx.organizerLease = operation.claimLeaseUntil;
    ctx.step = "organizer_nonvisit_send";
    return [msg, null, null, null];
  }
  if (ctx.step === "organizer_reserve") {
    if (ctx.organizerWon !== true || operation.claimToken !== ctx.claimToken
        || !(Date.parse(operation.claimLeaseUntil) > Date.now())
        || !sameOrganizerOwner(ctx.organizerAdmission?.owner, ctx.organizerOwner)
        || JSON.stringify(ctx.organizerIntent) !== JSON.stringify(ctx.organizerProposed)) return review();
    ctx.organizerLease = operation.claimLeaseUntil;
    ctx.step = "organizer_send";
    return [msg, null, null, null];
  }
  if (ctx.organizerIntent && !ctx.organizerAdmission || operation.organizerChecks >= 3
      || !ctx.organizerAdmission && (operation.recoveryAttempts >= 20 || ctx.organizerOwner
        || ctx.organizerSubscriptionSeen || operation.organizerSubscriptionSeen
        || ctx.organizerBookingDiscovery && !operation.organizerDiscovered
        || ctx.clientSubscriptionId || operation.clientSubscriptionId
        || ctx.requestedRefundMethod === "SERVICE" || operation.requestedRefundMethod === "SERVICE")) return review();
}
if (["organizer_nonvisit_gate","organizer_reserve"].includes(ctx.step)) return respond(409, "CONFLICT", "Состояние операции изменилось");`),

  [leave('operation_claim_build')]: s => inject(s, 'if (ctx.foregroundReclaim !== true)', `
if (ctx.mode === "ORGANIZER_TARGET") {
  ctx.organizerChecks = (ctx.organizerChecks || 0) + 1;
  claimFilter.organizerChecks = { $not: { $gte: 3 } };
  claimFilter.organizerIntent = ctx.organizerIntent || { $exists: false };
}`).replace('...(ctx.foregroundReclaim === true ?', '...(ctx.mode === "ORGANIZER_TARGET" ? { $inc: { organizerChecks: 1 } } : ctx.foregroundReclaim === true ?'),

  organizer_handoff_20260913_provider: s => inject(s, 'msg._membershipGatePayload = msg.payload;', `
if (ctx.mode === "ORGANIZER_TARGET" && !ctx.organizerIntent && ctx.operationState === "STARTED"
    && ctx.step === "start_verify_active" && ctx.initialBookingIds?.length === 1 && !ctx.backgroundRetry) {
  ctx.organizerPreflight = true;
  return [null, msg];
}`),
  organizer_handoff_20260913_provider_build: s => inject(s, 'const organizerIds =', embed(organizerCurrent) + `
if (ctx.organizerPreflight && (msg.error || !game || ![game.organizer?.id, game.organizer?.clientId].includes(ctx.actorClientId))) {
  return fail("Изменился организатор");
}
if (ctx.organizerAdmission && (msg.error || !organizerCurrent(ctx, game)
    || ctx.step !== "organizer_send" && game.membershipMutation?.operationKey !== ctx.operationKey)) {
  return fail("Изменился организатор или запись участника");
}`),

  '9878400d518ebcbd': s => inject(inject(inject(s, '  ctx.step = "cancel_booking";', `
  if (ctx.organizerPreflight) {
    if (refundMethod === "SERVICE") return fail(ctx, 409, "CONFLICT", "Требуется сверка возврата");
    ctx.step = "organizer_nonvisit_gate";
    return toOperationStart(ctx);
  }`), '  ctx.step = "local_apply";', `
  if (ctx.organizerPreflight && !ctx.organizerIntent) {
    return fail(ctx, 409, "CONFLICT", "Запись не подтверждена. Состав игры сохранён.");
  }`), 'if (ctx.step === "start_verify_subscription_return")', embed(
    organizerPage, organizerCurrent, organizerBooking, organizerSnapshot, organizerRouter) + `
if (ctx.mode === "ORGANIZER_TARGET" && ctx.organizerBookingDiscovery && ctx.preOperationDiscovery
    && ctx.step === "verify_active") {
  ctx.organizerSubscriptionSeen = responseRows(msg.payload).some(row =>
    rowClientId(row) === normalizeId(ctx.targetClientId)
    && (row.paymentType === "SUBSCRIPTION" || rowClientSubscriptionId(row)));
}
if (ctx.mode === "ORGANIZER_TARGET" && ctx.step === "organizer_nonvisit_send") {
  if (!ctx.organizerPreflight || ctx.organizerAdmission || ctx.organizerIntent || ctx.currentRefundMethod === "SERVICE"
      || !(Date.parse(ctx.organizerLease) > Date.now())) return fail(ctx, 409, "CONFLICT", "Требуется сверка записи");
  delete ctx.organizerPreflight;
  return issueCurrentCancellation(ctx);
}
const organizerResult = organizerRouter(ctx, msg, { fail, upstream, cancelProbeUrl, cancelUrl,
  startSubscriptionReadback, startActiveVerification, toOperationStart, toLocalApply, resolveOptions, responseRows, ADMIN_API });
if (organizerResult) return organizerResult;`),

  [leave('retry_query')]: s => inject(s, 'return msg;', `
// No unattended first dispatch. Reconcile only an already journalled intent.
if (serviceToken) candidates.push({
  mode: "ORGANIZER_TARGET", state: "STARTED", organizerIntent: { $exists: true },
  organizerAdmission: { $exists: true }, organizerChecks: { $lt: 3 }, $or: startedLease
});
msg.payload.$nor = [
  { mode: "ORGANIZER_TARGET", state: "STARTED", organizerForeground: true, organizerIntent: { $exists: false } },
  { mode: "ORGANIZER_TARGET", state: "STARTED", organizerChecks: { $gte: 3 } },
  { mode: "ORGANIZER_TARGET", state: "STARTED", organizerAdmission: { $exists: true }, organizerIntent: { $exists: false } }
];`),

  [leave('retry_select')]: s => inject(s, 'if (operationState === "STARTED") {', `
if (operation.mode === "ORGANIZER_TARGET") {
  const c = msg._splitLeaveCtx;
  c.organizerChecks = (operation.organizerChecks || 0) + 1;
  c.organizerAdmission = operation.organizerAdmission;
  c.organizerIntent = operation.organizerIntent;
  c.subscriptionReturnVerifiedAt = operation.subscriptionReturnVerifiedAt || null;
  if (operationState === "STARTED" && (c.organizerChecks > 3
      || (operation.organizerForeground && !c.organizerIntent) || !!c.organizerAdmission !== !!c.organizerIntent)) return [null, msg];
}`).replace('      recoveryAttempts: { $not: { $gte: 20 } },', `      ...(!operation.organizerIntent ? { recoveryAttempts: { $not: { $gte: 20 } } } : {}),
      ...(operation.mode === "ORGANIZER_TARGET" ? {
        organizerChecks: { $not: { $gte: 3 } }, organizerIntent: operation.organizerIntent || { $exists: false },
      } : {}),`).replace('$inc: { recoveryAttempts: 1 }',
    '$inc: { recoveryAttempts: 1, ...(operation.mode === "ORGANIZER_TARGET" ? { organizerChecks: 1 } : {}) }'),

  [leave('retry_hydrate')]: s => inject(s, 'const currentVersion = linkedVersion', embed(organizerCurrent) + `
if (ctx.organizerAdmission && !ctx.localAlreadyApplied) {
  if (!organizerCurrent(ctx, game) || game.membershipMutation?.operationKey !== ctx.operationKey
      || !ctx.organizerIntent || ctx.organizerAdmission.discovered && (linkedVersion || payments.length || joinResponse)) {
    return [null, null, msg, null];
  }
}`).replace('const currentVersion = linkedVersion ||', 'const currentVersion = linkedVersion || (ctx.organizerAdmission?.discovered && !ctx.localAlreadyApplied ? ctx.membershipVersion : null) ||'),

  [leave('operation_viva_build')]: s => inject(s, 'const previousState =', `
if (ctx.organizerAdmission && (!ctx.organizerIntent || ctx.subscriptionReturnState !== "RETURN_VERIFIED")) {
  msg.statusCode = 409; msg.payload = { ok: false, state: "CONFLICT" }; return [null, msg];
}`).replace('  _id: ctx.operationKey,', '  _id: ctx.operationKey, ...(ctx.organizerAdmission ? { organizerIntent: ctx.organizerIntent } : {}),'),

  [leave('operation_viva_ack')]: s => inject(s, 'const matched =', `
if (ctx?.organizerAdmission && (msg.error || msg.payload?.acknowledged !== true || msg.payload.matchedCount !== 1)) {
  msg.statusCode = 202; msg.payload = { ok: true, state: "IN_PROGRESS" }; return [null, msg, null];
}`),

  lk_split_leave_daily_limit_ack_20260811: s => inject(s, 'const matched =', `
if (ctx?.organizerAdmission && (msg.payload?.acknowledged !== true || msg.payload.matchedCount !== 1)) {
  msg.statusCode = 202; msg.payload = { ok: true, state: "RETRY_REQUIRED" }; return [null, null, msg];
}`),

  lk_split_leave_daily_limit_route_20260811: s => inject(s, 'const rows = msg.payload;', `
if (ctx.organizerAdmission && (msg.payload.length !== 1
    || !["CONFIRMED", "RELEASED"].includes(msg.payload[0].state)
    || msg.payload[0].state === "RELEASED" && msg.payload[0].releaseOperationId !== ctx.operationId
    || msg.payload[0].bookingId !== ctx.organizerAdmission.owner.bookingId
    || msg.payload[0].clientSubscriptionId !== ctx.organizerAdmission.owner.subscription
    || msg.payload[0].operationId !== ctx.organizerAdmission.owner.operationId)) {
  return retry(ctx, "organizer_owner_changed");
}`).replace('    state: operation.state,', `    state: operation.state,
    ...(ctx.organizerAdmission ? { bookingId: operation.bookingId,
      clientSubscriptionId: operation.clientSubscriptionId, operationId: operation.operationId } : {}),`),
};

export function composeOrganizerReturn(liveBytes) {
  if (sha256(liveBytes) !== '6f3ddf5eb7d0b4b4659d9a4e7a3b990f56beb49a6e42a280d5fb9b74eaad91ba') throw Error('Organizer return preimage drift');
  const graph = JSON.parse(liveBytes);
  for (const [id, patch] of Object.entries(edits)) {
    const node = graph.find(n => n.id === id);
    const before = node.func;
    node.func = patch(before);
    if (node.func === before) throw Error('Unchanged: ' + id);
    new Function('msg', 'node', 'global', 'env', 'flow', node.func);
  }
  const candidateBytes = Buffer.from(JSON.stringify(graph, null, 2) + '\n');
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: 'organizer-return',
    allowedChanges: Object.keys(edits).map(id => ({ id, fields: ['func'] })), allowedAdditionIds: [] });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract };
}

// Offline pairing only. The subscription router does not change in this release.
export function pairOrganizerWorker(guard, candidate) {
  const prior = '6f3ddf5eb7d0b4b4659d9a4e7a3b990f56beb49a6e42a280d5fb9b74eaad91ba';
  const next = 'a005c01b889b2e236ff8d382807b23d1d9ea95d3b71c3a3c105f31acc436dce4';
  if (sha256(guard) !== 'bb08e993700d59b690c73f14454251b226b2a0c71313b78465072224eb954892'
      || sha256(candidate) !== next || guard.toString().split(prior).length !== 2) throw Error('Organizer worker drift');
  return { forward: Buffer.from(guard.toString().replace(prior, next)), rollback: guard };
}
