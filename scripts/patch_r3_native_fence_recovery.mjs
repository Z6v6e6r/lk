import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { composeHistoryProof } from './patch_r3_native_replay_guard.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');

export const recoveryIds = {
  tick: 'lk_r3_native_fence_recovery_tick',
  query: 'lk_r3_native_fence_recovery_query',
  read: 'lk_r3_native_fence_recovery_read',
  release: 'lk_r3_native_fence_recovery_release',
  update: 'lk_r3_native_fence_recovery_update',
};

export function nativeFenceQuery() {
  return [[
    { $match: { 'membershipMutation.kind': 'LEAVE', 'membershipMutation.operationKey': { $type: 'string' } } },
    { $lookup: { from: 'lk_game_leave_operations', localField: 'membershipMutation.operationKey', foreignField: '_id', as: 'terminal' } },
    { $unwind: '$terminal' },
    { $match: { 'terminal.tenantKey': 'iSkq6G', 'terminal.state': 'DONE', 'terminal.mode': 'SELF',
      'terminal.outcome': { $in: ['REMOVED', 'REJOIN_PRESERVED'] }, 'terminal.managedSelfLeaveOwner': { $exists: false },
      'terminal.actorClientId': { $type: 'string', $ne: '' }, 'terminal.membershipVersion': { $type: 'string', $ne: '' },
      'terminal.exerciseId': { $type: 'string', $ne: '' },
      $expr: { $and: [
        { $eq: ['$terminal.gameId', '$id'] },
        { $eq: ['$terminal.actorClientId', '$terminal.targetClientId'] },
        { $eq: ['$terminal.targetClientId', '$membershipMutation.targetId'] },
        { $eq: ['$terminal.operationId', { $concat: ['self-leave:', '$id', ':', '$terminal.actorClientId', ':', '$terminal.membershipVersion'] }] },
        { $eq: ['$terminal._id', { $concat: ['$id', ':', '$terminal.operationId'] }] },
        { $convert: { input: '$terminal.lkAppliedAt', to: 'date', onError: false, onNull: false } },
        { $convert: { input: '$terminal.doneAt', to: 'date', onError: false, onNull: false } },
        { $convert: { input: '$membershipMutation.startedAt', to: 'date', onError: false, onNull: false } },
        { $lte: ['$membershipMutation.startedAt', '$terminal.doneAt'] },
        { $lte: ['$terminal.lkAppliedAt', '$terminal.doneAt'] },
      ] },
    } },
    { $limit: 40 },
    { $project: { _id: 1, id: 1, membershipMutation: 1,
      'terminal._id': 1, 'terminal.gameId': 1, 'terminal.tenantKey': 1, 'terminal.mode': 1, 'terminal.state': 1,
      'terminal.operationId': 1, 'terminal.membershipVersion': 1, 'terminal.actorClientId': 1,
      'terminal.targetClientId': 1, 'terminal.exerciseId': 1, 'terminal.lkAppliedAt': 1, 'terminal.doneAt': 1,
      'terminal.outcome': 1,
    } },
  ], { readConcern: { level: 'majority' }, maxTimeMS: 8000 }];
}

export function nativeFenceRelease(row) {
  const { terminal, membershipMutation: fence, id } = row ?? {};
  const start = Date.parse(fence?.startedAt);
  const applied = Date.parse(terminal?.lkAppliedAt);
  const done = Date.parse(terminal?.doneAt);
  if (!row?._id || typeof id !== 'string' || !id || fence?.kind !== 'LEAVE' || !terminal
    || terminal.tenantKey !== 'iSkq6G' || terminal.state !== 'DONE' || terminal.mode !== 'SELF'
    || !['REMOVED', 'REJOIN_PRESERVED'].includes(terminal.outcome) || terminal.gameId !== id
    || typeof terminal.actorClientId !== 'string' || !terminal.actorClientId
    || terminal.targetClientId !== terminal.actorClientId || fence.targetId !== terminal.targetClientId
    || typeof terminal.membershipVersion !== 'string' || !terminal.membershipVersion
    || typeof terminal.exerciseId !== 'string' || !terminal.exerciseId
    || terminal.operationId !== `self-leave:${id}:${terminal.actorClientId}:${terminal.membershipVersion}`
    || terminal._id !== `${id}:${terminal.operationId}` || fence.operationKey !== terminal._id
    || ![start, applied, done].every(Number.isFinite) || !(start <= done && applied <= done)) return null;

  return [{ _id: row._id, id, 'membershipMutation.kind': 'LEAVE',
    'membershipMutation.operationKey': fence.operationKey, 'membershipMutation.targetId': fence.targetId,
    'membershipMutation.startedAt': fence.startedAt },
  { $unset: { membershipMutation: '' } }, { writeConcern: { w: 'majority', j: true } }];
}

function patchFunction(byId, id, before, replacements) {
  const node = byId.get(id);
  assert.equal(sha(node.func), before);
  for (const [anchor, replacement] of replacements) {
    assert.equal(node.func.split(anchor).length, 2);
    node.func = node.func.replace(anchor, () => replacement);
  }
  new Function('msg', 'global', 'node', 'env', node.func);
  return { id, before, after: sha(node.func) };
}

export function composeNativeFenceRecovery(bytes) {
  const history = composeHistoryProof(bytes);
  const graph = JSON.parse(history.result);
  const byId = new Map(graph.map(node => [node.id, node]));
  const templates = [
    ['lk_split_leave_retry_inject_20260801', 'adc7cccee07db1946973d2b56c01de9235a78e67d0ef74d3a81f0c2ec9a9d485'],
    ['organizer_handoff_20260913_release_update', '9f2a736f052bd9189aa2d72a73bd369ad895ddeb091c6fd856a380c2acef7979'],
  ].map(([id, hash]) => {
    const node = byId.get(id);
    assert.equal(sha(JSON.stringify(node)), hash);
    return node;
  });
  const [timer, update] = templates;
  const { z } = timer;
  const nativeDone = patchFunction(byId, 'lk_split_leave_operation_done_build_20260801',
    '1da535b7e4edfdf50568d9d8a713cd58a60c8ace010e5037d3eb4a00302e402c',
    [['msg.payload = [', `const nativeDone = finalState === "DONE" && ctx.mode === "SELF" && ctx.actorClientId
  && ctx.actorClientId === ctx.targetClientId && ctx.membershipVersion && !ctx.managedSelfLeaveOwner
  && ctx.operationId === \`self-leave:\${ctx.gameId}:\${ctx.actorClientId}:\${ctx.membershipVersion}\`
  && ctx.operationKey === \`\${ctx.gameId}:\${ctx.operationId}\`;
msg.payload = [`],
    ['      state: finalState,', '      state: finalState,\n      ...(nativeDone ? { tenantKey: "iSkq6G" } : {}),'],
    ['  {},\n];', '  nativeDone ? { writeConcern: { w: "majority", j: true } } : {},\n];']]);
  const joinFence = patchFunction(byId, 'e92e68bf3f08a70c',
    '8b312b97a75112d8e10d13642be649cd795f77a506c4925152338b6854c2b074',
    [['const body = msg._splitJoinBody', `if (game.membershipMutation?.kind === "LEAVE") {
  return fail(409, "Состав игры обновляется. Повторите запись после завершения выхода.",
    { code: "GAME_MEMBERSHIP_LEAVE_IN_PROGRESS" });
}
const body = msg._splitJoinBody`]]);
  const foregroundReplay = patchFunction(byId, 'organizer_handoff_20260913_release',
    '4c3c95fdb45a3ab9a3a8915b8b0950489a0d765a85b7f696040014d10a15e799',
    [['msg._membershipReleasePayload = msg.payload;', `const nativeSelf = ctx.mode === "SELF" && ctx.actorClientId && ctx.actorClientId === ctx.targetClientId;
if (nativeSelf && ctx.operationState === "DONE" && msg.payload?.state === "DONE"
  && msg.payload.operationId === ctx.operationId) {
  ctx.refundMessage = msg.payload.message || null;
  msg.payload = { matchedCount: 1 };
}
msg._membershipReleasePayload = msg.payload;`],
    ['"membershipMutation.operationKey": ctx.operationKey },', `"membershipMutation.operationKey": ctx.operationKey,
    ...(nativeSelf ? { "membershipMutation.kind": "LEAVE", "membershipMutation.targetId": ctx.targetClientId } : {}) },`]]);

  const functionNode = (id, name, func, next, x) => ({
    id, z, type: 'function', name, func, outputs: 1, x, y: 1800, wires: [[next]],
  });
  const ns = recoveryIds;
  const nodes = [
    { ...timer, id: ns.tick, name: 'Recover completed native LK1 membership fences', once: true, onceDelay: 5,
      x: 2080, y: 1800, wires: [[ns.query]] },
    functionNode(ns.query, 'Find exact DONE operations for pending LEAVE fences',
      `msg.payload = (${nativeFenceQuery.toString()})();\nreturn msg;`, ns.read, 2360),
    { ...update, id: ns.read, operation: 'aggregate', name: 'Read native LK1 fenced games and DONE receipts',
      x: 2650, y: 1800, wires: [[ns.release]] },
    functionNode(ns.release, 'Release only the fence that belongs to the DONE receipt',
      `if (msg.error || !Array.isArray(msg.payload)) return null;
const build = ${nativeFenceRelease.toString()};
return [msg.payload.slice(0, 40).map(build).filter(Boolean).map(payload => ({ payload }))];`, ns.update, 2970),
    { ...update, id: ns.update, name: 'CAS release native LK1 membership fence', x: 3280, y: 1800, wires: [[]] },
  ];
  for (const node of nodes) {
    assert.ok(!byId.has(node.id), 'R3 fence recovery node ID already present');
    if (node.type === 'function') new Function('msg', node.func);
  }
  const result = JSON.stringify([...graph, ...nodes], null, 2) + '\n';
  return { result, sha256: sha(result), historyChanges: history.changes, functionChanges: [nativeDone, joinFence, foregroundReplay],
    added: nodes.map(node => ({ id: node.id, sha256: sha(JSON.stringify(node)) })) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [input, output] = process.argv.slice(2);
  assert.ok(input && output, 'Pass the exact private R3 graph and a new private output path');
  const { result, ...evidence } = composeNativeFenceRecovery(readFileSync(input));
  writeFileSync(output, result, { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ kind: 'R3_NATIVE_FENCE_RECOVERY_REHEARSAL', installable: false, ...evidence }, null, 2));
}
