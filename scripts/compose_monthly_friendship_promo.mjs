import { buildFunctionOnlyContract, sha256, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

// Keep older, pinned generations reproducible. Only compose over the reviewed quota-aware graph.
const targets = {
  prepare: ['91dded2dc8cfebe4', '2dcfa0f33bccbb234e9942f806120c493aceaa87a679d6cbdd9edf356016b815'],
  atomic: ['piter_atomic_router_20260903', '123398d032a26e3c532399a1430528e6ebf39e08065272c5d80cf7e464ce2a1e'],
  confirm: ['ca022fd14027a5b0', 'd3ca8e5a2f7830978bf923dddea40442b2190932b786f73d3223469e453e79a0'],
};

// Embedded in confirm. Only an operator's atomic archive can issue this receipt.
// No timeout, generic FAILED row, missing provider ID or browser request is sufficient.
function monthlyNoInvoiceReceipt(row, ctx, owner) {
  const proof = row.operatorRecovery;
  if (ctx.action !== 'confirm' || ctx.reconcile || ctx.counterKey !== 'friendship'
    || row.productId !== 'b2e6a9d4-53b5-4f79-87ec-3fb076381e9b' || (ctx.productId != null && ctx.productId !== row.productId)
    || owner?.version !== 1 || owner.enabled !== true || owner.productId !== row.productId
    || !owner.tenantId || row.tenant_id !== owner.tenantId || owner.inventoryId !== ctx.inventoryId
    || owner.ledgerId !== 'monthly-friendship:' + encodeURIComponent(owner.tenantId) + ':' + encodeURIComponent(ctx.inventoryId)
    || row._id !== owner.ledgerId + ':' + ctx.paymentRef || row.paymentRef !== ctx.paymentRef
    || !/^zero-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(ctx.paymentRef)
    || row.counterKey !== ctx.counterKey || row.inventoryId !== ctx.inventoryId + ':no-invoice'
    || row.monthlyCustody !== undefined || !row.clientId || row.status !== 'FAILED'
    || row.paidAt !== null || row.transactionId !== null || row.paymentUrl !== null
    || row.clientSubscriptionId !== null || row.expiresAt !== null || row.paid || row.refundedAt || row.refundSum
    || row.paymentPolling?.reason !== 'OPERATOR_VERIFIED_NO_INVOICE' || row.paymentPolling.status !== 'FAILED'
    || proof?.version !== 1 || proof.state !== 'VERIFIED_NO_INVOICE' || proof.ledgerId !== owner.ledgerId
    || proof.originalInventoryId !== ctx.inventoryId || proof.productId !== row.productId
    || proof.paymentRef !== row.paymentRef || proof.amountMinor !== row.amountMinor
    || !Number.isSafeInteger(row.amountMinor) || row.amountMinor <= 0
    || !Number.isSafeInteger(proof.revision) || proof.revision < 1
    || proof.verifiedAt !== row.updatedAt || proof.verifiedAt !== row.paymentPolling.archivedAt
    || !(Date.parse(proof.verifiedAt) >= Date.parse(row.createdAt) && Date.parse(proof.verifiedAt) <= Date.now())) return null;
  return { ok: true, status: 'FAILED', failed: true, paid: false, paymentUrl: null, transactionId: null,
    counterKey: 'friendship', paymentRef: row.paymentRef, checkoutReset: {
      version: 1, state: 'VERIFIED_NO_INVOICE', paymentRef: row.paymentRef, productId: row.productId,
      amountMinor: row.amountMinor, verifiedAt: proof.verifiedAt,
    } };
}

export function monthlyPromoSource(name, source) {
  function replace(anchor, next) {
    if (source.split(anchor).length !== 2) throw Error('MONTHLY_PROMO_SOURCE_DRIFT');
    return source.replace(anchor, () => next);
  }
  if (name === 'prepare') {
    // Admin preview and the one create use the ordinary monthly payment channel.
    // Never adopt a method supplied by the visitor for a promo purchase.
    return replace('transactionPaymentMethod: promoCode ? "WIDGET" : transactionPaymentMethod,',
      'transactionPaymentMethod: promoCode ? "SMS" : transactionPaymentMethod,');
  }
  if (name === 'atomic') {
    // Preserve a bounded rejection code for diagnosis. Non-2xx is still UNKNOWN.
    return replace('const response = { statusCode: httpOkay() ? msg.statusCode : 0,',
      `const rejected = !msg.error && msg.url === ctx.monthlyExpectedUrl && msg.responseUrl === ctx.monthlyExpectedUrl
        && Number.isInteger(msg.statusCode) && msg.statusCode >= 400 && msg.statusCode < 600;
      const response = { statusCode: httpOkay() || rejected ? msg.statusCode : 0,`);
  }
  if (name !== 'confirm') throw Error('MONTHLY_PROMO_NODE_UNKNOWN');
  const marker = '// All selected confirmations pass the durable admission gate before provider I/O.';
  return replace(marker, `${monthlyNoInvoiceReceipt.toString()}
if (record.operatorRecovery?.state === 'VERIFIED_NO_INVOICE') {
  const proof = docs.length === 1 && monthlyNoInvoiceReceipt(record, ctx, global.get('monthly_friendship_custody_binding'));
  if (!proof) return failMsg(409, "Не удалось сверить попытку покупки");
  return [null, { _msgid: msg._msgid, req: msg.req, res: msg.res, statusCode: 200,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, payload: proof }, null, null, null];
}
${marker}`);
}

export function composeMonthlyFriendshipPromo(liveBytes, deploymentId) {
  if (sha256(liveBytes) !== 'dc30989e8d81b2edbcc712ee986d3c234c65344f07f26170ce69061c0808c0db')
    throw Error('MONTHLY_PROMO_GRAPH_DRIFT');
  const nodes = JSON.parse(liveBytes.toString('utf8'));
  const allowedNodeIds = Object.entries(targets).map(([name, [id, pin]]) => {
    const node = nodes.find(n => n.id === id);
    if (node?.type !== 'function' || sha256(Buffer.from(node.func)) !== pin) throw Error('MONTHLY_PROMO_NODE_DRIFT');
    node.func = monthlyPromoSource(name, node.func);
    new Function('msg', 'global', 'env', 'node', 'flow', node.func);
    return id;
  });
  const candidateBytes = Buffer.from(JSON.stringify(nodes, null, 2) + '\n');
  const contract = buildFunctionOnlyContract({ liveBytes, candidateBytes, deploymentId, allowedNodeIds });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract };
}
