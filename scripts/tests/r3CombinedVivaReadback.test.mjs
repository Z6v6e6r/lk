import assert from 'node:assert/strict';
import test from 'node:test';
import { buildR3CombinedOrder } from '../lib/r3CombinedOrderContract.mjs';
import { verifyR3CombinedVivaReadback } from '../lib/r3CombinedVivaReadback.mjs';

const rows = [
  [46, 'GROUP_TRAINING', 'residency', null, 275000, 79000],
  [47, 'GAME', 'friendship', null, 35000, 980000],
  [48, 'GAME', 'friendship2', null, 0, 1980000],
  [49, 'GROUP_TRAINING', 'ra', null, 275000, 2380000],
  [50, 'GAME', 'boost', 'residency', 35000, 880000],
];

function scenario([, kind, productId, base, participation, purchase]) {
  const operation = { tenantKey: 'fixture-tenant', actorClientId: 'fixture-actor', stationId: 'fixture-station',
    transactionId: 'fixture-transaction', bookingId: 'fixture-booking' };
  const order = buildR3CombinedOrder({
    actorClientId: operation.actorClientId, stationId: operation.stationId,
    target: { kind, id: 'fixture-target', tariffId: 'fixture-tariff', amountMinor: participation },
    purchase: { productId, amountMinor: purchase },
    existingRight: base && { instanceId: 'fixture-existing-right', productId: base },
  });
  const envelope = row => ({ complete: true, rows: [row] });
  const snapshot = {
    transaction: envelope({ ...operation, state: 'PAID', currency: 'RUB', refundedMinor: 0,
      totalMinor: order.totalMinor, paidMinor: order.totalMinor, toPayMinor: 0,
      lines: [{ ...order.lines[0], bookingId: operation.bookingId }, order.lines[1]] }),
    booking: envelope({ ...operation, targetKind: kind, targetId: 'fixture-target', state: 'ACTIVE' }),
    issuedProduct: envelope({ tenantKey: operation.tenantKey, actorClientId: operation.actorClientId, productId,
      instanceId: 'fixture-new-right', sourceTransactionId: operation.transactionId, state: 'ISSUED' }),
  };
  return { order, operation, snapshot };
}

for (const row of rows) {
  test(`Viva #${row[0]} requires one paid checkout, exact booking and linked issued product`, () => {
    const { order, operation, snapshot } = scenario(row);
    assert.deepEqual(verifyR3CombinedVivaReadback(order, operation, snapshot), {
      state: 'COMPLETED', transactionId: operation.transactionId, bookingId: operation.bookingId,
      issuedInstanceId: 'fixture-new-right', paidMinor: order.totalMinor,
    });
    for (const key of ['booking', 'issuedProduct']) {
      for (const page of [undefined, { ...snapshot[key], complete: false },
        { ...snapshot[key], rows: [...snapshot[key].rows, ...snapshot[key].rows] }]) {
        assert.equal(verifyR3CombinedVivaReadback(order, operation, { ...snapshot, [key]: page }).state, 'PAID_AWAITING_EVIDENCE');
      }
    }
  });
}

test('one purchase line with bookingRequests and an unchanged sum cannot replace participation', () => {
  const { order, operation, snapshot } = scenario(rows[2]);
  const tx = snapshot.transaction.rows[0];
  const mutations = [
    { lines: [{ ...tx.lines[1], bookingRequests: [{ exerciseId: 'fixture-target' }] }] },
    { lines: [tx.lines[0], tx.lines[0]] },
    { lines: [{ ...tx.lines[0], amountMinor: 1 }, { ...tx.lines[1], amountMinor: tx.lines[1].amountMinor - 1 }] },
    { paidMinor: undefined }, { refundedMinor: 1 },
  ];
  for (const edit of mutations) {
    const outcome = verifyR3CombinedVivaReadback(order, operation,
      { ...snapshot, transaction: { complete: true, rows: [{ ...tx, ...edit }] } });
    assert.deepEqual(outcome, { state: 'PAID_AWAITING_EVIDENCE', reason: 'TRANSACTION_LINES_UNVERIFIED' });
  }
});
test('unknown actor, station, tenant, booking and issuance proof leave payment unresolved', () => {
  const { order, operation, snapshot } = scenario(rows[4]);
  const edits = [
    ['transaction', { actorClientId: 'foreign-actor' }, 'PAYMENT_UNVERIFIED'],
    ['transaction', { stationId: 'foreign-station' }, 'PAYMENT_UNVERIFIED'],
    ['transaction', { tenantKey: 'foreign-tenant' }, 'PAYMENT_UNVERIFIED'],
    ['transaction', { state: 'UNPAID' }, 'PAYMENT_UNVERIFIED'],
    ['transaction', { state: 'UNPAID', paidMinor: 0, toPayMinor: order.totalMinor }, 'PAYMENT_OPEN'],
    ['transaction', { state: 'UNPAID', paidMinor: 0, toPayMinor: order.totalMinor, refundedMinor: 1 }, 'PAYMENT_UNVERIFIED'],
    ['booking', { targetId: 'wrong-target' }, 'PAID_AWAITING_EVIDENCE'],
    ['booking', { state: 'CANCELLED' }, 'PAID_AWAITING_EVIDENCE'],
    ['booking', { transactionId: 'old-order' }, 'PAID_AWAITING_EVIDENCE'],
    ['issuedProduct', { sourceTransactionId: 'old-order' }, 'PAID_AWAITING_EVIDENCE'],
    ['issuedProduct', { instanceId: order.existingRightId }, 'PAID_AWAITING_EVIDENCE'],
    ['issuedProduct', { productId: 'residency' }, 'PAID_AWAITING_EVIDENCE'],
    ['issuedProduct', { tenantKey: 'foreign-tenant' }, 'PAID_AWAITING_EVIDENCE'],
  ];
  for (const [part, edit, expected] of edits) {
    const value = { complete: true, rows: [{ ...snapshot[part].rows[0], ...edit }] };
    assert.equal(verifyR3CombinedVivaReadback(order, operation, { ...snapshot, [part]: value }).state, expected);
  }
  assert.equal(verifyR3CombinedVivaReadback(order, { ...operation, actorClientId: 'other' }, snapshot).state, 'INTENT_UNBOUND');
});
