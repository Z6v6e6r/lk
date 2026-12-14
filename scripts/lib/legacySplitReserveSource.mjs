// Serialized into the existing Node-RED function nodes. Only the internal
// HTTP leg carries the integration credential. No user-owned callback URL.
function splitSeat(msg, env, phase, run) {
  const read = key => String(env?.get(key) || '').trim();
  const on = key => /^(1|true|yes|on)$/i.test(read(key));
  const replyHeaders = () => ({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  const stop = (code = 'SPLIT_RESERVATION_UNAVAILABLE') => {
    msg.statusCode = 409;
    msg.headers = replyHeaders();
    msg.payload = { code, error: 'Проверьте резерв и статус оплаты перед повторной записью' };
    delete msg._seatHttp;
    return [null, msg];
  };
  if (phase === 'finalize') {
    const output = run();
    // HUB can respond directly instead of passing back through split_router.
    if (!output?.[1]?._splitCtx?.seat) return output;
    if (output[1].error || ![200, 201].includes(Number(output[1].statusCode))) {
      output[1].headers = replyHeaders();
      return output;
    }
    output[1]._seatFinalize = true;
    return [output[1], null];
  }
  const enabled = on('PADLHUB_LEGACY_ROSTER_BRIDGE_ENABLED');
  if (phase === 'prepare' && enabled && !msg._legacyPaymentConfirmTrusted) {
    // Do not acquire a token refresh lock on a request with no seat.
    const seat = msg._splitJoinBody?.reservationId;
    // The subscription gateway prioritizes the header over the query string.
    // Reject conflicting identifiers before claiming or attempting payment.
    const keys = [msg.req?.headers?.['idempotency-key'], msg.req?.headers?.['Idempotency-Key'], msg.req?.query?.operationId];
    if (typeof seat !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(seat)
      || keys.some(key => key != null && key !== seat)
      || !/^Bearer \S+$/i.test(msg.req?.headers?.authorization || '')
      || on('LK_PAID_SPLIT_JOIN_RECOVERY_ENABLED')) return stop();
  }
  const dispatch = (ctx, stage, restore, result) => {
    const base = read('PADLHUB_PLATFORM_INTERNAL_API_BASE_URL').replace(/\/+$/, '');
    const tenant = read('PADLHUB_PLATFORM_TENANT_KEY');
    const token = read('PADLHUB_LEGACY_ROSTER_TOKEN');
    const trusted = /^(?:https:\/\/[a-z0-9.-]+|http:\/\/(?:localhost|127\.0\.0\.1))(?::[0-9]+)?\/internal\/api\/v1$/i.test(base);
    if (!enabled || !trusted || !/^[\w-]{1,64}$/.test(tenant)
      || token.length < 32 || !ctx.gameId || !ctx.clientId || !ctx.exerciseId || !ctx.clientPhone
      || !/^Bearer \S+$/i.test(msg.req?.headers?.authorization || '')) return stop();
    msg._seatHttp = { stage, restore, payload: msg.payload, method: msg.method, url: msg.url,
      headers: msg.headers, statusCode: msg.statusCode, requestTimeout: msg.requestTimeout };
    msg.method = 'POST';
    msg.url = base + '/' + encodeURIComponent(tenant) + '/legacy-games/' + encodeURIComponent(ctx.gameId) + '/roster-commands';
    msg.headers = {
      Authorization: msg.req.headers.authorization,
      'X-Phub-Legacy-Roster-Token': token,
      'Idempotency-Key': ctx.seat.id + '-' + stage,
      'Content-Type': 'application/json',
    };
    msg.payload = { command: 'SPLIT_CHECKOUT', reservationId: ctx.seat.id, clientId: ctx.clientId,
      clientPhone: ctx.clientPhone, exerciseId: ctx.exerciseId, paymentRef: ctx.paymentRef, ...(result ? { result } : {}) };
    msg.followRedirects = false;
    msg.maxRedirects = 0;
    msg.requestTimeout = 8000;
    delete msg.statusCode;
    return [msg, null, null, null];
  };
  if (phase === 'prepare') {
    const output = run();
    const ctx = msg._splitCtx;
    if (!enabled || ctx?.action !== 'join' || !(output?.[0] || output?.[3])) return output;
    ctx.seat = { id: msg._splitJoinBody.reservationId };
    if (ctx.paymentMode === 'subscription' && ![msg.req.headers['idempotency-key'],
      msg.req.headers['Idempotency-Key'], msg.req.query?.operationId].includes(ctx.seat.id)) return stop();
    ctx.operationId = ctx.seat.id;
    return dispatch(ctx, 'CLAIMED', output[0] ? 'http' : 'cache');
  }
  const ctx = msg._splitCtx;
  if (!ctx?.seat) {
    if (msg._seatHttp || msg._seatFinalize || (enabled && ctx?.action === 'join')) return stop();
    return run();
  }
  if (!enabled || ctx.action !== 'join') return stop();
  if (msg._seatHttp) {
    const { stage, restore, ...saved } = msg._seatHttp;
    const p = msg.payload;
    if (msg.error || Number(msg.statusCode) !== 200 || p?.stage !== stage || p.reservationId !== ctx.seat.id
      || !(Date.parse(p.expiresAt) > Date.now()) || (ctx.seat.until && p.expiresAt !== ctx.seat.until)) {
      return stop('SPLIT_CHECKOUT_UNVERIFIED');
    }
    ctx.deadlineAt = ctx.seat.until = p.expiresAt;
    delete msg._seatHttp;
    delete msg.responseUrl;
    delete msg.redirectList;
    Object.assign(msg, saved);
    if (stage === 'BOUND') {
      msg.headers = replyHeaders();
      return [null, msg];
    }
    if (restore === 'http') return [msg];
  }
  if (!(Date.parse(ctx.seat.until) > Date.now())) return stop('GAME_RESERVATION_EXPIRED');
  const output = msg._seatFinalize ? [null, msg] : run();
  delete msg._seatFinalize;
  const response = output?.[1];
  if (!response) return output;
  if (response.error || ![200, 201].includes(Number(response.statusCode))) {
    response.headers = replyHeaders();
    if (Number(response.statusCode) === 202 || Number(response.statusCode) >= 400) return [null, response];
    return stop();
  }
  if (response !== msg) {
    msg.payload = response.payload;
    msg.statusCode = response.statusCode;
  }
  msg.headers = replyHeaders();
  const p = msg.payload;
  const subscription = p?.selectedPaymentMode === 'subscription' && !p.transactionId && !p.paymentUrl && p.toPayMinor === 0;
  if (!p?.bookingId || (p.exerciseId && p.exerciseId !== ctx.exerciseId)
    || (p.gameId && p.gameId !== ctx.gameId) || (p.operationId && p.operationId !== ctx.operationId)
    || (p.paymentRef && p.paymentRef !== ctx.paymentRef)
    || (!subscription && (!p.transactionId || !Number.isSafeInteger(p.toPayMinor) || p.toPayMinor <= 0))) {
    return stop('SPLIT_CHECKOUT_INCOMPLETE');
  }
  p.deadlineAt = ctx.seat.until;
  return dispatch(ctx, 'BOUND', 'response', {
    bookingId: p.bookingId, operationType: subscription ? 'SUBSCRIPTION_BOOKING' : 'TRANSACTION',
    operationId: subscription ? p.bookingId : p.transactionId, amountMinor: p.toPayMinor,
  });
}

export function withSplitSeat(source, phase) {
  if (!['prepare', 'router', 'finalize'].includes(phase) || source.includes('function splitSeat(')) {
    throw Error('Unexpected split seat source');
  }
  return 'return (' + splitSeat.toString() + ')(msg, typeof env === "undefined" ? undefined : env, '
    + JSON.stringify(phase) + ', () => {\n' + source + '\n});\n';
}
