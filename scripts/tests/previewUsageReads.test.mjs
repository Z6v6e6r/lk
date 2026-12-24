import { RESIDENCY_PRODUCT_ID } from '../lib/residencyBookingContext.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { withPreviewUsageShortcut, preparePreviewUsageCandidate, previewRouterId } from '../lib/previewUsageReads.mjs';
import { composePreviewUsageRelease } from '../prepare_preview_usage_release.mjs';

const original = fs.readFileSync('scripts/nodered_subscription_price_preview_nodes/router.js', 'utf8');
const candidate = withPreviewUsageShortcut(original);
const canonical = { identityMoneyOwned() {}, isObj: value => !!value && typeof value === 'object' };
const globals = { get: key => key.endsWith('expires_at') ? Date.now() + 60000 : 'fixture' };
const catalog = productId => ({ _id: JSON.stringify(['product','fixture',productId]), productId, kind:'product', tenantKey:'fixture', name:'fixture' });
function run(ctx, source = candidate, payload = [catalog('regular')]) {
  const msg = { payload, _subscriptionPricePreview: ctx };
  const out = new Function('msg', 'canonical', 'global', 'node', source)(msg, canonical, globals, {});
  return { step: ctx.step, url: msg.url, output: out.findIndex(Boolean), error: ctx.error };
}
const event = (extra = {}) => ({ step:'catalog', startedAt:Date.now(), target:{}, requestedIds:['a'],
  eventCategory:'GROUP_TRAINING', exerciseId:'exercise', exercise:{ direction:{ id:3935 } },
  tenantKey:'fixture', metadata:{a:{productId:"regular"}}, rules:{ a:{ matched:false } }, ...extra });
const game = extra => event({ eventCategory:null, existingGame:true, subscriptions:{ a:{ visitsLeft:0 } }, ...extra });

test('batch without any usage-based benefit goes straight to the same verified tariff', () => {
  for (const ctx of [event(), event({ rules:{ a:{ matched:true, legacy:true } } }),game()]) {
    const expected = run({ ...ctx, step:'operations' }, original);
    assert.equal(run({ ...ctx },original).step, 'activeBookings');
    assert.deepEqual(run(ctx), expected);
    assert.equal(ctx.previewUsageSkipped, true);
    assert.equal(ctx.operations, undefined);
    assert.equal(ctx.bookings, undefined);
  }
});
test('mixed, managed, missing rules, special events and create still require bookings', () => {
  for (const ctx of [
    event({ requestedIds:['a','b'],metadata:{a:{productId:'regular'},b:{productId:'regular'}},rules:{a:{matched:false},b:{matched:true}} }),
    event({metadata:{}}),event({rules:{}}),event({target:{expertTraining:true}}),event({exercise:{directionId:6233}}),
    event({eventCategory:'TOURNAMENT'}),event({exercise:{}}),game({existingGame:false}),
    game({subscriptions:{a:{visitsLeft:1}}}),game({subscriptions:{a:{visitsLeft:'0'}}}),
  ]) {
    assert.equal(run(ctx).step,'activeBookings');
    assert.equal(ctx.previewUsageSkipped, undefined);
  }
});
test('catalog errors still fail closed and the normal operation lookup is retained', () => {
  const ctx=event({metadata:{ a:{productId:'missing'} }});
  assert.equal(run(ctx).error, 'SUBSCRIPTION_PRODUCT_CATALOG_UNAVAILABLE');
  const normal=event({step:'operations'});
  assert.deepEqual(run(normal,candidate,[{tag:'fixture'}]),run(event({step:'operations'}),original));
  assert.deepEqual(normal.operations,[{tag:'fixture'}]);
});
test('refuse unknown generation, repeat application or inconsistent stage inputs', () => {
  assert.throws(()=>withPreviewUsageShortcut(candidate),/Already applied/);
  assert.throws(()=>preparePreviewUsageCandidate([{id:previewRouterId,type:'function',func:original+' '}]),/reviewed/);
  assert.throws(()=>composePreviewUsageRelease(Buffer.from('[]'),{}),/source changed/);
});

test('Residency never skips booking verification even with zero visits', () => {
  for (const productId of [RESIDENCY_PRODUCT_ID, RESIDENCY_PRODUCT_ID.toUpperCase()]) {
    const metadata = { a:{ productId } };
    for (const ctx of [event({metadata}),game({metadata})]) {
      assert.equal(run(ctx,candidate,[catalog(productId)]).step,'activeBookings');
      assert.equal(ctx.previewUsageSkipped,undefined);
    }
  }
});

test('second rule resolution cannot grant a managed discount after shortcut', () => {
  const evaluate = (ctx, matched) => {
    const helpers = { ...canonical, normalizeId:String, identityOwned:(_,items)=>items,
      collectSubscriptionPurchaseDateEvidence:()=>({dates:[]}),
      resolveLk1Rule:()=>({matched,rule:{productId:'regular'}}),
      preflightAvailability:{resolveSplitSubscriptionLifecycle:()=> 'AVAILABLE'} };
    Object.assign(ctx, {step:'next',previewUsageSkipped:true,pending:['a'],quotes:[],catalog:{regular:'fixture'},
      basePriceMinor:150000, target:{startsAt:'2099-12-11T10:00:00+03:00',durationMinutes:60}});
    new Function('msg','canonical','global','node',candidate)({_subscriptionPricePreview:ctx},helpers,globals,{});
    return ctx;
  };
  const training = () => event({subscriptions:{a:{status:'ACTIVE'}}});
  assert.equal(evaluate(training(),true).error,'LK1_ALLOWANCE_READ_FAILED');
  const normal = evaluate(training(),false);
  assert.equal(normal.quotes[0].amountMinor,normal.basePriceMinor);
  assert.equal(normal.quotes[0].discountPercent,0);
  const exhausted = evaluate(game(),false);
  assert.equal(exhausted.quotes[0].reasonCode,'SUBSCRIPTION_VISITS_EXHAUSTED');
  assert.equal(exhausted.quotes[0].amountMinor,null);
});
