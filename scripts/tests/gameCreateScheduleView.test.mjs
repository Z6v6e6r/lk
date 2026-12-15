import {
  wholeLevels,
  changeQuarterRange,
  scheduleRatingMetadata,
  quarterRangeDisplay,
  levelDisplayText,
} from "../../src/components/games/schedule/levelRange.ts";
import { getEventAllowedLevelLabel } from "../../src/utils/levelAdmission.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { build } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const { outputFiles } = await build({
  entryPoints: ["src/components/games/schedule/Schedule.tsx"],
  loader: { ".svg": "dataurl", ".css": "empty" },
  platform: "node",
  format: "cjs",
  jsx: "automatic",
  bundle: true,
  write: false,
  external: ["react", "react/jsx-runtime"],
});
const mod = { exports: {} };
new Function("require", "module", "exports", outputFiles[0].text)(
  createRequire(import.meta.url),
  mod,
  mod.exports,
);
const { Schedule, ClubPicker, ScheduleQuote, GameLevels, CommunityPublicationList } = mod.exports;
const render = (view, props) => renderToStaticMarkup(createElement(view, props));

test("CREATE shows a closed club but cannot select it and preserves distinct cities", () => {
  const html = render(ClubPicker, {
    search: "",
    cities: [
      ["Север", [{ id: "a", name: "Клуб A", isActive: false }]],
      ["Юг", [{ id: "b", name: "Клуб B", panoramicCourtsCount: 2 }]],
    ],
  });
  assert.match(html, /aria-label="Клуб A"[^>]+disabled/);
  assert.match(html, /Скоро открытие/);
  assert.match(html, /панорамик: 2/);
  assert.equal((html.match(/aria-expanded="true"/g) ?? []).length, 2);
});

const schedule = {
  dates: [new Date(2026, 11, 31), new Date(2027, 0, 1)],
  dateIndex: 1,
  duration: 90,
  format: "doubles",
  doubles: true,
  singles: false,
  times: ["18:00"],
  time: "18:00",
  endTime: () => "19:30",
  courts: [{ id: "court", name: "Корт №2 (панорамик)" }],
  courtId: "court",
  outdoor: () => false,
  when: "1 янв · 18:00–19:30",
  disabled: true,
};

test("CREATE retains the LK1 selected date index, capabilities and continuation guard", () => {
  const html = render(Schedule, schedule);
  assert.match(html, /data-date-index="1" aria-pressed="true"/);
  assert.match(html, /disabled="">1 на 1/);
  assert.match(html, /aria-label="Продолжить"[^>]+disabled/);
  assert.match(html, /Сбросить выбранное время/);
  assert.match(html, /Сбросить выбранный корт/);
  assert.match(render(Schedule, { ...schedule, disabled: false }), /1 янв · 18:00–19:30 · Корт №2/);
});

test("a failed or loading schedule never offers stale time and court buttons", () => {
  for (const change of [{ error: "Нет расписания" }, { loading: true }]) {
    const html = render(Schedule, { ...schedule, disabled: false, children: "Выбор плательщика", ...change });
    assert.match(html, /aria-label="Продолжить"[^>]+disabled/);
    assert.doesNotMatch(html, /Выбор плательщика/);
    assert.doesNotMatch(html, /aria-label="18:00–19:30"|aria-label="Корт №2"/);
    assert.match(html, /role="(?:alert|status)"/);
  }
});

test("unconfirmed benefits cannot appear free and confirmed fractional prices are preserved", () => {
  const show = (state, amountMinor) =>
    render(ScheduleQuote, {
      name: "Абонемент",
      preview: { state, amountMinor, label: "Проверка", detail: "Доплата за 30 мин" },
    });
  for (const state of ["unavailable", "checking", "limit-used"]) {
    assert.doesNotMatch(show(state, 0), /₽|Доплата/);
  }
  assert.match(show("available", 0), />0 ₽/);
  assert.match(show("available", 70750), /707,5 ₽/);
  assert.match(show("available", 70750), /Доплата за 30 мин/);
});

test("the selected levels follow LK1 state, including unrated play", () => {
  const levels = { quarterRange: wholeLevels(1, 2) };
  assert.equal(render(GameLevels, { ...levels, active: true }).match(/aria-pressed="true"/g).length, 2);
  assert.doesNotMatch(render(GameLevels, { ...levels, active: false }), /aria-pressed="true"/);
});

const title = (range) => quarterRangeDisplay(range).map(levelDisplayText).join(" … ");

test("each edge moves by one division and reverses at the boundary", () => {
  let range = wholeLevels(0, 2);
  for (const left of ["D₂", "D₃", "D₄", "D₃", "D₂", "D", "D₂"]) {
    range = changeQuarterRange(range, 0);
    assert.equal(title(range), left + " … C");
  }
  for (const right of ["C₃", "C₂", "C₁", "C₂", "C₃", "C", "C₃"]) {
    range = changeQuarterRange(range, 2);
    assert.equal(title(range), "D₂ … " + right);
  }
  const html = render(GameLevels, { active: true, quarterRange: range });
  assert.match(html, /aria-description="D₂"/);
  assert.match(html, /aria-description="C₃"/);
  assert.match(html, /clip-path:inset\(0 0% 0 25%\)/);
  assert.match(html, /clip-path:inset\(0 25% 0 0%\)/);
  assert.equal(getEventAllowedLevelLabel({ metadata: scheduleRatingMetadata(range) }), "D2–C3");
});

test("D+ keeps its own four divisions, including all ten subranges, without changing grade", () => {
  let range = changeQuarterRange(wholeLevels(0, 2), 1);
  assert.equal(title(range), "D+");
  assert.deepEqual(scheduleRatingMetadata(range), {});
  const seen = new Set([title(range)]);
  for (const pair of [
    "24",
    "34",
    "33",
    "23",
    "22",
    "12",
    "11",
    "12",
    "13",
    "23",
    "24",
    "34",
    "44",
    "34",
    "24",
    "14",
  ]) {
    range = changeQuarterRange(range, 1);
    assert.equal(range.from, 3 + Number(pair[0]));
    assert.equal(range.to, 3 + Number(pair[1]));
    seen.add(title(range));
  }
  assert.equal(seen.size, 10);
  range = changeQuarterRange(range, 1);
  assert.equal(title(range), "D+₂ … D+₄");
  assert.equal(getEventAllowedLevelLabel({ metadata: scheduleRatingMetadata(range) }), "D+2–D+4");
  assert.equal(title(changeQuarterRange(range, 2)), "D+₂ … C");
});

test("all reachable adjustments stay ordered and inside 28 divisions", () => {
  const ranges = new Map();
  const add = (range) => ranges.set(JSON.stringify(range), range);
  for (let i = 0; i < 7; i++) for (let j = i; j < 7; j++) add(wholeLevels(i, j));
  for (const range of ranges.values()) {
    for (let i = 0; i < 7; i++) {
      const next = changeQuarterRange(range, i);
      assert.ok(next.from >= 0 && next.from <= next.to && next.to < 28);
      add(next);
    }
  }
});

test("CREATE keeps the scale and reset without text below the levels", () => {
  const full = wholeLevels(1, 2);
  for (const quarterRange of [full, changeQuarterRange(full, 1)]) {
    for (const active of [true, false]) {
      const html = render(GameLevels, { active, quarterRange });
      assert.equal(html.match(/aria-pressed=/g).length, 7);
      assert.equal(html.includes('aria-label="Без уровня"'), active);
      assert.doesNotMatch(html, /<small|Нажимайте|Четверти — ориентир|Результаты игры/);
    }
  }
});

test("CREATE counts the general list among three rows and only folds a longer schedule list", () => {
  const list = (count, collapsible = true) => render(CommunityPublicationList, {
    collapsible,
    children: ["Общий список", Array.from({ length: count }, (_, i) => createElement("label", { key: i }, `Клуб ${i + 1}`))],
  });
  assert.doesNotMatch(list(2), /aria-expanded/);
  const folded = list(5);
  assert.match(folded, /Общий список.*Клуб 1.*Клуб 2/);
  assert.doesNotMatch(folded, /Клуб 3/);
  assert.match(folded, /aria-expanded="false".*Ещё 3/);
  assert.match(list(5, false), /Клуб 5/);
  assert.doesNotMatch(list(5, false), /aria-expanded/);
});
