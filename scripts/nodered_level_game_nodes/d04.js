import { levelGameNumber, levelGameRecord, levelGameReadRule } from "./rule.js";
const levelGamePolicyContract = 'level-game-range-expansion-v2';
const levelGameBindingId = value => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,200}$/.test(value);
const levelGameTimestamp = value => typeof value === 'string'
  && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value) && Number.isFinite(Date.parse(value))
  && new Date(value).toISOString() === (value.length === 20 ? value.replace('Z', '.000Z') : value);

function levelGameStoredJoinContext(game, stored = levelGameReadRule(game?.settings)) {
  const individualRuleState = stored ? 'RESOLVED' : 'UNRESOLVED';
  // Legacy rows without a revision still bind D04 to their exact persisted range.
  const range = stored?.rule;
  const revision = Number.isSafeInteger(game?.revision) && game.revision >= 0
    ? String(game.revision) : levelGameTimestamp(game?.updatedAt) ? game.updatedAt
      : range ? 'legacy:' + range.minLevel + ':' + range.maxLevel : 'legacy:' + individualRuleState;
  return { revision, individualRuleState };
}

function levelGameD04Range(value) {
  return levelGameRecord(value) && levelGameNumber(value.minLevel) && levelGameNumber(value.maxLevel)
    && value.minLevel <= value.maxLevel;
}

function levelGameAdmissionProof(crypto, token, request, reference) {
  const kind = request.action === 'PROMOTE_GAME_WAITLIST' ? 'ACCEPTED_WAITLIST_PROMOTION' : 'PERSONAL_INVITE';
  const verifiedAt = new Date().toISOString();
  const tuple = ['level-game-admission-v1', request.tenantId, request.activityId, request.action,
    request.clientId, request.phone ?? '', request.minLevel, request.maxLevel, request.gameContext.revision,
    kind, reference, verifiedAt, request.requestId];
  return { kind, reference, verifiedAt,
    proof: crypto.createHmac('sha256', token).update(JSON.stringify(tuple)).digest('hex') };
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
    || result.enforced !== (result.mode === 'ENFORCE') || result.shadow !== (result.mode === 'SHADOW')
    || result.anchor !== null) return null;

  const saved = result.individualRange;
  if (request.minLevel === null ? saved !== null
    : !levelGameD04Range(saved) || saved.minLevel !== request.minLevel || saved.maxLevel !== request.maxLevel) return null;

  const range = result.rule;
  const noRange = range === null && result.effectiveRange === null && result.networkRange === null
    && result.corridorApplied === false;
  const hasRange = levelGameD04Range(range) && saved !== null && result.corridorApplied === true
    && range.minLevel <= saved.minLevel && range.maxLevel >= saved.maxLevel
    && result.effectiveRange?.minLevel === range.minLevel && result.effectiveRange?.maxLevel === range.maxLevel
    && result.networkRange?.minLevel === range.minLevel && result.networkRange?.maxLevel === range.maxLevel
    && result.networkRange?.organizerLevel === null && typeof result.networkRange.clampedLower === 'boolean'
    && typeof result.networkRange.clampedUpper === 'boolean';
  if (!noRange && !hasRange) return null;

  const expectedAdmission = request.admissionContext;
  const admission = result.admission;
  if (result.mode === 'OFF') return result.decision === 'ALLOW' && result.code === 'GUARD_DISABLED'
    && admission === undefined && result.retryable === false && noRange ? { allow: true } : null;
  if (!['ENFORCE', 'SHADOW'].includes(result.mode)) return null;

  const resolved = request.gameContext.individualRuleState === 'RESOLVED';
  const unrestricted = resolved && saved === null;
  if (admission !== undefined || (expectedAdmission && !unrestricted)) {
    const promotion = request.action === 'PROMOTE_GAME_WAITLIST';
    if (expectedAdmission?.kind !== (promotion ? 'ACCEPTED_WAITLIST_PROMOTION' : 'PERSONAL_INVITE')
      || (!promotion && request.action !== 'JOIN_GAME') || admission?.kind !== expectedAdmission.kind
      || admission.reference !== expectedAdmission.reference || admission.verifiedAt !== expectedAdmission.verifiedAt
      || result.reason !== (promotion ? 'ACCEPTED_WAITLIST_CONTINUITY' : 'PERSONAL_INVITE_LEVEL_EXEMPT') || result.decision !== 'ALLOW'
      || result.code !== 'ELIGIBLE' || result.retryable !== false || result.player !== null) return null;
    return { allow: true, personalInvite: !promotion, promotion };
  }
  const create = request.action === 'CREATE_GAME';
  const entrantLevel = result.player?.level;
  const participantKnown = levelGameNumber(entrantLevel);
  const inside = participantKnown && hasRange && entrantLevel >= range.minLevel && entrantLevel <= range.maxLevel;
  const allow = result.decision === 'ALLOW' && result.retryable === false
    && ((result.code === 'UNRESTRICTED' && noRange && unrestricted && result.player === null)
      || (result.code === 'ELIGIBLE' && hasRange && resolved && (create ? result.player === null : inside)));
  const deny = result.decision === 'DENY'
    && ((result.code === 'SOURCE_UNAVAILABLE' && result.retryable === true && result.player === null)
      || (!create && result.retryable === false && hasRange && resolved
        && (result.code === 'OUT_OF_RANGE' ? participantKnown && !inside
          : ['LEVEL_UNKNOWN', 'LEVEL_IDENTITY_CONFLICT'].includes(result.code) && result.player === null)));
  if (!allow && !deny) return null;
  return { allow: allow || result.mode === 'SHADOW', code: deny ? result.code : null };
}

export { levelGameAdmissionProof, levelGameStoredJoinContext, levelGameD04Result, levelGamePolicyContract, levelGameBindingId };
