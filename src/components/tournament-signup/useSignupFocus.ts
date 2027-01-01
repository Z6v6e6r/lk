import { useLayoutEffect, useRef } from "react";

type Destination = "one-time" | "subscription" | "catalogue";
type Hint = { event: string; exercise: string; destination: Destination; item: string; expires: number };
const key = "lk.tournament.signup.focus.v1";
const lifetime = 10 * 60_000;

// A navigation hint only. Never hydrate checkout, quotes or a pending action from storage.
export function readFocusHint(event: string, exercise: string): Hint | null {
  try {
    const hint = JSON.parse(sessionStorage.getItem(key) || "null");
    if (hint?.event !== event || hint.exercise !== exercise || typeof hint.item !== "string" || hint.item.length > 200
      || !["one-time", "subscription", "catalogue"].includes(hint.destination)
      || !Number.isFinite(hint.expires) || hint.expires <= Date.now() || hint.expires > Date.now() + lifetime) return null;
    return { event, exercise, destination: hint.destination, item: hint.item, expires: hint.expires };
  } catch { return null; }
}

function clearHint() {
  try { sessionStorage.removeItem(key); } catch { /* Storage is optional. */ }
}

function reveal(target: HTMLElement, block: ScrollLogicalPosition) {
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block, inline: "nearest", behavior: "instant" });
}

export function useSignupFocus(event: string | null, exercise: string | null, open: boolean,
  authenticated: boolean, ready: boolean, expand: (value: boolean) => void) {
  const title = useRef<HTMLDivElement>(null);
  const stack = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const current = useRef<Hint | null>(null);
  const closing = useRef(false);

  function remember(button: HTMLButtonElement, destination: Destination, item = "") {
    if (!event || !exercise) return;
    trigger.current = button;
    current.current = { event, exercise, destination, item, expires: Date.now() + lifetime };
    if (open && title.current) reveal(title.current, "start");
  }

  function dismiss() {
    closing.current = true;
    current.current = null;
    clearHint();
  }

  useLayoutEffect(() => {
    if (!open || !title.current) return;
    const heading = title.current;
    reveal(heading, "start");
    // Save only when actually leaving the page, e.g. for an external sign-in.
    const save = () => {
      const hint = current.current;
      if (!hint || hint.event !== event || hint.exercise !== exercise) return;
      try { sessionStorage.setItem(key, JSON.stringify(hint)); } catch { /* in-page sign-in still works */ }
    };
    window.addEventListener("pagehide", save);
    return () => window.removeEventListener("pagehide", save);
  }, [open, event, exercise]);

  useLayoutEffect(() => {
    if (open) return;
    if (closing.current) {
      closing.current = false;
      if (trigger.current?.isConnected) reveal(trigger.current, "center");
      trigger.current = null;
      return;
    }
    if (!event) { current.current = null; trigger.current = null; return; }
    if (!exercise || !authenticated || !ready) return;
    const hint = current.current || readFocusHint(event, exercise);
    if (!hint) return;
    if (hint.event !== event || hint.exercise !== exercise || hint.expires <= Date.now()) {
      current.current = null;
      return;
    }
    const root = stack.current;
    if (!root) {
      current.current = null;
      clearHint();
      return;
    }
    if (hint.destination !== "subscription" && root.querySelector(".tournament-signup-auth .tournament-signup-payment-purchase-toggle")) expand(true);
    const frame = requestAnimationFrame(() => {
      if (!root.isConnected) return;
      current.current = null;
      trigger.current = null;
      clearHint();
      const exact = hint.item && Array.from(root.querySelectorAll<HTMLButtonElement>("[data-signup-product]"))
        .find(button => button.dataset.signupProduct === hint.item && !button.disabled);
      const catalogue = exact && exact.closest("details");
      if (catalogue) catalogue.open = true;
      const selector = hint.destination === "one-time" ? "input[value='full:book']"
        : hint.destination === "subscription" ? "input[value^='subscription:book'], .tournament-signup-payment-option-subscription"
        : ".tournament-signup-payment-purchase-toggle";
      // Focusing a radio does not select it. Keep LK1's own default and confirmation.
      const option = exact || root.querySelector<HTMLElement>(selector);
      const target = option && !option.matches(":disabled") ? option : root;
      reveal(target, "center");
    });
    return () => cancelAnimationFrame(frame);
  }, [event, exercise, authenticated, ready, open, expand]);

  return { title, stack, remember, dismiss };
}
