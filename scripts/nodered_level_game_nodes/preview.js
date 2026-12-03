function previewReply(status, payload) {
  delete msg._levelGamePreview;
  delete msg.error;
  delete msg.cookies;
  delete msg.responseCookies;
  msg.statusCode = status;
  msg.headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff' };
  msg.payload = JSON.stringify(payload);
  return [null, null, msg];
}

const previewUnavailable = () => previewReply(503, { code: 'PARTICIPATION_LEVEL_UNAVAILABLE', retryable: true });
const previewNotFound = () => previewReply(404, { code: 'GAME_NOT_FOUND' });
const previewUnauthorized = () => previewReply(401, { code: 'GAME_AUTH_REQUIRED' });
function previewHttp(ctx, step, method, url, headers, payload) {
  ctx.step = step;
  ctx.expectedUrl = url;
  msg.method = method;
  msg.url = url;
  msg.headers = headers;
  msg.payload = payload;
  msg.followRedirects = false;
  msg.requestTimeout = 4000;
  delete msg.statusCode;
  delete msg.responseUrl;
  delete msg.cookies;
  delete msg.responseCookies;
  delete msg.error;
  return [msg, null, null];
}

function previewHttpMatches(ctx, method) {
  return !msg.error && msg.method === method && msg.url === ctx.expectedUrl
    && (msg.responseUrl === undefined || msg.responseUrl === ctx.expectedUrl);
}

function previewEvaluate(ctx) {
  const token = env.get('LK_GAME_LEVEL_CUP_TOKEN');
  ctx.request = {
    requestId: msg._msgid, tenantId: ctx.tenantId, activityId: ctx.gameId, action: 'JOIN_GAME',
    policyContract: levelGamePolicyContract, clientId: ctx.actor.clientId, phone: ctx.actor.phone,
    minLevel: ctx.rule?.minLevel ?? null, maxLevel: ctx.rule?.maxLevel ?? null, gameContext: ctx.context,
  };
  if (ctx.verifiedInvitation) {
    ctx.request.admissionContext = levelGamePersonalInviteProof(previewCrypto, token, ctx.request, ctx.invitationId);
  }
  ctx.startedAt = Date.now();
  delete ctx.actor;
  return previewHttp(ctx, 'evaluate', 'POST', ctx.cupUrl,
    { 'Content-Type': 'application/json', 'x-cup-game-eligibility-token': token }, ctx.request);
}

function previewResult(ctx, result, invitationAllowed = false) {
  const reason = ['GAME_CONTEXT_UNRESOLVED', 'GAME_RANGE_UNRESOLVED'].includes(result.reason)
    ? result.reason : null;
  const unavailable = result.code === 'SOURCE_UNAVAILABLE';
  return previewReply(unavailable && result.mode === 'ENFORCE' ? 503 : 200, {
    gameId: ctx.gameId,
    eligibility: {
      previewOnly: true, mode: result.mode, policyRevision: result.policyRevision, gameContextRevision: ctx.context.revision,
      effectiveRange: result.effectiveRange === null ? null : {
        minLevel: result.effectiveRange.minLevel, maxLevel: result.effectiveRange.maxLevel,
      },
      decision: unavailable && result.mode === 'ENFORCE' ? 'UNAVAILABLE' : invitationAllowed ? 'ALLOW' : result.decision,
      blocksByLevel: !invitationAllowed && result.mode === 'ENFORCE' && result.decision === 'DENY',
      code: invitationAllowed ? 'PERSONAL_INVITE_BYPASS' : result.code,
      reason, retryable: result.retryable, evaluatedAt: result.evaluatedAt,
    },
  });
}

const ctx = msg._levelGamePreview;
if (!ctx) {
  const bearer = msg.req?.headers?.authorization;
  if (typeof bearer !== 'string' || !/^Bearer [A-Za-z0-9._~+\/=-]{1,12000}$/i.test(bearer)) return previewUnauthorized();
  const gameId = msg.req?.params?.gameId;
  if (!levelGameBindingId(gameId)) return previewNotFound();
  // A legacy writer can replace both visibility and invitations. The route is
  // available only in a graph whose ACL writers have been qualified.
  if (env.get('LK_GAME_LEVEL_PREVIEW_ACL_AUTHORITY') !== 'lk-games-verified-writers-v1') return previewUnavailable();
  const tenantKey = env.get('PADLHUB_PLATFORM_TENANT_KEY');
  const tenantId = env.get('LK_GAME_LEVEL_VIVA_TENANT');
  const cupOrigin = env.get('LK_GAME_LEVEL_CUP_ORIGIN');
  const vivaOrigin = env.get('LK_GAME_LEVEL_VIVA_FIXTURE_ORIGIN') || 'https://api.vivacrm.ru';
  const apiKey = env.get('LK_GAME_LEVEL_CUP_TOKEN');
  const loopback = /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/;
  if (![tenantKey, tenantId].every(value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value))
    || !levelGameBindingId(msg._msgid) || !loopback.test(cupOrigin || '')
    || (vivaOrigin !== 'https://api.vivacrm.ru' && !loopback.test(vivaOrigin))
    || typeof apiKey !== 'string' || apiKey.length < 24) return previewUnavailable();
  const invitationId = msg.req?.query?.intent === 'waitlist' ? null
    : levelGameInvitationId(msg.req?.query?.invitationId);
  msg._levelGamePreview = { gameId, tenantKey, tenantId, invitationId,
    cupUrl: cupOrigin + '/api/internal/game-eligibility/evaluate' };
  return previewHttp(msg._levelGamePreview, 'profile', 'GET', vivaOrigin + '/end-user/api/v1/' + tenantId + '/profile',
    { Authorization: bearer, Accept: 'application/json' });
}

switch (ctx.step) {
  case 'profile': {
    if (!previewHttpMatches(ctx, 'GET')) return previewUnavailable();
    if ([401, 403, 404].includes(msg.statusCode)) return previewUnauthorized();
    if (msg.statusCode !== 200 || !levelGameRecord(msg.payload)) return previewUnavailable();
    const profile = levelGameRecord(msg.payload.data) ? msg.payload.data : msg.payload;
    const clientId = profile.id ?? profile.clientId;
    const phone = levelGamePhone(profile.phoneNorm ?? profile.phone ?? profile.phoneNumber);
    if (!levelGameBindingId(clientId) || !phone) return previewUnavailable();
    ctx.actor = { clientId, phone };
    ctx.step = 'game';
    const projection = { _id: 0, id: 1, tenantKey: 1, archived: 1, status: 1, revision: 1, updatedAt: 1, settings: 1,
      'payment.paid': 1, invitedPhones: 1 };
    for (const role of ['organizer', 'participants', 'waitlist']) {
      for (const field of ['id', 'clientId', 'phone', 'phoneNorm', 'status']) projection[role + '.' + field] = 1;
    }
    msg.payload = [{ id: ctx.gameId, tenantKey: ctx.tenantKey, archived: { $ne: true } }, { limit: 2, projection }];
    delete msg.headers;
    return [null, msg, null];
  }
  case 'game': {
    if (msg.error || !Array.isArray(msg.payload)) return previewUnavailable();
    const game = msg.payload[0];
    if (msg.payload.length !== 1 || game?.id !== ctx.gameId || game.tenantKey !== ctx.tenantKey || game.archived === true
      || !levelGameVisible(game) || !levelGameCanView(game, ctx.actor, true)) return previewNotFound();
    const stored = levelGameReadRule(game.settings);
    ctx.context = levelGameStoredJoinContext(game, stored);
    ctx.rule = stored?.rule ?? null;
    if (!ctx.invitationId || (stored && stored.rule === null)) return previewEvaluate(ctx);
    ctx.invitationRead = { tenantKey: ctx.tenantKey, gameId: ctx.gameId, clientId: ctx.actor.clientId,
      invitationId: ctx.invitationId, requestId: msg._msgid };
    const read = levelGameInvitationRead(key => env.get(key), ctx.invitationRead, msg.req?.headers?.authorization);
    if (!read) return previewUnavailable();
    return previewHttp(ctx, 'invitation', 'POST', read.url, read.headers, read.payload);
  }
  case 'invitation': {
    if (!previewHttpMatches(ctx, 'POST') || msg.statusCode !== 200) return previewUnavailable();
    const valid = levelGameInvitationResult(msg.payload, ctx.invitationRead);
    if (valid === null) return previewUnavailable();
    ctx.verifiedInvitation = valid;
    return previewEvaluate(ctx);
  }
  case 'evaluate': {
    if (!previewHttpMatches(ctx, 'POST') || msg.statusCode !== 200) return previewUnavailable();
    const verdict = levelGameD04Result(msg.payload, ctx.request, ctx.startedAt, Date.now());
    return verdict ? previewResult(ctx, msg.payload, verdict.personalInvite === true) : previewUnavailable();
  }
  default:
    return previewUnavailable();
}
