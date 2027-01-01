// GamePayerChoice and MatrixPaymentOptions from preview 02000ad7.
// The game owns eligibility, prices, selection and the original submit action.
import { useId, useState } from "react";
import type { SubscriptionPricePreview } from "./subscriptionPricePreview";
import { GameDiscountPrice } from "./GameDiscountPrice";
import skin from "./game-payment-matrix.css?inline";

type Right = {
  subscriptionId: string;
  name: string;
  balanceLabel: string;
  residencyGameCandidate?: boolean;
};

export type GameOffer = "residency" | "subscription";
export type OfferCheck = { isCurrent: () => boolean };

export function gameOffers(check: OfferCheck | null, share: number | null, duration: number, hasRights: boolean, privateGame = false) {
  const minor = Math.round((share ?? 0) * 100);
  if (!check?.isCurrent() || hasRights || minor <= 0 || !Number.isSafeInteger(minor * 30)
    || ![60, 90, 120].includes(duration)) return [];
  const available = [
    { kind: "residency", title: "С Резидентством", amount: (minor - Math.floor(minor * 30 / 100)) / 100,
      detail: "Скидка 30%, если игра входит в Резидентство" },
    { kind: "subscription", title: "По подписке", amount: 0,
      detail: "Если игра входит в тариф и хватает дневного лимита" },
  ] as const;
  return available.filter(row => !privateGame || row.kind === "residency");
}

export function GameOfferAction({ selected, offers, check, disabled }: {
  selected: GameOffer; offers: ReturnType<typeof gameOffers>; check: OfferCheck | null; disabled: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const available = offers.some(row => row.kind === selected);
  const residency = selected === "residency";
  return <>
    <p className="matrix-notice" role="status">{available
      ? "Это цена участия. Оформление оплачивается отдельно и не бронирует место. После активации вернитесь к игре."
      : "Варианты изменились. Выберите способ записи заново."}</p>
    {failed && <p role="alert">Не удалось открыть оформление. Обновите варианты записи.</p>}
    <button className="matrix-confirm" type="button" disabled={disabled || !available} onClick={() => {
      if (disabled || !available || !check?.isCurrent()) return setFailed(true);
      const target = residency ? "https://padlhub.ru/lk_new?buyResidency=1" : "https://padlhub.ru/sub_hab";
      try {
        if (window.top && window.top !== window) {
          window.top.location.href = target;
          return;
        }
      } catch {
        // Embedded browsers may only allow navigation in this frame.
      }
      try {
        window.location.assign(target);
      } catch {
        setFailed(true);
      }
    }}>{residency ? "Оформить Резидентство" : "Выбрать подписку"}</button>
  </>;
}

type Prices = {
  duration: number;
  options: Right[];
  preview: { bySubscriptionId: Record<string, SubscriptionPricePreview> };
  share: number | null;
  count: number;
};

function price(amount: number | null) {
  return amount == null ? "Цена уточняется" : amount.toLocaleString("ru-RU") + " ₽";
}

function rights({ options, preview, share }: Prices) {
  const ordinaryMinor = share != null && Number.isFinite(share) ? Math.round(share * 100) : null;
  return options.map(option => {
    const quote = preview.bySubscriptionId[option.subscriptionId];
    const available = quote?.state === "available" && quote.amountMinor != null;
    return {
      quote,
      id: option.subscriptionId,
      kind: option.residencyGameCandidate ? "residency" : "subscription",
      title: option.name,
      detail: available ? [option.balanceLabel, quote.detail].filter(Boolean).join(" · ")
        : quote?.label || "Стоимость не подтверждена",
      amount: available ? price(quote.amountMinor! / 100) : "—",
      base: available && quote.discounted && quote.basePriceMinor != null
        && ordinaryMinor != null && quote.amountMinor! < ordinaryMinor ? ordinaryMinor : null,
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
              {row.base != null ? (
                <GameDiscountPrice name={row.title} quote={row.quote} duration={props.duration} ordinaryMinor={row.base} />
              ) : <>
                <span><b>{row.title}</b><small>{row.detail}</small></span>
                <span className="matrix-quarter-price"><strong>{row.amount}</strong></span>
              </>}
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
  offers?: ReturnType<typeof gameOffers>;
  offer?: GameOffer | null;
  onOffer?: (kind: GameOffer) => void;
  wholeCourt?: boolean;
  promo?: boolean;
  ordinaryDisabled?: boolean;
  hideFullPrice?: boolean;
  selected: string | null | undefined;
  disabled: boolean;
  onChange: (id: string | null) => void;
}) {
  const name = useId();
  const { count, share, wholeCourt, promo, selected, disabled, onChange } = props;
  const hideFullPrice = !wholeCourt && props.hideFullPrice;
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
      {[...(hideFullPrice ? [] : [ordinary]), ...(wholeCourt ? [] : rights(props))].map(row => {
        const checked = !props.offer && row.id === selected && row.available;
        return <label key={row.id == null ? "full" : "right-" + row.id}
          className={`matrix-option matrix-option--${row.kind} ${checked ? "is-selected" : ""}`}>
          <input type="radio" name={name} checked={checked} disabled={!row.available} onChange={() => onChange(row.id)} />
          {!hideFullPrice && row.base != null ? (
            <GameDiscountPrice name={row.title} quote={row.quote} duration={props.duration} ordinaryMinor={row.base} />
          ) : <>
            <span className="matrix-option-copy"><strong>{row.title}</strong>{row.detail && <span>{row.detail}</span>}</span>
            <span className="matrix-option-value"><strong>{row.amount}</strong></span>
          </>}
        </label>;
      })}
      {!wholeCourt && props.onOffer && props.offers?.map(row => (
        <label key={row.kind} className={`matrix-option matrix-option--${row.kind} ${props.offer === row.kind ? "is-selected" : ""}`}>
          <input type="radio" name={name} checked={props.offer === row.kind} onChange={() => props.onOffer?.(row.kind)} />
          <span className="matrix-option-copy"><strong>{row.title}</strong><span>{row.detail}</span></span>
          <span className="matrix-option-value"><strong>{price(row.amount)}</strong></span>
        </label>
      ))}
    </fieldset>
  </>;
}
