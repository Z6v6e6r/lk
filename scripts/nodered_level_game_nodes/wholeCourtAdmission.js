// Runs only after the RS256 verifier, profile check and original operation read.
// An existing HELD / CONFIRMED / DISPATCHING row never needs a new admission.
function wholeCourtCanDispatch() {
  const mode = levelGameMode();
  if (mode === 'invalid' || wholeCourtStopped()) return false;
  if (!Object.hasOwn(b, 'draftRevision')) return mode !== 'enforce';
  return mode === op.levelMode && Number.isSafeInteger(op.levelUntil) && op.levelUntil > Date.now();
}

function wholeCourtAdmission(next) {
  const mode = levelGameMode();
  if (mode === 'invalid' || wholeCourtStopped()) return unavailable();
  if (!Object.hasOwn(b, 'draftRevision')) {
    return mode === 'enforce' ? reply(409, { code: 'WHOLE_COURT_DRAFT_REQUIRED' }) : next();
  }
  if (wholeCourtCanDispatch()) return next();
  const prepare = globalValue('levelWholeCourtAdmissionV1');
  if (typeof prepare !== 'function') return unavailable();
  const actor = { actorId: c.sub, tenantId: c.tenant_id, providerClientId: c.provider_client_id, tenantKey: c.tenant_key };
  const expected = gcHash(JSON.stringify([actor.tenantId, actor.tenantKey, actor.actorId, actor.providerClientId]));
  const started = Date.now();
  return Promise.resolve().then(() => prepare({
    actor, authorization: 'Bearer ' + op.actorToken,
    command: { operationId: b.operationId, draftId: b.draftId, draftRevision: b.draftRevision,
      acceptedAmountMinor: b.amountMinor },
  })).then(result => {
    if (result?.status === 409) return reply(409, { code: 'WHOLE_COURT_ADMISSION_REJECTED' });
    const proof = result?.body;
    const local = value => gcMoscow(value).slice(0, 19) + '+03:00';
    const slot = gcHash(JSON.stringify([b.roomId, local(b.startsAt), local(b.endsAt)])).slice(7);
    if (result?.status !== 200 || proof?.state !== 'PREPARED_FOR_PAYMENT_ADMISSION'
      || result.actorHash !== expected || result.mode !== mode.toUpperCase()
      || !wholeCourtFresh(c) || proof.slotId !== slot
      || !['operationId', 'draftId', 'draftRevision', 'stationId', 'roomId', 'startsAt', 'endsAt',
        'amountMinor', 'currency'].every(key => proof[key] === b[key])
      || JSON.stringify(proof.levelRestriction) !== JSON.stringify(b.levelRestriction)
      || !Number.isSafeInteger(proof.expiresAt) || proof.expiresAt > Date.now() + 11000
      || Date.now() - started > 18000) return unavailable();
    op.levelUntil = proof.expiresAt;
    op.levelMode = mode;
    return wholeCourtCanDispatch() ? next() : unavailable();
  }, unavailable);
}
