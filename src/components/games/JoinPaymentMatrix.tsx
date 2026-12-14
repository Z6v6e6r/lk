import { useState, type ComponentProps } from "react";
import { MatrixPaymentOptions } from "./GamePaymentMatrix";

type Props = Pick<ComponentProps<typeof MatrixPaymentOptions>, "options" | "preview" | "share" | "count" | "disabled"> & {
  loading: boolean;
  error: string | null;
  busy: boolean;
  full: boolean;
  onRefresh: () => void;
  onJoin: (mode: "subscription" | "one_time", id?: string) => void;
};

export function JoinPaymentMatrix({ loading, error, busy, full, disabled, onRefresh, onJoin, ...prices }: Props) {
  // A disappearing or stale right must never turn a subscription click into a card payment.
  const [selected, setSelected] = useState<string | null>(null);
  const quote = selected && prices.preview.bySubscriptionId[selected];
  const hasShare = prices.share != null && Number.isFinite(prices.share) && prices.share > 0;
  const confirmed = selected === null ? hasShare : (!loading && !error && quote && quote.state === "available"
    && quote.amountMinor !== null && prices.options.some(option => option.subscriptionId === selected));
  const amount = selected ? (quote && quote.amountMinor != null ? quote.amountMinor / 100 : null) : prices.share;
  const locked = disabled || busy || full;
  return <div className="matrix-payment">
    {full ? <p className="matrix-notice" role="status">Все места заняты. Запись на это событие недоступна.</p>
      : loading ? <p role="status">Проверяем доступные абонементы...</p>
      : error ? <p role="alert" className="game-pay-error">{error}</p>
      : !prices.options.length && <p role="status">Подходящий абонемент не найден</p>}
    <MatrixPaymentOptions {...prices} ordinaryDisabled={!hasShare} options={loading || error || full ? [] : prices.options}
      selected={selected} onChange={setSelected} disabled={locked} />
    {!full && !loading && <button type="button" className="game-summary-edit-button"
      onClick={onRefresh} disabled={locked}>
      {error || !prices.options.length ? "Проверить снова" : "Обновить стоимость по подпискам"}
    </button>}
    <div className="matrix-booking-footer">
      <button type="button" className="matrix-confirm" data-lk-leave-action="GAME_JOIN"
        disabled={locked || !confirmed}
        onClick={() => {
          if (locked || !confirmed) return;
          if (selected === null) onJoin("one_time");
          else onJoin("subscription", selected);
        }}>
        {busy ? "Готовим оплату..." : full ? "Мест нет" : selected === null && !hasShare ? "Цена уточняется"
          : !confirmed ? "Выберите доступный способ оплаты"
          : selected && amount === 0 ? "Присоединиться по абонементу"
          : amount == null ? "Оплатить стоимость" : `Оплатить ${amount.toLocaleString("ru-RU")} ₽`}
      </button>
    </div>
  </div>;
}
