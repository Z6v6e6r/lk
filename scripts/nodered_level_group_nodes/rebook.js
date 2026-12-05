const levelGroupRebookMaxHistory = 16;
const levelGroupRebookMaxAge = 15000;

function levelGroupReplayOrRebook(ctx, saved) {
  const history = saved.rebookHistory ?? [];
  if (!Array.isArray(history) || history.length > levelGroupRebookMaxHistory) return trialCheckoutPending();
  const replays = history.filter(attempt => attempt?.operationId === ctx.operationId);
  if (replays.length) {
    if (replays.length !== 1 || replays[0].fingerprint !== ctx.fingerprint) return trialFinish(409, 'TRIAL_CHECKOUT_TARGET_CONFLICT');
    ctx.transactionId = trialId(replays[0].transactionId);
    if (!ctx.transactionId) return trialCheckoutPending();
    return trialHttp(ctx, 'checkout_readback',
      `${levelGroupVivaOrigin()}/end-user/api/v2/${ctx.tenantKey}/transactions/${encodeURIComponent(ctx.transactionId)}/status`);
  }
  if (ctx.levelGroupRebook && ctx.operationId !== saved.operationId) return trialCheckoutPending();
  if (ctx.operationId === saved.operationId || env.get('LK_TRAINING_LEVEL_REBOOK_FIXTURE_ENABLED') !== 'true') return null;
  if (ctx.source !== 'one-time' || saved.fingerprint !== ctx.fingerprint) return trialCheckoutPending();
  if (saved.schemaVersion !== 2 || saved.state !== 'CREATED' || !trialId(saved.operationId) || !trialId(saved.transactionId)
    || !Number.isSafeInteger(saved.generation) || saved.generation < 1
    || !Number.isSafeInteger(saved.revision) || saved.revision < 2 || saved.revision > Number.MAX_SAFE_INTEGER - 2
    || saved.generation !== history.length + 1 || history.length >= levelGroupRebookMaxHistory) return trialCheckoutPending();
  const { operationId, transactionId, fingerprint, generation, revision } = saved;
  const url = `${levelGroupVivaOrigin()}/end-user/api/v2/${ctx.tenantKey}/transactions/${encodeURIComponent(transactionId)}/status`;
  ctx.levelGroupRebook = { previous: { operationId, transactionId, fingerprint, generation, revision }, url,
    origin: levelGroupVivaOrigin(), observedAt: Date.now(),
    earlierBookings: history.map(attempt => [attempt?.bookingId, attempt?.transactionId]),
    earlierTransactionIds: history.map(attempt => attempt?.transactionId) };
  return trialHttp(ctx, 'level_group_rebook_evidence', url);
}

function levelGroupRebookValues(values, matches) {
  const present = values.filter(value => value !== undefined);
  return present.length > 0 && present.every(matches);
}

function levelGroupRebookEvidence(ctx) {
  const rebook = ctx.levelGroupRebook;
  const evidence = msg.payload;
  const transactionState = evidence?.transactionStatus ?? evidence?.state ?? evidence?.status;
  if (!rebook || !trialCheckoutHttpVerified() || msg.statusCode !== 200 || msg.url !== rebook.url || !levelGroupRecord(evidence)
    || !levelGroupRebookValues([evidence.id, evidence.transactionId, evidence.transaction_id],
      value => value === rebook.previous.transactionId)
    || !levelGroupRebookValues([evidence.clientId, evidence.client?.id], value => value === ctx.actorClientId)
    || !trialOwnerMatches(evidence, ctx.actorClientId)
    || (evidence.tenantKey !== undefined && evidence.tenantKey !== ctx.tenantKey)
    || (evidence.exerciseId !== undefined && evidence.exerciseId !== ctx.exerciseId)
    || !['VOIDED', 'REFUNDED'].includes(transactionState)
    || !levelGroupRebookValues([evidence.transactionStatus, evidence.state, evidence.status], value => value === transactionState)
    || Date.now() - rebook.observedAt >= levelGroupRebookMaxAge) return trialCheckoutPending();
  rebook.transactionState = transactionState;
  const historyUrl = `${rebook.origin}/end-user/api/v2/${ctx.tenantKey}/bookings/history?includeCanceled=true&size=1000&page=0`;
  rebook.historyUrl = historyUrl;
  return trialHttp(ctx, 'level_group_rebook_history', historyUrl);
}

function levelGroupReadRebookHistory(ctx) {
  const page = trialHistoryPage(msg.payload, 0);
  if (!ctx.levelGroupRebook || !trialCheckoutHttpVerified() || msg.statusCode !== 200
    || msg.url !== ctx.levelGroupRebook.historyUrl || !page.last || page.total !== page.rows.length
    || !levelGroupCancelledBookingMatches(ctx, page.rows)) return trialCheckoutPending();
  // The history view proves cancellation. The active view detects a current
  // booking that may be absent from history.
  return levelGroupReadExistingBookings(ctx);
}

function levelGroupCancelledBookingMatches(ctx, rows) {
  const exerciseId = row => trialId(row.exercise?.id ?? row.exerciseId);
  if (rows.some(row => !levelGroupRecord(row) || !levelGroupRebookValues([row.exercise?.id, row.exerciseId],
    value => trialId(value) && trialId(value) === exerciseId(row)))) return false;
  const matches = rows.filter(row => exerciseId(row) === ctx.exerciseId);
  const { previous, earlierBookings } = ctx.levelGroupRebook;
  const transactionMatches = (row, transactionId) => trialId(transactionId)
    && levelGroupRebookValues([row.transactionId, row.transaction_id, row.transactionStatus?.transactionId,
      row.transactionStatus?.id, row.transactionStatus?.uuid, row.transaction?.id, row.transaction?.uuid,
      row.transaction?.transactionId], value => value === transactionId);
  const previousBookings = matches.filter(row => transactionMatches(row, previous.transactionId));
  if (previousBookings.length !== 1 || new Set(matches.map(row => trialId(row.id))).size !== matches.length
    || earlierBookings.some(([bookingId]) => trialId(bookingId) === trialId(previousBookings[0].id))) return false;

  const bookingId = previousBookings[0].id;
  const earlier = new Map(earlierBookings);
  if (!matches.every(row => typeof row.id === 'string' && /^[A-Za-z0-9._:-]{1,200}$/.test(row.id)
    && levelGroupRebookValues([row.clientId, row.client?.id], value => value === ctx.actorClientId)
    && trialOwnerMatches(row, ctx.actorClientId)
    && [row.isCancelled, row.cancelled, row.canceled].every(value => value === undefined || value === true)
    && levelGroupRebookValues([row.status, row.state, row.bookingStatus, row.registrationStatus],
      value => ['CANCELLED', 'CANCELED'].includes(value))
    && (row.id === bookingId || transactionMatches(row, earlier.get(row.id))))) return false;
  ctx.levelGroupRebook.bookingId = bookingId;
  return true;
}

function levelGroupRebookCas(ctx) {
  const rebook = ctx.levelGroupRebook;
  if (env.get('LK_TRAINING_LEVEL_REBOOK_FIXTURE_ENABLED') !== 'true'
    || rebook.origin !== levelGroupVivaOrigin()
    || Date.now() - rebook.observedAt >= levelGroupRebookMaxAge) return trialCheckoutPending();
  const previous = rebook.previous;
  rebook.newGeneration = previous.generation + 1;
  rebook.newRevision = previous.revision + 1;
  rebook.levelConfig = levelGroupRebookConfig();
  return trialCheckoutMongo(ctx, 'level_group_rebook_cas', 3, [{ _id: ctx.targetKey, schemaVersion: 2,
    actorClientId: ctx.actorClientId, tenantKey: ctx.tenantKey, exerciseId: ctx.exerciseId,
    state: 'CREATED', ...previous }, {
    $set: { state: 'ATTEMPTING', operationId: ctx.operationId, transactionId: null, fingerprint: ctx.fingerprint,
      generation: rebook.newGeneration, revision: rebook.newRevision, updatedAt: new Date().toISOString(),
      levelAdmission: ctx.levelGroupAdmission ?? { mode: 'off' } },
    $push: { rebookHistory: { ...previous, bookingId: rebook.bookingId, observedAt: rebook.observedAt,
      transactionState: rebook.transactionState } },
  }, { writeConcern: { w: 'majority', j: true } }]);
}

function levelGroupRebookAck() {
  return msg.payload?.acknowledged === true && msg.payload.matchedCount === 1 && msg.payload.modifiedCount === 1
    && msg.payload.upsertedCount === 0;
}

function levelGroupRebookMayDispatch(ctx) {
  return env.get('LK_TRAINING_LEVEL_REBOOK_FIXTURE_ENABLED') === 'true'
    && ctx.levelGroupRebook.origin === levelGroupVivaOrigin()
    && ctx.levelGroupRebook.levelConfig === levelGroupRebookConfig()
    && Date.now() - ctx.levelGroupRebook.observedAt < levelGroupRebookMaxAge;
}

function levelGroupRebookConfig() {
  const config = levelGroupConfig();
  return JSON.stringify([config?.mode, config?.tenantKey, config?.url, config?.typeIds]);
}

function levelGroupRebookTransactionIsNew(ctx, transactionId) {
  return trialId(transactionId) && transactionId !== ctx.levelGroupRebook.previous.transactionId
    && !ctx.levelGroupRebook.earlierTransactionIds.includes(transactionId)
    && [msg.payload?.id, msg.payload?.transactionId].every(value => value === undefined || value === transactionId);
}
