#!/usr/bin/env node
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { residencyReplace } from './lib/residencyBookingSources.mjs';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';
import { assertHubOutputPath } from './patch_live_lk1_hub.mjs';
import { verifyWorkspace } from './verify_nodered_source_origin.mjs';

const routerId = 'lk_subscription_booking_router_20260804';
const installedRouterSha = '96c563dd3d170624d41a5b87f4204cc1680a691d01dad4eb46763280937c4607';

export function withPaidJoinWindow(source) {
  const anchor = 'const residencyNewCreateWindow = (ctx, row, exercise) => {';
  // Both the initial money read and the pre-write recheck use the same binding.
  const helper = `const residencyNewGameWindow = (ctx, row, exercise) => {
  if (ctx.managedAction !== "JOIN_GAME") return residencyNewCreateWindow(ctx, row, exercise);
  if (!residencyIdentity(ctx) || !lk1GameCapacityJoin(ctx) || ctx.step !== "lk1_money_owned_subscriptions"
    || resolveCategory(exercise) !== "open_game" || (exercise.id || exercise.exerciseId || exercise.uuid) !== ctx.exerciseId
    || row.status !== "NEW" || row.activationDate != null || row.expirationDate != null
    || row.holdUntil || row.frozenUntil || row.frozenAt || row.isFrozen === true || row.refundedAt) return null;
  try {
    return validateResidencyBookingContext(ctx.residencyContext, ctx.clientSubscriptionId,
      Date.now(), residencyTarget(ctx, exercise), "JOIN_GAME").binding;
  } catch {
    return null;
  }
};
`;
  source = residencyReplace(source, '!residencyNewCreateWindow(ctx, row, exercise)',
    '!residencyNewGameWindow(ctx, row, exercise)');
  source = residencyReplace(source, 'const residencyPurchaseWindow = residencyNewCreateWindow(ctx, subscription, exercise);',
    'const residencyPurchaseWindow = residencyNewGameWindow(ctx, subscription, exercise);');
  return residencyReplace(source, anchor, helper + anchor);
}

export function composeResidencyPaidJoin(liveBytes) {
  const live = JSON.parse(liveBytes);
  const index = live.findIndex(node => node.id === routerId);
  const router = live[index];
  if (router?.type !== 'function' || typeof router.func !== 'string'
    || createHash('sha256').update(router.func).digest('hex') !== installedRouterSha) {
    throw new Error('RESIDENCY_PAID_JOIN_PREIMAGE_DRIFT');
  }
  const func = withPaidJoinWindow(router.func);
  new Function('msg', 'global', 'env', 'node', func);
  const candidate = [...live];
  candidate[index] = { ...router, func };
  const candidateBytes = Buffer.from(JSON.stringify(candidate));
  const contract = buildExactGraphContract({
    liveBytes,
    candidateBytes,
    deploymentId: 'residency-paid-join',
    allowedChanges: [{ id: routerId, fields: ['func'] }],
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
    const { candidateBytes, contract } = composeResidencyPaidJoin(fs.readFileSync(sourcePath));
    fs.mkdirSync(destination, { mode: 0o700 });
    fs.writeFileSync(path.join(destination, 'candidate.json'), candidateBytes, { mode: 0o600, flag: 'wx' });
    fs.writeFileSync(path.join(destination, 'contract.json'), JSON.stringify(contract, null, 2) + '\n',
      { mode: 0o600, flag: 'wx' });
    console.log(JSON.stringify({ changed: [routerId] }));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
