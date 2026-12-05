import { createHash } from 'node:crypto';
import { composeLevelGroupBookingCandidate } from './prepare_level_group_booking_candidate.mjs';
import { patchLevelGameCreate, patchLevelGamePatch, patchLevelSplitCreatePrepare,
  patchLevelSplitJoinPrepare, patchLevelSplitRouter, patchLevelHubCreateRange,
  patchLevelFutureGameWriteAck, levelFutureGameRangeSource } from './lib/levelGameBookingSources.mjs';
import { TRIAL_BOOKING_ID } from './prepare_trial_group_eligibility_candidate.mjs';
import { SPLIT_CREATE_RESULT_IDS, splitCreateResultFunctionSource } from './lib/splitCreateResultFlow.mjs';
import { composeLevelGamePreviewCandidate } from './prepare_level_game_preview_candidate.mjs';
import { ECP60_FUTURE_VISIBILITY_CONTRACT, FUTURE_VISIBILITY_NODE_IDS } from './patch_live_game_future_visibility.mjs';
import { patchSplitCreateBusinessSource } from './lib/splitCreateTiming.mjs';

const gamePatches = {
  create: patchLevelGameCreate,
  patch: patchLevelGamePatch,
  splitCreate: patchLevelSplitCreatePrepare,
  splitJoin: patchLevelSplitJoinPrepare,
  splitRouter: patchLevelSplitRouter,
};
const sha = value => createHash('sha256').update(value).digest('hex');

// Composes reviewed local inputs only. No ingress, deployment or provider operations.
export function composeLevelIntegrationCandidate(flow, expected, { includeTraining = true } = {}) {
  if (sha(JSON.stringify(flow)) !== expected.graphSha256) throw new Error('LEVEL base graph drift');
  const cashWriteId = 'lk_level_cash_split_create_write_v1';
  const cashCatchId = 'lk_level_cash_split_create_catch_v1';
  const futureIds = ['router', 'find', 'catch'].map(field => 'lk_level_future_range_' + field + '_v1');
  const resultReader = flow.find(node => node.id === SPLIT_CREATE_RESULT_IDS.find);
  const splitRouter = expected.games.splitRouter && flow.find(node => node.id === expected.games.splitRouter.id);
  const futureAuth = flow.find(node => node.id === FUTURE_VISIBILITY_NODE_IDS.authResolve);
  const ordinaryFuture = ECP60_FUTURE_VISIBILITY_CONTRACT.nodes;
  const ecp60Future = flow.find(node => node.id === ordinaryFuture.range);
  const legacyFutureAuth = ecp60Future ? null : futureAuth;
  if (ecp60Future) {
    const callback = flow.find(node => node.id === expected.games.create.id);
    if (callback?.outputs !== 5 || callback.wires[4]?.[0] !== ECP60_FUTURE_VISIBILITY_CONTRACT.receiptGateId
      || futureAuth?.wires?.[1]?.length !== 1 || futureAuth.wires[1][0] !== ecp60Future.id
      || ecp60Future.wires?.[0]?.length !== 1 || ecp60Future.wires[0][0] !== ordinaryFuture.create
      || !flow.some(node => node.id === ordinaryFuture.persist && node.type === 'function')
      || !flow.some(node => node.id === ordinaryFuture.create && node.type === 'function')) {
      throw new Error('LEVEL ECP60 FutureVisibility graph drift');
    }
  }
  if (legacyFutureAuth && (!resultReader || futureAuth.type !== 'function' || futureAuth.outputs !== 4
    || futureAuth.wires?.[1]?.length !== 1 || futureAuth.wires[1][0] !== expected.games.create.id
    || !futureAuth.wires?.[2]?.length || futureIds.some(id => flow.some(node => node.id === id)))) {
    throw new Error('LEVEL FutureVisibility authorization graph drift');
  }
  if (resultReader && (resultReader.type !== 'mongodb4' || resultReader.collection !== 'lk_subscription_daily_booking_ops'
    || resultReader.operation !== 'find' || !flow.some(node => node.id === resultReader.clientNode && node.type === 'mongodb4-client')
    || !splitRouter?.z || !Array.isArray(splitRouter.wires) || splitRouter.outputs !== splitRouter.wires.length
    || flow.some(node => node.id === cashWriteId || node.id === cashCatchId))) {
    throw new Error('LEVEL cash CREATE journal graph drift');
  }
  const originalGameNodes = new Map();
  for (const [role, patch] of Object.entries(gamePatches)) {
    const pin = expected.games[role];
    const node = pin && flow.find(item => item.id === pin.id);
    if (!node || node.type !== 'function' || typeof node.func !== 'string'
      || node.disabled === true || node.d === true || originalGameNodes.has(node.id) || sha(node.func) !== pin.sha256) {
      throw new Error('LEVEL game writer drift: ' + role);
    }
    if (role === 'create' && ecp60Future) continue;
    const func = patchSplitCreateBusinessSource(node.func, source =>
      patch(source, role === 'splitRouter' && resultReader ? node.outputs : undefined));
    new Function('msg', 'global', 'flow', 'node', 'env', func);
    originalGameNodes.set(node.id, func);
  }
  const base = includeTraining ? composeLevelGroupBookingCandidate(flow, expected.training) : flow;
  const candidate = base.map(node => {
    if (originalGameNodes.has(node.id)) return {
      ...node, func: originalGameNodes.get(node.id),
      ...(resultReader && node.id === splitRouter.id
        ? { outputs: node.outputs + 1, wires: [...node.wires, [cashWriteId]] } : {}),
    };
    if (node.id === legacyFutureAuth?.id) {
      return { ...node, wires: node.wires.map((wires, index) => index === 1 ? [futureIds[0]] : wires) };
    }
    if (node.id === FUTURE_VISIBILITY_NODE_IDS.writeAck) {
      if (node.type !== 'function' || node.disabled === true || node.d === true) {
        throw new Error('LEVEL FutureVisibility write ACK drift');
      }
      const func = patchLevelFutureGameWriteAck(node.func);
      new Function('msg', 'global', 'flow', 'node', 'env', func);
      return { ...node, func };
    }
    if (node.id === SPLIT_CREATE_RESULT_IDS.handler) {
      if (node.type !== 'function' || node.disabled === true || node.d === true
        || !node.func?.includes('createSplitCreateResultProtocol')) throw new Error('LEVEL split result reader drift');
      return { ...node, func: splitCreateResultFunctionSource() };
    }
    if (node.id !== TRIAL_BOOKING_ID) return node;
    const func = patchSplitCreateBusinessSource(node.func, patchLevelHubCreateRange);
    if (func === node.func) return node;
    new Function('msg', 'global', 'flow', 'node', 'env', func);
    return { ...node, func };
  });
  if (resultReader) {
    candidate.push({ ...resultReader, id: cashWriteId, z: splitRouter.z, name: 'Write cash split CREATE attempt',
      operation: 'updateOne', wires: [[splitRouter.id]] },
    { id: cashCatchId, type: 'catch', z: splitRouter.z, name: 'Hold uncertain cash split CREATE',
      scope: [cashWriteId], uncaught: false, wires: [[splitRouter.id]] });
  }
  if (legacyFutureAuth) {
    const [router, find, catchId] = futureIds;
    const func = levelFutureGameRangeSource();
    new Function('msg', func);
    candidate.push(
      { id: router, type: 'function', z: futureAuth.z, name: 'Bind game publication to original LEVEL range',
        func, outputs: 3, wires: [futureAuth.wires[1], futureAuth.wires[2], [find]] },
      { ...resultReader, id: find, z: futureAuth.z, name: 'Read original LEVEL CREATE operation', wires: [[router]] },
      { id: catchId, type: 'catch', z: futureAuth.z, name: 'Hold if original CREATE range cannot be read',
        scope: [find], uncaught: false, wires: [[router]] },
    );
  }
  if (!expected.games.preview) return candidate;
  // The full composition pinned the original graph above. Previous stages preserve the canonical game reader.
  return composeLevelGamePreviewCandidate(candidate, {
    ...expected.games.preview, graphSha256: sha(JSON.stringify(candidate)),
  });
}
