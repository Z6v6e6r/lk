import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import ts from "typescript";
import vm from "node:vm";
import {
  createAvailableTournamentVivaRegistrationState,
  isTournamentVivaBookingInactive,
  selectTournamentVivaBooking,
  selectTournamentVivaOwnBooking,
} from "../../src/utils/tournamentVivaBookingIdentity.ts";

const tournamentSignupApiSource = fs.readFileSync(
  "src/utils/tournamentSignupApi.ts",
  "utf8",
);

const profile = {
  id: "viewer-client-id",
  phone: "+7 900 000-00-01",
};

function booking(overrides: Record<string, unknown> = {}) {
  return {
    id: "booking-id",
    exerciseId: "exercise-id",
    client: {
      id: "another-client-id",
      phone: "+7 900 000-00-02",
    },
    spot: 4,
    ...overrides,
  };
}

test("does not treat the only exercise booking as the viewer booking", () => {
  const foreignBooking = booking();

  assert.equal(selectTournamentVivaBooking([foreignBooking], profile), null);
});

test("selects a booking with an exact viewer client id", () => {
  const ownBooking = booking({
    client: {
      id: profile.id,
      phone: "+7 900 000-00-02",
    },
  });

  assert.equal(selectTournamentVivaBooking([booking(), ownBooking], profile), ownBooking);
});

test("selects a booking with the normalized viewer phone", () => {
  const ownBooking = booking({
    client: {
      id: "another-client-id",
      phone: "8 (900) 000-00-01",
    },
  });

  assert.equal(selectTournamentVivaBooking([booking(), ownBooking], profile), ownBooking);
});

test("uses place fallback only when a cancellation flow supplies the place", () => {
  const placeBooking = booking({ spot: 7 });

  assert.equal(selectTournamentVivaBooking([placeBooking], profile), null);
  assert.equal(
    selectTournamentVivaBooking([placeBooking], profile, { placeNumber: 7 }),
    placeBooking,
  );
});

test("inactive Viva booking statuses do not block a new registration", () => {
  const inactiveStatuses = [
    "CANCELLED",
    "DECLINED",
    "FAILED",
    "EXPIRED",
    "REFUNDED",
    "REJECTED",
    "VOID",
    "CLOSED",
    "ARCHIVED",
    "REMOVED",
  ];

  inactiveStatuses.forEach((status) => {
    const inactiveBooking = booking({ status });
    assert.equal(isTournamentVivaBookingInactive(inactiveBooking), true, status);
    assert.equal(
      selectTournamentVivaOwnBooking([inactiveBooking], "exercise-id"),
      null,
      status,
    );
  });
});

test("successful own-bookings lookup selects only an active matching exercise", () => {
  const otherExercise = booking({ exerciseId: "other-exercise" });
  const inactiveMatch = booking({ id: "inactive", status: "DECLINED" });
  const activeMatch = booking({ id: "active", status: "CONFIRMED" });

  assert.equal(
    selectTournamentVivaOwnBooking([otherExercise, inactiveMatch, activeMatch], "exercise-id"),
    activeMatch,
  );
  assert.equal(selectTournamentVivaOwnBooking([], "exercise-id"), null);
});

test("resolved empty Viva lookup explicitly keeps registration available", () => {
  assert.deepEqual(createAvailableTournamentVivaRegistrationState(), {
    status: "NONE",
    bookingId: null,
    placeNumber: null,
    waitlistNumber: null,
    canRegister: true,
    canCancel: false,
    message: null,
    paymentUrl: null,
    paymentExpiresAt: null,
  });
});

test("authenticated checkout falls back to public products with the verified profile", () => {
  const checkoutSource = tournamentSignupApiSource.match(
    /export async function apiFetchTournamentVivaCheckout[\s\S]*?\n}\n\nexport async function apiFetchTournamentVivaPublicCheckout/,
  )?.[0];

  assert.ok(checkoutSource, "authenticated checkout source must exist");
  assert.match(checkoutSource, /apiFetchTournamentVivaPublicCheckout\(exerciseId, options\)/);
  assert.match(checkoutSource, /profile: profileResult\.data/);
});

test("public tariff fallback cannot promote the listing to a verified Viva exercise", async () => {
  const source = tournamentSignupApiSource.slice(
    tournamentSignupApiSource.indexOf("export async function apiFetchTournamentVivaPublicCheckout("),
    tournamentSignupApiSource.indexOf("type TournamentTransactionResponse ="),
  );
  const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS } }).outputText;
  const listing = { id: "event", directionId: 5278, typeId: 839 };
  const error = { status: 503, message: "unavailable" };
  const tariff = { id: "tariff", cost: 550000 };
  for (const [result, verified] of [
    [{ data: null, error, status: 503 }, false],
    [{ data: listing, error, status: 503 }, false],
    [{ data: null, error: null, status: 200 }, false],
    [{ data: { ...listing, id: "foreign" }, error: null, status: 200 }, false],
    [{ data: { ...listing }, error: null, status: 200 }, true],
  ] as const) {
    const context = {
      exports: {}, TENANT_KEY: "test", isRecord: (v: unknown) => !!v && typeof v === "object",
      request: async (url: string, options: { method: string }) => {
        assert.equal(options.method, "GET");
        return url.endsWith("/exercises/event") ? result :
          { data: url.includes("/one-times") ? [tariff] : [], error: null, status: 200 };
      },
      pickNestedRecord: () => null, pickString: () => null, isResidentDayTournament: () => false,
      oneTimeTournamentDirection: () => null, isKidsAcademyTraining: () => false,
      resolveTournamentCustomPricing: () => null, normalizeVivaProducts: (rows: unknown[]) => rows,
      extractItems: (rows: unknown[]) => rows,
    };
    const { data } = await vm.runInNewContext(code +
      '\nexports.apiFetchTournamentVivaPublicCheckout("event", {tournament: listing})', { ...context, listing });
    assert.equal(data.oneTimes[0], tariff);
    assert.equal(data.verifiedExerciseId, verified ? "event" : undefined);
  }
});

test("only complete private catalog reads can separate offers from booking tariffs", async () => {
  const source = tournamentSignupApiSource.slice(
    tournamentSignupApiSource.indexOf("export async function apiFetchTournamentVivaCheckout("),
    tournamentSignupApiSource.indexOf("export async function apiFetchTournamentVivaPublicCheckout("),
  );
  const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS } }).outputText;
  const ok = (data: unknown) => ({ data, status: 200, error: null });
  const service = { id: "service" };
  const offer = { id: "offer" };
  for (const probe of ["complete", "owned", "unread", "partial", "malformed", "public", "services-page", "offers-page",
    "services-page-empty-catalog", "offers-empty-page", "empty-catalog"]) {
    const exercise = { id: "event", availableClientSubscriptions: probe === "unread" ? undefined : [],
      availableClientOneTimes: probe === "owned" ? [service] : [] };
    const reads = { exerciseId: "event", profile: ok(profile), exercise: ok(probe === "public" ? null : exercise) };
    const context = {
      exports: {}, reads, TENANT_KEY: "test", LK1_MONEY_DISCOUNT_CHECKOUT_ENABLED: false,
      isRecord: (v: unknown) => !!v && typeof v === "object", pickNestedRecord: () => null, pickString: () => null,
      isResidentDayTournament: () => false, oneTimeTournamentDirection: () => null, isKidsAcademyTraining: () => false,
      resolveTournamentCustomPricing: () => null, resolveSubscriptionCategoryDailyLimitCategoryFromEvent: () => null,
      pickFirstArray: (v: Record<string, unknown>, keys: string[]) => v[keys[0]] || [],
      normalizeVivaProducts: (rows: unknown[]) => rows.filter(Boolean), extractItems: (rows: unknown[] | {content: unknown[]}) => Array.isArray(rows) ? rows : rows.content,
      filterClientSubscriptionsForExercise: (rows: unknown[]) => rows, resolveClientSubscriptionProductNames: () => [],
      apiFetchTournamentVivaPublicCheckout: () => ok({ verifiedExerciseId: "event", oneTimes: [service], subscriptions: [offer] }),
      request: async (url: string, options: { method: string; auth: boolean }) => {
        assert.equal(options.method, "GET");
        assert.equal(options.auth, true);
        const services = url.includes("/one-times");
        if (services ? probe.startsWith("services-page") : probe.startsWith("offers-")) {
          return ok({ content: probe === "offers-empty-page" ? [] : [services ? service : offer], last: false, totalElements: 2 });
        }
        if (!services && probe.endsWith("empty-catalog")) return ok([]);
        return services ? ok([service]) :
          { ...ok(probe === "malformed" ? [offer, null] : [offer]), status: probe === "partial" ? 206 : 200 };
      },
    };
    const { data } = await vm.runInNewContext(code +
      '\nexports.apiFetchTournamentVivaCheckout("event", {reads})', context);
    assert.equal(data.oneTimes[0], service);
    assert.equal(data.subscriptions[0], probe.includes("empty") ? undefined : offer);
    assert.equal(data.verifiedExerciseId, "event");
    const verified = ["complete", "empty-catalog"].includes(probe) ? true
      : probe.includes("page") || ["partial", "malformed"].includes(probe) ? false : undefined;
    assert.equal(data.privateCatalogVerified, verified, probe);
  }
});
