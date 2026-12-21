export function friendshipInvoiceFixture(f, id, now) {
  const q = f.op.lk1;
  f.op.confirmedAt = q.transactionAttemptedAt = new Date(now).toISOString();
  f.op.createReceipt.deadlineAt = new Date(now + 25 * 60000).toISOString();
  f.binding.toTime = f.exercise.timeTo = q.createPayload.timeTo = '2035-01-02T08:30:00+03:00';
  Object.assign(q.target, { durationMinutes: 90, basePriceMinor: 131250, currency: 'RUB' });
  q.rule = { productId: 'b2e6a9d4-53b5-4f79-87ec-3fb076381e9b', freeGameMinutesPerDay: 60, gameOverageDiscountPercent: 30 };
  q.decision = { eligible: true, subscriptionVisitCount: 1,
    gameMinutes: { freeMinutes: 60, paidOverageMinutes: 30, discountPercent: 30 },
    benefit: { kind: 'PARTIAL_PRICE_PERCENT_DISCOUNT', basePriceMinor: 131250, finalPriceMinor: 30625, currency: 'RUB' } };
  const fingerprint = JSON.parse(q.fingerprint);
  q.fingerprint = JSON.stringify({ ...fingerprint, rule: q.rule, createPayload: q.createPayload,
    target: { ...q.target, eventId: fingerprint.target.eventId } });
  f.op.upstreamBookingId = f.op.bookingId;
  Object.assign(f.booking, { paymentType: 'SUBSCRIPTION', detailedPaymentType: 'SUBSCRIPTION',
    clientSubscriptionId: id(2), transactionId: id(20),
    amountDue: { state: 'SUBSCRIPTION', paidKopecks: 0, dueKopecks: 0, transactionIds: [] } });
  q.transactionIntent = { productId: id(8), discountMinor: 969375, chargeMinor: 30625,
    bookingId: id(6), actorClientId: id(1), studioId: id(3) };
  delete q.transactionId;
  delete q.checkout;
  f.tx = { id: id(7), client: { id: id(1) }, paymentStudio: { id: id(3) }, paymentMethod: 'SMS',
    status: 'UNPAID', toPay: 30625, sum: 1000000, discount: 969375,
    paymentLegs: [{ source: 'CARD_ONLINE', amountKopecks: 30625 }],
    products: [{ id: id(8), cost: 1000000, count: 1, discount: 969375, type: 'SERVICE', paymentBookingIds: [id(6)] }],
    cardPaymentInfo: { status: 'NEW', paymentUrl: 'https://pay.vivacrm.ru/fixture' },
    createDate: new Date(now).toISOString(), paymentDueDate: new Date(now + 1200000).toISOString() };
  return f;
}
