import { createHash } from 'node:crypto';
import { createSplitCreateResultProtocol } from './lib/splitCreateResult.mjs';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

export function patchCancelledCreate(router, finalize, result) {
  function one(source, before, after) {
    if (source.split(before).length !== 2) throw Error('Expected one split CREATE anchor');
    return source.replace(before, () => after);
  }
  // The seat recovery probe makes a second Mongo read outside the preflight
  // contract. Keep its guard intact. Existing CREATEs use the result reader.
  const gate = "if (['lk1_ingress_operation_find', 'lk1_http_rejoin_predecessor_find', 'lk1_rejoin_predecessor_find'].includes(ctx.step)";
  router = one(router, gate, gate + "\n  && ctx.caller !== 'split_create_readonly_preflight'");
  const headers = '...(msg.headers && typeof msg.headers === "object" ? msg.headers : {}),';
  finalize = one(finalize, headers, '...(ctx?.caller !== "split_create_readonly_preflight" && msg.headers && typeof msg.headers === "object" ? msg.headers : {}),');
  const start = result.indexOf('function createSplitCreateResultProtocol()');
  const end = result.indexOf(')();\nreturn (function splitCreateResultNode');
  if (start < 0 || end <= start) throw Error('Missing split CREATE reader');
  result = one(result, result.slice(start, end), createSplitCreateResultProtocol.toString());
  return [router, finalize, result];
}

export function composeCancelledCreate(liveBytes) {
  if (createHash('sha256').update(liveBytes).digest('hex') !== 'd3af7f34599be8d98755690048008793acf22674260900875c6370c7c879c725') {
    throw Error('Unexpected split CREATE baseline');
  }
  const graph = JSON.parse(liveBytes);
  const nodes = ['lk_subscription_booking_router_20260804', 'lk_subscription_booking_finalize_20260804',
    'lk_split_create_result_handler_20261113'].map(id => graph.find(n => n.id === id && n.type === 'function'));
  const funcs = patchCancelledCreate(...nodes.map(n => n.func));
  nodes.forEach((n, i) => { n.func = funcs[i]; });
  const candidateBytes = Buffer.from(JSON.stringify(graph, null, 2) + '\n');
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: 'split-create-cancelled',
    allowedChanges: nodes.map(({ id }) => ({ id, fields: ['func'] })), allowedAdditionIds: [] });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract };
}
