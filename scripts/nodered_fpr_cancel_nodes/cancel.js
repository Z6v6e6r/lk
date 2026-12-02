const respond = (statusCode, error, message) => {
  msg.statusCode = statusCode;
  msg.payload = { error, message };
  return [null, msg];
};
const context = msg._fprCancellation;
const profile = msg.payload;
delete msg.headers;
if (msg.statusCode === 401 || msg.statusCode === 403) {
  return respond(401, "AUTH_TOKEN_INVALID", "Сессия истекла. Войдите снова.");
}
if (msg.statusCode !== 200 || !profile || typeof profile !== "object" || !context) {
  return respond(503, "FPR_CANCEL_AUTH_UNAVAILABLE", "Не удалось проверить доступ к протоколу.");
}
const organizerId = profile.id || profile.clientId || profile.uuid;
const access = Array.isArray(profile.customFields)
  ? profile.customFields.find(field => field?.id === "e17a32f3-65f7-47c5-bda1-33d79932c884")
  : null;
const selected = access?.value?.[0];
const options = Array.isArray(access?.attributes?.options) ? access.attributes.options : [];
const host = selected === "проводит турниры" || (Boolean(selected) && options.some(option =>
  option?.id === selected && String(option.name || "").trim().toLowerCase() === "проводит турниры"));
if (typeof organizerId !== "string" || !organizerId || !host) {
  return respond(403, "FPR_CANCEL_HOST_REQUIRED", "Отмена доступна организатору, который запустил протокол.");
}

const { tournamentId, generation } = context;
const fpr = "params.fpr6x25";
const attempt = fpr + ".attempts.0";
const filter = {
  _id: "tournament:" + tournamentId,
  tournamentId,
  tournamentType: "fpr_6x25",
  "organizer.id": organizerId,
  "params.fprProtocolGeneration": generation,
  "params.sourceExerciseId": tournamentId,
  [fpr + ".communityRating.sourceExerciseId"]: tournamentId,
  [fpr + ".tournamentId"]: tournamentId,
  [fpr + ".revision"]: 0,
  [fpr + ".status"]: "ready",
  [fpr + ".finishedAt"]: null,
  [fpr + ".audit"]: { $size: 0 },
  [fpr + ".withdrawals"]: { $size: 0 },
  [fpr + ".attempts"]: { $size: 1 },
  [attempt + ".round"]: 1,
  [attempt + ".attempt"]: 1,
  [attempt + ".status"]: "scheduled",
  [attempt + ".startedAt"]: null,
  [attempt + ".finishedAt"]: null,
  [attempt + ".window"]: null,
  [attempt + ".matches.0"]: { $exists: true },
  [attempt + ".matches"]: {
    $not: { $elemMatch: { $nor: [{
      score1: { $type: "null" }, score2: { $type: "null" },
      confirmed1: false, confirmed2: false, completedAt: null, deadlineScoreTotal: null,
      recordedAt: null, lastRallyStartedAt: null, lateEntryReason: null,
    }] } },
  },
  "params.published": false,
  "params.finished": false,
  "params.broadcast.active": { $ne: true },
  "params.broadcast.status": { $nin: ["starting", "stopping", "active", "partial"] },
  "summary.completedRounds": 0,
  "summary.completedMatches": 0,
  "summary.totalMatches": 0,
  rounds: { $size: 0 },
  startRatingChanges: { $size: 0 },
  totals: {},
  playerLogs: {},
};

// Keep the deterministic event key and the last cancelled generation atomically.
// The placeholder has no active tournament identity and is invisible to history/results.
const update = [{ $replaceWith: {
  _id: "$_id",
  tournamentType: "cancelled_fpr_protocol",
  protocolCancellation: {
    $mergeObjects: [
      { $literal: { generation, organizerId } },
      { cancelledAt: { $dateToString: { date: "$$NOW", format: "%Y-%m-%dT%H:%M:%S.%LZ", timezone: "UTC" } } },
    ],
  },
} }];
msg.payload = [filter, update, { upsert: false, writeConcern: { w: "majority" } }];
delete msg.statusCode;
return [msg, null];
