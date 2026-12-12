import { unpaidEvidenceConflict } from './lk1UnpaidBookingCancellation.mjs';
import { readFileSync } from 'node:fs';
import { trainingContractSource } from './trainingRegistrationOwnerSource.mjs';

const read = file => readFileSync(new URL('../nodered_training_registration_nodes/' + file + '.js', import.meta.url), 'utf8');
const replace = (s, anchor, next) => {
  if (s.split(anchor).length !== 2) throw Error('Managed training anchor drift: ' + anchor.slice(0, 48));
  return s.replace(anchor, () => next);
};
export const managedTrainingPath = '/lk/integrations/v1/training-managed-admissions';
export const cupTrainingPath = '/lk/integrations/v1/training-cup-admissions';
export function managedTrainingVerifier({ cup = false, stop = false } = {}) {
  const mode = cup ? 'cup' : 'managed';
  const prelude = readFileSync(new URL('../nodered_booked_operation_receiver_nodes/_booked_operation_delegation_prelude.js', import.meta.url), 'utf8');
  let verifier = replace(read('_training_registration_delegation'), "mode === 'admit' && Object.hasOwn(c, 'recovery_only')",
    "mode === 'managed' && Object.hasOwn(c, 'recovery_only')");
  verifier = replace(verifier, "  if (mode === 'read') {", String.raw`  if (mode === 'managed') {
    request = trManagedRequest(msg.payload, c);
    if (!request || !/^application\/json(?:;\s*charset=utf-8)?$/i.test(bookedOperationHeader(msg, 'content-type') || '')
      || trHash('training-registration-managed:v1\0' + JSON.stringify(request)) !== c.request_sha256)
      return fail(400, 'TRAINING_MANAGED_REQUEST_INVALID');
  } else if (mode === 'read') {`);
  let ingress = read('managed_ingress');
  if (cup) {
    verifier = verifier.replaceAll("mode === 'managed'", "mode === 'cup'")
      .replace('training-registration-managed:v1', 'training-registration-cup:v1');
    ingress = replace(ingress, "trVerify(msg, env, 'managed')", "trVerify(msg, env, 'cup')");
    ingress = replace(ingress, "msg._levelManaged = {", "const signed = { subscriptionId: c.subscription_id,");
    ingress = ingress.slice(0, ingress.indexOf('msg.req.headers.authorization =')) +
      'const stopped = ' + stop + ';\n' + read('cup_ingress');
  }
  return [prelude, trainingContractSource(), 'trPaths.' + mode + ' = ' + JSON.stringify(cup ? cupTrainingPath : managedTrainingPath) + ';',
    read('managed_contract'), verifier, ingress].join('\n');
}

export function managedTrainingPrepare(source) {
  return replace(source, 'msg._subscriptionBooking = {\n  caller: "http",',
    'msg._subscriptionBooking = {\n  caller: "http",\n  ...(msg._levelManaged ? { levelManaged: msg._levelManaged } : {}),');
}

export function managedTrainingRouter(source, stop) {
  source = replace(source, "&& read?.resume === 'managed'", `&& (read?.resume === 'managed'
      || (read?.resume === 'dispatch' && ctx.levelManaged && ctx.levelGroupSavedEffect?.step === 'booking_create'
        && ctx.levelGroupSavedEffect.index === OUTPUT_HTTP && read.requestId === 'dispatch:' + msg._msgid))`);
  const emit = 'const emit = (index, value = msg, levelObserved = false) => {';
  source = replace(source, emit, 'const levelManagedStopped = ' + stop + ';\n' + read('managed_effect') + '\n' + emit + `
  if (value._subscriptionBooking?.levelManaged && index !== OUTPUT_FINAL) {
    const blocked = levelManagedGate(index, value);
    if (blocked) return blocked;
  }`);
  const profile = '  ctx.actorClientId = toStr(profile?.id || profile?.clientId);';
  source = replace(source, profile, profile + `
  if (ctx.levelManaged && (ctx.actorClientId !== ctx.levelManaged.actorClientId
    || [profile.id, profile.clientId].some(id => id != null && id !== ctx.actorClientId)
    || msg.error || msg.method !== 'GET' || msg.responseUrl !== msg.url
    || msg.url !== VIVA_API_BASE + '/end-user/api/v1/' + ctx.tenantKey + '/profile')) {
    return finishError(ctx, 403, 'Не удалось подтвердить профиль', { code: 'TRAINING_ACTOR_MISMATCH' });
  }`);
  // The signed initial ALLOW must belong to this request, not just parse as a timestamp.
  source = replace(source, 'if (dispatch) ctx.levelGroupRead.startedAt = Date.now();',
    'if (dispatch || ctx.levelManaged) ctx.levelGroupRead.startedAt = Date.now();');
  const decision = '    const evidence = { typeId: read.typeId, directionId: read.directionId, mode: read.mode,';
  source = replace(source, decision, `    if (ctx.levelManaged) {
      const evaluatedAt = Date.parse(msg.payload?.evaluatedAt);
      const age = Date.now() - evaluatedAt;
      if (!Number.isSafeInteger(read.startedAt) || evaluatedAt < read.startedAt - 1000
        || !(age >= 0 && age < 10000)) return levelGroupManagedFailure(ctx);
      ctx.levelManaged.evaluatedAt = evaluatedAt;
    }
` + decision);
  // The target guard follows the first DIRECTION decision but precedes the
  // canonical journal. Losing operations must not reserve visits or minutes.
  const beforeTrial = '  if (index === OUTPUT_MONGO_INSERT && ctx?.trialExercise && ctx.trialInsertGrant !== true) {';
  source = replace(source, beforeTrial, `  if (index === OUTPUT_MONGO_INSERT && ctx?.levelManaged && ctx.step === 'operation_insert'
    && ctx.levelManaged.seatKey !== levelManagedSeatKey(ctx.levelManaged)) return levelManagedSeatClaim(value);
` + beforeTrial);
  const inserted = 'if (ctx.step === "operation_insert") {';
  source = replace(source, inserted, `if (ctx.step === 'lk1_managed_training_seat_claim' || ctx.step === 'lk1_managed_training_seat_read') {
    const signed = ctx.levelManaged;
    if (!signed?.pendingInsert || signed.seatKey || msg.error || signed.claimKey !== ctx.operationKey)
      return lk1Stop(ctx, 'TRAINING_SEAT_UNRESOLVED');
    const key = levelManagedSeatKey(signed);
    if (ctx.step === 'lk1_managed_training_seat_claim') {
      const ack = msg.payload;
      const inserted = ack?.matchedCount === 0 && ack.upsertedCount === 1 && ack.upsertedId === key;
      if (ack?.acknowledged !== true || ack.modifiedCount !== 0 || (!inserted && lk1MongoMatched(ack) !== 1))
        return lk1Stop(ctx, 'TRAINING_SEAT_UNRESOLVED');
      ctx.step = 'lk1_managed_training_seat_read';
      msg.payload = [{ _id: key }, { readConcern: { level: 'majority' }, readPreference: 'primary', collation: { locale: 'simple' }, limit: 2 }];
      return emit(OUTPUT_MONGO_FIND);
    }
    const row = Array.isArray(msg.payload) && msg.payload.length === 1 ? msg.payload[0] : null;
    if (row?._id !== key || row.kind !== 'SIGNED_TRAINING_SEAT_V1'
      || row.ownerOperationKey !== ctx.operationKey || row.ownerBinding !== signed.binding)
      return lk1Stop(ctx, 'TRAINING_SEAT_UNRESOLVED');
    signed.seatKey = key;
    ctx.step = 'operation_insert';
    msg.payload = signed.pendingInsert;
    delete signed.pendingInsert;
    return emit(OUTPUT_MONGO_INSERT);
  }
  ` + inserted);
  // The legacy daily-limit retry clears the observed row before ordinary
  // ingress validation. Keep signed and unsigned bookings out of each other's retry path.
  source = replace(source, '  && lk1DailyVisitConflict(msg.payload[0])) {',
    '  && !ctx.levelManaged && !msg.payload[0]?.levelManagedBinding && lk1DailyVisitConflict(msg.payload[0])) {');
  const ingress = 'if (ctx.step === "lk1_ingress_operation_find") {';
  source = replace(source, ingress, unpaidEvidenceConflict.toString() + '\n' + read('managed_replay') + '\n' + ingress);
  for (const step of ['lk1_ingress_operation_find', 'lk1_operation_find']) {
    const anchor = 'if (ctx.step === "' + step + '") {';
    source = replace(source, anchor, anchor + `
  const signed = ctx.levelManaged;
  const original = Array.isArray(msg.payload) && msg.payload.length === 1 ? msg.payload[0] : null;
  if ((original?.levelManagedBinding || signed) && original) {
    if (!signed || original.levelManagedBinding !== signed.binding || original.category !== 'group_training'
      || original.exerciseId !== signed.exerciseId || original.state !== 'CONFIRMED' || !original.bookingId
      || !levelManagedQuoteMatches({ ...ctx, category: original.category, managedAction: 'BOOK_GROUP_TRAINING',
        studioId: original.lk1?.target?.stationId }, signed, original.lk1)) {
      return lk1Stop(ctx, 'TRAINING_ORIGINAL_REQUIRED');
    }
    signed.replay = true;
  } else if (signed && (signed.originalOnly || levelManagedStopped)) return lk1Stop(ctx, 'TRAINING_ORIGINAL_REQUIRED');`);
  }
  const done = '    ctx.confirmedBookingId = operation.bookingId;\n    // Split join/create only:';
  source = replace(source, done, `    ctx.confirmedBookingId = operation.bookingId;
    if (ctx.levelManaged) return levelManagedTrainingReplayStart(operation);
    // Split join/create only:`);
  const noCharge = '  if (ctx.lk1.decision.benefit.finalPriceMinor === 0) return lk1Finish(ctx);';
  source = replace(source, noCharge, `  if (ctx.levelManaged && ctx.lk1.decision.benefit.finalPriceMinor === 0)
    return levelManagedTrainingReplayStart({ exerciseId: ctx.exerciseId });
` + noCharge);
  const saved = 'if (ctx.step === "lk1_checkout_saved") {';
  source = replace(source, saved, saved + `
  if (ctx.levelManaged && !msg.error && lk1MongoMatched(msg.payload) === 1) {
    return levelManagedTrainingReplayStart({ exerciseId: ctx.exerciseId });
  }`);
  const again = '      return lk1Checkout(ctx);';
  return replace(source, again, '      if (ctx.levelManaged) return levelManagedTrainingReplayStart(operation);\n' + again);
}
