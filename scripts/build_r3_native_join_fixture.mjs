import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';

const frozen = 'f3891564613b00534ab7f48ca49c62a5ae94afbd339866e0f210acbe9818d9c0';
const sha = value => createHash('sha256').update(value).digest('hex');
const routerId = '8f7bd5b482fe9763';
const rosterId = 'lk_r3_synth_native_join_games_20261201';
const catchId = 'lk_r3_synth_native_join_catch_20261201';
const code = readFileSync(new URL('./nodered_r3_native_join_nodes/cash_roster.js', import.meta.url), 'utf8');

function once(source, search, replacement) {
  assert.equal(source.split(search).length, 2, 'R3 LK1 join source drift');
  return source.replace(search, () => replacement);
}
export function composeSyntheticCashRoster(source) {
  const phase = '  const phase = ctx.step;\n  const intent = r3CashIntent(ctx, body);';
  source = once(source, phase, `  const phase = ctx.step;
  if (phase === "create_booking" && op.action === "join" && r3JoinEnabled() && !op.nativeJoinSeat) {
    return r3JoinReserve(ctx, method, path, body);
  }
  const intent = r3CashIntent(ctx, body);`);
  const recovery = '  if (step === "recovery") {\n    const rows = r3CashPage();';
  source = once(source, recovery, `  if (step === "recovery") {
    // A matching row can have been created by another Viva channel during a lost ACK.
    // The local seat binds our intent, but does not prove which channel created the booking.
    if (r3JoinEnabled() && op.action === "join" && stage.phase === "create_booking") return r3CashPending();
    const rows = r3CashPage();`);
  const resultAck = '  if (step === "result_ack") return r3CashMatched() ? r3CashResponse(201, op.result) : r3CashPending();';
  source = once(source, resultAck, `  if (step === "result_ack") {
    if (!r3CashMatched()) return r3CashPending();
    return r3JoinEnabled() && op.action === "join" && op.result.paid
      ? r3JoinConfirm(op.result) : r3CashResponse(201, op.result);
  }`);
  const resultRead = '    if (step === "result_booking") {\n      return r3CashResponse(201, tx.status === "PAID"';
  source = once(source, resultRead, `    if (step === "result_booking") {
      if (r3JoinEnabled() && op.action === "join" && tx.status === "PAID") {
        return r3JoinConfirm(r3CashPaidResult(op.row.result, tx.toPay));
      }
      return r3CashResponse(201, tx.status === "PAID"`);
  const base = 'const r3CashRawAdmin = (ctx, method, path, payload) => {';
  source = once(source, base, code + '\n' + base);
  const dispatch = 'if (msg._r3Cash && msg._r3Cash.step !== "legacy") return r3CashHandle(ctx);';
  return once(source, dispatch, `if (msg._r3Cash?.step?.startsWith("lk1_join_")) {
  return r3JoinEnabled() ? r3JoinHandle(ctx) : r3CashPending();
}
` + dispatch);
}
export function buildR3NativeJoinFixture(raw) {
  assert.equal(sha(raw), frozen, 'Expected frozen 6c8b11cf graph');
  const graph = JSON.parse(raw);
  assert.equal(new Set(graph.map(node => node.id)).size, graph.length);
  const router = graph.find(node => node.id === routerId);
  const db = graph.find(node => node.id === 'lk_r3_cash_journal_20261201');
  assert.equal(router?.outputs, 10);
  assert.equal(db?.type, 'mongodb4');
  assert.ok(!graph.some(node => [rosterId, catchId].includes(node.id)));
  return [
    ...graph.map(node => node.id === routerId ? { ...router,
      func: composeSyntheticCashRoster(router.func), wires: [...router.wires, [rosterId]], outputs: 11,
    } : node),
    { ...db, id: rosterId, name: 'SYNTHETIC LK1 cash JOIN roster', collection: 'lk_games' },
    { id: catchId, type: 'catch', z: router.z, name: 'SYNTHETIC LK1 cash JOIN storage errors',
      scope: [rosterId], uncaught: false, x: 700, y: 3800, wires: [[routerId]] },
  ];
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [input, output, extra] = process.argv.slice(2);
  assert.ok(input && output && !extra && isAbsolute(input) && isAbsolute(output));
  const graph = buildR3NativeJoinFixture(readFileSync(input));
  writeFileSync(output, JSON.stringify(graph, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  console.log(JSON.stringify({ kind: 'SYNTHETIC_ONLY', nodes: graph.length, touched: [routerId, rosterId, catchId] }));
}
