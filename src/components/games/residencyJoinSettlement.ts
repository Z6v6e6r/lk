import type { PadelGameRecord, PadelGameRecordPayload } from "../../utils/apiClient.ts";

type Scope = { gameId: string; clientId: string; orderId: string };
type Payment = Record<string, unknown>;
const object = (v: unknown): v is Payment => !!v && typeof v === "object" && !Array.isArray(v);

export function joinOperation(orderId: string) {
  return "lk-split-join-" + orderId.replaceAll("-", "");
}

// Only the authenticated receipt can authorize a transition. Never infer payment
// from a draft, browser callback or the organizer's PAID flag.
export function participantUpdate(scope: Scope, receipt: unknown, game: PadelGameRecord, capacity: number):
  "confirmed" | "pending" | Partial<PadelGameRecordPayload> {
  const result = checkParticipant(scope, receipt, game, capacity, false);
  return typeof result === "number" ? "pending" : result;
}

export function pendingParticipantCheckout(scope: Scope, receipt: unknown, game: PadelGameRecord, capacity: number) {
  const result = checkParticipant(scope, receipt, game, capacity, true);
  return typeof result === "number" ? result : null;
}

function checkParticipant(scope: Scope, receipt: unknown, game: PadelGameRecord, capacity: number, payable: boolean) {
  const { orderId, clientId, gameId } = scope;
  const split = game.metadata?.splitPayment;
  if (!object(receipt) || receipt.recovery !== "SPLIT_JOIN_RESULT_V1" || receipt.schemaVersion !== 1
    || receipt.state !== "CONFIRMED" || receipt.settlementState !== (payable ? "PAYMENT_REQUIRED" : "PAID") || receipt.mode !== "join"
    || (!payable && receipt.paymentUrl !== null) || receipt.operationId !== joinOperation(orderId)
    || receipt.gameId !== gameId || receipt.paymentRef !== orderId || ((!payable || receipt.clientId != null) && receipt.clientId !== clientId)
    || !receipt.transactionId || !receipt.bookingId || !receipt.exerciseId || (!payable && receipt.currency !== "RUB")
    || !Number.isSafeInteger(receipt.toPayMinor) || Number(receipt.toPayMinor) <= 0
    || game.id !== gameId || game.archived || game.status !== "PAID" || !game.updatedAt
    || game.organizer?.id === clientId || !object(split) || split.enabled !== true || split.status !== "ACTIVE"
    || (split.shareCount != null && split.shareCount !== capacity)
    || !Array.isArray(split.payments) || !split.payments.every(object)
    || !Array.isArray(game.participants) || !Array.isArray(game.waitlist)) return "pending";
  const exerciseIds = [game.booking?.exerciseId, game.booking?.vivaExerciseId, game.metadata?.exerciseId,
    game.metadata?.vivaExerciseId, split.exerciseId, split.vivaExerciseId].filter(id => id != null);
  const matches = split.payments.filter(p => p.paymentRef === orderId || p.residencyOrderId === orderId
    || p.bookingId === receipt.bookingId || p.transactionId === receipt.transactionId
    || (p.clientId === clientId && ["PAID", "PAYMENT_PENDING"].includes(String(p.status))));
  const row = matches[0];
  if (!exerciseIds.length || exerciseIds.some(id => id !== receipt.exerciseId)
    || matches.length !== 1 || row.role !== "PARTICIPANT" || row.clientId !== clientId
    || row.bookingId !== receipt.bookingId || row.transactionId !== receipt.transactionId
    || row.paymentRef !== orderId || row.residencyOrderId !== orderId || row.amountMinor !== receipt.toPayMinor
    || !["PAID", "PAYMENT_PENDING"].includes(String(row.status)) || row.cancelledAt || row.leftAt
    || (row.spot != null && receipt.spot !== row.spot)) return "pending";
  for (const player of [...game.participants, ...game.waitlist]) {
    const item = player as unknown as Payment;
    if (item.id === clientId && (item.cancelledAt || item.leftAt || item.canceledAt)) return "pending";
    for (const id of [item.vivaBookingId, item.bookingId]) {
      if (id != null && (item.id === clientId) !== (id === receipt.bookingId)) return "pending";
    }
  }
  const active = game.participants.filter(p => p.id === clientId);
  const waiting = game.waitlist.filter(p => p.id === clientId);
  if (!payable && active.length === 1 && active[0].status === "CONFIRMED" && !waiting.length && row.status === "PAID") return "confirmed";
  if (active.length || waiting.length !== 1 || !["PENDING", "WAITLIST"].includes(String(waiting[0].status))
    || ![2, 4].includes(capacity) || game.participants.length >= capacity
    || (receipt.spot != null && (!Number.isInteger(receipt.spot) || Number(receipt.spot) < 1 || Number(receipt.spot) > capacity))) return "pending";
  if (payable) {
    return row.status === "PAYMENT_PENDING" && row.paymentUrl === receipt.paymentUrl
      && typeof row.paymentUrl === "string" && Date.parse(String(row.deadlineAt)) > Date.now()
      && Date.parse(String(receipt.deadlineAt)) > Date.now()
      ? Math.min(Date.parse(String(receipt.deadlineAt)), Date.parse(String(row.deadlineAt))) : "pending";
  }
  return {
    expectedUpdatedAt: game.updatedAt,
    participants: [...game.participants, { ...waiting[0], status: "CONFIRMED" as const }],
    waitlist: game.waitlist.filter(p => p.id !== clientId),
    metadata: { ...game.metadata, splitPayment: { ...split, payments: split.payments.map(p => p !== row ? p
      : { ...row, status: "PAID", transactionStatus: "PAID", paidAt: row.paidAt || new Date().toISOString(),
        paymentUrl: null, transactionStatusSource: "split_join_result" }) } },
  };
}

export async function reconcileParticipant(scope: Scope, deps: {
  current: () => boolean;
  receipt: () => Promise<unknown>;
  game: () => Promise<PadelGameRecord | null>;
  capacity: (game: PadelGameRecord) => number;
  patch: (update: Partial<PadelGameRecordPayload>) => Promise<unknown>;
}) {
  if (!deps.current()) return null;
  const receipt = await deps.receipt();
  if (!deps.current() || !object(receipt) || receipt.settlementState !== "PAID") return null;
  const before = await deps.game();
  if (!deps.current() || !before) return null;
  const update = participantUpdate(scope, receipt, before, deps.capacity(before));
  if (update === "pending") return null;
  if (update === "confirmed") return before;
  try { await deps.patch(update); } catch { /* Lost ACK. Only the persisted roster counts. */ }
  if (!deps.current()) return null;
  const after = await deps.game();
  return deps.current() && after && participantUpdate(scope, receipt, after, deps.capacity(after)) === "confirmed" ? after : null;
}
