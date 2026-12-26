import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { buildExactGraphContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

const onboarding = '663132fb1de44b8d';
const levels = '4b91e2a2413688db';
const entry = 'ad36d8dd848c89dd';
const validate = 'c831f19741603796';
const sourceSha = '00c71f044d576f7b75b3cdbdc3d9b9c9df76f15228a1de235b0024e9453c9923';

// Direct cross-tab wires disappear on editor export. Only the links array crosses tabs.
function bridge(key, name, from, to, target, x, y, tx, ty) {
  const outId = key + '_out';
  const inId = key + '_in';
  return [
    { id: outId, type: 'link out', z: from, name, mode: 'link', links: [inId], x, y, wires: [] },
    { id: inId, type: 'link in', z: to, name, links: [outId], x: tx, y: ty, wires: [[target]] },
  ];
}

const request = bridge('lk_onboarding_cup', 'Onboarding → CUP', onboarding, levels,
  'cup_level_initial', 365, 140, 275, 3040);
const mirror = bridge('lk_onboarding_fpr', 'Authorized FPR → Viva', levels, onboarding,
  validate, 775, 3180, 365, 260);
const additions = [...request, ...mirror];

export function restoreOnboardingLinks(flow) {
  const nodes = new Map(flow.map(node => [node.id, node]));
  assert.equal(nodes.size, flow.length, 'Duplicate node');
  for (const id of [onboarding, levels]) {
    assert.equal(nodes.get(id)?.type, 'tab');
    assert.ok(!nodes.get(id).disabled);
  }
  for (const node of additions) assert.ok(!nodes.has(node.id), 'Link already present');
  const route = nodes.get(entry);
  assert.equal(route?.method, 'post');
  assert.equal(route.url, '/lk/onboarding/level');
  assert.deepEqual(route.wires, [[]]);
  const auth = nodes.get('cup_level_authorize');
  assert.deepEqual(auth?.wires, [['cup_level_dispatch'], ['cup_level_response'], []]);
  for (const [id, tab] of [[entry, onboarding], [validate, onboarding],
    ['cup_level_initial', levels], ['cup_level_authorize', levels]]) {
    const node = nodes.get(id);
    assert.equal(node?.z, tab);
    assert.equal(node.type, id === entry ? 'http in' : 'function');
    assert.ok(!node.d);
  }
  return flow.map(node => {
    if (node === route) return { ...node, wires: [[request[0].id]] };
    if (node === auth) return { ...node, wires: [...node.wires.slice(0, 2), [mirror[0].id]] };
    return node;
  }).concat(structuredClone(additions));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , source, output, contractPath] = process.argv;
  const liveBytes = readFileSync(source);
  assert.equal(createHash('sha256').update(liveBytes).digest('hex'), sourceSha, 'Unreviewed source');
  const candidateBytes = Buffer.from(JSON.stringify(restoreOnboardingLinks(JSON.parse(liveBytes)), null, 4));
  const contract = buildExactGraphContract({
    liveBytes, candidateBytes, deploymentId: 'lk-onboarding-links-172',
    allowedChanges: [entry, 'cup_level_authorize'].map(id => ({ id, fields: ['wires'] })),
    allowedAdditionIds: additions.map(node => node.id),
  });
  const options = { flag: 'wx', mode: 0o600 };
  writeFileSync(output, candidateBytes, options);
  writeFileSync(contractPath, JSON.stringify(contract, null, 2) + '\n', options);
  console.log(contract.candidateSha256);
}
