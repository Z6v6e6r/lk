import { privateGameNotice } from "./privateGameAccess";
import { useEffect, useState, type ComponentProps } from "react";
import { soleResidencyForGame } from "./residencyGameDiscovery";
import { hasScheduleDiscount, schedulePriceLabels } from "./schedule/priceLabels";
import { GameOfferAction, gameOffers, MatrixPaymentOptions, type GameOffer, type OfferCheck } from "./GamePaymentMatrix";

type Props = Pick<ComponentProps<typeof MatrixPaymentOptions>, "options" | "preview" | "share" | "count" | "disabled"> & {
  privateGame?: boolean;
  offerCheck: OfferCheck | null;
  duration: number;
  loading: boolean;
  error: string | null;
  busy: boolean;
  full: boolean;
  onRefresh: () => void;
  onJoin: (mode: "subscription" | "one_time", id?: string) => void;
};

export function JoinPaymentMatrix({ privateGame, offerCheck, duration, loading, error, busy, full, disabled, onRefresh, onJoin, ...prices }: Props) {
  // A disappearing or stale right must never turn a subscription click into a card payment.
  const [manual, setSelected] = useState<string | null>(null);
  const [chosenOffer, setOffer] = useState<GameOffer | null>(null);
  const offers = gameOffers(offerCheck, prices.share, duration, Boolean(loading || error || full || prices.options.length), privateGame);
  const offer = offers.some(row => row.kind === chosenOffer) ? chosenOffer : null;
  const options = loading || error || full ? [] : prices.options;
  const bySubscriptionId = schedulePriceLabels(prices.preview.bySubscriptionId, duration);
  const automatic = soleResidencyForGame(options, bySubscriptionId, prices.share);
  const [hadAutomatic, setHadAutomatic] = useState(false);
  useEffect(() => {
    if (automatic) {
      setHadAutomatic(true);
      setOffer(null);
    }
  }, [automatic]);
  // Losing a quote must require a new choice, never silently switch to a full-price charge.
  const selected = automatic ?? (hadAutomatic ? undefined : manual);
  const quote = selected && bySubscriptionId[selected];
  const hasShare = prices.share != null && Number.isFinite(prices.share) && prices.share > 0;
  const hideFullPrice = hasShare && hasScheduleDiscount(prices.share, options, bySubscriptionId);
  const confirmed = selected === null ? hasShare && !hideFullPrice : (quote && quote.state === "available"
    && quote.amountMinor != null && options.some(option => option.subscriptionId === selected));
  const amount = selected ? (quote && quote.amountMinor != null ? quote.amountMinor / 100 : null) : prices.share;
  const locked = disabled || busy || full;
  return <div className="matrix-payment">
    {full ? <p className="matrix-notice" role="status">Все места заняты. Запись на это событие недоступна.</p>
      : loading ? <p role="status">Проверяем доступные абонементы...</p>
      : error ? <p role="alert" className="game-pay-error">{error}</p>
      : privateGame ? <p role="status">{privateGameNotice}</p>
      : !offers.length && !prices.options.length && <p role="status">Подходящий абонемент не найден</p>}
    <MatrixPaymentOptions {...prices} duration={duration} options={options} preview={{ bySubscriptionId }}
      ordinaryDisabled={!hasShare} hideFullPrice={hideFullPrice}
      offers={offers} offer={offer} onOffer={setOffer}
      selected={selected} onChange={id => { setOffer(null); setHadAutomatic(false); setSelected(id); }} disabled={locked} />
    {!full && !loading && <button type="button" className="game-summary-edit-button"
      onClick={onRefresh} disabled={locked}>
      {error || !prices.options.length ? "Проверить снова" : "Обновить стоимость по подпискам"}
    </button>}
    <div className="matrix-booking-footer">
      {offer ? <GameOfferAction selected={offer} offers={offers} check={offerCheck} disabled={locked} /> :
      <button type="button" className="matrix-confirm" data-lk-leave-action="GAME_JOIN"
        disabled={locked || !confirmed}
        onClick={() => {
          if (locked || !confirmed || selected === undefined) return;
          if (selected === null) onJoin("one_time");
          else onJoin("subscription", selected);
        }}>
        {busy ? "Готовим оплату..." : full ? "Мест нет" : selected === null && !hasShare ? "Цена уточняется"
          : selected === null && hideFullPrice ? "Выберите подписку"
          : !confirmed ? "Выберите доступный способ оплаты"
          : selected && amount === 0 ? "Присоединиться по абонементу"
          : amount == null ? "Оплатить стоимость" : `Оплатить ${amount.toLocaleString("ru-RU")} ₽`}
      </button>}
    </div>
  </div>;
}
