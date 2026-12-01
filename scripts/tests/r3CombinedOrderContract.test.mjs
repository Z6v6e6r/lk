import assert from 'node:assert/strict';
import test from 'node:test';
import { buildR3CombinedOrder, matchesR3CombinedSettlement } from '../lib/r3CombinedOrderContract.mjs';

const examples = [
  [46, 'GROUP_TRAINING', 'residency', null, 275000, 79000, 354000],
  [47, 'GAME', 'friendship', null, 35000, 980000, 1015000],
  [48, 'GAME', 'friendship2', null, 0, 1980000, 1980000],
  [49, 'GROUP_TRAINING', 'ra', 'residency', 275000, 2380000, 2655000],
  [50, 'GAME', 'boost', 'residency', 35000, 880000, 915000],
];
for (const [row, kind, productId, base, participation, purchase, total] of examples) {
  test(`R3 #${row} keeps participation and purchase as two explicit lines on one transaction`, () => {
    const order = buildR3CombinedOrder({
      actorClientId: 'fixture-actor', stationId: 'fixture-station',
      target: { kind, id: 'fixture-target', tariffId: 'fixture-tariff', amountMinor: participation },
      purchase: { productId, amountMinor: purchase },
      existingRight: base && { instanceId: 'fixture-existing-right', productId: base },
    });
    assert.equal(order.totalMinor, total);
    assert.deepEqual(order.lines.map(x => [x.kind, x.amountMinor]), [['PARTICIPATION', participation], ['PURCHASE', purchase]]);
    const binding = { transactionId: 'fixture-transaction', bookingId: 'fixture-booking' };
    const receipt = {
      transactionId: binding.transactionId, state: 'PAID', currency: 'RUB', refundedMinor: 0,
      actorClientId: order.actorClientId, stationId: order.stationId, totalMinor: total,
      lines: [{ ...order.lines[0], bookingId: binding.bookingId }, order.lines[1]],
    };
    assert.equal(matchesR3CombinedSettlement(order, receipt, binding), true);
    for (const mutation of [
      { lines: [receipt.lines[1]] }, // The old one-line order with an attached booking request.
      { lines: [receipt.lines[0], { ...receipt.lines[1], productId: base || 'wrong' }] },
      { lines: [{ ...receipt.lines[0], bookingId: 'foreign-booking' }, receipt.lines[1]] },
      { lines: [{ ...receipt.lines[0], amountMinor: participation + 1 }, receipt.lines[1]] },
      { totalMinor: total - 1 }, { refundedMinor: 1 }, { state: 'UNPAID' },
      { transactionId: 'replacement-transaction' }, { actorClientId: 'foreign-actor' },
    ]) assert.equal(matchesR3CombinedSettlement(order, { ...receipt, ...mutation }, binding), false);
  });
}

test('combined quote rejects an existing product, a zero-price purchase and unsafe totals', () => {
  const request = {
    actorClientId: 'fixture-actor', stationId: 'fixture-station',
    target: { kind: 'GAME', id: 'fixture-target', tariffId: 'fixture-tariff', amountMinor: 35000 },
    purchase: { productId: 'boost', amountMinor: 880000 },
  };
  assert.throws(() => buildR3CombinedOrder({ ...request, existingRight: { instanceId: 'existing', productId: 'boost' } }));
  for (const amountMinor of [0, -1, 0.1, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => buildR3CombinedOrder({ ...request, purchase: { ...request.purchase, amountMinor } }));
  }
});
