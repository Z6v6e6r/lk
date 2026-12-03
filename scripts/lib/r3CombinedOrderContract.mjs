// Draft LK1 contract. Only server-resolved quote inputs may reach this function.
const id = value => typeof value === 'string' && value.trim() !== '' && value === value.trim();
const minor = value => Number.isSafeInteger(value) && value >= 0;

export function buildR3CombinedOrder({ actorClientId, stationId, target, purchase, existingRight = null }) {
  if (!id(actorClientId) || !id(stationId) || !target || !purchase
    || !['GAME', 'GROUP_TRAINING'].includes(target.kind) || !id(target.id) || !id(target.tariffId)
    || !minor(target.amountMinor) || !id(purchase.productId) || !minor(purchase.amountMinor)
    || purchase.amountMinor === 0 || purchase.productId === target.tariffId) {
    throw new TypeError('Invalid server-resolved combined order');
  }
  if (existingRight !== null && (!id(existingRight.instanceId) || !id(existingRight.productId)
    || existingRight.productId === purchase.productId)) {
    throw new TypeError('The existing entitlement cannot be purchased again');
  }
  const totalMinor = target.amountMinor + purchase.amountMinor;
  if (!Number.isSafeInteger(totalMinor)) throw new TypeError('Invalid combined total');
  return {
    version: 1, currency: 'RUB', actorClientId, stationId, totalMinor,
    existingRightId: existingRight?.instanceId ?? null,
    lines: [
      { kind: 'PARTICIPATION', targetKind: target.kind, targetId: target.id,
        productId: target.tariffId, amountMinor: target.amountMinor },
      { kind: 'PURCHASE', productId: purchase.productId, amountMinor: purchase.amountMinor },
    ],
  };
}

export function matchesR3CombinedTransaction(order, receipt, { transactionId, bookingId }) {
  if (!order || !receipt || !id(transactionId) || !id(bookingId)
    || receipt.transactionId !== transactionId
    || receipt.currency !== order.currency || receipt.actorClientId !== order.actorClientId
    || receipt.stationId !== order.stationId || receipt.totalMinor !== order.totalMinor
    || receipt.refundedMinor !== 0 || !Array.isArray(receipt.lines) || receipt.lines.length !== 2) return false;
  const [participation, purchase] = order.lines;
  const booked = receipt.lines.filter(line => line?.kind === 'PARTICIPATION');
  const bought = receipt.lines.filter(line => line?.kind === 'PURCHASE');
  return booked.length === 1 && bought.length === 1
    && booked[0].targetKind === participation.targetKind && booked[0].targetId === participation.targetId
    && booked[0].productId === participation.productId && booked[0].amountMinor === participation.amountMinor
    && booked[0].bookingId === bookingId
    && bought[0].productId === purchase.productId && bought[0].amountMinor === purchase.amountMinor
    && bought[0].bookingId == null;
}

export function matchesR3CombinedSettlement(order, receipt, binding) {
  return receipt?.state === 'PAID' && matchesR3CombinedTransaction(order, receipt, binding);
}
