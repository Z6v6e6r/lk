// A generic game edit can carry an unchanged view of a server-owned checkout.
// Settlement, member movement and removal go through the native roster owners.
const cashRosterPayments = asArray(privateGame?.metadata?.splitPayment?.payments).filter(row => row?.r3CashRoster === true);
const cashIncomingPayments = isObj(body.metadata) ? asArray(body.metadata.splitPayment?.payments) : [];
const cashRosterId = row => toStr(row?.clientId || row?.id || row?.playerId || row?.userId);
const cashRosterMember = (rows, payment) => asArray(rows).filter(row => cashRosterId(row) === payment.clientId);
const cashRosterEqual = (incoming, existing, keys) => keys.every(key => (incoming[key] ?? null) === (existing[key] ?? null));
const cashRosterProtected = ["clientId", "membershipId", "status", "bookingId", "transactionId", "paymentRef",
  "amountMinor", "spot", "paymentUrl", "paidAt", "deadlineAt"];
const cashRosterPatchConflict = () => {
  msg.statusCode = 409;
  msg.headers = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
  msg.payload = { code: "R3_CASH_ROSTER_SERVER_OWNED", error: "Обновите состав игры перед редактированием." };
  return [null, msg, null, null];
};
const cashHeldSeats = asArray(privateGame?.r3CashJoinHolds).filter(hold => hold?.state !== "RELEASED");
if (cashHeldSeats.some(hold => [...asArray(body.participants), ...asArray(body.waitlist), ...cashIncomingPayments]
  .some(row => cashRosterId(row) === hold.actor || Number(row?.spot) === hold.spot))) return cashRosterPatchConflict();
if (cashIncomingPayments.some(row => row?.r3CashRoster === true
  && !cashRosterPayments.some(existing => cashRosterEqual(row, existing, cashRosterProtected)))) return cashRosterPatchConflict();
for (const payment of cashRosterPayments) {
  if (Object.prototype.hasOwnProperty.call(body, "metadata")) {
    const candidates = cashIncomingPayments.filter(row => row && (row.bookingId === payment.bookingId
      || row.transactionId === payment.transactionId || row.paymentRef === payment.paymentRef));
    const retainsBooking = asArray(body.metadata?.bookingIds).includes(payment.bookingId)
      && asArray(body.metadata?.splitPayment?.bookingIds).includes(payment.bookingId);
    if (candidates.length !== 1 || !cashRosterEqual(candidates[0], payment, cashRosterProtected)
      || (['PAYMENT_PENDING', 'PAID'].includes(payment.status) && !retainsBooking)) return cashRosterPatchConflict();
    cashIncomingPayments[cashIncomingPayments.indexOf(candidates[0])] = payment;
  }
  for (const bucket of ["participants", "waitlist"]) {
    if (!Array.isArray(body[bucket])) continue;
    const current = cashRosterMember(privateGame[bucket], payment);
    const proposed = cashRosterMember(body[bucket], payment);
    if (current.length !== proposed.length || current.length > 1 || (current[0] && (proposed[0].status !== current[0].status
      || (proposed[0].membershipId && proposed[0].membershipId !== current[0].membershipId)))) return cashRosterPatchConflict();
  }
}
