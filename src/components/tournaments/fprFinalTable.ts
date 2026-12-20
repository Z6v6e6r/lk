export interface FprFinalTableRow {
  id: string;
  name: string;
  rank: number;
  wins: number;
  pointsFor: number;
}

export interface FprFinalTable {
  version: 1;
  sourceExerciseId: string;
  cupTournamentId: string;
  communityId: string;
  publicationId: string;
  finishedAt: string;
  roundsPlayed: number;
  rows: FprFinalTableRow[];
}

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const boundedText = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 256 && value.trim() === value;
const integer = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;

/** Read the operator-owned result of a fully played event whose pairings were lost. */
export function readFprFinalTable(tournament: unknown): FprFinalTable | null {
  if (!record(tournament) || tournament.tournamentType !== "fpr_6x25" || tournament.archived === true
    || !record(tournament.params) || tournament.params.fpr6x25 != null || tournament.params.autoFinish != null
    || !Array.isArray(tournament.rounds) || tournament.rounds.length !== 0) return null;
  const table = tournament.fprFinalTable;
  const audit = tournament.fprFinalTableAudit;
  if (!record(table) || table.version !== 1 || !boundedText(table.sourceExerciseId)
    || !boundedText(table.cupTournamentId) || !/^[a-f0-9]{24}$/i.test(table.cupTournamentId)
    || (tournament.tournamentId !== table.cupTournamentId && tournament.tournamentId !== table.sourceExerciseId)
    || table.sourceExerciseId !== tournament.params.sourceExerciseId
    || table.sourceExerciseId !== tournament.exerciseId
    || !boundedText(table.communityId) || !boundedText(table.publicationId)
    || !boundedText(table.finishedAt) || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(table.finishedAt)
    || !Number.isFinite(Date.parse(table.finishedAt)) || !integer(table.roundsPlayed, 6, 8)
    || !Array.isArray(table.rows) || table.rows.length < 4 || table.rows.length > 28
    || table.rows.length % 4 !== 0) return null;
  if (!record(audit) || !boundedText(audit.operationId) || typeof audit.evidenceSha256 !== "string"
    || !/^[a-f0-9]{64}$/.test(audit.evidenceSha256) || typeof audit.importedAt !== "string"
    || !Number.isFinite(Date.parse(audit.importedAt)) || Date.parse(audit.importedAt) < Date.parse(table.finishedAt)) return null;

  const roundsPlayed = table.roundsPlayed;
  const ids = new Set<string>();
  const rows: FprFinalTableRow[] = [];
  for (const raw of table.rows) {
    if (!record(raw) || !boundedText(raw.id) || ids.has(raw.id) || !boundedText(raw.name)
      || raw.rank !== rows.length + 1 || !integer(raw.wins, 0, roundsPlayed)
      || !integer(raw.pointsFor, raw.wins * 13, raw.wins * 25 + (roundsPlayed - raw.wins) * 12)) return null;
    const previous = rows.at(-1);
    if (previous && (raw.wins > previous.wins || (raw.wins === previous.wins && raw.pointsFor > previous.pointsFor))) return null;
    ids.add(raw.id);
    rows.push({ id: raw.id, name: raw.name, rank: raw.rank, wins: raw.wins, pointsFor: raw.pointsFor });
  }
  const halfMatches = rows.length * roundsPlayed / 2;
  if (rows.reduce((sum, row) => sum + row.wins, 0) !== halfMatches
    || rows.reduce((sum, row) => sum + row.pointsFor, 0) !== 25 * halfMatches) return null;
  if (!Array.isArray(tournament.participants) || tournament.participants.length !== rows.length) return null;
  const participantIds = new Set(tournament.participants.map(player => record(player) ? player.id : null));
  if (participantIds.size !== ids.size || rows.some(row => !participantIds.has(row.id))) return null;
  return {
    version: 1, sourceExerciseId: table.sourceExerciseId, cupTournamentId: table.cupTournamentId, communityId: table.communityId,
    publicationId: table.publicationId, finishedAt: table.finishedAt, roundsPlayed, rows,
  };
}
