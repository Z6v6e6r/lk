export const LEGACY_ROSTER_BRIDGE_ENABLED =
  String(import.meta.env?.VITE_LEGACY_ROSTER_BRIDGE_ENABLED ?? "false").trim().toLowerCase() === "true";
