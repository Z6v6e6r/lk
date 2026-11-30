// Server-owned contract for the separate RA Boost commercial checkout.
// The browser never supplies the product, price, actor identity or return URLs.
const raBoostPrefix = '/lk/subscriptions/ra-boost';
const raBoostTenant = 'iSkq6G';
const raBoostViva = 'https://api.vivacrm.ru';
const raBoostPayOrigin = 'https://pay.vivacrm.ru';
const raBoostPageOrigin = 'https://padlhub.ru';
const raBoostKind = 'RA_BOOST_CHECKOUT_V1';
const raBoostProductId = 'aa5f492e-17d1-4f02-be28-16dad1660f84';
const raBoostAmountMinor = 880000;
const raBoostDurationDays = 7;
const raBoostUser = '/end-user/api/v1/' + raBoostTenant;
const raBoostAdmin = '/api/v1';
const raBoostBearer = /^Bearer [A-Za-z0-9._~+/=-]{8,8192}$/;
const raBoostKey = /^[A-Za-z0-9._:-]{8,200}$/;
const raBoostUuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const raBoostObj = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const raBoostKeys = (value, keys) => raBoostObj(value)
  && Object.keys(value).sort().join(',') === keys.split(',').sort().join(',');
const raBoostText = (value, max = 512) => typeof value === 'string' && value.length > 0
  && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value) ? value : null;
const raBoostEnv = (name) => {
  try {
    if (env && typeof env.get === 'function') return env.get(name);
    return env && typeof env === 'object' ? env[name] : undefined;
  } catch { return undefined; }
};
const raBoostGlobal = (name) => {
  try { return global.get(name); } catch { return null; }
};
const raBoostSha256 = (value) => nodeCrypto.createHash('sha256').update(value).digest('hex');
const raBoostCanonical = (value) => {
  if (Array.isArray(value)) return value.map(raBoostCanonical);
  if (raBoostObj(value)) return Object.fromEntries(Object.keys(value).sort().map((key) => [key, raBoostCanonical(value[key])]));
  return value;
};
/** The terms digest binds every policy field except the digest itself. */
const raBoostPolicyDigest = (terms) => {
  const rest = Object.fromEntries(Object.entries(terms).filter(([key]) => key !== 'publicationDigest'));
  return 'sha256:' + raBoostSha256(JSON.stringify(raBoostCanonical(rest)));
};
const raBoostInstant = (value) => typeof value === 'string'
  && /T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? Date.parse(value) : NaN;
const raBoostExact = (values) => {
  const items = values.filter((value) => value !== null && value !== undefined);
  return items.length && items.every((value) => typeof value === 'string' && value === items[0]) ? items[0] : null;
};
const raBoostUuidValue = (values) => {
  const value = raBoostExact(values);
  return value && raBoostUuid.test(value) ? value : null;
};
const raBoostProviderId = (values) => {
  const value = raBoostExact(values);
  return value && /^[A-Za-z0-9][A-Za-z0-9._:-]{2,199}$/.test(value) ? value : null;
};
const raBoostPhone = (values) => {
  const items = values.filter((value) => value !== null && value !== undefined);
  const normalized = items.map((value) => {
    if (typeof value !== 'string') return null;
    let digits = value.replace(/\D/g, '');
    if (digits.length === 10) digits = '7' + digits;
    if (digits.length === 11 && digits[0] === '8') digits = '7' + digits.slice(1);
    return /^7\d{10}$/.test(digits) ? digits : null;
  });
  return normalized.length && normalized[0] && normalized.every((value) => value === normalized[0])
    ? normalized[0] : null;
};
const raBoostReturnUrl = (value) => {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new nodeUrl.URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port
      && !url.search && !url.hash && url.origin === raBoostPageOrigin
      && ['/lk-test', '/lk'].includes(url.pathname) ? url.href : null;
  } catch { return null; }
};
const raBoostEnabled = () => raBoostEnv('LK1_RA_BOOST_CHECKOUT_ENABLED') === 'true';
const raBoostNewOrdersEnabled = () => raBoostEnv('LK1_RA_BOOST_CHECKOUT_NEW_ORDERS_ENABLED') === 'true';
const raBoostConfig = () => {
  if (!raBoostEnabled()) return null;
  const raw = raBoostEnv('LK1_RA_BOOST_CHECKOUT_TERMS');
  if (typeof raw !== 'string' || !raw || raw.length > 20000) return null;
  let terms;
  try { terms = readPilotRaBoostPolicy(raw, raBoostTenant, Date.now()); } catch { return null; }
  if (!terms || terms.productId !== raBoostProductId || terms.productAmountMinor !== raBoostAmountMinor
    || terms.durationDays !== raBoostDurationDays || terms.publicationDigest !== raBoostPolicyDigest(terms)) return null;
  const returnUrl = raBoostReturnUrl(raBoostEnv('LK1_RA_BOOST_CHECKOUT_RETURN_URL'));
  return returnUrl ? { terms, returnUrl } : null;
};
const raBoostServiceToken = () => {
  const token = raBoostGlobal('vivacrm_access_token');
  const expiresAt = Number(raBoostGlobal('vivacrm_token_expires_at'));
  return typeof token === 'string' && token.length >= 8 && token.length <= 16384
    && Number.isSafeInteger(expiresAt) && expiresAt > Date.now() + 30000 ? token : null;
};
const raBoostRequest = (value) => {
  if (!raBoostObj(value) || value.contractVersion !== 1) return null;
  if (value.action === 'PURCHASE' && raBoostKeys(value, 'contractVersion,action'))
    return { action: 'PURCHASE' };
  if (value.action === 'STATUS' && raBoostKeys(value, 'contractVersion,action,orderId')
    && raBoostUuid.test(value.orderId)) return { action: 'STATUS', orderId: value.orderId };
  return null;
};
const raBoostProfile = (payload) => {
  if (!raBoostObj(payload)) return null;
  const id = raBoostUuidValue([payload.id, payload.clientId]);
  const phone = raBoostPhone([payload.phone, payload.mobile, payload.phoneNumber]);
  return id && phone ? { clientId: id, phone } : null;
};
const raBoostRows = (payload) => {
  if (Array.isArray(payload)) return payload;
  if (raBoostObj(payload) && Array.isArray(payload.content)) return payload.content;
  return null;
};
const raBoostProductIds = (row) => {
  if (!raBoostObj(row)) return [];
  const values = [
    row.productId, row.subscriptionProductId, row.product?.id, row.product?.uuid,
    ...(Array.isArray(row.productIds) ? row.productIds : []),
  ].filter((value) => value !== null && value !== undefined);
  return values.every((value) => typeof value === 'string' && value === values[0]) && values.length
    ? [values[0]] : [];
};
const raBoostOwned = (row, now) => raBoostObj(row) && row.status === 'ACTIVE'
  && row.isFrozen !== true && !row.frozenUntil && !row.holdUntil && row.visitsLeft !== 0
  && Number.isFinite(raBoostInstant(row.activationDate)) && raBoostInstant(row.activationDate) <= now
  && Number.isFinite(raBoostInstant(row.expirationDate)) && raBoostInstant(row.expirationDate) > now;
const raBoostTransactionState = (transaction) => {
  const nested = transaction?.transactionStatus;
  const states = [transaction?.status, transaction?.state, transaction?.paymentStatus,
    raBoostObj(nested) ? nested.status : nested, nested?.transactionStatus].filter((value) => value !== null && value !== undefined);
  const state = states[0];
  return states.length && states.every((value) => value === state) && typeof state === 'string' ? state : null;
};
const raBoostRefunded = (transaction, line) => {
  if (!raBoostObj(transaction)) return true;
  return [transaction.refundSum, transaction.refundedAmountMinor, transaction.refundAmountMinor]
      .some((value) => value !== null && value !== undefined && value !== 0)
    || transaction.refundedAt || transaction.refundDate
    || (line && line.refunded !== null && line.refunded !== undefined && line.refunded !== false)
    || (transaction.transactionRefunds !== undefined
      && (!Array.isArray(transaction.transactionRefunds) || transaction.transactionRefunds.length > 0));
};
const raBoostTransactionMatches = (transaction, actorClientId, orderId) => {
  if (!raBoostObj(transaction)) return null;
  const line = Array.isArray(transaction.products) ? transaction.products[0] : null;
  if (raBoostUuidValue([transaction.id, transaction.uuid, transaction.transactionId]) !== orderId
    || raBoostUuidValue([transaction.clientId, transaction.client?.id, transaction.client?.uuid,
      transaction.client?.clientId]) !== actorClientId
    || !Array.isArray(transaction.products) || transaction.products.length !== 1 || !raBoostObj(line)
    || line.count !== 1 || (line.type !== null && line.type !== undefined && line.type !== 'SUBSCRIPTION')
    || raBoostUuidValue([line.id, line.uuid, line.productId, line.product?.id, transaction.productId]) !== raBoostProductId
    || transaction.sum !== line.cost
    || ![transaction.discount, line.discount].every((value) => value === null || value === undefined || value === 0)
    || transaction.toPay !== raBoostAmountMinor || line.cost !== raBoostAmountMinor
    || (transaction.currency !== null && transaction.currency !== undefined && transaction.currency !== 'RUB')) return null;
  const state = raBoostTransactionState(transaction);
  if (!state) return null;
  // Identity and amounts are verified before the state. A terminal refund or cancellation
  // closes the attempt even when refund evidence is present: the evidence explains the
  // terminal state instead of contradicting it. Refund evidence on a non-terminal
  // transaction still means the provider answer is inconsistent.
  if (['REFUND', 'REFUNDED', 'CANCELLED', 'CANCELED', 'FAILED', 'REJECTED', 'EXPIRED'].includes(state))
    return { state: 'CLOSED' };
  if (raBoostRefunded(transaction, line)) return null;
  const paidAt = raBoostInstant(transaction.paymentDate);
  if (state === 'PAID' && Number.isFinite(paidAt) && paidAt > 0 && paidAt <= Date.now()) {
    return [transaction.paidAmountMinor, transaction.amountPaidMinor]
      .every((value) => value === null || value === undefined || value === raBoostAmountMinor)
      ? { state: 'PAID', paidAt } : null;
  }
  return state === 'UNPAID' && !transaction.paymentDate ? { state: 'PENDING' } : null;
};
const raBoostInstanceLinks = (row) => [row?.transactionId, row?.transactionUuid, row?.transaction?.id,
  row?.transaction?.uuid, row?.transaction?.transactionId].filter((value) => value !== null && value !== undefined);
const raBoostInstance = (row, actorClientId, orderId, paidAt) => {
  const links = raBoostInstanceLinks(row);
  if (!raBoostObj(row) || raBoostProductIds(row)[0] !== raBoostProductId
    || [row.clientId, row.client?.id, row.client?.uuid, row.client?.clientId]
      .some((value) => value !== null && value !== undefined && value !== actorClientId)
    // An instance without a transaction alias is not evidence for this order: an unrelated
    // active instance of the same product must never be reported as this purchase.
    || !links.length || links.some((value) => value !== orderId)
    || row.isFrozen === true || row.frozenUntil || row.holdUntil || row.status !== 'ACTIVE') return null;
  const activatedAt = raBoostInstant(row.activationDate);
  const expiresAt = raBoostInstant(row.expirationDate);
  return Number.isFinite(activatedAt) && Number.isFinite(expiresAt)
    && activatedAt >= paidAt && expiresAt > activatedAt && expiresAt > Date.now()
    ? { activatedAt, expiresAt } : null;
};
const raBoostHeaders = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'Access-Control-Allow-Origin': raBoostPageOrigin,
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Idempotency-Key, X-Correlation-ID',
  Vary: 'Origin',
};
const raBoostReply = (msg, status, body) => {
  const request = msg.req && raBoostObj(msg.req) ? msg.req : null;
  const headers = request && raBoostObj(request.headers) ? request.headers : {};
  const correlation = raBoostText(headers['x-correlation-id'], 128) || nodeCrypto.randomUUID();
  for (const key of Object.keys(msg)) {
    if (!['_msgid', 'req', 'res'].includes(key)) delete msg[key];
  }
  if (request) {
    request.body = undefined;
    for (const key of Object.keys(request.headers || {})) {
      if (/authorization|token|delegation|cookie|idempotency/i.test(key)) delete request.headers[key];
    }
  }
  msg.statusCode = status;
  msg.headers = { ...raBoostHeaders, 'X-Correlation-ID': correlation };
  msg.payload = body;
  return msg;
};
