import { useId, useState } from "react";
import type { LeagueHistory } from "../../types/levelsInfoOverlay";
import { leagueMonths, roundLeaguePoints } from "../cabinet/community-feed/communityRankingModel";
import { getCommunityRatingMonthLabel } from "../cabinet/community-feed/useCommunityRatingMonth";
import { RankingPointsIcon } from "../cabinet/community-feed/RankingPointsIcon";

const year = new Intl.DateTimeFormat("ru-RU", { year: "numeric", timeZone: "Europe/Moscow" });
const points = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });
const windowSize = 3;

type Score = number | null | "loading" | "error";

export function LeagueHistoryChart({ history }: { history: LeagueHistory }) {
  const id = useId();
  const months = leagueMonths(history.latestMonth).reverse();
  const lastStart = Math.max(0, months.length - windowSize);
  const selected = history.selectedMonth ?? history.latestMonth;
  const [start, setStart] = useState(Math.min(lastStart, Math.max(0, months.indexOf(selected) - 1)));
  const [open, setOpen] = useState(false);
  const [scores, setScores] = useState<Record<number, Score>>({});
  const visible = months.slice(start, start + windowSize);

  function showWindow(index: number) {
    setStart(index);
    // Keep only this player's values for the lifetime of the card.
    for (const month of months.slice(index, index + windowSize)) {
      if (month in scores && scores[month] !== "error") continue;
      setScores(previous => ({ ...previous, [month]: "loading" }));
      void history.loadScore(month).then(
        score => setScores(previous => ({ ...previous, [month]: score })),
        () => setScores(previous => ({ ...previous, [month]: "error" })),
      );
    }
  }

  // Use the same displayed totals for the graph, labels and month-to-month changes.
  const values = visible.map(month => {
    const score = scores[month];
    return typeof score === "number" ? roundLeaguePoints(score) : score;
  });
  const numbers = values.filter((value): value is number => typeof value === "number");
  const min = numbers.length ? Math.min(...numbers) : 0;
  const range = Math.max(min, ...numbers) - min;
  const x = (index: number) => 100 * (index + 0.5) / visible.length;
  const y = (value: number) => range ? 80 - (value - min) / range * 52 : 54;
  const years = [...new Set(visible.map(month => year.format(month)))].join("–");
  const loading = values.includes("loading");
  const failed = values.includes("error");

  return (
    <>
      <button
        type="button" className="rating-history-toggle" aria-expanded={open} aria-controls={id}
        aria-label={open ? "Скрыть график очков по месяцам" : "Показать график очков по месяцам"}
        onClick={() => {
          if (!open) showWindow(start);
          setOpen(!open);
        }}
      >
        <svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 4v14a2 2 0 0 0 2 2h16M7 14l4-5 4 3 6-7M16 5h5v5" />
        </svg>
      </button>
      <section id={id} hidden={!open} className="rating-history" aria-label="График очков по месяцам">
        <div className="rating-history-head">
          <div>
            <strong>Очки по месяцам</strong>
            <span>{years}</span>
          </div>
          {lastStart > 0 && <>
            <button type="button" disabled={!start} aria-label="На месяц назад" onClick={() => showWindow(start - 1)}>‹</button>
            <button type="button" disabled={start === lastStart} aria-label="На месяц вперёд" onClick={() => showWindow(start + 1)}>›</button>
          </>}
        </div>
        <div aria-live="polite" aria-busy={loading}>
          {loading ? <p>Загружаем очки…</p> : !numbers.length && !failed ? <p>За эти месяцы нет результатов.</p> : (
            <div className="rating-history-plot">
              <svg viewBox="0 0 100 96" width="100%" height="96" preserveAspectRatio="none" aria-hidden="true">
                {values.map((value, i) => {
                  const prev = values[i - 1];
                  if (typeof value !== "number" || typeof prev !== "number") return null;
                  return <line key={visible[i]} x1={x(i - 1)} y1={y(prev)} x2={x(i)} y2={y(value)}
                    stroke="#8766eb" strokeWidth="2" vectorEffect="non-scaling-stroke" />;
                })}
              </svg>
              {visible.map((month, i) => {
                const value = values[i];
                const prev = values[i - 1];
                const diff = typeof value === "number" && typeof prev === "number"
                  ? value - prev : null;
                return (
                  <div key={month} className="rating-history-month" data-selected={month === history.selectedMonth}>
                    <span>{getCommunityRatingMonthLabel(month)}</span>
                    {typeof value === "number" ? (
                      <strong style={{ top: y(value) }}>
                        <RankingPointsIcon />{points.format(value)}
                      </strong>
                    ) : <small>{value === "error" ? "Недоступно" : "Нет данных"}</small>}
                    {diff != null && (
                      <span className="rating-history-change" data-sign={Math.sign(diff)}>
                        <span className="rating-history-sr">Изменение к прошлому месяцу в очках </span>
                        {diff > 0 ? "+" : diff < 0 ? "−" : ""}{points.format(Math.abs(diff))}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          {failed && !loading && <button type="button" className="rating-history-retry" onClick={() => showWindow(start)}>Повторить загрузку</button>}
        </div>
      </section>
    </>
  );
}
