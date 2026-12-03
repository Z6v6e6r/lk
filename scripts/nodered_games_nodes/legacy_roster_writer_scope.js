const levelEnv = (key) => {
  try {
    return env.get(key);
  } catch {
    return undefined;
  }
};
const levelScopeRaw = levelEnv("PADLHUB_LEGACY_ROSTER_WRITER_SCOPE");
const levelScope = (() => {
  if (!levelScopeRaw) return null;
  try {
    const scope = JSON.parse(levelScopeRaw);
    const valid = typeof scope.tenantKey === "string" && scope.tenantKey === levelEnv("PADLHUB_PLATFORM_TENANT_KEY")
      && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(scope.tenantKey)
      && typeof scope.handoffId === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{15,127}$/.test(scope.handoffId)
      && Array.isArray(scope.games) && scope.games.length > 0 && scope.games.length <= 100
      && scope.games.every((game) => typeof game?.legacyId === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(game.legacyId)
        && typeof game.canonicalId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(game.canonicalId))
      && new Set(scope.games.map((game) => game.legacyId)).size === scope.games.length
      && new Set(scope.games.map((game) => game.canonicalId)).size === scope.games.length;
    return valid ? scope : null;
  } catch {
    return null;
  }
})();
const levelGame = (legacyId) => levelScope?.games.find((game) => game.legacyId === legacyId);
const levelTransport = (baseUrl) => /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/internal\/api\/v1$/.test(baseUrl);
const levelMarker = (legacyId) => {
  const game = levelGame(legacyId);
  return game ? {
    "metadata.levelRosterOwner.tenantKey": levelScope.tenantKey,
    "metadata.levelRosterOwner.canonicalId": game.canonicalId,
    "metadata.levelRosterOwner.handoffId": levelScope.handoffId,
    "metadata.levelRosterOwner.phase": "CANONICAL",
  } : null;
};

const levelFenceEnabled = levelEnv("PADLHUB_LEGACY_ROSTER_FENCE_ENABLED") === "true";
const levelOwnerPath = "metadata.levelRosterOwner";
const levelOwnerPhase = levelOwnerPath + ".phase";
const levelProtectedPhases = ["DRAIN", "CANONICAL"];
const levelLegacyWriterHeld = (legacyId, game) => (
  levelProtectedPhases.includes(game?.metadata?.levelRosterOwner?.phase)
  || (levelFenceEnabled && (!levelScope || typeof legacyId !== "string" || !legacyId || !!levelGame(legacyId)))
);
const levelOwnerSnapshot = (game) => {
  if (!Object.hasOwn(game?.metadata ?? {}, "levelRosterOwner")) return { $exists: false };
  const marker = game.metadata.levelRosterOwner;
  return marker === null ? { $type: "null" } : { $eq: marker };
};
const levelWriterHold = (message, legacyId, operationId) => {
  message.statusCode = 409;
  message.headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
  message.payload = {
    ok: false,
    code: "LEGACY_GAME_WRITER_HOLD",
    state: "OWNER_RECONCILIATION_REQUIRED",
    ...(legacyId ? { gameId: legacyId } : {}),
    ...(operationId ? { operationId } : {}),
  };
  return message;
};
