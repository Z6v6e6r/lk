import { legacySplitCreateProof } from '../../lib/splitCreateLegacyProof.mjs';

export const uid = n => `77777777-7777-4777-8777-${String(n).padStart(12, '0')}`;
export const legacyNow = Date.parse('2035-01-01T13:46:50Z');

// An ordinary legacy operation confirms three seconds after the initial response is lost.
export function legacyFixture({ receipt = true, anchor = legacyNow } = {}) {
  const operationId = 'lk-split-create-legacyfixture';
  const date = '2035-01-04';
  const instant = offset => new Date(anchor + offset).toISOString();
  const exercise = { id: uid(5), createdAt: instant(-4000), studio: { id: uid(3) }, room: { id: uid(4) },
    timeFrom: date + 'T16:00:00+03:00', timeTo: date + 'T17:30:00+03:00',
    clientsCount: 1, maxClientsCount: 4, canceled: false, direction: { id: 4588 }, type: { id: 1613 } };
  const ctx = { tenantKey: 'iSkq6G', actorClientId: uid(1), operationId, clientSubscriptionId: uid(2),
    exerciseId: uid(5), serviceDate: date, category: 'open_game', studioId: uid(3), caller: 'split',
    managedAction: 'CREATE_GAME', subscriptionVisitCount: 2, managedEnforcement: { enabled: false } };
  const msg = { req: { method: 'POST', originalUrl: '/lk/games/split/create?operationId=' + operationId },
    _splitCtx: { action: 'create', ownsExercise: true, bookingPaymentType: 'SUBSCRIPTION',
      selectedPaymentMode: 'subscription', operationId, spot: 1, exerciseId: uid(5), clientSubscriptionId: uid(2),
      studioId: uid(3), roomId: uid(4), maxClientsCount: 4, paymentRef: 'original-legacy-fixture',
      date, fromTime: '16:00', toTime: '17:30' } };
  const op = { _id: `iSkq6G:${uid(2)}:${date}`, tenantKey: ctx.tenantKey, actorClientId: ctx.actorClientId,
    operationId, clientSubscriptionId: ctx.clientSubscriptionId, exerciseId: ctx.exerciseId, serviceDate: date,
    category: 'open_game', limitMode: 'shared_day', state: 'CONFIRMED', managedEnvironment: null,
    managedDecision: null, activationState: 'NOT_REQUIRED', bookingId: uid(6), upstreamBookingId: uid(6),
    createdAt: instant(-3500), upstreamAttemptedAt: instant(-3100), confirmedAt: instant(3100), updatedAt: instant(3100),
    ...(receipt ? legacySplitCreateProof(ctx, msg) : {}) };
  const booking = { id: uid(6), client: { id: uid(1) }, clientSubscriptionId: uid(2), paymentType: 'SUBSCRIPTION',
    detailedPaymentType: 'SUBSCRIPTION', isCancelled: false, spot: 1, createdAt: instant(-2800),
    transactionId: uid(7), receipts: [], amountDue: { state: 'SUBSCRIPTION', paidKopecks: 0,
      dueKopecks: 0, surchargeKopecks: 0, transactionIds: [] } };
  const list = rows => ({ content: rows, number: 0, last: true, totalElements: rows.length });
  return { ctx, msg, op, exercise, booking, self: list([{ ...booking, exercise }]), list };
}

// Source anchors used by the real patch builder, with no executable fixture writes.
export const legacyProofRouterAnchors = `
const prepareOperationReclaim = (ctx, operation, now = new Date()) => prepareMongoUpdate(ctx, "operation_reclaim", {}, {
  $set: {
    operationId: ctx.operationId,
    actorClientId: ctx.actorClientId,
    exerciseId: ctx.exerciseId,
    category: ctx.category,
  },
});
if (false) {
  const record = {
      _id: ctx.operationKey,
      tenantKey: ctx.tenantKey,
      clientSubscriptionId: ctx.clientSubscriptionId,
      serviceDate: ctx.serviceDate,
      operationId: ctx.operationId,
  };
}
`;
