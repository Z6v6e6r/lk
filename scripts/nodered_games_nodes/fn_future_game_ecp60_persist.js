// Outputs: insert, majority readback, HTTP response, diagnostics, station autojoin.
const ctx = msg._futureGameOrdinaryWrite;
const expected = ctx?.document;
const marker = expected?.futureVisibilityWrite;
function clean(output) {
  delete output._futureGameOrdinaryWrite;
  delete output.error;
  return output;
}
function reply(statusCode, body) {
  return clean({
    ...msg, statusCode, payload: body,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}
function fail(statusCode, code) {
  const body = { ok: false, code, retryable: statusCode >= 500, gameId: expected?.id ?? null };
  return [null, null, reply(statusCode, body), clean({ ...msg, payload: body }), null];
}
function found(record, fresh) {
  const { futureVisibilityWrite: _write, ...body } = record;
  const response = reply(200, body);
  const debug = clean({
    ...msg, payload: { action: fresh ? "future_game_write_acknowledged" : "future_game_write_replayed", gameId: expected.id },
  });
  const autojoin = fresh && ctx.mode === "create" ? clean({
    ...msg, _requestMode: ctx.mode, _gameAutojoinSource: "games_create", payload: body,
  }) : null;
  return [null, null, response, debug, autojoin];
}
function sameIntent(row) {
  const prior = row?.futureVisibilityWrite;
  const ref = expected.payment.paymentRef;
  return row?._id === expected._id && row.tenantKey === expected.tenantKey && row.id === expected.id
    && row.createdByFlow === true && row.dedupeKey === expected.dedupeKey
    && row.payment?.paymentRef === ref && row.metadata?.paymentRef === ref
    && prior?.version === marker.version && prior.operationId === marker.operationId
    && prior.operationKind === marker.operationKind && prior.intentHash === marker.intentHash;
}

if (!expected?._id || !marker || !["create", "draft"].includes(ctx.mode)) return fail(500, "GAME_WRITE_CONTEXT_MISSING");
if (ctx.step === "identity") {
  if (msg.error || !Array.isArray(msg.payload)) return fail(503, "GAME_WRITE_IDENTITY_READ_FAILED");
  if (msg.payload.length === 1 && sameIntent(msg.payload[0])) return found(msg.payload[0], false);
  if (msg.payload.length !== 0 || !ctx.canInsert) return fail(409, "GAME_WRITE_IDENTITY_COLLISION");
  if (!FUTURE_GAME_ALLOW_NEW_WRITES) return fail(503, "GAME_FUTURE_WRITE_READBACK_ONLY");
  if (!ctx.active) return fail(503, "GAME_FUTURE_WRITE_NOT_ACTIVE");
  ctx.step = "insert";
  msg.payload = [expected, { writeConcern: { w: "majority", j: true, wtimeoutMS: 5000 } }];
  return [msg, null, null, null, null];
}
if (ctx.step === "insert") {
  const raw = Array.isArray(msg.payload) ? msg.payload[0] : msg.payload;
  ctx.exactAck = !msg.error && raw?.acknowledged === true && raw.insertedId === expected._id;
  ctx.step = "readback";
  delete msg.error;
  msg.payload = [
    { _id: expected._id },
    { readConcern: { level: "majority" }, readPreference: "primary", limit: 2, maxTimeMS: 5000 },
  ];
  return [null, msg, null, null, null];
}
if (ctx.step !== "readback" || msg.error || !Array.isArray(msg.payload) || msg.payload.length !== 1) {
  return fail(503, "GAME_WRITE_READBACK_FAILED");
}
const [row] = msg.payload;
if (!sameIntent(row)) return fail(409, "GAME_WRITE_READBACK_MISMATCH");
const fresh = row.futureVisibilityWrite.attemptId === marker.attemptId
  && row.revision === 1 && row.updatedAt === expected.updatedAt && row.status === expected.status;
if (fresh && JSON.stringify(row.settings?.levelRestriction) !== JSON.stringify(expected.settings.levelRestriction)) {
  return fail(409, "GAME_WRITE_READBACK_MISMATCH");
}
if (ctx.exactAck && !fresh) return fail(503, "GAME_WRITE_READBACK_FAILED");
return found(row, fresh);
