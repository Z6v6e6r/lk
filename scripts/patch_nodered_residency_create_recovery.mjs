#!/usr/bin/env node
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { composeResidencyCreateRecoveryRouter } from './lib/residencyBookingCreateRecoverySources.mjs';
import { SPLIT_CREATE_RESULT_IDS, splitCreateResultFunctionSource } from './lib/splitCreateResultFlow.mjs';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';
import { assertHubOutputPath } from './patch_live_lk1_hub.mjs';
import { ROUTER_ID } from './patch_nodered_residency_create_admission.mjs';
import { verifyWorkspace } from './verify_nodered_source_origin.mjs';

const targets = new Map([
  [ROUTER_ID, {
    sha: '4c5da05cae232ceee4685b8efe1bfc021c5291dbcf99ef3ad7c90732c41a8c8c',
    compose: composeResidencyCreateRecoveryRouter,
  }],
  [SPLIT_CREATE_RESULT_IDS.handler, {
    sha: '488682a8f23c1c1b0e6a48f803264dd163b3b831169d96d801054a8e8af9b757',
    compose: splitCreateResultFunctionSource,
  }],
]);

export function composeResidencyCreateRecovery(liveBytes) {
  const live = JSON.parse(liveBytes);
  for (const [id, { sha }] of targets) {
    const node = live.find(candidate => candidate.id === id);
    if (node?.type !== 'function' || typeof node.func !== 'string'
      || createHash('sha256').update(node.func).digest('hex') !== sha) {
      throw new Error(`RESIDENCY_CREATE_RECOVERY_PREIMAGE_DRIFT:${id}`);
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
    liveBytes, candidateBytes, deploymentId: 'residency-create-recovery',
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
    const { candidateBytes, contract } = composeResidencyCreateRecovery(fs.readFileSync(sourcePath));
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
