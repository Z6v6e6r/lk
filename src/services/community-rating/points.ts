import { createHash } from "node:crypto";
import { extractCommunityRatingFacts, extractCommunityRatingMemberSeeds, resolveCommunityRatingTournamentPostLinkId, type CommunityRatingFact } from "./facts.ts";
import { monthlyPairPlaces } from "./pairPlaces.ts";
import { calculateGamesScore } from "./calculations.ts";
import { buildCommunityRatingAggregates } from "./aggregates.ts";
import { assignLeagueResults } from "./league.ts";
import { isTimeForFriendsLeague, readTimeForFriendsLeagueExercise, TIME_FOR_FRIENDS_LEAGUE_DIVISION_ID, TIME_FOR_FRIENDS_LEAGUE_TITLE } from "./timeForFriendsLeague.ts";
import { communityMonthWindow, publicRankingRow } from "./monthlyContract.ts";
import { parseCommunityTypeSettings } from "../community-policy.ts";
import type { CommunityRatingSourceData } from "./recalculation.ts";

import { POINTS_VERSION, type LeagueGameResult } from "./pointsContract.ts";
export interface TournamentResult {
  start: number;
  place: number;
  diff: number;
  pointsFor: number;
  matchesWon: number;
}
export interface MonthlyPoints {
  wins: number;
  bonus: number;
  results: Array<TournamentResult & { points: number; counted: boolean }>;
}

const participation = 150;
const placeBonus = (place: number) => [0, 300, 200, 100][place] ?? 0;

export function scoreMonth(entries: TournamentResult[]): MonthlyPoints {
  return scoreEntries(entries);
}

function scoreEntries<T extends TournamentResult>(entries: T[]) {
  const results = entries.map(entry => ({
    ...entry,
    points: participation + entry.diff + placeBonus(entry.place),
    counted: false,
  })).sort((a, b) => b.points - a.points || a.start - b.start || a.place - b.place || b.diff - a.diff);
  for (const result of results.slice(0, 6)) result.counted = true;
  return {
    wins: results.filter(row => row.place === 1).length,
    bonus: (entries.length >= 4 ? 150 : 0) + (entries.length >= 8 ? 150 : 0),
    results,
  };
}

type TournamentFact = Extract<CommunityRatingFact, { eventType: "tournament" }>;
// Match LK2 legacy-games-adapter's public tournament UUID. Never expose a raw provider key.
function publicTournamentId(eventId: string) {
  const bytes = createHash("sha256").update("phub-public-tournament-v1:" + eventId).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = bytes.toString("hex");
  return [hex.slice(0,8), hex.slice(8,12), hex.slice(12,16), hex.slice(16,20), hex.slice(20)].join("-");
}

interface PlayerTournamentPoints extends Pick<TournamentResult, "start" | "diff" | "place"> {
  playerId: string;
  tournamentId: string;
  participation: number;
  placeBonus: number;
  total: number;
  counted: boolean;
}

export function rankMonth(facts: TournamentFact[], personal?: PlayerTournamentPoints[]) {
  const players = new Map<string, Map<string, TournamentFact>>();
  for (const fact of facts) {
    const events = players.get(fact.playerKey) ?? new Map<string, TournamentFact>();
    events.set(fact.eventId, fact);
    players.set(fact.playerKey, events);
  }
  const rows = [...players.values()].map(events => {
    const ordered = [...events.values()].sort((a, b) => a.eventId.localeCompare(b.eventId));
    const first = ordered[0];
    const scored = scoreEntries(ordered.map(({ eventId, eventStartedAtTs, metrics }) => ({
      eventId,
      start: eventStartedAtTs!, place: metrics.place, diff: metrics.tournamentPointsDiff,
      pointsFor: metrics.tournamentPointsScored, matchesWon: metrics.tournamentMatchesWon,
    })));
    // Keep identifiers out of the public leaderboard, including all division rows.
    const monthlyPoints: MonthlyPoints = {
      ...scored,
      results: scored.results.map(({ eventId, ...result }) => {
        if (personal && first.playerId) {
          const { start, place, diff, points, counted } = result;
          personal.push({ playerId: first.playerId, tournamentId: publicTournamentId(eventId),
            start, place, diff, participation, placeBonus: placeBonus(place), total: points, counted });
        }
        return result;
      }),
    };
    const overallScore = monthlyPoints.results.reduce((sum, result) =>
      sum + (result.counted ? result.points : 0), monthlyPoints.bonus);
    return {
      rank: 0, playerId: first.playerId, playerName: publicRankingRow(first).playerName,
      avatarUrl: first.playerAvatarUrl, currentLevel: first.currentLevel, monthlyPoints,
      tournamentsPlayed: ordered.length, totalEventsPlayed: ordered.length,
      tournamentMatchesWon: monthlyPoints.results.reduce((sum, r) => sum + r.matchesWon, 0),
      tournamentPointsScored: monthlyPoints.results.reduce((sum, r) => sum + r.pointsFor, 0),
      tournamentPointsDiff: monthlyPoints.results.reduce((sum, r) => sum + r.diff, 0),
      bestPlace: Math.min(...monthlyPoints.results.map(r => r.place)),
      overallScore, tournamentScore: overallScore,
    };
  }).sort((a, b) => b.overallScore - a.overallScore || b.monthlyPoints.wins - a.monthlyPoints.wins
    || a.playerName.localeCompare(b.playerName, "ru") || String(a.playerId).localeCompare(String(b.playerId)));
  rows.forEach((row, i) => {
    const prev = rows[i - 1];
    row.rank = prev && prev.overallScore === row.overallScore && prev.monthlyPoints.wins === row.monthlyPoints.wins
      ? prev.rank : i + 1;
  });
  return rows;
}

// The period is part of the existing unique snapshot index. Never replace a v1 document.
export function pointsKey(communityId: string, month: string) {
  return { communityId, period: "month:" + month, tab: "overall", calculationVersion: POINTS_VERSION };
}

// A repost can keep an old calendar date. Share only validated starts belonging
// to this exercise in this League, without applying the legacy direction filter.
function withLeagueStarts(posts: CommunityRatingSourceData["feedPosts"]) {
  const starts = new Map<string, string>();
  for (const post of posts) {
    if (post.archived === true) continue;
    const id = resolveCommunityRatingTournamentPostLinkId(post);
    const verified = readTimeForFriendsLeagueExercise(post.timeForFriendsLeagueExercise, id);
    if (!verified) continue;
    const previous = starts.get(id);
    if (previous && Date.parse(previous) !== Date.parse(verified.startsAt)) {
      throw new Error("POINTS_CONFLICTING_LEAGUE_START");
    }
    starts.set(id, verified.startsAt);
  }
  return posts.map(post => {
    const startAt = starts.get(resolveCommunityRatingTournamentPostLinkId(post));
    return startAt ? { ...post, startAt } : post;
  });
}

// Keep the game slice separate from tournament rows used by the public top and CUP.
function leagueGamesForMonth(source: CommunityRatingSourceData, communityId: string,
  window: ReturnType<typeof communityMonthWindow>, nowTs: number, updatedAt: string) {
  const feedPosts = source.feedPosts.filter(p => p.kind === "GAME" && p.communityId === communityId);
  const facts = extractCommunityRatingFacts({ ...source, feedPosts, visits: [], tournaments: [], monthlyPoints: true, collectedAt: updatedAt })
    .filter(f => f.eventType === "game" && f.playerId && f.occurredAtTs >= window.fromTs
      && f.occurredAtTs < window.untilTs && f.occurredAtTs <= nowTs);
  const byPlayer = new Map<string, Extract<CommunityRatingFact, { eventType: "game" }>[]>();
  for (const fact of [...facts].sort((a, b) => a.occurredAtTs - b.occurredAtTs)) {
    if (fact.eventType !== "game") continue;
    const playerGames = byPlayer.get(fact.playerKey) ?? [];
    playerGames.push(fact);
    byPlayer.set(fact.playerKey, playerGames);
  }
  return buildCommunityRatingAggregates({ communityId, facts, period: "all", nowTs, updatedAt })
    .map(row => {
      const { playerName, avatarUrl } = publicRankingRow(row);
      const gameResults = byPlayer.get(row.playerKey)?.map((fact): LeagueGameResult => {
        const { setsWon, setsLost, gamesWonCount, gamesLostCount } = fact.metrics;
        // The same monthly reliability factor applies to every match, including the first.
        const { gamesScore: points } = calculateGamesScore({
          ...fact.metrics,
          levelDelta: Number.isFinite(fact.ratingDelta) ? fact.ratingDelta : fact.metrics.levelDelta,
          gamesPlayed: row.gamesPlayed,
        });
        return {
          date: new Date(fact.occurredAtTs + 10800000).toISOString().slice(0, 10),
          setsWon, setsLost, gamesWonCount, gamesLostCount, points,
        };
      });
      return {
        playerId: row.playerId, playerName, avatarUrl,
        gamesPlayed: row.gamesPlayed, gamesWon: row.gamesWon, gamesLost: row.gamesLost,
        gamesScore: row.gamesScore, gameResults,
      };
    });
}

export function buildPointsSnapshot(source: CommunityRatingSourceData, periodTs: number, nowTs: number) {
  const { community } = source;
  const communityId = String(community.id ?? "").trim();
  if (!communityId || community.archived === true) throw new Error("POINTS_INVALID_COMMUNITY");
  const window = communityMonthWindow(periodTs);
  const updatedAt = new Date(nowTs).toISOString();
  const official = isTimeForFriendsLeague(community);
  const pointsWindow = { fromTs: window.fromTs, untilTs: window.untilTs, invalidRows: 0, nonMembers: 0, pairPlaces: monthlyPairPlaces };
  const posts = source.feedPosts.filter(p => p.kind === "TOURNAMENT" && p.communityId === communityId);
  const input = { ...source, games: [], visits: [], collectedAt: updatedAt, monthlyPoints: true, pointsWindow,
    feedPosts: official ? withLeagueStarts(posts) : posts };
  // The January policy includes all finalized community tournaments in the official league.
  // The legacy 5278 publication filter remains confined to v1.
  const extracted = extractCommunityRatingFacts(input);
  const facts = extracted.filter((f): f is TournamentFact =>
    f.eventType === "tournament" && f.eventStartedAtTs != null && f.eventStartedAtTs >= window.fromTs
    && f.eventStartedAtTs < window.untilTs && f.eventStartedAtTs <= nowTs && f.occurredAtTs <= nowTs);
  const playerTournamentPoints: PlayerTournamentPoints[] = [];
  let rows = rankMonth(facts, playerTournamentPoints);
  const leagueTables = [];
  if (official) {
    leagueTables.push({ id: TIME_FOR_FRIENDS_LEAGUE_DIVISION_ID, name: TIME_FOR_FRIENDS_LEAGUE_TITLE, rows });
  } else if (community.communityType === "LEAGUE") {
    const divisions = parseCommunityTypeSettings("LEAGUE", community.typeSettings).divisions!;
    const assigned = assignLeagueResults({ community, facts, existing: source.leagueResults,
      ratingEvents: source.ratingEvents, records: source.tournaments, nowIso: updatedAt });
    const byId = new Map(divisions.map(d => [d.id, d]));
    for (const fact of assigned.facts) {
      if (fact.leagueDivision && !byId.has(fact.leagueDivision.id)) byId.set(fact.leagueDivision.id, fact.leagueDivision);
    }
    // Division tables replace the overall ranking, including the top-six cutoff.
    if (byId.size) playerTournamentPoints.length = 0;
    for (const division of byId.values()) {
      const subset = assigned.facts.filter((f): f is TournamentFact => f.eventType === "tournament" && f.leagueDivision?.id === division.id);
      leagueTables.push({ id: division.id, name: division.name, rows: rankMonth(subset, playerTournamentPoints) });
    }
  }
  if (leagueTables.length) rows = leagueTables[0].rows;
  return {
    ...pointsKey(communityId, window.month), month: window.month, from: window.from, until: window.until,
    diagnostics: { invalidRows: pointsWindow.invalidRows, nonMembers: pointsWindow.nonMembers },
    prewarm: nowTs < window.fromTs, updatedAt, updatedAtTs: nowTs, dataThrough: updatedAt, sourceVersion: "tournament-standings-v2",
    ...(official ? { leagueGames: leagueGamesForMonth(source, communityId, window, nowTs, updatedAt) } : {}),
    rows, leagueTables, playerTournamentPoints, activeMembers: rows.length, totalMembers: extractCommunityRatingMemberSeeds(source).length,
    tournamentsCount: new Set(facts.map(f => f.eventId)).size,
  };
}
