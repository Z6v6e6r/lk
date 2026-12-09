#!/usr/bin/env node
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { residencyPreviewContextFailure, validateResidencyBookingContext } from './lib/residencyBookingContext.mjs';
import { residencyReplace } from './lib/residencyBookingSources.mjs';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';
import { assertHubOutputPath } from './patch_live_lk1_hub.mjs';
import { verifyWorkspace } from './verify_nodered_source_origin.mjs';

const routerId = 'lk_subscription_price_preview_20260908_router';
const installedRouterSha = '62f5a938119df148a8605d1db02fd35aa93e28bf1244a378ceca1b69ae64aa7e';

export function composeResidencyJoinTerm(liveBytes) {
  const live = JSON.parse(liveBytes);
  const index = live.findIndex(node => node.id === routerId);
  const router = live[index];
  if (router?.type !== 'function' || typeof router.func !== 'string'
    || createHash('sha256').update(router.func).digest('hex') !== installedRouterSha) {
    throw new Error('RESIDENCY_JOIN_TERM_PREIMAGE_DRIFT');
  }
  const start = router.func.indexOf('function validateResidencyBookingContext(');
  const end = router.func.indexOf('\n\nconst canonical = ', start);
  if (start < 0 || end <= start) throw new Error('RESIDENCY_JOIN_TERM_VALIDATOR_ANCHOR_DRIFT');
  const validator = [validateResidencyBookingContext, residencyPreviewContextFailure].map(fn => fn.toString()).join('\n\n');
  let func = router.func.slice(0, start) + validator + router.func.slice(end);
  func = residencyReplace(func, "catch {failure='RESIDENCY_BOOKING_CONTEXT_INVALID';}",
    'catch (error) {failure=residencyPreviewContextFailure(error);}');
  func = residencyReplace(func, "catch {quote(id,'UNAVAILABLE',null,0,0,'RESIDENCY_BOOKING_CONTEXT_INVALID');continue;}",
    "catch (error) {quote(id,'UNAVAILABLE',null,0,0,residencyPreviewContextFailure(error));continue;}");
  new Function('msg', 'global', 'env', 'node', func);
  const candidate = [...live];
  candidate[index] = { ...router, func };
  const candidateBytes = Buffer.from(JSON.stringify(candidate));
  const contract = buildExactGraphContract({
    liveBytes,
    candidateBytes,
    deploymentId: 'residency-join-term',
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
    const { candidateBytes, contract } = composeResidencyJoinTerm(fs.readFileSync(sourcePath));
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
