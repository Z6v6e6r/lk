// These functions are embedded into the reviewed LK1 Node-RED graph. The
// request body is never used as evidence or as a source of phase markers.
export function beginVisitCheck(ctx, bookingIds, msg) {
  if (ctx.visitAdmission) {
    const admitted = ctx.visitAdmission;
    delete ctx.visitAdmission;
    return admitted.key === ctx.operationKey && admitted.version === ctx.membershipVersion
      && admitted.target === ctx.targetClientId && admitted.exercise === ctx.exerciseId
      && JSON.stringify(admitted.ids) === JSON.stringify(bookingIds) ? 'continue' : 'reject';
  }
  // Existing staff discovery permits NONE only. Organizer removal has its
  // own owner/admission/intent protocol, including the legacy balance proof.
  if (ctx.vivaTargetMode === 'NONE' || ctx.localAlreadyApplied || ctx.mode === 'ORGANIZER_TARGET'
    || (ctx.mode === 'STAFF_TARGET' && ctx.requestedRefundMethod === 'NONE')) return 'continue';
  if (!['SELF', 'STAFF_TARGET'].includes(ctx.mode) || !ctx.exerciseId || !ctx.targetClientId
    || !ctx.upstreamAuthHeader || !bookingIds.length || ctx.backgroundRetry
    || bookingIds.some(id => typeof id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(id))
    || new Set(bookingIds.map(id => id.toLowerCase())).size !== bookingIds.length) return 'reject';
  ctx.visitLookup = true;
  msg.payload = { _id: ctx.operationKey };
  return 'lookup';
}

export function routeVisitLookup(ctx, msg) {
  delete ctx.visitLookup;
  if (msg.error || !Array.isArray(msg.payload) || msg.payload.length > 1) return 'reject';
  const existing = msg.payload[0];
  if (msg.payload.length) {
    if (!existing || existing._id !== ctx.operationKey || existing.gameId !== ctx.gameId
      || existing.operationId !== ctx.operationId || existing.exerciseId !== ctx.exerciseId
      || existing.mode !== ctx.mode || existing.targetClientId !== ctx.targetClientId
      || existing.membershipVersion !== ctx.membershipVersion
      || (ctx.mode === 'SELF' && existing.actorClientId !== ctx.actorClientId)) return 'reject';
    // Receipt replay and recovery of already dispatched operations must not
    // require a still-active booking. Keep the existing state machine.
    return 'resume';
  }
  ctx.visitCheck = { phase: 'begin', requested: ctx.requestedRefundMethod, index: 0, seats: [] };
  msg.payload = undefined;
  return 'check';
}

// The same checks are used on the read-only path and again under the
// existing operation claim. A nested booking alone cannot establish count.
export function leaveEvidence(ctx, api) {
  const { bookingId, subscriptionId, instanceId, cancelled, complete, rows } = api;
  const norm = v => typeof v === 'string' ? v.trim().toLowerCase() : '';
  const count = row => {
    const values = [row.count, row.visitCount, row.visitsCount].filter(v => v != null);
    if (!values.length) return null;
    const parsed = values.map(v => typeof v === 'string' && /^[1-9]\d*$/.test(v) ? Number(v) : v);
    return parsed.every(v => Number.isSafeInteger(v) && v > 0 && v === parsed[0]) ? parsed[0] : false;
  };
  const consistent = (expected, ...values) => values.every(v => v == null
    || (norm(v) !== '' && norm(v) === norm(expected)));
  const ownerMatches = r => consistent(ctx.targetClientId, r.client?.id, r.clientId, r.playerId, r.userId);
  const validSeat = (r, id, sub, checkVisit = true) => r && ownerMatches(r)
    && consistent(id, r.id, r.bookingId, r.uuid)
    && consistent(ctx.exerciseId, r.exercise?.id, r.exercise?.uuid, r.exerciseId, r.vivaExerciseId, r.timetable?.exerciseId)
    && consistent(sub, r.clientSubscriptionId, r.clientSubId, r.subscription?.clientSubscriptionId, r.subscription?.subscriptionId)
    && (!checkVisit || (!r.isFamilyBooking && !r.isGroupBooking && !r.visitConfirmed));
  const validSubscription = (payload, id, visits, sub) => {
    if (!complete(payload, 200)) return null;
    const all = rows(payload);
    const owners = all.filter(r => Array.isArray(r.bookings)
      && r.bookings.some(b => bookingId(b) === norm(id)));
    if (owners.length !== 1) return null;
    const owner = owners[0], instance = instanceId(owner);
    if (!norm(instance) || !ownerMatches(owner) || !consistent(instance, sub, owner.clientSubscriptionId, owner.subscriptionId)
      || all.filter(r => norm(instanceId(r)) === norm(instance)).length !== 1
      || !Number.isSafeInteger(owner.visitsLeft) || owner.visitsLeft < 0) return null;
    const exact = owner.bookings.filter(b => bookingId(b) === norm(id));
    if (exact.length !== 1 || cancelled(exact[0]) || !validSeat(exact[0], id, instance)
      || !consistent(instance, subscriptionId(exact[0]))) return null;
    const nested = count(exact[0]);
    return nested == null || nested === visits ? instance : null;
  };
  return { norm, count, consistent, validSeat, validSubscription };
}

export function checkLeaveVisits(ctx, msg, api) {
  const { activeUrl, optionsUrl, subscriptionsUrl, serviceHeader, complete, rows, bookingId, clientId,
    exerciseId, subscriptionId, cancelled, resolveOptions, upstream, fail } = api;
  const state = ctx.visitCheck;
  const ids = ctx.initialBookingIds;
  const { norm, count, validSeat, validSubscription, consistent } = api.evidence;
  const limit = ctx.mode === 'SELF' ? 1000 : 200;
  const clean = () => {
    for (const k of ['headers', 'url', 'method', 'responseUrl', 'responseCookies', 'redirectList',
      'requestTimeout', 'followRedirects', 'statusCode', 'error', 'payload']) delete msg[k];
  };
  const stop = (missing = false) => {
    clean();
    delete ctx.visitCheck;
    return missing
      ? fail(ctx, 409, 'CONFLICT', 'Не удалось подтвердить число посещений для возврата. Запись сохранена — обратитесь в поддержку.', 'NEEDS_VISIT_COUNT')
      : fail(ctx, 409, 'CONFLICT', 'Не удалось проверить запись в Viva. Обновите игру и повторите выход.');
  };
  const get = (phase, url, auth) => {
    if (!auth) return stop();
    clean();
    state.phase = phase;
    state.url = url;
    msg.followRedirects = false;
    msg.requestTimeout = 8000;
    return upstream(ctx, 'GET', url, undefined, auth);
  };
  const next = () => {
    if (state.index < state.seats.length) {
      return get('options', optionsUrl(state.seats[state.index].id), ctx.upstreamAuthHeader);
    }
    clean();
    if (!state.requested) ctx.autoVisitMethods = state.seats.map(s => ({ id: s.id, method: s.method }));
    delete ctx.visitCheck;
    ctx.visitAdmission = { key: ctx.operationKey, version: ctx.membershipVersion,
      target: ctx.targetClientId, exercise: ctx.exerciseId, ids: [...ids] };
    msg._splitLeaveCtx = ctx;
    return [null, null, null, null, null, null, msg];
  };
  if (state.phase === 'begin') return get('active', activeUrl, ctx.upstreamAuthHeader);
  if (msg.error || msg.statusCode !== 200 || msg.responseUrl !== state.url || msg.method !== 'GET') return stop();
  if (state.phase === 'active' || state.phase === 'history') {
    const history = state.phase === 'history';
    if (!complete(msg.payload, limit)) return stop();
    const page = rows(msg.payload);
    const self = ctx.mode === 'SELF';
    if (page.some(row => !cancelled(row) && (self ? exerciseId(row) === norm(ctx.exerciseId)
      : clientId(row) === norm(ctx.targetClientId)) && !ids.some(id => norm(id) === bookingId(row)))) return stop();
    for (const id of ids) {
      const exact = page.filter(row => bookingId(row) === norm(id));
      if (!history && (!exact.length || exact.every(cancelled))) continue;
      const row = exact[0];
      if (exact.length !== 1 || cancelled(row) !== history || !validSeat(row, id, subscriptionId(row), false)
        || (self ? !exerciseId(row) : !clientId(row))) return stop();
      if (!history) state.seats.push({ id, eligible: validSeat(row, id, subscriptionId(row)), visits: count(row), subscription: subscriptionId(row) });
    }
    if (!history && state.seats.length === 0) return get('history', api.historyUrl, ctx.upstreamAuthHeader);
    if (!history && state.seats.length !== ids.length) return stop();
    return next();
  }
  const seat = state.seats[state.index];
  if (!seat) return stop();
  if (state.phase === 'options') {
    const selected = resolveOptions(msg.payload, state.requested);
    if (!selected || !consistent(seat.id, msg.payload.bookingId, msg.payload.booking?.id)) return stop();
    seat.method = selected.refundMethod;
    if (ids.length === 1) ctx.requestedRefundMethod = seat.method;
    if (state.index && (seat.method === 'SERVICE') !== (state.seats[0].method === 'SERVICE')) return stop(true);
    if (selected.refundMethod !== 'SERVICE') {
      if (ctx.subscriptionVisitCount && (!seat.eligible
        || (seat.visits != null && seat.visits !== ctx.subscriptionVisitCount))) return stop();
      if (ctx.clientSubscriptionId && !consistent(ctx.clientSubscriptionId, seat.subscription)) return stop();
      state.index++;
      return next();
    }
    // Never use another seat's scalar, duration, remaining balance or a
    // requested refund as evidence of how many visits were debited.
    const local = ctx.subscriptionVisitCount;
    if (ids.length === 1 && seat.visits == null && Number.isSafeInteger(local) && local > 0) seat.visits = local;
    if (!seat.visits || (local != null && local !== seat.visits) || !seat.eligible || (ctx.clientSubscriptionId
      && !consistent(ctx.clientSubscriptionId, seat.subscription))) return stop(true);
    const header = serviceHeader();
    if (!header) return stop(true);
    return get('subscription', subscriptionsUrl, header);
  }
  if (state.phase !== 'subscription') return stop();
  const instance = validSubscription(msg.payload, seat.id, seat.visits, seat.subscription || ctx.clientSubscriptionId);
  if (!instance) return stop(true);
  if (ids.length > 1) ctx.requestedRefundMethod = 'SERVICE';
  ctx.subscriptionVisitCount = seat.visits;
  ctx.clientSubscriptionId = instance;
  state.index++;
  return next();
}

// A delayed balance update can make consecutive snapshots identical. One
// increase cannot prove two returns, even if both bookings disappeared.
export function fullVisitReturn(ctx, checks, visitsLeft) {
  const ids = ctx.initialBookingIds;
  if (checks.length !== ids.length || new Set(ids).size !== ids.length || !ctx.clientSubscriptionId) return false;
  const before = checks[0]?.visitsLeftBefore;
  if (!Number.isSafeInteger(before) || before < 0 || !Number.isSafeInteger(visitsLeft)) return false;
  let required = before;
  for (const id of ids) {
    const matches = checks.filter(check => check?.bookingId === id);
    if (matches.length !== 1) return false;
    const check = matches[0];
    if (check.clientSubscriptionId !== ctx.clientSubscriptionId
      || !Number.isSafeInteger(check.expectedReturnCount) || check.expectedReturnCount < 1) return false;
    required += check.expectedReturnCount;
  }
  return Number.isSafeInteger(required) && visitsLeft >= required;
}
