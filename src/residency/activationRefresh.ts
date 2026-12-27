// A signal carries no identity or price. Each consumer reloads its own authenticated data.
const topic = "padlhub:residency-ready";

export function notifyResidencyReady() {
  window.dispatchEvent(new Event(topic));
  try {
    const channel = new BroadcastChannel(topic);
    channel.postMessage("refresh");
    channel.close();
  } catch { /* Storage isolation may disable cross-tab updates. */ }
}

export function listenForResidency(refresh: () => void) {
  let channel: BroadcastChannel | undefined;
  let queued = false;
  let last = -Infinity;
  const receive = () => {
    if (document.hidden) { queued = true; return; }
    queued = false;
    const now = performance.now();
    if (now - last < 1000) return;
    last = now;
    refresh();
  };
  const visible = () => { if (queued && !document.hidden) receive(); };
  window.addEventListener(topic, receive);
  document.addEventListener("visibilitychange", visible);
  try {
    channel = new BroadcastChannel(topic);
    channel.onmessage = event => { if (event.data === "refresh") receive(); };
  } catch { /* Same-page events still work. */ }
  return () => {
    window.removeEventListener(topic, receive);
    document.removeEventListener("visibilitychange", visible);
    channel?.close();
  };
}
