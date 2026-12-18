import test from "node:test";
import assert from "node:assert/strict";
import {
  buildTournamentMechanicsFallbackExercises,
  mergeTournamentMechanicsExercises,
} from "../../src/utils/tournamentMechanicsExercises.ts";
import { isTournamentExerciseCategory, isTournamentMechanicsExerciseCategory } from "../../src/utils/tournamentCategory.ts";
import type { Exercise } from "../../src/utils/apiClient.ts";
import type { TournamentSignupSummary } from "../../src/utils/tournamentSignupApi.ts";
import { filterVisibleTournamentExercises } from "../../src/components/tournaments/tournamentVisibility.ts";

function makeSummary(overrides: Partial<TournamentSignupSummary> = {}): TournamentSignupSummary {
  return {
    id: "mongo_tournament_1",
    exerciseId: "92051094-9db6-4cfd-a400-b9ad360d0a4b",
    title: "Падел завтрак",
    startsAt: "2026-06-07T11:00:00+03:00",
    endsAt: "2026-06-07T13:00:00+03:00",
    date: "2026-06-07",
    timeLabel: "11:00-13:00",
    studioName: "Сириус",
    address: "Сириус, Олимпийский пр-кт, 2Б",
    format: "Американо",
    levelLabel: null,
    priceLabel: null,
    participantsCount: 8,
    maxParticipants: 16,
    waitlistCount: 0,
    status: "AVAILABLE",
    trainerName: "Иван Турнирный",
    trainerAvatarUrl: null,
    publicUrl: "/tournaments?tournamentId=mongo_tournament_1",
    storedPricingPreview: null,
    storedHasFriendlySubscriptionTag: false,
    storedSummerSubscriptionOffer: null,
    raw: {
      id: "mongo_tournament_1",
      sourceTournamentId: "92051094-9db6-4cfd-a400-b9ad360d0a4b",
      directionId: 4769,
      executor: {
        id: "trainer-42",
        firstName: "Иван",
        lastName: "Турнирный",
      },
      studio: {
        id: "233c1405-1eac-40de-8ec6-1cf7e24c9276",
        name: "Сириус",
        city: "Сочи",
        address: "Олимпийский пр-кт, 2Б",
      },
      room: {
        id: "court-1",
        name: "Корт 1",
      },
    },
    ...overrides,
  };
}

function makePrimaryExercise(): Exercise {
  return {
    id: "92051094-9db6-4cfd-a400-b9ad360d0a4b",
    direction: { id: 4769, name: "Падел завтрак" },
    type: { id: 4769, name: "Падел завтрак", color: "#000", format: "TOURNAMENT" },
    timeFrom: "2026-06-07T11:05:00+03:00",
    timeTo: "2026-06-07T13:05:00+03:00",
    clientsCount: 10,
    maxClientsCount: 16,
    girlsOnly: false,
    studio: {
      id: "233c1405-1eac-40de-8ec6-1cf7e24c9276",
      name: "Сириус из Viva",
      country: "Россия",
      city: "Сочи",
      address: "Олимпийский пр-кт, 2Б",
    },
    room: {
      id: "court-1",
      name: "Корт 1",
    },
    trainers: [],
  };
}

test("builds fallback exercises on exerciseId and preserves local tournament id as alias", () => {
  const [exercise] = buildTournamentMechanicsFallbackExercises([makeSummary()]);
  const extra = exercise as Exercise & Record<string, unknown>;

  assert.equal(exercise.id, "92051094-9db6-4cfd-a400-b9ad360d0a4b");
  assert.equal(extra.tournamentId, "mongo_tournament_1");
  assert.equal(exercise.trainers[0]?.id, "trainer-42");
  assert.equal(exercise.studio.name, "Сириус");
});

test("preserves direct trainer id returned by the bounded Viva refresh", () => {
  const [exercise] = buildTournamentMechanicsFallbackExercises([
    makeSummary({
      trainerName: "Иван Турнирный",
      raw: {
        id: "mongo_tournament_1",
        exerciseId: "92051094-9db6-4cfd-a400-b9ad360d0a4b",
        trainerId: "trainer-direct-42",
        studioId: "233c1405-1eac-40de-8ec6-1cf7e24c9276",
      },
    }),
  ]);

  assert.equal(exercise.trainers[0]?.id, "trainer-direct-42");
});

test("a corporate CUP snapshot supplies a recognizable mechanics card without a Viva day row", () => {
  const summary = makeSummary({
    title: "Предприниматели-патриоты турнир",
    format: "Турнир",
    raw: { gameId: "6306", exerciseTypeId: "2349", isPublic: false },
  });
  const [exercise] = buildTournamentMechanicsFallbackExercises([summary]);
  assert.equal(exercise.direction.name, summary.title);
  assert.equal(exercise.direction.id, 6306);
  assert.equal(exercise.type.id, 2349);
  assert.equal(isTournamentExerciseCategory(exercise), true);
});

test("LEO Telecom is recognized only in mechanics and keeps the host restriction", () => {
  const [exercise] = buildTournamentMechanicsFallbackExercises([makeSummary({
    title: "Новогодний кубок ЛЕО ТЕЛЕКОМ",
    format: "Турнир",
    trainerName: null,
    raw: { gameId: "7613", exerciseTypeId: "2349", isPublic: false },
  })]);
  assert.equal(isTournamentMechanicsExerciseCategory(exercise), true);
  assert.equal(isTournamentExerciseCategory(exercise), false);
  assert.equal(filterVisibleTournamentExercises([exercise], "host", true, true).length, 1);
  assert.equal(filterVisibleTournamentExercises([exercise], "player", false, true).length, 0);
  assert.equal(isTournamentMechanicsExerciseCategory({ direction: { id: "7613" }, type: { id: "2349" } }), true);
  assert.equal(isTournamentMechanicsExerciseCategory({ direction: { id: 6152 }, type: { id: 2349 } }), false);
  assert.equal(isTournamentMechanicsExerciseCategory({ direction: { id: 7613 }, type: { id: 839 } }), false);
});

test("a skinned children's tournament keeps its Viva identity and assigned trainer in mechanics", () => {
  const summary = makeSummary({
    title: "Юные чемпионы",
    raw: {
      direction: { id: 9999, name: "Детский турнир" },
      type: { id: 839, name: "Падел Турнир" },
      trainerId: "trainer-kids",
      skin: { title: "Юные чемпионы", imageUrl: "https://example.test/kids.png" },
    },
  });
  const fallback = buildTournamentMechanicsFallbackExercises([summary]);
  const tournament = makePrimaryExercise();
  tournament.direction = { id: 9999, name: "Детский турнир" };
  tournament.type = { id: 839, name: "Падел Турнир", color: "#000", format: "TOURNAMENT" };

  const merged = mergeTournamentMechanicsExercises([tournament], fallback, "2026-06-07");
  const mechanics = merged.filter(isTournamentExerciseCategory);

  assert.equal(mechanics.length, 1);
  assert.equal(mechanics[0].id, summary.exerciseId);
  assert.equal((mechanics[0] as Exercise & { tournamentId: string }).tournamentId, summary.id);
  assert.equal(filterVisibleTournamentExercises(mechanics, "trainer-kids", false, true).length, 1);
  assert.equal(filterVisibleTournamentExercises(mechanics, "other-trainer", false, true).length, 0);
});

test("keeps Piter special tournament visible when the mechanics source supplies a new direction", () => {
  const [exercise] = buildTournamentMechanicsFallbackExercises([
    makeSummary({
      exerciseId: "baa4008d-d714-4576-8dec-90ac6cc783c2",
      title: "Время на друзей",
      startsAt: "2026-09-02T19:30:00+03:00",
      endsAt: "2026-09-02T21:00:00+03:00",
      date: "2026-09-02",
      studioName: "Питер",
      format: "Мексикано",
      raw: {
        id: "baa4008d-d714-4576-8dec-90ac6cc783c2",
        gameId: "5550",
        exerciseTypeId: "1013",
        studioId: "1ea77cbf-bc36-49a1-96d6-f35c216a409b",
      },
    }),
  ]);

  assert.equal(exercise.direction.id, 5550);
  assert.equal(exercise.type.id, 1013);
  assert.equal(isTournamentExerciseCategory(exercise), true);
});

test("merge keeps fallback-only tournaments for the requested date", () => {
  const fallback = buildTournamentMechanicsFallbackExercises([makeSummary()]);
  const merged = mergeTournamentMechanicsExercises([], fallback, "2026-06-07");

  assert.equal(merged.length, 1);
  assert.equal(merged[0]?.id, "92051094-9db6-4cfd-a400-b9ad360d0a4b");
});

test("merge prefers Viva exercise payload when both sources contain the same exerciseId", () => {
  const fallback = buildTournamentMechanicsFallbackExercises([makeSummary()]);
  const merged = mergeTournamentMechanicsExercises([makePrimaryExercise()], fallback, "2026-06-07");
  const extra = merged[0] as Exercise & Record<string, unknown>;

  assert.equal(merged.length, 1);
  assert.equal(merged[0]?.studio.name, "Сириус из Viva");
  assert.equal(merged[0]?.clientsCount, 10);
  assert.equal(merged[0]?.trainers[0]?.id, "trainer-42");
  assert.equal(extra.tournamentId, "mongo_tournament_1");
});
