// Serialized into the existing Node-RED function nodes. Only the internal
// HTTP leg carries the integration credential. No user-owned callback URL.
function splitSeat(msg, env, phase, runtimeNode, run) {
  if (phase === 'router' && msg._seatStatusProbe === true) {
    // No HTTP response to the original browser and absolutely no checkout retry.
    if (msg.error || msg.statusCode !== 200) runtimeNode?.warn('LK1_SPLIT_STATUS_UNRESOLVED');
    return null;
  }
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
    if (msg._legacyPaymentConfirmTrusted && msg._splitCtx?.cardProof && msg._visitReadDone) return [msg];
    // Some successful HUB continuations remove _subscriptionBooking before
    // returning to the split router. Keep just the server decision on this seat.
    const hub = msg._subscriptionBooking;
    const split = msg._splitCtx;
    const count = hub?.lk1?.decision?.subscriptionVisitCount;
    if (split?.seat?.visit && [0, 1].includes(count) && hub.tenantKey
      && hub.actorClientId === split.clientId && hub.operationId === split.seat.id
      && hub.clientSubscriptionId === split.seat.visit.clientSubscriptionId) {
      split.seat.hub = {count, tenantKey:hub.tenantKey};
    }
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
      || token.length < 32 || !ctx.gameId || !ctx.clientId || (stage !== 'LOOKUP' && (!ctx.exerciseId || !ctx.clientPhone))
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
    msg.payload = stage === 'LOOKUP' ? { command: 'MY_ROSTER', proofReservationId: ctx.seat.id } : { command: 'SPLIT_CHECKOUT', reservationId: ctx.seat.id, clientId: ctx.clientId,
      clientPhone: ctx.clientPhone, exerciseId: ctx.exerciseId, paymentRef: ctx.paymentRef,
      ...(result ? { result } : ctx.seat.visit ? { visit: ctx.seat.visit } : {}) };
    msg.followRedirects = false;
    msg.maxRedirects = 0;
    msg.requestTimeout = 8000;
    delete msg.statusCode;
    return [msg, null, null, null];
  };
  if (phase === 'prepare') {
    const output = run();
    const ctx = msg._splitCtx;
    if (enabled && msg._legacyPaymentConfirmTrusted && ctx?.action === 'confirm_payment'
      && ctx.operationType === 'TRANSACTION' && (output[0] || output[3])) {
      // Only the canonical checkout knows if the payment also requires a visit.
      return dispatch({ ...ctx, seat: { id: ctx.reservationId } }, 'LOOKUP', output[0] ? 'http' : 'cache');
    }
    if (!enabled || ctx?.action !== 'join' || !(output?.[0] || output?.[3])) return output;
    ctx.seat = { id: msg._splitJoinBody.reservationId };
    if (ctx.paymentMode === 'subscription' && ![msg.req.headers['idempotency-key'],
      msg.req.headers['Idempotency-Key'], msg.req.query?.operationId].includes(ctx.seat.id)) return stop();
    if (ctx.paymentMode === 'subscription') {
      if (!/^[a-z0-9][a-z0-9._:-]{0,199}$/i.test(ctx.clientSubscriptionId || '')
        || !Number.isSafeInteger(ctx.subscriptionVisitCount) || ctx.subscriptionVisitCount < 1) return stop();
      ctx.seat.visit = { clientSubscriptionId: ctx.clientSubscriptionId, count: ctx.subscriptionVisitCount };
    }
    ctx.operationId = ctx.seat.id;
    return dispatch(ctx, 'CLAIMED', output[0] ? 'http' : 'cache');
  }
  const ctx = msg._splitCtx;
  if (enabled && msg._seatHttp?.stage === 'LOOKUP' && ctx?.action === 'confirm_payment') {
    const { restore, ...saved } = msg._seatHttp;
    delete saved.stage;
    const owner = msg.payload;
    if (msg.error || Number(msg.statusCode) !== 200 || owner?.legacyGameId !== ctx.gameId
        || owner.clientId !== ctx.clientId) return stop();
    const seat = owner.dispatched;
    if (!seat || seat.reservationId !== ctx.reservationId || seat.checkout?.operationId !== ctx.operationId ||
        seat.checkout.bookingId !== ctx.bookingId || seat.checkout.operationType !== 'TRANSACTION') return stop();
    ctx.requiresVisit = seat.requiresVisit === true;
    ctx.hubTenant = seat.hubTenant;
    delete msg._seatHttp;
    delete msg.responseUrl;
    delete msg.redirectList;
    Object.assign(msg, saved);
    if (restore === 'http') return [msg];
  }
  if (msg._legacyPaymentConfirmTrusted && ctx?.cardProof && msg._visitReadDone) {
    if (!msg._visitProof) return stop('LEGACY_VISIT_INVALID');
    msg._verifiedPaymentEvidence = { ...ctx.cardProof, visit: msg._visitProof };
    return [null, null, null, null, msg];
  }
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
      // The service only calls its own confirmation endpoint. A restart or
      // expired session leaves the durable original attempt for manual review.
      const port = read('LK1_SPLIT_CONFIRM_LOOPBACK_PORT');
      const remaining = Date.parse(ctx.seat.until) - Date.now();
      if (/^[1-9]\d{3,4}$/.test(port) && Number(port) <= 65535 && remaining <= 1200000
        && typeof runtimeNode?.send === 'function') {
        const { operationType, operationId, bookingId } = ctx.seat.locator;
        const request = {
          _seatStatusProbe: true, method: 'POST',
          url: 'http://127.0.0.1:' + port + '/lk/games/' + encodeURIComponent(ctx.gameId) + '/roster-payment-confirm',
          headers: { Authorization: msg.req.headers.authorization, 'Content-Type': 'application/json',
            'Idempotency-Key': 'seat-status-' + ctx.seat.id },
          payload: { reservationId: ctx.seat.id, operationType, operationId, bookingId, clientId:ctx.clientId },
          followRedirects:false,maxRedirects:0, requestTimeout:8000,
        };
        // Do not store credentials in the flow context, payment journal or logs.
        setTimeout(() => runtimeNode.send([request]), Math.max(100, remaining - 30000));
      }
      msg.headers = replyHeaders();
      return [null, msg];
    }
    if (restore === 'http') return [msg];
  }
  const expired = !(Date.parse(ctx.seat.until) > Date.now());
  const lateTransaction = ['transaction', 'transaction_lookup'].includes(ctx.step)
    && !msg.error && [200, 201].includes(Number(msg.statusCode));
  if (expired && !msg._seatFinalize && !lateTransaction) return stop('GAME_RESERVATION_EXPIRED');
  const output = msg._seatFinalize ? [null, msg] : run();
  delete msg._seatFinalize;
  const response = output?.[1];
  if (expired && !response) {
    // At most a read of the transaction whose POST already completed. Do not
    // restart booking or return a checkout link after the hold is gone.
    if (lateTransaction && ctx.step === 'transaction_lookup' && output?.[0] === msg
      && msg.method === 'GET' && ctx.transactionId
      && msg.url === 'https://api.vivacrm.ru/api/v1/transactions/' + encodeURIComponent(ctx.transactionId)) return [msg];
    return stop('GAME_RESERVATION_EXPIRED');
  }
  if (!response) return output;
  if (expired && (response.error || ![200, 201].includes(Number(response.statusCode)))) return stop('GAME_RESERVATION_EXPIRED');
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
  if (ctx.seat.visit && !subscription && !ctx.seat.hub) return stop('SPLIT_VISIT_BINDING_MISSING');
  p.deadlineAt = ctx.seat.until;
  ctx.seat.locator = {
    ...(ctx.seat.hub ? {hub:ctx.seat.hub} : {}),
    bookingId: p.bookingId, operationType: subscription ? 'SUBSCRIPTION_BOOKING' : 'TRANSACTION',
    operationId: subscription ? p.bookingId : p.transactionId, amountMinor: p.toPayMinor,
  };
  return dispatch(ctx, 'BOUND', 'response', ctx.seat.locator);
}

export function withSplitSeat(source, phase, handoffOnly = false) {
  if (!['prepare', 'router', 'finalize'].includes(phase) || source.includes('function splitSeat(')) {
    throw Error('Unexpected split seat source');
  }
  // The LEVEL graph can also carry unassigned legacy operations. Do not
  // require a canonical seat on these or change the historical release output.
  if (handoffOnly) {
    return 'const runLevelSplit = () => {\n' + source + '\n};\n'
      + 'if (!(msg._levelSeatRead === true || msg._splitCtx?.seat || msg._seatHttp || msg._seatStatusProbe'
      + ' || msg._legacyPaymentConfirmTrusted || msg._seatFinalize)) return runLevelSplit();\n'
      + 'return (' + splitSeat.toString() + ')(msg, env, ' + JSON.stringify(phase)
      + ', typeof node === "undefined" ? undefined : node, runLevelSplit);\n';
  }
  return 'return (' + splitSeat.toString() + ')(msg, typeof env === "undefined" ? undefined : env, '
    + JSON.stringify(phase) + ', typeof node === "undefined" ? undefined : node, () => {\n' + source + '\n});\n';
}
