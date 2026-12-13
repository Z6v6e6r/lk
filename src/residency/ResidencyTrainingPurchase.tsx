import { useCallback, useEffect, useRef, useState } from "react";
import { subscriptionPriceSelectionKey } from "../components/games/subscriptionPricePreview";
import { GamePurchaseSummary } from "./GamePurchaseSummary";
import { hasZeroAttempt } from "../components/subscription-storefront/zeroCheckoutPayment";
import { checkoutSessionIdentity } from "../components/subscription-storefront/zeroCheckoutSession";
import { appendCurrentAuthModeToNavigableUrl, resolveConfiguredAuthMode } from "../utils/authMode";
import {
  RESIDENCY_LIFECYCLE_PRODUCT_ID, type LifecycleOrder,
} from "./residencyLifecycleClient";
import { residencyLifecycleClient as client } from "./residencyLifecycleTransport";
import { useResidencyPilotAccess } from "./useResidencyPilotAccess";
import {
  activeTrainingOrder, attachTrainingOrder, claimTrainingPurchase, ownsTrainingIntent,
  joinOrderReturnUrl, matchesTrainingSelection, readSequentialIntent, RESIDENCY_TRAINING_PRICE_MINOR, sequentialBankTarget, sequentialPurchaseUrl,
  trainingActivityReturnUrl, trainingOrderMatches, trainingSelection, type SequentialIntent,
} from "./residencyTrainingSequence";

function pendingBankUrl(order: LifecycleOrder | null): URL | null {
  if (!order || order.state !== "PENDING_PAYMENT" || order.payment.status !== "PENDING"
    || order.payment.overdue || !order.payment.paymentUrl
    || !(Date.parse(order.payment.expiresAt ?? "") > Date.now())) return null;
  try {
    const url = new URL(order.payment.paymentUrl);
    return url.protocol === "https:" && !url.username && !url.password ? url : null;
  } catch { return null; }
}

export function ResidencyTrainingPurchase({ reference, bankReturn, gamePurchase, orderReference }: {
  reference: string | null; bankReturn: boolean; gamePurchase: boolean; orderReference: string | null;
}) {
  const [intent, setIntent] = useState<SequentialIntent | null>(null);
  const [order, setOrder] = useState<LifecycleOrder | null>(null);
  const [returnUrl, setReturnUrl] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const operation = useRef(false);
  const reconcileAttempt = useRef<{ orderId: string; key: string } | null>(null);
  const access = useResidencyPilotAccess(!bankReturn && !intent?.purchaseKey, true, true, gamePurchase);
  const gameKind = intent?.game?.targetKind;
  const canCreate = access.state === "open" && access.canCreate && (gameKind
    ? import.meta.env.VITE_LK1_SEQUENTIAL_SPLIT_PRICE_FENCE === "true"
      && (gameKind === "NEW_GAME" ? import.meta.env.VITE_LK1_BOOKING_CREATE === "true" : import.meta.env.VITE_LK1_BOOKING_JOIN === "true")
      && access.sequentialGames === true && (!access.sequentialJoinOnly || gameKind === "EXISTING_GAME")
      && (!access.sequentialCreateOnly || gameKind === "NEW_GAME")
    : access.sequentialTraining === true);

  useEffect(() => {
    if (orderReference) return;
    const saved = readSequentialIntent();
    if (!saved || Boolean(saved.game) !== gamePurchase || (bankReturn ? !saved.purchaseKey : saved.id !== reference)
      || (saved.game && resolveConfiguredAuthMode() !== "viva")) return;
    let cancelled = false;
    void ownsTrainingIntent(saved, checkoutSessionIdentity).then(owned => {
      if (owned && !cancelled) setIntent(saved);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [bankReturn, reference, gamePurchase, orderReference]);

  const purchaseKey = intent?.purchaseKey;
  useEffect(() => {
    if (!canCreate || !intent || purchaseKey) return;
    const controller = new AbortController();
    void Promise.all([client.readCatalog(controller.signal), client.readStatus(controller.signal)]).then(([catalog, status]) => {
      if (controller.signal.aborted) return;
      const available = catalog.ok && catalog.value.product.priceMinor === RESIDENCY_TRAINING_PRICE_MINOR
        && catalog.value.product.termDays === 30 && status.ok && ["NONE", "EXPIRED"].includes(status.value.state);
      setReady(available);
      if (!available) setMessage("Условия покупки за 790 ₽ не подтверждены или право уже действует.");
    }).catch(() => {
      if (!controller.signal.aborted) setMessage("Не удалось проверить условия. Обновите страницу.");
    });
    return () => controller.abort();
  }, [canCreate, intent, purchaseKey]);

  const check = useCallback(async function readAttempt(current: SequentialIntent, reconcile: boolean, signal?: AbortSignal) {
    if (!current.purchaseKey || !await ownsTrainingIntent(current, checkoutSessionIdentity) || signal?.aborted) return;
    const result = await client.readPurchaseAttempt(current.purchaseKey, signal, sequentialBankTarget(current));
    if (signal?.aborted || !await ownsTrainingIntent(current, checkoutSessionIdentity)) return;
    if (!result.ok || !trainingOrderMatches(current, result.value.order)
      || (current.game && (!result.value.gameTarget
        || subscriptionPriceSelectionKey(current.game) !== subscriptionPriceSelectionKey(result.value.gameTarget)))
      || (!current.game && result.value.originalTarget && !matchesTrainingSelection(current, result.value.originalTarget))) {
      setOrder(null);
      setReturnUrl(null);
      setMessage("Заказ пока не подтверждён. Выбранное занятие сохранено. Проверьте этот заказ позже.");
      return;
    }
    const next = result.value.order;
    const bound = attachTrainingOrder(current, next.orderId);
    if (!bound) return;
    setOrder(next);
    const ready = !!result.value.activeSubscriptionId && activeTrainingOrder(bound, next);
    setReturnUrl(ready && bound.game?.targetKind === "EXISTING_GAME" ? joinOrderReturnUrl(next.orderId, bound.game.gameId)
      : ready && bound.game?.targetKind === "NEW_GAME" && result.value.createActivity?.state === "AVAILABLE" ? sequentialPurchaseUrl(bound, true)
      : ready && result.value.originalTarget ? trainingActivityReturnUrl(next.orderId, result.value.originalTarget) : null);
    setMessage("");
    if (reconcile && ["PENDING_PAYMENT", "PAID", "PAID_ACTIVATION_PENDING"].includes(next.state)) {
      const key = reconcileAttempt.current?.orderId === next.orderId
        ? reconcileAttempt.current.key : crypto.randomUUID();
      reconcileAttempt.current = { orderId: next.orderId, key };
      const refreshed = await client.reconcile(next.orderId, { idempotencyKey: key, eventId: key, signal, returnTarget: current.game ? "lk1game" : undefined });
      if (refreshed.ok) reconcileAttempt.current = null;
      await readAttempt(bound, false, signal);
    }
  }, []);

  useEffect(() => {
    if (!purchaseKey || !intent || returnUrl || order?.state === "ACTIVE") return;
    const controller = new AbortController();
    const read = () => {
      if (operation.current || controller.signal.aborted || document.visibilityState === "hidden") return;
      operation.current = true;
      void check(intent, false, controller.signal).catch(() => {
        if (!controller.signal.aborted) setMessage("Не удалось проверить заказ. Повторите проверку позже.");
      }).finally(() => { operation.current = false; });
    };
    read();
    const timer = window.setInterval(read, 5000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [check, intent, order?.state, purchaseKey, returnUrl]);

  const checkOwned = useCallback(async (orderId: string, reconcile: boolean, signal?: AbortSignal) => {
    const identity = checkoutSessionIdentity();
    if (!identity || signal?.aborted) return;
    const first = await client.readTrainingReturn(orderId, signal);
    if (signal?.aborted || checkoutSessionIdentity() !== identity) return;
    if (!first.ok) {
      setOrder(null);
      setReturnUrl(null);
      setMessage("Не удалось подтвердить исходный заказ в этом аккаунте.");
      return;
    }
    let result = first.value;
    if (reconcile && ["PENDING_PAYMENT", "PAID", "PAID_ACTIVATION_PENDING"].includes(result.order.state)) {
      const key = reconcileAttempt.current?.orderId === orderId ? reconcileAttempt.current.key : crypto.randomUUID();
      reconcileAttempt.current = { orderId, key };
      const refreshed = await client.reconcile(orderId, { idempotencyKey: key, eventId: key, signal });
      if (refreshed.ok) reconcileAttempt.current = null;
      if (signal?.aborted || checkoutSessionIdentity() !== identity) return;
      const readback = await client.readTrainingReturn(orderId, signal);
      if (signal?.aborted || checkoutSessionIdentity() !== identity) return;
      if (readback.ok) result = readback.value;
    }
    setOrder(result.order);
    setReturnUrl(result.activeSubscriptionId && activeTrainingOrder({ orderId, startsAt: Date.parse(result.originalTarget.startsAt) }, result.order)
      ? trainingActivityReturnUrl(orderId, result.originalTarget) : null);
    setMessage("");
  }, []);

  useEffect(() => {
    if (!orderReference || returnUrl || order?.state === "ACTIVE") return;
    const controller = new AbortController();
    const read = () => {
      if (operation.current || controller.signal.aborted || document.visibilityState === "hidden") return;
      operation.current = true;
      void checkOwned(orderReference, false, controller.signal).catch(() => {
        if (!controller.signal.aborted) setMessage("Не удалось проверить заказ. Повторите проверку позже.");
      }).finally(() => { operation.current = false; });
    };
    read();
    const timer = window.setInterval(read, 5000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [checkOwned, order?.state, orderReference, returnUrl]);

  async function start() {
    if (!intent || !ready || !canCreate || bankReturn || operation.current) return;
    operation.current = true;
    setBusy(true);
    try {
      if (!await ownsTrainingIntent(intent, checkoutSessionIdentity)) return;
      if (hasZeroAttempt("residency")) {
        setMessage("Есть незавершённая покупка. Проверьте её в прежнем оформлении.");
        return;
      }
      const attempt = claimTrainingPurchase(intent);
      if (!attempt?.purchaseKey) return;
      setIntent(attempt);
      setReady(false);
      const result = await client.createOrder({
        mode: "NEW",
        expectedProductId: RESIDENCY_LIFECYCLE_PRODUCT_ID,
        expectedTotalMinor: RESIDENCY_TRAINING_PRICE_MINOR,
        idempotencyKey: attempt.purchaseKey,
        returnTarget: sequentialBankTarget(attempt),
        ...(!attempt.game ? { selection: trainingSelection(attempt) }
          : { selection: attempt.game, expectedActivityPriceMinor: attempt.basePriceMinor }),
      });
      if (!await ownsTrainingIntent(attempt, checkoutSessionIdentity)) return;
      if (result.ok && trainingOrderMatches(attempt, result.value.order)) {
        const bound = attachTrainingOrder(attempt, result.value.order.orderId);
        if (bound) setIntent(bound);
      }
      await check(attempt, false);
    } catch { setMessage("Результат не подтверждён. Проверьте исходный заказ."); }
    finally { operation.current = false; setBusy(false); }
  }

  async function verify() {
    if ((!intent && !orderReference) || operation.current) return;
    operation.current = true;
    setBusy(true);
    try {
      if (orderReference) await checkOwned(orderReference, true);
      else if (intent) await check(intent, true);
    }
    catch { setMessage("Не удалось проверить заказ. Повторите проверку позже."); }
    finally { operation.current = false; setBusy(false); }
  }

  async function openBank() {
    if ((!intent?.purchaseKey && !orderReference) || !order || operation.current) return;
    operation.current = true;
    setBusy(true);
    try {
      if (orderReference) {
        const identity = checkoutSessionIdentity();
        if (!identity) return;
        const result = await client.readTrainingReturn(orderReference);
        if (!result.ok || checkoutSessionIdentity() !== identity) return;
        setOrder(result.value.order);
        const url = pendingBankUrl(result.value.order);
        if (url) window.location.assign(url.href);
        return;
      }
      if (!intent?.purchaseKey || !await ownsTrainingIntent(intent, checkoutSessionIdentity)) return;
      const read = await client.readPurchaseAttempt(intent.purchaseKey, undefined, sequentialBankTarget(intent));
      if (!read.ok || !trainingOrderMatches({ orderId: order.orderId }, read.value.order)
        || (intent.game && (!read.value.gameTarget
          || subscriptionPriceSelectionKey(intent.game) !== subscriptionPriceSelectionKey(read.value.gameTarget)))
        || (!intent.game && read.value.originalTarget && !matchesTrainingSelection(intent, read.value.originalTarget))
        || !await ownsTrainingIntent(intent, checkoutSessionIdentity)) return;
      setOrder(read.value.order);
      const url = pendingBankUrl(read.value.order);
      if (url) window.location.assign(url.href);
    } catch { setMessage("Не удалось проверить исходную ссылку оплаты."); }
    finally { operation.current = false; setBusy(false); }
  }

  const game = Boolean(intent?.game || gamePurchase);
  return <main className="ph-residency-purchase ph-residency-pilot" aria-busy={busy}>
    <article className="ph-residency-card">
      <h1>{game ? "Резидентство для выбранной игры" : "Резидентство для выбранной тренировки"}</h1>
      {orderReference && !order && !message && <p role="status">Проверяем исходный заказ…</p>}
      {!intent && !orderReference && <p role="status">Откройте выбранное занятие в исходной вкладке и аккаунте.</p>}
      {intent?.game && ready && canCreate && !purchaseKey && <GamePurchaseSummary target={intent.game} basePriceMinor={intent.basePriceMinor} />}
      {intent && <p>{game ? "Игра" : "Тренировка"} {new Intl.DateTimeFormat("ru-RU", { dateStyle: "long", timeStyle: "short", timeZone: "Europe/Moscow" }).format(intent.startsAt)}</p>}
      {intent && !purchaseKey && !canCreate && <p role="status">Проверяем доступ к последовательной покупке. Оформление возможно после подтверждения доступа.</p>}
      {message && <p role="status">{message}</p>}
      {intent && !purchaseKey && ready && canCreate && <button className="ph-residency-cta" type="button" onClick={() => void start()} disabled={busy}>Купить резидентство за 790 ₽</button>}
      {pendingBankUrl(order) && <button className="ph-residency-cta" type="button" disabled={busy}
        onClick={() => void openBank()}>Продолжить оплату заказа</button>}
      {order && ["PAID", "PAID_ACTIVATION_PENDING"].includes(order.state) && <p role="status">Оплата получена. Дождитесь активации резидентства.</p>}
      {order?.state === "ACTIVE" && !returnUrl && <>
        <p role="status">Резидентство действует. Исходное занятие сейчас не удалось подтвердить.</p>
        {!game && <a className="ph-residency-cta" href={appendCurrentAuthModeToNavigableUrl("/group").href}>Выбрать другую тренировку</a>}
      </>}
      {order && ["ACTIVATION_FAILED", "PAID_REQUIRES_REVIEW", "PAYMENT_FAILED", "EXPIRED", "CANCELLED"].includes(order.state)
        && <p role="status">Заказ требует проверки. Обратитесь в поддержку клуба.</p>}
      {(purchaseKey || orderReference) && !returnUrl && <button className="ph-residency-pilot-secondary" type="button" onClick={() => void verify()} disabled={busy}>Проверить исходный заказ</button>}
      {returnUrl && <a className="ph-residency-cta" href={appendCurrentAuthModeToNavigableUrl(returnUrl).href}>{game ? "Вернуться к исходной игре" : "Вернуться к выбранной тренировке"}</a>}
    </article>
  </main>;
}
