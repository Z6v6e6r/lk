import assert from "node:assert/strict";
import test from "node:test";
import { createTimeForFriendsLeagueSourceVerifier } from "../lib/timeForFriendsLeagueSources.mjs";
import { buildCommunityRatingRecalculationPlan } from "../../src/services/community-rating/recalculation.ts";
import { isTimeForFriendsLeague, TIME_FOR_FRIENDS_LEAGUE_SETTINGS } from "../../src/services/community-rating/timeForFriendsLeague.ts";

const pilotId = "community_1784208972440_друзья-селигерская";
const nowTs = Date.parse("2026-12-22T12:00:00+03:00");
const decemberStart = "2026-12-01T00:00:00+03:00";
const novemberEnd = "2026-11-30T23:59:59+03:00";
const exactId = (n: number) => `c8cc8bbe-f0f0-4c50-90e5-${String(n).padStart(12, "0")}`;
const tournament = (n: number, startAt = decemberStart) => ({
  tournamentId: exactId(n), startAt,
  summary: { finishedAt: "2026-12-01T09:00:00+03:00" },
  standings: [{ id: "p1", place: 1, wins: 4, pointsFor: 24, pointsAgainst: 7 }],
});
const post = (n: number, startAt = decemberStart) => ({
  _id: String(n), id: String(n), communityId: pilotId, kind: "TOURNAMENT", archived: false, source: "ADMIN_PANEL", startAt,
  details: { publicTournament: { exerciseId: exactId(n) } },
});
const effect = (n: number, directionId = "5278", startsAt = decemberStart) => ({
  exerciseId: exactId(n), directionId, stationId: "viva-station", startsAt,
});
const community = {
  id: pilotId, communityType: "LEAGUE", typeSettings: TIME_FOR_FRIENDS_LEAGUE_SETTINGS,
  typeSettingsEffectiveAt: "2026-12-08T12:00:00+03:00", typeSettingsRevision: 1,
  members: [{ id: "p1", name: "Игрок пилота" }],
};
const plan = (feedPosts: Record<string, unknown>[], when = nowTs) => buildCommunityRatingRecalculationPlan({
  communityId: pilotId, nowTs: when, periods: ["month", "all"], tabs: ["overall", "tournaments"],
  source: { community, feedPosts, games: [], tournaments: [1, 2, 3, 4, 5, 6].map(n => tournament(n)),
    visits: [], ratingEvents: [], ratingStates: [] },
});
function snapshots(result: ReturnType<typeof plan>) {
  return result.batch.operations.community_rating_snapshots.flatMap(op => "replaceOne" in op
    ? [op.replaceOne.replacement as typeof op.replaceOne.replacement & { leagueTables?: Array<{rows: typeof op.replaceOne.replacement.rows}> }] : []);
}

test("one pilot counts exact 5278 from Moscow midnight; ordinary rating still uses its normal inputs", () => {
  assert.equal(isTimeForFriendsLeague(community), true);
  assert.equal(isTimeForFriendsLeague({ ...community, id: "other" }), false);
  assert.equal(isTimeForFriendsLeague({ ...community, communityType: "FRIENDS" }), false);
  const first = { ...post(1, novemberEnd), timeForFriendsLeagueExercise: effect(1) };
  const rootValidated = {
    ...post(5), relatedTournamentId: exactId(5),
    serverValidation: { version: "tff-publication-validation-v1", status: "NOT_APPLICABLE",
      directionId: "5278", stationId: "viva-station", tournamentId: exactId(5) },
  };
  const feed = [
    first,
    { ...post(1), _id: "duplicate", id: "duplicate" },
    { ...post(2), timeForFriendsLeagueExercise: effect(2, "5280") },
    { ...post(3), timeForFriendsLeagueExercise: effect(3, "5278", novemberEnd) },
    { ...post(4), timeForFriendsLeagueExercise: effect(3) },
    rootValidated,
    { ...post(6), timeForFriendsLeagueExercise: effect(6) },
  ];
  const rows = snapshots(plan(feed));
  const tournamentMonth = rows.find(snapshot => snapshot.tab === "tournaments" && snapshot.period === "month")!;
  assert.equal(tournamentMonth.rows[0].tournamentsPlayed, 6);
  const table = tournamentMonth.leagueTables?.[0];
  assert.ok(table);
  assert.equal(table.rows.length, 1);
  assert.equal(table.rows[0].tournamentsPlayed, 2);
  assert.equal(table.rows[0].gamesPlayed, 0);
  assert.equal(rows.find(snapshot => snapshot.tab === "overall")!.leagueTables, undefined);

  const januaryRows = snapshots(plan(feed, Date.parse("2027-01-01T08:00:00+03:00")));
  assert.equal(januaryRows.find(snapshot => snapshot.tab === "tournaments" && snapshot.period === "month")!
    .leagueTables?.[0].rows.length, 0);
  assert.equal(januaryRows.find(snapshot => snapshot.tab === "tournaments" && snapshot.period === "all")!
    .leagueTables?.[0].rows[0].tournamentsPlayed, 2);
});

test("CUP publications use bounded exact Viva GET and retain only acknowledged exercise metadata", async () => {
  const feedPosts: Record<string, unknown>[] = [post(1), post(2), post(3), post(4)];
  const result = plan(feedPosts);
  const queried: string[] = [];
  const writes: { filter: Record<string, unknown>; update: Record<string, unknown> }[] = [];
  const verifier = createTimeForFriendsLeagueSourceVerifier({
    dryRun: false, maxReads: 3,
    posts: { updateOne: async (filter, update) => {
      writes.push({ filter, update });
      return { acknowledged: true, matchedCount: filter._id === "2" ? 0 : 1 };
    } },
    fetchImpl: async (url, options) => {
      assert.equal(options.method, "GET");
      assert.equal(options.redirect, "error");
      const exerciseId = new URL(url).pathname.split("/").at(-1)!;
      queried.push(exerciseId);
      return Response.json({ id: exerciseId === exactId(3) ? exactId(1) : exerciseId,
        direction: { id: exerciseId === exactId(2) ? 5280 : 5278 },
        studio: { id: "viva-station" }, timeFrom: decemberStart });
    },
  });
  assert.equal(await verifier.verify(result.source, result.facts), true);
  assert.deepEqual(queried, [exactId(1), exactId(2), exactId(3)]);
  assert.equal(writes.length, 2);
  assert.equal(writes[0].filter.communityId, pilotId);
  assert.deepEqual(feedPosts[0].timeForFriendsLeagueExercise, effect(1));
  assert.equal(feedPosts[1].timeForFriendsLeagueExercise, undefined);
  assert.equal(feedPosts[2].timeForFriendsLeagueExercise, undefined);
  assert.deepEqual(verifier.stats, { requested: 3, verified: 2, unavailable: 1, deferred: 1, stale: 1 });
});
