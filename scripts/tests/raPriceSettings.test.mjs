import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { prepareRaPriceSettings } from '../prepare_ra_price_settings.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const source = Buffer.from('module.exports = {\n    /* Example\n     *    functionGlobalContext: {\n     */\n    functionGlobalContext: {\n        other: 42,\n    },\n};\n');
const priceKey = 'summer_subscription_ra_product_cost_minor';
const { candidate, sha256 } = prepareRaPriceSettings(source, digest(source));

test('only the monthly RA context key changes, with an exact inverse', () => {
  assert.equal(sha256, digest(candidate));
  assert.equal(candidate.toString().replace('        ' + priceKey + ': 2680000,\n', ''), source.toString());
  assert.throws(() => prepareRaPriceSettings(source, sha256), /DRIFT/);
  const spread = Buffer.from(source.toString().replace('other: 42', '...other'));
  for (const invalid of [candidate, spread, Buffer.from('module.exports = {}'), Buffer.concat([source, source])]) {
    assert.throws(() => prepareRaPriceSettings(invalid, digest(invalid)), /CONFLICT/);
  }
  const broken = Buffer.concat([source, Buffer.from('(')]);
  assert.throws(() => prepareRaPriceSettings(broken, digest(broken)), /INVALID/);
});

test('catalogue, individual status, refresh and new RA purchase agree, leaving Academy unchanged', () => {
  const { functionGlobalContext: values } = runInNewContext(candidate.toString(), { module: {} });
  const globals = { get: key => values[key] };
  function run(step, msg) {
    const fn = readFileSync(new URL('../nodered_games_nodes/fn_tournament_subscription_' + step + '.js', import.meta.url), 'utf8');
    return new Function('msg', 'global', 'env', fn)(msg, globals, { get: () => undefined });
  }
  for (const query of [{}, { counterKey: 'ra' }]) {
    const [prepared] = run('status_prepare', { req: { query } });
    const [result] = run('status_response', { ...prepared, payload: [] });
    const plans = result.payload.plans;
    const ra = plans.find(p => p.counterKey === 'ra');
    assert.equal(ra.priceMinor, 2680000);
    if (query.counterKey) assert.equal(result.payload.priceMinor, ra.priceMinor);
    else assert.equal(plans.find(p => p.counterKey === 'academy').priceMinor, 2380000);
  }
  const refresh = run('counter_refresh_prepare', {})._summerSubscriptionCtx.counters;
  assert.equal(refresh.find(p => p.counterKey === 'ra').productCostMinor, 2680000);
  const [prepared] = run('purchase_prepare', {
    payload: { counterKey: 'ra', clientPhone: '7' + '0'.repeat(10) }, req: { query: {} },
  });
  assert.equal(prepared._summerSubscriptionCtx.productCostMinor, 2680000);
  assert.equal(prepared._summerSubscriptionCtx.productId, 'b91e14d1-fe6e-4d0b-be39-3e45ad86b759');
});
