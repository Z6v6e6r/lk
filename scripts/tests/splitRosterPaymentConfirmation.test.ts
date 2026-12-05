import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import ts from "typescript";
import { readPublicGameInvitationId } from "../../src/utils/gameLevelDelivery.ts";
import {
  getPendingSplitRosterPaymentConfirmation,
  hasSavedSplitRosterPaymentRef,
  PAYMENT_REF_QUERY_KEY,
  readCurrentGenericGamePaymentReturn,
  removePendingSplitRosterPaymentConfirmation,
  savePendingSplitRosterPaymentConfirmation,
  setSplitRosterPaymentReturnRef,
  shouldHoldSplitRosterPaymentRef,
  shouldHoldSplitRosterPaymentReturn,
  SPLIT_JOIN_QUERY_KEY,
  SPLIT_ROSTER_PAYMENT_HOLD_MESSAGE,
  SPLIT_ROSTER_PAYMENT_REF_QUERY_KEY,
} from "../../src/utils/splitRosterPaymentConfirmation.ts";

const STORAGE_KEY = "padlhub.split-roster-payment-confirmations.v1";

function installStorageMock(search = "") {
  const storage = new Map<string, string>();
  const historyChanges: string[] = [];
  const href = new URL("https://cabinet.invalid/");
  href.search = search;
  const previousWindow = globalThis.window;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: href,
      history: {
        replaceState: (_state: unknown, _unused: string, url: string) => historyChanges.push(url),
      },
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
      },
    },
  });
  return {
    storage,
    historyChanges,
    restore() {
      if (previousWindow === undefined) {
        delete (globalThis as typeof globalThis & { window?: unknown }).window;
      } else {
        Object.defineProperty(globalThis, "window", {
          configurable: true,
          value: previousWindow,
        });
      }
    },
  };
}

function compileExactFunction(path: string, name: string, bindings: Record<string, unknown>) {
  const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.ESNext, true);
  const declaration = source.statements.find((statement) =>
    ts.isFunctionDeclaration(statement) && statement.name?.text === name);
  assert.ok(declaration, `missing source function: ${name}`);
  const definition = declaration.getText(source).replace(/^export (?:default )?/, "").replaceAll("import.meta.env", "buildEnv");
  const code = ts.transpileModule(definition, {
    fileName: path,
    compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  }).outputText;
  return new Function(...Object.keys(bindings), `${code}\nreturn ${name};`)(...Object.values(bindings));
}

function compileExactHookCallback(
  path: string, hook: "useEffect" | "useCallback", marker: string, bindings: Record<string, unknown>,
) {
  const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.ESNext, true);
  const callbacks: ts.ArrowFunction[] = [];
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === hook) {
      const callback = node.arguments[0];
      if (callback && ts.isArrowFunction(callback) && callback.getText(source).includes(marker)) {
        callbacks.push(callback);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.equal(callbacks.length, 1, `expected one callback for ${marker} in ${path}`);
  const code = ts.transpileModule(`const execute = ${callbacks[0].getText(source)};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return new Function(...Object.keys(bindings), `${code}\nreturn execute;`)(...Object.values(bindings));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((finish) => { resolve = finish; });
  return { promise, resolve };
}

function showManagedReturn() {
  window.location.search = new URLSearchParams({ [SPLIT_ROSTER_PAYMENT_REF_QUERY_KEY]: "managed-B" }).toString();
}

test("split payment confirmation survives a payment redirect and can be consumed", () => {
  const mock = installStorageMock();
  try {
    const createdAt = new Date().toISOString();
    assert.equal(savePendingSplitRosterPaymentConfirmation({
      gameId: "pay_game",
      paymentRef: " payment-ref-1 ",
      reservationId: "238df6f5-fec4-44dd-ad8c-39e98ade8366",
      operationType: "TRANSACTION",
      operationId: "transaction-1",
      bookingId: "booking-1",
      clientId: "client-1",
      createdAt,
    }), true);

    assert.deepEqual(getPendingSplitRosterPaymentConfirmation("payment-ref-1"), {
      gameId: "pay_game",
      paymentRef: "payment-ref-1",
      reservationId: "238df6f5-fec4-44dd-ad8c-39e98ade8366",
      operationType: "TRANSACTION",
      operationId: "transaction-1",
      bookingId: "booking-1",
      clientId: "client-1",
      createdAt,
    });

    removePendingSplitRosterPaymentConfirmation("payment-ref-1");
    assert.equal(getPendingSplitRosterPaymentConfirmation("payment-ref-1"), null);
  } finally {
    mock.restore();
  }
});

test("split payment confirmation retains pending identity after the prior 24-hour limit", () => {
  const mock = installStorageMock();
  try {
    savePendingSplitRosterPaymentConfirmation({
      gameId: "pay_game",
      paymentRef: "payment-ref-expired",
      reservationId: "238df6f5-fec4-44dd-ad8c-39e98ade8366",
      operationType: "SUBSCRIPTION_BOOKING",
      operationId: "booking-expired",
      bookingId: "booking-expired",
      clientId: "client-1",
      createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
    });

    const pending = getPendingSplitRosterPaymentConfirmation("payment-ref-expired");
    assert.equal(pending?.operationId, "booking-expired");
    assert.equal(pending?.reservationId, "238df6f5-fec4-44dd-ad8c-39e98ade8366");
  } finally {
    mock.restore();
  }
});

test("split payment confirmation fails closed when browser storage is blocked", () => {
  const previousWindow = globalThis.window;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      localStorage: {
        getItem: () => null,
        setItem: () => {
          throw new Error("blocked");
        },
      },
    },
  });
  try {
    assert.equal(savePendingSplitRosterPaymentConfirmation({
      gameId: "pay_game",
      paymentRef: "payment-ref-blocked",
      reservationId: "238df6f5-fec4-44dd-ad8c-39e98ade8366",
      operationType: "TRANSACTION",
      operationId: "transaction-blocked",
      bookingId: "booking-blocked",
      clientId: "client-1",
      createdAt: new Date().toISOString(),
    }), false);
  } finally {
    if (previousWindow === undefined) {
      delete (globalThis as typeof globalThis & { window?: unknown }).window;
    } else {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: previousWindow,
      });
    }
  }
});

test("the browser tuple is held independently of current actor, tenant, and managed origin", () => {
  const ref = "original-ref";
  const original = {
    paymentRef: ref,
    gameId: "game-original",
    reservationId: "reservation-original",
    operationId: "provider-operation-original",
    operationType: "TRANSACTION",
    bookingId: "booking-original",
    clientId: "actor-original",
    createdAt: "2020-01-01T00:00:00.000Z",
    tenantKey: "tenant-original",
    managedBaseUrl: "https://managed.invalid/original",
  };
  const originalContext = { clientId: original.clientId, tenantKey: original.tenantKey, managedBaseUrl: original.managedBaseUrl };
  for (const context of [
    originalContext,
    { ...originalContext, clientId: "actor-other" },
    { ...originalContext, tenantKey: "tenant-other" },
    { ...originalContext, managedBaseUrl: "https://other.invalid/original" },
    { ...originalContext, managedBaseUrl: "https://managed.invalid/other" },
  ]) {
    const search = new URLSearchParams({ [PAYMENT_REF_QUERY_KEY]: ref, ...context });
    const mock = installStorageMock(search.toString());
    try {
      const saved = JSON.stringify({ [ref]: original });
      mock.storage.set(STORAGE_KEY, saved);
      assert.equal(shouldHoldSplitRosterPaymentReturn(search), true, JSON.stringify(context));
      assert.deepEqual(getPendingSplitRosterPaymentConfirmation(ref), original);
      assert.equal(mock.storage.get(STORAGE_KEY), saved);
    } finally {
      mock.restore();
    }
  }
});

test("a managed return with no first ACK is held in an empty tab and stays outside generic recovery", () => {
  const ref = "original-with-lost-ack";
  const search = new URLSearchParams({ [PAYMENT_REF_QUERY_KEY]: "previous-create-ref", joinGame: "game-original" });
  setSplitRosterPaymentReturnRef(search, ref);
  assert.equal(search.get("joinGame"), "game-original");
  assert.equal(search.get(SPLIT_ROSTER_PAYMENT_REF_QUERY_KEY), ref);
  assert.equal(search.has(PAYMENT_REF_QUERY_KEY), false);
  const mock = installStorageMock(search.toString());
  try {
    assert.equal(getPendingSplitRosterPaymentConfirmation(ref), null);
    assert.equal(shouldHoldSplitRosterPaymentReturn(search), true);
    assert.equal(shouldHoldSplitRosterPaymentRef(ref), true);
    assert.equal(shouldHoldSplitRosterPaymentRef("ordinary-create-ref"), false);
    assert.equal(mock.storage.size, 0);
  } finally {
    mock.restore();
  }
});

test("old and incomplete rows stay held when no current confirmation tuple can be read", () => {
  const ref = "old-schema-ref";
  const search = new URLSearchParams({ [PAYMENT_REF_QUERY_KEY]: ref });
  const mock = installStorageMock(search.toString());
  try {
    const original = { gameId: "game-original", bookingId: "old-booking-ref" };
    const saved = JSON.stringify({ [ref]: original });
    mock.storage.set(STORAGE_KEY, saved);
    assert.equal(shouldHoldSplitRosterPaymentReturn(search), true);
    assert.equal(getPendingSplitRosterPaymentConfirmation(ref), null);
    assert.equal(mock.storage.get(STORAGE_KEY), saved);
    assert.equal(hasSavedSplitRosterPaymentRef(ref), true);
    assert.equal(savePendingSplitRosterPaymentConfirmation({
      paymentRef: ref,
      gameId: "game-next",
      reservationId: "reserve-next",
      operationType: "TRANSACTION",
      operationId: "operation-next",
      bookingId: "booking-next",
      clientId: null,
      createdAt: new Date().toISOString(),
    }), false);
    assert.equal(mock.storage.get(STORAGE_KEY), saved);
    assert.equal(shouldHoldSplitRosterPaymentReturn(new URLSearchParams({ [PAYMENT_REF_QUERY_KEY]: "ordinary-create-ref" })), false);
  } finally {
    mock.restore();
  }
});

test("forced recovery and a retained queue item for the managed return do not claim or enqueue", async () => {
  const ref = "original-ref";
  const mock = installStorageMock(new URLSearchParams({ [SPLIT_ROSTER_PAYMENT_REF_QUERY_KEY]: ref }).toString());
  try {
    const managedItem = { paymentRef: ref, nextAttemptTs: 0, createdAt: "2020" };
    const ordinaryItem = { ...managedItem, paymentRef: "ordinary-create-ref" };
    const claimQueueItems = compileExactFunction("src/utils/paymentSync.ts", "claimQueueItems", {
      readQueue: () => ({ [ref]: managedItem, [ordinaryItem.paymentRef]: ordinaryItem }),
      shouldHoldSplitRosterPaymentRef,
      shouldClaimPaymentSyncItem: () => true,
      claimedPaymentRefs: new Set<string>(),
    });
    assert.deepEqual(claimQueueItems(null, 2), [ordinaryItem]);
    const skipped = { processed: 0, pending: 1, resolved: [], failed: [] };
    const processQueue = compileExactFunction("src/utils/paymentSync.ts", "processPendingPaymentSyncQueueUnlocked", {
      toStringSafe: String,
      readCurrentGenericGamePaymentReturn,
      buildSkippedPaymentSyncResult: () => skipped,
    });
    assert.deepEqual(await processQueue({ forcePaymentRef: ref }), skipped);
    assert.equal(mock.storage.size, 0);
  } finally {
    mock.restore();
  }
});

test("the forced callback cannot change an exhausted ref or take a different pending item", async () => {
  const itemA = { paymentRef: "ordinary-A", nextAttemptTs: 0, createdAt: "2020", exhausted: true };
  const itemB = { paymentRef: "ordinary-background", nextAttemptTs: 0, createdAt: "2020", exhausted: false };
  const claim = compileExactFunction("src/utils/paymentSync.ts", "claimQueueItems", {
    readQueue: () => ({ [itemA.paymentRef]: itemA, [itemB.paymentRef]: itemB }),
    shouldHoldSplitRosterPaymentRef: () => false,
    shouldClaimPaymentSyncItem: (item: { exhausted: boolean }) => !item.exhausted,
    claimedPaymentRefs: new Set<string>(),
  });
  assert.deepEqual(claim(itemA.paymentRef, 1, ["booking-A"]), []);
  assert.deepEqual(claim(null, 1), [itemB]);
  const skipped = { processed: 0, pending: 1, resolved: [], failed: [] };
  const process = compileExactFunction("src/utils/paymentSync.ts", "processPendingPaymentSyncQueueUnlocked", {
    toStringSafe: String,
    readCurrentGenericGamePaymentReturn: () => new URL("https://cabinet.invalid/?phPaymentRef=ordinary-A"),
    readQueue: () => ({ [itemA.paymentRef]: itemA, [itemB.paymentRef]: itemB }),
    isPaymentSyncExhausted: (item: { exhausted: boolean }) => item.exhausted,
    buildSkippedPaymentSyncResult: () => skipped,
    enqueuePendingPaymentSync: () => assert.fail("exhausted item must not be rewritten"),
  });
  assert.deepEqual(await process({ forcePaymentRef: itemA.paymentRef, forceBookingIds: ["booking-A"] }), skipped);
});

test("generic recovery rechecks the context after lookup and exercise recovery and preserves dispatched originals", async () => {
  const ref = "ordinary-A";
  const scenarios = [
    { changeAt: "lookup", action: "other-managed", forced: true, posts: 0, resolved: 0, returned: 0 },
    { changeAt: "exercise", action: "other-managed", forced: true, posts: 0, resolved: 0, returned: 0 },
    { changeAt: "exercise", action: "other-ordinary", forced: true, posts: 0, resolved: 0, returned: 0 },
    { changeAt: "exercise", action: "other-managed", forced: false, posts: 0, resolved: 0, returned: 0 },
    { changeAt: "exercise", action: "same-ref-row", forced: true, posts: 0, resolved: 0, returned: 0 },
    { changeAt: "exercise", action: "unchanged", forced: true, posts: 1, resolved: 1, returned: 1 },
    { changeAt: "confirm", action: "other-managed", forced: true, posts: 1, resolved: 0, returned: 0 },
    { changeAt: "confirm", action: "same-ref-row", forced: true, posts: 1, resolved: 0, returned: 0 },
    { changeAt: "confirmReadback", action: "other-managed", forced: true, posts: 1, resolved: 0, returned: 0 },
    { changeAt: "concurrentReadback", action: "other-managed", forced: true, posts: 1, resolved: 0, returned: 0 },
  ];
  for (const scenario of scenarios) {
    const mock = installStorageMock(scenario.forced ? new URLSearchParams({ [PAYMENT_REF_QUERY_KEY]: ref }).toString() : "");
    try {
      const stepStarted = deferred<void>();
      const continueStep = deferred<void>();
      const item = { paymentRef: ref, bookingIds: ["booking-A"], attempts: 4 };
      const record = { id: "game-A", status: "PAYMENT_PENDING" };
      const terminal = { ...record, status: "PAID" };
      let lookups = 0;
      const posts: string[] = [];
      const resolved: string[] = [];
      const failures: string[] = [];
      const store = { [ref]: item };
      const claims = new Set([ref]);
      async function pause(step: string) {
        if (scenario.changeAt !== step) return;
        stepStarted.resolve();
        await continueStep.promise;
      }
      const processQueue = compileExactFunction("src/utils/paymentSync.ts", "processPendingPaymentSyncQueueUnlocked", {
        toStringSafe: (value: unknown) => value ?? null,
        readCurrentGenericGamePaymentReturn,
        shouldHoldSplitRosterPaymentRef,
        shouldHoldSplitRosterPaymentReturn,
        DEFAULT_MAX_BATCH: 4,
        parseBookingIds: (value: string[]) => value,
        enqueuePendingPaymentSync: () => {},
        claimQueueItems: () => [item],
        unique: (values: string[]) => [...new Set(values)],
        resolvePaymentSyncLookupMode: () => "combined",
        trackPaymentConfirmEvent: () => {},
        apiFetchPadelGameByPaymentRef: async () => {
          lookups += 1;
          if (lookups === 1) {
            await pause("lookup");
            return { data: record };
          }
          await pause(scenario.changeAt === "concurrentReadback" ? "concurrentReadback" : "confirmReadback");
          return { data: terminal };
        },
        isPaymentSyncRecordBoundToPaymentRef: () => true,
        isPersistedGamePaymentTerminal: (game: typeof record) => game.status === "PAID",
        isPersistedGamePaymentFailedTerminal: () => false,
        buildPendingPaidGameDraftFromRecord: () => ({ payload: { gameId: record.id, paymentRef: ref } }),
        getExistingBookingIdsFromPayload: () => ["booking-A"],
        buildConfirmPayload: (draft: { payload: unknown }) => draft.payload,
        collectPaymentSyncPayloadExerciseIds: () => [],
        recoverGameExerciseId: async () => {
          await pause("exercise");
          return scenario.action === "same-ref-row" && scenario.changeAt === "exercise"
            ? { ok: false, message: "Recovery unavailable" }
            : { ok: true, exerciseId: "exercise-A", source: "viva_bookings", bookingIds: ["booking-A"] };
        },
        attachPaymentSyncExerciseId: (payload: unknown) => payload,
        apiConfirmPadelGamePayment: async (payload: { paymentRef: string }) => {
          posts.push(payload.paymentRef);
          await pause("confirm");
          if (scenario.changeAt === "concurrentReadback") {
            return { data: null, error: { message: "Uncertain response" }, status: 503 };
          }
          return { data: terminal };
        },
        isConfirmedPaymentReadbackBound: (game: { id: string }, context: { paymentRef: string; gameId: string; bookingIds: string[] }) =>
          game.id === context.gameId && context.paymentRef === ref && context.bookingIds.join() === "booking-A",
        resolvePaymentSyncExpectedGameId: () => record.id,
        registerPendingPaymentSyncFailure: (ref: string) => failures.push(ref),
        markPendingPaymentSyncResolved: (ref: string) => { resolved.push(ref); delete store[ref]; },
        claimedPaymentRefs: claims,
        readQueue: () => store,
        isPaymentSyncExhausted: () => false,
      });
      const resultPromise = processQueue(scenario.forced ? { forcePaymentRef: ref, maxItems: 1 } : undefined);
      await stepStarted.promise;
      if (scenario.action === "other-managed") showManagedReturn();
      if (scenario.action === "other-ordinary") window.location.search = `?${PAYMENT_REF_QUERY_KEY}=ordinary-C`;
      if (scenario.action === "same-ref-row") mock.storage.set(STORAGE_KEY, JSON.stringify({ [ref]: null }));
      const before = window.location.href;
      continueStep.resolve();
      const result = await resultPromise;
      assert.deepEqual(posts, scenario.posts ? [ref] : []);
      assert.deepEqual(resolved, scenario.resolved ? [ref] : []);
      assert.equal(result.resolved.length, scenario.returned);
      assert.deepEqual(failures, []);
      assert.equal(result.pending, scenario.resolved ? 0 : 1);
      if (!scenario.resolved) assert.equal(store[ref].attempts, 4);
      assert.equal(claims.size, 0);
      assert.equal(window.location.href, before);
      assert.deepEqual(mock.historyChanges, []);
    } finally {
      mock.restore();
    }
  }
});

test("the mounted game roster abandons a late Viva result before deriving a legacy PATCH", async () => {
  const mock = installStorageMock();
  try {
    const viva = deferred<{ data: unknown }>();
    let responseReads = 0;
    const effect = compileExactHookCallback(
      "src/components/games/GamesPage.tsx", "useEffect", 'reason: "recent_paid_create"', {
        shouldHoldSplitRosterPaymentReturn,
        levelGameJoinEnabled: false,
        subscriptionUsageShadowEnabled: false,
        step: "chat",
        activeGameRecord: { id: "game-A" },
        isReadOnlySyntheticGame: false,
        detailsNeedsVivaRosterSync: true,
        updatingGameRoster: false,
        isDetailsSplitPaymentGame: true,
        detailsSourceParticipants: [],
        detailsLeaveEvents: [],
        resolveGameVivaExerciseId: () => "exercise-A",
        shouldSkipRecentSplitGameRosterSync: () => false,
        trackRosterSyncEvent: () => {},
        apiFetchTournamentParticipants: () => viva.promise,
        extractExerciseBookingRows: () => { responseReads += 1; return []; },
      },
    );
    const cleanup = effect();
    showManagedReturn();
    viva.resolve({ data: {} });
    await setImmediate();
    assert.equal(responseReads, 0);
    cleanup();
  } finally {
    mock.restore();
  }
});

test("manual recovery and standalone JOIN suppress effects when the read finishes on a managed return", async () => {
  const mock = installStorageMock();
  try {
    const awaitingViva = deferred<{ paid: boolean; paymentUrl: string }>();
    let recoveryWrites = 0;
    let redirects = 0;
    const manualRecovery = compileExactHookCallback(
      "src/components/games/GamesPage.tsx", "useCallback", "const paymentUrlToOpen =", {
        shouldHoldSplitRosterPaymentReturn,
        SPLIT_ROSTER_PAYMENT_HOLD_MESSAGE,
        retryingPayment: false,
        setRetryingPayment: () => {},
        setGameRecordError: () => {},
        resolveGamePaymentByVivaBookings: () => awaitingViva.promise,
        activeGameRecord: { id: "game-A" },
        gamePaymentUrl: null,
        gameSnapshot: null,
        apiUpdatePadelGameRecord: () => { recoveryWrites += 1; },
        navigateToExternalUrl: () => { redirects += 1; },
      },
    );
    const recovery = manualRecovery();
    showManagedReturn();
    awaitingViva.resolve({ paid: false, paymentUrl: "https://checkout.invalid/original" });
    await recovery;
    assert.equal(recoveryWrites, 0);
    assert.equal(redirects, 0);
    assert.deepEqual(mock.historyChanges, []);

    window.location.search = "";
    const awaitingGame = deferred<{ data: { id: string } }>();
    const join = compileExactHookCallback(
      "src/components/games/GameJoinPage.tsx", "useCallback", "const stopForSplitReturn =", {
        subscriptionUsageShadowEnabled: false,
        game: { id: "game-A" },
        profile: { phone: "fixture-actor" },
        shouldHoldSplitRosterPaymentReturn,
        SPLIT_ROSTER_PAYMENT_HOLD_MESSAGE,
        setSubmitting: () => {},
        setDecisionError: () => {},
        normalizePhone: String,
        apiFetchPadelGameRecord: () => awaitingGame.promise,
        apiCommandPadelGameRoster: () => assert.fail("stale JOIN_GAME"),
        apiCreatePadelSplitParticipantPayment: () => assert.fail("stale checkout"),
      },
    );
    const pendingJoin = join("join");
    showManagedReturn();
    awaitingGame.resolve({ data: { id: "game-A" } });
    await pendingJoin;
    assert.equal(mock.storage.size, 0);
  } finally {
    mock.restore();
  }
});

test("a HOLD after the initiating checkout dispatch stops subsequent poll and transport attempts", async () => {
  const mock = installStorageMock();
  try {
    const calls: string[] = [];
    const request = compileExactFunction("src/utils/apiClient.ts", "requestPadelSplitJoinWithPendingPoll", {
      requestPadelSplitPayment: async (split: { operationId: string }) => {
        calls.push(split.operationId);
        return { data: { pending: true }, status: 202 };
      },
      resolvePadelSplitPendingError: (payload: { pending?: boolean }) => payload.pending,
    });
    const result = await request(
      { operationId: "original-op", path: "/synthetic-split" }, "https://checkout.invalid/",
      { paymentMode: "subscription" }, {
        delaysMs: [1, 2],
        wait: async () => { showManagedReturn(); },
        sessionStillCurrent: () => !shouldHoldSplitRosterPaymentReturn(),
      },
    );
    assert.deepEqual(calls, ["original-op"]);
    assert.equal(result.status, 202);

    const raw = compileExactFunction("src/utils/apiClient.ts", "rawRequest", { API_BASE: "https://checkout.invalid/" });
    const stopped = await raw("/synthetic-community", {
      method: "POST",
      canStartRequest: () => !shouldHoldSplitRosterPaymentReturn(),
    });
    assert.equal(stopped.status, 499);
  } finally {
    mock.restore();
  }
});

test("community publication stops new posts on HOLD and preserves an already accepted original receipt", async () => {
  const mock = installStorageMock();
  try {
    for (const alreadyDispatched of [false, true]) {
      window.location.search = "";
      const feedStarted = deferred<void>();
      const committedPost = deferred<{ data: { id: string } }>();
      const actorRead = deferred<{ id: string }>();
      const events: string[] = [];
      const held = () => !shouldHoldSplitRosterPaymentReturn();
      const single = compileExactFunction("src/utils/gameCommunityAutopublish.ts", "syncSingleGameCommunityAutopublish", {
        isRecordObject: (value: unknown) => Boolean(value),
        getCommunityAutopublishPayload: () => ({}),
        extractCommunityAutopublishSelectionState: () => ({ selectedCommunityIds: ["one", "two"] }),
        extractCommunityAutopublishPostsMap: () => ({}),
        extractCommunityAutopublishSavedCommunities: () => [],
        getCommunityName: String,
        extractGameCustomTitle: () => null,
        buildCommunityGamePostBody: () => "synthetic",
        buildCommunityGamePreviewLabel: () => "synthetic",
        buildCommunityAutopublishMetadataFields: (payload: unknown) => ({ publication: payload }),
        apiCreateCommunityFeedPost: (communityId: string) => {
          events.push(`post ${communityId}`);
          feedStarted.resolve();
          return committedPost.promise;
        },
        apiUpdatePadelGameRecord: (gameId: string, patch: { metadata: { publication: { posts: unknown } } }) => {
          events.push(`receipt ${gameId}`);
          assert.deepEqual(patch.metadata.publication.posts, { one: "original-post" });
        },
      });
      if (alreadyDispatched) {
        const run = single({ id: "game-A", metadata: {} }, { id: "actor-A" }, new Map(), held);
        await feedStarted.promise;
        showManagedReturn();
        committedPost.resolve({ data: { id: "original-post" } });
        await run;
      assert.deepEqual(events, ["post one"]);
      } else {
        const run = compileExactFunction("src/utils/gameCommunityAutopublish.ts", "syncGamesCommunityAutopublish", {
          shouldHoldSplitRosterPaymentReturn,
          shouldAutopublishGame: () => true,
          inFlightAutopublishGameIds: new Set<string>(),
          resolveCommunityActor: () => actorRead.promise,
          syncSingleGameCommunityAutopublish: single,
          apiFetchCommunities: () => assert.fail("stale publication target lookup"),
        });
        const pending = run([{ id: "game-A", metadata: {} }]);
        showManagedReturn();
        actorRead.resolve({ id: "actor-A" });
        await pending;
        assert.deepEqual(events, []);
      }
    }
  } finally {
    mock.restore();
  }
});

test("the two browser consumers retain only inline confirmation and exclude held returns before writes", () => {
  const games = readFileSync("src/components/games/GamesPage.tsx", "utf8");
  const invite = readFileSync("src/components/games/GameJoinPage.tsx", "utf8");
  const app = readFileSync("src/MyApp.tsx", "utf8");
  for (const source of [games, invite]) {
    assert.equal(source.match(/await apiConfirmPadelGameRosterPayment\(/g)?.length, 1);
    assert.match(source, /if \(isPaidWithoutRedirect\)\s*\{\s*const confirmation = await apiConfirmPadelGameRosterPayment\(/);
    assert.match(source, /shouldHoldSplitRosterPaymentReturn\([^]*?\)\)\s*\{[^}]*?return;/);
  }
  assert.match(games, /shouldHoldSplitRosterPaymentReturn\(url.searchParams\)\)\s*\{[^}]*?return;[^]*?enqueuePendingPaymentSync\(paymentRef, bookingIdsFromUrl/);
  assert.match(games, /shouldHoldSplitRosterPaymentReturn\(new URLSearchParams\(window.location.search\)\)\)[^]*?return;[^]*?apiCommandPadelGameRoster\(gameRecordId, "JOIN_GAME"/);
  assert.match(invite, /LEGACY_ROSTER_BRIDGE_ENABLED \|\| shouldHoldSplitRosterPaymentRef\(paymentRef\)\)[^]*?return;[^]*?const freshRecordResult/);
  assert.match(app, /shouldHoldSplitRosterPaymentReturn\(search\)\) return;[^]*?processPendingPaymentSyncQueue\(\{/);
  assert.match(games, /apiConfirmPadelGameRosterPayment\(\s*gameRecordId, pendingConfirmation, managedGameLevelBaseUrl \?\? undefined,\s*\)/);
});

test("the exact cabinet and Games callback bodies hold the original ref before a writer or cleanup", async () => {
  const notices: string[] = [];
  const bindings = {
    PAYMENT_REF_QUERY_KEY,
    subscriptionUsageShadowEnabled: false,
    view: "cabinet",
    autoOpenFromPaymentHandled: false,
    shouldHoldSplitRosterPaymentReturn,
    SPLIT_ROSTER_PAYMENT_HOLD_MESSAGE,
    setGameRecordError: (message: string) => notices.push(message),
    setRestoringPaidGame: (value: boolean) => assert.equal(value, false),
    setDecisionError: (message: string) => notices.push(message),
    setAutoOpenFromPaymentHandled: (value: boolean) => assert.equal(value, true),
    LEGACY_ROSTER_BRIDGE_ENABLED: false,
    shouldHoldSplitRosterPaymentRef,
    game: { id: "game-original" },
    profile: { id: "actor-current" },
    isSplitPaymentGame: () => true,
  };
  const gamesCallback = compileExactHookCallback(
    "src/components/games/GamesPage.tsx", "useEffect", "extractBookingIdsFromUrl(url)", bindings,
  );
  const cabinetCallback = compileExactHookCallback(
    "src/MyApp.tsx", "useEffect", 'source: "app_payment_callback"', bindings,
  );
  const standaloneCallback = compileExactHookCallback(
    "src/components/games/GameJoinPage.tsx", "useCallback", "setConfirmingSplitPaymentRef(paymentRef)", bindings,
  );
  const ref = "original-managed-ref";
  for (const [param, savedRow] of [
    [SPLIT_ROSTER_PAYMENT_REF_QUERY_KEY, null],
    [PAYMENT_REF_QUERY_KEY, JSON.stringify({ [ref]: { bookingId: "old-booking-ref" } })],
  ] as const) {
    const mock = installStorageMock(new URLSearchParams({ [param]: ref }).toString());
    try {
      if (savedRow) mock.storage.set(STORAGE_KEY, savedRow);
      const initialUrl = window.location.href;
      gamesCallback();
      cabinetCallback();
      await standaloneCallback(ref);
      assert.equal(window.location.href, initialUrl);
      assert.equal(mock.storage.get(STORAGE_KEY) ?? null, savedRow);
    } finally {
      mock.restore();
    }
  }
  assert.deepEqual(notices, Array(4).fill(SPLIT_ROSTER_PAYMENT_HOLD_MESSAGE));
});

test("recognized returns reach the read-only UI without mounting cabinet or writable game details", () => {
  const mock = installStorageMock(new URLSearchParams({
    [SPLIT_ROSTER_PAYMENT_REF_QUERY_KEY]: "original-managed-ref",
    joinGame: "game-original",
    openGameId: "game-original",
    splitJoin: "paid",
  }).toString());
  try {
    const bindings = {
      React: {
        createElement: (type: unknown, props: unknown, content: unknown) => ({ type, props, content }),
      },
      shouldHoldSplitRosterPaymentReturn,
      SPLIT_ROSTER_PAYMENT_HOLD_MESSAGE,
      LEGACY_ROSTER_BRIDGE_ENABLED: false,
      SPLIT_JOIN_QUERY_KEY: "splitJoin",
      PAYMENT_REF_QUERY_KEY,
    };
    for (const [path, name] of [
      ["src/MyApp.tsx", "App"],
      ["src/components/games/GamesPage.tsx", "GamesPage"],
      ["src/components/games/GameJoinPage.tsx", "GameJoinPage"],
    ]) {
      const render = compileExactFunction(path, name, bindings);
      const result = render({ gameId: "game-original", openGameId: "game-original" });
      assert.equal(result.type, "div", path);
      assert.equal(result.props.role, "status", path);
      assert.equal(result.content, SPLIT_ROSTER_PAYMENT_HOLD_MESSAGE, path);
    }
    assert.equal(mock.storage.size, 0);
  } finally {
    mock.restore();
  }
});

test("the Tilda Games entry holds a legacy paid SPLIT return without storage only in bridge mode", async () => {
  const reference = "original-split";
  const search = new URLSearchParams({
    joinGame: "game-original",
    [SPLIT_JOIN_QUERY_KEY]: "paid",
    [PAYMENT_REF_QUERY_KEY]: reference,
  });
  const mock = installStorageMock(search.toString());
  try {
    const tilda = readFileSync("docs/tilda-game-join.html", "utf8");
    const overlay = readFileSync("src/games.tsx", "utf8");
    assert.match(tilda, /url\.searchParams\.get\("joinGame"\)/);
    assert.match(tilda, /window\.LKWidgetGames\.mount\(\{[^]*?data: data/);
    const widgetSource = ts.createSourceFile("src/games.tsx", overlay, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TSX);
    assert.ok(widgetSource.statements.some((statement) => ts.isImportDeclaration(statement)
      && statement.importClause?.name?.text === "GamesPage"
      && ts.isStringLiteral(statement.moduleSpecifier)
      && statement.moduleSpecifier.text === "./components/games/GamesPage"));

    const policyFile = "src/utils/splitRosterPaymentConfirmation.ts";
    const flagSource = readFileSync("src/consts/legacyRosterBridge.ts", "utf8")
      .replace("export const", "const").replaceAll("import.meta.env", "buildEnv");
    const readConfiguredFlag = new Function("buildEnv", `${flagSource}\nreturn LEGACY_ROSTER_BRIDGE_ENABLED;`);
    const React = {
      Fragment: Symbol("Fragment"),
      createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    };
    const GamesPageContent = () => null;
    for (const setting of ["true", "false"]) {
      const LEGACY_ROSTER_BRIDGE_ENABLED = readConfiguredFlag({ VITE_LEGACY_ROSTER_BRIDGE_ENABLED: setting });
      const readLegacySplitJoinReturnRef = compileExactFunction(policyFile, "readLegacySplitJoinReturnRef", {
        LEGACY_ROSTER_BRIDGE_ENABLED,
        SPLIT_JOIN_QUERY_KEY,
        PAYMENT_REF_QUERY_KEY,
      });
      const policyBindings = {
        readLegacySplitJoinReturnRef,
        hasSavedSplitRosterPaymentRef,
        PAYMENT_REF_QUERY_KEY,
        SPLIT_ROSTER_PAYMENT_REF_QUERY_KEY,
      };
      const holdReturn = compileExactFunction(policyFile, "shouldHoldSplitRosterPaymentReturn", policyBindings);
      const holdRef = compileExactFunction(policyFile, "shouldHoldSplitRosterPaymentRef", policyBindings);
      const readOrdinary = compileExactFunction(policyFile, "readCurrentGenericGamePaymentReturn", {
        shouldHoldSplitRosterPaymentReturn: holdReturn,
        PAYMENT_REF_QUERY_KEY,
      });
      const render = compileExactFunction("src/components/games/GamesPage.tsx", "GamesPage", {
        React,
        GamesPageContent,
        shouldHoldSplitRosterPaymentReturn: holdReturn,
        SPLIT_ROSTER_PAYMENT_HOLD_MESSAGE,
      });
      const renderWidget = compileExactFunction("src/games.tsx", "GamesContent", {
        React,
        GamesPage: render,
        readPublicGameInvitationId,
        PUBLIC_INVITE_PATH: "/game_join",
        useAuth: () => ({ isAuthenticated: true, isRestoringSession: false }),
        useState: () => [true, () => {}],
        useRef: () => ({ current: 0 }),
        useMemo: (compute: () => unknown) => compute(),
        useCallback: (callback: unknown) => callback,
        useEffect: () => {},
        isPublicFindRoute: () => false,
      });
      assert.equal(holdReturn(), LEGACY_ROSTER_BRIDGE_ENABLED);
      assert.equal(holdRef(reference), LEGACY_ROSTER_BRIDGE_ENABLED);
      assert.equal(Boolean(readOrdinary(reference)), !LEGACY_ROSTER_BRIDGE_ENABLED);
      const widget = renderWidget({ data: { joinGameId: "game-original" } });
      const gamesPage = widget.children[1];
      assert.equal(gamesPage.type, render);
      assert.equal(gamesPage.props.openGameId, "game-original");
      assert.equal(gamesPage.props.openGameInvitationId, null);
      const rendered = gamesPage.type(gamesPage.props);
      assert.equal(rendered.type, LEGACY_ROSTER_BRIDGE_ENABLED ? "div" : GamesPageContent);
      if (LEGACY_ROSTER_BRIDGE_ENABLED) {
        assert.deepEqual(rendered.children, [SPLIT_ROSTER_PAYMENT_HOLD_MESSAGE]);
        const skipped = { processed: 0, pending: 1, resolved: [], failed: [] };
        const resumeQueue = compileExactFunction("src/utils/paymentSync.ts", "processPendingPaymentSyncQueueUnlocked", {
          toStringSafe: String,
          readCurrentGenericGamePaymentReturn: readOrdinary,
          buildSkippedPaymentSyncResult: () => skipped,
          enqueuePendingPaymentSync: () => assert.fail("legacy managed return reached enqueue"),
        });
        assert.deepEqual(await resumeQueue({ forcePaymentRef: reference }), skipped);
      }

      const ordinary = new URLSearchParams({ [PAYMENT_REF_QUERY_KEY]: "ordinary-unrelated" });
      assert.equal(holdReturn(ordinary), false);
      const incomplete = new URLSearchParams({ [SPLIT_JOIN_QUERY_KEY]: "paid" });
      assert.equal(holdReturn(incomplete), false);
      const failReturn = new URLSearchParams({
        [SPLIT_JOIN_QUERY_KEY]: "failed",
        [PAYMENT_REF_QUERY_KEY]: "ordinary-unrelated",
      });
      assert.equal(holdReturn(failReturn), false);

      const callbackUrl = window.location.href;
      window.location.href = "https://cabinet.invalid/game_join?joinGame=game-original&invitationId=invite-ref";
      try {
        const invite = renderWidget({ data: { joinGameId: "game-original" } });
        assert.equal(invite.children[1].props.openGameInvitationId, "invite-ref");
        const other = renderWidget({ data: { joinGameId: "other-game" } });
        assert.equal(other.children[1].props.openGameInvitationId, null);
      } finally {
        window.location.href = callbackUrl;
      }
    }
    assert.equal(mock.storage.size, 0);
    assert.deepEqual(mock.historyChanges, []);
  } finally {
    mock.restore();
  }
});

test("a stale ordinary callback completion cannot clear a newly held ref or a newer return", async () => {
  const ref = "ordinary-ref";
  for (const change of ["registered", "replaced", "unchanged"]) {
    const mock = installStorageMock(new URLSearchParams({ [PAYMENT_REF_QUERY_KEY]: ref }).toString());
    try {
      let finish: (result: { resolved: never[] }) => void = () => assert.fail("queue was not started");
      let publications = 0;
      const callback = compileExactHookCallback("src/MyApp.tsx", "useEffect", 'source: "app_payment_callback"', {
        PAYMENT_REF_QUERY_KEY,
        readCurrentGenericGamePaymentReturn,
        shouldHoldSplitRosterPaymentReturn,
        view: "cabinet",
        autoOpenFromPaymentHandled: false,
        setAutoOpenFromPaymentHandled: () => {},
        notifyGamesUpdated: () => {},
        syncGamesCommunityAutopublish: async () => { publications += 1; },
        processPendingPaymentSyncQueue: () => new Promise((resolve) => { finish = resolve; }),
      });
      callback();
      if (change === "registered") mock.storage.set(STORAGE_KEY, JSON.stringify({ [ref]: null }));
      if (change === "replaced") window.location.search = `?${PAYMENT_REF_QUERY_KEY}=next-ref`;
      finish({ resolved: [] });
      await setImmediate();
      assert.deepEqual(mock.historyChanges, change === "unchanged" ? ["/"] : []);
      assert.equal(publications, change === "unchanged" ? 1 : 0);
    } finally {
      mock.restore();
    }
  }
});

test("stored bridge checkout URLs and projected pending links cannot re-enter payment", () => {
  const games = readFileSync("src/components/games/GamesPage.tsx", "utf8");
  const invite = readFileSync("src/components/games/GameJoinPage.tsx", "utf8");
  for (const source of [games, invite]) {
    assert.match(source, /if \(paymentResult.data.checkoutStored\) \{[^]*?if \(LEGACY_ROSTER_BRIDGE_ENABLED(?: \|\| !canContinueSplitJoin\(\))?\)[^]*?SPLIT_ROSTER_PAYMENT_HOLD_MESSAGE\);\s*return;/);
    assert.match(source, /if \(LEGACY_ROSTER_BRIDGE_ENABLED && (?:pendingPaymentStatus|existingPaymentStatus) === "PAYMENT_PENDING"\) \{[^}]*?return;/);
  }
  assert.match(games, /LEGACY_ROSTER_BRIDGE_ENABLED \? \(\s*<div className="game-empty" role="status">\{SPLIT_ROSTER_PAYMENT_HOLD_MESSAGE\}<\/div>[^]*?navigateToExternalUrl\(detailsCurrentUserPendingSplitPaymentPaymentUrl\)/);
});

test("an inline original confirmation uses the provider tuple and the pinned managed endpoint once", async () => {
  const calls: Array<{ path: string, options: { method: string, auth: boolean, baseUrl: string, redirect: string, body: string, headers: Record<string, string> } }> = [];
  const confirm = compileExactFunction("src/utils/apiClient.ts", "apiConfirmPadelGameRosterPayment", {
    request: async (path: string, options: (typeof calls)[number]["options"]) => {
      calls.push({ path, options });
      return { data: { acknowledged: true }, status: 201 };
    },
    parsePadelGameRosterCommandResult: (response: unknown) => response,
  });
  const original = {
    reservationId: "reservation-original",
    operationType: "TRANSACTION",
    operationId: "provider-operation-original",
    bookingId: "booking-original",
    clientId: "actor-original",
  };
  const baseUrl = "https://managed.invalid/pinned";
  assert.deepEqual(await confirm("game-original", original, baseUrl), { data: { acknowledged: true }, status: 201 });
  assert.equal(calls.length, 1);
  const [call] = calls;
  assert.equal(call.path, "/lk/games/game-original/roster-payment-confirm");
  assert.equal(call.options.method, "POST");
  assert.equal(call.options.auth, true);
  assert.equal(call.options.baseUrl, baseUrl);
  assert.equal(call.options.redirect, "error");
  assert.equal(call.options.headers["Idempotency-Key"], "legacy-roster-payment:reservation-original");
  assert.deepEqual(JSON.parse(call.options.body), original);
});

test("SPLIT JOIN STOP reads the exact original on the initiating base without another POST", async () => {
  const operationId = "fixture-original-operation";
  const stoppedCode = "SPLIT_JOIN_ORIGINAL_READBACK_REQUIRED";
  const baseUrl = "https://checkout.invalid";
  const requests: string[] = [];
  let auth = "fixture-session";
  let returnOperation = operationId;
  let switchSessionBeforeResponse = false;
  let postStatus = 503;
  let postCode = stoppedCode;
  const isRecord = (value: unknown) => value !== null && typeof value === "object" && !Array.isArray(value);
  const readOriginal = compileExactFunction("src/utils/apiClient.ts", "readOriginalStoppedPadelSplitJoin", {
    isRecord,
    runWithAbortTimeout: async (_ms: number, call: (signal: AbortSignal) => Promise<unknown>) => call(
      new AbortController().signal,
    ),
    rawRequest: async (path: string, options: {
      method: string; baseUrl: string; auth: boolean; redirect: string; cache: string; canStartRequest: () => boolean;
      headers: { Authorization: string };
    }) => {
      requests.push(options.method);
      assert.equal(path, "/lk/games/fixture-game/split/join-result?operationId=fixture-original-operation");
      assert.equal(options.baseUrl, baseUrl);
      assert.equal(options.auth, true);
      assert.equal(options.headers.Authorization, "Bearer fixture-session");
      assert.equal(options.redirect, "error");
      assert.equal(options.cache, "no-store");
      assert.equal(options.canStartRequest(), true);
      if (switchSessionBeforeResponse) auth = "interleaved-session";
      return { data: { state: "ORIGINAL_FOUND", operationId: returnOperation, reservationState: "ACTIVE" }, status: 200 };
    },
  });
  const create = compileExactFunction("src/utils/apiClient.ts", "apiCreatePadelSplitParticipantPayment", {
    isRecord,
    getServ2Origin: () => baseUrl,
    readAuthToken: () => auth,
    buildPadelSplitRequest: () => ({ path: "/lk/games/fixture-game/split/join", operationId, options: {} }),
    requestPadelSplitJoinWithPendingPoll: async () => {
      requests.push("POST");
      return { data: null, error: { status: postStatus, raw: { code: postCode } }, status: postStatus };
    },
    readOriginalStoppedPadelSplitJoin: readOriginal,
    getSubscriptionRejoinTracker: () => assert.fail("STOP cannot change or release the original operation"),
    markPadelSplitDecisionSettled: () => assert.fail("a readback is not a new successful booking"),
  });
  const params = {
    exerciseId: "fixture-exercise", studioId: "fixture-studio", clientPhone: "000",
    paymentRef: "fixture-pay", paymentMode: "subscription",
  };
  const confirmed = await create("fixture-game", params);
  assert.deepEqual(requests.splice(0), ["POST", "GET"]);
  assert.equal(confirmed.data, null);
  assert.equal(confirmed.status, 503);
  assert.match(confirmed.error.message, /Исходная заявка найдена/);
  assert.equal(confirmed.error.raw.reservationState, "ACTIVE");

  returnOperation = "other-fixture-operation";
  const mismatch = await create("fixture-game", params, baseUrl);
  assert.deepEqual(requests.splice(0), ["POST", "GET"]);
  assert.equal(mismatch.data, null);
  assert.match(mismatch.error.message, /пока не подтверждён/);

  returnOperation = operationId;
  switchSessionBeforeResponse = true;
  const interleaved = await create("fixture-game", params, baseUrl);
  assert.deepEqual(requests.splice(0), ["POST", "GET"]);
  assert.equal(interleaved.data, null);
  assert.match(interleaved.error.message, /пока не подтверждён/);

  const suppressed = await create("fixture-game", params, baseUrl, () => false);
  assert.deepEqual(requests.splice(0), ["POST"]);
  assert.match(suppressed.error.message, /пока не подтверждён/);

  postCode = "OTHER_UNAVAILABLE";
  const ordinaryFailure = await create("fixture-game", { ...params, paymentMode: "one_time" });
  assert.equal(ordinaryFailure.error.raw.code, "OTHER_UNAVAILABLE");
  assert.deepEqual(requests.splice(0), ["POST"]);

  postStatus = 409;
  postCode = stoppedCode;
  const otherStatus = await create("fixture-game", { ...params, paymentMode: "one_time" });
  assert.equal(otherStatus.status, 409);
  assert.deepEqual(requests.splice(0), ["POST"]);
});

test("SPLIT JOIN STOP presentation preserves the readback message and suppresses retry advice", async () => {
  const { resolveSubscriptionDecisionPresentation } = await import("../../src/utils/subscriptionDecisionUi.ts");
  const message = "Исходная заявка найдена. Запись приостановлена.";
  const result = resolveSubscriptionDecisionPresentation({
    action: "JOIN_GAME",
    requestedPaymentMode: "subscription",
    error: { status: 503, message, raw: { code: "SPLIT_JOIN_ORIGINAL_READBACK_REQUIRED" } },
  });
  assert.equal(result.kind, "ACTION_UNAVAILABLE");
  assert.equal(result.message, message);
  assert.equal(result.retryable, false);
  assert.equal(result.continueWithoutSubscription, false);
});
