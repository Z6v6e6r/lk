import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  canOfferTournamentRegistration,
  hasTournamentStarted,
  isStartedTournamentPreview,
  getTournamentBookingLevelDenial,
  isTournamentRegistrationLookupUnavailable,
  preserveTournamentLevelDenial,
} from "../../src/utils/tournamentSignupAvailability.ts";
import type { TournamentRegistrationState } from "../../src/utils/tournamentSignupApi.ts";

const tournamentSignupPageSource = fs.readFileSync(
  "src/components/tournament-signup/TournamentSignupPage.tsx",
  "utf8",
);
const tournamentSignupApiSource = fs.readFileSync(
  "src/utils/tournamentSignupApi.ts",
  "utf8",
);

function registration(
  overrides: Partial<TournamentRegistrationState> = {},
): TournamentRegistrationState {
  return {
    status: "NONE",
    bookingId: null,
    placeNumber: null,
    waitlistNumber: null,
    canRegister: false,
    canCancel: false,
    message: null,
    ...overrides,
  };
}

test("phone lookup failure does not silently hide tournament signup", () => {
  const unavailableLookup = registration({
    message: "Не удалось определить номер телефона для проверки записи.",
  });

  assert.equal(isTournamentRegistrationLookupUnavailable(unavailableLookup), true);
  assert.equal(canOfferTournamentRegistration("AVAILABLE", unavailableLookup), true);
});

test("registration endpoint phone lookup wording also keeps signup available", () => {
  const unavailableLookup = registration({
    message: "Не удалось определить номер телефона для записи.",
  });

  assert.equal(isTournamentRegistrationLookupUnavailable(unavailableLookup), true);
  assert.equal(canOfferTournamentRegistration("AVAILABLE", unavailableLookup), true);
});

test("live phone lookup wording keeps signup available", () => {
  const liveWordings = [
    "Не удалось определить телефон для записи.",
    "Невозможно проверить номер телефона.",
    "Phone lookup is unavailable.",
  ];

  liveWordings.forEach((message) => {
    const unavailableLookup = registration({ message });
    assert.equal(isTournamentRegistrationLookupUnavailable(unavailableLookup), true);
    assert.equal(canOfferTournamentRegistration("AVAILABLE", unavailableLookup), true);
  });
});

test("empty lookup denial keeps signup available", () => {
  const unavailableLookup = registration({ message: null });

  assert.equal(isTournamentRegistrationLookupUnavailable(unavailableLookup), true);
  assert.equal(canOfferTournamentRegistration("AVAILABLE", unavailableLookup), true);
});

test("enforced CUP level denial takes precedence over an available Viva booking state", () => {
  const denied = registration({ levelDenialReason: "Ваш уровень вне допустимого диапазона." });
  const available = registration({ canRegister: true });

  assert.equal(preserveTournamentLevelDenial(denied, available), denied);
  assert.equal(canOfferTournamentRegistration("AVAILABLE", denied), false);
  assert.equal(preserveTournamentLevelDenial(available, denied), denied);
});

test("a CUP level denial preserves existing bookings, pending payments and waitlist entries", () => {
  const denied = registration({ levelDenialReason: "Ваш уровень вне допустимого диапазона." });
  for (const status of ["REGISTERED", "PAYMENT_PENDING", "WAITLIST"] as const) {
    const existing = registration({ status, bookingId: "synthetic-existing", canCancel: true });
    assert.equal(preserveTournamentLevelDenial(denied, existing), existing);
  }
});

test("only a terminal level refusal closes signup after submitting an old quote", () => {
  const error = { status: 403, message: "Ваш игровой уровень не подходит для этого турнира.",
    raw: { details: { code: "LEVEL_NOT_ALLOWED" } } };
  const denial = getTournamentBookingLevelDenial(error);
  assert.equal(denial?.levelDenialReason, error.message);
  assert.equal(canOfferTournamentRegistration("AVAILABLE", denial), false);
  assert.equal(getTournamentBookingLevelDenial({ ...error, status: 202 }), null);
  assert.equal(getTournamentBookingLevelDenial({ ...error, raw: { details: { code: "UPSTREAM_UNKNOWN" } } }), null);
});

test("personal registration lookup bypasses browser cache", () => {
  const lookupSource = tournamentSignupApiSource.match(
    /export async function apiFetchTournamentMyRegistration[\s\S]*?\n}/,
  )?.[0];

  assert.ok(lookupSource, "registration lookup source must exist");
  assert.match(lookupSource, /cache: "no-store"/);
});

test("phone lookup failure does not render a warning in tournament detail", () => {
  assert.doesNotMatch(
    tournamentSignupPageSource,
    /Не удалось проверить текущую запись по номеру телефона/,
  );
});

test("other explicit registration denials remain fail closed", () => {
  const denied = registration({ message: "Регистрация для этого профиля недоступна." });

  assert.equal(isTournamentRegistrationLookupUnavailable(denied), false);
  assert.equal(canOfferTournamentRegistration("AVAILABLE", denied), false);
});

test("existing registration and closed tournament still hide signup", () => {
  const registered = registration({
    status: "REGISTERED",
    canRegister: false,
    canCancel: true,
  });
  const unavailableLookup = registration({
    message: "Не удалось определить номер телефона для проверки записи.",
  });

  assert.equal(canOfferTournamentRegistration("AVAILABLE", registered), false);
  assert.equal(canOfferTournamentRegistration("CLOSED", unavailableLookup), false);
  assert.equal(canOfferTournamentRegistration("CANCELLED", unavailableLookup), false);
});

test("missing registration state keeps public signup available", () => {
  assert.equal(canOfferTournamentRegistration("AVAILABLE", null), true);
});

test("registration closes at the exact start or on a proven server refusal", () => {
  const time = "2030-01-01T12:30:00+03:00";
  const now = Date.parse("2030-01-01T09:30:00Z");
  assert.equal(hasTournamentStarted(time, now - 1), false);
  assert.equal(hasTournamentStarted(time, now), true);
  assert.equal(hasTournamentStarted(time, now + 1), true);
  assert.equal(hasTournamentStarted("invalid", now), false);
  const raw = { error: { code: "TOURNAMENT_ALREADY_STARTED" } };
  assert.equal(isStartedTournamentPreview({ status: 409, message: "", raw }), true);
  assert.equal(isStartedTournamentPreview({ status: 503, message: "", raw }), false);
  assert.equal(isStartedTournamentPreview({ status: 409, message: "", raw: {} }), false);
});
