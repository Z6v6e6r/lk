const levelGroupProductionOrigin = 'https://api.vivacrm.ru';
function levelGroupVivaOrigin() {
  const fixture = env.get('LK_TRAINING_LEVEL_VIVA_FIXTURE_ORIGIN');
  if (env.get('LK_TRAINING_LEVEL_SERVER_WRITER_ENABLED') === 'true') {
    return fixture ? null : levelGroupProductionOrigin;
  }
  return /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(fixture || '') ? fixture : null;
}
const envTenantForLevel = () => trialId(env.get('VIVA_TENANT_KEY'));
function levelGroupWriterReady(tenantKey) {
  return typeof tenantKey === 'string' && /^[A-Za-z0-9_-]+$/.test(tenantKey)
    && env.get('LK_TRAINING_LEVEL_VIVA_TENANT') === tenantKey && levelGroupTypes().length > 0
    && Boolean(levelGroupVivaOrigin());
}
function levelGroupOrdinaryTarget(exercise, exerciseId) {
  const target = levelGroupTarget(exercise, exerciseId);
  // Catalogue types can be shared by trainings, games and tournaments.
  return Boolean(target && levelGroupTypes().includes(target.typeId)
    && levelGroupResolveCategory(exercise) === 'group_training');
}
function levelGroupOrdinaryPolicy() {
  const tenantKey = envTenantForLevel();
  return levelGroupWriterReady(tenantKey)
    ? { tenantKey, vivaOrigin: levelGroupVivaOrigin(), mode: 'off', checkoutMode: 'enabled' }
    : { code: 'LEVEL_GROUP_CHECKOUT_DISABLED' };
}
function levelGroupCheckoutFailure(outcome) {
  const response = trialFinish(outcome.status, outcome.code);
  msg.payload = { message: outcome.message, details: { code: outcome.code }, range: outcome.range ?? null };
  return response;
}
function levelGroupReturnUrls(exercise, authMode) {
  const provider = levelGroupVivaOrigin();
  const origin = provider === levelGroupProductionOrigin ? 'https://padlhub.ru' : provider;
  const date = typeof exercise.timeFrom === 'string' ? exercise.timeFrom.match(/^\d{4}-\d{2}-\d{2}/)?.[0] : null;
  const base = origin + '/group?groupExerciseId=' + encodeURIComponent(exercise.id)
    + (date ? '&date=' + date : '') + '&authMode=' + (authMode === 'legacy' ? 'legacy' : 'viva');
  const successUrl = base + '&groupPaymentSuccess=true';
  const failUrl = base + '&groupPaymentFailed=true';
  return { successUrl, baseRedirectUrl: successUrl, redirectUrl: successUrl, returnUrl: successUrl,
    successRedirectUrl: successUrl, failUrl, failRedirectUrl: failUrl, failureRedirectUrl: failUrl };
}
function levelGroupOffer(row, source) {
  if (!levelGroupRecord(row)) return null;
  const read = keys => keys.map(key => row[key]).find(value => typeof value === 'string' && value.trim())?.trim();
  const id = read(['id', 'productId', 'subscriptionId', 'clientSubscriptionId', 'oneTimeId', 'clientOneTimeId', 'uuid']);
  if (!id) return null;
  const type = read(['productType', 'type'])?.toUpperCase()
    || (source === 'subscription' ? 'SUBSCRIPTION' : 'SERVICE');
  return { id, type, name: read(['name', 'title', 'displayName']) || 'Продукт Viva',
    clientSubscriptionId: read(['clientSubscriptionId']), subscriptionId: read(['subscriptionId']) };
}
function levelGroupSubscriptionFields(row, source) {
  if (source !== 'subscription') return {};
  return {
    ...(row.clientSubscriptionId ? { clientSubscriptionId: row.clientSubscriptionId } : {}),
    ...(row.subscriptionId ? { subscriptionId: row.subscriptionId } : {}),
  };
}
function levelGroupExistingBookingsUrl(ctx) {
  const origin = ctx.levelGroupRebook?.origin ?? levelGroupVivaOrigin();
  return `${origin}/end-user/api/v2/${ctx.tenantKey}/bookings?size=1000`;
}
function levelGroupReadExistingBookings(ctx) {
  return trialHttp(ctx, 'level_group_existing_bookings', levelGroupExistingBookingsUrl(ctx));
}
function levelGroupExistingBookingResult(ctx) {
  const response = msg.payload;
  // Until provider pagination and the old writer are qualified, an incomplete list
  // cannot establish that this player is free to initiate a new checkout.
  const url = levelGroupExistingBookingsUrl(ctx);
  const rebookPage = ctx.levelGroupRebook ? trialHistoryPage(response, 0) : null;
  if (!trialCheckoutHttpVerified() || msg.url !== url
    || (rebookPage && (msg.statusCode !== 200 || !rebookPage.last))
    || !levelGroupRecord(response) || response.last !== true
    || !Array.isArray(response.content) || response.totalElements !== response.content.length
    || response.content.some(row => !levelGroupRecord(row) || !trialId(row.exercise?.id ?? row.exerciseId)
      || (ctx.levelGroupRebook && (!trialOwnerMatches(row, ctx.actorClientId)
        || (row.exercise?.id !== undefined && row.exerciseId !== undefined
          && trialId(row.exercise.id) !== trialId(row.exerciseId)))))) {
    return levelGroupCheckoutFailure(levelGroupUnavailable());
  }
  if (response.content.some(row => trialId(row.exercise?.id ?? row.exerciseId) === ctx.exerciseId)) {
    return trialCheckoutPending();
  }
  return trialHttp(ctx, 'checkout_exercise',
    `${levelGroupVivaOrigin()}/end-user/api/v1/${ctx.tenantKey}/exercises/${encodeURIComponent(ctx.exerciseId)}`);
}
function levelGroupCheckoutCheck(ctx, exercise) {
  if (levelGroupConfig()?.mode === 'off') return trialCheckoutResponse({ range: null, allowed: true });
  return levelGroupCheckoutEvaluate(ctx, exercise, 'check');
}
function levelGroupCheckoutEvaluate(ctx, exercise, resume) {
  const target = levelGroupTarget(exercise, ctx.exerciseId);
  const requestId = ctx.operationId || msg._msgid;
  const output = levelGroupBegin(ctx, target, requestId, resume, (url, payload, headers) => {
    const outputs = trialHttp(ctx, 'level_group_checkout_evaluate', url);
    msg.method = 'POST';
    msg.headers = headers;
    msg.payload = payload;
    delete msg.responseUrl;
    delete msg.statusCode;
    return outputs;
  });
  if (output) return output;
  if (levelGroupMode() !== 'shadow') return levelGroupCheckoutFailure(levelGroupUnavailable());
  levelGroupObserveUnavailable();
  return resume === 'check' ? trialCheckoutResponse({ range: null, allowed: true }) : levelGroupCheckoutInsert(ctx);
}
function levelGroupCheckoutResult(ctx) {
  const read = ctx.levelGroupRead;
  const resume = read?.resume;
  const outcome = levelGroupReadResult(ctx);
  delete ctx.levelGroupRead;
  const shadow = levelGroupCanResumeObservation(read?.mode);
  if (outcome.code && shadow) node.warn({ code: outcome.code, mode: 'shadow' });
  if (outcome.status !== 200 && !shadow) return levelGroupCheckoutFailure(outcome);
  if (resume === 'check') return trialCheckoutResponse({ range: outcome.range ?? null, allowed: true });
  if (resume === 'checkout') {
    ctx.levelGroupAdmission = { typeId: read.typeId, directionId: read.directionId, mode: read.mode,
      decidedAt: new Date().toISOString(), code: outcome.code ?? null };
    return levelGroupCheckoutInsert(ctx);
  }
  return levelGroupCheckoutFailure(levelGroupUnavailable());
}
