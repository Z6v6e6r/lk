import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import test from 'node:test';

const require = createRequire(import.meta.url);
const register = require('../../node-red/custom-nodes/residency-c06/residency-lifecycle-node.cjs');

test('C06 owns only its new types and both POST handlers deny before store I/O by default', async t => {
  const keys = ['LK1_SEQUENTIAL_SPLIT_PRICE_FENCE_ENABLED', 'LK_RESIDENCY_LIFECYCLE_SEQUENTIAL_CREATE_ORIGINAL_TARGET',
    'LK_RESIDENCY_LIFECYCLE_SEQUENTIAL_JOIN_ORIGINAL_TARGET'];
  const original = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  keys.forEach(key => { delete process.env[key]; });
  t.after(() => keys.forEach(key => original[key] === undefined ? delete process.env[key] : process.env[key] = original[key]));

  const types = new Map(), nodes = new Map();
  register({ nodes: {
    createNode(node) {
      const events = new EventEmitter();
      node.on = events.on.bind(events);
      node.emit = events.emit.bind(events);
    },
    registerType: (type, ctor) => types.set(type, ctor),
    getNode: id => nodes.get(id),
  } });
  assert.deepEqual([...types.keys()].sort(), [
    'padlhub-residency-c06-store', 'padlhub-residency-create-owner', 'padlhub-residency-join-owner',
  ]);
  const Store = types.get('padlhub-residency-c06-store');
  const store = new Store({});
  store.getRuntime = async () => assert.fail('closed C06 entered its database/provider path');
  nodes.set('fixture-store', store);
  for (const action of ['create', 'join']) {
    const Owner = types.get('padlhub-residency-' + action + '-owner');
    const owner = new Owner({ store: 'fixture-store' });
    const output = await new Promise(resolve => owner.emit('input', {}, resolve));
    assert.equal(output[0], null);
    assert.equal(output[1].statusCode, 404);
    assert.equal(output[1].payload.code, 'RESIDENCY_' + action.toUpperCase() + '_LINK_UNAVAILABLE');
  }
});
