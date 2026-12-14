import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import ts from "typescript";
import { hasVisitOwnerConflict } from "../../src/components/booking-matrix/nativeQuote.ts";

const pageSource = fs.readFileSync(
  "src/components/tournament-signup/TournamentSignupPage.tsx",
  "utf8",
);

test("Resident Day resumes only the exact selected one-time product after login", () => {
  const source = ts.createSourceFile("page.tsx", pageSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const declarations = ["getTournamentCheckoutProducts", "findMatchingTournamentPaymentProduct"].map((name) => {
    const declaration = source.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === name);
    assert.ok(declaration);
    return declaration.getText(source);
  });
  const code = ts.transpileModule(declarations.join("\n"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const match = new Function(`${code}\nreturn findMatchingTournamentPaymentProduct;`)();
  const ticket = { id: "ticket", source: "one-time", name: "День резидента" };
  const owned = { ...ticket, source: "client-subscription" };
  const checkout = { oneTimes: [ticket], clientSubscriptions: [owned], subscriptions: [] };
  assert.equal(match(checkout, { ...ticket }, true), ticket);
  assert.equal(match({ ...checkout, oneTimes: [] }, ticket, true), null);
  assert.equal(match({ ...checkout, oneTimes: [{ ...ticket, id: "different-tariff" }] }, ticket, true), null);
  assert.equal(match({ ...checkout, oneTimes: [] }, ticket, false), owned);
});

test("pilot card loads without the list and returning to the list does not reopen the card", () => {
  const source = ts.createSourceFile("page.tsx", pageSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let shouldLoadList: ts.Expression | undefined;
  let loadListEffect: ts.Expression | undefined;
  let autoOpenEffect: ts.Expression | undefined;
  let returnToSchedule: ts.Expression | undefined;
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === "returnToSchedule") {
      returnToSchedule = node.initializer;
    }
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === "shouldLoadTournamentList") {
      shouldLoadList = node.initializer;
    }
    if (ts.isCallExpression(node) && node.expression.getText(source) === "useEffect") {
      const effect = node.arguments[0];
      const text = effect?.getText(source);
      if (text?.includes("listMountedRef.current = true")) loadListEffect = effect;
      if (text?.includes("findTournamentByDeepLink(items")
        && text.includes("deepLinkAutoOpenKeyRef")) autoOpenEffect = effect;
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.ok(shouldLoadList && loadListEffect && autoOpenEffect);
  const runListEffect = new Function("IS_READ_ONLY_PILOT", "selectedId", "refreshTournamentList",
    "listMountedRef", "listRequestIdRef",
    `const shouldLoadTournamentList = ${shouldLoadList.getText(source)}; return (${loadListEffect.getText(source)})();`);
  let requests = 0;
  const refresh = () => { requests++; };
  const mounted = { current: false };
  const requestId = { current: 0 };
  const cleanup = runListEffect(true, "tournament-id", refresh, mounted, requestId);
  assert.equal(requests, 0, "an unavailable list cannot restart the direct card's checkout");
  cleanup();
  assert.equal(mounted.current, false);
  assert.equal(requestId.current, 1);
  runListEffect(true, null, refresh, mounted, requestId);
  assert.equal(requests, 1, "back loads the list");
  runListEffect(false, "tournament-id", refresh, mounted, requestId);
  assert.equal(requests, 2, "ordinary LK still loads the list while showing a card");

  const runAutoOpen = new Function("IS_READ_ONLY_PILOT", "targetDeepLinkKey", "selectedId",
    "targetTournamentId", "targetTournamentSlug", "items", "findTournamentByDeepLink", "deepLinkAutoOpenKeyRef",
    `return (${autoOpenEffect.getText(source)})();`);
  runAutoOpen(true, "tournament-id", null, "tournament-id", null, [], () => {
    assert.fail("a direct pilot link must not reopen after the user goes back");
  });

  assert.ok(returnToSchedule);
  const close = new Function("MATRIX_TOURNAMENT", "targetDeepLinkKey", "deepLinkAutoOpenKeyRef",
    "deepLinkLookupKeyRef", "setSelectedId", `return (${returnToSchedule.getText(source)})();`);
  for (const key of ["exercise-id", "card-id", "public-slug"]) {
    const auto = { current: "" }, lookup = { current: "" };
    const selected: unknown[] = [];
    close(false, key, auto, lookup, (id: unknown) => selected.push(id));
    assert.equal(auto.current, "");
    assert.equal(lookup.current, "");
    close(true, key, auto, lookup, (id: unknown) => selected.push(id));
    assert.deepEqual(selected, [null, null]);
    assert.equal(lookup.current, key);
    runAutoOpen(false, key, null, null, key, [], () => assert.fail("late response reopened the link"), auto);
    let checked = false;
    runAutoOpen(false, "new-target", null, "new-target", null, [], () => { checked = true; }, auto);
    assert.ok(checked);
  }
});

test("automatic tournament checkout waits for the current registration lookup", () => {
  assert.match(
    pageSource,
    /const \[registrationResolvedFor, setRegistrationResolvedFor\] = useState<string \| null>\(null\)/,
  );

  const loadDetailStart = pageSource.indexOf("const loadDetail = useCallback");
  const loadDetailEnd = pageSource.indexOf("const ensurePricingPreviewLoaded", loadDetailStart);
  const loadDetailSource = pageSource.slice(loadDetailStart, loadDetailEnd);
  const lookupStart = loadDetailSource.indexOf("setRegistrationResolvedFor(null)");
  const lookupAwait = loadDetailSource.indexOf("await Promise.all");
  const registrationCommit = loadDetailSource.indexOf("setRegistration(resolvedRegistration)");
  const resolutionCommit = loadDetailSource.indexOf(
    "setRegistrationResolvedFor(`${tournamentId}:${exerciseId}`)",
  );

  assert.ok(lookupStart >= 0, "detail load must clear a stale registration resolution");
  assert.ok(lookupAwait > lookupStart, "registration lookup must start after clearing the resolution");
  assert.ok(registrationCommit > lookupAwait, "registration state must be committed after the lookup");
  assert.ok(
    resolutionCommit > registrationCommit,
    "the current tournament/exercise key must be resolved only after registration state",
  );

  const checkoutGateStart = pageSource.indexOf("const registrationResolutionKey");
  const checkoutGateEnd = pageSource.indexOf("useEffect(() =>", checkoutGateStart);
  const checkoutGateSource = pageSource.slice(checkoutGateStart, checkoutGateEnd);
  const resolutionGuard = checkoutGateSource.indexOf(
    "registrationResolvedFor !== registrationResolutionKey",
  );
  const checkoutStart = checkoutGateSource.indexOf("void loadCheckout(mode)");

  assert.ok(resolutionGuard >= 0, "automatic checkout must verify the current resolution key");
  assert.ok(checkoutStart > resolutionGuard, "checkout must start only after the resolution guard");
});

test("failed or empty checkout settles once; only manual retry or a changed actor/event starts another request", async () => {
  const source = ts.createSourceFile("page.tsx", pageSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let effectBody: ts.Node | undefined;
  let loadBody: ts.Node | undefined;
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.getText(source) === "useEffect"
      && node.arguments[0]?.getText(source).includes("const registrationResolutionKey")) effectBody = node.arguments[0];
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === "loadCheckout"
      && node.initializer && ts.isCallExpression(node.initializer)) loadBody = node.initializer.arguments[0];
    ts.forEachChild(node, visit);
  };
  visit(source);
  assert.ok(effectBody);
  assert.ok(loadBody);
  const compile = (node: ts.Node, dependencies: Record<string, unknown>) => {
    const code = ts.transpileModule(`const callback = ${node.getText(source)}`, {
      compilerOptions: { target: ts.ScriptTarget.ES2022 },
    }).outputText;
    return new Function(...Object.keys(dependencies), `${code}; return callback;`)(...Object.values(dependencies));
  };

  const emptyCheckout = { oneTimes: [], subscriptions: [], clientSubscriptions: [], purchasedProducts: [], customPricing: null };
  const conflicting = { ...emptyCheckout, profile: { id: "actor" }, clientSubscriptions: [{ raw: { clientId: "other" } }] };
  for (const result of [{ data: null, error: { message: "Fixture service unavailable" } },
    { data: emptyCheckout, error: null }, { data: conflicting, error: null }]) {
    const state = { checkoutPreparedFor: null as string | null, checkout: null, actionLoading: false,
      checkoutContextKey: "event:exercise:auth:actor-a", selectedId: "event", selectedExerciseId: "exercise",
      registrationResolvedFor: "event:exercise", error: null as string | null };
    let requests = 0;
    const pending: Promise<void>[] = [];
    const common = {
      MATRIX_TOURNAMENT: result.data === conflicting, hasVisitOwnerConflict,
      subscriptionUsageShadowEnabled: false, canRegister: true, isAuthenticated: true, isRestoringSession: false,
      setCheckoutPreparedFor: (key: string | null) => { state.checkoutPreparedFor = key; },
      setCheckout: (value: null) => { state.checkout = value; },
      setActionLoading: (value: boolean) => { state.actionLoading = value; },
      setError: (value: string | null) => { state.error = value; },
      setCheckoutResolvedFor: () => {}, checkoutRequestIdRef: { current: 0 }, checkoutTournament: null,
      discountPrefetchRef: { current: null },
      getLkPilotAssetBase: () => null,
      findTournamentSkinPriceLabel: () => null,
      apiFetchTournamentVivaCheckout: async (_id: string, options: Record<string, unknown>) => {
        assert.equal(options.pilotDiscountPreview, undefined, "ordinary checkout must not start a pilot preview");
        requests++;
        return result;
      },
      apiFetchTournamentVivaPublicCheckout: async () => { throw new Error("Unexpected guest checkout"); },
      isResidentDayTournament: () => false,
    };
    const loadCheckout = (mode: string) => {
      const promise = compile(loadBody!, { ...common, ...state })(mode);
      pending.push(promise);
      return promise;
    };
    const renderEffect = () => compile(effectBody!, { ...common, ...state, loadCheckout })();
    renderEffect();
    await pending.at(-1);
    assert.equal(requests, 1);
    assert.equal(state.actionLoading, false);
    assert.equal(state.checkout, null);
    assert.ok(state.error);
    for (let render = 0; render < 5; render++) renderEffect();
    assert.equal(requests, 1, "settled errors and empty results must not cause render-driven network retries");

    await loadCheckout("auth");
    renderEffect();
    assert.equal(requests, 2, "explicit retry performs one new request and settles again");

    state.checkoutContextKey = "event:exercise:auth:actor-b";
    renderEffect();
    await pending.at(-1);
    renderEffect();
    assert.equal(requests, 3, "a new actor gets one fresh checkout");

    state.selectedId = "another-event";
    state.selectedExerciseId = "another-exercise";
    state.registrationResolvedFor = "another-event:another-exercise";
    state.checkoutContextKey = "another-event:another-exercise:auth:actor-b";
    renderEffect();
    await pending.at(-1);
    renderEffect();
    assert.equal(requests, 4, "a new event gets one fresh checkout");
  }
  assert.match(pageSource, /onClick=\{\(\) => void loadCheckout\(isAuthenticated \? "auth" : "public"\)\}/);
});
