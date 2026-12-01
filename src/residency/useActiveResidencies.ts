import { useEffect, useState } from "react";
import { apiFetchActiveResidency, isSubscriptionNameLookupId, type SubscriptionResponse } from "../utils/apiClient";
import { isResidencyCandidate } from "./residencyCandidate.ts";
import { parseActiveResidencyStatus, type ActiveResidencyStatus } from "./residencyActiveStatus.ts";

const empty: Readonly<Record<string, ActiveResidencyStatus>> = {};

export function useActiveResidencies(actorId: string | undefined, list: SubscriptionResponse | null) {
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<{
    actorId: string; list: SubscriptionResponse; refresh: number; proofs: Record<string, ActiveResidencyStatus>;
  } | null>(null);

  useEffect(() => {
    if (!actorId || !list) return;
    const ids = [...new Set(list.content.filter(row => row.status === "NEW"
      && isResidencyCandidate(row) && isSubscriptionNameLookupId(row.subscriptionId)).map(row => row.subscriptionId))].slice(0, 3);
    if (!ids.length) return;

    const onFocus = () => setRefresh(version => version + 1);
    window.addEventListener("focus", onFocus);
    const controller = new AbortController();
    let expiryTimer: ReturnType<typeof setTimeout> | undefined;
    const timeout = setTimeout(() => controller.abort(), 12_000);
    void Promise.all(ids.map(async id => {
      const data = await apiFetchActiveResidency(id, controller.signal).catch(() => null);
      return [id, parseActiveResidencyStatus(data, id)] as const;
    })).then(entries => {
      if (controller.signal.aborted) return;
      const proofs: Record<string, ActiveResidencyStatus> = {};
      for (const [id, proof] of entries) {
        if (proof) proofs[id] = proof;
      }
      setResult({ actorId, list, refresh, proofs });
      const expires = Math.min(...Object.values(proofs).map(proof => Date.parse(proof.activeTo)));
      if (Number.isFinite(expires)) expiryTimer = setTimeout(onFocus,
        Math.min(2_147_483_647, Math.max(1, expires - Date.now())));
    }).finally(() => clearTimeout(timeout));

    return () => {
      controller.abort();
      clearTimeout(timeout);
      clearTimeout(expiryTimer);
      window.removeEventListener("focus", onFocus);
    };
  }, [actorId, list, refresh]);

  return result?.actorId === actorId && result?.list === list && result?.refresh === refresh ? result.proofs : empty;
}
