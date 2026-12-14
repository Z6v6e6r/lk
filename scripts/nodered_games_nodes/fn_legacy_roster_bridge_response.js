// Optional failure observer; its absence/failure cannot alter the roster operation.
const lkDiagnosticFailure = (statusCode, code) => {
  try {
    if (statusCode !== 503 || msg.req?.method !== "POST" || msg.req.path !== "/lk/subscription-bookings") return;
    if (typeof global === "undefined" || typeof global.get !== "function") return;
    global.get("lkDiagnostics")?.observe(msg, "roster_bridge_response", { code, httpStatus: statusCode, sourceHash: "2c345547685ad8ab780fce0dfe6609f2bb8ef2819b3e9a49084c1c7059482cca", upstreamStatus: msg.statusCode });
  } catch { /* Observability cannot alter business execution. */ }
};
const isObj = (value) => value && typeof value === "object" && !Array.isArray(value);
const toStr = (value) => {
  if (value === null || value === undefined) return null;
  const normalized = String(value).trim();
  return normalized || null;
};
const respond = (statusCode, code, error, raw = null) => {
  lkDiagnosticFailure(statusCode, code);
  msg.statusCode = statusCode;
  msg.headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
  };
  msg.payload = { code, error, ...(raw ? { details: raw } : {}) };
  return [null, msg];
};

let payload = msg.payload;
if (typeof payload === "string") {
  try {
    payload = JSON.parse(payload);
  } catch {
    payload = null;
  }
}
const statusCode = Number(msg.statusCode);
if (!Number.isInteger(statusCode) || statusCode < 200 || statusCode >= 300) {
  const safePayload = isObj(payload) ? payload : {};
  return respond(
    Number.isInteger(statusCode) && statusCode >= 400 ? statusCode : 503,
    toStr(safePayload.code) || "LEGACY_GAME_BRIDGE_UPSTREAM_FAILED",
    toStr(safePayload.message || safePayload.error) || "Каноническая запись временно недоступна",
  );
}

if (msg._legacyRosterBridge?.command === "MY_ROSTER") {
  const { legacyGameId, userId, clientId } = isObj(payload) ? payload : {};
  if (legacyGameId !== msg._legacyRosterBridge.gameId || !toStr(clientId) || !toStr(userId)) {
    return respond(503, "LEGACY_ROSTER_VIEWER_INVALID", "Не удалось проверить профиль");
  }
  msg.statusCode = 200;
  msg.headers = { "Content-Type": "application/json", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" };
  const seat = payload.dispatched;
  const checkout = seat?.checkout;
  msg.payload = { legacyGameId, userId: toStr(userId), clientId: toStr(clientId) };
  if (typeof payload.waiting === "boolean") msg.payload.waiting = payload.waiting;
  if (typeof payload.full === "boolean") msg.payload.full = payload.full;
  if (seat?.reservationId && (seat.review === true || Date.parse(seat.expiresAt) > Date.now())) {
    msg.payload.dispatched = { reservationId: seat.reservationId, expiresAt: seat.expiresAt };
    if (seat.review === true) msg.payload.dispatched.review = true;
    else if (seat.offer === true) msg.payload.dispatched.offer = true;
    if (checkout?.operationId && checkout.bookingId && ["TRANSACTION", "SUBSCRIPTION_BOOKING"].includes(checkout.operationType)) {
      msg.payload.dispatched.checkout = { operationId: checkout.operationId, bookingId: checkout.bookingId, operationType: checkout.operationType };
    }
  }
  return [null, msg];
}

if (msg._legacyRosterBridge?.command === "DECLINE_OFFER") {
  if (payload?.declined !== true) return respond(409, "GAME_RESERVATION_UNAVAILABLE", "Предложение недоступно");
  msg.statusCode = 200;
  msg.headers = { "Content-Type": "application/json", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" };
  msg.payload = { declined: true };
  return [null, msg];
}
const projection = isObj(payload?.projection) ? payload.projection : null;
const player = isObj(projection?.player) ? projection.player : null;
const commandId = toStr(payload?.commandId);
const legacyGameId = toStr(projection?.legacyGameId);
const canonicalGameId = toStr(projection?.canonicalGameId);
const relation = toStr(projection?.relation)?.toUpperCase();
const aggregateRevision = Number(projection?.aggregateRevision);
const reservationId = toStr(projection?.reservationId);
const userId = toStr(player?.userId);
const displayName = toStr(player?.displayName);
const phoneE164 = toStr(player?.phoneE164);
const levelLabel = toStr(player?.levelLabel);
const levelValue = player?.levelValue === null || player?.levelValue === undefined
  ? null
  : Number(player.levelValue);
const ctx = isObj(msg._legacyRosterBridge) ? msg._legacyRosterBridge : null;
if (
  !ctx
  || !commandId
  || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(commandId)
  || legacyGameId !== ctx.gameId
  || !canonicalGameId
  || !["SEAT_RESERVED", "PARTICIPANT", "WAITLISTED"].includes(relation || "")
  || !Number.isSafeInteger(aggregateRevision)
  || aggregateRevision < 1
  || !userId
  || !displayName
  || ((relation === "SEAT_RESERVED" || ctx.command === "CONFIRM_PAYMENT")
    && (!reservationId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(reservationId)))
  || (ctx.command === "CONFIRM_PAYMENT" && (relation !== "PARTICIPANT" || reservationId !== ctx.reservationId))
  || (relation === "SEAT_RESERVED" && (ctx.command !== "JOIN_GAME" || !(Date.parse(projection.expiresAt) > Date.now())))
  || (phoneE164 && !/^\+[1-9][0-9]{7,14}$/.test(phoneE164))
  || (levelValue !== null && (!Number.isFinite(levelValue) || levelValue < 0 || levelValue > 10))
) {
  return respond(503, "LEGACY_GAME_BRIDGE_RESPONSE_INVALID", "Канонический сервис вернул некорректный ответ");
}

msg._legacyRosterProjection = {
  commandId,
  replayed: payload.replayed === true,
  legacyGameId,
  canonicalGameId,
  aggregateRevision,
  relation,
  reservationId,
  ...(relation === "SEAT_RESERVED" ? { expiresAt: projection.expiresAt } : {}),
  player: { userId, displayName, phoneE164, levelLabel, levelValue },
};
msg.payload = { id: legacyGameId, archived: { $ne: true } };
delete msg.statusCode;
return [msg, null];
