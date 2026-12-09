#!/usr/bin/env node
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  withResidencyJoinBookingRecovery,
  withResidencyJoinPreviewRecovery,
} from './lib/residencyJoinProof.mjs';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';
import { assertHubOutputPath } from './patch_live_lk1_hub.mjs';
import { verifyWorkspace } from './verify_nodered_source_origin.mjs';

const targets = new Map([
  ['lk_subscription_booking_router_20260804', {
    sha: 'b39d3fdd51258900b3474ffa35a5ab06992860fae206bfd6a9dc4ca4ea592eeb',
    compose: withResidencyJoinBookingRecovery,
  }],
  ['lk_subscription_price_preview_20260908_router', {
    sha: '5b856785e094f8ffc9512db7097c367b6a4fc4442129cf4a7e8ae5d8408f52f5',
    compose: withResidencyJoinPreviewRecovery,
  }],
]);

export function composeResidencyJoinProof(liveBytes) {
  const live = JSON.parse(liveBytes);
  for (const [id, { sha }] of targets) {
    const node = live.find(candidate => candidate.id === id);
    if (node?.type !== 'function' || typeof node.func !== 'string'
      || createHash('sha256').update(node.func).digest('hex') !== sha) {
      throw new Error(`RESIDENCY_JOIN_PROOF_PREIMAGE_DRIFT:${id}`);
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
    deploymentId: 'residency-join-proof',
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
    const { candidateBytes, contract } = composeResidencyJoinProof(fs.readFileSync(sourcePath));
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
