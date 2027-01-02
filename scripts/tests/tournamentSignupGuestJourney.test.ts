import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { confirmedLeagueEntry, hasStageSpace, leagueDivision, upcomingStages } from "../../src/components/tournament-signup/leagueStages.ts";
import { readFocusHint } from "../../src/components/tournament-signup/useSignupFocus.ts";

const confirmed = { status: "REGISTERED", bookingId: "same" };
const ok = { status: 200, data: confirmed };
const none = { status: 200, data: { status: "NONE" } };

test("only a confirmed, consistent booking can lead to a next stage", () => {
  assert.ok(confirmedLeagueEntry(confirmed, ok, ok));
  assert.ok(confirmedLeagueEntry(confirmed, none, ok));
  for (const status of ["PAYMENT_PENDING", "WAITLIST", "NONE", "CANCELLED"]) {
    assert.equal(confirmedLeagueEntry({ status, bookingId: "same" }, ok, ok), false);
    assert.equal(confirmedLeagueEntry(confirmed, ok, { status: 200, data: { status, bookingId: "same" } }), false);
  }
  for (const failed of [null, { ...ok, error: "timeout" }, { ...ok, status: 202 },
    { ...ok, data: { ...confirmed, bookingId: "other" } }]) {
    assert.equal(confirmedLeagueEntry(confirmed, failed, ok), false);
  }
  assert.equal(confirmedLeagueEntry(confirmed, none, none), false);
  assert.equal(confirmedLeagueEntry(null, ok, ok), false);
});

const communityId = "community_1798481825412_новогодняя-лига-d-d";
const now = Date.parse("2027-01-03T11:00:00+03:00");
const raw = { publicationCommunityIds: [communityId] };
function stage(day: number, status = "PUBLISHED", registrationOpen = true, count = 0) {
  const id = String(day).repeat(24);
  const event = { id, exerciseId: String(day).repeat(36), studioName: "Станция", registrationOpen,
    startsAt: `2027-01-0${day}T12:00:00+03:00`, endsAt: `2027-01-0${day}T13:30:00+03:00`,
    maxPlayers: 2, participantsCount: count };
  return { status, details: { tournamentId: id, publicTournament: event } };
}
const origin = stage(4, "PUBLISHED", false);
const booked = origin.details.publicTournament;
const posts = [origin, stage(9), stage(7, "DRAFT"), stage(5, "PUBLISHED", false),
  stage(6, "PUBLISHED", true, 2), stage(3), stage(8)];
const getStages = (items = posts, id = communityId, time = now) =>
  upcomingStages({ communityId: id, posts: items }, communityId, booked.id, booked.exerciseId, time);

test("only later published open stages in the booked division are suggested, earliest first", () => {
  assert.equal(leagueDivision(raw, now)?.name, "D/D+");
  assert.equal(leagueDivision({ publicationCommunityIds: ["other"] }, now), null);
  assert.equal(leagueDivision(raw, Date.parse("2027-01-12")), null);
  assert.deepEqual(getStages().map(s => s.id[0]), ["8", "9"]);
  assert.deepEqual(getStages(posts.slice(1)), []);
  assert.deepEqual(getStages(posts, "other"), []);
  assert.deepEqual(getStages(posts, communityId, Date.parse("2027-01-10")), []);
});

test("inconsistent capacity, wrong station, already started or cancelled stage is never promoted", () => {
  const stage = getStages()[0];
  const viva = { id: stage.exerciseId, canceled: false, studio: { name: stage.station },
    timeFrom: new Date(stage.from).toISOString(), timeTo: new Date(stage.to).toISOString(),
    maxClientsCount: 2, clientsCount: 0, availableSpots: [1, 2] };
  assert.ok(hasStageSpace(stage, viva, now));
  assert.equal(hasStageSpace(stage, viva, stage.from), false);
  for (const change of [{ canceled: true }, { availableSpots: [1, 1] }, { clientsCount: 2, availableSpots: [] },
    { id: "different" }, { studio: null }, { maxClientsCount: 3 }, { timeFrom: "invalid" }]) {
    assert.equal(hasStageSpace(stage, { ...viva, ...change }, now), false);
  }
});

test("the return hint expires, is scoped to the exact event and cannot name an action", () => {
  const old = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  const hint = { event: "t", exercise: "e", destination: "one-time", item: "one-time:x", expires: Date.now() + 50000 };
  let saved = JSON.stringify(hint);
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: { getItem: () => saved } });
  try {
    assert.equal(readFocusHint("t", "e")?.destination, "one-time");
    assert.equal(readFocusHint("t", "other"), null);
    assert.equal(readFocusHint("other", "e"), null);
    for (const patch of [{ expires: 0 }, { destination: "register" }, { item: {} }]) {
      saved = JSON.stringify({ ...hint, ...patch });
      assert.equal(readFocusHint("t", "e"), null);
    }
    saved = "{";
    assert.equal(readFocusHint("t", "e"), null);
  } finally {
    if (old) Object.defineProperty(globalThis, "sessionStorage", old);
    else Reflect.deleteProperty(globalThis, "sessionStorage");
  }
});

test("a late script after timeout cannot mount and retry reloads the same route just once", async () => {
  const source = fs.readFileSync("docs/tilda-tournament-signup.html", "utf8").split("<script>")[1].split("</script>")[0];
  let reloads = 0, mounts = 0;
  let timeout = () => assert.fail("no script timeout");
  const button = { disabled: false, onclick: () => assert.fail("missing retry") };
  const script = { onload: () => assert.fail("missing loader") };
  const root = { innerHTML: "", querySelector: () => button };
  const win: Record<string, unknown> = {
    location: { href: "https://padlhub.ru/tournaments?tournamentId=t&date=2027-01-04", reload: () => reloads++ },
  };
  vm.runInNewContext(source, {
    window: win, URL, document: {
      getElementById: (id: string) => id === "root" ? root : null,
      createElement: () => script, head: { appendChild: () => {} },
    },
    fetch: async () => ({ ok: true, json: async () => ({ version: "fixture" }) }),
    setTimeout: (callback: typeof timeout) => { timeout = callback; }, clearTimeout: () => {},
  });
  await new Promise(resolve => setImmediate(resolve));
  timeout();
  win.LKWidgetTournamentSignup = { mount: () => mounts++ };
  script.onload();
  assert.equal(mounts, 0);
  assert.match(root.innerHTML, /Повторить загрузку/);
  button.onclick();
  button.onclick();
  assert.equal(reloads, 1);
});
