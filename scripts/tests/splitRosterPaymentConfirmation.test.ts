import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import ts from "typescript";
import {
  getPendingSplitRosterPaymentConfirmation,
  PAYMENT_REF_QUERY_KEY,
  readCurrentGenericGamePaymentReturn,
  removePendingSplitRosterPaymentConfirmation,
  savePendingSplitRosterPaymentConfirmation,
  setSplitRosterPaymentReturnRef,
  shouldHoldSplitRosterPaymentRef,
  shouldHoldSplitRosterPaymentReturn,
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
      shouldHoldSplitRosterPaymentRef,
      buildSkippedPaymentSyncResult: () => skipped,
    });
    assert.deepEqual(await processQueue({ forcePaymentRef: ref }), skipped);
    assert.equal(mock.storage.size, 0);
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
    assert.match(source, /if \(paymentResult.data.checkoutStored\) \{[^]*?if \(LEGACY_ROSTER_BRIDGE_ENABLED\)[^]*?SPLIT_ROSTER_PAYMENT_HOLD_MESSAGE\);\s*return;/);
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
