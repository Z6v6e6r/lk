import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { booking, evaluators, product, studio } from '../prepare_trk_leto.mjs';
import { preview } from '../prepare_trk_leto_paid.mjs';
import { piterBenefit, piterCoverage, preparePiterPair, preparePiter } from '../prepare_trk_leto_piter_visit.mjs';

const subscription = {
  visitsLeft: 1, hasStudioLimitation: false, hasTypeLimitation: true, hasDirectionLimitation: true,
  availableDirections: [5550, 4588, 7291, 7608, 7610].map(id => ({ id })),
  availableTypes: [1013, 839, 1613, 2349].map(id => ({ id })),
};
const usage = { dailyBucketLocalDate: '2030-01-08', activeServiceScope: 'SUBSCRIPTION_BENEFIT_ONLY',
  activeServices: 0, usedOrReservedVisitsToday: 0, usedOrReservedFreeMinutesToday: 0, subscriptionVisitsLeft: 1 };
const used = { ...usage, usedOrReservedVisitsToday: 1 };

test('Piter visit needs both Viva restrictions on the selected instance', () => {
  assert(piterCoverage(subscription));
  assert(!piterCoverage(null));
  const strings = rows => rows.map(row => ({ id: String(row.id) }));
  assert(piterCoverage({ ...subscription, availableDirections: strings(subscription.availableDirections),
    availableTypes: strings(subscription.availableTypes) }));
  assert(!piterCoverage({ ...subscription, visitsLeft: 0 }));
  assert(!piterCoverage({ ...subscription, availableTypes: [{ id: '01013' }, ...subscription.availableTypes.slice(1)] }));
  for (const change of [{ hasStudioLimitation: true }, { hasTypeLimitation: false }, { hasDirectionLimitation: false },
    { availableTypes: subscription.availableTypes.slice(1) }, { availableDirections: subscription.availableDirections.slice(1) },
    { availableTypes: [...subscription.availableTypes, { id: 605 }] },
    { availableDirections: [{ id: 7610 }, ...subscription.availableDirections.slice(1)] }]) {
    assert(!piterCoverage({ ...subscription, ...change }));
  }
  assert.throws(() => preparePiter(Buffer.from('[]')), /Unexpected live graph/);
});

test('Only a confirmed prior visit allows 50% instead of the Piter visit', () => {
  assert.equal(piterBenefit(usage, false, true), 'VISIT');
  assert.equal(piterBenefit(usage, true, true), 'LIMIT');
  assert.equal(piterBenefit(usage, false, false), 'UNAVAILABLE');
  assert.equal(piterBenefit(used, false, false), 'DISCOUNT');
  assert.equal(piterBenefit(used, true, true), 'DISCOUNT');
  for (const value of [undefined, -1, null, 0.1, '1']) {
    assert.equal(piterBenefit({ ...usage, usedOrReservedVisitsToday: value }, false, true), 'UNAVAILABLE');
  }
  for (const value of [undefined, 0, 31, '1']) {
    for (const day of [usage, used]) {
      assert.equal(piterBenefit({ ...day, subscriptionVisitsLeft: value }, false, true), 'UNAVAILABLE');
    }
  }
});

const binding = { policyProductId: product, ownedProductId: product, clientSubscriptionId: 'fixture:owned',
  trkLetoPaid: true, trkLetoPiterCovered: true };
const policy = { maxActiveBookings: 8, freeGameMinutesPerDay: 60, gameOverageDiscountPercent: 30,
  groupTrainingDiscountPercent: 50, tournamentDiscountPercent: 50 };
const target = { category: 'TOURNAMENT', resolutionSource: 'SERVER', stationId: studio,
  externalEventTypeId: 'viva:direction:5550:type:1013', durationMinutes: 90, startsAt: '2030-01-08T16:30:00Z',
  priceSource: 'VIVA_EXISTING_TARIFF', currency: 'RUB', basePriceMinor: 200000 };

function evaluate(run, changes) {
  const msg = { _managedSubscriptionPolicyInput: { action: 'BOOK_TOURNAMENT', evaluatedAt: '2030-01-03T11:00:00Z',
    lk1Policy: policy, lk1ProductBinding: binding, target, usage, ...changes } };
  run(msg, {}, new Map(), new Map());
  const d = msg._managedSubscriptionPolicyDecision;
  return d.eligible ? [d.benefit.finalPriceMinor, d.subscriptionVisitCount, d.eventDiscountPercent] : false;
}

test('Both write paths and preview agree, all other tournaments retain their rules',
  { skip: !process.env.TRK_LETO_PITER_SOURCE }, () => {
    const raw = fs.readFileSync(process.env.TRK_LETO_PITER_SOURCE);
    const selector = fs.readFileSync(process.env.TRK_LETO_PITER_SELECTOR);
    const { candidateBytes, contract, selectorNext } = preparePiterPair(raw, selector);
    assert.deepEqual(contract.allowedChanges.map(n => n.id).sort(),
      [...evaluators, ...booking, preview, 'lk1_trk_leto_checkout_router'].sort());
    assert.equal(selectorNext.replace(' || digest === "' + contract.candidateSha256 + '"', ''), selector.toString());
    assert.throws(() => preparePiterPair(raw, Buffer.from(selectorNext)), /Unexpected launcher/);
    assert.throws(() => preparePiter(candidateBytes), /Unexpected live graph/);
    const prior = JSON.parse(raw);
    const next = JSON.parse(candidateBytes);
    for (const id of [...booking, preview]) {
      assert(next.find(n => n.id === id).func.includes(piterCoverage.toString()));
    }
    for (const id of evaluators) {
      const fn = nodes => new Function('msg', 'node', 'global', 'env', nodes.find(n => n.id === id).func);
      const old = fn(prior), run = fn(next);
      assert.deepEqual(evaluate(old), [100000, 0, 50]);
      assert.deepEqual(evaluate(run), [0, 1, 100]);
      assert.deepEqual(evaluate(run, { target: { ...target, stationId: 'fixture:elsewhere' } }), [0, 1, 100]);
      assert.deepEqual(evaluate(run, { usage: used }), [100000, 0, 50]);
      assert.deepEqual(evaluate(run, { usage: used, target: { ...target, basePriceMinor: 200001 } }), [100001, 0, 50]);
      for (const change of [{ activeServices: 8 }, { subscriptionVisitsLeft: 0 }, { dailyBucketLocalDate: '2030-01-07' },
        { usedOrReservedVisitsToday: null }]) assert.equal(evaluate(run, { usage: { ...usage, ...change } }), false);
      for (const change of [{ trkLetoPaid: false }, { trkLetoPiterCovered: false }, { ownedProductId: 'other' }]) {
        assert.equal(evaluate(run, { lk1ProductBinding: { ...binding, ...change } }), false);
      }
      for (const change of [{ priceSource: 'CLIENT' }, { resolutionSource: 'CLIENT' }, { stationId: '' },
        { externalEventTypeId: 'viva:direction:5550:type:839' }]) assert.equal(evaluate(run, { target: { ...target, ...change } }), false);
      for (const pair of ['5280:type:1013', '7610:type:2349', '7291:type:839', '2617:type:839']) {
        const input = { target: { ...target, externalEventTypeId: 'viva:direction:' + pair } };
        assert.deepEqual(evaluate(run, input), evaluate(old, input));
      }
      const other = '94e32355-1c69-462b-9f2a-77f2817cb24c';
      const otherPlan = { lk1ProductBinding: { clientSubscriptionId: 'fixture:other', ownedProductId: other, policyProductId: other } };
      assert.deepEqual(evaluate(run, otherPlan), evaluate(old, otherPlan));
    }
  });
