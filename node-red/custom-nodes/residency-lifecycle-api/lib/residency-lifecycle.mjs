// Residency lifecycle domain (LK1 owner contour).
//
// This module is transport-agnostic. The Node-RED gateway composes its source with the
// Mongo/HTTP adapters; tests drive it with in-memory ports. It owns order state and
// orchestration only: the product terms, final price and discount lines come from
// authoritative ports (Viva product card / CUP publication), and activation is
// confirmed only by the CUP residency owner. No tariff or business rule is invented here.
//
// The renewal rule is pinned to the CUP contract: the paid window always starts at the
// transaction paymentDate and lasts exactly the product term. CUP never carries the
// remaining days of an older instance, so an early renewal that would burn those days is
// refused before any provider POST instead of failing after the money is taken.

import { residencyCreateSelection } from "./residency-create-target.mjs";
import { residencyJoinSelection, validResidencyJoinSnapshot } from "./residency-join-target.mjs";
import { residencyTournamentSelection, validResidencyTournamentSnapshot } from "./residency-tournament-target.mjs";
import { readGroupBookingAck, readGroupBookingBinding, validGroupOperationId } from "./residency-group-booking-receipt.mjs";

export const RESIDENCY_LIFECYCLE_VERSION = 1;
export const RESIDENCY_LIFECYCLE_CONTRACT = "residency-lifecycle.v2";

/** Canonical Viva product. Kept in one place; the price is always read from the provider. */
export const RESIDENCY_PRODUCT_ID = "4037a3a3-e551-4f9a-a9db-1410e46b8635";

export const ORDER_STATES = Object.freeze({
  PENDING_PAYMENT: "PENDING_PAYMENT",
  PAYMENT_FAILED: "PAYMENT_FAILED",
  EXPIRED: "EXPIRED",
  CANCELLED: "CANCELLED",
  PAID: "PAID",
  ACTIVATION_PENDING: "PAID_ACTIVATION_PENDING",
  ACTIVE: "ACTIVE",
  ACTIVATION_FAILED: "ACTIVATION_FAILED",
  PAID_REQUIRES_REVIEW: "PAID_REQUIRES_REVIEW",
});

export const RESIDENCY_STATES = Object.freeze({
  ACTIVE: "ACTIVE",
  EXPIRED: "EXPIRED",
  NONE: "NONE",
  UNAVAILABLE: "UNAVAILABLE",
});

/** Public recovery vocabulary. Derived from durable order fields, never from a request flag. */
export const RECOVERY_STATES = Object.freeze({
  NONE: "NONE",
  AWAITING_PAYMENT: "AWAITING_PAYMENT",
  AWAITING_CONFIRMATION: "AWAITING_CONFIRMATION",
  UNKNOWN_OUTCOME: "UNKNOWN_OUTCOME",
  ACTIVATION_PENDING: "ACTIVATION_PENDING",
  REVIEW_REQUIRED: "REVIEW_REQUIRED",
  TERMINAL: "TERMINAL",
});

const TERMINAL_STATES = [ORDER_STATES.ACTIVE, ORDER_STATES.CANCELLED, ORDER_STATES.PAYMENT_FAILED, ORDER_STATES.EXPIRED];
const UNRESOLVED_STATES = [ORDER_STATES.PENDING_PAYMENT, ORDER_STATES.PAID, ORDER_STATES.ACTIVATION_PENDING,
  ORDER_STATES.ACTIVATION_FAILED, ORDER_STATES.PAID_REQUIRES_REVIEW];
const CONFIRMED_TERMINAL_PAYMENT = ["FAILED"];
export const RESIDENCY_ORDER_RETURN_PARAM = "phResidencyOrder";
const TRAINING_RETURN_TARGET = "lk1training";
const GAME_RETURN_TARGET = "lk1game";
const TOURNAMENT_RETURN_TARGET = "lk1tournament";
const GROUP_ORDER_READ = Object.freeze({ readConcern: { level: "majority" }, maxTimeMS: 2000 });

const hasControls = (value) => Array.from(value).some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127);
const text = (value, max = 256) => typeof value === "string" && value.length > 0 && value.length <= max
  && value.trim() === value && !hasControls(value);
const iso = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const money = (value) => Number.isSafeInteger(value) && value >= 0;
const uuid = (value) => typeof value === "string"
  && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const stable = (value) => JSON.stringify((function sort(input) {
  if (Array.isArray(input)) return input.map(sort);
  if (input && typeof input === "object") return Object.fromEntries(Object.keys(input).sort().map((key) => [key, sort(input[key])]));
  return input;
})(value));

export class ResidencyLifecycleError extends Error {
  constructor(statusCode, code, message, details) {
    super(message || code);
    this.name = "ResidencyLifecycleError";
    this.statusCode = statusCode;
    this.code = code;
    if (details && typeof details === "object") this.details = details;
  }
}

const fail = (statusCode, code, message, details) => { throw new ResidencyLifecycleError(statusCode, code, message, details); };

/**
 * @param {object} deps
 * @param {{now:()=>number}} deps.clock
 * @param {{orderId:(tenantId:string,key:string)=>string, eventId:()=>string}} deps.ids
 * @param {(value:string)=>string} deps.sha256
 * @param {object} deps.store
 * @param {object} deps.catalog
 * @param {object} deps.payments
 * @param {object} deps.activation
 * @param {object} deps.discounts
 * @param {object} deps.status
 * @param {{readForClaim:(scope:object)=>Promise<object>}} [deps.groupBookingQuote] Trusted receiving-owner quote reader.
 * @param {object} [deps.config]
 */
export function createResidencyLifecycle(deps) {
  if (!deps || typeof deps !== "object") throw new Error("RESIDENCY_LIFECYCLE_DEPS_REQUIRED");
  const { clock, ids, sha256, store, catalog, payments, activation, discounts, status, external, targets, groupBookingQuote, readGroupCheckout } = deps;
  for (const [name, value] of Object.entries({ clock, ids, sha256, store, catalog, payments, activation, discounts, status })) {
    if (!value || typeof value !== "object" && typeof value !== "function") throw new Error("RESIDENCY_LIFECYCLE_DEP_INVALID:" + name);
  }
  const config = deps.config || {};
  const productId = config.productId || RESIDENCY_PRODUCT_ID;
  if (!uuid(productId)) throw new Error("RESIDENCY_PRODUCT_ID_INVALID");
  const maxPaymentAgeMs = Number.isSafeInteger(config.maxPaymentAgeMs) && config.maxPaymentAgeMs > 0
    ? config.maxPaymentAgeMs : 30 * 60 * 1000;
  const dispatchLeaseMs = Number.isSafeInteger(config.dispatchLeaseMs) && config.dispatchLeaseMs > 0
    ? config.dispatchLeaseMs : 2 * 60 * 1000;
  const returnTargets = config.returnTargets && typeof config.returnTargets === "object" ? config.returnTargets : null;
  const defaultReturnTarget = text(config.defaultReturnTarget, 32) ? config.defaultReturnTarget : "widget";
  const windowSlackMs = 5 * 60 * 1000;
  // The published old client posts its checkout directly to the Viva end-user API from
  // the browser. The only server-side view of such an operation is the provider's own
  // transaction list, so the guard below is a read before a new financial command and a
  // detection afterwards, never an interception of the old client.
  const externalGuardRequired = config.externalGuardRequired === true;
  const externalLookbackMs = Number.isSafeInteger(config.externalLookbackMs) && config.externalLookbackMs > 0
    ? config.externalLookbackMs : 30 * 86400000;
  const EXTERNAL_PAID_GRACE_MS = 5 * 60 * 1000;
  // A claimed CUP refresh whose answer was lost (timeout, unreadable context or no
  // context port) must stay durably ambiguous. PENDING would let the next pass treat
  // the command as never sent and issue a second one.
  const AMBIGUOUS_ACTIVATION_STATES = ["IN_FLIGHT", "UNKNOWN"];

  const nowIso = () => new Date(clock.now()).toISOString();

  function hasCausalPaymentBinding(order, receipt) {
    return text(receipt?.providerTransactionId, 128) && iso(receipt.paidAt)
      && Date.parse(receipt.paidAt) >= Date.parse(order.createdAt);
  }

  const confirmedFailure = (order, read) => read?.status === "FAILED" && !!order.payment.providerTransactionId
    && read.providerTransactionId === order.payment.providerTransactionId && read.amountMinor === order.pricing.totalMinor;
  const requiresCausalBinding = (order) => order.returnTarget === "lk1game" || order.originalTarget != null;

  function trainingSelection(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)
      || typeof value.exerciseId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value.exerciseId)
      || value.exerciseId.startsWith("demo-") || !iso(value.startsAt) || value.kind !== "GROUP_TRAINING") return null;
    return { kind: value.kind, exerciseId: value.exerciseId, startsAt: value.startsAt };
  }

  function validOriginalTarget(target) {
    return Boolean(trainingSelection(target) && uuid(target.stationId) && uuid(target.roomId)
      && uuid(target.providerClientId) && Number.isSafeInteger(target.durationMinutes)
      && target.durationMinutes > 0 && target.durationMinutes <= 720
      && Number.isSafeInteger(target.typeId) && target.typeId > 0
      && Number.isSafeInteger(target.directionId) && target.directionId > 0);
  }

  function publicSelection(target) {
    if (target?.targetKind === "NEW_GAME") return residencyCreateSelection(target);
    if (target?.targetKind === "EXISTING_GAME") return residencyJoinSelection(target);
    if (target?.targetKind === "TOURNAMENT") return residencyTournamentSelection(target);
    return trainingSelection(target);
  }

  function selectionReturnTarget(selection) {
    if (["NEW_GAME", "EXISTING_GAME"].includes(selection.targetKind)) return GAME_RETURN_TARGET;
    if (selection.targetKind === "TOURNAMENT") return TOURNAMENT_RETURN_TARGET;
    return TRAINING_RETURN_TARGET;
  }

  const createTargetDigest = (selection, providerClientId) => sha256(stable({ selection, providerClientId }));

  function validCreateTarget(target) {
    const selection = residencyCreateSelection(target);
    const offer = target.createOffer;
    return Boolean(selection && uuid(target.providerClientId)
      && target.targetDigest === createTargetDigest(selection, target.providerClientId)
      && (offer === undefined || offer?.schemaVersion === 1 && offer.currency === "RUB"
        && money(offer.basePriceMinor) && offer.basePriceMinor > 0 && iso(offer.observedAt)
        && offer.digest === createOfferDigest(target.targetDigest, offer.basePriceMinor, offer.observedAt)));
  }

  function validJoinTarget(target) {
    if (!validResidencyJoinSnapshot(target)) return false;
    const { targetDigest, ...snapshot } = target;
    return targetDigest === sha256(stable(snapshot));
  }

  function validTournamentTarget(target) {
    if (!validResidencyTournamentSnapshot(target)) return false;
    const { targetDigest, ...snapshot } = target;
    return targetDigest === sha256(stable(snapshot));
  }

  const createOfferDigest = (targetDigest, basePriceMinor, observedAt) =>
    sha256(stable({ schemaVersion: 1, targetDigest, basePriceMinor, currency: "RUB", observedAt }));

  function validOwnedTarget(order) {
    if (order.returnTarget === GAME_RETURN_TARGET) return order.originalTarget.targetKind === "EXISTING_GAME"
      ? validJoinTarget(order.originalTarget) : validCreateTarget(order.originalTarget);
    if (order.returnTarget === TOURNAMENT_RETURN_TARGET) return validTournamentTarget(order.originalTarget);
    return order.returnTarget === TRAINING_RETURN_TARGET && validOriginalTarget(order.originalTarget);
  }

  async function ownsOriginalTarget(order) {
    return !order.originalTarget || (typeof targets?.owns === "function" && await targets.owns(order.originalTarget.providerClientId));
  }

  function paymentReturnUrl(url, order) {
    if (!order.originalTarget) return url;
    const redirect = new URL(url);
    redirect.searchParams.set(RESIDENCY_ORDER_RETURN_PARAM, order.orderId);
    return redirect.href;
  }

  function validateIdempotencyKey(key) {
    if (!text(key, 128) || key.length < 16 || /\s/.test(key)) {
      fail(400, "RESIDENCY_IDEMPOTENCY_KEY_REQUIRED", "A 16-128 character Idempotency-Key is required");
    }
    return key;
  }

  function readReturnTarget(value) {
    const target = value === undefined || value === null ? defaultReturnTarget : value;
    if (!text(target, 32) || !/^[a-z][a-z0-9_-]{0,31}$/.test(target)) {
      fail(400, "RESIDENCY_RETURN_TARGET_INVALID", "The payment return target is not supported");
    }
    if (returnTargets && !returnTargets[target]) {
      fail(400, "RESIDENCY_RETURN_TARGET_INVALID", "The payment return target is not configured");
    }
    if (!returnTargets && target !== defaultReturnTarget) {
      fail(400, "RESIDENCY_RETURN_TARGET_INVALID", "The payment return target is not configured");
    }
    return target;
  }

  function requestHash(mode, expectedTotalMinor, expectedProductId, selection = null, expectedActivityPriceMinor = null) {
    return sha256(stable({
      contract: RESIDENCY_LIFECYCLE_CONTRACT, productId, mode,
      expectedTotalMinor, expectedProductId,
      ...(expectedActivityPriceMinor === null ? {} : { expectedActivityPriceMinor }),
      ...(selection ? { returnTarget: selectionReturnTarget(selection), selection } : {}),
    }));
  }

  function assertOrderShape(order) {
    if (!order || typeof order !== "object" || !uuid(order.orderId) || !text(order.tenantId, 128) || !text(order.userId, 128)
      || !text(order.idempotencyKeyHash, 128) || !text(order.requestHash, 128)
      || !Object.values(ORDER_STATES).includes(order.state) || !iso(order.createdAt) || !iso(order.updatedAt)
      || !Number.isSafeInteger(order.revision) || order.revision < 1) {
      throw new Error("RESIDENCY_ORDER_STORAGE_INVALID");
    }
    if (order.originalTarget != null && (!validOwnedTarget(order)
      || order.mode !== "NEW"
      || order.requestHash !== requestHash(order.mode, order.consent?.expectedTotalMinor,
        order.consent?.productId, publicSelection(order.originalTarget),
        order.originalTarget.targetKind === "EXISTING_GAME" ? order.originalTarget.basePriceMinor : null))) {
      throw new Error("RESIDENCY_ORDER_ORIGINAL_TARGET_INVALID");
    }
    if (!order.pricing || !money(order.pricing.baseAmountMinor) || !money(order.pricing.totalMinor)
      || !Array.isArray(order.pricing.discountLines) || order.pricing.totalMinor > order.pricing.baseAmountMinor
      || order.pricing.baseAmountMinor - order.pricing.discountLines.reduce((sum, line) => sum + line.amountMinor, 0) !== order.pricing.totalMinor) {
      throw new Error("RESIDENCY_ORDER_PRICING_INVALID");
    }
    if (!order.product || order.product.productId !== productId || !text(order.product.title, 160)
      || !Number.isSafeInteger(order.product.termDays) || order.product.termDays <= 0 || order.product.currency !== "RUB") {
      throw new Error("RESIDENCY_ORDER_PRODUCT_INVALID");
    }
    if (!order.payment || !["NONE", "DISPATCHING", "PENDING", "PAID", "FAILED", "UNKNOWN"].includes(order.payment.status)) {
      throw new Error("RESIDENCY_ORDER_PAYMENT_INVALID");
    }
    if (!order.activation || typeof order.activation !== "object" || !Array.isArray(order.events)
      || (order.residency !== null && (typeof order.residency !== "object" || !Object.values(RESIDENCY_STATES).includes(order.residency.state)))
      || ![1, null].includes(order.activeSlot)) {
      throw new Error("RESIDENCY_ORDER_STORAGE_INVALID");
    }
    return order;
  }

  function isOverdue(order) {
    return order.payment.status === "PENDING" && iso(order.payment.expiresAt)
      && clock.now() > Date.parse(order.payment.expiresAt);
  }

  /**
   * Reads the provider's own transaction list for this actor and product, then removes the
   * transactions already owned by this user's lifecycle orders. What remains is an
   * operation started outside the new owner (normally by the published old checkout).
   *
   * A failed or partial read is UNAVAILABLE, never "no other purchase": an unknown
   * outcome must keep the original operation and must not release a new financial command.
   */
  async function readExternalAttempts({ tenantId, userId }) {
    if (!external) return { state: "NOT_CONFIGURED", attempts: [] };
    let listed;
    try {
      listed = await external.list({
        tenantId, userId,
        sinceIso: new Date(clock.now() - externalLookbackMs).toISOString(),
        untilIso: nowIso(),
      });
    } catch (error) {
      return { state: "UNAVAILABLE", attempts: [], reason: text(error?.code, 64) ? error.code : "EXTERNAL_CHECK_FAILED" };
    }
    if (!listed || !Array.isArray(listed.transactions)) {
      return { state: "UNAVAILABLE", attempts: [], reason: "EXTERNAL_CHECK_INVALID" };
    }
    const ids = [];
    for (const row of listed.transactions) {
      if (!row || typeof row !== "object" || !text(row.transactionId, 128) || !iso(row.createdAt)
        || !["OPEN", "PAID", "SETTLED", "UNKNOWN"].includes(row.state)) {
        return { state: "UNAVAILABLE", attempts: [], reason: "EXTERNAL_ATTEMPT_INVALID" };
      }
      ids.push(row.transactionId);
    }
    let own = [];
    if (ids.length) {
      if (typeof store.findOrdersByTransactionIds !== "function") {
        return { state: "UNAVAILABLE", attempts: [], reason: "STORE_TX_LOOKUP_MISSING" };
      }
      try { own = await store.findOrdersByTransactionIds(tenantId, userId, ids); }
      catch { return { state: "UNAVAILABLE", attempts: [], reason: "STORE_TX_LOOKUP_FAILED" }; }
    }
    const ownIds = new Set((Array.isArray(own) ? own : [])
      .map((row) => row?.payment?.providerTransactionId).filter((value) => text(value, 128)));
    return { state: "OK", attempts: listed.transactions.filter((row) => !ownIds.has(row.transactionId)) };
  }

  /**
   * An open/unknown operation always blocks a new order. A paid one blocks unless it is
   * already reflected by an active residency, or it is the payment that produced a now
   * expired residency (created no later than that residency's validUntil). A payment
   * after validUntil is an unreflected operation and blocks.
   */
  function blockingExternalAttempts(attempts, current) {
    return attempts.filter((row) => {
      if (row.state === "OPEN" || row.state === "UNKNOWN") return true;
      if (row.state !== "PAID") return false;
      if (current?.state === RESIDENCY_STATES.ACTIVE) return false;
      if (current?.state === RESIDENCY_STATES.EXPIRED && iso(current.validUntil)
        && Date.parse(row.createdAt) <= Date.parse(current.validUntil)) return false;
      return true;
    });
  }

  function externalCheckView(view, orders) {
    if (view.state !== "OK") {
      return { state: view.state, openCount: null, paidAfterOrderCount: null, requiresReview: false,
        reason: view.reason || null, retryable: true };
    }
    const open = view.attempts.filter((row) => row.state === "OPEN" || row.state === "UNKNOWN");
    const since = orders.reduce((min, order) => {
      const at = Date.parse(order.createdAt);
      return Number.isFinite(at) && (min === null || at < min) ? at : min;
    }, null);
    const paidAfterOrder = since === null ? [] : view.attempts.filter((row) => row.state === "PAID"
      && Date.parse(row.createdAt) >= since - EXTERNAL_PAID_GRACE_MS);
    return {
      state: "OK", openCount: open.length, paidAfterOrderCount: paidAfterOrder.length,
      requiresReview: open.length > 0 || paidAfterOrder.length > 0,
      reason: null, retryable: false,
    };
  }

  /**
   * Recovery is a projection of durable fields. It therefore survives a restart, a lost
   * response and a different device, and it never depends on the mutation response that
   * created the condition.
   */
  function recoveryView(order) {
    const reason = (value) => (text(value, 64) ? value : null);
    if (order.state === ORDER_STATES.ACTIVE) {
      return { state: RECOVERY_STATES.NONE, required: false, reason: null, action: "NONE", retryable: false, since: order.updatedAt };
    }
    if (TERMINAL_STATES.includes(order.state)) {
      const codes = {
        [ORDER_STATES.CANCELLED]: "ORDER_CANCELLED",
        [ORDER_STATES.PAYMENT_FAILED]: "PAYMENT_FAILED",
        [ORDER_STATES.EXPIRED]: "ORDER_EXPIRED",
      };
      return {
        state: RECOVERY_STATES.TERMINAL, required: false,
        reason: reason(order.activation?.lastErrorCode) || reason(order.payment?.lastErrorCode) || codes[order.state] || null,
        action: "START_NEW_ORDER", retryable: false, since: order.updatedAt,
      };
    }
    if (order.state === ORDER_STATES.PAID_REQUIRES_REVIEW || order.state === ORDER_STATES.ACTIVATION_FAILED) {
      return {
        state: RECOVERY_STATES.REVIEW_REQUIRED, required: true,
        reason: reason(order.activation?.lastErrorCode) || (order.state === ORDER_STATES.PAID_REQUIRES_REVIEW ? "PAYMENT_REVIEW" : "ACTIVATION_FAILED"),
        action: "CONTACT_SUPPORT", retryable: false, since: order.updatedAt,
      };
    }
    if ((order.state === ORDER_STATES.PAID || order.state === ORDER_STATES.ACTIVATION_PENDING)
      && order.payment.status !== "PAID") {
      // A paid phase without a confirmed payment is an ambiguous outcome, not a receipt.
      // This shape can only be durable data written by an older build; it must never read
      // as "payment received" and must never free the active slot.
      return {
        state: RECOVERY_STATES.UNKNOWN_OUTCOME, required: true,
        reason: reason(order.payment?.lastErrorCode) || reason(order.activation?.lastErrorCode) || "PAYMENT_STATUS_UNKNOWN",
        action: "RETRY_RECONCILE", retryable: true,
        since: order.payment?.lastCheckedAt || order.updatedAt,
      };
    }
    if (order.state === ORDER_STATES.PAID || order.state === ORDER_STATES.ACTIVATION_PENDING) {
      return {
        state: RECOVERY_STATES.ACTIVATION_PENDING, required: true,
        reason: reason(order.activation?.lastErrorCode), action: "RETRY_RECONCILE", retryable: true,
        since: reason(order.activation?.lastErrorCode) ? order.updatedAt : order.payment?.lastCheckedAt || order.updatedAt,
      };
    }
    if (["DISPATCHING", "UNKNOWN"].includes(order.payment.status)) {
      const leaseExpired = clock.now() >= Date.parse(order.createdAt) + dispatchLeaseMs;
      return {
        state: RECOVERY_STATES.UNKNOWN_OUTCOME, required: true,
        reason: reason(order.payment?.lastErrorCode) || reason(order.activation?.lastErrorCode)
          || (leaseExpired ? "DISPATCH_LEASE_EXPIRED" : "DISPATCH_OUTCOME_UNKNOWN"),
        action: "RETRY_RECONCILE", retryable: true,
        since: order.payment?.lastCheckedAt || order.updatedAt,
      };
    }
    if (order.payment.status === "UNKNOWN") {
      return {
        state: RECOVERY_STATES.UNKNOWN_OUTCOME, required: true,
        reason: reason(order.payment?.lastErrorCode) || "PAYMENT_STATUS_UNKNOWN",
        action: "RETRY_RECONCILE", retryable: true,
        since: order.payment?.lastCheckedAt || order.updatedAt,
      };
    }
    if (isOverdue(order)) {
      return {
        state: RECOVERY_STATES.AWAITING_CONFIRMATION, required: true,
        reason: "LOCAL_PAYMENT_WINDOW_ELAPSED", action: "RETRY_RECONCILE", retryable: true,
        since: order.payment?.lastCheckedAt || order.updatedAt,
      };
    }
    return {
      state: RECOVERY_STATES.AWAITING_PAYMENT, required: false, reason: null,
      action: "PAY", retryable: true, since: order.payment?.lastCheckedAt || order.updatedAt,
    };
  }

  function paymentView(order, linkVerified) {
    const payable = order.state === ORDER_STATES.PENDING_PAYMENT && order.payment.status === "PENDING"
      && (!requiresCausalBinding(order) || (linkVerified && iso(order.payment.expiresAt) && clock.now() < Date.parse(order.payment.expiresAt)));
    const recovery = recoveryView(order);
    return {
      status: order.payment.status === "DISPATCHING" ? "UNKNOWN" : order.payment.status,
      paymentUrl: payable && text(order.payment.paymentUrl, 4096) ? order.payment.paymentUrl : null,
      expiresAt: order.payment.expiresAt || null,
      overdue: isOverdue(order),
      instruction: payable
        ? "Оплатите по ссылке. Статус обновится после подтверждения банком."
        : recovery.state === RECOVERY_STATES.UNKNOWN_OUTCOME
          ? "Платёж отправлен, результат ещё не подтверждён. Не создавайте новый заказ; проверьте этот заказ позже."
          : recovery.state === RECOVERY_STATES.ACTIVATION_PENDING
            ? "Оплата получена. Активация резидентства подтверждается клубом."
            : recovery.state === RECOVERY_STATES.REVIEW_REQUIRED
              ? "Нужна проверка клуба. Не создавайте новый заказ."
              : recovery.state === RECOVERY_STATES.AWAITING_CONFIRMATION
                ? "Ожидается подтверждение оплаты. Не создавайте новый заказ; проверьте этот заказ позже."
                : null,
    };
  }

  function publicOrder(order, linkVerified = false) {
    assertOrderShape(order);
    const recovery = recoveryView(order);
    const residency = order.residency ? {
      state: order.residency.state,
      validFrom: order.residency.validFrom,
      validUntil: order.residency.validUntil,
      source: order.residency.source,
      observedAt: order.residency.observedAt,
    } : null;
    const term = order.product.termDays * 86400000;
    return {
      schemaVersion: RESIDENCY_LIFECYCLE_VERSION,
      orderId: order.orderId,
      mode: order.mode,
      state: order.state,
      terminal: TERMINAL_STATES.includes(order.state),
      terminalReason: TERMINAL_STATES.includes(order.state) && order.state !== ORDER_STATES.ACTIVE ? recovery.reason : null,
      product: {
        productId: order.product.productId,
        title: order.product.title,
        termDays: order.product.termDays,
        currency: order.product.currency,
      },
      pricing: {
        baseAmountMinor: order.pricing.baseAmountMinor,
        discountLines: order.pricing.discountLines.map((line) => ({ ...line })),
        totalMinor: order.pricing.totalMinor,
        currency: order.pricing.currency,
      },
      consent: order.consent && money(order.consent.expectedTotalMinor)
        ? { expectedTotalMinor: order.consent.expectedTotalMinor, productId: order.consent.productId, acceptedAt: order.consent.acceptedAt }
        : null,
      renewal: order.mode === "RENEWAL" && iso(order.renewalBaseValidUntil)
        ? { baseValidUntil: order.renewalBaseValidUntil,
          minimumValidUntil: new Date(Date.parse(order.renewalBaseValidUntil) + term).toISOString() }
        : null,
      payment: paymentView(order, linkVerified),
      recovery,
      activation: {
        state: order.activation.state,
        attempts: order.activation.attempts,
        lastErrorCode: order.activation.lastErrorCode || null,
      },
      residency,
      createdAt: order.createdAt,
      updatedAt: order.updatedAt,
      revision: order.revision,
    };
  }

  function ensurePricing(quote, baseAmountMinor) {
    if (!quote || !Array.isArray(quote.discountLines)) fail(503, "RESIDENCY_PRICING_UNAVAILABLE", "Confirmed pricing is unavailable");
    const lines = quote.discountLines.map((line) => {
      if (!line || typeof line !== "object" || !text(line.code, 64) || !money(line.amountMinor)
        || line.amountMinor > baseAmountMinor || (line.title !== undefined && !text(line.title, 160))
        || (line.source !== undefined && !text(line.source, 64))) {
        fail(503, "RESIDENCY_PRICING_INVALID", "Confirmed pricing is invalid");
      }
      return { code: line.code, title: line.title || line.code, amountMinor: line.amountMinor, source: line.source || "CUP" };
    });
    if (new Set(lines.map((line) => line.code)).size !== lines.length) fail(503, "RESIDENCY_PRICING_INVALID", "Duplicate discount codes");
    const discount = lines.reduce((sum, line) => sum + line.amountMinor, 0);
    if (!money(discount) || discount > baseAmountMinor) fail(503, "RESIDENCY_PRICING_INVALID", "Discount exceeds the base amount");
    return { discountLines: lines, totalMinor: baseAmountMinor - discount };
  }

  function renewalContext(current, termDays) {
    if (!current || current.state === RESIDENCY_STATES.UNAVAILABLE) {
      return { eligible: false, reason: "STATUS_UNAVAILABLE", eligibleAt: null, currentValidUntil: null, expected: null };
    }
    if (current.state !== RESIDENCY_STATES.ACTIVE) {
      return {
        eligible: false, reason: "NOT_ACTIVE", eligibleAt: null, currentValidUntil: null,
        expected: { termDays, startsAt: "PAYMENT_DATE", earliestValidUntil: null },
      };
    }
    const base = Date.parse(current.validUntil);
    const eligible = clock.now() >= base;
    const earliestStart = Math.max(clock.now(), base);
    return {
      eligible,
      // CUP starts every paid window at its own paymentDate and never carries remaining
      // days, so an early renewal would burn them. It is refused before the transaction.
      reason: eligible ? null : "REMAINING_DAYS_NOT_TRANSFERABLE",
      eligibleAt: eligible ? null : current.validUntil,
      currentValidUntil: current.validUntil,
      expected: {
        termDays, startsAt: "PAYMENT_DATE",
        earliestValidUntil: new Date(earliestStart + termDays * 86400000).toISOString(),
      },
    };
  }

  async function readCatalog(query = {}) {
    const product = await catalog.read({ productId });
    if (!product || product.productId !== productId || !text(product.title, 160) || !money(product.priceMinor)
      || product.priceMinor <= 0 || !Number.isSafeInteger(product.termDays) || product.termDays <= 0
      || product.currency !== "RUB" || !iso(product.checkedAt)) {
      fail(503, "RESIDENCY_CATALOG_UNAVAILABLE", "The residency product is unavailable");
    }
    let current = null;
    if (text(query.tenantId, 128) && text(query.userId, 128)) {
      try { current = await getResidencyStatus({ tenantId: query.tenantId, userId: query.userId }); }
      catch { current = null; }
    }
    const renewal = current
      ? renewalContext(current, product.termDays)
      : { eligible: false, reason: "STATUS_UNAVAILABLE", eligibleAt: null, currentValidUntil: null,
        expected: { termDays: product.termDays, startsAt: "PAYMENT_DATE", earliestValidUntil: null } };
    return {
      schemaVersion: RESIDENCY_LIFECYCLE_VERSION,
      product: {
        productId: product.productId,
        title: product.title,
        termDays: product.termDays,
        priceMinor: product.priceMinor,
        currency: product.currency,
        benefits: Array.isArray(product.benefits) ? product.benefits : [],
      },
      renewalEligible: renewal.eligible,
      renewal,
      checkedAt: product.checkedAt,
    };
  }

  async function getResidencyStatus(query) {
    let result;
    try { result = await status.read({ tenantId: query.tenantId, userId: query.userId }); }
    catch { return { schemaVersion: RESIDENCY_LIFECYCLE_VERSION, state: RESIDENCY_STATES.UNAVAILABLE,
      validFrom: null, validUntil: null, source: null, observedAt: null, reason: "SOURCE_UNAVAILABLE" }; }
    if (!result || !Object.values(RESIDENCY_STATES).includes(result.state)) {
      return { schemaVersion: RESIDENCY_LIFECYCLE_VERSION, state: RESIDENCY_STATES.UNAVAILABLE, validFrom: null, validUntil: null, source: null, observedAt: null, reason: "SOURCE_INVALID" };
    }
    if (result.state === RESIDENCY_STATES.UNAVAILABLE) {
      return { schemaVersion: RESIDENCY_LIFECYCLE_VERSION, state: result.state, validFrom: null, validUntil: null, source: result.source || null, observedAt: null, reason: text(result.reason, 64) ? result.reason : "SOURCE_UNAVAILABLE" };
    }
    if (result.state !== RESIDENCY_STATES.NONE && (!iso(result.validFrom) || !iso(result.validUntil) || Date.parse(result.validUntil) <= Date.parse(result.validFrom))) {
      return { schemaVersion: RESIDENCY_LIFECYCLE_VERSION, state: RESIDENCY_STATES.UNAVAILABLE, validFrom: null, validUntil: null, source: result.source || null, observedAt: null, reason: "SOURCE_INVALID" };
    }
    return {
      schemaVersion: RESIDENCY_LIFECYCLE_VERSION,
      state: result.state,
      validFrom: result.validFrom || null,
      validUntil: result.validUntil || null,
      source: result.source || null,
      observedAt: result.observedAt || null,
      reason: null,
    };
  }

  function readConsent(command) {
    if (!money(command.expectedTotalMinor) || command.expectedTotalMinor <= 0) {
      fail(400, "RESIDENCY_PRICE_CONSENT_REQUIRED", "expectedTotalMinor is required to confirm the price");
    }
    const expectedProductId = command.expectedProductId === undefined || command.expectedProductId === null
      ? productId : command.expectedProductId;
    if (!uuid(expectedProductId)) fail(400, "RESIDENCY_REQUEST_INVALID", "expectedProductId must be a product id");
    return { expectedTotalMinor: command.expectedTotalMinor, expectedProductId };
  }

  async function createOrder(command) {
    if (!command || typeof command !== "object") fail(400, "RESIDENCY_REQUEST_INVALID", "Invalid request");
    const { tenantId, userId, idempotencyKey } = command;
    const mode = command.mode || "NEW";
    if (!text(tenantId, 128) || !text(userId, 128)) fail(401, "RESIDENCY_AUTH_REQUIRED", "Authentication required");
    if (mode !== "NEW" && mode !== "RENEWAL") fail(400, "RESIDENCY_MODE_INVALID", "mode must be NEW or RENEWAL");
    validateIdempotencyKey(idempotencyKey);
    const consent = readConsent(command);
    const returnTarget = readReturnTarget(command.returnTarget);
    if (consent.expectedProductId !== productId) {
      fail(409, "RESIDENCY_PRICE_CHANGED", "The confirmed product no longer matches", {
        expectedProductId: consent.expectedProductId, productId,
      });
    }
    const keyHash = sha256(tenantId + "\n" + userId + "\n" + idempotencyKey);
    const isBoundTraining = returnTarget === TRAINING_RETURN_TARGET && config.trainingOriginalTarget === true;
    const isBoundTournament = returnTarget === TOURNAMENT_RETURN_TARGET && config.tournamentOriginalTarget === true;
    if (returnTarget === TOURNAMENT_RETURN_TARGET && !isBoundTournament) {
      fail(503, "RESIDENCY_ORIGINAL_TARGET_UNAVAILABLE", "Ordinary tournament purchase is unavailable");
    }
    const isBoundJoin = returnTarget === GAME_RETURN_TARGET && config.joinOriginalTarget === true
      && command.selection?.targetKind === "EXISTING_GAME";
    const isBoundCreate = returnTarget === GAME_RETURN_TARGET && config.createOriginalTarget === true && !isBoundJoin;
    if (returnTarget === GAME_RETURN_TARGET && !isBoundJoin && !isBoundCreate
      && (config.joinOriginalTarget === true || config.requireOriginalForSequentialReturn === true)) {
      fail(400, "RESIDENCY_ORIGINAL_TARGET_INVALID", "Confirm a game on an enabled route");
    }
    let selection = null;
    if (isBoundTournament) {
      selection = residencyTournamentSelection(command.selection, true);
      if (!selection || mode !== "NEW") fail(400, "RESIDENCY_ORIGINAL_TARGET_INVALID", "Confirm a specific ordinary tournament");
    } else if (isBoundJoin) {
      selection = residencyJoinSelection(command.selection, true);
      if (!selection || mode !== "NEW") fail(400, "RESIDENCY_ORIGINAL_TARGET_INVALID", "Confirm a specific original game");
    } else if (isBoundCreate) {
      selection = residencyCreateSelection(command.selection, true);
      if (!selection || mode !== "NEW") fail(400, "RESIDENCY_ORIGINAL_TARGET_INVALID", "Confirm a specific original CREATE slot");
    } else if (isBoundTraining) {
      selection = trainingSelection(command.selection);
      if (!selection || Object.keys(command.selection).sort().join(",") !== "exerciseId,kind,startsAt" || mode !== "NEW") {
        fail(400, "RESIDENCY_ORIGINAL_TARGET_INVALID", "Confirm a specific original activity");
      }
    } else if (command.selection !== undefined) {
      fail(400, "RESIDENCY_ORIGINAL_TARGET_INVALID", "The original activity is not supported on this route");
    }
    const joinPrice = isBoundJoin ? command.expectedActivityPriceMinor : null;
    if (isBoundJoin && (!Number.isSafeInteger(joinPrice) || joinPrice <= 0 || joinPrice > 1_000_000)) {
      fail(400, "RESIDENCY_JOIN_PRICE_REQUIRED", "Confirm the current price of the original game");
    }
    const expectedActivityPriceMinor = isBoundJoin ? undefined : command.expectedActivityPriceMinor;
    if (expectedActivityPriceMinor !== undefined && (!isBoundCreate || !money(expectedActivityPriceMinor) || expectedActivityPriceMinor <= 0)) {
      fail(400, "RESIDENCY_ORIGINAL_TARGET_INVALID", "Invalid base price for the selected slot");
    }
    const hash = requestHash(mode, consent.expectedTotalMinor, consent.expectedProductId, selection, joinPrice);

    async function replayOrder(order) {
      assertOrderShape(order);
      if (order.tenantId !== tenantId || order.userId !== userId || order.requestHash !== hash
        || ((returnTarget === "lk1game" || order.returnTarget === "lk1game") && returnTarget !== order.returnTarget)
        || (expectedActivityPriceMinor !== undefined && order.originalTarget?.createOffer?.basePriceMinor !== expectedActivityPriceMinor)) {
        fail(409, "RESIDENCY_IDEMPOTENCY_CONFLICT", "The key was used for another request");
      }
      if (!await ownsOriginalTarget(order)) fail(404, "RESIDENCY_ORDER_NOT_FOUND", "Order not found");
      return { order: await recoverPaymentLink(order), idempotentReplay: true };
    }

    const replay = await store.findOrderByKey(tenantId, keyHash);
    if (replay) return replayOrder(replay);

    const current = await getResidencyStatus({ tenantId, userId });
    // A trustworthy UNKNOWN must not be treated as absence. Buying while the source is
    // unavailable could double-charge an existing resident, so fail closed before any
    // eligibility decision.
    if (current.state === RESIDENCY_STATES.UNAVAILABLE) {
      fail(503, "RESIDENCY_STATUS_UNAVAILABLE", "Residency status is unavailable");
    }
    if (mode === "RENEWAL" && current.state !== RESIDENCY_STATES.ACTIVE) {
      fail(409, "RESIDENCY_RENEWAL_NOT_ELIGIBLE", "Renewal requires an active residency");
    }
    if (mode === "NEW" && current.state === RESIDENCY_STATES.ACTIVE) {
      fail(409, "RESIDENCY_RENEWAL_REQUIRED", "An active residency can only be renewed");
    }
    if (mode === "RENEWAL") {
      // The CUP window starts at the new paymentDate. Renewing while days remain would
      // silently drop them, so the refusal happens here, before the durable order and
      // therefore before any provider POST. The term is the pinned product term (the
      // adapter rejects any product whose validityDays is not 30).
      const renewal = renewalContext(current, 30);
      if (!renewal.eligible) {
        fail(409, "RESIDENCY_RENEWAL_TOO_EARLY",
          "The remaining days cannot be carried into a new residency window", {
            reason: renewal.reason,
            eligibleAt: renewal.eligibleAt,
            currentValidUntil: renewal.currentValidUntil,
            expected: renewal.expected,
          });
      }
    }

    const pending = await store.findUnresolvedOrder(tenantId, userId);
    if (pending) fail(409, "RESIDENCY_ORDER_ALREADY_PENDING", "An unresolved residency order already exists");

    // A second financial command is never justified by a failed or incomplete read. The
    // check runs before the durable order and therefore before any provider POST.
    const externalView = await readExternalAttempts({ tenantId, userId });
    if (externalView.state !== "OK" && externalGuardRequired) {
      fail(503, "RESIDENCY_EXTERNAL_CHECK_UNAVAILABLE",
        "Another residency purchase could not be ruled out", { reason: externalView.reason || "EXTERNAL_CHECK_FAILED" });
    }
    if (externalView.state === "OK") {
      const blocking = blockingExternalAttempts(externalView.attempts, current);
      if (blocking.length) {
        fail(409, "RESIDENCY_EXTERNAL_PURCHASE_PENDING",
          "A residency purchase outside this checkout is still open", {
            source: "VIVA_CLIENT_TRANSACTIONS",
            count: blocking.length,
            hasOpen: blocking.some((row) => row.state !== "PAID"),
            hasPaid: blocking.some((row) => row.state === "PAID"),
            oldestCreatedAt: blocking.map((row) => row.createdAt).sort()[0],
          });
      }
    }

    const product = await catalog.read({ productId });
    if (!product || product.productId !== productId || !money(product.priceMinor) || product.priceMinor <= 0
      || !text(product.title, 160) || !Number.isSafeInteger(product.termDays) || product.termDays <= 0
      || product.currency !== "RUB" || !iso(product.checkedAt)) {
      fail(503, "RESIDENCY_CATALOG_UNAVAILABLE", "The residency product is unavailable");
    }
    let quote;
    try {
      quote = await discounts.quote({
        tenantId, userId, mode, productId, baseAmountMinor: product.priceMinor,
        residencyState: current.state, validUntil: current.validUntil,
      });
    } catch {
      fail(503, "RESIDENCY_PRICING_UNAVAILABLE", "Confirmed pricing is unavailable");
    }
    const pricing = ensurePricing(quote, product.priceMinor);
    // Consent is an exact total, not a ceiling: the user confirmed the amount shown by the
    // catalog. A lower current total is also a change (a new discount can change the terms
    // the user agreed to), so both directions are refused before the durable order.
    if (pricing.totalMinor !== consent.expectedTotalMinor) {
      fail(409, "RESIDENCY_PRICE_CHANGED", "The confirmed total no longer matches the current total", {
        expectedTotalMinor: consent.expectedTotalMinor, totalMinor: pricing.totalMinor,
        currency: product.currency, productId: product.productId,
      });
    }

    let originalTarget = null;
    if (isBoundTournament) {
      if (typeof targets?.resolveTournament !== "function" || typeof targets.owns !== "function"
        || !returnTargets?.[returnTarget]?.successUrl || !returnTargets?.[returnTarget]?.failUrl) {
        fail(503, "RESIDENCY_ORIGINAL_TARGET_UNAVAILABLE", "Original activity cannot be verified");
      }
      const verified = await targets.resolveTournament(selection);
      if (!validResidencyTournamentSnapshot(verified) || stable(residencyTournamentSelection(verified)) !== stable(selection)
        || !await targets.owns(verified.providerClientId) || Date.parse(verified.cutoffAt) <= clock.now()) {
        fail(409, "RESIDENCY_ORIGINAL_TARGET_CHANGED", "The selected tournament has changed or is no longer available");
      }
      originalTarget = { ...verified, targetDigest: sha256(stable(verified)) };
    } else if (isBoundJoin) {
      if (typeof targets?.resolveGameJoin !== "function" || typeof targets.owns !== "function"
        || !returnTargets?.[returnTarget]?.successUrl || !returnTargets?.[returnTarget]?.failUrl) {
        fail(503, "RESIDENCY_ORIGINAL_TARGET_UNAVAILABLE", "Original activity cannot be verified");
      }
      const verified = await targets.resolveGameJoin(selection);
      if (!validResidencyJoinSnapshot(verified) || stable(residencyJoinSelection(verified)) !== stable(selection)
        || !await targets.owns(verified.providerClientId) || Date.parse(selection.startsAt) <= clock.now()) {
        fail(409, "RESIDENCY_ORIGINAL_TARGET_CHANGED", "The selected game has changed or is no longer available");
      }
      if (verified.basePriceMinor !== joinPrice) fail(409, "RESIDENCY_JOIN_PRICE_CHANGED", "The original game price changed");
      originalTarget = { ...verified, targetDigest: sha256(stable(verified)) };
    } else if (isBoundCreate) {
      if (typeof targets?.resolveGameCreate !== "function" || typeof targets.owns !== "function"
        || !returnTargets?.[returnTarget]?.successUrl || !returnTargets?.[returnTarget]?.failUrl) {
        fail(503, "RESIDENCY_ORIGINAL_TARGET_UNAVAILABLE", "Original activity cannot be verified");
      }
      const verified = await targets.resolveGameCreate(selection);
      if (verified?.state === "UNKNOWN") fail(503, "RESIDENCY_ORIGINAL_TARGET_UNAVAILABLE", "Original activity cannot be verified");
      if (!uuid(verified?.providerClientId) || stable(residencyCreateSelection(verified)) !== stable(selection)
        || !await targets.owns(verified.providerClientId)
        || Date.parse(selection.startsAt) <= clock.now()) {
        fail(409, "RESIDENCY_ORIGINAL_TARGET_CHANGED", "The selected activity has changed or is no longer available");
      }
      const targetDigest = createTargetDigest(selection, verified.providerClientId);
      originalTarget = { ...selection, providerClientId: verified.providerClientId, targetDigest };
      if (verified.state === "AVAILABLE") {
        if (expectedActivityPriceMinor !== verified.basePriceMinor) {
          fail(409, "RESIDENCY_CREATE_PRICE_CHANGED", "The selected slot price has changed");
        }
        const observedAt = nowIso();
        originalTarget.createOffer = { schemaVersion: 1, currency: "RUB", basePriceMinor: verified.basePriceMinor,
          observedAt, digest: createOfferDigest(targetDigest, verified.basePriceMinor, observedAt) };
      }
    } else if (selection) {
      if (typeof targets?.resolveTraining !== "function" || !returnTargets?.[returnTarget]?.successUrl || !returnTargets?.[returnTarget]?.failUrl) {
        fail(503, "RESIDENCY_ORIGINAL_TARGET_UNAVAILABLE", "Original activity cannot be verified");
      }
      originalTarget = await targets.resolveTraining(selection);
      if (!validOriginalTarget(originalTarget) || stable(trainingSelection(originalTarget)) !== stable(selection)
        || Date.parse(originalTarget.startsAt) <= clock.now()) {
        fail(409, "RESIDENCY_ORIGINAL_TARGET_CHANGED", "The selected activity has changed or is no longer available");
      }
      originalTarget = { ...selection, stationId: originalTarget.stationId, roomId: originalTarget.roomId,
        durationMinutes: originalTarget.durationMinutes, directionId: originalTarget.directionId, typeId: originalTarget.typeId,
        providerClientId: originalTarget.providerClientId };
    }
    const now = nowIso();
    const order = {
      schemaVersion: RESIDENCY_LIFECYCLE_VERSION,
      orderId: ids.orderId(tenantId, keyHash),
      tenantId, userId,
      idempotencyKeyHash: keyHash,
      requestHash: hash,
      mode,
      state: ORDER_STATES.PENDING_PAYMENT,
      product: { productId: product.productId, title: product.title, termDays: product.termDays, currency: product.currency },
      pricing: { baseAmountMinor: product.priceMinor, discountLines: pricing.discountLines, totalMinor: pricing.totalMinor, currency: product.currency },
      consent: { expectedTotalMinor: consent.expectedTotalMinor, productId: consent.expectedProductId, acceptedAt: now },
      returnTarget,
      ...(originalTarget ? { originalTarget } : {}),
      payment: { status: "DISPATCHING", providerTransactionId: null, paymentUrl: null, expiresAt: null, paidAt: null,
        lastCheckedAt: now, lastErrorCode: null },
      activation: { state: "DISPATCHING", attempts: 0, lastErrorCode: null, clientSubscriptionId: null,
        startedAt: null, recoveryRetries: 0 },
      residency: null,
      events: [],
      activeSlot: 1,
      renewalBaseValidUntil: mode === "RENEWAL" ? current.validUntil : null,
      createdAt: now,
      updatedAt: now,
      revision: 1,
    };

    // The durable attempt exists before the provider POST. A crash after this point leaves
    // DISPATCHING; the order keeps its active slot and is resolved by provider/CUP
    // evidence, never by a second POST or by the mere passage of time.
    const inserted = await store.insertOrder(order);
    if (!inserted?.ok) {
      const existing = await store.findOrderByKey(tenantId, keyHash);
      if (existing) return replayOrder(existing);
      const active = await store.findUnresolvedOrder(tenantId, userId);
      if (active) fail(409, "RESIDENCY_ORDER_ALREADY_PENDING", "An unresolved residency order already exists");
      fail(409, "RESIDENCY_ORDER_CONFLICT", "The order was created concurrently");
    }

    let payment;
    try {
      // CREATE admits equality at the 30-minute cutoff. The provider uses an exclusive bound.
      const dispatchBeforeMs = !originalTarget ? undefined
        : isBoundCreate ? Date.parse(originalTarget.startsAt) - 30 * 60_000 + 1
        : Date.parse(isBoundTournament ? originalTarget.cutoffAt : originalTarget.startsAt);
      if (dispatchBeforeMs !== undefined && !(clock.now() < dispatchBeforeMs)) {
        throw Object.assign(new Error("Original activity deadline has passed"), {
          code: "RESIDENCY_ORIGINAL_TARGET_EXPIRED", outcome: "REJECTED",
        });
      }
      payment = await payments.create({
        tenantId, userId, orderId: order.orderId, mode,
        productId: product.productId, amountMinor: pricing.totalMinor, currency: product.currency,
        successUrl: paymentReturnUrl(returnTargets?.[returnTarget]?.successUrl, order),
        failUrl: paymentReturnUrl(returnTargets?.[returnTarget]?.failUrl, order),
        ...(dispatchBeforeMs === undefined ? {} : { dispatchBeforeMs }),
        ...(requiresCausalBinding(order) ? { requireCausalPayment: true, requireConfirmedCard: !!order.originalTarget } : {}),
      });
    } catch (error) {
      const rejected = error?.outcome === "REJECTED";
      const code = text(error?.code, 64) ? error.code : "DISPATCH_OUTCOME_UNKNOWN";
      if (rejected) {
        // The provider refused the request with a 4xx and created nothing: a confirmed
        // basis for a terminal local failure.
        const failed = await applyCreateOutcome(order, ORDER_STATES.PAYMENT_FAILED, {
          payment: { ...order.payment, status: "FAILED", paymentUrl: null, lastCheckedAt: nowIso(), lastErrorCode: code },
          activation: { ...order.activation, state: "NOT_STARTED", lastErrorCode: code },
        });
        return { order: publicOrder(failed), idempotentReplay: false };
      }
      // The outcome is unknown. The order stays unresolved and keeps the active slot: no
      // delivered link does not prove that no financial operation exists.
      const unresolved = await applyCreateOutcome(order, ORDER_STATES.PENDING_PAYMENT, {
        payment: { ...order.payment, status: "UNKNOWN", paymentUrl: null, lastCheckedAt: nowIso(), lastErrorCode: code },
        activation: { ...order.activation, state: "NOT_STARTED", lastErrorCode: "DISPATCH_OUTCOME_UNKNOWN" },
      });
      return { order: publicOrder(unresolved), idempotentReplay: false, recoveryRequired: true };
    }
    if (!payment || !["PENDING", "PAID", "UNCONFIRMED"].includes(payment.status)) {
      const unresolved = await applyCreateOutcome(order, ORDER_STATES.PENDING_PAYMENT, {
        payment: { ...order.payment, status: "UNKNOWN", paymentUrl: null, lastCheckedAt: nowIso(), lastErrorCode: "PAYMENT_INVALID" },
        activation: { ...order.activation, state: "NOT_STARTED", lastErrorCode: "DISPATCH_OUTCOME_UNKNOWN" },
      });
      return { order: publicOrder(unresolved), idempotentReplay: false, recoveryRequired: true };
    }
    if (payment.status === "UNCONFIRMED"
      || (requiresCausalBinding(order) && payment.status === "PAID" && !hasCausalPaymentBinding(order, payment))) {
      // The provider accepted the request but the result could not be verified. Keep the
      // transaction id that is already known so a later read recovers the late result.
      const transactionId = text(payment.providerTransactionId, 128) ? payment.providerTransactionId : null;
      const unresolved = await applyCreateOutcome(order, ORDER_STATES.PENDING_PAYMENT, {
        payment: {
          ...order.payment, status: "UNKNOWN", providerTransactionId: transactionId, paymentUrl: null,
          lastCheckedAt: nowIso(), lastErrorCode: text(payment.reason, 64) ? payment.reason : "DISPATCH_OUTCOME_UNKNOWN",
        },
        activation: { ...order.activation, state: "NOT_STARTED", lastErrorCode: "DISPATCH_OUTCOME_UNKNOWN" },
      });
      return { order: publicOrder(unresolved), idempotentReplay: false, recoveryRequired: true };
    }
    if (!money(payment.amountMinor) || payment.amountMinor !== pricing.totalMinor) {
      const unresolved = await applyCreateOutcome(order, ORDER_STATES.PENDING_PAYMENT, {
        payment: { ...order.payment, status: "UNKNOWN",
          providerTransactionId: text(payment.providerTransactionId, 128) ? payment.providerTransactionId : null,
          paymentUrl: null, lastCheckedAt: nowIso(), lastErrorCode: "PAYMENT_AMOUNT_MISMATCH" },
        activation: { ...order.activation, state: "NOT_STARTED", lastErrorCode: "DISPATCH_OUTCOME_UNKNOWN" },
      });
      return { order: publicOrder(unresolved), idempotentReplay: false, recoveryRequired: true };
    }
    if (payment.status === "PENDING" && !text(payment.providerTransactionId, 128)) {
      // A payable link without a provider id cannot be verified, recovered or safely
      // voided. Keep the attempt unresolved instead of advertising an unverifiable link.
      const unresolved = await applyCreateOutcome(order, ORDER_STATES.PENDING_PAYMENT, {
        payment: { ...order.payment, status: "UNKNOWN", paymentUrl: null, lastCheckedAt: nowIso(), lastErrorCode: "TRANSACTION_ID_MISSING" },
        activation: { ...order.activation, state: "NOT_STARTED", lastErrorCode: "DISPATCH_OUTCOME_UNKNOWN" },
      });
      return { order: publicOrder(unresolved), idempotentReplay: false, recoveryRequired: true };
    }

    // The pre-create list and the provider POST are not atomic. Re-read the list after the
    // provider created our transaction: if a second (old-client) operation appeared in that
    // window, keep the durable order but do not hand the user a second payable link.
    if (payment.status === "PENDING" && text(payment.paymentUrl, 4096)) {
      const after = await readExternalAttempts({ tenantId, userId });
      const raceError = after.state !== "OK" && externalGuardRequired ? (after.reason || "EXTERNAL_CHECK_FAILED")
        : after.state === "OK" ? (blockingExternalAttempts(
          after.attempts.filter((row) => row.transactionId !== payment.providerTransactionId), current).length
          ? "EXTERNAL_PURCHASE_DETECTED" : null)
          : null;
      if (raceError) {
        const unresolved = await applyCreateOutcome(order, ORDER_STATES.PENDING_PAYMENT, {
          payment: {
            ...order.payment, status: "UNKNOWN",
            providerTransactionId: text(payment.providerTransactionId, 128) ? payment.providerTransactionId : null,
            paymentUrl: null, lastCheckedAt: nowIso(), lastErrorCode: raceError,
          },
          activation: { ...order.activation, state: "NOT_STARTED", lastErrorCode: raceError },
        });
        return { order: publicOrder(unresolved), idempotentReplay: false, recoveryRequired: true };
      }
    }

    const nextState = payment.status === "PAID" ? ORDER_STATES.PAID : ORDER_STATES.PENDING_PAYMENT;
    const updated = await applyCreateOutcome(order, nextState, {
      payment: {
        status: payment.status,
        providerTransactionId: text(payment.providerTransactionId, 128) ? payment.providerTransactionId : null,
        paymentUrl: payment.status === "PENDING" && text(payment.paymentUrl, 4096) ? payment.paymentUrl : null,
        expiresAt: payment.expiresAt && iso(payment.expiresAt) ? payment.expiresAt : null,
        paidAt: payment.status === "PAID" ? (payment.paidAt && iso(payment.paidAt) ? payment.paidAt : nowIso()) : null,
        lastCheckedAt: nowIso(), lastErrorCode: null,
      },
      activation: { ...order.activation, state: "NOT_STARTED" },
    });
    return { order: publicOrder(updated, true), idempotentReplay: false };
  }

  /**
   * The local payment window is not the provider's payment lifetime. Passing it never
   * releases the possibility of a new checkout: only a confirmed terminal provider
   * result (or a confirmed PAID) changes the order.
   */
  async function expireIfDue(order) {
    if (order.state !== ORDER_STATES.PENDING_PAYMENT) return order;
    if (["DISPATCHING", "UNKNOWN"].includes(order.payment.status) && !order.payment.providerTransactionId) {
      // A crashed or unverifiable dispatch keeps the slot. The dispatch lease records a
      // reason for operators and clients; it is not a permission to buy again.
      if (clock.now() < Date.parse(order.createdAt) + dispatchLeaseMs) return order;
      if (order.payment.lastErrorCode === "DISPATCH_LEASE_EXPIRED") return order;
      return transition(order, ORDER_STATES.PENDING_PAYMENT, {
        payment: { ...order.payment, lastErrorCode: order.payment.lastErrorCode || "DISPATCH_LEASE_EXPIRED", lastCheckedAt: nowIso() },
      });
    }
    if (order.payment.status !== "PENDING" || !order.payment.providerTransactionId) return order;
    if (!order.payment.expiresAt || clock.now() < Date.parse(order.payment.expiresAt)) return order;
    let read;
    try {
      if (!await ownsOriginalTarget(order)) return order;
      read = await payments.read({
        tenantId: order.tenantId, userId: order.userId, orderId: order.orderId,
        amountMinor: order.pricing.totalMinor, providerTransactionId: order.payment.providerTransactionId,
        ...(requiresCausalBinding(order) ? { requireCausalPayment: true, requireConfirmedCard: !!order.originalTarget } : {}),
      });
    } catch { return order; }
    if (read?.status === "PAID") {
      if (requiresCausalBinding(order) && (!hasCausalPaymentBinding(order, read)
        || read.providerTransactionId !== order.payment.providerTransactionId
        || read.amountMinor !== order.pricing.totalMinor)) return order;
      const paid = await transition(order, ORDER_STATES.PAID, {
        payment: { ...order.payment, status: "PAID", paymentUrl: null,
          paidAt: iso(read.paidAt) ? read.paidAt : nowIso(), lastCheckedAt: nowIso(), lastErrorCode: null },
      });
      return activate(paid);
    }
    if (CONFIRMED_TERMINAL_PAYMENT.includes(read?.status)) {
      if (requiresCausalBinding(order) && !confirmedFailure(order, read)) return order;
      return transition(order, ORDER_STATES.PAYMENT_FAILED, {
        payment: { ...order.payment, status: "FAILED", paymentUrl: null, lastCheckedAt: nowIso(), lastErrorCode: "PAYMENT_FAILED" },
      });
    }
    // PENDING, UNKNOWN, a missing read or an unavailable read never frees the slot.
    return order;
  }

  /**
   * GET routes are durable projections. They must never expire, transition, activate or
   * write: an expired local window is surfaced through recovery, not acted on by a read.
   * Only reconcile may move an order. `sweepExpired` is an explicit helper for a caller
   * or timer that invokes it; it is not wired to any GET route.
   */
  async function requireOrder(query, findOptions) {
    if (!query || !text(query.tenantId, 128) || !text(query.userId, 128) || !uuid(query.orderId)) {
      fail(400, "RESIDENCY_REQUEST_INVALID", "Invalid order request");
    }
    const order = await store.getOrder(query.tenantId, query.userId, query.orderId, findOptions);
    if (!order) fail(404, "RESIDENCY_ORDER_NOT_FOUND", "Order not found");
    assertOrderShape(order);
    if (!await ownsOriginalTarget(order)) fail(404, "RESIDENCY_ORDER_NOT_FOUND", "Order not found");
    return order;
  }

  // A replay may recover the same pending checkout, never a cached or
  // substituted bank link. A late read cannot override a concurrent settlement.
  async function recoverPaymentLink(order) {
    const view = publicOrder(order);
    if (!requiresCausalBinding(order) || order.state !== ORDER_STATES.PENDING_PAYMENT
      || order.payment.status !== "PENDING" || !order.payment.providerTransactionId
      || !iso(order.payment.expiresAt) || clock.now() >= Date.parse(order.payment.expiresAt)) return view;
    try {
      const read = await payments.read({ tenantId: order.tenantId, userId: order.userId, orderId: order.orderId,
        providerTransactionId: order.payment.providerTransactionId, amountMinor: order.pricing.totalMinor, requireCausalPayment: true, requireConfirmedCard: true });
      if (!samePending(order, read)) return view;
      const current = await store.getOrder(order.tenantId, order.userId, order.orderId, GROUP_ORDER_READ);
      if (current && stable(current) === stable(order) && samePending(order, read)) return publicOrder(order, true);
    } catch { /* Keep the original operation available for reconciliation. */ }
    return view;
  }

  function samePending(order, read) {
    return read?.status === "PENDING" && read.providerTransactionId === order.payment.providerTransactionId
      && read.amountMinor === order.pricing.totalMinor && text(read.paymentUrl, 4096)
      && (!order.payment.paymentUrl || read.paymentUrl === order.payment.paymentUrl)
      && iso(read.expiresAt) && Date.parse(read.expiresAt) > clock.now()
      && (!order.payment.expiresAt || Date.parse(order.payment.expiresAt) > clock.now());
  }

  async function getOrder(query) {
    const order = await requireOrder(query);
    return { order: publicOrder(order) };
  }

  async function claimGroupBooking(query) {
    const { operationId, quoteSha256 } = query ?? {};
    if (!validGroupOperationId(operationId) || typeof quoteSha256 !== "string"
      || !/^[a-f0-9]{64}$/.test(quoteSha256)) {
      fail(400, "RESIDENCY_GROUP_CLAIM_INVALID", "Invalid group claim");
    }
    const order = await requireOrder(query, GROUP_ORDER_READ);
    if (order.returnTarget !== TRAINING_RETURN_TARGET || !validOriginalTarget(order.originalTarget)) {
      fail(404, "RESIDENCY_ORDER_NOT_FOUND", "Order not found");
    }
    const digest = value => sha256(stable(value));
    const pending = row => ({
      schemaVersion: 1, state: "UNKNOWN", orderId: order.orderId,
      operationId: row ? readGroupBookingBinding(row, clock.now(), digest)?.binding.operationId ?? null : null,
    });
    if (Object.hasOwn(order, "groupC06")) return pending(order);
    if (typeof groupBookingQuote?.readForClaim !== "function" || typeof store.claimGroupBooking !== "function") {
      fail(503, "RESIDENCY_GROUP_CLAIM_UNAVAILABLE", "Group claim authority is unavailable");
    }

    const { view: activity } = await resolveActivityReturn(order, { returnTarget: TRAINING_RETURN_TARGET });
    if (!activity.activeSubscriptionId) fail(409, "RESIDENCY_GROUP_RIGHT_UNCONFIRMED", "The original training right is unavailable");
    const scope = groupBookingScope(order, activity.activeSubscriptionId);
    let proof;
    try { proof = await groupBookingQuote.readForClaim(structuredClone(scope)); }
    catch { /* Missing authoritative evidence cannot create a claim. */ }
    const quote = proof?.quote;
    const now = clock.now();
    const binding = { schemaVersion: 1, ...scope, quote, operationId, claimedAt: new Date(now).toISOString() };
    if (proof?.noPriorOperation !== true || !proof.scope || digest(proof.scope) !== digest(scope)
      || !iso(proof.cupValidUntil) || !iso(proof.cutoffAt)
      || !readGroupBookingBinding({ ...order, groupC06: { binding } }, now, digest)
      || digest({ scope, quote }) !== quoteSha256
      || Date.parse(quote.expiresAt) > Date.parse(proof.cupValidUntil)
      || Date.parse(proof.cutoffAt) > Date.parse(scope.target.startsAt)
      || Date.parse(quote.expiresAt) > Date.parse(proof.cutoffAt)) {
      fail(409, "RESIDENCY_GROUP_QUOTE_UNCONFIRMED", "The confirmed group quote is unavailable or changed");
    }

    // A CAS miss or an uncertain write ACK can only produce an owned durable locator.
    // No dispatch grant and no retry of the mutation are returned by this seam.
    try { await store.claimGroupBooking(order, binding); } catch { /* Read back ambiguous custody. */ }
    try {
      const current = await store.getOrder(order.tenantId, order.userId, order.orderId, GROUP_ORDER_READ);
      if (!current || current.requestHash !== order.requestHash
        || digest(current.originalTarget ?? null) !== digest(order.originalTarget)) return pending(null);
      assertOrderShape(current);
      return pending(current);
    } catch { return pending(null); }
  }

  async function getGroupBookingResult(query) {
    if (!validGroupOperationId(query?.operationId)) fail(404, "RESIDENCY_ORDER_NOT_FOUND", "Order not found");
    const findOptions = GROUP_ORDER_READ;
    const pending = { schemaVersion: 1, state: "UNKNOWN", orderId: query.orderId, operationId: query.operationId };
    const order = await requireOrder(query, findOptions);
    if (order.returnTarget !== TRAINING_RETURN_TARGET || !validOriginalTarget(order.originalTarget)) {
      fail(404, "RESIDENCY_ORDER_NOT_FOUND", "Order not found");
    }
    const digest = value => sha256(stable(value));
    const bound = readGroupBookingBinding(order, clock.now(), digest);
    if (!bound) return pending;
    if (bound.binding.operationId !== query.operationId) fail(404, "RESIDENCY_ORDER_NOT_FOUND", "Order not found");
    const receipt = readGroupBookingAck(order, bound, clock.now());
    if (!receipt || typeof targets?.readGroupBooking !== "function") return pending;

    try {
      const confirmed = await targets.readGroupBooking({
        providerClientId: bound.binding.providerClientId,
        exerciseId: bound.binding.target.exerciseId, startsAt: bound.binding.target.startsAt,
        bookingId: receipt.bookingId,
      });
      if (confirmed !== true) return pending;
      let checkout;
      try { checkout = await readGroupCheckout?.(bound.binding, receipt); } catch { /* The verified booking is still readable. */ }
      const latest = await store.getOrder(query.tenantId, query.userId, query.orderId, findOptions);
      if (!latest || digest(latest) !== digest(order)) return pending;
      return { ...pending, state: "BOOKING_CONFIRMED", bookingId: receipt.bookingId, ...(checkout ? { checkout } : {}) };
    } catch { return pending; }
  }

  async function getActivityReturn(query) {
    const options = query.returnTarget === GAME_RETURN_TARGET ? { readConcern: { level: "majority" }, maxTimeMS: 2000 } : undefined;
    const order = await requireOrder(query, options);
    const { view } = await resolveActivityReturn(order, query);
    if (query.returnTarget !== TRAINING_RETURN_TARGET || !order.groupC06) return view;
    const bound = readGroupBookingBinding(order, clock.now(), value => sha256(stable(value)));
    return bound ? { ...view, groupOperationId: bound.binding.operationId } : view;
  }

  async function getGroupCheckoutStart(query) {
    const order = await requireOrder(query, GROUP_ORDER_READ);
    if (order.returnTarget !== TRAINING_RETURN_TARGET || !validOriginalTarget(order.originalTarget)) {
      fail(404, "RESIDENCY_ORDER_NOT_FOUND", "Order not found");
    }
    const bound = readGroupBookingBinding(order, clock.now(), value => sha256(stable(value)));
    if (bound) return { operationId: bound.binding.operationId };
    if (Date.parse(order.originalTarget.startsAt) <= clock.now()) return { unavailable: true };
    try {
      return { unavailable: await targets.readGroupTargetAvailability?.(order.originalTarget) === "UNAVAILABLE" };
    } catch { return {}; }
  }

  function ownedJoinAttempt(order) {
    const attempt = order.joinC06;
    if (attempt?.schemaVersion !== 1 || attempt.orderId !== order.orderId
      || attempt.targetDigest !== order.originalTarget.targetDigest
      || attempt.exerciseId !== order.originalTarget.exerciseId || attempt.gameId !== order.originalTarget.gameId
      || attempt.providerClientId !== order.originalTarget.providerClientId
      || attempt.clientSubscriptionId !== order.activation.clientSubscriptionId
      || attempt.purchaseTransactionId !== order.payment.providerTransactionId
      || !/^lk-split-join-[a-f0-9]{32}$/.test(attempt.operationId) || !uuid(attempt.paymentRef)
      || !iso(attempt.claimedAt) || Date.parse(attempt.claimedAt) >= Date.parse(order.originalTarget.startsAt)) return null;
    return attempt;
  }

  async function claimJoinBooking(query, body) {
    const order = await requireOrder(query, GROUP_ORDER_READ);
    if (order.returnTarget !== GAME_RETURN_TARGET || !validJoinTarget(order.originalTarget)) {
      fail(404, "RESIDENCY_ORDER_NOT_FOUND", "Order not found");
    }
    const target = order.originalTarget;
    const operationId = "lk-split-join-" + order.orderId.replaceAll("-", "");
    if (query.gameId !== target.gameId || query.operationId !== operationId || body?.paymentRef !== order.orderId) {
      fail(409, "RESIDENCY_JOIN_OPERATION_INVALID", "The operation reference does not match the original game");
    }
    const replay = current => {
      const owned = current?.requestHash === order.requestHash && current.originalTarget?.targetDigest === order.originalTarget.targetDigest
        ? ownedJoinAttempt(current) : null;
      return { state: "UNKNOWN", orderId: order.orderId,
        operationId: owned?.operationId ?? null, paymentRef: owned?.paymentRef ?? null };
    };
    if (Object.hasOwn(order, "joinC06")) return replay(order);
    if (!config.joinOriginalTarget || typeof store.claimJoinBooking !== "function") {
      fail(503, "RESIDENCY_JOIN_CLAIM_UNAVAILABLE", "Join claim authority is unavailable");
    }
    const { view, proofExpiresAt } = await resolveActivityReturn(order, { returnTarget: GAME_RETURN_TARGET });
    if (!view.activeSubscriptionId) {
      const current = await store.getOrder(order.tenantId, order.userId, order.orderId, GROUP_ORDER_READ);
      const original = replay(current);
      if (original.operationId) return original;
      fail(409, "RESIDENCY_JOIN_RIGHT_UNCONFIRMED", "The original game or right is unavailable");
    }
    const start = target.startsAt;
    const end = new Date(Date.parse(start) + (target.durationMinutes + 180) * 60_000).toISOString();
    if (body.paymentMode !== "subscription" || body.clientSubscriptionId !== view.activeSubscriptionId
      || body.clientId !== target.providerClientId || body.exerciseId !== target.exerciseId
      || body.studioId !== target.stationId || body.roomId !== target.roomId
      || (body.masterServiceId != null && body.masterServiceId !== target.masterServiceId)
      || (body.subServiceIds != null && (!Array.isArray(body.subServiceIds)
        || (body.subServiceIds.length && stable([...body.subServiceIds].sort()) !== stable(target.subServiceIds))))
      || body.date !== start.slice(0, 10) || body.fromTime !== start.slice(11, 16) || body.toTime !== end.slice(11, 16)
      || body.durationMinutes !== target.durationMinutes || body.shareCount !== target.shareCount
      || body.sequentialQuote?.basePriceMinor !== target.basePriceMinor
      || Date.parse(body.sequentialQuote?.startsAt) !== Date.parse(start)
      || body.sequentialQuote?.durationMinutes !== target.durationMinutes) {
      fail(409, "RESIDENCY_JOIN_TARGET_CHANGED", "The original game or right has changed");
    }
    const attempt = { schemaVersion: 1, orderId: order.orderId, targetDigest: target.targetDigest,
      gameId: target.gameId, exerciseId: target.exerciseId, providerClientId: target.providerClientId,
      purchaseTransactionId: order.payment.providerTransactionId, clientSubscriptionId: view.activeSubscriptionId,
      operationId, paymentRef: order.orderId, claimedAt: nowIso() };
    let acknowledged = false;
    try { acknowledged = await store.claimJoinBooking(order, attempt); } catch { /* An uncertain claim permits only readback. */ }
    try {
      const latest = await store.getOrder(order.tenantId, order.userId, order.orderId, GROUP_ORDER_READ);
      const result = replay(latest);
      return acknowledged && result.operationId === attempt.operationId && latest.revision === order.revision + 1
        && clock.now() < Math.min(Date.parse(target.startsAt), Date.parse(proofExpiresAt))
        ? { ...result, claim: attempt, revision: latest.revision } : result;
    } catch { return replay(null); }
  }

  async function getGroupQuoteAuthority(query) {
    const order = await requireOrder(query, GROUP_ORDER_READ);
    if (order.returnTarget !== TRAINING_RETURN_TARGET || !validOriginalTarget(order.originalTarget)) {
      fail(404, "RESIDENCY_ORDER_NOT_FOUND", "Order not found");
    }
    if (typeof activation.readForGroupQuote !== "function") return null;
    const resolved = await resolveActivityReturn(order, { returnTarget: TRAINING_RETURN_TARGET }, activation.readForGroupQuote);
    const instance = resolved.view.activeSubscriptionId;
    if (!instance || !resolved.activation?.quoteEvidence) return null;
    const latest = await store.getOrder(order.tenantId, order.userId, order.orderId, GROUP_ORDER_READ);
    if (!latest || stable(latest) !== stable(order)) return null;
    return {
      scope: groupBookingScope(order, instance),
      orderRevision: order.revision,
      activationObservedAt: order.residency.observedAt,
      rightUntil: order.residency.validUntil,
      // The current GROUP ingress and order reader both close at the canonical start.
      cutoffAt: order.originalTarget.startsAt,
      evidence: resolved.activation.quoteEvidence,
    };
  }

  function groupBookingScope(order, clientSubscriptionId) {
    return {
      tenantId: order.tenantId, userId: order.userId, orderId: order.orderId,
      orderRequestHash: order.requestHash, providerClientId: order.originalTarget.providerClientId,
      target: order.originalTarget, clientSubscriptionId,
      purchaseTransactionId: order.payment.providerTransactionId,
    };
  }

  async function resolveActivityReturn(order, query, readQuote) {
    const noWriteRead = { readConcern: { level: "majority" }, maxTimeMS: 2000 };
    const original = order.originalTarget;
    if (!original || order.returnTarget !== query.returnTarget) {
      fail(404, "RESIDENCY_ORDER_NOT_FOUND", "Order not found");
    }
    const view = await recoverPaymentLink(order);
    const originalTarget = publicSelection(original);
    const create = original.targetKind === "NEW_GAME";
    const join = original.targetKind === "EXISTING_GAME";
    // A previous continuation may itself have taken the last seat. Never turn its
    // existence into a new entitlement or require the original slot to still be free.
    if (query.returnTarget === GAME_RETURN_TARGET && (Object.hasOwn(order, "createC06") || Object.hasOwn(order, "joinC06"))) {
      const mode = create ? "create" : "join";
      const attempt = create && validCreateTarget(original) && original.createOffer ? order.createC06
        : join && validJoinTarget(original) ? ownedJoinAttempt(order) : null;
      const verified = !!attempt && !(order.createC06 && order.joinC06)
        && view.state === ORDER_STATES.ACTIVE && view.payment.status === "PAID" && !view.recovery.required
        && hasCausalPaymentBinding(order, order.payment) && attempt.schemaVersion === 1
        && attempt.operationId === "lk-split-" + mode + "-" + order.orderId.replaceAll("-", "")
        && attempt.paymentRef === order.orderId && attempt.targetDigest === original.targetDigest
        && (!create || attempt.offerDigest === original.createOffer.digest)
        && uuid(attempt.clientSubscriptionId) && attempt.clientSubscriptionId === order.activation.clientSubscriptionId
        && attempt.purchaseTransactionId === order.payment.providerTransactionId
        && iso(attempt.claimedAt) && Date.parse(attempt.claimedAt) >= Date.parse(order.payment.paidAt)
        && Date.parse(attempt.claimedAt) < Date.parse(original.startsAt);
      return { view: { ...view, originalTarget, activeSubscriptionId: null,
        continuation: verified ? { mode, operationId: attempt.operationId, clientSubscriptionId: attempt.clientSubscriptionId,
          ...(join ? { exerciseId: attempt.exerciseId } : {}) } : { state: "UNKNOWN" } }, activation: null };
    }
    const tournament = order.returnTarget === TOURNAMENT_RETURN_TARGET;
    const resolveTarget = create ? targets?.resolveGameCreate : join ? targets?.resolveGameJoin
      : tournament ? targets?.resolveTournament : targets?.resolveTraining;
    let proofExpiresAt = null, activeSubscriptionId = null, confirmedActivation = null, joinActivity = join ? { state: "UNKNOWN" } : null;
    let createActivity = create && view.state === ORDER_STATES.ACTIVE && view.payment.status === "PAID"
      && Date.parse(original.startsAt) <= clock.now() ? { state: "UNAVAILABLE" } : undefined;
    const targetCutoff = Date.parse(tournament ? original.cutoffAt : original.startsAt);
    if ((!create || query.verifyCreateRight !== false)
      && targetCutoff > clock.now() && view.state === ORDER_STATES.ACTIVE
      && view.payment.status === "PAID" && !view.recovery.required && uuid(order.activation.clientSubscriptionId)
      && hasCausalPaymentBinding(order, order.payment)
      && typeof resolveTarget === "function" && typeof activation.readPaidRight === "function") {
      const binding = { productId: order.product.productId, providerTransactionId: order.payment.providerTransactionId,
        paidAt: order.payment.paidAt };
      try {
        const [selected, payment, instance, current, quote] = await Promise.all([
          join || create || tournament ? null : resolveTarget(originalTarget),
          payments.read({ ...binding, amountMinor: order.pricing.totalMinor, requireCausalPayment: true, requireConfirmedCard: true }),
          activation.findInstance({ ...binding, requireCausalBinding: true }),
          activation.readPaidRight({ ...binding, clientSubscriptionId: order.activation.clientSubscriptionId }),
          !readQuote ? null : readQuote.call(activation, { ...binding,
            clientSubscriptionId: order.activation.clientSubscriptionId }),
        ]);
        const activityEnd = Date.parse(original.startsAt) + original.durationMinutes * 60_000;
        let now = clock.now();
        const exactRight = payment?.status === "PAID" && payment.paidAt === order.payment.paidAt
          && payment.providerTransactionId === order.payment.providerTransactionId
          && payment.amountMinor === order.pricing.totalMinor
          && instance?.clientSubscriptionId === order.activation.clientSubscriptionId
          && current?.state === "ACTIVE" && current.validFrom === order.payment.paidAt
          && iso(current.proofExpiresAt) && Date.parse(current.proofExpiresAt) > now
          && (!readQuote || (quote?.state === "ACTIVE"
            && quote.validFrom === current.validFrom && quote.validUntil === current.validUntil))
          && current.validFrom === view.residency?.validFrom && current.validUntil === view.residency?.validUntil
          && Date.parse(current.validFrom) <= now && Date.parse(current.validUntil) > now
          && Date.parse(current.validUntil) >= activityEnd;
        if (exactRight) proofExpiresAt = current.proofExpiresAt;
        if (exactRight && create) {
          createActivity = { state: "UNKNOWN" };
          const slot = await resolveTarget(originalTarget);
          const latest = await store.getOrder(order.tenantId, order.userId, order.orderId, noWriteRead);
          if (latest && stable(latest) === stable(order) && Date.parse(current.proofExpiresAt) > clock.now()) {
            if (slot?.state === "UNAVAILABLE" || slot?.state === "UNKNOWN") createActivity = { state: slot.state };
            const sameTarget = slot?.providerClientId === original.providerClientId
              && stable(residencyCreateSelection(slot)) === stable(originalTarget);
            const cutoff = slot?.state === "AVAILABLE" ? Date.parse(slot.cutoffAt) : Date.parse(original.startsAt) - 1;
            if (sameTarget && cutoff >= clock.now()) {
              if (slot.state === "AVAILABLE") {
                if (order.originalTarget.createOffer?.basePriceMinor === slot.basePriceMinor) {
                  activeSubscriptionId = order.activation.clientSubscriptionId;
                  createActivity = { state: "AVAILABLE", basePriceMinor: slot.basePriceMinor, currency: "RUB" };
                } else if (order.originalTarget.createOffer) {
                  createActivity = { state: "PRICE_CHANGED", basePriceMinor: slot.basePriceMinor, currency: "RUB" };
                }
              } else {
                activeSubscriptionId = order.activation.clientSubscriptionId;
                createActivity = undefined;
              }
            }
          }
        } else if (exactRight && !create) {
          const target = join || tournament ? await resolveTarget(originalTarget) : selected;
          now = clock.now();
          let sameTarget = tournament
            ? validResidencyTournamentSnapshot(target) && sha256(stable(target)) === original.targetDigest
            : stable(target) === stable(original);
          if (join) {
            sameTarget = validResidencyJoinSnapshot(target) && sha256(stable(target)) === original.targetDigest;
            if (sameTarget) joinActivity = { state: "AVAILABLE", basePriceMinor: original.basePriceMinor, currency: "RUB" };
            else if (validResidencyJoinSnapshot(target)
              && sha256(stable({ ...target, basePriceMinor: original.basePriceMinor })) === original.targetDigest) {
              joinActivity = { state: "PRICE_CHANGED", basePriceMinor: target.basePriceMinor, currency: "RUB" };
            } else joinActivity = { state: "UNAVAILABLE" };
          }
          if (sameTarget && targetCutoff > now && Date.parse(current.proofExpiresAt) > now) {
            activeSubscriptionId = order.activation.clientSubscriptionId;
            confirmedActivation = quote ?? current;
          }
        }
      } catch { /* Continue recovering the owned order without a booking entitlement. */ }
    }
    return { view: { ...view, originalTarget, activeSubscriptionId, ...(join ? { joinActivity } : {}),
      ...(createActivity ? { createActivity } : {}) }, activation: confirmedActivation, proofExpiresAt };
  }

  async function claimCreateContinuation(query, body) {
    const readOptions = { readConcern: { level: "majority" }, maxTimeMS: 2000 };
    const order = await requireOrder(query, readOptions);
    const target = order.originalTarget;
    if (order.returnTarget !== GAME_RETURN_TARGET || !target || !validCreateTarget(target) || !target.createOffer) {
      fail(404, "RESIDENCY_ORDER_NOT_FOUND", "Order not found");
    }
    const operationId = "lk-split-create-" + order.orderId.replaceAll("-", "");
    if (query.operationId !== operationId || body.paymentRef !== order.orderId) {
      fail(409, "RESIDENCY_CREATE_OPERATION_INVALID", "The operation reference does not match the original order");
    }
    const pending = { state: "PENDING_CONFIRMATION", operationId };
    const hasOriginalAttempt = row => row?.requestHash === order.requestHash
      && row.createC06?.operationId === operationId && row.createC06?.targetDigest === target.targetDigest
      && row.createC06?.offerDigest === target.createOffer.digest;
    if (hasOriginalAttempt(order)) return pending;
    if (typeof store.claimCreateContinuation !== "function" || !config.createOriginalTarget) {
      fail(503, "RESIDENCY_CREATE_LINK_UNAVAILABLE", "The original create flow is not configured");
    }
    const { view: { activeSubscriptionId, createActivity }, proofExpiresAt } = await resolveActivityReturn(order,
      { ...query, returnTarget: GAME_RETURN_TARGET, verifyCreateRight: true });
    if (!activeSubscriptionId && hasOriginalAttempt(await store.getOrder(order.tenantId, order.userId, order.orderId, readOptions))) {
      return pending;
    }
    const price = target.createOffer.basePriceMinor;
    const start = target.startsAt;
    const end = new Date(Date.parse(start) + (target.durationMinutes + 180) * 60_000).toISOString();
    if (!activeSubscriptionId || createActivity?.state !== "AVAILABLE" || createActivity.basePriceMinor !== price
      || body.paymentMode !== "subscription" || body.clientSubscriptionId !== activeSubscriptionId
      || body.clientId !== target.providerClientId || body.exerciseId != null || body.vivaExerciseId != null
      || body.studioId !== target.stationId || body.roomId !== target.roomId || body.masterServiceId !== target.masterServiceId
      || !Array.isArray(body.subServiceIds) || stable([...body.subServiceIds].sort()) !== stable(target.subServiceIds)
      || body.date !== start.slice(0, 10) || body.fromTime !== start.slice(11, 16) || body.toTime !== end.slice(11, 16)
      || body.durationMinutes !== target.durationMinutes || body.shareCount !== target.shareCount
      || body.sequentialQuote?.basePriceMinor !== price || body.sequentialQuote?.amountMinor !== price - Math.floor(price * 30 / 100)
      || Date.parse(body.sequentialQuote?.startsAt) !== Date.parse(start)
      || body.sequentialQuote?.durationMinutes !== target.durationMinutes) {
      fail(409, "RESIDENCY_CREATE_TARGET_CHANGED", "The original slot, right or price has changed");
    }
    const attempt = { schemaVersion: 1, operationId, paymentRef: order.orderId, targetDigest: target.targetDigest,
      offerDigest: target.createOffer.digest, clientSubscriptionId: activeSubscriptionId,
      purchaseTransactionId: order.payment.providerTransactionId, claimedAt: nowIso() };
    try {
      if (await store.claimCreateContinuation(order, attempt) && clock.now() <= Date.parse(start) - 30 * 60_000
        && clock.now() < Date.parse(proofExpiresAt)) return { ...pending, granted: true };
    } catch { /* An uncertain claim permits only readback. */ }
    return pending;
  }

  async function readPurchaseAttempt({ tenantId, userId, idempotencyKey, returnTarget = "lk1training" }) {
    if (![TRAINING_RETURN_TARGET, GAME_RETURN_TARGET, TOURNAMENT_RETURN_TARGET].includes(returnTarget)) fail(404, "RESIDENCY_ORDER_NOT_FOUND", "Order not found");
    const keyHash = sha256(tenantId + "\n" + userId + "\n" + validateIdempotencyKey(idempotencyKey));
    const order = await store.findOrderByKey(tenantId, keyHash);
    if (!order || order.tenantId !== tenantId || order.userId !== userId || order.returnTarget !== returnTarget) {
      fail(404, "RESIDENCY_ORDER_NOT_FOUND", "Order not found");
    }
    if (order.originalTarget) return getActivityReturn({ tenantId, userId, orderId: order.orderId, returnTarget });
    const view = publicOrder(order);
    return {
      ...view,
      activeSubscriptionId: config.requireOriginalForSequentialReturn !== true
        && view.state === ORDER_STATES.ACTIVE && view.payment.status === "PAID"
        && uuid(order.activation.clientSubscriptionId) ? order.activation.clientSubscriptionId : null,
    };
  }

  async function listOrders(query) {
    if (!query || !text(query.tenantId, 128) || !text(query.userId, 128)) {
      fail(401, "RESIDENCY_AUTH_REQUIRED", "Authentication required");
    }
    if (query.state !== "unresolved") fail(400, "RESIDENCY_REQUEST_INVALID", "state must be unresolved");
    if (typeof store.listUnresolvedOrders !== "function") throw new Error("RESIDENCY_STORE_LIST_REQUIRED");
    const rows = await store.listUnresolvedOrders(query.tenantId, query.userId, 20);
    const orders = [];
    for (const row of rows) {
      assertOrderShape(row);
      if (!TERMINAL_STATES.includes(row.state)) orders.push(publicOrder(row));
    }
    const externalView = external ? await readExternalAttempts({ tenantId: query.tenantId, userId: query.userId }) : null;
    // The read remains available when the provider list is: a servicing path is never
    // taken down by an auxiliary check. The view says "unknown", not "no other purchase".
    // Include recently terminal orders: an activation must not hide the paid operation it
    // raced with. Older stores without the method keep the unresolved-only view.
    const guardRows = externalView && typeof store.listRecentOrders === "function"
      ? await store.listRecentOrders(query.tenantId, query.userId, new Date(clock.now() - externalLookbackMs).toISOString(), 50)
      : rows;
    const externalCheck = externalView ? externalCheckView(externalView, guardRows.length ? guardRows : rows) : null;
    return { schemaVersion: RESIDENCY_LIFECYCLE_VERSION, orders, count: orders.length, externalCheck };
  }

  async function getPayment(query) {
    const order = await requireOrder(query);
    const view = await recoverPaymentLink(order);
    return { ...paymentPayload(view), state: view.state, paymentStatus: view.payment.status,
      paymentUrl: view.payment.paymentUrl };
  }

  function paymentPayload(view) {
    return {
      schemaVersion: RESIDENCY_LIFECYCLE_VERSION,
      orderId: view.orderId,
      state: view.state,
      paymentStatus: view.payment.status,
      paymentUrl: view.payment.paymentUrl,
      expiresAt: view.payment.expiresAt,
      overdue: view.payment.overdue,
      instruction: view.payment.instruction,
      recovery: view.recovery,
      terminal: view.terminal,
      terminalReason: view.terminalReason,
    };
  }

  const RESOLVED_STATES = [ORDER_STATES.ACTIVE, ORDER_STATES.PAYMENT_FAILED, ORDER_STATES.EXPIRED, ORDER_STATES.CANCELLED];
  const PAID_PHASES = [ORDER_STATES.PAID, ORDER_STATES.ACTIVATION_PENDING, ORDER_STATES.ACTIVATION_FAILED];

  /** One CAS attempt that reports the conflict instead of hiding it behind the current row. */
  async function attemptTransition(order, state, patch = {}) {
    const next = {
      ...order,
      ...patch,
      state,
      activeSlot: RESOLVED_STATES.includes(state) ? null : 1,
      updatedAt: nowIso(),
      revision: order.revision + 1,
    };
    const updated = await store.updateOrder(order.tenantId, order.orderId, order.revision, next);
    if (updated?.ok) return { applied: true, order: next };
    // Another worker won the CAS. The durable row is returned for an idempotent answer.
    return { applied: false, current: await store.getOrder(order.tenantId, order.userId, order.orderId) };
  }

  async function transition(order, state, patch = {}) {
    const attempt = await attemptTransition(order, state, patch);
    if (attempt.applied) return attempt.order;
    if (attempt.current) return attempt.current;
    fail(409, "RESIDENCY_ORDER_CONFLICT", "The order changed concurrently");
  }

  /**
   * A create response is provider evidence about an operation that already exists. A
   * concurrent reconcile can move the order while that POST is in flight, so losing the
   * revision CAS must not drop the transaction id and the link: the durable row is
   * re-read and the evidence is merged under explicit precedence.
   *
   *  - ACTIVE and PAID are monotonic; a late link never reopens a resolved payment.
   *  - an existing transaction id is never overwritten by a contradicting one; the order
   *    is held for review instead of silently rebinding the payment.
   *  - an unresolved dispatch keeps its active slot: there is no second POST and an
   *    indeterminate operation is never released by the passage of time.
   */
  function mergeCreateOutcome(current, state, patch) {
    const evidence = patch.payment && typeof patch.payment === "object" ? patch.payment : {};
    const late = text(evidence.providerTransactionId, 128) ? evidence.providerTransactionId : null;
    const known = text(current.payment.providerTransactionId, 128) ? current.payment.providerTransactionId : null;
    const conflict = Boolean(late && known && late !== known);
    const marker = (type, extra) => ({ type, at: nowIso(), ...(extra || {}) });
    const withMarker = (entry) => current.events.concat(entry).slice(-50);
    // ACTIVE is settled, and a terminal or review row is already outside the payable path.
    // None of them may change state or move the active slot because a create answered late.
    const settled = RESOLVED_STATES.includes(current.state) || current.state === ORDER_STATES.PAID_REQUIRES_REVIEW;

    if (settled) {
      if (!late) return null;
      const entry = marker(conflict ? "LATE_CREATE_TRANSACTION_CONFLICT" : "LATE_CREATE_EVIDENCE",
        { providerTransactionId: late });
      if (conflict && current.state === ORDER_STATES.ACTIVE) {
        // The residency stays confirmed; the second provider reference is recorded, not bound.
        return { state: current.state,
          patch: { payment: { ...current.payment, lastErrorCode: "TRANSACTION_MISMATCH" }, events: withMarker(entry) } };
      }
      if (!conflict && !known) {
        // A missing reference is durable evidence even for a settled row. A terminal row's
        // client-visible reason comes from lastErrorCode, which this does not touch.
        return { state: current.state,
          patch: { payment: { ...current.payment, providerTransactionId: late }, events: withMarker(entry) } };
      }
      return { state: current.state, patch: { events: withMarker(entry) } };
    }

    if (conflict) {
      // Two provider operations for one unresolved order is never resolved silently.
      return {
        state: ORDER_STATES.PAID_REQUIRES_REVIEW,
        patch: {
          payment: { ...current.payment, lastErrorCode: "TRANSACTION_MISMATCH" },
          activation: { ...current.activation, state: "REQUIRES_REVIEW", lastErrorCode: "TRANSACTION_MISMATCH" },
          events: withMarker(marker("LATE_CREATE_TRANSACTION_CONFLICT", { providerTransactionId: late })),
        },
      };
    }

    const confirmed = current.payment.status === "PAID" || PAID_PHASES.includes(current.state);
    if (confirmed) {
      // PAID is final: a late PENDING/UNKNOWN link never downgrades it.
      if (!late || known) return null;
      return {
        state: current.state,
        patch: { payment: { ...current.payment, providerTransactionId: late },
          events: withMarker(marker("LATE_CREATE_EVIDENCE")) },
      };
    }

    if (state === ORDER_STATES.PAYMENT_FAILED) {
      // Only an explicit provider refusal reaches this branch. A concurrently recorded
      // provider reference contradicts it, so the refusal is not applied.
      if (known) return null;
      return {
        state: ORDER_STATES.PAYMENT_FAILED,
        patch: {
          payment: { ...current.payment, status: "FAILED", paymentUrl: null, lastCheckedAt: nowIso(),
            lastErrorCode: text(evidence.lastErrorCode, 64) ? evidence.lastErrorCode : "PAYMENT_FAILED" },
          activation: { ...current.activation, state: "NOT_STARTED",
            lastErrorCode: text(evidence.lastErrorCode, 64) ? evidence.lastErrorCode : "PAYMENT_FAILED" },
          events: withMarker(marker("LATE_CREATE_EVIDENCE")),
        },
      };
    }

    const payment = { ...current.payment, lastCheckedAt: nowIso() };
    if (late) payment.providerTransactionId = late;
    if (evidence.status === "PAID") {
      payment.status = "PAID";
      payment.paymentUrl = null;
      payment.paidAt = iso(evidence.paidAt) ? evidence.paidAt : current.payment.paidAt || nowIso();
      payment.lastErrorCode = null;
    } else if (evidence.status === "PENDING") {
      payment.status = "PENDING";
      payment.paymentUrl = text(evidence.paymentUrl, 4096) ? evidence.paymentUrl : current.payment.paymentUrl;
      payment.expiresAt = iso(evidence.expiresAt) ? evidence.expiresAt : current.payment.expiresAt;
      payment.lastErrorCode = null;
    } else {
      payment.status = "UNKNOWN";
      payment.paymentUrl = null;
      payment.lastErrorCode = text(evidence.lastErrorCode, 64) ? evidence.lastErrorCode : "DISPATCH_OUTCOME_UNKNOWN";
    }
    // A concurrent activation claim is owned by that worker; do not overwrite it.
    const activation = patch.activation && typeof patch.activation === "object"
      && (!current.activation || ["NOT_STARTED", "DISPATCHING"].includes(current.activation.state))
      ? { ...current.activation, ...patch.activation }
      : null;
    return {
      state: payment.status === "PAID" ? ORDER_STATES.PAID : ORDER_STATES.PENDING_PAYMENT,
      patch: { payment, ...(activation ? { activation } : {}), events: withMarker(marker("LATE_CREATE_EVIDENCE")) },
    };
  }

  /**
   * Applies the single provider create result. A lost CAS retries the merge against the
   * fresh durable row a bounded number of times: the evidence is never dropped, and the
   * provider is never called a second time.
   */
  async function applyCreateOutcome(order, state, patch) {
    let attempt = await attemptTransition(order, state, patch);
    // Each round re-reads the row and re-merges, so a merge is a fixed point once the
    // evidence is durable (mergeCreateOutcome then returns null). The bound only stops a
    // pathological writer that keeps winning the CAS; it never repeats the provider POST.
    for (let round = 0; round < 8 && !attempt.applied; round += 1) {
      const current = attempt.current;
      if (!current) fail(409, "RESIDENCY_ORDER_CONFLICT", "The order changed concurrently");
      const merged = mergeCreateOutcome(current, state, patch);
      if (!merged) return current;
      attempt = await attemptTransition(current, merged.state, merged.patch);
    }
    if (!attempt.applied) {
      if (attempt.current) return attempt.current;
      fail(409, "RESIDENCY_ORDER_CONFLICT", "The order changed concurrently");
    }
    const settled = attempt.order;
    // A provider-confirmed PAID create starts activation; a late link on an order that
    // is already paid is settled by that order's own reconcile.
    if (settled.state === ORDER_STATES.PAID && state === ORDER_STATES.PAID) return activate(settled);
    return settled;
  }

  function providerPaid(read) {
    return Boolean(read) && read.status === "PAID" && money(read.amountMinor)
      && (read.providerTransactionId === undefined || read.providerTransactionId === null || text(read.providerTransactionId, 128));
  }

  /**
   * An unresolved dispatch is not proof of payment. Until the provider confirms PAID or
   * the CUP owner returns an authoritative instance for this very order, the order stays
   * in PENDING_PAYMENT with an UNKNOWN payment: it keeps its active slot, offers no
   * second checkout and never claims that money was received.
   */
  function keepUnconfirmed(order, activationState) {
    return transition(order, ORDER_STATES.PENDING_PAYMENT, {
      payment: {
        ...order.payment,
        status: order.payment.status === "PAID" ? "PAID" : "UNKNOWN",
        lastCheckedAt: nowIso(),
        lastErrorCode: order.payment.lastErrorCode || "DISPATCH_OUTCOME_UNKNOWN",
      },
      activation: { ...order.activation, ...activationState },
    });
  }

  function activationOutcome(order, paymentConfirmed, activationState) {
    return paymentConfirmed
      ? transition(order, ORDER_STATES.ACTIVATION_PENDING, {
        activation: { ...order.activation, ...activationState },
      })
      : keepUnconfirmed(order, activationState);
  }

  /**
   * A retryable outcome of a CUP activation. Once a refresh has been claimed, a timeout,
   * an unreadable context or any other inconclusive result is not PENDING: the command
   * may already have been applied. UNKNOWN is durable, so every later reconcile or
   * restarted process must read the CUP context before it may send another refresh.
   */
  function retryActivation(order, paymentConfirmed, activationState, recovering) {
    if (!recovering) return activationOutcome(order, paymentConfirmed, activationState);
    return activationOutcome(order, paymentConfirmed, { ...activationState, state: "UNKNOWN" });
  }

  function recoveryRetries(order) {
    return Number.isSafeInteger(order.activation.recoveryRetries) && order.activation.recoveryRetries >= 0
      ? order.activation.recoveryRetries : 0;
  }

  /**
   * The single bounded retry after an explicit non-ACTIVE context did not succeed.
   * A paid order stops auto-retrying and becomes visible to support; no further
   * refresh is issued. An unconfirmed dispatch keeps its unknown outcome.
   */
  function reviewExhaustedRecovery(order, paymentConfirmed, result) {
    if (!paymentConfirmed) {
      return keepUnconfirmed(order, { state: "UNKNOWN", lastErrorCode: "ACTIVATION_RECOVERY_EXHAUSTED" });
    }
    return transition(order, ORDER_STATES.PAID_REQUIRES_REVIEW, {
      activation: { ...order.activation, state: "REQUIRES_REVIEW",
        lastErrorCode: text(result?.reason, 64) ? result.reason : "ACTIVATION_RECOVERY_EXHAUSTED" },
    });
  }

  /**
   * Every activation, from create, reconcile, or an explicitly invoked expiry sweep, first reads
   * the provider's external list. OPEN/UNKNOWN always block; a PAID operation created at or
   * after this order also blocks. An unavailable list is fail-closed: no CUP activation
   * without a completed conflict check.
   */
  async function activationExternalConflict(order) {
    if (!external) return null;
    const view = await readExternalAttempts({ tenantId: order.tenantId, userId: order.userId });
    if (view.state !== "OK") return { code: "EXTERNAL_CHECK_UNAVAILABLE" };
    const own = text(order.payment?.providerTransactionId, 128) ? order.payment.providerTransactionId : null;
    const since = Date.parse(order.createdAt) - EXTERNAL_PAID_GRACE_MS;
    const blocking = view.attempts.filter((row) => {
      if (row.transactionId === own) return false;
      if (row.state === "OPEN" || row.state === "UNKNOWN") return true;
      return row.state === "PAID" && Date.parse(row.createdAt) >= since;
    });
    return blocking.length > 0 ? { code: "EXTERNAL_PAYMENT_DETECTED" } : null;
  }

  /**
   * Records the CUP result. The same projection is used for a fresh activation and for a
   * stale IN_FLIGHT recovery, so recovery never sends a second refresh when CUP context
   * already proves the first one succeeded.
   */
  function recordActivation(order, instance, result, paymentConfirmed) {
    if (result?.state === "ACTIVE" && iso(result.validFrom) && iso(result.validUntil)
      && Date.parse(result.validUntil) > Date.parse(result.validFrom)) {
      const anomaly = activationAnomaly(order, result);
      if (anomaly) {
        // The provider/rights owner returned a window that contradicts the pinned CUP
        // contract. This is an anomaly after payment, never the routine renewal path.
        return transition(order, ORDER_STATES.ACTIVATION_FAILED, {
          activation: { ...order.activation, state: "REJECTED", attempts: order.activation.attempts + 1,
            lastErrorCode: anomaly, clientSubscriptionId: instance.clientSubscriptionId },
        });
      }
      return transition(order, ORDER_STATES.ACTIVE, {
        payment: order.payment.status === "PAID" ? order.payment : {
          ...order.payment,
          status: "PAID",
          providerTransactionId: order.payment.providerTransactionId || null,
          paymentUrl: null,
          paidAt: iso(instance.purchasedAt) ? instance.purchasedAt : nowIso(),
          lastCheckedAt: nowIso(),
        },
        activation: {
          state: "ACTIVE", attempts: order.activation.attempts + 1,
          lastErrorCode: null, clientSubscriptionId: instance.clientSubscriptionId,
        },
        residency: {
          state: RESIDENCY_STATES.ACTIVE,
          validFrom: result.validFrom,
          validUntil: result.validUntil,
          source: text(result.source, 64) ? result.source : "CUP_RESIDENCY_POLICY",
          observedAt: iso(result.observedAt) ? result.observedAt : nowIso(),
        },
      });
    }
    if (result?.state === "REJECTED") {
      const rejected = {
        state: "REJECTED", attempts: order.activation.attempts + 1,
        lastErrorCode: text(result.reason, 64) ? result.reason : "ACTIVATION_REJECTED",
        clientSubscriptionId: instance.clientSubscriptionId,
      };
      return paymentConfirmed
        ? transition(order, ORDER_STATES.ACTIVATION_FAILED, { activation: { ...order.activation, ...rejected } })
        : keepUnconfirmed(order, rejected);
    }
    return activationOutcome(order, paymentConfirmed, {
      state: "PENDING", attempts: order.activation.attempts + 1,
      lastErrorCode: text(result?.reason, 64) ? result.reason : "ACTIVATION_UNAVAILABLE",
      clientSubscriptionId: instance.clientSubscriptionId,
    });
  }

  async function activate(order) {
    const eligible = [ORDER_STATES.PAID, ORDER_STATES.ACTIVATION_PENDING].includes(order.state)
      || (order.state === ORDER_STATES.PENDING_PAYMENT && ["DISPATCHING", "UNKNOWN"].includes(order.payment.status));
    if (!eligible) return order;
    if (order.state === ORDER_STATES.ACTIVE) return order;
    if (requiresCausalBinding(order)
      && (order.payment.status !== "PAID" || !hasCausalPaymentBinding(order, order.payment))) return order;
    // Only a confirmed PAID payment (or a paid phase already reached through provider/CUP
    // evidence) may be presented as paid. A dispatch whose outcome is unknown is not proof
    // that money was received.
    const paymentConfirmed = order.payment.status === "PAID" || PAID_PHASES.includes(order.state);
    const recoveryRetriesUsed = recoveryRetries(order);
    const inFlightSince = iso(order.activation.startedAt) ? Date.parse(order.activation.startedAt) : null;
    if (order.activation.state === "IN_FLIGHT" && inFlightSince !== null && clock.now() - inFlightSince < 120000) {
      // Another worker owns this activation. Do not call CUP twice and do not overwrite
      // its claim; that worker already passed the conflict check before claiming.
      return order;
    }
    const recovering = AMBIGUOUS_ACTIVATION_STATES.includes(order.activation.state);
    const conflict = await activationExternalConflict(order);
    if (conflict?.code === "EXTERNAL_PAYMENT_DETECTED") {
      if (paymentConfirmed) {
        return transition(order, ORDER_STATES.PAID_REQUIRES_REVIEW, {
          activation: { ...order.activation, state: "REQUIRES_REVIEW", lastErrorCode: conflict.code },
        });
      }
      return retryActivation(order, paymentConfirmed, { state: "PENDING", lastErrorCode: conflict.code }, recovering);
    }
    if (conflict) {
      // The check could not be completed. A confirmed payment stays retryable, but it is
      // not activated; an unconfirmed dispatch stays unresolved and keeps its slot.
      return retryActivation(order, paymentConfirmed, { state: "PENDING", lastErrorCode: conflict.code }, recovering);
    }
    const claimed = {
      ...order,
      activation: { ...order.activation, state: "IN_FLIGHT", startedAt: nowIso() },
      updatedAt: nowIso(),
      revision: order.revision + 1,
    };
    const claim = await store.updateOrder(order.tenantId, order.orderId, order.revision, claimed);
    if (!claim?.ok) {
      const current = await store.getOrder(order.tenantId, order.userId, order.orderId);
      return current || order;
    }
    order = claimed;
    let instance;
    try {
      instance = await activation.findInstance({
        tenantId: order.tenantId, userId: order.userId, orderId: order.orderId,
        productId: order.product.productId, providerTransactionId: order.payment.providerTransactionId,
        paidAt: order.payment.paidAt,
        ...(requiresCausalBinding(order) ? { requireCausalBinding: true } : {}),
      });
    } catch {
      return retryActivation(order, paymentConfirmed,
        { state: "PENDING", lastErrorCode: "INSTANCE_LOOKUP_UNAVAILABLE" }, recovering);
    }
    if (!instance || !text(instance.clientSubscriptionId, 128)) {
      // An absent instance is retryable: CUP must confirm the purchase first, and a
      // later reconcile can see the issued instance without a second charge. For an
      // unconfirmed dispatch the absence proves nothing about the payment either.
      return retryActivation(order, paymentConfirmed,
        { state: "PENDING", lastErrorCode: "INSTANCE_NOT_FOUND" }, recovering);
    }
    if (iso(instance.purchasedAt) && Date.parse(instance.purchasedAt) < Date.parse(order.createdAt)) {
      // An instance purchased before this order is not evidence for it. This is the
      // renewal guard against binding an old subscription to the new payment.
      return retryActivation(order, paymentConfirmed,
        { state: "PENDING", lastErrorCode: "INSTANCE_BEFORE_ORDER" }, recovering);
    }
    if (order.originalTarget) {
      // The bank return is not an activation command. Even a lost response
      // or a restart can only read the original pair from CUP.
      let proof;
      try {
        proof = await activation.readPaidRight({ clientSubscriptionId: instance.clientSubscriptionId,
          providerTransactionId: order.payment.providerTransactionId, paidAt: order.payment.paidAt });
      } catch { /* Automatic activation can lag the payment. */ }
      if (proof?.state !== "ACTIVE" || proof.validFrom !== order.payment.paidAt
        || !iso(proof.proofExpiresAt) || Date.parse(proof.proofExpiresAt) <= clock.now()) {
        return retryActivation(order, paymentConfirmed, { state: "PENDING", lastErrorCode: "ACTIVATION_CONTEXT_UNAVAILABLE" }, recovering);
      }
      return recordActivation(order, instance, proof, paymentConfirmed);
    }
    // A crash or a lost response may have left a refresh that already executed. The
    // durable marker (IN_FLIGHT or UNKNOWN) must survive every inconclusive answer:
    // read the CUP context without refresh first and finalize from it. Only an explicit
    // NOT_ACTIVE context may fall through to one bounded retry; an unreadable context
    // or a missing context port keeps UNKNOWN and issues no command.
    if (recovering && typeof activation.read !== "function") {
      return retryActivation(order, paymentConfirmed, {
        lastErrorCode: "ACTIVATION_CONTEXT_UNAVAILABLE",
        clientSubscriptionId: instance.clientSubscriptionId,
      }, true);
    }
    if (recovering) {
      let prior;
      try {
        prior = await activation.read({
          tenantId: order.tenantId, userId: order.userId, orderId: order.orderId,
          productId: order.product.productId, providerTransactionId: order.payment.providerTransactionId,
          clientSubscriptionId: instance.clientSubscriptionId,
        });
      } catch {
        return retryActivation(order, paymentConfirmed, {
          lastErrorCode: "ACTIVATION_CONTEXT_UNAVAILABLE",
          clientSubscriptionId: instance.clientSubscriptionId,
        }, true);
      }
      if (prior?.state === "ACTIVE") return recordActivation(order, instance, prior, paymentConfirmed);
      if (prior?.state !== "NOT_ACTIVE") {
        // The context port did not return a usable explicit answer. Keep the marker and
        // do not turn an unreadable/invalid read into a refresh command.
        return retryActivation(order, paymentConfirmed, {
          lastErrorCode: "ACTIVATION_CONTEXT_INVALID",
          clientSubscriptionId: instance.clientSubscriptionId,
        }, true);
      }
      if (recoveryRetriesUsed >= 1) {
        return reviewExhaustedRecovery(order, paymentConfirmed, prior);
      }
      // Persist the single recovery retry before the command. A crash after this write
      // leaves the counter at one, so the next pass cannot issue a second retry.
      const retriedOrder = {
        ...order,
        activation: { ...order.activation, recoveryRetries: recoveryRetriesUsed + 1 },
        updatedAt: nowIso(),
        revision: order.revision + 1,
      };
      const retried = await store.updateOrder(order.tenantId, order.orderId, order.revision, retriedOrder);
      if (!retried?.ok) {
        const current = await store.getOrder(order.tenantId, order.userId, order.orderId);
        return current || order;
      }
      order = retriedOrder;
    }
    let result;
    try {
      result = await activation.activate({
        tenantId: order.tenantId, userId: order.userId, orderId: order.orderId,
        productId: order.product.productId, providerTransactionId: order.payment.providerTransactionId,
        clientSubscriptionId: instance.clientSubscriptionId,
      });
    } catch {
      return retryActivation(order, paymentConfirmed,
        { attempts: order.activation.attempts + 1, lastErrorCode: "ACTIVATION_UNAVAILABLE" }, true);
    }
    if (recovering && (!result || (result.state !== "ACTIVE" && result.state !== "REJECTED"))) {
      // The one authorized retry did not produce an active context. Stop auto-retrying
      // and surface the paid order for support instead of issuing another refresh.
      return reviewExhaustedRecovery(order, paymentConfirmed, result);
    }
    return recordActivation(order, instance, result, paymentConfirmed);
  }

  /**
   * CUP pins every paid window to its own paymentDate + the product term. The guard
   * verifies exactly that contract and rejects a window that would overlap the previous
   * one; it no longer demands that the term be added on top of the old validUntil.
   */
  function activationAnomaly(order, result) {
    const start = Date.parse(result.validFrom);
    const end = Date.parse(result.validUntil);
    const term = order.product.termDays * 86400000;
    if (Math.abs(end - start - term) > windowSlackMs) return "ACTIVATION_WINDOW_TERM_MISMATCH";
    if (order.mode === "RENEWAL" && iso(order.renewalBaseValidUntil)
      && start < Date.parse(order.renewalBaseValidUntil) - windowSlackMs) {
      return "RENEWAL_WINDOW_OVERLAP";
    }
    return null;
  }

  async function reconcile(command) {
    if (!command || !text(command.tenantId, 128) || !text(command.userId, 128) || !uuid(command.orderId)) {
      fail(400, "RESIDENCY_REQUEST_INVALID", "Invalid reconcile request");
    }
    validateIdempotencyKey(command.idempotencyKey);
    const eventId = text(command.eventId, 128) ? command.eventId : null;
    const order = await store.getOrder(command.tenantId, command.userId, command.orderId);
    if (!order) fail(404, "RESIDENCY_ORDER_NOT_FOUND", "Order not found");
    assertOrderShape(order);
    if (!await ownsOriginalTarget(order)) {
      fail(404, "RESIDENCY_ORDER_NOT_FOUND", "Order not found");
    }

    // Bank returns reuse their event ID while the provider and CUP catch up.
    // Re-read an unresolved original without dispatching another command.
    if (eventId && order.events.some((event) => event.eventId === eventId)
      && !(order.originalTarget && [ORDER_STATES.PENDING_PAYMENT, ORDER_STATES.PAID,
        ORDER_STATES.ACTIVATION_PENDING].includes(order.state))) {
      return { order: publicOrder(order), idempotentReplay: true };
    }
    if (requiresCausalBinding(order) && !text(order.payment.providerTransactionId, 128)
      && [ORDER_STATES.PENDING_PAYMENT, ORDER_STATES.PAID, ORDER_STATES.ACTIVATION_PENDING].includes(order.state)) {
      return { order: publicOrder(order), idempotentReplay: false, retryable: true };
    }
    if (external && ![ORDER_STATES.ACTIVE, ORDER_STATES.CANCELLED, ORDER_STATES.PAID_REQUIRES_REVIEW].includes(order.state)) {
      const externalView = await readExternalAttempts({ tenantId: command.tenantId, userId: command.userId });
      if (externalView.state !== "OK" && externalGuardRequired) {
        // This path issues no financial command, but activating on a possibly doubled
        // payment is not safe either; the client retries the same reconcile later.
        fail(503, "RESIDENCY_EXTERNAL_CHECK_UNAVAILABLE",
          "Another residency purchase could not be ruled out", { reason: externalView.reason || "EXTERNAL_CHECK_FAILED" });
      }
      if (externalView.state === "OK") {
        const ownTransaction = text(order.payment?.providerTransactionId, 128) ? order.payment.providerTransactionId : null;
        const paidAfterOrder = externalView.attempts.filter((row) => row.state === "PAID"
          && row.transactionId !== ownTransaction
          && Date.parse(row.createdAt) >= Date.parse(order.createdAt) - EXTERNAL_PAID_GRACE_MS);
        if (paidAfterOrder.length) {
          // Two paid operations for one residency: the original order is preserved for a
          // human decision instead of activating one of them silently.
          const review = await transition(order, ORDER_STATES.PAID_REQUIRES_REVIEW, {
            activation: { ...order.activation, state: "REQUIRES_REVIEW", lastErrorCode: "EXTERNAL_PAYMENT_DETECTED" },
            events: appendEvent(order, eventId),
          });
          return { order: publicOrder(review), idempotentReplay: false, reviewRequired: true };
        }
      }
    }
    if (order.state === ORDER_STATES.ACTIVE) return { order: publicOrder(order), idempotentReplay: false };
    if (order.state === ORDER_STATES.CANCELLED) {
      // Do not revive a cancelled order. A provider PAID read is surfaced for manual review
      // and refund; no activation or second charge is performed.
      let paid = false;
      if (order.payment.providerTransactionId) {
        try {
          const read = await payments.read({ tenantId: order.tenantId, userId: order.userId, orderId: order.orderId,
            amountMinor: order.pricing.totalMinor, providerTransactionId: order.payment.providerTransactionId });
          paid = providerPaid(read);
        } catch { paid = false; }
      }
      return { order: publicOrder({ ...order, payment: { ...order.payment, status: paid ? "PAID" : order.payment.status } }), idempotentReplay: false, reviewRequired: paid };
    }
    if (order.state === ORDER_STATES.PAID_REQUIRES_REVIEW) return { order: publicOrder(order), idempotentReplay: false, reviewRequired: true };

    const alreadyPaid = order.payment.status === "PAID"
      || [ORDER_STATES.PAID, ORDER_STATES.ACTIVATION_PENDING, ORDER_STATES.ACTIVATION_FAILED].includes(order.state);
    const failClosedRead = () => ({ order: publicOrder(order), idempotentReplay: false, retryable: true });

    if (order.state === ORDER_STATES.PAYMENT_FAILED) {
      if (!order.payment.providerTransactionId) return { order: publicOrder(order), idempotentReplay: false };
      let read;
      try {
        read = await payments.read({ tenantId: order.tenantId, userId: order.userId, orderId: order.orderId,
          amountMinor: order.pricing.totalMinor, providerTransactionId: order.payment.providerTransactionId });
      } catch { return failClosedRead(); }
      if (read?.status === "PAID") {
        const review = await transition(order, ORDER_STATES.PAID_REQUIRES_REVIEW, {
          payment: { ...order.payment, status: "PAID", paymentUrl: null,
            paidAt: iso(read.paidAt) ? read.paidAt : nowIso(), lastCheckedAt: nowIso() },
          activation: { ...order.activation, state: "REQUIRES_REVIEW", lastErrorCode: "PAYMENT_AFTER_FAILURE" },
          events: appendEvent(order, eventId),
        });
        return { order: publicOrder(review), idempotentReplay: false, reviewRequired: true };
      }
      return { order: publicOrder(order), idempotentReplay: false };
    }

    if (!order.payment.providerTransactionId) {
      // A lost create response or a callback without a provider id is reconciled by
      // CUP's owned-instance evidence, never by a second create. An absent instance
      // stays retryable; only CUP can confirm the purchase.
      const activated = await activate(order);
      return { order: publicOrder(activated), idempotentReplay: false,
        retryable: ![ORDER_STATES.ACTIVE, ORDER_STATES.PAID_REQUIRES_REVIEW].includes(activated.state) };
    }
    let read;
    try {
      read = await payments.read({
        tenantId: order.tenantId, userId: order.userId, orderId: order.orderId,
        amountMinor: order.pricing.totalMinor,
        providerTransactionId: order.payment.providerTransactionId,
        ...(requiresCausalBinding(order) ? { requireCausalPayment: true, requireConfirmedCard: !!order.originalTarget } : {}),
      });
    } catch { return failClosedRead(); }
    if (!read || !["PAID", "PENDING", "FAILED", "UNKNOWN"].includes(read.status)) return failClosedRead();

    if (read.status === "FAILED" && requiresCausalBinding(order) && !confirmedFailure(order, read)) return failClosedRead();
    if (read.status === "PAID") {
      if (requiresCausalBinding(order) && (!hasCausalPaymentBinding(order, read)
        || read.providerTransactionId !== order.payment.providerTransactionId)) return failClosedRead();
      if (!money(read.amountMinor) || read.amountMinor !== order.pricing.totalMinor) {
        const review = await transition(order, ORDER_STATES.PAID_REQUIRES_REVIEW, {
          payment: { ...order.payment, status: "PAID", paymentUrl: null,
            paidAt: iso(read.paidAt) ? read.paidAt : nowIso(), lastCheckedAt: nowIso() },
          activation: { ...order.activation, state: "REQUIRES_REVIEW", lastErrorCode: "AMOUNT_MISMATCH" },
          events: appendEvent(order, eventId),
        });
        return { order: publicOrder(review), idempotentReplay: false, reviewRequired: true };
      }
      if (read.providerTransactionId && order.payment.providerTransactionId
        && read.providerTransactionId !== order.payment.providerTransactionId) {
        const review = await transition(order, ORDER_STATES.PAID_REQUIRES_REVIEW, {
          payment: { ...order.payment, status: "PAID", paymentUrl: null, lastCheckedAt: nowIso() },
          activation: { ...order.activation, state: "REQUIRES_REVIEW", lastErrorCode: "TRANSACTION_MISMATCH" },
          events: appendEvent(order, eventId),
        });
        return { order: publicOrder(review), idempotentReplay: false, reviewRequired: true };
      }
      if (alreadyPaid) {
        const activated = await activate(order);
        return { order: publicOrder(activated), idempotentReplay: false,
          retryable: activated.state === ORDER_STATES.ACTIVATION_PENDING };
      }
      const paid = await transition(order, ORDER_STATES.PAID, {
        payment: {
          ...order.payment,
          status: "PAID",
          providerTransactionId: read.providerTransactionId || order.payment.providerTransactionId,
          paymentUrl: null,
          paidAt: iso(read.paidAt) ? read.paidAt : nowIso(),
          lastCheckedAt: nowIso(), lastErrorCode: null,
        },
        activation: { ...order.activation, state: "NOT_STARTED" },
        events: appendEvent(order, eventId),
      });
      const activated = await activate(paid);
      return { order: publicOrder(activated), idempotentReplay: false };
    }

    // PAID is final. A later PENDING/UNKNOWN read never downgrades the order or
    // re-exposes a payment link; a FAILED/refund contradiction goes to review.
    if (alreadyPaid) {
      if (read.status === "FAILED") {
        const review = await transition(order, ORDER_STATES.PAID_REQUIRES_REVIEW, {
          payment: { ...order.payment, status: "PAID", paymentUrl: null, lastCheckedAt: nowIso() },
          activation: { ...order.activation, state: "REQUIRES_REVIEW", lastErrorCode: "PAYMENT_CONTRADICTION" },
          events: appendEvent(order, eventId),
        });
        return { order: publicOrder(review), idempotentReplay: false, reviewRequired: true };
      }
      return failClosedRead();
    }

    if (read.status === "FAILED") {
      const failed = await transition(order, ORDER_STATES.PAYMENT_FAILED, {
        payment: { ...order.payment, status: "FAILED", paymentUrl: null, lastCheckedAt: nowIso(), lastErrorCode: "PAYMENT_FAILED" },
        events: appendEvent(order, eventId),
      });
      return { order: publicOrder(failed), idempotentReplay: false };
    }
    if (order.state === ORDER_STATES.EXPIRED) {
      // A late PENDING/UNKNOWN read never reopens an expired order.
      return { order: publicOrder(order), idempotentReplay: false };
    }
    if (read.status === "PENDING") {
      if (requiresCausalBinding(order) && !samePending(order, read)) return failClosedRead();
      const pending = await transition(order, ORDER_STATES.PENDING_PAYMENT, {
        payment: {
          ...order.payment,
          status: "PENDING",
          paymentUrl: text(read.paymentUrl, 4096) ? read.paymentUrl : order.payment.paymentUrl,
          expiresAt: iso(read.expiresAt) ? read.expiresAt : order.payment.expiresAt,
          lastCheckedAt: nowIso(), lastErrorCode: null,
        },
        events: appendEvent(order, eventId),
      });
      return { order: publicOrder(pending, samePending(pending, read)), idempotentReplay: false };
    }
    const unknown = await transition(order, ORDER_STATES.PENDING_PAYMENT, {
      payment: { ...order.payment, status: "UNKNOWN", lastCheckedAt: nowIso(), lastErrorCode: "PAYMENT_STATUS_UNKNOWN" },
      events: appendEvent(order, eventId),
    });
    return { order: publicOrder(unknown), idempotentReplay: false, retryable: true };
  }

  function appendEvent(order, eventId) {
    if (!eventId || order.events.some(event => event.eventId === eventId)) return order.events;
    const events = order.events.concat({ eventId, at: nowIso() });
    return events.slice(-50);
  }

  async function cancel(command) {
    if (!command || !text(command.tenantId, 128) || !text(command.userId, 128) || !uuid(command.orderId)) {
      fail(400, "RESIDENCY_REQUEST_INVALID", "Invalid cancel request");
    }
    validateIdempotencyKey(command.idempotencyKey);
    const order = await store.getOrder(command.tenantId, command.userId, command.orderId);
    if (!order) fail(404, "RESIDENCY_ORDER_NOT_FOUND", "Order not found");
    assertOrderShape(order);
    if (!await ownsOriginalTarget(order)) fail(404, "RESIDENCY_ORDER_NOT_FOUND", "Order not found");
    if (order.state === ORDER_STATES.CANCELLED) return { order: publicOrder(order), idempotentReplay: true };
    if (order.state === ORDER_STATES.ACTIVE) fail(409, "RESIDENCY_ORDER_ACTIVE", "An active order cannot be cancelled");
    if (![ORDER_STATES.PENDING_PAYMENT, ORDER_STATES.PAYMENT_FAILED, ORDER_STATES.EXPIRED, ORDER_STATES.PAID_REQUIRES_REVIEW].includes(order.state)) {
      fail(409, "RESIDENCY_ORDER_NOT_CANCELLABLE", "The order is not cancellable");
    }
    // A PAID order waiting for activation must not be cancelled into a refund automatically.
    if (order.payment.status === "PAID") fail(409, "RESIDENCY_ORDER_PAID", "A paid order requires activation or review");
    // A cancellation needs a confirmed basis. An unresolved dispatch may already be paid.
    if (["DISPATCHING", "UNKNOWN"].includes(order.payment.status) && !order.payment.providerTransactionId) {
      fail(409, "RESIDENCY_PAYMENT_STATUS_UNKNOWN", "Payment status is unknown; contact support before cancelling");
    }
    if (order.payment.providerTransactionId) {
      let read;
      try {
        read = await payments.read({
          tenantId: order.tenantId, userId: order.userId, orderId: order.orderId,
          amountMinor: order.pricing.totalMinor, providerTransactionId: order.payment.providerTransactionId,
          ...(requiresCausalBinding(order) ? { requireCausalPayment: true, requireConfirmedCard: !!order.originalTarget } : {}),
        });
      } catch {
        fail(503, "RESIDENCY_PAYMENT_STATUS_UNAVAILABLE", "Payment status is unavailable; retry before cancelling");
      }
      if (read?.status === "PAID") {
        fail(409, "RESIDENCY_ORDER_PAID", "A paid order requires activation or review");
      }
      if (requiresCausalBinding(order) ? !confirmedFailure(order, read) : !read || ["PENDING", "UNKNOWN"].includes(read.status)) {
        fail(409, "RESIDENCY_PAYMENT_STATUS_UNKNOWN", "Payment status is unresolved; retry later or contact support");
      }
    } else if (order.payment.status === "PENDING") {
      // A payable link with no provider id cannot be verified or safely voided.
      fail(409, "RESIDENCY_PAYMENT_STATUS_UNKNOWN", "Payment status is unresolved; contact support");
    }
    const cancelled = await transition(order, ORDER_STATES.CANCELLED, {
      payment: { ...order.payment, paymentUrl: null },
    });
    return { order: publicOrder(cancelled), idempotentReplay: false };
  }

  async function sweepExpired(command = {}) {
    if (!text(command.tenantId, 128)) fail(400, "RESIDENCY_REQUEST_INVALID", "tenantId is required");
    const rows = await store.listExpiredPending(command.tenantId, nowIso());
    let expired = 0;
    for (const row of rows) {
      assertOrderShape(row);
      if (row.state !== ORDER_STATES.PENDING_PAYMENT || !row.payment.expiresAt) continue;
      if (Date.parse(row.payment.expiresAt) > clock.now()) continue;
      try {
        const next = await expireIfDue(row);
        if (next.state === ORDER_STATES.PAYMENT_FAILED || next.state === ORDER_STATES.EXPIRED) expired += 1;
      } catch {
        // Best effort; the durable row stays eligible for the next sweep.
      }
    }
    return { expired };
  }

  return {
    catalog: readCatalog,
    status: getResidencyStatus,
    createOrder,
    getOrder,
    listOrders,
    readPurchaseAttempt,
    getActivityReturn,
    getGroupQuoteAuthority,
    getGroupBookingResult,
    getGroupCheckoutStart,
    claimGroupBooking,
    claimJoinBooking,

    claimCreateContinuation,
    getPayment,
    reconcile,
    cancel,
    sweepExpired,
    // Exposed for the Node-RED adapter and tests.
    _internals: { assertOrderShape, publicOrder, ensurePricing, providerPaid, recoveryView, activationAnomaly,
      maxPaymentAgeMs, UNRESOLVED_STATES },
  };
}
