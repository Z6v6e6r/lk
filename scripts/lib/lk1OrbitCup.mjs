// Embedded into the two LK1 booking routers and the preview. Only the server
// may request the policy. Never carry the integration header in the context.
export function orbitCupRequest(read) {
  try {
    if (read('subscriptions_runtime_environment') !== 'PROD'
      || read('subscriptions_runtime_api_base_url') !== 'https://padlhub.su/api') return null;
    const token = read('subscriptions_runtime_context_integration_token');
    if (typeof token !== 'string' || token.trim().length < 32 || /[\r\n]/.test(token)) return null;
    return {
      method: 'GET', url: 'https://padlhub.su/api/internal/subscriptions/orbit-booking-policy',
      headers: { 'X-Subscriptions-Integration-Token': token, Accept: 'application/json' }
    };
  } catch { return null; }
}

export function orbitCupRule(value, productId, now) {
  const r = value?.rule;
  if (value?.schemaVersion !== 1 || value.adapterId !== 'LK1_ORBIT_BOOKING' || value.contractVersion !== 1
    || value.policyVersion !== 1 || typeof value.publicationId !== 'string'
    || !/^[A-Za-z0-9][A-Za-z0-9._:-]{2,199}$/.test(value.publicationId)
    || typeof value.policyDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(value.policyDigest)
    || !Number.isSafeInteger(value.evaluatedAt) || value.evaluatedAt > now + 2000 || now - value.evaluatedAt > 45000
    || !r || r.productId !== productId || r.limitExceeded !== 'KEEP_CATEGORY_DISCOUNT'
    || r.timeZone !== 'Europe/Moscow' || r.eligibility !== 'viva:eligible' || r.dailyVisits !== 1
    || r.includedMinutes !== 60 || r.maxActiveBookings !== 8 || r.gameOverageDiscountPercent !== 30
    || r.groupTrainingDiscountPercent !== 50 || r.tournamentDiscountPercent !== 50) return null;
  // v1 is a closed contract, including the supported partial-payment return.
  return { productId, planKey: 'orbit', enforceFrom: null, maxActiveBookings: r.maxActiveBookings,
    freeGameMinutesPerDay: r.includedMinutes, gameOverageDiscountPercent: r.gameOverageDiscountPercent,
    groupTrainingDiscountPercent: r.groupTrainingDiscountPercent, tournamentDiscountPercent: r.tournamentDiscountPercent };
}

export function orbitCupStamp(policy) {
  return JSON.stringify([policy?.publicationId, policy?.policyVersion, policy?.policyDigest]);
}

export function orbitCupResponse(msg, request, productId, now, started) {
  if (!request || !Number.isSafeInteger(started) || started > now || now - started > 6000
    || msg.error || msg.statusCode !== 200 || msg.method !== 'GET' || msg.url !== request.url
    || msg.responseUrl !== request.url || msg.followRedirects !== false || msg.maxRedirects !== 0
    || !orbitCupRule(msg.payload, productId, now) || msg.payload.evaluatedAt < started - 2000) return null;
  return msg.payload;
}

// Restoring a confirmed operation must not require a second live pricing authority.
// The router separately checks the operation identity and fingerprint against MongoDB.
export function orbitCupBound(quote, productId) {
  const rule = quote?.rule;
  if (rule?.productId !== productId || quote.decision?.eligible !== true
    || typeof quote.target?.orbitPublication !== 'string') return null;
  try {
    const [publicationId, policyVersion, policyDigest] = JSON.parse(quote.target.orbitPublication);
    if (orbitCupStamp({ publicationId, policyVersion, policyDigest }) !== quote.target.orbitPublication
      || typeof publicationId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{2,199}$/.test(publicationId)
      || typeof policyDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(policyDigest)
      || policyVersion !== 1) return null;
  } catch { return null; }
  if (rule.maxActiveBookings !== 8 || rule.freeGameMinutesPerDay !== 60 || rule.gameOverageDiscountPercent !== 30
    || rule.groupTrainingDiscountPercent !== 50 || rule.tournamentDiscountPercent !== 50) return null;
  return { ...rule, planKey: 'orbit', enforceFrom: null };
}

// Preserve only the in-flight provider read, never its credentials, cookies or headers.
export function orbitCupPause(ctx, msg) {
  ctx.orbitCupPending = { phase: ctx.step, started: Date.now(), payload: msg.payload,
    statusCode: msg.statusCode, responseUrl: msg.responseUrl, url: msg.url, method: msg.method,
    ...(Object.hasOwn(msg, 'requestTimeout') ? { requestTimeout: msg.requestTimeout } : {}),
    followRedirects: msg.followRedirects, maxRedirects: msg.maxRedirects };
  delete ctx.orbitCupPolicy;
}
export function orbitCupResume(ctx, msg, policy) {
  const { phase, ...response } = ctx.orbitCupPending;
  delete response.started;
  delete ctx.orbitCupPending;
  delete msg.error;
  delete msg.headers;
  ctx.step = phase;
  ctx.orbitCupPolicy = policy;
  delete msg.requestTimeout;
  Object.assign(msg, response);
}
