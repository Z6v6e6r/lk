import { createHash } from 'node:crypto';
import { composeLevelGroupBookingCandidate } from './prepare_level_group_booking_candidate.mjs';
import { patchLevelGameCreate, patchLevelGamePatch, patchLevelSplitCreatePrepare,
  patchLevelSplitJoinPrepare, patchLevelSplitRouter } from './lib/levelGameBookingSources.mjs';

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
  return composeLevelGroupBookingCandidate(flow, expected.training).map(node =>
    originalGameNodes.has(node.id) ? { ...node, func: originalGameNodes.get(node.id) } : node);
}
