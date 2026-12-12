// Do not fall back to a checkout saved before settlement. The managed route
// returns only its private operation result and no raw policy/provider context.
if (msg._levelManaged || msg._subscriptionBooking?.levelManaged) {
  const signed = msg._levelManaged || msg._subscriptionBooking.levelManaged;
  const p = msg.payload;
  const status = Number(msg.statusCode);
  const success = status === 200 && p?.state === 'CONFIRMED' && p.operationId === signed.operationId
    && p.exerciseId === signed.exerciseId && p.clientSubscriptionId === signed.clientSubscriptionId
    && typeof p.bookingId === 'string' && p.bookingId.length > 0;
  const settled = success && p.paid === true && p.toPayMinor === 0
    && (signed.quote.amountMinor === 0 || (p.paidAmountMinor === signed.quote.amountMinor
      && p.settlementState === 'CONFIRMED' && p.transactionId));
  const pending = success && p.paid === false && signed.quote.amountMinor > 0
    && p.toPayMinor === signed.quote.amountMinor && p.transactionId && p.paymentUrl;
  const refused = [400, 401, 403, 409].includes(status);
  const result = { operationId: signed.operationId, status: refused ? 'REFUSED' : 'UNKNOWN' };
  if (settled || pending) Object.assign(result, {
    status: settled ? 'CONFIRMED' : 'AWAITING_PAYMENT', bookingId: p.bookingId,
    transactionId: p.transactionId ?? null, paymentUrl: settled ? null : p.paymentUrl,
    amountMinor: p.toPayMinor, currency: 'RUB', subscriptionVisitCount: signed.visits,
  });
  for (const key of Object.keys(msg.req?.headers ?? {})) {
    if (/authorization|token|delegation|cookie/i.test(key)) delete msg.req.headers[key];
  }
  return [null, { req: msg.req, res: msg.res, statusCode: refused ? status : settled || pending ? 200 : 202,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
    payload: result }];
}
