import { useId } from "react";
import type { BookingMethod } from "./BookingChoices";

export function GamePayerChoice({ split, count, share, total, methods, choose, more }: {
  split: boolean;
  count: number;
  share: string;
  total: string;
  methods: BookingMethod[];
  choose: (value: "split" | "self") => void;
  more?: () => void;
}) {
  const name = useId();
  return <fieldset className="matrix-game-payers">
    <legend>Кто оплачивает игру?</legend>
    <label className={`matrix-payer matrix-payer--personal ${split ? "is-selected" : ""}`}>
      <input type="radio" name={name} checked={split} onChange={() => choose("split")} value="split" />
      <span className="matrix-payer-copy"><strong>Плачу за себя</strong>
        <span>1 из {count} игроков · все варианты личной оплаты</span>
        <span className="matrix-quarter-prices" role="group" aria-label="Варианты стоимости личной доли">
          <span className="matrix-quarter-row matrix-quarter-row--base">
            <span><b>{count === 4 ? "¼" : "½"} стоимости корта</b><small>Без применения льгот</small></span>
            <span className="matrix-quarter-price"><strong>{share}</strong></span>
          </span>
          {methods.map(method => <span key={method.id} className="matrix-quarter-row">
            <span><b>{method.title}</b><small>{method.detail}</small></span>
            <span className="matrix-quarter-price">{method.original && <del>{method.original}</del>}<strong>{method.value}</strong></span>
          </span>)}
        </span>
      </span>
    </label>
    <label className={`matrix-payer ${split ? "" : "is-selected"}`}>
      <input type="radio" name={name} checked={!split} onChange={() => choose("self")} value="self" />
      <span className="matrix-payer-copy"><strong>Плачу за всех</strong><span>Полная оплата за {count} игроков</span>
        <em>Скидки, подписка и абонементы не применяются</em></span>
      <span className="matrix-payer-price"><strong>{total}</strong></span>
    </label>
    {more && <button type="button" className="game-summary-edit-button" onClick={more}>Условия подписки</button>}
  </fieldset>;
}
