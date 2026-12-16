if (!(msg.statusCode >= 200 && msg.statusCode < 300)) {
  return [null, msg, null];
}

flow.set("lkTournamentParticipantVivaCircuitV2", { failures: 0, openedUntil: 0 });
const list = Array.isArray(msg.payload) ? msg.payload : (msg.payload?.content || []);
const isCancelled = (item) => {
  const status = String(item?.status || item?.state || "").trim().toLowerCase();
  return item?.isCancelled === true
    || item?.cancelled === true
    || item?.canceled === true
    || status === "cancelled"
    || status === "canceled"
    || status === "cancel";
};

const byClientId = new Map();
list.forEach((item) => {
  const client = item?.client;
  const clientId = String(client?.id || "").trim();
  if (isCancelled(item) || !clientId) return;
  // This public projection only carries seat availability. Keep payment details private.
  const reserved = item.paymentType === "ON_PLACE" && item.detailedPaymentType === "ON_PLACE"
    && !item.clientSubscriptionId && !item.clientOneTimeId && !item.freeVisitId
    && item.amountDue?.state === "UNPAID" && item.amountDue.paidKopecks === 0
    && !item.settled && !item.paid && !item.isPaid;
  const previous = byClientId.get(clientId);
  if (previous && (previous.seatReserved !== true || reserved || item.amountDue?.state !== "PAID")) return;
  byClientId.set(clientId, {
    id: item.id,
    spot: item.spot,
    ...(reserved ? { seatReserved: true } : {}),
    isCancelled: false,
    client: {
      id: clientId,
      firstName: client.firstName,
      lastName: client.lastName,
      middleName: client.middleName,
      photo: client.photo,
    },
  });
});

msg.payload = Array.from(byClientId.values());
if (msg.payload.length === 0) return [null, null, msg];
return [msg, null, null];
