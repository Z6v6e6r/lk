import { isExactResidentDayTournament } from "../../src/utils/tournamentResidentDay.ts";
import { isKidsAcademyTraining } from "../../src/utils/kidsTrainingSubscriptions.ts";
import { isSpanishTrainingExercise } from "../../src/utils/spanishTrainingExclusion.ts";
import { SubscriptionRejoinTracker } from "../../src/utils/subscriptionRejoin.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import ts from "typescript";
import { isTrialGroupTraining } from "../../src/utils/trialGroupTraining.ts";
import { isGroupSubscriptionDiscountQuote, matchGroupSubscriptionDiscount } from "../../src/utils/groupSubscriptionDiscount.ts";
import {
  oneTimeTournamentDirection,
  buildTournamentSubscriptionDiscountProduct,
  isTournamentSubscriptionDiscountQuote,
  matchTournamentSubscriptionDiscount,
  type TournamentSubscriptionDiscountQuote,
} from "../../src/utils/tournamentSubscriptionDiscount.ts";
import { pollSubscriptionBookingConfirmation } from "../../src/utils/subscriptionBookingConfirmation.ts";
import {
  buildGroupScheduleSubscriptionDiscountProduct,
  isGroupScheduleSubscriptionQuote,
  isPatriotsTournament,
  isGroupScheduleTournament,
  matchGroupScheduleSubscriptionDiscount,
} from "../../src/utils/groupScheduleSubscriptionDiscount.ts";
import { getGroupScheduleOwnedSubscriptions } from "../../src/utils/groupScheduleOwnedPacks.ts";
import { hasGroupTrainingSubscriptionEvidence } from "../../src/utils/groupScheduleSubscriptionOffer.ts";
import { resolveSubscriptionCategoryDailyLimitCategoryFromEvent } from "../../src/utils/subscriptionCategoryDailyLimit.ts";

const now = Date.now();
const quote: TournamentSubscriptionDiscountQuote = {
  kind: "TOURNAMENT_SUBSCRIPTION_DISCOUNT_V1", exerciseId: "fixture:tournament", actorClientId: "fixture:actor",
  subscriptionId: "fixture:subscription", subscriptionName: "Fixture subscription", productId: "fixture:event-service",
  status: "AVAILABLE", discountPercent: 33, basePriceMinor: 700001, amountMinor: 469001,
  startsAt: new Date(now + 36 * 3600_000).toISOString(), durationMinutes: 120,
  evaluatedAt: now, expiresAt: now + 30_000,
};
const groupQuote = { ...quote, kind: "GROUP_TRAINING_SUBSCRIPTION_DISCOUNT_V1" as const };
const oneTime = { id: quote.productId, cost: quote.basePriceMinor, source: "one-time" };
const params = {
  exerciseId: quote.exerciseId, clientId: quote.actorClientId,
  exercise: { category: "tournament", timeFrom: quote.startsAt },
  product: buildTournamentSubscriptionDiscountProduct(quote),
};

function loadFunction(name: string, dependencies: Record<string, unknown> = {}) {
  dependencies = { isExactResidentDayTournament, oneTimeTournamentDirection, isKidsAcademyTraining, isSpanishTrainingExercise, isTrialGroupTraining, TRIAL_GROUP_CHECKOUT_ENABLED: false, LK1_FPR_V5_ENABLED: false, ...dependencies };
  const source = ts.createSourceFile("api.ts", fs.readFileSync("src/utils/tournamentSignupApi.ts", "utf8"), ts.ScriptTarget.Latest, true);
  const declaration = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert.ok(declaration, name);
  const compiled = ts.transpileModule(declaration.getText(source).replace(/^export /, ""), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return new Function(...Object.keys(dependencies), `const LK1_MONEY_DISCOUNT_CHECKOUT_ENABLED = false; ${compiled}; return ${name};`)(...Object.values(dependencies));
}

const identityDependencies = {
  isTournamentSubscriptionDiscountQuote,
  isGroupSubscriptionDiscountQuote,
  pickSubscriptionLookupId: (value: { clientSubscriptionId: string }) => value.clientSubscriptionId,
  resolveSubscriptionCategoryDailyLimitCategoryFromEvent: (value: { category: string }) => value?.category,
};

test("corporate Patriots tournament opened in group schedule uses tournament quotes and exact SERVICE money", async () => {
  const target = { directionId: 6306, typeId: 2349 };
  const exercise = { direction: { id: 6306 }, type: { id: 2349 }, timeFrom: quote.startsAt };
  assert.equal(isPatriotsTournament(target), true);
  assert.equal(resolveSubscriptionCategoryDailyLimitCategoryFromEvent(exercise), "tournament", "a rename cannot break payment dispatch");
  for (const subscriptionName of ["РА", "Дружба.Патриоты"]) {
    const discounted = { ...quote, subscriptionName, discountPercent: 50, basePriceMinor: 550000, amountMinor: 275000 };
    assert.equal(isGroupScheduleSubscriptionQuote(discounted, true, quote.exerciseId, quote.actorClientId, now), true);
    const selected = matchGroupScheduleSubscriptionDiscount([discounted], { ...oneTime, cost: 550000 }, true, 6306);
    assert.equal(selected, discounted);
    const product = buildGroupScheduleSubscriptionDiscountProduct(selected!);
    assert.equal(product.cost, 275000);
    assert.equal(product.tournamentDiscountQuote, discounted);
    assert.equal(product.groupDiscountQuote, undefined);
    const owned = { ...product, lk1MoneyDiscountCandidate: undefined, tournamentDiscountQuote: undefined,
      cost: null, raw: { visitsLeft: 30 } };
    assert.deepEqual(getGroupScheduleOwnedSubscriptions([owned], []), [owned]);
    assert.deepEqual(getGroupScheduleOwnedSubscriptions([owned], null), []);
    assert.deepEqual(getGroupScheduleOwnedSubscriptions([owned], [discounted]), [], "no duplicate unpriced owned button");
    assert.equal(hasGroupTrainingSubscriptionEvidence([], [discounted]), subscriptionName === "РА");
    let calls = 0;
    const create = loadFunction("apiCreateTournamentVivaTransaction", {
      ...identityDependencies, resolveSubscriptionCategoryDailyLimitCategoryFromEvent,
      apiCreateTournamentVivaBookingFromSubscription: async (actual: typeof params) => {
        calls++;
        assert.equal(actual.product.tournamentDiscountQuote, discounted);
        return { data: {}, error: null, status: 201 };
      },
    });
    assert.equal((await create({ ...params, exercise, product })).status, 201);
    assert.equal(calls, 1);
  }
});

test("group schedule cannot mix tournament and training discounts or widen to other corporate pairs", () => {
  for (const target of [null, { directionId: 6306, typeId: 605 }, { directionId: 6307, typeId: 2349 },
    { directionId: 6181, typeId: 2349 }, { directionId: 6152, typeId: 2349 }]) {
    assert.equal(isPatriotsTournament(target), false, JSON.stringify(target));
  }
  assert.equal(isGroupScheduleSubscriptionQuote(groupQuote, true, quote.exerciseId, quote.actorClientId, now), false);
  assert.equal(isGroupScheduleSubscriptionQuote(quote, false, quote.exerciseId, quote.actorClientId, now), false);
  assert.equal(matchGroupScheduleSubscriptionDiscount([groupQuote], oneTime, true, 6306), null);
  assert.equal(matchGroupScheduleSubscriptionDiscount([quote], oneTime, false, 6307), null);
  assert.equal(matchGroupScheduleSubscriptionDiscount([groupQuote], oneTime, false, 6307), groupQuote);
  assert.equal(buildGroupScheduleSubscriptionDiscountProduct(groupQuote).groupDiscountQuote, groupQuote);
  assert.equal(buildGroupScheduleSubscriptionDiscountProduct(groupQuote).tournamentDiscountQuote, undefined);
  for (const delta of [{ actorClientId: "other" }, { exerciseId: "other" }, { expiresAt: now - 1 },
    { amountMinor: 1 }, { status: "UNAVAILABLE" }]) {
    assert.equal(isGroupScheduleSubscriptionQuote({ ...quote, ...delta }, true, quote.exerciseId, quote.actorClientId, now), false);
  }
  assert.equal(matchGroupScheduleSubscriptionDiscount([], oneTime, true, 6306), null);
  const noBenefit = { ...quote, discountPercent: 0, amountMinor: quote.basePriceMinor };
  assert.equal(isGroupScheduleSubscriptionQuote(noBenefit, true, quote.exerciseId, quote.actorClientId, now), true,
    "zero-percent responses remain valid protocol answers");
  assert.equal(matchGroupScheduleSubscriptionDiscount([noBenefit], oneTime, true, 6306), null,
    "a full-price answer must not become a discounted subscription booking");
  assert.equal(matchGroupScheduleSubscriptionDiscount([quote], { ...oneTime, cost: 700000 }, true, 6306), null);
});

test("group schedule fetches the matching route, keys async quotes by category, and keeps promo precedence", () => {
  const page = fs.readFileSync("src/components/group-schedule/GroupSchedulePage.tsx", "utf8");
  assert.match(page, /const fetchDiscounts = patriotsTournamentSelected\s*\? apiFetchTournamentSubscriptionDiscounts : apiFetchGroupSubscriptionDiscounts/);
  assert.match(page, /const resolvedFor = `\$\{selectedId\}:\$\{actorId\}:\$\{patriotsTournamentSelected\}`/);
  assert.match(page, /const discountContextKey = `\$\{selectedId\}:\$\{checkout\?\.profile\?\.id\}:\$\{patriotsTournamentSelected\}`/);
  assert.match(page, /!promoPreview \? matchGroupScheduleSubscriptionDiscount/);
  assert.match(page, /buildGroupScheduleSubscriptionDiscountProduct\(discount\)/);
  assert.match(page, /action: isGroupScheduleTournament\(training\) \? "BOOK_TOURNAMENT" : "BOOK_GROUP_TRAINING"/);
});

test("group schedule accepts a valid zero-benefit preview without a validation error", async () => {
  const source = ts.createSourceFile("page.tsx", fs.readFileSync("src/components/group-schedule/GroupSchedulePage.tsx", "utf8"),
    ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let callback: ts.Node | undefined;
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.getText(source) === "useEffect"
      && node.arguments[0]?.getText(source).includes("const fetchDiscounts =")) callback = node.arguments[0];
    ts.forEachChild(node, visit);
  };
  visit(source);
  assert.ok(callback, "exercise the actual asynchronous quote handler");
  const code = ts.transpileModule(`return (${callback.getText(source)});`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const zero = { ...quote, discountPercent: 0, amountMinor: quote.basePriceMinor };
  for (const product of [oneTime, { ...oneTime, id: "other" }, { ...oneTime, cost: 1 }]) {
    const errors: Array<string | null> = [];
    let accepted: unknown = null;
    const dependencies = {
      isAuthenticated: true, isRestoringSession: false, subscriptionUsageShadowEnabled: false,
      selectedId: quote.exerciseId, checkout: { profile: { id: quote.actorClientId },
        exercise: { timeFrom: quote.startsAt }, oneTimes: [product] },
      groupStarted: false, groupKey: null, registrationLoading: false, topokratyExcluded: false, spanishTrainingSelected: false, kidsAcademyTrainingSelected: false, patriotsTournamentSelected: true,
      AbortController, isGroupScheduleSubscriptionQuote,
      apiFetchTournamentSubscriptionDiscounts: async (id: string, _signal: AbortSignal, subscriptionId?: string, actor?: string) => {
        assert.deepEqual([id, subscriptionId, actor], [quote.exerciseId, undefined, quote.actorClientId]);
        return { data: { quotes: [zero] }, error: null };
      },
      setDiscountCheckFailed: () => {},
      apiFetchGroupSubscriptionDiscounts: async () => { throw new Error("wrong preview route"); },
      setDiscountQuotes: (value: unknown) => { accepted = value; },
      setDiscountError: (value: string | null) => { errors.push(value); },
      setDiscountResolvedFor: () => {}, setDiscountLoading: () => {},
    };
    if (product === oneTime) {
      for (const [id, requestedGroupKey] of [["previous", "current"], [quote.exerciseId, "old-time"], [quote.exerciseId, "current"]]) {
        let read = false;
        const group = { ...dependencies, groupKey: "current", patriotsTournamentSelected: false,
          checkout: { ...dependencies.checkout, exercise: { id }, requestedGroupKey, discountPreview: {
            kind: "GROUP_TRAINING", async read() { read = true; return null; },
          } } };
        const dispose = new Function(...Object.keys(group), code)(...Object.values(group))();
        assert.equal(read, id === quote.exerciseId && requestedGroupKey === "current", "bind prefetch to its card even without a Viva start time");
        dispose?.();
      }
    }
    const effect = new Function(...Object.keys(dependencies), code)(...Object.values(dependencies));
    const cleanup = effect();
    await Promise.resolve();
    await Promise.resolve();
    if (product === oneTime) {
      assert.equal(errors.filter(Boolean).length, 0);
      assert.deepEqual(accepted, [zero]);
      assert.equal(matchGroupScheduleSubscriptionDiscount([zero], product, true, 6306), null);
    } else assert.ok(errors.some(Boolean), "changed product or price remains rejected");
    cleanup();
  }
});

test("server preview reproduces the old training-target refusal and accepts the Patriots tournament route", () => {
  const booking = fs.readFileSync("scripts/nodered_subscription_booking_nodes/fn_subscription_booking_router.js", "utf8");
  const categorySource = booking.slice(booking.indexOf("const resolveCategory ="), booking.indexOf("function normalizeServiceDateMoscow"));
  const isObj = (value: unknown) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
  const resolveCategory = new Function("isObj", "numericId", "markerName", "normalizeMarker", `${categorySource}; return resolveCategory;`)(
    isObj, (value: { id?: number } | number) => Number(typeof value === "object" ? value.id : value),
    () => "", () => "",
  );
  const router = fs.readFileSync("scripts/nodered_subscription_price_preview_nodes/router.js", "utf8");
  for (const eventCategory of ["GROUP_TRAINING", "TOURNAMENT"]) {
    const exercise = { id: quote.exerciseId, direction: { id: 6306 }, type: { id: 2349 },
      timeFrom: quote.startsAt, room: { id: "fixture:room" }, studio: { id: "fixture:station" } };
    const ctx = { step: "groupExercise", startedAt: now, exerciseId: exercise.id,
      eventCategory, target: {}, tenantKey: "fixture", auth: "fixture", error: undefined as string | undefined };
    const msg = { _subscriptionPricePreview: ctx, payload: exercise, statusCode: 200, method: "" };
    new Function("msg", "global", "canonical", router)(msg, { get: () => undefined }, {
      isObj, identityMoneyOwned: () => [], unwrapRecord: (value: unknown) => value,
      eventStartsAt: () => quote.startsAt, eventDurationMinutes: () => 120,
      resolveCategory, exerciseRoomId: () => exercise.room.id,
      managedExternalEventTypeId: () => "viva:direction:6306:type:2349", isProTrainingExercise: () => false, isSpanishTrainingExercise,
    });
    if (eventCategory === "GROUP_TRAINING") assert.equal(ctx.error, "GROUP_DISCOUNT_TARGET_UNRESOLVED");
    else {
      assert.equal(ctx.error, undefined);
      assert.equal(ctx.step, "subscriptions");
      assert.equal(msg.method, "GET", "the accepted preview remains read-only");
    }
  }
});

test("tournament quote uses its configured percentage and exact kopecks; group kinds are isolated", () => {
  assert.ok(isTournamentSubscriptionDiscountQuote(quote, quote.exerciseId, quote.actorClientId, now));
  assert.equal(isTournamentSubscriptionDiscountQuote(groupQuote, quote.exerciseId, quote.actorClientId, now), false);
  assert.equal(isGroupSubscriptionDiscountQuote(quote, quote.exerciseId, quote.actorClientId, now), false);
  assert.equal(matchTournamentSubscriptionDiscount([quote], oneTime), quote);
  assert.equal(matchTournamentSubscriptionDiscount([groupQuote as unknown as TournamentSubscriptionDiscountQuote], oneTime), null);
  assert.equal(matchGroupSubscriptionDiscount([quote as unknown as typeof groupQuote], oneTime), null);
  for (const product of [{ ...oneTime, id: "other" }, { ...oneTime, cost: 700000 }, { ...oneTime, source: "subscription" }]) {
    assert.equal(matchTournamentSubscriptionDiscount([quote], product), null);
  }
  for (const [discountPercent, amountMinor] of [[0, 700001], [50, 350001], [100, 0]]) {
    assert.ok(isTournamentSubscriptionDiscountQuote({ ...quote, discountPercent, amountMinor }, quote.exerciseId, quote.actorClientId, now));
  }
});

test("preview rejects wrong actors, events, malformed amounts and expired quotes", () => {
  for (const delta of [{ actorClientId: "other" }, { exerciseId: "other" }, { amountMinor: 469000 },
    { basePriceMinor: 0 }, { basePriceMinor: 1_000_001 }, { amountMinor: "469001" }, { discountPercent: 50.5 },
    { expiresAt: now - 1 }, { expiresAt: now + 60_001 }, { evaluatedAt: now + 6000 },
    { subscriptionId: "" }, { productId: "" }, { subscriptionName: "" }, { durationMinutes: 0 },
    { startsAt: "invalid" }, { startsAt: new Date(now - 1).toISOString() }, { status: "LIMIT_USED" }]) {
    assert.equal(isTournamentSubscriptionDiscountQuote({ ...quote, ...delta }, quote.exerciseId, quote.actorClientId, now), false, JSON.stringify(delta));
  }
});

test("monetary product preserves the event quote and does not represent visit debit", () => {
  assert.equal(params.product.cost, 469001);
  assert.equal(params.product.id, quote.subscriptionId);
  assert.equal(params.product.visitsTotal, null);
  assert.equal(params.product.lk1MoneyDiscountCandidate, true);
  assert.equal(params.product.tournamentDiscountQuote, quote);
  assert.equal(params.product.groupDiscountQuote, undefined);
});

test("tournament preview requests only the tournament event target with authenticated zero retries", async () => {
  const controller = new AbortController();
  const fetchQuotes = loadFunction("apiFetchTournamentSubscriptionDiscounts", {
    isRecord: (value: unknown) => Boolean(value) && typeof value === "object" && !Array.isArray(value),
    getServ2Origin: () => "https://fixture.invalid",
    request: async (url: string, options: RequestInit & { auth: boolean; retries: number }) => {
      assert.equal(url, "/lk/subscriptions/game-price-preview");
      assert.equal(options.method, "POST");
      assert.equal(options.auth, true);
      assert.equal(options.retries, 0);
      assert.equal(options.signal, controller.signal);
      assert.deepEqual(JSON.parse(String(options.body)), {
        target: { targetKind: "TOURNAMENT", exerciseId: quote.exerciseId }, subscriptionIds: [quote.subscriptionId],
      });
      return { data: { quotes: [quote] }, error: null, status: 200 };
    },
  });
  assert.equal((await fetchQuotes(quote.exerciseId, controller.signal, quote.subscriptionId)).data.quotes[0], quote);
});

const previewDependencies = (request: () => Promise<unknown>) => ({
  isRecord: (value: unknown) => Boolean(value) && typeof value === "object" && !Array.isArray(value),
  getServ2Origin: () => "https://fixture.invalid",
  request,
});

test("a tournament-contour refusal keeps the ordinary tariff bookable instead of blocking payment", async () => {
  // Live case: a custom tournament published over a Viva game (exercise type 840,
  // direction «Игра юр лицо») is classified `open_game` by the preview node's own
  // resolver, so a TOURNAMENT target is refused with this code. The category has no
  // tournament contour, so the signup has to price the ordinary tariff.
  const raw = { error: { code: "TOURNAMENT_DISCOUNT_TARGET_UNRESOLVED" } };
  const fetchQuotes = loadFunction("apiFetchTournamentSubscriptionDiscounts",
    previewDependencies(async () => ({ data: null, error: { status: 503, message: "Ошибка запроса (503)", raw }, status: 503 })));
  const result = await fetchQuotes(quote.exerciseId);
  assert.equal(result.error, null, "an out-of-contour refusal must not reach the payment gate");
  assert.deepEqual(result.data, { quotes: [] });
  assert.equal(result.status, 503);
});

test("residency is quoted alongside other plans without duplicating an instance or hiding pending payment", async () => {
  const resident = { ...quote, subscriptionId: "resident", discountPercent: 50, amountMinor: 350001,
    fprV5QuoteDigest: "sha256:" + "a".repeat(64), fprV5OperationId: "fixture-operation" };
  const free = { ...quote, subscriptionId: "free", discountPercent: 100, amountMinor: 0 };
  const preview = (rows: unknown[], secondary: unknown) => loadFunction("apiFetchTournamentSubscriptionDiscounts", {
    ...previewDependencies(async () => ({ data: { quotes: rows }, status: 200, error: null })),
    LK1_FPR_V5_ENABLED: true, isTournamentSubscriptionDiscountQuote, fetchTournamentFprV5Quotes: async () => secondary,
  })(quote.exerciseId, undefined, undefined, quote.actorClientId);
  const success = { data: { quotes: [resident] }, status: 200, error: null };
  for (const other of [free, quote]) {
    const result = await preview([other, { ...resident, status: "UNAVAILABLE" }], success);
    assert.deepEqual(result.data.quotes, [other, resident]);
    assert.equal(result.data.quotes[1], resident);
    assert.equal(matchTournamentSubscriptionDiscount(result.data.quotes, oneTime), other === free ? free : resident);
  }
  const full = { ...quote, subscriptionId: resident.subscriptionId, amountMinor: quote.basePriceMinor, discountPercent: 0 };
  assert.deepEqual((await preview([free, full], success)).data.quotes, [free, resident]);
  for (const row of [{ ...full, actorClientId: "other" }, { ...full, productId: "wrong" },
    { ...full, amountMinor: 42 }, { ...free, subscriptionId: resident.subscriptionId }]) {
    assert.equal((await preview([row], success)).data.quotes[0], row);
  }
  assert.deepEqual((await preview([resident], success)).data.quotes, [resident]);
  assert.deepEqual((await preview([free], { ...success, data: { quotes: [] } })).data.quotes, [free]);
  const pending = await preview([free], { status: 202, data: null, error: { status: 202, message: "pending" } });
  assert.equal(pending.error.status, 202);
  assert.equal(pending.data, null);
});

test("LK1 requests an FPR v5 quote only on the enabled route with a bound actor", async () => {
  let calls = 0;
  const fetchQuotes = loadFunction("apiFetchTournamentSubscriptionDiscounts", {
    ...previewDependencies(async () => ({ data: { quotes: [] }, error: null, status: 200 })),
    LK1_FPR_V5_ENABLED: true,
    fetchTournamentFprV5Quotes: async (exerciseId: string, actorClientId: string) => {
      calls++;
      assert.equal(exerciseId, quote.exerciseId);
      assert.equal(actorClientId, quote.actorClientId);
      return { data: { quotes: [] }, error: null, status: 200 };
    },
  });
  await fetchQuotes(quote.exerciseId);
  assert.equal(calls, 0);
  await fetchQuotes(quote.exerciseId, undefined, undefined, quote.actorClientId);
  assert.equal(calls, 1);
});

const residencyProductId = "4037a3a3-e551-4f9a-a9db-1410e46b8635";
const residencyInstance = "93c5a63d-a14c-43ab-bd61-000000000001";

function loadResidencyRightsDiscovery(
  content: unknown[],
  fetchProduct: (...args: unknown[]) => Promise<unknown>,
  currentToken = () => "fixture-session",
) {
  const isRecord = (value: unknown) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
  const pickString = (value: Record<string, unknown>, keys: string[]) =>
    keys.map(key => value[key]).find(entry => typeof entry === "string" && entry.trim()) ?? null;
  return loadFunction("readOwnedTournamentFprRights", {
    apiFetchSubscriptions: async () => ({ data: { content }, error: null }),
    apiFetchSubscriptioName: fetchProduct,
    isRecord,
    extractItems: loadFunction("extractItems", { isRecord }),
    pickSubscriptionLookupId: loadFunction("pickSubscriptionLookupId", { isRecord, pickString }),
    isSubscriptionNameLookupId: (value: unknown) => typeof value === "string"
      && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value),
    readAuthToken: currentToken,
    RESIDENCY_PRODUCT_ID: residencyProductId,
  });
}

test("LK1 requests a 2,750 ₽ FPR quote when Viva lists the active right without a product identity", async () => {
  const discovery = loadResidencyRightsDiscovery([
    { subscriptionId: residencyInstance, status: "ACTIVE" },
    { subscriptionId: "93c5a63d-a14c-43ab-bd61-000000000002", status: "ACTIVE",
      productId: residencyProductId, raw: { product: { id: "another-product" } } },
    { subscriptionId: "93c5a63d-a14c-43ab-bd61-000000000003", status: "REFUNDED" },
  ], async (...args) => {
    assert.deepEqual(args, [residencyInstance, "", { requireProductId: true }]);
    return { data: { productId: residencyProductId.toUpperCase() }, error: null };
  });
  const quoteActions: unknown[][] = [];
  const fetchQuotes = loadFunction("fetchTournamentFprV5Quotes", {
    readOwnedTournamentFprRights: discovery,
    isRecord: (value: unknown) => Boolean(value) && typeof value === "object" && !Array.isArray(value),
    isTournamentSubscriptionDiscountQuote,
    requestTournamentFprV5: async (...args: unknown[]) => {
      quoteActions.push(args);
      return { data: { state: "QUOTED", actorClientId: quote.actorClientId, exerciseId: quote.exerciseId,
        clientSubscriptionId: residencyInstance, tariffId: "fixture:service", baseMinor: 550000, priceMinor: 275000,
        startsAt: quote.startsAt, durationMinutes: 120, evaluatedAt: now, expiresAt: now + 30_000,
        quoteDigest: "sha256:" + "1".repeat(64) } };
    },
  });
  const result = await fetchQuotes(quote.exerciseId, quote.actorClientId);
  assert.deepEqual(quoteActions.map(args => args.slice(0, 4)),
    [["quote", quote.exerciseId, quote.actorClientId, residencyInstance]]);
  assert.equal(result.data.quotes[0].amountMinor, 275000);
});

test("LK1 discards the discovered residency right if the session changed during lookup", async () => {
  let token = "fixture-session";
  const discovery = loadResidencyRightsDiscovery([{ subscriptionId: residencyInstance, status: "ACTIVE" }],
    async () => {
      token = "another-session";
      return { data: { productId: residencyProductId }, error: null };
    }, () => token);
  assert.deepEqual(await discovery(), []);
});

test("LK1 keeps regular pricing when the lookup cannot establish the owned residency product", async () => {
  for (const fetchProduct of [
    async () => ({ data: { productId: "different-product" }, error: null }),
    async () => ({ data: { productId: 7 }, error: null }),
    async () => { throw new Error("Identity service unavailable"); },
  ]) {
    const discovery = loadResidencyRightsDiscovery([{ subscriptionId: residencyInstance, status: "NEW" }], fetchProduct);
    assert.deepEqual(await discovery(), []);
  }
});

test("LK1 keeps an FPR v5 price on the proved writer route even without the legacy category heuristic", async () => {
  const ordinary = { ...quote, discountPercent: 50, amountMinor: quote.basePriceMinor - Math.floor(quote.basePriceMinor / 2),
    fprV5QuoteDigest: "sha256:" + "1".repeat(64) };
  let v5 = 0;
  const create = loadFunction("apiCreateTournamentVivaTransaction", { ...identityDependencies,
    apiCreateTournamentVivaBookingFromSubscription: async () => assert.fail("legacy writer must not handle an FPR v5 quote"),
    startTournamentFprV5: async () => { v5++; return { data: {}, error: null, status: 201 }; },
  });
  const result = await create({ ...params, exercise: { timeFrom: ordinary.startsAt },
    product: buildTournamentSubscriptionDiscountProduct(ordinary) });
  assert.equal(result.error, null);
  assert.equal(v5, 1);
});

test("every other preview failure still fails closed for the tournament payment section", async () => {
  const failures: Array<{ status: number | null; raw: unknown }> = [
    { status: 503, raw: { error: { code: "PRICE_PREVIEW_READ_FAILED" } } },
    { status: 503, raw: { error: { code: "TOURNAMENT_DISCOUNT_BACKEND_NOT_READY" } } },
    { status: 503, raw: { error: { code: "SUBSCRIPTION_PRODUCT_CURRENT_STATE_UNAVAILABLE" } } },
    { status: 500, raw: { message: "upstream failure" } },
    { status: null, raw: null },
  ];
  for (const failure of failures) {
    const fetchQuotes = loadFunction("apiFetchTournamentSubscriptionDiscounts",
      previewDependencies(async () => ({ data: null, error: { status: failure.status, message: "failure", raw: failure.raw }, status: failure.status })));
    const result = await fetchQuotes(quote.exerciseId);
    assert.ok(result.error, JSON.stringify(failure));
    assert.equal(result.data, null, JSON.stringify(failure));
  }
});

test("tournament dispatch rejects category mixing, changed binding, promo stacking and price mutation", async () => {
  let calls = 0;
  const create = loadFunction("apiCreateTournamentVivaTransaction", { ...identityDependencies,
    apiCreateTournamentVivaBookingFromSubscription: async () => { calls++; return { data: {}, error: null, status: 201 }; },
  });
  assert.equal((await create(params)).error, null);
  const productChanges = [
    { source: "one-time" }, { id: "other" }, { raw: { clientSubscriptionId: "other" } }, { cost: quote.basePriceMinor },
    { isCustomTournamentEnergy: true }, { lk1MoneyDiscountCandidate: false },
    { tournamentDiscountQuote: groupQuote }, { groupDiscountQuote: groupQuote },
    { tournamentDiscountQuote: { ...quote, amountMinor: 1 } },
  ];
  const changes = [
    { clientId: "other" }, { exerciseId: "other" }, { promoCode: "PROMO" },
    { exercise: { ...params.exercise, category: "group_training" } },
    { exercise: { ...params.exercise, category: "open_game" } },
    { exercise: { ...params.exercise, timeFrom: new Date(now + 7200_000).toISOString() } },
    ...productChanges.map(change => ({ product: { ...params.product, ...change } })),
  ];
  for (const change of changes) assert.equal((await create({ ...params, ...change })).status, 409, JSON.stringify(change));
  assert.equal(calls, 1);
  const groupProduct = { ...params.product, tournamentDiscountQuote: undefined, groupDiscountQuote: groupQuote };
  assert.equal((await create({ ...params, product: groupProduct })).status, 409);
  assert.equal((await create({ ...params, exercise: { ...params.exercise, category: "group_training" }, product: groupProduct })).error, null);
  assert.equal(calls, 2, "existing group route remains valid only with a group category and group quote");
});

test("a structurally valid displayed quote reaches stable-operation replay after its TTL", async () => {
  const expired = { ...quote, evaluatedAt: now - 60_000, expiresAt: now - 30_000 };
  assert.equal(isTournamentSubscriptionDiscountQuote(expired, quote.exerciseId, quote.actorClientId, now), false);
  let replayed = 0;
  const create = loadFunction("apiCreateTournamentVivaTransaction", { ...identityDependencies,
    apiCreateTournamentVivaBookingFromSubscription: async () => { replayed++; return { data: {}, error: null }; },
  });
  assert.equal((await create({ ...params, product: buildTournamentSubscriptionDiscountProduct(expired) })).error, null);
  assert.equal(replayed, 1);
});

function bookingGateway(response: unknown, requests: { url: string; body: unknown }[], pendingFirst = false, releaseFirst = false) {
  const tracker = new SubscriptionRejoinTracker(null);
  return loadFunction("apiCreateTournamentVivaBookingFromSubscription", {
    getTournamentSubscriptionRejoinTracker: () => tracker,
    ...identityDependencies,
    resolveSubscriptionCategoryDailyLimitDateFromEvent: () => "2026-09-20",
    getServ2Origin: () => "https://fixture.invalid",
    isRecord: (value: unknown) => Boolean(value) && typeof value === "object" && !Array.isArray(value),
    pickString: (value: Record<string, unknown>, keys: string[]) => keys.map(key => value[key]).find(item => typeof item === "string") || null,
    normalizeConfirmedSubscriptionBookingPayment: loadFunction("normalizeConfirmedSubscriptionBookingPayment"),
    pollSubscriptionBookingConfirmation: (request: () => Promise<never>) => pollSubscriptionBookingConfirmation(request, { delaysMs: [0], wait: async () => {} }),
    request: async (url: string, options: { retries: number; body: string }) => {
      assert.equal(options.retries, 0);
      requests.push({ url, body: JSON.parse(options.body) });
      if (releaseFirst && requests.length === 1) {
        const operationId = decodeURIComponent(url.split("operationId=")[1]);
        return { data: null, status: 409, error: { status: 409, message: "Предыдущая запись отменена",
          raw: { details: { code: "SUBSCRIPTION_BOOKING_RELEASED", operationId,
            nextOperationId: `${operationId}:rejoin:1` } } } };
      }
      return pendingFirst && requests.length === 1
        ? { data: { state: "PENDING_CONFIRMATION" }, error: null, status: 202 }
        : { data: response, error: null, status: 201 };
    },
  });
}

const confirmation = { state: "CONFIRMED", bookingId: "fixture:booking", transactionId: "fixture:transaction",
  toPayMinor: quote.amountMinor, toPay: quote.amountMinor! / 100, paid: false, paymentUrl: "https://checkout.invalid/fixture" };

test("released HTTP booking never auto-posts and only the next submission uses its proved successor", async () => {
  const requests: { url: string; body: unknown }[] = [];
  const book = bookingGateway(confirmation, requests, false, true);
  assert.equal((await book(params)).status, 409);
  assert.equal(requests.length, 1);
  assert.equal((await book(params)).error, null);
  assert.equal(requests.length, 2);
  assert.equal(decodeURIComponent(requests[1].url), `${requests[0].url}:rejoin:1`);
});

test("booking sends expectedTournamentDiscount and polls exactly the same operation before returning payment URL", async () => {
  const requests: { url: string; body: unknown }[] = [];
  const book = bookingGateway(confirmation, requests, true);
  const result = await book(params);
  assert.equal(result.error, null);
  assert.equal(result.data.paymentUrl, confirmation.paymentUrl);
  assert.equal(result.data.toPay, quote.amountMinor);
  assert.equal(result.data.paid, false);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, requests[1].url);
  assert.match(requests[0].url, /^\/lk\/subscription-bookings\?operationId=lk-subscription-/);
  assert.deepEqual(requests[0].body, { exerciseId: quote.exerciseId, clientSubscriptionId: quote.subscriptionId,
    expectedTournamentDiscount: { basePriceMinor: quote.basePriceMinor, amountMinor: quote.amountMinor, productId: quote.productId,
      startsAt: quote.startsAt, durationMinutes: quote.durationMinutes, discountPercent: quote.discountPercent } });
});

test("mismatched server amount or legacy booking-only confirmation never opens discounted checkout", async () => {
  for (const response of [{ state: "CONFIRMED", bookingId: "fixture:booking" },
    { ...confirmation, toPayMinor: 700001, toPay: 7000.01 },
    { ...confirmation, paymentUrl: null }, { ...confirmation, paid: true }]) {
    const result = await bookingGateway(response, [])({ ...params, preservePendingTournamentPayment: true });
    assert.equal(result.data.paymentPending, true);
    assert.equal(result.data.paid, false);
    assert.equal(result.data.paymentUrl, null);
  }
  const legacy = await bookingGateway({ state: "CONFIRMED", bookingId: "fixture:booking" }, [])({
    ...params, product: { ...params.product, lk1MoneyDiscountCandidate: false, tournamentDiscountQuote: undefined }, exercise: {},
  });
  assert.equal(legacy.data.paid, true, "legacy subscription-only confirmation remains valid");
});

test("Нагатинская Премиум, 120 мин: 2 000 ₽ opens checkout and incomplete evidence stays unpaid", async () => {
  const quoteTwoHours = { ...quote, durationMinutes: 120, basePriceMinor: 400_000, amountMinor: 200_000,
    discountPercent: 50, productId: "fixture-one-time-tariff",
    exerciseId: "02ed9526-6687-485e-9992-5e7e7f93870f" };
  const fixture = { ...params, exerciseId: quoteTwoHours.exerciseId, preservePendingTournamentPayment: true,
    product: buildTournamentSubscriptionDiscountProduct(quoteTwoHours) };
  const complete = { ...confirmation, toPayMinor: 200_000, toPay: 2000 };
  for (const [response, expectedUrl] of [[complete, complete.paymentUrl], [
    { state: "CONFIRMED", bookingId: confirmation.bookingId }, null,
  ]] as const) {
    const requests: { url: string; body: unknown }[] = [];
    const result = await bookingGateway(response, requests)(fixture);
    assert.equal(result.error, null);
    assert.equal(result.data.paymentUrl, expectedUrl);
    assert.equal(result.data.paymentPending === true, expectedUrl === null);
    assert.equal(result.data.toPay, 200_000);
    assert.equal(result.data.paid, false);
    assert.equal(requests.length, 1);
  }
  const otherCaller = await bookingGateway({ ...complete, paymentUrl: null }, [])({
    ...fixture, preservePendingTournamentPayment: false,
  });
  assert.equal(otherCaller.status, 202);
  assert.equal(otherCaller.data, null);
});

test("tournament UI binds asynchronous checkout and quotes to actor/event and displays quoted minor units", () => {
  const page = fs.readFileSync("src/components/tournament-signup/TournamentSignupPage.tsx", "utf8");
  assert.match(page, /checkoutResolvedFor === checkoutContextKey \? checkoutSnapshot : null/);
  assert.match(page, /checkoutRequestIdRef\.current !== requestId\) return/);
  assert.match(page, /controller\.signal\.aborted\) return/);
  assert.match(page, /currentDiscountQuotes\.includes\(product\.tournamentDiscountQuote\)/);
  assert.match(page, /role="status">Проверяем скидку по подписке/);
  assert.match(page, /Обновить варианты записи/);
  assert.match(page, /formatMoneyMinor\(discount\.amountMinor\)/);
  assert.match(page, /discount\.discountPercent/);
  assert.match(page, /product\.source === "one-time" && \(discountPending \|\| Boolean\(discountError\)\)/);
  assert.match(page, /completeVivaRegistration\(checkout, discount \? buildTournamentSubscriptionDiscountProduct\(discount\) : matchedProduct\)/);
});


test("automatic tournament offer prefers free then cheapest and keeps the exact chosen instance", () => {
  const product = { id: quote.productId, source: "one-time", cost: quote.basePriceMinor };
  const free = { ...quote, subscriptionId: "sub-free", discountPercent: 100, amountMinor: 0 };
  const cheaper = { ...quote, subscriptionId: "sub-cheaper", discountPercent: 70, amountMinor: 210001 };
  for (const quotes of [[quote, cheaper, free], [free, cheaper, quote]]) {
    const selected = matchTournamentSubscriptionDiscount(quotes, product);
    assert.equal(selected, free);
    const booking = buildTournamentSubscriptionDiscountProduct(selected!);
    assert.equal(booking.id, free.subscriptionId);
    assert.equal(booking.raw.clientSubscriptionId, free.subscriptionId);
    assert.equal(booking.tournamentDiscountQuote, free);
  }
  assert.equal(matchTournamentSubscriptionDiscount([quote, cheaper], product), cheaper);
  assert.equal(matchTournamentSubscriptionDiscount([{ ...free, status: "UNAVAILABLE" }, quote], product), quote);
  const tie = { ...quote, subscriptionId: "000-first" };
  assert.equal(matchTournamentSubscriptionDiscount([quote, tie], product), tie);
  assert.equal(matchTournamentSubscriptionDiscount([tie, quote], product), tie);
});


test('Friends direction in the corporate schedule uses tournament quotes without widening other pairs', () => {
  assert.equal(isGroupScheduleTournament({ directionId: 5278, typeId: 839 }), true);
  assert.equal(isGroupScheduleTournament({ directionId: 5280, typeId: 1013 }), true);
  assert.equal(isGroupScheduleTournament({ directionId: 6306, typeId: 2349 }), true);
  for (const target of [null, { directionId: 5280, typeId: 839 }, { directionId: 5278, typeId: 2349 }, { directionId: 6975, typeId: 2349 }, { directionId: 6152, typeId: 2349 }]) {
    assert.equal(isGroupScheduleTournament(target), false);
  }
});

test("FPR recovers an acknowledged booking by its original key and rejects mismatched payment evidence", async () => {
  const isRecord = (value: unknown) => !!value && typeof value === "object";
  let token = "fixture-session";
  const readAuthToken = () => token;
  const actions: string[] = [];
  const bookingId = "fixture-booking";
  const operationId = "fixture-successor";
  const digest = "sha256:" + "5".repeat(64);
  const payment = { state: "PAYMENT_PENDING", bookingId, toPayMinor: 275000,
    paymentUrl: "https://pay.vivacrm.ru/fixture", paymentExpiresAt: new Date(Date.now() + 60_000).toISOString() };
  let reply = payment;
  let changeSession = false;
  let disabled = false;
  const request = async (path: string, options: { body?: string; retries: number; dedupe?: boolean }) => {
    if (path.endsWith("/profile")) return { data: { id: quote.actorClientId } };
    assert.equal(path, "/lk/subscription-bookings");
    assert.equal(options.retries, 0);
    assert.equal(options.dedupe, false);
    const input = JSON.parse(options.body!);
    actions.push(input.action);
    assert.equal(input.exerciseId, quote.exerciseId);
    assert.equal(input.clientSubscriptionId, residencyInstance);
    if (input.action === "fpr-v5-quote") {
      if (disabled) return { data: { state: "UNAVAILABLE" } };
      return { data: { state: "QUOTED", exerciseId: quote.exerciseId, actorClientId: quote.actorClientId,
        clientSubscriptionId: residencyInstance, tariffId: quote.productId, baseMinor: 550000, priceMinor: 275000,
        startsAt: quote.startsAt, durationMinutes: 90, evaluatedAt: Date.now(), expiresAt: Date.now() + 30000,
        quoteDigest: digest, operationId } };
    }
    assert.equal(input.operationId, operationId);
    if (input.action !== "fpr-v5-status") assert.equal(input.quoteDigest, digest);
    if (input.action === "fpr-v5-resume-payment") {
      assert.equal(input.bookingId, bookingId);
      if (changeSession) token = "other-fixture";
      return { data: reply, status: 202 };
    }
    return { data: { state: "BOOKING_ACKNOWLEDGED", bookingId }, status: 202 };
  };
  const shared = { isRecord, request, TENANT_KEY: "fixture", getServ2Origin: () => "https://fixture.invalid",
    isTournamentSubscriptionDiscountQuote, readAuthToken, LK1_FPR_V5_ENABLED: true, isResidentDayTournament: () => false };
  const requestTournamentFprV5 = loadFunction("requestTournamentFprV5", shared);
  const readTournamentFprPaymentReply = loadFunction("readTournamentFprPaymentReply",
    { isRecord, pickString: loadFunction("pickString", { isRecord }) });
  const deps = { ...shared, requestTournamentFprV5, readTournamentFprPaymentReply };
  const fetchTournamentFprV5Quotes = loadFunction("fetchTournamentFprV5Quotes",
    { ...deps, readOwnedTournamentFprRights: async () => [residencyInstance] });
  const find = loadFunction("apiFindTournamentFprContinuation", { ...deps, fetchTournamentFprV5Quotes });
  const start = loadFunction("startTournamentFprV5", deps);
  const resume = loadFunction("apiContinueTournamentFprPayment", deps);
  const first = (await fetchTournamentFprV5Quotes(quote.exerciseId, quote.actorClientId)).data.quotes[0];
  assert.equal((await start(params, first)).status, 202);
  const signal = new AbortController().signal;
  const original = await find(quote.exerciseId, bookingId, signal);
  assert.equal(original.fprV5QuoteDigest, digest);
  assert.equal((await resume(quote.exerciseId, bookingId, original)).data.paymentUrl, payment.paymentUrl);
  assert.deepEqual(actions, ["fpr-v5-quote", "fpr-v5-start", "fpr-v5-quote", "fpr-v5-status", "fpr-v5-resume-payment"]);
  assert.equal(await find(quote.exerciseId, "another-booking", signal), null);
  for (const patch of [{ bookingId: "another-booking" }, { toPayMinor: 550000 },
    { paymentUrl: "https://pay.vivacrm.ru.invalid/fixture" }, { paymentExpiresAt: new Date(0).toISOString() }]) {
    reply = { ...payment, ...patch };
    assert.equal((await resume(quote.exerciseId, bookingId, original)).data, null);
  }
  reply = payment;
  changeSession = true;
  assert.equal((await resume(quote.exerciseId, bookingId, original)).data, null);
  disabled = true;
  actions.length = 0;
  assert.deepEqual((await fetchTournamentFprV5Quotes(quote.exerciseId, quote.actorClientId)).data.quotes, []);
  assert.deepEqual(actions, ["fpr-v5-quote"]);
});

test("a started tournament never falls through to ordinary pricing or a secondary quote", async () => {
  for (const [status, code] of [[409, "TOURNAMENT_ALREADY_STARTED"], [503, "TOURNAMENT_DISCOUNT_TARGET_UNRESOLVED"]] as const) {
    const raw = { error: { code, details: { reason: "target_not_future" } } };
    const fetchQuotes = loadFunction("apiFetchTournamentSubscriptionDiscounts", {
      ...previewDependencies(async () => ({ data: null, error: { status, message: "", raw }, status })),
      LK1_FPR_V5_ENABLED: true,
      fetchTournamentFprV5Quotes: () => assert.fail("secondary quote"),
    });
    const result = await fetchQuotes(quote.exerciseId, undefined, undefined, "actor");
    assert.equal(result.error?.status, status);
    assert.equal(result.data, null);
  }
});
