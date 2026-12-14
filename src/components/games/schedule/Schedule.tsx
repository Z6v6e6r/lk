import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from "react";
import type { SubscriptionPricePreview } from "../subscriptionPricePreview";
import type { GamePlayFormat, Studio } from "../../../utils/apiClient";
import { EventCalendarIcon, TrainingPeopleIcon } from "./ScheduleIcons";
import backIcon from "./game-schedule-back.svg";
import chevron from "./game-schedule-station-chevron.svg";
import "./Schedule.css";

function courtLabel(name: string) {
  const match = name.match(
    /^корт\s*№?\s*(\d+)\s*(?:для игры [12] на [12])?\s*\(?(панорамик|сингл|открытый)?\)?$/iu,
  );
  return match
    ? { title: "Корт №" + match[1], type: match[2]?.replace(/^./u, (c) => c.toUpperCase()) }
    : { title: name, type: undefined };
}

function Level({ label }: { label: string }) {
  return (
    <span className="game-schedule-level-mark">
      <span>{label[0]}</span>
      {label.endsWith("+") && <sup>+</sup>}
    </span>
  );
}

export function ScheduleHeader({
  title,
  back,
  busy,
  summary,
}: {
  title: string;
  back: () => void;
  busy?: boolean;
  summary?: {
    station: string;
    court?: string;
    when: string;
    format: string;
    level?: string;
    visibility?: string;
  };
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.closest(".game-schedule-wizard")?.scrollIntoView({ block: "start" });
  }, [title]);
  return (
    <div className="game-schedule-top">
      <header className="game-schedule-header">
        <button
          type="button"
          className="game-schedule-back"
          data-lk-leave-action={!summary ? "GAME_BACK" : undefined}
          aria-label="Назад"
          onClick={back}
          disabled={busy}
        >
          <img src={backIcon} width={32} height={32} alt="" />
        </button>
        <h1 tabIndex={-1} ref={heading}>
          {title}
        </h1>
      </header>
      {summary && (
        <section className="game-schedule-card game-schedule-summary" aria-label="Выбранная игра">
          <strong title={summary.court}>
            {summary.station}
            {summary.court && " · " + summary.court}
          </strong>
          <button type="button" onClick={back} disabled={busy}>
            Изменить
          </button>
          <span>
            <EventCalendarIcon />
            {summary.when}
          </span>
          <span>
            {summary.level && (
              <>
                <svg viewBox="0 0 16 12" className="game-schedule-level-icon" aria-hidden="true">
                  {[0, 1, 2, 3].map((i) => (
                    <rect
                      key={i}
                      x={i * 4.25}
                      y="1.5"
                      width="3.2"
                      height="9"
                      rx=".65"
                      fill="currentColor"
                      opacity={1 - i * 0.25}
                    />
                  ))}
                </svg>
                {summary.level}
              </>
            )}
          </span>
          <span>
            <TrainingPeopleIcon />
            {summary.format}
          </span>
          <span>
            {summary.visibility && (
              <>
                <svg aria-hidden="true" viewBox="0 0 16 16" stroke="currentColor" fill="none">
                  <circle cx="8" cy="8" r="6.5" />
                  <ellipse cx="8" cy="8" rx="3" ry="6.5" />
                  <path d="M1.5 8h13" />
                </svg>
                {summary.visibility}
              </>
            )}
          </span>
        </section>
      )}
    </div>
  );
}

function stationDetails(studio: Studio) {
  if (studio.isActive === false) return "Скоро открытие";
  return [
    studio.panoramicCourtsCount && "панорамик: " + studio.panoramicCourtsCount,
    studio.singleCourtsCount && "сингл: " + studio.singleCourtsCount,
    studio.outdoorCourtsCount && "открытый: " + studio.outdoorCourtsCount,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function ClubPicker({
  cities,
  search,
  onSearch,
  choose,
  mapOpen,
  toggleMap,
  map,
  loading,
  error,
  back,
}: {
  cities: [string, Studio[]][];
  search: string;
  onSearch: (text: string) => void;
  choose: (station: Studio) => void;
  mapOpen: boolean;
  toggleMap: () => void;
  map: ReactNode;
  loading: boolean;
  error: string | null;
  back: () => void;
}) {
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const id = useId();
  return (
    <div className="game-schedule-wizard">
      <ScheduleHeader title="Выберите клуб" back={back} />
      <section className="game-schedule-stack" aria-label="Клубы">
        <div className="game-schedule-club-tools">
          <input
            type="search"
            className="game-schedule-input"
            aria-label="Найти клуб"
            placeholder="Найти клуб"
            value={search}
            onChange={(event) => {
              onSearch(event.target.value);
              if (event.target.value.trim()) setCollapsed([]);
            }}
          />
          <button
            type="button"
            className="game-schedule-map-toggle"
            aria-expanded={mapOpen}
            onClick={toggleMap}
          >
            Карта
          </button>
        </div>
        {map}
        {loading ? (
          <p role="status">Загрузка...</p>
        ) : error ? (
          <p role="alert">{error}</p>
        ) : !cities.length ? (
          <p role="status">Ничего не найдено</p>
        ) : (
          cities.map(([city, studios], i) => {
            const open = !collapsed.includes(city);
            return (
              <div className="game-schedule-station-list" key={city}>
                <h2 className="game-schedule-city-heading">
                  <button
                    type="button"
                    className="game-schedule-disclosure"
                    aria-controls={id + i}
                    aria-expanded={open}
                    onClick={() =>
                      setCollapsed(open ? [...collapsed, city] : collapsed.filter((c) => c !== city))
                    }
                  >
                    <span>{city}</span>
                    <img src={chevron} width={16} height={28} alt="" />
                  </button>
                </h2>
                <div id={id + i} className="game-schedule-station-panel" hidden={!open}>
                  {studios.map((studio) => {
                    const details = stationDetails(studio);
                    const address = studio.address?.split(",").map((s) => s.trim());
                    if (address?.length > 1 && address[0].replace(/^г\.?\s*/iu, "") === city) address.shift();
                    const inactive = studio.isActive === false;
                    return (
                      <button
                        key={studio.id}
                        type="button"
                        className="game-schedule-card game-schedule-link game-schedule-station-card"
                        aria-label={studio.name}
                        aria-describedby={id + "-" + studio.id}
                        disabled={inactive}
                        onClick={() => choose(studio)}
                      >
                        <span>
                          <strong>{studio.name}</strong>
                          <span className="game-schedule-station-details" id={id + "-" + studio.id}>
                            {studio.address && (
                              <small className="game-schedule-station-meta">{address.join(", ")}</small>
                            )}
                            {details && (
                              <small className={inactive ? undefined : "game-schedule-station-meta"}>
                                {details}
                              </small>
                            )}
                          </span>
                        </span>
                        {!inactive && <img src={chevron} width={16} height={28} alt="" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })
        )}
      </section>
    </div>
  );
}

type ScheduleProps = {
  format: GamePlayFormat;
  doubles: boolean;
  singles: boolean;
  onFormat: (format: GamePlayFormat) => void;
  duration: number;
  onDuration: (minutes: number) => void;
  dates: Date[];
  dateIndex: number;
  dateRef: Ref<HTMLDivElement>;
  onDate: (index: number) => void;
  times: string[];
  time: string | null;
  endTime: (time: string, duration: number) => string;
  onTime: (time: string) => void;
  clearTime: () => void;
  courts: { id: string; name: string }[];
  courtId: string | null;
  onCourt: (id: string) => void;
  clearCourt: () => void;
  outdoor: (name: string) => boolean;
  explainOutdoor: () => void;
  loading: boolean;
  error: string | null;
  empty: string | null;
  disabled: boolean;
  next: () => void;
  when: string;
  children: ReactNode;
};

export function Schedule({ dateRef, ...p }: ScheduleProps) {
  const months = new Map<string, number[]>();
  p.dates.forEach((date, index) => {
    const month = date.toLocaleDateString("ru-RU", { month: "long" });
    if (!months.has(month)) months.set(month, []);
    months.get(month)!.push(index);
  });
  const selectedCourt = p.courts.find((court) => court.id === p.courtId);
  const count = p.courts.length;
  const plural = new Intl.PluralRules("ru-RU").select(count);
  const ready = !p.loading && !p.error;
  return (
    <section className="game-schedule-stack game-schedule-settings" aria-label="Параметры игры">
      <div className="game-schedule-settings-section">
        <h2 className="game-schedule-settings-heading">Формат игры</h2>
        <div className="game-schedule-formats" role="group" aria-label="Формат игры">
          {(["doubles", "singles"] as const).map((format) => (
            <button
              type="button"
              key={format}
              aria-pressed={p.format === format}
              disabled={!p[format]}
              onClick={() => p.onFormat(format)}
            >
              {format === "doubles" ? "2 на 2" : "1 на 1"}
            </button>
          ))}
        </div>
      </div>
      <div className="game-schedule-settings-section">
        <h2 className="game-schedule-settings-heading">Продолжительность</h2>
        <div className="game-schedule-durations" role="group" aria-label="Продолжительность">
          {[60, 90, 120].map((d) => (
            <button type="button" key={d} aria-pressed={p.duration === d} onClick={() => p.onDuration(d)}>
              {d} мин
            </button>
          ))}
        </div>
      </div>
      <div className="game-schedule-settings-section">
        <h2 className="game-schedule-settings-heading">Дата игры</h2>
        <div className="game-schedule-days" role="group" aria-label="Дата игры" ref={dateRef}>
          {Array.from(months, ([month, indices]) => (
            <div className="game-schedule-month-group" key={month} role="group" aria-label={month}>
              <span className="game-schedule-month" aria-hidden="true">
                {month}
              </span>
              <div className="game-schedule-month-dates">
                {indices.map((i) => (
                  <button
                    key={i}
                    type="button"
                    data-date-index={i}
                    aria-pressed={p.dateIndex === i}
                    aria-label={p.dates[i].toLocaleDateString("ru-RU", {
                      weekday: "short",
                      day: "numeric",
                      month: "short",
                    })}
                    onClick={() => p.onDate(i)}
                  >
                    <small>
                      {p.dates[i].toLocaleDateString("ru-RU", { weekday: "short" }).replace(".", "")}
                    </small>
                    <strong>{String(p.dates[i].getDate()).padStart(2, "0")}</strong>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className="game-schedule-settings-section">
        <h2 className="game-schedule-settings-heading">Время начала</h2>
        {p.loading ? (
          <p role="status">Загрузка времени…</p>
        ) : p.error ? (
          <p role="alert">{p.error}</p>
        ) : (
          p.empty && <p role="status">{p.empty}</p>
        )}
        {ready && !!p.times.length && (
          <div className="game-schedule-times" role="group" aria-label="Свободные слоты">
            {p.times.map((time) => (
              <div className="game-schedule-pick" key={time}>
                <button
                  type="button"
                  aria-pressed={time === p.time}
                  aria-label={time + "–" + p.endTime(time, p.duration)}
                  onClick={() => p.onTime(time)}
                >
                  {time}
                </button>
                {time === p.time && (
                  <button type="button" aria-label="Сбросить выбранное время" onClick={p.clearTime}>
                    ×
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="game-schedule-settings-section">
        <div className="game-schedule-settings-row">
          <h2 className="game-schedule-settings-heading">Корты</h2>
          {ready && count > 0 && (
            <span>
              Доступно: {count} {plural === "one" ? "корт" : plural === "few" ? "корта" : "кортов"}
            </span>
          )}
        </div>
        <div className="game-schedule-courts" role="group" aria-label="Корты">
          {ready &&
            p.courts.map((court) => {
              const { title, type } = courtLabel(court.name);
              const selected = p.courtId === court.id;
              return (
                <div key={court.id} className="game-schedule-pick">
                  <button
                    type="button"
                    aria-pressed={selected}
                    aria-label={title}
                    aria-description={type}
                    onClick={() => p.onCourt(court.id)}
                  >
                    <strong>{title}</strong>
                    {type && <small>{type}</small>}
                  </button>
                  {selected && (
                    <button type="button" aria-label="Сбросить выбранный корт" onClick={p.clearCourt}>
                      ×
                    </button>
                  )}
                  {p.outdoor(court.name) && (
                    <button
                      type="button"
                      className="schedule-outdoor"
                      aria-label={"Пояснение по корту " + court.name}
                      onClick={p.explainOutdoor}
                    >
                      ?
                    </button>
                  )}
                </div>
              );
            })}
        </div>
      </div>
      {p.children}
      <button
        className="game-schedule-primary game-schedule-continue"
        aria-label="Продолжить"
        type="button"
        disabled={p.disabled}
        onClick={p.next}
      >
        <strong>Продолжить</strong>
        <span>
          {!p.disabled && selectedCourt
            ? p.when + " · " + courtLabel(selectedCourt.name).title
            : "Выберите корт и время начала"}
        </span>
      </button>
    </section>
  );
}

export function GameLevels({
  labels,
  min,
  max,
  active,
  select,
  summary,
}: {
  labels: string[];
  min: number;
  max: number;
  active: boolean;
  select: (index: number) => void;
  summary: string;
}) {
  return (
    <section className="game-schedule-card game-schedule-stack">
      <div className="game-schedule-settings-row">
        <h2 className="game-schedule-settings-heading">Уровень игроков</h2>
        <span aria-live="polite">{summary}</span>
      </div>
      <div className="game-schedule-levels" role="group" aria-label="Уровень игры">
        {labels.map((label, index) => (
          <button
            key={label}
            type="button"
            aria-label={label}
            aria-pressed={active && index >= min && index <= max}
            onClick={() => select(index)}
          >
            <Level label={label} />
          </button>
        ))}
      </div>
      <small className="game-schedule-review-note">
        Нажимайте на край диапазона, чтобы менять уровень игроков.
      </small>
    </section>
  );
}

// Display only the quote validated for this subscription and current selection.
export function ScheduleQuote({ name, preview }: { name: string; preview?: SubscriptionPricePreview }) {
  const amount = preview?.state === "available" ? preview.amountMinor : null;
  return (
    <span className="schedule-quote" aria-live="polite">
      <span>
        {name}
        {amount == null ? (
          <small>{preview?.label || "Стоимость не подтверждена"}</small>
        ) : (
          preview?.detail && <small>{preview.detail}</small>
        )}
      </span>
      {amount != null && (
        <span className="schedule-amount">
          {new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format(amount / 100)} ₽
        </span>
      )}
    </span>
  );
}
