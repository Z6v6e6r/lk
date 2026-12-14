import { useState, useEffect } from "react";
import { declineSplitOffer, apiConfirmPadelGameRosterPayment, apiFetchPadelGameRecord, type PadelGameRecord } from "../../utils/apiClient";
import { canonicalViewerId, dispatchedSeat, seatOffer, viewerQueue } from "../../utils/legacyRosterViewer";

export function SplitSeatRecovery({ game, clientId, refresh }: {
  game: PadelGameRecord;
  clientId: string;
  refresh: (game: PadelGameRecord) => void;
}) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const seat = dispatchedSeat(game, clientId);
  if (!seat) return null;
  const until = new Date(seat.expiresAt).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });

  async function check() {
    if (!seat || busy) return;
    setBusy(true);
    setMessage("");
    try {
      // This action can verify an existing payment, never start another one.
      const result = seat.checkout && await apiConfirmPadelGameRosterPayment(game.id, {
        ...seat.checkout, reservationId: seat.reservationId, clientId,
      });
      const fresh = await apiFetchPadelGameRecord(game.id, { retries: 0, cache: "no-store" });
      if (!fresh.data || !canonicalViewerId(fresh.data, clientId)) {
        setMessage("Не удалось обновить состав. Повторите проверку.");
        return;
      }
      refresh(fresh.data);
      if (dispatchedSeat(fresh.data, clientId)) {
        setMessage(result?.error?.message || "Подтверждение ещё не поступило. Повторите проверку позже.");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      {seat.review ? <p role="status">Проверяем оплату. Повторно платить не нужно.</p> : <p>Место зарезервировано до {until}. Если вы уже оплатили участие, проверьте статус.</p>}
      <button type="button" className="section-cta" disabled={busy} onClick={() => void check()}>
        {busy ? "Проверяем оплату…" : "Проверить оплату"}
      </button>
      {message && <p role="status">{message}</p>}
    </div>
  );
}

// Offers originate in the worker, so refresh the private viewer state even
// when the public game projection has not changed yet.
export function SplitOffer({ game, clientId, refresh }: {
  game: PadelGameRecord;
  clientId: string;
  refresh: (game: PadelGameRecord) => void;
}) {
  const seat = seatOffer(game, clientId);
  const status = viewerQueue(game, clientId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!status || (!status.dispatched && !status.waiting && !status.full)) return;
    let active = true;
    let running = false;
    const update = async () => {
      if (document.hidden || running) return;
      running = true;
      try {
        const response = await apiFetchPadelGameRecord(game.id, { retries: 0, cache: "no-store" });
        const fresh = viewerQueue(response.data, clientId);
        if (active && response.data && fresh && fresh.userId === status.userId
          && JSON.stringify(fresh) !== JSON.stringify(status)) refresh(response.data);
      } finally { running = false; }
    };
    const poll = window.setInterval(update, 15000);
    const remaining = Date.parse(status.dispatched?.expiresAt ?? "") - Date.now();
    const expiration = remaining > 0 ? window.setTimeout(update, remaining + 100) : undefined;
    window.addEventListener("focus", update);
    return () => {
      active = false;
      window.clearInterval(poll);
      window.clearTimeout(expiration);
      window.removeEventListener("focus", update);
    };
  }, [game.id, clientId, status, refresh]);
  if (!seat) return null;
  const until = new Date(seat.expiresAt).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
  async function decline() {
    if (!seat || busy) return;
    setBusy(true);
    try {
      const ok = await declineSplitOffer(game.id, seat.reservationId);
      const fresh = await apiFetchPadelGameRecord(game.id, { retries: 0, cache: "no-store" });
      if (fresh.data && canonicalViewerId(fresh.data, clientId)) refresh(fresh.data);
      if (!ok || !fresh.data) setError("Проверьте статус места после обновления игры.");
    } finally { setBusy(false); }
  }
  return <div>
    <p role="status">Место из листа ожидания за вами до {until}. Выберите способ оплаты.</p>
    <button type="button" className="game-join-split-pay-option" style={{ marginTop: 8 }} disabled={busy} onClick={() => void decline()}>Отказаться от места</button>
    {error && <p role="alert">{error}</p>}
  </div>;
}
