import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { SplitCreateAttempts } from '../../src/utils/splitCreateRecovery.ts';
import { hasDeterministicSubscriptionDecision } from '../../src/utils/subscriptionDecisionContract.ts';

const source = readFileSync('src/utils/apiClient.ts', 'utf8');
const ast = ts.createSourceFile('apiClient.ts', source, ts.ScriptTarget.Latest, true);
const testedFunctions = ["requestPadelSplitSequentialJoin", "padelSplitJoinAuthChanged", "readPadelSplitSequentialJoin", "apiReadPadelSplitSequentialJoin"];
const code = testedFunctions.map(name => {
  const fn = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert.ok(fn);
  return fn.getText(ast).replace(/^export /, "");
}).join("\n");
const emitted = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const iso = '2035-01-02T00:25:00.000Z';
const id = (n: number) => `12345678-2222-4444-8111-${String(n).padStart(12, '0')}`;
const operationId = 'lk-split-join-c06synthetic';
const gameId = 'original-game';
const paymentRef = 'original-ref';
const result = { schemaVersion: 1, recovery: 'SPLIT_JOIN_RESULT_V1', state: 'CONFIRMED', mode: 'join',
  operationId, gameId, paymentRef, deadlineAt: iso, exerciseId: id(1), bookingId: id(2), clientSubscriptionId: id(3),
  selectedPaymentMode: 'one_time', settlementState: 'PAYMENT_REQUIRED', toPayMinor: 96261, toPay: 962.61,
  transactionId: id(4), paymentUrl: 'https://pay.example.test/original', subscriptionVisitCount: 0 };
const params = { paymentMode: 'subscription', paymentRef, exerciseId: result.exerciseId, clientSubscriptionId: result.clientSubscriptionId,
  sequentialQuote: { amountMinor: 96261, basePriceMinor: 137515, durationMinutes: 60, startsAt: iso } };
const splitRequest = { operationId, path: `/lk/games/${gameId}/split/sequential-join` };
type Reply = { data: unknown; error: unknown; status: number };
const pending: Reply = { data: null, error: { status: 404, message: 'Not Found' }, status: 404 };
const recovered: Reply = { data: result, error: null, status: 200 };

function memory() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
}

function harness(storage = memory(), options: { post?: Reply; read?: Reply; switchFromGet?: boolean } = {}) {
  const attempts = new SplitCreateAttempts(storage, 'lk_split_join_attempt_refs_v1:');
  const calls: string[] = [];
  let session = 'fixture-session';
  const context = {
    URLSearchParams, readAuthToken: () => session, getSplitJoinAttempts: () => attempts,
    buildPadelSplitIdempotencyKey: () => operationId, getServ2Origin: () => "",
    isRecord: (value: unknown) => !!value && typeof value === 'object' && !Array.isArray(value),
    normalizePadelSplitPaymentResult: (value: unknown) => value && typeof value === "object" ? { ...value, raw: value } : null,
    hasDeterministicSubscriptionDecision,
    PADEL_SPLIT_SUBSCRIPTION_TIMEOUT_MS: 100,
    requestPadelSplitPayment: async (_request: unknown, _base: string, body: { paymentRef: string }) => {
      calls.push(`POST ${body.paymentRef}`);
      if (options.post) return options.post;
      throw new Error('lost or delayed transport ACK');
    },
    runWithAbortTimeout: async (_ms: number, run: (signal: AbortSignal) => unknown) => run(new AbortController().signal),
    request: async (path: string, requestOptions: { method: string; auth: boolean; retries: number }) => {
      calls.push(`${requestOptions.method} ${path}`);
      assert.equal(requestOptions.auth, true);
      assert.equal(requestOptions.retries, 0);
      if (options.switchFromGet) session = 'foreign-session';
      return options.read ?? pending;
    },
  };
  vm.createContext(context);
  vm.runInContext(emitted, context);
  const run = (context as unknown as { requestPadelSplitSequentialJoin: (...args: unknown[]) => Promise<Reply> }).requestPadelSplitSequentialJoin;
  const read = (context as unknown as { apiReadPadelSplitSequentialJoin: (...args: unknown[]) => Promise<Reply> }).apiReadPadelSplitSequentialJoin;
  return { calls, storage, attempts, read: (orderId: string) => read(gameId, { ...params, residencyOrderId: orderId }),
    run: (ref = paymentRef) => run(splitRequest, '', { ...params, paymentRef: ref }, gameId) };
}

test('JOIN lost client ack and reload recover via GET only, using the original receipt', async () => {
  const first = harness();
  assert.equal((await first.run()).status, 202);
  const get = `GET /lk/games/split/join-result?operationId=${operationId}`;
  assert.deepEqual(first.calls, [`POST ${paymentRef}`, get]);
  const reload = harness(first.storage, { read: recovered });
  const reply = await reload.run('new-browser-ref');
  assert.equal(reply.status, 200);
  assert.deepEqual(reload.calls, [get]);
  assert.equal(reload.attempts.paymentRef(operationId), paymentRef);
});

test('missing or foreign readback remains pending and session change discards even a successful receipt', async () => {
  const first = harness();
  await first.run();
  for (const data of [{ ...result, clientSubscriptionId: id(90) }, { ...result, gameId: 'foreign-game' },
    { ...result, exerciseId: id(91) }, { ...result, recovery: undefined }]) {
    const reload = harness(first.storage, { read: { ...recovered, data } });
    assert.equal((await reload.run('new-ref')).status, 202);
    assert.deepEqual(reload.calls.map(call => call.slice(0, 3)), ['GET']);
  }
  const switched = harness(first.storage, { read: recovered, switchFromGet: true });
  assert.equal((await switched.run()).status, 409);
});

test('a definite pre-write price refusal allows only a later explicit submission', async () => {
  const refused: Reply = { data: null, error: { status: 409, raw: { details: { code: 'SPLIT_SEQUENCE_QUOTE_CHANGED' } } }, status: 409 };
  const ctx = harness(memory(), { post: refused });
  assert.equal((await ctx.run()).status, 409);
  assert.deepEqual(ctx.calls, [`POST ${paymentRef}`]);
  assert.equal(ctx.attempts.has(operationId), false);
  assert.equal((await ctx.run('explicit-new-ref')).status, 409);
  assert.deepEqual(ctx.calls, [`POST ${paymentRef}`, 'POST explicit-new-ref']);
});


test("an owned Residency order recovers in a new tab without local attempt state", async () => {
  const orderId = id(6);
  const reopened = harness(memory(), { read: { ...recovered, data: { ...result, paymentRef: orderId } } });
  assert.equal((await reopened.read(orderId)).status, 200);
  assert.deepEqual(reopened.calls, [`GET /lk/games/split/join-result?operationId=${operationId}`]);

  const foreign = harness(memory(), { read: recovered });
  const reply = await foreign.read(orderId);
  assert.equal(reply.status, 202);
  assert.equal(reply.data, null);
  assert.deepEqual(foreign.calls, reopened.calls);
});
