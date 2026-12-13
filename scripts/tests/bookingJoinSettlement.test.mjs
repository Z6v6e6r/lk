import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fixture, ids, getPublic, prepare, applyFixtureUpdate } from './helpers/gamePrivateProjectionFixture.mjs';
import { parseLifecycleJoinSelection } from '../../src/residency/residencyLifecycleClient.ts';
import { residencyJoinSelection } from '../../node-red/custom-nodes/residency-c06/lib/residency-join-target.mjs';
import { pendingParticipantCheckout, participantUpdate, reconcileParticipant, joinOperation } from '../../src/components/games/residencyJoinSettlement.ts';

const scope = { gameId: 'pay_' + ids.organizer, clientId: ids.actor, orderId: '00000000-0000-4000-8000-000000000005' };
const receipt = { schemaVersion: 1, recovery: 'SPLIT_JOIN_RESULT_V1', mode: 'join', state: 'CONFIRMED', settlementState: 'PAID',
  paymentRef: scope.orderId, gameId: scope.gameId, operationId: joinOperation(scope.orderId), clientId: ids.actor,
  exerciseId: 'fixture-exercise', bookingId: 'fixture-booking', transactionId: 'fixture-service', currency: 'RUB',
  toPayMinor: 96250, paymentUrl: null, spot: 3 };
function currentGame() {
  const game = fixture();
  game.id = scope.gameId;
  game.metadata.splitPayment.status = "ACTIVE";
  game.metadata.splitPayment.shareCount = 4;
  game.waitlist.push({ id: ids.actor, name: 'Actor', status: 'PENDING' });
  game.metadata.splitPayment.payments.push({ role: 'PARTICIPANT', clientId: ids.actor, residencyOrderId: scope.orderId,
    paymentRef: scope.orderId, status: 'PAYMENT_PENDING', amountMinor: receipt.toPayMinor,
    bookingId: receipt.bookingId, transactionId: receipt.transactionId, spot: 3 });
  return game;
}
test('native pay_ game key matches on both sides, rejects non-route IDs', () => {
  const selection = { targetKind: 'EXISTING_GAME', gameId: scope.gameId, startsAt: '2035-01-02T11:00:00+03:00', durationMinutes: 60 };
  for (const parse of [parseLifecycleJoinSelection, residencyJoinSelection]) {
    assert.deepEqual(parse(selection), selection);
    for (const gameId of ['../other', ' x', 'a?b', '', 'x'.repeat(201)]) assert.equal(parse({ ...selection, gameId }), null);
  }
});
test('organizer, foreign participant, pending, conflict, changed exercise, duplicate rows and full game never confirm', async () => {
  const game = currentGame();
  for (const change of [{ clientId: ids.organizer }, { settlementState: 'PAYMENT_REQUIRED' }, { paymentRef: 'other' },
    { transactionId: 'other' }, { exerciseId: 'other' }, { gameId: 'other' }, { bookingId: 'other' }, { toPayMinor: 79000 }]) {
    assert.equal(participantUpdate(scope, { ...receipt, ...change }, game, 4), 'pending');
  }
  assert.equal(participantUpdate(scope, receipt, game, 2), 'pending');
  const closed = currentGame();
  closed.metadata.splitPayment.status = "CANCELLED";
  assert.equal(participantUpdate(scope, receipt, closed, 4), "pending");
  const other = currentGame();
  other.waitlist.at(-1).vivaBookingId = "other";
  assert.equal(participantUpdate(scope, receipt, other, 4), "pending");
  let writes = 0;
  const deps = { current: () => true, receipt: async () => receipt, game: async () => game, capacity: () => 4,
    patch: async () => { writes++; throw Error('CAS conflict'); } };
  assert.equal(await reconcileParticipant(scope, deps), null);
  assert.equal(writes, 1);
  assert.equal(await reconcileParticipant(scope, { ...deps, current: () => false }), null);
  game.metadata.splitPayment.payments.push({ ...game.metadata.splitPayment.payments.at(-1) });
  assert.equal(await reconcileParticipant(scope, deps), null);
  assert.equal(writes, 1);
});

test('native PATCH/readback promotes only the exact pending participant once after lost ACK', async () => {
  const game = currentGame();
  let writes = 0;
  const functions = process.env.C06_TEST_GRAPH && Object.fromEntries(JSON.parse(readFileSync(process.env.C06_TEST_GRAPH))
    .filter(n => ['organizer_handoff_20260913_patch_check', 'e0d7883bc1a9fa8c'].includes(n.id)).map(n => [n.id, n.func]));
  const deps = { current: () => true, receipt: async () => receipt, game: async () => getPublic(game), capacity: () => 4,
    patch: async update => {
      writes++;
      assert.equal(update.expectedUpdatedAt, game.updatedAt);
      const { write } = prepare(game, update, functions);
      if (write) applyFixtureUpdate(game, write);
      throw Error('lost ACK');
    } };
  const confirmed = await reconcileParticipant(scope, deps);
  assert.ok(confirmed);
  assert.equal(confirmed.participants.filter(p => p.id === ids.actor && p.status === 'CONFIRMED').length, 1);
  assert.ok(confirmed.waitlist.some(p => p.id === ids.waiting));
  assert.equal(confirmed.organizer.id, ids.organizer);
  assert.ok(await reconcileParticipant(scope, deps));
  assert.equal(writes, 1);
});

test('reopened JOIN bill requires the matching durable participant row and a pending seat', () => {
  const game = currentGame(), row = game.metadata.splitPayment.payments.at(-1);
  row.paymentUrl = 'https://pay.vivacrm.ru/fixture';
  row.deadlineAt = new Date(Date.now() + 60000).toISOString();
  const waiting = { ...receipt, settlementState: 'PAYMENT_REQUIRED', paymentUrl: row.paymentUrl, deadlineAt: row.deadlineAt };
  assert.equal(pendingParticipantCheckout(scope, waiting, game, 4), Date.parse(row.deadlineAt));
  assert.equal(pendingParticipantCheckout(scope, { ...waiting, deadlineAt: "2038-01-01" }, game, 4), Date.parse(row.deadlineAt));
  assert.equal(participantUpdate(scope, waiting, game, 4), 'pending');
  for (const change of [{ clientId: ids.organizer }, { paymentUrl: 'other' }, { transactionId: 'other' }, { toPayMinor: 1 }, { deadlineAt: '2020-01-01' }]) {
    assert.equal(pendingParticipantCheckout(scope, { ...waiting, ...change }, game, 4), null);
  }
  game.waitlist.pop();
  assert.equal(pendingParticipantCheckout(scope, waiting, game, 4), null);
  assert.equal(pendingParticipantCheckout(scope, waiting, currentGame(), 4), null);
});
