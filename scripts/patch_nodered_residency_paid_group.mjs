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
const installedRouterSha = '13061a30637085a77684e70fdf7b44fe84c8f0655d22dfa75d6662506012ece7';

export function withPaidGroupWindow(source) {
  const anchor = 'const residencyNewGameWindow = (ctx, row, exercise) => {';
  // The initial HTTP read precedes assignment of managedAction. Use the server
  // exercise on both reads, retaining the existing split CREATE/JOIN guards.
  const helper = `const residencyNewPurchaseWindow = (ctx, row, exercise) => {
  if (ctx.caller !== "http") return residencyNewGameWindow(ctx, row, exercise);
  if (ctx.action !== "book" || ctx.step !== "lk1_money_owned_subscriptions"
    || ctx.trainingRegistration || ctx.managedCreateBinding || ctx.managedJoinV2
    || (ctx.managedAction != null && ctx.managedAction !== "BOOK_GROUP_TRAINING")
    || !residencyIdentity(ctx) || resolveCategory(exercise) !== "group_training"
    || (exercise.id || exercise.exerciseId || exercise.uuid) !== ctx.exerciseId
    || row.status !== "NEW" || row.activationDate != null || row.expirationDate != null
    || [row.client?.uuid, row.client?.clientId].some(id => id != null && id !== ctx.actorClientId)
    || [row.isFrozen, row.refunded, row.cancelled, row.canceled].some(flag => flag != null && flag !== false)
    || row.holdUntil || row.frozenUntil || row.frozenAt || row.cancelledAt || row.canceledAt || row.refundedAt
    || row.cancellationDate || [row.state, row.processingStatus].some(value => /CANCEL|VOID|REVOK/i.test(String(value ?? "")))
    || (row.refundSum != null && row.refundSum !== 0) || (row.refundStatus != null && row.refundStatus !== "NONE")
    || (row.transactionRefunds != null && (!Array.isArray(row.transactionRefunds)
      || row.transactionRefunds.some(refund => refund?.status !== "FAILED")))) return null;
  try {
    return validateResidencyBookingContext(ctx.residencyContext, ctx.clientSubscriptionId,
      Date.now(), residencyTarget(ctx, exercise), "BOOK_GROUP_TRAINING").binding;
  } catch {
    return null;
  }
};
`;
  source = residencyReplace(source, '!residencyNewGameWindow(ctx, row, exercise)',
    '!residencyNewPurchaseWindow(ctx, row, exercise)');
  source = residencyReplace(source, 'const residencyPurchaseWindow = residencyNewGameWindow(ctx, subscription, exercise);',
    'const residencyPurchaseWindow = residencyNewPurchaseWindow(ctx, subscription, exercise);');
  return residencyReplace(source, anchor, helper + anchor);
}

export function composeResidencyPaidGroup(liveBytes) {
  const live = JSON.parse(liveBytes);
  const index = live.findIndex(node => node.id === routerId);
  const router = live[index];
  if (router?.type !== 'function' || typeof router.func !== 'string'
    || createHash('sha256').update(router.func).digest('hex') !== installedRouterSha) {
    throw new Error('RESIDENCY_PAID_GROUP_PREIMAGE_DRIFT');
  }
  const func = withPaidGroupWindow(router.func);
  new Function('msg', 'global', 'env', 'node', func);
  const candidate = [...live];
  candidate[index] = { ...router, func };
  const candidateBytes = Buffer.from(JSON.stringify(candidate));
  const contract = buildExactGraphContract({
    liveBytes,
    candidateBytes,
    deploymentId: 'residency-paid-group',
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
    const { candidateBytes, contract } = composeResidencyPaidGroup(fs.readFileSync(sourcePath));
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
