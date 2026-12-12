import { isKidsAcademyTraining, isPadelKidsProduct, needsPadelKidsIdentity, PADEL_KIDS_PRODUCT_ID, resolvePadelKidsVisits } from "../../src/utils/kidsTrainingSubscriptions.ts";
import { oneTimeTournamentDirection } from "../../src/utils/tournamentSubscriptionDiscount.ts";
import { RESIDENCY_PRODUCT_ID } from "../../src/residency/residencyPurchase.ts";
import { buildTournamentPricingPreviewFromCheckout, confirmsNoOwnedResidency, isResidentDayMembershipOffer, isResidentDayTournament } from "../../src/utils/tournamentPricingPreview.ts";
import { prefetchEventDiscount } from "../../src/lk-pilot/prefetchEventDiscount.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import ts from "typescript";
import { renderToStaticMarkup } from "react-dom/server";
import {
  getAppliedGroupSchedulePromoPreview,
  isGroupSchedulePromoPreviewApplicable,
  isGroupSchedulePromoProduct,
  normalizeGroupSchedulePromoCode,
} from "../../src/utils/groupSchedulePromo.ts";
import { isTrialGroupTraining, trialGroupCheckoutOperationId } from "../../src/utils/trialGroupTraining.ts";
import {
  beginGroupVisit, endGroupVisit, forgetGroupVisit, matchGroupVisit, pendingGroupVisit, rememberGroupVisit,
} from "../../src/utils/groupVisitConfirmation.ts";
import { getGroupScheduleOwnedSubscriptions } from "../../src/utils/groupScheduleOwnedPacks.ts";
import { hasGroupTrainingSubscriptionEvidence } from "../../src/utils/groupScheduleSubscriptionOffer.ts";
import { resolveSubscriptionUsageDisplay } from "../../src/utils/subscriptionValidity.ts";
import { RA_BOOST_PRODUCT_ID } from "../../src/consts/subscriptionProductIds.ts";

const require = createRequire(import.meta.url);
const parse = path => ts.createSourceFile(path, fs.readFileSync(path, "utf8"),
  ts.ScriptTarget.Latest, true, path.endsWith("tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
const api = parse("src/utils/tournamentSignupApi.ts");
const page = parse("src/components/group-schedule/GroupSchedulePage.tsx");
function find(source, predicate) {
  let result;
  function visit(node) {
    if (!result && predicate(node)) result = node;
    if (!result) ts.forEachChild(node, visit);
  }
  visit(source);
  assert.ok(result, "production node must exist");
  return result;
}
function evaluate(expression, dependencies = {}) {
  const code = ts.transpileModule(`const subject = ${expression};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  }).outputText;
  return new Function("require", "exports", ...Object.keys(dependencies), code + "\nreturn subject;")(
    require, {}, ...Object.values(dependencies));
}
function callback(name, dependencies) {
  const node = find(page, node => ts.isVariableDeclaration(node) && node.name.getText(page) === name);
  return evaluate(node.initializer.arguments[0].getText(page), dependencies);
}
const product = (source = "one-time", id = "fixture-product") => ({
  id, source, name: "Пробная тренировка", type: "SERVICE", cost: 150000, raw: {},
});
const profile = { id: "fixture-actor", phone: "fixture-phone" };
const training = { id: "fixture-exercise", directionId: 4971, raw: {} };
const checkout = (overrides = {}) => ({
  profile, exercise: { id: training.id }, studioId: "fixture-studio",
  clientSubscriptions: [], purchasedProducts: [], oneTimes: [product()], subscriptions: [], ...overrides,
});
const getErrorMessage = (error, fallback) => error?.message || fallback;
const residentOffer = {
  ...product("subscription", RESIDENCY_PRODUCT_ID), type: "SUBSCRIPTION",
  name: "Резидентство ПадлхАБ", cost: 79000, raw: { cost: 79000 },
};
const completeOwnedList = (content = []) => ({ content, last: true, totalElements: content.length, number: 0 });

function checkoutReader(name, failed, extraExercise = {}, sellable = [product()], resolveTournamentCustomPricing = () => null,
  ownership = { data: completeOwnedList(), error: null, status: 200 }, overrides = {}) {
  const calls = [];
  const ownedReads = [];
  const exercise = { id: training.id, availableClientSubscriptions: [product("client-subscription", "owned-pack")],
    availableClientOneTimes: [product("client-one-time", "owned-visit")], ...extraExercise };
  const dependencies = {
    TENANT_KEY: "fixture",
    LK1_MONEY_DISCOUNT_CHECKOUT_ENABLED: false,
    request: async (url, options) => {
      calls.push({ url, options });
      if (failed.some(kind => url.includes(`/products/${kind}?`))) {
        return { data: null, error: { status: 503, message: "fixture failure" }, status: 503 };
      }
      const data = url.endsWith("/profile") ? profile : url.includes("/exercises/") ? exercise
        : failed.includes("empty") ? [] : url.includes("/products/subscriptions?") ? sellable : [product()];
      return { data, error: null, status: 200 };
    },
    isRecord: value => Boolean(value && typeof value === "object"),
    pickNestedRecord: () => null,
    pickString: () => null,
    resolveTournamentCustomPricing, oneTimeTournamentDirection, isResidentDayTournament, isKidsAcademyTraining, isPadelKidsProduct,
    RESIDENCY_PRODUCT_ID, confirmsNoOwnedResidency, isResidentDayMembershipOffer,
    readAuthToken: () => "fixture-session",
    apiFetchSubscriptions: async options => { ownedReads.push(options); return ownership; },
    needsPadelKidsIdentity, resolvePadelKidsVisits,
    pickFirstArray: (value, keys) => value[keys[0]] || [],
    normalizeVivaProducts: (items, source) => items.map(item => ({ ...item, source })),
    filterClientSubscriptionsForExercise: items => items,
    extractItems: value => value,
    resolveSubscriptionCategoryDailyLimitCategoryFromEvent: () => "group_training",
    resolveClientSubscriptionProductNames: async items => items,
    selectTournamentVivaOwnBooking: () => null, isSpanishTrainingExercise: () => false,
    isTopokratyExercise: () => false, prefetchEventDiscount,
    ...overrides,
  };
  const declarations = [
    "readVivaTournamentSubscriptionProducts", "readResidentDayMembershipOffer", "canOfferNewResidentDayMembership",
    "startVivaCheckoutReads", "fetchTournamentVivaMyBooking", name,
  ].map(id => find(api, node => ts.isFunctionDeclaration(node) && node.name?.text === id)
    .getText(api).replace(/^export /, "")).join("\n");
  const methods = evaluate(`(() => { ${declarations}; return {
    read: ${name}, start: startVivaCheckoutReads, booking: fetchTournamentVivaMyBooking,
  }; })()`, dependencies);
  return { ...methods, calls, ownedReads };
}

test("partial and total tariff failures remain visible without dropping owned visits or successful sources", async () => {
  for (const name of ["apiFetchTournamentVivaCheckout", "apiFetchTournamentVivaPublicCheckout"]) {
    for (const failed of [["one-times"], ["subscriptions"], ["one-times", "subscriptions"], ["empty"]]) {
      const { read, calls } = checkoutReader(name, failed);
      const result = await read(training.id);
      assert.equal(result.error, null);
      assert.equal(result.data.oneTimes.length, failed.includes("one-times") || failed.includes("empty") ? 0 : 1);
      assert.equal(result.data.subscriptions.length, failed.includes("subscriptions") || failed.includes("empty") ? 0 : 1);
      assert.deepEqual(result.data.tariffErrors, [
        ...(failed.includes("one-times") ? ["Не удалось загрузить тарифы разовых посещений."] : []),
        ...(failed.includes("subscriptions") ? ["Не удалось загрузить тарифы абонементов."] : []),
      ]);
      if (name === "apiFetchTournamentVivaCheckout") {
        assert.deepEqual(result.data.purchasedProducts.map(item => item.source), ["client-subscription", "client-one-time"]);
      }
      assert.ok(calls.every(call => call.options.method === "GET"));
    }
  }
});

test("child tournament checkout preserves the paid tariff and omits subscription offers", async () => {
  for (const name of ["apiFetchTournamentVivaCheckout", "apiFetchTournamentVivaPublicCheckout"]) {
    const { read, calls } = checkoutReader(name, ["subscriptions"], { direction: { id: 7108 } });
    const result = await read(training.id);
    assert.equal(result.error, null);
    assert.equal(result.data.oneTimes.length, 1);
    assert.equal(result.data.oneTimes[0].cost, 150000);
    assert.deepEqual(result.data.clientSubscriptions, []);
    assert.deepEqual(result.data.subscriptions, []);
    assert.deepEqual(result.data.tariffErrors, []);
    assert.equal(calls.some(call => call.url.includes("/products/subscriptions?")), false);
  }
});

test("New Year checkout offers only Viva one-time payment and never requests a discount", async () => {
  for (const name of ["apiFetchTournamentVivaCheckout", "apiFetchTournamentVivaPublicCheckout"]) {
    const { read, calls, ownedReads } = checkoutReader(name, [], { direction: { id: "7583" }, type: { id: 839 } },
      [residentOffer], () => assert.fail("custom pricing must not override this direction"));
    const result = await read(training.id, {
      pilotDiscountPreview: { kind: "TOURNAMENT", signal: new AbortController().signal },
    });
    assert.equal(result.error, null);
    assert.deepEqual(result.data.oneTimes, [product()]);
    assert.deepEqual(result.data.purchasedProducts, []);
    assert.deepEqual(result.data.clientSubscriptions, []);
    assert.deepEqual(result.data.subscriptions, []);
    assert.equal(result.data.discountPreview, undefined);
    assert.equal(calls.some(call => call.url.includes("/products/subscriptions?")), false);
    assert.deepEqual(ownedReads, []);
  }
});

test("Resident Day guests see the one-time price without requesting the subscription catalog or ownership", async () => {
  const { read, calls, ownedReads } = checkoutReader("apiFetchTournamentVivaPublicCheckout", [], { direction: { id: 7291 } }, [residentOffer]);
  const result = await read(training.id);
  assert.deepEqual(result.data.subscriptions, []);
  assert.deepEqual(buildTournamentPricingPreviewFromCheckout(result.data)?.rows.map(row => row.id), ["one-time-fixture-product"]);
  assert.equal(calls.some(call => call.url.includes("/products/subscriptions?")), false);
  assert.deepEqual(ownedReads, []);
});

test("Resident Day offers only the exact 790 ₽ membership after confirmed absence", async () => {
  const options = [product(), residentOffer];
  const customPricing = () => assert.fail("Resident Day must use Viva tariffs even if a skin sets a custom price");
  const active = { name: "Резидентство ПадлхАБ", status: "ACTIVE", visitsLeft: 0 };
  for (const [data, error, available] of [
    [completeOwnedList(), null, true],
    [completeOwnedList([{ ...active, status: "EXPIRED" }]), null, true],
    [completeOwnedList([active]), null, false],
    [completeOwnedList([{ subscription: { product: { id: RESIDENCY_PRODUCT_ID } }, status: "FROZEN" }]), null, false],
    [{ ...completeOwnedList(), last: false }, null, false],
    [null, { status: 503 }, false],
  ]) {
    const { read, calls, ownedReads } = checkoutReader("apiFetchTournamentVivaCheckout", [], { directionId: 7291 }, options,
      customPricing, { data, error, status: error?.status || 200 });
    const result = await read(training.id, { skinPriceLabel: "2 000 ₽" });
    assert.equal(result.error, null);
    assert.deepEqual(result.data.oneTimes.map(item => item.source), ["one-time"]);
    assert.deepEqual(result.data.clientSubscriptions.map(item => item.id), ["owned-pack"]);
    assert.deepEqual(result.data.subscriptions, available ? [residentOffer] : []);
    assert.equal(calls.find(call => call.url.includes("/products/subscriptions?"))?.options.cache, "no-store");
    assert.deepEqual(ownedReads, [{ includeFinished: true, size: 1000, fresh: true }]);
  }
});

test("Resident Day hides unavailable, duplicate and changed-price catalog entries without checking ownership", async () => {
  for (const sellable of [
    [product()],
    [{ ...residentOffer, raw: { cost: 78999.9 } }],
    [{ ...residentOffer, raw: { cost: 79000, onlyInternalSale: true } }],
    [residentOffer, { ...residentOffer, cost: 80000, raw: { cost: 80000 } }],
  ]) {
    const { read, ownedReads } = checkoutReader("apiFetchTournamentVivaCheckout", [], { directionId: 7291 }, sellable);
    const result = await read(training.id);
    assert.deepEqual(result.data.subscriptions, []);
    assert.deepEqual(ownedReads, []);
  }
});

test("Resident Day purchase rechecks ownership, catalog, session and the provider's payment amount", async () => {
  const node = find(api, candidate => ts.isFunctionDeclaration(candidate) && candidate.name?.text === "apiCreateTournamentVivaTransaction");
  const freshOffer = { ...residentOffer, name: "Актуальное резидентство" };
  for (const scenario of ["available", "owned", "catalog-changed", "session-changed", "wrong-sku",
    "payment-mismatch", "payment-missing", "create-unknown", "exact-operation"]) {
    let session = "fixture-session";
    const transactions = [];
    let catalogReads = 0;
    const create = evaluate(node.getText(api).replace(/^export /, ""), {
      TRIAL_GROUP_CHECKOUT_ENABLED: false, isSpanishTrainingExercise: () => false, isTopokratyExercise: () => false,
      isKidsAcademyTraining, oneTimeTournamentDirection, isResidentDayTournament, isResidentDayMembershipOffer,
      readAuthToken: () => session,
      canOfferNewResidentDayMembership: async () => scenario !== "owned",
      readVivaTournamentSubscriptionProducts: async () => {
        if (scenario === "session-changed") session = "different-session";
        catalogReads++;
        return { error: null };
      },
      readResidentDayMembershipOffer: () => scenario === "catalog-changed" ? null : freshOffer,
      residentDayMembershipUnavailable: () => ({ status: 409, data: null }),
      residentDayMembershipPaymentUnverified: () => ({ status: 202, data: null }),
      createVivaPaymentWatcher: async () => assert.fail("an actor-wide payment event cannot prove this purchase"),
      buildTournamentPaymentReturnUrls: () => ({ successUrl: null, failUrl: null }),
      buildTournamentVivaTransactionPayload: ({ product: selectedProduct }) => ({ id: selectedProduct.id, name: selectedProduct.name }),
      API_BASE: "https://fixture.test", TENANT_KEY: "fixture",
      extractTransactionId: data => data.transactionId ?? null,
      extractBookingId: () => "fixture-booking",
      extractPaymentUrl: data => data.paymentUrl,
      extractToPay: data => data.toPay ?? null,
      buildPaymentExpiresAt: () => "fixture-expiry",
      pollTournamentVivaPaymentResolution: async () => assert.fail("an exercise booking cannot prove this purchase"),
      pollTournamentVivaOperationResolution: async transactionId => {
        assert.equal(transactionId, "exact-transaction");
        return { paymentUrl: "https://checkout.fixture.test", raw: {} };
      },
      pollTournamentVivaTransactionResolution: async () => null,
      withTournamentPaymentBudget: async promises => Promise.race(promises),
      pickNumber: (value, keys) => keys.map(key => value?.[key]).find(Number.isFinite) ?? null,
      request: async (url, options) => {
        transactions.push({ url, options });
        if (scenario === "create-unknown") return { data: null, status: 503, error: { message: "Synthetic timeout" } };
        if (scenario === "exact-operation") return { data: { transactionId: "exact-transaction", toPay: 79000 }, error: null, status: 200 };
        const toPay = scenario === "payment-mismatch" ? 80000 : scenario === "payment-missing" ? undefined : 79000;
        return { data: { paymentUrl: "https://checkout.fixture.test", toPay }, error: null, status: 200 };
      },
    });
    const result = await create({ exerciseId: "fixture-event", exercise: { directionId: 7291 },
      product: scenario === "wrong-sku" ? { ...residentOffer, id: "foreign-sku" } : residentOffer });
    const opensTrustedLink = ["available", "exact-operation"].includes(scenario);
    const expectsWrite = opensTrustedLink || ["payment-mismatch", "payment-missing", "create-unknown"].includes(scenario);
    assert.equal(catalogReads, scenario === "wrong-sku" ? 0 : 1);
    assert.equal(result.status, opensTrustedLink ? 200 : expectsWrite ? 202 : 409);
    assert.equal(transactions.length, expectsWrite ? 1 : 0);
    if (opensTrustedLink) {
      assert.equal(result.data.paymentUrl, "https://checkout.fixture.test");
      assert.equal(transactions[0].options.headers.Authorization, "Bearer fixture-session");
      assert.deepEqual(JSON.parse(transactions[0].options.body), { id: RESIDENCY_PRODUCT_ID, name: freshOffer.name });
    } else {
      assert.equal(result.data, null);
    }
  }
});

function promoHarness(preview) {
  const state = { applied: null, loading: false, error: null, input: "", request: { current: 0 } };
  const calls = [];
  const apply = callback("applyPromoCode", {
    promoInput: " fixture-promo ", subscriptionUsageShadowEnabled: false,
    subscriptionUsageShadowReject: () => assert.fail("unexpected shadow call"),
    normalizeGroupSchedulePromoCode, isGroupSchedulePromoProduct, isGroupSchedulePromoPreviewApplicable,
    promoRequestIdRef: state.request, getErrorMessage,
    setPromoError: value => { state.error = value; },
    setAppliedPromo: value => { state.applied = value; },
    setPromoLoading: value => { state.loading = value; },
    setPromoInput: value => { state.input = value; },
    apiPreviewTournamentVivaTransaction: async params => { calls.push(params); return preview(params); },
  });
  return { state, calls, apply };
}
const preview = amount => ({ data: { sumMinor: 150000, discountMinor: 150000 - amount,
  toPayMinor: amount }, error: null, status: 200 });

test("promo uses the exact purchasable service and accepts a full provider discount", async () => {
  const harness = promoHarness(() => preview(0));
  await harness.apply(training, checkout({ subscriptions: [product("subscription")],
    purchasedProducts: [product("client-one-time")] }));
  assert.equal(harness.calls.length, 1);
  assert.equal(harness.calls[0].promoCode, "FIXTURE-PROMO");
  assert.equal(harness.calls[0].product.source, "one-time");
  assert.equal(harness.state.loading, false);
  assert.equal(harness.state.applied.exerciseId, training.id);
  assert.equal(harness.state.applied.clientId, profile.id);
  assert.equal(harness.state.applied.previewsByProductId["fixture-product"].toPayMinor, 0);
});

test("rejected preview settles loading and leaves ordinary booking available", async () => {
  for (const run of [() => Promise.reject(new Error("offline")), () => ({ data: null, error: { message: "Неверный код" } })]) {
    const harness = promoHarness(run);
    await harness.apply(training, checkout());
    assert.equal(harness.state.loading, false);
    assert.equal(harness.state.applied, null);
    assert.ok(harness.state.error);
  }
});

test("stale preview cannot restore a promo after checkout or account invalidation", async () => {
  let resolve;
  const harness = promoHarness(() => new Promise(done => { resolve = done; }));
  const pending = harness.apply(training, checkout());
  harness.state.request.current++;
  harness.state.applied = null;
  harness.state.loading = false;
  resolve(preview(0));
  await pending;
  assert.equal(harness.state.applied, null);
  const reset = find(page, node => ts.isCallExpression(node) && node.expression.getText(page) === "useEffect"
    && node.arguments[0]?.getText(page).includes('setPromoInput("")'));
  for (const name of ["checkout", "phone", "selectedId", "isRestoringSession"]) {
    assert.ok(reset.arguments[1].getText(page).includes(name), `invalidation must observe ${name}`);
  }
});

function elements(node, type) {
  if (Array.isArray(node)) return node.flatMap(child => elements(child, type));
  if (!node || typeof node !== "object") return [];
  return [...(node.type === type ? [node] : []), ...elements(node.props?.children, type)];
}
function paymentOptions(overrides = {}) {
  const current = overrides.checkout || checkout();
  const expression = find(page, node => ts.isJsxExpression(node) && node.expression
    && /^!subscriptionUsageShadowEnabled\s*&& !registrationLoading\s*&& !isRegistered\s*&& !trialBookingBlocked/.test(node.expression.getText(page)));
  const owned = find(page, node => ts.isVariableDeclaration(node) && node.name.getText(page) === "ownedOneTimes");
  return evaluate(expression.expression.getText(page), {
    subscriptionUsageShadowEnabled: false, registrationLoading: false, isRegistered: false,
    trialBookingBlocked: false, pendingLevelCheckout: false, awaitingVisit: false, detailLoading: false, checkout: current, selectedTraining: training,
    ownedOneTimes: evaluate(owned.initializer.getText(page), { checkout: current }),
    pricePanel: { current: null }, priceLoadFailed: false, ownedSubscriptions: [], purchasableProducts: current.oneTimes, discountPending: false, discountError: null,
    actionLoading: false, promoLoading: false, appliedPromo: null, currentDiscountQuotes: [],
    patriotsTournamentSelected: false, shouldShowSubscriptionPurchaseLink: false,
    shouldShowGroupSchedulePromoSection: true, isGroupSchedulePromoExpanded: true,
    groupSchedulePromoSectionId: "fixture-promo-section", GROUP_SCHEDULE_PROMO_TRIGGER_TEXT: "Есть промокод",
    promoInput: "", promoError: null, getAppliedGroupSchedulePromoPreview,
    matchGroupScheduleSubscriptionDiscount: () => null,
    formatProductPrice: () => "1500 ₽", formatProductPurchaseSuffix: () => "",
    formatMoneyMinor: amount => `${amount / 100} ₽`,
    completeRegistration: () => {}, setGroupSchedulePromoExpanded: () => {},
    ...overrides,
  });
}

test("a ready quote cannot expose payment options before the full training detail", () => {
  assert.equal(paymentOptions({ detailLoading: true }), false);
});

test("training purchase offers show RA Boost duration and Energy visits", () => {
  const raBoost = {
    id: RA_BOOST_PRODUCT_ID, name: "РАбуста", source: "subscription",
    type: "SUBSCRIPTION", cost: 880000, visitsTotal: 30,
  };
  const energy = { ...raBoost, id: "fixture-energy", name: "Энергия 5 🎾", cost: 1980000, visitsTotal: 5 };
  const formatters = {};
  for (const name of ["formatMoneyMinor", "formatProductPrice", "formatProductPurchaseSuffix"]) {
    const declaration = find(page, node => ts.isFunctionDeclaration(node) && node.name?.text === name);
    formatters[name] = evaluate(declaration.getText(page), { RA_BOOST_PRODUCT_ID, ...formatters });
  }
  const html = renderToStaticMarkup(paymentOptions({
    purchasableProducts: [raBoost, energy],
    ...formatters,
  })).replace(/\s|&nbsp;/g, "");

  assert.match(html, /РАбуста<.*8800₽\/7дней/);
  assert.match(html, /Энергия5🎾<.*19800₽\/5посещ\./);
  assert.doesNotMatch(html, /30посещ\./);
});

test("owned one-time visit has a working action, original source and no inferred zero price", () => {
  const visit = product("client-one-time", "owned-visit");
  visit.cost = null;
  const current = checkout({ oneTimes: [], purchasedProducts: [visit] });
  const calls = [];
  const tree = paymentOptions({ checkout: current, completeRegistration: (...args) => calls.push(args) });
  const html = renderToStaticMarkup(tree);
  assert.match(html, /Использовать разовое посещение/);
  assert.doesNotMatch(html, /Нет доступных способов записи|0 ₽/);
  const button = elements(tree, "button").find(item => renderToStaticMarkup(item).includes("Использовать"));
  button.props.onClick();
  assert.deepEqual(calls[0], [training, current, visit]);
});

test("successful promo exposes an explicit booking action while subscription quotes are still loading", () => {
  for (const amount of [0, 50000]) {
    const calls = [];
    const appliedPromo = { code: "FIXTURE-PROMO", exerciseId: training.id, clientId: profile.id,
      previewsByProductId: { "fixture-product": preview(amount).data } };
    const tree = paymentOptions({ appliedPromo, discountPending: true, completeRegistration: (...args) => calls.push(args) });
    const label = amount === 0 ? "Записаться бесплатно" : "Записаться за 500 ₽";
    const button = elements(tree, "button").find(item => renderToStaticMarkup(item).includes(label));
    assert.ok(button);
    assert.equal(button.props.disabled, false);
    button.props.onClick();
    assert.equal(calls[0][2].source, "one-time");
    assert.equal(calls[0][3], "FIXTURE-PROMO");
  }
});

test("trial eligibility blocks all booking actions, including owned visits and promo", () => {
  assert.equal(paymentOptions({ trialBookingBlocked: true }), false);
});

test("tariff error alert retries reads, and failed tariffs are not reported as an empty catalogue", () => {
  const current = checkout({ oneTimes: [], tariffErrors: ["Не удалось загрузить тарифы разовых посещений."] });
  assert.doesNotMatch(renderToStaticMarkup(paymentOptions({ checkout: current })), /Нет доступных способов записи/);
  const expression = find(page, node => ts.isJsxExpression(node) && node.expression
    && node.expression.getText(page).startsWith("!subscriptionUsageShadowEnabled && !registrationLoading")
    && node.expression.getText(page).includes("checkoutLoadError"));
  for (const checkoutLoadError of [null, "Не удалось получить способы записи."]) {
    const pricePanel = { current: null };
    const flag = find(page, node => ts.isVariableDeclaration(node) && node.name.getText(page) === "priceLoadFailed");
    const priceLoadFailed = evaluate(flag.initializer.getText(page), {
      checkoutLoadError, selectedId: current.exercise.id, checkout: checkoutLoadError ? null : current,
    });
    assert.equal(priceLoadFailed, true);
    const calls = [];
    const tree = evaluate(expression.expression.getText(page), {
      pricePanel, priceLoadFailed, subscriptionUsageShadowEnabled: false, registrationLoading: false, checkoutLoadError,
      checkout: current, selectedTraining: training, actionLoading: false,
      loadRegistrationState: value => calls.push(value),
    });
    assert.match(renderToStaticMarkup(tree), /role="alert"/);
    assert.equal(tree.props.ref, pricePanel);
    elements(tree, "button")[0].props.onClick();
    assert.deepEqual(calls, [training]);
  }
});

test("booking callback forwards the promo unchanged and cannot bypass trial eligibility", async () => {
  for (const blocked of [false, true]) {
    const calls = [];
    const complete = callback("completeRegistration", {
      admissionRef: { current: { detail: training } }, checkLevel: async () => true,
      subscriptionUsageShadowEnabled: false, selectedId: training.id, registrationRequestIdRef: { current: 1 },
      pendingGroupVisit: () => null, beginGroupVisit, endGroupVisit,
      TRIAL_GROUP_CHECKOUT_ENABLED: true, isTrialGroupTraining: () => true,
      isGroupScheduleTournament: () => false,
      checkoutSessionRef: { current: "fixture-session" }, pendingLevelCheckouts: new Set(),
      trialBookingBlocked: blocked, trialEligibilityKey: `${profile.id}:${training.id}`,
      currentTrialEligibility: { message: "fixture denial" },
      setDetailError: () => {}, setActionLoading: () => {}, setActionMessage: () => {},
      buildPaymentReturnUrls: () => ({ successUrl: "fixture-success", failUrl: "fixture-fail" }),
      getErrorMessage,
      apiCreateTournamentVivaTransaction: async params => {
        calls.push(params);
        return { data: null, error: { message: "fixture stop" } };
      },
    });
    await complete(training, checkout(), product(), "FIXTURE-PROMO");
    assert.equal(calls.length, blocked ? 0 : 1);
    if (!blocked) assert.equal(calls[0].promoCode, "FIXTURE-PROMO");
  }
});

test("actual trial transaction preserves the promo and owned visit source through the guarded single-shot route", async () => {
  const node = find(api, node => ts.isFunctionDeclaration(node) && node.name?.text === "apiCreateTournamentVivaTransaction");
  for (const source of ["one-time", "client-one-time"]) {
    const calls = [];
    const create = evaluate(node.getText(api).replace(/^export /, ""), {
      isSpanishTrainingExercise: () => false, isKidsAcademyTraining, oneTimeTournamentDirection, isTrialGroupTraining, TRIAL_GROUP_CHECKOUT_ENABLED: true,
      createVivaPaymentWatcher: async () => ({ close() {} }),
      buildTournamentPaymentReturnUrls: () => ({ successUrl: null, failUrl: null }),
      buildTournamentVivaTransactionPayload: () => ({}),
      trialGroupCheckoutOperationId, getServ2Origin: () => "https://fixture.invalid",
      readVivaFailureCode: () => null,
      pickString: () => null,
      request: async (url, options) => {
        calls.push({ url, options });
        return { data: null, error: { message: "fixture unavailable" }, status: 503 };
      },
    });
    const params = { exerciseId: training.id, clientId: profile.id, product: product(source),
      exercise: { id: training.id, directionId: 4971 }, promoCode: source === "one-time" ? "FIXTURE-PROMO" : null };
    await create(params);
    await create(params);
    assert.equal(calls.length, 2, "one POST per deliberate attempt; no fallback or automatic retry");
    assert.equal(calls[0].url, calls[1].url, "retry retains the same guarded operation");
    assert.match(calls[0].url, /^\/lk\/trial-group-bookings\?operationId=/);
    assert.equal(calls[0].options.retries, 0);
    assert.deepEqual(JSON.parse(calls[0].options.body), {
      exerciseId: training.id, productId: params.product.id, source, promoCode: params.promoCode,
    });
  }
});


test("ordinary group checkout submits only to the server writer and preserves the original attempt", async () => {
  const entry = find(api, node => ts.isFunctionDeclaration(node) && node.name?.text === "apiCreateTournamentVivaTransaction");
  const writer = find(api, node => ts.isFunctionDeclaration(node) && node.name?.text === "apiCreateLevelGroupCheckout");
  const replies = [
    { status: 409, data: null, error: { status: 409, raw: { details: { code: "LEVEL_NOT_ALLOWED" } } } },
    { status: 409, data: null, error: { status: 409, raw: { details: { code: "TRIAL_CHECKOUT_TARGET_CONFLICT" } } } },
    { status: null, data: null, error: { status: null } },
    { status: 503, data: null, error: { status: 503, raw: { details: { code: "PARTICIPATION_LEVEL_UNAVAILABLE" } } } },
    { status: 200, data: { id: "unpaid-original", transactionStatus: "UNPAID", bookingId: "unpaid-booking" }, error: null },
    { status: 200, data: { id: "voided-original", transactionStatus: "VOIDED", bookingId: "voided-booking", toPay: 0 }, error: null },
    { status: 200, data: { id: "refunded-original", transactionStatus: "REFUND", paymentLink: "https://checkout.invalid/stale" }, error: null },
    { status: 200, data: { id: "original", paymentLink: "https://checkout.invalid/original" }, error: null },
    { status: 200, data: { id: "paid-original", status: "PAID", bookingId: "paid-booking" }, error: null },
    { status: 200, data: { id: "asynchronous-original" }, error: null },
  ];
  const calls = [];
  const reads = [];
  let session = "fixture-session";
  const isRecord = value => Boolean(value && typeof value === "object");
  const closed = find(api, node => ts.isFunctionDeclaration(node) && node.name?.text === "isClosedLevelGroupPayment");
  const paidState = find(api, node => ts.isFunctionDeclaration(node) && node.name?.text === "readVivaPaymentPaidState");
  const paidConstants = ["VIVA_PAID_TRANSACTION_STATUSES", "VIVA_UNPAID_TRANSACTION_STATUSES"].map(name =>
    find(api, node => ts.isVariableDeclaration(node) && node.name.getText(api) === name).getText(api)
  ).join(",\n");
  const dependencies = {
    LEVEL_GROUP_FIXTURE_ORIGIN: "http://127.0.0.1:38765",
    readAuthToken: () => session,
    trialGroupCheckoutOperationId,
    resolveConfiguredAuthMode: () => "viva",
    isRecord,
    pickString: (row, [key]) => row[key],
    isClosedLevelGroupPayment: evaluate(closed.getText(api), { isRecord }),
    readVivaPaymentPaidState: evaluate(`(() => { const ${paidConstants}; ${paidState.getText(api)}; return readVivaPaymentPaidState; })()`,
      { isRecord }),
    normalizeServerTournamentTransactionResult: row => ({
      paymentUrl: row.paymentLink ?? null, paid: row.transactionStatus === "UNPAID",
      bookingId: row.bookingId ?? null, toPay: row.toPay ?? null,
    }),
    withTournamentPaymentBudget: promises => Promise.all(promises).then(([first]) => first),
    pollTournamentVivaOperationResolution: async (id, _startedAt, currentSession) => {
      reads.push([id, currentSession]);
      return id === "asynchronous-original" ? { paymentUrl: "https://checkout.invalid/asynchronous-original" } : null;
    },
    request: async (url, options) => {
      calls.push({ url, options });
      if (replies.length === 0) {
        session = "different-session";
        return { status: 200, data: { id: "original", paymentUrl: "https://checkout.invalid/original" }, error: null };
      }
      return replies.shift();
    },
  };
  const apiCreateLevelGroupCheckout = evaluate(writer.getText(api), dependencies);
  const create = evaluate(entry.getText(api).replace(/^export /, ""), {
    LEVEL_GROUP_WRITER_ENABLED: true,
    TRIAL_GROUP_CHECKOUT_ENABLED: true,
    isTrialGroupTraining, isKidsAcademyTraining, oneTimeTournamentDirection, isResidentDayTournament,
    isSpanishTrainingExercise: () => false,
    resolveSubscriptionCategoryDailyLimitCategoryFromEvent: () => "group_training",
    apiCreateLevelGroupCheckout,
    createVivaPaymentWatcher: () => assert.fail("ordinary checkout must never reach browser Viva"),
  });
  const ordinary = { ordinaryGroupCheckout: true, groupCheckoutSession: session, exerciseId: "ordinary-fixture", clientId: profile.id,
    exercise: { id: "ordinary-fixture" }, product: product(), promoCode: "FIXTURE-PROMO" };
  assert.equal((await create({ ...ordinary, groupCheckoutSession: "stale-session" })).status, 401);
  assert.equal(calls.length, 0);
  const outcomes = [];
  for (let attempt = 0; attempt < 11; attempt += 1) outcomes.push(await create(ordinary));
  assert.deepEqual(outcomes.map(outcome => outcome.status), [409, 202, 202, 503, 202, 202, 202, 200, 200, 200, 202]);
  assert.equal(outcomes[0].error.raw.details.code, "LEVEL_NOT_ALLOWED");
  assert.equal(outcomes[1].error.raw.code, "LEVEL_GROUP_CHECKOUT_PENDING");
  assert.equal(outcomes[7].data.paymentUrl, "https://checkout.invalid/original");
  assert.equal(outcomes[8].data.bookingId, "paid-booking");
  assert.equal(outcomes[9].data.paymentUrl, "https://checkout.invalid/asynchronous-original");
  assert.equal(outcomes[10].data, null);
  assert.deepEqual(reads, [["unpaid-original", "fixture-session"], ["asynchronous-original", "fixture-session"]]);
  assert.equal(new Set(calls.map(call => call.url)).size, 1, "same original on all explicit attempts");
  for (const { url, options } of calls) {
    assert.match(url, /^http:\/\/127\.0\.0\.1:38765\/lk\/level-group-bookings\?operationId=trial-/);
    assert.equal(options.redirect, "error");
    assert.equal(options.retries, 0);
    assert.equal(options.headers.Authorization, "Bearer fixture-session");
    assert.deepEqual(JSON.parse(options.body), {
      exerciseId: ordinary.exerciseId, productId: ordinary.product.id, source: "one-time",
      promoCode: ordinary.promoCode, returnAuthMode: "viva",
    });
  }
  const prodOrigin = evaluate(writer.getText(api), {
    ...dependencies, LEVEL_GROUP_FIXTURE_ORIGIN: undefined, SERV2: "https://serv2.invalid/seliger/",
    readAuthToken: () => "fixture-session",
    request: async (target, options) => {
      assert.equal(new URL(target).pathname, "/seliger/lk/level-group-bookings");
      assert.equal(options.redirect, "error");
      return { status: 409, data: null, error: { status: 409, raw: { details: { code: "LEVEL_NOT_ALLOWED" } } } };
    },
  });
  assert.equal((await prodOrigin(ordinary)).status, 409);
});

test("pending ordinary checkout keeps alternative payment writers hidden and refreshes the original", async () => {
  let pending = new Set();
  const writes = [];
  const reads = [];
  const complete = callback("completeRegistration", {
    subscriptionUsageShadowEnabled: false, selectedId: training.id,
    TRIAL_GROUP_CHECKOUT_ENABLED: false, isGroupScheduleTournament: () => false,
    checkLevel: async () => true,
    registrationRequestIdRef: { current: 1 }, checkoutSessionRef: { current: "fixture-session" },
    admissionRef: { current: { detail: training } }, pendingGroupVisit, beginGroupVisit, endGroupVisit,
    pendingLevelCheckouts: { has: key => pending.has(key) },
    setPendingLevelCheckouts: update => { pending = update(pending); },
    setActionLoading: () => {}, setActionMessage: () => {}, setDetailError: () => {},
    buildPaymentReturnUrls: () => ({ successUrl: null, failUrl: null }),
    loadRegistrationState: async selected => { reads.push(selected.id); },
    apiCreateTournamentVivaTransaction: async params => {
      writes.push(params.product.source);
      return { data: null, status: 202, error: { raw: { code: "LEVEL_GROUP_CHECKOUT_PENDING" } } };
    },
  });
  await complete(training, checkout(), product());
  await complete(training, checkout(), product("client-subscription"));
  assert.deepEqual(writes, ["one-time"]);
  assert.deepEqual(reads, [training.id]);
  assert.equal(paymentOptions({ pendingLevelCheckout: true }), false);
});

// Use the actual checkout normalizer/filter, rather than the identity stub above.
// The provider remains responsible for populating availableClientSubscriptions.
function subscriptionCheckoutReader(availableClientSubscriptions, exerciseOverrides = {}) {
  const calls = [];
  const exercise = {
    id: "fixture-new-exercise", type: { id: 847 }, direction: { id: 2680 },
    availableClientSubscriptions, ...exerciseOverrides,
  };
  const declarations = [
    "isRecord", "pickString", "pickNumber", "pickNestedRecord", "pickFirstArray", "extractItems",
    "normalizeCost", "normalizeVivaProduct", "normalizeVivaProducts", "collectComparableIds",
    "collectExerciseTypeIds", "isClientSubscriptionActive", "filterClientSubscriptionsForExercise",
    "startVivaCheckoutReads", "apiFetchTournamentVivaCheckout",
  ].map(name => find(api, node => ts.isFunctionDeclaration(node) && node.name?.text === name)
    .getText(api).replace(/^export /, "")).join("\n");
  const read = evaluate(`(() => { ${declarations}; return apiFetchTournamentVivaCheckout; })()`, {
    TENANT_KEY: "fixture", LK1_MONEY_DISCOUNT_CHECKOUT_ENABLED: false,
    // Freeze eligibility at the incident date so expiry tests never depend on today's clock.
    Date: class extends Date { static now() { return Date.parse("2026-11-17T12:25:00Z"); } },
    request: async (url, options) => {
      calls.push({ url, options });
      const data = url.endsWith("/profile") ? profile : url.includes("/exercises/") ? exercise : [];
      return { data, error: null, status: 200 };
    },
    resolveTournamentCustomPricing: () => null, oneTimeTournamentDirection, isResidentDayTournament, isKidsAcademyTraining, isPadelKidsProduct,
    needsPadelKidsIdentity, resolvePadelKidsVisits,
    resolveSubscriptionCategoryDailyLimitCategoryFromEvent: () => "group_training",
    resolveClientSubscriptionProductNames: async items => items.map(item => ({
      ...item, name: item.raw.product?.name || item.name,
    })),
  });
  return { read: () => read(exercise.id), calls, exercise };
}

// De-identified provider shape: active RA, 19/30 visits and booking history.
// All instance, booking and exercise identifiers are synthetic.
function ownedRa(overrides = {}) {
  return {
    subscriptionId: "fixture-owned-ra",
    product: { id: "b91e14d1-fe6e-4d0b-be39-3e45ad86b759", name: "РА" },
    status: "ACTIVE", visitsTotal: 30, visitsLeft: 19,
    purchaseDate: "2026-11-13T08:15:00", activationDate: "2026-11-13T08:17:00",
    expirationDate: "2026-12-13", availableDays: [],
    hasTypeLimitation: true, availableTypes: [{ id: 847, name: "Игра+Тренер" }],
    hasDirectionLimitation: true, availableDirections: [{ id: 2680, name: "Игра+Тренер уровень D+" }],
    activationBooking: { id: "fixture-activation-booking", exerciseId: "fixture-past-exercise" },
    bookings: [{ id: "fixture-past-booking", exerciseId: "fixture-past-exercise" },
      { id: "fixture-reserved-booking", exerciseId: "fixture-another-exercise" }],
    ...overrides,
  };
}

async function checkoutSubscriptions(rows, exerciseOverrides = {}) {
  const harness = subscriptionCheckoutReader(rows, exerciseOverrides);
  const result = await harness.read();
  assert.equal(result.error, null);
  assert.ok(harness.calls.every(call => call.options.method === "GET"), "reading options must not write or charge");
  assert.deepEqual(result.data.purchasedProducts, result.data.clientSubscriptions);
  return result.data.clientSubscriptions;
}

test("active RA with activation and booking history remains selectable for a new exercise", async () => {
  const raw = ownedRa();
  const before = structuredClone(raw);
  const subscriptions = await checkoutSubscriptions([raw]);
  assert.deepEqual(subscriptions.map(item => item.id), [raw.subscriptionId]);
  assert.equal(subscriptions[0].source, "client-subscription");
  assert.equal(subscriptions[0].name, "РА");
  assert.equal(subscriptions[0].raw.visitsLeft, 19);
  assert.deepEqual(raw, before, "history and subscription identity must not be changed");
});

test("booking provenance does not become a type or direction restriction, including nested history", async () => {
  const raw = ownedRa({
    activationBooking: { typeId: 605 }, bookings: [{ directionId: 3685 }],
    subscription: { bookings: [{ exerciseId: "fixture-other-exercise" }] },
  });
  assert.equal((await checkoutSubscriptions([raw])).length, 1);
});

test("explicit exercise restrictions still apply and history cannot satisfy or override them", async () => {
  for (const key of ["exerciseId", "vivaExerciseId", "availableExerciseIds", "exerciseIds", "sourceExerciseId"]) {
    const ids = value => key.endsWith("Ids") ? [value] : value;
    for (const nested of [false, true]) {
      const restriction = value => nested ? { subscription: { [key]: ids(value) } } : { [key]: ids(value) };
      assert.equal((await checkoutSubscriptions([ownedRa(restriction("fixture-new-exercise"))])).length, 1, key);
      assert.equal((await checkoutSubscriptions([ownedRa({
        ...restriction("fixture-excluded-exercise"),
        activationBooking: { exerciseId: "fixture-new-exercise" },
        bookings: [{ exerciseId: "fixture-new-exercise" }],
      })])).length, 0, key);
    }
  }
});

test("type and direction restrictions cannot be widened by matching historical bookings", async () => {
  for (const key of ["exerciseTypeId", "exerciseTypeIds", "typeId", "typeIds", "vivaExerciseTypeId",
    "directionId", "directionIds", "vivaDirectionId"]) {
    const matching = key.toLowerCase().includes("direction") ? 2680 : 847;
    const restriction = value => ({ [key]: key.endsWith("Ids") ? [value] : value });
    assert.equal((await checkoutSubscriptions([ownedRa({ ...restriction(matching) })])).length, 1, key);
    assert.equal((await checkoutSubscriptions([ownedRa({
      ...restriction(9999), activationBooking: restriction(matching), bookings: [restriction(matching)],
    })])).length, 0, key);
  }
  assert.equal((await checkoutSubscriptions([ownedRa({ typeId: 9999 })], {
    bookings: [{ typeId: 9999 }], activationBooking: { typeId: 9999 },
  })).length, 0, "event booking history must not widen the event's own type either");
});

test("expired, cancelled, blocked, archived and exhausted subscriptions remain excluded", async () => {
  for (const overrides of [
    ...["EXPIRED", "CANCELLED", "BLOCKED", "ARCHIVED"].map(status => ({ status })),
    { expirationDate: "2026-11-13" }, { visitsLeft: 0 },
  ]) {
    assert.equal((await checkoutSubscriptions([ownedRa(overrides)])).length, 0, JSON.stringify(overrides));
  }
  assert.equal((await checkoutSubscriptions([ownedRa({ activationBooking: null, bookings: [] })])).length, 1);
});

test("empty provider availability never manufactures an owned subscription from event history", async () => {
  assert.deepEqual(await checkoutSubscriptions([], { bookings: [{ subscription: ownedRa() }] }), []);
});

test("unrelated primitive arrays do not become exercise ids or override explicit eligibility", async () => {
  const unrelated = { availableDays: ["MONDAY", "TUESDAY"], tags: ["fixture-new-exercise", 847] };
  assert.equal((await checkoutSubscriptions([ownedRa(unrelated)])).length, 1);
  assert.equal((await checkoutSubscriptions([ownedRa({ ...unrelated,
    availableExerciseIds: ["fixture-excluded-exercise"],
  })])).length, 0);
  assert.equal((await checkoutSubscriptions([ownedRa({ typeId: 9999 })], {
    availableClientOneTimes: [{ typeId: 9999 }],
  })).length, 0);
});

test("retained RA renders an owned booking button and passes the same instance to registration", async () => {
  const clientSubscriptions = await checkoutSubscriptions([ownedRa()]);
  const current = checkout({ clientSubscriptions, purchasedProducts: clientSubscriptions });
  const ownedSubscriptions = getGroupScheduleOwnedSubscriptions(clientSubscriptions, []);
  const calls = [];
  const tree = paymentOptions({
    checkout: current, ownedSubscriptions, proTrainingSelected: false,
    resolveSubscriptionUsageDisplay,
    shouldShowSubscriptionPurchaseLink: !hasGroupTrainingSubscriptionEvidence(clientSubscriptions, []),
    completeRegistration: (...args) => calls.push(args),
  });
  const html = renderToStaticMarkup(tree);
  assert.match(html, /Ваши абонементы/);
  assert.doesNotMatch(html, /Приобрести подписку РА/);
  const button = elements(tree, "button").find(item => renderToStaticMarkup(item).includes("РА"));
  assert.ok(button);
  assert.equal(button.props.disabled, false);
  button.props.onClick();
  assert.deepEqual(calls[0], [training, current, clientSubscriptions[0]]);
  assert.equal(calls[0][2].id, "fixture-owned-ra");
  assert.equal(calls[0][2].source, "client-subscription");
  // Managed prices must still use their existing path; pending checks must not expose a free visit.
  assert.deepEqual(getGroupScheduleOwnedSubscriptions(clientSubscriptions, null), []);
  assert.deepEqual(getGroupScheduleOwnedSubscriptions(clientSubscriptions, [{
    subscriptionId: "fixture-owned-ra", discountPercent: 50,
  }]), []);
});

test("kids training keeps the one-time price and only the exact Padel Kids plan", async () => {
  const family = { id: PADEL_KIDS_PRODUCT_ID, name: "Падел.Дети", cost: 1980000 };
  const adult = { id: "adult-product", name: "Падел.Дети", cost: 500000 };
  for (const directionId of [2468, 2975, 3163]) {
    assert.equal(isKidsAcademyTraining({ exerciseDirection: { directionId: String(directionId) } }), true);
    const { read } = checkoutReader("apiFetchTournamentVivaPublicCheckout", [], { directionId }, [family, adult]);
    const result = await read(training.id);
    assert.deepEqual(result.data.subscriptions.map(row => row.id), [family.id]);
    assert.equal(result.data.oneTimes[0].cost, 150000);
  }
  const partial = checkoutReader("apiFetchTournamentVivaPublicCheckout", [], {}, [family, adult]);
  const withSummary = await partial.read(training.id, { tournament: { directionId: 2975 } });
  assert.deepEqual(withSummary.data.subscriptions.map(row => row.id), [family.id]);
  assert.equal(isKidsAcademyTraining({ directionId: 7108 }), false);
  assert.equal(isKidsAcademyTraining({ directionId: 2975.5 }), false);
  assert.equal(isKidsAcademyTraining({ title: "Детская тренировка" }), false);
  const visit = { id: "kids-instance", source: "client-subscription", raw: { visitsLeft: 5 } };
  const evidence = { subscriptionId: visit.id, product: { id: family.id } };
  const adultVisit = { ...visit, id: "adult-instance", raw: { productId: adult.id } };
  assert.equal(needsPadelKidsIdentity([visit]), true);
  assert.equal(needsPadelKidsIdentity([adultVisit]), false);
  const recovered = resolvePadelKidsVisits([visit, adultVisit], [evidence]);
  assert.deepEqual(recovered.map(row => row.id), [visit.id]);
  assert.equal(recovered[0].raw.visitsLeft, 5);
  assert.equal(isPadelKidsProduct(recovered[0]), true);
  assert.deepEqual(resolvePadelKidsVisits([visit], [evidence, evidence]), []);
  assert.deepEqual(resolvePadelKidsVisits([adultVisit], [{ ...evidence, subscriptionId: adultVisit.id }]), []);
});

test("kids training transaction rejects stale adult discounts and keeps the original promo and kids visit", async () => {
  const node = find(api, item => ts.isFunctionDeclaration(item) && item.name?.text === "apiCreateTournamentVivaTransaction");
  const writes = [];
  const create = evaluate(node.getText(api).replace(/^export /, ""), {
    isKidsAcademyTraining, isPadelKidsProduct, oneTimeTournamentDirection,
    isSpanishTrainingExercise: () => false, TRIAL_GROUP_CHECKOUT_ENABLED: false,
    API_BASE: "https://fixture.invalid", TENANT_KEY: "fixture",
    createVivaPaymentWatcher: async () => ({ close() {} }),
    buildTournamentPaymentReturnUrls: () => ({ successUrl: null, failUrl: null }),
    buildTournamentVivaTransactionPayload: params => ({
      exerciseId: params.exerciseId, productId: params.product.id, source: params.product.source, promoCode: params.promoCode,
    }),
    readVivaFailureCode: () => null, pickString: () => null,
    request: async (_url, options) => {
      writes.push(JSON.parse(options.body));
      return { data: null, error: { message: "fixture refusal" }, status: 409 };
    },
    apiCreateTournamentVivaBookingFromSubscription: async params => {
      writes.push({ visit: params.product.id });
      return { data: { bookingId: "not-written" }, error: null, status: 200 };
    },
  });
  const params = { exerciseId: training.id, exercise: { directionId: 2975 }, promoCode: "FIXTURE-PROMO" };
  const adult = product("client-subscription", "fixture-adult");
  for (const rejected of [adult, { ...adult, source: "subscription" },
    ...[100, 50].map(discountPercent => ({ ...adult, groupDiscountQuote: { discountPercent } }))]) {
    assert.equal((await create({ ...params, product: rejected })).status, 409);
  }
  assert.deepEqual(writes, []);
  await create({ ...params, product: { ...product(), cost: 300000 } });
  await create({ ...params, promoCode: null, product: { ...adult, id: "fixture-kids-visit", raw: { productId: PADEL_KIDS_PRODUCT_ID } } });
  assert.deepEqual(writes, [
    { exerciseId: training.id, productId: product().id, source: "one-time", promoCode: "FIXTURE-PROMO" },
    { visit: "fixture-kids-visit" },
  ]);
});

test("New Year card ignores old subscription tags, discounts and skin prices", () => {
  const signup = parse("src/components/tournament-signup/TournamentSignupPage.tsx");
  const card = find(signup, item => ts.isFunctionDeclaration(item) && item.name?.text === "toCommunityTournamentCard");
  const render = evaluate(card.getText(signup), {
    oneTimeTournamentDirection, getTournamentStationLabel: () => "Клуб", formatClock: () => "",
    resolveTournamentCardPriceLabel: () => assert.fail("stale skin price"),
  });
  const oldPrice = { triggerLabel: "Скидка 50%", rows: [] };
  const oldOffer = { id: "summer", label: "Абонемент", value: "500 ₽" };
  const model = render({ raw: { gameId: "7583", exerciseTypeId: "839" } }, oldPrice, true, true, oldOffer, null);
  assert.equal(model.priceLabel, "Разовая оплата");
  assert.equal(model.pricePopover, null);
  assert.equal(model.pricePopoverLoading, false);
  assert.equal(model.hasFriendlySubscriptionTag, false);
  assert.equal(model.summerSubscriptionOffer, null);
  const regular = render({ raw: { directionId: 2617 } }, oldPrice, false, true, oldOffer, null);
  assert.equal(regular.pricePopover, oldPrice);
  assert.equal(regular.summerSubscriptionOffer, oldOffer);
});

test("New Year promo preview does not contact Viva", async () => {
  const preview = find(api, item => ts.isFunctionDeclaration(item) && item.name?.text === "apiPreviewTournamentVivaTransaction");
  const read = evaluate(preview.getText(api).replace(/^export /, ""), {
    oneTimeTournamentDirection, request: () => assert.fail("unexpected provider request"),
  });
  const result = await read({ product: product(), exercise: { directionId: "7583" }, promoCode: "FIXTURE-PROMO" });
  assert.equal(result.status, 409);
});

const visit = { clientId: profile.id, exerciseId: training.id, subscriptionId: "trial-instance" };
const weekly = { ...product("client-subscription", visit.subscriptionId), type: "SUBSCRIPTION",
  name: "РА пробная неделя", raw: { clientSubscriptionId: visit.subscriptionId, visitsLeft: 3 } };
const ownVisit = { id: "fixture-booking", exercise: { id: training.id }, client: profile,
  clientSubscriptionId: weekly.id, paymentType: "SUBSCRIPTION", isCancelled: false };

test("trial week gives one owned action, no upsell, no booking action when exhausted or pending", () => {
  const ownedSubscriptions = getGroupScheduleOwnedSubscriptions([weekly], []);
  assert.deepEqual(ownedSubscriptions, [weekly]);
  const html = renderToStaticMarkup(paymentOptions({ ownedSubscriptions, proTrainingSelected: false,
    resolveSubscriptionUsageDisplay, shouldShowSubscriptionPurchaseLink: !hasGroupTrainingSubscriptionEvidence([weekly], []) }));
  assert.match(html, /РА пробная неделя/);
  assert.doesNotMatch(html, /БЕСПЛАТНО по подписке/);
  assert.deepEqual(getGroupScheduleOwnedSubscriptions([{ ...weekly, raw: { visitsLeft: 0 } }], []), []);
  assert.equal(paymentOptions({ ownedSubscriptions, awaitingVisit: true }), false);
});

test("only one active booking for this exercise and subscription can confirm a visit", () => {
  assert.equal(matchGroupVisit([ownVisit], visit), ownVisit);
  assert.ok(matchGroupVisit([{ id: "direct", exerciseId: training.id, subscription: { id: weekly.id } }], visit));
  for (const change of [{ client: { id: "other" } }, { clientId: "other" }, { exerciseId: "other" },
    { clientSubscriptionId: "other" }, { clientSubscription: { id: "other" } }, { id: "" },
    { bookingId: "other" }, { isCancelled: true }, { canceled: true }, { cancellationDate: "yesterday" },
    { archived: true }, { status: "CANCELLED" }, { bookingStatus: "WAITLIST" }, { status: "PENDING" },
    { paid: false }, { settled: false }, { paymentType: "CARD" }, { exercise: { id: training.id, cancelled: true } }]) {
    assert.equal(matchGroupVisit([{ ...ownVisit, ...change }], visit), null, JSON.stringify(change));
  }
  assert.equal(matchGroupVisit([ownVisit, ownVisit], visit), null);
  assert.equal(matchGroupVisit([], visit), null);
});

test("group visit issues one POST and binds the pending result to this attempt, excluding uncertain payment", async () => {
  const fn = find(api, node => ts.isFunctionDeclaration(node) && node.name?.text === "apiCreateTournamentVivaBookingFromSubscription");
  for (const variant of ["valid", "other-exercise", "other-attempt", "payment", "charge", "denied"]) {
    let calls = 0;
    const book = evaluate(fn.getText(api), {
      resolveSubscriptionCategoryDailyLimitDateFromEvent: () => null,
      resolveSubscriptionCategoryDailyLimitCategoryFromEvent: () => "group_training",
      pickSubscriptionLookupId: raw => raw.clientSubscriptionId,
      getTournamentSubscriptionRejoinTracker: () => ({ resolve: id => id, rememberReleased() {} }),
      getServ2Origin: () => "https://fixture.invalid",
      pickString: (row, keys) => keys.map(k => row?.[k]).find(Boolean),
      isRecord: value => value && typeof value === "object",
      normalizeConfirmedSubscriptionBookingPayment: () => null,
      request: async (url, options) => {
        calls++;
        assert.equal(options.method, "POST");
        assert.equal(options.retries, 0);
        assert.equal(JSON.parse(options.body).clientSubscriptionId, weekly.id);
        if (variant === "denied") return { status: 409, error: { status: 409 } };
        if (variant === "payment") return { status: 201, data: { state: "CONFIRMED", bookingId: "existing", toPayMinor: 100 } };
        return { status: 202, data: { ok: true, state: "PENDING_CONFIRMATION",
          ...(variant === "charge" ? { toPayMinor: 100 } : {}),
          operationId: variant === "other-attempt" ? "other" : new URL(url, "https://fixture.invalid").searchParams.get("operationId"),
          exerciseId: variant === "other-exercise" ? "other" : training.id } };
      },
    });
    const result = await book({ clientId: profile.id, exerciseId: training.id, product: weekly, groupVisitReadback: true });
    assert.equal(calls, 1);
    assert.deepEqual(result.pendingVisit, variant === "valid" ? visit : undefined);
    if (variant !== "valid") assert.ok(result.error);
  }
});

test("readback uses fresh authenticated GETs and rejects changed identity or payment uncertainty", async () => {
  const fn = find(api, node => ts.isFunctionDeclaration(node) && node.name?.text === "apiReadGroupVisit");
  for (const variant of ["ok", "changed", "foreign", "failed", "unpaid", "link"]) {
    const calls = [];
    let session = "initial";
    const read = evaluate(fn.getText(api).replace(/^export /, ""), {
      TENANT_KEY: "fixture", readAuthToken: () => session, matchGroupVisit, extractItems: data => data.content,
      readVivaPaymentPaidState: () => variant === "unpaid" ? false : null,
      extractPaymentUrl: () => variant === "link" ? "https://fixture.invalid/pay" : null,
      normalizeVivaOwnBookingRegistration: row => ({ status: "REGISTERED", bookingId: row.id }),
      request: async (path, options) => {
        calls.push(path);
        assert.equal(options.method, "GET");
        assert.equal(options.cache, "no-store");
        assert.equal(options.auth, true);
        if (path.endsWith("/profile")) return { status: 200, data: variant === "foreign" ? { id: "other" } : profile };
        if (variant === "changed") session = "other";
        return { status: variant === "failed" ? 503 : 200, data: { content: [ownVisit] } };
      },
    });
    const result = await read(visit, new AbortController().signal);
    assert.equal(result?.bookingId, variant === "ok" ? ownVisit.id : undefined);
    assert.equal(calls.length, 2);
    assert.ok(calls[1].endsWith("/bookings?size=1000"));
  }
});

test("double click and reopening a pending group visit cannot submit a second booking", async () => {
  let calls = 0;
  let finish;
  const submitted = new Promise(resolve => { finish = resolve; });
  const complete = callback("completeRegistration", {
    admissionRef: { current: { detail: training } }, checkLevel: async () => true,
    subscriptionUsageShadowEnabled: false, selectedId: training.id, TRIAL_GROUP_CHECKOUT_ENABLED: false,
    registrationRequestIdRef: { current: 1 }, isGroupScheduleTournament: () => false,
    checkoutSessionRef: { current: "fixture-session" }, pendingLevelCheckouts: new Set(),
    beginGroupVisit, endGroupVisit, pendingGroupVisit, rememberGroupVisit,
    setDetailError() {}, setActionLoading() {}, setActionMessage() {}, setPendingVisit() {},
    buildPaymentReturnUrls: () => ({}), apiCreateTournamentVivaTransaction: async params => {
      calls++;
      assert.equal(params.groupVisitReadback, true);
      return submitted;
    },
  });
  const first = complete(training, checkout(), weekly);
  await complete(training, checkout(), weekly);
  await complete(training, checkout(), product("one-time"));
  finish({ status: 202, pendingVisit: visit });
  await first;
  await complete(training, checkout(), product("one-time"));
  await complete(training, checkout(), weekly);
  assert.equal(calls, 1);
  assert.equal(pendingGroupVisit("other", training.id), null);
  assert.equal(pendingGroupVisit(profile.id, "other"), null);
  forgetGroupVisit(visit);
  assert.equal(pendingGroupVisit(profile.id, training.id), null);
});

test("group booking and checkout share one profile and exercise per opening, not across exercises", async () => {
  const { start, booking, read, calls } = checkoutReader("apiFetchTournamentVivaCheckout", []);
  const controller = new AbortController();
  const reads = start(training.id, controller.signal);
  await Promise.all([booking(training.id, { reads }), read(training.id, { reads })]);
  assert.equal(calls.filter(call => call.url.endsWith("/profile")).length, 1);
  assert.equal(calls.filter(call => call.url.endsWith("/exercises/" + training.id)).length, 1);
  assert.equal(calls.length, 6);
  assert.ok(calls.every(call => call.options.signal === controller.signal));
  await read("another-training", { reads });
  assert.equal(calls.filter(call => call.url.endsWith("/profile")).length, 2);
  assert.ok(calls.some(call => call.url.endsWith("/exercises/another-training")));
});

test("group quote waits for cold product identity, overlaps tariffs and stops on close", async () => {
  for (const close of [false, true]) {
    const names = Promise.withResolvers();
    const tariffs = Promise.withResolvers();
    const controller = new AbortController();
    const events = [];
    const { read, start } = checkoutReader("apiFetchTournamentVivaCheckout", [], {}, [], undefined, undefined, {
      request: async url => {
        if (url.includes("/products/")) { events.push("tariff"); return tariffs.promise; }
        return { data: url.endsWith("/profile") ? profile : { id: training.id }, status: 200 };
      },
      resolveClientSubscriptionProductNames: () => { events.push("names"); return names.promise; },
      apiFetchGroupSubscriptionDiscounts: async () => { events.push("quote"); return { data: { quotes: [] } }; },
    });
    const checkout = read(training.id, { reads: start(training.id, controller.signal),
      pilotDiscountPreview: { kind: "GROUP_TRAINING", signal: controller.signal } });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(events, ["names", "tariff", "tariff"]);
    if (close) controller.abort();
    names.resolve([]);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(events.filter(item => item === "quote").length, close ? 0 : 1);
    tariffs.resolve({ data: [], status: 200 });
    const result = await checkout;
    if (!close) {
      const quote = await result.data.discountPreview.read(new AbortController().signal);
      assert.deepEqual(quote.data.quotes, []);
      assert.equal(events.filter(item => item === "quote").length, 1);
    }
  }
});

test("equivalent list and detail objects keep one registration context, material changes invalidate it", () => {
  const variable = name => find(page, node => ts.isVariableDeclaration(node) && node.name.getText(page) === name);
  const key = detail => evaluate(variable("registrationKey").initializer.getText(page), {
    selectedId: training.id, selectedDetail: detail, isKidsAcademyTraining,
    spanishTrainingSelected: false, proTrainingSelected: false, topokratyTrainingSelected: false,
    findTournamentSkinPriceLabel: raw => raw.skinPriceLabel,
  });
  const original = key(training);
  assert.ok(original);
  assert.equal(key({ ...training, raw: {}, clientsCount: 1 }), original);
  for (const change of [{ directionId: 2 }, { timeFrom: "18:00" }, { inBooking: true },
    { status: "FULL" }, { raw: { skinPriceLabel: "2500" } }]) {
    assert.notEqual(key({ ...training, ...change }), original);
  }
  assert.equal(key({ ...training, id: "another" }), null);
  const deps = variable("loadList").initializer.arguments[1].elements.map(item => item.getText(page));
  assert.ok(!deps.includes("selectedId"), "opening a card must not refetch the schedule");
  const effect = find(page, node => ts.isCallExpression(node) && node.expression.getText(page) === "useEffect"
    && node.arguments[0].getText(page).includes("openRegistration()"));
  const triggers = effect.arguments[1].elements.map(item => item.getText(page));
  assert.ok(triggers.includes("registrationKey") && triggers.includes("phone") && !triggers.includes("selectedDetail"));
});
