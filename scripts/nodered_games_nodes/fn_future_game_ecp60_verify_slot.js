// The provider tuple reaches this projection only after the Viva readback.
const verifiedBooking = msg._futureGameAuth?.providerEvidence;
const slotFailure = () => {
  const response = {
    ...msg, statusCode: 409,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    payload: { ok: false, code: "GAME_AUTH_BOOKING_SLOT_MISMATCH" },
  };
  delete response._futureGameAuth;
  delete response._futureGameOperationId;
  return [null, response, null, null];
};
const { studioId, roomId, date, timeFrom, timeTo, exerciseId: vivaExerciseId } = verifiedBooking || {};
const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
if (!studioId || !roomId || !vivaExerciseId || !/^\d{4}-\d{2}-\d{2}$/.test(date || "")
  || !clock.test(timeFrom || "") || !clock.test(timeTo || "")) return slotFailure();
const startIso = date + "T" + timeFrom + ":00+03:00";
const startTs = Date.parse(startIso);
const offset = 3 * 60 * 60 * 1000;
const localDay = (timestamp) => new Date(timestamp + offset).toISOString().slice(0, 10);
if (!Number.isFinite(startTs) || localDay(startTs) !== date) return slotFailure();
const endDate = timeTo < timeFrom ? localDay(startTs + 24 * 60 * 60 * 1000) : date;
const endIso = endDate + "T" + timeTo + ":00+03:00";
const endTs = Date.parse(endIso);
const durationMinutes = (endTs - startTs) / 60000;
const aliasesAgree = (values, matches) => values.every(value => value == null || value === ""
  || (typeof value === "string" && matches(value.trim())));
const instantMatches = (verified) => (value) => /(?:Z|[+-]\d{2}:\d{2})$/i.test(value) && Date.parse(value) === verified;
if (!(endTs > startTs)
  || !aliasesAgree([booking.studioId, body.studioId], value => value.toLowerCase() === studioId)
  || !aliasesAgree([booking.roomId, body.roomId], value => value.toLowerCase() === roomId)
  || !aliasesAgree([booking.date, body.fromDate], value => value === date)
  || !aliasesAgree([booking.timeFrom, body.fromTime], value => value === timeFrom || value === timeFrom + ":00")
  || !aliasesAgree([booking.timeTo, body.toTime], value => value === timeTo || value === timeTo + ":00")
  || !aliasesAgree([booking.timeFromIso, body.timeFromIso], instantMatches(startTs))
  || !aliasesAgree([booking.timeToIso, body.timeToIso], instantMatches(endTs))
  || (booking.durationMinutes != null && Number(booking.durationMinutes) !== durationMinutes)
  || !aliasesAgree([booking.vivaExerciseId, booking.exerciseId, body.vivaExerciseId, body.exerciseId,
    metadataInput.vivaExerciseId, metadataInput.exerciseId, splitPaymentInput.vivaExerciseId, splitPaymentInput.exerciseId],
  value => value === vivaExerciseId)) return slotFailure();
