import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { SplitCreateAttempts, confirmedSplitCreateResult, recoverSplitCreateResult,
  hasPadelSplitAmbiguousState, isAmbiguousSplitCreate, isSplitCreatePreDispatchRefusal,
  pendingSplitCreateResult, waitForSplitCreateResult } from '../../src/utils/splitCreateRecovery.ts';
import { SplitPaymentAmbiguityGuard } from '../../src/utils/splitPaymentAmbiguityGuard.ts';
import type { ApiResult } from '../../src/utils/apiClient.ts';
import { moscowBookingEndIso } from '../../src/utils/bookingEndTime.ts';
import { hasDeterministicSubscriptionDecision } from '../../src/utils/subscriptionDecisionContract.ts';

const id = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`;
const binding = { operationId: 'lk-split-create-synthetic', paymentRef: 'original-ref',
  clientSubscriptionId: id(2), studioId: id(3), roomId: id(4),
  fromTime: '2035-01-02T07:00:00+03:00', toTime: '2035-01-02T08:00:00+03:00' };
const success = () => ({ schemaVersion: 1, recovery: 'SPLIT_CREATE_RESULT_V1', mode: 'create',
  state: 'CONFIRMED', referenceSource: 'STORED_RECEIPT', ...binding, exerciseId: id(5), bookingId: id(6), selectedPaymentMode: 'subscription',
  toPayMinor: 0, toPay: 0, shareAmountMinor: 75000, shareAmount: 750,
  settlementState: 'CONFIRMED', paymentUrl: null, transactionId: null });
const pending = () => ({ data: { schemaVersion: 1, recovery: 'SPLIT_CREATE_RESULT_V1', state: 'PENDING_CONFIRMATION' }, error: null, status: 202 });

test('recovery accepts only a fully bound, explicit and consistent success', () => {
  assert.equal(confirmedSplitCreateResult(success(), binding), true);
  for (const change of [
    { state: 'PENDING_CONFIRMATION' }, { recovery: undefined }, { operationId: 'foreign' },
    { paymentRef: '' }, { clientSubscriptionId: id(8) }, { roomId: id(8) },
    { fromTime: '2035-01-03T07:00:00+03:00' }, { bookingId: null }, { toPayMinor: '0' },
    { toPay: 7 }, { paymentUrl: 'https://payments.example.test' }, { selectedPaymentMode: 'one_time' },
  ]) assert.equal(confirmedSplitCreateResult({ ...success(), ...change }, binding), false);
  const paid = { ...success(), toPayMinor: 10000, toPay: 100, settlementState: 'PAYMENT_REQUIRED',
    paymentUrl: 'https://payments.example.test', transactionId: id(9) };
  assert.equal(confirmedSplitCreateResult(paid, binding), true);
  assert.equal(confirmedSplitCreateResult({ ...paid, paymentUrl: 'javascript:alert(1)' }, binding), false);
});

test('bounded reads recover pending/failed status attempts without accepting an unbound result', async () => {
  let calls = 0;
  const r = await recoverSplitCreateResult(binding, async () => {
    calls++;
    return calls === 1 ? { data: { ...success(), bookingId: 'bad' }, error: null, status: 200 }
      : calls === 2 ? pending() : { data: success(), error: null, status: 200 };
  }, { session: () => 'synthetic-session', wait: async () => {}, delaysMs: [0, 0, 0] });
  assert.equal(r.status, 200);
  assert.equal(calls, 3);
  const missing = await recoverSplitCreateResult(binding, async () => ({ data: null, error: { status: 404, message: 'missing' }, status: 404 }),
    { session: () => 'synthetic-session', wait: async () => {} });
  assert.equal(missing.status, 202);
  assert.equal(missing.error, null);
});

test('abort and auth change discard even a late successful status response', async () => {
  for (const kind of ['abort', 'auth']) {
    const controller = new AbortController(); let session = 'synthetic-session';
    const r = await recoverSplitCreateResult(binding, async () => {
      if (kind === 'abort') controller.abort(); else session = 'new-session';
      return { data: success(), error: null, status: 200 };
    }, { signal: controller.signal, session: () => session, wait: async () => {} });
    assert.equal(r.status, 409);
    assert.equal(r.data, null);
  }
  const c = new AbortController(); c.abort();
  await assert.rejects(waitForSplitCreateResult(10000, c.signal), { name: 'AbortError' });
});

const source = fs.readFileSync('src/utils/apiClient.ts', 'utf8');
const ast = ts.createSourceFile('apiClient.ts', source, ts.ScriptTarget.Latest, true);
function emitApiFunctions(...names: string[]) {
  const functions = names.map((name) => {
    const fn = ast.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === name);
    assert.ok(fn);
    return fn.getText(ast);
  });
  return ts.transpileModule(functions.join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
}
const emitted = emitApiFunctions('requestPadelSplitCreateWithPendingPoll');
function harness(splitCreateAttempts = new SplitCreateAttempts()) {
  const calls: { method: string; path?: string; ref?: string }[] = [];
  let session = 'synthetic-session', reads = 0;
  const context = {
    URLSearchParams, AbortController, readAuthToken: () => session, splitCreateAttempts,
    isRecord: (value: unknown) => !!value && typeof value === 'object',
    getSplitCreateAttempts: () => context.splitCreateAttempts,
    isAmbiguousSplitCreate, isSplitCreatePreDispatchRefusal, recoverSplitCreateResult, pendingSplitCreateResult, moscowBookingEndIso,
    runWithAbortTimeout: async (_ms: number, run: (signal: AbortSignal) => unknown) => run(new AbortController().signal),
    requestPadelSplitPayment: async (_request: unknown, _base: string, params: { paymentRef: string }): Promise<ApiResult<unknown>> => {
      calls.push({ method: 'POST', ref: params.paymentRef });
      return { data: null, error: { status: null, message: 'timeout', raw: { code: 'REQUEST_TIMEOUT' } }, status: null };
    },
    request: async (path: string, options: { method: string }): Promise<ApiResult<unknown>> => {
      calls.push({ method: options.method, path }); reads++;
      return reads === 1 ? pending() : { data: success(), error: null, status: 200 };
    },
  };
  vm.createContext(context);
  vm.runInContext(emitted, context);
  const run = (context as unknown as { requestPadelSplitCreateWithPendingPoll: (...args: unknown[]) => Promise<{ data: unknown; error: unknown; status: number | null }> }).requestPadelSplitCreateWithPendingPoll;
  const params = { paymentMode: 'subscription', paymentRef: binding.paymentRef, clientSubscriptionId: id(2),
    studioId: id(3), roomId: id(4), date: '2035-01-02', fromTime: '07:00', toTime: '08:00' };
  return { calls, context, params, session: (value: string) => { session = value; }, run: (options = {}, p = params) =>
    run({ operationId: binding.operationId, path: '/lk/games/split/create?operationId=' + binding.operationId }, '', p,
      { delaysMs: [0, 0, 0], wait: async () => {}, ...options }) };
}

function transportHarness(reply: ApiResult<unknown>, saved = new Map<string, string>()) {
  const storage = { getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => { saved.set(key, value); } };
  const h = harness(new SplitCreateAttempts(storage));
  const guard = new SplitPaymentAmbiguityGuard(storage);
  Object.assign(h.context, {
    PADEL_SPLIT_SUBSCRIPTION_TIMEOUT_MS: 10_000,
    getBrowserPadelSplitAmbiguityGuard: () => guard,
    buildPadelSplitPaymentPayload: (params: Record<string, unknown>) => params,
    isRequestTimeoutError: () => false,
    hasPadelSplitAmbiguousState, isSplitCreatePreDispatchRefusal,
    request: async (path: string, options: { method: string; body?: string; retries: number }) => {
      assert.equal(options.retries, 0);
      h.calls.push({ method: options.method, path, ref: options.body ? JSON.parse(options.body).paymentRef : undefined });
      return options.method === 'POST' ? reply : pending();
    },
  });
  vm.runInContext(emitApiFunctions('hashPadelSplitAmbiguityKey', 'buildPadelSplitAmbiguityScope',
    'buildPadelSplitAmbiguityIntent', 'requestPadelSplitPayment'), h.context);
  return { ...h, tryCard: () => h.context.requestPadelSplitPayment({ path: '/lk/games/split/create', options: {} },
    '', { ...h.params, paymentMode: 'one_time', clientSubscriptionId: null } as typeof h.params) };
}

const tokenRefresh = { error: 'Авторизация Viva временно обновляется',
  details: { code: 'VIVA_SERVICE_TOKEN_REFRESH_IN_PROGRESS', retryAfterSeconds: 1 } };
const refusal = (status: number | null, raw: unknown) => ({ data: null, status, error: { status, message: 'refusal', raw } });

test('a stale check without a journal can never send a create or card request', async () => {
  const h = harness();
  const staleClick = await h.run({ recoveryOnly: true });
  assert.equal((staleClick.error as { raw?: { code?: string } }).raw?.code, 'SPLIT_CREATE_RESULT_RETRY_REQUIRED');
  assert.equal((await h.run({ recoveryOnly: true }, { ...h.params, paymentMode: 'one_time' })).status, 409);
  assert.deepEqual(h.calls, []);
  await h.run({}, { ...h.params, paymentRef: 'new-ref' });
  assert.equal(h.calls[0].method, 'POST');
  assert.equal(h.calls[0].ref, 'new-ref');
});

test('a pre-dispatch refusal clears its own journal and keeps a newer reference', async () => {
  const result = refusal(409, { details: {
    code: 'RESIDENCY_CREATE_REJECTED_BEFORE_DISPATCH', operationId: binding.operationId,
  } });
  const first = transportHarness(result);
  assert.equal((await first.run()).status, 409);
  assert.equal(first.context.splitCreateAttempts.has(binding.operationId), false);
  assert.deepEqual(first.calls.map(call => call.method), ['POST']);

  const h = harness();
  h.context.requestPadelSplitPayment = async () => {
    h.context.splitCreateAttempts.adopt(binding.operationId, 'newer-ref');
    return result;
  };
  assert.equal((await h.run()).status, 202);
  assert.equal(h.context.splitCreateAttempts.paymentRef(binding.operationId), 'newer-ref');
});

test('direct token-refresh refusal closes the attempt without GET and permits an explicit submission', async () => {
  const saved = new Map<string, string>();
  const h = transportHarness(refusal(503, tokenRefresh), saved);
  let recovering = false;
  assert.equal((await h.run({ onRecovery: () => { recovering = true; } })).status, 503);
  assert.equal(recovering, false);
  assert.equal(h.context.splitCreateAttempts.has(binding.operationId), false);
  assert.deepEqual(h.calls.map(c => c.method), ['POST']);
  const manual = await h.run({}, { ...h.params, paymentRef: 'manual-ref' });
  assert.equal(manual.status, 503);
  assert.deepEqual(h.calls.map(c => c.ref), [binding.paymentRef, 'manual-ref']);
  await h.tryCard();
  assert.deepEqual(h.calls.map(c => c.method), ['POST', 'POST', 'POST']);
});

test('unknown responses protect the original attempt across reload and block another payment mode', async () => {
  for (const reply of [
    refusal(null, { code: 'REQUEST_TIMEOUT' }),
    refusal(408, tokenRefresh),
    refusal(503, { details: { upstream: tokenRefresh } }),
    refusal(503, { ...tokenRefresh, details: { ...tokenRefresh.details, compensation: { state: 'unknown' } } }),
    refusal(503, { ...tokenRefresh, details: { code: tokenRefresh.details.code } }),
    refusal(503, { code: 'OTHER_SERVER_ERROR' }),
    refusal(409, { code: 'PENDING_CONFIRMATION' }),
  ]) {
    const saved = new Map<string, string>();
    const h = transportHarness(reply, saved);
    assert.equal((await h.run()).status, 202);
    assert.deepEqual(h.calls.map(c => c.method), ['POST', 'GET', 'GET', 'GET']);

    const reload = transportHarness(reply, saved);
    assert.equal(reload.context.splitCreateAttempts.paymentRef(binding.operationId), binding.paymentRef);
    assert.equal((await reload.tryCard()).status, 409);
    assert.equal((await reload.run({}, { ...reload.params, paymentRef: 'after-reload' })).status, 202);
    assert.deepEqual(reload.calls.map(c => c.method), ['GET', 'GET', 'GET']);
    for (const call of reload.calls) {
      assert.equal(call.path, '/lk/games/split/create-result?operationId=' + binding.operationId);
    }
    assert.equal(reload.context.splitCreateAttempts.has(binding.operationId), true);
  }
});
test('actual CREATE adapter: one original POST, GET-only late recovery, same paymentRef on later checks', async () => {
  const h = harness();
  assert.equal((await h.run()).status, 200);
  assert.deepEqual(h.calls.map(c => c.method), ['POST', 'GET', 'GET']);
  assert.equal((await h.run({}, { ...h.params, paymentRef: 'new-ref-must-not-be-used' })).status, 200);
  assert.equal(h.calls.filter(c => c.method === 'POST').length, 1);
  for (const c of h.calls.filter(c => c.method === 'GET')) {
    const url = new URL(c.path!, 'https://example.test');
    assert.equal(url.pathname, '/lk/games/split/create-result');
    assert.deepEqual([...url.searchParams.keys()], ['operationId']);
    assert.equal(url.searchParams.get('operationId'), binding.operationId);
  }
});

test('reload preserves original opaque refs; quota failure cannot replace memory with stale stored refs', () => {
  const key = 'lk_split_create_attempt_refs_v1:';
  const data = new Map([[key + 'lk-split-create-old', JSON.stringify('old-ref')]]);
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, value: string) => { data.set(k, value); } };
  const first = new SplitCreateAttempts(storage);
  first.begin(binding.operationId, binding.paymentRef);
  const reload = new SplitCreateAttempts(storage);
  assert.deepEqual(reload.begin(binding.operationId, 'new-ref'), { paymentRef: binding.paymentRef, recoveryOnly: true });
  const broken = new SplitCreateAttempts({ getItem: storage.getItem, setItem: () => { throw Error('QuotaExceeded'); } });
  broken.begin('lk-split-create-new', 'new-original-ref');
  assert.equal(broken.has('lk-split-create-new'), true);
  assert.deepEqual(broken.begin('lk-split-create-new', 'must-not-write'), { paymentRef: 'new-original-ref', recoveryOnly: true });
  const malformed = new SplitCreateAttempts({ getItem: () => '{invalid', setItem: () => {} });
  assert.throws(() => malformed.begin(binding.operationId, 'ref'), /JOURNAL_INVALID/);
  assert.equal(key.includes('token'), false);
  // Separate keys avoid read/modify/write loss of another tab's pending attempt.
  const other = new SplitCreateAttempts(storage); other.begin('lk-split-create-other', 'other-ref');
  first.complete(binding.operationId);
  assert.equal(new SplitCreateAttempts(storage).has('lk-split-create-other'), true);
});

test('a stored server receipt is canonical when two tabs supplied different local payment refs', async () => {
  const result = await recoverSplitCreateResult({ ...binding, paymentRef: 'other-local-ref' },
    async () => ({ data: success(), error: null, status: 200 }), { session: () => 'synthetic-session', wait: async () => {} });
  assert.equal((result.data as {paymentRef: string}).paymentRef, binding.paymentRef);
});

test('an ordinary legacy success returns without reads and retains its known operationId for completion', async () => {
  const h = harness();
  h.context.requestPadelSplitPayment = async () => ({ data: { ...success(), operationId: undefined, state: undefined }, error: null, status: 201 });
  Object.assign(h.context, { getServ2Origin: () => '',
    buildPadelSplitRequest: () => ({ operationId: binding.operationId, path: '/lk/games/split/create', options: {} }),
    normalizePadelSplitPaymentResult: (data: Record<string, unknown>) => ({ ...data, raw: data, operationId: data.operationId ?? null }),
    hasDeterministicSubscriptionDecision, markPadelSplitDecisionSettled: () => {},
    resolvePadelSplitPendingError: () => null,
  });
  const api = ast.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === 'apiCreatePadelSplitGamePayment');
  assert.ok(api);
  vm.runInContext(ts.transpileModule(api.getText(ast).replace(/^export /, ''), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, h.context);
  const run = (h.context as unknown as { apiCreatePadelSplitGamePayment: (params: unknown) => Promise<{data: {operationId: string}}> }).apiCreatePadelSplitGamePayment;
  const result = await run({ ...h.params, clientPhone: 'synthetic-phone' });
  assert.equal(result.data.operationId, binding.operationId);
  assert.equal(h.calls.length, 0);
});

test('GET recovery has a bounded schedule and never retries an original CREATE on exhaustion', async () => {
  const h = harness(); let reads = 0;
  h.context.request = async () => { reads++; return pending(); };
  const result = await h.run();
  assert.equal(result.status, 202); assert.equal(reads, 3);
  assert.equal(h.calls.filter(c => c.method === 'POST').length, 1);
  assert.equal(h.context.splitCreateAttempts.has(binding.operationId), true);
});
test('actual CREATE adapter: definitive denial never polls; one-time behavior is unchanged', async () => {
  const h = harness();
  h.context.requestPadelSplitPayment = async () => ({ data: null, error: { status: 409, message: 'no visits' }, status: 409 });
  assert.equal((await h.run()).status, 409);
  assert.equal(h.calls.length, 0);
  assert.equal(h.context.splitCreateAttempts.has(binding.operationId), false);
  await h.run({}, { ...h.params, paymentMode: 'one_time' });
  assert.equal(h.calls.length, 0);
});
test('actual CREATE adapter: no calls after cancellation or missing auth, no poll after auth changes', async () => {
  const h = harness(); const c = new AbortController(); c.abort();
  assert.equal((await h.run({ signal: c.signal })).status, 409);
  assert.equal(h.calls.length, 0);
  h.context.requestPadelSplitPayment = async () => {
    h.session('another-session');
    return { data: null, error: { status: null, message: 'timeout', raw: {} }, status: null };
  };
  assert.equal((await h.run()).status, 409);
  assert.equal(h.calls.length, 0);
});
test('attempt references remain bounded and are cleared only after LK persistence or definitive refusal', () => {
  const store = new SplitCreateAttempts();
  assert.equal(store.begin('op', 'first').recoveryOnly, false);
  assert.deepEqual(store.begin('op', 'second'), { paymentRef: 'first', recoveryOnly: true });
  store.complete('op'); assert.equal(store.begin('op', 'second').recoveryOnly, false);
  for (let i = 0; i < 63; i++) store.begin(`extra-${i}`, 'ref');
  assert.throws(() => store.begin('overflow', 'ref'), /LIMIT/);
});

test('CREATE extends only its own wait, leaving both JOIN deadlines intact', async () => {
  for (const [path, product, expected] of [
    ['/lk/games/split/create?operationId=fixture', undefined, 16000],
    ['/lk/games/fixture/split/join?operationId=fixture', undefined, 10000],
    ['/lk/games/fixture/split/join?operationId=fixture', 'residency', 35000],
  ] as const) {
    const h = transportHarness({ status: 200, error: null, data: success() });
    let observed = 0;
    Object.assign(h.context, { RESIDENCY_PRODUCT_ID: 'residency', PADEL_RESIDENCY_JOIN_TIMEOUT_MS: 35000 });
    h.context.runWithAbortTimeout = async (ms, run) => {
      observed = ms;
      return run(new AbortController().signal);
    };
    const params = { ...h.params, joinQuoteProductId: product };
    await h.context.requestPadelSplitPayment({ path, options: {}, operationId: binding.operationId }, '', params);
    assert.equal(observed, expected);
    assert.equal(h.calls.length, 1);
  }
});

test('missing invoice keeps the attempt for support, but a delayed checkout still wins', async () => {
  const missing = { ...pending(), data: { ...pending().data, operationId: binding.operationId,
    code: 'SPLIT_CREATE_INVOICE_NOT_FOUND', paymentUrl: 'PRIVATE' } };
  const options = { session: () => 'synthetic', wait: async () => {}, delaysMs: [0, 0] };
  const review = await recoverSplitCreateResult(binding, async () => missing, options);
  assert.deepEqual(review.data, { operationId: binding.operationId, state: 'PENDING_CONFIRMATION',
    code: 'SPLIT_CREATE_INVOICE_REVIEW' });
  let calls = 0;
  const late = await recoverSplitCreateResult(binding, async () => ++calls === 1 ? missing : {
    status: 200, error: null, data: { ...success(), toPayMinor: 30625, toPay: 306.25,
      settlementState: 'PAYMENT_REQUIRED', transactionId: id(7), paymentUrl: 'https://pay.vivacrm.ru/fixture' },
  }, options);
  assert.equal(late.status, 200);
  assert.equal(calls, 2);
  missing.data.operationId = 'other';
  assert.deepEqual(await recoverSplitCreateResult(binding, async () => missing, options),
    pendingSplitCreateResult(binding.operationId));
});

test('only a bound cancellation from GET stops recovery and unlocks an explicit successor', async () => {
  const { paymentRef, ...identity } = binding;
  const proof = { schemaVersion: 1, recovery: 'SPLIT_CREATE_RESULT_V1', ...identity,
    state: 'CANCELLED', code: 'SPLIT_CREATE_CANCELLED' };
  const saved = new Map<string, string>();
  const storage = { getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => { saved.set(key, value); } };
  const attempts = new SplitCreateAttempts(storage);
  const h = harness(attempts);
  let reads = 0, settled = 0;
  Object.assign(h.context, { request: async () => { reads++; return refusal(409, proof); },
    markPadelSplitDecisionSettled: () => { settled++; } });
  const result = await h.run();
  assert.equal(result.status, 409);
  assert.equal(reads, 1);
  assert.equal(settled, 1);
  assert.equal(h.calls.length, 1);
  const next = attempts.resolve(binding.operationId);
  assert.notEqual(next, binding.operationId);
  assert.equal(attempts.begin(next, 'second').recoveryOnly, false);
  assert.equal(attempts.begin(next, 'third').recoveryOnly, true);
  assert.equal(attempts.retire(next, 'stale'), false);
  const reload = new SplitCreateAttempts(storage);
  assert.equal(reload.resolve(binding.operationId), next);
  assert.deepEqual(reload.begin(next, 'fourth'), { recoveryOnly: true, paymentRef: 'second' });
  reload.complete(next);
  assert.equal(reload.begin(next, 'fifth').recoveryOnly, true);
  assert.equal(reload.resolve(binding.operationId), binding.operationId);
  for (const change of [{ state: 'ACTIVE' }, { operationId: 'other' }, { clientSubscriptionId: id(9) },
    { fromTime: 'other' }, { roomId: id(9) }, { paymentRef }, { transactionId: id(9) }]) {
    const untrusted = await recoverSplitCreateResult(binding, async () => refusal(409, { ...proof, ...change }),
      { session: () => 'synthetic', wait: async () => {}, delaysMs: [0] });
    assert.equal(untrusted.status, 202);
  }
});
