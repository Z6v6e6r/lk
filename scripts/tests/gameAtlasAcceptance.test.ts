import assert from "node:assert/strict";
import test from "node:test";
import { loadUpcomingTrainings } from "../../src/components/games/gamePlusTrainerSchedule.ts";
import { normalizeGroupTraining, type GroupTrainingSummary } from "../../src/utils/groupScheduleModel.ts";
import {
  createGameAtlasRequestCoordinator,
  isDisplayableGameAtlasRecord,
  matchesAtlasAvailability,
  matchesAtlasCategory,
  matchesAtlasMultiValue,
  matchesAtlasSearchText,
  matchesAtlasTimeOfDay,
  parseAtlasMultiValues,
  resolveGameAtlasPagination,
  serializeAtlasMultiValues,
  toggleAtlasMultiValue,
} from "../../src/components/games/gameAtlasAcceptanceModel.ts";

function exercise(id: string, day: string, typeId = 847) {
  const item = normalizeGroupTraining({
    id, typeId, timeFrom: day + "T12:00:00+03:00", timeTo: day + "T13:00:00+03:00",
  });
  assert.ok(item);
  return item;
}

test("upcoming shows trainer days progressively, skips regular classes and reuses completed days", async () => {
  const cache = new Map<string, GroupTrainingSummary[]>();
  const days = ["2026-12-30", "2026-12-31", "2027-01-01"];
  const calls: string[] = [];
  const snapshots: string[][] = [];
  const run = (range: string[]) => loadUpcomingTrainings(range, cache, async day => {
    calls.push(day);
    if (day === days[1]) return { data: [] };
    return { data: [exercise(day, day), exercise("group", day, 605), exercise("shared", days[0])] };
  }, new AbortController().signal, items => snapshots.push(items.map(item => item.id)));
  await run(days.slice(0, 2));
  const result = await run(days);
  assert.deepEqual(calls, days);
  assert.deepEqual(snapshots[0], [days[0], "shared"]);
  assert.deepEqual(result?.data.map(item => item.id), [days[0], "shared", days[2]]);
  assert.equal(result?.partial, false);
});

test("a failed day or station does not hide other dates and only incomplete days retry", async () => {
  const days = ["2026-12-30", "2026-12-31", "2027-01-01"];
  const cache = new Map<string, GroupTrainingSummary[]>();
  const signal = new AbortController().signal;
  const first = await loadUpcomingTrainings(days, cache, async day => {
    if (day === days[0]) throw new Error("offline");
    return { data: [exercise(day, day)], partial: day === days[1] };
  }, signal, () => {});
  assert.equal(first?.partial, true);
  assert.deepEqual(first?.data.map(item => item.id), days.slice(1));
  const retries: string[] = [];
  const second = await loadUpcomingTrainings(days, cache, async day => {
    retries.push(day);
    return { data: [exercise(day, day)] };
  }, signal, () => {});
  assert.deepEqual(retries, days.slice(0, 2));
  assert.equal(second?.partial, false);
  assert.deepEqual(second?.data.map(item => item.id), days);
});

test("leaving upcoming stops the next read and ignores a late day", async () => {
  const controller = new AbortController();
  const cache = new Map<string, GroupTrainingSummary[]>();
  const calls: string[] = [];
  const result = await loadUpcomingTrainings(["2026-12-30", "2026-12-31"], cache, async day => {
    calls.push(day);
    controller.abort();
    return { data: [exercise(day, day)] };
  }, controller.signal, () => assert.fail("stale render"));
  assert.equal(result, undefined);
  assert.equal(cache.size, 0);
  assert.deepEqual(calls, ["2026-12-30"]);
});

test("rapid Atlas replacements accept only the latest response", () => {
  const coordinator = createGameAtlasRequestCoordinator();
  const first = coordinator.start("replace");
  const latest = coordinator.start("replace");
  assert.ok(first);
  assert.ok(latest);
  assert.equal(coordinator.isCurrent(first), false);
  assert.equal(coordinator.isCurrent(latest), true);
  assert.equal(coordinator.start("append"), null);

  coordinator.finish(first);
  assert.equal(coordinator.start("append"), null);
  coordinator.finish(latest);

  const append = coordinator.start("append");
  assert.ok(append);
  assert.equal(coordinator.start("append"), null);
  coordinator.finish(append);
  assert.ok(coordinator.start("append"));
});

test("a stale append cannot block pagination after a replacement", () => {
  const coordinator = createGameAtlasRequestCoordinator();
  const staleAppend = coordinator.start("append");
  assert.ok(staleAppend);

  const replacement = coordinator.start("replace");
  assert.ok(replacement);
  coordinator.finish(replacement);

  const currentAppend = coordinator.start("append");
  assert.ok(currentAppend);
  assert.equal(coordinator.isCurrent(currentAppend), true);

  coordinator.finish(staleAppend);
  assert.equal(coordinator.start("append"), null);
  coordinator.finish(currentAppend);
  assert.ok(coordinator.start("append"));
});

test("malformed records never become clickable Atlas cards", () => {
  const valid = {
    id: "game:valid",
    booking: {
      date: "2026-09-02",
      timeFrom: "18:30",
      studioId: "studio:piter",
      studioName: "PadlHub SPB",
    },
  };
  assert.equal(isDisplayableGameAtlasRecord(valid), true);
  assert.equal(isDisplayableGameAtlasRecord({ id: "id-only" }), false);
  assert.equal(isDisplayableGameAtlasRecord({ ...valid, id: "" }), false);
  assert.equal(isDisplayableGameAtlasRecord({ ...valid, booking: { ...valid.booking, date: "bad" } }), false);
  assert.equal(isDisplayableGameAtlasRecord({ ...valid, booking: { ...valid.booking, date: "2026-02-31" } }), false);
  assert.equal(isDisplayableGameAtlasRecord({ ...valid, booking: { ...valid.booking, timeFrom: "24:00" } }), false);
  assert.equal(isDisplayableGameAtlasRecord({ ...valid, booking: { ...valid.booking, timeFrom: "" } }), false);
  assert.equal(isDisplayableGameAtlasRecord({ ...valid, booking: { ...valid.booking, studioId: "", studioName: "" } }), false);
});

test("pagination advances by raw consumed items and stops on an empty malformed page", () => {
  assert.deepEqual(
    resolveGameAtlasPagination({ requestedOffset: 50, consumedCount: 50, serverHasMore: true }),
    { nextOffset: 100, hasMore: true },
  );
  assert.deepEqual(
    resolveGameAtlasPagination({ requestedOffset: 50, consumedCount: 0, serverHasMore: true }),
    { nextOffset: 50, hasMore: false },
  );
});

test("search supports valid, empty, no-result and special-character queries", () => {
  const fields = ["Лето.Падел", "PadlHub — Санкт-Петербург", "Сергеев Тренер"];
  assert.equal(matchesAtlasSearchText(fields, "падел санкт"), true);
  assert.equal(matchesAtlasSearchText(fields, "лето.падел"), true);
  assert.equal(matchesAtlasSearchText(fields, ""), true);
  assert.equal(matchesAtlasSearchText(fields, "несуществующая игра"), false);

  const rapidlyTyped = ["п", "па", "пад", "падел", "другая"];
  const latestResult = rapidlyTyped.map((query) => matchesAtlasSearchText(fields, query)).at(-1);
  assert.equal(latestResult, false);
});

test("categories and one/multi/conflicting filters are deterministic", () => {
  const now = Date.UTC(2026, 8, 1, 12);
  assert.equal(matchesAtlasCategory("all", false, false, null, now), true);
  assert.equal(matchesAtlasCategory("open", true, false, now, now), true);
  assert.equal(matchesAtlasCategory("open", false, false, now, now), false);
  assert.equal(matchesAtlasCategory("mine", true, true, now, now), true);
  assert.equal(matchesAtlasCategory("mine", true, false, now, now), false);
  assert.equal(matchesAtlasCategory("upcoming", true, false, now + 1, now), true);
  assert.equal(matchesAtlasCategory("upcoming", true, false, null, now), false);

  assert.equal(matchesAtlasAvailability(true, ["available"]), true);
  assert.equal(matchesAtlasAvailability(false, ["available"]), false);
  assert.equal(matchesAtlasAvailability(false, ["available", "full"]), true);
  assert.equal(matchesAtlasMultiValue(["OPEN", "PAID"], "PAID"), true);
  assert.equal(matchesAtlasMultiValue(["OPEN"], "FULL"), false);
  assert.equal(matchesAtlasTimeOfDay(10 * 60, ["morning", "evening"]), true);
  assert.equal(matchesAtlasTimeOfDay(12 * 60, ["morning", "evening"]), false);
});

test("multi-select URL state round-trips, resets and combines with search", () => {
  const selected = toggleAtlasMultiValue<string>([], "available", "__all__");
  const multi = toggleAtlasMultiValue(selected, "full", "__all__");
  assert.deepEqual(multi, ["available", "full"]);
  const encoded = serializeAtlasMultiValues([...multi, "available"]);
  assert.equal(encoded, "available,full");
  assert.deepEqual(parseAtlasMultiValues(encoded, ["available", "full"]), multi);
  assert.deepEqual(toggleAtlasMultiValue(multi, "__all__", "__all__"), []);

  const combinedMatch = matchesAtlasSearchText(["PadlHub SPB"], "spb")
    && matchesAtlasAvailability(true, ["available"])
    && matchesAtlasTimeOfDay(19 * 60, ["evening"]);
  assert.equal(combinedMatch, true);
});
