// Ports: Viva HTTP, Mongo find, Mongo updateOne, Mongo insertOne, private HTTP response.
// One document per tenant+client+product is the purchase lock. It is independent of
// the idempotency key and survives Node-RED restarts.
const op = msg._raBoost;
const out = (port, value = msg) => Array.from({ length: 5 }, (_, index) => (index === port ? value : null));
const reply = (status, body) => out(4, raBoostReply(msg, status, body));
const unavailable = () => reply(503, { code: 'RA_BOOST_CHECKOUT_UNAVAILABLE' });
const conflict = (code) => reply(409, { code });
const duplicate = () => msg.error && (msg.error.code === 11000 || msg.error.code === 11001
  || /E11000/.test(String(msg.error.message || '')));
if (duplicate()) {
  for (const key of ['url', 'method', 'headers', 'payload', 'responseUrl', 'statusCode', 'error',
    'requestTimeout', 'followRedirects', 'maxRedirects', 'limit']) delete msg[key];
  op.phase = 'lockRace';
  msg.payload = { _id: op.key };
  msg.limit = 1;
  return out(1);
}
if (!raBoostObj(op) || !raBoostEnabled()) return unavailable();
const config = raBoostConfig();
const tenant = raBoostTenant;
const actor = raBoostObj(op.actor) ? op.actor : null;
const nowIso = () => new Date().toISOString();
const lockKey = (clientId) => 'ra-boost:v1:' + raBoostSha256([tenant, clientId, raBoostProductId].join('\0'));
const keyHash = () => raBoostSha256(op.idempotencyKey || '');
const clean = () => {
  for (const key of ['url', 'method', 'headers', 'payload', 'responseUrl', 'statusCode', 'error',
    'requestTimeout', 'followRedirects', 'maxRedirects', 'limit']) delete msg[key];
};
const paymentUrl = (value) => {
  if (typeof value !== 'string' || value.length > 4096) return null;
  try {
    const url = new nodeUrl.URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port
      && url.origin === raBoostPayOrigin ? url.href : null;
  } catch { return null; }
};
const urlExact = () => !msg.error && msg.url === op.expectedUrl && msg.responseUrl === op.expectedUrl;
const readOk = () => urlExact() && msg.statusCode === 200 && raBoostObj(msg.payload);
const ack = () => msg.payload?.acknowledged === true;
const http = (phase, method, path, admin, body) => {
  const service = admin ? raBoostServiceToken() : null;
  const authorization = admin ? (service ? 'Bearer ' + service : null) : op.actorToken;
  if (!authorization || !raBoostBearer.test(authorization)) return unavailable();
  clean();
  op.phase = phase;
  op.expectedUrl = raBoostViva + path;
  msg.url = op.expectedUrl;
  msg.method = method;
  msg.headers = { Accept: 'application/json', Authorization: authorization, 'X-Correlation-ID': op.correlationId };
  if (method === 'POST') {
    msg.headers['Content-Type'] = 'application/json';
    msg.payload = body;
  }
  msg.followRedirects = false;
  msg.maxRedirects = 0;
  msg.requestTimeout = 12000;
  return out(0);
};
const find = (phase, filter, limit = 2) => {
  clean();
  op.phase = phase;
  msg.payload = filter;
  msg.limit = limit;
  return out(1);
};
const update = (phase, fromState, change, options = {}) => {
  clean();
  op.phase = phase;
  // Every write is bound to the observed purchase generation, not only to the state
  // name: a delayed answer from a closed purchase must never mutate its replacement.
  const filter = { _id: op.key, ...(fromState === null ? {} : { state: fromState }),
    ...(op.gen?.attemptNonce ? { attemptNonce: op.gen.attemptNonce } : {}) };
  msg.payload = [filter, change, { ...options, writeConcern: { w: 'majority' } }];
  return out(2);
};
const insert = (phase, document) => {
  clean();
  op.phase = phase;
  msg.payload = document;
  return out(3);
};
// Each purchase generation carries its own nonce. It is written with the lock and
// repeated in every compare-and-set filter, so a response from a previous purchase
// cannot reach the current one.
const newGeneration = () => ({ attemptKey: keyHash(), attemptNonce: nodeCrypto.randomUUID() });
const adoptGeneration = (state) => {
  if (!op.nextGeneration) return;
  op.gen = { ...op.nextGeneration };
  op.lock = { state, attemptKey: op.nextGeneration.attemptKey,
    attemptNonce: op.nextGeneration.attemptNonce, createdAt: op.nextCreatedAt };
  op.nextGeneration = null;
  op.nextCreatedAt = null;
};
const newLock = (state) => {
  const generation = newGeneration();
  const createdAt = nowIso();
  op.nextGeneration = generation;
  op.nextCreatedAt = createdAt;
  return {
    _id: op.key, kind: raBoostKind, tenantKey: tenant, actorClientId: actor.clientId,
    productId: raBoostProductId, state, attemptKey: generation.attemptKey,
    attemptNonce: generation.attemptNonce, amountMinor: raBoostAmountMinor,
    createdAt, updatedAt: createdAt,
  };
};
const resetLock = (state) => {
  const generation = newGeneration();
  const createdAt = nowIso();
  op.nextGeneration = generation;
  op.nextCreatedAt = createdAt;
  return {
    $set: {
      state, attemptKey: generation.attemptKey, attemptNonce: generation.attemptNonce,
      amountMinor: raBoostAmountMinor, createdAt, updatedAt: createdAt,
    },
    $unset: { orderId: '', paymentUrl: '', paidAt: '', activatedAt: '', expiresAt: '', evidenceSha256: '', closedReason: '' },
  };
};
const lockExact = (row) => raBoostObj(row) && row._id === op.key && row.kind === raBoostKind
  && row.tenantKey === tenant && row.actorClientId === actor?.clientId && row.productId === raBoostProductId;
const purchaseReply = (row) => reply(200, {
  contractVersion: 1, action: 'PURCHASE', status: 'AWAITING_PAYMENT',
  orderId: row.orderId, paymentUrl: row.paymentUrl,
  amountMinor: raBoostAmountMinor, currency: 'RUB',
});
const statusBody = (status, extra = {}) => ({
  contractVersion: 1, action: op.action, status, orderId: op.orderId,
  amountMinor: raBoostAmountMinor, currency: 'RUB', ...extra,
});
const gate = () => {
  if (!raBoostNewOrdersEnabled()) return reply(503, { code: 'RA_BOOST_NEW_ORDERS_DISABLED' });
  if (!config) return unavailable();
  return http('product', 'GET', raBoostUser + '/products/subscriptions/' + encodeURIComponent(raBoostProductId), false);
};
const readTransaction = (phase, orderId) =>
  http(phase, 'GET', raBoostAdmin + '/transactions/' + encodeURIComponent(orderId), true);
const readInstances = (phase, page) =>
  http(phase, 'GET', raBoostAdmin + '/clients/' + encodeURIComponent(actor.clientId)
    + '/subscriptions?includeFinished=true&size=200&page=' + page, true);
const readClientTransactions = (phase, page) =>
  http(phase, 'GET', raBoostAdmin + '/clients/' + encodeURIComponent(actor.clientId)
    + '/transactions?size=100&page=' + page, true);
const pageBound = (payload, page) => raBoostObj(payload) && Number.isSafeInteger(payload.totalElements)
  && payload.totalElements >= 0 && payload.totalElements <= 2000
  && Number.isSafeInteger(payload.totalPages) && payload.totalPages >= 1 && payload.totalPages <= 10
  && payload.number === page
  && payload.totalPages === Math.max(1, Math.ceil(payload.totalElements / 200))
  && Array.isArray(payload.content) && payload.content.length === payload.numberOfElements
  && payload.content.length === Math.min(200, payload.totalElements - page * 200)
  && payload.last === (payload.number === payload.totalPages - 1);
const instanceLinked = (row, paidAt) => raBoostInstance(row, actor.clientId, op.orderId, paidAt);
const instanceFrozen = (row) => raBoostObj(row) && raBoostProductIds(row)[0] === raBoostProductId
  && [row.transactionId, row.transactionUuid, row.transaction?.id, row.transaction?.uuid,
    row.transaction?.transactionId].filter((value) => value !== null && value !== undefined)
    .some((value) => value === op.orderId)
  && (row.isFrozen === true || row.frozenUntil || row.holdUntil);
const instanceExpired = (row) => raBoostObj(row) && raBoostProductIds(row)[0] === raBoostProductId
  && [row.transactionId, row.transactionUuid, row.transaction?.id, row.transaction?.uuid,
    row.transaction?.transactionId].filter((value) => value !== null && value !== undefined)
    .some((value) => value === op.orderId)
  && Number.isFinite(raBoostInstant(row.expirationDate)) && raBoostInstant(row.expirationDate) <= Date.now();
const releaseToClosed = (fromState, reason) => update('closedSaved', fromState, {
  $set: { state: 'CLOSED', closedReason: reason, updatedAt: nowIso() },
  $unset: { paymentUrl: '' },
});
const releaseAndContinue = (fromState, reason) => {
  op.continueAfterRelease = true;
  return releaseToClosed(fromState, reason);
};
const savePaid = (fromState, paidAt) => update('paidSaved', fromState, {
  // The recovered order ID is durable evidence. Without it the next status request
  // answers 404 and a paid purchase can never be resumed or activated.
  $set: { state: 'PAID', paidAt, orderId: op.orderId, updatedAt: nowIso() },
  $unset: { paymentUrl: '' },
});
const saveHeld = (fromState, orderId, paymentUrlValue) => update('createdSaved', fromState, {
  $set: { state: 'HELD', orderId, paymentUrl: paymentUrlValue, amountMinor: raBoostAmountMinor, updatedAt: nowIso() },
});
const saveActive = (fromState, linked) => update('activated', fromState, {
  $set: {
    state: 'ACTIVE', activatedAt: linked.activatedAt, expiresAt: linked.expiresAt,
    evidenceSha256: raBoostSha256(JSON.stringify([op.key, op.orderId, op.lock.paidAt,
      linked.activatedAt, linked.expiresAt])), updatedAt: nowIso(),
  },
  $unset: { paymentUrl: '' },
});
const markUnresolved = (fromState) => update('unresolvedSaved', fromState, {
  $set: { state: 'UNRESOLVED', updatedAt: nowIso() },
});
const reconcile = () => {
  op.page = 0;
  op.candidates = [];
  return readClientTransactions('reconcile', 0);
};
const finishUnresolved = () => reply(202, {
  contractVersion: 1, action: op.action, status: 'UNKNOWN', code: 'RA_BOOST_PROVIDER_UNKNOWN',
});
const handleLock = (row) => {
  op.lock = row;
  if (row.state === 'DISPATCHING' || row.state === 'UNRESOLVED') return reconcile();
  if (row.state === 'HELD') {
    if (!raBoostUuid.test(row.orderId) || row.amountMinor !== raBoostAmountMinor || !paymentUrl(row.paymentUrl))
      return conflict('RA_BOOST_ATTEMPT_CONFLICT');
    return purchaseReply(row);
  }
  if (row.state === 'PAID') {
    return reply(200, {
      contractVersion: 1, action: 'PURCHASE', status: 'ACTIVATION_PENDING',
      orderId: row.orderId, amountMinor: raBoostAmountMinor, currency: 'RUB',
    });
  }
  if (row.state === 'ACTIVE') {
    op.orderId = row.orderId;
    return readTransaction('verifyActive', row.orderId);
  }
  if (row.state === 'CLOSED') {
    if (row.attemptKey === keyHash()) return reply(200, {
      contractVersion: 1, action: 'PURCHASE', status: 'CLOSED', orderId: row.orderId,
      amountMinor: raBoostAmountMinor, currency: 'RUB',
    });
    return gate();
  }
  return conflict('RA_BOOST_ATTEMPT_CONFLICT');
};

if (op.phase === 'start') return http('profile', 'GET', raBoostUser + '/profile', false);
if (op.phase === 'profile') {
  if (!readOk()) return unavailable();
  const profile = raBoostProfile(msg.payload);
  if (!profile) return reply(403, { code: 'RA_BOOST_ACTOR_INVALID' });
  op.actor = profile;
  op.key = lockKey(profile.clientId);
  return find('lock', { _id: op.key }, 1);
}
if (op.phase === 'lock' || op.phase === 'lockRace') {
  if (msg.error && !duplicate()) return unavailable();
  if (!Array.isArray(msg.payload)) return unavailable();
  if (msg.payload.length > 1) return conflict('RA_BOOST_ATTEMPT_CONFLICT');
  if (!msg.payload.length) {
    if (op.action === 'STATUS') return reply(404, { code: 'RA_BOOST_ORDER_NOT_FOUND' });
    return gate();
  }
  const row = msg.payload[0];
  if (!lockExact(row)) return conflict('RA_BOOST_ATTEMPT_CONFLICT');
  op.gen = { attemptKey: row.attemptKey, attemptNonce: row.attemptNonce };
  if (op.action === 'STATUS') {
    op.lock = row;
    op.orderId = row.orderId;
    if (!raBoostUuid.test(row.orderId) || row.orderId !== op.body.orderId)
      return reply(404, { code: 'RA_BOOST_ORDER_NOT_FOUND' });
    if (row.state === 'CLOSED') return reply(200, statusBody('CLOSED'));
    return readTransaction('transaction', op.orderId);
  }
  return handleLock(row);
}
if (op.phase === 'product') {
  if (!readOk()) return unavailable();
  const product = raBoostObj(msg.payload.product) ? msg.payload.product : msg.payload;
  if (!pilotRaBoostProviderMatches(product, config.terms, 'offer')) return conflict('RA_BOOST_PRODUCT_UNAVAILABLE');
  return http('subscriptions', 'GET', raBoostUser + '/subscriptions?includeFinished=true&size=1000', false);
}
if (op.phase === 'subscriptions') {
  if (!readOk()) return unavailable();
  const rows = raBoostRows(msg.payload);
  if (!rows || rows.length > 5000) return unavailable();
  const now = Date.now();
  const base = rows.filter((row) => raBoostOwned(row, now)
    && raBoostProductIds(row)[0] && Object.hasOwn(config.terms.baseProducts, raBoostProductIds(row)[0]));
  // РАбуста is sold as its own weekly product (#539): a standalone purchase never requires
  // another subscription. The add-on contract keeps the explicit base-product requirement.
  if (!base.length && config.terms.saleMode !== 'STANDALONE')
    return conflict('RA_BOOST_BASE_SUBSCRIPTION_REQUIRED');
  const boost = rows.filter((row) => raBoostOwned(row, now) && raBoostProductIds(row)[0] === raBoostProductId);
  if (boost.length) {
    return reply(409, {
      code: 'RA_BOOST_ALREADY_ACTIVE',
      expiresAt: Math.min(...boost.map((row) => raBoostInstant(row.expirationDate))),
    });
  }
  op.continueAfterRelease = false;
  if (op.lock && op.lock.state === 'CLOSED') return update('claimed', 'CLOSED', resetLock('DISPATCHING'));
  return insert('inserted', newLock('DISPATCHING'));
}
if (op.phase === 'claimed') {
  if (!ack() || msg.payload.matchedCount !== 1 || msg.payload.modifiedCount !== 1) return find('lockRace', { _id: op.key }, 1);
  adoptGeneration('DISPATCHING');
  return http('dispatched', 'POST', raBoostUser + '/transactions', false, {
    clientPhone: actor.phone,
    failUrl: config.returnUrl, failRedirectUrl: config.returnUrl, failureRedirectUrl: config.returnUrl,
    paymentMethod: 'WIDGET',
    products: [{ id: raBoostProductId, type: 'SUBSCRIPTION', count: 1 }],
    count: 1, id: raBoostProductId, type: 'SUBSCRIPTION',
    baseRedirectUrl: config.returnUrl, redirectUrl: config.returnUrl, returnUrl: config.returnUrl,
    successUrl: config.returnUrl, successRedirectUrl: config.returnUrl,
  });
}
if (op.phase === 'inserted') {
  if (!ack()) return find('lockRace', { _id: op.key }, 1);
  // A first purchase has no loaded lock. Adopt the inserted generation before any
  // later phase can read op.lock or write with the wrong generation.
  adoptGeneration('DISPATCHING');
  return http('dispatched', 'POST', raBoostUser + '/transactions', false, {
    clientPhone: actor.phone,
    failUrl: config.returnUrl, failRedirectUrl: config.returnUrl, failureRedirectUrl: config.returnUrl,
    paymentMethod: 'WIDGET',
    products: [{ id: raBoostProductId, type: 'SUBSCRIPTION', count: 1 }],
    count: 1, id: raBoostProductId, type: 'SUBSCRIPTION',
    baseRedirectUrl: config.returnUrl, redirectUrl: config.returnUrl, returnUrl: config.returnUrl,
    successUrl: config.returnUrl, successRedirectUrl: config.returnUrl,
  });
}
if (op.phase === 'dispatched') {
  const payload = msg.payload;
  const orderId = raBoostUuidValue([payload?.transactionId, payload?.id]);
  const url = paymentUrl(payload?.paymentUrl);
  const accepted = [200, 201].includes(msg.statusCode) && raBoostObj(payload)
    && payload.toPay === raBoostAmountMinor && orderId && url && payload.paid !== true
    && (payload.bookingIds === undefined || (Array.isArray(payload.bookingIds) && payload.bookingIds.length === 0));
  if (!accepted) return markUnresolved('DISPATCHING');
  op.orderId = orderId;
  op.held = { orderId, paymentUrl: url };
  return readTransaction('createdRead', orderId);
}
if (op.phase === 'createdRead' || op.phase === 'reconcileFound') {
  if (!readOk() || !raBoostUuid.test(op.held?.orderId)) {
    return op.phase === 'createdRead' ? markUnresolved('DISPATCHING') : finishUnresolved();
  }
  const state = raBoostTransactionMatches(msg.payload, actor.clientId, op.held.orderId);
  if (!state) return op.phase === 'createdRead' ? markUnresolved('DISPATCHING') : finishUnresolved();
  if (state.state === 'CLOSED') {
    return update('closedSaved', op.phase === 'createdRead' ? 'DISPATCHING' : op.lock.state, {
      $set: { state: 'CLOSED', closedReason: 'PROVIDER_CLOSED', updatedAt: nowIso() },
      $unset: { paymentUrl: '' },
    });
  }
  if (state.state === 'PENDING') return saveHeld(op.phase === 'createdRead' ? 'DISPATCHING' : op.lock.state, op.held.orderId, op.held.paymentUrl);
  op.lock.paidAt = state.paidAt;
  return savePaid(op.phase === 'createdRead' ? 'DISPATCHING' : op.lock.state, state.paidAt);
}
if (op.phase === 'createdSaved') {
  if (!ack() || msg.payload.matchedCount !== 1) return find('lockRace', { _id: op.key }, 1);
  return reply(200, {
    contractVersion: 1, action: 'PURCHASE', status: 'AWAITING_PAYMENT',
    orderId: op.held.orderId, paymentUrl: op.held.paymentUrl,
    amountMinor: raBoostAmountMinor, currency: 'RUB',
  });
}
if (op.phase === 'unresolvedSaved') {
  if (!ack()) return unavailable();
  return finishUnresolved();
}
if (op.phase === 'closedSaved') {
  if (!ack()) return unavailable();
  if (msg.payload.matchedCount !== 1) return find('lockRace', { _id: op.key }, 1);
  if (op.continueAfterRelease) {
    op.continueAfterRelease = false;
    op.lock.state = 'CLOSED';
    return gate();
  }
  if (op.action === 'STATUS') return reply(200, statusBody('CLOSED'));
  return reply(200, {
    contractVersion: 1, action: 'PURCHASE', status: 'CLOSED', orderId: op.held?.orderId,
    amountMinor: raBoostAmountMinor, currency: 'RUB',
  });
}
if (op.phase === 'paidSaved') {
  if (!ack() || msg.payload.matchedCount !== 1) return find('lockRace', { _id: op.key }, 1);
  // The acked write is the current view: activation scanning below must see PAID even
  // when this purchase started from DISPATCHING, UNRESOLVED or a fresh insert.
  op.lock = { ...op.lock, state: 'PAID' };
  op.page = 0;
  op.evidence = null;
  return readInstances('instances', 0);
}
if (op.phase === 'reconcile') {
  const payload = msg.payload;
  const single = Array.isArray(payload);
  const page = single ? null : payload;
  if (single) {
    op.candidates.push(...payload);
    return processReconcile();
  }
  if (!raBoostObj(page) || !Number.isSafeInteger(page.number) || page.number !== op.page
    || !Number.isSafeInteger(page.totalPages) || page.totalPages < 1 || page.totalPages > 5
    || !Array.isArray(page.content) || page.content.length > 100
    || page.content.length !== page.numberOfElements) return finishUnresolved();
  op.candidates.push(...page.content);
  if (page.number + 1 < page.totalPages) {
    op.page += 1;
    return readClientTransactions('reconcile', op.page);
  }
  return processReconcile();
}
function processReconcile() {
  const created = Date.parse(op.lock?.createdAt);
  const matches = op.candidates.filter((row) => raBoostObj(row)
    && raBoostUuidValue([row.clientId, row.client?.id, row.client?.uuid, row.client?.clientId]) === actor.clientId
    && raBoostUuidValue([row.products?.[0]?.id, row.products?.[0]?.productId,
      row.products?.[0]?.product?.id, row.productId]) === raBoostProductId
    && row.toPay === raBoostAmountMinor && Number.isFinite(Date.parse(row.createDate))
    && (!Number.isFinite(created) || Date.parse(row.createDate) >= created - 60000)
    && (!Number.isFinite(created) || Date.parse(row.createDate) <= Date.now() + 60000)
    && ['UNPAID', 'PAID'].includes(raBoostTransactionState(row)));
  const ids = new Set(matches.map((row) => raBoostUuidValue([row.id, row.transactionId])).filter(Boolean));
  if (ids.size > 1) return conflict('RA_BOOST_ATTEMPT_CONFLICT');
  if (!ids.size) {
    return op.lock.state === 'DISPATCHING' ? markUnresolved('DISPATCHING') : finishUnresolved();
  }
  const [orderId] = ids;
  op.orderId = orderId;
  op.held = { orderId, paymentUrl: paymentUrl(matches[0].cardPaymentInfo?.paymentUrl) };
  return readTransaction('reconcileFound', orderId);
}
if (op.phase === 'instances') {
  if (!readOk() || !pageBound(msg.payload, op.page)) {
    return op.action === 'STATUS' ? reply(200, statusBody('UNKNOWN')) : reply(200, {
      contractVersion: 1, action: 'PURCHASE', status: 'PAID', orderId: op.orderId,
      amountMinor: raBoostAmountMinor, currency: 'RUB',
    });
  }
  const rows = msg.payload.content;
  // Link, freeze and expiry evidence is accumulated across every page. A linked
  // instance on an earlier page must not be forgotten when the scan advances.
  op.evidence = op.evidence || { frozen: false, expired: false };
  for (const row of rows) {
    op.evidence.frozen ||= instanceFrozen(row);
    op.evidence.expired ||= instanceExpired(row);
  }
  const matched = rows.map((row) => ({ row, verdict: instanceLinked(row, op.lock.paidAt) }))
    .find((entry) => entry.verdict);
  if (matched) {
    const { activatedAt, expiresAt } = matched.verdict;
    op.active = { activatedAt, expiresAt };
    return saveActive(op.lock.state === 'ACTIVE' ? 'ACTIVE' : 'PAID', matched.verdict);
  }
  if (msg.payload.number + 1 < msg.payload.totalPages) {
    op.page = msg.payload.number + 1;
    return readInstances('instances', op.page);
  }
  if (op.evidence.frozen) {
    return op.action === 'STATUS'
      ? reply(200, statusBody('UNKNOWN', { code: 'RA_BOOST_RIGHTS_LOCKED' }))
      : reply(409, { code: 'RA_BOOST_RIGHTS_LOCKED' });
  }
  // The lock can be PAID when the first status call discovers an expired instance, so the
  // release must use the state that was actually read, never a hard-coded ACTIVE.
  if (op.evidence.expired) return op.action === 'PURCHASE'
    ? releaseAndContinue(op.lock.state, 'EXPIRED') : releaseToClosed(op.lock.state, 'EXPIRED');
  if (op.lock.state === 'PAID') {
    return op.action === 'STATUS'
      ? reply(200, statusBody('PAID'))
      : reply(200, {
        contractVersion: 1, action: 'PURCHASE', status: 'PAID', orderId: op.orderId,
        amountMinor: raBoostAmountMinor, currency: 'RUB',
      });
  }
  return op.action === 'STATUS'
    ? reply(200, statusBody('UNKNOWN', { code: 'RA_BOOST_RIGHTS_UNAVAILABLE' }))
    : conflict('RA_BOOST_RIGHTS_UNAVAILABLE');
}
if (op.phase === 'activated') {
  if (!ack() || msg.payload.matchedCount !== 1) return find('lockRace', { _id: op.key }, 1);
  return op.action === 'STATUS'
    ? reply(200, statusBody('ACTIVE', { activatedAt: op.active.activatedAt, expiresAt: op.active.expiresAt }))
    : reply(200, {
      contractVersion: 1, action: 'PURCHASE', status: 'ACTIVE', orderId: op.orderId,
      activatedAt: op.active.activatedAt, expiresAt: op.active.expiresAt,
      amountMinor: raBoostAmountMinor, currency: 'RUB',
    });
}
if (op.phase === 'transaction') {
  if (!readOk()) return reply(200, statusBody('UNKNOWN'));
  const state = raBoostTransactionMatches(msg.payload, actor.clientId, op.orderId);
  if (!state) return reply(200, statusBody('UNKNOWN'));
  if (state.state === 'CLOSED') return releaseToClosed(op.lock.state, 'PROVIDER_CLOSED');
  if (state.state === 'PENDING') return reply(200, statusBody('PENDING'));
  op.lock.paidAt = state.paidAt;
  if (op.lock.state !== 'PAID' && op.lock.state !== 'ACTIVE') {
    return savePaid(op.lock.state, state.paidAt);
  }
  op.page = 0;
  op.evidence = null;
  return readInstances('instances', 0);
}
if (op.phase === 'verifyActive') {
  if (!readOk()) return conflict('RA_BOOST_RIGHTS_UNVERIFIED');
  const state = raBoostTransactionMatches(msg.payload, actor.clientId, op.lock.orderId);
  if (!state) return conflict('RA_BOOST_RIGHTS_UNVERIFIED');
  if (state.state === 'CLOSED') return releaseAndContinue('ACTIVE', 'PROVIDER_CLOSED');
  if (state.state !== 'PAID') return conflict('RA_BOOST_RIGHTS_UNVERIFIED');
  op.lock.paidAt = state.paidAt;
  op.page = 0;
  op.evidence = null;
  return readInstances('verifyActiveInstances', 0);
}
if (op.phase === 'verifyActiveInstances') {
  if (!readOk() || !pageBound(msg.payload, op.page)) return conflict('RA_BOOST_RIGHTS_UNVERIFIED');
  const rows = msg.payload.content;
  op.evidence = op.evidence || { frozen: false, expired: false };
  for (const row of rows) {
    op.evidence.frozen ||= instanceFrozen(row);
    op.evidence.expired ||= instanceExpired(row);
  }
  const matched = rows.map((row) => ({ row, verdict: instanceLinked(row, op.lock.paidAt) }))
    .find((entry) => entry.verdict);
  if (matched) {
    return reply(200, {
      contractVersion: 1, action: 'PURCHASE', status: 'ALREADY_ACTIVE',
      orderId: op.lock.orderId, activatedAt: matched.verdict.activatedAt,
      expiresAt: matched.verdict.expiresAt, amountMinor: raBoostAmountMinor, currency: 'RUB',
    });
  }
  if (msg.payload.number + 1 < msg.payload.totalPages) {
    op.page = msg.payload.number + 1;
    return readInstances('verifyActiveInstances', op.page);
  }
  if (op.evidence.frozen) return conflict('RA_BOOST_RIGHTS_LOCKED');
  if (op.evidence.expired) return releaseAndContinue(op.lock.state, 'EXPIRED');
  return conflict('RA_BOOST_RIGHTS_UNAVAILABLE');
}
return unavailable();
