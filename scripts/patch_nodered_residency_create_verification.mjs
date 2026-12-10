#!/usr/bin/env node
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  composeResidencyCreateVerificationBooking,
  composeResidencyCreateVerificationPreview,
} from './lib/residencyBookingCreateVerificationSources.mjs';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';
import { assertHubOutputPath } from './patch_live_lk1_hub.mjs';
import { verifyWorkspace } from './verify_nodered_source_origin.mjs';

const targets = new Map([
  ['lk_subscription_booking_router_20260804', {
    sha: '227b0272189247adbf409c80d75dd16bcd16fa428693e3fabb8194c522352a94',
    compose: composeResidencyCreateVerificationBooking,
  }],
  ['lk_subscription_price_preview_20260908_router', {
    sha: 'ada4fd8dedd4ecc8f2811a1ad74e2b1037ea219ee7949abd2a1ba0ed0b4a6a28',
    compose: composeResidencyCreateVerificationPreview,
  }],
]);

export function composeResidencyCreateVerification(liveBytes) {
  const live = JSON.parse(liveBytes);
  for (const [id, { sha }] of targets) {
    const node = live.find(candidate => candidate.id === id);
    if (node?.type !== 'function' || typeof node.func !== 'string'
      || createHash('sha256').update(node.func).digest('hex') !== sha) {
      throw new Error(`RESIDENCY_CREATE_VERIFICATION_PREIMAGE_DRIFT:${id}`);
    }
  }
  const candidate = live.map(node => {
    const target = targets.get(node.id);
    if (!target) return node;
    const func = target.compose(node.func);
    new Function('msg', 'node', 'global', 'env', func);
    return { ...node, func };
  });
  const candidateBytes = Buffer.from(JSON.stringify(candidate));
  const contract = buildExactGraphContract({
    liveBytes,
    candidateBytes,
    deploymentId: 'residency-create-verification',
    allowedChanges: [...targets.keys()].map(id => ({ id, fields: ['func'] })),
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
    const { candidateBytes, contract } = composeResidencyCreateVerification(fs.readFileSync(sourcePath));
    fs.mkdirSync(destination, { mode: 0o700 });
    fs.writeFileSync(path.join(destination, 'candidate.json'), candidateBytes, { mode: 0o600, flag: 'wx' });
    fs.writeFileSync(path.join(destination, 'contract.json'), JSON.stringify(contract, null, 2) + '\n',
      { mode: 0o600, flag: 'wx' });
    console.log(JSON.stringify({ changed: [...targets.keys()] }));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
