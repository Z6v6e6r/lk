// Runs after the original JOIN identity and Viva booking readback.
const readJoinSettlement = (ctx, bound) => {
  const split = msg._splitCtx;
  const base = String(env.get("PADLHUB_PLATFORM_INTERNAL_API_BASE_URL") || "").trim().replace(/\/+$/, "");
  const tenant = String(env.get("PADLHUB_PLATFORM_TENANT_KEY") || "").trim();
  const token = env.get("PADLHUB_LEGACY_ROSTER_TOKEN");
  const validId = value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(value);
  const transactionId = ctx.lk1.checkout.transactionId;
  if (!/^https?:\/\/[^\s?#]+$/i.test(base) || !/^[A-Za-z0-9_-]{1,64}$/.test(tenant)
    || typeof token !== "string" || token.length < 32 || !/^Bearer\s+\S+$/i.test(ctx.authHeader || "")
    || split?.action !== "join" || split.operationId !== ctx.operationId || split.exerciseId !== ctx.exerciseId
    || ![split.gameId, bound.bookingId, ctx.exerciseId, transactionId, ctx.actorClientId].every(validId)
    || transactionId === bound.bookingId
    || (ctx.lk1JoinSettlementOnly && ctx.lk1JoinSettlementOnly.bookingId !== bound.bookingId)
    || (ctx.lk1JoinSettlementOnly && ctx.lk1JoinSettlementOnly.transactionId !== transactionId)) {
    return lk1Stop(ctx, "LK1_JOIN_SETTLEMENT_UNAVAILABLE");
  }
  const url = `${base}/${encodeURIComponent(tenant)}/legacy-games/${encodeURIComponent(split.gameId)}/roster-commands`;
  const binding = { clientId: ctx.actorClientId, exerciseId: ctx.exerciseId, bookingId: bound.bookingId,
    transactionId, amountMinor: ctx.lk1.checkout.toPayMinor };
  ctx.lk1JoinSettlementRead = { url, gameId: split.gameId, binding };
  msg.requestTimeout = 7000;
  return prepareHttp(ctx, "lk1_join_settlement_read", "POST", url,
    { command: "READ_PAID_JOIN_SETTLEMENT", ...binding },
    { Authorization: ctx.authHeader, "Content-Type": "application/json", Accept: "application/json",
      "Idempotency-Key": ctx.operationId, "X-Phub-Legacy-Roster-Token": token });
};

if (ctx.step === "lk1_join_settlement_read") {
  const read = ctx.lk1JoinSettlementRead;
  const bound = ctx.lk1ConfirmedReplay;
  const receipt = msg.payload;
  if (msg.error || msg.statusCode !== 200 || !read || !bound || msg.method !== "POST"
    || msg.url !== read.url || msg.responseUrl !== read.url || !isObj(receipt)
    || receipt.legacyGameId !== read.gameId
    || !Object.entries(read.binding).every(([key, value]) => receipt[key] === value)) {
    return lk1Stop(ctx, "LK1_JOIN_SETTLEMENT_UNAVAILABLE");
  }
  if (receipt.state === "PENDING" && receipt.reservationId === undefined
    && !ctx.lk1.joinSettlement && !ctx.lk1JoinSettlementOnly) {
    // A callback may still be in flight after Viva has received the money.
    return prepareAdminGet(ctx, "lk1_join_settlement_provider_pending",
      `/api/v1/transactions/${encodeURIComponent(read.binding.transactionId)}`);
  }
  if (receipt.state !== "CONFIRMED" || typeof receipt.reservationId !== "string"
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(receipt.reservationId)
    || (ctx.lk1JoinSettlementOnly && ctx.lk1JoinSettlementOnly.reservationId !== receipt.reservationId)) {
    return lk1Stop(ctx, "LK1_JOIN_SETTLEMENT_UNAVAILABLE");
  }
  const settlement = { reservationId: receipt.reservationId, gameId: read.gameId,
    bookingId: receipt.bookingId, transactionId: receipt.transactionId, amountMinor: receipt.amountMinor };
  ctx.lk1JoinSettlementProof = settlement;
  const identity = {
    _id: bound.operationKey, operationId: bound.operationId,
    tenantKey: ctx.tenantKey, actorClientId: ctx.actorClientId, clientSubscriptionId: ctx.clientSubscriptionId,
    state: "CONFIRMED", bookingId: bound.bookingId, exerciseId: ctx.exerciseId,
    "lk1.fingerprint": bound.fingerprint, "lk1.checkout": ctx.lk1.checkout,
    "lk1.unpaidCancellation": { $exists: false },
  };
  ctx.lk1JoinSettlementFilter = { ...identity, settlementState: "CONFIRMED", "lk1.joinSettlement": settlement };
  if (ctx.lk1.joinSettlement) {
    return lk1Find(ctx, "lk1_join_settlement_readback", ctx.lk1JoinSettlementFilter);
  }
  return prepareMongoUpdate(ctx, "lk1_join_settlement_saved", {
    ...identity, updatedAt: bound.updatedAt, "lk1.joinSettlement": { $exists: false },
  }, { $set: { settlementState: "CONFIRMED", "lk1.joinSettlement": settlement, updatedAt: new Date().toISOString() } });
}

if (ctx.step === "lk1_join_settlement_provider_pending") {
  const binding = ctx.lk1JoinSettlementRead?.binding;
  const transaction = msg.payload;
  const url = binding && VIVA_API_BASE + `/api/v1/transactions/${encodeURIComponent(binding.transactionId)}`;
  if (msg.error || !binding || msg.statusCode !== 200 || msg.method !== "GET"
    || msg.url !== url || msg.responseUrl !== url || !isObj(transaction)) {
    return lk1Stop(ctx, "LK1_JOIN_SETTLEMENT_UNAVAILABLE");
  }
  const matchesAll = (values, expected, required = false) => {
    const present = values.filter(value => value !== undefined && value !== null);
    return (!required || present.length > 0) && present.every(value => value === expected);
  };
  const cards = [transaction.cardPaymentInfo, transaction.cardPaymentStatus].filter(isObj);
  const summaries = [transaction, ...cards];
  if (!matchesAll([transaction.id, transaction.uuid, transaction.transactionId], binding.transactionId, true)
    || !matchesAll([transaction.clientId, transaction.client?.id, transaction.client?.uuid], binding.clientId, true)
    || !matchesAll([transaction.bookingId, ...(Array.isArray(transaction.bookingIds) ? transaction.bookingIds : [])], binding.bookingId)
    || !matchesAll([transaction.exerciseId, transaction.exercise?.id], binding.exerciseId)
    || !matchesAll([transaction.toPay, transaction.toPayMinor, transaction.amountMinor], binding.amountMinor, true)
    || !matchesAll([transaction.currency], "RUB")
    || !matchesAll([transaction.status, transaction.state, transaction.paymentStatus,
      isObj(transaction.transactionStatus) ? transaction.transactionStatus.status : transaction.transactionStatus], "UNPAID", true)
    || cards.some(card => card.status != null && card.status !== "NEW")
    || summaries.some(value => value.paid || value.paidAt || value.paymentDate || value.refundDate
      || value.refundedAt || value.refund || value.refunds?.length || value.paidAmountMinor
      || value.paidAmount || value.refundedAmountMinor)) {
    return lk1Stop(ctx, "LK1_JOIN_SETTLEMENT_UNAVAILABLE");
  }
  delete ctx.lk1JoinSettlementRead;
  delete ctx.lk1ConfirmedReplay;
  return lk1Finish(ctx);
}

if (["lk1_join_settlement_saved", "lk1_join_settlement_readback"].includes(ctx.step)) {
  if (!ctx.lk1JoinSettlementProof || !ctx.lk1JoinSettlementFilter) {
    return lk1Stop(ctx, "LK1_JOIN_SETTLEMENT_SAVE_UNVERIFIED");
  }
  if (ctx.step === "lk1_join_settlement_saved" && (msg.error || lk1MongoMatched(msg.payload) !== 1)) {
    return lk1Find(ctx, "lk1_join_settlement_readback", ctx.lk1JoinSettlementFilter);
  }
  if (ctx.step === "lk1_join_settlement_readback" && (msg.error || !Array.isArray(msg.payload) || msg.payload.length !== 1)) {
    return lk1Stop(ctx, "LK1_JOIN_SETTLEMENT_SAVE_UNVERIFIED");
  }
  delete ctx.lk1JoinSettlementRead;
  delete ctx.lk1ConfirmedReplay;
  return lk1Finish(ctx);
}
