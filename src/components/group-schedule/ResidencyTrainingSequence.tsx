import { useEffect, useRef, useState } from "react";
import { checkoutSessionIdentity } from "../subscription-storefront/zeroCheckoutSession";
import { appendCurrentAuthModeToNavigableUrl } from "../../utils/authMode";
import { residencyLifecycleClient as client, residencyLifecycleTransport } from "../../residency/residencyLifecycleTransport";
import { residencyGroupReceiptUrl } from "./ResidencyGroupReceipt";
import {
  activeTrainingOrder, matchesTrainingSelection, readTrainingIntent,
  saveTrainingTarget, trainingSequenceUrl, validOrderReturnReference, type TrainingTarget,
} from "../../residency/residencyTrainingSequence";
import { useResidencyPilotAccess } from "../../residency/useResidencyPilotAccess";

type TrainingAdmission = { target: TrainingTarget; checkAdmission: () => Promise<boolean> };

export function StartResidencyForTraining({ target, checkAdmission }: TrainingAdmission) {
  const pilot = useResidencyPilotAccess(true, false, true);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (pilot.state !== "open" || !pilot.canCreate || pilot.sequentialTraining !== true) return null;
  return <>
    <button className="section-cta" type="button" disabled={busy} onClick={() => {
      setBusy(true);
      setFailed(false);
      const identity = checkoutSessionIdentity();
      void checkAdmission().then(async allowed => {
        if (!allowed || !identity || checkoutSessionIdentity() !== identity) return;
        const intent = await saveTrainingTarget(target, checkoutSessionIdentity);
        if (!intent) { setFailed(true); return; }
        window.location.assign(appendCurrentAuthModeToNavigableUrl(trainingSequenceUrl(intent, "purchase")));
      }).catch(() => setFailed(true)).finally(() => setBusy(false));
    }}>{readTrainingIntent()?.purchaseKey
      ? "Вернуться к начатой покупке резидентства" : "Купить резидентство и вернуться к тренировке"}</button>
    {failed && <p role="alert">Не удалось сохранить тренировку для покупки. Проверьте сессию и настройки хранения сайта.</p>}
  </>;
}

type Quote = { quoteId: string; amountMinor: number; expiresAt: number };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const operationId = /^lk-subscription-[a-z0-9]{2,14}$/;
const amount = new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB", minimumFractionDigits: 0 });

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function readQuote(raw: unknown, orderId: string): Quote | null {
  const row = record(raw);
  const quote = record(row.quote);
  const { basePriceMinor, amountMinor } = quote;
  const expiresAt = Date.parse(typeof quote.expiresAt === "string" ? quote.expiresAt : "");
  return row.schemaVersion === 1 && row.orderId === orderId && typeof row.quoteId === "string" && uuid.test(row.quoteId)
    && quote.kind === "GROUP_TRAINING_SUBSCRIPTION_DISCOUNT_V1" && quote.currency === "RUB" && quote.discountPercent === 50
    && typeof basePriceMinor === "number" && Number.isSafeInteger(basePriceMinor) && basePriceMinor > 0
    && typeof amountMinor === "number" && amountMinor === basePriceMinor - Math.floor(basePriceMinor / 2)
    && expiresAt > Date.now() ? { quoteId: row.quoteId, amountMinor, expiresAt } : null;
}

function safePaymentLink(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

export function ReturnedResidencyTraining({ reference, target, checkAdmission }: TrainingAdmission & { reference: string }) {
  const [readback, setReadback] = useState<{ identity: string; quote: Quote } | null>(null);
  const [message, setMessage] = useState("");
  const [canChooseAnother, setCanChooseAnother] = useState(false);
  const [payment, setPayment] = useState<{ href: string; receipt: string } | null>(null);
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const confirmation = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    const current = async () => {
      const identity = checkoutSessionIdentity();
      if (!identity || !validOrderReturnReference(reference)) return null;
      const read = await client.readTrainingReturn(reference, controller.signal);
      if (!read.ok || checkoutSessionIdentity() !== identity || controller.signal.aborted) return null;
      if (read.value.groupOperationId) {
        window.location.replace(appendCurrentAuthModeToNavigableUrl(residencyGroupReceiptUrl(reference, read.value.groupOperationId)));
        return null;
      }
      if (!read.value.activeSubscriptionId || !matchesTrainingSelection(target, read.value.originalTarget)
        || !activeTrainingOrder({ ...target, orderId: reference }, read.value.order)) {
        if (read.value.order.state === "ACTIVE" && read.value.order.payment.status === "PAID") setCanChooseAnother(true);
        return null;
      }
      setCanChooseAnother(true);
      const result = await residencyLifecycleTransport({
        method: "POST", path: "/lk/subscriptions/game-price-preview", body: { residencyOrderId: reference }, signal: controller.signal,
      });
      if (result.status !== 200 || checkoutSessionIdentity() !== identity) return null;
      const quote = readQuote(result.data, reference);
      return quote ? { identity, quote } : null;
    };
    void current().then(result => {
      if (controller.signal.aborted) return;
      setReadback(result);
      if (!result) setMessage("Цена исходной тренировки пока не подтверждена.");
    }).catch(() => {
      if (!controller.signal.aborted) setMessage("Не удалось проверить цену тренировки.");
    });
    return () => controller.abort();
  }, [reference, target, retry]);

  function refresh() {
    setReadback(null);
    setMessage("");
    setRetry(previous => previous + 1);
  }

  async function confirm() {
    if (!readback || confirmation.current || checkoutSessionIdentity() !== readback.identity) return;
    if (readback.quote.expiresAt <= Date.now() || target.startsAt <= Date.now()) { refresh(); return; }
    confirmation.current = true;
    setBusy(true);
    try {
      if (!await checkAdmission() || checkoutSessionIdentity() !== readback.identity) return;
      if (readback.quote.expiresAt <= Date.now() || target.startsAt <= Date.now()) { refresh(); return; }
      setReadback(null);
      const result = await residencyLifecycleTransport({
        method: "POST", path: "/lk/subscription-bookings",
        body: { residencyOrderId: reference, quoteId: readback.quote.quoteId },
      });
      if (checkoutSessionIdentity() !== readback.identity) return;
      const row = record(result.data);
      if (result.status === 409 && row.code === "RESIDENCY_GROUP_ALREADY_BOOKED") {
        setMessage("Вы уже записаны на эту тренировку. Резидентство действует.");
        return;
      }
      if (row.schemaVersion === 1 && typeof row.operationId === "string" && operationId.test(row.operationId)) {
        const receipt = appendCurrentAuthModeToNavigableUrl(residencyGroupReceiptUrl(reference, row.operationId)).href;
        const href = result.status === 200 && row.state === "PAYMENT_REQUIRED"
          && row.amountMinor === readback.quote.amountMinor ? safePaymentLink(row.paymentUrl) : null;
        if (href) {
          window.history.replaceState(window.history.state, "", receipt);
          setPayment({ href, receipt });
        } else {
          window.location.replace(receipt);
        }
        return;
      }
      setMessage(result.status === 410 && row.code === "RESIDENCY_GROUP_TARGET_UNAVAILABLE"
        ? "Исходная тренировка недоступна. Резидентство действует."
        : result.status === 409 || result.status === 404
          ? "Условия записи пока не подтверждены. Проверьте цену исходной тренировки."
          : "Результат записи пока не подтверждён. Проверьте исходную попытку.");
    } catch {
      setMessage("Результат записи пока не подтверждён. Проверьте исходную попытку.");
    } finally { confirmation.current = false; setBusy(false); }
  }

  return <div className="tournament-signup-payment-options" aria-busy={busy}>
    {payment ? <>
      <a className="section-cta" href={payment.href}>Перейти к оплате тренировки</a>
      <a href={payment.receipt}>Результат записи</a>
    </> : readback
      ? <button className="tournament-signup-payment-option" type="button" disabled={busy} onClick={() => void confirm()}>
          <span>Записаться со скидкой резидента 50%</span>
          <strong>{amount.format(readback.quote.amountMinor / 100)}</strong>
        </button>
      : <p role="status">{message || (busy ? "Подтверждаем запись…" : "Проверяем скидку для этой тренировки…")}</p>}
    {message && !payment && <>
      <button className="section-cta" type="button" onClick={refresh}>Проверить исходную тренировку</button>
      {canChooseAnother && <a href={appendCurrentAuthModeToNavigableUrl("/group").href}>Выбрать другую тренировку</a>}
    </>}
  </div>;
}
