import { zavidovoPeriod, zavidovoCourt, zavidovoOpeningAmount } from '../../src/utils/zavidovoBooking.ts';

// These functions are also embedded verbatim in Node-RED. Match station-owned
// resources independently: a different studio in the request must not mask a court.
export function zavidovoScope(studioId, roomId, day, masterServiceId) {
  const ownsRoom = zavidovoCourt(roomId);
  const ownsService = masterServiceId?.toLowerCase() === '26c3e2b0-0269-4404-9a42-037d5d218a2b';
  if ((ownsRoom || ownsService) && zavidovoPeriod(studioId, null) !== 'closed') return 'closed';
  return zavidovoPeriod(studioId, day);
}

export function zavidovoSplitError(ctx, requirePrice) {
  const period = zavidovoScope(ctx.studioId, ctx.roomId, ctx.date, ctx.masterServiceId);
  if (period === 'ordinary') return null;
  if (period === 'closed') return 'ZAVIDOVO_CLOSED';
  if (ctx.paymentMode !== 'one_time' || ctx.clientSubscriptionId || ctx.pricingPolicy
    || ctx.expectedPricingPolicy || ctx.lk1ReadOnlyApproval
    || [ctx.transactionPaymentMethod, ctx.paymentMethod, ctx.bookingPaymentType, ctx.selectedPaymentMode]
      .some(method => String(method).trim().toUpperCase() === 'SUBSCRIPTION')) return 'ZAVIDOVO_ONE_TIME_ONLY';
  const service = zavidovoCourt(ctx.roomId);
  const expected = zavidovoOpeningAmount(ctx.fromTime, ctx.toTime);
  if (!service || ctx.masterServiceId !== '26c3e2b0-0269-4404-9a42-037d5d218a2b'
    || ctx.subServiceIds?.length !== 1 || ctx.subServiceIds[0] !== service
    || ctx.shareCount !== (service === '2618226d-2478-4b4a-9018-631416c7c66e' ? 2 : 4)
    || (ctx.action === 'create' && (ctx.maxClientsCount !== ctx.shareCount
      || ctx.vivaDirectionId !== 4588 || ctx.vivaExerciseTypeId !== 1613))
    || expected === null || ctx.durationMinutes !== expected * 60 / 1000) return 'ZAVIDOVO_INVALID_SLOT';
  if (requirePrice && (!ctx.exactCourtPriceVerified || ctx.totalAmount !== expected
    || ctx.shareAmount !== expected / ctx.shareCount)) return 'ZAVIDOVO_PRICE_UNCONFIRMED';
  return null;
}

export function zavidovoMatchesExercise(ctx, exercise) {
  const start = Date.parse(ctx.date + 'T' + ctx.fromTime + '+03:00');
  return exercise && (exercise.id || exercise.exerciseId || exercise.uuid) === ctx.exerciseId
    && (exercise.studio?.id || exercise.studioId) === ctx.studioId
    && (exercise.room?.id || exercise.roomId || exercise.court?.id || exercise.courtId) === ctx.roomId
    && Date.parse(exercise.timeFrom || exercise.startsAt || exercise.startAt) === start
    && Date.parse(exercise.timeTo || exercise.endsAt || exercise.endAt) === start + ctx.durationMinutes * 60000;
}

export const sharedPolicy = [zavidovoPeriod, zavidovoCourt, zavidovoScope].map(fn => fn.toString()).join('\n');
export const splitPolicy = [sharedPolicy, zavidovoOpeningAmount, zavidovoSplitError, zavidovoMatchesExercise].join('\n');
