import { createResidencyLifecycle } from "../../../node-red/custom-nodes/residency-lifecycle-api/lib/residency-lifecycle.mjs";
import { groupReceiptOrder, receiptActor, receiptOperation, receiptDigest, sha } from "./residencyGroupBookingReceipt.mjs";

export function groupClaimFixture(number, now = Date.now()) {
  const { order, binding } = groupReceiptOrder(number, now, 3_600_000);
  const iso = offset => new Date(now + offset).toISOString();
  const quote = { ...binding.quote, basePriceMinor: 550000, amountMinor: 275000,
    evaluatedAt: iso(-1000), expiresAt: iso(28_000) };
  const scope = {
    ...receiptActor, orderId: order.orderId, orderRequestHash: order.requestHash,
    providerClientId: order.originalTarget.providerClientId, target: order.originalTarget,
    clientSubscriptionId: order.activation.clientSubscriptionId,
    purchaseTransactionId: order.payment.providerTransactionId,
  };
  return {
    order, quote, scope,
    proof: { quote, scope, noPriorOperation: true, cupValidUntil: iso(28_500), cutoffAt: iso(3_300_000) },
    query: { ...receiptActor, orderId: order.orderId, operationId: receiptOperation, quoteSha256: receiptDigest({ scope, quote }) },
  };
}

export function createGroupClaimFixtureLifecycle({ sample, store, clock = Date.now, lookupQuote, targetPorts, onCall = () => {} }) {
  const { order } = sample;
  const forbidden = () => { onCall("effect"); throw new Error("Forbidden fixture effect"); };
  return createResidencyLifecycle({
    clock: { now: clock }, ids: { orderId: forbidden, eventId: forbidden }, sha256: sha, store,
    catalog: { read: forbidden }, discounts: { quote: forbidden }, status: { read: forbidden },
    payments: {
      create: forbidden,
      read: async () => {
        onCall("payment-get");
        return { ...order.payment, amountMinor: order.pricing.totalMinor };
      },
    },
    activation: {
      activate: forbidden,
      findInstance: async () => { onCall("instance-get"); return order.activation; },
      readPaidRight: async () => { onCall("right-get"); return { ...order.residency, proofExpiresAt: new Date(clock() + 30000).toISOString() }; },
    },
    targets: targetPorts ?? {
      owns: async client => client === order.originalTarget.providerClientId,
      resolveTraining: async () => { onCall("target-get"); return order.originalTarget; },
      readGroupBooking: forbidden,
    },
    ...(lookupQuote === null ? {} : { groupBookingQuote: { async readForClaim(scope) {
      onCall("quote-get");
      return lookupQuote ? lookupQuote(scope) : structuredClone(sample.proof);
    } } }),
  });
}
