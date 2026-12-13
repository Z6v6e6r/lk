// Viva + CUP adapters for the LK1 residency lifecycle.
//
// Reads that must be authoritative use the server Viva Admin credential; the purchase
// itself uses the authenticated actor's short-lived Viva token. CUP remains the
// residency evidence owner: an order becomes ACTIVE only from the CUP verified context.
// No tariff, discount or entitlement is computed here.

import { RESIDENCY_PRODUCT_ID } from "./residency-lifecycle.mjs";
import { resolveResidencyJoinTarget } from "./residency-join-target.mjs";

import { resolveResidencyCreateSlot } from "./residency-create-slot.mjs";
import { resolveResidencyTournamentTarget } from "./residency-tournament-target.mjs";

const MAX_BODY_BYTES = 1024 * 1024;
const DEFAULT_TTL_MS = 20 * 60 * 1000;

function assertConfig(config) {
  const url = (value, name) => {
    if (typeof value !== "string") throw new Error("RESIDENCY_CONFIG_INVALID:" + name);
    let parsed;
    try { parsed = new URL(value); } catch { throw new Error("RESIDENCY_CONFIG_INVALID:" + name); }
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash) {
      throw new Error("RESIDENCY_CONFIG_INVALID:" + name);
    }
    return parsed.toString().replace(/\/$/, "");
  };
  const vivaBaseUrl = url(config.vivaBaseUrl, "VIVA_API_URL");
  const cupBaseUrl = url(config.cupBaseUrl, "CUP_API_URL");
  const tenantKey = String(config.tenantKey || "");
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{2,63}$/.test(tenantKey)) throw new Error("RESIDENCY_CONFIG_INVALID:TENANT");
  const productId = String(config.productId || RESIDENCY_PRODUCT_ID);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(productId)) {
    throw new Error("RESIDENCY_CONFIG_INVALID:PRODUCT");
  }
  const cupIntegrationToken = String(config.cupIntegrationToken || "");
  if (cupIntegrationToken.length < 32 || /\s/.test(cupIntegrationToken)) throw new Error("RESIDENCY_CONFIG_INVALID:CUP_TOKEN");
  const successUrl = url(config.successUrl, "SUCCESS_URL");
  const failUrl = url(config.failUrl, "FAIL_URL");
  const paymentTtlMs = Number.isSafeInteger(config.paymentTtlMs) && config.paymentTtlMs > 0 ? config.paymentTtlMs : DEFAULT_TTL_MS;
  return { vivaBaseUrl, cupBaseUrl, tenantKey, productId, cupIntegrationToken, successUrl, failUrl, paymentTtlMs,
    readOnlyPreview: config.readOnlyPreview === true,
    timeoutMs: Number.isSafeInteger(config.timeoutMs) && config.timeoutMs >= 500 && config.timeoutMs <= 15000 ? config.timeoutMs : 8000 };
}

function stable(value) {
  return JSON.stringify((function sort(input) {
    if (Array.isArray(input)) return input.map(sort);
    if (input && typeof input === "object") return Object.fromEntries(Object.keys(input).sort().map((key) => [key, sort(input[key])]));
    return input;
  })(value));
}

function text(value, max = 256) {
  return typeof value === "string" && value.length > 0 && value.length <= max && value.trim() === value
    && !Array.from(value).some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127);
}

function iso(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    && Number.isFinite(Date.parse(value));
}

function isoMillis(value) {
  return iso(value) ? new Date(value).toISOString() : null;
}

function httpsUrl(value) {
  if (!text(value, 4096)) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.hash) return null;
    return parsed.toString();
  } catch { return null; }
}

function unwrap(body) {
  if (Array.isArray(body)) return body;
  if (!body || typeof body !== "object") return null;
  if (body.ok === false) return null;
  return body.data && typeof body.data === "object" ? body.data : body;
}

function providerError(code, statusCode = 503) {
  const error = new Error(code);
  error.code = code;
  error.statusCode = statusCode;
  return error;
}

// Only an explicit provider refusal of the request itself proves that no transaction was
// created. Transport errors, timeouts, 5xx and ambiguous statuses never do.
const CREATE_REJECTION_STATUS = [400, 401, 403, 404, 405, 415, 422];

function withOutcome(error, outcome) {
  const resolved = error instanceof Error ? error : providerError(String(error?.code || "RESIDENCY_UPSTREAM_UNAVAILABLE"));
  resolved.outcome = outcome;
  return resolved;
}

function createFailureOutcome(error) {
  return CREATE_REJECTION_STATUS.includes(Number(error?.upstreamStatus)) ? "REJECTED" : "UNKNOWN";
}

async function requestJson(fetchImpl, url, options, config) {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), config.timeoutMs) : null;
  try {
    const response = await fetchImpl(url, {
      ...options,
      redirect: "error",
      ...(controller ? { signal: controller.signal } : {}),
    });
    const status = response?.status;
    const contentType = response?.headers?.get?.("content-type") || "";
    if (typeof status !== "number") throw providerError("RESIDENCY_UPSTREAM_INVALID");
    if (!/^application\/json\b/i.test(contentType)) throw providerError("RESIDENCY_UPSTREAM_INVALID");
    const raw = await response.text();
    if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES) throw providerError("RESIDENCY_UPSTREAM_INVALID");
    let body;
    try { body = JSON.parse(raw); } catch { throw providerError("RESIDENCY_UPSTREAM_INVALID"); }
    if (status < 200 || status >= 300) {
      const code = text(body?.code, 64) ? body.code : text(body?.error?.code, 64) ? body.error.code : "RESIDENCY_UPSTREAM_REJECTED";
      const error = providerError(code, status);
      error.upstreamStatus = status;
      throw error;
    }
    return body;
  } catch (error) {
    if (error?.name === "AbortError") throw providerError("RESIDENCY_UPSTREAM_TIMEOUT", 504);
    if (error?.code) throw error;
    throw providerError("RESIDENCY_UPSTREAM_UNAVAILABLE");
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// A partial payment leg is not the invoice total. Reject conflicting aliases or
// a sum that cannot describe the single confirmed charge.
function consistentLegs(legs, expected) {
  if (legs == null) return true;
  if (!Array.isArray(legs)) return false;
  let sum = 0;
  let known = 0;
  for (const leg of legs) {
    if (!leg || typeof leg !== "object" || Array.isArray(leg)) return false;
    const amounts = [leg.paidKopecks, leg.paidAmountMinor, leg.paidMinor].filter(v => v != null);
    if (!amounts.length) continue;
    known++;
    const [value] = amounts;
    if (!Number.isSafeInteger(value) || value < 0 || amounts.some(v => v !== value)) return false;
    sum += value;
    if (sum > expected) return false;
  }
  return known === 0 || (known === legs.length && sum === expected);
}

// Only evidence for the original subscription attempt can release or activate it.
function coherentPurchase(transaction, amountMinor, requireConfirmedCard) {
  const groups = [
    ["PAID", "COMPLETED", "SUCCESS"],
    ["PENDING", "UNPAID", "WAITING", "CREATED", "NEW"],
    ["FAILED", "CANCELLED", "CANCELED", "DECLINED"],
  ];
  const state = groups.findIndex(g => g.includes(transaction.status || transaction.transactionStatus));
  if (state < 0 || !Number.isSafeInteger(amountMinor) || transaction.toPay !== amountMinor) return false;
  if (!Array.isArray(transaction.products) || transaction.products.length !== 1) return false;
  if (transaction.toPayMinor != null && transaction.toPayMinor !== amountMinor) return false;
  const line = transaction.products[0];
  if (!line || [transaction.productId, line.productId, line.uuid, line.product?.id].some(v => v != null && v !== line.id)) return false;
  if (state === 1) {
    const card = transaction.cardPaymentInfo;
    if ([transaction.paymentUrl, card?.paymentUrl].some(url => url != null && (!httpsUrl(url) || httpsUrl(url) !== httpsUrl(card?.paymentUrl)))
      || [card?.paymentDueDate, card?.expiresAt, transaction.expiresAt].some(v => v != null
        && (!iso(v) || Date.parse(v) !== Date.parse(transaction.paymentDueDate)))) return false;
  }
  const details = line.pricingDetails;
  if (details != null && !Array.isArray(details)) return false;
  const rows = [transaction, transaction.products[0], ...(details ?? [])];
  const confirmedCard = transaction.cardPaymentInfo?.status === "CONFIRMED";
  // Legacy orders can have a link-only cardPaymentInfo. New original-target
  // checkouts require the confirmed card receipt, even if method is omitted.
  if (state === 0 && (requireConfirmedCard || transaction.paymentMethod === "WIDGET"
    || transaction.cardPaymentInfo?.status != null) && !confirmedCard) return false;
  if (confirmedCard && (state !== 0 || !iso(transaction.paymentDate)
    || transaction.paymentLegs?.length !== 1 || transaction.paymentLegs[0]?.source !== "CARD_ONLINE"
    || transaction.paymentLegs[0].amountKopecks !== amountMinor)) return false;
  if (!consistentLegs(transaction.paymentLegs, state === 0 ? amountMinor : 0)) return false;
  const legs = new Set(transaction.paymentLegs ?? []);
  const amounts = [...legs].map(leg => leg.amountKopecks);
  if (amounts.some(amount => amount != null)
    && (state === 2 || amounts.some(amount => !Number.isSafeInteger(amount) || amount < 0)
      || amounts.reduce((sum, amount) => sum + amount, 0) !== amountMinor)) return false;
  rows.push(...legs);
  for (const key of ["cardPaymentInfo", "cardPaymentStatus", "amountDue", "bookingSettlement"]) {
    const value = transaction[key];
    if (value != null) rows.push(typeof value === "string" && key === "cardPaymentStatus" ? { status: value } : value);
  }
  return rows.every(row => {
    if (!row || typeof row !== "object" || Array.isArray(row)
      || ((row === transaction || row === transaction.amountDue) && row.state != null && !groups[state].includes(row.state))
      || [row.transactionId, row.transactionUuid].some(v => v != null && v !== transaction.id)
      || [row.transactionStatus, row.paymentStatus].some(v => v != null && !groups[state].includes(v))
      || (row.status != null && !groups[state].includes(row.status)
        && !(row === transaction.cardPaymentInfo && state === 0 && row.status === "CONFIRMED"))
      || [row.currency, row.organization?.currency, row.paymentStudio?.organization?.currency].some(v => v != null && v !== "RUB")
      || [row.refundSum, row.refundedAmountMinor, row.refundAmountMinor, row.refundAmount, row.refundedKopecks].some(v => v != null && v !== 0)
      || [row.declineOutcome, row.declineReason, row.declineMessage, row.transactionRefundMethod].some(v => v != null)
      || [row.paidByOtherSaleBookingIds, row.notRestoredBookingIds].some(v => v != null && (!Array.isArray(v) || v.length))
      || (state !== 2 && [row.cancelledAt, row.canceledAt, row.cancellationDate].some(v => v != null))
      || [row.refundedAt, row.refundDate, row.refundMethod].some(v => v != null)
      || (row.refundStatus != null && !(row === transaction.products[0] && row.type === "SUBSCRIPTION" && row.refundStatus === "NONE" && row.refunded === false))
      || [row.refunds, row.transactionRefunds].some(v => v != null && (!Array.isArray(v) || v.length))
      || [row.isRefunded, row.refunded, row.possibleDoublePayment].some(v => v != null && v !== false)
      || [row.cancelled, row.isCancelled, row.canceled, row.isCanceled].some(v => v != null && v !== false && state !== 2)
      || [row.paid, row.isPaid, row.settled].some(v => v != null && v !== (state === 0))
      || [row.paidAmount, ...(!legs.has(row) ? [row.paidAmountMinor, row.paidMinor, row.paidKopecks] : [])]
        .some(v => v != null && v !== (state === 0 ? amountMinor : 0))) return false;
    return [row.paymentDate, row.paidAt, row.settledAt].every(value => value == null ||
      (state === 0 && iso(value) && Date.parse(value) === Date.parse(transaction.paymentDate)));
  });
}

function agreed(values, normalize = value => value) {
  const present = values.filter(value => value != null).map(normalize);
  return present.length > 0 && present.every(value => value === present[0]) ? present[0] : null;
}

const GROUP_TRAINING_TYPES = new Set([605, 847, 963, 1208, 1755]);
const OTHER_ACTIVITY_TYPES = new Set([839, 1013, 1613, 2349]);
const EXCLUDED_TRAINING_DIRECTIONS = new Set([2468, 2975, 3163, 7108, 4588, 6180, 2617, 3284, 4769]);

function trainingTarget(payload, selection, clientId, now) {
  const row = unwrap(payload);
  if (!row || typeof row !== "object" || Array.isArray(row)) return null;
  const id = agreed([row.id, row.exerciseId, row.uuid]);
  const startsAt = agreed([row.timeFrom, row.startsAt, row.startAt, row.fromTime], isoMillis);
  const endsAt = agreed([row.timeTo, row.endsAt, row.endAt], isoMillis);
  const stationId = agreed([row.studio?.id, row.studioId, row.station?.id, row.stationId]);
  const roomId = agreed([row.room?.id, row.roomId, row.court?.id, row.courtId]);
  const directionId = agreed([row.direction?.id, row.directionId, row.exerciseDirection?.id, row.exerciseDirectionId], Number);
  const typeId = agreed([row.type?.id, row.typeId, row.exerciseType?.id, row.exerciseTypeId, row.serviceType?.id], Number);
  const durationMinutes = (Date.parse(endsAt) - Date.parse(startsAt)) / 60000;
  const explicitDuration = [row.durationMinutes, row.duration].filter(value => value != null);
  if (id !== selection.exerciseId || !startsAt || startsAt !== selection.startsAt || Date.parse(startsAt) <= now
    || !stationId || !roomId || !Number.isSafeInteger(directionId) || directionId <= 0
    || !Number.isSafeInteger(typeId) || typeId <= 0 || OTHER_ACTIVITY_TYPES.has(typeId)
    || (!GROUP_TRAINING_TYPES.has(typeId) && directionId !== 6233) || EXCLUDED_TRAINING_DIRECTIONS.has(directionId)
    || !Number.isSafeInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 720
    || explicitDuration.some(value => Number(value) !== durationMinutes)
    || [row.isCancelled, row.isCanceled, row.cancelled, row.canceled, row.archived].some(value => value === true)
    || [row.status, row.state].some(value => /CANCEL|ARCHIV|DELET|FINISH|COMPLET/i.test(String(value ?? "")))) return null;
  return { kind: "GROUP_TRAINING", exerciseId: id, startsAt, stationId, roomId, durationMinutes, directionId, typeId,
    providerClientId: clientId };
}

export function matchesGroupQuoteTarget(payload, target, now) {
  const current = trainingTarget(payload, target, target.providerClientId, now);
  return current !== null && stable(current) === stable(target);
}

function validateProduct(body, productId, readOnlyPreview) {
  const product = unwrap(body);
  if (!product || product.id !== productId) throw providerError("RESIDENCY_PRODUCT_MISMATCH");
  const price = product.discountPrice ?? product.cost;
  const typeIds = Array.isArray(product.availableTypes) ? product.availableTypes.map((type) => type?.id) : [];
  const baselineScope = product.hasDirectionLimitation === false && typeIds.length === 1 && typeIds[0] === 2572;
  const previewScope = readOnlyPreview && productId === RESIDENCY_PRODUCT_ID && product.hasDirectionLimitation === true
    && Array.isArray(product.availableDirections) && product.availableDirections.length === 1
    && product.availableDirections[0]?.id === 7291
    && typeIds.length === 2 && typeIds.includes(2572) && typeIds.includes(839);
  if (!Number.isSafeInteger(product.cost) || product.cost <= 0 || !Number.isSafeInteger(price) || price <= 0 || price > product.cost
    || product.validityDays !== 30 || product.visits !== 30 || product.activationDays !== 0
    || product.type !== "GROUP" || product.variant !== "BY_VISITS" || product.appliesTo !== "BOOKING"
    || product.hasStudioLimitation !== false
    || product.hasDayLimitation !== false || product.hasTimeRangeLimitation !== false || product.hasDayTimeLimitation !== false
    || product.hasTypeLimitation !== true || (!baselineScope && !previewScope)) {
    throw providerError("RESIDENCY_PRODUCT_TERMS_MISMATCH");
  }
  return { productId, title: text(product.title, 160) ? product.title : "Резидентство ПадлхАБ", priceMinor: price,
    termDays: product.validityDays, currency: "RUB" };
}

function validateProfile(body, readOnlyPreview) {
  const profile = unwrap(body);
  const rawPhone = profile?.phone;
  const phone = readOnlyPreview && typeof rawPhone === "string" && /^7[0-9]{10}$/.test(rawPhone)
    ? "+" + rawPhone : rawPhone;
  if (!text(profile?.id, 128) || !text(phone, 32) || !/^\+[1-9][0-9]{7,14}$/.test(phone)) {
    throw providerError("RESIDENCY_PROFILE_UNAVAILABLE", 403);
  }
  return { clientId: profile.id, phone };
}

const MOSCOW_TIME_ZONE = "Europe/Moscow";
const EXTERNAL_OPEN_STATUSES = ["UNPAID", "WAITING", "WAITING_FOR_PAYMENT", "PENDING", "PAYMENT_PENDING", "CREATED"];
const EXTERNAL_PAID_STATUSES = ["PAID", "COMPLETED"];
const EXTERNAL_SETTLED_STATUSES = ["CANCELLED", "CANCELED", "REFUND", "REFUNDED", "FAILED", "DECLINED", "EXPIRED"];
const EXTERNAL_PAGE_SIZE = 100;
const EXTERNAL_MAX_PAGES = 5;
const PREVIEW_STUDIO_PAGE_SIZE = 500;
const PREVIEW_MAX_STUDIOS = 50;
const PREVIEW_STUDIO_CONCURRENCY = 5;
const PREVIEW_SUBSCRIPTION_PAGE_SIZE = 200;

/** The provider list takes calendar dates in the club timezone, not UTC timestamps. */
function moscowDate(isoValue) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: MOSCOW_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date(isoValue));
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return values.year + "-" + values.month + "-" + values.day;
}

function externalStatus(status) {
  const normalized = String(status || "").trim().toUpperCase();
  if (EXTERNAL_OPEN_STATUSES.includes(normalized)) return { state: "OPEN", status: normalized };
  if (EXTERNAL_PAID_STATUSES.includes(normalized)) return { state: "PAID", status: normalized };
  if (EXTERNAL_SETTLED_STATUSES.includes(normalized)) return { state: "SETTLED", status: normalized };
  // An unknown status is never read as "no financial operation exists".
  return { state: "UNKNOWN", status: normalized || "UNKNOWN" };
}

function exactId(value, keys) {
  if (typeof value === "string") return text(value, 128) ? [value] : [];
  const ids = new Set();
  const add = (candidate, objectKeys) => {
    if (candidate && typeof candidate === "object") {
      for (const key of objectKeys) if (text(candidate[key], 128)) ids.add(candidate[key]);
      return;
    }
    if (text(candidate, 128)) ids.add(candidate);
  };
  for (const key of keys) add(value?.[key], keys);
  return [...ids];
}

function normalizeExternalTransaction(row, expectedClientId, productId) {
  if (!row || typeof row !== "object" || Array.isArray(row)) throw providerError("RESIDENCY_EXTERNAL_ATTEMPTS_INVALID");
  const ids = exactId(row, ["transactionId", "transactionUuid", "id", "uuid"]);
  if (ids.length !== 1) throw providerError("RESIDENCY_EXTERNAL_ATTEMPTS_INVALID");
  const clients = [...new Set([
    ...exactId(row.client, ["id", "uuid", "clientId"]),
    ...exactId(row.clientId, ["id", "uuid", "clientId"]),
  ])];
  if (clients.length !== 1 || clients[0] !== expectedClientId) throw providerError("RESIDENCY_EXTERNAL_OWNERSHIP_CONFLICT", 403);
  const products = new Set();
  const addProducts = (value) => {
    if (value && typeof value === "object") {
      for (const key of ["id", "uuid", "productId", "subscriptionId"]) if (text(value[key], 128)) products.add(value[key]);
      return;
    }
    if (text(value, 128)) products.add(value);
  };
  addProducts(row.productId);
  addProducts(row.subscriptionProductId);
  if (Array.isArray(row.products)) row.products.forEach((item) => {
    addProducts(item);
    if (item && typeof item === "object") addProducts(item.product);
  });
  if (!products.has(productId)) throw providerError("RESIDENCY_EXTERNAL_PRODUCT_MISMATCH");
  const created = row.createDate || row.createdAt || row.createdDate;
  if (!iso(created)) throw providerError("RESIDENCY_EXTERNAL_ATTEMPTS_INVALID");
  const classified = externalStatus(row.status || row.state || row.paymentStatus || row.transactionStatus);
  return {
    transactionId: ids[0],
    status: classified.status,
    state: classified.state,
    createdAt: isoMillis(created),
  };
}

async function readCompletePreviewPages(readPage, pageSize, maxPages, code) {
  const rows = [];
  let total;
  for (let page = 0; page < maxPages; page += 1) {
    const body = unwrap(await readPage(page));
    const { content, number, totalElements, totalPages, last, numberOfElements, size } = body ?? {};
    if (page === 0) total = totalElements;
    if (!Array.isArray(content) || number !== page || size !== pageSize
      || !Number.isSafeInteger(totalElements) || totalElements < 0 || totalElements !== total
      || totalPages !== Math.ceil(totalElements / pageSize) || totalPages > maxPages
      || page > Math.max(totalPages - 1, 0) || last !== (page >= totalPages - 1)
      || numberOfElements !== content.length || content.length !== Math.min(pageSize, total - rows.length)) {
      throw providerError(code);
    }
    rows.push(...content);
    if (last) return rows;
  }
  throw providerError(code);
}

function uuid(value) {
  return typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
}

function uniquePreviewId(values, code) {
  const present = values.filter((value) => value !== null && value !== undefined);
  if (!present.length || present.some((value) => !uuid(value))) {
    throw providerError(code);
  }
  const canonical = present[0].toLowerCase();
  if (present.some((value) => value.toLowerCase() !== canonical)) throw providerError(code);
  return canonical;
}

// The Admin listing is scoped by the client ID obtained from the authenticated /profile.
// It supplies the exact product ID that can be missing from the end-user list.
async function findPreviewOwnedInstance({ adminRead, clientId, productId }) {
  if (!uuid(clientId)) throw providerError("RESIDENCY_SUBSCRIPTION_OWNERSHIP_CONFLICT", 403);
  const rows = await readCompletePreviewPages((page) => adminRead(
    "/api/v1/clients/" + encodeURIComponent(clientId) + "/subscriptions",
    { includeFinished: true, size: PREVIEW_SUBSCRIPTION_PAGE_SIZE, page }),
  PREVIEW_SUBSCRIPTION_PAGE_SIZE, 5, "RESIDENCY_SUBSCRIPTIONS_PARTIAL");
  const seen = new Set();
  const matches = [];
  for (const row of rows) {
    if (!row || typeof row !== "object" || Array.isArray(row)) throw providerError("RESIDENCY_SUBSCRIPTIONS_INVALID");
    const instance = uniquePreviewId([row.subscriptionId, row.clientSubscriptionId, row.id, row.uuid], "RESIDENCY_SUBSCRIPTIONS_INVALID");
    if (seen.has(instance)) throw providerError("RESIDENCY_SUBSCRIPTIONS_INVALID");
    seen.add(instance);
    const owners = [row.clientId, row.client?.id, row.client?.uuid, row.client?.clientId, row.clientSubscription?.clientId];
    if (owners.some((id) => id != null && (!uuid(id) || id.toLowerCase() !== clientId.toLowerCase()))) {
      throw providerError("RESIDENCY_SUBSCRIPTION_OWNERSHIP_CONFLICT", 403);
    }
    const product = uniquePreviewId([row.productId, row.subscriptionProductId, row.product?.id, row.product?.uuid],
      "RESIDENCY_SUBSCRIPTION_PRODUCT_UNAVAILABLE");
    if (product !== productId.toLowerCase()) continue;
    if (row.status === "ACTIVE" || row.status === "NEW") matches.push(instance);
    else if (!["HOLD", "FROZEN", "FINISHED", "EXPIRED", "REFUNDED", "NO_VISITS"].includes(row.status)) {
      throw providerError("RESIDENCY_SUBSCRIPTIONS_INVALID");
    }
  }
  if (matches.length > 1) throw providerError("RESIDENCY_SUBSCRIPTIONS_AMBIGUOUS");
  return matches[0] ?? null;
}

async function listPreviewTransactions({ adminRead, clientId, productId, sinceIso, untilIso, now }) {
  const invalid = "RESIDENCY_EXTERNAL_ATTEMPTS_INVALID";
  const partial = "RESIDENCY_EXTERNAL_ATTEMPTS_PARTIAL";
  if (!uuid(clientId) || !iso(sinceIso) || !iso(untilIso) || Date.parse(sinceIso) >= Date.parse(untilIso)) {
    throw providerError(invalid);
  }
  const studios = await readCompletePreviewPages((page) => adminRead("/api/v1/studios",
    { size: PREVIEW_STUDIO_PAGE_SIZE, page }), PREVIEW_STUDIO_PAGE_SIZE, 1, partial);
  const studioIds = studios.map((row) => uniquePreviewId([row?.id, row?.uuid], invalid));
  if (studioIds.length === 0 || studioIds.length > PREVIEW_MAX_STUDIOS || new Set(studioIds).size !== studioIds.length) {
    throw providerError(partial);
  }
  const dateFrom = moscowDate(sinceIso) + "T00:00:00+03:00";
  const dateTo = moscowDate(untilIso) + "T23:59:59.999+03:00";
  const transactions = [];
  const seen = new Set();
  for (let start = 0; start < studioIds.length; start += PREVIEW_STUDIO_CONCURRENCY) {
    const group = studioIds.slice(start, start + PREVIEW_STUDIO_CONCURRENCY);
    const pages = await Promise.all(group.map((studioId) => readCompletePreviewPages((page) => adminRead(
      "/api/v1/transactions", { studioId, clientIds: clientId, productIds: productId, dateFrom, dateTo,
        page, size: EXTERNAL_PAGE_SIZE, sort: "createDate,desc" }), EXTERNAL_PAGE_SIZE, EXTERNAL_MAX_PAGES, partial)));
    for (const row of pages.flat()) {
      const transaction = normalizeExternalTransaction(row, clientId, productId);
      const id = uuid(transaction.transactionId) ? transaction.transactionId.toLowerCase() : transaction.transactionId;
      if (seen.has(id)) throw providerError(partial);
      seen.add(id);
      transactions.push(transaction);
    }
  }
  return { checkedAt: now().toISOString(), transactions };
}

/**
 * Lists this client's transactions for the residency product over a calendar window.
 *
 * This is the only server-side view of a checkout started by the published old client:
 * that client posts directly to the Viva end-user API from the browser, so the gateway
 * can observe such an operation but cannot intercept its creation.
 */
async function listClientTransactions({ fetchImpl, config: c, getAdminToken, now, clientId, productId, sinceIso, untilIso }) {
  if (!text(clientId, 128) || !iso(sinceIso) || !iso(untilIso) || Date.parse(sinceIso) >= Date.parse(untilIso)) {
    throw providerError("RESIDENCY_EXTERNAL_ATTEMPTS_INVALID", 400);
  }
  const adminToken = getAdminToken();
  if (!text(adminToken, 8192)) throw providerError("RESIDENCY_ADMIN_TOKEN_UNAVAILABLE");
  const dateFrom = moscowDate(sinceIso);
  const dateTo = moscowDate(untilIso);
  const rows = [];
  let totalPages = null;
  let totalElements = null;
  for (let page = 0; page < EXTERNAL_MAX_PAGES; page += 1) {
    const query = [
      ["clientIds", clientId], ["productIds", productId], ["dateFrom", dateFrom], ["dateTo", dateTo],
      ["page", page], ["size", EXTERNAL_PAGE_SIZE], ["sort", "createDate,desc"],
    ].map(([key, value]) => encodeURIComponent(key) + "=" + encodeURIComponent(String(value))).join("&");
    const body = await requestJson(fetchImpl,
      c.vivaBaseUrl + "/api/v1/transactions?" + query,
      { method: "GET", headers: { Accept: "application/json", Authorization: "Bearer " + adminToken } }, c);
    if (!body || typeof body !== "object" || !Array.isArray(body.content)
      || body.number !== page || !Number.isInteger(body.totalPages) || body.totalPages < 0
      || body.totalPages > EXTERNAL_MAX_PAGES || !Number.isInteger(body.totalElements)
      || body.totalElements < 0 || body.totalElements > EXTERNAL_MAX_PAGES * EXTERNAL_PAGE_SIZE
      || body.numberOfElements !== body.content.length
      || body.last !== (page >= body.totalPages - 1)) {
      throw providerError("RESIDENCY_EXTERNAL_ATTEMPTS_PARTIAL");
    }
    if (totalPages === null) { totalPages = body.totalPages; totalElements = body.totalElements; }
    else if (totalPages !== body.totalPages || totalElements !== body.totalElements) {
      throw providerError("RESIDENCY_EXTERNAL_ATTEMPTS_PARTIAL");
    }
    rows.push(...body.content);
    if (page >= body.totalPages - 1) break;
  }
  if (totalPages === null || rows.length !== totalElements) throw providerError("RESIDENCY_EXTERNAL_ATTEMPTS_PARTIAL");
  return {
    checkedAt: now().toISOString(),
    transactions: rows.map((row) => normalizeExternalTransaction(row, clientId, productId)),
  };
}

export function createVivaCupResidencyPorts({
  fetch: fetchImpl,
  config,
  actorToken,
  getAdminToken,
  readGames,
  readTournament,
  now = () => new Date(),
}) {
  if (typeof fetchImpl !== "function") throw new Error("RESIDENCY_FETCH_REQUIRED");
  if (!text(actorToken, 8192)) throw new Error("RESIDENCY_ACTOR_TOKEN_REQUIRED");
  if (typeof getAdminToken !== "function") throw new Error("RESIDENCY_ADMIN_TOKEN_REQUIRED");
  const c = assertConfig(config);
  let profilePromise = null;
  const profile = () => (profilePromise ||= requestJson(fetchImpl,
    c.vivaBaseUrl + "/end-user/api/v1/" + encodeURIComponent(c.tenantKey) + "/profile",
    { method: "GET", headers: { Accept: "application/json", Authorization: "Bearer " + actorToken } }, c)
    .then((body) => validateProfile(body, c.readOnlyPreview)));

  function previewAdminReader() {
    const token = getAdminToken();
    if (!text(token, 8192)) throw providerError("RESIDENCY_ADMIN_TOKEN_UNAVAILABLE");
    const deadline = performance.now() + c.timeoutMs;
    return (path, query) => {
      const timeoutMs = Math.floor(deadline - performance.now());
      if (timeoutMs <= 0) throw providerError("RESIDENCY_UPSTREAM_TIMEOUT", 504);
      return requestJson(fetchImpl, c.vivaBaseUrl + path + "?" + new URLSearchParams(query),
        { method: "GET", headers: { Accept: "application/json", Authorization: "Bearer " + token } }, { timeoutMs });
    };
  }

  async function readExercise(exerciseId) {
    return unwrap(await requestJson(fetchImpl,
      c.vivaBaseUrl + "/end-user/api/v1/" + encodeURIComponent(c.tenantKey) + "/exercises/" + encodeURIComponent(exerciseId),
      { method: "GET", headers: { Accept: "application/json", Authorization: "Bearer " + actorToken } }, c));
  }

  const scopedGamePriceCurrency = c.tenantKey === "iSkq6G" ? "RUB" : null;

  async function resolveGameJoin(selection) {
    return resolveResidencyJoinTarget(selection, {
      priceCurrency: scopedGamePriceCurrency,
      profile,
      readGames,
      async price({ stationId, roomId, masterServiceId, subServiceId, date, fromTime, toTime }) {
        const query = new URLSearchParams({ studioId: stationId, roomId, subServiceIds: subServiceId, fromDate: date, fromTime, toTime });
        return requestJson(fetchImpl, c.vivaBaseUrl + "/end-user/api/v1/" + encodeURIComponent(c.tenantKey)
          + "/products/master-services/" + encodeURIComponent(masterServiceId) + "/price?" + query,
        { method: "GET", headers: { Accept: "application/json", Authorization: "Bearer " + actorToken } }, c);
      },
      exercise: readExercise,
    }, () => now().getTime());
  }

  async function resolveTournament(selection) {
    return resolveResidencyTournamentTarget(selection, {
      profile,
      readTournament,
      exercise: readExercise,
    }, () => now().getTime());
  }

  async function resolveGameCreate(selection) {
    const servicePath = selected => "/end-user/api/v1/" + encodeURIComponent(c.tenantKey)
      + "/products/master-services/" + encodeURIComponent(selected.masterServiceId);
    const read = (path, token, body) => requestJson(fetchImpl, c.vivaBaseUrl + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { Accept: "application/json", Authorization: "Bearer " + token,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }, c);
    return resolveResidencyCreateSlot(selection, {
      priceCurrency: scopedGamePriceCurrency,
      profile,
      async room(selected) {
        const token = getAdminToken();
        if (!text(token, 8192)) return null;
        return unwrap(await read("/api/v1/studios/" + encodeURIComponent(selected.stationId)
          + "/rooms/" + encodeURIComponent(selected.roomId), token));
      },
      timeslots: (selected, date) => read(servicePath(selected) + "/timeslots", actorToken,
        { date, trainers: { type: "NO_TRAINER" }, roomFormat: "FULL_ROOM", subServiceIds: selected.subServiceIds }),
      price: (selected, window) => read(servicePath(selected) + "/price?" + new URLSearchParams({
        studioId: selected.stationId, roomId: selected.roomId, subServiceIds: selected.subServiceIds.join(","), ...window,
      }), actorToken),
    }, () => now().getTime());
  }

  async function resolveTraining(selection) {
    const holder = await profile();
    const data = await requestJson(fetchImpl,
      c.vivaBaseUrl + "/end-user/api/v1/" + encodeURIComponent(c.tenantKey) + "/exercises/" + encodeURIComponent(selection.exerciseId),
      { method: "GET", headers: { Accept: "application/json", Authorization: "Bearer " + actorToken } }, c);
    return trainingTarget(data, selection, holder.clientId, now().getTime());
  }

  async function readGroupTargetAvailability(target) {
    const holder = await profile();
    if (holder.clientId !== target.providerClientId) return "UNKNOWN";
    const raw = await requestJson(fetchImpl,
      c.vivaBaseUrl + "/end-user/api/v1/" + encodeURIComponent(c.tenantKey) + "/exercises/" + encodeURIComponent(target.exerciseId),
      { method: "GET", headers: { Accept: "application/json", Authorization: "Bearer " + actorToken } }, c);
    const row = unwrap(raw);
    if (!row || Array.isArray(row)) return "UNKNOWN";
    const statuses = [row.status, row.state].filter(value => value != null);
    const flags = [row.isCancelled, row.isCanceled, row.cancelled, row.canceled, row.archived]
      .filter(value => value !== undefined);
    const closedStatus = statuses.length > 0 && statuses.every(value => ["CANCELLED", "CANCELED", "ARCHIVED"].includes(value));
    const closedFlags = flags.length > 0 && flags.every(value => value === true);
    if (!(closedStatus && flags.every(value => value === true) || closedFlags && statuses.length === 0)) return "UNKNOWN";
    const locus = { ...row, status: undefined, state: undefined, isCancelled: false, isCanceled: false,
      cancelled: false, canceled: false, archived: false };
    return matchesGroupQuoteTarget(locus, target, now().getTime()) ? "UNAVAILABLE" : "UNKNOWN";
  }

  async function readGroupBooking({ providerClientId, exerciseId, startsAt, bookingId }) {
    if ((await profile()).clientId !== providerClientId) return false;
    const token = getAdminToken();
    if (!text(token, 8192)) return false;
    const raw = await requestJson(fetchImpl,
      c.vivaBaseUrl + "/api/v1/clients/" + encodeURIComponent(providerClientId) + "/bookings/" + encodeURIComponent(bookingId),
      { method: "GET", headers: { Accept: "application/json", Authorization: "Bearer " + token } }, c);
    const row = unwrap(raw);
    if (!row || Array.isArray(row)) return false;
    const facts = row === raw ? [row] : [row, raw];
    const present = (value, names) => names.filter(name => Object.hasOwn(value, name)).map(name => value[name]);
    const nested = (value, key, names) => !Object.hasOwn(value, key) ? []
      : value[key] && typeof value[key] === "object" && !Array.isArray(value[key]) ? present(value[key], names) : [null];
    const exact = (values, id) => values.length > 0 && values.every(value => value === id);
    const bookingIds = facts.flatMap(value => present(value, ["id", "bookingId", "clientBookingId", "uuid"]));
    const actors = facts.flatMap(value => [...present(value, ["clientId", "playerId", "userId", "actorClientId", "profileId"]),
      ...nested(value, "client", ["id", "uuid", "clientId"])]);
    const exercises = facts.flatMap(value => [...present(value, ["exerciseId", "vivaExerciseId", "eventId"]),
      ...nested(value, "exercise", ["id", "uuid", "exerciseId"])]);
    const starts = facts.flatMap(value => [...present(value, ["startsAt", "timeFrom"]),
      ...nested(value, "exercise", ["startsAt", "timeFrom", "startAt"])]);
    const statuses = facts.flatMap(value => present(value, ["status", "bookingStatus", "state"]));
    const paymentTypes = facts.flatMap(value => present(value, ["paymentType", "paymentMethod"]));
    return exact(bookingIds, bookingId) && exact(actors, providerClientId) && exact(exercises, exerciseId)
      && starts.every(value => isoMillis(value) === startsAt)
      && exact(paymentTypes, "ON_PLACE") && ["ACTIVE", "BOOKED", "CONFIRMED"].some(status => exact(statuses, status))
      && facts.every(value => [...present(value, ["isCancelled", "isCanceled", "cancelled", "canceled", "archived"]),
        ...nested(value, "exercise", ["isCancelled", "isCanceled", "cancelled", "canceled", "archived"])]
        .every(flag => flag === false)
        && ![value.exercise?.status, value.exercise?.state].some(state => /CANCEL|ARCHIV|DELET|FINISH/.test(String(state ?? "").toUpperCase()))
        && ["clientSubscriptionId", "clientSubscription", "subscriptionId", "clientSubId", "subscription"]
          .every(key => value[key] == null) && value.transactionStatus == null
        && (!Object.hasOwn(value, "pendingPayments") || (Array.isArray(value.pendingPayments) && value.pendingPayments.length === 0)));
  }

  async function readGroupCheckoutPayment({ bookingId, transactionId, providerClientId, productId, amountMinor, paymentUrl }) {
    if ((await profile()).clientId !== providerClientId) return null;
    const token = getAdminToken();
    if (!text(token, 8192) || !text(transactionId, 128)) return null;
    const row = unwrap(await requestJson(fetchImpl, c.vivaBaseUrl + "/api/v1/transactions/" + encodeURIComponent(transactionId),
      { method: "GET", headers: { Accept: "application/json", Authorization: "Bearer " + token } }, c));
    if (!row || Array.isArray(row)) return null;
    const exact = (values, id) => {
      const known = values.filter(value => value !== undefined);
      return known.length > 0 && known.every(value => value === id);
    };
    const product = row.products?.[0];
    const bookings = [row.bookingIds, product?.bookingIds].filter(value => value !== undefined);
    const status = row.transactionStatus ?? row.status;
    if (!exact([row.id, row.transactionId], transactionId)
      || !exact([row.clientId, row.client?.id], providerClientId)
      || !exact([row.toPay, row.toPayMinor], amountMinor)
      || !exact([row.status, row.transactionStatus], status)
      || !["UNPAID", "WAITING", "PENDING", "CREATED"].includes(status)
      || (row.currency !== undefined && row.currency !== "RUB")
      || (row.refundSum != null && row.refundSum !== 0)
      || (row.transactionRefunds != null && (!Array.isArray(row.transactionRefunds) || row.transactionRefunds.length !== 0))
      || row.products?.length !== 1 || product?.id !== productId || product.type !== "SERVICE" || product.count !== 1
      || bookings.length === 0 || !bookings.every(ids => Array.isArray(ids) && ids.length === 1 && ids[0] === bookingId)) return null;
    const due = isoMillis(row.paymentDueDate);
    const url = httpsUrl(paymentUrl);
    const links = [row.paymentUrl, row.paymentLink, row.cardPaymentInfo?.paymentUrl, row.cardPaymentInfo?.paymentLink,
      row.cardPaymentStatus?.paymentUrl, row.cardPaymentStatus?.paymentLink].filter(value => value !== undefined);
    if (!url || !exact(links.map(httpsUrl), url) || !(Date.parse(due) > now().getTime())) return null;
    return { paymentUrl: url, amountMinor, expiresAt: due };
  }

  async function catalogRead() {
    const body = await requestJson(fetchImpl,
      c.vivaBaseUrl + "/end-user/api/v1/" + encodeURIComponent(c.tenantKey) + "/products/subscriptions/" + encodeURIComponent(c.productId),
      { method: "GET", headers: { Accept: "application/json", Authorization: "Bearer " + actorToken } }, c);
    const product = validateProduct(body, c.productId, c.readOnlyPreview);
    return { ...product, benefits: [], renewalEligible: false, checkedAt: now().toISOString() };
  }

  async function createPayment({ amountMinor, successUrl, failUrl, requireCausalPayment = false, requireConfirmedCard = false, dispatchBeforeMs }) {
    if (c.readOnlyPreview) throw withOutcome(providerError("RESIDENCY_ORDERS_DISABLED"), "REJECTED");
    const returnSuccess = httpsUrl(successUrl || c.successUrl);
    const returnFail = httpsUrl(failUrl || c.failUrl);
    if (!returnSuccess || !returnFail) throw providerError("RESIDENCY_RETURN_TARGET_INVALID", 400);
    let holder;
    try {
      holder = await profile();
    } catch (error) {
      // The profile read happens before the transaction POST: nothing was created.
      throw withOutcome(error, "REJECTED");
    }
    const body = {
      clientPhone: holder.phone,
      failUrl: returnFail,
      failRedirectUrl: returnFail,
      failureRedirectUrl: returnFail,
      paymentMethod: "WIDGET",
      products: [{ id: c.productId, type: "SUBSCRIPTION", count: 1 }],
      count: 1,
      id: c.productId,
      type: "SUBSCRIPTION",
      baseRedirectUrl: returnSuccess,
      redirectUrl: returnSuccess,
      returnUrl: returnSuccess,
      successRedirectUrl: returnSuccess,
      successUrl: returnSuccess,
    };
    if (dispatchBeforeMs !== undefined && !(now().getTime() < dispatchBeforeMs)) {
      throw withOutcome(providerError("RESIDENCY_ORIGINAL_TARGET_EXPIRED", 409), "REJECTED");
    }
    let response;
    try {
      response = unwrap(await requestJson(fetchImpl,
        c.vivaBaseUrl + "/end-user/api/v1/" + encodeURIComponent(c.tenantKey) + "/transactions",
        { method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: "Bearer " + actorToken }, body: JSON.stringify(body) }, c));
    } catch (error) {
      throw withOutcome(error, createFailureOutcome(error));
    }
    // From here the provider may already own a financial operation. Any doubt is
    // reported as UNCONFIRMED with the transaction id we managed to observe, so the
    // owner can persist it and recover the late result instead of losing it.
    let transactionId = null;
    try {
      if (!response) throw providerError("RESIDENCY_PAYMENT_INVALID");
      const ids = [response.transactionId, response.id].filter((id) => text(id, 128));
      if (new Set(ids).size > 1) throw providerError("RESIDENCY_PAYMENT_INVALID");
      transactionId = ids[0] || null;
      const toPay = Number.isSafeInteger(response.toPay) ? response.toPay : null;
      const paid = response.paid === true;
      if (paid) {
        if (toPay !== null && toPay !== 0 && toPay !== amountMinor) throw providerError("RESIDENCY_PAYMENT_INVALID");
        if (!requireCausalPayment && (toPay === 0 || toPay === null)) {
          return { status: "PAID", providerTransactionId: transactionId, paymentUrl: null, amountMinor,
            paidAt: iso(response.paymentDate) ? isoMillis(response.paymentDate) : now().toISOString() };
        }
        // A paid response with the full amount is not trusted on its own: read the
        // Admin transaction and require the same terminal evidence as a callback.
        if (!transactionId) throw providerError("RESIDENCY_PAYMENT_INVALID");
        const verified = await readPayment({ amountMinor, providerTransactionId: transactionId, requireCausalPayment, requireConfirmedCard });
        if (verified?.status !== "PAID") throw providerError("RESIDENCY_PAYMENT_INVALID");
        return verified;
      }
      const paymentUrl = httpsUrl(response.paymentUrl);
      if (!paymentUrl || toPay !== amountMinor) throw providerError("RESIDENCY_PAYMENT_INVALID");
      const due = iso(response.paymentDueDate) ? isoMillis(response.paymentDueDate) : null;
      return { status: "PENDING", providerTransactionId: transactionId, paymentUrl, amountMinor,
        expiresAt: due || new Date(now().getTime() + c.paymentTtlMs).toISOString() };
    } catch (error) {
      return { status: "UNCONFIRMED", providerTransactionId: transactionId, amountMinor, paymentUrl: null,
        reason: text(error?.code, 64) ? error.code : "RESIDENCY_PAYMENT_INVALID" };
    }
  }

  async function readPayment({ amountMinor, providerTransactionId, requireCausalPayment = false, requireConfirmedCard = false }) {
    if (!text(providerTransactionId, 128)) return { status: "UNKNOWN" };
    const adminToken = getAdminToken();
    if (!text(adminToken, 8192)) throw providerError("RESIDENCY_ADMIN_TOKEN_UNAVAILABLE");
    const transaction = unwrap(await requestJson(fetchImpl,
      c.vivaBaseUrl + "/api/v1/transactions/" + encodeURIComponent(providerTransactionId),
      { method: "GET", headers: { Accept: "application/json", Authorization: "Bearer " + adminToken } }, c));
    if (!transaction || transaction.id !== providerTransactionId) throw providerError("RESIDENCY_PAYMENT_INVALID");
    const holder = await profile();
    if (transaction.client?.id !== holder.clientId) throw providerError("RESIDENCY_PAYMENT_OWNERSHIP_MISMATCH", 403);
    if (requireCausalPayment) {
      const clients = [transaction.clientId, transaction.client?.id, transaction.client?.uuid, transaction.client?.clientId]
        .filter(value => value != null);
      if (!clients.every(id => id === holder.clientId)) throw providerError("RESIDENCY_PAYMENT_OWNERSHIP_MISMATCH", 403);
      const transactionIds = [transaction.id, transaction.transactionId, transaction.uuid, transaction.transactionUuid]
        .filter(value => value != null);
      if (!transactionIds.every(id => id === providerTransactionId)) throw providerError("RESIDENCY_PAYMENT_INVALID");
    }
    if (!Array.isArray(transaction.products) || transaction.products.length !== 1
      || transaction.products[0]?.id !== c.productId || transaction.products[0]?.type !== "SUBSCRIPTION"
      || transaction.products[0]?.count !== 1) throw providerError("RESIDENCY_PAYMENT_PRODUCT_MISMATCH");
    if (requireCausalPayment && !coherentPurchase(transaction, amountMinor, requireConfirmedCard)) return { status: "UNKNOWN" };
    if (Number.isInteger(transaction.refundSum) && transaction.refundSum > 0) return { status: "FAILED" };
    if (Array.isArray(transaction.transactionRefunds) && transaction.transactionRefunds.length > 0) return { status: "FAILED" };
    const status = String(transaction.status || transaction.transactionStatus || "").toUpperCase();
    if (["PAID", "COMPLETED"].includes(status)) {
      // A PAID card transaction can carry the charged amount in toPay; a fully
      // discounted/zero issuance carries 0. Anything else is not this order.
      if (!Number.isSafeInteger(transaction.toPay)
        || (transaction.toPay !== amountMinor && (requireCausalPayment || transaction.toPay !== 0))) {
        throw providerError("RESIDENCY_PAYMENT_AMOUNT_MISMATCH");
      }
      if (!iso(transaction.paymentDate)) return { status: "UNKNOWN" };
      return { status: "PAID", providerTransactionId, amountMinor, paymentUrl: null, paidAt: isoMillis(transaction.paymentDate) };
    }
    if (["UNPAID", "WAITING", "PENDING", "CREATED"].includes(status)) {
      if (transaction.toPay !== amountMinor) throw providerError("RESIDENCY_PAYMENT_AMOUNT_MISMATCH");
      return { status: "PENDING", providerTransactionId, amountMinor,
        paymentUrl: httpsUrl(transaction.cardPaymentInfo?.paymentUrl) || null,
        expiresAt: iso(transaction.paymentDueDate) ? isoMillis(transaction.paymentDueDate) : null };
    }
    if (["CANCELLED", "CANCELED", "FAILED", "DECLINED"].includes(status)) {
      return requireCausalPayment ? { status: "FAILED", providerTransactionId, amountMinor } : { status: "FAILED" };
    }
    if (["REFUND", "REFUNDED"].includes(status)) return { status: "FAILED" };
    return { status: "UNKNOWN" };
  }

  async function findInstance({ productId, providerTransactionId, paidAt, requireCausalBinding = false }) {
    if (requireCausalBinding && (!text(providerTransactionId, 128) || !iso(paidAt))) return null;
    const holder = await profile();
    const rows = [];
    let total = null;
    for (let page = 0; page < 5; page += 1) {
      const read = await requestJson(fetchImpl,
        c.vivaBaseUrl + "/end-user/api/v1/" + encodeURIComponent(c.tenantKey)
          + "/subscriptions?includeFinished=true&size=200&page=" + page,
        { method: "GET", headers: { Accept: "application/json", Authorization: "Bearer " + actorToken } }, c);
      const body = unwrap(read);
      const pageRows = Array.isArray(body) ? body : Array.isArray(body?.subscriptions) ? body.subscriptions
        : Array.isArray(body?.items) ? body.items : null;
      if (!pageRows) throw providerError("RESIDENCY_SUBSCRIPTIONS_INVALID");
      if (body && !Array.isArray(body) && Number.isInteger(body.total)) total = body.total;
      rows.push(...pageRows);
      if (rows.length > 2000) throw providerError("RESIDENCY_SUBSCRIPTIONS_PARTIAL");
      if (pageRows.length < 200) break;
      if (page === 4 && pageRows.length === 200) throw providerError("RESIDENCY_SUBSCRIPTIONS_PARTIAL");
    }
    if (total !== null && rows.length !== total) throw providerError("RESIDENCY_SUBSCRIPTIONS_PARTIAL");
    const seen = new Set();
    const matches = [];
    let linked = 0;
    for (const row of rows) {
      if (!row || typeof row !== "object") throw providerError("RESIDENCY_SUBSCRIPTIONS_INVALID");
      const id = row.subscriptionId ?? row.clientSubscriptionId ?? row.id;
      if (!text(id, 128)) throw providerError("RESIDENCY_SUBSCRIPTIONS_INVALID");
      if (seen.has(id)) throw providerError("RESIDENCY_SUBSCRIPTIONS_INVALID");
      seen.add(id);
      const rowProduct = row.productId ?? row.product?.id;
      const rowClient = row.clientId ?? row.client?.id ?? row.clientSubscription?.clientId;
      if (requireCausalBinding) {
        const clients = [row.clientId, row.client?.id, row.client?.uuid, row.client?.clientId, row.clientSubscription?.clientId]
          .filter(value => value != null);
        if (rowProduct === productId && !clients.every(id => id === holder.clientId)) {
          throw providerError("RESIDENCY_SUBSCRIPTION_OWNERSHIP_CONFLICT", 403);
        }
        const bindings = [row.transactionId, row.transactionUuid, row.transaction?.id, row.transaction?.uuid]
          .filter(value => value != null);
        if (!bindings.includes(providerTransactionId)) continue;
        const products = [row.productId, row.subscriptionProductId, row.product?.id, row.product?.uuid]
          .filter(value => value != null);
        const ids = [row.subscriptionId, row.clientSubscriptionId, row.id, row.uuid].filter(value => value != null);
        if (rowProduct !== productId || !products.every(value => value === productId)
          || !ids.every(value => value === id) || !bindings.every(value => value === providerTransactionId) || ++linked > 1) {
          throw providerError("RESIDENCY_SUBSCRIPTION_BINDING_CONFLICT");
        }
      }
      if (rowProduct !== productId) continue;
      // Only the authenticated owned list, an exact transaction match and
      // the actor-bound CUP proof allow a missing optional client alias.
      if (rowClient !== holder.clientId && (!requireCausalBinding || rowClient != null)) {
        throw providerError("RESIDENCY_SUBSCRIPTION_OWNERSHIP_CONFLICT", 403);
      }
      if (requireCausalBinding && [row.subscriptionStatus, row.state].some(v => v != null && v !== row.status)) {
        throw providerError("RESIDENCY_SUBSCRIPTION_BINDING_CONFLICT");
      }
      const state = String(row.status || "").toUpperCase();
      if (!["NEW", "ACTIVE", "HOLD", "FROZEN", "FINISHED", "EXPIRED"].includes(state)) throw providerError("RESIDENCY_SUBSCRIPTIONS_INVALID");
      const frozen = row.holdUntil && iso(row.holdUntil) && Date.parse(row.holdUntil) > now().getTime();
      if (state !== "ACTIVE" && state !== "NEW") continue;
      if (frozen) continue;
      // Viva NEW may have a zone-less purchaseDate. The financial window
      // starts at the linked transaction's paymentDate, as it does in CUP.
      const purchasedAt = requireCausalBinding ? isoMillis(paidAt) : iso(row.purchaseDate) ? isoMillis(row.purchaseDate)
        : iso(row.activationDate) ? isoMillis(row.activationDate) : null;
      if (!purchasedAt) throw providerError("RESIDENCY_SUBSCRIPTIONS_INVALID");
      matches.push({ clientSubscriptionId: id, purchasedAt });
    }
    if (matches.length === 0) return null;
    matches.sort((left, right) => Date.parse(right.purchasedAt) - Date.parse(left.purchasedAt));
    const newest = matches[0];
    if (providerTransactionId && paidAt && Date.parse(newest.purchasedAt) + 5 * 60 * 1000 < Date.parse(paidAt)) {
      throw providerError("RESIDENCY_SUBSCRIPTION_STALE");
    }
    return newest;
  }

  async function cupContext({ clientSubscriptionId, refresh, allowNotActive = false, includeEvidence = false }) {
    const body = await requestJson(fetchImpl,
      c.cupBaseUrl + "/internal/subscriptions/" + (refresh ? "residency-booking-refresh" : "residency-booking-context"),
      { method: "POST", headers: {
        Accept: "application/json", "Content-Type": "application/json",
        Authorization: "Bearer " + actorToken,
        "X-Subscriptions-Integration-Token": c.cupIntegrationToken,
      }, body: JSON.stringify({ clientSubscriptionId }) }, c);
    if (body?.providerProductId !== c.productId) throw providerError("RESIDENCY_EVIDENCE_PRODUCT_MISMATCH");
    const context = body?.context;
    if (!context || typeof context !== "object") throw providerError("RESIDENCY_EVIDENCE_INVALID");
    const instance = context.instance;
    // A read-only context is also evidence when it explicitly says that no active
    // instance exists. A malformed instance is still an error: it cannot be
    // interpreted as "not applied".
    if (instance === undefined || instance === null) {
      if (allowNotActive) {
        return { state: "NOT_ACTIVE",
          observedAt: iso(body.observedAt) ? isoMillis(body.observedAt) : now().toISOString() };
      }
      throw providerError("RESIDENCY_EVIDENCE_INVALID");
    }
    if (typeof instance !== "object" || Array.isArray(instance)
      || typeof instance.state !== "string" || instance.state.length === 0) {
      throw providerError("RESIDENCY_EVIDENCE_INVALID");
    }
    if (instance.state !== "ACTIVE") {
      if (allowNotActive) {
        return { state: "NOT_ACTIVE",
          observedAt: iso(body.observedAt) ? isoMillis(body.observedAt) : now().toISOString() };
      }
      throw providerError("RESIDENCY_EVIDENCE_INVALID");
    }
    if (!iso(instance.activeFrom) || !iso(instance.activeTo)
      || Date.parse(instance.activeTo) <= Date.parse(instance.activeFrom)) {
      throw providerError("RESIDENCY_EVIDENCE_INVALID");
    }
    return { state: "ACTIVE", validFrom: isoMillis(instance.activeFrom), validUntil: isoMillis(instance.activeTo),
      source: "CUP_RESIDENCY_POLICY", observedAt: iso(body.observedAt) ? isoMillis(body.observedAt) : now().toISOString(),
      ...(includeEvidence ? { quoteEvidence: body } : {}) };
  }

  // The existing public-payment worker owns issuance. C06 only reads its
  // transaction-bound proof. validUntil is the proof TTL, activeTo is the term.
  async function readPaidRight({ clientSubscriptionId, providerTransactionId, paidAt }) {
    if (!text(clientSubscriptionId, 128) || !text(providerTransactionId, 128) || !iso(paidAt)) {
      throw providerError("RESIDENCY_EVIDENCE_INVALID");
    }
    const proof = await requestJson(fetchImpl, c.cupBaseUrl + "/internal/subscriptions/residency-activation-readback",
      { method: "POST", headers: {
        Accept: "application/json", "Content-Type": "application/json", Authorization: "Bearer " + actorToken,
        "X-Subscriptions-Integration-Token": c.cupIntegrationToken,
      }, body: JSON.stringify({ clientSubscriptionId, providerTransactionId }) }, c);
    const at = now().getTime();
    if (proof?.state !== "ACTIVE" || proof.clientSubscriptionId !== clientSubscriptionId
      || proof.providerTransactionId !== providerTransactionId
      || ![proof.activeFrom, proof.activeTo, proof.observedAt, proof.validUntil].every(iso)
      || Date.parse(proof.activeFrom) !== Date.parse(paidAt)
      || Date.parse(proof.activeTo) !== Date.parse(paidAt) + 30 * 86400000
      || Date.parse(proof.observedAt) < Date.parse(paidAt) || Date.parse(proof.observedAt) > at
      || Date.parse(proof.validUntil) <= at || Date.parse(proof.validUntil) > Date.parse(proof.activeTo)
      || Date.parse(proof.validUntil) - Date.parse(proof.observedAt) > 30000) {
      throw providerError("RESIDENCY_EVIDENCE_INVALID");
    }
    return { state: "ACTIVE", validFrom: isoMillis(proof.activeFrom), validUntil: isoMillis(proof.activeTo),
      observedAt: isoMillis(proof.observedAt), proofExpiresAt: isoMillis(proof.validUntil), source: "CUP_RESIDENCY_POLICY" };
  }

  async function activate({ clientSubscriptionId }) {
    try {
      return await cupContext({ clientSubscriptionId, refresh: true });
    } catch (error) {
      if (error?.upstreamStatus === 403 || error?.upstreamStatus === 409) {
        return { state: "REJECTED", reason: typeof error.code === "string" ? error.code : "ACTIVATION_REJECTED" };
      }
      throw error;
    }
  }

  /** Read-only CUP context used to finalize a stale IN_FLIGHT claim without a second refresh. */
  async function readContext({ clientSubscriptionId }) {
    return cupContext({ clientSubscriptionId, refresh: false, allowNotActive: true });
  }

  async function statusRead() {
    try {
      const holder = c.readOnlyPreview ? await profile() : null;
      const clientSubscriptionId = c.readOnlyPreview
        ? await findPreviewOwnedInstance({ adminRead: previewAdminReader(), clientId: holder.clientId, productId: c.productId })
        : (await findInstance({ productId: c.productId }))?.clientSubscriptionId;
      if (!clientSubscriptionId) return { state: "NONE", source: "VIVA_OWNED_SUBSCRIPTIONS", observedAt: now().toISOString() };
      return await cupContext({ clientSubscriptionId, refresh: false });
    } catch (error) {
      // Any failure after a partial/absent read is UNAVAILABLE, never absence. A 404
      // from the provider proves nothing about this user's residency.
      return { state: "UNAVAILABLE", source: "VIVA_CUP", reason: typeof error?.code === "string" ? error.code : "SOURCE_UNAVAILABLE" };
    }
  }

  async function discountsQuote({ baseAmountMinor }) {
    // No residency price discount is published today. The confirmed total is the exact
    // product price; the CUP publication remains the only authority for future lines.
    return { discountLines: [], totalMinor: baseAmountMinor };
  }

  return {
    catalog: { read: catalogRead },
    targets: { ...(typeof readGames === "function" ? { resolveGameJoin } : {}), ...(config.createOriginalTarget === true ? { resolveGameCreate } : {}), ...(typeof readTournament === "function" ? { resolveTournament } : {}), resolveTraining, readGroupBooking, readGroupCheckoutPayment, readGroupTargetAvailability, async owns(providerClientId) { return (await profile()).clientId === providerClientId; } },
    payments: { create: createPayment, read: readPayment },
    activation: { findInstance, activate, readPaidRight, read: readContext, readForGroupQuote({ clientSubscriptionId }) {
      return cupContext({ clientSubscriptionId, refresh: false, includeEvidence: true });
    } },
    discounts: { quote: discountsQuote },
    status: { read: statusRead },
    external: {
      async list({ sinceIso, untilIso }) {
        const holder = await profile();
        if (c.readOnlyPreview) {
          return listPreviewTransactions({ adminRead: previewAdminReader(), clientId: holder.clientId,
            productId: c.productId, sinceIso, untilIso, now });
        }
        return listClientTransactions({ fetchImpl, config: c, getAdminToken, now, clientId: holder.clientId, productId: c.productId, sinceIso, untilIso });
      },
    },
    // Test/ops introspection only.
    _config: c,
    _stable: stable,
  };
}
