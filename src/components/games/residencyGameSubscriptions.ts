import { apiFetchSubscriptioName, apiFetchSubscriptions, type Subscription, type SubscriptionResponse } from "../../utils/apiClient";
import { readAuthToken } from "../../utils/authTokenStorage";
import { sanitizeSubscriptionSnapshot } from "../../utils/subscriptionSnapshotData";
import { includeResidencyGameSubscriptions, type SplitGameSubscription } from "./residencyGameDiscovery";

let freshList: { token: string; request: Promise<SubscriptionResponse | null> } | null = null;

function readFreshResidencyList(token: string): Promise<SubscriptionResponse | null> {
  if (freshList?.token === token) return freshList.request;
  const request = apiFetchSubscriptions({ size: 1000, fresh: true })
    .then(({ data }) => sanitizeSubscriptionSnapshot(data))
    .catch(() => null)
    .finally(() => {
      if (freshList?.request === request) freshList = null;
    });
  freshList = { token, request };
  return request;
}

export async function discoverResidencyGameSubscriptions(
  snapshot: SubscriptionResponse | null,
  ordinary: Subscription[],
  isCurrent: () => boolean,
  options: { activeOnly?: boolean } = {},
): Promise<SplitGameSubscription[]> {
  const token = readAuthToken();
  if (!token || !isCurrent()) return ordinary;
  // The normal list can predate an externally funded purchase and the worker's activation.
  const latest = await readFreshResidencyList(token);
  if (!isCurrent()) return ordinary;
  const subscriptions = latest?.content ?? sanitizeSubscriptionSnapshot(snapshot)?.content ?? [];
  return includeResidencyGameSubscriptions(subscriptions, ordinary,
    async id => (await apiFetchSubscriptioName(id, "", { requireProductId: true })).data?.productId, isCurrent, options);
}
