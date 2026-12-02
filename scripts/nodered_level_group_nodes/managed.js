function levelGroupManagedFailure(ctx, outcome = levelGroupUnavailable()) {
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
  return target && proof && config && proof.typeId === target.typeId && proof.directionId === target.directionId
    && proof.tenantKey === ctx.tenantKey && proof.actorClientId === ctx.actorClientId
    && proof.exerciseId === ctx.exerciseId && proof.operationId === ctx.operationId
    && proof.mode === config.mode && proof.url === config.url && Date.now() - proof.readAt < maxAge;
}
function levelGroupPrivateReadAllowed(ctx) {
  const read = ctx.levelGroupRead;
  const config = levelGroupConfig();
  return ctx.step === 'level_group_managed_evaluate' && read?.resume === 'managed' && config?.url === read.url
    && msg.method === 'POST' && msg.url === read.url
    && msg.headers?.['x-cup-training-eligibility-token'] === config.token && !msg.headers?.Authorization
    && msg.followRedirects === false && msg.maxRedirects === 0
    && msg.payload?.clientId === ctx.actorClientId && msg.payload?.vivaTypeId === read.typeId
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
  if (ctx.step === 'booking_create') {
    // Preaccept already established the attempt. A later inconclusive check must
    // not turn a pending operation into a new attempt or a terminal level denial.
    return !outsideTraining && levelGroupProofMatches(ctx, target, ctx.levelGroupDispatch, config, 30000) ? null
      : finishPending(ctx, "Требуется сверка возможности отправки брони", { code: 'PARTICIPATION_LEVEL_UNAVAILABLE' });
  }
  if (outsideTraining) return levelGroupManagedFailure(ctx);
  if (levelGroupProofMatches(ctx, target, ctx.levelGroupProof, config, 10000)) {
    if (ctx.step === 'operation_preaccept') ctx.levelGroupDispatch = { ...ctx.levelGroupProof, readAt: Date.now() };
    return null;
  }
  if (target && (!config || config.tenantKey !== ctx.tenantKey)) return levelGroupManagedFailure(ctx);

  ctx.levelGroupSavedEffect = { index, step: ctx.step,
    fields: Object.fromEntries(['payload', 'headers', 'url', 'method', 'statusCode', 'error', 'responseUrl',
      'followRedirects', 'maxRedirects', 'requestTimeout'].map(key => [key, value[key]])) };
  if (!target) {
    return prepareUserGet(ctx, 'level_group_managed_target',
      `/end-user/api/v1/${ctx.tenantKey}/exercises/${encodeURIComponent(ctx.exerciseId)}`);
  }
  return levelGroupManagedEvaluate(ctx, target);
}
function levelGroupManagedEvaluate(ctx, target) {
  return levelGroupBegin(ctx, target, ctx.operationId, 'managed', (url, payload, headers) =>
    prepareManagedHttp(ctx, 'level_group_managed_evaluate', 'POST', url, payload, headers))
    || levelGroupManagedFailure(ctx);
}
function levelGroupManagedResume(ctx) {
  const saved = ctx.levelGroupSavedEffect;
  if (!saved) return levelGroupManagedFailure(ctx);
  delete ctx.levelGroupSavedEffect;
  ctx.step = saved.step;
  Object.assign(msg, saved.fields);
  return emit(saved.index);
}
function levelGroupManagedContinue(ctx) {
  if (ctx.step === 'level_group_managed_target') {
    const target = levelGroupManagedCapture(ctx);
    const config = levelGroupConfig();
    if (!target) return levelGroupManagedFailure(ctx);
    ctx.levelGroupTarget = target;
    if (levelGroupOtherCategory(target)) {
      return ctx.category === 'group_training' ? levelGroupManagedFailure(ctx) : levelGroupManagedResume(ctx);
    }
    if (!config || config.mode === 'off' || config.tenantKey !== ctx.tenantKey) return levelGroupManagedFailure(ctx);
    return levelGroupManagedEvaluate(ctx, target);
  }
  if (ctx.step === 'level_group_managed_evaluate') {
    const outcome = levelGroupReadResult(ctx);
    const read = ctx.levelGroupRead;
    delete ctx.levelGroupRead;
    if (outcome.code && read?.mode === 'shadow') node.warn({ code: outcome.code, mode: 'shadow' });
    if (read?.resume !== 'managed' || (outcome.status !== 200 && read.mode !== 'shadow')) {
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
  if (ctx.action === 'book' && levelGroupConfig()?.mode !== 'off'
    && ['exercise', 'exercise_recheck'].includes(ctx.step)) ctx.levelGroupTarget = levelGroupManagedCapture(ctx);
  return null;
}
