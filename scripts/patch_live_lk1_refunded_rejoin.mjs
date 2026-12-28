import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, realpathSync, lstatSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const originalFlow = 'fd2a022b881ddd94456ad67446e0e0dece173030f628ec5c266592b32bc586d4';
const originalGateway = 'b2cd15c77ceeab81ff17ce33a6d67a9c5ec8b499f543c2018ab8bb369c2c36f4';
const router = 'lk_subscription_booking_router_20260804';

// Keep the existing identity, amount, predecessor and checkout checks for both
// branches. A refund is never an expired invoice or permission to replay a PUT.
export function patchRefundedRejoin(source) {
  function replaceOnce(before, after) {
    if (source.split(before).length !== 2) throw Error('REFUND_GATEWAY_ANCHOR');
    source = source.replace(before, () => after);
  }
  replaceOnce('    && (operation.releaseReason === "CANCELLED_UNPAID_BOOKING" ? !operation.lk1?.unpaidCancellation',
    `    && (operation.releaseReason === "CANCELLED_REFUNDED_BOOKING" ? (
        operation.activationState !== "PENDING" && operation.tournamentAbort === undefined
        && ["visitJob", "createAttemptedAt", "bookingAttemptedAt", "transactionAttemptedAt", "transactionId",
          "transactionIntent", "checkout", "managedSubscriptionInstanceId", "managedEntitlementOperationId",
          "managedJoinV2", "lk2LegacyJoin"].every(key => operation[key] == null)
        && operation.lk1?.unpaidCancellation === undefined && !operation.lk1?.freeCancellationReturn
        && !operation.lk1?.seatRelease && proof?.transactionState === "REFUND"
        && proof.refundStatus === "COMPLETED" && proof.refundMinor === proof.amountMinor
        && typeof proof.refundId === "string" && proof.refundId.trim().length > 0
        && Number.isFinite(Date.parse(proof.refundedAt)) && Date.parse(proof.refundedAt) <= Date.parse(proof.verifiedAt)
        && typeof operation.exerciseId === "string" && operation.exerciseId.trim()
        && operation.updatedAt === proof.verifiedAt && operation.lk1.target?.eventId === operation.exerciseId
        && operation.lk1.decision?.benefit?.kind === "PERCENT_DISCOUNT"
        && intent?.studioId === operation.lk1.target?.stationId
        && typeof proof.transactionId === "string" && proof.transactionId.trim().length > 0
        && typeof proof.bookingId === "string" && proof.bookingId.trim().length > 0
        && !operation.lk1.decision.gameMinutes?.freeMinutes && !operation.lk1.decision.courtMinutes?.freeMinutes
      ) : proof?.transactionState === "UNPAID_EXPIRED" && (
      operation.releaseReason === "CANCELLED_UNPAID_BOOKING" ? !operation.lk1?.unpaidCancellation`);
  replaceOnce('        && operation.lk1.unpaidCancellation.verifiedAt === operation.releasedAt)',
    '        && operation.lk1.unpaidCancellation.verifiedAt === operation.releasedAt))');
  replaceOnce('    && proof.transactionState === "UNPAID_EXPIRED" && proof.verifiedAt === operation.releasedAt',
    '    && proof.verifiedAt === operation.releasedAt');
  return source;
}

export function buildRefundedGraph(bytes) {
  if (sha(bytes) !== originalFlow) throw Error('REFUND_FLOW_DRIFT');
  const graph = JSON.parse(bytes);
  const nodes = graph.filter(n => n.id === router);
  if (nodes.length !== 1 || nodes[0].type !== 'function' || sha(nodes[0].func) !== originalGateway) {
    throw Error('REFUND_GATEWAY_DRIFT');
  }
  nodes[0].func = patchRefundedRejoin(nodes[0].func);
  const candidate = Buffer.from(JSON.stringify(graph, null, 2) + '\n');
  return { candidate, flow: sha(candidate), gateway: sha(nodes[0].func) };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [input, output, ...rest] = process.argv.slice(2);
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  if (rest.length || !input || !output || !isAbsolute(output) || realpathSync(dirname(output)) !== dirname(output)
    || !relative(root, output).startsWith('../') || (lstatSync(dirname(output)).mode & 0o077)) {
    throw Error('PRIVATE_EXTERNAL_OUTPUT_REQUIRED');
  }
  const { candidate, flow, gateway } = buildRefundedGraph(readFileSync(input));
  writeFileSync(output, candidate, { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ flow, gateway }));
}
