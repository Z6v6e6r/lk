import type { MonthlyPoints } from "./points.ts";
import { getCommunityRatingMonthStartTs } from "./contract.ts";

export const POINTS_VERSION = "community-rating-v2.0.0";
export const POINTS_START = Date.parse("2027-01-01T00:00:00+03:00");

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
