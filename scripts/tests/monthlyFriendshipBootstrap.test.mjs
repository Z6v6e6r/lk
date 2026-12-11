import test from 'node:test';
import assert from 'node:assert/strict';
import { monthlyOwnerInitializer, planMonthlyBootstrap } from '../lib/monthlyFriendshipBootstrap.mjs';

const inventoryId = 'ab_leto_20260910_epoch_friendship';
const at = '2026-12-11T00:00:00.000Z';
const binding = { version: 1, enabled: false, tenantId: 'fixture/A', owner: 'fixture-owner',
  inventoryId, writer: 'piter_atomic_router_20260903', productId: 'b2e6a9d4-53b5-4f79-87ec-3fb076381e9b',
  costMinor: 980000, ledgerId: 'monthly-friendship:fixture%2FA:' + inventoryId };
test('monthly bootstrap requires an exact disabled assignment and never adopts historical operations', () => {
  const legacy = ['PAID','PAYMENT_PENDING','PROVIDER_UNKNOWN','FAILED'].map(status => ({ inventoryId, status }));
  const before = structuredClone(legacy);
  const plan = planMonthlyBootstrap(binding, legacy, at);
  assert.equal(plan.action, 'INSERT_ONLY');
  assert.equal(plan.document._id, binding.ledgerId);
  assert.deepEqual(plan.document.operations, []);
  assert.deepEqual(legacy, before);
  const rows = [...legacy,plan.document];
  assert.equal(planMonthlyBootstrap(binding,rows,at).action,'EXISTING');
  for (const patch of [{enabled:true},{owner:''},{tenantId:''},{tenantId:'other'},{writer:'other'},
    {ledgerId:'other'},{costMinor:1},{inventoryId:'annual'},{productId:'other'}])
    assert.throws(() => planMonthlyBootstrap({...binding,...patch},legacy,at), /MONTHLY_/);
  for (const bad of [[...rows,plan.document],[{inventoryId,monthlyCustody:{}}],[{inventoryId,tenant_id:'other'}],
    [{...plan.document,revision:-1}]]) assert.throws(() => planMonthlyBootstrap(binding,bad,at), /MONTHLY_/);
});

test('one server initializer retains a disabled reader on binding loss and rejects a different writer', () => {
  const init = new Function('env','global',monthlyOwnerInitializer());
  const context = new Map(), key = 'monthly_friendship_custody_binding';
  const start = value => init({get:k=>k==='LK1_MONTHLY_FRIENDSHIP_BINDING'?JSON.stringify(value):undefined},context);
  start(undefined); assert.equal(context.has(key),false);
  start(binding); assert.deepEqual(context.get(key),binding);
  start({...binding,enabled:true}); assert.equal(context.get(key).enabled,true);
  start({...binding,owner:'foreign',enabled:true}); assert.deepEqual(context.get(key),binding);
  start(undefined); assert.deepEqual(context.get(key),binding);
  start({...binding,ledgerId:'other',enabled:true}); assert.deepEqual(context.get(key),binding);
});
