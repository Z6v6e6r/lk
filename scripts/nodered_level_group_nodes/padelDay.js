function levelPadelDayReject(outcome) {
  msg.statusCode = outcome.status;
  msg.headers = { 'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*', 'cache-control': 'no-store' };
  msg.payload = { ok: false, code: outcome.code, message: outcome.message };
  delete msg.error;
  return [null, msg, null];
}

function levelPadelDayBeforeLock(context, exercise, identity) {
  const mode = levelGroupMode();
  if (mode === 'off') return null;

  const exerciseUrl = 'https://api.vivacrm.ru/end-user/api/v1/iSkq6G/exercises/'
    + encodeURIComponent(context.exerciseId);
  const requestId = /^[a-zA-Z0-9._:-]{1,70}$/.test(msg._msgid || '') ? 'padel-day:' + msg._msgid : null;
  const target = levelGroupTarget(exercise, context.exerciseId);
  if (identity?.clientId === context.clientId && identity.tenantKey === context.tenantKey
    && target?.typeId === 1279 && target.directionId === 5245
    && levelPadelDayProviderVerified(exerciseUrl)) {
    const actor = { actorClientId: context.clientId, actorPhone: identity.phone,
      tenantKey: context.tenantKey, exerciseId: context.exerciseId };
    const request = levelGroupBegin(actor, target, requestId, 'padel-day', (url, payload, headers) => {
      // The transport correlation is internal. Keep the original operation ID for Mongo and recovery.
      delete actor.actorPhone;
      msg._levelPadelDayRead = { actor, operationId: context.idempotencyKey, eventDate: context.eventDate,
        exercise, statusCode: msg.statusCode };
      delete context.authHeader;
      msg.method = 'POST';
      msg.url = url;
      msg.payload = payload;
      msg.headers = headers;
      msg.followRedirects = false;
      msg.maxRedirects = 0;
      msg.requestTimeout = 1500;
      delete msg.responseUrl;
      delete msg.responseCookies;
      delete msg.redirectList;
      delete msg.statusCode;
      return [null, null, msg];
    });
    if (request) return request;
  }
  if (mode !== 'shadow') return levelPadelDayReject(levelGroupUnavailable());
  levelGroupObserveUnavailable();
  return null;
}

function levelPadelDayRestore() {
  const pending = msg._levelPadelDayRead;
  delete msg._levelPadelDayRead;
  const context = msg.padelDay;
  const read = pending.actor?.levelGroupRead;
  if (read?.resume !== 'padel-day' || !context || context.idempotencyKey !== pending.operationId
    || context.eventDate !== pending.eventDate || context.tenantKey !== pending.actor.tenantKey
    || context.exerciseId !== pending.actor.exerciseId || context.clientId !== pending.actor.actorClientId) {
    return levelPadelDayReject(levelGroupUnavailable());
  }
  const outcome = levelGroupReadResult(pending.actor);
  const shadow = read.mode === 'shadow' && ['shadow', 'off'].includes(levelGroupMode());
  if (shadow && outcome.code) node.warn({ code: outcome.code, mode: 'shadow' });
  if (!shadow && outcome.status !== 200) return levelPadelDayReject(outcome);
  // The legacy capacity check and lock builder consume the original exercise, never CUP response data.
  msg.payload = pending.exercise;
  msg.statusCode = pending.statusCode;
  delete msg.headers;
  delete msg.error;
  return null;
}
