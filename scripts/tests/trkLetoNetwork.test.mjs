import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { evaluators, product, studio } from '../prepare_trk_leto.mjs';
import { networkDiscount, patchNetwork, prepareNetwork, prepareNetworkPair } from '../prepare_trk_leto_network.mjs';

const binding = { policyProductId: product, ownedProductId: product, clientSubscriptionId: 'fixture:owned', trkLetoPaid: true };
const policy = { maxActiveBookings: 8, freeGameMinutesPerDay: 60, gameOverageDiscountPercent: 30,
  groupTrainingDiscountPercent: 50, tournamentDiscountPercent: 50 };
const usage = { dailyBucketLocalDate: '2030-01-08', activeServiceScope: 'SUBSCRIPTION_BENEFIT_ONLY',
  activeServices: 0, usedOrReservedVisitsToday: 0, usedOrReservedFreeMinutesToday: 0, subscriptionVisitsLeft: 30 };
const event = (category, direction, type) => ({
  category, resolutionSource: 'SERVER', stationId: 'fixture:station',
  externalEventTypeId: `viva:direction:${direction}:type:${type}`, durationMinutes: 120,
  startsAt: '2030-01-08T16:30:00Z', priceSource: 'VIVA_EXISTING_TARIFF', currency: 'RUB', basePriceMinor: 200000,
});
const tournament = event('TOURNAMENT', 2617, 839);
const training = event('GROUP_TRAINING', 3685, 605);
const shared = [
  ...[2617, 3070, 3498, 4099, 4769, 4772, 4790, 5278].map(id => event('TOURNAMENT', id, 839)),
  ...[3284, 5280, 5550, 6143].map(id => event('TOURNAMENT', id, 1013)),
  ...[3107, 3164, 3165, 3685, 3686, 3687, 5551, 6326, 6859].map(id => event('GROUP_TRAINING', id, 605)),
  ...[2680, 2744, 3935, 4474, 4475, 4476, 5549].map(id => event('GROUP_TRAINING', id, 847)),
];
const excluded = [
  ...[7108, 7583, 4685, 4120, 6078, 9999].map(id => event('TOURNAMENT', id, 839)),
  ...[2468, 7260, 3108, 4971, 5505, 6538, 3137].map(id => event('GROUP_TRAINING', id, 605)),
  event('GROUP_TRAINING', 5502, 847), event('GROUP_TRAINING', 2617, 839),
  event('TOURNAMENT', 2617, 840), event('TOURNAMENT', 5550, 839), event('TOURNAMENT', 6977, 2349),
  { ...training, proTraining: true }, { ...training, resolutionSource: 'CLIENT' }, { ...tournament, stationId: '' },
  { ...tournament, externalEventTypeId: tournament.externalEventTypeId + ':suffix' },
];

test('Only exact paid Leto and shared Viva pairs can use the network discount', () => {
  for (const target of shared) {
    for (const stationId of [studio, target.stationId]) assert(networkDiscount(binding, { ...target, stationId }, product));
    for (const change of [{ trkLetoPaid: false }, { trkLetoPaid: undefined }, { ownedProductId: 'other' },
      { policyProductId: 'other' }]) assert(!networkDiscount({ ...binding, ...change }, target, product));
  }
  for (const target of [...excluded, event('GAME', 4588, 1613), event('TOURNAMENT', 7610, 2349),
    event('TOURNAMENT', 7291, 839)]) assert(!networkDiscount(binding, target, product));
  assert.throws(() => patchNetwork('return null;'), /anchor/);
  assert.throws(() => prepareNetwork(Buffer.from('[]')), /Unexpected live graph/);
});

function evaluate(node, target, changes = {}) {
  const input = { action: target.category === 'GAME' ? 'JOIN_GAME' : 'BOOK_' + target.category,
    evaluatedAt: '2030-01-03T11:00:00Z', lk1Policy: policy, lk1ProductBinding: binding, target, usage, ...changes };
  const msg = { _managedSubscriptionPolicyInput: input };
  new Function('msg', 'node', 'global', 'env', node.func)(msg, {}, new Map(), new Map());
  const d = msg._managedSubscriptionPolicyDecision;
  return d.eligible ? [d.benefit.finalPriceMinor, d.subscriptionVisitCount, d.eventDiscountPercent] : false;
}

test('Both booking evaluators and preview agree on prices, visit accounting and unrelated products',
  { skip: !process.env.TRK_LETO_NETWORK_SOURCE }, () => {
    const raw = fs.readFileSync(process.env.TRK_LETO_NETWORK_SOURCE);
    const selector = fs.readFileSync(process.env.TRK_LETO_NETWORK_SELECTOR);
    const { candidateBytes, contract, selectorNext } = prepareNetworkPair(raw, selector);
    assert.deepEqual(contract.allowedChanges.map(n => n.id).sort(), [...evaluators].sort());
    assert.equal(selectorNext.replace(' || digest === "' + contract.candidateSha256 + '"', ''), selector.toString());
    assert.throws(() => prepareNetworkPair(raw, Buffer.from(selectorNext)), /Unexpected launcher/);
    assert.throws(() => prepareNetwork(candidateBytes), /Unexpected live graph/);
    const prior = JSON.parse(raw);
    const next = JSON.parse(candidateBytes);
    for (const id of evaluators) {
      const row = next.find(n => n.id === id);
      const old = prior.find(n => n.id === id);
      assert.throws(() => patchNetwork(row.func), /anchor/);
      const other = '94e32355-1c69-462b-9f2a-77f2817cb24c';
      const otherPlan = { lk1ProductBinding: { clientSubscriptionId: 'fixture:other', ownedProductId: other, policyProductId: other } };
      for (const target of shared) {
        assert.equal(evaluate(old, target), false);
        assert.deepEqual(evaluate(row, target), [100000, 0, 50]);
        assert.deepEqual(evaluate(row, target, otherPlan), evaluate(old, target, otherPlan));
      }
      for (const target of [training, tournament]) {
        for (const extra of [{ usedOrReservedVisitsToday: 1 }, { activeServices: 8 },
          { freeFirstEvent: { covered: true, visitsLeft: 30, usedEventsToday: 0 } }]) {
          assert.deepEqual(evaluate(row, target, { usage: { ...usage, ...extra } }), [100000, 0, 50]);
        }
        assert.equal(evaluate(row, target, { lk1ProductBinding: { ...binding, trkLetoPaid: false } }), false);
        assert.equal(evaluate(row, target, { lk1Policy: { ...policy, groupTrainingDiscountPercent: 100, tournamentDiscountPercent: 100 } }), false);
        assert.equal(evaluate(row, { ...target, priceSource: 'CLIENT' }), false);
        assert.deepEqual(evaluate(row, { ...target, basePriceMinor: 200001 }), [100001, 0, 50]);
      }
      for (const target of excluded) assert.equal(evaluate(row, target), false);
      for (const action of ['CREATE_GAME', 'JOIN_GAME']) {
        const game = event('GAME', 4588, 1613);
        assert.deepEqual(evaluate(row, { ...game, durationMinutes: 60 }, { action }), [0, 1, 100]);
        assert.deepEqual(evaluate(row, game, { action }), [70000, 1, 30]);
        assert.deepEqual(evaluate(row, game, { action, usage: { ...usage, usedOrReservedVisitsToday: 1 } }), [140000, 0, 30]);
      }
      const corporate = { ...event('TOURNAMENT', 7610, 2349), stationId: studio };
      assert.deepEqual(evaluate(row, corporate), [0, 1, 100]);
      assert.equal(evaluate(row, { ...corporate, stationId: 'other' }), false);
      for (const target of [event('GAME', 7608, 1613), event('GAME', 7608, 2349),
        event('GROUP_TRAINING', 7609, 2349), event('TOURNAMENT', 7291, 839)]) {
        const original = { ...target, stationId: studio };
        assert.deepEqual(evaluate(row, original), evaluate(old, original));
      }
    }
  });
