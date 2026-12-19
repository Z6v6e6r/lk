#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AUTO_FINISH_NODES, assertAutoFinishWriters } from './lib/tournamentAutoFinishNodes.mjs';

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const readCycle = file => read('./nodered_paired_americano_nodes/' + file + '.js');
const readActor = () => readCycle('auth_resolve').replace('PAIRED_AMERICANO_PROFILE_AUTH',
  () => read('./nodered_tournament_broadcast_nodes/fn_tournament_broadcast_authorize.js'));
const ids = {
  authorizeCreate: 'lk_paired_americano_create_auth',
  authorizeResults: 'lk_paired_americano_results_auth',
  profile: 'lk_paired_americano_profile',
  profileError: 'lk_paired_americano_profile_error',
  actor: 'lk_paired_americano_actor',
  response: 'lk_paired_americano_response',
};
const prepareAnchor = 'const input = msg.payload;';
const legacyWriteAnchor = 'const result = (() => {';
const writeAnchor = 'const params = msg.req?.body?.params || {};';
const afterRecalculate = 'const set = result.mongoUpdate.$set;';
const beforeCollectingScores = 'const results = Array.isArray(body.results) ? body.results : [];';
const installedCycleHelpersSha256 = 'db4c85d39b1b11003efadbd1e3a44ae7cbffbbff2735033cf3d29b02e70b6aa7';
const hash = data => createHash('sha256').update(data).digest('hex');

function replaceExactly(source, before, after) {
  if (source.split(before).length !== 2) throw new Error('PAIRED_AMERICANO_FUNCTION_PREIMAGE_MISMATCH');
  return source.replace(before, () => after);
}

function preservePairedResumeTiming(source) {
  const sessionGuard = 'if ((params.autoFinish || lifecycle.session > 1)';
  const guarded = replaceExactly(source, sessionGuard, 'if (!cycle && (params.autoFinish || lifecycle.session > 1)');
  return replaceExactly(guarded, 'if (next && resume) next = {', `if (next && cycle && resume) {
  delete next.reason;
  delete next.processedAt;
  next.resumedAt = nowIso;
  next.deadlineAt = null;
} else if (next && resume) next = {`);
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
function installPairedWritePrelude(source) {
  // Resolve the paired plan before the generic guards read request params.
  const prelude = replaceExactly(writePrelude, 'fail(cycleError.code, cycleError.message);', `delete msg.mongoQuery; delete msg.mongoUpdate; delete msg.query;
  msg.payload = { error: cycleError.code, message: cycleError.message, retryable: false };`);
  return replaceExactly(source, writeAnchor, prelude + writeAnchor);
}

function upgradeWrite(source) {
  const prepared = installPairedWritePrelude(preservePairedResumeTiming(source));
  // Both persistence guards must snapshot the stored rounds before recalculation sees the candidate.
  const recalculate = replaceExactly(prepared, beforeCollectingScores,
    'if (cycle) tournament.rounds = cycle.rounds;\n' + beforeCollectingScores);
  return replaceExactly(recalculate, afterRecalculate, afterRecalculate + '\nif (cycle) pairedCycleProject(result, cycle);');
}

export function upgradePairedAmericanoResume(flow) {
  if (!Array.isArray(flow) || new Set(flow.map(node => node.id)).size !== flow.length) throw new Error('INVALID_FLOW');
  assertAutoFinishWriters(flow);
  const candidate = structuredClone(flow);
  const write = candidate.find(node => node.id === AUTO_FINISH_NODES.write);
  const authorize = candidate.find(node => node.id === ids.authorizeResults);
  const actor = candidate.find(node => node.id === ids.actor);
  const profile = candidate.find(node => node.id === ids.profile);
  const boundary = write.func.indexOf('const AUTO_FINISH_WRITE_FIELDS = ');
  const installedHelpers = write.func.slice(0, boundary);
  if (!authorize || !actor || [authorize, actor].some(node => node.z !== write.z
      || node.type !== 'function' || node.disabled === true)
      || authorize.func !== installedHelpers + 'const isCreate = false;\n' + readCycle('auth_prepare')
      || actor.func !== readActor()
      || authorize.wires?.[0]?.[0] !== write.id || authorize.wires?.[1]?.[0] !== ids.profile
      || actor.wires?.[1]?.[0] !== write.id
      || profile?.type !== 'http request' || profile.z !== write.z || profile.disabled === true
      || profile.wires?.[0]?.[0] !== actor.id
      || candidate.some(node => node !== authorize && node !== actor && node.wires?.flat().includes(write.id))
      || boundary < 0 || hash(installedHelpers) !== installedCycleHelpersSha256) {
    throw new Error('PAIRED_AMERICANO_RESUME_PREIMAGE_MISMATCH');
  }
  const priorWriter = replaceExactly(write.func.slice(boundary), writePrelude + legacyWriteAnchor, legacyWriteAnchor);
  write.func = readCycle('cycles') + installPairedWritePrelude(preservePairedResumeTiming(priorWriter));
  new Function('msg', write.func);
  return candidate;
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
  candidate.push(
    localFunction(ids.authorizeCreate, 'Verify multi-circle tournament creation', helpers + 'const isCreate = true;\n' + authPrepare,
      [[prepare.id], [ids.profile], [ids.response]]),
    localFunction(ids.authorizeResults, 'Verify multi-circle tournament scores and commands', helpers + 'const isCreate = false;\n' + authPrepare,
      [[write.id], [ids.profile], [ids.response]]),
    { id: ids.profile, z: prepare.z, type: 'http request', name: 'Read authorized tournament organizer profile',
      method: 'use', ret: 'obj', senderr: true, x: 780, y: 1980, wires: [[ids.actor]] },
    { id: ids.profileError, z: prepare.z, type: 'catch', name: 'Catch organizer profile request errors',
      scope: [ids.profile], uncaught: false, x: 780, y: 2020, wires: [[ids.actor]] },
    localFunction(ids.actor, 'Authorize multi-circle tournament actor', readActor(), [[prepare.id], [write.id], [ids.response]]),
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
  if (!args['--source'] || !args['--source-sha256'] || !args['--output']
      || (Object.hasOwn(args, '--upgrade') && args['--upgrade'] !== 'resume')) {
    throw new Error('Usage: --source <private-flow> --source-sha256 <sha256> --output <new-private-candidate> [--upgrade resume]');
  }
  const input = readFileSync(args['--source']);
  if (hash(input) !== args['--source-sha256']) throw new Error('FLOW_PREIMAGE_MISMATCH');
  const build = args['--upgrade'] === 'resume' ? upgradePairedAmericanoResume : buildPairedAmericanoCycles;
  const candidate = JSON.stringify(build(JSON.parse(input)), null, 2) + '\n';
  writeFileSync(args['--output'], candidate, { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ candidateSha256: hash(candidate) }));
}
