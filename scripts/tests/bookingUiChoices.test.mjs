import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { build } from "esbuild";
import { createElement as element } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const built = await build({
  entryPoints: ["src/components/games/JoinSubscriptionOptions.tsx", "src/components/booking-ui/BookingChoices.tsx"],
  outdir: "out", bundle: true, write: false, format: "cjs", platform: "node", jsx: "automatic",
  external: ["react", "react/jsx-runtime"], define: { "import.meta.env": JSON.stringify({ VITE_LK1_BOOKING_V2_JOIN: "1" }) },
});
function load(name) {
  const mod = { exports: {} };
  const code = built.outputFiles.find(file => file.path.endsWith("/" + name + ".js")).text;
  new Function("require", "module", "exports", code)(createRequire(import.meta.url), mod, mod.exports);
  return mod.exports[name];
}
const BookingChoices = load("BookingChoices");
const JoinSubscriptionOptions = load("JoinSubscriptionOptions");
const button = key => element("button", { key, type: "button", onClick: assert.fail }, "Разовое участие");

test("OFF and ambiguous keys retain the host actions", () => {
  for (const [enabled, keys] of [[false, ["a", "b"]], [true, ["a", "a"]], [true, [undefined]]]) {
    const buttons = keys.map(button);
    const html = renderToStaticMarkup(element(BookingChoices, { enabled, title: "Запись" }, buttons));
    assert.equal(html, buttons.map(b => renderToStaticMarkup(b)).join(""));
  }
});

test("JOIN shows the server copay and zero separately and requires an explicit selection", () => {
  const paid = { state: "available", amountMinor: 96250, detail: "Доплата" };
  const html = renderToStaticMarkup(element(JoinSubscriptionOptions, {
    options: ["a", "b", "c"].map(subscriptionId => ({ subscriptionId, name: subscriptionId, balanceLabel: "Активен" })),
    preview: { ...paid, bySubscriptionId: { a: paid, b: { ...paid, amountMinor: 0 }, c: { state: "unavailable" } } },
    disabled: false, shareLabel: "1/4", onJoin: assert.fail, onRefresh: assert.fail,
  }));
  assert.match(html, /962,5 ₽/);
  assert.match(html, /· 0 ₽/);
  assert.equal((html.match(/type="radio"/g) || []).length, 3);
  assert.equal((html.match(/disabled=""/g) || []).length, 2);
  assert.doesNotMatch(html, /checked=""|Включено в абонемент/);
  assert.match(html, /lk-booking-confirm[^>]+disabled/);
});
