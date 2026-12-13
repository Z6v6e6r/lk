import { BookingMethodPicker } from "./BookingMethodPicker.tsx";
import { resolveJoinGameView, type JoinGameInput, type JoinGameMethod } from "./join.ts";

export interface JoinBookingCheckoutProps extends JoinGameInput {
  onJoin: (method: JoinGameMethod) => void;
  onPay: () => void;
  onLeave: () => void;
  onRecheck: () => void;
  onRetrySubscriptions: () => void;
}

function ErrorLine({ message }: { message: string | null }) {
  return message ? <p className="booking-v2-error" role="alert">{message}</p> : null;
}

/**
 * Route-ready JOIN checkout with the server-derived choose / awaiting-payment /
 * leave-only states. It never shows a local "paid" result; a confirmed
 * participant remains the roster source of truth.
 */
export function JoinBookingCheckout(props: JoinBookingCheckoutProps) {
  const view = resolveJoinGameView(props);

  if (view.kind === "awaiting-payment") {
    return <section className="booking-v2" data-booking-v2-route="join" data-booking-v2-state="awaiting-payment">
      <h2>Ожидаем оплату участия</h2>
      <p className="booking-v2-status" role="status">
        {view.countdownLabel ? `Место удерживается · осталось ${view.countdownLabel}` : "Место удерживается до решения по оплате"}
      </p>
      <p className="booking-v2-footnote">Статус обновится после подтверждения банком. Возврат со страницы банка не означает оплату.</p>
      <ErrorLine message={view.error} />
      <button type="button" className="booking-v2-confirm" disabled={!view.paymentUrl} onClick={props.onPay}>Перейти к оплате</button>
      <button type="button" className="booking-v2-secondary" disabled={!view.canLeave || view.leaving} onClick={props.onLeave}>
        {view.leaving ? "Покидаем игру…" : "Покинуть игру"}
      </button>
    </section>;
  }

  if (view.kind === "leave-only") {
    return <section className="booking-v2" data-booking-v2-route="join" data-booking-v2-state="leave-only">
      <h2>Участие в игре</h2>
      <ErrorLine message={view.error} />
      <button type="button" className="booking-v2-secondary" disabled={!view.canLeave || view.leaving} onClick={props.onLeave}>
        {view.leaving ? "Покидаем игру…" : "Покинуть игру"}
      </button>
    </section>;
  }

  return <div data-booking-v2-route="join" data-booking-v2-state="choose">
    <BookingMethodPicker
      route="join"
      methods={view.methods}
      loading={view.loading}
      error={view.loadError || view.error}
      busy={view.busy}
      canConfirm={view.canJoin}
      emptyLabel="Подходящий способ участия не найден."
      onConfirm={(method) => {
        if (method.product) props.onJoin(method.product);
      }}
    />
    {view.loadError && <button type="button" className="booking-v2-secondary" disabled={view.busy} onClick={props.onRetrySubscriptions}>Проверить абонементы снова</button>}
    {view.outcomeUnknown && <button type="button" className="booking-v2-secondary" disabled={view.busy} onClick={props.onRecheck}>Проверить статус оплаты</button>}
  </div>;
}