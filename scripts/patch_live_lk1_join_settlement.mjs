import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const hash = value => createHash('sha256').update(value).digest('hex');
const readBody = name => readFileSync(new URL(`./nodered_join_settlement_nodes/${name}.js`, import.meta.url), 'utf8');

const production = 'ab2af12dee6cb832142b831e0a8b27215e009d9aac255d74c257f93377d9c01a';
const exactV4 = '37a902099549cce4d18ad5ee52bf8b8928543ad48b60d2175bae808471e28dc2';

function replaceOnce(body, before, after) {
  assert.equal(body.split(before).length, 2, `Expected one anchor: ${before.slice(0, 100)}`);
  return body.replace(before, () => after);
}

export function patchJoinSettlement(source) {
  const sourceSha256 = hash(source);
  assert.ok([production, exactV4].includes(sourceSha256), 'This delta requires the exact production or exact v4 snapshot');
  const v4 = sourceSha256 === exactV4;
  const graph = JSON.parse(source);
  assert.equal(graph.length, v4 ? 5841 : 5825);
  assert.equal(new Set(graph.map(node => node.id)).size, graph.length);
  const changed = [];

  function edit(id, apply) {
    const node = graph.find(entry => entry.id === id);
    assert.equal(node?.type, 'function');
    const previous = node.func;
    node.func = apply(previous);
    new Function('msg', 'global', 'node', 'env', node.func);
    changed.push({ id, name: node.name, fields: ['func'], before: hash(previous), after: hash(node.func) });
  }

  edit('lk_subscription_booking_router_20260804', body => {
    body = replaceOnce(body, '  const payment = ctx.lk1?.checkout;\n  if (!ctx.confirmedBookingId',
      '  const payment = ctx.lk1?.checkout;\n  const settled = ctx.lk1JoinSettlementProof;\n  if (!ctx.confirmedBookingId');
    body = replaceOnce(body,
      '    ...msg.payload, paymentUrl: payment?.paymentUrl || null,\n    transactionId: payment?.transactionId || null, toPayMinor: payment?.toPayMinor || 0,\n    toPay: (payment?.toPayMinor || 0) / 100, paid: !payment || payment.toPayMinor === 0,',
      '    ...msg.payload, paymentUrl: settled ? null : payment?.paymentUrl || null,\n'
      + '    transactionId: payment?.transactionId || null, toPayMinor: settled ? 0 : payment?.toPayMinor || 0,\n'
      + '    toPay: settled ? 0 : (payment?.toPayMinor || 0) / 100, paid: Boolean(settled) || !payment || payment.toPayMinor === 0,\n'
      + '    ...(settled ? { reservationId: settled.reservationId, canonicalConfirmed: true } : {}),');
    const providerRecheck = 'if (ctx.step === LK1_CONFIRMED_BOOKING_RECHECK) {';
    body = replaceOnce(body, providerRecheck, `${readBody('booking_replay')}\n${providerRecheck}`);
    body = replaceOnce(body, '    if (!recheckRowCancelled(matches[0])) {\n      delete ctx.lk1ConfirmedReplay;',
      '    if (!recheckRowCancelled(matches[0])) {\n'
      + '      if (ctx.lk1IngressReplay === true && msg._splitCtx?.action === "join" && ctx.managedAction === "JOIN_GAME"\n'
      + '        && ctx.lk1.checkout?.toPayMinor > 0) {\n'
      + '        if (recheckKey(recheckRowClientId(matches[0])) !== actor) return lk1Stop(ctx, "LK1_JOIN_SETTLEMENT_UNAVAILABLE");\n'
      + '        return readJoinSettlement(ctx, bound);\n'
      + '      }\n'
      + '      if (ctx.lk1JoinSettlementOnly) return lk1Stop(ctx, "LK1_JOIN_SETTLEMENT_UNAVAILABLE");\n'
      + '      delete ctx.lk1ConfirmedReplay;');
    body = replaceOnce(body, '  if (matches.length > 1) return lk1Stop(ctx, "LK1_CONFIRMED_BOOKING_AMBIGUOUS");',
      '  if (ctx.lk1.joinSettlement && (matches.length !== 1 || recheckRowCancelled(matches[0]))) {\n'
      + '    return lk1Stop(ctx, "LK1_JOIN_SETTLEMENT_UNAVAILABLE");\n  }\n'
      + '  if (matches.length > 1) return lk1Stop(ctx, "LK1_CONFIRMED_BOOKING_AMBIGUOUS");');
    if (!v4) return body;
    body = replaceOnce(body, '    const httpPreviousId = lk1HttpRejoinPrevious(ctx.operationId);',
      '    if (ctx.lk1JoinSettlementOnly) return lk1Stop(ctx, "LK1_JOIN_SETTLEMENT_UNAVAILABLE");\n'
      + '    const httpPreviousId = lk1HttpRejoinPrevious(ctx.operationId);');
    body = replaceOnce(body, '    if (operation.state === "RELEASED" && lk1HttpRejoinRequest(ctx)) {',
      '    if (ctx.lk1JoinSettlementOnly && operation.state !== "CONFIRMED") return lk1Stop(ctx, "LK1_JOIN_SETTLEMENT_UNAVAILABLE");\n'
      + '    if (operation.state === "RELEASED" && lk1HttpRejoinRequest(ctx)) {');
    body = replaceOnce(body, '  if (matches.length > 1) return lk1Stop(ctx, "LK1_CONFIRMED_BOOKING_AMBIGUOUS");',
      '  if (ctx.lk1JoinSettlementOnly && (matches.length !== 1 || recheckRowCancelled(matches[0]))) {\n'
      + '    return lk1Stop(ctx, "LK1_JOIN_SETTLEMENT_UNAVAILABLE");\n  }\n'
      + '  if (matches.length > 1) return lk1Stop(ctx, "LK1_CONFIRMED_BOOKING_AMBIGUOUS");');
    body = replaceOnce(body, 'const firstWrite = index === 2 || index === 3\n',
      'const joinSettlementRead = index === 0 && ctx?.step === "lk1_join_settlement_read"\n'
      + '  && msg.method === "POST" && msg.url === preparedJoin.url\n'
      + '  && msg.payload?.command === "READ_PAID_JOIN_SETTLEMENT" && bookingBound(ctx);\n'
      + 'const joinSettlementSave = index === 3 && ctx?.step === "lk1_join_settlement_saved"\n'
      + '  && ctx.lk1JoinSettlementProof?.reservationId === preparedJoin.reservationId && bookingBound(ctx);\n'
      + 'if (joinSettlementRead || joinSettlementSave) return outputs;\n'
      + 'if (ctx?.lk1JoinSettlementOnly) return index === 4 || index === 1 || (index === 0 && msg.method === "GET")\n'
      + '  ? outputs : pending();\n'
      + 'const firstWrite = index === 2 || index === 3\n');
    return body;
  });

  edit('lk_subscription_booking_finalize_20260804', body => {
    const anchor = '    const action = split.action === "create" || split.action === "join" ? split.action';
    body = replaceOnce(body, anchor,
      '    const settledJoinReplay = ["lk1_join_settlement_saved", "lk1_join_settlement_readback"].includes(ctx.step) && payload.canonicalConfirmed === true;\n' + anchor);
    const seekUrl = v4
      ? 'settledTrainingReplay ? null : (payload.paymentUrl || checkout?.paymentUrl || null)'
      : 'payload.paymentUrl || checkout?.paymentUrl || null';
    body = replaceOnce(body, `      paymentUrl: ${seekUrl},`,
      `      paymentUrl: settledJoinReplay ? null : (${seekUrl}),`);
    return replaceOnce(body, '      selectedPaymentMode: toPayMinor > 0 ? "one_time" : "subscription",',
      '      selectedPaymentMode: settledJoinReplay || toPayMinor > 0 ? "one_time" : "subscription",');
  });

  if (v4) edit('8f7bd5b482fe9763', body => {
    body = replaceOnce(body, 'if (guard?.phase) {', `${readBody('guarded_replay')}\nif (guard?.phase) {`);
    body = replaceOnce(body, '      if (payload.confirmed === true) {\n        return replyPaidJoin',
      '      if (payload.confirmed === true && checkout.toPayMinor > 0) {\n'
      + '        return readGuardedJoinSettlement(guard, payload, checkout);\n'
      + '      }\n'
      + '      if (payload.confirmed === true) {\n        return replyPaidJoin');
    return body;
  });

  const candidate = Buffer.from(JSON.stringify(graph));
  return { candidate, receipt: { sourceSha256, candidateSha256: hash(candidate), nodes: graph.length, changed } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [input, output, receipt] = process.argv.slice(2);
  assert.ok(input && output && receipt, 'Usage: node patch_live_lk1_join_settlement.mjs INPUT OUTPUT RECEIPT');
  const result = patchJoinSettlement(readFileSync(input));
  writeFileSync(output, result.candidate, { flag: 'wx', mode: 0o600 });
  writeFileSync(receipt, JSON.stringify(result.receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
}
