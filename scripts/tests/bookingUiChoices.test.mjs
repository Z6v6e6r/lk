import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { build } from "esbuild";
import { createElement as element } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { gameMethods, storefrontMethods } from "../../src/components/booking-ui/bookingMethods.ts";

const built = await build({
  entryPoints: ["src/components/booking-ui/BookingChoices.tsx"],
  bundle: true, write: false, format: "cjs", platform: "node", jsx: "automatic",
  external: ["react", "react/jsx-runtime"],
});
const mod = { exports: {} };
new Function("require", "module", "exports", built.outputFiles[0].text)(createRequire(import.meta.url), mod, mod.exports);
const render = methods => renderToStaticMarkup(element(mod.exports.BookingChoices, { service: "game", methods }));
const method = { id: "card", title: "Полная цена", value: "500 ₽", run: assert.fail };

test("ambiguous, absent, disabled and marketing-only alternatives cannot submit a booking", () => {
  for (const list of [[method, method], []]) assert.doesNotMatch(render(list), /<button/);
  const html = render([{ ...method, disabled: true }, { ...method, id: "more", offer: true }]);
  assert.match(html, /matrix-confirm[^>]+disabled/);
  assert.doesNotMatch(html, /checked=""/);
});

test("JOIN distinguishes a copay from zero, refuses unconfirmed prices and binds the exact instance", () => {
  const calls = [];
  const options = ["a", "b", "c", "d", "e"].map(subscriptionId => ({ subscriptionId, name: subscriptionId, balanceLabel: "Активен" }));
  const paid = { state: "available", amountMinor: 96250, detail: "Доплата", basePriceMinor: 120000 };
  const methods = gameMethods(options, {
    a: paid, b: { ...paid, amountMinor: 0 }, c: { state: "unavailable" },
    d: { ...paid, amountMinor: null }, e: { ...paid, amountMinor: -1 },
  }, false, id => calls.push(id));
  const html = render(methods);
  assert.match(html, /962,5 ₽/);
  assert.match(html, /Бесплатно/);
  assert.equal((html.match(/type="radio"/g) || []).length, 5);
  assert.equal((html.match(/disabled=""/g) || []).length, 3);
  assert.deepEqual(calls, []);
  methods[1].run();
  assert.deepEqual(calls, ["b"]);
});

test("GROUP illustration cannot become a booking amount, residency is separately gated", () => {
  const calls = [];
  const offers = show => storefrontMethods("training", false, url => calls.push(url), "catalog", show, 550000);
  const [resident, ra] = offers(true);
  assert.match(render([method, resident, ra]).replaceAll("\u00a0", " "), /2 750 ₽/);
  assert.match(ra.title, /от 0 ₽/);
  assert.deepEqual(offers(false).map(x => x.id), ["offer-subscription"]);
  resident.run();
  ra.run();
  assert.deepEqual(calls, ["https://padlhub.ru/sub_hab", "catalog"]);
});

test("a quote for another subscription never enables the selected instance", () => {
  const [choice] = gameMethods([{ subscriptionId: "a", name: "РА", balanceLabel: "" }],
    { a: { state: "available", amountMinor: 0, confirmedSubscriptionId: "b" } }, false, assert.fail);
  assert.equal(choice.disabled, true);
  assert.doesNotMatch(choice.value, /Бесплатно/);
});
