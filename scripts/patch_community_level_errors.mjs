import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildExactGraphContract, sha256 } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';
import { verifyWorkspace } from './verify_nodered_source_origin.mjs';

const tab = 'f7982bef49db88f7';
const response = 'community_level_snapshot_error_response';
const prior = '87134af4af4db15b948a06b70e20e5422515ecfcb6076776e8b3aee1cba422b0';
const launcher = '50537ec3a2b5ad5c415aab4951238fcec7912f7eeef71464b2ba110350d7216a';
const routes = [
  ['ce85576d2b586898', 'post', ''],
  ['42881f438f6f6b6d', 'patch', '/:communityId'],
  ['1f119f88d2645fce', 'post', '/:communityId/join'],
  ['296d9cedfffbf8a1', 'post', '/:communityId/add-member'],
  ['ed3eedec8c7f99a8', 'post', '/join-by-invite'],
  ['8f3fd654b54c2f6d', 'post', '/:communityId/members/manage'],
];
const snapshotId = id => 'cup_level_snapshot_' + id;

export function connectCommunityErrors(flow) {
  const nodes = new Map(flow.map(n => [n.id, n]));
  assert.equal(nodes.size, flow.length);
  assert.ok(!nodes.has(response));
  assert.equal(nodes.get(tab)?.label, 'LK Communities');
  assert.ok(!nodes.get(tab).disabled);
  const changes = new Map();
  for (const [id, method, suffix] of routes) {
    const active = flow.filter(n => n.type === 'http in' && n.method === method
      && n.url === '/lk/communities' + suffix && !n.d && !nodes.get(n.z)?.disabled);
    assert.deepEqual(active.map(n => n.id), [id]);
    const key = snapshotId(id);
    assert.equal(active[0].z, tab);
    assert.deepEqual(active[0].wires, [[key]]);
    const node = nodes.get(key);
    assert.equal(node?.type, 'function');
    assert.ok(!node.d && node.z === tab && node.outputs === 2);
    assert.deepEqual(node.wires, [['community-policy-verified-actor-v1-entry-' + id], []]);
    changes.set(key, { ...node, wires: [node.wires[0], [response]] });
  }
  // Keep the response on this tab. The function provides status, headers and body.
  return [...flow.map(n => changes.get(n.id) ?? n), {
    id: response, type: 'http response', z: tab, name: 'Community level check error',
    statusCode: '', headers: {}, x: 900, y: 3180, wires: [],
  }];
}

function prepare(workspace, selectorPath) {
  const { sourcePath, workspace: root } = verifyWorkspace(workspace);
  const liveBytes = fs.readFileSync(sourcePath);
  assert.equal(sha256(liveBytes), prior, 'Unreviewed flow');
  const candidateBytes = Buffer.from(JSON.stringify(connectCommunityErrors(JSON.parse(liveBytes)), null, 4));
  const contract = buildExactGraphContract({
    liveBytes, candidateBytes, deploymentId: 'lk-community-level-errors-175',
    allowedChanges: routes.map(([id]) => ({ id: snapshotId(id), fields: ['wires'] })),
    allowedAdditionIds: [response],
  });
  const selector = fs.readFileSync(selectorPath, 'utf8');
  assert.equal(sha256(selector), launcher, 'Unreviewed launcher');
  const pin = 'digest === "' + prior + '"';
  assert.equal(selector.split(pin).length, 2);
  assert.ok(!selector.includes(contract.candidateSha256));
  const paired = selector.replace(pin, pin + ' || digest === "' + contract.candidateSha256 + '"');
  const output = join(root, 'release');
  fs.mkdirSync(output, { mode: 0o700 });
  const write = (name, data) => fs.writeFileSync(join(output, name), data, { mode: 0o600, flag: 'wx' });
  write('candidate.flow.json', candidateBytes);
  write('contract.json', JSON.stringify(contract, null, 2) + '\n');
  write('selector.next.cjs', paired);
  console.log(JSON.stringify({ flow: contract.candidateSha256, selector: sha256(paired) }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  prepare(process.argv[2], process.argv[3]);
}
