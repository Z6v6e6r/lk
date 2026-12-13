// Both an archive callback and a simultaneous new booking can observe the
// same cancelled owner. Use one job key per attempt across both adapters.
const gameSeatKey = (owner, attempt = 1) => owner?.category === 'open_game'
  && owner.state === 'CONFIRMED' && lk1FreeNativeOperation(owner)
  ? 'game-seat:' + attempt + ':' + owner.bookingId : null;
const gameSeatRetry = (seat, effect) => {
  // Only after the shared protocol validated an existing terminal job. The
  // provider may report cancellation before removing the old consumption.
  if (!seat?.seatOnly || seat.stage !== 'job_durable_ack' || effect.kind !== 'update'
    || seat.job?.phase !== 'DECLINED' || seat.job.requestId !== seat.requestId
    || !['LK1_SEAT_USAGE_UNVERIFIED', 'LK1_FREE_CANCEL_VISIT_IN_FLIGHT'].includes(seat.job.reason)) return null;
  const attempt = [1, 2].find(n => seat.requestId === gameSeatKey(seat.op, n));
  if (!attempt) return null;
  const { state } = lk1FreeBegin({ tenantKey: seat.tenantKey, actorClientId: seat.actorClientId,
    bookingId: seat.bookingId, operationKey: seat.op._id, seatOnly: true,
    reservationKey: seat.reservationKey, requestId: gameSeatKey(seat.op, attempt + 1) });
  return { state, effect: lk1FreeStep(state, { payload: [seat.op] }) };
};
