import { trackClientError } from "./analytics";
import { appendBundleVersion } from "./bundleVersion";
import { buildLkAssetUrlCandidates } from "./lkAssetBaseUrls";
import { getLk1CashReturnPin } from "./lk1CashReturnPin";

export type WidgetMountOptions = {
  targetId?: string;
  onClose?: () => void;
  data?: unknown;
};

export type WidgetModule = {
  mount: (options?: WidgetMountOptions) => void;
  update?: (options?: WidgetMountOptions) => void;
  unmount?: (targetId?: string) => void;
};

export type LoadWidgetOptions = {
  forceReload?: boolean;
};

export type WidgetGlobalName =
  | "LKWidgetGames"
  | "LKWidgetTournaments"
  | "LKWidgetOnboarding"
  | "LKWidgetLevelsInfo"
  | "LKWidgetCommunities";

type AppWindow = Window & Record<WidgetGlobalName, WidgetModule | undefined>;

const scriptPromises: Partial<Record<WidgetGlobalName, Promise<WidgetModule>>> = {};

function buildCandidateSources(src: string): string[] {
  const baseUrl = typeof window !== "undefined" ? window.location.href : undefined;
  const runtimeCacheBust = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const withRuntimeCacheBust = (candidate: string): string => {
    const versioned = appendBundleVersion(candidate);
    try {
      const url = new URL(versioned, baseUrl);
      url.searchParams.set("module_ts", runtimeCacheBust);
      return url.toString();
    } catch {
      const separator = versioned.includes("?") ? "&" : "?";
      return `${versioned}${separator}module_ts=${encodeURIComponent(runtimeCacheBust)}`;
    }
  };

  const candidates = buildLkAssetUrlCandidates(src);
  if (candidates.length === 0) {
    return [withRuntimeCacheBust(src)];
  }

  return candidates.map(withRuntimeCacheBust);
}

function loadWidgetScript(src: string, globalName: WidgetGlobalName, integrity?: string): Promise<WidgetModule> {
  return new Promise<WidgetModule>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    if (integrity) script.integrity = integrity;
    script.async = true;
    script.crossOrigin = "anonymous";
    script.onload = () => {
      const mod = (window as unknown as AppWindow)[globalName];
      if (!mod) {
        trackClientError("widget.registration", null, { stage: "module_registration", registrationPresent: false, scriptLoadObserved: true });
        script.remove();
        reject(new Error(`Module ${globalName} did not register on window after loading ${src}`));
        return;
      }
      resolve(mod);
    };
    script.onerror = () => {
      let originEqual: boolean | undefined;
      try { originEqual = new URL(src, window.location.href).origin === window.location.origin; } catch { /* unknown */ }
      trackClientError("widget.asset", null, { stage: "asset_load", registrationPresent: Boolean((window as unknown as AppWindow)[globalName]), originEqual });
      script.remove();
      reject(new Error(`Failed to load script: ${src}`));
    };
    document.head.appendChild(script);
  });
}

export function loadWidget(
  src: string,
  globalName: WidgetGlobalName,
  options: LoadWidgetOptions = {},
): Promise<WidgetModule> {
  const appWindow = window as unknown as AppWindow;
  if (options.forceReload) {
    scriptPromises[globalName] = undefined;
    appWindow[globalName] = undefined;
  }

  if (!options.forceReload && appWindow[globalName]) {
    return Promise.resolve(appWindow[globalName] as WidgetModule);
  }

  const pending = scriptPromises[globalName];
  if (!options.forceReload && pending) {
    return pending;
  }

  const request = (async () => {
    const pin = globalName === "LKWidgetGames" ? getLk1CashReturnPin() : null;
    const candidates = pin ? [pin.gamesUrl] : buildCandidateSources(src);
    const errors: string[] = [];

    for (const candidate of candidates) {
      try {
        return await loadWidgetScript(candidate, globalName, pin?.gamesIntegrity);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        errors.push(message);
      }
    }

    scriptPromises[globalName] = undefined;
    throw new Error(errors.join(" | "));
  })();

  scriptPromises[globalName] = request;
  return request;
}
