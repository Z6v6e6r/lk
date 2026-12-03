import { useEffect, useState, useSyncExternalStore } from "react";
import { useAuth } from "../../context/authShared";
import { RESIDENCY_GATEWAY_BASE_URL } from "../../residency/residencyConfig";
import { RESIDENCY_TRAINING_RETURN, TRAINING_BANK_TARGET } from "../../residency/residencyTrainingSequence";
import { getServ2Origin } from "../../utils/apiClient";
import { resolveConfiguredAuthMode } from "../../utils/authMode";
import { authSessionIdentity } from "../../utils/authSessionIdentity";
import { PAYMENT_REF_QUERY_KEY } from "../../utils/paymentSync";
import { checkoutSessionIdentity, checkoutSessionToken } from "../subscription-storefront/zeroCheckoutSession";

const OPERATION_PARAM = "phResidencyGroupOperation";
const OPERATION = /^lk-subscription-[a-z0-9]{2,14}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

type Reference = { orderId: string; operationId: string };

export function residencyGroupReceiptUrl(orderId: string, operationId: string): string {
  return "/group?" + new URLSearchParams({ [RESIDENCY_TRAINING_RETURN]: orderId, [OPERATION_PARAM]: operationId });
}
export function groupReceiptReference(location: Pick<Location, "pathname" | "search">): Reference | "invalid" | null {
  if (!/^\/group\/?$/.test(location.pathname)) return null;
  const query = new URLSearchParams(location.search);
  const operations = query.getAll(OPERATION_PARAM);
  if (!operations.length) return null;
  const orders = query.getAll(RESIDENCY_TRAINING_RETURN);
  return operations.length === 1 && OPERATION.test(operations[0]) && orders.length === 1
    && UUID.test(orders[0]) && !query.has(PAYMENT_REF_QUERY_KEY)
    ? { orderId: orders[0].toLowerCase(), operationId: operations[0] } : "invalid";
}

type Checkout = { paymentUrl: string; amountMinor: number; expiresAt: string };
type View = { kind: "login" | "missing" | "loading" | "unknown" | "unavailable" }
  | { kind: "confirmed"; bookingId: string; checkout: Checkout | null };

function readCheckout(value: unknown): Checkout | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { paymentUrl, expiresAt, amountMinor } = value as Record<string, unknown>;
  if (typeof paymentUrl !== "string" || typeof expiresAt !== "string" || !(Date.parse(expiresAt) > Date.now())
    || typeof amountMinor !== "number" || !Number.isSafeInteger(amountMinor) || amountMinor <= 0) return null;
  try {
    const url = new URL(paymentUrl);
    return url.protocol === "https:" && !url.username && !url.password ? { paymentUrl, amountMinor, expiresAt } : null;
  } catch { return null; }
}
async function readReceipt(reference: Reference, token: string, signal: AbortSignal): Promise<View> {
  const { orderId, operationId } = reference;
  const baseUrl = (RESIDENCY_GATEWAY_BASE_URL || getServ2Origin() || "").trim();
  if (!baseUrl) return { kind: "unavailable" };
  const query = new URLSearchParams({ state: "group-booking-result", operationId });
  const path = "/lk/residency/orders/" + encodeURIComponent(orderId) + "?" + query;
  // The generic request wrapper can send a diagnostic POST for an expected 401 or 404.
  const result = await fetch(baseUrl.replace(/\/+$/, "") + path, {
    method: "GET", cache: "no-store", credentials: "omit", redirect: "error", signal,
    headers: { Authorization: `Bearer ${token}`, "X-Residency-Return-Target": TRAINING_BANK_TARGET },
  });
  if (result.status === 401) return { kind: "login" };
  if (result.status === 404) return { kind: "missing" };
  const body: unknown = await result.json().catch(() => null);
  if (body && typeof body === "object" && !Array.isArray(body)) {
    const row = body as Record<string, unknown>;
    if (row.schemaVersion === 1 && row.orderId === orderId && row.operationId === operationId) {
      if (result.status === 202 && row.state === "UNKNOWN" && row.bookingId === undefined) return { kind: "unknown" };
      if (result.status === 200 && row.state === "BOOKING_CONFIRMED" && typeof row.bookingId === "string" && UUID.test(row.bookingId)) {
        return { kind: "confirmed", bookingId: row.bookingId, checkout: readCheckout(row.checkout) };
      }
    }
  }
  return { kind: "unavailable" };
}

function subscribeSession(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener("focus", onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener("focus", onChange);
  };
}

const messages = {
  login: "Войдите в аккаунт, в котором оформляли запись.",
  missing: "Исходная попытка записи не найдена в этом аккаунте.",
  loading: "Проверяем исходную попытку записи…",
  unknown: "Результат исходной записи пока не подтверждён.",
  unavailable: "Не удалось прочитать результат записи.",
  confirmed: "Исходная запись на тренировку подтверждена.",
};

export function ResidencyGroupReceipt({ reference }: { reference: Reference | "invalid" }) {
  const auth = useAuth();
  const identity = useSyncExternalStore(subscribeSession, checkoutSessionIdentity, () => null);
  const orderId = reference === "invalid" ? null : reference.orderId;
  const operationId = reference === "invalid" ? null : reference.operationId;
  const [attempt, retry] = useState(0);
  const [response, setResponse] = useState<{ key: string; view: View } | null>(null);
  const ready = auth.isAuthenticated && !auth.isLoading && !auth.isRestoringSession;
  const key = JSON.stringify([identity, orderId, operationId, attempt, ready]);
  useEffect(() => {
    if (!ready || !identity || !orderId || !operationId) return;
    const token = checkoutSessionToken();
    if (!token || authSessionIdentity(token, resolveConfiguredAuthMode()) !== identity) return;
    const controller = new AbortController();
    const update = (view: View) => {
      if (!controller.signal.aborted && checkoutSessionIdentity() === identity) setResponse({ key, view });
    };
    void readReceipt({ orderId, operationId }, token, controller.signal).then(update).catch(() => update({ kind: "unavailable" }));
    return () => controller.abort();
  }, [ready, identity, orderId, operationId, key]);

  const view: View = reference === "invalid" ? { kind: "missing" }
    : auth.isLoading || auth.isRestoringSession ? { kind: "loading" }
      : !ready || !identity ? { kind: "login" }
        : response?.key === key ? response.view : { kind: "loading" };
  return <section className="group-schedule-page group-schedule-page--detail" aria-busy={view.kind === "loading"}>
    <article className="tournament-signup-header">
      <h1>Результат записи на тренировку</h1>
      <p role="status">{messages[view.kind]}</p>
      {view.kind === "confirmed" && <>
        <p>Номер записи <code>{view.bookingId}</code>.</p>
        {view.checkout && <a className="section-cta" href={view.checkout.paymentUrl}>Оплатить {new Intl.NumberFormat("ru-RU", {
          style: "currency", currency: "RUB", maximumFractionDigits: 2,
        }).format(view.checkout.amountMinor / 100)}</a>}
      </>}
      {(view.kind === "unknown" || view.kind === "unavailable") && <button className="section-cta" type="button" data-analytics-ignore
        onClick={() => retry(previous => previous + 1)}>Проверить ещё раз</button>}
    </article>
  </section>;
}
