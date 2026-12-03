import { createHash } from 'node:crypto';
import { composeLevelGroupBookingCandidate } from './prepare_level_group_booking_candidate.mjs';
import { patchLevelGameCreate, patchLevelGamePatch, patchLevelSplitCreatePrepare,
  patchLevelSplitJoinPrepare, patchLevelSplitRouter, patchLevelHubCreateRange } from './lib/levelGameBookingSources.mjs';
import { TRIAL_BOOKING_ID } from './prepare_trial_group_eligibility_candidate.mjs';
import { SPLIT_CREATE_RESULT_IDS, splitCreateResultFunctionSource } from './lib/splitCreateResultFlow.mjs';
import { composeLevelGamePreviewCandidate } from './prepare_level_game_preview_candidate.mjs';

const gamePatches = {
  create: patchLevelGameCreate,
  patch: patchLevelGamePatch,
  splitCreate: patchLevelSplitCreatePrepare,
  splitJoin: patchLevelSplitJoinPrepare,
  splitRouter: patchLevelSplitRouter,
};
const sha = value => createHash('sha256').update(value).digest('hex');

// Composes reviewed local inputs only. No ingress, deployment or provider operations.
export function composeLevelIntegrationCandidate(flow, expected) {
  if (sha(JSON.stringify(flow)) !== expected.graphSha256) throw new Error('LEVEL base graph drift');
  const originalGameNodes = new Map();
  for (const [role, patch] of Object.entries(gamePatches)) {
    const pin = expected.games[role];
    const node = pin && flow.find(item => item.id === pin.id);
    if (!node || node.type !== 'function' || typeof node.func !== 'string'
      || node.disabled === true || node.d === true || originalGameNodes.has(node.id) || sha(node.func) !== pin.sha256) {
      throw new Error('LEVEL game writer drift: ' + role);
    }
    const func = patch(node.func);
    new Function('msg', 'global', 'flow', 'node', 'env', func);
    originalGameNodes.set(node.id, func);
  }
  const candidate = composeLevelGroupBookingCandidate(flow, expected.training).map(node => {
    if (originalGameNodes.has(node.id)) return { ...node, func: originalGameNodes.get(node.id) };
    if (node.id === SPLIT_CREATE_RESULT_IDS.handler) {
      if (node.type !== 'function' || node.disabled === true || node.d === true
        || !node.func?.includes('createSplitCreateResultProtocol')) throw new Error('LEVEL split result reader drift');
      return { ...node, func: splitCreateResultFunctionSource() };
    }
    if (node.id !== TRIAL_BOOKING_ID) return node;
    const func = patchLevelHubCreateRange(node.func);
    if (func === node.func) return node;
    new Function('msg', 'global', 'flow', 'node', 'env', func);
    return { ...node, func };
  });
  if (!expected.games.preview) return candidate;
  // The full composition pinned the original graph above. Previous stages preserve the canonical game reader.
  return composeLevelGamePreviewCandidate(candidate, {
    ...expected.games.preview, graphSha256: sha(JSON.stringify(candidate)),
  });
}
