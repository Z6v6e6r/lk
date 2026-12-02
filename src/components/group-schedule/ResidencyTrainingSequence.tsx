import { useEffect, useRef, useState } from "react";
import { checkoutSessionIdentity } from "../subscription-storefront/zeroCheckoutSession";
import { appendCurrentAuthModeToNavigableUrl } from "../../utils/authMode";
import type { GroupSubscriptionDiscountQuote } from "../../utils/groupSubscriptionDiscount";
import { apiFetchGroupSubscriptionDiscounts, type TournamentVivaProduct } from "../../utils/tournamentSignupApi";
import { residencyLifecycleClient as client } from "../../residency/residencyLifecycleTransport";
import {
  activeTrainingOrder, matchesTrainingSelection, matchReturnedTrainingQuote, readTrainingIntent,
  saveTrainingTarget, trainingSequenceUrl, validOrderReturnReference, type TrainingTarget,
} from "../../residency/residencyTrainingSequence";
import { useResidencyPilotAccess } from "../../residency/useResidencyPilotAccess";

export function StartResidencyForTraining({ target }: { target: TrainingTarget }) {
  const pilot = useResidencyPilotAccess(true, false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (pilot.state !== "open" || !pilot.canCreate || pilot.sequentialTraining !== true) return null;
  return <>
    <button className="section-cta" type="button" disabled={busy} onClick={() => {
      setBusy(true);
      setFailed(false);
      void saveTrainingTarget(target, checkoutSessionIdentity).then(intent => {
        if (!intent) { setFailed(true); return; }
        window.location.assign(appendCurrentAuthModeToNavigableUrl(trainingSequenceUrl(intent, "purchase")));
      }).catch(() => setFailed(true)).finally(() => setBusy(false));
    }}>{readTrainingIntent()?.purchaseKey
      ? "Вернуться к начатой покупке резидентства" : "Купить резидентство и вернуться к тренировке"}</button>
    {failed && <p role="alert">Не удалось сохранить тренировку для покупки. Проверьте сессию и настройки хранения сайта.</p>}
  </>;
}

type Readback = { orderId: string; identity: string; quote: GroupSubscriptionDiscountQuote };
export function ReturnedResidencyTraining({
  reference, target, actorId, tariffs, book, busy,
}: {
  reference: string; target: TrainingTarget; actorId: string; tariffs: TournamentVivaProduct[];
  book: (quote: GroupSubscriptionDiscountQuote) => Promise<void>; busy: boolean;
}) {
  const [readback, setReadback] = useState<Readback | null>(null);
  const [message, setMessage] = useState("");
  const [retry, setRetry] = useState(0);
  const confirming = useRef(false);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const current = async () => {
      const identity = checkoutSessionIdentity();
      if (!identity || !validOrderReturnReference(reference)) return null;
      const read = await client.readTrainingReturn(reference, controller.signal);
      const intent = { ...target, orderId: reference };
      if (!read.ok || !read.value.activeSubscriptionId || !matchesTrainingSelection(target, read.value.originalTarget)
        || !activeTrainingOrder(intent, read.value.order) || checkoutSessionIdentity() !== identity || controller.signal.aborted) return null;
      const { order, activeSubscriptionId } = read.value;
      const result = await apiFetchGroupSubscriptionDiscounts(target.exerciseId, controller.signal, activeSubscriptionId);
      if (result.error || checkoutSessionIdentity() !== identity) return null;
      const quote = matchReturnedTrainingQuote(result.data?.quotes, intent, order, activeSubscriptionId, actorId, tariffs);
      return quote ? { orderId: reference, identity, quote } : null;
    };
    void current().then(result => {
      if (controller.signal.aborted) return;
      setReadback(result);
      if (!result) setMessage("Скидка для этой тренировки пока не подтверждена.");
    }).catch(() => {
      if (!controller.signal.aborted) setMessage("Не удалось проверить цену тренировки.");
    });
    return () => controller.abort();
  }, [reference, target, actorId, tariffs, retry]);

  function refresh() {
    setReadback(null);
    setMessage("");
    setRetry(previous => previous + 1);
  }

  async function confirm() {
    if (!readback || busy || confirming.current) return;
    confirming.current = true;
    try {
      if (readback.orderId !== reference || readback.quote.exerciseId !== target.exerciseId
        || Date.parse(readback.quote.startsAt) !== target.startsAt || readback.quote.actorClientId !== actorId
        || !tariffs.some(tariff => tariff.source === "one-time" && tariff.id === readback.quote.productId
          && tariff.cost === readback.quote.basePriceMinor)
        || checkoutSessionIdentity() !== readback.identity
        || readback.quote.expiresAt <= Date.now() || target.startsAt <= Date.now()) {
        refresh();
        return;
      }
      const fresh = await client.readTrainingReturn(reference);
      if (!fresh.ok || fresh.value.activeSubscriptionId !== readback.quote.subscriptionId
        || !matchesTrainingSelection(target, fresh.value.originalTarget)
        || checkoutSessionIdentity() !== readback.identity || readback.quote.expiresAt <= Date.now()) {
        refresh();
        return;
      }
      if (mounted.current) await book(readback.quote);
    } catch { refresh(); }
    finally { confirming.current = false; }
  }

  return <div className="tournament-signup-payment-options">
    {readback
      ? <button className="tournament-signup-payment-option" type="button" disabled={busy} onClick={() => void confirm()}>
          <span>Записаться со скидкой резидента 50%</span>
          <strong>{new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB", minimumFractionDigits: 0 }).format(readback.quote.amountMinor! / 100)}</strong>
        </button>
      : <p role="status">{message || "Проверяем скидку для этой тренировки…"}</p>}
    {message && <button className="section-cta" type="button" onClick={refresh}>Проверить цену ещё раз</button>}
  </div>;
}
