import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createSplitCreateResultProtocol } from './lib/splitCreateResult.mjs';
import { verifyWorkspace } from './verify_nodered_source_origin.mjs';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const booking = 'lk_subscription_booking_router_20260804';
const result = 'lk_split_create_result_handler_20261113';
const preimages = new Map([
  [booking, '909b906fcaeeffc4e60c18955a1d24264ca5d37c0b65933ec42eee5513a1ae97'],
  [result, '333c04d205e6a25bbed5e712dc1b849422889d6b3dedf015d72586c19d913b3d'],
]);

// Embedded at the gateway's existing failure branch. Do not retain response
// bodies, headers, provider messages, phone numbers, order IDs or URLs.
export function reportCreateInvoiceFailure(ctx, msg, node, reply, ids) {
  if (ctx.caller !== 'split' || ctx.managedAction !== 'CREATE_GAME'
    || ctx.lk1?.rule?.productId !== 'b2e6a9d4-53b5-4f79-87ec-3fb076381e9b'
    || ctx.lk1.decision?.subscriptionVisitCount !== 1 || !(ctx.lk1.decision.benefit?.finalPriceMinor > 0)) return;
  const status = Number.isInteger(msg.statusCode) && msg.statusCode >= 100 && msg.statusCode < 600
    ? msg.statusCode : null;
  const code = ['CONFLICT', 'VALIDATION_ERROR', 'BAD_REQUEST', 'NOT_FOUND', 'FORBIDDEN',
    'UNAUTHORIZED', 'TOO_MANY_REQUESTS', 'INTERNAL_SERVER_ERROR'].includes(reply?.code) ? reply.code : 'UNKNOWN';
  const reason = msg.error || !status ? 'TRANSPORT' : status < 200 || status >= 300 ? 'HTTP'
    : ids.length > 1 ? 'CONFLICTING_IDS' : 'INVALID_ID';
  const trace = msg._splitCreateTiming?.trace;
  try {
    node.warn(JSON.stringify({ event: 'CREATE_INVOICE_UNVERIFIED', status, code, reason,
      trace: typeof trace === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(trace) ? trace : null }));
  } catch { /* Logging must never replay or block a business operation. */ }
}

export function composeFriendshipInvoice(liveBytes) {
  const flow = JSON.parse(liveBytes);
  if (!Array.isArray(flow) || new Set(flow.map(n => n.id)).size !== flow.length) throw Error('Invalid graph');
  for (const [id, digest] of preimages) {
    const n = flow.find(x => x.id === id);
    if (n?.type !== 'function' || n.z !== '4b91e2a2413688db' || n.d || n.disabled || sha(n.func) !== digest
      || n.outputs !== (id === booking ? 10 : 4)) throw Error('Friendship CREATE preimage drift: ' + id);
    if (id === result) {
      // Keep the installed fourth output and free card lookup from CREATE speed.
      const start = n.func.indexOf('function createSplitCreateResultProtocol()');
      const end = n.func.indexOf(')();\nreturn (function splitCreateResultNode', start);
      if (start < 0 || end <= start) throw Error('CREATE reader anchor drift');
      n.func = n.func.slice(0, start) + createSplitCreateResultProtocol.toString() + n.func.slice(end);
    } else {
      const anchor = '    return lk1Stop(ctx, "LK1_TRANSACTION_OUTCOME_UNKNOWN");\n  }\n  ctx.lk1.transactionId = ids[0];';
      if (n.func.split(anchor).length !== 2) throw Error('CREATE failure anchor drift');
      n.func = n.func.replace(anchor, () =>
        '    (' + reportCreateInvoiceFailure.toString() + ')(ctx, msg, node, result, ids);\n' + anchor);
    }
    new Function('msg', 'global', 'node', 'env', 'splitCreateTimingCrypto', n.func);
  }
  const candidateBytes = Buffer.from(JSON.stringify(flow, null, 2) + '\n');
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: 'friendship-create-invoice',
    allowedChanges: [...preimages.keys()].map(id => ({ id, fields: ['func'] })), allowedAdditionIds: [] });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract };
}

export function prepareFriendshipInvoice(workspace) {
  const verified = verifyWorkspace(workspace, { quiet: true });
  const bytes = readFileSync(verified.sourcePath);
  if (sha(bytes) !== verified.sourceSha256) throw Error('Friendship workspace changed');
  return composeFriendshipInvoice(bytes);
}
