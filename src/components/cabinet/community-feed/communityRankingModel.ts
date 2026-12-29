import { getCommunityRatingMonthStartTs } from "../../../services/community-rating/contract.ts";
import { POINTS_START } from "../../../services/community-rating/pointsContract.ts";

// Round half points away from zero, as in Intl.NumberFormat, without displaying −0.
export function roundLeaguePoints(value: number) {
  if (!Number.isFinite(value) || Math.abs(value) < 0.5) return 0;
  return Math.sign(value) * Math.round(Math.abs(value));
}

export function leagueMonths(latest: number) {
  const months: number[] = [];
  for (let ts = latest; ts >= POINTS_START; ts = getCommunityRatingMonthStartTs(ts - 1)) {
    months.push(ts);
  }
  return months;
}

export type CommunityRankingTypeId = "overall" | "dynamics" | "games" | "tournaments";

export interface CommunityRankingRowModel {
  rank: number;
  id: string | null;
  phone: string | null;
  name: string;
  avatar: string | null;
  role: string;
  currentLevel: number;
  matchesPlayed: number;
  matchesWon: number;
  matchesLost: number;
  setsWon: number;
  setsLost: number;
  gamesWon: number;
  gamesLost: number;
  gamesDiff: number;
  ratingDeltaSum: number;
  lastRatingDelta: number | null;
  lastRatingChangedAt: string | null;
  gamesRawScore: number;
  gamesReliabilityFactor: number;
  gamesScore: number;
  gamesNormalized: number;
  activityScore: number;
  visitsAttended: number;
  gameResults?: import("../../../services/community-rating/pointsContract").LeagueGameResult[];
  monthlyPoints?: import("../../../services/community-rating/points").MonthlyPoints;
  tournamentsPlayed: number;
  tournamentMatchesWon: number;
  tournamentPointsScored: number;
  tournamentPointsDiff: number;
  bestPlace: number | null;
  averagePlace: number | null;
  tournamentRawScore: number;
  tournamentReliabilityFactor: number;
  tournamentScore: number;
  tournamentNormalized: number;
  overallScore: number;
  lastActivityAt: string | null;
}

export const PARTICIPATION_STEPS = [1, 2, 3, 4, 5, 6, 7, 8] as const;

export function participationStatus(count: number) {
  if (count >= 8) return "Оба бонуса получены";
  const remaining = (count < 4 ? 4 : 8) - count;
  return `Ещё ${remaining} ${remaining === 1 ? "турнир" : "турнира"} до бонуса`;
}

// The API lists the best scores first. The bonus track follows tournament dates.
export function participationOrder<T extends { start: number }>(results: readonly T[]) {
  return [...results].sort((a, b) => a.start - b.start).slice(0, PARTICIPATION_STEPS.length);
}

export const LEAGUE_TABS = [
  { id: "tournaments", label: "Рейтинг Лиг" },
  { id: "games", label: "Игры" },
  { id: "overall", label: "Итоги Лиги" },
] as const;

type LeagueRow = Pick<CommunityRankingRowModel, "id" | "rank" | "name" | "matchesPlayed" | "matchesWon" |
  "matchesLost" | "gameResults" | "gamesScore" | "tournamentsPlayed" | "tournamentScore" | "monthlyPoints" | "overallScore">;

// Only the stable player ID connects two scores. A missing discipline contributes zero.
export function leagueStandings<T extends LeagueRow>(league: T[], games: T[], tab: CommunityRankingTypeId): T[] {
  const leagueById = new Map(league.filter(r => r.id && r.tournamentsPlayed > 0).map(r => [r.id, r]));
  const gamesById = new Map(games.filter(r => r.id && r.matchesPlayed > 0).map(r => [r.id, r]));
  const ids = new Set([...leagueById.keys(), ...gamesById.keys()]);
  const rows: T[] = [];
  for (const id of ids) {
    const tournament = leagueById.get(id);
    const game = gamesById.get(id);
    if ((tab === "games" && !game) || (tab === "tournaments" && !tournament)) continue;
    const base = tournament ?? game;
    if (!base) continue;
    const tournamentScore = tournament?.tournamentScore ?? 0;
    const gamesScore = game?.gamesScore ?? 0;
    const total = Math.round((tournamentScore + gamesScore) * 1000) / 1000;
    rows.push({
      ...base, gamesScore, gameResults: game?.gameResults, tournamentScore, monthlyPoints: tournament?.monthlyPoints,
      matchesPlayed: game?.matchesPlayed ?? 0, matchesWon: game?.matchesWon ?? 0, matchesLost: game?.matchesLost ?? 0,
      tournamentsPlayed: tournament?.tournamentsPlayed ?? 0,
      overallScore: tab === "games" ? gamesScore : tab === "tournaments" ? tournamentScore : total,
    });
  }
  const wins = (row: T) => tab === "games" ? 0 : row.monthlyPoints?.wins ?? 0;
  rows.sort((a, b) => b.overallScore - a.overallScore || wins(b) - wins(a)
    || a.name.localeCompare(b.name, "ru") || String(a.id).localeCompare(String(b.id)));
  rows.forEach((row, i) => {
    const prev = rows[i - 1];
    row.rank = prev && row.overallScore === prev.overallScore && wins(row) === wins(prev) ? prev.rank : i + 1;
  });
  return rows;
}
