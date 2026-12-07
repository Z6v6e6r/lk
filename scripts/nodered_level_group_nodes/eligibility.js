// CUP owns the rule lookup. Version 1 echoes directionId but checks a type-wide rule.
const levelGroupDirectionContract = 2;
const levelGroupUnavailable = () => ({
  status: 503, code: 'PARTICIPATION_LEVEL_UNAVAILABLE',
  message: 'Не удалось проверить допуск к тренировке. Повторите попытку позже.',
});
const levelGroupMode = () => env.get('LK_TRAINING_LEVEL_MODE') || 'off';
const levelGroupCanResumeObservation = mode => mode === 'shadow' && ['shadow', 'off'].includes(levelGroupMode());
function levelGroupObserveUnavailable() {
  node.warn({ code: levelGroupUnavailable().code, mode: 'shadow' });
}
const levelGroupRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const levelGroupNumber = value => {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^[1-9]\d*$/.test(value))) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
};
function levelGroupTarget(exercise, exerciseId) {
  if (!levelGroupRecord(exercise) || String(exercise.id ?? exercise.exerciseId ?? '') !== exerciseId) return null;
  const typeIds = [exercise.type?.id, exercise.typeId].filter(value => value != null).map(levelGroupNumber);
  const directionIds = [exercise.direction?.id, exercise.directionId].filter(value => value != null).map(levelGroupNumber);
  if (!typeIds.length || typeIds.includes(null) || directionIds.includes(null)
    || new Set(typeIds).size !== 1 || new Set(directionIds).size > 1) return null;
  return { typeId: typeIds[0], directionId: directionIds[0] ?? null };
}
function levelGroupTypes() {
  const rawIds = env.get('LK_TRAINING_LEVEL_GROUP_TYPE_IDS');
  const typeIds = typeof rawIds === 'string' ? rawIds.split(',').map(levelGroupNumber) : [];
  return typeIds.length && !typeIds.includes(null) && new Set(typeIds).size === typeIds.length ? typeIds : [];
}
function levelGroupConfig() {
  const mode = levelGroupMode();
  if (mode === 'off') return { mode };
  if (!['shadow', 'enforce'].includes(mode)) return null;
  const origin = env.get('LK_TRAINING_LEVEL_CUP_ORIGIN');
  const token = env.get('LK_TRAINING_LEVEL_CUP_TOKEN');
  const tenantKey = env.get('LK_TRAINING_LEVEL_VIVA_TENANT');
  const typeIds = levelGroupTypes();
  // The graph rehearsal limits the endpoint to loopback.
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin || '') || typeof token !== 'string'
    || token.length < 24 || !/^[A-Za-z0-9_-]+$/.test(tenantKey || '')
    || !typeIds.length) return null;
  return { mode, url: origin + '/api/internal/training-eligibility/evaluate', tenantKey, typeIds, token };
}
function levelGroupBegin(ctx, target, requestId, resume, send) {
  const config = levelGroupConfig();
  if (!config || !levelGroupNumber(target?.directionId) || !ctx.actorClientId || !ctx.actorPhone || !requestId
    || config.mode === 'off' || ctx.tenantKey !== config.tenantKey || !config.typeIds.includes(target.typeId)) return null;
  ctx.levelGroupRead = { exerciseId: ctx.exerciseId, actorClientId: ctx.actorClientId, tenantKey: ctx.tenantKey,
    mode: config.mode, url: config.url, requestId, resume, ...target, schemaVersion: levelGroupDirectionContract };
  return send(config.url, {
    targetScope: 'DIRECTION', vivaTypeId: target.typeId, directionId: target.directionId,
    clientId: ctx.actorClientId, phone: ctx.actorPhone, requestId,
  }, { 'Content-Type': 'application/json', 'x-cup-training-eligibility-token': config.token });
}
function levelGroupReadResult(ctx) {
  const expected = ctx.levelGroupRead;
  const config = levelGroupConfig();
  const result = msg.payload;
  if (expected?.schemaVersion !== levelGroupDirectionContract
    || !config || config.mode !== expected.mode || config.tenantKey !== expected.tenantKey
    || config.url !== expected.url || !config.typeIds.includes(expected.typeId)
    || expected.exerciseId !== ctx.exerciseId || expected.actorClientId !== ctx.actorClientId
    || expected.tenantKey !== ctx.tenantKey || msg.error || msg.statusCode !== 200 || msg.method !== 'POST'
    || msg.url !== expected.url || (msg.responseUrl !== undefined && msg.responseUrl !== expected.url)
    || msg.followRedirects !== false || msg.maxRedirects !== 0 || !levelGroupRecord(result)
    || result.schemaVersion !== expected.schemaVersion || result.requestId !== expected.requestId || result.typeId !== expected.typeId
    || result.directionId !== expected.directionId || result.tenantId !== expected.tenantKey
    || result.enforced !== (expected.mode === 'enforce') || result.shadow !== (expected.mode === 'shadow')
    || typeof result.evaluatedAt !== 'string' || !Number.isFinite(Date.parse(result.evaluatedAt))) return levelGroupUnavailable();
  const range = result.rule === null ? null : result.rule;
  const validBound = value => Number.isFinite(value) && value >= 1 && value <= 7 && Number(value.toFixed(5)) === value;
  if (range !== null && (!levelGroupRecord(range) || !validBound(range.minLevel)
    || !validBound(range.maxLevel) || range.minLevel > range.maxLevel)) return levelGroupUnavailable();
  const display = range && { minLevel: range.minLevel, maxLevel: range.maxLevel };
  const denial = {
    OUT_OF_RANGE: ['LEVEL_NOT_ALLOWED', 'Ваш уровень вне диапазона этой тренировки.'],
    LEVEL_UNKNOWN: ['PLAYER_LEVEL_REQUIRED', 'Для записи нужен подтверждённый уровень.'],
    LEVEL_IDENTITY_CONFLICT: ['LEVEL_IDENTITY_CONFLICT', 'Не удалось подтвердить уровень вашего профиля.'],
  };
  if ((result.code === 'ELIGIBLE' && display || result.code === 'UNRESTRICTED' && range === null)
    && result.decision === 'ALLOW' && result.retryable === false) return { status: 200, range: display };
  if (result.code === 'SOURCE_UNAVAILABLE' && result.decision === 'DENY' && result.retryable === true) {
    return { ...levelGroupUnavailable(), range: display };
  }
  if (Object.hasOwn(denial, result.code) && result.decision === 'DENY' && result.retryable === false && display) {
    const [code, message] = denial[result.code];
    return { status: expected.mode === 'shadow' ? 200 : 409, range: display, code, message };
  }
  return levelGroupUnavailable();
}
