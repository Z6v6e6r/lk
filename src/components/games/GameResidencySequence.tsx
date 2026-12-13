import { useEffect, useRef, useState } from "react";
import { useResidencyPilotAccess } from "../../residency/useResidencyPilotAccess";
import { residencyLifecycleClient } from "../../residency/residencyLifecycleTransport";
import { GAME_BANK_RETURN, RESIDENCY_ORDER_RETURN_PARAM, GAME_BANK_TARGET, RESIDENCY_GAME_RETURN, RESIDENCY_JOIN_ORDER_RETURN, RESIDENCY_CREATE_ORDER_RETURN, ownsTrainingIntent, readSequentialIntent, saveGameTarget,
  sequentialPurchaseUrl, sameResidencyGame } from "../../residency/residencyTrainingSequence";
import { apiFetchSubscriptionPricePreview } from "../../utils/apiClient";
import { appendCurrentAuthModeToNavigableUrl, resolveConfiguredAuthMode } from "../../utils/authMode";
import { PAYMENT_REF_QUERY_KEY } from "../../utils/paymentSync";
import { checkoutSessionIdentity } from "../subscription-storefront/zeroCheckoutSession";
import { returnedGameQuote, verifiedGamePurchase, type VerifiedGamePurchase } from "./gameResidencyReturn";
import { subscriptionPriceSelectionKey, type SubscriptionPriceQuote, type SubscriptionPriceTarget } from "./subscriptionPricePreview";

const sequentialSplitFenceEnabled = import.meta.env.VITE_LK1_SEQUENTIAL_SPLIT_PRICE_FENCE === "true";

const actionEnabled = (kind: SubscriptionPriceTarget["targetKind"]) => sequentialSplitFenceEnabled && (kind === "NEW_GAME"
  ? import.meta.env.VITE_LK1_BOOKING_CREATE === "true" : import.meta.env.VITE_LK1_BOOKING_JOIN === "true");

export function readGameResidencyReference(): string | null {
  const query = new URLSearchParams(window.location.search);
  if (query.has(RESIDENCY_JOIN_ORDER_RETURN) && query.has(RESIDENCY_CREATE_ORDER_RETURN)) return "invalid";
  if (!query.has(PAYMENT_REF_QUERY_KEY) && query.has(RESIDENCY_JOIN_ORDER_RETURN)) {
    const orders = query.getAll(RESIDENCY_JOIN_ORDER_RETURN);
    return orders.length === 1 && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(orders[0])
      && !query.has(RESIDENCY_GAME_RETURN) ? "join:" + orders[0] : "invalid";
  }
  if (!query.has(PAYMENT_REF_QUERY_KEY) && query.has(RESIDENCY_CREATE_ORDER_RETURN)) {
    const ids = query.getAll(RESIDENCY_CREATE_ORDER_RETURN);
    return ids.length === 1 && /^[a-f0-9-]{36}$/i.test(ids[0]) && !query.has(RESIDENCY_GAME_RETURN)
      ? "order:" + ids[0] : "invalid";
  }
  return !query.has(PAYMENT_REF_QUERY_KEY) && query.has(RESIDENCY_GAME_RETURN)
    ? query.getAll(RESIDENCY_GAME_RETURN).length === 1 ? query.get(RESIDENCY_GAME_RETURN) || "invalid" : "invalid"
    : null;
}

function returnToOrder(orderId: string) {
  const query = new URLSearchParams({ phResidencyLifecycleReturn: "1", [GAME_BANK_RETURN]: "1", [RESIDENCY_ORDER_RETURN_PARAM]: orderId });
  window.location.replace(appendCurrentAuthModeToNavigableUrl("/lk_new?" + query).href);
}

export function useVerifiedGamePurchase(reference: string | null, kind: SubscriptionPriceTarget["targetKind"] | null, gameId: string | null) {
  const [purchase, setPurchase] = useState<VerifiedGamePurchase | null>(null);
  const [checking, setChecking] = useState(Boolean(reference));
  useEffect(() => {
    if (!reference || !kind || resolveConfiguredAuthMode() !== "viva") { setChecking(false); return; }
    const controller = new AbortController();
    const read = async () => {
      if (kind === "EXISTING_GAME" && reference.startsWith("join:")) {
        const orderId = reference.slice(5);
        const identity = checkoutSessionIdentity();
        if (!identity) return null;
        const result = await residencyLifecycleClient.readJoinReturn(orderId, controller.signal);
        if (result.ok && result.value.hasContinuation) {
          if (result.value.target.gameId === gameId && !controller.signal.aborted && identity === checkoutSessionIdentity()
            && import.meta.env.VITE_LK1_BOOKING_JOIN === "true" && !new URLSearchParams(window.location.search).has("phJoinSettlement")) {
            returnToOrder(orderId);
          }
          return null;
        }
        if (!result.ok || result.value.target.gameId !== gameId || result.value.basePriceMinor === null
          || identity !== checkoutSessionIdentity()) return null;
        const restored = verifiedGamePurchase({ id: reference, orderId, game: result.value.target,
          startsAt: Date.parse(result.value.target.startsAt), binding: null, basePriceMinor: result.value.basePriceMinor }, reference, result.value);
        return restored && { ...restored, restoredIdentity: identity };
      }
      if (kind === "NEW_GAME" && reference.startsWith("order:")) {
        const orderId = reference.slice(6);
        const identity = checkoutSessionIdentity();
        if (!identity) return null;
        const result = await residencyLifecycleClient.readCreateReturn(orderId, controller.signal);
        if (result.ok && result.value.hasContinuation) {
          if (!controller.signal.aborted && identity === checkoutSessionIdentity()
            && import.meta.env.VITE_LK1_BOOKING_CREATE === "true") returnToOrder(orderId);
          return null;
        }
        if (!result.ok || result.value.activity?.state !== "AVAILABLE" || identity !== checkoutSessionIdentity()) return null;
        const restored = verifiedGamePurchase({ id:reference, orderId, binding:"split", game:result.value.target,
          startsAt:Date.parse(result.value.target.startsAt), basePriceMinor:result.value.activity.basePriceMinor }, reference, result.value);
        return restored ? { ...restored, restoredIdentity: identity } : null;
      }
      const intent = readSequentialIntent();
      if (!intent?.game || !intent.purchaseKey || intent.id !== reference || intent.game.targetKind !== kind
        || (intent.game.targetKind === "EXISTING_GAME" && intent.game.gameId !== gameId)
        || !await ownsTrainingIntent(intent, checkoutSessionIdentity)) return null;
      const result = await residencyLifecycleClient.readPurchaseAttempt(intent.purchaseKey, controller.signal, GAME_BANK_TARGET);
      if (!result.ok || !result.value.gameTarget || subscriptionPriceSelectionKey(result.value.gameTarget) !== subscriptionPriceSelectionKey(intent.game)
        || !await ownsTrainingIntent(intent, checkoutSessionIdentity)) return null;
      if (intent.game.targetKind === "NEW_GAME" && result.value.createActivity?.state === "AVAILABLE") {
        return result.value.createActivity.basePriceMinor === intent.basePriceMinor
          ? verifiedGamePurchase(intent, reference, result.value) : null;
      }
      return verifiedGamePurchase(intent, reference, result.value);
    };
    void read().then(result => {
      if (!controller.signal.aborted) setPurchase(result);
    }).catch(() => { /* Keep the returned activity closed on failed readback. */ }).finally(() => {
      if (!controller.signal.aborted) setChecking(false);
    });
    return () => controller.abort();
  }, [reference, kind, gameId]);
  return { purchase: purchase?.intent.id === reference ? purchase : null, checking };
}

export function StartResidencyForGame({ target, binding, readBasePrice }: {
  target: SubscriptionPriceTarget; binding: string; readBasePrice: () => Promise<number | null>;
}) {
  const viva = resolveConfiguredAuthMode() === "viva";
  const access = useResidencyPilotAccess(viva && actionEnabled(target.targetKind), false, true, true);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const attempt = useRef<AbortController | null>(null);
  const targetKey = subscriptionPriceSelectionKey(target);
  useEffect(() => () => attempt.current?.abort(), [targetKey, binding]);
  if (!actionEnabled(target.targetKind) || !viva || access.state !== "open" || !access.canCreate || access.sequentialGames !== true
    || (access.sequentialJoinOnly && target.targetKind !== "EXISTING_GAME")
    || (access.sequentialCreateOnly && target.targetKind !== "NEW_GAME")) return null;
  return <>
    <button className="section-cta section-cta-secondary" type="button" disabled={busy} onClick={() => {
      setBusy(true);
      setFailed(false);
      if (attempt.current) return;
      const controller = new AbortController();
      const identity = checkoutSessionIdentity();
      attempt.current = controller;
      void readBasePrice().then(async basePriceMinor => {
        if (controller.signal.aborted) return;
        if (!identity || checkoutSessionIdentity() !== identity || basePriceMinor === null) { setFailed(true); return; }
        const intent = await saveGameTarget(target, basePriceMinor, binding,
          () => !controller.signal.aborted && checkoutSessionIdentity() === identity ? identity : null);
        if (controller.signal.aborted) return;
        if (!intent) { setFailed(true); return; }
        window.location.assign(appendCurrentAuthModeToNavigableUrl(sequentialPurchaseUrl(intent)).href);
      }).catch(() => { if (!controller.signal.aborted) setFailed(true); }).finally(() => {
        attempt.current = null;
        setBusy(false);
      });
    }}>Купить резидентство и вернуться к игре</button>
    {failed && <p role="alert">Не удалось подтвердить цену или сохранить игру. Проверьте исходную вкладку и попробуйте снова.</p>}
  </>;
}

export function ReturnedResidencyGame({ purchase, target, basePriceMinor, busy, onConfirm }: {
  purchase: VerifiedGamePurchase; target: SubscriptionPriceTarget; basePriceMinor: number; busy: boolean;
  onConfirm: (quote: SubscriptionPriceQuote) => Promise<void>;
}) {
  const [quote, setQuote] = useState<SubscriptionPriceQuote | null>(null);
  const [checking, setChecking] = useState(true);
  const [version, refresh] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const confirmation = useRef<AbortController | null>(null);
  const targetKey = subscriptionPriceSelectionKey(target);
  const confirmCallback = useRef(onConfirm);
  useEffect(() => { confirmCallback.current = onConfirm; }, [onConfirm]);

  async function ownsPurchase(signal: AbortSignal) {
    if (purchase.restoredIdentity) {
      if (!purchase.intent.orderId || checkoutSessionIdentity() !== purchase.restoredIdentity) return false;
      if (purchase.intent.binding === null) {
        const read = await residencyLifecycleClient.readJoinReturn(purchase.intent.orderId, signal);
        return read.ok && read.value.activeSubscriptionId === purchase.activeSubscriptionId
          && read.value.basePriceMinor === purchase.intent.basePriceMinor
          && subscriptionPriceSelectionKey(read.value.target) === subscriptionPriceSelectionKey(purchase.intent.game)
          && checkoutSessionIdentity() === purchase.restoredIdentity;
      }
      const readback = await residencyLifecycleClient.readCreateReturn(purchase.intent.orderId, signal);
      return readback.ok && readback.value.activity?.state === "AVAILABLE"
        && readback.value.activeSubscriptionId === purchase.activeSubscriptionId
        && readback.value.activity.basePriceMinor === purchase.intent.basePriceMinor
        && sameResidencyGame(purchase.intent, readback.value.target, readback.value.activity.basePriceMinor)
        && checkoutSessionIdentity() === purchase.restoredIdentity;
    }
    return "owner" in purchase.intent && ownsTrainingIntent(purchase.intent, checkoutSessionIdentity);
  }
  async function read(signal: AbortSignal) {
    if (!actionEnabled(target.targetKind)
      || (purchase.intent.binding !== null && !sameResidencyGame(purchase.intent, target, basePriceMinor))
      || !activeNow() || !await ownsPurchase(signal) || signal.aborted) return null;
    const started = window.performance.now();
    const result = await apiFetchSubscriptionPricePreview(target, [purchase.activeSubscriptionId], signal);
    return !result.error && result.data && !signal.aborted && activeNow()
      && await ownsPurchase(signal)
      ? returnedGameQuote(purchase, target, basePriceMinor, result.data, window.performance.now() - started) : null;
  }
  function activeNow() {
    return verifiedGamePurchase(purchase.intent, purchase.intent.id, purchase) !== null;
  }
  useEffect(() => {
    const controller = new AbortController();
    setChecking(true);
    setQuote(null);
    void read(controller.signal).then(result => {
      if (!controller.signal.aborted) setQuote(result);
    }).catch(() => { /* The same quote can be requested again. */ }).finally(() => {
      if (!controller.signal.aborted) setChecking(false);
    });
    return () => { controller.abort(); confirmation.current?.abort(); };
    // Canonical key includes every selection field, and a new order changes purchase.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [purchase, targetKey, basePriceMinor, version]);

  async function confirm() {
    if (!quote || busy || confirmation.current) return;
    const controller = new AbortController();
    confirmation.current = controller;
    setConfirming(true);
    try {
      const fresh = await read(controller.signal);
      if (controller.signal.aborted) return;
      if (!fresh || fresh.amountMinor !== quote.amountMinor || fresh.basePriceMinor !== quote.basePriceMinor) { setQuote(fresh); return; }
      await confirmCallback.current(fresh);
    } catch { setQuote(null); }
    finally { confirmation.current = null; setConfirming(false); }
  }

  if (!actionEnabled(target.targetKind)) return <p role="status">Запись по этой покупке пока закрыта.</p>;

  return <div aria-busy={checking || confirming}>
    {quote ? <button className="section-cta" type="button" disabled={busy || confirming} onClick={() => void confirm()}>
      {target.targetKind === "NEW_GAME" ? "Создать игру" : "Присоединиться"} со скидкой 30% · {new Intl.NumberFormat("ru-RU").format(quote.amountMinor! / 100)} ₽
    </button> : <p role="status">{checking ? "Проверяем цену для выбранной игры…" : "Цена резидента для этой игры пока не подтверждена."}</p>}
    {!quote && !checking && <button className="section-cta section-cta-secondary" type="button" onClick={() => refresh(value => value + 1)}>Проверить цену ещё раз</button>}
  </div>;
}
