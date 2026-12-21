import { useEffect, useMemo, useRef, useState } from 'react';
import { TENANT_KEY } from '../../consts/api_config';
import { request } from '../../utils/apiClient';
import { publicTrainingCost, trainingSchedulePrice } from './trainingSchedulePrice';

function readTrainingTariff(id: string, signal: AbortSignal) {
  return request<unknown>(`/end-user/api/v2/${TENANT_KEY}/products/one-times?exerciseId=${encodeURIComponent(id)}`, {
    method: 'GET', auth: false, credentials: 'omit', retries: 0, cache: 'no-store', signal,
  });
}

// Never pass a public amount to a transaction. The authenticated page will
// load its own checkout after sign-in, even when the exercise is unchanged.
export function useGuestTrainingCost(id: string) {
  const [amount, setAmount] = useState<number | null | undefined>(undefined);
  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort();
      setAmount(null);
    }, 8000);
    void readTrainingTariff(id, controller.signal).then(result => {
      if (!controller.signal.aborted) {
        setAmount(!result.error && result.status === 200 ? publicTrainingCost(result.data, id) : null);
      }
    }).catch(() => {
      if (!controller.signal.aborted) setAmount(null);
    }).finally(() => clearTimeout(timeout));
    return () => { clearTimeout(timeout); controller.abort(); };
  }, [id]);
  return amount;
}

export function useTrainingSchedulePrices(ids: readonly string[], enabled: boolean) {
  const listRef = useRef<HTMLDivElement>(null);
  const scope = useMemo(() => enabled ? new Set(ids) : null, [enabled, ids]);
  const [snapshot, setSnapshot] = useState<{ scope: Set<string>; prices: Map<string, string> } | null>(null);

  useEffect(() => {
    const list = listRef.current;
    if (!scope?.size || !list || typeof IntersectionObserver === 'undefined') return;
    const queued = new Set<string>();
    const started = new Set<string>();
    const active = new Set<AbortController>();
    let closed = false;
    let throttled = false;

    // A day can have over a hundred exercises. Limit reads to cards in or
    // near the viewport and stop scheduling if the catalogue throttles us.
    function pump() {
      while (!closed && !throttled && active.size < 2 && queued.size) {
        const id = queued.values().next().value!;
        queued.delete(id);
        started.add(id);
        const controller = new AbortController();
        active.add(controller);
        const timeout = setTimeout(() => controller.abort(), 8000);
        void readTrainingTariff(id, controller.signal).then(result => {
          if (closed || controller.signal.aborted) return;
          if (result.status === 429) throttled = true;
          if (result.error || result.status !== 200) return;
          const label = trainingSchedulePrice(result.data, id);
          if (!label || !scope) return;
          setSnapshot(previous => ({
            scope, prices: new Map(previous?.scope === scope ? previous.prices : []).set(id, label),
          }));
        }).catch(() => {
          // The host's availability label stays visible on read failure.
        }).finally(() => {
          clearTimeout(timeout);
          active.delete(controller);
          pump();
        });
      }
    }

    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const id = entry.target.getAttribute('data-training-id');
        if (!id || !scope.has(id) || started.has(id)) continue;
        if (entry.isIntersecting) queued.add(id);
        else queued.delete(id);
      }
      pump();
    }, { rootMargin: '480px 0px' });
    list.querySelectorAll('[data-training-id]').forEach(card => observer.observe(card));
    return () => {
      closed = true;
      observer.disconnect();
      for (const controller of active) controller.abort();
    };
  }, [scope]);

  return { listRef, prices: snapshot?.scope === scope ? snapshot.prices : null };
}
