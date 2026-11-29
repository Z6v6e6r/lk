// Ports: Viva HTTP, Mongo find, Mongo updateOne, private HTTP response.
const op = msg._raBoost;
const out = (port, value = msg) => Array.from({ length: 4 }, (_, index) => (index === port ? value : null));
const reply = (status, body) => out(3, raBoostReply(msg, status, body));
const unavailable = () => reply(503, { code: 'RA_BOOST_CHECKOUT_UNAVAILABLE' });
const conflict = (code) => reply(409, { code });
const savingProviderReply = raBoostObj(op) && (op.phase === 'dispatched' || op.phase === 'reconciled');
if (!raBoostObj(op) || !raBoostEnabled()) return unavailable();
const config = raBoostConfig();
if (op.action === 'PURCHASE' && !savingProviderReply && !config) return unavailable();
const tenant = raBoostTenant;
const actor = raBoostObj(op.actor) ? op.actor : null;
const keyOf = (clientId) => 'ra-boost:v1:' + raBoostSha256([tenant, clientId, op.idempotencyKey].join('\0'));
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
const jsonOk = () => urlExact() && [200, 201].includes(msg.statusCode) && raBoostObj(msg.payload);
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
  msg.headers = {
    Accept: 'application/json',
    Authorization: authorization,
    'X-Correlation-ID': op.correlationId,
  };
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
const update = (phase, filter, change, options = {}) => {
  clean();
  op.phase = phase;
  msg.payload = [filter, change, { ...options, writeConcern: { w: 'majority' } }];
  return out(2);
};
const nowIso = () => new Date().toISOString();
const rowExact = (row) => raBoostObj(row) && row.kind === raBoostKind && row.tenantKey === tenant
  && row.actorClientId === actor?.clientId && row.idempotencyKeySha256 === raBoostSha256(op.idempotencyKey);
const purchaseReply = (row) => reply(200, {
  contractVersion: 1, action: 'PURCHASE', status: 'AWAITING_PAYMENT',
  orderId: row.orderId, paymentUrl: row.paymentUrl,
  amountMinor: raBoostAmountMinor, currency: 'RUB',
});
const statusReply = (status, extra = {}) => reply(200, {
  contractVersion: 1, action: 'STATUS', status, orderId: op.orderId,
  amountMinor: raBoostAmountMinor, currency: 'RUB', ...extra,
});
const reconcile = () => {
  op.phase = 'reconciled';
  return http('reconcile', 'GET', raBoostAdmin + '/clients/' + encodeURIComponent(actor.clientId)
    + '/transactions?size=100&page=0', true);
};
const transactionRows = (payload) => {
  if (Array.isArray(payload)) return payload;
  if (raBoostObj(payload) && Array.isArray(payload.content)) return payload.content;
  return null;
};
const providerTransaction = (row, clientId) => raBoostUuidValue([row?.clientId, row?.client?.id,
    row?.client?.uuid, row?.client?.clientId]) === clientId
  && raBoostUuidValue([row?.products?.[0]?.id, row?.products?.[0]?.productId,
    row?.products?.[0]?.product?.id, row?.productId]) === raBoostProductId
  && row?.toPay === raBoostAmountMinor && raBoostTransactionState(row) === 'UNPAID'
  && Number.isFinite(Date.parse(row?.createDate))
  && paymentUrl(row?.cardPaymentInfo?.paymentUrl);
const pageBound = (payload) => raBoostObj(payload) && Number.isSafeInteger(payload.totalElements)
  && payload.totalElements >= 0 && payload.totalElements <= 1000
  && Number.isSafeInteger(payload.totalPages) && payload.totalPages >= 1 && payload.totalPages <= 5
  && payload.number === op.page
  && payload.totalPages === Math.max(1, Math.ceil(payload.totalElements / 200))
  && Array.isArray(payload.content) && payload.content.length === payload.numberOfElements
  && payload.content.length === Math.min(200, payload.totalElements - op.page * 200)
  && payload.last === (payload.number === payload.totalPages - 1);
const journalLookup = (row) => {
  op.orderId = row.orderId;
  if (row.phase === 'HELD') {
    if (!raBoostUuid.test(row.orderId) || row.amountMinor !== raBoostAmountMinor || !paymentUrl(row.paymentUrl))
      return conflict('RA_BOOST_ATTEMPT_CONFLICT');
    return purchaseReply(row);
  }
  if (row.phase === 'PAID') {
    return reply(200, {
      contractVersion: 1, action: 'PURCHASE', status: 'ACTIVATION_PENDING',
      orderId: row.orderId, amountMinor: raBoostAmountMinor, currency: 'RUB',
    });
  }
  if (row.phase === 'ACTIVE') {
    if (row.expiresAt > Date.now()) return reply(200, {
      contractVersion: 1, action: 'PURCHASE', status: 'ALREADY_ACTIVE',
      orderId: row.orderId, activatedAt: row.activatedAt, expiresAt: row.expiresAt,
      amountMinor: raBoostAmountMinor, currency: 'RUB',
    });
    return update('closedSaved', { _id: row._id, phase: 'ACTIVE' },
      { $set: { phase: 'CLOSED', updatedAt: nowIso() } });
  }
  if (row.phase === 'CLOSED') return reply(200, {
    contractVersion: 1, action: 'PURCHASE', status: 'CLOSED', orderId: row.orderId,
    amountMinor: raBoostAmountMinor, currency: 'RUB',
  });
  if (row.phase === 'UNRESOLVED' || row.phase === 'DISPATCHING') {
    op.row = row;
    return reconcile();
  }
  return conflict('RA_BOOST_ATTEMPT_CONFLICT');
};

if (op.phase === 'start') {
  return http('profile', 'GET', raBoostUser + '/profile', false);
}
if (op.phase === 'profile') {
  if (!readOk()) return unavailable();
  const profile = raBoostProfile(msg.payload);
  if (!profile) return reply(403, { code: 'RA_BOOST_ACTOR_INVALID' });
  op.actor = profile;
  op.key = keyOf(profile.clientId);
  if (op.action === 'STATUS') {
    return find('statusLookup', {
      kind: raBoostKind, tenantKey: tenant, actorClientId: profile.clientId, orderId: op.body.orderId,
    });
  }
  return find('lookup', { _id: op.key }, 1);
}
if (op.phase === 'lookup') {
  if (msg.error || !Array.isArray(msg.payload)) return unavailable();
  if (msg.payload.length > 1) return conflict('RA_BOOST_ATTEMPT_CONFLICT');
  if (msg.payload.length === 1) {
    if (!rowExact(msg.payload[0])) return conflict('RA_BOOST_ATTEMPT_CONFLICT');
    return journalLookup(msg.payload[0]);
  }
  return find('pending', {
    kind: raBoostKind, tenantKey: tenant, actorClientId: actor.clientId,
    phase: { $in: ['HELD', 'UNRESOLVED', 'DISPATCHING'] },
  }, 2);
}
if (op.phase === 'pending') {
  if (msg.error || !Array.isArray(msg.payload)) return unavailable();
  if (msg.payload.length) {
    const owned = (row) => raBoostObj(row) && row.kind === raBoostKind && row.tenantKey === tenant
      && row.actorClientId === actor.clientId;
    const held = msg.payload.find((row) => owned(row) && row.phase === 'HELD');
    if (held) {
      if (!raBoostUuid.test(held.orderId) || held.amountMinor !== raBoostAmountMinor
        || !paymentUrl(held.paymentUrl)) return conflict('RA_BOOST_ATTEMPT_CONFLICT');
      return purchaseReply(held);
    }
    // An attempt whose acknowledgement was lost has no link to return. Reconcile
    // it from the actor's provider transactions instead of authorizing a second
    // charge under a fresh idempotency key.
    const unresolved = msg.payload.find((row) => owned(row)
      && (row.phase === 'UNRESOLVED' || row.phase === 'DISPATCHING'));
    if (unresolved) {
      op.row = unresolved;
      return reconcile();
    }
    return conflict('RA_BOOST_ALREADY_PENDING');
  }
  return http('product', 'GET', raBoostUser + '/products/subscriptions/' + encodeURIComponent(raBoostProductId), false);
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
  if (!base.length) return conflict('RA_BOOST_BASE_SUBSCRIPTION_REQUIRED');
  const boost = rows.filter((row) => raBoostOwned(row, now) && raBoostProductIds(row)[0] === raBoostProductId);
  if (boost.length) {
    return reply(409, {
      code: 'RA_BOOST_ALREADY_ACTIVE',
      expiresAt: Math.min(...boost.map((row) => raBoostInstant(row.expirationDate))),
    });
  }
  return update('claimed', { _id: op.key }, {
    $setOnInsert: {
      kind: raBoostKind, tenantKey: tenant, actorClientId: actor.clientId,
      idempotencyKeySha256: raBoostSha256(op.idempotencyKey),
      phase: 'DISPATCHING', productId: raBoostProductId, amountMinor: raBoostAmountMinor,
      returnUrl: config.returnUrl, createdAt: nowIso(), updatedAt: nowIso(),
    },
  }, { upsert: true });
}
if (op.phase === 'claimed') {
  if (!ack()) return unavailable();
  if (msg.payload.matchedCount !== 0 || msg.payload.upsertedCount !== 1 || msg.payload.upsertedId !== op.key) {
    return find('lookup', { _id: op.key }, 1);
  }
  const returnUrl = config.returnUrl;
  return http('dispatched', 'POST', raBoostUser + '/transactions', false, {
    clientPhone: actor.phone,
    failUrl: returnUrl, failRedirectUrl: returnUrl, failureRedirectUrl: returnUrl,
    paymentMethod: 'WIDGET',
    products: [{ id: raBoostProductId, type: 'SUBSCRIPTION', count: 1 }],
    count: 1, id: raBoostProductId, type: 'SUBSCRIPTION',
    baseRedirectUrl: returnUrl, redirectUrl: returnUrl, returnUrl,
    successUrl: returnUrl, successRedirectUrl: returnUrl,
  });
}
if (op.phase === 'dispatched') {
  const payload = msg.payload;
  const orderId = raBoostUuidValue([payload?.transactionId, payload?.id]);
  const url = paymentUrl(payload?.paymentUrl);
  const accepted = [200, 201].includes(msg.statusCode) && raBoostObj(payload)
    && payload.toPay === raBoostAmountMinor && orderId && url && payload.paid !== true
    && (payload.bookingIds === undefined || (Array.isArray(payload.bookingIds) && payload.bookingIds.length === 0));
  if (!accepted) {
    return update('unresolvedSaved', { _id: op.key, phase: 'DISPATCHING' },
      { $set: { phase: 'UNRESOLVED', updatedAt: nowIso() } });
  }
  op.held = { orderId, paymentUrl: url, amountMinor: raBoostAmountMinor };
  return update('saved', { _id: op.key, phase: 'DISPATCHING' }, {
    $set: {
      phase: 'HELD', orderId, paymentUrl: url, amountMinor: raBoostAmountMinor, updatedAt: nowIso(),
    },
  });
}
if (op.phase === 'saved') {
  if (!ack() || msg.payload.matchedCount !== 1 || msg.payload.modifiedCount !== 1) return unavailable();
  return purchaseReply(op.held);
}
if (op.phase === 'unresolvedSaved') {
  if (!ack()) return unavailable();
  return reply(202, { contractVersion: 1, action: 'PURCHASE', status: 'UNKNOWN', code: 'RA_BOOST_PROVIDER_UNKNOWN' });
}
if (op.phase === 'reconcile') {
  const rows = !msg.error && msg.url === op.expectedUrl && msg.responseUrl === op.expectedUrl
    && msg.statusCode === 200 ? transactionRows(msg.payload) : null;
  if (!rows) return reply(202, { contractVersion: 1, action: 'PURCHASE', status: 'UNKNOWN' });
  const created = Date.parse(op.row?.createdAt);
  const matches = rows.filter((row) => providerTransaction(row, actor.clientId)
    && Number.isFinite(created) && Date.parse(row.createDate) >= created - 60000);
  if (matches.length > 1) return conflict('RA_BOOST_ATTEMPT_CONFLICT');
  if (!matches.length) {
    return op.row?.phase === 'DISPATCHING'
      ? update('unresolvedSaved', { _id: op.row._id, phase: 'DISPATCHING' },
        { $set: { phase: 'UNRESOLVED', updatedAt: nowIso() } })
      : reply(202, { contractVersion: 1, action: 'PURCHASE', status: 'UNKNOWN' });
  }
  op.held = {
    orderId: raBoostUuidValue([matches[0].id, matches[0].transactionId]),
    paymentUrl: paymentUrl(matches[0].cardPaymentInfo.paymentUrl),
    amountMinor: raBoostAmountMinor,
  };
  return update('reconciled', { _id: op.row._id, phase: op.row.phase }, {
    $set: {
      phase: 'HELD', orderId: op.held.orderId, paymentUrl: op.held.paymentUrl,
      amountMinor: raBoostAmountMinor, updatedAt: nowIso(),
    },
  });
}
if (op.phase === 'reconciled') {
  if (!ack() || msg.payload.matchedCount !== 1) return unavailable();
  return purchaseReply(op.held);
}
if (op.phase === 'statusLookup') {
  if (msg.error || !Array.isArray(msg.payload)) return unavailable();
  op.orderId = op.body.orderId;
  if (!msg.payload.length) return reply(404, { code: 'RA_BOOST_ORDER_NOT_FOUND' });
  const row = msg.payload[0];
  if (msg.payload.length !== 1 || !raBoostObj(row) || row.kind !== raBoostKind || row.tenantKey !== tenant
    || row.actorClientId !== actor.clientId || row.orderId !== op.orderId) {
    return reply(404, { code: 'RA_BOOST_ORDER_NOT_FOUND' });
  }
  op.row = row;
  if (row.phase === 'ACTIVE') {
    if (row.expiresAt > Date.now()) return statusReply('ACTIVE', { activatedAt: row.activatedAt, expiresAt: row.expiresAt });
    return update('closedSaved', { _id: row._id, phase: 'ACTIVE' }, { $set: { phase: 'CLOSED', updatedAt: nowIso() } });
  }
  if (row.phase === 'CLOSED') return statusReply('CLOSED');
  return http('transaction', 'GET', raBoostAdmin + '/transactions/' + encodeURIComponent(op.orderId), true);
}
if (op.phase === 'transaction') {
  if (!readOk()) return statusReply('UNKNOWN');
  const state = raBoostTransactionMatches(msg.payload, actor.clientId, op.orderId);
  if (!state) return statusReply('UNKNOWN');
  if (state.state === 'CLOSED') {
    return update('closedSaved', { _id: op.row._id, phase: op.row.phase },
      { $set: { phase: 'CLOSED', updatedAt: nowIso() } });
  }
  if (state.state === 'PENDING') return statusReply('PENDING');
  op.paidAt = state.paidAt;
  if (op.row.phase !== 'PAID') {
    return update('paidSaved', { _id: op.row._id, phase: op.row.phase }, {
      $set: { phase: 'PAID', paidAt: state.paidAt, updatedAt: nowIso() },
    });
  }
  op.page = 0;
  return http('instances', 'GET', raBoostAdmin + '/clients/' + encodeURIComponent(actor.clientId)
    + '/subscriptions?includeFinished=true&size=200&page=0', true);
}
if (op.phase === 'paidSaved') {
  if (!ack() || msg.payload.matchedCount !== 1) return unavailable();
  op.page = 0;
  return http('instances', 'GET', raBoostAdmin + '/clients/' + encodeURIComponent(actor.clientId)
    + '/subscriptions?includeFinished=true&size=200&page=0', true);
}
if (op.phase === 'instances') {
  if (!readOk() || !pageBound(msg.payload)) return statusReply('PAID');
  const matched = msg.payload.content
    .map((row) => ({ row, verdict: raBoostInstance(row, actor.clientId, op.orderId, op.paidAt) }))
    .find((entry) => entry.verdict);
  if (matched) {
    const { activatedAt, expiresAt } = matched.verdict;
    const evidenceSha256 = raBoostSha256(JSON.stringify([op.row._id, op.orderId, op.paidAt,
      activatedAt, expiresAt]));
    op.active = { activatedAt, expiresAt };
    return update('activated', { _id: op.row._id, phase: 'PAID' }, {
      $set: {
        phase: 'ACTIVE', activatedAt, expiresAt,
        evidenceSha256, updatedAt: nowIso(),
      },
      $unset: { paymentUrl: '' },
    });
  }
  if (msg.payload.number + 1 < msg.payload.totalPages) {
    op.page = msg.payload.number + 1;
    return http('instances', 'GET', raBoostAdmin + '/clients/' + encodeURIComponent(actor.clientId)
      + '/subscriptions?includeFinished=true&size=200&page=' + op.page, true);
  }
  return statusReply('PAID');
}
if (op.phase === 'activated') {
  if (!ack() || msg.payload.matchedCount !== 1) return statusReply('PAID');
  return statusReply('ACTIVE', { activatedAt: op.active.activatedAt, expiresAt: op.active.expiresAt });
}
if (op.phase === 'closedSaved') {
  if (!ack()) return unavailable();
  return statusReply('CLOSED');
}
return unavailable();
