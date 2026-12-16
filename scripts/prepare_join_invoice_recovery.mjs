import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { verifyWorkspace } from './verify_nodered_source_origin.mjs';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

const routerId = 'lk_subscription_booking_router_20260804';
const projectionId = 'efa2b09c651dac1f';
const projectionPreimage = 'd36e997c64327784a208a268c9a67e5f4acf365662d15f160016bccb3f01ff88';
const preimage = 'e4f7b5f6444dc3cbcfb9822110f4ca4dba11d7ac72611ea9cbcbb6895454e4de';
const sha = value => createHash('sha256').update(value).digest('hex');
export const runtime = fs.readFileSync(new URL('./nodered_lk1_hub_nodes/join_invoice_recovery.js', import.meta.url), 'utf8');

export function composeJoinRecovery(liveBytes) {
  const flow = JSON.parse(liveBytes);
  const routers = flow.filter(n => n.id === routerId);
  const router = routers[0];
  if (routers.length !== 1 || router.type !== 'function' || router.disabled || router.d
    || router.outputs !== 10 || router.wires.length !== 10 || sha(router.func) !== preimage) {
    throw Error('JOIN gateway preimage drift');
  }
  const projections = flow.filter(n => n.id === projectionId);
  const projection = projections[0];
  if (projections.length !== 1 || projection.type !== 'function' || projection.disabled || projection.d
    || projection.outputs !== 3 || sha(projection.func) !== projectionPreimage) throw Error('Roster preimage drift');
  projection.func = fs.readFileSync(new URL('./nodered_tournament_participants_nodes/fn_normalize_bookings_v2.js',
    import.meta.url), 'utf8');
  new Function('msg', 'flow', projection.func);
  function before(anchor, code) {
    if (router.func.split(anchor).length !== 2) throw Error('JOIN gateway anchor drift');
    router.func = router.func.replace(anchor, () => code + '\n' + anchor);
  }
  before('if (ctx.step === "lk1_ingress_operation_find") {', runtime);
  before('      const safeUrl = isNodeRedHttpsCheckout(checkout?.paymentUrl);',
    `      if (lk1GameCapacityJoin(ctx) && (quote.checkout?.recovered === true || (!quote.checkout && quote.transactionAttemptedAt))) {
        return joinInvoiceStart(operation);
      }`);
  before('    return lk1Stop(ctx, "LK1_TRANSACTION_OUTCOME_UNKNOWN");\n  }\n  ctx.lk1.transactionId = ids[0];',
    `    if (lk1GameCapacityJoin(ctx)) {
      // Only a bounded status and known error category. Never log the body or payment URL.
      const status = Number.isInteger(msg.statusCode) && msg.statusCode >= 100 && msg.statusCode < 600
        ? msg.statusCode : null;
      const code = ["CONFLICT", "VALIDATION_ERROR", "BAD_REQUEST", "NOT_FOUND", "FORBIDDEN", "UNAUTHORIZED"]
        .includes(result?.code) ? result.code : "UNKNOWN";
      try { node.warn(JSON.stringify({ event: "JOIN_INVOICE_CREATE_UNVERIFIED", status, code })); } catch {}
    }`);
  for (const [step, event] of [['lk1_payment_attempt_saved', 'ATTEMPT'], ['lk1_transaction_id_saved', 'TRANSACTION_ID']]) {
    const start = 'if (ctx.step === "' + step + '") {';
    before(start, `if (ctx.step === "${step}" && lk1GameCapacityJoin(ctx)) {
  const reason = msg.error || lk1MongoMatched(msg.payload) !== 1 || msg.payload.modifiedCount !== 1
    ? "ACK_UNVERIFIED" : !readGlobal("vivacrm_access_token") ? "SERVICE_UNAVAILABLE" : null;
  if (reason) { try { node.warn(JSON.stringify({ event: "JOIN_INVOICE_${event}", reason })); } catch {} }
}`);
  }
  new Function('msg', 'global', 'node', 'flow', 'env', router.func);
  const candidateBytes = Buffer.from(JSON.stringify(flow, null, 2) + '\n');
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: 'lk1-join-invoice-recovery',
    allowedChanges: [routerId, projectionId].map(id => ({ id, fields: ['func'] })), allowedAdditionIds: [] });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract, gateway: router.func };
}

export function prepareJoinRecovery(directory) {
  const verified = verifyWorkspace(directory, { quiet: true });
  const liveBytes = fs.readFileSync(verified.sourcePath);
  if (sha(liveBytes) !== verified.sourceSha256) throw Error('JOIN workspace changed');
  return composeJoinRecovery(liveBytes);
}
