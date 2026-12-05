function parseTrustedGameLevelUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
      return null;
    }
    return url;
  } catch {
    return null;
  }
}

export function resolveManagedGameLevelBaseUrl(
  configuredBaseUrl: string,
  activeBaseUrl: string,
  canonicalWriterEnabled: boolean,
): string | null {
  if (!canonicalWriterEnabled) return null;
  const configured = parseTrustedGameLevelUrl(configuredBaseUrl);
  const active = parseTrustedGameLevelUrl(activeBaseUrl);
  if (!configured || !active || configured.origin !== active.origin) return null;

  // LK uses the origin for the usual /lk routes and preserves a path for pinned tenants.
  const activePath = active.pathname.replace(/\/+$/, "");
  const configuredPath = configured.pathname.replace(/\/+$/, "");
  if (activePath && activePath !== configuredPath) return null;
  return active.origin + activePath;
}

export function readPublicGameInvitationId(url: URL, invitePath: string, openGameId: string): string | null {
  const path = `/${(invitePath || "/game_join").trim().replace(/^\/+|\/+$/g, "")}`;
  if (path === "/" || !url.pathname.replace(/\/+$/, "").endsWith(path)) return null;

  // Match the Tilda entry's game selection before forwarding the untrusted invitation reference.
  const hash = url.hash.slice(1);
  const hashParams = new URLSearchParams(hash.slice(hash.indexOf("?") + 1));
  const gameId = url.searchParams.get("joinGame") || hashParams.get("joinGame")
    || url.searchParams.get("gameId") || hashParams.get("gameId")
    || url.searchParams.get("id") || hashParams.get("id");
  return openGameId && gameId?.trim() === openGameId ? url.searchParams.get("invitationId") : null;
}
