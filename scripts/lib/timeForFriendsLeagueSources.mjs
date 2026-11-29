import { createVivaFetch } from "./vivaUserAgent.mjs";
import { resolveCommunityRatingTournamentPostLinkId } from "../../src/services/community-rating/facts.ts";
import {
  readTimeForFriendsLeagueExercise,
  TIME_FOR_FRIENDS_LEAGUE_START_TS,
} from "../../src/services/community-rating/timeForFriendsLeague.ts";

const prior = (post, field) => {
  if (!Object.hasOwn(post, field)) return { $exists: false };
  return post[field] === null ? { $type: "null" } : { $eq: post[field] };
};
export function rotateLeagueVerificationOrder(rows, cycle) {
  if (rows.length < 2) return rows;
  const offset = cycle % rows.length;
  return [...rows.slice(offset), ...rows.slice(0, offset)];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createTimeForFriendsLeagueSourceVerifier({
  posts, dryRun, fetchImpl = globalThis.fetch, maxReads = 40, cycle = 0,
}) {
  const fetchViva = createVivaFetch(fetchImpl);
  const requests = new Map();
  const stats = { requested: 0, verified: 0, unavailable: 0, deferred: 0, stale: 0 };

  async function readExercise(exerciseId) {
    const response = await fetchViva(
      new URL("/end-user/api/v1/iSkq6G/exercises/" + encodeURIComponent(exerciseId), "https://api.vivacrm.ru"),
      { method: "GET", redirect: "error", headers: { Accept: "application/json" }, signal: AbortSignal.timeout(4_000) },
    );
    if (!response.ok) return null;
    const exercise = await response.json();
    const direction = exercise?.direction?.id ?? exercise?.directionId;
    const directionId = typeof direction === "string" || Number.isSafeInteger(direction) ? String(direction).trim() : "";
    const proof = {
      exerciseId: exercise?.id ?? exercise?.exerciseId,
      directionId,
      stationId: exercise?.studio?.id ?? exercise?.station?.id ?? exercise?.studioId ?? exercise?.stationId,
      startsAt: exercise?.timeFrom ?? exercise?.startsAt,
    };
    return readTimeForFriendsLeagueExercise(proof, exerciseId);
  }

  async function verify(source, facts) {
    const factPostIds = new Set(facts.filter(fact => fact.eventType === "tournament"
      && fact.occurredAtTs >= TIME_FOR_FRIENDS_LEAGUE_START_TS).map(fact => fact.sourcePostId));
    const relevantExerciseIds = new Set(source.feedPosts.filter(post => factPostIds.has(post.id ?? post.postId))
      .map(resolveCommunityRatingTournamentPostLinkId));

    const pending = source.feedPosts.flatMap(post => {
      if (post.kind !== "TOURNAMENT" || post.archived === true || post.communityId !== source.community.id) return [];
      const exerciseId = resolveCommunityRatingTournamentPostLinkId(post);
      if (!UUID.test(exerciseId) || !relevantExerciseIds.has(exerciseId)
        || readTimeForFriendsLeagueExercise(post.timeForFriendsLeagueExercise, exerciseId)) return [];
      return [{ post, exerciseId }];
    }).sort((left, right) => left.exerciseId.localeCompare(right.exerciseId) || String(left.post._id).localeCompare(String(right.post._id)));

    let changed = false;
    for (const { post, exerciseId } of rotateLeagueVerificationOrder(pending, cycle)) {

      let request = requests.get(exerciseId);
      if (!request && stats.requested < maxReads) {
        stats.requested += 1;
        request = readExercise(exerciseId).catch(() => null).then(proof => {
          if (proof) stats.verified += 1;
          else stats.unavailable += 1;
          return proof;
        });
        requests.set(exerciseId, request);
      }
      if (!request) {
        stats.deferred += 1;
        continue;
      }
      const proof = await request;
      if (!proof) continue;
      if (!dryRun) {
        const result = await posts.updateOne(
          { _id: post._id, communityId: post.communityId, kind: "TOURNAMENT", archived: { $ne: true },
            updatedAt: prior(post, "updatedAt"), relatedTournamentId: prior(post, "relatedTournamentId"),
            tournamentId: prior(post, "tournamentId"), details: prior(post, "details"),
            timeForFriendsLeagueExercise: prior(post, "timeForFriendsLeagueExercise"),
          },
          { $set: { timeForFriendsLeagueExercise: proof } },
        );
        if (result.acknowledged !== true || result.matchedCount !== 1) {
          stats.stale += 1;
          continue;
        }
      }
      post.timeForFriendsLeagueExercise = proof;
      changed = true;
    }
    return changed;
  }

  return { verify, stats };
}
