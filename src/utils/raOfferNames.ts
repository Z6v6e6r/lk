import { apiFetchSubscriptionNames, SUBSCRIPTION_NAME_BATCH_LIMIT } from "./apiClient";
import { readAuthToken } from "./authTokenStorage";
import { isRaName } from "./eventDiscountOffer";

// Use the same authenticated, batched name reader as the cabinet. A failed
// lookup must never be treated as proof that the user has no RA subscription.
export async function resolveNonRaNames(ids: string[], current: () => boolean) {
  const session = readAuthToken();
  if (!session) return false;
  for (let start = 0; start < ids.length; start += SUBSCRIPTION_NAME_BATCH_LIMIT) {
    if (!current() || session !== readAuthToken()) return false;
    const batch = ids.slice(start, start + SUBSCRIPTION_NAME_BATCH_LIMIT);
    const result = await apiFetchSubscriptionNames(batch);
    if (!current() || session !== readAuthToken() || result.error || result.status !== 200
      || !batch.every(id => result.data?.content.some(row =>
        row.subscriptionId === id && row.sertName.trim() && !isRaName(row.sertName)))) return false;
  }
  return true;
}
