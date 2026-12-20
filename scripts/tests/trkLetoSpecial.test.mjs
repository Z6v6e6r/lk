import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { product, studio, evaluators } from '../prepare_trk_leto.mjs';
import { specialTournament, prepareSpecial, patchSpecial, specialSelector } from '../prepare_trk_leto_special.mjs';

const binding = { policyProductId: product, ownedProductId: product, clientSubscriptionId: 'fixture:owned', trkLetoPaid: true };
const target = { category: 'TOURNAMENT', resolutionSource: 'SERVER', stationId: studio,
  externalEventTypeId: 'viva:direction:5550:type:1013', durationMinutes: 90, startsAt: '2026-12-24T16:30:00Z',
  priceSource: 'VIVA_EXISTING_TARIFF', currency: 'RUB', basePriceMinor: 250000 };
const policy = { maxActiveBookings: 8, freeGameMinutesPerDay: 60, gameOverageDiscountPercent: 30,
  groupTrainingDiscountPercent: 50, tournamentDiscountPercent: 50 };
const usage = { dailyBucketLocalDate: '2026-12-24', activeServiceScope: 'SUBSCRIPTION_BENEFIT_ONLY',
  activeServices: 0, usedOrReservedVisitsToday: 0, usedOrReservedFreeMinutesToday: 0, subscriptionVisitsLeft: 30 };
const wrongTargets = [{ category: 'GAME' }, { resolutionSource: 'CLIENT' }, { stationId: 'other' },
  { stationId: undefined }, { externalEventTypeId: 'viva:direction:5550:type:839' },
  { externalEventTypeId: 'viva:direction:5280:type:1013' }];
const wrongBindings = [{ trkLetoPaid: false }, { trkLetoPaid: undefined }, { ownedProductId: 'other' }, { policyProductId: 'other' }];

test('Leto special tournament requires the exact paid product and server event in Piter', () => {
  assert(specialTournament(binding, target, product, studio));
  for (const change of wrongBindings) assert(!specialTournament({ ...binding, ...change }, target, product, studio));
  for (const change of wrongTargets) assert(!specialTournament(binding, { ...target, ...change }, product, studio));
  assert.throws(() => prepareSpecial(Buffer.from('[]')), /Unexpected live graph/);
  assert.throws(() => patchSpecial('return null;'), /anchor/);
});

function evaluate(node, change = {}) {
  const input = { action: 'BOOK_TOURNAMENT', evaluatedAt: '2026-12-17T08:00:00Z', lk1Policy: policy,
    lk1ProductBinding: binding, target, usage, ...change };
  const msg = { _managedSubscriptionPolicyInput: input };
  new Function('msg', 'node', 'global', 'env', node.func)(msg, {}, new Map(), new Map());
  const d = msg._managedSubscriptionPolicyDecision;
  return d.eligible ? [d.benefit.finalPriceMinor, d.subscriptionVisitCount, d.eventDiscountPercent] : false;
}

test('Both booking routes and preview discount only the shared special tournament, without a visit',
  { skip: !process.env.TRK_LETO_SPECIAL_SOURCE }, () => {
    const raw = fs.readFileSync(process.env.TRK_LETO_SPECIAL_SOURCE);
    const { candidateBytes, contract } = prepareSpecial(raw);
    assert.deepEqual(contract.allowedChanges.map(n => n.id).sort(), [...evaluators].sort());
    assert.throws(() => prepareSpecial(candidateBytes), /Unexpected live graph/);
    const prior = JSON.parse(raw);
    const next = JSON.parse(candidateBytes);
    for (const id of evaluators) {
      const row = next.find(n => n.id === id);
      const old = prior.find(n => n.id === id);
      assert.equal(evaluate(old), false);
      assert.throws(() => patchSpecial(row.func), /anchor/);
      for (const extra of [{}, { usedOrReservedVisitsToday: 1 }, { subscriptionVisitsLeft: 0 },
        { freeFirstEvent: { covered: true, visitsLeft: 30, usedEventsToday: 0 } }]) {
        assert.deepEqual(evaluate(row, { usage: { ...usage, ...extra } }), [125000, 0, 50]);
      }
      for (const change of wrongTargets) assert.equal(evaluate(row, { target: { ...target, ...change } }), false);
      for (const change of wrongBindings) assert.equal(evaluate(row, { lk1ProductBinding: { ...binding, ...change } }), false);
      assert.equal(evaluate(row, { lk1Policy: { ...policy, tournamentDiscountPercent: 100 } }), false);
      assert.equal(evaluate(row, { target: { ...target, priceSource: 'CLIENT' } }), false);
      const corporate = { ...target, externalEventTypeId: 'viva:direction:7610:type:2349' };
      assert.deepEqual(evaluate(row, { target: corporate }), [0, 1, 100]);
      assert.equal(evaluate(row, { target: corporate, usage: { ...usage, usedOrReservedVisitsToday: 1 } }), false);
      const other = '94e32355-1c69-462b-9f2a-77f2817cb24c';
      const otherPlan = { lk1ProductBinding: { clientSubscriptionId: 'fixture:other', ownedProductId: other, policyProductId: other } };
      assert.deepEqual(evaluate(row, otherPlan), evaluate(old, otherPlan));
    }
    const selector = fs.readFileSync(process.env.TRK_LETO_SPECIAL_SELECTOR);
    const updated = specialSelector(selector, raw);
    assert.equal(updated.replace(' || digest === "' + contract.candidateSha256 + '"', ''), selector.toString());
    assert.throws(() => specialSelector(Buffer.from(updated), raw));
  });
