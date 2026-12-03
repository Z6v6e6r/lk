function levelCashCreatePending(ctx) {
  msg.statusCode = 202;
  msg.headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  msg.payload = { state: 'PENDING_CONFIRMATION', operationId: ctx.operationId, code: 'SPLIT_CREATE_RESULT_READBACK_REQUIRED' };
  return [null, msg, null];
}

function levelCashCreateWrite(ctx, step, filter, update, upsert) {
  ctx.step = step;
  msg.payload = [filter, update, { upsert, writeConcern: { w: 'majority' } }];
  delete msg.error;
  delete msg.statusCode;
  const outputs = Array(LEVEL_CASH_CREATE_DB_OUTPUT + 1).fill(null);
  outputs[LEVEL_CASH_CREATE_DB_OUTPUT] = msg;
  return outputs;
}

function levelCashCreateClaim(ctx) {
  if (!levelGameCreateProofFresh(ctx, levelGameCreateTarget(ctx))) return levelGameSplitFailure();
  const vivaTenantId = readEnv('LK_GAME_LEVEL_VIVA_TENANT');
  if (!levelGameBindingId(vivaTenantId) || vivaTenantId !== ctx.levelGameTenant
    || vivaTenantId !== readEnv('VIVA_TENANT_KEY') || !levelGameBindingId(ctx.paymentRef)
    || !/^lk-split-create-[a-z0-9]{1,100}$/.test(ctx.operationId)
    || ![ctx.clientId, ctx.verifiedStudioId, ctx.verifiedRoomId].every(levelGameInvitationId)) return levelGameSplitFailure();
  const clock = time => time.length === 5 ? time + ':00' : time;
  const from = ctx.date + 'T' + clock(ctx.fromTime) + '+03:00';
  const to = splitCreateEndDate(ctx) + 'T' + clock(ctx.toTime) + '+03:00';
  if (!(Date.parse(to) > Date.parse(from))) return levelGameSplitFailure();
  const binding = {
    _id: 'lk1-cash-create:' + JSON.stringify([vivaTenantId, ctx.clientId, ctx.operationId]),
    kind: 'LEVEL_CASH_SPLIT_CREATE_V1', tenantKey: vivaTenantId, actorClientId: ctx.clientId,
    operationId: ctx.operationId,
  };
  ctx.levelCashCreate = { ...binding, state: 'DISPATCHING', paymentRef: ctx.paymentRef,
    studioId: ctx.verifiedStudioId, roomId: ctx.verifiedRoomId, fromTime: from, toTime: to,
    levelRestriction: ctx.levelGameRange.rule };
  return levelCashCreateWrite(ctx, 'level_cash_create_claimed', binding, { $setOnInsert: ctx.levelCashCreate }, true);
}

function levelCashCreateStore(ctx, payload) {
  const op = ctx.levelCashCreate;
  if (!op || payload.operationId !== op.operationId || payload.paymentRef !== op.paymentRef
    || JSON.stringify(payload.levelRestriction) !== JSON.stringify(op.levelRestriction)
    || payload.selectedPaymentMode !== 'one_time' || payload.exerciseId !== ctx.exerciseId
    || payload.bookingId !== ctx.bookingId || payload.transactionId !== ctx.transactionId
    || ![payload.exerciseId, payload.bookingId, payload.transactionId].every(levelGameInvitationId)
    || !Number.isSafeInteger(payload.toPayMinor) || !(payload.toPayMinor > 0)
    || !Number.isSafeInteger(payload.shareAmountMinor) || payload.shareAmountMinor < 0
    || !/^https:\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::443)?(?:[/?#][^\s]*)?$/i.test(payload.paymentUrl || '')
    || payload.paymentUrl.length > 2048 || !(Date.parse(payload.deadlineAt) > Date.now())) {
    return levelCashCreatePending(ctx);
  }
  const receipt = Object.fromEntries([
    'exerciseId', 'bookingId', 'paymentUrl', 'transactionId', 'toPayMinor', 'shareAmountMinor',
    'deadlineAt', 'assembleDeadlineAt', 'spot', 'directionId', 'exerciseTypeId',
    'productId', 'baseShareAmount', 'baseShareAmountMinor', 'discountAmount', 'discountAmountMinor',
    'totalAmount', 'oneTimeBaseAmount', 'subscriptionProductId', 'subscriptionProductName',
    'oneTimeProductId', 'oneTimeProductName',
  ].map(key => [key, payload[key] ?? null]));
  const project = (source, keys) => Object.fromEntries(keys.map(key => [key, source[key] ?? null]));
  receipt.pricingPolicy = levelGameRecord(payload.pricingPolicy) ? project(payload.pricingPolicy,
    ['id', 'title', 'pricingMode', 'currency', 'twoTeamsHourlyAmount', 'fourPlayersHourlyAmount', 'activeFrom', 'activeTo', 'version']) : null;
  receipt.paymentModes = Array.isArray(payload.paymentModes) ? payload.paymentModes.filter(levelGameRecord)
    .map(mode => project(mode, ['id', 'label', 'productId', 'productName', 'type'])) : [];
  ctx.levelCashCreateResponse = payload;
  return levelCashCreateWrite(ctx, 'level_cash_create_stored',
    { _id: op._id, kind: op.kind, tenantKey: op.tenantKey, actorClientId: op.actorClientId,
      operationId: op.operationId, paymentRef: op.paymentRef, state: 'DISPATCHING' },
    { $set: { state: 'RECEIPTED', receipt } }, false);
}

function levelCashCreateRead(ctx) {
  if (msg.error || msg.payload?.acknowledged !== true) return levelCashCreatePending(ctx);
  if (ctx.step === 'level_cash_create_claimed') {
    if (msg.payload.upsertedCount !== 1 || msg.payload.matchedCount !== 0
      || msg.payload.upsertedId !== ctx.levelCashCreate?._id
      || !levelGameCreateProofFresh(ctx, levelGameCreateTarget(ctx))) return levelCashCreatePending(ctx);
    ctx.levelCashCreateDispatched = true;
    return continueSplitAfterVerifiedPrice(ctx);
  }
  if (ctx.step !== 'level_cash_create_stored' || msg.payload.matchedCount !== 1
    || msg.payload.modifiedCount !== 1 || !ctx.levelCashCreateResponse) return levelCashCreatePending(ctx);
  msg.statusCode = 201;
  msg.headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  msg.payload = ctx.levelCashCreateResponse;
  return [null, msg, msg];
}
