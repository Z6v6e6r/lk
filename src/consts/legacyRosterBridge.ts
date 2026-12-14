const releaseFlags = (() => {
  try {
    return {
      bridge: import.meta.env.VITE_LEGACY_ROSTER_BRIDGE_ENABLED,
      managedLevel: import.meta.env.VITE_LK_GAME_LEVEL_MANAGED_ENABLED,
    };
  } catch {
    // The policy is also imported by the plain Node fixtures, outside Vite.
    return undefined;
  }
})();

export const LEGACY_ROSTER_BRIDGE_ENABLED =
  String(releaseFlags?.bridge ?? "false").trim().toLowerCase() === "true";

export const MANAGED_GAME_LEVEL_ENABLED = releaseFlags?.managedLevel === "true";
