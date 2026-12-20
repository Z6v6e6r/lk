import { isKidsAcademyTraining, isPiterKidsAcademyTraining } from "../../src/utils/kidsTrainingSubscriptions.ts";
import { oneTimeTournamentDirection } from "../../src/utils/tournamentSubscriptionDiscount.ts";
import { isSpanishTrainingExercise } from "../../src/utils/spanishTrainingExclusion.ts";
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import ts from "typescript";
import { isTrialGroupTraining } from "../../src/utils/trialGroupTraining.ts";
import { isResidentDayTournament } from "../../src/utils/tournamentPricingPreview.ts";
import {
  hasExactResidentDayProduct,
  isExactResidentDayTournament,
  matchesResidentDayConfirmation,
  normalizeResidentDayQuote,
} from "../../src/utils/tournamentResidentDay.ts";
import { selectTournamentVivaOwnBooking } from "../../src/utils/tournamentVivaBookingIdentity.ts";

import {
  isSubscriptionBookingPending,
  pollSubscriptionBookingConfirmation,
} from "../../src/utils/subscriptionBookingConfirmation.ts";

type GatewayResult = {
  data: unknown | null;
  error: { status: number; message: string } | null;
  status: number | null;
};

function loadCheckoutFunction(name: string, dependencies: Record<string, unknown>) {
  dependencies = { isExactResidentDayTournament, hasExactResidentDayProduct, matchesResidentDayConfirmation, normalizeResidentDayQuote, isPiterKidsAcademyTraining, isKidsAcademyTraining, oneTimeTournamentDirection, isResidentDayTournament, isSpanishTrainingExercise, isTrialGroupTraining, TRIAL_GROUP_CHECKOUT_ENABLED: false, ...dependencies };
  const source = ts.createSourceFile("tournamentSignupApi.ts",
    fs.readFileSync("src/utils/tournamentSignupApi.ts", "utf8"), ts.ScriptTarget.Latest, true);
  const declaration = source.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === name);
  const interlock = source.statements.find((node) => ts.isVariableStatement(node)
    && node.declarationList.declarations.some((item) => item.name.getText(source) === "LK1_MONEY_DISCOUNT_CHECKOUT_ENABLED"));
  assert.ok(declaration);
  assert.ok(interlock);
  const reads = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === "startVivaCheckoutReads");
  assert.ok(reads);
  const compiled = ts.transpileModule(`${reads.getText(source).replace(/^export /, "")}\n${interlock.getText(source)}\n${declaration.getText(source).replace(/^export\s+/, "")}`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;
  return new Function(...Object.keys(dependencies), `${compiled}; return ${name};`)(...Object.values(dependencies));
}

test("raw-backend rollout interlock neither adds money-only GT/T candidates nor replaces visit products", async () => {
  for (const category of ["group_training", "tournament"]) {
    for (const hasVisitProduct of [false, true]) {
      const visit = { id: "fixture:owned-hub", source: "client-subscription", visitsTotal: 1 };
      const available = hasVisitProduct ? [visit] : [];
      const exercise = { id: "fixture:exercise", availableClientSubscriptions: available };
      const requests: string[] = [];
      let ownedSubscriptionReads = 0;
      let candidateCollections = 0;
      const checkout = loadCheckoutFunction("apiFetchTournamentVivaCheckout", {
        TENANT_KEY: "fixture",
        request: async (url: string, options: { method: string }) => {
          assert.equal(options.method, "GET");
          requests.push(url);
          return { data: url.endsWith("/profile") ? { id: "fixture:actor" }
            : url.includes("/exercises/") ? exercise : [], error: null, status: 200 };
        },
        isRecord: (value: unknown) => value !== null && typeof value === "object",
        pickNestedRecord: () => null,
        pickString: () => null,
        resolveTournamentCustomPricing: () => null,
        pickFirstArray: (value: Record<string, unknown>, keys: string[]) => value[keys[0]] || [],
        normalizeVivaProducts: (value: unknown) => value,
        filterClientSubscriptionsForExercise: (value: unknown) => value,
        extractItems: (value: unknown) => value,
        resolveSubscriptionCategoryDailyLimitCategoryFromEvent: () => category,
        apiFetchSubscriptions: async () => { ownedSubscriptionReads += 1; return { data: [{}], error: null }; },
        collectLk1MoneyDiscountCandidates: () => {
          candidateCollections += 1;
          return [{ ...visit, lk1MoneyDiscountCandidate: true, visitsTotal: null }];
        },
        resolveClientSubscriptionProductNames: async (value: unknown) => value,
      });
      const result = await checkout(exercise.id);
      assert.equal(result.error, null);
      assert.deepEqual(result.data.clientSubscriptions, available);
      assert.deepEqual(result.data.purchasedProducts, available);
      assert.deepEqual(exercise.availableClientSubscriptions, available);
      assert.equal(ownedSubscriptionReads, 0);
      assert.equal(candidateCollections, 0);
      assert.equal(requests.length, 4, "only the existing read-only checkout requests remain");
    }
  }
});

test("Resident Day quote checks ownership through CUP without exposing the subscription ID in the URI", async () => {
  let token = "current";
  const quote = loadCheckoutFunction("apiFetchResidentDayQuote", {
    readAuthToken: () => token,
    buildTournamentApiRequestOptions: () => ({ baseUrl: "https://cup.example/api" }),
    phabHeaders: () => ({}),
    request: async (url: string, options: { method: string; auth: boolean; retries: number; body: string }) => {
      assert.equal(url, "/tournaments/exercise/residency-7291/quote");
      assert.equal(options.method, "POST");
      assert.equal(options.auth, true);
      assert.equal(options.retries, 0);
      assert.deepEqual(JSON.parse(options.body), { clientSubscriptionId: "private-instance" });
      if (token === "changing") token = "new-session";
      return { data: { state: "READY", amountMinor: 79000, included: false }, error: null, status: 201 };
    },
  });
  assert.deepEqual(await quote("exercise", "private-instance"), { state: "READY", amountMinor: 79000, included: false });
  token = "changing";
  assert.deepEqual(await quote("exercise", "private-instance"), { state: "PENDING_CONFIRMATION" });
});

test("a stale Resident Day price stops after one attempt and a paid replay opens no new payment", async () => {
  const exercise = { id: "exercise", direction: { id: 7291 }, type: { id: 839 } };
  const isRecord = (value: unknown) => value !== null && typeof value === "object";
  const normalize = loadCheckoutFunction("normalizeConfirmedSubscriptionBookingPayment", {});
  const amounts: number[] = [];
  const book = loadCheckoutFunction("apiCreateTournamentVivaBookingFromSubscription", {
    isRecord,
    normalizeConfirmedSubscriptionBookingPayment: normalize,
    pickSubscriptionLookupId: () => "instance",
    resolveSubscriptionCategoryDailyLimitDateFromEvent: () => null,
    resolveSubscriptionCategoryDailyLimitCategoryFromEvent: () => null,
    getTournamentSubscriptionRejoinTracker: () => ({ resolve: () => "operation", rememberReleased: () => {} }),
    getServ2Origin: () => "https://gateway.example",
    pickString: (row: Record<string, string>, keys: string[]) => row[keys[0]] ?? null,
    request: async (url: string, options: { body: string }) => {
      assert.equal(url, "/lk/subscription-bookings?operationId=operation");
      const { expectedResidency7291AmountMinor } = JSON.parse(options.body);
      amounts.push(expectedResidency7291AmountMinor);
      if (expectedResidency7291AmountMinor === 0) {
        return { data: null, error: { status: 409, raw: { code: "RESIDENCY_7291_QUOTE_CHANGED" } }, status: 409 };
      }
      return { error: null, status: 200, data: { state: "CONFIRMED", exerciseId: "exercise", clientSubscriptionId: "instance",
        operationId: "operation", bookingId: "booking", transactionId: "transaction", toPayMinor: 79000,
        paid: true, paymentUrl: null, subscriptionVisitCount: 0, residency7291Settlement: true } };
    },
  });
  const params = { exercise, exerciseId: "exercise", clientId: "actor", product: { id: "instance" } };
  assert.equal((await book({ ...params, product: { ...params.product,
    residentDayQuote: { state: "PENDING_CONFIRMATION" } } })).status, 409);
  assert.deepEqual(amounts, []);
  assert.equal((await book({ ...params, product: { ...params.product,
    residentDayQuote: { state: "READY", amountMinor: 0, included: true } } })).status, 409);
  assert.deepEqual(amounts, [0]);
  const settled = await book({ ...params, product: { ...params.product,
    residentDayQuote: { state: "READY", amountMinor: 79000, included: false } } });
  assert.equal(settled.data.paid, true);
  assert.equal(settled.data.toPay, 79000);
  assert.equal(settled.data.paymentUrl, null);
  assert.deepEqual(amounts, [0, 79000]);
});

test("the normal 90-minute paid return reconciles one own Resident Day booking through CUP", async () => {
  const isRecord = (value: unknown) => value !== null && typeof value === "object" && !Array.isArray(value);
  const pickString = (value: Record<string, unknown> | null, keys: string[]) =>
    keys.map(key => value?.[key]).find(item => typeof item === "string") ?? null;
  const pickNestedRecord = (value: Record<string, unknown> | null, keys: string[]) =>
    keys.map(key => value?.[key]).find(isRecord) ?? null;
  const hasPendingPaymentStatus = loadCheckoutFunction("hasPendingPaymentStatus", { isRecord });
  let direction = 7291;
  let paid = true;
  let returnedBookingId = "booking";
  let cupState = "COMPLETED";
  let scoped = true;
  let friendshipReads = 0;
  const calls: string[] = [];
  const readBooking = loadCheckoutFunction("fetchTournamentVivaMyBooking", {
    TENANT_KEY: "tenant", isRecord, pickString, pickNestedRecord, hasPendingPaymentStatus,
    selectTournamentVivaOwnBooking, extractItems: (value: unknown) => value,
    request: async (url: string, options: { method: string }) => {
      assert.equal(options.method, "GET");
      const data = url.endsWith("/profile") ? { id: "actor" }
        : url.endsWith("/exercises/exercise") ? { id: "exercise", direction: { id: direction }, type: { id: 839 } }
          : url.includes("/api/v2/") ? [{ id: "booking", exerciseId: "exercise",
            transactionStatus: { transactionStatus: paid ? "PAID" : "WAITING" } }]
            : [];
      return { data, error: null, status: 200 };
    },
  });
  const readRegistration = loadCheckoutFunction("apiFetchTournamentVivaMyRegistration", {
    fetchTournamentVivaMyBooking: readBooking,
    normalizeVivaOwnBookingRegistration: (booking: { id: string }) => ({
      bookingId: booking.id, status: paid ? "REGISTERED" : "PAYMENT_PENDING",
    }),
    apiReadTournamentPaymentStatus: async (_exercise: string, registration: object) => {
      friendshipReads += 1;
      return registration;
    },
  });
  const reconcile = loadCheckoutFunction("apiReconcileResidentDayPayment", {
    isRecord, pickString,
    readAuthToken: () => "same-session",
    buildTournamentApiRequestOptions: () => ({ baseUrl: "https://cup.example/api" }),
    phabHeaders: () => ({}),
    request: async (url: string, options: { method: string; auth: boolean; retries: number; body: string }) => {
      assert.equal(url, "/tournaments/exercise/checkout/reconcile");
      assert.equal(options.method, "POST");
      assert.equal(options.auth, true);
      assert.equal(options.retries, 0);
      assert.deepEqual(JSON.parse(options.body), { residency7291BookingId: "booking" });
      calls.push(url);
      if (cupState === "TRANSPORT_FAILURE") return { data: null, error: { status: 503 }, status: 503 };
      return { data: { state: cupState, bookingId: returnedBookingId, transactionId: "transaction",
        requestOperationId: "operation", ...(scoped ? { residency7291: true } : {}) }, error: null, status: 201 };
    },
  });
  const pendingOwner = { bookingId: "booking", status: "PAYMENT_PENDING", paymentUrl: "https://pay.example/old" };
  const resident = (await readRegistration("exercise", { checkTwoHourTournamentPayment: false })).data;
  const reconciled = await reconcile("exercise", pendingOwner, resident);
  assert.equal(reconciled.status, "REGISTERED");
  assert.equal(reconciled.paymentStatusVerified, true);
  assert.equal(reconciled.paymentUrl, null);
  assert.equal(calls.length, 1);
  assert.equal(friendshipReads, 0);

  returnedBookingId = "other";
  const unresolved = await reconcile("exercise", pendingOwner, resident);
  assert.equal(unresolved.status, "PAYMENT_PENDING");
  assert.equal(unresolved.paymentStatusVerified, undefined);
  assert.equal(unresolved.paymentUrl, null);
  assert.equal(calls.length, 2);

  paid = false;
  const unpaid = (await readRegistration("exercise", { checkTwoHourTournamentPayment: false })).data;
  assert.deepEqual(await reconcile("exercise", pendingOwner, unpaid), pendingOwner);
  paid = true;
  assert.equal(await reconcile("exercise", pendingOwner, { ...resident, bookingId: "other-owned-booking" }), null);
  assert.equal(await reconcile("exercise", { ...pendingOwner, status: "REGISTERED" }, resident), null);
  direction = 5278;
  const friendship = (await readRegistration("exercise", { checkTwoHourTournamentPayment: true })).data;
  assert.equal(friendshipReads, 1);
  assert.equal(await reconcile("exercise", pendingOwner, friendship), null);
  assert.equal(calls.length, 2);

  const zeroOwner = { bookingId: null, status: "NONE" };
  returnedBookingId = "booking";
  const zero = await reconcile("exercise", zeroOwner, resident);
  assert.equal(zero.status, "REGISTERED");
  assert.equal(zero.paymentStatusVerified, true);
  cupState = "PAYMENT_PENDING";
  assert.equal((await reconcile("exercise", zeroOwner, resident)).status, "PAYMENT_PENDING");
  scoped = false;
  assert.equal((await reconcile("exercise", zeroOwner, resident)).status, "PAYMENT_PENDING");
  assert.equal(calls.length, 5);
  cupState = "TRANSPORT_FAILURE";
  const unclear = await reconcile("exercise", zeroOwner, resident);
  assert.equal(unclear.status, "PAYMENT_PENDING");
  assert.equal(unclear.canRegister, false);
  assert.equal(unclear.paymentUrl, null);
  cupState = "NOT_TRACKED";
  assert.equal(await reconcile("exercise", pendingOwner, resident), null,
    "an ordinary one-time booking in the same event remains on the installed return path");
});

test("a stale money-discount selection is rejected before booking, custom checkout or payment dispatch", async () => {
  let dispatched = 0;
  const legacy = { data: { bookingId: "fixture:legacy", paid: true }, error: null, status: 201 };
  const create = loadCheckoutFunction("apiCreateTournamentVivaTransaction", {
    apiCreateTournamentVivaBookingFromSubscription: async () => { dispatched += 1; return legacy; },
    apiCreateTournamentCustomEnergyTransaction: async () => { dispatched += 1; return legacy; },
    createVivaPaymentWatcher: () => { dispatched += 1; throw new Error("Unexpected payment dispatch"); },
  });
  for (const extra of [{}, { isCustomTournamentEnergy: true }, { source: "one-time" }]) {
    const result = await create({ product: { source: "client-subscription", ...extra, lk1MoneyDiscountCandidate: true } });
    assert.equal(result.status, 503);
    assert.equal(result.data, null);
    assert.equal(result.error.raw.code, "LK1_MONEY_DISCOUNT_NOT_READY");
    assert.equal(dispatched, 0);
  }
  for (const flag of [undefined, false]) {
    assert.equal(await create({ product: { source: "client-subscription", lk1MoneyDiscountCandidate: flag } }), legacy);
  }
  assert.equal(await create({ product: { isCustomTournamentEnergy: true } }), legacy);
  assert.equal(dispatched, 3, "existing subscription and custom checkout dispatch are unchanged");
});

test("subscription confirmation retries the same pending operation until Viva returns a booking", async () => {
  const responses: GatewayResult[] = [
    { data: { state: "PENDING_CONFIRMATION" }, error: null, status: 202 },
    { data: { state: "PENDING_CONFIRMATION" }, error: null, status: 202 },
    { data: { state: "CONFIRMED", bookingId: "booking-1" }, error: null, status: 201 },
  ];
  const waits: number[] = [];
  let attempts = 0;

  const result = await pollSubscriptionBookingConfirmation(
    async () => responses[attempts++] ?? responses.at(-1)!,
    {
      delaysMs: [10, 20, 30],
      wait: async (delayMs) => {
        waits.push(delayMs);
      },
    },
  );

  assert.equal(attempts, 3);
  assert.deepEqual(waits, [10, 20]);
  assert.deepEqual(result.data, { state: "CONFIRMED", bookingId: "booking-1" });
});

test("subscription confirmation is bounded when Viva remains eventually consistent", async () => {
  let attempts = 0;
  const pending: GatewayResult = {
    data: { state: "PENDING_CONFIRMATION" },
    error: null,
    status: 202,
  };

  const result = await pollSubscriptionBookingConfirmation(
    async () => {
      attempts += 1;
      return pending;
    },
    { delaysMs: [0, 0], wait: async () => {} },
  );

  assert.equal(attempts, 3);
  assert.equal(isSubscriptionBookingPending(result), true);
});

test("subscription confirmation does not retry definitive failures or unrelated responses", async () => {
  const cases: GatewayResult[] = [
    { data: null, error: { status: 409, message: "Daily limit reached" }, status: 409 },
    { data: { state: "FAILED" }, error: null, status: 200 },
    { data: { state: "CONFIRMED", bookingId: "booking-2" }, error: null, status: 201 },
  ];

  for (const response of cases) {
    let attempts = 0;
    const result = await pollSubscriptionBookingConfirmation(
      async () => {
        attempts += 1;
        return response;
      },
      { delaysMs: [0, 0], wait: async () => {} },
    );
    assert.equal(attempts, 1);
    assert.equal(result, response);
  }
});

test("tournament signup wires polling to one deterministic operation and renders pending as a notice", () => {
  const apiSource = fs.readFileSync("src/utils/tournamentSignupApi.ts", "utf8");
  const pageSource = fs.readFileSync(
    "src/components/tournament-signup/TournamentSignupPage.tsx",
    "utf8",
  );
  const functionStart = apiSource.indexOf("async function apiCreateTournamentVivaBookingFromSubscription");
  const functionEnd = apiSource.indexOf("function buildTournamentVivaTransactionPayload", functionStart);
  const functionSource = apiSource.slice(functionStart, functionEnd);

  assert.match(functionSource, /const bookingRequest = \(\) => request<unknown>/);
  assert.match(functionSource, /operationId=\$\{encodeURIComponent\(idempotencyKey\)\}/);
  assert.match(functionSource, /pollSubscriptionBookingConfirmation\(bookingRequest\)/);
  assert.match(functionSource, /normalizeConfirmedSubscriptionBookingPayment\(response.data\)/);
  assert.match(pageSource, /result\.status === 202 && subscriptionProductKey/);
  assert.match(pageSource, /className="tournament-signup-notice" role="status" aria-live="polite"/);
  assert.match(pageSource, /Подтверждаем запись…/);
});

test("subscription checkout keeps the server money leg unpaid and rejects ambiguous completion", () => {
  const source = fs.readFileSync("src/utils/tournamentSignupApi.ts", "utf8");
  const start = source.indexOf("function normalizeConfirmedSubscriptionBookingPayment(");
  const end = source.indexOf("async function apiCreateTournamentVivaBookingFromSubscription", start);
  const compiled = ts.transpileModule(source.slice(start, end), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;
  const normalize = new Function(`${compiled}; return normalizeConfirmedSubscriptionBookingPayment;`)();
  const legacy = { state: "CONFIRMED", bookingId: "fixture:booking" };
  assert.equal(normalize(legacy).paid, true);
  assert.equal(normalize({ ...legacy, toPayMinor: 0, toPay: 0, paid: true, paymentUrl: null }).paid, true);
  const mixed = { ...legacy, toPayMinor: 35_000, toPay: 350, paid: false,
    transactionId: "fixture:transaction", paymentUrl: "https://checkout.invalid/fixture-only" };
  assert.equal(normalize(mixed).paid, false);
  assert.equal(normalize(mixed).toPay, 35_000, "existing checkout consumes minor units");
  assert.equal(normalize(mixed).paymentUrl, mixed.paymentUrl);
  const settled = normalize({ ...mixed, paid: true, paymentUrl: null });
  assert.equal(settled.paid, true);
  assert.equal(settled.toPay, 35_000);
  assert.equal(settled.paymentUrl, null);
  for (const delta of [{ paid: true }, { toPay: 700 }, { paymentUrl: null },
    { paymentUrl: "javascript:alert(1)" }, { transactionId: null },
    { state: "PENDING_CONFIRMATION" }, { toPayMinor: -1 }]) {
    assert.equal(normalize({ ...mixed, ...delta }), null);
  }
});

test("dormant GT/T collector retains active ownership checks without changing provider visit availability", () => {
  const source = fs.readFileSync("src/utils/tournamentSignupApi.ts", "utf8");
  const start = source.indexOf("function collectLk1MoneyDiscountCandidates(");
  const end = source.indexOf("export async function apiFetchTournamentVivaPublicCheckout", start);
  const compiled = ts.transpileModule(source.slice(start, end), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;
  const collect = new Function(`${compiled}; return collectLk1MoneyDiscountCandidates;`)();
  const startsAt = new Date(Date.now() + 36 * 60 * 60_000).toISOString();
  const exercise = { timeFrom: startsAt, timeTo: new Date(Date.parse(startsAt) + 60 * 60_000).toISOString(), availableClientSubscriptions: [] };
  const subscription = { subscriptionId: "fixture:owned-instance", productId: "db7a5250-7369-4f43-8ac5-9111be24bc74",
    clientId: "fixture:actor", status: "ACTIVE", purchaseDate: "2026-09-01", activationDate: "2026-09-01",
    expirationDate: "2027-09-01", visitsLeft: 0 };
  const candidates = collect({ content: [subscription], last: true, totalElements: 1 }, "fixture:actor", exercise);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].lk1MoneyDiscountCandidate, true);
  assert.equal(candidates[0].visitsTotal, null);
  assert.match(candidates[0].priceLabel, /без списания посещения/);
  assert.deepEqual(exercise.availableClientSubscriptions, []);
  for (const delta of [{ status: "NEW" }, { clientId: "fixture:other" }, { productId: "fixture:other" },
    { purchaseDate: "2026-08-31" }, { purchaseAt: "2026-08-31" }, { expirationDate: "2026-08-31" },
    { activationDate: null }, { expirationDate: "2026-99-99" }, { isFrozen: true },
    { expirationDate: new Date(Date.parse(startsAt) - 60_000).toISOString() },
    { activationDate: new Date(Date.now() + 60_000).toISOString() },
    { clientId: ["fixture:actor"] }, { subscriptionId: ["fixture:owned-instance"] },
    { holdUntil: "2027-01-01" }, { id: "fixture:different-instance" }]) {
    assert.deepEqual(collect([{ ...subscription, ...delta }], "fixture:actor", exercise), []);
  }
  assert.deepEqual(collect({ content: [subscription], last: false }, "fixture:actor", exercise), []);
  assert.deepEqual(collect([subscription, subscription], "fixture:actor", exercise), []);
  const fetchBody = source.slice(source.indexOf("export async function apiFetchTournamentVivaCheckout"), start);
  assert.match(fetchBody, /apiFetchSubscriptions\(\{ includeFinished: true, size: 1000 \}\)/);
  const bookingBody = source.slice(source.indexOf("async function apiCreateTournamentVivaBookingFromSubscription"));
  assert.match(bookingBody, /params.product.lk1MoneyDiscountCandidate !== true/,
    "a money candidate must not be blocked by the legacy visit-only daily precheck");
});

test("GT/T checkout preserves exact activation and expiry gates for Viva microseconds", () => {
  const source = fs.readFileSync("src/utils/tournamentSignupApi.ts", "utf8");
  const start = source.indexOf("function collectLk1MoneyDiscountCandidates(");
  const end = source.indexOf("export async function apiFetchTournamentVivaPublicCheckout", start);
  const compiled = ts.transpileModule(source.slice(start, end), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;
  const now = Date.parse("2026-09-07T09:00:00.123Z");
  const FixedDate = class extends Date { static now() { return now; } };
  const collect = new Function("Date", `${compiled}; return collectLk1MoneyDiscountCandidates;`)(FixedDate);
  const exercise = { timeFrom: "2026-09-08T09:00:00.000Z", timeTo: "2026-09-08T10:00:00.000Z" };
  const subscription = { subscriptionId: "fixture:owned", product: { id: "db7a5250-7369-4f43-8ac5-9111be24bc74" },
    status: "ACTIVE", purchaseDate: "2026-09-05T06:40:26.082370", activationDate: "2026-09-01", expirationDate: "2027-09-01" };
  const candidates = (delta: Record<string, unknown>, target = exercise) => collect([{ ...subscription, ...delta }], "fixture:actor", target);
  for (const precision of ["1", "12", "123", "1230", "12300", "123000"]) {
    for (const [time, zone] of [["09:00:00", "Z"], ["12:00:00", "+03:00"],
      ["12:00:00", "+0300"], ["12:00:00", ""], ["05:00:00", "-04:00"]]) {
      assert.equal(candidates({ activationDate: `2026-09-07T${time}.${precision}${zone}` }).length, 1);
    }
  }
  for (const fraction of ["1234", "12345", "123001", "123456", "999999"]) {
    assert.equal(candidates({ activationDate: `2026-09-07T09:00:00.${fraction}Z` }).length, 0,
      "sub-millisecond future activation must not round back into eligibility");
    assert.equal(candidates({ activationDate: `2026-09-06T09:00:00.${fraction}Z` }).length, 1);
  }
  for (const fraction of ["999", "9990", "99900", "999000", "999001"]) {
    assert.equal(candidates({ expirationDate: `2026-09-08T09:59:59.${fraction}Z` }).length, 1);
  }
  for (const fraction of ["9989", "99899", "998999"]) {
    assert.equal(candidates({ expirationDate: `2026-09-08T09:59:59.${fraction}Z` }).length, 0,
      "expiry before the existing inclusive millisecond boundary must not round forward");
  }
  assert.equal(candidates({ activationDate: "2026-09-07T09:00:00.122999Z" },
    { ...exercise, timeFrom: "2026-09-07T09:00:00.122001Z" }).length, 0,
  "fractional target start must not be rounded forward to admit a later activation");
  assert.equal(candidates({ expirationDate: "2026-09-08T09:59:59.999000Z" },
    { ...exercise, timeTo: "2026-09-08T10:00:00.000001Z" }).length, 0,
  "fractional target end must not be rounded back to admit an earlier expiry");
  for (const invalid of ["2026-09-07T09:00:00.1234567Z", "2026-09-07T09:00:00.1230000Z",
    "2026-02-30T09:00:00.123456Z", "2026-09-07T24:00:00.123456Z",
    "2026-09-07T09:00:00.123456+24:00", "2026-09-07T09:00:00.123456+03:60"]) {
    assert.equal(candidates({ activationDate: invalid }).length, 0);
    assert.equal(candidates({ expirationDate: invalid }).length, 0);
  }
  assert.equal(candidates({ status: "NEW", activationDate: null, expirationDate: null }).length, 0);
});

test("manual Energy price preserves only eligible visits from the matching private tournament", async () => {
  const visit = { id: "pass", source: "client-subscription" };
  const energy = { id: "energy", source: "custom-tournament-energy" };
  const exercise = { id: "target", availableClientSubscriptions: [visit] };
  let category = "tournament";
  let eligible = true;
  const checkout = loadCheckoutFunction("apiFetchTournamentVivaCheckout", {
    TENANT_KEY: "fixture",
    request: async (url: string) => {
      assert.ok(url.endsWith("/profile") || url.endsWith("/exercises/target"));
      return { status: 200, data: url.endsWith("/profile") ? { id: "actor" } : exercise };
    },
    isRecord: Boolean, pickNestedRecord: () => null, pickString: () => null,
    resolveTournamentCustomPricing: () => ({ amount: 5500 }),
    buildTournamentCustomEnergyProduct: () => energy,
    pickFirstArray: () => exercise.availableClientSubscriptions,
    normalizeVivaProducts: (products: unknown) => products,
    filterClientSubscriptionsForExercise: (products: unknown) => eligible ? products : [],
    resolveSubscriptionCategoryDailyLimitCategoryFromEvent: () => category,
    resolveClientSubscriptionProductNames: async (products: unknown) => products,
  });
  const result = await checkout("target");
  assert.deepEqual(result.data.clientSubscriptions, [visit]);
  assert.deepEqual(result.data.purchasedProducts, [visit]);
  assert.deepEqual(result.data.subscriptions, [energy]);
  assert.deepEqual(result.data.oneTimes, []);
  eligible = false;
  assert.deepEqual((await checkout("target")).data.clientSubscriptions, []);
  eligible = true;
  category = "group_training";
  assert.deepEqual((await checkout("target")).data.clientSubscriptions, []);
  category = "tournament";
  exercise.id = "different";
  assert.deepEqual((await checkout("target")).data.clientSubscriptions, []);
});
