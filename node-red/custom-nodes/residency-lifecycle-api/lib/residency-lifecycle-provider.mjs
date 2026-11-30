// Viva + CUP adapters for the LK1 residency lifecycle.
//
// Reads that must be authoritative use the server Viva Admin credential; the purchase
// requires an explicitly bound sales writer. CUP remains the
// residency evidence owner: an order becomes ACTIVE only from the CUP verified context.
// No tariff, discount or entitlement is computed here.

import { RESIDENCY_PRODUCT_ID } from "./residency-lifecycle.mjs";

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
    workerToken: config.workerToken,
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

function withOutcome(error, outcome) {
  const resolved = error instanceof Error ? error : providerError(String(error?.code || "RESIDENCY_UPSTREAM_UNAVAILABLE"));
  resolved.outcome = outcome;
  return resolved;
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

function validateProduct(body, productId, readOnlyPreview) {
  const product = unwrap(body);
  if (!product || product.id !== productId) throw providerError("RESIDENCY_PRODUCT_MISMATCH");
  const price = product.discountPrice ?? product.cost;
  const typeIds = Array.isArray(product.availableTypes) ? product.availableTypes.map((type) => type?.id) : [];
  const previousScope = product.hasDirectionLimitation === false && typeIds.length === 1 && typeIds[0] === 2572;
  const residentDayScope = productId === RESIDENCY_PRODUCT_ID && product.hasDirectionLimitation === true
    && Array.isArray(product.availableDirections) && product.availableDirections.length === 1
    && product.availableDirections[0]?.id === 7291
    && typeIds.length === 2 && typeIds.includes(2572) && typeIds.includes(839);
  const scopeMatches = residentDayScope || (readOnlyPreview && previousScope);
  if (!Number.isSafeInteger(product.cost) || product.cost <= 0 || !Number.isSafeInteger(price) || price <= 0 || price > product.cost
    || (residentDayScope && (product.cost !== 79000 || price !== 79000))
    || product.validityDays !== 30 || product.visits !== 30 || product.activationDays !== 0
    || product.type !== "GROUP" || product.variant !== "BY_VISITS" || product.appliesTo !== "BOOKING"
    || product.hasStudioLimitation !== false
    || product.hasDayLimitation !== false || product.hasTimeRangeLimitation !== false || product.hasDayTimeLimitation !== false
    || product.hasTypeLimitation !== true || !scopeMatches) {
    throw providerError("RESIDENCY_PRODUCT_TERMS_MISMATCH");
  }
  return { productId, title: text(product.title, 160) ? product.title : "Резидентство ПадлхАБ", priceMinor: price,
    termDays: product.validityDays, currency: "RUB" };
}

function validateProfile(body) {
  const profile = unwrap(body);
  const rawPhone = profile?.phone;
  const phone = typeof rawPhone === "string" && /^7[0-9]{10}$/.test(rawPhone)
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
async function findAdminOwnedInstance({ adminRead, clientId, productId, providerTransactionId }) {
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
    if (row.status === "ACTIVE" || row.status === "NEW") {
      if (providerTransactionId !== undefined) {
        const transaction = uniquePreviewId([row.transactionId, row.transactionUuid, row.transaction?.id, row.transaction?.uuid],
          "RESIDENCY_SUBSCRIPTION_TRANSACTION_UNVERIFIED");
        if (transaction !== providerTransactionId) continue;
      }
      matches.push(instance);
    } else if (!["HOLD", "FROZEN", "FINISHED", "EXPIRED", "REFUNDED", "NO_VISITS"].includes(row.status)) {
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
  salesWriter,
  workerClientId,
  now = () => new Date(),
}) {
  if (typeof fetchImpl !== "function") throw new Error("RESIDENCY_FETCH_REQUIRED");
  const worker = workerClientId != null;
  if (worker ? actorToken != null || !uuid(workerClientId) : !text(actorToken, 8192)) {
    throw new Error("RESIDENCY_PROVIDER_IDENTITY_REQUIRED");
  }
  if (typeof getAdminToken !== "function") throw new Error("RESIDENCY_ADMIN_TOKEN_REQUIRED");
  const c = assertConfig(config);
  if (worker && (!text(c.workerToken, 256) || c.workerToken.length < 32 || /\s/.test(c.workerToken))) {
    throw new Error("RESIDENCY_WORKER_TOKEN_REQUIRED");
  }
  let profilePromise = null;
  const profile = () => worker ? Promise.resolve({ clientId: workerClientId }) : (profilePromise ||= requestJson(fetchImpl,
    c.vivaBaseUrl + "/end-user/api/v1/" + encodeURIComponent(c.tenantKey) + "/profile",
    { method: "GET", headers: { Accept: "application/json", Authorization: "Bearer " + actorToken } }, c)
    .then((body) => validateProfile(body)));

  function adminReader() {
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

  async function catalogRead() {
    if (worker) throw providerError("RESIDENCY_WORKER_READ_FORBIDDEN", 403);
    const body = await requestJson(fetchImpl,
      c.vivaBaseUrl + "/end-user/api/v1/" + encodeURIComponent(c.tenantKey) + "/products/subscriptions/" + encodeURIComponent(c.productId),
      { method: "GET", headers: { Accept: "application/json", Authorization: "Bearer " + actorToken } }, c);
    const product = validateProduct(body, c.productId, c.readOnlyPreview);
    return { ...product, benefits: [], renewalEligible: false, checkedAt: now().toISOString() };
  }

  async function createPayment({ orderId, amountMinor, successUrl, failUrl }) {
    if (worker || c.readOnlyPreview || typeof salesWriter !== "function") {
      throw withOutcome(providerError("RESIDENCY_ORDERS_DISABLED"), "REJECTED");
    }
    if (!uuid(orderId) || amountMinor !== 79000) {
      throw withOutcome(providerError("RESIDENCY_SALE_INVALID", 400), "REJECTED");
    }
    const returnSuccess = httpsUrl(successUrl || c.successUrl);
    const returnFail = httpsUrl(failUrl || c.failUrl);
    if (!returnSuccess || !returnFail) throw withOutcome(providerError("RESIDENCY_RETURN_TARGET_INVALID", 400), "REJECTED");
    let holder;
    try {
      holder = await profile();
    } catch (error) {
      throw withOutcome(error, "REJECTED");
    }
    let response;
    try {
      response = unwrap(await salesWriter({
        tenantId: c.tenantKey, orderId, clientId: holder.clientId,
        productId: c.productId, amountMinor, currency: "RUB",
        successUrl: returnSuccess, failUrl: returnFail,
      }));
    } catch (error) {
      throw withOutcome(error, error?.outcome === "REJECTED" ? "REJECTED" : "UNKNOWN");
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
        if (!uuid(transactionId) || (toPay !== null && toPay !== 0 && toPay !== amountMinor)) {
          throw providerError("RESIDENCY_PAYMENT_INVALID");
        }
        const verified = await readPayment({ amountMinor, providerTransactionId: transactionId });
        if (verified?.status !== "PAID") throw providerError("RESIDENCY_PAYMENT_INVALID");
        return verified;
      }
      const paymentUrl = httpsUrl(response.paymentUrl);
      if (!uuid(transactionId) || !paymentUrl || toPay !== amountMinor) throw providerError("RESIDENCY_PAYMENT_INVALID");
      const due = iso(response.paymentDueDate) ? isoMillis(response.paymentDueDate) : null;
      return { status: "PENDING", providerTransactionId: transactionId, paymentUrl, amountMinor,
        expiresAt: due || new Date(now().getTime() + c.paymentTtlMs).toISOString() };
    } catch (error) {
      return { status: "UNCONFIRMED", providerTransactionId: transactionId, amountMinor, paymentUrl: null,
        reason: text(error?.code, 64) ? error.code : "RESIDENCY_PAYMENT_INVALID" };
    }
  }

  async function readPayment({ amountMinor, providerTransactionId }) {
    if (!text(providerTransactionId, 128)) return { status: "UNKNOWN" };
    const adminToken = getAdminToken();
    if (!text(adminToken, 8192)) throw providerError("RESIDENCY_ADMIN_TOKEN_UNAVAILABLE");
    const transaction = unwrap(await requestJson(fetchImpl,
      c.vivaBaseUrl + "/api/v1/transactions/" + encodeURIComponent(providerTransactionId),
      { method: "GET", headers: { Accept: "application/json", Authorization: "Bearer " + adminToken } }, c));
    if (!transaction || transaction.id !== providerTransactionId) throw providerError("RESIDENCY_PAYMENT_INVALID");
    const holder = await profile();
    if (transaction.client?.id !== holder.clientId) throw providerError("RESIDENCY_PAYMENT_OWNERSHIP_MISMATCH", 403);
    if (!Array.isArray(transaction.products) || transaction.products.length !== 1
      || transaction.products[0]?.id !== c.productId || transaction.products[0]?.type !== "SUBSCRIPTION"
      || transaction.products[0]?.count !== 1) throw providerError("RESIDENCY_PAYMENT_PRODUCT_MISMATCH");
    if (Number.isInteger(transaction.refundSum) && transaction.refundSum > 0) return { status: "FAILED" };
    if (Array.isArray(transaction.transactionRefunds) && transaction.transactionRefunds.length > 0) return { status: "FAILED" };
    const status = String(transaction.status || transaction.transactionStatus || "").toUpperCase();
    if (["PAID", "COMPLETED"].includes(status)) {
      const line = transaction.products[0];
      if (transaction.toPay !== amountMinor || amountMinor !== 79000) {
        throw providerError("RESIDENCY_PAYMENT_AMOUNT_MISMATCH");
      }
      if (worker && (status !== "PAID" || transaction.sum !== amountMinor || transaction.discount !== 0
        || line.cost !== amountMinor || line.discount !== 0 || transaction.paymentMethod === "NO_PAYMENT"
        || [transaction, line].some(row => row.refunded === true || row.refundedAt
          || (row.refundStatus != null && row.refundStatus !== "NONE"))
        || (transaction.refundSum != null && transaction.refundSum !== 0)
        || (transaction.transactionRefunds != null && !Array.isArray(transaction.transactionRefunds)))) {
        throw providerError("RESIDENCY_PAYMENT_INVALID");
      }
      if (!iso(transaction.paymentDate) || (worker && Date.parse(transaction.paymentDate) > now().getTime())) {
        return { status: "UNKNOWN" };
      }
      return { status: "PAID", providerTransactionId, amountMinor, paymentUrl: null, paidAt: isoMillis(transaction.paymentDate) };
    }
    if (["UNPAID", "WAITING", "PENDING", "CREATED"].includes(status)) {
      if (transaction.toPay !== amountMinor) throw providerError("RESIDENCY_PAYMENT_AMOUNT_MISMATCH");
      return { status: "PENDING", providerTransactionId, amountMinor,
        paymentUrl: httpsUrl(transaction.cardPaymentInfo?.paymentUrl) || null,
        expiresAt: iso(transaction.paymentDueDate) ? isoMillis(transaction.paymentDueDate) : null };
    }
    if (["REFUND", "REFUNDED", "CANCELLED", "CANCELED", "FAILED", "DECLINED"].includes(status)) return { status: "FAILED" };
    return { status: "UNKNOWN" };
  }

  async function findInstance({ productId, providerTransactionId, paidAt }) {
    if (providerTransactionId !== undefined) {
      if (!uuid(providerTransactionId) || !iso(paidAt) || productId !== c.productId) return null;
      const holder = await profile();
      const clientSubscriptionId = await findAdminOwnedInstance({
        adminRead: adminReader(), clientId: holder.clientId, productId,
        providerTransactionId: providerTransactionId.toLowerCase(),
      });
      return clientSubscriptionId ? { clientSubscriptionId, purchasedAt: isoMillis(paidAt) } : null;
    }
    if (worker) return null;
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
    for (const row of rows) {
      if (!row || typeof row !== "object") throw providerError("RESIDENCY_SUBSCRIPTIONS_INVALID");
      const id = row.subscriptionId ?? row.clientSubscriptionId ?? row.id;
      if (!text(id, 128)) throw providerError("RESIDENCY_SUBSCRIPTIONS_INVALID");
      if (seen.has(id)) throw providerError("RESIDENCY_SUBSCRIPTIONS_INVALID");
      seen.add(id);
      const rowProduct = row.productId ?? row.product?.id;
      const rowClient = row.clientId ?? row.client?.id ?? row.clientSubscription?.clientId;
      if (rowProduct !== productId) continue;
      if (rowClient !== holder.clientId) throw providerError("RESIDENCY_SUBSCRIPTION_OWNERSHIP_CONFLICT", 403);
      const state = String(row.status || "").toUpperCase();
      if (!["NEW", "ACTIVE", "HOLD", "FROZEN", "FINISHED", "EXPIRED"].includes(state)) throw providerError("RESIDENCY_SUBSCRIPTIONS_INVALID");
      const frozen = row.holdUntil && iso(row.holdUntil) && Date.parse(row.holdUntil) > now().getTime();
      if (state !== "ACTIVE" && state !== "NEW") continue;
      if (frozen) continue;
      const purchasedAt = iso(row.purchaseDate) ? isoMillis(row.purchaseDate) : iso(row.activationDate) ? isoMillis(row.activationDate) : null;
      if (!purchasedAt) continue;
      matches.push({ clientSubscriptionId: id, purchasedAt });
    }
    if (matches.length === 0) return null;
    matches.sort((left, right) => Date.parse(right.purchasedAt) - Date.parse(left.purchasedAt));
    return matches[0];
  }

  function cupRequest(route, payload) {
    const headers = worker
      ? { "X-Residency-Worker-Token": c.workerToken }
      : { Authorization: "Bearer " + actorToken, "X-Subscriptions-Integration-Token": c.cupIntegrationToken };
    return requestJson(fetchImpl, c.cupBaseUrl + "/internal/subscriptions/" + route,
      { method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json", ...headers },
        body: JSON.stringify(payload) }, c);
  }

  async function cupContext(clientSubscriptionId) {
    const body = await cupRequest("residency-booking-context", { clientSubscriptionId });
    if (body?.providerProductId !== c.productId) throw providerError("RESIDENCY_EVIDENCE_PRODUCT_MISMATCH");
    const instance = body?.context?.instance;
    if (!instance || typeof instance !== "object" || Array.isArray(instance) || instance.state !== "ACTIVE") {
      throw providerError("RESIDENCY_EVIDENCE_INVALID");
    }
    if (!iso(instance.activeFrom) || !iso(instance.activeTo)
      || Date.parse(instance.activeTo) <= Date.parse(instance.activeFrom)) {
      throw providerError("RESIDENCY_EVIDENCE_INVALID");
    }
    return { state: "ACTIVE", validFrom: isoMillis(instance.activeFrom), validUntil: isoMillis(instance.activeTo),
      source: "CUP_RESIDENCY_POLICY", observedAt: iso(body.observedAt) ? isoMillis(body.observedAt) : now().toISOString() };
  }

  async function activate(command) {
    try {
      return await requestActivationProof(worker ? "residency-worker-activate" : "residency-activate-paid-order", command);
    } catch (error) {
      if (error?.upstreamStatus === 403 || error?.upstreamStatus === 409) {
        return { state: "REJECTED", reason: typeof error.code === "string" ? error.code : "ACTIVATION_REJECTED" };
      }
      throw error;
    }
  }

  async function requestActivationProof(route, { clientSubscriptionId, providerTransactionId }) {
    if (!text(clientSubscriptionId, 128) || !text(providerTransactionId, 128)) {
      throw providerError("RESIDENCY_EVIDENCE_INVALID");
    }
    const proof = await cupRequest(route, { clientSubscriptionId, providerTransactionId,
      ...(worker ? { providerClientId: workerClientId } : {}),
    });
    if (proof?.state !== "ACTIVE" || proof.clientSubscriptionId !== clientSubscriptionId
        || proof.providerTransactionId !== providerTransactionId) {
      throw providerError("RESIDENCY_EVIDENCE_INVALID");
    }
    const { activeFrom, activeTo, observedAt, validUntil } = proof;
    const times = [activeFrom, activeTo, observedAt, validUntil].map((stamp) =>
      typeof stamp === "string" && isoMillis(stamp) === stamp ? Date.parse(stamp) : NaN);
    const [from, to, observed, until] = times;
    const current = now().getTime();
    const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
    if (!times.every(Number.isFinite) || ![thirtyDaysMs, thirtyDaysMs - 1].includes(to - from)
        || from > observed || from > current || observed > current + 5000
        || until <= current || until <= observed || until > observed + 30000 || until > to) {
      throw providerError("RESIDENCY_EVIDENCE_INVALID");
    }
    return { state: "ACTIVE", validFrom: activeFrom, validUntil: activeTo, observedAt, source: "CUP_RESIDENCY_POLICY" };
  }

  /** Confirm the previously dispatched activation for this paid order without refreshing. */
  function readActivation(command) {
    return requestActivationProof(worker ? "residency-worker-readback" : "residency-activation-readback", command);
  }

  async function statusRead() {
    if (worker) throw providerError("RESIDENCY_WORKER_READ_FORBIDDEN", 403);
    try {
      const holder = c.readOnlyPreview ? await profile() : null;
      const clientSubscriptionId = c.readOnlyPreview
        ? await findAdminOwnedInstance({ adminRead: adminReader(), clientId: holder.clientId, productId: c.productId })
        : (await findInstance({ productId: c.productId }))?.clientSubscriptionId;
      if (!clientSubscriptionId) return { state: "NONE", source: "VIVA_OWNED_SUBSCRIPTIONS", observedAt: now().toISOString() };
      return await cupContext(clientSubscriptionId);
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
    identity: { resolve: async () => (await profile()).clientId },
    payments: { create: createPayment, read: readPayment },
    activation: { findInstance, activate, read: readActivation },
    discounts: { quote: discountsQuote },
    status: { read: statusRead },
    external: {
      async list({ sinceIso, untilIso }) {
        const holder = await profile();
        if (c.readOnlyPreview || worker) {
          return listPreviewTransactions({ adminRead: adminReader(), clientId: holder.clientId,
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
