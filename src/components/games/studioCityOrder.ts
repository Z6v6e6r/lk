export const STUDIO_CITY_PRIORITY = new Map<string, number>([
  ["москва", 0],
  ["люберцы", 1],
  ["завидово", 2],
  ["санкт-петербург", 3],
  ["сириус", 4],
  ["сочи", 4],
]);

/** Order the create-game city groups; Lyubertsy goes directly above Zavidovo. */
export function compareStudioCities(left: string, right: string): number {
  const leftPriority = STUDIO_CITY_PRIORITY.get(left.toLowerCase()) ?? Number.MAX_SAFE_INTEGER;
  const rightPriority = STUDIO_CITY_PRIORITY.get(right.toLowerCase()) ?? Number.MAX_SAFE_INTEGER;
  if (leftPriority !== rightPriority) return leftPriority - rightPriority;
  return left.localeCompare(right, "ru");
}
