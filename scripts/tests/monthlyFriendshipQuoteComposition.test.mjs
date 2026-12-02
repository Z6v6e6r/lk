import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { composeMonthlyFriendshipQuote } from '../compose_monthly_friendship_quote.mjs';
import { monthlyApiIds as ids } from '../compose_monthly_friendship_api.mjs';
import { monthlyFriendshipIds } from '../compose_monthly_friendship_custody.mjs';
import { monthlyFriendshipApi as api } from '../lib/monthlyFriendshipApi.mjs';
import { harness, message, bodyFor, uid } from './helpers/monthlyFriendshipApiHarness.mjs';

const prepareId = '91dded2dc8cfebe4';
const quotaFindId = 'be55f3f05435dd13';
const limitId = monthlyFriendshipIds.purchase_limit;

function fixture() {
  const z = 'fixture-subscriptions';
  const baseSource = name => readFileSync(new URL(
    '../nodered_games_nodes/fn_tournament_subscription_' + name + '.js', import.meta.url,
  ), 'utf8');
  return [
    { id: z, type: 'tab', label: 'Synthetic subscriptions' },
    { id: prepareId, type: 'function', z, func: baseSource('purchase_prepare'), wires: [[quotaFindId]] },
    { id: quotaFindId, type: 'mongodb4', z, clientNode: 'fixture-mongo', mode: 'collection',
      collection: 'lk_tournament_subscription_sales', operation: 'find', output: 'toArray',
      handleDocId: false, wires: [[limitId]] },
    { id: limitId, type: 'function', z, func: baseSource('purchase_limit'), wires: [[]] },
    { id: 'fixture-mongo', type: 'mongodb4-client' },
    { id: 'fixture-annual', type: 'http in', z, url: '/legacy/annual', method: 'post', wires: [[]] },
  ];
}

const bytes = flow => Buffer.from(JSON.stringify(flow));
const digest = value => createHash('sha256').update(value).digest('hex');
const binding = source => ({ sourceSha256: digest(source), reviewId: 'monthly-quote-fixture' });
const compose = (source = bytes(fixture())) => composeMonthlyFriendshipQuote(source, binding(source));

test('quote delta adds only POST quote, one bounded Mongo find and a GET transport', () => {
  const baseline = fixture();
  const { candidateBytes, contract } = compose(bytes(baseline));
  const graph = JSON.parse(candidateBytes);
  assert.deepEqual(graph.slice(0, baseline.length), baseline);
  assert.deepEqual(contract.allowedAdditions.map(n => n.id).sort(),
    [ids.quote, ids.router, ids.find, ids.http, ids.response, ids.catch].sort());
  assert.deepEqual(contract.allowedChanges, []);
  const added = graph.slice(baseline.length);
  assert.deepEqual(added.filter(n => n.type === 'http in').map(n => [n.method, n.url]),
    [['post', api.prefix + 'quote']]);
  assert.deepEqual(added.find(n => n.id === ids.router).wires,
    [[ids.find], [], [], [ids.response], [ids.http]]);
  const read = added.find(n => n.id === ids.find);
  assert.deepEqual([read.operation, read.clientNode, read.maxTimeMS], ['find', 'fixture-mongo', '5000']);
  assert.equal(added.find(n => n.id === ids.http).method, 'GET');
  assert.equal(added.find(n => n.id === ids.router).func.includes('function monthlyPrivateAtomic'), false);
});

test('refuses unpinned bytes, wrong quota/storage topology and any monthly route collision', () => {
  const source = bytes(fixture());
  assert.throws(() => composeMonthlyFriendshipQuote(Buffer.concat([source, Buffer.from('\n')]), binding(source)),
    /MONTHLY_QUOTE_BASELINE_DRIFT/);
  const cases = [
    [flow => { flow[1].func += ' '; }, /QUOTA_PREIMAGE_DRIFT/],
    [flow => { flow[2].wires = [[]]; }, /QUOTA_PREIMAGE_DRIFT/],
    [flow => { flow[2].operation = 'updateOne'; }, /STORAGE_PREIMAGE_DRIFT/],
    [flow => { flow[2].clientNode = 'foreign'; }, /STORAGE_PREIMAGE_DRIFT/],
    [flow => { flow[5].url = api.prefix.toUpperCase() + 'purchase'; }, /ROUTE_COLLISION/],
    [flow => { flow[5].wires = [[ids.reconcile]]; }, /ROUTE_COLLISION/],
  ];
  for (const [change, error] of cases) {
    const flow = fixture();
    change(flow);
    assert.throws(() => compose(bytes(flow)), error);
  }
});

const quoteHarness = options => harness({
  ...options,
  functionSource: JSON.parse(compose().candidateBytes).find(n => n.id === ids.router).func,
});

test('composed quote runs actor and product GET plus quota read, with no writes', () => {
  const h = quoteHarness();
  const quote = h.advance(message('quote')).msg;
  assert.equal(quote.statusCode, 200);
  assert.equal(quote.payload.offerId, api.offerId);
  assert.equal(quote.payload.amountMinor, 980000);
  assert.ok(api.digest(quote.payload.revision));
  assert.deepEqual(h.requests.map(r => r.method), ['GET', 'GET']);
  assert.deepEqual(h.writes, []);
  assert.equal(quote.req.headers['x-subscription-actor-token'], undefined);
  assert.equal(quote.req.headers['x-subscription-actor-delegation'], undefined);
});

test('composed quote rejects purchase, recovery, foreign actor and missing custody without effects', () => {
  const h = quoteHarness();
  for (const mode of ['purchase', 'read', 'reconcile']) {
    const body = bodyFor(mode, { revision: api.hash('fixture'), amountMinor: 980000 });
    assert.equal(h.advance(message(mode, body)).msg.statusCode, 400);
  }
  assert.equal(h.advance(message('quote', bodyFor('quote'), { claims: { tenant_id: uid(99) } })).msg.statusCode, 401);
  h.settings.LK_MONTHLY_FRIENDSHIP_API_ENABLED = 'false';
  assert.equal(h.advance(message('quote')).msg.statusCode, 503);
  assert.deepEqual(h.requests, []);
  assert.deepEqual(h.writes, []);

  const noBinding = quoteHarness({ globals: { monthly_friendship_custody_binding: null } });
  assert.equal(noBinding.advance(message('quote')).msg.statusCode, 503);
  assert.deepEqual(noBinding.requests.map(r => r.method), ['GET']);
  assert.deepEqual(noBinding.writes, []);
});
