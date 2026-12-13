// LK1 consumes CUP #188 as a navigation hint. This path has no checkout or usage command.
const pinned = {
  adapterId: "CUP_RA_BOOST_ADDON_V1",
  digest: "sha256:5d4cf39184082eb268893570b8b664a0a754d1d1f68d2b642dedc70f38b2e67d",
  productId: "aa5f492e-17d1-4f02-be28-16dad1660f84",
};
const reference = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,199}$/;
const reconcile = { state: "RECONCILE" };

export function createRaBoostReturnContext({ fetch: request, cupBaseUrl, cupIntegrationToken, timeoutMs, enabled, ownsProviderClient }) {
  if (!enabled) return undefined;
  return async ({ actor, purchaseKey }) => {
    if (!reference.test(purchaseKey) || !actor.actorToken) return reconcile;
    try {
      const base = new URL(cupBaseUrl);
      if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash) return reconcile;
      const endpoint = base.href.replace(/\/+$/, "") + "/internal/subscriptions/trusted-shadows/ra-boost-addon-context";
      const response = await request(endpoint, {
        method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(timeoutMs),
        headers: {
          Authorization: `Bearer ${actor.actorToken}`, "X-Subscriptions-Integration-Token": cupIntegrationToken,
          "Content-Type": "application/json", Accept: "application/json",
        },
        body: JSON.stringify({ purchaseKey }),
      });
      if (response.status !== 200 || response.redirected) return reconcile;
      const payload = await response.json();
      if (payload?.checkoutAdmission !== "STOP" || payload.usageAdmission !== "STOP") return reconcile;
      if (payload.state === "REPLAYED") return { state: "REPLAYED" };
      if (payload.state !== "OBSERVED") return reconcile;
      const { context } = payload;
      if (context?.schemaVersion !== 1 || context.contextKind !== "RA_BOOST_ADD_ON_CONTEXT" || context.adapterId !== pinned.adapterId
        || context.capabilityDigest !== pinned.digest || context.providerProductId !== pinned.productId) return reconcile;
      if (context.lifecycle?.state === "PENDING_ACTIVATION") return { state: "PENDING_ACTIVATION" };
      const verdict = context.activityReturn;
      const activity = verdict?.activity;
      if (context.lifecycle?.state !== "ACTIVE" || verdict?.allowed !== true || verdict?.purchaseKey !== purchaseKey
        || verdict?.code !== "RA_BOOST_RETURN_ALLOWED" || verdict.productChargeMinor !== 0 || verdict.usageUnits !== 1
        || verdict.participationPricing !== "SEPARATE_BEST_PRICE"
        || activity?.tenantId !== actor.tenantId || !reference.test(activity.providerClientId)
        || !await ownsProviderClient(actor, activity.providerClientId)
        || !["GAME", "GROUP_TRAINING", "TOURNAMENT"].includes(activity.bookingKind)
        || !reference.test(activity.exerciseId) || !Number.isFinite(Date.parse(activity.startsAt))) return reconcile;
      return { state: "OBSERVED", target: { exerciseId: activity.exerciseId, startsAt: activity.startsAt, bookingKind: activity.bookingKind } };
    } catch {
      return reconcile;
    }
  };
}
