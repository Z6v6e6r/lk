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
