import fs from 'node:fs';
import { buildExactGraphContract, sha256, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

const routerId = 'lk_subscription_booking_router_20260804';
const sourceHash = '406675f8633c8641a9430f5c1a1297e9a5922a12f89e82c2c03edb42ca3b0c51';
const routerHash = '380b73196d953b40fff9d1f8994255c4147a2262f18e3eb0e89e87b614784637';

const guard = 'if (resolveCategory(exercise) === "group_training" && isExpertTrainingExercise(exercise)\n';
const discount = '  && !(productRule.matched && !productRule.legacy && !productRule.code';

export function expertEnergyFragments(hooks) {
  const helper = hooks.split('// HUB_HELPERS\n')[1]?.split('const MANAGED_ENFORCEMENT_PURCHASE_FROM')[0];
  const visit = hooks.split(guard)[1]?.split(discount)[0];
  const recheck = hooks.split('// HUB_RECHECK\n')[1]?.split('if (ctx.lk1) {')[0];
  if (!helper || !visit || !recheck || sha256(helper + visit + recheck) !== 'd03bdd8690d3d78699f7445fd759dd141c6d78ef332e0a1da076563981f88bf1') {
    throw new Error('Expert Energy hook drift');
  }
  return { helper, visit, recheck };
}

// Keep the installed Residency and tariff checks intact. Insert only the
// Energy checks from the canonical hooks, never a regenerated booking router.
export function composeExpertEnergy(liveBytes) {
  if (sha256(liveBytes) !== sourceHash) throw new Error('Expert Energy flow preimage drift');
  const nodes = JSON.parse(liveBytes);
  const router = nodes.find(node => node.id === routerId);
  if (router?.type !== 'function' || sha256(router.func) !== routerHash) throw new Error('Expert Energy router drift');
  const hooks = fs.readFileSync(new URL('./nodered_lk1_hub_nodes/gateway_hooks.js', import.meta.url), 'utf8');
  const { helper, visit, recheck } = expertEnergyFragments(hooks);
  const insertAfter = (anchor, fragment, suffix = '') => {
    const target = anchor + suffix;
    if (router.func.split(target).length !== 2) throw new Error('Expert Energy insertion anchor drift');
    router.func = router.func.replace(target, () => anchor + fragment.replace(/^./gm, '  $&') + suffix);
  };
  insertAfter('', helper, 'const PRO_TRAINING_DIRECTION_IDS =');
  insertAfter('  ' + guard, visit, '  ' + discount);
  insertAfter('  delete ctx.productRecheckReady;\n', recheck);
  new Function('msg', 'node', 'global', 'env', 'context', router.func);
  const candidateBytes = Buffer.from(JSON.stringify(nodes));
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: 'lk1-expert-energy',
    allowedChanges: [{ id: routerId, fields: ['func'] }], allowedAdditionIds: [] });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract };
}
