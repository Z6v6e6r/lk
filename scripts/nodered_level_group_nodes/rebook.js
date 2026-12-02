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
  const url = `${levelGroupVivaOrigin()}/synthetic/level-group-rebook/${encodeURIComponent(transactionId)}`;
  ctx.levelGroupRebook = { previous: { operationId, transactionId, fingerprint, generation, revision }, url,
    origin: levelGroupVivaOrigin(),
    earlierBookingIds: history.map(attempt => attempt?.bookingId),
    earlierTransactionIds: history.map(attempt => attempt?.transactionId) };
  return trialHttp(ctx, 'level_group_rebook_evidence', url);
}

function levelGroupRebookEvidence(ctx) {
  const rebook = ctx.levelGroupRebook;
  const evidence = msg.payload;
  if (!rebook || !trialCheckoutHttpVerified() || msg.url !== rebook.url || !levelGroupRecord(evidence)
    || evidence.tenantKey !== ctx.tenantKey || evidence.actorClientId !== ctx.actorClientId || evidence.exerciseId !== ctx.exerciseId
    || evidence.transactionId !== rebook.previous.transactionId || !['VOIDED', 'REFUNDED'].includes(evidence.transactionState)
    || !Array.isArray(evidence.bookingIds) || evidence.bookingIds.length !== 1 || !trialId(evidence.bookingIds[0])
    || rebook.earlierBookingIds.includes(evidence.bookingIds[0])
    || !Number.isSafeInteger(evidence.observedAt) || evidence.observedAt > Date.now()
    || Date.now() - evidence.observedAt >= levelGroupRebookMaxAge) return trialCheckoutPending();
  rebook.bookingId = evidence.bookingIds[0];
  rebook.observedAt = evidence.observedAt;
  rebook.transactionState = evidence.transactionState;
  return levelGroupReadExistingBookings(ctx);
}

function levelGroupCancelledBookingMatches(ctx, response) {
  if ((response.number !== undefined && response.number !== 0)
    || (response.totalPages !== undefined && response.totalPages !== 1) || response.content.length > 1000) return false;
  const rows = response.content;
  const fieldValues = (first, second) => [first, second].filter(value => value !== undefined);
  const unanimous = (values, matches) => values.length > 0 && values.every(matches);
  const exerciseIds = row => fieldValues(row.exercise?.id, row.exerciseId);
  if (rows.some(row => !unanimous(exerciseIds(row), value => trialId(value) && value === exerciseIds(row)[0]))) return false;
  const matches = rows.filter(row => exerciseIds(row)[0] === ctx.exerciseId);
  const { bookingId, earlierBookingIds } = ctx.levelGroupRebook;
  return matches.filter(row => row.id === bookingId).length === 1 && matches.every(row => trialId(row.id)
    && (row.id === bookingId || earlierBookingIds.includes(row.id))
    && unanimous(fieldValues(row.clientId, row.client?.id), value => value === ctx.actorClientId)
    && unanimous(fieldValues(row.status, row.state), value => ['CANCELLED', 'CANCELED'].includes(value)));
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
