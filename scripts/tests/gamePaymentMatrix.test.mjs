import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { hasScheduleDiscount, schedulePriceLabels } from "../../src/components/games/schedule/priceLabels.ts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const result = await build({
  stdin: { contents: [
    'export * from "./src/components/games/GamePaymentMatrix";',
    'export * from "./src/components/games/JoinPaymentMatrix";',
  ].join("\n"), resolveDir: process.cwd() },
  bundle: true, write: false, format: "esm", platform: "node", jsx: "automatic",
  plugins: [{ name: "inline-skin", setup(builder) {
    builder.onLoad({ filter: /\.css$/ }, () => ({ contents: "", loader: "text" }));
  }}],
  external: ["react", "react/jsx-runtime"],
});
const moduleText = result.outputFiles[0].text.replace(/from "(react(?:\/jsx-runtime)?)"/g,
  (_, name) => 'from "' + import.meta.resolve(name) + '"');
const { GamePayerChoice, MatrixPaymentOptions, JoinPaymentMatrix, gameOffers, GameOfferAction } =
  await import("data:text/javascript;base64," + Buffer.from(moduleText).toString("base64"));
const prices = {
  count: 2, share: 1600,
  options: [
    { subscriptionId: "pass", name: "Абонемент", balanceLabel: "3 посещения" },
    { subscriptionId: "used", name: "Подписка", balanceLabel: "" },
    { subscriptionId: "res", name: "Резидентство", balanceLabel: "Без списания", residencyGameCandidate: true },
  ],
  preview: { bySubscriptionId: {
    pass: { state: "available", amountMinor: 0 },
    used: { state: "limit-used", label: "Лимит исчерпан", amountMinor: null },
    res: { state: "available", amountMinor: 81234, basePriceMinor: 160000, discounted: true },
  } },
};
const render = (component, props) => renderToStaticMarkup(createElement(component, { ...prices, ...props }));

test("payer comparison and checkout use the actual share count and individual quotes", () => {
  for (const html of [render(GamePayerChoice, { split: true, court: 3200 }),
    render(MatrixPaymentOptions, { selected: "res" })]) {
    assert.match(html, /1\/2 стоимости/);
    assert.match(html, /Лимит исчерпан/);
    assert.match(html, />0 ₽</);
    assert.match(html, /812,34 ₽/);
    assert.match(html, /Ваша цена.*Резидентство.*812,34 ₽.*<del[^>]*>1.600 ₽<\/del>/);
  }
  const checkout = render(MatrixPaymentOptions, { selected: "res" });
  assert.match(checkout, /matrix-option--residency is-selected/);
  assert.equal(checkout.match(/checked=""/g)?.length, 1);
  assert.equal(checkout.match(/disabled=""/g)?.length, 1);
  assert.doesNotMatch(render(MatrixPaymentOptions, { selected: undefined }), /checked=""/);
});

test("comparison uses the current share, even when the quoted tariff differs", () => {
  const quote = { state: "available", basePriceMinor: 300000, amountMinor: 70000,
    paidMinutes: 30, discounted: true };
  const promo = { duration: 90, share: 2000, preview: { bySubscriptionId: { res: quote } } };
  for (const component of [GamePayerChoice, MatrixPaymentOptions]) {
    const html = render(component, promo);
    assert.match(html, /Ваша цена.*700 ₽.*<del[^>]*>2.000 ₽<\/del>/);
    assert.doesNotMatch(html, /3.000 ₽|Ваша скидка 30%/);
    for (const share of [null, 700, 500]) {
      assert.doesNotMatch(render(component, { ...promo, share }), /<del/);
    }
  }
  assert.doesNotMatch(render(JoinPaymentMatrix, promo), /<del|Разовое участие|2.000 ₽|3.000 ₽/);
  assert.doesNotMatch(render(MatrixPaymentOptions, { ...promo, hideFullPrice: true }), /<del|Разовое участие/);
});

test("CREATE and JOIN show the same confirmed discount without a full-price choice", () => {
  const pass = { state: "available", basePriceMinor: 125000, amountMinor: 87500, paidMinutes: 60,
    discounted: true, detail: "Доплата за 60 мин" };
  const display = { bySubscriptionId: schedulePriceLabels({ pass }, 60) };
  const options = [prices.options[0]];
  const hideFullPrice = hasScheduleDiscount(1250, options, display.bySubscriptionId);
  const html = render(MatrixPaymentOptions, { options, preview: display, share: 1250, count: 4, selected: "pass", hideFullPrice });
  assert.match(html, /Скидка по подписке 30%.*875 ₽/);
  assert.doesNotMatch(html, /Доплата|Разовое участие|Полная цена|1.250 ₽|matrix-option--full/);
  assert.equal(html.match(/type="radio"/g)?.length, 1);
  assert.equal(html.match(/checked=""/g)?.length, 1);
  const join = render(JoinPaymentMatrix, { options, duration: 60, share: 1250, count: 4, preview: { bySubscriptionId: { pass } } });
  assert.match(join, /Скидка по подписке 30%.*875 ₽/);
  assert.doesNotMatch(join, /Доплата|Разовое участие|Полная цена|1.250 ₽|matrix-option--full|checked=""/);
  assert.match(join, /matrix-confirm[^>]*disabled[^>]*>Выберите подписку/);
  assert.equal(pass.detail, "Доплата за 60 мин");
});

test("only a confirmed cheaper current option hides the ordinary CREATE and JOIN rows", () => {
  const quote = { state: "available", basePriceMinor: 125000, amountMinor: 0, paidMinutes: 0, discounted: true };
  for (const [change, hidden] of [[{}, true], [{ amountMinor: 87500 }, true], [{ amountMinor: 125000 }, false],
    [{ state: "checking" }, false], [{ state: "unavailable" }, false], [{ state: "limit-used" }, false],
    [{ amountMinor: null }, false], [{ discounted: false }, false]]) {
    const bySubscriptionId = { pass: { ...quote, ...change } };
    const hideFullPrice = hasScheduleDiscount(1250, prices.options, bySubscriptionId);
    assert.equal(hideFullPrice, hidden);
    const html = render(MatrixPaymentOptions, { preview: { bySubscriptionId }, share: 1250, hideFullPrice });
    assert.equal(html.includes("Разовое участие"), !hidden);
    if (hidden) assert.doesNotMatch(html, /Полная цена|1.250 ₽/);
    const join = render(JoinPaymentMatrix, { duration: 60, preview: { bySubscriptionId }, share: 1250 });
    assert.equal(join.includes("Разовое участие"), !hidden);
    if (hidden) assert.doesNotMatch(join, /Полная цена|1.250 ₽|Доплата/);
  }
  assert.equal(hasScheduleDiscount(1250, [], { pass: quote }), false);
  assert.match(render(JoinPaymentMatrix, { options: [], preview: { bySubscriptionId: { pass: quote } } }), /Разовое участие/);
});

test("JOIN shows each benefit separately and excludes included minutes from the discount", () => {
  const quote = { state: "available", basePriceMinor: 300000, discounted: true, detail: "Доплата за 30 мин" };
  const bySubscriptionId = {
    pass: { ...quote, amountMinor: 0, paidMinutes: 0 },
    used: prices.preview.bySubscriptionId.used,
    res: { ...quote, amountMinor: 70000, paidMinutes: 30 },
  };
  const html = render(JoinPaymentMatrix, { duration: 90, share: 3000, preview: { bySubscriptionId } });
  assert.match(html, /Абонемент.*0 ₽.*Лимит исчерпан.*Резидентство.*Скидка по подписке 30%.*700 ₽/);
  assert.equal(html.match(/Скидка по подписке/g)?.length, 1);
  assert.doesNotMatch(html, /Доплата|Разовое участие|Полная цена|3.000 ₽|checked=""/);
});

test("whole court keeps only the host price and the applied promo", () => {
  const html = render(MatrixPaymentOptions, { selected: null, wholeCourt: true, hideFullPrice: true, share: 2700, promo: true });
  assert.equal(html.match(/type="radio"/g)?.length, 1);
  assert.match(html, /По промокоду/);
  assert.match(html, /2.700 ₽/);
  assert.doesNotMatch(html, /812,34|3 посещения/);
});

test("JOIN keeps the ordinary method during lookup errors and disables confirmation when full or busy", () => {
  for (const state of [{ full: true }, { busy: true }, { disabled: true }]) {
    assert.match(render(JoinPaymentMatrix, state), /<button[^>]+matrix-confirm[^>]+disabled/);
  }
  const error = render(JoinPaymentMatrix, { error: "Ошибка загрузки" });
  assert.match(error, /Проверить снова/);
  assert.match(error, /Оплатить 1.600 ₽/);
  assert.doesNotMatch(error, /812,34/);
});

test("JOIN never offers the fallback tariff while the ordinary share is unknown", () => {
  for (const share of [null, 0, -1, NaN, Infinity]) {
    const html = render(JoinPaymentMatrix, { share });
    assert.match(html, /matrix-option--full [^>]*><input[^>]*disabled/);
    assert.match(html, /<button[^>]+matrix-confirm[^>]+disabled[^>]*>Цена уточняется/);
    assert.match(html, /matrix-option--residency [^>]*><input(?![^>]*disabled)/);
  }
});

test("personal offers compare the actual share, including server rounding, without selecting a debit", () => {
  const check = { isCurrent: () => true };
  for (const [share, expected] of [[1250, 875], [1200, 840], [1200.02, 840.02]]) {
    for (const duration of [60, 90, 120]) {
      const offers = gameOffers(check, share, duration, false);
      assert.deepEqual(offers.map(row => row.amount), [expected, 0]);
      const html = render(JoinPaymentMatrix, { offerCheck: check, duration, share, options: [] });
      assert.equal(html.match(/type="radio"/g)?.length, 3);
      assert.equal(html.match(/checked=""/g)?.length, 1);
      assert.match(html, /matrix-option--full is-selected/);
      assert.match(html, /С Резидентством/);
      assert.doesNotMatch(html, /не найден/);
    }
  }
  for (const state of [{ loading: true }, { full: true }, { error: "Ошибка" }, { share: 0 },
    { duration: 180 }, { offerCheck: null }, { offerCheck: { isCurrent: () => false } }]) {
    const html = render(JoinPaymentMatrix, { duration: 60, offerCheck: check, options: [], ...state });
    assert.equal(html.match(/type="radio"/g)?.length, 1);
  }
  assert.equal(gameOffers(check, 1250, 60, true).length, 0);
  assert.match(render(GameOfferAction, { selected: "subscription", offers: [], check }), /disabled/);
});

test("JOIN preselects the only covered Residency and still requires the buyer to confirm payment", () => {
  const options = ["old", "renewal"].map(subscriptionId => ({ ...prices.options[2], subscriptionId }));
  const renewal = { state: "available", confirmedSubscriptionId: "renewal", amountMinor: 87500,
    basePriceMinor: 125000, discounted: true, paidMinutes: 60 };
  const renderChoice = old => render(JoinPaymentMatrix, { options, duration: 60, share: 1250,
    preview: { bySubscriptionId: { old, renewal } } });
  const html = renderChoice({ state: "unavailable", outsideTerm: true, amountMinor: null });
  assert.equal(html.match(/checked=""/g)?.length, 1);
  assert.match(html, /matrix-confirm[^>]*>Оплатить 875 ₽/);
  assert.doesNotMatch(html, /Разовое участие/);
  assert.doesNotMatch(renderChoice({ ...renewal, confirmedSubscriptionId: "old" }), /checked=""/);
  assert.doesNotMatch(renderChoice({ state: "unavailable" }), /checked=""/);
});

test("JOIN preselects only the exact confirmed single Residency quote and still requires payment confirmation", () => {
  const quote = { state: "available", confirmedSubscriptionId: "res", basePriceMinor: 160000, amountMinor: 112000,
    appliedSubscriptionProductId: "4037a3a3-e551-4f9a-a9db-1410e46b8635", discounted: true, paidMinutes: 60 };
  const show = patch => render(JoinPaymentMatrix, { duration: 60, options: [prices.options[2]],
    preview: { bySubscriptionId: { res: { ...quote, ...patch } } } });
  assert.match(show({}), /checked="".*Оплатить 1.120 ₽/);
  for (const patch of [{ basePriceMinor: 300000 }, { appliedSubscriptionProductId: undefined }, { confirmedSubscriptionId: "other" }]) {
    assert.doesNotMatch(show(patch), /checked=""/);
  }
});
