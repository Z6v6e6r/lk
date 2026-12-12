import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { bindGroupTrainingWorker, groupTrainingGuard, prepareGroupTrainingProfiles }
  from '../lk1_unpaid_cancel_service/group_training_147.mjs';
import { composeGroupTrainingReadback, routerId } from '../patch_nodered_group_training_readback.mjs';

const read = file => fs.readFileSync(new URL(file, import.meta.url), 'utf8');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const file = 'lib/lk1LiveGatewayGuard.mjs';
const reference = JSON.parse(read('../lk1_unpaid_cancel_service/deployed_147/reference.json'));
const oldFlow = '250d63a1337b7c155c277cad6580f8c57527473c4fb47ad1201ea35cbb79f494';
const oldGateway = '5aac02758bff01087d634e0126604e17670d143f0dfe7f0cd6fb549542fc434c';
const installed = Buffer.from(read('../' + file)
  .replace(/(LK1_UNPAID_FLOW_SHA256 = ')[a-f0-9]{64}/, '$1' + oldFlow)
  .replace(/(LK1_UNPAID_GATEWAY_SHA256 = ')[a-f0-9]{64}/, '$1' + oldGateway));

test('group training changes only the two installed worker pins and rejects other input', () => {
  assert.equal(sha(installed), reference.files[file]);
  const payload = new Map([[file, installed]]);
  const files = { ...reference.files };
  bindGroupTrainingWorker(payload, files);
  assert.deepEqual(Object.keys(files).filter(name => files[name] !== reference.files[name]), [file]);
  const next = payload.get(file);
  assert.equal(sha(next), files[file]);
  assert.equal(next.toString().replace(/(LK1_UNPAID_FLOW_SHA256 = ')[a-f0-9]{64}/, '$1' + oldFlow)
    .replace(/(LK1_UNPAID_GATEWAY_SHA256 = ')[a-f0-9]{64}/, '$1' + oldGateway), installed.toString());
  for (const bad of [next, Buffer.from(read('../' + file)), Buffer.concat([installed, Buffer.from(' ')])]) {
    assert.throws(() => groupTrainingGuard(bad), /GUARD_PREIMAGE/);
  }
  assert.throws(() => prepareGroupTrainingProfiles(Buffer.from('foreign'), Buffer.from('[]')), /SELECTOR_PREIMAGE/);
});

const live = process.env.LK_GROUP_TRAINING_READBACK_FLOW;
const launcher = process.env.LK_GROUP_TRAINING_SELECTOR;
test('native training graph, worker and rollback launcher have the same exact scope', {
  skip: !(live && launcher) && 'Requires the two private 147 preimages',
}, () => {
  const selector = fs.readFileSync(launcher);
  const { candidateBytes } = composeGroupTrainingReadback(fs.readFileSync(live));
  const graph = JSON.parse(candidateBytes);
  const nextFlow = sha(JSON.stringify(graph, null, 4));
  const nextGateway = sha(graph.find(row => row.id === routerId).func);
  assert.notEqual(nextFlow, sha(candidateBytes));
  assert.ok(groupTrainingGuard(installed).equals(Buffer.from(installed.toString()
    .replace(oldFlow, nextFlow).replace(oldGateway, nextGateway))));
  const { forward, rollback } = prepareGroupTrainingProfiles(selector, candidateBytes);
  for (const [source, expected] of [[forward, true], [rollback, false]]) {
    new Function(source.toString());
    assert.ok(source.includes('digest === "' + oldFlow + '"'));
    assert.equal(source.includes('digest === "' + nextFlow + '"'), expected);
    assert.ok(!source.includes(', "' + oldFlow + '"'));
  }
  assert.ok(Buffer.from(forward.toString().replace(' || digest === "' + nextFlow + '"', '')).equals(rollback));
  assert.throws(() => prepareGroupTrainingProfiles(forward, candidateBytes), /SELECTOR_PREIMAGE/);
  graph[0].name = 'drift';
  assert.throws(() => prepareGroupTrainingProfiles(selector, JSON.stringify(graph)), /NATIVE_GRAPH_DRIFT/);
});
