import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaBoostReturnContext } from "../../node-red/custom-nodes/residency-lifecycle-api/lib/ra-boost-return-context.mjs";

const actor = { tenantId: "tenant-fixture", actorToken: "fixture-bearer" };
const providerClientId = "client-fixture";
const purchaseKey = "963eccb4-9b4e-4d4d-b19b-2a7f7408acc1";
const target = { exerciseId: "exercise-fixture", bookingKind: "GROUP_TRAINING", startsAt: "2026-12-03T11:00:00.000Z" };
const settings = { cupBaseUrl: "https://cup.example.invalid", cupIntegrationToken: "fixture-token", timeoutMs: 2000 };
const fixture = () => ({ state: "OBSERVED", checkoutAdmission: "STOP", usageAdmission: "STOP", context: {
  schemaVersion: 1, contextKind: "RA_BOOST_ADD_ON_CONTEXT", adapterId: "CUP_RA_BOOST_ADDON_V1",
  capabilityDigest: "sha256:5d4cf39184082eb268893570b8b664a0a754d1d1f68d2b642dedc70f38b2e67d",
  providerProductId: "aa5f492e-17d1-4f02-be28-16dad1660f84", lifecycle: { state: "ACTIVE" }, activityReturn: {
    code: "RA_BOOST_RETURN_ALLOWED", purchaseKey, allowed: true, productChargeMinor: 0, usageUnits: 1,
    participationPricing: "SEPARATE_BEST_PRICE", activity: { ...target, providerClientId, tenantId: actor.tenantId },
  },
} });

const reader = (payload) => createRaBoostReturnContext({ ...settings, enabled: true,
  ownsProviderClient: async (resolvedActor, id) => resolvedActor.actorToken === actor.actorToken && id === providerClientId,
  fetch: async (url, opts) => {
    assert.equal(url, settings.cupBaseUrl + "/internal/subscriptions/trusted-shadows/ra-boost-addon-context");
    assert.equal(opts.headers.Authorization, "Bearer fixture-bearer");
    assert.equal(opts.headers["X-Subscriptions-Integration-Token"], "fixture-token");
    assert.equal(opts.redirect, "error");
    assert.deepEqual(JSON.parse(opts.body), { purchaseKey });
    return { status: 200, json: async () => payload };
  },
});

test("LK RA Boost default OFF and exact #188 active yield only original target", async () => {
  assert.equal(createRaBoostReturnContext(settings), undefined);
  assert.deepEqual(await reader(fixture())({ actor, purchaseKey }), { state: "OBSERVED", target });
});

test("wrong actor, contract, pricing shape, or open admission never yields navigation target", async () => {
  for (const mutate of [
    row => { row.context.activityReturn.activity.providerClientId = "other"; },
    row => { row.context.capabilityDigest = "other"; },
    row => { row.context.activityReturn.participationPricing = "INCLUDED"; },
    row => { row.usageAdmission = "OPEN"; },
  ]) {
    const row = fixture();
    mutate(row);
    assert.deepEqual(await reader(row)({ actor, purchaseKey }), { state: "RECONCILE" });
  }
});

test("pending activation and exact receipt replay do not expose action or receipt identifiers", async () => {
  const pending = fixture();
  pending.context.lifecycle.state = "PENDING_ACTIVATION";
  assert.deepEqual(await reader(pending)({ actor, purchaseKey }), { state: "PENDING_ACTIVATION" });
  const replay = { state: "REPLAYED", checkoutAdmission: "STOP", usageAdmission: "STOP", receipt: { bookingId: "fixture" } };
  assert.deepEqual(await reader(replay)({ actor, purchaseKey }), { state: "REPLAYED" });
});

test("the mounted lifecycle read route checks the actor and feature before reading CUP", async () => {
  const { createResidencyLifecycleApi } = await import("../../node-red/custom-nodes/residency-lifecycle-api/lib/residency-lifecycle-http.mjs");
  const request = { method: "GET", path: `/lk/residency/orders/${purchaseKey}?state=ra-boost`, actor: { ...actor, userId: "user" } };
  const createLifecycle = () => { throw new Error("must not initialize an order or call the provider"); };
  assert.equal((await createResidencyLifecycleApi({ createLifecycle }).handle(request)).statusCode, 404);
  const api = createResidencyLifecycleApi({ createLifecycle, readRaBoostContext: reader(fixture()), previewOnly: true });
  assert.equal((await api.handle({ ...request, actor: null })).statusCode, 401);
  assert.equal((await api.handle({ ...request, path: request.path + "&state=ra-boost" })).statusCode, 404);
  const result = await api.handle(request);
  assert.equal(result.statusCode, 200);
  assert.equal(result.headers["Cache-Control"], "no-store");
  assert.deepEqual(result.body, { state: "OBSERVED", target });
});
