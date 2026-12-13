import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { bookingStorefrontPath } from "../components/booking-storefront/bookingStorefrontRoute";
import { checkoutSessionIdentity } from "../components/subscription-storefront/zeroCheckoutSession";
import { apiFetchPadelGameByPaymentRef, apiFetchProfile, getServ2Origin, request } from "../utils/apiClient";
import { originalCreateInvoice } from "../components/games/residencyCreateDraft";
import { parseCreateSelection, parseCreateActivity, parseLifecycleJoinSelection, parseLifecycleOrder, type CreateActivity, type LifecycleOrder } from "./residencyLifecycleClient";
import { residencyLifecycleClient, residencyLifecycleTransport } from "./residencyLifecycleTransport";
import { activeTrainingOrder, GAME_BANK_TARGET, RESIDENCY_CREATE_ORDER_RETURN, joinOrderReturnUrl } from "./residencyTrainingSequence";
import { appendCurrentAuthModeToNavigableUrl } from "../utils/authMode";

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const moscowDate = new Intl.DateTimeFormat("ru-RU", {
  dateStyle: "long", timeStyle: "short", timeZone: "Europe/Moscow",
});

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

type View = { kind: "login" | "unavailable" | "retry" | "loading" } | {
  kind: "order"; startsAt: string; state: LifecycleOrder["state"]; payment: LifecycleOrder["payment"]["status"]; active: boolean;
  existing?: true; invoice?: ReturnType<typeof originalCreateInvoice>;
  gameUrl: string | null; join: boolean; priceChanged: boolean; activity: CreateActivity | null;
};

async function readOrder(orderId: string, signal: AbortSignal): Promise<View> {
  const result = await residencyLifecycleTransport({
    method: "GET", path: "/lk/residency/orders/" + encodeURIComponent(orderId), returnTarget: GAME_BANK_TARGET, signal,
  });
  if (result.status === 401) return { kind: "login" };
  if (result.status === 404) return { kind: "unavailable" };
  if (result.status !== 200) return { kind: "retry" };
  const order = parseLifecycleOrder(result.data);
  const body = record(result.data);
  const join = parseLifecycleJoinSelection(body?.originalTarget);
  const create = parseCreateSelection(body?.originalTarget);
  const startsAt = join?.startsAt ?? create?.startsAt;
  const right = body?.activeSubscriptionId;
  if (order?.orderId !== orderId || order.mode !== "NEW" || !startsAt || (right !== null && !isUuid(right))) {
    return { kind: "unavailable" };
  }
  if (body?.continuation !== undefined) {
    const view: Extract<View, { kind: "order" }> = { kind: "order", existing: true, startsAt, state: order.state,
      payment: order.payment.status, active: false, join: !!join, priceChanged: false, activity: null, gameUrl: null };
    const attempt = record(body.continuation);
    const mode = join ? "join" : "create";
    const operationId = "lk-split-" + mode + "-" + orderId.replaceAll("-", "");
    if (right !== null || order.state !== "ACTIVE" || order.payment.status !== "PAID" || order.recovery.required
      || attempt?.mode !== mode || attempt.operationId !== operationId || !isUuid(attempt.clientSubscriptionId)) return view;
    if (join && import.meta.env.VITE_LK1_BOOKING_JOIN === "true") {
      view.gameUrl = joinOrderReturnUrl(orderId, join.gameId) + "&phJoinSettlement=1";
    }
    if (create && import.meta.env.VITE_LK1_BOOKING_CREATE === "true") {
      const [profile, draft, receipt] = await Promise.all([
        apiFetchProfile(signal, { clubLevel: false }),
        apiFetchPadelGameByPaymentRef(orderId, [], { mode: "paymentRef" }),
        request<unknown>("/lk/games/split/create-result?" + new URLSearchParams({ operationId }), {
          method: "GET", baseUrl: getServ2Origin() || "", auth: true, retries: 0, cache: "no-store", signal }),
      ]);
      if (profile.data?.id && !profile.error && draft.data && !draft.error && !receipt.error && receipt.status === 200) {
        view.invoice = originalCreateInvoice(create, orderId, attempt.clientSubscriptionId, profile.data.id, draft.data, receipt.data);
      }
    }
    return view;
  }
  const active = isUuid(right) && activeTrainingOrder({ orderId, startsAt: Date.parse(startsAt) }, order);
  const priceChanged = record(body?.joinActivity)?.state === "PRICE_CHANGED";
  return {
    kind: "order", startsAt, state: order.state, payment: order.payment.status,
    activity: parseCreateActivity(body?.createActivity), active, priceChanged, join: !!join, gameUrl: join && active ? joinOrderReturnUrl(orderId, join.gameId) : null,
  };
}

function subscribeSession(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener("focus", onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener("focus", onChange);
  };
}

function status(view: View): string {
  if (view.kind === "login") return "Войдите в аккаунт, в котором оформляли резидентство.";
  if (view.kind === "unavailable") return "Исходный заказ для игры не найден в этом аккаунте.";
  if (view.kind === "retry") return "Не удалось проверить заказ. Обновите страницу позже.";
  if (view.kind === "loading") return "Проверяем исходный заказ…";
  if (view.kind !== "order") return "";
  if (view.existing) return view.invoice ? "Игра ожидает оплаты. Можно открыть исходный счёт."
    : "Оформление уже начато. Проверьте статус исходной записи. Не оплачивайте повторно.";
  if (view.state === "ACTIVE" && view.activity?.state === "UNAVAILABLE") return "Исходный слот недоступен. Резидентство действует.";
  if (view.state === "ACTIVE" && view.activity?.state === "PRICE_CHANGED") return "Цена исходного слота изменилась. Резидентство действует.";
  if (view.active) return "Резидентство для выбранной игры подтверждено.";
  if (view.state === "ACTIVE" && view.join && view.priceChanged) return "Цена исходной игры изменилась. Резидентство действует.";
  if (view.state === "ACTIVE") return view.join ? "Резидентство действует. Исходная игра пока не подтверждена."
    : "Право для выбранной игры пока не подтверждено.";
  if (view.payment === "UNKNOWN" || view.payment === "PENDING") return "Результат оплаты пока не подтверждён.";
  if (view.payment === "PAID") return "Оплата получена. Дождитесь подтверждения резидентства.";
  return "Резидентство для выбранной игры не подтверждено.";
}

export function ResidencyCreateBankReturn({ orderId: reference }: { orderId: string | null }) {
  const orderId = isUuid(reference) ? reference : null;
  const identity = useSyncExternalStore(subscribeSession, checkoutSessionIdentity, () => null);
  const [readback, setReadback] = useState<{ orderId: string; identity: string; view: View } | null>(null);
  const [version, reload] = useState(0);
  const [reconciling, setReconciling] = useState(false);
  const reconcileAttempt = useRef<{ orderId: string; identity: string; key: string } | null>(null);
  useEffect(() => {
    if (!orderId || !identity) return;
    const controller = new AbortController();
    const update = (view: View) => {
      if (!controller.signal.aborted && checkoutSessionIdentity() === identity) setReadback({ orderId, identity, view });
    };
    void readOrder(orderId, controller.signal).then(update).catch(() => update({ kind: "retry" }));
    return () => controller.abort();
  }, [orderId, identity, version]);

  const view: View = !orderId ? { kind: "unavailable" } : !identity ? { kind: "login" }
    : readback?.orderId === orderId && readback.identity === identity ? readback.view : { kind: "loading" };
  const canReconcile = view.kind === "order" && !view.existing && ["PENDING_PAYMENT", "PAID", "PAID_ACTIVATION_PENDING"].includes(view.state);

  async function reconcile() {
    if (!orderId || !identity || !canReconcile || reconciling || checkoutSessionIdentity() !== identity) return;
    const previous = reconcileAttempt.current;
    const key = previous?.orderId === orderId && previous.identity === identity ? previous.key : crypto.randomUUID();
    reconcileAttempt.current = { orderId, identity, key };
    setReconciling(true);
    try {
      const result = await residencyLifecycleClient.reconcile(orderId, { idempotencyKey: key, eventId: key, returnTarget: GAME_BANK_TARGET });
      if (result.ok) reconcileAttempt.current = null;
    } finally {
      setReconciling(false);
      if (checkoutSessionIdentity() === identity) reload(current => current + 1);
    }
  }

  return <main className="ph-residency-purchase ph-residency-pilot" aria-busy={view.kind === "loading"}>
    <article className="ph-residency-card">
      <h1>Резидентство для игры</h1>
      {view.kind === "order" && <p>Исходное занятие <time dateTime={view.startsAt}>{moscowDate.format(new Date(view.startsAt))}</time></p>}
      <p role="status">{status(view)}</p>
      {canReconcile && <button className="ph-residency-cta" type="button" disabled={reconciling}
        onClick={() => void reconcile().catch(() => undefined)}>Проверить исходный заказ</button>}
      {view.kind === "order" && view.gameUrl && <a className="ph-button ph-button--primary"
        href={appendCurrentAuthModeToNavigableUrl(view.gameUrl).href}>Вернуться к исходной игре</a>}
      {view.kind === "order" && view.existing && <>
        {view.invoice && <button className="ph-residency-cta" type="button" onClick={() => {
          if (view.invoice && identity && checkoutSessionIdentity() === identity && Date.now() < view.invoice.expires) {
            window.location.assign(view.invoice.url);
          } else { setReadback(null); reload(current => current + 1); }
        }}>Открыть исходный счёт</button>}
        <button type="button" onClick={() => { setReadback(null); reload(current => current + 1); }}>Проверить запись</button>
      </>}
      {view.kind === "order" && !view.existing && view.join && view.state === "ACTIVE" && !view.active
        && <a href={appendCurrentAuthModeToNavigableUrl(bookingStorefrontPath("game-list")).href}>Выбрать другую игру</a>}

      {view.kind === "order" && view.active && view.activity?.state === "AVAILABLE" && orderId && <>
        <p>Текущая стоимость доли {new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB" })
          .format(view.activity.basePriceMinor / 100)}</p>
        <a className="ph-residency-cta" href={appendCurrentAuthModeToNavigableUrl(bookingStorefrontPath("game-booking") + "&" +
          new URLSearchParams({ [RESIDENCY_CREATE_ORDER_RETURN]: orderId })).href}>Вернуться к исходному слоту</a>
      </>}
      {view.kind === "order" && view.state === "ACTIVE" && view.activity?.state === "PRICE_CHANGED" &&
        <p>Текущая стоимость доли {new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB" })
          .format(view.activity.basePriceMinor / 100)}</p>}
      {view.kind === "order" && view.state === "ACTIVE" &&
        (view.activity?.state === "UNAVAILABLE" || view.activity?.state === "PRICE_CHANGED") &&
        <a className="ph-residency-cta" href={appendCurrentAuthModeToNavigableUrl(bookingStorefrontPath("game-booking")).href}>Выбрать другой слот</a>}
    </article>
  </main>;
}
