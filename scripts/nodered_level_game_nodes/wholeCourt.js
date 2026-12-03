function wholeCourtLevelMayDispatch() {
  const age = Date.now() - op.levelProofAt;
  return !Object.hasOwn(b, 'levelRestriction')
    ? levelGameMode() === 'off'
    : Number.isFinite(age) && age >= -1000 && age < 10000;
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
  if (!Object.hasOwn(b, 'levelRestriction')) {
    return levelGameMode() === 'off' ? wholeCourtLevelContinue(next)
      : reply(409, { code: 'WHOLE_COURT_LEVEL_RULE_REQUIRED' });
  }
  if (wholeCourtLevelMayDispatch()) return wholeCourtLevelContinue(next);
  if (op.levelProfilePhone === null) return unavailable();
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
    policyContract: levelGamePolicyContract,
    gameContext: { revision: b.draftId, individualRuleState: 'RESOLVED' },
  };
  op.levelRequest = msg.payload;
  op.levelStartedAt = Date.now();
  msg.followRedirects = false;
  msg.maxRedirects = 0;
  msg.requestTimeout = 5000;
  return out(2);
}

if (op.phase === 'wholeCourtLevel') {
  const next = op.levelNext;
  if (!['admission', 'claim'].includes(next) || !payloadOk() || msg.method !== 'POST'
    || msg.followRedirects !== false || msg.maxRedirects !== 0 || !op.levelRequest) return unavailable();
  const result = msg.payload;
  const verdict = levelGameD04Result(result, op.levelRequest, op.levelStartedAt, Date.now());
  delete op.levelRequest;
  if (!verdict || (!verdict.allow && verdict.code === 'SOURCE_UNAVAILABLE')) return unavailable();
  if (!verdict.allow) return reply(409, { code: verdict.code });
  op.levelProofAt = Date.parse(result.evaluatedAt);
  return wholeCourtLevelContinue(next);
}
