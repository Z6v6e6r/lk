import { createHash } from 'node:crypto';
import { buildSplitCreateResultNodes, splitCreateResultNode } from './splitCreateResultFlow.mjs';
import { createSplitSequentialJoinResultProtocol, splitSequentialJoinReceipt, splitSequentialPriceFence } from './splitSequentialC06.mjs';
import { buildExactGraphContract, validateReviewedFlowContract } from '../nodered_reviewed_flow_deploy/runtime_contract.mjs';

export const C06_GRAPH_PREIMAGE = 'efb33ff7e281b351f352902aa89eeb809590982d432fd193ae8014f71dcfabf5';
const FPR_CANCELLATION_PREIMAGE = 'b0162bb7648d67dfc0d6be3b30edf3ced1b22cf2a98cb1c4fcbbe41cfea5558e';
const CONFIRM_RECEIPT_PREIMAGE = '339b1cb39b9245d984a2c0ba57c766aaa2b39dbdc3b4649bfd832d33d263f03c';
export const GAME30_C06_GRAPH_PREIMAGE = '4886a34263f7e1d953d8c7a0773042df74e923c491759e20c85bb4770d63101f';
export const JOIN_RESULT_PATH = '/lk/games/split/join-result';
const targets = {
  createPrepare: 'f3f9a60354d394da', joinPrepare: 'e92e68bf3f08a70c', split: '8f7bd5b482fe9763',
  gateway: 'lk_subscription_booking_router_20260804', finalize: 'lk_subscription_booking_finalize_20260804',
};
const sha = value => createHash('sha256').update(value).digest('hex');
function exact(source, anchor, next) {
  if (source.split(anchor).length !== 2) throw Error('C06 graph anchor must be unique: ' + anchor);
  return source.replace(anchor, next);
}

const prepareGuard = (action) => `const sequentialRequest = Object.prototype.hasOwnProperty.call(body, "sequentialQuote");
// Only the new HTTP input's first Function can set this message-level marker.
const sequentialRoute = msg._lkC06IngressAction === "${action}";
if (sequentialRoute !== sequentialRequest
  || (sequentialRoute && (env.get("LK1_SEQUENTIAL_SPLIT_PRICE_FENCE_ENABLED") !== "true" || body.paymentMode !== "subscription"))) {
  return fail(409, "Последовательная запись пока закрыта", { code: "SPLIT_SEQUENCE_CLOSED" });
}`;
const policyFence = `  let c06Quote;
  let c06JoinReceipt;
  if (ctx.sequentialQuote !== undefined) {
    c06Quote = splitSequentialPriceFence(ctx.sequentialQuote, ctx, decision, msg._splitCtx);
    if (!c06Quote) return finishError(ctx, 409, "Стоимость или цель записи изменились. Обновите варианты и подтвердите условия заново.", {
      code: "SPLIT_SEQUENCE_QUOTE_CHANGED",
      quote: { amountMinor: decision.benefit.finalPriceMinor, basePriceMinor: ctx.lk1.target.basePriceMinor,
        startsAt: ctx.lk1.target.startsAt, durationMinutes: ctx.lk1.target.durationMinutes },
    });
    if (ctx.managedAction === "JOIN_GAME") {
      c06JoinReceipt = splitSequentialJoinReceipt(ctx, msg._splitCtx);
      if (!c06JoinReceipt) return finishError(ctx, 409, "Исходная попытка записи не подтверждена", { code: "SPLIT_SEQUENCE_RECEIPT_INVALID" });
    }
  }`;

function joinResultNodes(tab, client) {
  const convertId = id => id.replace('lk_split_create_result_', 'lk_c06_join_result_').replace(/20261113$/, '20261202');
  const inherited = splitCreateResultNode.toString().replaceAll('/lk/games/split/create-result', JOIN_RESULT_PATH)
    .replaceAll('_splitCreateResult', '_splitC06JoinResult').replaceAll('SPLIT_CREATE_RESULT', 'SPLIT_JOIN_RESULT');
  const body = exact(inherited, 'next.state.binding.operationId', 'next.state.operationId');
  const disabled = `if (env.get("LK1_SEQUENTIAL_SPLIT_PRICE_FENCE_ENABLED") !== "true"
  || env.get("LK_RESIDENCY_LIFECYCLE_SEQUENTIAL_JOIN_ORIGINAL_TARGET") !== "true") {
  return [null, null, { ...msg, statusCode: 404,
    headers: { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" },
    payload: { code: "SPLIT_JOIN_RESULT_CLOSED" } }];
}`;

  return buildSplitCreateResultNodes(tab, client).map(node => ({
    ...node, id: convertId(node.id), name: node.name.replaceAll('split create', 'split JOIN'),
    wires: node.wires.map(out => out.map(convertId)),
    ...(node.scope ? { scope: node.scope.map(convertId) } : {}),
    ...(node.url === '/lk/games/split/create-result' ? { url: JOIN_RESULT_PATH } : {}),
    ...(node.type === 'function' ? { func: `${disabled}\nconst protocol = (${createSplitSequentialJoinResultProtocol.toString()})();\nreturn (${body})(msg, global, protocol);\n` } : {}),
  }));
}

function sequentialIngress(route, action, url) {
  const id = `lk_c06_sequential_split_${action}_20261202`;
  const marker = `${id}_marker`;
  return [
    { ...route, id, g: undefined, url, name: `C06 split sequential ${action.toUpperCase()}`, wires: [[marker]] },
    { id: marker, type: 'function', z: route.z, name: `Mark C06 sequential ${action.toUpperCase()}`,
      func: `msg._lkC06IngressAction = "${action}";\nreturn msg;\n`,
      outputs: 1, timeout: 0, noerr: 0, initialize: '', finalize: '', libs: [],
      x: route.x + 150, y: route.y - 30, wires: route.wires },
  ];
}

export function composeSplitSequentialC06(liveBytes) {
  if (![C06_GRAPH_PREIMAGE, FPR_CANCELLATION_PREIMAGE, CONFIRM_RECEIPT_PREIMAGE, GAME30_C06_GRAPH_PREIMAGE].includes(sha(liveBytes))) {
    throw Error('C06 flow preimage does not match a reviewed graph');
  }
  const flow = JSON.parse(liveBytes);
  const byId = new Map(flow.map(node => [node.id, node]));
  const createPath = '/lk/games/split/sequential-create';
  const joinPath = '/lk/games/:gameId/split/sequential-join';
  if (byId.size !== flow.length || flow.some(node => node.type === 'http in'
    && [JOIN_RESULT_PATH, createPath, joinPath].includes(node.url))) throw Error('C06 graph ID or route collision');
  const route = byId.get('67ba0da85846345a');
  const create = byId.get('c12c9c25e1eb8294');
  const mongo = byId.get('lk_subscription_booking_find_20260804');
  if (create?.type !== 'http in' || create.method !== 'post' || create.url !== '/lk/games/split/create'
    || route?.type !== 'http in' || route.method !== 'post' || route.url !== '/lk/games/:gameId/split/join'
    || byId.get(route.z)?.type !== 'tab' || byId.get(route.z)?.disabled
    || mongo?.type !== 'mongodb4' || !mongo.clientNode) throw Error('C06 owning graph unavailable');
  const nodes = [
    ...sequentialIngress(create, 'create', createPath),
    ...sequentialIngress(route, 'join', joinPath),
    ...joinResultNodes(route.z, mongo.clientNode),
  ];
  if (nodes.some(node => byId.has(node.id))) throw Error('C06 JOIN result graph ID collision');
  const edit = (name, update) => {
    const node = byId.get(targets[name]);
    if (node?.type !== 'function') throw Error('C06 function unavailable: ' + name);
    node.func = update(node.func);
    new Function('msg', 'global', 'node', 'env', node.func);
  };
  for (const [name, action, body] of [
    ['createPrepare', 'create', 'const body = msg.payload && typeof msg.payload === "object" ? msg.payload : {};'],
    ['joinPrepare', 'join', 'const body = msg._splitJoinBody && typeof msg._splitJoinBody === "object" ? msg._splitJoinBody : {};'],
  ]) {
    edit(name, source => exact(exact(source, body, body + '\n' + prepareGuard(action)),
      `msg._splitCtx = {\n  action: "${action}",`,
      `msg._splitCtx = {\n  action: "${action}",\n  ...(sequentialRequest ? { sequentialQuote: body.sequentialQuote ?? null } : {}),`));
  }
  edit('split', source => {
    const tariff = '    lk1TariffProof: ctx.lk1TariffProof,';
    const create = '    if (ctx.lk1ReadOnlyApproval) {\n      if (!ctx.lk1CreateBinding) return startLk1CreateAttempt(ctx);';
    const booking = '  ctx.step = "create_booking";\n  return adminRequest(';
    return exact(exact(exact(source, tariff, tariff + '\n    sequentialQuote: ctx.sequentialQuote,'), create,
      '    if (ctx.sequentialQuote !== undefined && !ctx.lk1ReadOnlyApproval) {\n'
      + '      return fail(409, "Точная проверка цены создания недоступна", { code: "SPLIT_SEQUENCE_CLOSED" });\n    }\n'
      + create), booking,
      '  if (ctx.sequentialQuote !== undefined) return fail(409, "Точная проверка цены записи недоступна", { code: "SPLIT_SEQUENCE_CLOSED" });\n'
      + booking);
  });
  edit('gateway', source => {
    const policy = 'if (ctx.step === "lk1_policy_decision") {';
    const insert = '  ctx.lk1.decision = JSON.parse(JSON.stringify(decision));\n  ctx.subscriptionVisitCount = decision.subscriptionVisitCount;\n  ctx.step = "operation_insert";';
    const receipt = '    // SPLIT_CREATE_RECEIPT_V1_BEGIN';
    const fallback = '  const ownedSubscription = findOwnedSubscription(exercise, ctx.clientSubscriptionId);';
    const replay = '  if (!operation && msg.payload.length === 0) {';
    const find = 'if (ctx.step === "lk1_operation_find") {\n  if (msg.error || !Array.isArray(msg.payload) || msg.payload.length > 1) return lk1Stop(ctx, "LK1_OPERATION_READ_FAILED");\n  const operation = msg.payload[0];';
    let body = exact(source, policy, splitSequentialPriceFence.toString() + '\n' + splitSequentialJoinReceipt.toString() + '\n' + policy);
    body = exact(body, insert, policyFence + '\n' + insert);
    body = exact(body, receipt, '    ...(c06Quote ? { sequentialQuote: c06Quote } : {}),\n'
      + '    ...(c06JoinReceipt ? { joinReceipt: c06JoinReceipt } : {}),\n' + receipt);
    body = exact(body, fallback,
      '  if (ctx.sequentialQuote !== undefined) return finishError(ctx, 409, "Точная проверка цены недоступна", { code: "SPLIT_SEQUENCE_CLOSED" });\n'
      + fallback);
    // Sequential retries of an existing row must never enter legacy reclaim or orphan-release.
    body = exact(body, replay,
      '  if (operation && (ctx.sequentialQuote !== undefined || operation.sequentialQuote)) {\n'
      + '    return finishPending(ctx, "Проверьте исходную попытку записи", { code: "SPLIT_SEQUENCE_READBACK_REQUIRED" });\n  }\n'
      + replay);
    return exact(body, find, find
      + '\n  if (operation && ctx.sequentialQuote !== undefined && !(ctx.managedAction === "CREATE_GAME"'
      + ' && ctx.lk1CreateBinding && ctx.lk1BeforeCreate !== true && operation.sequentialQuote)) {\n'
      + '    return finishPending(ctx, "Проверьте исходную попытку записи", { code: "SPLIT_SEQUENCE_READBACK_REQUIRED" });\n  }');
  });
  edit('finalize', source => {
    const replay = 'if (ctx?.lk1IngressReplay === true) {';
    return exact(source, replay, 'if (responseStatus === 409 && ctx?.sequentialQuote !== undefined\n'
      + '  && ["SPLIT_SEQUENCE_QUOTE_CHANGED", "SPLIT_SEQUENCE_RECEIPT_INVALID", "SPLIT_SEQUENCE_CLOSED"].includes(payload.details?.code)\n'
      + '  && !ctx.lk1?.createAttemptedAt && !ctx.lk1?.bookingAttemptedAt && !ctx.lk1?.transactionAttemptedAt\n'
      + '  && !msg._splitCtx?.ownsExercise) return [null, msg];\n\n' + replay);
  });
  const candidateBytes = Buffer.from(JSON.stringify([...flow, ...nodes], null, 2) + '\n');
  const allowedChanges = Object.values(targets).map(id => ({ id, fields: ['func'] }));
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: 'split-sequential-c06-20261202',
    allowedChanges, allowedAdditionIds: nodes.map(node => node.id) });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract, nodes };
}
