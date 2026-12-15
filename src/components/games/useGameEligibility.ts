import { useEffect, useMemo, useState } from "react";
import { CLUB_ON_SITE_BOOKING, LEGACY_ROSTER_BRIDGE_ENABLED } from "../../consts/api_config";
import { readAuthToken } from "../../utils/authTokenStorage";
import { apiFetchPadelGameLevelEligibility, type PadelGameRecord } from "../../utils/apiClient";
import { readPublicGameInvitationId } from "../../utils/gameLevelDelivery";

export const gameLevelEnabled = !CLUB_ON_SITE_BOOKING && import.meta.env.VITE_LK_GAME_LEVEL_SPLIT_ENABLED === "true";

export function useGameEligibility(game: PadelGameRecord | null | undefined, actor: string | null | undefined,
  intent: "join" | "waitlist", required: boolean) {
  const active = gameLevelEnabled && required;
  const session = active && LEGACY_ROSTER_BRIDGE_ENABLED ? readAuthToken() : null;
  const id = game?.id;
  const url = active && id ? new URL(window.location.href) : null;
  const invitationId = url && id && intent === "join"
    ? readPublicGameInvitationId(url, "/game_join", id)
      ?? (url.searchParams.get("openGameId") === id ? url.searchParams.get("invitationId") : null)
    : null;
  const version = JSON.stringify([game?.updatedAt, game?.settings]);
  const request = useMemo(() => active && session && actor && id
    ? { id, session, actor, intent, invitationId, version } : null,
  [active, session, actor, id, intent, invitationId, version]);
  const [reply, setReply] = useState<{
    request: NonNullable<typeof request>;
    status: Awaited<ReturnType<typeof apiFetchPadelGameLevelEligibility>>;
  }>();
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    const finish = (status: NonNullable<typeof reply>["status"]) => {
      if (!controller.signal.aborted && request.session === readAuthToken()) setReply({ request, status });
    };
    void apiFetchPadelGameLevelEligibility(request.id, request.invitationId, request.intent, controller.signal)
      .then(finish, () => finish("unavailable"));
    return () => controller.abort();
  }, [request]);
  const status = !active ? "allowed" : !request ? "unavailable"
    : reply?.request === request ? reply.status : "loading";
  return { allowed: status === "allowed", invitationId, message: {
    loading: "Проверяем допуск по уровню…",
    unavailable: "Не удалось проверить допуск. Обновите игру.",
    denied: "Ваш уровень вне допустимого диапазона игры.",
    unknown: "Уровень пока не определён. Укажите его в профиле.",
    conflict: "Не удалось однозначно определить профиль. Обратитесь в поддержку.",
    allowed: "",
  }[status] };
}
