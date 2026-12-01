import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  composeResidencyTrainingPaymentReplayRouter,
  composeResidencyTrainingPaymentReplayFinalizer,
} from './lib/residencyTrainingPaymentReplaySources.mjs';

const checkoutNode = name => readFileSync(new URL('./nodered_r3_cash_checkout_nodes/' + name + '.js', import.meta.url), 'utf8');
const journal = checkoutNode('journal');
const joinRoster = checkoutNode('join_roster');
const joinRelease = checkoutNode('join_release');
const joinReturn = checkoutNode('join_return');
const genericPatchFence = checkoutNode('generic_patch_fence');
const publicGameNodes = new Set(['0485dea01865b2dd', 'd44d0fcf9250927f', 'e25b0c4fe29e60e3', '6dae8dedc6817798']);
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
  gamePatch: 'e0d7883bc1a9fa8c',
};
const additions = ['entry_create', 'entry_join', 'journal', 'http', 'replay', 'catch', 'resume_route', 'entry_resume', 'join_roster', 'join_reconcile_route', 'entry_join_reconcile', 'join_return_route', 'entry_join_return']
  .map(name => 'lk_r3_cash_' + name + '_20261201');
const [createEntry, joinEntry, dbId, httpId, replayId, catchId, resumeRoute, resumeEntry, rosterDb, reconcileRoute, reconcileEntry, returnRoute, returnEntry] = additions;

function replace(source, anchor, next, count = 1) {
  assert.equal(source.split(anchor).length, count + 1, 'R3 commercial source drift');
  return source.replaceAll(anchor, () => next);
}

export function composeR3CashRouter(source) {
  source = replace(source, 'const adminRequest = (ctx, method, path, payload) => {',
    journal + '\n' + joinRoster + '\n' + joinRelease + '\n' + joinReturn + '\nconst r3CashRawAdmin = (ctx, method, path, payload) => {');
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
    if (publicGameNodes.has(node.id)) return { ...node, func: replace(node.func,
      'if (key === "canonicalRosterClosedBookingIds" || isPhoneField(key)) return;',
      'if (key === "canonicalRosterClosedBookingIds" || key === "r3CashJoinHolds" || isPhoneField(key)) return;') };
    if (node.id === ids.gamePatch) return { ...node, func: replace(replace(node.func,
      'const closedBookingIds =', genericPatchFence + '\nconst closedBookingIds ='),
      '  if (membershipId) player.membershipId = membershipId;', `  if (membershipId) player.membershipId = membershipId;
  const owned = cashRosterPayments.find(row => row.clientId === player.id && ["PAYMENT_PENDING", "PAID"].includes(row.status));
  if (owned) { player.membershipId = owned.membershipId; player.bookingId = owned.bookingId; player.spot = owned.spot; }`) };
    if (node.id === split.id) return { ...split, libs: [...split.libs, { var: 'r3CashUrl', module: 'url' }],
      func: composeR3CashRouter(split.func), outputs: 11,
      wires: [...split.wires, [dbId], create.wires[0], join.wires[0], [replayId], [httpId], [rosterDb]] };
    if (node.id === create.id) return { ...create, wires: [[createEntry]] };
    if (node.id === join.id) return { ...join, wires: [[joinEntry]] };
    if (node.id === training.id) return { ...training, func: composeResidencyTrainingPaymentReplayRouter(training.func) };
    if (node.id === finalize.id) return { ...finalize, func: composeResidencyTrainingPaymentReplayFinalizer(finalize.func) };
    return node;
  });
  return [...result,
    { ...create, id: resumeRoute, url: '/lk/games/split/create/resume', name: 'Resume existing split cash CREATE',
      wires: [[resumeEntry]] },
    { ...join, id: reconcileRoute, url: '/lk/games/:gameId/split/join/reconcile', name: 'Reconcile existing split cash JOIN',
      wires: [[reconcileEntry]] },
    { ...join, id: returnRoute, url: '/lk/games/split/join/reconcile', name: 'Resolve split cash bank return',
      wires: [[returnEntry]] },
    fn(returnEntry, 'Resolve cash JOIN by bank reference', 'msg._r3CashIngress = "return_join"; return msg;', 3760),
    fn(reconcileEntry, 'Read existing split cash JOIN', 'msg._r3CashIngress = "reconcile_join"; return msg;', 3720),
    fn(resumeEntry, 'Check existing split cash CREATE', 'msg._r3CashIngress = "resume_create"; return msg;', 3600),
    fn(createEntry, 'Start guarded split cash CREATE', 'msg._r3CashIngress = "create"; return msg;', 3640),
    fn(joinEntry, 'Start guarded split cash JOIN', 'msg._r3CashIngress = "join"; return msg;', 3680),
    { ...mongo, id: dbId, name: 'Split cash write-ahead journal', collection: 'lk_split_cash_checkout_operations',
      mode: 'collection', operation: '', x: 980, y: 3640, wires: [[split.id]] },
    { ...mongo, id: rosterDb, name: 'Canonical LK1 split JOIN roster CAS', operation: '',
      x: 980, y: 3800, wires: [[split.id]] },
    { ...http, id: httpId, name: 'Guarded split cash provider request', senderr: true, x: 980, y: 3680, wires: [[split.id]] },
    fn(replayId, 'Resume split checkout from durable readback', 'return msg;', 3720),
    { id: catchId, type: 'catch', z: split.z, name: 'Hold ambiguous cash checkout', scope: [dbId, httpId, rosterDb],
      uncaught: false, x: 700, y: 3760, wires: [[split.id]] },
  ];
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [input, output, extra] = process.argv.slice(2);
  assert.ok(input && output && !extra && isAbsolute(input) && isAbsolute(output),
    'Usage: <absolute frozen flow> <absolute new candidate flow>');
  const graph = patchR3CommercialCheckout(readFileSync(input));
  writeFileSync(output, JSON.stringify(graph, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  console.log(JSON.stringify({ nodes: graph.length, changed: [ids.create, ids.join, ids.split, ids.training, ids.finalize, ids.gamePatch, ...publicGameNodes], added: additions }));
}
