const levelGamePolicyContract = 'level-game-corridor-v1';
const levelGameScale = 'padel-rating-grade-v1';
const levelGameBindingId = value => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,200}$/.test(value);
const levelGameTimestamp = value => typeof value === 'string'
  && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value) && Number.isFinite(Date.parse(value))
  && new Date(value).toISOString() === (value.length === 20 ? value.replace('Z', '.000Z') : value);

function levelGameStoredJoinContext(game) {
  const revision = Number.isSafeInteger(game?.revision) && game.revision >= 0
    ? String(game.revision) : levelGameTimestamp(game?.updatedAt) ? game.updatedAt : null;
  if (!revision) return null;
  const organizer = game?.organizer?.id ?? game?.organizer?.clientId;
  const saved = game.settings?.levelAnchor;
  const anchor = saved?.schemaVersion === 1 && saved.source === 'CUP_CANONICAL'
    && levelGameBindingId(saved.organizerClientId) && saved.scale === levelGameScale
    && levelGameNumber(saved.ratingNumeric) && levelGameTimestamp(saved.capturedAt)
    ? { ratingNumeric: saved.ratingNumeric, scale: saved.scale, capturedAt: saved.capturedAt } : null;
  const organizerClientId = anchor ? saved.organizerClientId : levelGameBindingId(organizer) ? organizer : null;
  const individualRuleState = levelGameReadRule(game.settings) ? 'RESOLVED' : 'UNRESOLVED';
  return { revision, organizerClientId, anchor, individualRuleState };
}

function levelGameD04Range(value) {
  return levelGameRecord(value) && levelGameNumber(value.minLevel) && levelGameNumber(value.maxLevel)
    && value.minLevel <= value.maxLevel;
}
function levelGameD04ConsistentAllowed(result, individual) {
  const { networkRange, rule } = result;
  const level = result.player?.level;
  const center = result.anchor.ratingNumeric;
  return result.corridorApplied === true && levelGameD04Range(rule) && levelGameD04Range(networkRange)
    && center >= networkRange.minLevel && center <= networkRange.maxLevel
    && rule.minLevel === Math.max(networkRange.minLevel, individual?.minLevel ?? 1)
    && rule.maxLevel === Math.min(networkRange.maxLevel, individual?.maxLevel ?? 7)
    && levelGameNumber(level) && level >= rule.minLevel && level <= rule.maxLevel;
}

function levelGameD04Result(result, request, startedAt, now) {
  const elapsed = now - Date.parse(result?.evaluatedAt);
  if (result?.schemaVersion !== 1 || result.policyContract !== levelGamePolicyContract
    || result.policySource !== 'SETTINGS' || !Number.isSafeInteger(result.policyRevision) || result.policyRevision < 0
    || result.gameContextRevision !== request.gameContext.revision || result.clientId !== request.clientId
    || result.individualRuleState !== request.gameContext.individualRuleState
    || result.requestId !== request.requestId || result.activityId !== request.activityId
    || result.tenantId !== request.tenantId || result.action !== request.action
    || !levelGameTimestamp(result.evaluatedAt) || !(elapsed >= -1000 && elapsed < 10000)
    || Date.parse(result.evaluatedAt) < startedAt - 1000
    || result.enforced !== (result.mode === 'ENFORCE') || result.shadow !== (result.mode === 'SHADOW')) return null;

  if (result.mode === 'OFF') return result.decision === 'ALLOW' && result.code === 'GUARD_DISABLED'
    && result.retryable === false && result.corridorApplied === false && result.rule === null && result.networkRange === null
    ? { allow: true, anchor: null } : null;
  if (result.mode !== 'ENFORCE' && result.mode !== 'SHADOW') return null;

  const individual = result.individualRange;
  if (request.minLevel === null ? individual !== null
    : !levelGameD04Range(individual) || individual.minLevel !== request.minLevel || individual.maxLevel !== request.maxLevel) return null;
  const saved = request.gameContext.anchor;
  const anchor = result.anchor;
  const canonicalAnchor = anchor?.source === 'CUP_CANONICAL' && anchor.scale === levelGameScale
    && anchor.organizerClientId === request.gameContext.organizerClientId
    && levelGameNumber(anchor.ratingNumeric) && levelGameTimestamp(anchor.capturedAt);
  const matchingAnchor = canonicalAnchor && (saved
    ? anchor.ratingNumeric === saved.ratingNumeric && anchor.capturedAt === saved.capturedAt
    : request.action === 'CREATE_GAME' && Date.parse(anchor.capturedAt) >= startedAt - 1000
      && Date.parse(anchor.capturedAt) <= Date.parse(result.evaluatedAt)
      && anchor.ratingNumeric === result.player?.level);
  const unavailable = result.decision === 'DENY' && result.code === 'SOURCE_UNAVAILABLE' && result.retryable === true;
  const denied = result.decision === 'DENY' && ['OUT_OF_RANGE', 'LEVEL_UNKNOWN', 'LEVEL_IDENTITY_CONFLICT'].includes(result.code)
    && result.retryable === false;
  const eligible = result.decision === 'ALLOW' && result.code === 'ELIGIBLE' && result.retryable === false;
  if (!unavailable && !denied && !eligible) return null;
  if (eligible && (request.gameContext.individualRuleState !== 'RESOLVED'
    || !matchingAnchor || !levelGameD04ConsistentAllowed(result, individual))) return null;
  return { allow: eligible || result.mode === 'SHADOW', code: eligible ? null : result.code,
    anchor: matchingAnchor ? { organizerClientId: anchor.organizerClientId, ratingNumeric: anchor.ratingNumeric,
      scale: anchor.scale, capturedAt: anchor.capturedAt, source: anchor.source } : null };
}
