function levelGameCreateTarget(ctx) {
  if (!ctx.levelGameRange || ![ctx.operationId, ctx.verifiedStudioId, ctx.verifiedRoomId].every(levelGameBindingId)
    || !/^\d{4}-\d{2}-\d{2}$/.test(ctx.date || '')
    || ![ctx.fromTime, ctx.toTime].every(time => /^\d{2}:\d{2}(?::00)?$/.test(time || ''))) return null;
  return JSON.stringify([ctx.verifiedStudioId, ctx.verifiedRoomId, ctx.date, ctx.fromTime, ctx.toTime, ctx.levelGameRange.rule]);
}

function levelGameCreateProofFresh(ctx, target) {
  const proof = ctx.levelGameProof;
  const age = Date.now() - proof?.evaluatedAt;
  return target !== null && proof?.resume === 'create' && age >= -1000 && age < 10000
    && proof.tenantId === ctx.levelGameTenant && proof.clientId === ctx.clientId
    && proof.operationId === ctx.operationId && proof.createTarget === target;
}

function levelGameSavedAnchor(value, organizerClientId) {
  return value?.schemaVersion === 1 && value.source === 'CUP_CANONICAL'
    && value.organizerClientId === organizerClientId && levelGameBindingId(organizerClientId)
    && value.scale === levelGameScale && levelGameNumber(value.ratingNumeric)
    && levelGameTimestamp(value.capturedAt)
    ? { schemaVersion: 1, organizerClientId, ratingNumeric: value.ratingNumeric, scale: value.scale,
      source: value.source, capturedAt: value.capturedAt }
    : null;
}

function levelGameHubCreateAdmission(owner, split) {
  const proof = split?.levelGameProof;
  if (owner.caller !== 'split' || owner.managedAction !== 'CREATE_GAME' || split?.action !== 'create'
    || !levelGameCreateProofFresh(split, levelGameCreateTarget(split))
    || owner.tenantKey !== split.levelGameTenant || owner.actorClientId !== split.clientId
    || owner.operationId !== split.operationId || !levelGameBindingId(split.paymentRef)
    || !Number.isSafeInteger(proof.policyRevision) || proof.policyRevision < 0
    || !['OFF', 'SHADOW', 'ENFORCE'].includes(proof.mode)) return null;

  const time = value => Date.parse(split.date + 'T' + value + '+03:00');
  const start = time(split.fromTime);
  const end = time(split.toTime === '00:00' || split.toTime === '00:00:00' ? '24:00' : split.toTime);
  const target = owner.lk1?.target;
  const payload = owner.lk1CreatePayload;
  if (!Number.isFinite(start) || !(end > start) || target?.category !== 'GAME'
    || target.stationId !== split.verifiedStudioId || target.roomId !== split.verifiedRoomId
    || Date.parse(target.startsAt) !== start || target.durationMinutes * 60000 !== end - start
    || payload?.roomId !== target.roomId || Date.parse(payload.timeFrom) !== start
    || Date.parse(payload.timeTo) !== end) return null;

  const levelRestriction = levelGameExplicit(split.levelGameRange.rule);
  const anchor = levelGameSavedAnchor(proof.anchor, owner.actorClientId);
  if (!levelRestriction || (proof.mode === 'ENFORCE' && !anchor)) return null;
  return { schemaVersion: 1, tenantKey: owner.tenantKey, actorClientId: owner.actorClientId,
    operationId: owner.operationId, paymentRef: split.paymentRef, stationId: target.stationId, roomId: target.roomId,
    startsAt: new Date(start).toISOString(), endsAt: new Date(end).toISOString(),
    levelRestriction: levelRestriction.rule, policyRevision: proof.policyRevision, mode: proof.mode,
    evaluatedAt: new Date(proof.evaluatedAt).toISOString(), anchor };
}

function levelGameCreateAdmissionFresh(admission) {
  const age = Date.now() - Date.parse(admission?.evaluatedAt);
  return levelGameTimestamp(admission?.evaluatedAt) && age >= -1000 && age < 10000;
}

function levelGameRecoverHubCreateAdmission(owner, split, saved) {
  const current = levelGameHubCreateAdmission(owner, split);
  if (!current || !levelGameCreateAdmissionFresh(saved)) return null;
  const { evaluatedAt: previousAt, anchor: previousAnchor, ...previousBinding } = saved;
  const { evaluatedAt: currentAt, anchor: currentAnchor, ...currentBinding } = current;
  if (Date.parse(previousAt) > Date.parse(currentAt) + 1000
    || JSON.stringify(previousBinding) !== JSON.stringify(currentBinding)) return null;
  if (previousAnchor === null && currentAnchor === null) return saved;
  const original = levelGameSavedAnchor(previousAnchor, owner.actorClientId);
  return original && currentAnchor && original.ratingNumeric === currentAnchor.ratingNumeric
    && Date.parse(original.capturedAt) <= Date.parse(previousAt) ? saved : null;
}

function levelGamePublicationAnchor(request, operation) {
  const saved = operation?.levelCreateAdmission;
  const target = operation?.lk1?.target;
  if (!saved || saved.schemaVersion !== 1 || saved.mode !== 'ENFORCE'
    || !Number.isSafeInteger(saved.policyRevision) || saved.policyRevision < 0
    || !levelGameTimestamp(saved.evaluatedAt) || !levelGameBindingId(operation.operationId)
    || operation.state !== 'CONFIRMED' || operation.category !== 'open_game'
    || operation.tenantKey !== request.tenantKey || operation.actorClientId !== request.actorClientId
    || operation._id !== 'lk1-product:' + JSON.stringify([request.tenantKey, request.actorClientId, operation.operationId])
    || operation.exerciseId !== request.exerciseId || operation.bookingId !== request.bookingId
    || operation.lk1?.transactionId !== request.transactionId
    || saved.operationId !== operation.operationId || saved.tenantKey !== request.tenantKey
    || saved.actorClientId !== request.actorClientId || saved.paymentRef !== request.paymentRef
    || saved.stationId !== request.stationId || saved.roomId !== request.roomId
    || saved.startsAt !== request.startsAt || saved.endsAt !== request.endsAt
    || target?.category !== 'GAME' || target.eventId !== operation.exerciseId
    || target.stationId !== saved.stationId || target.roomId !== saved.roomId
    || Date.parse(target.startsAt) !== Date.parse(saved.startsAt)
    || target.durationMinutes * 60000 !== Date.parse(saved.endsAt) - Date.parse(saved.startsAt)) return null;
  const storedRule = levelGameExplicit(saved.levelRestriction);
  if (!storedRule || JSON.stringify(storedRule.rule) !== JSON.stringify(request.levelRestriction)) return null;
  const anchor = levelGameSavedAnchor(saved.anchor, request.actorClientId);
  return anchor && Date.parse(anchor.capturedAt) <= Date.parse(saved.evaluatedAt) ? anchor : null;
}

function levelGamePublicationBindingHash(binding, crypto) {
  const { tenantKey, actorClientId, paymentRef, exerciseId, bookingId, transactionId,
    stationId, roomId, startsAt, endsAt, levelRestriction } = binding;
  return crypto.createHash('sha256').update(JSON.stringify([
    tenantKey, actorClientId, paymentRef, exerciseId, bookingId, transactionId,
    stationId, roomId, startsAt, endsAt, levelRestriction?.minLevel ?? null, levelRestriction?.maxLevel ?? null,
  ])).digest('hex');
}
