function previewReply(status, payload) {
  delete msg._levelGamePreview;
  delete msg.error;
  delete msg.cookies;
  delete msg.responseCookies;
  msg.statusCode = status;
  msg.headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff' };
  msg.payload = JSON.stringify(payload);
  return [null, null, null, msg];
}

const previewUnavailable = () => previewReply(503, { code: 'PARTICIPATION_LEVEL_UNAVAILABLE', retryable: true });
const previewNotFound = () => previewReply(404, { code: 'GAME_NOT_FOUND' });
const previewUnauthorized = () => previewReply(401, { code: 'GAME_AUTH_REQUIRED' });
const previewArray = value => Array.isArray(value) ? value : [];

// LK1 stores Viva phone invitations in lk_games.invitedPhones.
function previewPhone(value) {
  if (!['string', 'number'].includes(typeof value)) return null;
  const phone = String(value).replace(/[^\d]/g, '');
  if (/^\d{10}$/.test(phone)) return '7' + phone;
  if (/^8\d{10}$/.test(phone)) return '7' + phone.slice(1);
  return /^7\d{10}$/.test(phone) ? phone : null;
}

function previewCanView(game, actor) {
  if (game.settings != null && !levelGameRecord(game.settings)) return false;
  const visibility = game.settings?.isPrivate;
  if (visibility != null && typeof visibility !== 'boolean') return false;
  if (visibility !== true) return true;
  const active = row => !/CANCEL|DECLIN|FAIL|ERROR|EXPIRE|REFUND|REJECT|VOID|CLOSE|ARCHIVE|LEFT|REMOV|RELEASE/i
    .test(String(row?.status ?? ''));
  const people = [game.organizer, ...previewArray(game.participants).filter(active),
    ...previewArray(game.waitlist).filter(active)].filter(levelGameRecord);
  const personId = row => row.id ?? row.clientId;
  const personPhone = row => previewPhone(row.phoneNorm ?? row.phone);
  // An explicit, different ID on the same phone is an identity conflict.
  if (people.some(row => personPhone(row) === actor.phone
    && personId(row) != null && personId(row) !== actor.clientId)) return false;
  return people.some(row => personId(row) === actor.clientId || (personId(row) == null && personPhone(row) === actor.phone))
    || previewArray(game.invitedPhones).some(phone => previewPhone(phone) === actor.phone);
}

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
  return [msg, null, null, null];
}

function previewHttpMatches(ctx, method) {
  return !msg.error && msg.method === method && msg.url === ctx.expectedUrl
    && (msg.responseUrl === undefined || msg.responseUrl === ctx.expectedUrl);
}

function previewEvaluate(ctx, anchor) {
  if (anchor) {
    ctx.context.organizerClientId = anchor.organizerClientId;
    ctx.context.anchor = { ratingNumeric: anchor.ratingNumeric, scale: anchor.scale, capturedAt: anchor.capturedAt };
  }
  ctx.request = {
    requestId: msg._msgid, tenantId: ctx.tenantId, activityId: ctx.gameId, action: 'JOIN_GAME',
    policyContract: levelGamePolicyContract, clientId: ctx.actor.clientId, phone: ctx.actor.phone,
    minLevel: ctx.rule?.minLevel ?? null, maxLevel: ctx.rule?.maxLevel ?? null, gameContext: ctx.context,
  };
  ctx.startedAt = Date.now();
  delete ctx.actor;
  delete ctx.anchorBinding;
  return previewHttp(ctx, 'evaluate', 'POST', ctx.cupUrl,
    { 'Content-Type': 'application/json', 'x-cup-game-eligibility-token': env.get('LK_GAME_LEVEL_CUP_TOKEN') }, ctx.request);
}

function previewReadAnchor(ctx, game) {
  const saved = game.settings?.levelAnchor;
  const booking = game.booking;
  const proof = game.settings?.levelAnchorBinding;
  if (game.settings?.levelAnchorOrigin !== 'LK1_HUB_VERIFIED_PAYMENT_V1'
    || !/^[a-f0-9]{64}$/.test(proof ?? '')
    || !levelGameSavedAnchor(saved, saved?.organizerClientId)
    || ![booking?.exerciseId, booking?.studioId, booking?.roomId, game.payment?.paymentRef].every(levelGameBindingId)
    || booking.exerciseId !== booking.vivaExerciseId) return previewEvaluate(ctx, null);
  const start = new Date(booking.startTs);
  const end = new Date(booking.endTs);
  if (!Number.isSafeInteger(booking.startTs) || !Number.isSafeInteger(booking.endTs)
    || !Number.isFinite(+start) || !Number.isFinite(+end) || !(end > start)) return previewEvaluate(ctx, null);

  ctx.step = 'anchor';
  ctx.anchorBinding = { saved, proof, bookingIds: previewArray(booking.bookingIds),
    tenantKey: ctx.tenantKey, actorClientId: saved.organizerClientId, exerciseId: booking.exerciseId,
    stationId: booking.studioId, roomId: booking.roomId, paymentRef: game.payment.paymentRef,
    startsAt: start.toISOString(), endsAt: end.toISOString() };
  msg.payload = [{ tenantKey: ctx.tenantKey, actorClientId: saved.organizerClientId, state: 'CONFIRMED',
    exerciseId: booking.exerciseId, 'levelCreateAdmission.paymentRef': game.payment.paymentRef },
  { limit: 2, projection: { tenantKey: 1, actorClientId: 1, state: 1, category: 1, operationId: 1,
    bookingId: 1, exerciseId: 1, levelCreateAdmission: 1, 'lk1.target': 1, 'lk1.transactionId': 1 } }];
  return [null, null, msg, null];
}

function previewVerifiedAnchor(ctx, rows) {
  if (!Array.isArray(rows) || rows.length !== 1) return null;
  const op = rows[0];
  const { saved, proof, bookingIds, ...game } = ctx.anchorBinding;
  const originalRule = levelGameExplicit(op?.levelCreateAdmission?.levelRestriction);
  if (!originalRule || !bookingIds.includes(op?.bookingId)
    || ![op?.bookingId, op?.lk1?.transactionId].every(levelGameBindingId)) return null;
  const binding = { ...game, bookingId: op.bookingId, transactionId: op.lk1.transactionId, levelRestriction: originalRule.rule };
  const anchor = levelGamePublicationAnchor(binding, op);
  if (!anchor || anchor.ratingNumeric !== saved.ratingNumeric || anchor.capturedAt !== saved.capturedAt
    || levelGamePublicationBindingHash(binding, previewCrypto) !== proof) return null;
  return anchor;
}

function previewResult(ctx, result) {
  if (!levelGameD04Result(result, ctx.request, ctx.startedAt, Date.now())) return previewUnavailable();
  const noRange = result.rule === null && result.effectiveRange === null;
  const bounds = result.rule;
  const sameBounds = levelGameRecord(bounds) && bounds.minLevel === result.effectiveRange?.minLevel
    && bounds.maxLevel === result.effectiveRange?.maxLevel;
  const emptyRange = sameBounds && result.code === 'OUT_OF_RANGE' && result.reason === 'EMPTY_INTERSECTION'
    && levelGameNumber(bounds.minLevel) && levelGameNumber(bounds.maxLevel) && bounds.minLevel > bounds.maxLevel;
  if (!noRange && !(sameBounds && (levelGameD04Range(bounds) || emptyRange))) return previewUnavailable();
  if (!['GUARD_DISABLED', 'SOURCE_UNAVAILABLE'].includes(result.code)
    && (noRange || result.corridorApplied !== true || !ctx.context.anchor
      || ctx.context.individualRuleState !== 'RESOLVED')) return previewUnavailable();
  const reason = ['EMPTY_INTERSECTION', 'GAME_CONTEXT_UNRESOLVED', 'GAME_ANCHOR_UNRESOLVED'].includes(result.reason)
    ? result.reason : null;
  const unavailable = result.code === 'SOURCE_UNAVAILABLE';
  return previewReply(unavailable && result.mode === 'ENFORCE' ? 503 : 200, {
    gameId: ctx.gameId,
    eligibility: {
      previewOnly: true, mode: result.mode, policyRevision: result.policyRevision, gameContextRevision: ctx.context.revision,
      effectiveRange: noRange || emptyRange ? null : { minLevel: bounds.minLevel, maxLevel: bounds.maxLevel },
      decision: unavailable ? 'UNAVAILABLE' : result.decision, blocksByLevel: result.mode === 'ENFORCE' && result.decision === 'DENY',
      code: result.code, reason, retryable: result.retryable, evaluatedAt: result.evaluatedAt,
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
  msg._levelGamePreview = { gameId, tenantKey, tenantId, cupUrl: cupOrigin + '/api/internal/game-eligibility/evaluate' };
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
    const phone = previewPhone(profile.phoneNorm ?? profile.phone ?? profile.phoneNumber);
    if (!levelGameBindingId(clientId) || !phone) return previewUnavailable();
    ctx.actor = { clientId, phone };
    ctx.step = 'game';
    const projection = { _id: 0, id: 1, tenantKey: 1, archived: 1, status: 1, revision: 1, updatedAt: 1, settings: 1,
      'payment.paid': 1, 'payment.paymentRef': 1, invitedPhones: 1,
      'booking.exerciseId': 1, 'booking.vivaExerciseId': 1, 'booking.studioId': 1, 'booking.roomId': 1,
      'booking.startTs': 1, 'booking.endTs': 1, 'booking.bookingIds': 1 };
    for (const role of ['organizer', 'participants', 'waitlist']) {
      for (const field of ['id', 'clientId', 'phone', 'phoneNorm', 'status']) projection[role + '.' + field] = 1;
    }
    msg.payload = [{ id: ctx.gameId, tenantKey: ctx.tenantKey, archived: { $ne: true } }, { limit: 2, projection }];
    delete msg.headers;
    return [null, msg, null, null];
  }
  case 'game': {
    if (msg.error || !Array.isArray(msg.payload)) return previewUnavailable();
    const game = msg.payload[0];
    if (msg.payload.length !== 1 || game?.id !== ctx.gameId || game.tenantKey !== ctx.tenantKey || game.archived === true
      || /DRAFT|PENDING|CANCEL|ARCHIVE/i.test(String(game.status ?? '')) || game.payment?.paid === false
      || !previewCanView(game, ctx.actor)) return previewNotFound();
    ctx.context = levelGameStoredJoinContext(game);
    if (!ctx.context) return previewUnavailable();
    // The historical anchor must be attested by its original CREATE operation.
    ctx.context.anchor = null;
    const organizer = game.organizer?.id ?? game.organizer?.clientId;
    ctx.context.organizerClientId = levelGameBindingId(organizer) ? organizer : null;
    ctx.rule = levelGameReadRule(game.settings)?.rule ?? null;
    return previewReadAnchor(ctx, game);
  }
  case 'anchor':
    return previewEvaluate(ctx, msg.error ? null : previewVerifiedAnchor(ctx, msg.payload));
  case 'evaluate':
    return previewHttpMatches(ctx, 'POST') && msg.statusCode === 200 ? previewResult(ctx, msg.payload) : previewUnavailable();
  default:
    return previewUnavailable();
}
