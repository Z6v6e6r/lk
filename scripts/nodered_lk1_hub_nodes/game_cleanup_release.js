// Runs after the organizer fence and archive write have both been acknowledged.
// Keep the original result for the cleanup join. Only the server-bound identity
// and booking go into the subscription protocol, never a caller-selected plan.
const request = msg._splitCleanupRequest;
const result = summary.payload;
const actor = request?.actorClientId;
const ids = result?.bookingIds;
const booking = request?.actorBookingId || (ids?.length === 1 ? ids[0] : null);
if (request?.intent !== 'cancel_game' || request.internalScheduler !== false
  || request.dryRun !== false || !result?.gameId || result.gameId !== request.gameId
  || result.mode !== 'GAME_CLEANUP' || result.cancelledInLk !== true
  || result.exerciseCancelled !== true || result.withVivaErrors !== false
  || result.blockLocalMutation !== false || result.bookingFailedCount !== 0
  || !Array.isArray(ids) || !ids.includes(booking) || result.bookingSuccessCount !== ids.length
  || ![booking, actor, result.exerciseId].every(v => typeof v === 'string' && v.trim() === v && v)
  || !msg._organizerCleanupExecutor || msg._organizerCleanupKey !== 'cancel:' + result.gameId + ':' + actor.toLowerCase()) {
  return summary;
}
return [null, {
  req: summary.req, res: summary.res, parts: summary.parts,
  _gameCleanupResult: result,
  _subscriptionBooking: {
    caller: 'game_cleanup', action: 'release', step: 'game_cleanup_owner',
    tenantKey: 'iSkq6G', actorClientId: actor, releaseBookingId: booking, exerciseId: result.exerciseId,
  },
}];
