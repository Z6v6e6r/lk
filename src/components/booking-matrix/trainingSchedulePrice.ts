import { formatRubles } from './paymentMatrix.ts';

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

// Only the public one-time SERVICE cost is a list price. Never use a trial
// amount, infer an entitlement, or feed this display value into checkout.
export function publicTrainingCost(payload: unknown, exerciseId: string): number | null {
  const page = record(payload);
  const items = Array.isArray(payload) ? payload : page?.items ?? page?.content ?? page?.data ?? page?.results;
  if (!exerciseId || !Array.isArray(items) || items.length !== 1 || page?.hasMore === true
    || [page?.total, page?.totalElements].some(total => total != null && total !== 1)) return null;
  const item = record(items[0]);
  if (!item || typeof item.id !== 'string' || !item.id.trim() || (item.type ?? item.productType) !== 'SERVICE'
    || (item.exerciseId != null && item.exerciseId !== exerciseId)
    || [item.currency, item.currencyCode].some(value => value != null && value !== 'RUB')
    || typeof item.cost !== 'number' || !Number.isSafeInteger(item.cost) || item.cost <= 0) return null;
  return item.cost;
}

export function trainingSchedulePrice(payload: unknown, exerciseId: string): string | null {
  const cost = publicTrainingCost(payload, exerciseId);
  if (cost === null) return null;
  return `${formatRubles(cost / 100).replace(/\u00a0/g, ' ')} · льготы при записи`;
}
