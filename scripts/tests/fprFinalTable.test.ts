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
