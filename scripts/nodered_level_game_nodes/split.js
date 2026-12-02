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
function levelGameCreateTarget(ctx) {
  if (!ctx.levelGameRange || ![ctx.operationId, ctx.verifiedStudioId, ctx.verifiedRoomId].every(levelGameBindingId)
    || !/^\d{4}-\d{2}-\d{2}$/.test(ctx.date || '')
    || ![ctx.fromTime, ctx.toTime].every(time => /^\d{2}:\d{2}(?::00)?$/.test(time || ''))) return null;
  return JSON.stringify([ctx.verifiedStudioId, ctx.verifiedRoomId, ctx.date, ctx.fromTime, ctx.toTime, ctx.levelGameRange.rule]);
}
function levelGameCreateProofFresh(ctx, target) {
  const proof = ctx.levelGameProof;
  const age = Date.now() - proof?.evaluatedAt;
  return target !== null && proof?.resume === 'create' && age >= -1000 && age < 10000
    && proof.tenantId === ctx.levelGameTenant && proof.clientId === ctx.clientId
    && proof.operationId === ctx.operationId && proof.createTarget === target;
}
function levelGameJoinProofFresh(ctx) {
  const proof = ctx.levelGameProof;
  const age = Date.now() - proof?.evaluatedAt;
  return proof?.resume === 'join' && age >= -1000 && age < 10000
    && proof.tenantId === ctx.levelGameTenant && proof.clientId === ctx.clientId && proof.gameId === ctx.gameId
    && proof.revision === ctx.levelGameJoinContext?.revision && proof.operationId === ctx.operationId;
}
function levelGameSplitGate(ctx, resume) {
  const create = resume === 'create';
  const createTarget = create ? levelGameCreateTarget(ctx) : null;
  if (create ? levelGameCreateProofFresh(ctx, createTarget) : levelGameJoinProofFresh(ctx)) return null;
  if (create ? !createTarget : !ctx.levelGameJoinContext) return levelGameSplitFailure();
  const tenantId = readEnv('LK_GAME_LEVEL_VIVA_TENANT');
  const cupOrigin = readEnv('LK_GAME_LEVEL_CUP_ORIGIN');
  const adapterToken = readEnv('LK_GAME_LEVEL_CUP_TOKEN');
  const profileOrigin = readEnv('LK_GAME_LEVEL_VIVA_FIXTURE_ORIGIN');
  ctx.levelGameRequestSequence = (ctx.levelGameRequestSequence ?? 0) + 1;
  const requestId = levelGameBindingId(msg._msgid) ? msg._msgid + ':' + ctx.levelGameRequestSequence : null;
  const activityId = create ? 'split-create:' + ctx.operationId : toStr(ctx.gameId);
  if (!tenantId || tenantId !== ctx.levelGameTenant || !/^Bearer\s+\S+$/i.test(ctx.userAuthHeader || '')
    || !/^[A-Za-z0-9._:-]{1,200}$/.test(requestId || '') || !/^[A-Za-z0-9._:-]{1,200}$/.test(activityId || '')
    || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(cupOrigin || '') || !adapterToken || adapterToken.length < 24
    || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(profileOrigin || '')) {
    return levelGameSplitFailure();
  }
  ctx.levelGameRead = { resume, createTarget, previousStep: ctx.step, tenantId, requestId, activityId, operationId: ctx.operationId,
    action: create ? 'CREATE_GAME' : 'JOIN_GAME',
    profileUrl: `${profileOrigin}/end-user/api/v1/${tenantId}/profile`,
    cupUrl: cupOrigin + '/api/internal/game-eligibility/evaluate',
    rule: ctx.levelGameRange?.rule ?? null, joinContext: ctx.levelGameJoinContext };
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
  if (!read || (read.resume === 'create'
    && (read.createTarget !== levelGameCreateTarget(ctx) || read.operationId !== ctx.operationId
      || read.tenantId !== ctx.levelGameTenant))) return levelGameSplitFailure();
  const response = msg.payload;
  const profileStep = ctx.step === 'level_game_profile';
  const expected = profileStep ? read.profileUrl : read.cupUrl;
  if (msg.error || msg.statusCode !== 200 || (msg.responseUrl !== undefined && msg.responseUrl !== expected)
    || msg.url !== expected || msg.method !== (profileStep ? 'GET' : 'POST')
    || msg.followRedirects !== false || msg.maxRedirects !== 0 || !levelGameRecord(response)) {
    return levelGameSplitFailure();
  }
  if (profileStep) {
    const profile = levelGameRecord(response.data) ? response.data : response;
    const clientId = toStr(profile.id || profile.clientId);
    const phone = normalizePhone(profile.phone || profile.phoneNumber);
    if (!clientId || !phone || (ctx.clientId && ctx.clientId !== clientId) || normalizePhone(ctx.clientPhone) !== phone) {
      msg.statusCode = 403;
      msg.headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
      msg.payload = { error: 'Профиль Viva не соответствует участнику.', details: { code: 'LEVEL_PLAYER_IDENTITY_UNVERIFIED' } };
      return [null, msg, null];
    }
    ctx.clientId = clientId;
    const token = readEnv('LK_GAME_LEVEL_CUP_TOKEN');
    if (!token || token.length < 24) return levelGameSplitFailure();
    const gameContext = read.resume === 'create'
      ? { revision: read.operationId, organizerClientId: clientId, anchor: null, individualRuleState: 'RESOLVED' }
      : read.joinContext;
    if (!gameContext) return levelGameSplitFailure();
    const request = { tenantId: read.tenantId, activityId: read.activityId, action: read.action, requestId: read.requestId,
      clientId, phone, minLevel: read.rule?.minLevel ?? null, maxLevel: read.rule?.maxLevel ?? null,
      policyContract: levelGamePolicyContract, gameContext };
    read.request = request;
    read.startedAt = Date.now();
    return levelGameSplitHttp(ctx, 'level_game_evaluate', 'POST', read.cupUrl,
      { 'Content-Type': 'application/json', 'x-cup-game-eligibility-token': token }, request);
  }
  delete ctx.levelGameRead;
  if (!read.request || (read.resume === 'create' && read.request.clientId !== ctx.clientId)) return levelGameSplitFailure();
  const code = {
    OUT_OF_RANGE: 'LEVEL_NOT_ALLOWED',
    LEVEL_UNKNOWN: 'PLAYER_LEVEL_REQUIRED',
    LEVEL_IDENTITY_CONFLICT: 'LEVEL_IDENTITY_CONFLICT',
  }[response.code];
  const verdict = levelGameD04Result(response, read.request, read.startedAt, Date.now());
  if (!verdict) return levelGameSplitFailure();
  if (!verdict.allow) return levelGameSplitFailure(code);
  if (verdict.code) node.warn({ code: verdict.code, mode: 'shadow' });
  ctx.levelGameProof = { resume: read.resume, evaluatedAt: Date.parse(response.evaluatedAt),
    tenantId: read.tenantId, clientId: read.request.clientId, operationId: read.operationId,
    ...(read.resume === 'create' ? { createTarget: read.createTarget }
      : { gameId: read.activityId, revision: read.request.gameContext.revision }) };
  if (read.resume !== 'create') return buildBookingRequest(ctx);
  ctx.step = read.previousStep;
  return continueSplitAfterVerifiedPrice(ctx);
}
