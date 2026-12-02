function wholeCourtLevelProofFresh() {
  const age = Date.now() - op.levelProofAt;
  return Number.isFinite(age) && age >= 0 && age < 10000;
}

function wholeCourtLevelContinue(next) {
  return next === 'admission' ? wholeCourtLevelWriteAdmission() : wholeCourtLevelClaim();
}

function wholeCourtLevelProfilePhone(profile) {
  const phones = [profile.phone, profile.phoneNumber].filter(value => value != null && value !== '');
  if (!phones.length) return undefined;
  if (phones.some(value => typeof value !== 'string' || !/^\+?[\d\s()-]+$/.test(value) || value.length > 40)) return null;
  const normalized = phones.map(value => {
    const digits = value.replace(/\D/g, '');
    if (digits.length === 10) return '7' + digits;
    return digits.length === 11 && digits.startsWith('8') ? '7' + digits.slice(1) : digits;
  });
  const first = normalized[0];
  return /^\d{10,15}$/.test(first) && normalized.every(phone => phone === first) ? first : null;
}

function wholeCourtLevelGate(next) {
  if (!Object.hasOwn(b, 'levelRestriction')) return reply(409, { code: 'WHOLE_COURT_LEVEL_RULE_REQUIRED' });
  if (op.levelProfilePhone === null) return unavailable();
  if (wholeCourtLevelProofFresh()) return wholeCourtLevelContinue(next);
  const origin = bookedOperationEnv(env, 'LK_GAME_LEVEL_CUP_ORIGIN');
  const token = bookedOperationEnv(env, 'LK_GAME_LEVEL_CUP_TOKEN');
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin || '') || !token || token.length < 24) {
    return unavailable();
  }
  clean();
  op.phase = 'wholeCourtLevel';
  op.levelNext = next;
  op.expectedUrl = origin + '/api/internal/game-eligibility/evaluate';
  msg.url = op.expectedUrl;
  msg.method = 'POST';
  msg.headers = {
    'Content-Type': 'application/json',
    'X-Correlation-ID': c.correlation_id,
    'x-cup-game-eligibility-token': token,
  };
  msg.payload = {
    requestId: b.operationId,
    activityId: b.draftId,
    action: b.action,
    tenantId: c.tenant_key,
    clientId: c.provider_client_id,
    ...(op.levelProfilePhone ? { phone: op.levelProfilePhone } : {}),
    minLevel: b.levelRestriction?.minLevel ?? null,
    maxLevel: b.levelRestriction?.maxLevel ?? null,
  };
  msg.followRedirects = false;
  msg.maxRedirects = 0;
  msg.requestTimeout = 5000;
  return out(2);
}

if (op.phase === 'wholeCourtLevel') {
  if (!payloadOk() || msg.method !== 'POST' || msg.followRedirects !== false || msg.maxRedirects !== 0
    || !['admission', 'claim'].includes(op.levelNext)) return unavailable();
  const result = msg.payload;
  const rule = b.levelRestriction;
  const evaluatedAt = gcIso(result.evaluatedAt) ? Date.parse(result.evaluatedAt) : NaN;
  const age = Date.now() - evaluatedAt;
  if (result.schemaVersion !== 1 || result.tenantId !== c.tenant_key || result.activityId !== b.draftId
    || result.requestId !== b.operationId || result.action !== b.action || result.enforced !== true
    || result.shadow !== false || !Number.isFinite(age) || age < 0 || age >= 10000
    || (rule ? result.rule?.minLevel !== rule.minLevel || result.rule?.maxLevel !== rule.maxLevel : result.rule !== null)) {
    return unavailable();
  }
  if (result.decision === 'DENY' && result.retryable === false
    && ['OUT_OF_RANGE', 'LEVEL_UNKNOWN', 'LEVEL_IDENTITY_CONFLICT'].includes(result.code)) {
    return reply(409, { code: result.code });
  }
  if (result.decision !== 'ALLOW' || result.retryable !== false
    || result.code !== (rule ? 'ELIGIBLE' : 'UNRESTRICTED')) return unavailable();
  op.levelProofAt = evaluatedAt;
  return wholeCourtLevelContinue(op.levelNext);
}
