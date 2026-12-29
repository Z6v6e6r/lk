import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { BSON, MongoClient } from "mongodb";
import { assertSharedLock, monthlyReportMongoUri } from "./community_monthly_reports.mjs";
import { collectCommunityRatingSourceData } from "../src/services/community-rating/recalculation.ts";
import { communityMonthWindow } from "../src/services/community-rating/monthlyContract.ts";
import { isTimeForFriendsLeague } from "../src/services/community-rating/timeForFriendsLeague.ts";
import { buildPointsSnapshot, pointsKey } from "../src/services/community-rating/points.ts";

export function pointCommunities(ids) {
  if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== "string" || !id.trim() ||
    id !== id.trim() || id.length > 512) || new Set(ids).size !== ids.length) throw new Error("INVALID_POINTS_SCOPE");
  return ids;
}

// Only the new monthly projection can be written. Hold the existing schedule/data locks for a real run.
export async function publishPoints({ db, ids, nowTs = Date.now(), periodTs = nowTs, apply = false }) {
  const { month } = communityMonthWindow(periodTs);
  if (apply && month < "2027-01") throw new Error("HISTORICAL_POINTS_DRY_RUN_ONLY");
  const target = db.collection("community_rating_snapshots");
  const names = ["lk_communities", "lk_community_feed", "lk_games", "tournaments", "rating_events",
    "player_rating_state", "community_league_results"];
  const sources = Object.fromEntries(names.map(name => [name, {
    find: filter => db.collection(name).find(filter, { maxTimeMS: 15000 }),
  }]));
  sources.lk_training_visits = { find: () => [] };
  const reports = [];
  for (const communityId of pointCommunities(ids)) {
    const key = pointsKey(communityId, month);
    const before = apply ? await target.findOne(key, { projection: { _id: 1, updatedAtTs: 1, tournamentsCount: 1, "leagueGames.playerId": 1 } }) : null;
    const matches = await sources.lk_communities.find({ id: communityId, archived: { $ne: true } });
    const [community] = Array.isArray(matches) ? matches : await matches.toArray();
    if (!community) throw new Error("POINTS_COMMUNITY_NOT_FOUND");
    const official = isTimeForFriendsLeague(community);
    const source = await collectCommunityRatingSourceData({
      ...sources,
      lk_communities: { find: () => [community] },
      lk_community_feed: { find: filter => sources.lk_community_feed.find({
        ...filter, kind: official ? { $in: ["GAME", "TOURNAMENT"] } : "TOURNAMENT",
      }) },
      lk_games: official ? sources.lk_games : { find: () => [] },
    }, communityId);
    if (!source) throw new Error("POINTS_COMMUNITY_NOT_FOUND");
    const doc = buildPointsSnapshot(source, periodTs, nowTs);
    if (apply && doc.diagnostics.invalidRows) throw new Error("POINTS_INVALID_STANDINGS");
    if ((before?.tournamentsCount > 0 && doc.tournamentsCount === 0) ||
        (before?.leagueGames?.length && !doc.leagueGames?.length)) throw new Error("POINTS_EMPTY_REPLACEMENT_REVIEW");
    const bytes = BSON.calculateObjectSize(doc);
    if (bytes >= 16 * 1024 * 1024 - 1024) throw new Error("POINTS_SIZE_LIMIT");
    if (apply) {
      // The unique snapshot key rejects racing first publications. Never retry an ambiguous write.
      if (before) {
        if (!Number.isFinite(before.updatedAtTs) || before.updatedAtTs >= nowTs) throw new Error("POINTS_STALE_RUN");
        const result = await target.replaceOne({ ...key, _id: before._id, updatedAtTs: before.updatedAtTs }, doc);
        if (!result.acknowledged || result.matchedCount !== 1) throw new Error("POINTS_CONFLICT");
      } else if (!(await target.insertOne(doc, { forceServerObjectId: true })).acknowledged) {
        throw new Error("POINTS_INSERT_FAILED");
      }
      const saved = await target.findOne(key, { projection: { _id: 0 } });
      if (!isDeepStrictEqual(saved, doc)) throw new Error("POINTS_READBACK_FAILED");
    }
    reports.push({ month, bytes, ...doc.diagnostics, tournaments: doc.tournamentsCount, players: doc.activeMembers,
      participations: doc.rows.reduce((sum, row) => sum + row.tournamentsPlayed, 0) });
  }
  return reports;
}

async function main() {
  const flags = process.argv.slice(2);
  if (flags.some(arg => !["--apply", "--next", "--previous"].includes(arg)) ||
      (flags.includes("--next") && flags.includes("--previous"))) throw new Error("INVALID_POINTS_ARGUMENTS");
  const apply = flags.includes("--apply");
  if (apply) assertSharedLock();
  const ids = pointCommunities(JSON.parse(process.env.COMMUNITY_POINTS_IDS || "[]"));
  const flow = JSON.parse(fs.readFileSync(process.env.NODERED_FLOW_PATH || "/root/.node-red/flows.json", "utf8"));
  const client = new MongoClient(monthlyReportMongoUri(flow), { serverSelectionTimeoutMS: 10000, socketTimeoutMS: 120000 });
  try {
    await client.connect();
    const db = client.db("games"), nowTs = Date.now();
    const window = communityMonthWindow(nowTs);
    const periodTs = flags.includes("--next") ? window.untilTs : flags.includes("--previous") ? window.fromTs - 1 : nowTs;
    if (apply) {
      const indexes = await db.collection("community_rating_snapshots").indexes();
      if (!indexes.some(index => index.unique && isDeepStrictEqual(index.key,
        { communityId: 1, period: 1, tab: 1, calculationVersion: 1 }) && !index.partialFilterExpression)) {
        throw new Error("POINTS_UNIQUE_INDEX_REQUIRED");
      }
    }
    const reports = [], failures = [];
    for (const [index, id] of ids.entries()) {
      try {
        reports.push({ index, ...(await publishPoints({ db, ids: [id], periodTs, nowTs, apply }))[0] });
      } catch (error) {
        failures.push({ index, code: /^POINTS_[A-Z_]+$/.test(error.message) ? error.message : "POINTS_FAILED" });
      }
    }
    console.log(JSON.stringify({ ok: !failures.length, apply, reports, failures }));
    if (failures.length) process.exitCode = 1;
  } finally { await client.close(); }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(JSON.stringify({ ok: false, code: /^[A-Z_]+$/.test(error.message) ? error.message : "POINTS_FAILED" }));
    process.exitCode = 1;
  });
}
