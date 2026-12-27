import { notifyResidencyReady } from "../../residency/activationRefresh";
import { useEffect, useMemo, useState } from "react";
import { IS_DEV_RELEASE_CHANNEL } from "../../consts/api_config";
import type { Subscription } from "../../utils/apiClient";
import { readAuthToken } from "../../utils/authTokenStorage";
import { needsResidencyCheck, paidResidencyDisplay, type ResidencyDisplay } from "./residencyDisplay";

const checking: ResidencyDisplay = { state: "checking" };
const unknown: ResidencyDisplay = { state: "unknown" };

async function checkPayment(id: string, signal: AbortSignal, recover: boolean): Promise<ResidencyDisplay> {
  const token = readAuthToken();
  if (!token || IS_DEV_RELEASE_CHANNEL) return unknown;
  const response = await fetch(recover ? "https://padlhub.su/api/subscriptions/residency-recheck"
    : "https://padlhub.su/api/subscriptions/residency-display", {
    method: "POST", cache: "no-store", credentials: "omit", redirect: "error", signal,
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
    body: JSON.stringify({ clientSubscriptionId: id }),
  });
  const result = response.status === 200 ? await response.json() : null;
  return !signal.aborted && token === readAuthToken() ? paidResidencyDisplay(id, result, Date.now()) : unknown;
}

// Use a view shared by the card and the open dialog. Keep booking, QR and snapshots untouched.
export function useResidencyDisplay(owner: string | undefined, rows: Subscription[] | undefined,
  names: Record<string, string>, current: () => boolean, loading: boolean) {
  const ids = [...new Set(rows?.filter(row => needsResidencyCheck(row, names[row.subscriptionId]))
    .map(row => row.subscriptionId))].join(",");
  const scope = useMemo(() => ({ owner, rows, ids }), [owner, rows, ids]);
  const [results, setResults] = useState<{ scope: typeof scope; data: Map<string, ResidencyDisplay> }>();

  useEffect(() => {
    if (!scope.owner || !scope.ids) return;
    const cleanup = scope.ids.split(",").map(id => {
      let controller: AbortController | undefined;
      let timer: number;
      let stopped = false;
      let announced = false;
      const delays = [2000, 3000, 5000, 10000, 15000, 25000];
      const update = (value: ResidencyDisplay) => {
        setResults(prev => ({ scope, data: new Map(prev?.scope === scope ? prev.data : []).set(id, value) }));
      };
      const refresh = async (attempt = 0) => {
        if (!current()) {
          update(unknown);
          return;
        }
        controller = new AbortController();
        timer = window.setTimeout(() => controller?.abort(), 15000);
        const value = await checkPayment(id, controller.signal, attempt === 1).catch(() => unknown);
        if (stopped || !current()) return;
        window.clearTimeout(timer);
        update(value);
        if (value.state === "active") {
          if (!announced) notifyResidencyReady();
          announced = true;
          timer = window.setTimeout(() => {
            update(checking);
            void refresh();
          }, Math.min(90000, Date.parse(value.to) - Date.now()));
        } else if (attempt < delays.length) {
          timer = window.setTimeout(() => void refresh(attempt + 1), delays[attempt]);
        }
      };
      void refresh();
      return () => {
        stopped = true;
        window.clearTimeout(timer);
        controller?.abort();
      };
    });
    return () => cleanup.forEach(stop => stop());
  }, [scope, current]);

  return (row: Subscription) => {
    if (!needsResidencyCheck(row, names[row.subscriptionId])) return undefined;
    if (!scope.owner) return loading ? checking : unknown;
    if (results?.scope === scope) return results.data.get(row.subscriptionId) ?? checking;
    return checking;
  };
}
