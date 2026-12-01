// The journal never retries a provider POST after the corresponding intent is durable.
const r3CashPostBinding = "DIRECT_POST_ACK_V1";
const r3CashPhases = ["create_exercise", "create_booking", "transaction"];
const r3CashDbOptions = { writeConcern: { w: "majority", j: true } };
const r3CashRecord = value => Boolean(value && typeof value === "object" && !Array.isArray(value));
const r3CashDigest = value => splitCreateTimingCrypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
const r3CashCanonical = value => {
  if (Array.isArray(value)) return value.map(r3CashCanonical);
  if (!r3CashRecord(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, r3CashCanonical(value[key])]));
};
const r3CashText = value => typeof value === "string" && value.trim() ? value.trim() : null;
const r3CashKeyValid = value => typeof value === "string" && /^[A-Za-z0-9._:-]{8,200}$/.test(value);
const r3CashEcho = (values, expected, required = true) => {
  const present = values.filter(value => value !== undefined);
  return (!required || present.length > 0) && present.every(value => value === expected);
};
const r3CashExactId = values => {
  const present = values.filter(value => value !== undefined);
  return r3CashText(present[0]) && r3CashEcho(present, present[0]) ? present[0] : null;
};
const r3CashResponse = (status, payload) => {
  msg.statusCode = status;
  msg.headers = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
    ...(status === 202 ? { "Retry-After": "2" } : {}) };
  msg.payload = payload;
  return [null, msg];
};
const r3CashPending = () => r3CashResponse(202, {
  state: "PENDING_CONFIRMATION", code: "SPLIT_CASH_RECONCILIATION_REQUIRED",
  operationId: msg._r3Cash?.key, message: "Результат оплаты требует сверки с Viva. Повторите проверку той же операции.",
});
const r3CashConflict = () => r3CashResponse(409, { code: "SPLIT_CASH_OPERATION_CONFLICT",
  message: "Ключ или цель операции уже связаны с другим запросом." });
const r3CashDb = (step, operation, args) => {
  msg._r3Cash.step = step;
  msg.operation = operation;
  msg.payload = args;
  delete msg.error;
  return [null, null, null, null, null, msg];
};
const r3CashForward = () => {
  const op = msg._r3Cash;
  delete msg._splitCtx;
  msg.payload = op.body;
  return op.action === "create"
    ? [null, null, null, null, null, null, msg]
    : [null, null, null, null, null, null, null, msg];
};
const r3CashStart = ingress => {
  const resumeOnly = ingress === "resume_create";
  const returnOnly = ingress === "return_join";
  const reconcileOnly = returnOnly || ingress === "reconcile_join";
  const action = resumeOnly ? "create" : reconcileOnly ? "join" : ingress;
  delete msg._r3CashIngress;
  const body = msg.payload;
  if (!r3CashRecord(body)) return r3CashResponse(400, { code: "SPLIT_CASH_REQUEST_INVALID" });
  if (!reconcileOnly && resolvePaymentMode(body.paymentMode || body.payMode || body.preferredPaymentMode) !== "one_time") {
    if (resumeOnly) return r3CashResponse(400, { code: "SPLIT_CASH_REQUEST_INVALID" });
    msg._r3Cash = { action, body };
    const outputs = r3CashForward();
    delete msg._r3Cash;
    return outputs;
  }
  const headers = msg.req?.headers ?? {};
  const declared = [headers["idempotency-key"], headers["Idempotency-Key"],
    msg.req?.query?.operationId, body.operationId].filter(value => value !== undefined);
  const key = declared[0] ?? body.paymentRef;
  if (!r3CashKeyValid(key) || !declared.every(value => value === key)
    || (body.paymentRef != null && !r3CashKeyValid(body.paymentRef))) {
    return r3CashResponse(400, { code: "SPLIT_CASH_OPERATION_ID_INVALID" });
  }
  const auth = headers.authorization ?? headers.Authorization;
  if (typeof auth !== "string" || !/^Bearer \S+$/i.test(auth)) {
    return r3CashResponse(401, { code: "SPLIT_CASH_AUTH_REQUIRED" });
  }
  const gameHint = returnOnly ? body.gameId : msg.req?.params?.gameId;
  const gameId = action === "join" ? r3CashText(gameHint) : null;
  if (returnOnly && gameHint != null && (!gameId || !/^[A-Za-z0-9._:-]{1,200}$/.test(gameId))) {
    return r3CashResponse(400, { code: "SPLIT_CASH_REQUEST_INVALID" });
  }
  if (action === "join" && !gameId && !returnOnly) return r3CashResponse(400, { code: "SPLIT_CASH_GAME_REQUIRED" });
  msg._r3Cash = { action, gameId, key, resumeOnly, reconcileOnly, returnOnly, id: "operation:" + r3CashDigest(key),
    paymentRef: body.paymentRef ?? key, body: { ...body, paymentRef: body.paymentRef ?? key },
    step: "profile" };
  const [request] = endUserRequest({ action, userAuthHeader: auth }, "/profile");
  request.followRedirects = false;
  delete request.responseUrl;
  return [null, null, null, null, null, null, null, null, null, request];
};
const r3CashAfterProfile = () => {
  const op = msg._r3Cash;
  const profile = msg.payload?.data ?? msg.payload;
  const actor = r3CashExactId([profile?.id, profile?.clientId, profile?.client?.id]);
  const phone = normalizePhone(profile?.phone || profile?.phoneNumber || profile?.client?.phone);
  if (msg.error || !isOk(msg.statusCode) || msg.url !== END_USER_API + "/profile"
    || msg.responseUrl !== msg.url || !actor || !phone
    || (op.body.clientId != null && op.body.clientId !== actor)
    || (!op.reconcileOnly && normalizePhone(op.body.clientPhone) !== phone)) {
    return r3CashResponse(403, { code: "SPLIT_CASH_ACTOR_MISMATCH" });
  }
  op.actor = actor;
  op.phone = phone;
  op.name = [profile?.firstName ?? profile?.client?.firstName, profile?.lastName ?? profile?.client?.lastName]
    .filter(r3CashText).join(" ").trim().slice(0, 120);
  const body = { ...op.body, clientId: actor, clientPhone: phone };
  const { operationId, ...intent } = body;
  op.body = body;
  op.fingerprint = r3CashDigest(r3CashCanonical([op.action, op.gameId, intent]));
  if (op.returnOnly) return r3CashDb("join_return_by_reference", "find", [{ $or: [{ _id: op.id },
    { paymentRef: op.paymentRef }, { "result.paymentRef": op.paymentRef }] },
    { limit: 2, maxTimeMS: 1500, readConcern: { level: "majority" } }]);
  return r3CashDb("operation_read", "findOne", [{ _id: op.id }, { readConcern: { level: "majority" } }]);
};
const r3CashMatch = (row, op) => row?._id === op.id && row.actor === op.actor && row.fingerprint === op.fingerprint;
const r3CashAdvance = (step, filter, set, unset = {}) => {
  const op = msg._r3Cash;
  return r3CashDb(step, "updateOne", [{ _id: op.id, actor: op.actor, fingerprint: op.fingerprint, ...filter },
    { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) }, r3CashDbOptions]);
};
const r3CashMatched = () => msg.payload?.acknowledged === true && msg.payload.matchedCount === 1
  && msg.payload.modifiedCount === 1;
const r3CashHttp = (ctx, step, method, path, body) => {
  msg._r3Cash.step = step;
  const [request] = r3CashRawAdmin(ctx, method, path, body);
  request.followRedirects = false;
  delete request.responseUrl;
  msg._r3Cash.request = { method, url: request.url, nonce: msg._r3Cash.stage?.nonce };
  return [null, null, null, null, null, null, null, null, null, request];
};
const r3CashBoundResponse = (method, exactPath) => {
  const request = msg._r3Cash.request;
  return request?.method === method && msg.method === method && msg.url === request.url
    && msg.responseUrl === request.url
    && (exactPath === undefined || request.url === ADMIN_API + exactPath);
};
const r3CashReadScope = () => r3CashDb("scope_read", "findOne",
  [{ _id: msg._r3Cash.scope }, { readConcern: { level: "majority" } }]);
const r3CashStageRead = (ctx, stage, step) => {
  const { phase, intent } = stage;
  const path = phase === "create_exercise"
    ? "/exercises?date=" + encodeURIComponent(intent.date) + "&includeCanceled=true&page=0&size=200"
    : "/exercises/" + encodeURIComponent(intent.exerciseId) + "/bookings?showCancelled=true&page=0&size=100";
  return r3CashHttp(ctx, step, "GET", path);
};
const r3CashPage = () => {
  const body = msg.payload;
  return !msg.error && r3CashBoundResponse("GET") && isOk(msg.statusCode) && Array.isArray(body?.content) && body.last === true
    && body.number === 0 && body.totalElements === body.content.length
    && (body.numberOfElements === undefined || body.numberOfElements === body.content.length)
    && (body.totalPages === undefined || body.totalPages === 1 || (body.totalPages === 0 && !body.content.length))
    && ![body.items, body.bookings, body.data, body.results].some(value => value !== undefined)
    && body.content.every(r3CashRecord)
    ? body.content : null;
};
const r3CashExerciseId = row => r3CashExactId([row.id, row.exerciseId, row.uuid]);
const r3CashSameSlot = (row, intent) => {
  const from = Date.parse(row.timeFrom);
  const to = Date.parse(row.timeTo);
  return [row.roomId, row.room?.id].includes(intent.roomId)
    && from < Date.parse(intent.timeTo) && to > Date.parse(intent.timeFrom);
};
const r3CashExercise = (row, intent) => r3CashExerciseId(row)
  && r3CashEcho([row.roomId, row.room?.id], intent.roomId)
  && r3CashEcho([row.studioId, row.studio?.id], intent.studioId)
  && r3CashEcho([row.directionId, row.direction?.id], intent.directionId)
  && r3CashEcho([row.typeId, row.type?.id], intent.typeId)
  && Date.parse(row.timeFrom) === Date.parse(intent.timeFrom) && Date.parse(row.timeTo) === Date.parse(intent.timeTo)
  && ![row.isCancelled, row.cancelled, row.canceled, row.cancelledAt, row.canceledAt].some(Boolean)
  && !/cancel/i.test(String(row.status ?? row.state ?? ""));
const r3CashBookingId = row => r3CashExactId([row.id, row.uuid, row.bookingId]);
const r3CashBaselineClear = (phase, rows, intent) => {
  if (phase === "create_exercise") {
    return rows.every(row => r3CashExerciseId(row) && r3CashExactId([row.roomId, row.room?.id])
      && Date.parse(row.timeFrom) < Date.parse(row.timeTo) && !r3CashSameSlot(row, intent));
  }
  return rows.every(row => {
    const actor = r3CashExactId([row.clientId, row.client?.id]);
    return r3CashBookingId(row) && actor && (actor !== intent.actor
      || r3CashEcho([row.isCancelled, row.cancelled, row.canceled], true));
  });
};
const r3CashBoundCheckpoint = checkpoint => checkpoint?.binding === r3CashPostBinding && r3CashText(checkpoint.data?.id);
const r3CashTrustedHistory = row => Object.values(row.checkpoints ?? {}).every(r3CashBoundCheckpoint)
  && (!row.result || (r3CashBoundCheckpoint(row.checkpoints?.create_booking)
    && r3CashBoundCheckpoint(row.checkpoints?.transaction)));

const r3CashBooking = (row, intent, tx = null) => r3CashBookingId(row)
  && r3CashEcho([row.clientId, row.client?.id], intent.actor)
  && r3CashEcho([row.exerciseId, row.exercise?.id], intent.exerciseId)
  && r3CashEcho([row.studioId, row.studio?.id], intent.studioId, false)
  && r3CashEcho([row.isCancelled, row.cancelled, row.canceled], false)
  && !row.cancelledAt && !row.canceledAt && !row.archivedAt
  && ![row.status, row.state, row.bookingStatus].some(value => /cancel|archiv|delet|expir/i.test(String(value ?? "")))
  && !row.clientSubscriptionId && !row.subscriptionId
  && (tx?.status === "PAID"
    ? ["ON_PLACE", "ONE_TIME"].includes(row.paymentType)
      && r3CashEcho([row.transactionId, row.transaction?.id, row.transactionStatus?.transactionId], tx.id, false)
    : row.paymentType === "ON_PLACE" && !row.visitConfirmed && row.paid !== true)
  && (intent.spot == null || row.spot === intent.spot);
const r3CashCheckBooking = (ctx, step) => {
  const op = msg._r3Cash;
  const booking = op.row.checkpoints?.create_booking;
  if (!r3CashBoundCheckpoint(booking)) return r3CashPending();
  return r3CashHttp(ctx, step, "GET",
    "/clients/" + encodeURIComponent(op.actor) + "/bookings/" + encodeURIComponent(booking.data.id));
};
const r3CashActiveBooking = (op, row, tx) => {
  const booking = op.row.checkpoints?.create_booking;
  return r3CashBoundCheckpoint(booking) && r3CashBoundResponse("GET",
    "/clients/" + encodeURIComponent(op.actor) + "/bookings/" + encodeURIComponent(booking.data.id))
    && isOk(msg.statusCode) && r3CashRecord(row) && r3CashBookingId(row) === booking.data.id
    && r3CashBooking(row, booking.intent, tx);
};
const r3CashMoneyIds = value => Array.isArray(value) ? value.flatMap(r3CashMoneyIds)
  : r3CashRecord(value) ? [r3CashExactId([value.id, value.bookingId, value.clientBookingId])] : [value];
const r3CashTransactionBookings = row => {
  const line = Array.isArray(row.products) && row.products.length === 1 ? row.products[0] : null;
  return [row.bookingId, row.bookingIds, row.paymentBookingIds,
    line?.bookingId, line?.bookingIds, line?.clientBookingId, line?.paymentBookingIds,
    ...(Array.isArray(line?.pricingDetails) ? line.pricingDetails.map(detail => detail?.clientBookingId ?? detail?.bookingId) : [])]
    .filter(value => value !== undefined).flatMap(r3CashMoneyIds);
};
const r3CashRefunded = value => Boolean(value.refunded || value.refundedAt || value.refundDate
  || value.refund || value.refundSum || value.refundedAmountMinor
  || (value.transactionRefunds != null && (!Array.isArray(value.transactionRefunds) || value.transactionRefunds.length)));
const r3CashCardAgrees = (cards, field, states) => cards.every(card => card[field] === undefined
  || (typeof card[field] === "string" && states.includes(card[field].trim().toUpperCase())));
const r3CashTransaction = (row, intent) => {
  const line = Array.isArray(row.products) && row.products.length === 1 ? row.products[0] : null;
  const status = row.status ?? row.transactionStatus;
  const cards = [row.cardPaymentInfo, row.cardPaymentStatus].filter(r3CashRecord);
  const statuses = [row.status, row.state, row.paymentStatus, row.transactionStatus];
  const id = r3CashExactId([row.id, row.transactionId]);
  if (!id || !r3CashEcho([row.clientId, row.client?.id], intent.actor)
    || !r3CashEcho([row.exerciseId, row.exercise?.id], intent.exerciseId, false)
    || !r3CashEcho([row.studioId, row.studio?.id], intent.studioId, false)
    || !r3CashEcho(r3CashTransactionBookings(row), intent.bookingId) || !line
    || line.id !== intent.productId || line.type !== intent.productType || line.count !== 1 || line.discount !== intent.discount
    || !r3CashEcho([row.toPay, row.toPayMinor], intent.amount) || (row.currency !== undefined && row.currency !== "RUB")
    || !["PAID", "UNPAID"].includes(status) || !r3CashEcho(statuses, status)
    || row.cancelled || row.canceled || [row, line, ...cards].some(r3CashRefunded)) return null;
  const paymentUrl = r3CashExactId([row.paymentUrl, row.paymentLink, ...cards.flatMap(card => [card.paymentUrl, card.paymentLink])]);
  const paidAmountsAgree = [row, ...cards].every(value =>
    r3CashEcho([value.paidAmount, value.paidAmountMinor, value.settledAmountMinor], status === "PAID" ? intent.amount : 0, false));
  if (!paidAmountsAgree) return null;
  if (status === "UNPAID" && (row.paid === true || row.paidAt || row.paymentDate || row.deposit
    || !r3CashCardAgrees(cards, "status", ["NEW", "UNPAID", "PENDING"])
    || !r3CashCardAgrees(cards, "originalStatus", ["NEW", "PENDING", "CREATED"])
    || !paymentUrl || !/^https:\/\/[a-z0-9.-]+(?::[0-9]+)?(?:[/?#][^\s\\]*)?$/i.test(paymentUrl))) return null;
  const settled = ["PAID", "CONFIRMED", "SUCCESS", "SUCCEEDED", "CAPTURED", "COMPLETED", "APPROVED"];
  if (status === "PAID" && (row.paid === false || !r3CashCardAgrees(cards, "status", settled)
    || !r3CashCardAgrees(cards, "originalStatus", settled))) return null;
  return { id, status, toPay: intent.amount, paymentUrl: status === "PAID" ? null : paymentUrl,
    paymentDueDate: row.paymentDueDate ?? null };
};
const r3CashIntent = (ctx, body) => {
  if (ctx.step === "create_exercise") return { date: ctx.date, studioId: ctx.verifiedStudioId,
    roomId: body.roomId, timeFrom: body.timeFrom, timeTo: body.timeTo, directionId: body.directionId, typeId: body.typeId,
    maxClientsCount: body.maxClientsCount };
  if (ctx.step === "create_booking") return { actor: msg._r3Cash.actor, exerciseId: ctx.exerciseId,
    studioId: ctx.verifiedStudioId, spot: body.spot ?? null };
  const line = body.products?.[0];
  return { actor: msg._r3Cash.actor, exerciseId: ctx.exerciseId, studioId: ctx.studioId,
    bookingId: ctx.bookingId, productId: line?.id, productType: line?.type, discount: line?.discount,
    amount: ctx.shareAmountMinor };
};
const r3CashCheckpoint = data => {
  const op = msg._r3Cash;
  const stage = op.stage;
  op.checkpoint = { binding: r3CashPostBinding, fingerprint: stage.fingerprint, data, intent: stage.intent,
    ...(stage.game ? { game: stage.game, requestFingerprint: stage.requestFingerprint } : {}) };
  const filter = { "inFlight.nonce": stage.nonce };
  if (stage.phase === "transaction") filter["inFlight.providerAckId"] = data.id;
  return r3CashAdvance("checkpoint_ack", filter,
    { ["checkpoints." + stage.phase]: op.checkpoint }, { inFlight: "" });
};
const r3CashReadAcknowledgedTransaction = ctx => {
  const stage = msg._r3Cash.stage;
  const id = r3CashText(stage.providerAckId);
  return stage.phase === "transaction" && stage.binding === r3CashPostBinding && id
    ? r3CashHttp(ctx, "transaction_read", "GET", "/transactions/" + encodeURIComponent(id))
    : r3CashPending();
};
const r3CashResume = (phase, data) => {
  msg._r3Cash.step = "legacy";
  msg._r3Cash.playback = phase;
  msg.statusCode = 200;
  msg.payload = data;
  delete msg.error;
  return [null, null, null, null, null, null, null, null, msg];
};
const r3CashStage = (ctx, method, path, body) => {
  const op = msg._r3Cash;
  if (!op?.actor || method !== "POST" || !r3CashPhases.includes(ctx.step)) return null;
  if (ctx.clientId && ctx.clientId !== op.actor) return r3CashConflict();
  ctx.clientId = op.actor;
  ctx.operationId = op.key;
  ctx.paymentRef = op.body.paymentRef;
  const phase = ctx.step;
  if (op.action === "join" && phase === "transaction") {
    body = r3JoinRedirects(op, body);
    if (!body) return r3CashPending();
  }
  const intent = r3CashIntent(ctx, body);
  const fingerprint = r3CashDigest(r3CashCanonical([phase, path, body, intent]));
  const checkpoint = op.row.checkpoints?.[phase];
  if (checkpoint) {
    if (!r3CashBoundCheckpoint(checkpoint) || (checkpoint.requestFingerprint ?? checkpoint.fingerprint) !== fingerprint) return r3CashPending();
    if (phase === "transaction") return r3CashHttp(ctx, "refresh_transaction", "GET",
      "/transactions/" + encodeURIComponent(checkpoint.data.id));
    return r3CashResume(phase, checkpoint.data);
  }
  const inFlight = op.row.inFlight;
  if (inFlight) {
    if (inFlight.phase !== phase || (inFlight.requestFingerprint ?? inFlight.fingerprint) !== fingerprint) return r3CashPending();
    op.stage = inFlight;
    return r3CashReadAcknowledgedTransaction(ctx);
  }
  const stage = { phase, fingerprint, intent, binding: r3CashPostBinding, nonce: splitCreateTimingCrypto.randomUUID(), startedAt: new Date().toISOString() };
  op.stage = stage;
  op.dispatch = { path, body };
  if (phase !== "transaction") {
    op.scope = "subject:" + r3CashDigest(phase === "create_exercise"
      ? ["create", intent.roomId, Date.parse(intent.timeFrom), Date.parse(intent.timeTo)]
      : ["join", intent.exerciseId, intent.actor]);
    return r3CashReadScope();
  }
  return r3CashCheckBooking(ctx, "before_transaction_booking");
};
const r3CashReserve = () => {
  const stage = msg._r3Cash.stage;
  return r3CashAdvance("reserve_ack", { inFlight: { $exists: false }, ["checkpoints." + stage.phase]: { $exists: false } },
    { inFlight: stage });
};
const r3CashAfterScope = () => msg._r3Cash.action === "join" && msg._r3Cash.stage.phase === "create_booking"
  ? r3JoinReadGame("join_admission") : r3CashReserve();
const r3CashHandle = ctx => {
  const op = msg._r3Cash;
  const step = op.step;
  const value = msg.payload;
  if (step === "profile") return r3CashAfterProfile();
  if (msg.error) return r3CashPending();
  if (step === "operation_read") {
    if (op.reconcileOnly) return r3JoinReturnRow(value, true);
    if (value !== null && !r3CashMatch(value, op)) return r3CashConflict();
    if (op.resumeOnly && !(value?.result || value?.inFlight || value?.checkpoints?.create_exercise)) {
      return r3CashResponse(404, { code: "SPLIT_CASH_RESUME_NOT_FOUND" });
    }
    if (value === null) {
      op.row = { _id: op.id, actor: op.actor, fingerprint: op.fingerprint, action: op.action, gameId: op.gameId,
        paymentRef: op.paymentRef, checkpoints: {},
        createdAt: new Date().toISOString() };
      return r3CashDb("operation_insert", "insertOne", [op.row, r3CashDbOptions]);
    }
    if (!r3CashTrustedHistory(value)) return r3CashPending();
    op.row = value;
    if (op.action === "join" && r3JoinReleased(value)) return r3JoinReadGame("join_release_return_game");
    if (value.result) {
      op.step = "legacy";
      return startVivaAuthorization({ action: op.action, r3CashReadResult: true });
    }
    op.step = "legacy";
    return r3CashForward();
  }
  if (step === "operation_insert") {
    if (value?.acknowledged !== true || value.insertedId !== op.id) return r3CashPending();
    op.step = "legacy";
    return r3CashForward();
  }
  if (step === "join_return_by_reference") {
    if (!Array.isArray(value) || value.length > 1) return r3CashPending();
    return r3JoinReturnRow(value[0] ?? null, false);
  }
  if (step === "join_return_legacy") {
    if (!Array.isArray(value) || value.length || op.gameId) return r3CashPending();
    return r3JoinNotJoin();
  }
  if (step.startsWith("join_release_")) return r3JoinHandleRelease(ctx, step, value);
  const stage = op.stage;
  if (step === "join_hold_ack") return r3CashMatched() ? r3CashReserve() : r3CashPending();
  if (step === "join_admission") return r3JoinStageAdmission(ctx, value);
  if (step === "join_roster_read" || step === "join_roster_ack") return r3JoinHandleRoster(step, value);
  if (step === "scope_read") {
    if (value !== null && (value?._id !== op.scope || value.owner !== op.id)) {
      if (op.action !== "join" || stage.phase !== "create_booking" || value?._id !== op.scope
        || !/^operation:[a-f0-9]{64}$/.test(value.owner ?? "")) return r3CashConflict();
      op.previousScopeOwner = value.owner;
      return r3CashDb("join_scope_predecessor", "findOne", [{ _id: value.owner }, { readConcern: { level: "majority" } }]);
    }
    op.scopeExists = value !== null;
    return r3CashStageRead(ctx, stage, "baseline");
  }
  if (step === "join_scope_predecessor") {
    if (value?._id !== op.previousScopeOwner || value.action !== "join" || value.actor !== op.actor
      || value.gameId !== op.gameId || !r3JoinReleased(value) || value.inFlight.exerciseId !== stage.intent.exerciseId
      || value.inFlight.id !== value._id || value.inFlight.actor !== value.actor
      || value.inFlight.fingerprint !== value.fingerprint) return r3CashConflict();
    op.scopeReplacement = value._id;
    return r3CashStageRead(ctx, stage, "baseline");
  }
  if (step === "join_scope_transfer_ack") {
    if (!r3CashMatched()) return r3CashPending();
    return r3CashAfterScope();
  }
  if (step === "scope_insert") {
    if (value?.acknowledged !== true || value.insertedId !== op.scope) return r3CashPending();
    return r3CashAfterScope();
  }
  if (step === "baseline") {
    const rows = r3CashPage();
    if (!rows || !r3CashBaselineClear(stage.phase, rows, stage.intent)) return r3CashPending();
    if (op.scopeReplacement) return r3CashDb("join_scope_transfer_ack", "updateOne", [
      { _id: op.scope, owner: op.scopeReplacement }, { $set: { owner: op.id } }, r3CashDbOptions]);
    return op.scopeExists ? r3CashAfterScope() : r3CashDb("scope_insert", "insertOne",
      [{ _id: op.scope, owner: op.id }, r3CashDbOptions]);
  }
  if (step === "before_transaction_booking") {
    return r3CashActiveBooking(op, value, null) ? r3CashReserve() : r3CashPending();
  }
  if (step === "reserve_ack") {
    if (!r3CashMatched()) return r3CashPending();
    const { path, body } = op.dispatch;
    return r3CashHttp(ctx, "provider_ack", "POST", path, body);
  }
  if (step === "provider_ack") {
    if (!r3CashBoundResponse("POST", op.dispatch.path) || op.request.nonce !== stage.nonce
      || ![200, 201].includes(Number(msg.statusCode)) || !r3CashRecord(value)) return r3CashPending();
    if (stage.phase === "transaction") {
      const id = r3CashExactId([value.id, value.transactionId]);
      if (!id) return r3CashPending();
      stage.providerAckId = id;
      return r3CashAdvance("provider_id_saved", { "inFlight.nonce": stage.nonce,
        "inFlight.binding": r3CashPostBinding, "inFlight.providerAckId": { $exists: false } }, { "inFlight.providerAckId": id });
    }
    if (stage.phase === "create_exercise" && r3CashExercise(value, stage.intent)) {
      return r3CashCheckpoint({ id: r3CashExerciseId(value) });
    }
    if (stage.phase === "create_booking" && r3CashBooking(value, stage.intent)) {
      return r3CashCheckpoint({ id: r3CashBookingId(value), spot: value.spot ?? null });
    }
    return r3CashPending();
  }
  if (step === "provider_id_saved") return r3CashMatched() ? r3CashReadAcknowledgedTransaction(ctx) : r3CashPending();
  if (step === "transaction_read") {
    const id = stage.providerAckId;
    if (!id || !r3CashBoundResponse("GET", "/transactions/" + encodeURIComponent(id))) return r3CashPending();
    const data = isOk(msg.statusCode) && r3CashRecord(value) && r3CashTransaction(value, stage.intent);
    return data?.id === id ? r3CashCheckpoint(data) : r3CashPending();
  }
  if (step === "checkpoint_ack") {
    if (!r3CashMatched()) return r3CashPending();
    delete op.row.inFlight;
    op.row.checkpoints[stage.phase] = op.checkpoint;
    return r3CashResume(stage.phase, op.checkpoint.data);
  }
  if (step === "result_ack") return r3CashMatched() ? r3JoinPublishResult(op.result) : r3CashPending();
  if (step === "result_read" || step === "refresh_transaction") {
    const checkpoint = op.row.checkpoints?.transaction;
    const intent = checkpoint?.intent;
    const tx = r3CashBoundCheckpoint(checkpoint)
      && r3CashBoundResponse("GET", "/transactions/" + encodeURIComponent(checkpoint.data.id))
      && isOk(msg.statusCode) && r3CashRecord(value) && r3CashTransaction(value, intent);
    if (!tx || tx.id !== checkpoint.data.id) return r3CashPending();
    if (tx.status !== "PAID" && (checkpoint.data.status === "PAID" || op.row.result?.paid === true || tx.paymentUrl !== checkpoint.data.paymentUrl
      || !(Date.parse(tx.paymentDueDate ?? op.row.result?.deadlineAt ?? ctx.deadlineAt) > Date.now()))) return r3CashPending();
    op.verifiedTransaction = tx;
    return r3CashCheckBooking(ctx, step === "result_read" ? "result_booking" : "refresh_booking");
  }
  if (step === "result_booking" || step === "refresh_booking" || step === "store_result_booking") {
    const tx = op.verifiedTransaction ?? op.row.checkpoints?.transaction?.data;
    if (!tx || !r3CashActiveBooking(op, value, tx)) return r3CashPending();
    op.rosterBookingSpot = value.spot ?? null;
    if (step === "result_booking") {
      return r3JoinPublishResult(tx.status === "PAID"
        ? r3CashPaidResult(op.row.result, tx.toPay) : op.row.result);
    }
    if (step === "refresh_booking") {
      op.resultBookingVerified = true;
      return r3CashResume("transaction", tx);
    }
    return r3CashStoreResult();
  }
  return r3CashPending();
};
const r3CashPaidResult = (data, amount) => ({ ...data, paid: true, paymentUrl: null,
  toPayMinor: 0, toPay: 0, paidAmountMinor: amount, settlementState: "CONFIRMED" });
const r3CashResult = (ctx, data) => {
  const op = msg._r3Cash;
  const checkpoint = op.row.checkpoints?.transaction;
  if (!r3CashBoundCheckpoint(checkpoint) || checkpoint.data.id !== data.transactionId || checkpoint.intent.bookingId !== data.bookingId) return r3CashPending();
  const payment = op.verifiedTransaction ?? checkpoint.data;
  if (payment.status !== "PAID" && !(Date.parse(payment.paymentDueDate ?? data.deadlineAt) > Date.now())) return r3CashPending();
  op.result = payment.status === "PAID" ? r3CashPaidResult(data, checkpoint.intent.amount) : { ...data, paid: false };
  return op.resultBookingVerified ? r3CashStoreResult() : r3CashCheckBooking(ctx, "store_result_booking");
};
const r3CashStoreResult = () => {
  const op = msg._r3Cash;
  return r3CashAdvance("result_ack", { inFlight: { $exists: false }, result: { $exists: false },
    "checkpoints.transaction.fingerprint": op.row.checkpoints.transaction.fingerprint }, { result: op.result });
};
