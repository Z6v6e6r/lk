import { useEffect, useMemo, useState } from "react";
import { CLUB_ON_SITE_BOOKING } from "../../consts/api_config";
import { canonicalPlayerLevels, type PadelGamePlayer, type PadelLiveRatingItem } from "../../utils/apiClient";
import { readAuthToken } from "../../utils/authTokenStorage";

type Player = PadelGamePlayer | null | undefined;

// Only for rendering. Never merge late ratings into a game used for PATCH or checkout.
export function useGameRosterLevels(gameId: string | null | undefined, players: Player[]) {
  const session = gameId ? readAuthToken() : null;
  const ids = JSON.stringify([...new Set(players.map(player => player?.id?.trim()).filter(Boolean))].sort());
  const view = useMemo(() => ({
    ids: JSON.parse(ids) as string[],
    current: () => !!gameId && !!session && session === readAuthToken(),
  }), [gameId, ids, session]);
  const [result, setResult] = useState<{ view: typeof view; levels: Map<string, PadelLiveRatingItem> }>();

  useEffect(() => {
    if (!view.current() || !view.ids.length) return;
    let active = true;
    // Allow the initial snapshot and the fresh roster to settle. Don't abort a
    // shared read when a card closes or a player moves between lists.
    const timer = setTimeout(() => {
      if (!view.current()) return;
      void canonicalPlayerLevels(view.ids, session, "refresh").then(levels => {
        if (active && view.current()) setResult({ view, levels });
      }).catch(() => { /* An optional display read cannot fail the game action. */ });
    }, 150);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [session, view]);

  return (player: Player) => {
    const level = player?.id && result?.view === view && view.current()
      ? result.levels.get(player.id.trim()) : undefined;
    return {
      rating: level?.rating ?? (CLUB_ON_SITE_BOOKING ? player?.rating ?? null : null),
      ratingNumeric: level?.ratingNumeric ?? (CLUB_ON_SITE_BOOKING ? player?.ratingNumeric ?? null : null),
    };
  };
}
