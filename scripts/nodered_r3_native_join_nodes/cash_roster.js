// Composed into the synthetic LK1 projection. The production flag is never set by the patcher.
const r3JoinEnabled = () => readEnv("PADLHUB_R3_SYNTHETIC_LK1_JOIN") === "fixture-only";
const r3JoinId = value => typeof value === "string" && /^[A-Za-z0-9._:-]{1,200}$/.test(value);
const r3JoinIds = value => Array.isArray(value) && value.every(r3JoinId) ? value : null;
const r3JoinFresh = game => new Date(Math.max(Date.now(), Date.parse(game.updatedAt) + 1)).toISOString();
const r3JoinAppend = (list, id) => Array.from(new Set([...(list ?? []), id]));
const r3JoinRoster = game => {
  const split = game?.metadata?.splitPayment;
  const maxPlayers = split?.shareCount;
  const seats = game?.lk1SyntheticCashJoin ?? [];
  if (!game?._id || !r3JoinId(game.id) || ![null, undefined, "iSkq6G"].includes(game.tenantKey) || game.archived === true || !["PAID", "PUBLISHED", "ACTIVE"].includes(game.status)
    || game.payment?.paid !== true || game.settings?.isPrivate !== false || split?.enabled !== true
    || ![2, 4].includes(maxPlayers) || game.invite?.maxPlayers !== maxPlayers
    || !Number.isFinite(Date.parse(game.updatedAt)) || !Array.isArray(game.participants)
    || !Array.isArray(game.waitlist) || !Array.isArray(split.payments) || !Array.isArray(seats)
    || [game.participants, game.waitlist, split.payments, seats].some(rows => !rows.every(r3CashRecord))
    || !r3JoinIds(game.canonicalRosterClosedBookingIds ?? [])
    || !r3JoinIds(game.metadata.bookingIds ?? []) || !r3JoinIds(split.bookingIds ?? [])) return null;
  const activePayments = split.payments.filter(row => ["PAID", "PAYMENT_PENDING"].includes(row.status));
  const ownerId = game.organizer?.id ?? game.organizer?.clientId;
  const exercise = game.booking?.vivaExerciseId ?? game.booking?.exerciseId;
  const organizerPaid = row => row.role === "ORGANIZER" && row.clientId === ownerId
    && (row.status === "PAID" || (row.status === "PAYMENT_PENDING"
      && r3JoinId(row.paymentRef) && row.paymentRef === game.payment.paymentRef
      && row.bookingId === split.organizerBookingId
      && r3JoinIds(game.payment.bookingIds)?.includes(row.bookingId)));
  if (!r3JoinId(exercise) || !r3JoinId(ownerId)
    || !r3CashEcho([game.booking?.vivaExerciseId, game.booking?.exerciseId, split.vivaExerciseId], exercise)
    || !activePayments.some(organizerPaid)
    || activePayments.some(row => !r3JoinId(row.clientId) || !Number.isInteger(row.spot)
      || row.spot < 1 || row.spot > maxPlayers || !r3JoinId(row.bookingId))
    || new Set(activePayments.map(row => row.spot)).size !== activePayments.length
    || new Set(activePayments.map(row => row.clientId)).size !== activePayments.length
    || game.participants.some(row => !activePayments.some(payment => (payment.status === "PAID" || organizerPaid(payment))
      && payment.clientId === (row.clientId ?? row.id)))
    || seats.some(seat => !r3JoinId(seat.id) || !r3JoinId(seat.actor)
      || !Number.isInteger(seat.spot) || seat.spot < 1 || seat.spot > maxPlayers
      || !["HELD", "PARTICIPANT"].includes(seat.state))
    || new Set(seats.map(seat => seat.spot)).size !== seats.length
    || new Set(seats.map(seat => seat.actor)).size !== seats.length) return null;
  return { split, maxPlayers, seats, activePayments, ownerId, exercise };
};
const r3JoinFilter = game => ({
  _id: game._id, id: game.id, tenantKey: game.tenantKey ?? null, status: game.status,
  archived: { $ne: true }, updatedAt: game.updatedAt, settings: { $eq: game.settings },
  booking: { $eq: game.booking }, payment: { $eq: game.payment }, invite: { $eq: game.invite }, organizer: { $eq: game.organizer },
  participants: { $eq: game.participants }, waitlist: { $eq: game.waitlist }, metadata: { $eq: game.metadata },
  lk1SyntheticCashJoin: game.lk1SyntheticCashJoin ?? { $exists: false },
  canonicalRosterClosedBookingIds: game.canonicalRosterClosedBookingIds ?? { $exists: false },
});
const r3JoinMongo = (step, operation, args) => {
  msg._r3Cash.step = step;
  msg.operation = operation;
  msg.payload = args;
  delete msg.error;
  return [null, null, null, null, null, null, null, null, null, null, msg];
};
const r3JoinRead = step => r3JoinMongo(step, "find", [
  { id: msg._r3Cash.gameId, archived: { $ne: true } }, { limit: 2, readConcern: { level: "majority" } },
]);
const r3JoinUpdate = (step, game, set) => r3JoinMongo(step, "updateOne", [
  r3JoinFilter(game), { $set: { ...set, updatedAt: r3JoinFresh(game) } }, r3CashDbOptions,
]);
const r3JoinMemberIs = (row, op) => (row.clientId ?? row.id) === op.actor
  || normalizePhone(row.phoneNorm ?? row.phone) === op.body.clientPhone;
const r3JoinReserve = (ctx, method, path, body) => {
  const op = msg._r3Cash;
  op.nativeJoinDispatch = { method, path, body };
  if (!ctx?.exerciseId || ctx.gameId !== op.gameId || !r3JoinId(op.actor)) return r3CashPending();
  return r3JoinRead("lk1_join_hold_read");
};
const r3JoinResumeBooking = ctx => {
  const op = msg._r3Cash;
  const { method, path, body } = op.nativeJoinDispatch;
  if (!body || (ctx.spot != null && Number(ctx.spot) !== op.nativeJoinSeat.spot)) return r3CashConflict();
  ctx.spot = op.nativeJoinSeat.spot;
  delete op.nativeJoinDispatch;
  return r3CashStage(ctx, method, path, { ...body, spot: ctx.spot }) || r3CashPending();
};
const r3JoinConfirm = result => {
  const op = msg._r3Cash;
  const booking = op.row.checkpoints?.create_booking;
  const tx = op.row.checkpoints?.transaction;
  if (!result?.paid || result.toPayMinor !== 0 || !Number.isSafeInteger(result.paidAmountMinor) || result.paidAmountMinor <= 0
    || result.bookingId !== booking?.data?.id || result.transactionId !== tx?.data?.id
    || result.paidAmountMinor !== tx?.intent?.amount || result.exerciseId !== booking?.intent?.exerciseId
    || booking?.intent?.actor !== op.actor || tx?.intent?.actor !== op.actor
    || tx?.intent?.bookingId !== result.bookingId || !r3JoinId(op.gameId)) return r3CashPending();
  op.nativeJoinResult = result;
  return r3JoinRead("lk1_join_paid_read");
};
const r3JoinTerminal = replayed => {
  const op = msg._r3Cash;
  return r3CashResponse(201, { ...op.nativeJoinResult, canonicalConfirmed: true,
    membershipId: op.nativeJoinSeat.id, reservationState: "PARTICIPANT", replayed });
};
const r3JoinHandle = ctx => {
  const op = msg._r3Cash;
  if (msg.error) return r3CashPending();
  if (op.step === "lk1_join_hold_ack") return r3CashMatched() ? r3JoinResumeBooking(ctx) : r3CashPending();
  if (op.step === "lk1_join_paid_ack") return r3CashMatched() ? r3JoinTerminal(false) : r3CashPending();
  const game = Array.isArray(msg.payload) && msg.payload.length === 1 ? msg.payload[0] : null;
  const roster = r3JoinRoster(game);
  if (!roster || game.id !== op.gameId) return r3CashPending();
  const { seats, maxPlayers, activePayments, split, ownerId, exercise } = roster;
  const existing = seats.find(seat => seat.id === op.id);
  if (existing && (existing.actor !== op.actor || existing.fingerprint !== op.fingerprint || existing.exerciseId !== exercise)) {
    return r3CashConflict();
  }
  if (op.step === "lk1_join_hold_read") {
    if (ctx?.exerciseId !== exercise || op.actor === ownerId) return r3CashConflict();
    if (existing) {
      op.nativeJoinSeat = existing;
      return existing.state === "HELD" ? r3JoinResumeBooking(ctx) : r3CashPending();
    }
    if (seats.some(seat => seat.actor === op.actor) || activePayments.some(row => r3JoinMemberIs(row, op))
      || [...game.participants, ...game.waitlist].some(row => r3JoinMemberIs(row, op))) return r3CashConflict();
    const available = Array.from({ length: maxPlayers }, (_, slot) => slot + 1)
      .filter(spot => !seats.some(existing => existing.spot === spot)
        && !activePayments.some(payment => payment.spot === spot));
    const requested = ctx.spot == null ? available[0] : Number(ctx.spot);
    if (!available.includes(requested)) return r3CashResponse(409, { code: "LK1_JOIN_SEAT_UNAVAILABLE" });
    op.nativeJoinSeat = { id: op.id, actor: op.actor, fingerprint: op.fingerprint,
      exerciseId: exercise, spot: requested, state: "HELD" };
    return r3JoinUpdate("lk1_join_hold_ack", game, { lk1SyntheticCashJoin: [...seats, op.nativeJoinSeat] });
  }
  if (op.step !== "lk1_join_paid_read") return r3CashPending();
  const result = op.nativeJoinResult;
  if (!existing || result.exerciseId !== exercise || result.spot !== existing.spot
    || (game.canonicalRosterClosedBookingIds ?? []).includes(result.bookingId)) return r3CashPending();
  op.nativeJoinSeat = existing;
  const matchesIds = row => row.bookingId === result.bookingId || row.transactionId === result.transactionId;
  const exactMember = row => row.clientId === op.actor && row.membershipId === existing.id
    && row.bookingId === result.bookingId;
  if (existing.state === "PARTICIPANT") {
    const p = activePayments.find(row => row.status === "PAID" && exactMember(row)
      && row.transactionId === result.transactionId && row.amountMinor === result.paidAmountMinor);
    return p && game.participants.some(exactMember) ? r3JoinTerminal(true) : r3CashPending();
  }
  if (split.payments.some(matchesIds) || activePayments.some(row => r3JoinMemberIs(row, op) || row.spot === existing.spot)
    || game.participants.some(row => r3JoinMemberIs(row, op))) return r3CashPending();
  const { bookingId, transactionId, paidAmountMinor, paymentRef } = result;
  const phone = op.body.clientPhone;
  const identity = { clientId: op.actor, membershipId: existing.id, bookingId, paymentRef };
  const time = r3JoinFresh(game);
  const payment = { ...identity, role: "PARTICIPANT", status: "PAID", transactionId, spot: existing.spot,
    bookingIds: [bookingId], paymentUrl: null, amountMinor: paidAmountMinor, amount: paidAmountMinor / 100,
    phone, paidAt: time, verifiedBy: "LK1_VIVA_BOOKING_AND_TRANSACTION" };
  const participant = { ...identity, id: op.actor, name: "Игрок", phone, status: "CONFIRMED", source: "LK1_NATIVE_ROSTER" };
  return r3JoinUpdate("lk1_join_paid_ack", game, {
    lk1SyntheticCashJoin: seats.map(seat => seat.id === existing.id
      ? { ...seat, state: "PARTICIPANT", bookingId, transactionId } : seat),
    participants: [...game.participants, participant],
    waitlist: game.waitlist.filter(row => !r3JoinMemberIs(row, op)),
    "metadata.splitPayment.payments": [...split.payments, payment],
    "metadata.splitPayment.bookingIds": r3JoinAppend(split.bookingIds, bookingId),
    "metadata.bookingIds": r3JoinAppend(game.metadata.bookingIds, bookingId),
    participantPhones: r3JoinAppend(game.participantPhones, phone.replace(/^\+/, "")),
    allRelatedClientIds: r3JoinAppend(game.allRelatedClientIds, op.actor),
    allRelatedPhones: r3JoinAppend(game.allRelatedPhones, phone.replace(/^\+/, "")),
  });
};
