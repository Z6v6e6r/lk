function levelGameSplitFailure(code = 'PARTICIPATION_LEVEL_UNAVAILABLE') {
  msg.statusCode = ['LEVEL_NOT_ALLOWED', 'PLAYER_LEVEL_REQUIRED', 'LEVEL_IDENTITY_CONFLICT'].includes(code) ? 409 : 503;
  msg.headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  const message = {
    LEVEL_NOT_ALLOWED: 'Ваш уровень вне диапазона этой игры.',
    PLAYER_LEVEL_REQUIRED: 'Для участия нужен подтверждённый уровень.',
    LEVEL_IDENTITY_CONFLICT: 'Не удалось подтвердить уровень вашего профиля.',
    PARTICIPATION_LEVEL_UNAVAILABLE: 'Не удалось проверить допуск к игре. Повторите попытку позже.',
  }[code];
  msg.payload = { error: message, details: { code } };
  return [null, msg, null];
}
function levelGameSplitUnavailable(ctx, resume, mode) {
  if (mode !== 'shadow') return levelGameSplitFailure();
  node.warn({ code: 'PARTICIPATION_LEVEL_UNAVAILABLE', mode: 'shadow' });
  return levelGameSplitResume(ctx, resume);
}
function levelGameSplitResume(ctx, resume) {
  ctx.levelGameProof = { resume, mode: levelGameMode(), evaluatedAt: Date.now() };
  return resume === 'create' ? continueSplitAfterVerifiedPrice(ctx) : buildBookingRequest(ctx);
}
function levelGameSplitGate(ctx, resume) {
  const mode = levelGameMode();
  if (mode === 'off') return null;
  const proof = ctx.levelGameProof;
  if (proof?.mode === mode && proof.resume === resume && Date.now() - proof.evaluatedAt < 10000) return null;
  if (mode === 'invalid' || !ctx.levelGameRange) return levelGameSplitUnavailable(ctx, resume, mode);
  if (!ctx.levelGameRange.rule) return null;
  const tenantId = readEnv('LK_GAME_LEVEL_VIVA_TENANT');
  const cupOrigin = readEnv('LK_GAME_LEVEL_CUP_ORIGIN');
  const adapterToken = readEnv('LK_GAME_LEVEL_CUP_TOKEN');
  const profileOrigin = readEnv('LK_GAME_LEVEL_VIVA_FIXTURE_ORIGIN');
  const requestId = toStr(ctx.operationId);
  const activityId = resume === 'create' ? requestId : toStr(ctx.gameId);
  if (!tenantId || tenantId !== ctx.levelGameTenant || !/^Bearer\s+\S+$/i.test(ctx.userAuthHeader || '')
    || !/^[A-Za-z0-9._:-]{1,200}$/.test(requestId || '') || !/^[A-Za-z0-9._:-]{1,200}$/.test(activityId || '')
    || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(cupOrigin || '') || !adapterToken || adapterToken.length < 24
    || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(profileOrigin || '')) {
    return levelGameSplitUnavailable(ctx, resume, mode);
  }
  ctx.levelGameRead = { resume, mode, tenantId, requestId, activityId,
    action: resume === 'create' ? 'CREATE_GAME' : 'JOIN_GAME',
    profileUrl: `${profileOrigin}/end-user/api/v1/${tenantId}/profile`,
    cupUrl: cupOrigin + '/api/internal/game-eligibility/evaluate',
    rule: ctx.levelGameRange.rule };
  return levelGameSplitHttp(ctx, 'level_game_profile', 'GET', ctx.levelGameRead.profileUrl, { Authorization: ctx.userAuthHeader });
}
function levelGameSplitHttp(ctx, step, method, url, headers, payload) {
  ctx.step = step;
  msg.method = method;
  msg.url = url;
  msg.headers = headers;
  msg.payload = payload;
  msg.requestTimeout = 5000;
  msg.followRedirects = false;
  msg.maxRedirects = 0;
  delete msg.error;
  delete msg.responseUrl;
  delete msg.statusCode;
  return [msg, null, null];
}
function levelGameSplitRead(ctx) {
  const read = ctx.levelGameRead;
  if (!read || levelGameMode() !== read.mode) return levelGameSplitFailure();
  const response = msg.payload;
  const profileStep = ctx.step === 'level_game_profile';
  const expected = profileStep ? read.profileUrl : read.cupUrl;
  if (msg.error || msg.statusCode !== 200 || (msg.responseUrl !== undefined && msg.responseUrl !== expected)
    || msg.url !== expected || msg.method !== (profileStep ? 'GET' : 'POST')
    || msg.followRedirects !== false || msg.maxRedirects !== 0 || !levelGameRecord(response)) {
    return levelGameSplitUnavailable(ctx, read.resume, read.mode);
  }
  if (profileStep) {
    const profile = levelGameRecord(response.data) ? response.data : response;
    const clientId = toStr(profile.id || profile.clientId);
    const phone = normalizePhone(profile.phone || profile.phoneNumber);
    if (!clientId || !phone || (ctx.clientId && ctx.clientId !== clientId) || normalizePhone(ctx.clientPhone) !== phone) {
      if (read.mode === 'shadow') return levelGameSplitUnavailable(ctx, read.resume, read.mode);
      msg.statusCode = 403;
      msg.headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
      msg.payload = { error: 'Профиль Viva не соответствует участнику.', details: { code: 'LEVEL_PLAYER_IDENTITY_UNVERIFIED' } };
      return [null, msg, null];
    }
    ctx.clientId = clientId;
    const token = readEnv('LK_GAME_LEVEL_CUP_TOKEN');
    if (!token || token.length < 24) return levelGameSplitUnavailable(ctx, read.resume, read.mode);
    return levelGameSplitHttp(ctx, 'level_game_evaluate', 'POST', read.cupUrl,
      { 'Content-Type': 'application/json', 'x-cup-game-eligibility-token': token },
      { tenantId: read.tenantId, activityId: read.activityId, action: read.action, requestId: read.requestId,
        clientId, phone, minLevel: read.rule.minLevel, maxLevel: read.rule.maxLevel });
  }
  delete ctx.levelGameRead;
  if (response.schemaVersion !== 1 || response.action !== read.action || response.activityId !== read.activityId
    || response.requestId !== read.requestId || response.tenantId !== read.tenantId
    || response.rule?.minLevel !== read.rule.minLevel || response.rule?.maxLevel !== read.rule.maxLevel
    || response.enforced !== (read.mode === 'enforce') || response.shadow !== (read.mode === 'shadow')) {
    return levelGameSplitUnavailable(ctx, read.resume, read.mode);
  }
  if (response.decision === 'ALLOW' && response.code === 'ELIGIBLE' && response.retryable === false) {
    return levelGameSplitResume(ctx, read.resume);
  }
  const code = {
    OUT_OF_RANGE: 'LEVEL_NOT_ALLOWED',
    LEVEL_UNKNOWN: 'PLAYER_LEVEL_REQUIRED',
    LEVEL_IDENTITY_CONFLICT: 'LEVEL_IDENTITY_CONFLICT',
  }[response.code];
  if (response.decision !== 'DENY' || typeof code !== 'string' || response.retryable !== false) {
    return levelGameSplitUnavailable(ctx, read.resume, read.mode);
  }
  if (read.mode === 'enforce') return levelGameSplitFailure(code);
  node.warn({ code, mode: 'shadow' });
  return levelGameSplitResume(ctx, read.resume);
}
