// GamePayerChoice and MatrixPaymentOptions from preview 02000ad7.
// The game owns eligibility, prices, selection and the original submit action.
import { useId } from "react";
import type { SubscriptionPricePreview } from "./subscriptionPricePreview";
import skin from "./game-payment-matrix.css?inline";

type Right = {
  subscriptionId: string;
  name: string;
  balanceLabel: string;
  residencyGameCandidate?: boolean;
};

type Prices = {
  options: Right[];
  preview: { bySubscriptionId: Record<string, SubscriptionPricePreview> };
  share: number | null;
  count: number;
};

function price(amount: number | null) {
  return amount == null ? "Цена уточняется" : amount.toLocaleString("ru-RU") + " ₽";
}

function rights({ options, preview }: Prices) {
  return options.map(option => {
    const quote = preview.bySubscriptionId[option.subscriptionId];
    const available = quote?.state === "available" && quote.amountMinor != null;
    return {
      id: option.subscriptionId,
      kind: option.residencyGameCandidate ? "residency" : "subscription",
      title: option.name,
      detail: available ? [option.balanceLabel, quote.detail].filter(Boolean).join(" · ")
        : quote?.label || "Стоимость не подтверждена",
      amount: available ? price(quote.amountMinor! / 100) : "—",
      base: available && quote.discounted && quote.basePriceMinor != null ? price(quote.basePriceMinor / 100) : null,
      available,
    };
  });
}

export function GamePayerChoice(props: Prices & {
  split: boolean;
  court: number | null;
  onChange: (mode: "split" | "self") => void;
}) {
  const name = useId();
  const { split, court, count, share, onChange } = props;
  return <fieldset className="matrix-game-payers">
    <style>{skin}</style>
    <legend>Кто оплачивает игру?</legend>
    <label className={`matrix-payer matrix-payer--personal ${split ? "is-selected" : ""}`}>
      <input type="radio" name={name} checked={split} onChange={() => onChange("split")} value="split" />
      <span className="matrix-payer-copy"><strong>Плачу за себя</strong>
        <span>1 из {count} игроков · все варианты личной оплаты</span>
        <span className="matrix-quarter-prices" role="group" aria-label="Варианты стоимости личной доли">
          <span className="matrix-quarter-row matrix-quarter-row--base">
            <span><b>1/{count} стоимости корта</b><small>Разовое участие</small></span>
            <span className="matrix-quarter-price"><strong>{price(share)}</strong></span>
          </span>
          {rights(props).map(row => (
            <span key={row.id} className={`matrix-quarter-row matrix-quarter-row--${row.kind} ${row.available ? "" : "is-unavailable"}`}>
              <span><b>{row.title}</b><small>{row.detail}</small></span>
              <span className="matrix-quarter-price">{row.base && <del>{row.base}</del>}<strong>{row.amount}</strong></span>
            </span>
          ))}
        </span>
      </span>
    </label>
    <label className={`matrix-payer ${split ? "" : "is-selected"}`}>
      <input type="radio" name={name} checked={!split} onChange={() => onChange("self")} value="self" />
      <span className="matrix-payer-copy"><strong>Плачу за всех</strong><span>Полная оплата за {count} игроков</span>
        <em>Скидки по подписке и абонементы не применяются</em></span>
      <span className="matrix-payer-price"><strong>{price(court)}</strong></span>
    </label>
  </fieldset>;
}

export function MatrixPaymentOptions(props: Prices & {
  wholeCourt?: boolean;
  promo?: boolean;
  ordinaryDisabled?: boolean;
  selected: string | null | undefined;
  disabled: boolean;
  onChange: (id: string | null) => void;
}) {
  const name = useId();
  const { count, share, wholeCourt, promo, selected, disabled, onChange } = props;
  const ordinary = {
    id: null, kind: "full", available: !props.ordinaryDisabled, base: null,
    amount: props.ordinaryDisabled ? "—" : price(share),
    title: wholeCourt ? `Полная оплата за ${count} игроков` : "Разовое участие",
    detail: wholeCourt ? (promo ? "По промокоду" : "") : `Моя доля 1/${count} стоимости`,
  };
  return <>
    <style>{skin}</style>
    {wholeCourt && <p className="matrix-notice">Полная оплата корта: подписка, Резидентство и абонементы не применяются.</p>}
    <fieldset className="matrix-options" disabled={disabled}>
      <legend>Выберите способ записи</legend>
      {[ordinary, ...(wholeCourt ? [] : rights(props))].map(row => {
        const checked = row.id === selected && row.available;
        return <label key={row.id == null ? "full" : "right-" + row.id}
          className={`matrix-option matrix-option--${row.kind} ${checked ? "is-selected" : ""}`}>
          <input type="radio" name={name} checked={checked} disabled={!row.available} onChange={() => onChange(row.id)} />
          <span className="matrix-option-copy"><strong>{row.title}</strong>{row.detail && <span>{row.detail}</span>}</span>
          <span className="matrix-option-value">
            {row.base && <span className="matrix-base-price matrix-option-base-price"><span>Полная цена</span><del>{row.base}</del></span>}
            <strong>{row.amount}</strong>
          </span>
        </label>;
      })}
    </fieldset>
  </>;
}
