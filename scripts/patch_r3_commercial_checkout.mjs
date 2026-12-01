import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  composeResidencyTrainingPaymentReplayRouter,
  composeResidencyTrainingPaymentReplayFinalizer,
} from './lib/residencyTrainingPaymentReplaySources.mjs';

const journal = readFileSync(new URL('./nodered_r3_cash_checkout_nodes/journal.js', import.meta.url), 'utf8');
const sha = value => createHash('sha256').update(value).digest('hex');
const base = '29c9a857d1535b6fbb16b79502baf30dfb82420a3d4cf3793101820f6eae1de9';
const ids = {
  split: '8f7bd5b482fe9763',
  create: 'c12c9c25e1eb8294',
  join: '67ba0da85846345a',
  mongo: 'f695a6799c79021c',
  http: 'ee7ba8cdd68bdf74',
  training: 'lk_subscription_booking_router_20260804',
  finalize: 'lk_subscription_booking_finalize_20260804',
};
const additions = ['entry_create', 'entry_join', 'journal', 'http', 'replay', 'catch', 'resume_route', 'entry_resume']
  .map(name => 'lk_r3_cash_' + name + '_20261201');
const [createEntry, joinEntry, dbId, httpId, replayId, catchId, resumeRoute, resumeEntry] = additions;

function replace(source, anchor, next, count = 1) {
  assert.equal(source.split(anchor).length, count + 1, 'R3 commercial source drift');
  return source.replaceAll(anchor, () => next);
}

export function composeR3CashRouter(source) {
  source = replace(source, 'const adminRequest = (ctx, method, path, payload) => {',
    journal + '\nconst r3CashRawAdmin = (ctx, method, path, payload) => {');
  source = replace(source, 'const endUserRequest = (ctx, path) => {',
    `const adminRequest = (ctx, method, path, payload) =>
  r3CashStage(ctx, method, path, payload) || r3CashRawAdmin(ctx, method, path, payload);

const endUserRequest = (ctx, path) => {`);
  source = replace(source, 'const continueSplitAfterToken = (ctx) => {',
    `const continueSplitAfterToken = (ctx) => {
  if (ctx.r3CashReadResult) {
    return r3CashHttp(ctx, "result_read", "GET",
      "/transactions/" + encodeURIComponent(msg._r3Cash.row.result.transactionId));
  }`);
  const context = 'const ctx = msg._splitCtx && typeof msg._splitCtx === "object" ? msg._splitCtx : null;';
  source = replace(source, context, context + `
if (msg._r3CashIngress) return r3CashStart(msg._r3CashIngress);
if (msg._r3Cash && msg._r3Cash.step !== "legacy") return r3CashHandle(ctx);`);
  const amountCheck = '  if (!responsePayload.paymentUrl && responsePayload.toPayMinor > 0) {';
  source = replace(source, amountCheck, '  if (msg._r3Cash) return r3CashResult(ctx, responsePayload);\n' + amountCheck, 2);
  return source;
}

export function patchR3CommercialCheckout(raw) {
  assert.equal(sha(raw), base, 'R3 commercial checkout requires the frozen 35ba42f1 input');
  const original = JSON.parse(raw);
  const nodes = new Map(original.map(node => [node.id, node]));
  assert.equal(nodes.size, original.length);
  assert.ok(additions.every(id => !nodes.has(id)));
  const split = nodes.get(ids.split);
  const create = nodes.get(ids.create);
  const join = nodes.get(ids.join);
  const mongo = nodes.get(ids.mongo);
  const http = nodes.get(ids.http);
  const training = nodes.get(ids.training);
  const finalize = nodes.get(ids.finalize);
  assert.equal(split.outputs, 5);
  assert.equal(mongo.type, 'mongodb4');
  assert.equal(http.type, 'http request');
  assert.equal(create.url, '/lk/games/split/create');
  assert.equal(join.url, '/lk/games/:gameId/split/join');
  const fn = (id, name, func, y) => ({
    id, type: 'function', z: split.z, name, func, outputs: 1,
    initialize: '', finalize: '', libs: [], x: 700, y, wires: [[split.id]],
  });
  const result = original.map(node => {
    if (node.id === split.id) return { ...split, func: composeR3CashRouter(split.func), outputs: 10,
      wires: [...split.wires, [dbId], create.wires[0], join.wires[0], [replayId], [httpId]] };
    if (node.id === create.id) return { ...create, wires: [[createEntry]] };
    if (node.id === join.id) return { ...join, wires: [[joinEntry]] };
    if (node.id === training.id) return { ...training, func: composeResidencyTrainingPaymentReplayRouter(training.func) };
    if (node.id === finalize.id) return { ...finalize, func: composeResidencyTrainingPaymentReplayFinalizer(finalize.func) };
    return node;
  });
  return [...result,
    { ...create, id: resumeRoute, url: '/lk/games/split/create/resume', name: 'Resume existing split cash CREATE',
      wires: [[resumeEntry]] },
    fn(resumeEntry, 'Check existing split cash CREATE', 'msg._r3CashIngress = "resume_create"; return msg;', 3600),
    fn(createEntry, 'Start guarded split cash CREATE', 'msg._r3CashIngress = "create"; return msg;', 3640),
    fn(joinEntry, 'Start guarded split cash JOIN', 'msg._r3CashIngress = "join"; return msg;', 3680),
    { ...mongo, id: dbId, name: 'Split cash write-ahead journal', collection: 'lk_split_cash_checkout_operations',
      mode: 'collection', operation: '', x: 980, y: 3640, wires: [[split.id]] },
    { ...http, id: httpId, name: 'Guarded split cash provider request', x: 980, y: 3680, wires: [[split.id]] },
    fn(replayId, 'Resume split checkout from durable readback', 'return msg;', 3720),
    { id: catchId, type: 'catch', z: split.z, name: 'Hold ambiguous cash checkout', scope: [dbId, httpId],
      uncaught: false, x: 700, y: 3760, wires: [[split.id]] },
  ];
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [input, output, extra] = process.argv.slice(2);
  assert.ok(input && output && !extra && isAbsolute(input) && isAbsolute(output),
    'Usage: <absolute frozen flow> <absolute new candidate flow>');
  const graph = patchR3CommercialCheckout(readFileSync(input));
  writeFileSync(output, JSON.stringify(graph, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  console.log(JSON.stringify({ nodes: graph.length, changed: [ids.create, ids.join, ids.split, ids.training, ids.finalize], added: additions }));
}
