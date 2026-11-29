import { createHash } from "node:crypto";
import {
  RESIDENCY_PRODUCT_ID, RESIDENCY_TOURNAMENT_COMPATIBILITY, validateResidencyBookingContext,
} from "../lib/residencyBookingContext.mjs";
import { isProTrainingExercise } from "../lib/proTrainingExclusion.mjs";

const actions = { TOURNAMENT: "BOOK_TOURNAMENT", GROUP_TRAINING: "BOOK_GROUP_TRAINING" };
const day = 86_400_000;

export function residencyPilotQuote(draft, event, phase, realNow) {
  if (draft.state !== "DRAFT" || draft.version !== 3 || draft.revision !== 1
    || draft.providerProductId !== RESIDENCY_PRODUCT_ID || draft.draftProjection?.policyVersion !== 3
    || Object.hasOwn(draft.draftProjection, "status")
    || !Number.isSafeInteger(event.amountMinor) || event.amountMinor <= 0
    || !Number.isSafeInteger(event.durationMinutes) || !actions[event.category]) {
    throw new Error("Unrecognized Residency test input");
  }
  const base = { amountMinor: event.amountMinor, discountPercent: 0 };
  if (event.category === "GROUP_TRAINING" && isProTrainingExercise(event)) {
    return { ...base, reason: "PRO_EXCLUDED" };
  }
  if (phase.state !== "active") return { ...base, reason: "NOT_ACTIVE" };
  if (!Number.isSafeInteger(phase.activatedAt) || phase.activatedAt > realNow) throw new Error("Invalid test activation");

  const policy = { ...draft.draftProjection, status: "PUBLISHED" };
  // Evaluate the prospective rules after their scheduled start. This context
  // exists only for this quote. It never becomes a CUP publication or instance.
  const prospectiveNow = Math.max(realNow, Date.parse(policy.effectiveAt) + 1);
  const activeFrom = new Date(Math.max(phase.activatedAt, Date.parse(policy.effectiveAt))).toISOString();
  const activeTo = new Date(Date.parse(activeFrom) + 30 * day).toISOString();
  const instant = new Date(prospectiveNow).toISOString();
  const clientSubscriptionId = "lk-test:resident";
  const subscriptionInstanceId = "lk-test:residency-instance";
  const policyDigest = "sha256:" + createHash("sha256").update(JSON.stringify(draft.draftProjection)).digest("hex");
  const context = {
    schemaVersion: 1, clientSubscriptionId, subscriptionInstanceId, policyDigest, policy,
    instance: { subscriptionInstanceId, subscriptionTypeId: policy.subscriptionTypeId, policyVersion: 3,
      state: "ACTIVE", activeFrom, activeTo, frozenUntil: null, noShowBlockedUntil: null },
    evidence: { mappingId: "lk-test:residency-mapping", mappingRevision: 1, mappingVerifiedAt: instant,
      publicationId: "lk-test:residency-policy", publishedAt: instant, instanceRevision: 1, instanceAsOf: instant },
  };
  const validated = validateResidencyBookingContext({
    schemaVersion: 1, contextKind: "RESIDENCY_BOOKING_CONTEXT", providerProductId: RESIDENCY_PRODUCT_ID,
    purchasedAt: activeFrom, runtimeCompatibility: RESIDENCY_TOURNAMENT_COMPATIBILITY,
    context, observedAt: instant, validUntil: new Date(prospectiveNow + 30_000).toISOString(),
  }, clientSubscriptionId, prospectiveNow, {
    resolutionSource: "SERVER", category: event.category, stationId: event.stationId, startsAt: event.startsAt,
    durationMinutes: event.durationMinutes, externalEventTypeId: `viva:direction:${event.directionId}:type:${event.typeId}`,
  }, actions[event.category]);
  const discountPercent = event.category === "TOURNAMENT" ? validated.rule.tournamentDiscountPercent
    : validated.rule.groupTrainingDiscountPercent;
  return { amountMinor: Math.round(event.amountMinor * (100 - discountPercent) / 100), discountPercent,
    quoteId: policyDigest, reason: "AVAILABLE" };
}
