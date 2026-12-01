const r3JoinNotFound = () => r3CashResponse(404, { code: "SPLIT_CASH_RESUME_NOT_FOUND" });
const r3JoinNotJoin = () => r3CashResponse(200, { state: "NOT_JOIN" });
const r3JoinLegacyLookup = () => {
  const op = msg._r3Cash;
  return r3JoinDb("join_return_legacy", "find", [{ ...(op.gameId ? { id: op.gameId } : {}),
    "metadata.splitPayment.payments": { $elemMatch: { paymentRef: op.paymentRef, role: { $ne: "ORGANIZER" } } } },
    { limit: 2, maxTimeMS: 1500, readConcern: { level: "majority" }, projection: { _id: 1 } }]);
};
const r3JoinReturnRow = (row, primary) => {
  const op = msg._r3Cash;
  if (row === null) return op.returnOnly ? r3JoinLegacyLookup() : r3JoinNotFound();
  if (!/^operation:[a-f0-9]{64}$/.test(row?._id ?? "") || (primary && row._id !== op.id)
    || row.actor !== op.actor) return r3JoinNotFound();
  const action = r3CashExactId([row.action, row.result?.mode]);
  const gameId = r3CashExactId([row.gameId, row.result?.gameId].filter(value => value != null));
  const ref = r3CashExactId([row.paymentRef, row.result?.paymentRef]);
  if ((ref && ref !== op.paymentRef) || (op.gameId && gameId && gameId !== op.gameId)) return r3JoinNotFound();
  if (action === "create" && !op.gameId && op.returnOnly && ref === op.paymentRef) return r3JoinNotJoin();
  // Older same-actor receipts can be recognized by ID but may lack a causal checkpoint.
  // They never enter a legacy roster PATCH or acquire a new payment.
  if (action !== "join" || !gameId || ref !== op.paymentRef) {
    return op.returnOnly ? r3CashPending() : r3JoinNotFound();
  }
  op.id = row._id;
  op.gameId = gameId;
  op.row = row;
  if (!r3CashTrustedHistory(row)) return r3CashPending();
  if (!row.result && (!row.inFlight || r3JoinReleased(row)) && !Object.keys(row.checkpoints ?? {}).length) {
    return r3JoinReadGame("join_release_return_game");
  }
  if (!row.result || row.inFlight) return r3CashPending();
  op.step = "legacy";
  return startVivaAuthorization({ action: "join", r3CashReadResult: true });
};
