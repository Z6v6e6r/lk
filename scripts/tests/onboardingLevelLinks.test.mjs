import test from 'node:test';
import assert from 'node:assert/strict';
import { restoreOnboardingLinks } from '../patch_onboarding_level_links.mjs';

const onboarding = '663132fb1de44b8d', levels = '4b91e2a2413688db';
const route = 'ad36d8dd848c89dd', validate = 'c831f19741603796';
const source = [
  { id: onboarding, type: 'tab' }, { id: levels, type: 'tab' },
  { id: route, type: 'http in', method: 'post', url: '/lk/onboarding/level', z: onboarding, wires: [[]] },
  { id: 'cup_level_initial', type: 'function', z: levels, wires: [['cup_level_prepare']] },
  { id: 'cup_level_authorize', type: 'function', z: levels, wires: [['cup_level_dispatch'], ['cup_level_response'], []] },
  { id: validate, type: 'function', z: onboarding, wires: [['token'], ['response']] },
];

test('editor-safe onboarding and authorized tournament mirror preserve all other outputs', () => {
  const before = structuredClone(source);
  const next = restoreOnboardingLinks(source);
  assert.deepEqual(source, before);
  assert.equal(next.length, source.length + 4);
  const get = id => next.find(node => node.id === id);
  for (const [id, port, target] of [[route, 0, 'cup_level_initial'], ['cup_level_authorize', 2, validate]]) {
    const start = get(id);
    const out = get(start.wires[port][0]);
    const input = get(out.links[0]);
    assert.deepEqual(start.wires[port], [out.id]);
    assert.deepEqual([out.type, out.mode, out.z, out.links, out.wires], ['link out', 'link', start.z, [input.id], []]);
    assert.deepEqual([input.type, input.z, input.links, input.wires], ['link in', get(target).z, [out.id], [[target]]]);
    start.wires[port] = [];
  }
  assert.deepEqual(next.slice(0, source.length), before);
});

test('rejects occupied ports, drifted role checks, disabled nodes and repeated application', () => {
  for (const change of [
    f => f[2].wires[0].push('foreign'), f => f[4].wires[2].push('foreign'),
    f => f[4].wires.reverse(), f => f[4].d = true, f => f[1].disabled = true,
    f => f[2].url = '/other', f => f[3].z = onboarding,
    f => f.push({ id: 'lk_onboarding_cup_in' }), f => f.push(f[4]),
  ]) {
    const flow = structuredClone(source);
    change(flow);
    assert.throws(() => restoreOnboardingLinks(flow));
  }
  assert.throws(() => restoreOnboardingLinks(restoreOnboardingLinks(source)));
});
