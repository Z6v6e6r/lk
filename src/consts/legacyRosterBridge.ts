const configuredBridge = (() => {
  try {
    return import.meta.env.VITE_LEGACY_ROSTER_BRIDGE_ENABLED;
  } catch {
    // The policy is also imported by the plain Node fixtures, outside Vite.
    return undefined;
  }
})();

export const LEGACY_ROSTER_BRIDGE_ENABLED =
  String(configuredBridge ?? "false").trim().toLowerCase() === "true";
