import type { PlayerLevel, UserProfileType } from "./apiClient";
import { CUSTOM_FIELD_IDS, getLetterGrade } from "./customFields";

/** Fields that Viva used to own for the displayed level. LK1 now derives them from CUP. */
export const RETIRED_PROFILE_LEVEL_FIELD_IDS: ReadonlySet<string> = new Set([
  CUSTOM_FIELD_IDS.vivaPadelLevel,
  CUSTOM_FIELD_IDS.lkPadelLevel,
  CUSTOM_FIELD_IDS.lkPadelLevelNumeric,
]);

export interface CupProfileLevelResponse {
  readonly ok?: boolean;
  readonly items?: ReadonlyArray<PlayerLevel & { readonly clientId: string }>;
}

export function cupProfileLevelFromResponse(
  profileId: string,
  response: CupProfileLevelResponse | null | undefined,
  status: number | null | undefined,
): PlayerLevel {
  const row = response?.ok === true && Array.isArray(response.items) && response.items.length === 1
    ? response.items[0]
    : null;
  const valid = row?.clientId === profileId && row.source === "CUP_CANONICAL"
    && ((row.status === "UNRATED" && row.ratingNumeric === null && row.rating === null)
      || (row.status === "RATED" && typeof row.ratingNumeric === "number"
        && Number.isFinite(row.ratingNumeric) && row.ratingNumeric >= 1 && row.ratingNumeric <= 7));
  return valid ? row! : {
    source: "CUP_CANONICAL",
    status: status === 409 ? "CONFLICT" : "UNAVAILABLE",
    ratingNumeric: null,
    rating: null,
  };
}

/** Replace the retired Viva level fields with the CUP level read for the current viewer. */
export function withCupProfileLevel(profile: UserProfileType, level: PlayerLevel): UserProfileType {
  const customFields = (profile.customFields || [])
    .filter((field) => !RETIRED_PROFILE_LEVEL_FIELD_IDS.has(field.id));
  if (level.status === "RATED" && typeof level.ratingNumeric === "number") {
    customFields.push(
      {
        id: CUSTOM_FIELD_IDS.lkPadelLevel,
        name: "Уровень клуба",
        value: [level.rating ?? getLetterGrade(level.ratingNumeric)],
      },
      {
        id: CUSTOM_FIELD_IDS.lkPadelLevelNumeric,
        name: "Уровень клуба",
        value: [String(level.ratingNumeric)],
      },
    );
  }
  const clean = { ...profile, customFields, level };
  for (const key of ["rating", "ratingNumeric", "ratingSource", "levelLabel", "levelNumeric", "levelScore"]) {
    Reflect.deleteProperty(clean, key);
  }
  return clean;
}
