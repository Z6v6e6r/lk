#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';
import { verifyWorkspace } from './verify_nodered_source_origin.mjs';

const routerId = 'lk_subscription_price_preview_20260908_router';
const sourceFile = new URL('./nodered_subscription_price_preview_nodes/router.js', import.meta.url);
const start = "  const targetUnresolved = reason => {\n";
const next = '    const upstreamStatus = Number(msg.statusCode);';
const sha = value => createHash('sha256').update(value).digest('hex');

export function composeTournamentStartedPreviewRelease(liveBytes, { expectedSourceSha256, expectedRouterSha256 }) {
  if (!/^[a-f0-9]{64}$/.test(expectedSourceSha256 || '') || !/^[a-f0-9]{64}$/.test(expectedRouterSha256 || '')
    || sha(liveBytes) !== expectedSourceSha256) throw Error('TOURNAMENT_PREVIEW_SOURCE_DRIFT');
  const flow = JSON.parse(liveBytes);
  if (!Array.isArray(flow) || flow.some(node => !node || typeof node.id !== 'string')
    || new Set(flow.map(node => node.id)).size !== flow.length) throw Error('TOURNAMENT_PREVIEW_GRAPH_DRIFT');
  const router = flow.find(node => node.id === routerId);
  if (!router || router.type !== 'function' || router.d || router.disabled || router.outputs !== 6
    || router.wires?.length !== router.outputs || flow.find(node => node.id === router.z)?.disabled
    || sha(router.func || '') !== expectedRouterSha256) throw Error('TOURNAMENT_PREVIEW_ROUTER_DRIFT');

  const tracked = fs.readFileSync(sourceFile, 'utf8');
  const guardStart = tracked.indexOf(start);
  const guardEnd = tracked.indexOf(next, guardStart);
  if (guardStart < 0 || guardEnd <= guardStart + start.length || tracked.split(start).length !== 2
    || router.func.split(start).length !== 2 || router.func.split(start + next).length !== 2) {
    throw Error('TOURNAMENT_PREVIEW_GUARD_DRIFT');
  }
  const reviewedGuard = tracked.slice(guardStart, guardEnd);
  router.func = router.func.replace(start + next, () => reviewedGuard + next);
  new Function('msg', 'node', 'global', 'env', 'flow', 'context', router.func);

  // Match Node-RED's native on-disk serialization for a modified-nodes release.
  const candidateBytes = Buffer.from(JSON.stringify(flow, null, 4));
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: 'tournament-started-price-preview',
    allowedChanges: [{ id: routerId, fields: ['func'] }], allowedAdditionIds: [] });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract, routerSha256: sha(router.func) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [workspacePath, directory, sourceCommit, expectedSourceSha256, expectedRouterSha256] = process.argv.slice(2);
  const workspace = verifyWorkspace(workspacePath, { quiet: true });
  const repo = fileURLToPath(new URL('../', import.meta.url)).replace(/\/$/, '');
  const git = args => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  if (!/^[a-f0-9]{40}$/.test(sourceCommit || '') || git(['rev-parse', 'HEAD']) !== sourceCommit
    || git(['status', '--porcelain'])) throw Error('TOURNAMENT_PREVIEW_CLEAN_HEAD_REQUIRED');
  if (!path.isAbsolute(directory || '') || fs.realpathSync(directory) !== directory
    || !fs.statSync(directory).isDirectory() || (fs.statSync(directory).mode & 0o077)
    || [repo, workspace.workspace].some(root => directory === root || directory.startsWith(root + path.sep))) {
    throw Error('TOURNAMENT_PREVIEW_PRIVATE_OUTPUT_REQUIRED');
  }
  const packet = composeTournamentStartedPreviewRelease(fs.readFileSync(workspace.sourcePath),
    { expectedSourceSha256, expectedRouterSha256 });
  fs.writeFileSync(path.join(directory, 'candidate.flow.json'), packet.candidateBytes, { flag: 'wx', mode: 0o600 });
  fs.writeFileSync(path.join(directory, 'contract.json'), JSON.stringify(packet.contract, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ sourceCommit, routerSha256: packet.routerSha256,
    candidateSha256: packet.contract.candidateSha256 }));
}
