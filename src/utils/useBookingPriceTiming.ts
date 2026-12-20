import { useLayoutEffect, useRef } from "react";
import { trackBookingPriceTiming } from "./analytics";

type Surface = "game_details" | "game_invite" | "training";
type Sample = { start: number; actor: string | null; done: boolean; loadingSeen: boolean };

// Measure the first actionable price panel for one visible card. Identity stays local.
export function useBookingPriceTiming(surface: Surface, card: string | null, actor: string | null,
  outcome: Parameters<typeof trackBookingPriceTiming>[1] | "loading" | null) {
  const panel = useRef<HTMLDivElement>(null);
  const sample = useRef<Sample | null>(null);
  useLayoutEffect(() => {
    if (!card || document.hidden) return;
    sample.current = { start: performance.now(), actor: null, done: false, loadingSeen: false };
    const stop = () => { sample.current = null; };
    document.addEventListener("visibilitychange", stop);
    return () => {
      document.removeEventListener("visibilitychange", stop);
      stop();
    };
  }, [surface, card]);

  useLayoutEffect(() => {
    const current = sample.current;
    if (!current || current.done) return;
    if (current.actor && current.actor !== actor) {
      sample.current = null;
      return;
    }
    current.actor = actor;
    if (outcome === "loading") {
      current.loadingSeen = true;
      return;
    }
    const element = panel.current;
    if (!element || !outcome || (!actor && outcome !== "error")) return;
    // Initial empty options and a previous game's results precede the new loader effect.
    if (surface !== "training" && !current.loadingSeen) return;
    const frame = requestAnimationFrame(() => {
      if (sample.current !== current || document.hidden || panel.current !== element || !element.isConnected) return;
      const selector = surface === "training" ? ".tournament-signup-payment-option:enabled"
        : outcome === "ready" ? ".game-split-subscription-option--preview:enabled, .matrix-option:not(.matrix-option--full) input:enabled"
        : ".game-join-split-pay-option-primary:enabled, .matrix-option--full input:enabled";
      if (outcome !== "error" && !element.querySelector(selector)) return;
      current.done = true;
      trackBookingPriceTiming(surface, outcome, performance.now() - current.start);
    });
    return () => cancelAnimationFrame(frame);
  });
  return panel;
}
