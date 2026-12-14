import { apiFetchSubscriptioName, apiFetchSubscriptions, type Subscription, type SubscriptionResponse } from "../../utils/apiClient";
import { readAuthToken } from "../../utils/authTokenStorage";
import { sanitizeSubscriptionSnapshot } from "../../utils/subscriptionSnapshotData";
import { includeResidencyGameSubscriptions, type SplitGameSubscription } from "./residencyGameDiscovery";

type JoinListRequest = Promise<Awaited<ReturnType<typeof apiFetchSubscriptions>> & { noPlans?: boolean }>;

// A cached fallback can restore existing rights, never prove the absence of a plan.
function hasNoPlans(page: SubscriptionResponse) {
  return page.last === true && page.first !== false && (page.number ?? 0) === 0
    && (page.totalElements ?? page.content.length) === page.content.length
    && page.content.every(row => row.subscriptionId.trim()
      && ["EXPIRED", "FINISHED", "INACTIVE", "RETURNED", "CANCELLED", "CANCELED"].includes(row.status));
}
let freshList: { token: string; request: JoinListRequest } | null = null;

// Use one current list for visit eligibility and Residency, including purchases made
// outside LK. Share only concurrent reads within this session, never a settled result.
function freshJoinList(token: string): JoinListRequest {
  if (freshList?.token === token) return freshList.request;
  const request = apiFetchSubscriptions({ size: 1000, fresh: true })
    .then(result => {
      if (readAuthToken() !== token || result.status === 401 || result.status === 403) return result;
      if (!result.error && Array.isArray(result.data?.content)
        && result.data.content.every(row => typeof row?.subscriptionId === "string")) {
        return { ...result, noPlans: result.status === 200 && hasNoPlans(result.data) };
      }
      return apiFetchSubscriptions();
    }, error => {
      if (readAuthToken() !== token) throw error;
      return apiFetchSubscriptions();
    })
    .finally(() => {
      if (freshList?.request === request) freshList = null;
    });
  freshList = { token, request };
  return request;
}

export async function fetchJoinSubscriptions(onNoPlans?: () => void) {
  const token = readAuthToken();
  if (!token) return { ...await apiFetchSubscriptions(), latest: null };
  // Do not block a warm ordinary preview on the optional Residency refresh.
  // A cache miss never starts a second request for the default page.
  const snapshot = await apiFetchSubscriptions({ snapshotOnly: true });
  if (readAuthToken() !== token) return { ...snapshot, latest: null };
  const latest = freshJoinList(token).then(result => {
    if (result.noPlans && readAuthToken() === token) onNoPlans?.();
    return result;
  });
  if (snapshot.data?.content?.length) {
    return { ...snapshot, latest: latest.then(result => result.data, () => null) };
  }
  return { ...await latest, latest: null };
}

export async function discoverResidencyGameSubscriptions(
  snapshot: SubscriptionResponse | null,
  ordinary: Subscription[],
  isCurrent: () => boolean,
  options: { activeOnly?: boolean; onNoPlans?: () => void } = {},
  latest?: Promise<SubscriptionResponse | null> | null,
): Promise<SplitGameSubscription[]> {
  const token = readAuthToken();
  if (!token || !isCurrent()) return ordinary;
  // CREATE has only a snapshot. JOIN passes null for an already refreshed list.
  const current = latest === undefined
    ? await freshJoinList(token).then(result => {
      if (result.noPlans && readAuthToken() === token && isCurrent()) options.onNoPlans?.();
      return result.data;
    }, () => null)
    : await latest;
  if (readAuthToken() !== token || !isCurrent()) return ordinary;
  const subscriptions = (sanitizeSubscriptionSnapshot(current) ?? sanitizeSubscriptionSnapshot(snapshot))?.content ?? [];
  return includeResidencyGameSubscriptions(subscriptions, ordinary,
    async id => (await apiFetchSubscriptioName(id, "", { requireProductId: true })).data?.productId, isCurrent, options);
}
