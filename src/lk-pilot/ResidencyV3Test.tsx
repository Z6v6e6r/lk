import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { readAuthToken } from "../utils/authTokenStorage";
import { CheckoutReview } from "./CheckoutReview";
import { money } from "./bookingOptionPresentation";
import type { ProductPurchase } from "./checkoutSequence";
import type { CheckoutReviewProgress } from "./raBoostCheckoutProgress";
import "./matrix.css";
import "./lk2-skin.css";

type FixtureEvent = { title: string; details: string; amountMinor: number;
  quote: { amountMinor: number; discountPercent: number; quoteId?: string; reason: string } };
type FixtureState = {
  version: 3;
  state: "pending" | "paid" | "active";
  issuedAt: number;
  expiresAt: number;
  activatedAt: number | null;
  events: [FixtureEvent, FixtureEvent];
};
const loader = document.querySelector<HTMLScriptElement>("script[data-residency-v3-check]");
const root = document.getElementById("root");
const pass = readAuthToken();
const endpoint = loader && new URL("api", loader.src);
const leave = () => location.replace("/lk-test?screen=tournament-booking");
const purchase: ProductPurchase = {
  scope: crypto.randomUUID(), targetKey: "lk-test-fpr", orderId: "lk-test:residency-order",
  product: { id: "4037a3a3-e551-4f9a-a9db-1410e46b8635", name: "Резидентство", amountMinor: 79_000, durationDays: 30 },
};

export function FixtureCheckout({ url, token }: { url: URL; token: string }) {
  const [fixture, setFixture] = useState<FixtureState>();
  const [message, setMessage] = useState("Проверяем доступ к тесту…");
  const [showCheckout, setShowCheckout] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    let expiresAt: number | undefined;
    const poll = async () => {
      if (readAuthToken() !== token || (expiresAt !== undefined && performance.now() >= expiresAt)) return leave();
      const startedAt = performance.now();
      try {
        const response = await fetch(url, {
          method: "GET", cache: "no-store", credentials: "omit", redirect: "error",
          headers: { Authorization: "Bearer " + token },
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
        });
        if (controller.signal.aborted) return;
        if ([403, 404, 410, 502].includes(response.status)) return leave();
        if (!response.ok) throw new Error("Fixture unavailable");
        const next = await response.json() as FixtureState;
        if (controller.signal.aborted) return;
        if (readAuthToken() !== token) return leave();
        if (next.version !== 3 || next.events.length !== 2
          || !["pending", "paid", "active"].includes(next.state)
          || !Number.isSafeInteger(next.issuedAt) || !Number.isSafeInteger(next.expiresAt)
          || next.expiresAt <= next.issuedAt || next.expiresAt - next.issuedAt > 30 * 60_000) throw new Error("Invalid fixture");
        expiresAt = Math.min(expiresAt ?? Infinity, startedAt + next.expiresAt - next.issuedAt);
        if (performance.now() >= expiresAt) return leave();
        setFixture(next);
        setMessage("");
      } catch {
        if (!controller.signal.aborted) {
          setFixture(undefined);
          setMessage("Не удалось получить тестовый расчёт. Повторяем проверку.");
        }
      }
      if (!controller.signal.aborted) timer = window.setTimeout(poll, 1800);
    };
    void poll();
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [url, token]);

  const common = { scope: purchase.scope, orderId: purchase.orderId, productId: purchase.product.id };
  const [fpr, pro] = fixture?.events ?? [];
  const progress: CheckoutReviewProgress | undefined = fixture && fpr && {
    purchase, now: fixture.issuedAt,
    status: fixture.state === "active" && fixture.activatedAt !== null
      ? { ...common, state: "active", activatedAt: fixture.activatedAt, paidAmountMinor: 79_000 }
      : { ...common, state: fixture.state === "pending" ? "pending" : "paid",
        paidAmountMinor: fixture.state === "pending" ? null : 79_000 },
    quote: fpr.quote.quoteId ? {
      scope: purchase.scope, targetKey: purchase.targetKey, sourceOrderId: purchase.orderId,
      status: "available", amountMinor: fpr.quote.amountMinor, issuedAt: fixture.issuedAt,
      expiresAt: fixture.issuedAt + 30_000, quoteId: fpr.quote.quoteId,
    } : null,
  };
  return <main style={{ maxWidth: 640, padding: 24, margin: "auto" }} data-test-document={purchase.scope}>
    <p><a href="/lk-test?screen=tournament-booking">В тестовый ЛК</a></p>
    <h1>Резидентство · тест версии 3</h1>
    <p>Тестовая активация. Запись и оплата отключены.</p>
    {message && <p role="status">{message}</p>}
    {fixture && fpr && pro && <>
      <section aria-label="Цена ФПР">
        <h2>{fpr.title}</h2>
        <p>{fpr.details}</p>
        <p>Разовая цена {money(fpr.amountMinor)}</p>
        <p>{fpr.quote.discountPercent ? `С Резидентством · ${money(fpr.quote.amountMinor)} · скидка ${fpr.quote.discountPercent}%`
          : "Ожидаем тестовую активацию Резидентства"}</p>
        <button type="button" onClick={() => setShowCheckout(true)}>Проверить ход тестовой покупки</button>
      </section>
      <section aria-label="Цена ПРО">
        <h2>{pro.title}</h2>
        <p>{pro.details}</p>
        <p>Разовая цена {money(pro.amountMinor)}</p>
        {pro.quote.reason === "PRO_EXCLUDED" && <p>Резидентство не применяется к ПРО.</p>}
      </section>
      {showCheckout && progress && <CheckoutReview close={() => setShowCheckout(false)} progress={progress}
        selection={{ event: fpr.title, details: fpr.details, method: "С Резидентством", amountMinor: fpr.amountMinor,
          visits: false, terms: "Запись отключена в тестовом ЛК.",
          purchase: { product: purchase.product, scope: purchase.scope, targetKey: purchase.targetKey } }} />}
    </>}
  </main>;
}

if (root && location.origin === "https://padlhub.ru" && location.pathname === "/lk-test"
  && new URLSearchParams(location.search).get("residency-check") === "1" && endpoint?.origin === "https://padlhub.su"
  && /^\/lk-pilot\/residency-v3-[a-f0-9]{16}\/api$/.test(endpoint.pathname) && !endpoint.search && !endpoint.hash) {
  document.documentElement.dataset.previewSkin = "lk2";
  createRoot(root).render(pass ? <FixtureCheckout url={endpoint} token={pass} />
    : <p>Для проверки войдите в обычный ЛК. <a href="/lk_new">Открыть ЛК</a></p>);
}
