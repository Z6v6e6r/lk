// A durable no-dispatch fence precedes the game CAS. Use inFlight so the previous
// graph also refuses to dispatch after a release won, including across restart.
const r3JoinReleasePhase = "join_hold_released";
const r3JoinHoldLifetimeMs = 15 * 60 * 1000;
const r3JoinReleased = row => {
  const stage = row?.inFlight;
  return stage?.phase === r3JoinReleasePhase && stage.id === row._id && stage.actor === row.actor
    && stage.fingerprint === row.fingerprint && r3CashText(stage.documentId) && r3CashText(stage.exerciseId)
    && Number.isSafeInteger(stage.spot) && stage.spot > 0 && Number.isFinite(Date.parse(stage.releasedAt))
    && row.result === undefined && r3CashRecord(row.checkpoints) && !Object.keys(row.checkpoints).length;
};
const r3JoinReleaseResponse = () => {
  const op = msg._r3Cash;
  return r3CashResponse(200, { state: "RELEASED", code: "SPLIT_CASH_JOIN_RELEASED", gameId: op.gameId,
    paymentRef: op.paymentRef, message: "Срок резерва истёк. Подайте новую заявку на участие." });
};
const r3JoinScopeId = (exercise, actor) => "subject:" + r3CashDigest(["join", exercise, actor]);
const r3JoinSameHold = (left, right) => left?.id === right.id && left.actor === right.actor
  && left.fingerprint === right.fingerprint && left.exerciseId === right.exerciseId && left.spot === right.spot;
const r3JoinReleaseBinds = (row, hold, game) => row?._id === hold.id && row.actor === hold.actor
  && row.fingerprint === hold.fingerprint && row.action === "join" && row.gameId === game.id;
const r3JoinReleaseStage = (row, hold, game) => {
  if (!r3JoinReleaseBinds(row, hold, game)) return null;
  if (r3JoinReleased(row)) {
    const stage = row.inFlight;
    return r3JoinSameHold(stage, hold) && stage.documentId === String(game._id) ? stage : null;
  }
  const started = hold.heldAt == null
    ? Math.max(Date.parse(game.updatedAt), Date.parse(row.createdAt))
    : Date.parse(hold.heldAt);
  if (row.inFlight !== undefined || row.result !== undefined || !r3CashRecord(row.checkpoints)
    || Object.keys(row.checkpoints).length || !(started + r3JoinHoldLifetimeMs <= Date.now())) return null;
  return { phase: r3JoinReleasePhase, id: hold.id, actor: hold.actor, fingerprint: hold.fingerprint,
    exerciseId: hold.exerciseId, spot: hold.spot, documentId: String(game._id), releasedAt: new Date().toISOString() };
};
const r3JoinReleaseRead = (ctx, game, hold, returning = false) => {
  const op = msg._r3Cash;
  if (!r3CashText(hold?.id) || !r3CashText(hold?.actor) || !r3CashText(hold?.fingerprint)
    || !r3CashText(hold?.exerciseId) || !Number.isSafeInteger(hold?.spot)
    || !game._id || !r3CashText(game.updatedAt) || game.archived === true || game.membershipMutation != null
    || r3JoinHolds(game).filter(row => row?.id === hold.id).length !== 1) return returning ? r3CashPending() : null;
  op.release = { game, hold, returning };
  op.inspectedHolds = [...(op.inspectedHolds ?? []), hold.id];
  return r3CashDb("join_release_journal", "findOne", [{ _id: hold.id }, { readConcern: { level: "majority" } }]);
};
const r3JoinReleaseGame = () => {
  const { game, hold, stage } = msg._r3Cash.release;
  if (hold.state === "RELEASED") return r3JoinAfterRelease(null, true);
  return r3JoinDb("join_release_game_ack", "updateOne", [r3JoinGameFilter(game), { $set: {
    r3CashJoinHolds: r3JoinHolds(game).map(row => r3JoinSameHold(row, hold)
      ? { ...row, state: "RELEASED", releasedAt: stage.releasedAt } : row),
    updatedAt: r3JoinTimestamp(game),
  }, ...(game.revision === undefined ? {} : { $inc: { revision: 1 } }) }, r3CashDbOptions]);
};
const r3JoinAfterRelease = (ctx, released) => {
  const op = msg._r3Cash;
  if (op.release.returning || (released && op.release.hold.id === op.id)) {
    return released ? r3JoinReleaseResponse() : r3CashPending();
  }
  return released ? r3JoinReadGame("join_admission") : r3JoinStageAdmission(ctx, [op.release.game]);
};
const r3JoinHandleRelease = (ctx, step, value) => {
  const op = msg._r3Cash;
  if (step === "join_release_return_game") {
    const game = Array.isArray(value) && value.length === 1 ? value[0] : null;
    if (!game || game.id !== op.gameId) return r3CashPending();
    const hold = r3JoinHolds(game).find(row => row?.id === op.id && row.actor === op.actor);
    return r3JoinReleaseRead(ctx, game, hold, true);
  }
  const { game, hold } = op.release;
  if (step === "join_release_journal") {
    const stage = r3JoinReleaseStage(value, hold, game);
    if (!stage) return r3JoinAfterRelease(ctx, false);
    op.release.stage = stage;
    if (r3JoinReleased(value)) {
      return hold.state === "RELEASED" ? r3JoinAfterRelease(ctx, true) : r3JoinReleaseGame();
    }
    return r3CashDb("join_release_scope", "findOne", [{ _id: r3JoinScopeId(hold.exerciseId, hold.actor) },
      { readConcern: { level: "majority" } }]);
  }
  if (step === "join_release_scope") {
    if (value?.owner !== hold.id || value._id !== r3JoinScopeId(hold.exerciseId, hold.actor)) return r3JoinAfterRelease(ctx, false);
    return r3CashDb("join_release_fence_ack", "updateOne", [{ _id: hold.id, actor: hold.actor,
      fingerprint: hold.fingerprint, action: "join", gameId: game.id, checkpoints: { $eq: {} },
      inFlight: { $exists: false }, result: { $exists: false } }, { $set: { inFlight: op.release.stage } }, r3CashDbOptions]);
  }
  if (step === "join_release_fence_ack") {
    return r3CashMatched() ? r3JoinReleaseGame() : r3JoinAfterRelease(ctx, false);
  }
  return r3CashMatched() ? r3JoinAfterRelease(ctx, true) : r3CashPending();
};
