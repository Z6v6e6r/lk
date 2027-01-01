import { buildAmericanoStandings, type AmericanoStandingsRound, type PairedMexicanoPairAssignment } from "../../components/tournaments/americanoLab.ts";
import { readPairedAmericanoCycles } from "../../components/tournaments/tournamentLifecycle.ts";
import { parseAmericanoStandingsSortMode } from "../../components/tournaments/tournamentManagerConfig.ts";
import type { TournamentStanding } from "./facts.ts";

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

// The final standings supply totals. Only completed matches in counted cycles
// can break a tie between pairs. Never generate a schedule from missing rounds.
function countedRounds(tournament: Record<string, unknown>, params: Record<string, unknown>,
  partner: Map<string, string>): AmericanoStandingsRound[] | null {
  const raw = tournament.rounds ?? [];
  if (!Array.isArray(raw)) return null;
  let count = raw.length;
  if (params.pairedAmericanoCycles != null) {
    const cycles = readPairedAmericanoCycles(params);
    if (cycles?.phase !== "finished" || !cycles.completedCycles) return null;
    count = cycles.completedCycles * cycles.roundsPerCycle;
    if (count > raw.length) return null;
  }
  const team = (value: unknown) => {
    if (!Array.isArray(value) || value.length !== 2) return null;
    const ids = value.map(v => text(record(v) ? v.id : v));
    return partner.get(ids[0]) === ids[1] ? ids.map(id => ({ id, name: id })) : null;
  };
  const rounds: AmericanoStandingsRound[] = [];
  for (const round of raw.slice(0, count)) {
    if (!record(round) || !Array.isArray(round.matches)) return null;
    const matches: AmericanoStandingsRound["matches"] = [];
    for (const match of round.matches) {
      if (!record(match)) return null;
      const { score1, score2 } = match;
      if (score1 == null || score2 == null) continue;
      const pair1 = team(match.pair1), pair2 = team(match.pair2);
      if (!pair1 || !pair2 || pair1.some(a => pair2.some(b => a.id === b.id))
        || typeof score1 !== "number" || !Number.isSafeInteger(score1) || score1 < 0
        || typeof score2 !== "number" || !Number.isSafeInteger(score2) || score2 < 0) return null;
      matches.push({ pair1, pair2, score1, score2 });
    }
    rounds.push({ id: String(rounds.length), byes: [], matches });
  }
  return rounds;
}

// undefined keeps the individual protocol. null rejects an ambiguous paired
// protocol rather than paying podium bonuses according to individual row order.
export function monthlyPairPlaces(tournament: Record<string, unknown>, rows: TournamentStanding[]) {
  const params = record(tournament.params) ? tournament.params : {};
  const type = text(tournament.tournamentType || params.tournamentType).toLowerCase();
  if (type !== "paired_americano" && type !== "paired_mexicano"
    && text(params.tournamentSubtype).toLowerCase() !== "paired"
    && text(params.mexicanoMode).toLowerCase() !== "paired") return undefined;

  const pairs = params.pairAssignments;
  if (!Array.isArray(pairs) || !pairs.length) return null;
  const partner = new Map<string, string>();
  const assignments: PairedMexicanoPairAssignment[] = [];
  const active = new Set(rows.map(r => r.id));
  if (active.size !== rows.length || active.has(null)) return null;
  for (const pair of pairs) {
    if (!Array.isArray(pair) || pair.length !== 2) return null;
    const [a, b] = pair.map(text);
    if (!a || !b || a === b || partner.has(a) || partner.has(b)) return null;
    partner.set(a, b);
    partner.set(b, a);
    if (active.has(a) !== active.has(b)) return null;
    if (active.has(a)) assignments.push([a, b]);
  }
  if (assignments.length * 2 !== rows.length) return null;
  const rounds = countedRounds(tournament, params, partner);
  if (!rounds) return null;

  // Use the same comparator, head-to-head rules and pair seed as the tournament page.
  const totals = Object.fromEntries(rows.map(row => [row.id!, {
    pointsFor: row.pointsFor, pointsAgainst: row.pointsAgainst, wins: row.wins,
    tournamentPoints: row.totalPoints ?? row.pointsFor,
  }]));
  const standings = buildAmericanoStandings(rows.map(r => ({ id: r.id!, name: r.name })), rounds, totals, {
    rankByPairs: true, pairAssignments: assignments, sortMode: parseAmericanoStandingsSortMode(params),
  });
  return new Map(standings.rows.map(row => [row.id, row.rank]));
}
