import type { PadelGameRecord, PlayerLevel } from "../../utils/apiClient";

// A payment return can replace a pending seat without a new admission check.
// Carry the same client's stored fields through the full-roster PATCH only.
export function membershipLevel(
  clientId: string | null | undefined,
  game: Pick<PadelGameRecord, "participants" | "waitlist">,
  level: Pick<PlayerLevel, "rating" | "ratingNumeric">,
) {
  if (level.rating || level.ratingNumeric != null || !clientId) {
    return { rating: level.rating, ratingNumeric: level.ratingNumeric };
  }
  const previous = game.participants?.find(player => player.id === clientId)
    ?? game.waitlist?.find(player => player.id === clientId);
  return { rating: previous?.rating ?? null, ratingNumeric: previous?.ratingNumeric ?? null };
}
