#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

export const SOURCE_SHA = '66c64e44ea3ee971168e519203349e86bd4890799737e3aaa0e9a8d272174005';
export const COLLECTION = 'lk_confirm_operation_receipts';
const source = readFileSync(new URL('./nodered_games_nodes/fn_confirm_operation_receipt.js', import.meta.url), 'utf8');
const sha = (value) => createHash('sha256').update(value).digest('hex');
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const uniqueReplace = (value, needle, replacement) => {
  assert(value.split(needle).length === 2, `Confirm handler anchor must occur once: ${needle}`);
  return value.replace(needle, replacement);
};

const targets = [
  { family: 'game', namespace: 'padlhub', handler: 'e656cff36a8cd210', mongo: '5eaf4c087c0cc668', response: 'ae5ee70de15fe66e',
    routes: { '715662c56fc5eac6': '/lk/games/payment/confirm', '4d960c11d162d102': '/lk/games/confirm' } },
  { family: 'composite', namespace: 'padlhub', query: 'f6c011b9337a4514', handler: 'f6c011b9337a4516', mongo: 'f6c011b9337a4517', response: 'f6c011b9337a4518',
    routes: { f6c011b9337a4513: '/lk/games/composite/payment/confirm', f6c011b9337a4512: '/lk/games/composite/confirm' } },
  { family: 'game', namespace: 'pade-prime', handler: '54a133f45edb7183', mongo: 'cab48519e3b68bb2', response: '416bad05f81245c4',
    routes: { '1013697e1eed37b4': '/pade-prime/lk/games/payment/confirm', ec41a70fc004b0ea: '/pade-prime/lk/games/confirm' } },
  { family: 'composite', namespace: 'pade-prime', query: 'b44ef1de6874bc3e', handler: 'a8cfae5d52247b7b', mongo: 'f17a2e3d969ba5e4', response: '943077748b2efa6d',
    routes: { '19a95a6f1a1ad071': '/pade-prime/lk/games/composite/payment/confirm', '396a0e98a19a50b3': '/pade-prime/lk/games/composite/confirm' } },
];

function patchGame(value, target) {
  return uniqueReplace(value, 'return [dbMsg, responseMsg, debugMsg, autojoinMsg];', `
if (${JSON.stringify(Object.values(target.routes))}.includes(reqPath.split("?")[0].replace(/\\/$/, ""))) {
  if (mode !== "confirm") {
    const rejected = Object.assign({}, responseMsg, { statusCode: 400,
      payload: { code: "LK_CONFIRM_ACTION_REQUIRED" } });
    return [null, rejected, null, null];
  }
  const kind = "paymentRef";
  const key = paymentRef;
  const { action: actionAlias, _action: secondaryActionAlias, receiptRecovery, ...originalIntent } = body;
  if (isObj(originalIntent.payment)) {
    const { paidAt: clientRetryTimestamp, ...paymentIntent } = originalIntent.payment;
    originalIntent.payment = paymentIntent;
  }
  dbMsg._confirmReceiptPlan = {
    namespace: ${JSON.stringify(target.namespace)}, family: "game", lookupKind: kind, lookupKey: key, operationKind: kind, operationKey: key,
    intent: [mode, originalIntent, paymentRef], targetId: gameId, recoveryOnly: receiptRecovery === "readback",
    game: { id: gameId, tenantKey: record.tenantKey, paymentRef },
    response: { statusCode: responseMsg.statusCode, headers: responseMsg.headers, payload: responseMsg.payload },
  };
  return [null, null, null, null, dbMsg];
}
return [dbMsg, responseMsg, debugMsg, autojoinMsg];`);
}

function patchComposite(value, target) {
  value = uniqueReplace(value, "if (!ctx.compositeId && rows.length > 1) {", "if (rows.length > 1) {");
  const plan = `if (record._id == null) return fail(503, "Composite persistence identity unavailable");
const routeReceipt = (responseMsg, noWrite = false) => {
  const lookupKind = ctx.compositeId ? "compositeId" : ctx.paymentRef ? "paymentRef" : "dedupeKey";
  const lookupKey = ctx.compositeId || ctx.paymentRef || ctx.dedupeKey;
  const lookupField = { compositeId: "id", paymentRef: "payment.paymentRef", dedupeKey: "compositeBooking.dedupeKey" }[lookupKind];
  return {
    namespace: ${JSON.stringify(target.namespace)}, family: "composite", lookupKind, lookupKey,
    operationKind: "compositeId", operationKey: toStr(record.id), noWrite,
    intent: [toStr(record.id), String(record._id)], targetId: String(record._id), recoveryOnly: ctx.receiptRecoveryOnly === true,
    recoveryFilter: { _id: record._id, id: record.id, [lookupField]: lookupKey },
    noWriteExpected: { _id: record._id, id: record.id, [lookupField]: lookupKey, status: record.status,
      updatedAt: !Object.hasOwn(record, "updatedAt") ? { $exists: false }
        : record.updatedAt === null ? { $type: "null" } : record.updatedAt },
    response: { statusCode: responseMsg.statusCode, headers: responseMsg.headers, payload: responseMsg.payload },
  };
};
`;
  let result = uniqueReplace(value, 'if (currentStatus === "NOT_READY_FOR_PAYMENT") {', `${plan}\nif (currentStatus === "NOT_READY_FOR_PAYMENT") {`);
  result = uniqueReplace(result, 'return [null, responseMsg, responseMsg];',
    'msg._confirmReceiptPlan = routeReceipt(responseMsg, true);\n  return [null, null, null, msg];');
  return uniqueReplace(result, 'return [dbMsg, responseMsg, debugMsg];',
    'dbMsg._confirmReceiptPlan = routeReceipt(responseMsg);\n  dbMsg.query = dbMsg._confirmReceiptPlan.noWriteExpected;\nreturn [null, null, null, dbMsg];');
}

export function buildCandidate(bytes) {
  assert(sha(bytes) === SOURCE_SHA, 'Expected the frozen 66c64e44 graph');
  const baseline = JSON.parse(bytes.toString('utf8'));
  const candidate = structuredClone(baseline);
  const byId = new Map(candidate.map((node) => [node.id, node]));
  assert(byId.size === baseline.length, 'Duplicate baseline node id');
  const added = [];
  const touched = [];
  for (const target of targets) {
    const handler = byId.get(target.handler);
    const mongo = byId.get(target.mongo);
    assert(handler?.type === 'function' && mongo?.type === 'mongodb4' && mongo.operation === 'updateOne'
      && handler.z === mongo.z && byId.get(target.response)?.type === 'http response', 'Unexpected handler graph');
    for (const [id, url] of Object.entries(target.routes)) {
      const route = byId.get(id);
      assert(route?.type === 'http in' && route.method === 'post' && route.url === url && route.z === handler.z,
        `Confirm route changed: ${id}`);
    }
    const prefix = `ecp60_confirm_receipt_${target.namespace === 'padlhub' ? '' : 'prime_'}${target.family}`;
    const id = (suffix) => `${prefix}_${suffix}`;
    const gated = id('gate');
    const mongoStages = ['claim', 'write', 'readback', 'finish', 'duplicate'];
    const stage = (suffix, name, operation, collection) => ({
      ...mongo, id: id(suffix), name, operation, collection, maxTimeMS: '5000', wires: [[gated]],
    });
    const nodes = [
      { id: gated, type: 'function', z: handler.z, name: 'Durable confirm operation and ACK', func: source,
        outputs: 6, timeout: 0, noerr: 0, initialize: '', finalize: '', libs: [{ var: 'crypto', module: 'crypto' }, { var: 'fs', module: 'fs' }],
        x: 760, y: 120, wires: [...mongoStages.map((suffix) => [id(suffix)]), [target.response]] },
      stage('claim', 'Accept confirm before business write', 'updateOne', COLLECTION),
      stage('write', 'Confirm business write with majority ACK', 'updateOne', mongo.collection),
      stage('readback', 'Existing confirmation majority readback', target.family === 'game' ? 'find' : 'findOne', mongo.collection),
      stage('finish', 'Persist confirm ACK', 'updateOne', COLLECTION),
      stage('duplicate', 'Read durable non-replay status', 'findOne', COLLECTION),
      { id: id('catch'), type: 'catch', z: handler.z, name: 'Confirm receipt stages only',
        scope: mongoStages.map((suffix) => id(suffix)), uncaught: false, x: 580, y: 80, wires: [[gated]] },
    ];
    handler.func = target.family === 'game' ? patchGame(handler.func, target) : patchComposite(handler.func, target);
    touched.push(handler.id);
    if (target.query) {
      const query = byId.get(target.query);
      assert(query?.type === 'function', 'Composite query node changed');
      query.func = uniqueReplace(query.func, 'msg.query = queryFilter;',
        'msg.payload = [queryFilter, { limit: 2, readConcern: { level: "majority" }, readPreference: "primary" }];');
      query.func = uniqueReplace(query.func, '  dedupeKey,\n  nowIso:',
        '  dedupeKey,\n  receiptRecoveryOnly: body.receiptRecovery === "readback",\n  nowIso:');
      touched.push(query.id);
    }
    handler.wires.push([gated]);
    handler.outputs = handler.wires.length;
    for (const node of nodes) {
      assert(!byId.has(node.id), `Candidate id already exists: ${node.id}`);
      byId.set(node.id, node);
      added.push(node);
    }
  }
  for (let index = 0; index < baseline.length; index += 1) {
    if (!touched.includes(baseline[index].id)) assert(isDeepStrictEqual(candidate[index], baseline[index]), 'Unexpected existing node change');
  }
  for (const node of added) for (const dest of node.wires.flat()) assert(byId.has(dest), `Missing candidate wire: ${dest}`);
  const flow = [...candidate, ...added];
  const output = Buffer.from(`${JSON.stringify(flow, null, 2)}\n`);
  return { bytes: output, report: { sourceSha256: SOURCE_SHA, candidateSha256: sha(output), before: baseline.length,
    after: flow.length, writes: 'NOT_RUN', modifiedIds: touched, addedIds: added.map(({ id }) => id), collection: COLLECTION } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [input, output, reportPath] = process.argv.slice(2);
  assert(input && output && reportPath && process.argv.length === 5, 'Usage: patch_live_confirm_operation_receipts.mjs INPUT OUTPUT REPORT');
  const result = buildCandidate(readFileSync(input));
  writeFileSync(output, result.bytes, { flag: 'wx', mode: 0o600 });
  writeFileSync(reportPath, `${JSON.stringify(result.report, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
}
