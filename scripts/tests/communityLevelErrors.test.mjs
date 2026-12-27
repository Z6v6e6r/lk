import assert from 'node:assert/strict';
import test from 'node:test';
import { connectCommunityErrors } from '../patch_community_level_errors.mjs';

const z = 'f7982bef49db88f7';
const paths = [
  ['ce85576d2b586898', 'post', ''],
  ['42881f438f6f6b6d', 'patch', '/:communityId'],
  ['1f119f88d2645fce', 'post', '/:communityId/join'],
  ['296d9cedfffbf8a1', 'post', '/:communityId/add-member'],
  ['ed3eedec8c7f99a8', 'post', '/join-by-invite'],
  ['8f3fd654b54c2f6d', 'post', '/:communityId/members/manage'],
];
function fixture() {
  const flow = [{ id: z, type: 'tab', label: 'LK Communities' },
    { id: 'old', type: 'tab', disabled: true }];
  for (const [id, method, suffix] of paths) {
    const key = 'cup_level_snapshot_' + id;
    const input = { id, type: 'http in', z, method, url: '/lk/communities' + suffix, wires: [[key]] };
    flow.push(input, { ...input, id: 'old_' + id, z: 'old', wires: [[]] },
      { id: key, type: 'function', z, outputs: 2, func: 'return [msg, null];',
        wires: [['community-policy-verified-actor-v1-entry-' + id], []] });
  }
  return flow;
}

test('only six error outputs change, sharing one local response without overriding status or headers', () => {
  const source = fixture();
  const next = connectCommunityErrors(source);
  const response = next.at(-1);
  assert.equal(response.type, 'http response');
  assert.equal(response.z, z);
  assert.equal(response.statusCode, '');
  assert.deepEqual(response.headers, {});
  const expected = fixture();
  for (const node of expected) if (node.type === 'function') node.wires[1] = [response.id];
  assert.deepEqual(next.slice(0, -1), expected);
  assert.deepEqual(source, fixture());
  assert.throws(() => connectCommunityErrors(next));
});

test('rejects duplicate active routes, rewired handlers and disabled checks', () => {
  for (const mutate of [
    f => { f[1].disabled = false; },
    f => { f[2].wires = [['other']]; },
    f => { f[4].wires[0] = ['other']; },
    f => { f[4].wires[1] = ['other']; },
    f => { f[4].d = true; },
    f => { f[4].outputs = 1; },
    f => { f.pop(); },
  ]) {
    const flow = fixture();
    mutate(flow);
    assert.throws(() => connectCommunityErrors(flow));
  }
});
