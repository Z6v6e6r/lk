const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const isUuid = value => typeof value === "string" && UUID.test(value);
const record = value => Boolean(value && typeof value === "object" && !Array.isArray(value));
const isClosed = row => [row.isCancelled, row.isCanceled, row.cancelled, row.canceled, row.archived]
  .some(value => value === true) || ["CANCELLED", "CANCELED", "ARCHIVED", "DELETED", "FINISHED", "COMPLETED"].includes(row.status);
const utc = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(Date.parse(value)).toISOString() === value;

export function residencyTournamentSelection(value, input = false) {
  if (!record(value) || value.targetKind !== "TOURNAMENT" || !isUuid(value.tournamentId) || !utc(value.startsAt)
    || (input && Object.keys(value).sort().join(",") !== "startsAt,targetKind,tournamentId")) return null;
  return { targetKind: value.targetKind, tournamentId: value.tournamentId, startsAt: value.startsAt };
}

function exact(values, expected) {
  const aliases = values.filter(value => value !== undefined);
  return aliases.length > 0 && aliases.every(value => value === expected);
}

function ordinaryType(directionId, typeId) {
  if (directionId === 7291 || directionId <= 0 || typeId <= 0) return false;
  return typeId === 2349 ? [6246, 6306].includes(directionId) : [839, 1013].includes(typeId) || [2617, 3284, 4769].includes(directionId);
}

export function validResidencyTournamentSnapshot(snapshot) {
  return Boolean(residencyTournamentSelection(snapshot) && [snapshot.exerciseId, snapshot.providerClientId, snapshot.stationId,
    snapshot.roomId].every(isUuid) && utc(snapshot.endsAt) && utc(snapshot.cutoffAt)
    && Date.parse(snapshot.endsAt) - Date.parse(snapshot.startsAt) === snapshot.durationMinutes * 60_000
    && Date.parse(snapshot.cutoffAt) <= Date.parse(snapshot.startsAt)
    && Number.isSafeInteger(snapshot.durationMinutes) && snapshot.durationMinutes > 0 && snapshot.durationMinutes <= 1440
    && Number.isSafeInteger(snapshot.mappingRevision) && snapshot.mappingRevision > 0
    && Number.isSafeInteger(snapshot.directionId) && Number.isSafeInteger(snapshot.typeId)
    && ordinaryType(snapshot.directionId, snapshot.typeId));
}

export async function resolveResidencyTournamentTarget(raw, sources, now) {
  const target = residencyTournamentSelection(raw);
  if (!target || Date.parse(target.startsAt) <= now()) return null;
  const holder = await sources.profile();
  const mapping = await sources.readTournament(target.tournamentId);
  if (!record(mapping) || mapping.tournamentId !== target.tournamentId || mapping.checkoutKind !== "ordinary"
    || mapping.startsAt !== target.startsAt || !isUuid(mapping.exerciseId) || isClosed(mapping)) return null;
  const exercise = await sources.exercise(mapping.exerciseId);
  if (!record(exercise) || isClosed(exercise) || !exact([exercise.id, exercise.exerciseId], mapping.exerciseId)
    || !exact([exercise.studioId, exercise.studio?.id], mapping.stationId)
    || !exact([exercise.roomId, exercise.room?.id], mapping.roomId)
    || !exact([exercise.typeId, exercise.type?.id], mapping.typeId)
    || !exact([exercise.directionId, exercise.direction?.id], mapping.directionId)) return null;
  const dateAliasesMatch = (values, instant) => values.some(value => value !== undefined)
    && values.every(value => value === undefined || Date.parse(value) === Date.parse(instant));
  if (!dateAliasesMatch([exercise.timeFrom, exercise.startsAt], mapping.startsAt)
    || !dateAliasesMatch([exercise.timeTo, exercise.endsAt], mapping.endsAt)) return null;
  const snapshot = { ...target, providerClientId: holder?.clientId, exerciseId: mapping.exerciseId,
    stationId: mapping.stationId, roomId: mapping.roomId, typeId: mapping.typeId, directionId: mapping.directionId,
    durationMinutes: (Date.parse(mapping.endsAt) - Date.parse(mapping.startsAt)) / 60_000,
    endsAt: mapping.endsAt, cutoffAt: mapping.cutoffAt, mappingRevision: mapping.mappingRevision };
  return validResidencyTournamentSnapshot(snapshot) && Date.parse(snapshot.cutoffAt) > now() ? snapshot : null;
}
