import { ORDER_STATES } from "./residency-lifecycle.mjs";

const BATCH_SIZE = 5;
const LOOKBACK_MS = 30 * 86400000;

export function createResidencyReconcileWorker({ store, tenantId, createLifecycle, now = Date.now }) {
  let after = null;

  async function runBatch() {
    const selected = await store.listBackgroundOrders({
      tenantId, after, sinceIso: new Date(now() - LOOKBACK_MS).toISOString(), limit: BATCH_SIZE,
    });
    const counts = { checked: selected.length, activated: 0, review: 0, retry: 0 };
    for (const row of selected) {
      try {
        const lifecycle = createLifecycle({ workerClientId: row.providerClientId });
        const result = await lifecycle.reconcile({
          tenantId, userId: row.userId, orderId: row.orderId, providerClientId: row.providerClientId,
          idempotencyKey: "residency-worker:" + row.orderId,
        });
        if (result.order.state === ORDER_STATES.ACTIVE) counts.activated++;
        if (result.reviewRequired) counts.review++;
        if (result.retryable) counts.retry++;
      } catch {
        counts.retry++;
      }
    }
    after = selected.length === BATCH_SIZE ? selected.at(-1).orderId : null;
    return counts;
  }

  return { runBatch };
}
