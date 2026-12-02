import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertHubOutputPath } from './patch_live_lk1_hub.mjs';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';
import { verifyWorkspace } from './verify_nodered_source_origin.mjs';

export const SOURCE_SHA256 = 'efb33ff7e281b351f352902aa89eeb809590982d432fd193ae8014f71dcfabf5';
const ROUTER_SHA256 = '9411df7c39dd88b8ad65f50c33e14d556baa7fce89856bfc6ea44ba47f612a3f';
const routerId = 'lk_subscription_price_preview_20260908_router';
const digest = value => createHash('sha256').update(value).digest('hex');
const activeOnly = "    ctx.requestedIds = list.filter(row => row.status === 'ACTIVE').map(row => row.subscriptionId || row.clientSubscriptionId || row.id);";
const includeOwnedResidency = `    ctx.requestedIds = list.filter(row => {
      if (row.status === 'ACTIVE') return true;
      if (eventRoute.action !== 'BOOK_GROUP_TRAINING' || row.status !== 'NEW' || row.activationDate != null) return false;
      const productIds = canonical.collectExactProductIds(row);
      // Discovery only. The existing CUP branch must verify the paid right before pricing.
      return productIds.length > 0 && productIds.every(id => id === RESIDENCY_PRODUCT_ID);
    }).map(row => row.subscriptionId || row.clientSubscriptionId || row.id);`;

export function includeFirstUseResidencyInGroupDiscovery(source) {
  if (source.split(activeOnly).length !== 2) throw new Error('Residency group discovery anchor drift');
  return source.replace(activeOnly, () => includeOwnedResidency);
}

export function composeResidencyGroupDiscoveryArtifacts(liveBytes) {
  if (digest(liveBytes) !== SOURCE_SHA256) throw new Error('Residency group discovery graph preimage drift');
  const graph = JSON.parse(liveBytes);
  const router = graph.find(node => node.id === routerId);
  if (router?.type !== 'function' || router.d === true || router.disabled === true
    || router.outputs !== 6 || digest(router.func) !== ROUTER_SHA256) throw new Error('Residency group router preimage drift');
  router.func = includeFirstUseResidencyInGroupDiscovery(router.func);
  new Function('msg', 'node', 'env', 'global', router.func);
  const candidateBytes = Buffer.from(`${JSON.stringify(graph, null, 2)}\n`);
  const contract = buildExactGraphContract({
    liveBytes, candidateBytes, deploymentId: 'residency-group-quote-discovery',
    allowedChanges: [{ id: routerId, fields: ['func'] }], allowedAdditionIds: [],
  });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract, candidateSha256: digest(candidateBytes), routerSha256: digest(router.func) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [workspaceFlag, workspace, outputFlag, output, contractFlag, contractPath, extra] = process.argv.slice(2);
  if (workspaceFlag !== '--workspace' || outputFlag !== '--output' || contractFlag !== '--contract' || extra !== undefined) {
    throw new Error('Usage: --workspace ABS_PRIVATE_LIVE_WORKSPACE --output ABS_NEW_FLOW --contract ABS_NEW_CONTRACT');
  }
  for (const file of [output, contractPath]) {
    assertHubOutputPath(file);
    if (path.resolve(file) !== file || fs.realpathSync(path.dirname(file)) !== path.dirname(file)
      || (fs.statSync(path.dirname(file)).mode & 0o077) !== 0 || fs.existsSync(file)) {
      throw new Error('Use new files in a private directory outside the repository');
    }
  }
  if (output === contractPath) throw new Error('Candidate and contract must use distinct paths');
  const { sourcePath, sourceSha256 } = verifyWorkspace(workspace, { quiet: true });
  const liveBytes = fs.readFileSync(sourcePath);
  if (digest(liveBytes) !== sourceSha256) throw new Error('Verified source changed');
  const packet = composeResidencyGroupDiscoveryArtifacts(liveBytes);
  fs.writeFileSync(output, packet.candidateBytes, { flag: 'wx', mode: 0o600 });
  fs.writeFileSync(contractPath, JSON.stringify(packet.contract, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ sourceSha256: SOURCE_SHA256, candidateSha256: packet.candidateSha256, routerSha256: packet.routerSha256 }));
}
