// Embedded in the two CREATE routers. The native HTTP nodes preserve req by
// reference across clones. No user data or responses enter node/global context.
export function startCreateReads(msg, secondaryUrl, nonce, now) {
  const req = msg.req;
  if (!req || req.method !== 'POST' || (req.originalUrl || req.url || '').split('?')[0] !== '/lk/games/split/create'
    || req._lkCreatePair || msg.method !== 'GET' || !nonce) return msg;
  const s = msg._splitCtx, b = msg._subscriptionBooking;
  if (s?.action !== 'create' || !s.operationId || !s.clientSubscriptionId || s.exerciseId
    || (b && (b.caller !== 'split' || !b.lk1BeforeCreate || !b.actorClientId || !b.tenantKey
      || b.operationId !== s.operationId || b.clientSubscriptionId !== s.clientSubscriptionId))) return msg;
  const urls = [msg.url, secondaryUrl];
  const timeout = Math.min(10000, Number(msg.requestTimeout) || 10000);
  Object.defineProperty(req, '_lkCreatePair', { configurable: true, value: {
    nonce, urls, started: now, timeout, prior: msg.requestTimeout,
    binding: createReadBinding(msg), results: [],
  } });
  return urls.map((url, index) => ({
    ...msg, url, requestTimeout: timeout, followRedirects: false, maxRedirects: 0,
    _lkCreateBranch: { nonce, index }, headers: { ...msg.headers },
    _splitCtx: { ...s }, ...(b ? { _subscriptionBooking: { ...b } } : {}),
  }));
}

export function createReadBinding(msg) {
  const b = msg._subscriptionBooking, s = msg._splitCtx;
  return JSON.stringify([msg._msgid, b?.tenantKey, b?.actorClientId, b?.operationId, b?.clientSubscriptionId,
    s?.operationId, s?.clientSubscriptionId, s?.studioId, s?.roomId, s?.date, s?.fromTime, s?.toTime,
    s?.masterServiceId, s?.subServiceIds, s?.step, b?.step]);
}

export function receiveCreateReads(msg, now, logger) {
  const branch = msg._lkCreateBranch;
  if (!branch) return true;
  delete msg._lkCreateBranch;
  const pair = msg.req?._lkCreatePair;
  if (!pair || pair.nonce !== branch.nonce) return false;
  const i = branch.index;
  const clean = (i === 0 || i === 1) && !pair.results[i] && msg.method === 'GET'
    && createReadBinding(msg) === pair.binding && !msg.error && msg.statusCode === 200
    && msg.url === pair.urls[i] && msg.responseUrl?.replace(/\?$/, '') === msg.url.replace(/\?$/, '')
    && now >= pair.started && now - pair.started <= pair.timeout;
  if (clean) {
    pair.results[i] = { payload: msg.payload, url: msg.url, responseUrl: msg.responseUrl, at: now };
    if (!pair.results[1 - i]) return false;
  }
  delete msg.req._lkCreatePair;
  if (pair.prior === undefined) delete msg.requestTimeout;
  else msg.requestTimeout = pair.prior;
  if (!clean) {
    msg.payload = null;
    msg.statusCode = [401, 403].includes(msg.statusCode) ? msg.statusCode : 503;
    return true;
  }
  const [first, second] = pair.results;
  logger?.warn?.(JSON.stringify({ event: 'SPLIT_CREATE_READ_PAIR_V1',
    pair: msg._subscriptionBooking ? 'subscriptions_active' : 'studios_services',
    firstMs: first.at - pair.started, secondMs: second.at - pair.started, elapsedMs: now - pair.started }));
  Object.assign(msg, { payload: first.payload, url: first.url, responseUrl: first.responseUrl });
  const ctx = msg._subscriptionBooking;
  if (ctx) {
    Object.defineProperty(msg.req, '_lkActive', { configurable: true, value: {
      second, started: pair.started, actor: ctx.actorClientId, tenant: ctx.tenantKey,
      operation: ctx.operationId, sub: ctx.clientSubscriptionId, request: msg._msgid,
    } });
    return true;
  }
  msg._lkCreateSecond = second;
  return true;
}

export function takeCreateRead(msg) {
  const second = msg._lkCreateSecond;
  delete msg._lkCreateSecond;
  if (!second) return false;
  msg.url = second.url;
  msg.responseUrl = second.responseUrl;
  msg.payload = second.payload;
  return true;
}

export function reuseCreateList(req, ctx, now, msg) {
  const proof = req._lkCreateList;
  delete req._lkCreateList;
  if (!proof || ctx.caller !== 'split_create_readonly_preflight' || ctx.managedAction !== 'CREATE_GAME'
    || ctx.lk1BeforeCreate || ctx.lk1CreateBinding || proof.request !== msg._msgid
    || proof.actor !== ctx.actorClientId || proof.tenant !== ctx.tenantKey || proof.operation !== ctx.operationId
    || !msg._splitCtx || msg._splitCtx.action !== 'create' || msg._splitCtx.exerciseId
    || msg._splitCtx.operationId !== ctx.operationId || msg._splitCtx.clientSubscriptionId !== ctx.clientSubscriptionId
    || proof.selected !== ctx.clientSubscriptionId || now < proof.at || now - proof.at > 1000) return false;
  // Only the advisory evaluator. It still checks completeness, exact aliases,
  // ownership, restrictions and selection against the unmodified response.
  msg.payload = { content: [proof.row], totalElements: 1 };
  ctx.step = 'prospective_subscriptions';
  return true;
}

// A second advisory pass follows the authoritative tariff lookup. It still
// authenticates the actor and checks the operation journal for concurrent work.
export function recallAdvisory(msg, ctx, now) {
  const saved = msg.req?._lkAdvisory;
  if (!saved) return;
  delete msg.req._lkAdvisory;
  if (ctx.step !== 'lk1_profile_continue' || !ctx.lk1TariffProof || ctx.lk1IngressReplay
    || saved.target !== JSON.stringify(ctx.prospectiveTarget) || saved.auth !== ctx.authHeader
    || !reuseCreateList(saved, ctx, now, msg)) return;
  ctx.lk1ProductIdentity = saved.identity;
  msg.statusCode = 200;
}

// History must be read AFTER active. Response order alone cannot prevent
// missing a booking which moved from active to history between snapshots.
export function consumeActive(msg, ctx, now) {
  const prior = msg.req?._lkActive;
  if (!prior) return false;
  delete msg.req._lkActive;
  if (!ctx.lk1BeforeCreate || ctx.caller !== 'split' || ctx.managedAction !== 'CREATE_GAME'
    || ctx.step !== 'lk1_operation_find' || prior.started > now || now - prior.started > 2000
    || prior.actor !== ctx.actorClientId || prior.tenant !== ctx.tenantKey || prior.request !== msg._msgid
    || prior.sub !== ctx.clientSubscriptionId || prior.operation !== ctx.operationId) return false;
  ctx.activeBookingsObservedAt = new Date(prior.started).toISOString();
  ctx.step = 'active_bookings';
  msg.method = 'GET';
  msg.statusCode = 200;
  msg._lkCreateSecond = prior.second;
  return takeCreateRead(msg);
}
