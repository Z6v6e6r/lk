#!/usr/bin/env node
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isResidencyTrialTrainingExercise, RESIDENCY_TRIAL_TRAINING_DIRECTION_IDS } from './lib/residencyBookingContext.mjs';
import { residencyReplace } from './lib/residencyBookingSources.mjs';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';
import { assertHubOutputPath } from './patch_live_lk1_hub.mjs';
import { verifyWorkspace } from './verify_nodered_source_origin.mjs';

// Reviewed installed residency functions from the fresh 147 snapshot, 2026-12-22.
// The updater preserves the live paid owner and all unrelated bodies.
export const RESIDENCY_TRIAL_TARGETS = Object.freeze([
  { id: 'lk_subscription_booking_router_20260804', sha256: '3dd3cecdac16e3912cff8504ba274f13f3b88625d0c5b63f74c2e3c4228ea1e4' },
  { id: 'lk_subscription_price_preview_20260908_router', sha256: 'd073def8d2f1a050ee86ed73cd91445a7c297cf149059c3495a31e85959f9ade' },
  { id: 'lk_subscription_managed_policy_20260820', sha256: 'c107e606f1dde647e82e53473e87ed7cd5fc6a85a2228ce5ba0396454f5a04d7' },
  { id: 'lk_subscription_price_preview_20260908_evaluate', sha256: '18792a4454163f47c3eb78c2ea3f3e3ddda988332e17e29d65b5df984b3ee2de' },
]);
const TRIAL_GATEWAY = 'lk_subscription_booking_router_20260804';
const TRIAL_PREVIEW = 'lk_subscription_price_preview_20260908_router';
const TRIAL_EVALUATORS = Object.freeze(['lk_subscription_managed_policy_20260820', 'lk_subscription_price_preview_20260908_evaluate']);

const hash = value => createHash('sha256').update(value).digest('hex');
const compatibilityAnchor = "const RESIDENCY_BOOKING_COMPATIBILITY = Object.freeze({adapterId:'LK1_RESIDENCY_BOOKING',contractVersion:1,\n  capabilityDigest:'sha256:1311a8250083728a2912793d8b6f32ca2d8145920b48c3fbf64280cd0e5da42e'});\n";
const trialHelper = [
  "const RESIDENCY_TRIAL_TRAINING_DIRECTION_IDS = Object.freeze("
    + JSON.stringify([...RESIDENCY_TRIAL_TRAINING_DIRECTION_IDS]) + ");",
  isResidencyTrialTrainingExercise.toString(),
  '',
].join('\n');
const gatewayAnchor = "const residencyEnsure = (ctx,exercise,phase) => {\n  if (!residencyIdentity(ctx)) return null;\n";
const gatewayGuard = gatewayAnchor
  + "  if (resolveCategory(exercise)==='group_training' && isResidencyTrialTrainingExercise(exercise)) {\n"
  + "    return lk1Stop(ctx,'RESIDENCY_TRIAL_TRAINING_EXCLUDED');\n"
  + "  }\n";
const previewAnchor = "if (productId.toLowerCase()===RESIDENCY_PRODUCT_ID) {\n";
const previewGuard = previewAnchor
  + "  if (eventRoute && eventRoute.category==='group_training' && isResidencyTrialTrainingExercise(exercise)) {\n"
  + "    quote(id,'UNAVAILABLE',null,0,0,'RESIDENCY_TRIAL_TRAINING_EXCLUDED');\n"
  + "    continue;\n"
  + "  }\n";
const evaluatorAnchor = "    if (Object.keys(residencyInput.lk1Policy).some(k=>residencyInput.lk1Policy[k]!==proof.rule[k])\n      || residencyInput.usage?.freeFirstEvent?.covered===true) throw Error();";
const evaluatorGuard = "    if (Object.keys(residencyInput.lk1Policy).some(k=>residencyInput.lk1Policy[k]!==proof.rule[k])\n      || residencyInput.usage?.freeFirstEvent?.covered===true\n      || (residencyInput.target?.category==='GROUP_TRAINING' && isResidencyTrialTrainingExercise(residencyInput.target))) throw Error();";

export function composeResidencyTrialExclusion(liveBytes) {
  const live = JSON.parse(liveBytes);
  const byId = new Map(live.map(node => [node.id, node]));
  for (const target of RESIDENCY_TRIAL_TARGETS) {
    const node = byId.get(target.id);
    if (node?.type !== 'function' || typeof node.func !== 'string' || hash(node.func) !== target.sha256) {
      throw new Error('RESIDENCY_TRIAL_PREIMAGE_DRIFT:' + target.id);
    }
  }
  const candidate = [...live];
  const replace = (index, next) => { candidate[index] = { ...candidate[index], func: next }; };
  for (const target of RESIDENCY_TRIAL_TARGETS) {
    const index = live.findIndex(node => node.id === target.id);
    let func = residencyReplace(byId.get(target.id).func, compatibilityAnchor, compatibilityAnchor + trialHelper);
    if (target.id === TRIAL_GATEWAY) func = residencyReplace(func, gatewayAnchor, gatewayGuard);
    else if (target.id === TRIAL_PREVIEW) func = residencyReplace(func, previewAnchor, previewGuard);
    else if (TRIAL_EVALUATORS.includes(target.id)) func = residencyReplace(func, evaluatorAnchor, evaluatorGuard);
    else throw new Error('RESIDENCY_TRIAL_TARGET_UNKNOWN:' + target.id);
    new Function('msg', 'node', 'env', 'global', func);
    replace(index, func);
  }
  const candidateBytes = Buffer.from(JSON.stringify(candidate));
  const contract = buildExactGraphContract({
    liveBytes,
    candidateBytes,
    deploymentId: 'residency-trial-exclusion',
    allowedChanges: RESIDENCY_TRIAL_TARGETS.map(target => ({ id: target.id, fields: ['func'] })),
    allowedAdditionIds: [],
  });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidate, candidateBytes, contract };
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [workspaceArg, workspace, outputArg, output, ...rest] = process.argv.slice(2);
    if (workspaceArg !== '--workspace' || !workspace || outputArg !== '--output-dir' || !output || rest.length) {
      throw new Error('Usage: --workspace /private/live-workspace --output-dir /private/new-candidate');
    }
    const { sourcePath } = verifyWorkspace(workspace, { quiet: true });
    const destination = assertHubOutputPath(output);
    const { candidateBytes, contract } = composeResidencyTrialExclusion(fs.readFileSync(sourcePath));
    fs.mkdirSync(destination, { mode: 0o700 });
    fs.writeFileSync(path.join(destination, 'candidate.json'), candidateBytes, { mode: 0o600, flag: 'wx' });
    fs.writeFileSync(path.join(destination, 'contract.json'), JSON.stringify(contract, null, 2) + '\n',
      { mode: 0o600, flag: 'wx' });
    console.log(JSON.stringify({ changed: RESIDENCY_TRIAL_TARGETS.map(target => target.id) }));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
