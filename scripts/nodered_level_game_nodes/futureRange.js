function levelFutureRangeFailure(statusCode) {
  delete msg._levelFutureRange;
  delete msg._futureGameAuth;
  msg.statusCode = statusCode;
  msg.headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  msg.payload = { code: 'GAME_CREATE_RANGE_UNVERIFIED', error: 'Не удалось подтвердить диапазон исходной операции.' };
  return [null, msg, null];
}

const pending = msg._levelFutureRange;
const auth = msg._futureGameAuth;
const evidence = auth?.providerEvidence;
if (!auth?.verified || !evidence?.exerciseId || !evidence.actorBookingId || !auth.actorClientId || !auth.tenantKey) {
  return levelFutureRangeFailure(503);
}
if (!pending) {
  const body = msg.payload;
  const refs = [body?.payment?.paymentRef, body?.metadata?.paymentRef, body?.paymentRef]
    .filter(value => typeof value === 'string' && value);
  if (new Set(refs).size > 1) return levelFutureRangeFailure(409);
  msg._levelFutureRange = { body, paymentRef: refs[0] ?? null };
  msg.payload = [{ tenantKey: auth.tenantKey, actorClientId: auth.actorClientId, $or: [
    { kind: 'LEVEL_CASH_SPLIT_CREATE_V1', 'receipt.exerciseId': evidence.exerciseId, 'receipt.bookingId': evidence.actorBookingId },
    { state: 'CONFIRMED', category: 'open_game', exerciseId: evidence.exerciseId, bookingId: evidence.actorBookingId },
  ] }, { limit: 2, readConcern: { level: 'majority' }, maxTimeMS: 2000 }];
  return [null, null, msg];
}
if (msg.error || !Array.isArray(msg.payload) || msg.payload.length > 1) return levelFutureRangeFailure(503);
const [operation] = msg.payload;
const body = pending.body;
const split = body?.settings?.payMode === 'split' || body?.metadata?.splitPayment?.enabled === true;
if (!operation && split) return levelFutureRangeFailure(409);
if (operation) {
  if (operation.tenantKey !== auth.tenantKey || operation.actorClientId !== auth.actorClientId) {
    return levelFutureRangeFailure(409);
  }
  const cash = operation.kind === 'LEVEL_CASH_SPLIT_CREATE_V1';
  const admission = operation.levelCreateAdmission;
  const receipt = operation.receipt;
  const target = operation.lk1?.target;
  const start = Date.parse(evidence.date + 'T' + evidence.timeFrom + ':00+03:00');
  let end = Date.parse(evidence.date + 'T' + evidence.timeTo + ':00+03:00');
  if (end < start) end += 86400000;
  const saved = cash ? levelGameExplicit(operation.levelRestriction)
    : admission ? levelGameExplicit(admission.levelRestriction) : { rule: null };
  const paymentRef = cash ? operation.paymentRef : admission?.paymentRef ?? operation.createReceipt?.paymentRef;
  const tuple = cash ? {
    exerciseId: receipt?.exerciseId, bookingId: receipt?.bookingId, studioId: operation.studioId,
    roomId: operation.roomId, startsAt: operation.fromTime, endsAt: operation.toTime,
  } : {
    exerciseId: operation.exerciseId, bookingId: operation.bookingId, studioId: target?.stationId,
    roomId: target?.roomId, startsAt: target?.startsAt, endsAt: operation.lk1?.createPayload?.timeTo,
  };
  if (!saved || tuple.exerciseId !== evidence.exerciseId || tuple.bookingId !== evidence.actorBookingId
    || tuple.studioId?.toLowerCase() !== evidence.studioId || tuple.roomId?.toLowerCase() !== evidence.roomId
    || Date.parse(tuple.startsAt) !== start || Date.parse(tuple.endsAt) !== end
    || (paymentRef ? paymentRef !== pending.paymentRef : cash || admission || auth.mode === 'draft' || evidence.settled !== true)
    || (cash ? operation.state !== 'RECEIPTED'
      : operation.state !== 'CONFIRMED' || operation.releasedAt || operation.releaseSource
        || operation.lk1?.unpaidCancellation || operation.lk1?.freeCancellationReturn
        || operation.lk1?.cancelledAllowanceRelease)
    || (admission && (admission.schemaVersion !== 1 || admission.tenantKey !== auth.tenantKey
      || admission.actorClientId !== auth.actorClientId || admission.operationId !== operation.operationId
      || admission.stationId !== tuple.studioId || admission.roomId !== tuple.roomId
      || Date.parse(admission.startsAt) !== start || Date.parse(admission.endsAt) !== end))) return levelFutureRangeFailure(409);
  const submitted = Object.hasOwn(body.settings ?? {}, 'levelRestriction')
    ? levelGameExplicit(body.settings.levelRestriction) : saved;
  if (!submitted || JSON.stringify(submitted.rule) !== JSON.stringify(saved.rule)) return levelFutureRangeFailure(409);
  body.settings = { ...body.settings, levelRestriction: saved.rule };
}
delete msg._levelFutureRange;
delete msg.error;
msg.payload = body;
return [msg, null, null];
