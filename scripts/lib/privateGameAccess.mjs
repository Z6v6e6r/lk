// These functions are embedded in the pinned Node-RED graph by the offline composer.
export function privateAdmission(ctx, split, body, resident) {
  if (!split || resident || ctx.action === 'release' || ctx.action === 'cancel-free') return null;
  if (split.action === 'join') {
    return split.privateJoinRestricted === true ? 'PRIVATE_GAME_SUBSCRIPTION_UNAVAILABLE' : null;
  }
  if (split.action !== 'create') return null;
  // Old organizers sent visibility only for server-owned cards. Do not infer
  // public consent from a missing card or let two conflicting flags through.
  const card = body?.createCard;
  const flag = body?.createPrivate;
  const value = flag === undefined ? card?.isPrivate : flag;
  if (typeof value !== 'boolean' || (card != null && card.isPrivate !== value)) {
    return 'GAME_VISIBILITY_REQUIRED';
  }
  return value ? 'PRIVATE_GAME_SUBSCRIPTION_UNAVAILABLE' : null;
}

export function exerciseIds(row) {
  const values = [row.booking, row.metadata, row.metadata?.splitPayment].flatMap(part =>
    [part?.exerciseId, part?.vivaExerciseId, part?.exercise_id, part?.viva_exercise_id]);
  return [...new Set(values.filter(v => v != null && v !== '').map(v =>
    typeof v === 'string' ? v.trim().toLowerCase() : ''))];
}

export function acceptsGamePatch(game, body, exercises = exerciseIds) {
  if (!game.gameAccessV1) return true;
  if (exercises(body).some(id => !id || id !== game.gameAccessExercise)) return false;
  if (!Object.hasOwn(body, 'settings')) return true;
  const settings = body.settings;
  if (!settings || typeof settings !== 'object' || Array.isArray(settings) || Object.hasOwn(settings, 'private')) return false;
  if (!Object.hasOwn(settings, 'isPrivate')) settings.isPrivate = game.settings?.isPrivate === true;
  return typeof settings.isPrivate === 'boolean' && !(game.gameAccessV1 === 'openOnly' && settings.isPrivate);
}

export function gameDenied(msg, statusCode = 409) {
  const unknown = statusCode === 503;
  return { req: msg.req, res: msg.res, statusCode, headers: { 'Cache-Control': 'no-store' },
    payload: { code: unknown ? 'PRIVATE_GAME_ACCESS_UNKNOWN' : 'PRIVATE_GAME_SUBSCRIPTION_UNAVAILABLE',
      error: unknown ? 'Не удалось проверить условия игры. Обновите страницу.'
        : 'Игру по подписке можно создать только открытой.' } };
}

// Keep the normalized output local to this HTTP request. Mongo sees only the
// keys needed for the read. No response/autojoin is released before it returns.
export function routeCardAccess(msg, prepare, deny = gameDenied) {
  const stop = status => [null, deny(msg, status)];
  const pending = msg.req?._lkGameAccess;
  if (msg._gameAccessRead && !pending) return stop(503);
  const out = msg._gameAccessRead ? pending : prepare();
  // The legacy receipt gate reads this filter before claiming the payment.
  // Its write then compares the same document's id, status and updatedAt.
  const confirm = out?.[4];
  if (confirm?._confirmReceiptPlan?.family === 'game') {
    const record = confirm.payload?.$set;
    if (!confirm.query || !record) return stop(503);
    const exercises = exerciseIds(record);
    const hidden = record.settings?.isPrivate;
    const allowed = [
      { gameAccessV1: { $exists: false } },
      // A full-court draft can receive its exercise only at payment sync.
      { gameAccessV1: 'standard', gameAccessExercise: { $exists: false }, 'settings.isPrivate': hidden ?? null },
    ];
    if (exercises.length === 1 && exercises[0]) {
      allowed.push({
        gameAccessV1: hidden === false ? { $in: ['standard', 'openOnly'] } : 'standard',
        gameAccessExercise: exercises[0],
        'settings.isPrivate': hidden ?? null,
      });
    }
    confirm.query.$and = [...(confirm.query.$and ?? []), { $or: allowed }];
    return out;
  }
  const write = out?.[0];
  const draft = out?.[6]?._gamePaymentConfirmCtx?.pending ?? out?.[6]?.payload;
  const row = write?.payload?.$set ?? draft?.[1]?.$setOnInsert;
  const insert = write?.payload?.$setOnInsert ?? draft?.[1]?.$setOnInsert;
  if (!row || !insert) return out;
  // Never authorize an update to a protected card by a new payment mode.
  if (write?.query && row.settings?.isPrivate === true) {
    write.query.gameAccessV1 = { $ne: 'openOnly' };
  }
  if (write?._requestMode === 'confirm' || msg._scheduleLegacy) return out;
  if (!msg._gameAccessRead) {
    const b = row.booking, s = row.metadata?.splitPayment;
    const ids = list => [...new Set(list.filter(v => typeof v === 'string' && v.trim()).map(v => v.trim()))];
    const exercises = exerciseIds(row);
    const bookings = ids([s?.organizerBookingId, ...(Array.isArray(b?.bookingIds) ? b.bookingIds : [])]);
    const keys = [...exercises.map(id => 'exercise:' + id.toLowerCase()), ...bookings.map(id => 'booking:' + id.toLowerCase())];
    if (exercises.includes('') || exercises.length > 1 || (s && !exercises.length)) return stop(409);
    if (exercises.length) insert.gameAccessExercise = exercises[0].toLowerCase();
    if (!keys.length) {
      if (s || row.settings?.payMode === 'split') return stop(409);
      insert.gameAccessV1 = 'standard';
      return out;
    }
    if (!msg.req || pending) return stop(503);
    Object.defineProperty(msg.req, '_lkGameAccess', { value: out, configurable: true });
    const outputs = [];
    outputs[7] = { req: msg.req, res: msg.res, _gameAccessRead: true,
      payload: [{ gameAccessKeys: { $in: keys } }, { projection: { _id: 0, gameAccessKeys: 1 },
        limit: 1, hint: 'lk_private_game_keys_v1', maxTimeMS: 2000 }] };
    return outputs;
  }
  delete msg.req._lkGameAccess;
  if (msg.error || !Array.isArray(msg.payload) || msg.payload.length > 1
    || msg.payload.some(op => !Array.isArray(op?.gameAccessKeys) || !op.gameAccessKeys.length)) return stop(503);
  const restricted = msg.payload.length === 1;
  if (restricted && row.settings?.isPrivate !== false) return stop(409);
  insert.gameAccessV1 = restricted ? 'openOnly' : 'standard';
  if (write?.query) {
    // Match old unmarked records without retroactively changing their terms.
    const terms = { gameAccessV1: insert.gameAccessV1,
      gameAccessExercise: insert.gameAccessExercise ?? { $exists: false } };
    write.query.$and = [...(write.query.$and ?? []), { $or: [{ gameAccessV1: { $exists: false } }, terms] }];
  }
  return out;
}

// Keep the HTTP response and autojoin together until the *same* write returns.
// A duplicate-key refusal, unacknowledged upsert or missing context is not success.
export function acknowledgeCard(msg, prepare, deny = gameDenied) {
  const request = msg.req;
  if (msg._gameAccessSave) {
    const held = request?._lkGameSave;
    if (request) delete request._lkGameSave;
    const ack = msg.payload;
    if (!held || msg.error || ack?.acknowledged !== true ||
      !((ack.matchedCount === 1 && ack.upsertedCount === 0)
      || (ack.matchedCount === 0 && ack.upsertedCount === 1))) {
      return [null, deny(msg, 503)];
    }
    return held;
  }
  const out = prepare();
  const write = out?.[0];
  if (!write) return out;
  if (!request || request._lkGameSave) return [null, deny(msg, 503)];
  Object.defineProperty(request, '_lkGameSave', { value: [null, ...out.slice(1)], configurable: true });
  write._gameAccessSave = true;
  return [write];
}
