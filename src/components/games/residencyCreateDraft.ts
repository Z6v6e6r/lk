import { sameResidencyGame } from "../../residency/residencyTrainingSequence.ts";
import { confirmedSplitCreateResult } from "../../utils/splitCreateRecovery.ts";
import { moscowBookingEndIso } from "../../utils/bookingEndTime.ts";
import type { LifecycleCreateSelection } from "../../residency/residencyLifecycleClient.ts";
import type { PadelGameRecord, PadelGameRecordPayload, PadelSplitPaymentResult } from "../../utils/apiClient";

export function exactCreateCheckout(result: PadelSplitPaymentResult, orderId: string, amount: number) {
  return result.settlementState === "PAYMENT_REQUIRED" && result.paymentRef === orderId && result.operationId === "lk-split-create-" + orderId.replaceAll("-", "")
    && result.toPayMinor === amount && amount > 0 && result.toPay === amount / 100
    && !!result.transactionId && !!result.exerciseId && !!result.bookingId
    && !!result.paymentUrl && /^https:\/\/pay\.vivacrm\.ru(?::443)?\/[^\s\\]*$/i.test(result.paymentUrl)
    && Date.parse(result.deadlineAt ?? "") > Date.now();
}

export function exactCreateDraft(record: PadelGameRecord, payload: {
  organizer: Pick<PadelGameRecordPayload["organizer"], "id">;
  booking: Pick<PadelGameRecordPayload["booking"], "studioId" | "roomId" | "masterServiceId" | "subServiceIds"
    | "date" | "timeFrom" | "timeTo" | "durationMinutes" | "slotId">;
}, result: PadelSplitPaymentResult) {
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

export function originalCreateInvoice(target: LifecycleCreateSelection, orderId: string, clientSubscriptionId: string,
  clientId: string, draft: PadelGameRecord, receipt: unknown) {
  const date = target.startsAt.slice(0, 10), timeFrom = target.startsAt.slice(11, 16);
  const timeTo = new Date(Date.parse(target.startsAt) + (180 + target.durationMinutes) * 60000).toISOString().slice(11, 16);
  const operationId = "lk-split-create-" + orderId.replaceAll("-", "");
  if (!confirmedSplitCreateResult(receipt, { operationId, paymentRef: orderId, clientSubscriptionId,
    studioId: target.stationId, roomId: target.roomId, fromTime: target.startsAt, toTime: moscowBookingEndIso(date, timeFrom, timeTo) })) return null;
  const bill = receipt as PadelSplitPaymentResult;
  const split = draft.metadata?.splitPayment;
  const slotId = draft.booking?.slotId;
  if (!slotId || !bill.shareAmountMinor || !sameResidencyGame({ game: target, basePriceMinor: bill.shareAmountMinor },
    { ...target, slotId }, bill.shareAmountMinor)) return null;
  if (!split || typeof split !== "object" || !("shareCount" in split) || split.shareCount !== target.shareCount
    || !("enabled" in split) || split.enabled !== true || !("status" in split) || split.status !== "ACTIVE"
    || !("clientSubscriptionId" in split) || split.clientSubscriptionId !== clientSubscriptionId
    || !("deadlineAt" in split) || !bill.paymentUrl || !bill.toPayMinor || !exactCreateCheckout(bill, orderId, bill.toPayMinor)
    || !exactCreateDraft(draft, { organizer: { id: clientId }, booking: { studioId: target.stationId, roomId: target.roomId,
      masterServiceId: target.masterServiceId, subServiceIds: target.subServiceIds, slotId,
      date, timeFrom, timeTo, durationMinutes: target.durationMinutes } }, bill)) return null;
  const expires = Math.min(Date.parse(String(split.deadlineAt)), Date.parse(String(bill.deadlineAt)));
  return expires > Date.now() ? { url: bill.paymentUrl, expires } : null;
}
