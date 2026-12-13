// The cleanup already cancelled the game. Never dispatch SERVICE again, even
// if the provider read or local release fails. Preserve cleanup's own outcome.
const gameSeatFinish = (released, code) => {
  if (ctx.caller === 'game_cleanup') {
    if (!released && code !== 'NOT_APPLICABLE') node.warn('GAME_SEAT_RELEASE_PENDING');
    const payload = msg._gameCleanupResult;
    if (code !== 'NOT_APPLICABLE' && payload.refundMethod === 'SERVICE') {
      payload.refundMessage = released
        ? 'Игра отменена. Дневной лимит освобождён. Возврат посещения проверяется отдельно.'
        : 'Игра отменена. Проверяем дневной лимит и возврат посещения.';
    }
    return emit(9, { req: msg.req, res: msg.res, parts: msg.parts, payload });
  }
  if (released) return finishReleased(ctx, { seatOnly: true, visitReturnVerified: false });
  return finishPending(ctx, 'Игра отменена. Проверяем дневной лимит абонемента.', { code });
};
const gameSeatStart = owner => {
  if (!owner || owner.category !== 'open_game' || !lk1FreeNativeOperation(owner)
    || owner.tenantKey !== ctx.tenantKey || owner.actorClientId !== ctx.actorClientId
    || owner.exerciseId !== ctx.exerciseId || owner.bookingId !== ctx.releaseBookingId
    || (ctx.caller === 'http' && (owner.clientSubscriptionId !== ctx.clientSubscriptionId
      || owner.serviceDate !== ctx.serviceDate))) return gameSeatFinish(false, 'GAME_SEAT_OWNER_MISMATCH');
  if (lk1SeatReleasedOperation(owner)) return gameSeatFinish(true);
  if (owner.state !== 'CONFIRMED' || !lk1SeatCandidate(owner)) {
    return gameSeatFinish(false, 'GAME_SEAT_OWNER_UNAVAILABLE');
  }
  const begun = lk1FreeBegin({
    tenantKey: owner.tenantKey, actorClientId: owner.actorClientId, bookingId: owner.bookingId,
    operationKey: owner._id, seatOnly: true, requestId: gameSeatKey(owner),
  });
  // Enter the existing state machine with the exact row we just read. Fence
  // the eventual release with its full preimage, including the original quote.
  ctx.lk1FreeCancellation = begun.state;
  ctx.gameSeatRelease = true;
  return lk1FreeApplyEffect(ctx, lk1FreeStep(begun.state, { payload: [owner] }));
};
if (ctx.caller === 'game_cleanup') {
  if (!msg._gameCleanupResult || ctx.action !== 'release') return null;
  if (ctx.step === 'game_cleanup_owner') {
    return lk1Find(ctx, 'game_cleanup_owner_read', {
      tenantKey: ctx.tenantKey, actorClientId: ctx.actorClientId,
      $or: [{ bookingId: ctx.releaseBookingId }, { upstreamBookingId: ctx.releaseBookingId }],
    });
  }
  if (ctx.step === 'game_cleanup_owner_read') {
    if (msg.error || !Array.isArray(msg.payload) || msg.payload.length > 1) {
      return gameSeatFinish(false, 'GAME_SEAT_OWNER_UNVERIFIED');
    }
    const owner = msg.payload[0];
    if (!owner || !lk1FreeNativeOperation(owner) || lk1FreeReturnedOperation(owner)) {
      return gameSeatFinish(false, 'NOT_APPLICABLE');
    }
    return gameSeatStart(owner);
  }
  if (ctx.step !== 'lk1_free_cancel_effect' || !ctx.gameSeatRelease || !ctx.lk1FreeCancellation?.seatOnly) {
    return gameSeatFinish(false, 'GAME_SEAT_UNEXPECTED_STEP');
  }
}
