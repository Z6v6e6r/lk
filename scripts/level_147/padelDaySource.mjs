// Adapt only the exact, pinned TRAINING-PD parent. Keep the existing group
// writer's product lookup, DIRECTION read, journal insert and Viva readback.
export function bindPadelDay(nodes, once, stop) {
  function patch(id, anchor, next) {
    const node = nodes.get(id);
    node.func = once(node.func, anchor, next);
  }
  const router = 'lk_level_group_local_v1_router';
  const prepare = 'pd5245_guard_prepare';
  const exercise = 'pd5245_exercise_resolve';
  const reject = "return respond(409, 'Запись временно недоступна');";
  patch(prepare, 'if (!authHeader.toLowerCase()', (`if (body.checkoutOwner !== 'LK1_GROUP_V1'
    || env.get('LK_TRAINING_LEVEL_MODE') !== 'enforce'
    || env.get('LK_TRAINING_LEVEL_SERVER_WRITER_ENABLED') !== 'true'
    || typeof global.get('padelDayPaymentV1') !== 'function'
    || typeof global.get('padelDayClaimV1') !== 'function'
    || typeof global.get('padelDayOriginalMutationV1') !== 'function') ${reject}`) + '\nif (!authHeader.toLowerCase()');
  patch('pd5245_profile_resolve', 'msg.padelDay = { ...context, clientId };', `
  let original;
  if (msg._levelPadelDayActor?.clientId === clientId) {
    try {
      original = await global.get('padelDayResumeV1')({ tenant: context.tenantKey, clientId,
        exerciseId: context.exerciseId, eventDate: context.eventDate });
    } catch { original = undefined; }
  }
  if (original !== null || ${stop}) {
    msg.statusCode = original ? 200 : 409;
    msg.headers = { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' };
    msg.payload = original || { ok: false, code: 'PADEL_DAY_ORIGINAL_HOLD' };
    delete msg._levelPadelDayActor;
    delete msg.padelDay;
    return [null, msg];
  }
  msg.padelDay = { ...context, clientId };`);
  // No expiry-based takeover, even for an old payment still marked pending.
  const source = nodes.get(exercise).func;
  const start = source.indexOf('msg.query = {');
  const end = source.indexOf('msg.payload = {\n  $set:', start);
  if (start < 0 || end < 0) throw Error('PADEL_DAY_LOCK_DRIFT');
  patch(exercise, source.slice(start, end), `msg.query = { _id: lockId, status: "RELEASED", dispatch: "CLOSED",
  checkoutOwner: "LK1_GROUP_V1", idempotencyKey: { $ne: context.idempotencyKey } };
`);
  patch(exercise, '    status: "LOCKED",', '    status: "LOCKED", checkoutOwner: "LK1_GROUP_V1", dispatch: "OPEN",');
  patch('pd5245_lock_response', 'guardId: context.guardId,', 'guardId: context.guardId, checkoutOwner: "LK1_GROUP_V1",');
  patch(router, "&& levelGroupResolveCategory(exercise) === 'group_training'", `&& (target.directionId === 5245
      ? target.typeId === 1279 : levelGroupResolveCategory(exercise) === 'group_training')`);
  patch(router, "  ctx.offerBinding = trialCheckoutOfferBinding(product);", `  if (ctx.padelDayGuardId) {
    const price = offered.filter(row => row?.id === ctx.productId);
    if (price.length !== 1 || !Number.isSafeInteger(price[0].cost) || price[0].cost <= 0
      || price[0].cost !== ctx.padelDayAmount) return trialFinish(409, 'PADEL_DAY_PRICE_CHANGED');
  }
  ctx.offerBinding = trialCheckoutOfferBinding(product);`);
  patch(router, "  return trialCheckoutResponse({ ...msg.payload, id: ctx.transactionId });", `  if (ctx.padelDayGuardId) {
    try {
      const payment = await global.get('padelDayPaymentV1')({ clientId: ctx.actorClientId, exerciseId: ctx.exerciseId,
        guardId: ctx.padelDayGuardId, idempotencyKey: ctx.operationId, transactionId: ctx.transactionId, tx: msg.payload });
      return payment ? trialCheckoutResponse(payment) : trialCheckoutPending();
    } catch { return trialCheckoutPending(); }
  }
  return trialCheckoutResponse({ ...msg.payload, id: ctx.transactionId });`);
  patch(router, "  ctx.step = 'checkout_post';", `  if (ctx.padelDayGuardId && (${stop} || levelGroupMode() !== 'enforce'
    || ctx.levelGroupAdmission?.directionId !== 5245)) return trialCheckoutPending();
  ctx.step = 'checkout_post';`);
  patch(router, "'returnAuthMode'].includes(key)", "'returnAuthMode', 'padelDayGuardId', 'padelDayRecovery', 'padelDayAmount'].includes(key)");
  patch(router, "const ctx = { caller: 'trial_checkout', action,", `if (body.padelDayRecovery !== undefined && (typeof body.padelDayRecovery !== 'boolean'
    || !body.padelDayGuardId)) return trialFinish(400, 'PADEL_DAY_REQUEST_INVALID');
  if (body.padelDayGuardId !== undefined && (action !== 'checkout'
    || typeof body.padelDayGuardId !== 'string' || !/^[A-Za-z0-9._:-]{1,180}$/.test(body.padelDayGuardId)
    || body.source !== 'one-time' || body.promoCode)) return trialFinish(400, 'PADEL_DAY_REQUEST_INVALID');
  const ctx = { caller: 'trial_checkout', padelDayGuardId: body.padelDayGuardId, padelDayRecovery: body.padelDayRecovery, padelDayAmount: body.padelDayAmount, action,`);
  patch(router, '    const rebook = levelGroupReplayOrRebook(ctx, saved);', `    if ((ctx.padelDayGuardId || saved.padelDayGuardId)
      && (saved.padelDayGuardId !== ctx.padelDayGuardId || saved.operationId !== ctx.operationId))
      return trialCheckoutPending();
    const rebook = levelGroupReplayOrRebook(ctx, saved);`);
  patch(router, '  if (ctx.levelGroupRebook) return trialCheckoutPending();',
    '  if (ctx.padelDayRecovery || ctx.levelGroupRebook) return trialCheckoutPending();');
  patch(router, 'function levelGroupCheckoutInsert(ctx) {', `async function levelGroupCheckoutInsert(ctx) {
  const target = levelGroupTarget(ctx.exercise, ctx.exerciseId);
  if (ctx.padelDayGuardId || target?.directionId === 5245 || ctx.levelGroupAdmission?.directionId === 5245) {
    const admission = ctx.levelGroupAdmission;
    if (${stop} || ctx.padelDayRecovery || !ctx.padelDayGuardId || ctx.levelGroupRebook || target?.typeId !== 1279 || target.directionId !== 5245
      || admission?.typeId !== 1279 || admission.directionId !== 5245 || admission.mode !== 'enforce'
      || levelGroupMode() !== 'enforce') return trialFinish(409, 'PADEL_DAY_GUARD_REQUIRED');
    try {
      const claimed = await global.get('padelDayClaimV1')({ tenant: ctx.tenantKey, clientId: ctx.actorClientId,
        exerciseId: ctx.exerciseId, eventDate: ctx.exercise.timeFrom.slice(0, 10), guardId: ctx.padelDayGuardId,
        idempotencyKey: ctx.operationId, targetKey: ctx.targetKey, productId: ctx.productId, amountMinor: ctx.padelDayAmount });
      if (claimed !== true) return trialCheckoutPending();
    } catch { return trialCheckoutPending(); }
  }`);
  patch(router, "state: 'ATTEMPTING', ...(ctx.levelGroupAdmission", `state: 'ATTEMPTING',
    ...(ctx.padelDayGuardId ? { padelDayGuardId: ctx.padelDayGuardId } : {}), ...(ctx.levelGroupAdmission`);
}
