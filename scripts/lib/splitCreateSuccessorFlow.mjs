import { createHash } from 'node:crypto';
import { createSplitCreateSuccessorProtocol } from './splitCreateSuccessor.mjs';
import { SPLIT_CREATE_RESULT_IDS, SPLIT_CREATE_RESULT_PATH, splitCreateResultFunctionSource } from './splitCreateResultFlow.mjs';
import { buildExactGraphContract, validateReviewedFlowContract } from '../nodered_reviewed_flow_deploy/runtime_contract.mjs';

const gatewayId = 'lk_subscription_booking_router_20260804';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const ingress = 'if (ctx.step === "lk1_ingress_operation_find") {';
const lookup = 'const lk1ReadonlyLookup = (value) => {';
const find = 'const lk1Find = (ctx, step, query) => {';
const ingressOwner = '  const operation = msg.payload[0];\n  if (!operation && msg.payload.length === 0) {';

function replaceOnce(source, before, after) {
  if (source.split(before).length !== 2) throw Error('Split CREATE successor gateway anchor drift');
  return source.replace(before, () => after);
}

const readonlyLookup = `const lk1ReadonlyLookup = value => {
  const ctx = value._subscriptionBooking;
  if (ctx?.lk1IngressReplay !== true || typeof ctx.actorClientId !== "string" || !ctx.actorClientId
    || !/^[A-Za-z0-9_-]+$/.test(ctx.tenantKey || "") || !/^[A-Za-z0-9._:-]{8,200}$/.test(ctx.operationId || "")
    || !isObj(value.payload) || Object.keys(value.payload).length !== 1) return false;
  if (ctx.step === "lk1_ingress_operation_find") return value.payload._id === lk1CreateOperationKey(ctx, ctx.operationId);
  if (!lk1CreateRetryContext(ctx)) return false;
  if (ctx.step === "lk1_create_retry_previous") {
    const previousId = lk1CreateSuccessor.previous(ctx.operationId);
    return !!previousId && value.payload._id === lk1CreateOperationKey(ctx, previousId);
  }
  const old = ctx.lk1CreateRelease;
  if (!old) return false;
  if (ctx.step === "lk1_create_retry_job") return value.payload._id === lk1CreateSuccessor.jobKey(old);
  return ctx.step === "lk1_create_retry_recheck" && value.payload._id === old._id;
};
`;

const gatewaySteps = `const lk1ReadCreateRelease = (ctx, op, operationId) => {
  const key = lk1CreateSuccessor.jobKey(op);
  if (!key || !lk1ReplayIdentityMatches({ ...ctx, operationId }, op, operationId)) {
    return lk1Stop(ctx, "LK1_CREATE_RETRY_RELEASE_UNVERIFIED");
  }
  ctx.lk1CreateRelease = op;
  return lk1Find(ctx, "lk1_create_retry_job", { _id: key });
};
if (["lk1_create_retry_previous", "lk1_create_retry_job", "lk1_create_retry_transaction", "lk1_create_retry_recheck"].includes(ctx.step)) {
  if (!lk1CreateRetryContext(ctx) || ctx.lk1IngressReplay !== true || msg.error) {
    return lk1Stop(ctx, "LK1_CREATE_RETRY_RELEASE_UNVERIFIED");
  }
  const previousId = lk1CreateSuccessor.previous(ctx.operationId);
  if (ctx.step === "lk1_create_retry_previous") {
    if (!previousId || !Array.isArray(msg.payload) || msg.payload.length !== 1) {
      return lk1Stop(ctx, "LK1_CREATE_RETRY_RELEASE_UNVERIFIED");
    }
    return lk1ReadCreateRelease(ctx, msg.payload[0], previousId);
  }
  const old = ctx.lk1CreateRelease;
  if (!lk1CreateSuccessor.jobKey(old) || ![ctx.operationId, previousId].includes(old.operationId)) {
    return lk1Stop(ctx, "LK1_CREATE_RETRY_RELEASE_UNVERIFIED");
  }
  if (ctx.step === "lk1_create_retry_job") {
    if (!Array.isArray(msg.payload) || msg.payload.length !== 1 || !lk1CreateSuccessor.jobMatches(old, msg.payload[0])) {
      return lk1Stop(ctx, "LK1_CREATE_RETRY_RELEASE_UNVERIFIED");
    }
    return prepareAdminGet(ctx, "lk1_create_retry_transaction", "/api/v1/transactions/" + encodeURIComponent(old.lk1.transactionId));
  }
  if (ctx.step === "lk1_create_retry_transaction") {
    if (msg.statusCode !== 200 || !lk1CreateSuccessor.transactionMatches(old, msg.payload, Date.now())) {
      return lk1Stop(ctx, "LK1_CREATE_RETRY_RELEASE_UNVERIFIED");
    }
    return lk1Find(ctx, "lk1_create_retry_recheck", { _id: old._id });
  }
  if (!Array.isArray(msg.payload) || msg.payload.length !== 1 || JSON.stringify(msg.payload[0]) !== JSON.stringify(old)) {
    return lk1Stop(ctx, "LK1_CREATE_RETRY_RELEASE_UNVERIFIED");
  }
  delete ctx.lk1CreateRelease;
  if (old.operationId === ctx.operationId) {
    return finishError(ctx, 409, "Предыдущая запись отменена. Начните новую запись.", lk1CreateSuccessor.retryDetails(old.operationId));
  }
  // This is the explicit successor request. Run the normal quote and reservation checks.
  delete ctx.lk1IngressReplay;
  ctx.step = "lk1_profile_continue";
}
`;

const ingressHooks = `  const operation = msg.payload[0];
  if (lk1CreateRetryContext(ctx)) {
    if (operation?.state === "RELEASED" && lk1CreateSuccessor.identity(ctx.operationId)) {
      return lk1ReadCreateRelease(ctx, operation, ctx.operationId);
    }
    const previousId = lk1CreateSuccessor.previous(ctx.operationId);
    if (!operation && previousId) {
      return lk1Find(ctx, "lk1_create_retry_previous", { _id: lk1CreateOperationKey(ctx, previousId) });
    }
  }
  if (!operation && msg.payload.length === 0) {`;

export function patchSplitCreateSuccessorGateway(source) {
  const start = source.indexOf(lookup);
  const end = source.indexOf(find, start + lookup.length);
  if (start < 0 || end < 0 || source.indexOf(lookup, start + lookup.length) >= 0
    || !source.slice(start, end).includes('ctx?.step === "lk1_ingress_operation_find"')
    || !source.includes('const lk1ReplayIdentityMatches =')) throw Error('Split CREATE successor read fence drift');
  const helpers = `const lk1CreateSuccessor = (${createSplitCreateSuccessorProtocol.toString()})();
const lk1CreateOperationKey = (ctx, id) => \`lk1-product:\${JSON.stringify([ctx.tenantKey, ctx.actorClientId, id])}\`;
const lk1CreateRetryContext = ctx => ctx.caller === "split_create_readonly_preflight"
  && ctx.managedAction === "CREATE_GAME" && ctx.exerciseId === \`preflight:\${ctx.operationId}\`;
`;
  const lookupPatched = source.slice(0, start) + helpers + readonlyLookup + source.slice(end);
  const patched = replaceOnce(replaceOnce(lookupPatched, ingressOwner, ingressHooks), ingress, gatewaySteps + ingress);
  new Function('msg', 'global', 'node', 'env', patched);
  return patched;
}

export function composeSplitCreateSuccessorFlow(liveBytes, expectedSha256) {
  if (sha(liveBytes) !== expectedSha256) throw Error('Split CREATE successor flow preimage mismatch');
  const flow = JSON.parse(liveBytes);
  const routes = flow.filter(node => node.type === 'http in' && node.url === SPLIT_CREATE_RESULT_PATH && node.method === 'get');
  const gateway = flow.find(node => node.id === gatewayId);
  const reader = flow.find(node => node.id === SPLIT_CREATE_RESULT_IDS.handler);
  if (routes.length !== 1 || routes[0].id !== SPLIT_CREATE_RESULT_IDS.get
    || routes[0].wires?.[0]?.[0] !== reader?.id || reader?.type !== 'function' || gateway?.type !== 'function'
    || !reader.func.includes('createSplitCreateResultProtocol') || reader.func.includes('SPLIT_CREATE_RELEASED')) {
    throw Error('Existing split CREATE routes or reader preimage drift');
  }
  const allowedChanges = [gateway, reader].map(node => ({ id: node.id, fields: ['func'] }));
  gateway.func = patchSplitCreateSuccessorGateway(gateway.func);
  reader.func = splitCreateResultFunctionSource();
  const candidateBytes = Buffer.from(`${JSON.stringify(flow, null, 2)}\n`);
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: 'split-create-successor',
    allowedChanges, allowedAdditionIds: [] });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract };
}
