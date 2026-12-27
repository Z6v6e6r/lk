const asArray = (value) => Array.isArray(value) ? value : [];
const now = new Date().toISOString();
// Only the authorized, normalized tournament branch can skip the old provider projection.
const authorized = msg._authorizedTournamentLevel;
delete msg._authorizedTournamentLevel;
const auditOnly = msg.source === 'tournament_start' && msg.ratingAudit?.source === 'tournament_start'
  && !!authorized?.actorId && authorized.actorId === msg.ratingAudit.changedBy?.id
  && authorized.clientId === msg.clientId && authorized.value === msg.levelNumeric
  && msg.ratingAudit?.player?.clientId === msg.clientId && !!msg.clientId;
if (msg.source === 'tournament_start' && !auditOnly) {
  msg.statusCode = 403;
  msg.payload = { ok: false, error: 'LEVEL_FORBIDDEN' };
  return [null, null, msg];
}
const results = auditOnly ? [] : asArray(msg.payload);
const failures = results.filter((item) => !item?.ok);
const ok = auditOnly || (results.length > 0 && failures.length === 0);
const ratingAudit = msg.ratingAudit && typeof msg.ratingAudit === 'object'
  ? msg.ratingAudit
  : null;
const auditEventId = typeof ratingAudit?.eventId === 'string' && ratingAudit.eventId.trim()
  ? ratingAudit.eventId.trim()
  : null;
const projectionStatus = auditOnly ? 'NOT_REQUIRED' : ok ? 'SYNCED' : 'FAILED';

const logDoc = {
  clientId: msg.clientId,
  phone: msg.clientPhone,
  playerName: msg.playerName || null,
  levelLetter: msg.levelLetter,
  levelNumeric: msg.levelNumeric,
  ip: msg.clientIp,
  source: msg.source || 'onboarding',
  gameId: msg.gameId || null,
  confirmedAt: msg.confirmedAt || null,
  auditEventId,
  createdAt: now,
  ratingAudit,
  projectionStatus,
  results,
};
const auditDoc = ratingAudit
  ? {
    eventId: ratingAudit.eventId,
    source: ratingAudit.source,
    gameId: ratingAudit.gameId,
    confirmedAt: ratingAudit.confirmedAt || null,
    player: ratingAudit.player || null,
    rating: ratingAudit.rating || null,
    changedBy: ratingAudit.changedBy || null,
    request: ratingAudit.request || null,
    createdAt: now,
    projectionStatus,
    vivaResult: results,
  }
  : null;
const response = {
  ok,
  projectionStatus,
  clientId: msg.clientId,
  levelLetter: msg.levelLetter,
  levelNumeric: msg.levelNumeric,
  auditEventId,
  updatedFields: results.filter((item) => item?.ok).map((item) => item.fieldId).filter(Boolean),
  failures: failures.map((item) => ({
    fieldId: item?.fieldId || null,
    httpStatus: item?.httpStatus || null,
    error: item?.error || 'Unknown Viva projection error',
  })),
};

return [
  { ...msg, payload: logDoc },
  auditDoc ? { ...msg, payload: auditDoc } : null,
  {
    ...msg,
    payload: response,
    statusCode: ok ? 200 : 502,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  },
];
