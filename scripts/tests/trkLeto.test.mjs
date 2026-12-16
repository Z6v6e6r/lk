import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { included, transition, product, studio, prepare, evaluators, booking } from '../prepare_trk_leto.mjs';

const reference = '94e32355-1c69-462b-9f2a-77f2817cb24c';
const numbers = { maxActiveBookings: 8, freeGameMinutesPerDay: 60, gameOverageDiscountPercent: 30,
  groupTrainingDiscountPercent: 50, tournamentDiscountPercent: 50 };
const prior = { formatVersion: 1, rules: [
  { productId: reference, planKey: 'friendship', enforceFrom: '2026-09-01', ...numbers },
] };
const binding = { ownedProductId: product, policyProductId: product, trkLetoPaid: true, clientSubscriptionId: 'fixture:owned' };
function target(direction, type, category, stationId = studio) {
  return { category, stationId, resolutionSource: 'SERVER', externalEventTypeId: 'viva:direction:' + direction + ':type:' + type,
    durationMinutes: 60, startsAt: '2026-12-20T08:00:00Z', basePriceMinor: 100000, currency: 'RUB', priceSource: 'VIVA_EXISTING_TARIFF' };
}

test('TRK Leto transition preserves prior, accepts cold and warm starts, refuses drift', () => {
  const { initialize, desired } = transition(prior);
  assert.deepEqual(desired.rules.slice(0, -1), prior.rules);
  assert.throws(() => transition(desired));
  const run = new Function('global', initialize);
  for (const current of [null, prior, desired]) {
    const store = new Map([['subscriptions_lk1_plan_rules', structuredClone(current)]]);
    run(store);
    assert.deepEqual(store.get('subscriptions_lk1_plan_rules'), desired);
  }
  assert.throws(() => run(new Map([['subscriptions_lk1_plan_rules', { formatVersion: 1, rules: [] }]])));
});

test('TRK Leto paid ownership, exclusive pairs, shared directions and studio are independent', () => {
  const check = (t, b = binding) => included(b, t, product, studio);
  for (const t of [target(7608, 1613, 'GAME'), target(7608, 2349, 'GAME'), target(7609, 2349, 'GROUP_TRAINING'),
    target(7610, 2349, 'TOURNAMENT')]) {
    assert(check(t));
    assert(!check(t, { ...binding, trkLetoPaid: false }));
    assert(!check(t, { ...binding, policyProductId: reference, ownedProductId: reference }));
    assert(!check(t, { ...binding, ownedProductId: reference }));
    assert(!check({ ...t, stationId: 'other' }));
    assert(!check({ ...t, resolutionSource: 'CLIENT' }));
  }
  for (const t of [target(4588, 1613, 'GAME', 'other'), target(7291, 839, 'TOURNAMENT', 'other')]) assert(check(t));
  for (const t of [target(6975, 2349, 'GAME'), target(6977, 2349, 'TOURNAMENT'), target(7608, 839, 'GAME'),
    target(7610, 2349, 'GAME')]) assert(!check(t));
});

test('TRK Leto private preimage verifies all three evaluators and both closed booking routers',
  { skip: !process.env.TRK_LETO_SOURCE }, () => {
    const raw = fs.readFileSync(process.env.TRK_LETO_SOURCE);
    const hash = process.env.TRK_LETO_SHA;
    assert.throws(() => prepare(raw, '0'.repeat(64)));
    const { candidateBytes } = prepare(raw, hash);
    const nodes = new Map(JSON.parse(candidateBytes).map(n => [n.id, n]));
    for (const id of booking) {
      const row = nodes.get(id);
      const rules = JSON.parse(row.initialize.split('const lk1DesiredPlanRules = ')[1].split(';')[0]).rules;
      assert.equal(rules.length, 14);
      assert.equal(rules.at(-1).productId, product);
      assert(row.func.includes('if (productId === "' + product + '" || extraProductIds.includes'));
      assert(!row.func.includes('trkLetoPaid: true'));
      assert.match(row.func, /return prepareFailedUpdate\(ctx, 409, "Запись по корпоративной подписке пока закрыта/);
      assert.match(row.func, /return finishError\(ctx, 409, "Запись по корпоративной подписке пока закрыта/);
    }
    const preview = nodes.get('lk_subscription_price_preview_20260908_router').func;
    const metadata = preview.slice(preview.indexOf('    if (row.productId.toLowerCase() === "' + product),
      preview.indexOf('    const configured = previewRule([{ ...ctx.subscriptions[id]'));
    assert(metadata.includes('ctx.instanceErrors[id]'));
    const filter = new Function('rows', 'exercise', 'previewDirectionId', 'canonical',
      `const ctx = { exercise, instanceErrors: {} }, retained = [];
       for (const [id, row] of rows.entries()) { ${metadata} retained.push(id); }
       return retained;`);
    const rows = [{ productId: product }, { productId: reference }];
    assert.deepEqual(filter(rows, null), [1]);
    assert.deepEqual(filter(rows, {}, () => 7610), []);
    const hold = preview.indexOf('if (productId.toLowerCase() === "' + product);
    assert(hold > 0 && hold < preview.indexOf('if (productId.toLowerCase()===RESIDENCY_PRODUCT_ID)'));
    for (const id of evaluators) {
      const evaluate = new Function('msg', 'node', 'global', 'env', nodes.get(id).func);
      function run(t, usage = {}, b = binding) {
        const input = { evaluatedAt: '2026-12-16T08:00:00Z', lk1Policy: numbers, lk1ProductBinding: b, target: t,
          action: { GAME: 'JOIN_GAME', TOURNAMENT: 'BOOK_TOURNAMENT', GROUP_TRAINING: 'BOOK_GROUP_TRAINING' }[t.category],
          usage: { dailyBucketLocalDate: '2026-12-20', activeServiceScope: 'SUBSCRIPTION_BENEFIT_ONLY', activeServices: 0,
            usedOrReservedVisitsToday: 0, usedOrReservedFreeMinutesToday: 0, subscriptionVisitsLeft: 30, ...usage } };
        const msg = { _managedSubscriptionPolicyInput: input };
        evaluate(msg, {}, new Map(), new Map());
        const d = msg._managedSubscriptionPolicyDecision;
        return d.eligible ? [d.benefit.finalPriceMinor, d.subscriptionVisitCount] : false;
      }
      const game = target(7608, 2349, 'GAME');
      const tournament = target(7610, 2349, 'TOURNAMENT');
      assert.deepEqual(run(game), [0, 1]);
      assert.deepEqual(run(game, { activeServices: 8 }), [70000, 0]);
      assert.deepEqual(run(target(7609, 2349, 'GROUP_TRAINING')), [50000, 0]);
      assert.deepEqual(run(tournament), [0, 1]);
      assert.equal(run(tournament, { usedOrReservedVisitsToday: 1 }), false);
      assert.equal(run(tournament, { subscriptionVisitsLeft: 0 }), false);
      assert.equal(run(tournament, { activeServices: 8 }), false);
      assert.equal(run(game, {}, { ...binding, trkLetoPaid: undefined }), false);
      const other = { ...binding, policyProductId: reference, ownedProductId: reference };
      assert.equal(run(tournament, {}, other), false);
      assert.deepEqual(run(target(6977, 2349, 'TOURNAMENT', 'other'), {}, other), [0, 1]);
    }
  });
