import assert from "node:assert/strict";
import test from "node:test";
import { isResidencyCandidate, RESIDENCY_CARRIER_PRODUCT_ID } from "../../src/residency/residencyCandidate.ts";
import { parseActiveResidencyStatus, residencyDisplaySubscription } from "../../src/residency/residencyActiveStatus.ts";
import { confirmedResidencyGameOptions, includeResidencyGameCandidates } from "../../src/components/games/residencyGameOptions.ts";
import type { SubscriptionPricePreview } from "../../src/components/games/subscriptionPricePreview.ts";
import type { Subscription } from "../../src/utils/apiClient.ts";

const subscriptionId = "00000000-0000-4000-8000-000000000009";
const providerRow = {
  subscriptionId, status: "NEW", name: "Резидентство ПадлхАБ", activationDate: null, expirationDate: null,
  hasDirectionLimitation: true, hasTypeLimitation: true, availableDirections: [{ id: 7291 }], availableTypes: [{ id: 839 }, { id: 2572 }],
} as Subscription;

test("new and active Viva carriers are only hints for the ordinary game quote", () => {
  assert.ok(isResidencyCandidate(providerRow));
  assert.ok(isResidencyCandidate({ ...providerRow, status: "ACTIVE" }));
  assert.ok(isResidencyCandidate({ ...providerRow, product: { id: RESIDENCY_CARRIER_PRODUCT_ID } }));
  for (const wrong of [{status:"HOLD"}, {status:"EXPIRED"}, {isFrozen:true}, {productId:"other"},
    {productId:RESIDENCY_CARRIER_PRODUCT_ID, product:{id:"other"}}, {availableDirections:[{id:4588}]}, {availableTypes:[{id:839}]}]) {
    assert.equal(isResidencyCandidate({ ...providerRow, ...wrong }),false);
  }
  const ordinary = { ...providerRow, subscriptionId: "ordinary", name: "Обычный", status: "ACTIVE" };
  const options = includeResidencyGameCandidates([ordinary], [providerRow, providerRow, ordinary]);
  assert.deepEqual(options.map(row => row.subscriptionId), [ordinary.subscriptionId, subscriptionId]);
  assert.deepEqual(confirmedResidencyGameOptions(options, {}), [ordinary]);
  const quote = { state: "available", confirmedSubscriptionId: subscriptionId, discounted: true } as SubscriptionPricePreview;
  assert.deepEqual(confirmedResidencyGameOptions(options, { [subscriptionId]: quote }), [ordinary]);
  assert.deepEqual(confirmedResidencyGameOptions(options, {
    [subscriptionId]: { ...quote, appliedSubscriptionProductId: RESIDENCY_CARRIER_PRODUCT_ID },
  }), options);
});

test("cabinet overlays only the matching paid term and keeps the raw Viva row", () => {
  const response = { clientSubscriptionId: subscriptionId, activeFrom: "2026-11-29T19:00:00.000Z",
    activeTo: "2026-12-29T19:00:00.000Z", checkedAt: "2026-11-29T19:01:00.000Z", validUntil: "2026-11-29T19:01:30.000Z" };
  const now = Date.parse(response.checkedAt);
  const proof = parseActiveResidencyStatus(response, subscriptionId, now);
  assert.ok(proof);
  const displayed = residencyDisplaySubscription(providerRow, proof);
  assert.equal(displayed.status, "ACTIVE");
  assert.equal(displayed.activationDate, response.activeFrom);
  assert.equal(displayed.expirationDate, response.activeTo);
  assert.equal(providerRow.activationDate, null);
  assert.equal(residencyDisplaySubscription(providerRow, undefined), providerRow);
  assert.equal(parseActiveResidencyStatus(response, "foreign", now),null);
  assert.equal(parseActiveResidencyStatus(response, subscriptionId, Date.parse(response.validUntil)),null);
  assert.equal(parseActiveResidencyStatus({ ...response, checkedAt: response.activeTo },subscriptionId),null);
});
