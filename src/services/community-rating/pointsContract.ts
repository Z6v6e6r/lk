import type { MonthlyPoints } from "./points.ts";
import { getCommunityRatingMonthStartTs } from "./contract.ts";

export const POINTS_VERSION = "community-rating-v2.0.0";
export const POINTS_START = Date.parse("2027-01-01T00:00:00+03:00");

export interface LeagueGameResult {
  date: string;
  setsWon: number;
  setsLost: number;
  gamesWonCount: number;
  gamesLostCount: number;
  points?: number;
}

// Also embedded in the Node-RED reader. Keep this projection self-contained.
// Older snapshots or incomplete lists still have a valid monthly score.
export function projectGameResults(value: unknown, month: unknown, played: number, gamesScore: number): LeagueGameResult[] | undefined {
  if (!Array.isArray(value) || !played || value.length !== played || typeof month !== "string") return;
  const results: LeagueGameResult[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return;
    const { date, setsWon, setsLost, gamesWonCount, gamesLostCount } = item;
    if (typeof date !== "string" || date.length !== 10 || date.slice(0, 7) !== month
      || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date
      || ![setsWon, setsLost, gamesWonCount, gamesLostCount].every(n => Number.isSafeInteger(n) && n >= 0)) return;
    results.push({ date, setsWon, setsLost, gamesWonCount, gamesLostCount });
  }
  // Keep old scorelines readable. Show contributions only as a complete, reconciled set.
  const thousandths = (n: number) => Math.round(n * 1000);
  const validScore = (n: number) => Number.isFinite(n) && Number.isSafeInteger(thousandths(n))
    && thousandths(n) / 1000 === n;
  if (validScore(gamesScore) && value.every(item => validScore(item.points))
    && value.reduce((sum, item) => sum + thousandths(item.points), 0) === thousandths(gamesScore)) {
    results.forEach((result, i) => { result.points = value[i].points; });
  }
  return results;
}

export function isPointsResult(value: unknown): value is MonthlyPoints {
  if (!value || typeof value !== "object") return false;
  const { results, bonus, wins } = value as MonthlyPoints;
  return Array.isArray(results) && results.length > 0 && [0, 150, 300].includes(bonus)
    && Number.isInteger(wins) && wins >= 0 && wins <= results.length
    && results.every((r, i) => r && r.counted === (i < 6) && Number.isSafeInteger(r.start)
      && Number.isSafeInteger(r.place) && r.place > 0 && Number.isSafeInteger(r.points)
      && Number.isSafeInteger(r.diff) && Number.isSafeInteger(r.pointsFor) && Number.isSafeInteger(r.matchesWon));
}

export function isCurrentPointsMonth(month: unknown, updatedAt: string | null, empty: boolean, nowTs: number) {
  const start = getCommunityRatingMonthStartTs(nowTs);
  const updated = Date.parse(updatedAt ?? "");
  return start >= POINTS_START && nowTs - Math.max(start, updated) <= 2700000
    && month === new Date(start + 10800000).toISOString().slice(0, 7)
    && updated <= nowTs && (updated >= start || (empty && updated >= start - 31 * 86400000));
}

export function matchesPointsMonth(month: unknown, updatedAt: string | null, empty: boolean,
  nowTs: number, requestedStart: number) {
  const current = getCommunityRatingMonthStartTs(nowTs);
  if (requestedStart === current) return isCurrentPointsMonth(month, updatedAt, empty, nowTs);
  if (!Number.isFinite(requestedStart) || requestedStart < POINTS_START || requestedStart >= current
    || getCommunityRatingMonthStartTs(requestedStart) !== requestedStart) return false;
  const updated = Date.parse(updatedAt ?? "");
  return month === new Date(requestedStart + 10800000).toISOString().slice(0, 7)
    && updated <= nowTs && getCommunityRatingMonthStartTs(updated) > requestedStart;
}
