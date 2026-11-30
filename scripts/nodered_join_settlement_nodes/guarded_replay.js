const readGuardedJoinSettlement = (state, payload, checkout) => {
  if (!providerJoinId(payload.clientId) || payload.clientPhoneE164 !== state.phoneE164
    || !providerJoinId(checkout.transactionId) || checkout.transactionId === checkout.bookingId) {
    return pendingPaidJoin();
  }
  if (state.next?.branch === 3 && msg._subscriptionBooking?.managedAction === "JOIN_GAME") {
    state.preparedSubscription = true;
    state.ownerClientId = payload.clientId;
    msg._subscriptionBooking.lk1JoinSettlementOnly = {
      reservationId: state.reservationId, bookingId: checkout.bookingId, transactionId: checkout.transactionId,
    };
    return dispatchPaidJoinBranch(state);
  }
  state.settlementCheckout = checkout;
  const binding = { clientId: payload.clientId, exerciseId: checkout.exerciseId,
    bookingId: checkout.bookingId, transactionId: checkout.transactionId, amountMinor: checkout.toPayMinor };
  state.settlementBinding = binding;
  return paidJoinRequest(state, "settlement-read", { command: "READ_PAID_JOIN_SETTLEMENT", ...binding });
};

if (guard?.phase === "settlement-read") {
  const receipt = msg.payload;
  const checkout = guard.settlementCheckout;
  if (msg.error || msg.statusCode !== 200 || !providerJoinFrom("POST", guard.url)
    || receipt?.state !== "CONFIRMED" || receipt.legacyGameId !== checkout.gameId
    || receipt.reservationId !== guard.reservationId
    || !Object.entries(guard.settlementBinding).every(([key, value]) => receipt[key] === value)) {
    return pendingPaidJoin();
  }
  return replyPaidJoin(200, { ...checkout, reservationId: guard.reservationId,
    canonicalConfirmed: true, paid: true, paymentUrl: null, toPayMinor: 0, toPay: 0,
    selectedPaymentMode: "one_time", settlementState: "CONFIRMED" });
}
