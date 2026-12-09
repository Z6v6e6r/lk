#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AUTO_FINISH_NODES, assertAutoFinishWriters } from './lib/tournamentAutoFinishNodes.mjs';

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const readCycle = file => read('./nodered_paired_americano_nodes/' + file + '.js');
const ids = {
  authorizeCreate: 'lk_paired_americano_create_auth',
  authorizeResults: 'lk_paired_americano_results_auth',
  profile: 'lk_paired_americano_profile',
  profileError: 'lk_paired_americano_profile_error',
  actor: 'lk_paired_americano_actor',
  response: 'lk_paired_americano_response',
};
const prepareAnchor = 'const input = msg.payload;';
const writeAnchor = 'const result = (() => {';
const afterRecalculate = 'const set = result.mongoUpdate.$set;';
const beforeCollectingScores = 'const results = Array.isArray(body.results) ? body.results : [];';

function replaceExactly(source, before, after) {
  if (source.split(before).length !== 2) throw new Error('PAIRED_AMERICANO_FUNCTION_PREIMAGE_MISMATCH');
  return source.replace(before, () => after);
}

function upgradePrepare(source) {
  const validated = replaceExactly(source, prepareAnchor, prepareAnchor + `
const cycleError = pairedCycleCreate(input)?.error;
const multiCycle = pairedCycleState(input) != null;
if (cycleError || multiCycle && !msg._pairedAmericanoActor) {
  const error = cycleError || pairedCycleError('PAIRED_AMERICANO_FORBIDDEN', 'Требуется доступ организатора', 403).error;
  msg.statusCode = error.status;
  msg.payload = { error: error.code, message: error.message };
  return [null, msg];
}
`);
  const deadline = replaceExactly(validated, 'deadlineAt: new Date(Date.parse(nowIso) + 10800000).toISOString()',
    'deadlineAt: multiCycle ? null : new Date(Date.parse(nowIso) + 10800000).toISOString()');
  const protectedCreate = replaceExactly(deadline, "const protectedDocument = { $eq: ['$params.autoFinish.version', 1] };",
    `const managedDocument = { $eq: ['$params.autoFinish.version', 1] };
const protectedDocument = multiCycle ? { $or: [managedDocument, { $ne: [{ $type: '$rounds' }, 'missing'] }] } : managedDocument;`);
  return replaceExactly(protectedCreate, 'prepared._tournamentAutoFinishCreateGuard = true;', `
prepared._tournamentAutoFinishCreateGuard = true;
if (multiCycle) prepared._tournamentLegacySuccessPayload = {
  tournamentId: input.tournamentId,
  params: { pairedAmericanoCycles: input.params.pairedAmericanoCycles, autoFinish: timing },
};`);
}

function upgradeWrite(source) {
  const writePrelude = `
const cycle = pairedCyclePlan(original, msg.req?.body, nowIso);
const cycleError = cycle?.error || (cycle && !msg._pairedAmericanoActor
  ? pairedCycleError('PAIRED_AMERICANO_FORBIDDEN', 'Требуется доступ организатора', 403).error : null);
if (cycleError) {
  fail(cycleError.code, cycleError.message);
  msg.statusCode = cycleError.status;
  return msg;
}
if (cycle) {
  msg.req = { ...msg.req, body: { ...msg.req.body, params: cycle.params, results: cycle.results } };
} else if (msg.req?.body?.params) {
  delete msg.req.body.params.pairedAmericanoCycles;
  delete msg.req.body.params.pairedAmericanoMultipleCycles;
}
`;
  const prepared = replaceExactly(source, writeAnchor, writePrelude + writeAnchor);
  // Both persistence guards must snapshot the stored rounds before recalculation sees the candidate.
  const recalculate = replaceExactly(prepared, beforeCollectingScores,
    'if (cycle) tournament.rounds = cycle.rounds;\n' + beforeCollectingScores);
  return replaceExactly(recalculate, afterRecalculate, afterRecalculate + '\nif (cycle) pairedCycleProject(result, cycle);');
}

export function buildPairedAmericanoCycles(flow) {
  if (!Array.isArray(flow) || new Set(flow.map(node => node.id)).size !== flow.length) throw new Error('INVALID_FLOW');
  assertAutoFinishWriters(flow);
  if (flow.some(node => Object.values(ids).includes(node.id))) throw new Error('PAIRED_AMERICANO_ALREADY_INSTALLED');
  const candidate = structuredClone(flow);
  const prepare = candidate.find(node => node.id === AUTO_FINISH_NODES.prepare);
  const write = candidate.find(node => node.id === AUTO_FINISH_NODES.write);
  if (prepare.z !== write.z) throw new Error('PAIRED_AMERICANO_TOURNAMENT_TAB_MISMATCH');
  const hasWriterNode = id => candidate.some(node => node.id === id && node.z === write.z
    && node.type === 'function' && node.disabled !== true);
  const persistenceRouter = 'a73c590f8f001001';
  const persistenceAck = 'a73c590f8f001002';
  if (!hasWriterNode(persistenceRouter) || !hasWriterNode(persistenceAck)
      || write.wires?.flat().length !== 1 || write.wires[0][0] !== persistenceRouter
      || !candidate.some(node => node.z === write.z && node.type === 'mongodb4' && node.disabled !== true
        && node.collection === 'tournaments' && node.operation === 'updateOne'
        && node.wires?.flat().length === 1 && node.wires[0][0] === persistenceAck)) {
    throw new Error('PAIRED_AMERICANO_PERSISTENCE_ACK_REQUIRED');
  }

  function intercept(target, guard) {
    const predecessors = candidate.filter(node => node.wires?.flat().includes(target.id));
    if (!predecessors.length || predecessors.some(node => node.z !== target.z || node.disabled === true
        || node.wires.flat().filter(id => id === target.id).length !== 1)) {
      throw new Error('PAIRED_AMERICANO_WRITER_GRAPH_MISMATCH');
    }
    for (const source of predecessors) {
      source.wires = source.wires.map(output => output.map(id => id === target.id ? guard : id));
    }
  }

  const helpers = readCycle('cycles');
  prepare.func = helpers + upgradePrepare(prepare.func);
  write.func = helpers + upgradeWrite(write.func);
  intercept(prepare, ids.authorizeCreate);
  intercept(write, ids.authorizeResults);

  const localFunction = (id, name, func, wires) => ({ id, z: prepare.z, name, func, wires, type: 'function', outputs: wires.length, x: 550, y: 1980 });
  const authPrepare = readCycle('auth_prepare');
  const authResolve = readCycle('auth_resolve').replace('PAIRED_AMERICANO_PROFILE_AUTH',
    () => read('./nodered_tournament_broadcast_nodes/fn_tournament_broadcast_authorize.js'));
  candidate.push(
    localFunction(ids.authorizeCreate, 'Verify multi-circle tournament creation', helpers + 'const isCreate = true;\n' + authPrepare,
      [[prepare.id], [ids.profile], [ids.response]]),
    localFunction(ids.authorizeResults, 'Verify multi-circle tournament scores and commands', helpers + 'const isCreate = false;\n' + authPrepare,
      [[write.id], [ids.profile], [ids.response]]),
    { id: ids.profile, z: prepare.z, type: 'http request', name: 'Read authorized tournament organizer profile',
      method: 'use', ret: 'obj', senderr: true, x: 780, y: 1980, wires: [[ids.actor]] },
    { id: ids.profileError, z: prepare.z, type: 'catch', name: 'Catch organizer profile request errors',
      scope: [ids.profile], uncaught: false, x: 780, y: 2020, wires: [[ids.actor]] },
    localFunction(ids.actor, 'Authorize multi-circle tournament actor', authResolve, [[prepare.id], [write.id], [ids.response]]),
    { id: ids.response, z: prepare.z, type: 'http response', name: 'Reject unauthorized multi-circle tournament write',
      headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }, x: 1000, y: 1980, wires: [] },
  );
  for (const node of candidate) {
    if (node === prepare || node === write || (Object.values(ids).includes(node.id) && node.type === 'function')) {
      new Function('msg', node.func);
    }
  }
  return candidate;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, arg, index, input) => (
    index % 2 === 0 ? [...pairs, [arg, input[index + 1]]] : pairs
  ), []));
  if (!args['--source'] || !args['--source-sha256'] || !args['--output']) {
    throw new Error('Usage: --source <private-flow> --source-sha256 <sha256> --output <new-private-candidate>');
  }
  const input = readFileSync(args['--source']);
  const hash = data => createHash('sha256').update(data).digest('hex');
  if (hash(input) !== args['--source-sha256']) throw new Error('FLOW_PREIMAGE_MISMATCH');
  const candidate = JSON.stringify(buildPairedAmericanoCycles(JSON.parse(input)), null, 2) + '\n';
  writeFileSync(args['--output'], candidate, { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ candidateSha256: hash(candidate) }));
}
