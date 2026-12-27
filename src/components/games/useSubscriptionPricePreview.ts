import { useEffect, useMemo, useRef, useState } from "react";
import { trackClientError } from "../../utils/analytics";
import { apiFetchSubscriptionPricePreview } from "../../utils/apiClient";
import { validatedQuotes, subscriptionPricePreview, subscriptionPricePreviewsById, subscriptionPriceSelectionKey,
  type SubscriptionPriceQuote, type SubscriptionPriceTarget } from "./subscriptionPricePreview.ts";

export function useSubscriptionPricePreview({ target, subscriptionIds, actorId, enabled, availabilityLoading, sessionCurrent }: {
  sessionCurrent: () => boolean;
  target: SubscriptionPriceTarget | null;
  subscriptionIds: string[];
  actorId: string | null;
  enabled: boolean;
  availabilityLoading: boolean;
}) {
  const [refreshVersion, setRefreshVersion] = useState(0);
  const selectionKey = target ? subscriptionPriceSelectionKey(target) : "";
  const idsKey = JSON.stringify([...new Set(subscriptionIds)].sort());
  const scope = JSON.stringify([actorId, selectionKey, idsKey, enabled, availabilityLoading, refreshVersion]);
  const ids = useMemo<string[]>(() => JSON.parse(idsKey), [idsKey]);
  const [state, setState] = useState<{scope: string; loading: boolean; quotes: SubscriptionPriceQuote[] | null; receivedAt: number}>({
    scope: "", loading: false, quotes: null, receivedAt: 0,
  });
  const [conflict, setConflict] = useState<{ key: string; message: string } | null>(null);
  const gameKey = JSON.stringify([actorId, selectionKey]);
  const generation = useRef(0);
  useEffect(() => {
    if (!enabled || availabilityLoading || !target || !actorId || !ids.length || ids.length > 20) return;
    const scopeGeneration = ++generation.current;
    const started = performance.now();
    const controller = new AbortController();
    let current = true;
    let settled = false;
    setState({scope, loading: true, quotes: null, receivedAt: 0});
    const deadline = setTimeout(() => controller.abort("deadline"), 30_000);
    const debounce = setTimeout(() => {
      if (!sessionCurrent()) { clearTimeout(deadline); return; }
      const requestStartedAt = performance.now();
      void apiFetchSubscriptionPricePreview(target, ids, controller.signal).then(result => {
        if (!current || !sessionCurrent()) return;
        const elapsedMs = performance.now() - requestStartedAt;
        const serverTimeMs = result.data?.serverTimeMs;
        const hasServerTime = typeof serverTimeMs === "number" && Number.isSafeInteger(serverTimeMs)
          && serverTimeMs > 0 && Number.isFinite(elapsedMs) && elapsedMs >= 0
          && serverTimeMs + elapsedMs <= Number.MAX_SAFE_INTEGER;
        // The whole request duration conservatively covers response transit, including
        // a sequential fallback. Never consult the device wall clock for quote age.
        const receivedAt = hasServerTime ? serverTimeMs + elapsedMs : 0;
        const quotes = !result.error && hasServerTime && Array.isArray(result.data?.quotes)
          && result.data.quotes.every(quote => typeof quote?.evaluatedAt === "number"
            && quote.evaluatedAt <= serverTimeMs + 5000) ? result.data.quotes : null;
        // Validate freshness against the server clock at receipt, then retain this display snapshot for the
        // unchanged selection. CREATE/JOIN independently checks the chosen subscription;
        // this preview is never sent as authorization or as the amount to charge.
        if (target.targetKind === "EXISTING_GAME") {
          const raw = result.error?.raw as { error?: { code?: unknown } } | undefined;
          const code = result.status === 409 ? raw?.error?.code : null;
          if (code === "PRICE_PREVIEW_GAME_CANCELLED" || code === "PRICE_PREVIEW_GAME_CHANGED") {
            setConflict({ key: gameKey, message: code === "PRICE_PREVIEW_GAME_CANCELLED"
              ? "Игра отменена. Выберите другую игру."
              : "Корт или время игры изменились. Уточните условия у организатора перед оплатой." });
          } else if (quotes && validatedQuotes({ selectionKey, subscriptionIds: ids,
            durationMinutes: target.durationMinutes, loading: false, quotes, now: receivedAt })) {
            setConflict(null);
          }
        }
        setState({scope, loading: false, quotes, receivedAt});
      }).catch(() => {
        if (current) setState({scope, loading: false, quotes: null, receivedAt: 0});
      }).finally(() => { settled = true; clearTimeout(deadline); });
    }, target.targetKind === "EXISTING_GAME" ? 0 : 300);
    return () => {
      current = false; clearTimeout(debounce); clearTimeout(deadline);
      if (settled) return;
      if (!controller.signal.aborted) controller.abort("scope_disposed");
      trackClientError("preview.scope", null, { stage: "preview_scope", code: "ABORT", scopeGeneration,
        abortCause: controller.signal.reason, durationMs: performance.now() - started });
    };
    // Canonical keys include every target, account and subscription identity field.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope]);
  const canCheck = enabled && Boolean(target && actorId && ids.length && ids.length <= 20);
  const input = { selectionKey, durationMinutes: target?.durationMinutes ?? 0,
    subscriptionIds: ids, quotes: state.scope === scope ? state.quotes : null,
    loading: canCheck && (availabilityLoading || state.scope !== scope || state.loading), now: state.receivedAt };
  // Retry only transient Residency checks. Never replace a usable option, a refusal, or a stale selection.
  const retries = useRef({ key: "", count: 0 });
  const retryKey = JSON.stringify([gameKey, idsKey]);
  const transient = !input.loading && validatedQuotes(input)?.every(q => q?.status === "UNAVAILABLE"
    && (q.reasonCode === "RESIDENCY_BOOKING_CONTEXT_TEMPORARY" || q.reasonCode === "RESIDENCY_BOOKING_CONTEXT_UNAVAILABLE"));
  useEffect(() => {
    if (retries.current.key !== retryKey) retries.current = { key: retryKey, count: 0 };
    if (!canCheck || !transient || conflict?.key === gameKey) return;
    const delay = [2000, 4000, 8000, 15000][retries.current.count];
    if (!delay) return;
    const timer = setTimeout(() => {
      if (!sessionCurrent()) return;
      retries.current.count++;
      setRefreshVersion(version => version + 1);
    }, delay);
    return () => clearTimeout(timer);
  }, [retryKey, canCheck, transient, conflict, gameKey, scope, sessionCurrent]);
  const gameConflict = conflict?.key === gameKey ? conflict.message : null;
  const joinChecking = target?.targetKind === "EXISTING_GAME" && enabled && (availabilityLoading || input.loading);
  // A click can outlive a refresh or an account switch while JOIN awaits the roster.
  const gate = useRef<{ key: string; blocked: boolean } | null>(null);
  useEffect(() => {
    gate.current = { key: gameKey, blocked: Boolean(gameConflict || joinChecking) };
    return () => { gate.current = null; };
  }, [gameKey, gameConflict, joinChecking]);
  const canStartJoin = useMemo(() => () => gate.current?.key === gameKey && !gate.current.blocked, [gameKey]);
  return { ...subscriptionPricePreview(input), bySubscriptionId: subscriptionPricePreviewsById(input),
    gameConflict, joinChecking, canStartJoin,
    refresh: () => setRefreshVersion(version => version + 1) };
}
