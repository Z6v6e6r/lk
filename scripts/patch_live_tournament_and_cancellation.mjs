// Offline only. Retain the deployed canonical pricing helpers and all wiring.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const source = path => readFileSync(new URL(path, import.meta.url), 'utf8');
export function composeStatusRelease(liveBytes) {
  if (hash(liveBytes) !== '9adca880cff149e78d3bdc74fb4c42a4f2092c748a705a0dba2a63494e730c59') {
    throw Error('Unexpected LK graph');
  }
  const flow = JSON.parse(liveBytes);
  const get = (id, digest) => {
    const n = flow.find(item => item.id === id);
    if (n?.type !== 'function' || n.d || hash(n.func) !== digest) throw Error('Function drift: ' + id);
    return n;
  };
  const preview = get('lk_subscription_price_preview_20260908_router',
    'c0d274f784b4820afb5d3c379c56f8457b30a301c10e3759e7882914c00a7cb9');
  const route = get('cancellation_sync_20261114_route',
    '7aa2dbcca6f04d89f7e0a28bc0534da5537e805006a635ab5827aa53302de8ad');
  const anchor = "    return stop(eventRoute.error + '_TARGET_UNRESOLVED');";
  const guard = source('./nodered_subscription_price_preview_nodes/router.js')
    .split('\n').filter(line => line.includes("return stop('TOURNAMENT_ALREADY_STARTED', 409)"));
  if (guard.length !== 1 || preview.func.split(anchor).length !== 2) throw Error('Guard drift');
  preview.func = preview.func.replace(anchor, guard[0] + '\n' + anchor);
  const core = source('./lib/gameCancellationReconciliation.mjs').replaceAll('export function ', 'function ');
  if (!route.func.startsWith(core)) throw Error('Cancellation reconciliation drift');
  route.func = core + source('./nodered_organizer_handoff_nodes/fn_cancellation_status_route.js');
  const allowedChanges = [preview, route].map(n => {
    new Function('msg', 'global', 'env', 'node', n.func);
    return { id: n.id, fields: ['func'] };
  });
  const candidateBytes = Buffer.from(JSON.stringify(flow, null, 2) + '\n');
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, allowedChanges,
    allowedAdditionIds: [], deploymentId: 'tournament-start-cancellation-status' });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract };
}
