import { matchesR3CombinedTransaction } from './r3CombinedOrderContract.mjs';

// Normalized evidence for the synthetic adapter. These fields are not a Viva wire DTO.
const id = value => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,200}$/.test(value);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exactRow = value => value?.complete === true && Array.isArray(value.rows)
  && value.rows.length === 1 && record(value.rows[0]) ? value.rows[0] : null;
const pending = (reason) => ({ state: 'PAID_AWAITING_EVIDENCE', reason });

export function verifyR3CombinedVivaReadback(order, operation, snapshot) {
  const operationReady = record(operation) && [operation.tenantKey, operation.transactionId,
    operation.bookingId, operation.actorClientId, operation.stationId].every(id);
  const [participation, purchase] = Array.isArray(order?.lines) ? order.lines : [];
  if (!operationReady || !participation || !purchase || order.version !== 1 || order.currency !== 'RUB'
    || order.lines.length !== 2 || participation.kind !== 'PARTICIPATION' || purchase.kind !== 'PURCHASE'
    || order.actorClientId !== operation.actorClientId || order.stationId !== operation.stationId) {
    return { state: 'INTENT_UNBOUND' };
  }

  const transaction = exactRow(snapshot?.transaction);
  if (!transaction || transaction.transactionId !== operation.transactionId || transaction.tenantKey !== operation.tenantKey
    || transaction.actorClientId !== operation.actorClientId || transaction.stationId !== operation.stationId) {
    return { state: 'PAYMENT_UNVERIFIED' };
  }
  const matchesLines = matchesR3CombinedTransaction(order, transaction, operation);
  if (transaction.state === 'UNPAID') {
    return matchesLines && transaction.paidMinor === 0
      && (transaction.toPayMinor === undefined || transaction.toPayMinor === order.totalMinor)
      ? { state: 'PAYMENT_OPEN' } : { state: 'PAYMENT_UNVERIFIED' };
  }
  if (transaction.state !== 'PAID') return { state: 'PAYMENT_UNVERIFIED' };
  if (transaction.paidMinor !== order.totalMinor || !matchesLines) {
    return pending('TRANSACTION_LINES_UNVERIFIED');
  }

  const booking = exactRow(snapshot?.booking);
  if (!booking || booking.bookingId !== operation.bookingId || booking.tenantKey !== operation.tenantKey
    || booking.transactionId !== operation.transactionId || booking.actorClientId !== operation.actorClientId
    || booking.stationId !== operation.stationId || booking.targetKind !== participation.targetKind
    || booking.targetId !== participation.targetId || booking.state !== 'ACTIVE') return pending('BOOKING_UNVERIFIED');

  const issued = exactRow(snapshot?.issuedProduct);
  if (!issued || !id(issued.instanceId) || issued.instanceId === order.existingRightId
    || issued.tenantKey !== operation.tenantKey || issued.actorClientId !== operation.actorClientId
    || issued.sourceTransactionId !== operation.transactionId || issued.productId !== purchase.productId
    || !['ISSUED', 'ACTIVE'].includes(issued.state)) return pending('PRODUCT_ISSUANCE_UNVERIFIED');

  return { state: 'COMPLETED', transactionId: operation.transactionId, bookingId: operation.bookingId,
    issuedInstanceId: issued.instanceId, paidMinor: transaction.paidMinor };
}
