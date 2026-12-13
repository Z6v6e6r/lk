import type { PadelGameRecord, PadelGameRecordPayload, PadelSplitPaymentResult } from "../../utils/apiClient";

export function exactCreateCheckout(result: PadelSplitPaymentResult, orderId: string, amount: number) {
  return result.settlementState === "PAYMENT_REQUIRED" && result.paymentRef === orderId && result.operationId === "lk-split-create-" + orderId.replaceAll("-", "")
    && result.toPayMinor === amount && amount > 0 && result.toPay === amount / 100
    && !!result.transactionId && !!result.exerciseId && !!result.bookingId
    && !!result.paymentUrl && /^https:\/\/pay\.vivacrm\.ru(?::443)?\/[^\s\\]*$/i.test(result.paymentUrl)
    && Date.parse(result.deadlineAt ?? "") > Date.now();
}

export function exactCreateDraft(record: PadelGameRecord, payload: PadelGameRecordPayload, result: PadelSplitPaymentResult) {
  const b = record.booking, expected = payload.booking;
  const split = record.metadata?.splitPayment;
  if (!b || !record.id || record.archived || record.status !== "PAYMENT_PENDING" || record.payment?.paid === true
    || !payload.organizer.id || record.organizer?.id !== payload.organizer.id
    || !split || typeof split !== "object" || !("payments" in split) || !Array.isArray(split.payments)) return false;
  const rows = split.payments.filter(row => row?.paymentRef === result.paymentRef || row?.transactionId === result.transactionId
    || row?.bookingId === result.bookingId || row?.role === "ORGANIZER");
  const row = rows[0];
  return rows.length === 1 && row?.role === "ORGANIZER" && row.clientId === payload.organizer.id
    && row.paymentRef === result.paymentRef && row.status === "PAYMENT_PENDING"
    && row.bookingId === result.bookingId && row.transactionId === result.transactionId
    && row.amountMinor === result.toPayMinor && row.paymentUrl === result.paymentUrl
    && b.studioId === expected.studioId && b.roomId === expected.roomId && b.masterServiceId === expected.masterServiceId
    && b.slotId === expected.slotId && !!b.slotId
    && JSON.stringify([...(b.subServiceIds ?? [])].sort()) === JSON.stringify([...expected.subServiceIds].sort())
    && b.date === expected.date && b.timeFrom === expected.timeFrom && b.timeTo === expected.timeTo
    && b.durationMinutes === expected.durationMinutes
    && (b.exerciseId ?? b.vivaExerciseId ?? record.metadata?.vivaExerciseId) === result.exerciseId
    && [b.exerciseId, b.vivaExerciseId, record.metadata?.exerciseId, record.metadata?.vivaExerciseId]
      .every(id => id == null || id === result.exerciseId);
}
