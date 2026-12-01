// Offline preparation. Pin the exact installed graph and preserve every edge and unrelated function.
import { createHash } from 'node:crypto';
import { addResidencyFprGatewayPricing, residencyContextSource } from './lib/residencyBookingSources.mjs';
import { addCommercialResidencyGateway, addCommercialResidencyPreview, commercialResidencyStatusNodes } from './lib/residencyCommercialSources.mjs';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

const sourceSha256 = 'f8a6e1d4732dabab8f4997dd281470b014e63636ad5234aeaa852d0ac153cd47';
const targets = [
  { id: 'lk_subscription_booking_router_20260804', outputs: 8, gateway: true,
    sha256: '7e26409aad07c8470d5607fa61f91ff872222824fd07a08ee761dc07eaca85f1' },
  { id: 'lk_subscription_managed_policy_20260820', outputs: 2,
    sha256: '422b1bddf984ae6c73ce3a06947cae6c1acf84f0ffefdf4276acd9c3bd1051f0' },
  { id: 'lk_subscription_price_preview_20260908_router', outputs: 6,
    sha256: '4f178d271e19a972bda9f61688dccd119055e169db7228afa9ead58c737b53b3' },
  { id: 'lk_subscription_price_preview_20260908_evaluate', outputs: 2,
    sha256: '3e030794d6428eab202ec0472b8116f266f736581527a28e56e4b5beef71fa0e' },
];
const hash = value => createHash('sha256').update(value).digest('hex');

function patchNode(source, target) {
  const start = source.indexOf('const RESIDENCY_PRODUCT_ID =');
  const validator = source.indexOf('\nfunction validateResidencyBookingContext(', start);
  const endMarker = '} catch { fail(); }\n}';
  const end = source.indexOf(endMarker, validator);
  if (start < 0 || validator < start || end < validator || source.includes('validateResidencyQuoteContext')) {
    throw new Error('Installed residency validation block drift');
  }
  const useQuoteContext = code => code.replaceAll('validateResidencyBookingContext(', 'validateResidencyQuoteContext(');
  const next = useQuoteContext(source.slice(0,start)) + residencyContextSource()
    + useQuoteContext(source.slice(end+endMarker.length));
  if (target.gateway) return addCommercialResidencyGateway(addResidencyFprGatewayPricing(next));
  if (target.id === 'lk_subscription_price_preview_20260908_router') return addCommercialResidencyPreview(next);
  return next;
}

export function composeExistingResidencyFprFlow(liveBytes) {
  if (hash(liveBytes) !== sourceSha256) throw new Error('Existing-resident FPR source flow preimage drift');
  const flow = JSON.parse(liveBytes);
  if (!Array.isArray(flow) || new Set(flow.map(node=>node?.id)).size!==flow.length) throw new Error('Invalid flow');
  for (const target of targets) {
    const node=flow.find(candidate=>candidate.id===target.id);
    if (node?.type!=='function' || node.d===true || node.disabled===true || node.outputs!==target.outputs
      || node.wires?.length!==target.outputs || hash(node.func)!==target.sha256) {
      throw new Error('Existing-resident FPR function preimage drift: '+target.id);
    }
    node.func=patchNode(node.func,target);
    new Function('msg','node','global','env','flow',node.func);
  }
  const preview = flow.find(node => node.id === 'lk_subscription_price_preview_20260908_router');
  const additions = commercialResidencyStatusNodes(preview.z);
  flow.push(...additions);
  const candidateBytes=Buffer.from(JSON.stringify(flow,null,2)+'\n');
  const contract=buildExactGraphContract({
    liveBytes,candidateBytes,deploymentId:'lk1-residency-existing-fpr',
    allowedChanges:targets.map(({id})=>({id,fields:['func']})),allowedAdditionIds:additions.map(({id})=>id),
  });
  validateReviewedFlowContract({liveBytes,candidateBytes,contract});
  return {candidateBytes,contract};
}
