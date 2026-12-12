import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';
import { verifyWorkspace } from './verify_nodered_source_origin.mjs';

const routerId = 'lk_subscription_booking_router_20260804';
const routerPreimages = new Map([
  ['e544955ea5927a5f495c59431deaf7a1106719299fa370bdcc6e3a63693741bc', 8],
  // The installed #633 adds a ninth output for reading a completed game leave.
  ['227b0272189247adbf409c80d75dd16bcd16fa428693e3fabb8194c522352a94', 9],
  // The installed #638 keeps that output and updates Residency CREATE verification.
  ['bd257e89fd38c4a6b28a5be2bf61b055f807b7d3247d0caf5b6ed1e061aafcff', 9],
]);
const finalizerId = 'lk_subscription_booking_finalize_20260804';
const finalizerPreimage = 'ca89b1eb8fbbf79d40c4e74e82d3c6c1759183d645a3838cb2aea9e22a1e0885';
const sha = value => createHash('sha256').update(value).digest('hex');
const helpers = fs.readFileSync(new URL('./nodered_lk1_hub_nodes/daily_visit_pre_dispatch_release.js', import.meta.url), 'utf8');

const replace = (source, before, after) => {
  if (source.split(before).length !== 2) throw Error('Daily visit pre-dispatch release anchor drift');
  return source.replace(before, () => after);
};

const releaseSteps = `if (ctx.step === "lk1_pre_dispatch_release_saved") {
  // Even an ambiguous ACK can be resolved by a read. Never replay the write or
  // proceed to Viva from this continuation.
  return lk1Find(ctx, "lk1_pre_dispatch_release_read", { _id: ctx.operationKey });
}
if (ctx.step === "lk1_pre_dispatch_release_read") {
  const operation = Array.isArray(msg.payload) && msg.payload.length === 1 ? msg.payload[0] : null;
  const proof = ctx.lk1PreDispatchProof;
  if (msg.error || !proof || operation?._id !== ctx.operationKey
    || lk1PreDispatchReleaseId(operation) !== \`pre-dispatch:\${ctx.operationId}\`
    || JSON.stringify(operation.lk1.dailyVisitPreDispatchRelease) !== JSON.stringify(proof)) {
    return lk1Stop(ctx, "LK1_PRE_DISPATCH_RELEASE_UNVERIFIED");
  }
  return lk1PreDispatchResponse(ctx);
}
`;

export function patchDailyVisitPreDispatchRelease(source) {
  const mongoUpdate = 'const prepareMongoUpdate = (ctx, step, query, update) => {';
  let patched = replace(source, mongoUpdate, helpers + '\n' + mongoUpdate);

  const preaccept = '  const isCreatePreflight = ctx.caller === "split_create_preflight";\n  return prepareMongoUpdate(ctx, "operation_preaccept", {';
  patched = replace(patched, preaccept,
    '  delete ctx.lk1PreDispatchPreacceptAck;\n  ctx.lk1PreDispatchPreaccept = lk1PreDispatchContext(ctx) ? now.toISOString() : null;\n' + preaccept);
  const preacceptAck = '    return finishPending(ctx, "Не удалось подтвердить владельца атомарной операции");\n  }';
  patched = replace(patched, preacceptAck,
    preacceptAck + '\n  if (ctx.lk1PreDispatchPreaccept) ctx.lk1PreDispatchPreacceptAck = true;');
  const noToken = '    return prepareFailedUpdate(ctx, 503, "Сервисный токен Viva временно недоступен", "VIVA_SERVICE_TOKEN_UNAVAILABLE");';
  patched = replace(patched, noToken, '    const release = lk1PreDispatchRelease(ctx);\n    if (release) return release;\n' + noToken);

  const rejoinPredecessor = 'if (ctx.step === "lk1_http_rejoin_predecessor_find") {';
  patched = replace(patched, rejoinPredecessor, releaseSteps + rejoinPredecessor);
  const find = 'const lk1Find = (ctx, step, query) => {\n  ctx.step = step;\n  msg._subscriptionBooking = ctx;\n  msg.payload = query;';
  patched = replace(patched, find, `const lk1Find = (ctx, step, query) => {
  ctx.step = step;
  msg._subscriptionBooking = ctx;
  const releaseRead = ["lk1_daily_visit_owner", "lk1_pre_dispatch_release_read"].includes(step);
  const httpRejoinRead = ctx.caller === "http" && ctx.action === "book"
    && ["lk1_ingress_operation_find", "lk1_http_rejoin_predecessor_find"].includes(step);
  msg.payload = releaseRead || httpRejoinRead ? [query, { readConcern: { level: "majority" } }] : query;`);
  patched = replace(patched,
    '  if (!released && !lk1SeatReleasedOperation(owner) && !lk1ReconciledVerified(ctx, owner)) {',
    '  if (!released && !lk1PreDispatchReleaseId(owner) && !lk1SeatReleasedOperation(owner) && !lk1ReconciledVerified(ctx, owner)) {');
  patched = replace(patched, '  // No timeout/FAILED takeover: a failed owner can still retry its own operation.',
    '  // Timeout or FAILED alone never permits takeover. A pre-dispatch release is terminal.');

  const rejoinProof = '    && typeof lk1FreeReturnedOperation === "function" && (lk1FreeReturnedOperation(operation) || lk1SeatReleasedOperation(operation) || lk1LegacyVerified(ctx, operation))';
  patched = replace(patched, rejoinProof,
    '    && (lk1PreDispatchReleaseId(operation) || (typeof lk1FreeReturnedOperation === "function"\n      && (lk1FreeReturnedOperation(operation) || lk1SeatReleasedOperation(operation) || lk1LegacyVerified(ctx, operation))))');
  const rejoinLink = '    bookingId: previous.bookingId, releaseOperationId: previous.lk1.cancelledAllowanceRelease?.proofId';
  patched = replace(patched, rejoinLink,
    '    bookingId: previous.bookingId, releaseOperationId: lk1PreDispatchReleaseId(previous) || previous.lk1.cancelledAllowanceRelease?.proofId');
  const rejoinResponse = '      if (!lk1HttpReleaseAllowsRejoin(operation)) return lk1Stop(ctx, "LK1_RELEASE_RECONCILIATION_REQUIRED");';
  return replace(patched, rejoinResponse,
    rejoinResponse + '\n      if (lk1PreDispatchReleaseId(operation)) return lk1PreDispatchResponse(ctx);');
}

export function patchDailyVisitPreDispatchFinalizer(source) {
  const capacityCheck = 'if (ctx?.lk1) {\n  const capacity = ctx.lk1CapacityRefusal;';
  return replace(source, capacityCheck, `if (responseStatus === 409
  && ["lk1_pre_dispatch_release_read", "lk1_ingress_operation_find"].includes(ctx?.step)
  && ctx.caller === "http" && ctx.action === "book"
  && payload.details?.code === "SUBSCRIPTION_BOOKING_RELEASED"
  && payload.details.operationId === ctx.operationId
  && typeof payload.details.nextOperationId === "string"
  && ctx.lk1PreDispatchResponseBinding === JSON.stringify([ctx.tenantKey, ctx.actorClientId,
    ctx.clientSubscriptionId, ctx.exerciseId, ctx.operationId, payload.details.nextOperationId])) {
  return [null, msg];
}

` + capacityCheck);
}

export function composeDailyVisitPreDispatchRelease(liveBytes) {
  const flow = JSON.parse(liveBytes);
  if (!Array.isArray(flow)) throw Error('Expected a Node-RED flow array');
  const changes = [
    { id: routerId, preimages: routerPreimages, patch: patchDailyVisitPreDispatchRelease },
    { id: finalizerId, preimages: new Map([[finalizerPreimage, 2]]), patch: patchDailyVisitPreDispatchFinalizer },
  ];
  for (const { id, preimages, patch } of changes) {
    const nodes = flow.filter(node => node.id === id);
    const node = nodes[0];
    const outputs = typeof node?.func === 'string' ? preimages.get(sha(node.func)) : undefined;
    if (nodes.length !== 1 || node.type !== 'function' || node.d || node.disabled
      || outputs === undefined || node.outputs !== outputs || node.wires?.length !== outputs) {
      throw Error('Daily visit pre-dispatch release function preimage drift: ' + id);
    }
    node.func = patch(node.func);
    new Function('msg', 'node', 'global', 'env', 'flow', node.func);
  }
  const candidateBytes = Buffer.from(JSON.stringify(flow, null, 2) + '\n');
  const contract = buildExactGraphContract({ liveBytes, candidateBytes,
    deploymentId: 'lk1-daily-visit-pre-dispatch-release', allowedAdditionIds: [],
    allowedChanges: changes.map(({ id }) => ({ id, fields: ['func'] })) });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract, gatewaySha256: sha(flow.find(node => node.id === routerId).func) };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  if (process.argv.length !== 3) throw Error('Expected one verified private live-flow workspace');
  const workspace = verifyWorkspace(process.argv[2], { quiet: true });
  const liveBytes = fs.readFileSync(workspace.sourcePath);
  if (sha(liveBytes) !== workspace.sourceSha256) throw Error('Verified flow bytes drifted');
  const built = composeDailyVisitPreDispatchRelease(liveBytes);
  fs.writeFileSync(path.join(workspace.workspace, 'daily-visit-pre-dispatch-candidate.json'),
    built.candidateBytes, { mode: 0o600, flag: 'wx' });
  fs.writeFileSync(path.join(workspace.workspace, 'daily-visit-pre-dispatch-contract.json'),
    JSON.stringify(built.contract, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  console.log(JSON.stringify({ candidateSha256: sha(built.candidateBytes), gatewaySha256: built.gatewaySha256 }));
}
