import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';
import { assertHubOutputPath } from './patch_live_lk1_hub.mjs';
import { verifyWorkspace } from './verify_nodered_source_origin.mjs';

export const ROUTER_ID = 'lk_subscription_booking_router_20260804';
export const SOURCE_SHA256 = 'd9fd7071169f75b7adc45336205e1dea8d01a9138eba401f888fafd515fb6631';
const INGRESS = 'if (ctx.step === "lk1_ingress_operation_find") {';
const REPLAY = '    ctx.confirmedBookingId = operation.bookingId;\n    // Split join/create only:';
const BRANCH_END = '    // Split join/create only:';
const sha256 = value => createHash('sha256').update(value).digest('hex');
const gatewaySource = () => fs.readFileSync(new URL('./nodered_lk1_hub_nodes/gateway.js', import.meta.url), 'utf8');

function replaceOnce(source, before, after) {
  if (source.split(before).length !== 2) throw new Error('Split CREATE replay anchor drift');
  return source.replace(before, () => after);
}

function sourceSection(source, start, end) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first + start.length);
  if (first < 0 || last < 0) throw new Error('Split CREATE replay source section missing');
  return source.slice(first, last);
}

export function composeSplitCreateReplay(liveBytes) {
  if (sha256(liveBytes) !== SOURCE_SHA256) throw new Error('Split CREATE replay flow preimage drift');
  const live = JSON.parse(liveBytes);
  const router = live.find(node => node.id === ROUTER_ID);
  if (router?.type !== 'function') throw new Error('Split CREATE replay router missing');
  const source = gatewaySource();
  const replayCheck = sourceSection(source, '// Read-only CREATE replays must verify', INGRESS);
  const replayBranch = sourceSection(source, '    ctx.confirmedBookingId = operation.bookingId;\n'
    + '    if (ctx.caller === "split_create_readonly_preflight") {', BRANCH_END);
  const withCheck = replaceOnce(router.func, INGRESS, replayCheck + INGRESS);
  const func = replaceOnce(withCheck, REPLAY, replayBranch + BRANCH_END);
  new Function('msg', 'node', 'env', 'global', 'context', func);
  const candidate = live.map(node => node.id === ROUTER_ID ? { ...node, func } : node);
  const candidateBytes = Buffer.from(JSON.stringify(candidate));
  const contract = buildExactGraphContract({
    liveBytes, candidateBytes, deploymentId: 'split-create-replay-booking-check',
    allowedChanges: [{ id: ROUTER_ID, fields: ['func'] }], allowedAdditionIds: [],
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
    const { candidateBytes, contract } = composeSplitCreateReplay(fs.readFileSync(sourcePath));
    fs.mkdirSync(destination, { mode: 0o700 });
    fs.writeFileSync(path.join(destination, 'candidate.json'), candidateBytes, { mode: 0o600, flag: 'wx' });
    fs.writeFileSync(path.join(destination, 'contract.json'), JSON.stringify(contract, null, 2) + '\n',
      { mode: 0o600, flag: 'wx' });
    console.log(JSON.stringify({ changed: [ROUTER_ID] }));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
