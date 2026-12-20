// Read-only CREATE replays must verify the stored booking before returning a checkout.
// The provider can cancel it while the LK operation still says CONFIRMED.
const LK1_CREATE_REPLAY_BOOKING = "lk1_create_replay_booking";
const lk1CreateReplayBookingPath = (ctx) =>
  `/api/v1/clients/${encodeURIComponent(ctx.actorClientId)}/bookings/${encodeURIComponent(ctx.confirmedBookingId)}`;
if (ctx.step === LK1_CREATE_REPLAY_BOOKING) {
  const expected = VIVA_API_BASE + lk1CreateReplayBookingPath(ctx);
  const row = msg.payload;
  const stated = (values) => values.filter((value) => value != null);
  const ids = stated([row?.id, row?.bookingId, row?.uuid]);
  const clients = stated([row?.clientId, row?.client?.id, row?.client?.clientId]);
  const exercises = stated([row?.exerciseId, row?.exercise?.id]);
  if (ctx.caller !== "split_create_readonly_preflight" || ctx.lk1IngressReplay !== true
    || !ctx.lk1 || !ctx.actorClientId || !ctx.confirmedBookingId || !ctx.exerciseId
    || msg.error || Number(msg.statusCode) !== 200 || msg.method !== "GET" || msg.url !== expected
    || (msg.responseUrl !== undefined && msg.responseUrl !== expected)
    || !isObj(row) || !ids.length || ids.some((id) => id !== ctx.confirmedBookingId)
    || clients.some((id) => id !== ctx.actorClientId) || exercises.some((id) => id !== ctx.exerciseId)) {
    return lk1Stop(ctx, "LK1_CREATE_REPLAY_BOOKING_UNVERIFIED");
  }
  const flags = [row.isCancelled, row.cancelled, row.isCanceled, row.canceled];
  const statuses = [row.bookingStatus, row.status, row.state].map((value) => toStr(value)?.toUpperCase());
  if (flags.includes(true) || row.cancelledAt || row.cancellationDate
    || statuses.some((value) => value === "CANCELLED" || value === "CANCELED")) {
    return finishError(ctx, 409, "Предыдущая бронь отменена. Ссылка на оплату недействительна. Выберите другое время.", {
      code: "LK1_CREATE_REPLAY_BOOKING_CANCELLED", operationId: ctx.operationId,
    });
  }
  if (!flags.includes(false) || stated(flags).some((value) => value !== false)
    || row.archived === true || row.isArchived === true || row.deleted === true || row.isDeleted === true
    || statuses.some((value) => ["ARCHIVED", "DELETED", "EXPIRED"].includes(value))) {
    return lk1Stop(ctx, "LK1_CREATE_REPLAY_BOOKING_UNVERIFIED");
  }
  return lk1Finish(ctx);
}
