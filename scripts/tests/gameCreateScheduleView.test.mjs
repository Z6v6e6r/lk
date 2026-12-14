import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { build } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const { outputFiles } = await build({
  entryPoints: ["src/components/games/schedule/Schedule.tsx"],
  loader: { ".svg": "dataurl", ".css": "empty" },
  platform: "node", format: "cjs", jsx: "automatic", bundle: true, write: false,
  external: ["react", "react/jsx-runtime"],
});
const mod = { exports: {} };
new Function("require", "module", "exports", outputFiles[0].text)(createRequire(import.meta.url), mod, mod.exports);
const { Schedule, ClubPicker, ScheduleQuote, GameLevels } = mod.exports;
const render = (view, props) => renderToStaticMarkup(createElement(view, props));

test("CREATE shows a closed club but cannot select it and preserves distinct cities", () => {
  const html = render(ClubPicker, { search: "", cities: [
    ["Север", [{id: "a", name: "Клуб A", isActive: false}]],
    ["Юг", [{id: "b", name: "Клуб B", panoramicCourtsCount: 2}]],
  ] });
  assert.match(html, /aria-label="Клуб A"[^>]+disabled/);
  assert.match(html, /Скоро открытие/);
  assert.match(html, /панорамик: 2/);
  assert.equal((html.match(/aria-expanded="true"/g) ?? []).length, 2);
});

const schedule = {
  dates: [new Date(2026, 11, 31), new Date(2027, 0, 1)], dateIndex: 1, duration: 90,
  format: "doubles", doubles: true, singles: false,
  times: ["18:00"], time: "18:00", endTime: () => "19:30",
  courts: [{ id: "court", name: "Корт №2 (панорамик)" }], courtId: "court", outdoor: () => false,
  when: "1 янв · 18:00–19:30", disabled: true,
};

test("CREATE retains the LK1 selected date index, capabilities and continuation guard", () => {
  const html = render(Schedule, schedule);
  assert.match(html, /data-date-index="1" aria-pressed="true"/);
  assert.match(html, /disabled="">1 на 1/);
  assert.match(html, /aria-label="Продолжить"[^>]+disabled/);
  assert.match(html, /Сбросить выбранное время/);
  assert.match(html, /Сбросить выбранный корт/);
  assert.match(render(Schedule, {...schedule, disabled: false}), /1 янв · 18:00–19:30 · Корт №2/);
});

test("a failed or loading schedule never offers stale time and court buttons", () => {
  for (const change of [{error: "Нет расписания"}, {loading: true}]) {
    const html = render(Schedule, {...schedule, ...change});
    assert.doesNotMatch(html, /aria-label="18:00–19:30"|aria-label="Корт №2"/);
    assert.match(html, /role="(?:alert|status)"/);
  }
});

test("unconfirmed benefits cannot appear free and confirmed fractional prices are preserved", () => {
  const show = (state, amountMinor) => render(ScheduleQuote, {
    name: "Абонемент", preview: { state, amountMinor, label: "Проверка", detail: "Доплата за 30 мин" },
  });
  for (const state of ["unavailable", "checking", "limit-used"]) {
    assert.doesNotMatch(show(state, 0), /₽|Доплата/);
  }
  assert.match(show("available", 0), />0 ₽/);
  assert.match(show("available", 70750), /707,5 ₽/);
  assert.match(show("available", 70750), /Доплата за 30 мин/);
});

test("the selected levels follow LK1 state, including unrated play", () => {
  const levels = {labels: ["D","D+","C"], min: 1, max: 2};
  assert.equal(render(GameLevels, {...levels, active:true}).match(/aria-pressed="true"/g).length, 2);
  assert.doesNotMatch(render(GameLevels, {...levels, active:false}), /aria-pressed="true"/);
});
