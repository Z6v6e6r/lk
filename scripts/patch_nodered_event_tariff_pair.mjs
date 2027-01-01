import { applyEventTariffPair } from './lib/eventTariffPairSource.mjs';
import { buildExactGraphContract, sha256, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

const sourceHash = '8c6c8dce3789b2f8a2d788fe2b0ac111dbb04a2067faefa506358c75476dea7e';
const targets = [
  { role: 'booking', id: 'lk_subscription_booking_router_20260804',
    hash: 'eb2345e2dddedd75e69e7349fd08198cb5a57fcc9b9ed64119697cb7d267c2df' },
  { role: 'preview', id: 'lk_subscription_price_preview_20260908_router',
    hash: '66e1a425b9ef492804f0c198dd91976c9c60f6c0ff972f48245b25cda0cd12e2' },
];

// Offline only. Preserve installed overlays, graph order, wires and other nodes.
export function composeEventTariffPair(liveBytes) {
  if (sha256(liveBytes) !== sourceHash) throw new Error('Event tariff flow preimage drift');
  const nodes = JSON.parse(liveBytes);
  for (const { role, id, hash } of targets) {
    const node = nodes.find(row => row.id === id);
    if (node?.type !== 'function' || sha256(node.func) !== hash) throw new Error('Event tariff router drift');
    node.func = applyEventTariffPair(node.func, role);
    new Function('msg', 'node', 'global', 'env', 'context', node.func);
  }
  const candidateBytes = Buffer.from(JSON.stringify(nodes));
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: 'lk1-event-tariff-pair',
    allowedChanges: targets.map(({ id }) => ({ id, fields: ['func'] })), allowedAdditionIds: [] });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract };
}
