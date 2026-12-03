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
  if (!levelRestriction) return null;
  return { schemaVersion: 1, tenantKey: owner.tenantKey, actorClientId: owner.actorClientId,
    operationId: owner.operationId, paymentRef: split.paymentRef, stationId: target.stationId, roomId: target.roomId,
    startsAt: new Date(start).toISOString(), endsAt: new Date(end).toISOString(),
    levelRestriction: levelRestriction.rule, policyRevision: proof.policyRevision, mode: proof.mode,
    evaluatedAt: new Date(proof.evaluatedAt).toISOString() };
}

function levelGameRecoverHubCreateAdmission(owner, split, saved) {
  const current = levelGameHubCreateAdmission(owner, split);
  if (!current || !levelGameTimestamp(saved?.evaluatedAt)
    || Date.parse(saved.evaluatedAt) > Date.parse(current.evaluatedAt) + 1000) return null;
  const fields = ['schemaVersion', 'tenantKey', 'actorClientId', 'operationId', 'paymentRef',
    'stationId', 'roomId', 'startsAt', 'endsAt'];
  const original = levelGameExplicit(saved.levelRestriction);
  return original && fields.every(field => saved[field] === current[field])
    && JSON.stringify(original.rule) === JSON.stringify(current.levelRestriction) ? saved : null;
}
