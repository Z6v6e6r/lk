const r3JoinRedirects = (op, body) => {
  const payload = { ...body };
  for (const field of ["successUrl", "baseRedirectUrl", "redirectUrl", "returnUrl", "successRedirectUrl", "failUrl", "failRedirectUrl", "failureRedirectUrl"]) {
    if (!payload[field]) continue;
    try {
      const target = new r3CashUrl.URL(payload[field]);
      if (!["http:", "https:"].includes(target.protocol) || target.username || target.password) return null;
      target.searchParams.set("splitCashJoinGame", op.gameId);
      payload[field] = target.toString();
    } catch { return null; }
  }
  return payload;
};
// Use the LK1 game document as the single roster writer for this checkout.
const r3JoinList = value => Array.isArray(value) ? value : [];
const r3JoinIds = value => [...new Set(value.filter(Boolean))];
const r3JoinRowId = row => r3CashExactId([row?.id, row?.clientId, row?.playerId, row?.userId]);
const r3JoinRowPhone = row => normalizePhone(row?.phoneNorm || row?.phone || row?.clientPhone || row?.phoneNumber);
const r3JoinMatchesActor = (op, row) => r3JoinRowId(row) === op.actor || r3JoinRowPhone(row) === op.phone;
const r3JoinInactive = row => /CANCEL|DECLIN|FAIL|ERROR|EXPIRE|REFUND|REJECT|VOID|CLOSE|ARCHIVE|LEFT|REMOV|RELEASE/i
  .test(String(row?.status ?? ""));
const r3JoinGameProof = (op, game, intent) => {
  const split = game?.metadata?.splitPayment;
  const booking = game?.booking;
  const exerciseIds = [booking?.vivaExerciseId, booking?.exerciseId, split?.vivaExerciseId, split?.exerciseId,
    split?.viva_exercise_id, split?.exercise_id, game?.metadata?.vivaExerciseId, game?.metadata?.exerciseId,
    game?.metadata?.viva_exercise_id, game?.metadata?.exercise_id].filter(value => value != null);
  const studioIds = [booking?.studioId, game?.metadata?.studioId].filter(value => value != null);
  const startsAt = booking?.timeFromIso || (booking?.date && booking?.timeFrom && `${booking.date}T${booking.timeFrom}:00+03:00`);
  if (game?.id !== op.gameId || !game._id || !r3CashText(game.updatedAt)
    || game.archived === true || game.membershipMutation != null || game.status !== "PAID"
    || game.settings?.isPrivate === true || split?.enabled !== true || !game.organizer || r3JoinMatchesActor(op, game.organizer)
    || !(Date.parse(startsAt) > Date.now()) || !r3CashEcho(exerciseIds, intent.exerciseId)
    || !r3CashEcho(studioIds, intent.studioId) || !Array.isArray(game.participants) || !Array.isArray(game.waitlist)
    || (split.payments != null && !Array.isArray(split.payments))
    || (game.revision !== undefined && (!Number.isSafeInteger(game.revision) || game.revision < 0))) return null;
  return { documentId: String(game._id), tenantKey: game.tenantKey ?? null };
};
const r3JoinCapacity = game => {
  const shareCount = Number(game.metadata.splitPayment.shareCount);
  const maxPlayers = Number(game.invite?.maxPlayers ?? shareCount);
  if (![2, 4].includes(shareCount) || !Number.isSafeInteger(maxPlayers) || maxPlayers < 2) return null;
  return Math.min(shareCount, maxPlayers);
};
const r3JoinHolds = game => r3JoinList(game.r3CashJoinHolds);
const r3JoinActiveHolds = game => r3JoinHolds(game).filter(row => row?.state !== "RELEASED");
const r3JoinGameFilter = game => ({
  _id: game._id, id: game.id, updatedAt: game.updatedAt, status: game.status,
  tenantKey: game.tenantKey ?? null, archived: { $ne: true }, membershipMutation: null,
  revision: game.revision ?? { $exists: false }, canonicalRosterClosedBookingIds: game.canonicalRosterClosedBookingIds ?? null,
  r3CashJoinHolds: game.r3CashJoinHolds ?? { $exists: false },
  booking: { $eq: game.booking }, metadata: { $eq: game.metadata }, organizer: { $eq: game.organizer },
  settings: { $eq: game.settings ?? null }, invite: { $eq: game.invite ?? null },
  participants: { $eq: game.participants }, waitlist: { $eq: game.waitlist },
});
const r3JoinTimestamp = game => new Date(Math.max(Date.now(), (Date.parse(game.updatedAt) || 0) + 1)).toISOString();
const r3JoinOccupancy = (op, game, payments, spot = null) => {
  const capacity = r3JoinCapacity(game);
  if (!capacity || (spot !== null && (!Number.isSafeInteger(spot) || spot < 1 || spot > capacity))) return false;
  const others = [...game.participants, ...payments.filter(row => !r3JoinInactive(row))]
    .filter(row => !r3JoinMatchesActor(op, row));
  if (game.metadata.organizerInMatch !== false) others.push(game.organizer);
  const holds = r3JoinActiveHolds(game).filter(row => row.id !== op.id);
  if (holds.some(row => row.actor === op.actor || row.spot === spot)) return false;
  if (spot !== null && (spot === 1 && game.metadata.organizerInMatch !== false
    || others.some(row => Number(row.spot) === spot))) return false;
  const unique = new Set(others.map(row => r3JoinRowPhone(row) || r3JoinRowId(row) || row));
  return unique.size + holds.length < capacity;
};
const r3JoinDb = (step, operation, args) => {
  msg._r3Cash.step = step;
  msg.operation = operation;
  msg.payload = args;
  delete msg.error;
  return [...Array(10).fill(null), msg];
};
const r3JoinReadGame = step => r3JoinDb(step, "find", [
  { id: msg._r3Cash.gameId }, { limit: 2, readConcern: { level: "majority" } },
]);
const r3JoinStageAdmission = (ctx, rows) => {
  const op = msg._r3Cash;
  const game = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
  const proof = r3JoinGameProof(op, game, op.stage.intent);
  if (!proof) return r3CashPending();
  const payments = r3JoinList(game.metadata.splitPayment.payments);
  if ([...game.participants, ...game.waitlist, ...payments.filter(row => !r3JoinInactive(row))]
    .some(row => r3JoinMatchesActor(op, row))) return r3CashPending();
  const holds = r3JoinHolds(game);
  if (holds.some(row => !r3CashText(row?.id) || !r3CashText(row?.actor) || !Number.isSafeInteger(row?.spot))) return r3CashPending();
  const previous = holds.find(row => row.id === op.id);
  if (previous?.state === "RELEASED") return r3JoinReleaseResponse();
  const stale = r3JoinActiveHolds(game).find(row => !(op.inspectedHolds ?? []).includes(row.id)
    && (row.heldAt == null || Date.parse(row.heldAt) + r3JoinHoldLifetimeMs <= Date.now()));
  const cleanup = stale && r3JoinReleaseRead(ctx, game, stale);
  if (cleanup) return cleanup;
  const requested = op.stage.intent.spot;
  const available = Array.from({ length: r3JoinCapacity(game) ?? 0 }, (_, index) => index + 1)
    .filter(spot => r3JoinOccupancy(op, game, payments, spot));
  const spot = previous?.spot ?? requested ?? available[0];
  if (!available.includes(spot) || (requested !== null && requested !== spot)
    || (previous && (previous.actor !== op.actor || previous.fingerprint !== op.fingerprint
      || previous.exerciseId !== op.stage.intent.exerciseId))) return r3CashPending();
  op.stage.game = proof;
  op.stage.requestFingerprint = op.stage.fingerprint;
  const { phase, intent } = op.stage;
  op.dispatch.body = { ...op.dispatch.body, spot };
  op.stage.fingerprint = r3CashDigest(r3CashCanonical([phase, op.dispatch.path, op.dispatch.body, { ...intent, spot }]));
  op.stage.intent = { ...intent, spot };
  if (previous) return r3CashReserve();
  return r3JoinDb("join_hold_ack", "updateOne", [r3JoinGameFilter(game), { $set: {
    r3CashJoinHolds: [...holds, { id: op.id, actor: op.actor, fingerprint: op.fingerprint, exerciseId: intent.exerciseId, spot, heldAt: new Date().toISOString() }],
    updatedAt: r3JoinTimestamp(game),
  }, ...(game.revision === undefined ? {} : { $inc: { revision: 1 } }) }, r3CashDbOptions]);
};
const r3JoinProjectRoster = (op, game) => {
  const checkout = op.rosterResult;
  const booking = op.row.checkpoints?.create_booking;
  const transaction = op.row.checkpoints?.transaction;
  const proof = booking && r3JoinGameProof(op, game, booking.intent);
  const spot = booking?.data.spot;
  const amount = transaction?.intent.amount;
  if (!proof || proof.documentId !== booking.game?.documentId || proof.tenantKey !== booking.game?.tenantKey
    || checkout.gameId !== op.gameId || checkout.exerciseId !== booking.intent.exerciseId
    || checkout.bookingId !== booking.data.id || checkout.bookingId !== transaction?.intent.bookingId
    || checkout.transactionId !== transaction.data?.id || checkout.paymentRef !== op.paymentRef
    || op.rosterBookingSpot !== spot || !Number.isSafeInteger(spot) || !Number.isSafeInteger(amount) || amount <= 0
    || r3JoinList(game.canonicalRosterClosedBookingIds).includes(checkout.bookingId.toLowerCase())) return null;
  const metadata = game.metadata;
  const split = metadata.splitPayment;
  const payments = r3JoinList(split.payments);
  const exact = row => row.clientId === op.actor && r3JoinRowPhone(row) === op.phone
    && row.bookingId === checkout.bookingId && row.transactionId === checkout.transactionId
    && row.paymentRef === checkout.paymentRef && row.spot === spot && row.amountMinor === amount;
  if (payments.some(row => !r3CashRecord(row))) return null;
  const matched = payments.filter(exact);
  const prior = matched[0];
  const foreignReference = payments.some(row => !exact(row) && (row.bookingId === checkout.bookingId
    || row.transactionId === checkout.transactionId || row.paymentRef === checkout.paymentRef
    || (r3JoinMatchesActor(op, row) && !r3JoinInactive(row))));
  if (matched.length > 1 || foreignReference || !r3JoinOccupancy(op, game, payments, spot)) return null;
  const isPaid = checkout.paid === true;
  if (prior && !["PAYMENT_PENDING", "PAID", ...(isPaid ? ["EXPIRED"] : [])].includes(prior.status)) return null;
  if (!isPaid && prior?.status === "PAID") return null;
  const ownedMember = row => r3JoinRowId(row) === op.actor && r3JoinRowPhone(row) === op.phone
    && row.bookingId === checkout.bookingId && row.spot === spot;
  const actorMembers = [...game.participants, ...game.waitlist].filter(row => r3JoinMatchesActor(op, row));
  if (actorMembers.length > 1 || actorMembers.some(row => !ownedMember(row))) return null;
  if (actorMembers.length && !prior) return null;
  const memberStatus = isPaid ? "CONFIRMED" : "PENDING";
  const paymentStatus = isPaid ? "PAID" : "PAYMENT_PENDING";
  const currentMembers = isPaid ? game.participants : game.waitlist;
  if (prior?.status === paymentStatus && currentMembers.some(row => ownedMember(row) && row.status === memberStatus)
    && r3JoinList(metadata.bookingIds).includes(checkout.bookingId) && r3JoinList(split.bookingIds).includes(checkout.bookingId)
    && prior.paymentUrl === checkout.paymentUrl && (!isPaid || prior.paidAt)) return { existing: true };
  const holds = r3JoinHolds(game);
  const held = r3JoinActiveHolds(game).find(row => row.id === op.id);
  if (!prior && (!held || held.actor !== op.actor || held.fingerprint !== op.row.fingerprint
    || held.spot !== spot || held.exerciseId !== checkout.exerciseId)) return null;
  const nowIso = r3JoinTimestamp(game);
  const phoneNorm = op.phone.slice(1);
  const member = { ...actorMembers[0], id: op.actor, name: op.name || "Игрок", phone: op.phone, phoneNorm,
    status: memberStatus, source: "INVITE_LINK", bookingId: checkout.bookingId, spot, membershipId: op.id };
  const participants = [...game.participants.filter(row => !ownedMember(row)), ...(isPaid ? [member] : [])];
  const waitlist = [...game.waitlist.filter(row => !ownedMember(row)), ...(isPaid ? [] : [member])];
  const payment = { ...prior, role: "PARTICIPANT", status: paymentStatus, clientId: op.actor, phone: op.phone, phoneNorm,
    paymentRef: checkout.paymentRef, membershipId: op.id, transactionId: checkout.transactionId, bookingId: checkout.bookingId,
    amount: amount / 100, amountMinor: amount, spot, productId: transaction.intent.productId,
    paymentUrl: checkout.paymentUrl, deadlineAt: checkout.deadlineAt, expiresAt: checkout.deadlineAt,
    createdAt: prior?.createdAt ?? nowIso, paidAt: isPaid ? prior?.paidAt || nowIso : null, r3CashRoster: true };
  const nextPayments = prior ? payments.map(row => row === prior ? payment : row) : [...payments, payment];
  const activePayments = nextPayments.filter(row => !r3JoinInactive(row));
  const phones = rows => r3JoinIds(rows.map(row => r3JoinRowPhone(row)?.slice(1)));
  const phoneIndexes = { participantPhones: phones(participants), waitlistPhones: phones(waitlist),
    allRelatedPhones: r3JoinIds([...phones([game.organizer, ...participants, ...waitlist, ...activePayments]),
      ...r3JoinList(game.invitedPhones)]) };
  const participantIds = r3JoinIds(participants.map(r3JoinRowId));
  const waitlistIds = r3JoinIds(waitlist.map(r3JoinRowId));
  const nextMetadata = { ...metadata, ...phoneIndexes,
    bookingIds: r3JoinIds([...r3JoinList(metadata.bookingIds), checkout.bookingId]),
    splitPayment: { ...split, status: "ACTIVE", payments: nextPayments,
      bookingIds: r3JoinIds([...r3JoinList(split.bookingIds), checkout.bookingId]) },
    joinResponses: { ...metadata.joinResponses, [phoneNorm]: {
      status: isPaid ? "JOINED" : "PAYMENT_PENDING", playerId: op.actor, playerName: member.name,
      paymentRef: checkout.paymentRef, updatedAt: nowIso,
    } }, lastJoinUpdateAt: nowIso,
  };
  return {
    filter: r3JoinGameFilter(game),
    update: { $set: { participants, waitlist, metadata: nextMetadata, ...phoneIndexes, participantIds, waitlistIds,
      r3CashJoinHolds: holds.filter(row => row.id !== op.id),
      allRelatedClientIds: r3JoinIds([r3JoinRowId(game.organizer), ...participantIds, ...waitlistIds,
        ...activePayments.map(r3JoinRowId), ...r3JoinList(game.invitedClientIds)]), updatedAt: nowIso },
      $unset: { resultRosterSnapshot: "" }, ...(game.revision === undefined ? {} : { $inc: { revision: 1 } }) },
  };
};
const r3JoinPublishResult = data => {
  const op = msg._r3Cash;
  if (op.action !== "join") return r3CashResponse(201, data);
  op.rosterResult = { ...data, rosterStored: true, spot: op.rosterBookingSpot };
  return r3JoinReadGame("join_roster_read");
};
const r3JoinHandleRoster = (step, rows) => {
  const op = msg._r3Cash;
  if (step === "join_roster_ack") {
    if (r3CashMatched()) return r3CashResponse(201, op.rosterResult);
    op.rosterRetries = (op.rosterRetries ?? 0) + 1;
    return op.rosterRetries <= 2 ? r3JoinReadGame("join_roster_read") : r3CashPending();
  }
  const projection = Array.isArray(rows) && rows.length === 1 ? r3JoinProjectRoster(op, rows[0]) : null;
  if (!projection) return r3CashPending();
  if (projection.existing) return r3CashResponse(201, op.rosterResult);
  return r3JoinDb("join_roster_ack", "updateOne", [projection.filter, projection.update, r3CashDbOptions]);
};
