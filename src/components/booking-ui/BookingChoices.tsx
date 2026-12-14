import { Fragment, useId, useState, type ReactNode } from "react";

export type BookingMethod = {
  id: string;
  title: string;
  detail?: string;
  value: string;
  original?: string;
  disabled?: boolean;
  offer?: boolean;
  terms?: string;
  confirm?: string;
  run: () => void;
};

type Props = {
  service: "game" | "training" | "tournament";
  methods: BookingMethod[];
  wholeCourt?: boolean;
  join?: boolean;
  onPick?: (id: string) => void;
  notice?: ReactNode;
  extra?: ReactNode;
};

const labels = { game: "Игра", training: "Групповая тренировка", tournament: "Турнир" };

// A choice belongs to the current terms only. The host also keys the component
// by actor and booking target. Never retain a callback from a previous render.
export function BookingChoices(props: Props) {
  const { methods } = props;
  if (!methods.length) return <p role="status">Способы записи пока недоступны</p>;
  if (new Set(methods.map(m => m.id)).size !== methods.length) {
    return <p role="alert">Не удалось различить способы записи. Обновите варианты.</p>;
  }
  return <MethodList {...props} />;
}

function MethodList({ service, methods, wholeCourt, join, onPick, notice, extra }: Props) {
  const name = useId();
  const [selected, select] = useState<string | null>(null);
  const choice = selected === null
    ? methods.find(m => !m.offer && !m.disabled)
    : methods.find(m => JSON.stringify(m) === selected && !m.disabled);
  return <section className="matrix-payment" aria-label={`Способы записи: ${labels[service]}`}>
    {wholeCourt && <p className="matrix-notice">Полная оплата корта: подписка, Резидентство и абонементы не применяются.</p>}
    {notice}
    <fieldset className="matrix-options">
      <legend>Выберите способ записи</legend>
      {methods.map((method, index) => <Fragment key={method.id}>
        {method.offer && !methods[index - 1]?.offer && (
          <div className="matrix-method-group-label">Записаться с дополнительными опциями</div>
        )}
        <label className={`matrix-option${choice === method ? " is-selected" : ""}`}>
          <input type="radio" name={name} value={method.id} checked={choice === method}
            disabled={method.disabled} onChange={() => { select(JSON.stringify(method)); onPick?.(method.id); }} />
          <span className="matrix-option-copy">
            <strong>{method.title}</strong>
            {method.detail && <span>{method.detail}</span>}
          </span>
          <span className="matrix-option-value">
            {method.original && <span className="matrix-base-price matrix-option-base-price">
              <span>Полная цена</span><del>{method.original}</del>
            </span>}
            <strong>{method.value}</strong>
          </span>
        </label>
      </Fragment>)}
    </fieldset>
    {!wholeCourt && <details className="matrix-unavailable">
      <summary>Применимость льгот</summary>
      <ul><li>Скидки подписки и Резидентства не суммируются.</li>
        <li>Доступность зависит от события, тарифа и остатка лимита.</li></ul>
    </details>}
    {extra}
    <div className="matrix-booking-footer">
      {choice?.offer && <p role="status">Цена участия ориентировочная и зависит от тарифа и доступного лимита. Оформление оплачивается отдельно.</p>}
      <button type="button" className="matrix-confirm" disabled={!choice}
        data-lk-leave-action={join && !choice?.offer ? "GAME_JOIN" : undefined}
        onClick={() => choice?.run()}>
        {choice?.confirm || "Подтвердить запись"}
      </button>
      <details className="matrix-booking-terms">
        <summary>Условия записи<span aria-hidden="true">⌄</span></summary>
        <p>{wholeCourt ? "Стоимость оплачивается полностью за всех игроков. Льготы не расходуются."
          : "Выбран один способ записи. Скидки подписки и Резидентства не суммируются. Абонемент списывается только при выборе абонемента."}</p>
      </details>
    </div>
  </section>;
}
