import { useEffect, useState } from "react";
import { residencyLifecycleTransport } from "../../residency/residencyLifecycleTransport";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function RaBoostTrainingReturn({ purchaseKey, exerciseId, startsAt }: {
  purchaseKey: string; exerciseId: string; startsAt: string;
}) {
  const [message, setMessage] = useState("Проверяем состояние РАбуста…");
  useEffect(() => {
    if (!uuid.test(purchaseKey)) {
      setMessage("Не удалось подтвердить возврат по РАбусту.");
      return;
    }
    const controller = new AbortController();
    const unavailable = "Не удалось подтвердить возврат по РАбусту.";
    void residencyLifecycleTransport({ method: "GET", path: `/lk/residency/orders/${purchaseKey}?state=ra-boost`, signal: controller.signal })
      .then(({ status, data }) => {
        if (controller.signal.aborted) return;
        const result = status === 200 && data && typeof data === "object" ? data as {
          state?: string; target?: { exerciseId?: string; startsAt?: string; bookingKind?: string };
        } : null;
        if (result?.state === "PENDING_ACTIVATION") setMessage("РАбуст ожидает активации.");
        else if (result?.state === "REPLAYED") setMessage("Возврат по РАбусту уже обработан.");
        else if (result?.state === "OBSERVED" && result.target?.exerciseId === exerciseId
          && result.target.bookingKind === "GROUP_TRAINING" && Date.parse(result.target.startsAt ?? "") === Date.parse(startsAt)) {
          setMessage("РАбуст активен для этой тренировки. Стоимость участия рассчитывается отдельно.");
        } else setMessage(unavailable);
      })
      .catch(() => { if (!controller.signal.aborted) setMessage(unavailable); });
    return () => controller.abort();
  }, [purchaseKey, exerciseId, startsAt]);
  return <p role="status">{message}</p>;
}
