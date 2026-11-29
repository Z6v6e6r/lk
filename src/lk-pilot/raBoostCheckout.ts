import { useEffect, useState, useSyncExternalStore } from "react";
import { readAuthToken } from "../utils/authTokenStorage";
import { quoteFreshnessTime, quoteTime, type PilotOfferTarget } from "./raBoostPreview";
import { readRaBoostOrderId } from "./raBoostOrderHandoff";
import type { ProductPurchase } from "./checkoutSequence";
import { readRaBoostOrderProgress, type CheckoutReviewProgress } from "./raBoostCheckoutProgress";

const url = "https://padlhub.su/lk/subscriptions/game-price-preview?pilotOffer=ra-boost";

type CheckoutIntent = Omit<ProductPurchase, "orderId">;

export function useRaBoostCheckout(intent: CheckoutIntent | null, target: PilotOfferTarget | null) {
  const [current, setCurrent] = useState<{ intent: CheckoutIntent; progress: CheckoutReviewProgress; token: string } | null>(null);
  const auth = useSyncExternalStore(intent ? subscribeCheckoutAuth : subscribeIdle, () => intent ? readAuthToken() : null, () => null);
  useEffect(() => {
    if (!intent || !auth || target?.targetKind !== "NEW_GAME") return;
    let polling: ReturnType<typeof setTimeout>;
    let expiry: ReturnType<typeof setTimeout>;
    let request: AbortController | undefined;
    let stopped = false;
    let orderId: string | null = null;

    const poll = async () => {
      orderId ??= readRaBoostOrderId(intent);
      if (auth !== readAuthToken()) return;
      if (!orderId) {
        polling = setTimeout(poll, 1_000);
        return;
      }
      const purchase = { ...intent, orderId };
      const started = performance.now();
      const controller = new AbortController();
      request = controller;
      const timeout = setTimeout(() => controller.abort(), 30_000);
      let progress: CheckoutReviewProgress | null = null;
      try {
        const response = await fetch(url, {
          method: "POST", cache: "no-store", signal: controller.signal,
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${auth}` },
          body: JSON.stringify({ target, orderId }),
        });
        if (response.ok) {
          const payload: unknown = await response.json();
          progress = readRaBoostOrderProgress(payload, purchase, Math.floor(quoteTime()), performance.now() - started);
        }
      } catch { /* Display an unavailable status until the provider can confirm it. */ }
      finally { clearTimeout(timeout); }
      if (stopped) return;
      if (auth !== readAuthToken() || orderId !== readRaBoostOrderId(intent)) {
        setCurrent(null);
        return;
      }
      clearTimeout(expiry);
      setCurrent({ intent, token: auth, progress: progress ?? { purchase, status: null, quote: null, now: Math.floor(quoteTime()) } });
      if (progress?.status?.state === "closed") return;
      if (progress?.quote?.status === "available") {
        const fresh = progress;
        const delay = Math.max(0, progress.quote.expiresAt - quoteFreshnessTime());
        expiry = setTimeout(() => {
          setCurrent({ intent, token: auth, progress: { ...fresh, quote: null, now: Math.floor(quoteTime()) } });
          void poll();
        }, delay);
      } else {
        polling = setTimeout(poll, 4_000);
      }
    };
    void poll();
    return () => {
      stopped = true;
      request?.abort();
      clearTimeout(polling);
      clearTimeout(expiry);
    };
  }, [intent, target, auth]);

  const progress = intent && current?.intent === intent && current.token === auth ? current.progress : undefined;
  const deadline = progress?.quote?.status === "available" ? progress.quote.expiresAt : 0;
  const fresh = useSyncExternalStore(subscribeCheckoutClock, () => deadline > quoteFreshnessTime(), () => false);
  return progress && deadline && !fresh ? { ...progress, quote: null } : progress;
}

const subscribeCheckoutClock = (notify: () => void) => {
  window.addEventListener("focus", notify);
  document.addEventListener("visibilitychange", notify);
  return () => {
    window.removeEventListener("focus", notify);
    document.removeEventListener("visibilitychange", notify);
  };
};

const subscribeIdle = () => () => {};

function subscribeCheckoutAuth(notify: () => void) {
  const cleanupClock = subscribeCheckoutClock(notify);
  const interval = window.setInterval(notify, 1_000);
  window.addEventListener("storage", notify);
  return () => {
    cleanupClock();
    window.clearInterval(interval);
    window.removeEventListener("storage", notify);
  };
}
