#!/usr/bin/env node
// Source-preserving price preview read optimization. Never calls a provider or deploys a flow.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { verifyWorkspace } from './verify_nodered_source_origin.mjs';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
import { preparePreviewUsageCandidate, previewRouterId, installedRouterHash } from './lib/previewUsageReads.mjs';

export function composePreviewUsageRelease(liveBytes, { release, expectedSourceSha256 }) {
  const sha = value => crypto.createHash('sha256').update(value).digest('hex');
  if (sha(liveBytes) !== expectedSourceSha256) throw Error('Preview source changed');
  const flow = preparePreviewUsageCandidate(JSON.parse(liveBytes));
  const router = flow.find(node => node.id === previewRouterId);
  new Function(router.func);
  const candidateBytes = Buffer.from(JSON.stringify(flow, null, 2) + '\n');
  const contract = buildExactGraphContract({ liveBytes, candidateBytes,
    deploymentId: 'preview-usage-reads-117', allowedChanges: [{ id: previewRouterId, fields: ['func'] }], allowedAdditionIds: [] });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract, report: { sourceCommit: release,
    sourceSha256: sha(liveBytes), candidateSha256: sha(candidateBytes),
    sourceRouterSha256: installedRouterHash, routerSha256: sha(router.func),
    nodeCount: flow.length, changedNodeCount: 1, changedFields: ['func'],
    lifecyclePreserved: true, topologyPreserved: true,
    newProviderRequests: 0, liveMutationPerformed: false } };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [workspace, directory, release, expectedSourceSha256] = process.argv.slice(2);
  const verified = verifyWorkspace(workspace, { quiet: true });
  const repository = path.dirname(root);
  const git = args => execFileSync('git', args, { cwd: repository, encoding: 'utf8' }).trim();
  if (git(['rev-parse', 'HEAD']) !== release || git(['status', '--porcelain'])) throw Error('PREVIEW_USAGE_CLEAN_HEAD_REQUIRED');
  if (!path.isAbsolute(directory) || fs.realpathSync(directory) !== directory
    || directory === repository || directory.startsWith(repository + '/')
    || directory === verified.workspace || directory.startsWith(verified.workspace + '/')
    || (fs.statSync(directory).mode & 0o077)) throw Error('PREVIEW_USAGE_PRIVATE_OUTPUT_REQUIRED');
  const packet = composePreviewUsageRelease(fs.readFileSync(verified.sourcePath), { release, expectedSourceSha256 });
  for (const [name, data] of [['candidate.flow.json', packet.candidateBytes],
    ['contract.json', JSON.stringify(packet.contract, null, 2)], ['report.json', JSON.stringify(packet.report, null, 2)]]) {
    fs.writeFileSync(path.join(directory, name), data, { flag: 'wx', mode: 0o600 });
  }
  console.log(JSON.stringify(packet.report));
}
