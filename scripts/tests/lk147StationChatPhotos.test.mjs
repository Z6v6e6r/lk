import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import test from 'node:test';
import { buildLk147StationChatPhotos } from '../lib/lk147StationChatPhotos.mjs';

const snapshot = process.env.LK147_STATION_PHOTO_PRIVATE_SNAPSHOT;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const build = bytes => buildLk147StationChatPhotos(bytes, { expectedFlowSha256: sha(bytes) });
const privateTest = (name, fn) => test(name, { skip: !snapshot && 'requires a private, exact 147 preimage' }, fn);
const load = () => JSON.parse(fs.readFileSync(snapshot));

test('147 composer verifies the byte digest before reading the full graph', () => {
  assert.throws(() => buildLk147StationChatPhotos('[]', { expectedFlowSha256: '0'.repeat(64) }), /LK147_PREIMAGE_DRIFT/);
});

privateTest('147 composer preserves live CUP bridges, ignores other tenants and closes the dormant writer', () => {
  const original = load();
  const {flow, changedIds, addedIds} = build(JSON.stringify(original));
  const ids = new Set([...changedIds, ...addedIds]);
  assert.equal(flow.length, original.length + 51);
  assert.equal(changedIds.length, 7);
  assert.deepEqual(flow.slice(0,original.length).map(node=>node.id), original.map(node=>node.id));
  for (let i=0; i<original.length; i++) {
    if (!ids.has(original[i].id)) assert.ok(isDeepStrictEqual(flow[i],original[i]), 'unexpected unscoped change');
  }
  const before = original.find(n=>n.id==='66930ded7a2eb836');
  const after = flow.find(n=>n.id===before.id);
  assert.deepEqual(after,{...before,d:true});
  assert.deepEqual(flow.filter(n=>n.type==='http in'&&n.url.includes('/message-photos')).map(n=>n.method), ['post','get']);
});

privateTest('147 composer rejects an alternate sender to the dormant Autojoin chain', () => {
  const source = load();
  source.find(n=>n.id==='e656cff36a8cd210').wires[3].push('66930ded7a2eb836');
  assert.throws(() => build(JSON.stringify(source)), /LK147_AUTOJOIN_ALTERNATE_INGRESS/);
});

privateTest('147 composer rejects a changed Autojoin prepare port and a competing HTTP route', () => {
  const source = load();
  const prepare = source.find(n=>n.id==='9756d9125563753f');
  prepare.wires.reverse();
  assert.throws(() => build(JSON.stringify(source)), /LK147_AUTOJOIN_DEFERRAL_DRIFT/);
  prepare.wires.reverse();
  source.push({id:'synthetic-photo-route-conflict',z:prepare.z,type:'http in',method:'post',
    url:'/lk/communities/:id/message-photos',wires:[[]]});
  assert.throws(() => build(JSON.stringify(source)), /MESSAGE_CONTRACT_ROUTE_COLLISION/);
});
