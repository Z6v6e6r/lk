import { PADEL_DAY_DIRECTION_ID, PADEL_DAY_TYPE_ID } from "./padelDayScheduleModel.ts";

export type TournamentExerciseLike = {
  direction?: {
    id?: number | string | null;
    name?: string | null;
  } | null;
  type?: {
    id?: number | string | null;
    name?: string | null;
  } | null;
};

const TOURNAMENT_DIRECTION_IDS = new Set([2617, 4769, 5278]);
// 1013 is Viva's dedicated special-tournament type. The broader 839 type is
// intentionally excluded because it is also used by non-mechanics exercises.
const TOURNAMENT_TYPE_IDS = new Set([1013]);
const NEW_YEAR_TOURNAMENT_DIRECTION_ID = "7583";
const LEO_TELECOM_DIRECTION_ID = "7613";
const CORPORATE_CLIENTS_TYPE_ID = "2349";
const RESIDENT_DAY_DIRECTION_ID = "7291";
const RESIDENT_DAY_TYPE_ID = "839";
const TOURNAMENT_CATEGORY_NAMES = new Set([
  "вск турнир",
  "предприниматели-патриоты турнир",
  "пулково турнир",
  "детский турнир",
  "падел турнир (особый)",
  "падел турнир особый",
  "padel tournament (special)",
  "padel tournament special",
]);

function normalizeTournamentCategoryName(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") return "";
  return String(value)
    .trim()
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/\s+/g, " ");
}

function isTournamentCategoryName(value: unknown): boolean {
  const normalized = normalizeTournamentCategoryName(value);
  return Boolean(normalized) && TOURNAMENT_CATEGORY_NAMES.has(normalized);
}

export function isTournamentDirectionId(value: unknown): boolean {
  const normalized = typeof value === "number" ? value : Number(value);
  return Number.isFinite(normalized) && TOURNAMENT_DIRECTION_IDS.has(normalized);
}

export function isTournamentExerciseCategory(
  exercise: TournamentExerciseLike | null | undefined,
): boolean {
  if (!exercise) return false;

  if (
    isTournamentDirectionId(exercise.direction?.id)
    || isTournamentDirectionId(exercise.type?.id)
    || TOURNAMENT_TYPE_IDS.has(Number(exercise.type?.id))
  ) {
    return true;
  }

  return (
    isTournamentCategoryName(exercise.direction?.name)
    || isTournamentCategoryName(exercise.type?.name)
  );
}

export function isTournamentMechanicsExerciseCategory(
  exercise: TournamentExerciseLike | null | undefined,
): boolean {
  const directionId = exercise?.direction?.id;
  const typeId = exercise?.type?.id;
  return isTournamentExerciseCategory(exercise)
    || (String(directionId) === LEO_TELECOM_DIRECTION_ID && String(typeId) === CORPORATE_CLIENTS_TYPE_ID)
    || (String(directionId) === NEW_YEAR_TOURNAMENT_DIRECTION_ID && String(typeId) === "839")
    || (String(directionId) === RESIDENT_DAY_DIRECTION_ID && String(typeId) === RESIDENT_DAY_TYPE_ID)
    || (Number(directionId) === PADEL_DAY_DIRECTION_ID && Number(typeId) === PADEL_DAY_TYPE_ID);
}
