import { splitCreateResultFunctionSource, SPLIT_CREATE_RESULT_IDS } from './lib/splitCreateResultFlow.mjs';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { combinedParents, composeLevelTrainingSignedOwner } from './compose_level_training_signed_owner.mjs';
import { cupTrainingPath, managedTrainingPath, managedTrainingVerifier, managedTrainingRouter, managedTrainingPrepare } from './lib/levelManagedTrainingSource.mjs';
import { trainingOwnerIds } from './patch_nodered_training_registration_owner.mjs';
import { trainingCanonicalId } from './compose_level_training_signed_owner.mjs';
import { wholeCourtCheckoutSource } from './patch_nodered_whole_court_checkout.mjs';
import { composePadelDayMutationOverlay } from './lib/levelPadelDayMutationOverlay.mjs';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');
const wholeId = name => 'lk_whole_court_checkout_' + name + '_20261122';
const prepareUrl = '/lk/level/whole-court/prepare';
const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');

export function composeLevelLk1Routes(liveBytes, phase) {
  const stop = phase === 'stop';
  if (!['forward', 'stop'].includes(phase) || hash(liveBytes) !== combinedParents[phase]) {
    throw Error('Unreviewed LK1 combination');
  }
  const { candidate } = composeLevelTrainingSignedOwner(liveBytes, 'level-signed-' + phase);
  const { graph, mutationIds } = composePadelDayMutationOverlay(liveBytes);
  const byId = new Map(candidate.map(node => [node.id, node]));
  for (const n of graph) if (mutationIds.includes(n.id)) byId.set(n.id, n);
  for (const name of ['verify', 'router']) {
    const node = byId.get(wholeId(name));
    byId.set(node.id, { ...node, func: wholeCourtCheckoutSource(name, { stop }) });
  }
  const recovery = byId.get(SPLIT_CREATE_RESULT_IDS.handler);
  if (hash(recovery.func) !== '791187295cf90a1179de6fa37fe64524cac172760ea3c70db5dd40484626a038') {
    throw Error('GAME recovery parent drift');
  }
  byId.set(recovery.id, { ...recovery, func: splitCreateResultFunctionSource() });
  const gate = byId.get(wholeId('verify'));
  const input = byId.get(wholeId('reserve'));
  if (candidate.some(node => node.url === prepareUrl)) throw Error('Prepare ingress collision');
  const prepare = { ...gate, id: 'lk_level_whole_court_prepare', name: 'Validate issued whole-court draft',
    outputs: 1, libs: [], wires: [[wholeId('response')]], x: 470, y: 440,
    func: read('./nodered_level_game_nodes/wholeCourtPrepare.js') };
  const entry = { ...input, id: 'lk_level_whole_court_prepare_post', name: 'Whole-court preparation',
    url: prepareUrl, wires: [[prepare.id]], x: 180, y: 440 };
  const signedIn = byId.get(trainingOwnerIds.admitIn);
  const signedVerify = byId.get(trainingOwnerIds.admitVerify);
  const managed = { ...signedVerify, id: 'lk_level_managed_training_verify', name: 'Verify signed managed training',
    func: managedTrainingVerifier(), y: signedVerify.y + 280,
    wires: [['lk_residency_fpr_v5_gateway_20261205'], [trainingOwnerIds.response]] };
  const managedEntry = { ...signedIn, id: 'lk_level_managed_training_post', name: 'Managed training admission',
    url: managedTrainingPath, y: signedIn.y + 280, wires: [[managed.id]] };
  if (candidate.some(n => n.url === cupTrainingPath)) throw Error('CUP training ingress collision');
  const cup = { ...managed, id: 'lk_level_cup_training_verify', name: 'Signed CUP training owner',
    func: managedTrainingVerifier({ cup: true, stop }), y: managed.y + 80, wires: [[], [trainingOwnerIds.response]] };
  const cupEntry = { ...managedEntry, id: 'lk_level_cup_training_post', name: 'CUP training admission',
    url: cupTrainingPath, y: managedEntry.y + 80, wires: [[cup.id]] };
  for (const [name, compose] of [['prepare', managedTrainingPrepare], ['router', managedTrainingRouter]]) {
    const node = byId.get(trainingCanonicalId(name));
    byId.set(node.id, { ...node, func: compose(node.func, stop) });
  }
  const finalizer = byId.get(trainingCanonicalId('finalize'));
  byId.set(finalizer.id, { ...finalizer, func: read('./nodered_training_registration_nodes/managed_finalize.js') + '\n' + finalizer.func });
  const result = [...byId.values(), entry, prepare, managedEntry, managed, cupEntry, cup];
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  for (const n of result.filter(n => n.type === 'function' && [prepare.id, managed.id, cup.id, recovery.id, wholeId('router'),
    wholeId('verify'), trainingCanonicalId('prepare'), trainingCanonicalId('router'), finalizer.id].includes(n.id))) {
    new AsyncFunction('msg', 'env', 'global', 'flow', 'node', ...n.libs.map(lib => lib.var), n.func);
  }
  // The verifier compares every existing node and field against this closed list.
  const allowedChanges = [
    [SPLIT_CREATE_RESULT_IDS.handler, 'func'],
    [trainingCanonicalId('finalize'), 'func'],
    [trainingCanonicalId('options'), 'func,outputs,wires'],
    [trainingCanonicalId('prepare'), 'func,outputs,wires'],
    [trainingCanonicalId('router'), 'func,libs'],
    [wholeId('router'), 'func'], [wholeId('verify'), 'func'],
    ['pd5245_mutation_adapt', 'func,name'],
    ['pd5245_mutation_mongo', 'clientNode,collection,finalize,func,handleDocId,initialize,libs,maxTimeMS,mode,name,noerr,operation,output,outputs,timeout,type'],
    ['pd5245_mutation_prepare', 'func'], ['pd5245_mutation_response', 'func'],
  ].map(([id, fields]) => ({ id, fields: fields.split(',') }));
  const allowedAdditionIds = [...Object.values(trainingOwnerIds), entry.id, prepare.id, managedEntry.id, managed.id, cupEntry.id, cup.id];
  const candidateBytes = Buffer.from(JSON.stringify(result, null, 4));
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: 'level-lk1-' + phase,
    allowedChanges, allowedAdditionIds });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidate: result, candidateBytes, contract };
}
