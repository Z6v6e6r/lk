import { useEffect, useLayoutEffect, useState, type RefObject } from "react";
import { TENANT_KEY } from "../../consts/api_config";
import { getServ2Origin, request } from "../../utils/apiClient";
import { appendCurrentAuthModeToNavigableUrl } from "../../utils/authMode";
import { DEFAULT_PUBLIC_TOURNAMENT_SIGNUP_PATH } from "../../utils/tournamentSignupEntry";
import { hasStageSpace, leagueDivision, upcomingStages, type Stage } from "./leagueStages";

type Props = { raw: unknown; event: string; exercise: string; confirmation: RefObject<HTMLDivElement | null> };

export function NextLeagueStage({ raw, event, exercise, confirmation }: Props) {
  const division = leagueDivision(raw);
  const [next, setNext] = useState<Stage | null>(null);
  useLayoutEffect(() => {
    // Reveal the confirmation once, never jump again when the feed responds.
    const notice = confirmation.current;
    if (division && notice && notice.getBoundingClientRect().top < 0) {
      notice.scrollIntoView({ block: "start", behavior: "instant" });
    }
  }, [confirmation, division]);
  useEffect(() => {
    if (!division) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 9000);
    const options = { method: "GET", signal: controller.signal, auth: false, retries: 0,
      cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer" } as const;
    async function findStage(id: string) {
      const feed = await request<unknown>(`/lk/communities/${encodeURIComponent(id)}/feed?limit=100`,
        { ...options, baseUrl: getServ2Origin() });
      if (feed.error || controller.signal.aborted) return;
      for (const stage of upcomingStages(feed.data, id, event, exercise)) {
        const viva = await request<unknown>(`/end-user/api/v1/${TENANT_KEY}/exercises/${stage.exerciseId}`, options);
        if (controller.signal.aborted) return;
        if (!viva.error && hasStageSpace(stage, viva.data)) {
          setNext(stage);
          return;
        }
      }
    }
    void findStage(division.id).catch(() => undefined).finally(() => window.clearTimeout(timeout));
    return () => { window.clearTimeout(timeout); controller.abort(); };
  }, [division, event, exercise]);

  useEffect(() => {
    if (!next) return;
    const until = Math.min(next.from, Date.now() + 120_000);
    const expire = () => { if (Date.now() >= until) setNext(null); };
    const timer = window.setTimeout(() => setNext(null), Math.max(0, until - Date.now()));
    document.addEventListener("visibilitychange", expire);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", expire);
    };
  }, [next]);

  if (!division || !next) return null;
  const date = new Date(next.from);
  const url = new URL(DEFAULT_PUBLIC_TOURNAMENT_SIGNUP_PATH, window.location.origin);
  url.searchParams.set("tournamentId", next.id);
  url.searchParams.set("date", date.toLocaleDateString("sv-SE", { timeZone: "Europe/Moscow" }));
  const time = date.toLocaleString("ru-RU", {
    timeZone: "Europe/Moscow", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit",
  });
  return (
    <aside className="tournament-signup-next" aria-label="Следующий этап" aria-live="polite">
      <strong>Следующий этап Новогодней лиги · {division.name}</strong>
      <span>{next.station} · {time} МСК</span>
      <span>Сыграй четыре турнира в одном дивизионе и получи +150 очков.</span>
      <a href={appendCurrentAuthModeToNavigableUrl(url).toString()}>Посмотреть этап и условия участия →</a>
    </aside>
  );
}
