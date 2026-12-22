import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { buildExactGraphContract, validateReviewedFlowContract } from '../nodered_reviewed_flow_deploy/runtime_contract.mjs';

// The live router contains additional generated rules and diagnostics. Replace only
// the exercise comparison, preserving every deployed helper and other flow node.
export function composePreviewGameConflict(liveBytes) {
  if (createHash('sha256').update(liveBytes).digest('hex') !== '0cdee95145559f0ec6171775acf27fb0d5f33064867bf788462cef5001038a48') {
    throw Error('Preview baseline drift');
  }
  const graph = JSON.parse(liveBytes);
  const id = 'lk_subscription_price_preview_20260908_router';
  const router = graph.find(n => n.id === id);
  const source = readFileSync(new URL('../nodered_subscription_price_preview_nodes/router.js', import.meta.url), 'utf8');
  function bounds(text) {
    const start = "  if (String(exercise.studio?.id || exercise.studioId || '') !== ctx.target.stationId) return unresolved('target_studio');";
    const end = "  if (!Array.isArray(exercise.availableClientSubscriptions)) return unresolved('PRICE_PREVIEW_SUBSCRIPTION_SCHEMA_INVALID');";
    if (text.split(start).length !== 2 || text.split(end).length !== 2 || text.indexOf(start) >= text.indexOf(end)) {
      throw Error('Preview comparison drift');
    }
    return [text.indexOf(start), text.indexOf(end)];
  }
  const [a, b] = bounds(router.func);
  router.func = router.func.slice(0, a) + source.slice(...bounds(source)) + router.func.slice(b);
  new Function('msg', 'global', 'env', 'node', 'context', router.func);
  const candidateBytes = Buffer.from(JSON.stringify(graph, null, 2) + '\n');
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: 'lk1-preview-game-conflict',
    allowedChanges: [{ id, fields: ['func'] }], allowedAdditionIds: [] });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract };
}
