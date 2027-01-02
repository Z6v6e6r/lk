import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { POINTS_VERSION, POINTS_START, projectGameResults } from "../src/services/community-rating/pointsContract.ts";
import { pointCommunities } from "./community_points.mjs";

// Patch only the primary LK routes, after existing identity and visibility checks.
// Scope is release input, never a request parameter. Rebuilding with a changed base requires review.
export function patchPoints(input, scope) {
  const flow = structuredClone(input);
  const tab = "f7982bef49db88f7";
  const get = (id, type = "function") => {
    const node = flow.find(n => n.id === id);
    if (!node || node.z !== tab || node.type !== type) throw new Error("POINTS_TARGET_MISMATCH_" + id);
    return node;
  };
  const lookup = "community_monthly_20261005_points_find";
  if (flow.some(n => n.id === lookup)) throw new Error("POINTS_ALREADY_PATCHED");
  const replace = (node, anchor, code) => {
    if (node.func.split(anchor).length !== 2) throw new Error("POINTS_SOURCE_DRIFT_" + node.id);
    node.func = node.func.replace(anchor, () => code);
  };
  const query = get("d76eb463cd34bdef"), response = get("c33fafb4f5484966");
  const member = get("community_player_rating_community_20260811");
  const player = get("community_player_rating_response_20260811");
  const prepare = get("community_player_rating_prepare_20260811");
  const publicQuery = get("community_monthly_20261005_community");
  const publicResponse = get("community_monthly_20261005_monthly_response");
  const mongo = get("community_monthly_20261005_monthly_find", "mongodb4");
  const errors = get("community_monthly_20261005_catch", "catch");
  if (mongo.collection !== "community_monthly_reports" || mongo.operation !== "find"
    || mongo.clientNode !== get("community_player_rating_snapshot_find_20260811", "mongodb4").clientNode
    || publicQuery.outputs !== 3 || !errors.scope.includes(mongo.id)) throw new Error("POINTS_GRAPH_DRIFT");

  const select = `
const pointsKey = (id, requestedMonth) => {
  const ts = Date.now();
  if (ts < ${POINTS_START} || !${JSON.stringify(pointCommunities(scope))}.includes(id)) return null;
  const current = new Date(ts + 10800000).toISOString().slice(0,7);
  const month = requestedMonth === undefined ? current : requestedMonth;
  if (typeof month !== 'string' || !/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(month) ||
      month < '2027-01' || month > current) return null;
  msg._pointsArchive = month < current;
  msg._pointsMonth = month;
  return { communityId: id, period: 'month:' + month, tab: 'overall', calculationVersion: '${POINTS_VERSION}' };
};`;
  // The legacy FRIENDS identity can be supplied by the caller. V2 detail
  // requires the verified profile from the existing community auth subflow.
  const access = `
const pointsActor = msg._verifiedCommunityActor?.id;
const pointsMember = !msg._communityPolicyAuthFailure && typeof pointsActor === 'string'
  && !!pointsActor.trim() && Array.isArray(community.members) && community.members.some(m =>
    ['id','clientId','userId','uuid','playerId'].some(k =>
      typeof m?.[k] === 'string' && m[k].trim() === pointsActor.trim()));
const pointsPublic = String(community.visibility || '').trim().toUpperCase() === 'OPEN';`;
  const check = `const pointsValid = (doc, id) => doc && doc.communityId === id &&
    doc.calculationVersion === '${POINTS_VERSION}' && doc.period === 'month:' + msg._pointsMonth &&
    doc.month === msg._pointsMonth && doc.tab === 'overall' && Array.isArray(doc.rows) && Array.isArray(doc.leagueTables) &&
    Number.isFinite(doc.updatedAtTs) && doc.updatedAtTs <= Date.now() &&
    (msg._pointsArchive
      ? doc.prewarm === false && new Date(doc.updatedAtTs + 10800000).toISOString().slice(0,7) > doc.month
        && doc.month < new Date(Date.now() + 10800000).toISOString().slice(0,7)
      : new Date(Date.now() + 10800000).toISOString().slice(0,7) === doc.month &&
    (doc.prewarm === true ? !doc.rows.length && !doc.leagueGames?.length && !doc.leagueTables.some(t => t.rows.length) &&
      Date.now() - Date.parse(doc.month + '-01T00:00:00+03:00') <= 2700000 :
      doc.updatedAtTs >= Date.parse(doc.month + '-01T00:00:00+03:00') && Date.now() - doc.updatedAtTs <= 2700000));
const pointsTable = (doc) => {
  const division = msg.req?.query?.division;
  if (division === undefined) return doc;
  const table = doc.leagueTables.find(t => t.id === division);
  return table ? { ...doc, rows: table.rows, activeMembers: table.rows.length } : null;
};`;
  const monthAnchor = "if (msg.payload.period === 'month')";
  replace(query, monthAnchor, select + `
if (msg.req?.query?.pointsMonth !== undefined && (msg.req.query.points !== 'month'
    || msg.payload.period !== 'month' || !['overall','tournaments'].includes(msg.payload.tab))) {
  const err = withJson(msg, 400, { error: 'INVALID_POINTS_MONTH' });
  return [null, err, err];
}
if (['overall','tournaments'].includes(msg.payload.tab) &&
    ((msg.req?.query?.points === 'default' && msg.payload.period === 'all') ||
     ((msg.req?.query?.points === 'month' || !msg.req?.query?.calculationVersion) && msg.payload.period === 'month'))) {
  const selected = msg.payload.period === 'month' && msg.req?.query?.points === 'month'
    ? msg.req.query.pointsMonth : undefined;
  const key = pointsKey(msg.payload.communityId, selected);
  if (!key && selected !== undefined) {
    const err = withJson(msg, 400, { error: 'INVALID_POINTS_MONTH' });
    return [null, err, err];
  }
  if (key) {
    ${access}
    if (!pointsPublic && !pointsMember) {
      const err = withJson(msg, 403, { error: 'COMMUNITY_ACCESS_DENIED' });
      return [null, err, err];
    }
    msg._includeLeagueGames = selected !== undefined;
    msg._includeGameDetails = pointsMember;
    msg.payload = key;
  }
}
` + monthAnchor);
  replace(response, "const snapshot = snapshots[0] || null;", check + `
const projectGameResults = ${projectGameResults.toString()};
const snapshot = msg._pointsMonth
  ? (pointsValid(snapshots[0], ctx.communityId) ? { ...snapshots[0], period: 'month', tab: ctx.tab } : null)
  : snapshots[0] || null;`);
  replace(response, "msg.headers = jsonHeaders;",
    "msg.headers = msg._pointsMonth ? { ...jsonHeaders, 'Cache-Control': 'private, no-store' } : jsonHeaders;");
  replace(response, "items: snapshotRows,", `items: snapshotRows,
    ...(msg._pointsMonth ? { month: msg._pointsMonth } : {}),
    ...(msg._includeLeagueGames && Array.isArray(snapshot.leagueGames) ? {
      leagueGames: snapshot.leagueGames.map(({ playerId, playerName, avatarUrl, gamesPlayed, gamesWon, gamesLost, gamesScore, gameResults }) => ({
        playerId, playerName, avatarUrl, gamesPlayed, gamesWon, gamesLost, gamesScore,
        gameResults: msg._includeGameDetails ? projectGameResults(gameResults, msg._pointsMonth, gamesPlayed, gamesScore) : undefined
      }))
    } : {}),`);
  const normalizer = "const normalizePeriod = (value) =>";
  replace(prepare, normalizer, normalizer + " value === 'month' ? 'month' :");
  replace(member, "return [msg, null];", select + `
if (ctx.period === 'month') {
  const ts = Date.now(), m = new Date(ts + 10800000);
  msg.payload.updatedAtTs = { $gte: Date.UTC(m.getUTCFullYear(), m.getUTCMonth(), 1) - 10800000, $lte: ts };
  const key = ['overall','tournaments'].includes(ctx.tab) && pointsKey(msg.payload.communityId);
  if (key) {
    ${access}
    if (!pointsPublic && !pointsMember) return [null, jsonError(403, 'COMMUNITY_ACCESS_DENIED')];
    msg.payload = key;
  }
}
return [msg, null];`);
  replace(player, "headers: { 'content-type': 'application/json; charset=utf-8' },",
    "headers: { 'content-type': 'application/json; charset=utf-8', ...(msg._pointsMonth ? { 'Cache-Control': 'private, no-store' } : {}) },");
  replace(player, "const snapshot = toRows(msg.payload)[0];", check + `
const found = msg._pointsMonth && toRows(msg.payload)[0] ? pointsTable(toRows(msg.payload)[0]) : toRows(msg.payload)[0];
const snapshot = msg._pointsMonth
  ? (pointsValid(found, ctx.communityId) ? { ...found, period: 'month', tab: ctx.tab } : null)
  : found;`);
  // Absence from a verified points snapshot is zero activity, never a first place.
  replace(player, "if (!item) {", `if (msg._pointsMonth && !item) return json(200, {
  communityId: ctx.communityId, playerId: ctx.playerId, period: 'month', month: msg._pointsMonth,
  tab: ctx.tab, calculationVersion: snapshot.calculationVersion, updatedAt: snapshot.updatedAt,
  rating: { rank: null, tournamentsPlayed: 0, tournamentScore: 0, overallScore: 0, totalEventsPlayed: 0 }
});
if (!item) {`);
  replace(player, "rating: {\n    rank: Math.max", `...(msg._pointsMonth ? { month: msg._pointsMonth } : {}),
  rating: {
    ...(msg._pointsMonth ? { monthlyPoints: {
      wins: toNumber(item.monthlyPoints.wins), bonus: toNumber(item.monthlyPoints.bonus),
      results: toRows(item.monthlyPoints.results).map(r => ({
        start: toNumber(r.start), place: toNumber(r.place), points: toNumber(r.points),
        counted: r.counted === true, diff: toNumber(r.diff), pointsFor: toNumber(r.pointsFor), matchesWon: toNumber(r.matchesWon)
      }))
    } } : {}),
    rank: Math.max`);

  const anchor = "msg.payload = [{ _id: CommunityMonthly.";
  replace(publicQuery, anchor, select + `
  const key = pointsKey(ctx.communityId);
  if (key) {
    msg.payload = [key, { limit: 1 }];
    return [null, null, null, msg];
  }
  ` + anchor);
  publicQuery.outputs = 4;
  publicQuery.wires.push([lookup]);
  errors.scope.push(lookup);
  flow.push({ ...structuredClone(mongo), id: lookup, collection: "community_rating_snapshots",
    name: "Read community tournament points", y: mongo.y - 60 });
  replace(publicResponse, "const doc = Array.isArray(msg.payload) ? msg.payload[0] : null;", check + `
const sourceDoc = Array.isArray(msg.payload) ? msg.payload[0] : null;
const raw = msg._pointsMonth && sourceDoc ? pointsTable(sourceDoc) : sourceDoc;
const doc = msg._pointsMonth ? (pointsValid(raw, ctx.communityId)
  ? { ...raw, schemaVersion: CommunityMonthly.COMMUNITY_MONTHLY_SCHEMA, items: raw.rows.slice(0,20) } : null) : raw;`);
  replace(publicResponse, "doc.calculationVersion !== CommunityMonthly.COMMUNITY_RATING_CALCULATION_VERSION",
    "doc.calculationVersion !== (msg._pointsMonth ? '" + POINTS_VERSION + "' : CommunityMonthly.COMMUNITY_RATING_CALCULATION_VERSION)");
  return patchViewerPoints(flow);
}

// Embedded in the existing authenticated rating response. No user-supplied player selector.
export function viewerPointsResponse(msg, ctx, snapshot) {
  const query = msg.req.query;
  const playerId = msg._verifiedCommunityActor?.id;
  const fail = (status, error) => ({ status, body: { error } });
  if (query.viewerPoints !== "1" || query.points !== "month" || !msg._pointsMonth ||
      query.pointsMonth !== msg._pointsMonth || ctx.period !== "month" || ctx.tab !== "tournaments" ||
      query.division !== undefined || query.playerId !== undefined) return fail(400, "INVALID_VIEWER_POINTS");
  const members = ctx.community?.members;
  const matches = Array.isArray(members) ? members.filter(m =>
    ["id", "clientId", "userId", "uuid", "playerId"].some(k => m?.[k] === playerId)) : [];
  const member = matches[0];
  if (!msg._includeGameDetails || msg._communityPolicyAuthFailure || typeof playerId !== "string" ||
      !playerId.trim() || ctx.clientId !== playerId || matches.length !== 1 || member.id !== playerId ||
      member.status !== "ACTIVE" || member.deleted || member.archived || member.blocked || member.active === false)
    return fail(403, "COMMUNITY_ACCESS_DENIED");
  if (!snapshot || snapshot.prewarm !== false || !Array.isArray(snapshot.playerTournamentPoints))
    return fail(503, "RATING_SNAPSHOT_NOT_READY");
  const results = [];
  const seen = new Set();
  for (const row of snapshot.playerTournamentPoints) {
    if (row?.playerId !== playerId) continue;
    const { tournamentId, start, place, diff, participation, placeBonus, total, counted } = row;
    if (typeof tournamentId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(tournamentId) ||
        seen.has(tournamentId) || ![start, place, diff, total].every(Number.isSafeInteger) ||
        start > snapshot.updatedAtTs || start < Date.parse(snapshot.month + "-01T00:00:00+03:00") ||
        new Date(start + 10800000).toISOString().slice(0, 7) !== snapshot.month ||
        place < 1 || participation !== 150 || placeBonus !== ([0, 300, 200, 100][place] ?? 0) ||
        total !== participation + diff + placeBonus || typeof counted !== "boolean")
      return fail(503, "RATING_SNAPSHOT_NOT_READY");
    seen.add(tournamentId);
    results.push({ tournamentId, start, place, diff, participation, placeBonus, total, counted });
  }
  return { status: 200, body: {
    communityId: ctx.communityId, playerId, month: snapshot.month, calculationVersion: snapshot.calculationVersion,
    updatedAt: new Date(snapshot.updatedAtTs).toISOString(), results,
  } };
}

// Upgrade an already installed v2 reader without rebuilding its community scope or graph.
export function patchViewerPoints(input) {
  const flow = structuredClone(input);
  const get = (id, type = "function") => {
    const matches = flow.filter(n => n.id === id);
    if (matches.length !== 1 || matches[0].z !== "f7982bef49db88f7" || matches[0].type !== type)
      throw new Error("VIEWER_POINTS_GRAPH_DRIFT");
    return matches[0];
  };
  const lookup = get("community_monthly_20261005_points_find", "mongodb4");
  const query = get("d76eb463cd34bdef").func;
  const response = get("c33fafb4f5484966");
  const anchor = "if (snapshot && (Array.isArray(snapshot.rows) || Array.isArray(snapshot.items))) {";
  if (lookup.collection !== "community_rating_snapshots" || lookup.operation !== "find" ||
      !query.includes("msg._verifiedCommunityActor") || !query.includes("msg._includeGameDetails = pointsMember") ||
      !query.includes("msg._pointsMonth = month") || !response.func.includes("pointsValid(snapshots[0], ctx.communityId)") ||
      !response.func.includes(POINTS_VERSION) || response.func.includes("viewerPoints") || response.func.split(anchor).length !== 2)
    throw new Error("VIEWER_POINTS_SOURCE_DRIFT");
  response.func = response.func.replace(anchor, () => `
if (msg.req?.query?.viewerPoints !== undefined) {
  const viewerPointsResponse = ${viewerPointsResponse.toString()};
  const reply = viewerPointsResponse(msg, ctx, snapshot);
  msg.statusCode = reply.status;
  msg.headers = { ...jsonHeaders, 'Cache-Control': 'private, no-store' };
  msg.payload = reply.body;
  return [msg, null, msg];
}
${anchor}`);
  return flow;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [workspace, sha] = process.argv.slice(2);
  execFileSync(process.execPath, ["scripts/verify_nodered_source_origin.mjs", "--workspace", workspace]);
  const raw = fs.readFileSync(path.join(workspace, "input/source.flow.json"));
  if (createHash("sha256").update(raw).digest("hex") !== sha) throw new Error("POINTS_BASE_MISMATCH");
  const input = JSON.parse(raw);
  const result = process.argv[4] === "--viewer-only"
    ? patchViewerPoints(input)
    : patchPoints(input, JSON.parse(process.env.COMMUNITY_POINTS_IDS || "[]"));
  fs.writeFileSync(path.join(workspace, "points.candidate.json"), JSON.stringify(result), { mode: 0o600, flag: "wx" });
}
