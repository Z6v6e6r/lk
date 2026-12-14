import { useState } from "react";
import { apiConfirmPadelGameRosterPayment, apiFetchPadelGameRecord, type PadelGameRecord } from "../../utils/apiClient";
import { canonicalViewerId, dispatchedSeat } from "../../utils/legacyRosterViewer";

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
      <p>Место зарезервировано до {until}. Если вы уже оплатили участие, проверьте статус.</p>
      <button type="button" className="section-cta" disabled={busy} onClick={() => void check()}>
        {busy ? "Проверяем оплату…" : "Проверить оплату"}
      </button>
      {message && <p role="status">{message}</p>}
    </div>
  );
}
