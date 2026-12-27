import assert from "node:assert/strict";
import test from "node:test";
import { readFprFinalTable } from "../../src/components/tournaments/fprFinalTable.ts";

const rows = ["a", "b", "c", "d"].map((id, i) => ({ id, rank: i + 1, name: id, wins: 3, pointsFor: 75 }));
const event = {
  tournamentType: "fpr_6x25", exerciseId: "event", tournamentId: "event",
  params: { sourceExerciseId: "event" }, rounds: [], participants: rows,
  fprFinalTable: { version: 1, sourceExerciseId: "event", cupTournamentId: "a".repeat(24),
    communityId: "club", publicationId: "result", finishedAt: "2026-01-01T10:00:00Z", roundsPlayed: 6, rows },
  fprFinalTableAudit: { operationId: "op", evidenceSha256: "0".repeat(64), importedAt: "2026-01-02T10:00:00Z" },
};

test("only an audited final table for exactly this completed FPR roster replaces missing rounds", () => {
  assert.deepEqual(readFprFinalTable(event)?.rows, rows);
  for (const change of [{ exerciseId: "other" }, { fprFinalTableAudit: null }, { rounds: [{}] },
    { participants: rows.slice(1) }, { archived: true }, { params: { ...event.params, fpr6x25: {} } },
    { fprFinalTable: { ...event.fprFinalTable, rows: rows.map(row => ({ ...row, pointsFor: 80 })) } }]) {
    assert.equal(readFprFinalTable({ ...event, ...change }), null);
  }
});

import { buildPointsSnapshot } from "../../src/services/community-rating/points.ts";
test("audited FPR 6x25 uses points against derived from complete rounds only", () => {
  const source = {community:{id:"club",members:rows},tournaments:[event],games:[],visits:[],ratingEvents:[],ratingStates:[],
    feedPosts:[{kind:"TOURNAMENT",id:"result",communityId:"club",relatedTournamentId:"event",startAt:"2026-01-01T08:00:00Z"}]};
  const ts=Date.parse("2026-01-02T10:00:00Z");
  assert.deepEqual(buildPointsSnapshot(source,ts,ts).rows.map(r=>r.overallScore),[450,350,250,150]);
});
