export type GameLevelRestriction = { schemaVersion: 1; minLevel: number; maxLevel: number };

export function parseGameLevelRestriction(minimum: string, maximum: string): GameLevelRestriction | null | undefined {
  const values = [minimum.trim(), maximum.trim()];
  if (values.every(value => !value)) return null;
  if (!values.every(value => /^[1-7](?:[.,]\d{1,5})?$/.test(value))) return undefined;
  const [minLevel, maxLevel] = values.map(value => Number(value.replace(",", ".")));
  return minLevel <= maxLevel && maxLevel <= 7 ? { schemaVersion: 1, minLevel, maxLevel } : undefined;
}

export function readGameLevelRestriction(value: unknown): GameLevelRestriction | null | undefined {
  if (value === null) return null;
  if (typeof value !== "object" || !value || !("schemaVersion" in value) || value.schemaVersion !== 1
    || !("minLevel" in value) || !("maxLevel" in value)
    || typeof value.minLevel !== "number" || typeof value.maxLevel !== "number") return undefined;
  return parseGameLevelRestriction(String(value.minLevel), String(value.maxLevel)) ?? undefined;
}
