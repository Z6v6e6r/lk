#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { BSON, MongoClient } from "mongodb";
import { readFprFinalTable } from "../src/components/tournaments/fprFinalTable.ts";
import { COMMUNITY_RATING_COLLECTIONS, resolveCommunityRatingTournamentPostLinkId } from "../src/services/community-rating/facts.ts";
import { isTimeForFriendsLeague, readTimeForFriendsLeagueExercise } from "../src/services/community-rating/timeForFriendsLeague.ts";
import {
  applyCommunityRatingPersistenceBatch, buildCommunityRatingRecalculationPlan,
  collectCommunityRatingSourceData, COMMUNITY_RATING_SOURCE_COLLECTIONS,
} from "../src/services/community-rating/recalculation.ts";

const serialize = (value) => BSON.EJSON.stringify(value, { relaxed: false });
const digest = (value) => createHash("sha256").update(serialize(value)).digest("hex");
const byContent = (rows) => rows.map(digest).sort();
const output = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const timestamp = (value) => typeof value === "string" && /(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ? Date.parse(value) : NaN;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const eventAliases = ["tournamentId", "id", "exerciseId", "sourceTournamentId",
  "params.sourceExerciseId", "params.fpr6x25.communityRating.sourceExerciseId"];
const resultReservation = (root) => ({
  _id: `tournament:${root.exerciseId}`, archived: true, tournamentType: "fpr_6x25",
  kind: "fpr_final_table_source_reservation", reservedFor: root._id,
});
const resultFilter = (root, cupTournamentId) => ({
  $or: [{ _id: root._id }, { _id: resultReservation(root)._id },
    ...eventAliases.map(field => ({ [field]: { $in: [root.exerciseId, cupTournamentId] } }))],
});

function assertLocks() {
  const stdio = ["ignore", "ignore", "ignore", "ignore", "ignore", "ignore", "ignore", "ignore", 8, 9];
  for (const [fd, file] of [[8, "/var/lock/padlhub-rating-schedule.lock"], [9, "/var/lock/padlhub-rating-worker.lock"]]) {
    const descriptor = fs.fstatSync(fd);
    const named = fs.statSync(file);
    assert(descriptor.isFile() && named.dev === descriptor.dev && named.ino === descriptor.ino);
    assert.equal(spawnSync("flock", ["-n", String(fd)], { stdio }).status, 0);
    assert.equal(spawnSync("flock", ["-n", file, "true"], { stdio: "ignore" }).status, 1);
  }
}

function assertPrivate(file, isDirectory) {
  const stat = fs.lstatSync(file);
  assert.equal(fs.realpathSync(file), file);
  assert(stat.uid === 0 && (stat.mode & 0o077) === 0);
  assert(isDirectory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1);
}

function saveReceipt(directory, name, value) {
  const file = fs.openSync(path.join(directory, name), "wx", 0o600);
  try { fs.writeFileSync(file, serialize(value)); fs.fsyncSync(file); }
  finally { fs.closeSync(file); }
  const dir = fs.openSync(directory, "r");
  try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
}

function importDocument(packet) {
  const table = packet.table;
  assert(uuid.test(table?.sourceExerciseId || ""));
  assert(/^[a-f0-9]{24}$/i.test(packet.cupTournamentId || ""));
  assert(/^[a-zA-Z0-9._-]{1,120}$/.test(packet.operationId || ""));
  assert(/^[a-f0-9]{64}$/.test(packet.evidenceSha256 || ""));
  assert(typeof packet.title === "string" && packet.title.trim() && packet.title.length <= 180);
  assert(uuid.test(packet.stationId || ""));
  assert(Number.isFinite(timestamp(packet.startsAt)) && timestamp(table.finishedAt) > timestamp(packet.startsAt));
  assert(timestamp(packet.importedAt) >= timestamp(table.finishedAt) && timestamp(packet.importedAt) <= Date.now());
  const tournamentId = packet.cupTournamentId;
  const root = {
    _id: `tournament:${tournamentId}`, tournamentId, exerciseId: table.sourceExerciseId, tournamentType: "fpr_6x25",
    title: packet.title, createdAt: packet.startsAt, updatedAt: packet.importedAt,
    archived: false, targetScore: 25, courts: [], rounds: [],
    status: "completed", params: { sourceExerciseId: table.sourceExerciseId, stationId: packet.stationId,
      startsAt: packet.startsAt, status: "completed", finished: true, finishedAt: table.finishedAt },
    summary: { status: "completed", finished: true, finishedAt: table.finishedAt },
    participants: Array.isArray(table.rows) ? table.rows.map((row) => ({ id: row?.id, name: row?.name })) : [],
    fprFinalTable: { ...table, cupTournamentId: packet.cupTournamentId },
    fprFinalTableAudit: { operationId: packet.operationId, evidenceSha256: packet.evidenceSha256,
      importedAt: packet.importedAt },
  };
  const verified = readFprFinalTable(root);
  assert(verified, "INVALID_FINAL_TABLE");
  root.fprFinalTable = verified;
  root.ratingExclusions = verified.rows.map(({ id }) => ({
    playerId: id, scopes: ["level"], auditId: packet.operationId,
    reason: "Импорт итоговой таблицы в рейтинг сообщества", recordedAt: packet.importedAt,
  }));
  return root;
}

function expectedStorage(plan) {
  return Object.fromEntries(Object.entries(plan.batch.operations).map(([name, operations]) => {
    const documents = operations.flatMap((operation) => operation.replaceOne ? [operation.replaceOne.replacement] : []);
    assert(documents.length > 0);
    return [name, { count: documents.length, sha256: digest(byContent(documents)) }];
  }));
}

async function postcheck(db, receipt, session) {
  const { root, storage, calculationVersion, cupTournamentId } = receipt;
  const { sourceExerciseId: eventId, communityId } = root.fprFinalTable;
  const options = { ...(session ? { session } : { readConcern: { level: "majority" } }), maxTimeMS: 20000 };
  const reservation = resultReservation(root);
  const saved = await db.collection("tournaments").find(resultFilter(root, cupTournamentId), options).limit(3).toArray();
  assert.equal(saved.length, 2, "IMPORTED_ROOT_COLLISION");
  assert.equal(digest(saved.find(item => item._id === root._id)), digest(root), "IMPORTED_ROOT_MISMATCH");
  assert.equal(digest(saved.find(item => item._id === reservation._id)), digest(reservation), "IMPORT_RESERVATION_MISMATCH");
  const levelFilter = { $or: ["source.sourceId", "source.tournamentId", "source.fprProtocolId"]
    .map(field => ({ [field]: { $in: [eventId, cupTournamentId] } })) };
  assert.equal(await db.collection("rating_events").countDocuments(levelFilter, options), 0);
  for (const [name, expected] of Object.entries(storage)) {
    const documents = await db.collection(name).find({ communityId, calculationVersion }, { ...options, projection: { _id: 0 } }).toArray();
    assert.equal(documents.length, expected.count, `PROJECTION_COUNT_${name}`);
    assert.equal(digest(byContent(documents)), expected.sha256, `PROJECTION_DIGEST_${name}`);
  }
}

async function run(db, session, mode, directory, packet, expectedSha256) {
  const root = importDocument(packet);
  const eventIds = [root.exerciseId, packet.cupTournamentId];
  const { communityId, sourceExerciseId: eventId, publicationId, rows } = root.fprFinalTable;
  const options = { session, maxTimeMS: 20000 };
  assert.equal(await db.collection("tournaments").countDocuments(resultFilter(root, packet.cupTournamentId), options),
    0, "EXISTING_RESULT");
  const levelFilter = { $or: ["source.sourceId", "source.tournamentId", "source.fprProtocolId"]
    .map(field => ({ [field]: { $in: eventIds } })) };
  assert.equal(await db.collection("rating_events").countDocuments(levelFilter, options), 0, "EXISTING_LEVEL_EVENT");
  const factFilter = { communityId, $or: [{ eventId: { $in: eventIds } }, { sourcePostId: publicationId }] };
  assert.equal(await db.collection("community_rating_facts").countDocuments(factFilter, options), 0, "EXISTING_COMMUNITY_FACT");
  const sourceCollections = Object.fromEntries(Object.values(COMMUNITY_RATING_SOURCE_COLLECTIONS)
    .map(name => [name, { find: filter => db.collection(name).find(filter, options) }]));
  const source = await collectCommunityRatingSourceData(sourceCollections, communityId);
  assert(source, "COMMUNITY_MISSING");
  const matches = source.feedPosts.filter(post => resolveCommunityRatingTournamentPostLinkId(post) === eventId);
  assert.equal(matches.length, 1, "PUBLICATION_AMBIGUOUS");
  const [post] = matches;
  assert.equal(post.id, publicationId);
  assert.equal(post.kind, "TOURNAMENT");
  assert.equal(post.status, "PUBLISHED");
  assert.equal(post.details?.publicTournament?.exerciseId, eventId);
  assert.equal(post.details?.publicTournament?.id, packet.cupTournamentId);
  assert.match(String(post.details?.publicTournament?.tournamentType), /ФПР\s+6[хx×]25/i);
  assert.equal(timestamp(post.startAt), timestamp(packet.startsAt));
  assert.equal(timestamp(post.endAt), timestamp(root.fprFinalTable.finishedAt));
  if (isTimeForFriendsLeague(source.community)) {
    const proof = readTimeForFriendsLeagueExercise(post.timeForFriendsLeagueExercise, eventId);
    assert(proof?.directionId === "5278" && proof.stationId === packet.stationId
      && timestamp(proof.startsAt) === timestamp(packet.startsAt), "LEAGUE_PUBLICATION_PROOF_REQUIRED");
  }
  const enrollments = await db.collection("lk_published_tournament_enrollments").find({
    tournamentId: eventId, communityId, publicationIds: publicationId,
    status: { $in: ["ALREADY_MEMBER", "APPLIED"] }, playerId: { $in: rows.map(row => row.id) },
  }, options).toArray();
  assert.equal(enrollments.length, rows.length, "INCOMPLETE_ENROLLMENT");
  assert.equal(new Set(enrollments.map(row => row.playerId)).size, rows.length, "DUPLICATE_ENROLLMENT");

  const config = { communityId, updatedAt: packet.importedAt, nowTs: timestamp(packet.importedAt) };
  const before = buildCommunityRatingRecalculationPlan({ ...config, source });
  const plan = buildCommunityRatingRecalculationPlan({ ...config, source: { ...source, tournaments: [...source.tournaments, root] } });
  const facts = plan.facts.filter(fact => fact.eventId === eventId && fact.eventType === "tournament");
  assert.equal(facts.length, rows.length, "RESULT_PARTICIPANTS_MISMATCH");
  assert.deepEqual(byContent(plan.facts.filter(fact => !facts.includes(fact))), byContent(before.facts), "UNRELATED_FACT_DRIFT");
  for (const row of rows) {
    const fact = facts.find(fact => fact.playerId === row.id);
    assert.equal(fact?.metrics.place, row.rank);
    assert.equal(fact.metrics.tournamentMatchesWon, row.wins);
    assert.equal(fact.metrics.tournamentPointsScored, row.pointsFor);
    assert.equal(fact.sourcePostId, publicationId);
    assert.equal(fact.ratingEventIds.length, 0);
  }
  const storage = expectedStorage(plan);
  const receipt = { root, storage, calculationVersion: plan.summary.calculationVersion, cupTournamentId: packet.cupTournamentId };
  const sha256 = digest({ receipt, post });
  const report = { mode, sha256, calculationVersion: receipt.calculationVersion,
    facts: facts.length, snapshots: plan.batch.summary.snapshotUpserts };
  if (mode === "preview") return report;
  assert.equal(expectedSha256, sha256, "IMPORT_PREVIEW_DRIFT");
  const storageCollections = Object.fromEntries(Object.values(COMMUNITY_RATING_COLLECTIONS)
    .map(name => [name, { bulkWrite: (operations, flags) => db.collection(name).bulkWrite(operations, { ...flags, session, timeoutMS: 20000 }) }]));
  if (mode === "apply") {
    const previous = {};
    for (const name of Object.values(COMMUNITY_RATING_COLLECTIONS)) previous[name] = await db.collection(name)
      .find({ communityId, calculationVersion: receipt.calculationVersion }, options).toArray();
    saveReceipt(directory, "apply-intent.ejson", { ...receipt, previous, sha256, publication: post });
  }
  // The legacy writer can race the snapshot and upsert either deterministic
  // ID. Reserve both Mongo IDs in the same transaction. The FPR type makes
  // the legacy upsert preserve the archived marker, which has no event ID.
  const inserted = await db.collection("tournaments").insertMany([root, resultReservation(root)], { session });
  assert.equal(inserted.insertedCount, 2);
  await applyCommunityRatingPersistenceBatch(plan.batch, storageCollections);
  await postcheck(db, receipt, session);
  if (mode === "rehearse") return report;
  try {
    await session.commitTransaction();
  } catch {
    // The durable intent identifies the exact expected outcome if a commit reply was lost.
    await postcheck(db, receipt);
  }
  await postcheck(db, receipt);
  saveReceipt(directory, "applied.ejson", { sha256, verifiedAt: new Date().toISOString() });
  return { ...report, majorityReadback: true };
}

const [mode, directory, expectedSha256] = process.argv.slice(2);
let client;
let session;
try {
  assert.equal(process.getuid(), 0);
  assert(["preview", "rehearse", "apply", "verify"].includes(mode));
  assertPrivate(directory, true);
  const inputPath = path.join(directory, mode === "verify" ? "apply-intent.ejson" : "input.json");
  assertPrivate(inputPath, false);
  if (mode !== "preview") assertLocks();
  const raw = fs.readFileSync(inputPath, "utf8");
  const flow = JSON.parse(fs.readFileSync("/root/.node-red/flows.json", "utf8"));
  const configs = flow.filter(node => node.id === "4e820638cc39c730" && node.dbName === "games");
  assert.equal(configs.length, 1);
  client = new MongoClient(configs[0].uri, { readPreference: "primary", serverSelectionTimeoutMS: 8000,
    connectTimeoutMS: 8000, socketTimeoutMS: 25000 });
  await client.connect();
  const db = client.db("games");
  if (mode === "verify") {
    await postcheck(db, BSON.EJSON.parse(raw));
    output({ mode, majorityReadback: true });
  } else {
    session = client.startSession();
    session.startTransaction({ readConcern: { level: "snapshot" }, writeConcern: { w: "majority" }, maxCommitTimeMS: 20000 });
    const report = await run(db, session, mode, directory, JSON.parse(raw), expectedSha256);
    if (session.inTransaction()) await session.abortTransaction();
    output(report);
  }
} catch (error) {
  if (session?.inTransaction()) await session.abortTransaction();
  // Assertion and database errors can carry private values. Emit only an error category.
  output({ mode, failed: true, name: error.name, code: error.code,
    assertion: /^[A-Z0-9_]+$/.test(error.message || "") ? error.message : undefined });
  process.exitCode = 1;
} finally {
  await session?.endSession();
  await client?.close();
}
