// Code shared by the graph builder and synthetic tests. Never accept a client
// card, a roster, authority fields, payment details or a client-selected game ID.
export function createCardIntent(msg, ctx, decision, id) {
  const s = msg._splitCtx, body = msg.req?.body, draft = body?.createCard;
  if (draft?.version !== 1 || ctx.caller !== 'split' || ctx.managedAction !== 'CREATE_GAME'
    || !ctx.lk1BeforeCreate || !ctx.cardProfile || !ctx.actorPhone || !ctx.actorClientId || !ctx.tenantKey
    || s?.action !== 'create' || s.operationId !== ctx.operationId || s.exerciseId
    || s.clientSubscriptionId !== ctx.clientSubscriptionId || s.clientId !== ctx.actorClientId
    || s.paymentRef !== body.paymentRef || !s.paymentRef || ![2, 4].includes(s.shareCount)
    || s.maxClientsCount !== s.shareCount || typeof draft.isPrivate !== 'boolean'
    || typeof draft.ratingGame !== 'boolean' || decision.eligible !== true
    || decision.benefit?.finalPriceMinor !== 0 || !id) return null;
  const text = x => typeof x === 'string' ? x : null;
  const rating = draft.ratingRangePrecise;
  const settings = { payMode: 'split', isPrivate: draft.isPrivate, ratingGame: draft.ratingGame,
    minRating: text(draft.minRating), maxRating: text(draft.maxRating) };
  const selection = draft.communityAutoPublish;
  const selected = selection?.selectedCommunityIds;
  const meta = {
    gameFormat: s.shareCount === 2 ? 'singles' : 'doubles',
    ...(draft.gameTitle ? { gameTitle: text(draft.gameTitle) } : {}),
    ...(draft.participantComment ? { participantComment: text(draft.participantComment) } : {}),
    ...(draft.joinPrice ? { joinPrice: text(draft.joinPrice) } : {}),
  };
  if (rating?.touched === true) {
    meta.ratingRangePrecise = { touched: true };
    for (const k of ['minGrade', 'minLevel', 'maxGrade', 'maxLevel', 'minLabel', 'maxLabel']) {
      if (typeof rating[k] !== 'string' && !Number.isFinite(rating[k])) return null;
      meta.ratingRangePrecise[k] = rating[k];
    }
    // Some CREATE cards encode one whole grade as its LK1 numeric preset in
    // *Grade and repeat the plain letter in *Level and *Label. Preserve all
    // four quarters before sealing the receipt. Never infer from a score alone.
    if (draft.ratingGame && typeof rating.minGrade === 'number' && rating.minGrade === rating.maxGrade) {
      const preset = new Map([[2, 'D'], [2.5, 'D+'], [3, 'C'], [3.5, 'C+'], [4.2, 'B'], [5, 'B+'], [6, 'A']]);
      const grade = preset.get(rating.minGrade);
      if (grade && [rating.minLevel, rating.maxLevel, rating.minLabel, rating.maxLabel].every(v => v === grade)
        && [draft.minRating, draft.maxRating].every(v => v == null || v === grade || v === rating.minGrade)) {
        settings.minRating = settings.maxRating = grade;
        // Keep the whole-grade labels so a card at the size limit still fits.
        Object.assign(meta.ratingRangePrecise, { minGrade: grade, minLevel: 1, maxGrade: grade, maxLevel: 4 });
      }
    }
  }
  if (selection) {
    if (!Array.isArray(selected) || selected.some(k => !text(k)) || !Array.isArray(selection.communities)) return null;
    meta.communityAutoPublish = { enabled: true, mode: 'selected_communities', posts: {},
      stationCommunityId: text(selection.stationCommunityId), selectionTouched: selection.selectionTouched === true,
      selectedCommunityIds: selected, communities: selected.map(communityId => ({ communityId,
        communityName: text(selection.communities.find(c => c?.communityId === communityId)?.communityName) || communityId,
        postId: null, status: 'PENDING', error: null })) };
    meta.communityAutoPublishDev = meta.communityAutoPublish;
  }
  const intent = { id, meta, settings,
    display: ctx.cardProfile,
    slotId: text(draft.slotId), studioName: text(body.studioName), roomName: text(body.roomName) };
  return JSON.stringify(intent).length <= 12000 ? intent : null;
}

export function projectCreateCard(s, b, result, paidAt) {
  const q = b.lk1, target = q?.target, receipt = b.cardReceipt, d = receipt?.card;
  if (!d?.id || !b.actorClientId || !b.actorPhone || !b.tenantKey || !b.confirmedBookingId
    || b.step !== 'operation_confirm' || b.caller !== 'split' || b.managedAction !== 'CREATE_GAME'
    || !s.ownsExercise || !s.exerciseId || s.action !== 'create' || s.exerciseId !== b.exerciseId
    || b.exerciseId !== target?.eventId || target.stationId !== s.studioId || target.roomId !== s.roomId
    || s.clientSubscriptionId !== b.clientSubscriptionId || s.operationId !== b.operationId
    || s.lk1CreateBinding?.fingerprint !== q.fingerprint || s.lk1CreateBinding?.operationKey !== b.operationKey
    || q.decision?.eligible !== true || q.decision.benefit?.finalPriceMinor !== 0
    || q.checkout || q.transactionId || q.transactionAttemptedAt || result.transactionId || result.paymentUrl
    || result.state !== 'CONFIRMED' || result.toPayMinor !== 0 || result.toPay !== 0
    || result.operationId !== b.operationId || result.bookingId !== b.confirmedBookingId
    || result.exerciseId !== b.exerciseId || s.paymentRef !== receipt.paymentRef || result.paymentRef !== s.paymentRef
    || !Number.isSafeInteger(target.basePriceMinor) || target.basePriceMinor < 0) return null;
  const paymentRef = receipt.paymentRef, exerciseId = b.exerciseId, bookingIds = [b.confirmedBookingId];
  const organizer = { ...d.display, id: b.actorClientId, phone: b.actorPhone };
  const shared = { exerciseId, vivaExerciseId: exerciseId, bookingIds };
  const base = target.basePriceMinor;
  const payment = { paymentRef, bookingIds, paidAt, amount: 0, paymentUrl: null, paid: true, paymentMethod: 'WIDGET' };
  const splitPayment = {
    enabled: true, mode: 'group_booking', status: 'ACTIVE', shareCount: s.shareCount,
    shareAmount: base / 100, shareAmountMinor: base, baseShareAmount: base / 100, baseShareAmountMinor: base,
    discountAmount: 0, discountAmountMinor: 0, totalAmount: s.totalAmount, oneTimeBaseAmount: s.oneTimeBaseAmount,
    deadlineAt: receipt.deadlineAt, assembleDeadlineAt: receipt.assembleDeadlineAt,
    vivaExerciseId: exerciseId, organizerBookingId: b.confirmedBookingId,
    directionId: q.createPayload.directionId, exerciseTypeId: q.createPayload.typeId,
    selectedPaymentMode: 'subscription', clientSubscriptionId: b.clientSubscriptionId,
    pricingPolicy: s.pricingPolicy || null, paymentModes: [],
    payments: [{ role: 'ORGANIZER', status: 'PAID', paymentRef, paidAt, amount: 0, amountMinor: 0,
      clientId: b.actorClientId, phone: b.actorPhone, phoneNorm: b.actorPhone, bookingId: b.confirmedBookingId,
      transactionId: null, paymentUrl: null, spot: b.confirmedSpot || 1 }],
  };
  return { id: d.id, tenantKey: b.tenantKey, paymentRef, organizer, status: 'PAID', payment,
    participants: [{ ...organizer, source: 'ORGANIZER', status: 'CONFIRMED' }], waitlist: [],
    settings: d.settings, invite: { waitlistEnabled: true, maxPlayers: s.shareCount },
    booking: { ...shared, slotId: d.slotId, studioId: s.studioId, roomId: s.roomId,
      studioName: d.studioName, roomName: d.roomName, date: s.date, timeFrom: s.fromTime, timeTo: s.toTime,
      timeFromIso: s.timeFrom, timeToIso: s.timeTo,
      masterServiceId: s.masterServiceId, subServiceIds: s.subServiceIds, durationMinutes: target.durationMinutes },
    metadata: { ...d.meta, ...shared, createDigest: receipt.cardDigest, paymentRef, source: 'games_split_widget', sourceMode: 'create',
      allRelatedPhones: [b.actorPhone], splitPayment } };
}

// Only the new insert-only lane uses this function. No business POST on
// timeout or duplicate. Never overwrite an existing roster or cancellation.
export function cardStorage(msg) {
  const { record, result, inserted } = msg._createCard;
  const pending = () => [null, null, { req: msg.req, res: msg.res, headers: msg._createCard.headers, statusCode: 202,
    payload: { state: 'PENDING_CONFIRMATION', operationId: result.operationId } }];
  const filter = { 'metadata.createDigest': record.metadata.createDigest,
    'metadata.splitPayment.directionId': record.metadata.splitPayment.directionId,
    'metadata.splitPayment.exerciseTypeId': record.metadata.splitPayment.exerciseTypeId,
    'metadata.splitPayment.shareCount': record.metadata.splitPayment.shareCount,
    'metadata.splitPayment.shareAmountMinor': record.metadata.splitPayment.shareAmountMinor,
    'booking.roomId': record.booking.roomId, 'booking.studioId': record.booking.studioId,
    'booking.timeFromIso': record.booking.timeFromIso, 'booking.timeToIso': record.booking.timeToIso,
    _id: record.id, id: record.id, tenantKey: record.tenantKey,
    'organizer.id': record.organizer.id, 'payment.paymentRef': result.paymentRef,
    'booking.vivaExerciseId': result.exerciseId, 'metadata.splitPayment.organizerBookingId': result.bookingId,
    'metadata.splitPayment.clientSubscriptionId': record.metadata.splitPayment.clientSubscriptionId };
  const state = msg._createCard;
  if (msg.error && state.step !== 'ack') return pending();
  // Only an original POST may repair its own missing card. Look up by
  // primary key first so a different/cancelled document is never retried.
  if (state.step === 'probe') {
    if (!Array.isArray(msg.payload) || msg.payload.length > 1) return pending();
    if (msg.payload.length === 0) {
      if (state.retried || Date.now() > state.deadline) return pending();
      state.retried = true;
      state.step = 'insert';
    } else state.step = 'lookup';
  }
  if (msg._createCard.step === 'insert') {
    state.deadline ??= Date.now() + 10000;
    state.step = 'ack';
    msg.payload = [filter, { $setOnInsert: record }, { upsert: true, writeConcern: { w: 'majority', wtimeoutMS: 3000 } }];
    return [msg];
  }
  if (msg._createCard.step === 'ack') {
    if (msg.error || msg.payload?.acknowledged !== true) {
      delete msg.error;
      state.step = 'probe';
      msg.payload = [{ _id: record.id }, { readConcern: { level: 'majority' },
        maxTimeMS: 2000, limit: 2, projection: { _id: 1 } }];
      return [null, msg];
    }
    const ack = msg.payload;
    if (!((ack.upsertedCount === 1 && ack.matchedCount === 0)
      || (ack.matchedCount === 1 && ack.upsertedCount === 0))) return pending();
    msg._createCard.inserted = ack.upsertedCount === 1;
    msg._createCard.step = 'lookup';
  }
  if (msg._createCard.step === 'lookup') {
    msg._createCard.step = 'read';
    msg.payload = [{ ...filter, status: 'PAID', 'payment.paid': true, 'payment.amount': 0,
      'payment.paidAt': { $type: 'string' }, 'settings.isPrivate': record.settings.isPrivate,
      'settings.ratingGame': record.settings.ratingGame, 'settings.payMode': 'split' },
      { readConcern: { level: 'majority' }, maxTimeMS: 2500, limit: 2, projection: { _id: 1 } }];
    return [null, msg];
  }
  if (msg._createCard.step !== 'read' || !Array.isArray(msg.payload)
    || msg.payload.length !== 1 || msg.payload[0]?._id !== record.id) return pending();
  return [null, null, { req: msg.req, res: msg.res, statusCode: 200,
    payload: { ...result, serverCardId: record.id }, headers: msg._createCard.headers || { 'Cache-Control': 'no-store' } },
  inserted ? { _requestMode: 'create', _gameAutojoinSource: 'games_create', payload: record } : null];
}
