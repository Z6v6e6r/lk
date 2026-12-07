function levelGroupManagedFailure(ctx, outcome = levelGroupUnavailable()) {
  const saved = ctx.levelGroupSavedEffect;
  if (outcome.status === 409 && saved?.index === OUTPUT_MONGO_INSERT && saved.step === 'operation_insert'
    && ctx.caller === 'http' && ctx.category === 'group_training' && !ctx.trainingRegistration && !ctx.lk1Rejoin
    && !ctx.managedEntitlementOperationId && !ctx.precreatedEntitlementReserved
    && !ctx.lk1?.bookingAttemptedAt && !ctx.lk1?.transactionAttemptedAt) {
    // No operation was inserted. The transient quote must not turn a refusal
    // into the owner's 202 response for an operation that needs reconciliation.
    delete ctx.lk1;
  }
  delete ctx.levelGroupSavedEffect;
  delete ctx.levelGroupRead;
  return finishError(ctx, outcome.status, outcome.message, { code: outcome.code, range: outcome.range ?? null });
}
function levelGroupManagedCapture(ctx) {
  const expected = `https://api.vivacrm.ru/end-user/api/v1/${ctx.tenantKey}/exercises/${encodeURIComponent(ctx.exerciseId)}`;
  if (msg.error || !isHttpOk(msg.statusCode) || msg.method !== 'GET' || msg.url !== expected
    || (msg.responseUrl !== undefined && msg.responseUrl !== expected)
    || msg.followRedirects !== false || msg.maxRedirects !== 0) return null;
  const exercise = unwrapRecord(msg.payload);
  const target = levelGroupTarget(exercise, ctx.exerciseId);
  return target && { ...target, category: resolveCategory(exercise) };
}
function levelGroupOtherCategory(target) {
  return target && ['open_game', 'tournament', 'court_rental'].includes(target.category);
}
function levelGroupPreacceptedCategoryChange(ctx, nextCategory) {
  if (levelGroupMode() === 'shadow') return null;
  const dispatch = ctx.levelGroupDispatch;
  if (ctx.action !== 'book' || ctx.category !== 'group_training' || nextCategory === ctx.category
    || !dispatch || dispatch.exerciseId !== ctx.exerciseId || dispatch.operationId !== ctx.operationId
    || dispatch.tenantKey !== ctx.tenantKey || dispatch.actorClientId !== ctx.actorClientId) return null;
  const target = levelGroupManagedCapture(ctx);
  if (target?.category !== nextCategory || !levelGroupOtherCategory(target)) return null;
  return finishPending(ctx, 'Категория занятия изменилась после резерва. Требуется сверка исходной операции', {
    code: 'SUBSCRIPTION_ELIGIBILITY_CHANGED_BEFORE_WRITE',
  });
}
function levelGroupProofMatches(ctx, target, proof, config, maxAge) {
  return target && config && proof?.schemaVersion === levelGroupDirectionContract
    && proof.typeId === target.typeId && proof.directionId === target.directionId
    && proof.tenantKey === ctx.tenantKey && proof.actorClientId === ctx.actorClientId
    && proof.exerciseId === ctx.exerciseId && proof.operationId === ctx.operationId
    && proof.mode === config.mode && proof.url === config.url && Date.now() - proof.readAt < maxAge;
}
function levelGroupPrivateReadAllowed(ctx) {
  const read = ctx.levelGroupRead;
  const config = levelGroupConfig();
  return ctx.step === 'level_group_managed_evaluate' && read?.resume === 'managed'
    && read.schemaVersion === levelGroupDirectionContract && config?.url === read.url
    && msg.method === 'POST' && msg.url === read.url
    && msg.headers?.['x-cup-training-eligibility-token'] === config.token && !msg.headers?.Authorization
    && msg.followRedirects === false && msg.maxRedirects === 0
    && msg.payload?.clientId === ctx.actorClientId && msg.payload?.vivaTypeId === read.typeId
    && msg.payload?.targetScope === 'DIRECTION' && msg.payload?.directionId === read.directionId
    && msg.payload?.requestId === read.requestId;
}
const levelGroupOperationUpdates = ['operation_reclaim', 'lk1_ingress_reclaim', 'operation_preaccept',
  'lk1_daily_visit_retry_saved'];
const levelGroupVisitUpdates = ['lk1_daily_visit_claim', 'lk1_daily_visit_takeover'];
function levelGroupManagedEffect(index, value) {
  const ctx = value._subscriptionBooking;
  if (!ctx || ctx.action !== 'book' || !ctx.exerciseId || ctx.exerciseId.startsWith('preflight:')) return null;
  const newEffect = index === OUTPUT_MONGO_INSERT && ctx.step === 'operation_insert'
    || index === OUTPUT_MONGO_UPDATE && (levelGroupOperationUpdates.includes(ctx.step)
      || levelGroupVisitUpdates.includes(ctx.step))
    || index === OUTPUT_HTTP && ctx.step === 'booking_create';
  if (!newEffect) return null;
  const config = levelGroupConfig();
  if (config?.mode === 'off') return null;
  const target = ctx.levelGroupTarget;
  const outsideTraining = levelGroupOtherCategory(target);
  if (outsideTraining && ctx.category !== 'group_training') return null;
  const shadow = levelGroupMode() === 'shadow';
  if (ctx.step === 'booking_create') {
    if (shadow) return null;
    // Preaccept already established the attempt. A later inconclusive check must
    // not turn a pending operation into a new attempt or a terminal level denial.
    if (outsideTraining || !levelGroupProofMatches(ctx, target, ctx.levelGroupDispatch, config, 30000)) {
      return levelGroupManagedDispatchPending(ctx);
    }
    if (ctx.caller !== 'http' || ctx.trainingRegistration || ctx.lk1?.target?.category !== 'GROUP_TRAINING'
      || levelGroupProofMatches(ctx, target, ctx.levelGroupDispatchApproval, config, 10000)) return null;
    levelGroupManagedSaveEffect(ctx, index, value);
    return levelGroupManagedEvaluate(ctx, target, 'dispatch');
  }
  if (outsideTraining || (target && (!config || config.tenantKey !== ctx.tenantKey))) {
    if (!shadow) return levelGroupManagedFailure(ctx);
    levelGroupObserveUnavailable();
    return null;
  }
  if (levelGroupProofMatches(ctx, target, ctx.levelGroupProof, config, 10000)) {
    if (ctx.step === 'operation_preaccept') ctx.levelGroupDispatch = { ...ctx.levelGroupProof, readAt: Date.now() };
    return null;
  }
  levelGroupManagedSaveEffect(ctx, index, value);
  if (!target) {
    return prepareUserGet(ctx, 'level_group_managed_target',
      `/end-user/api/v1/${ctx.tenantKey}/exercises/${encodeURIComponent(ctx.exerciseId)}`);
  }
  return levelGroupManagedEvaluate(ctx, target);
}
function levelGroupManagedSaveEffect(ctx, index, value) {
  ctx.levelGroupSavedEffect = { index, step: ctx.step, mode: levelGroupMode(),
    fields: Object.fromEntries(['payload', 'headers', 'url', 'method', 'statusCode', 'error', 'responseUrl',
      'followRedirects', 'maxRedirects', 'requestTimeout'].map(key => [key, value[key]])) };
}
function levelGroupManagedDispatchPending(ctx) {
  delete ctx.levelGroupSavedEffect;
  delete ctx.levelGroupRead;
  return finishPending(ctx, "Требуется сверка возможности отправки брони", { code: 'PARTICIPATION_LEVEL_UNAVAILABLE' });
}
function levelGroupManagedEvaluate(ctx, target, resume = 'managed') {
  const dispatch = resume === 'dispatch';
  const requestId = dispatch
    ? (typeof msg._msgid === 'string' && /^[A-Za-z0-9._:-]{1,71}$/.test(msg._msgid) ? 'dispatch:' + msg._msgid : null)
    : ctx.operationId;
  const output = levelGroupBegin(ctx, target, requestId, resume, (url, payload, headers) => {
    if (dispatch) ctx.levelGroupRead.startedAt = Date.now();
    return prepareManagedHttp(ctx, 'level_group_managed_evaluate', 'POST', url, payload, headers);
  });
  if (output) return output;
  return levelGroupManagedUnavailable(ctx, resume);
}
function levelGroupManagedUnavailable(ctx, resume) {
  if (levelGroupCanResumeObservation(ctx.levelGroupSavedEffect?.mode)) {
    levelGroupObserveUnavailable();
    return levelGroupManagedResume(ctx, true);
  }
  return resume === 'dispatch' ? levelGroupManagedDispatchPending(ctx) : levelGroupManagedFailure(ctx);
}
function levelGroupManagedResume(ctx, levelObserved = false) {
  const saved = ctx.levelGroupSavedEffect;
  if (!saved) return levelGroupManagedFailure(ctx);
  delete ctx.levelGroupSavedEffect;
  ctx.step = saved.step;
  Object.assign(msg, saved.fields);
  return emit(saved.index, msg, levelObserved);
}
function levelGroupManagedContinue(ctx) {
  if (ctx.step === 'level_group_managed_target') {
    const target = levelGroupManagedCapture(ctx);
    const config = levelGroupConfig();
    if (!target) return levelGroupManagedUnavailable(ctx);
    ctx.levelGroupTarget = target;
    if (levelGroupOtherCategory(target)) {
      return ctx.category === 'group_training' ? levelGroupManagedUnavailable(ctx) : levelGroupManagedResume(ctx);
    }
    if (!config || config.mode === 'off' || config.tenantKey !== ctx.tenantKey) return levelGroupManagedUnavailable(ctx);
    return levelGroupManagedEvaluate(ctx, target);
  }
  if (ctx.step === 'level_group_managed_evaluate') {
    const outcome = levelGroupReadResult(ctx);
    const read = ctx.levelGroupRead;
    delete ctx.levelGroupRead;
    const shadow = levelGroupCanResumeObservation(read?.mode);
    if (outcome.code && shadow) node.warn({ code: outcome.code, mode: 'shadow' });
    if (read?.resume === 'dispatch') {
      const stamp = msg.payload?.evaluatedAt;
      const evaluatedAt = typeof stamp === 'string' ? Date.parse(stamp) : NaN;
      const age = Date.now() - evaluatedAt;
      if (!shadow && (outcome.status !== 200 || evaluatedAt < read.startedAt - 1000
        || !(age >= -1000 && age < 10000))) return levelGroupManagedDispatchPending(ctx);
      ctx.levelGroupDispatchApproval = { ...read, operationId: ctx.operationId, readAt: Date.now() };
      return levelGroupManagedResume(ctx);
    }
    if (read?.resume !== 'managed' || (outcome.status !== 200 && !shadow)) {
      return levelGroupManagedFailure(ctx, outcome.status === 200 ? levelGroupUnavailable() : outcome);
    }
    const saved = ctx.levelGroupSavedEffect;
    const evidence = { typeId: read.typeId, directionId: read.directionId, mode: read.mode,
      decidedAt: new Date().toISOString(), code: outcome.code ?? null };
    if (saved?.index === OUTPUT_MONGO_INSERT) {
      const row = Array.isArray(saved.fields.payload) ? saved.fields.payload[0] : saved.fields.payload;
      row.levelAdmission = evidence;
    }
    if (saved?.index === OUTPUT_MONGO_UPDATE && levelGroupOperationUpdates.includes(saved.step)
      && saved.fields.payload?.[1]?.$set) {
      saved.fields.payload[1].$set.levelAdmission = evidence;
    }
    ctx.levelGroupProof = { ...read, operationId: ctx.operationId, readAt: Date.now() };
    return levelGroupManagedResume(ctx);
  }
  return null;
}
function levelGroupManagedObserveTarget(ctx) {
  // The owner reuses the exercise step after some tariff/ownership reads. Only
  // the original incoming provider response can establish or invalidate its target.
  if (ctx?.action === 'book' && levelGroupConfig()?.mode !== 'off'
    && ['exercise', 'exercise_recheck'].includes(ctx.step)) ctx.levelGroupTarget = levelGroupManagedCapture(ctx);
}
