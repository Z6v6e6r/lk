import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import ts from 'typescript';

const load = path => readFileSync(new URL(path, import.meta.url), 'utf8');
test('the split cash retry retains the same key and return URL across browser reload', () => {
  const values = new Map();
  const window = { localStorage: {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  } };
  const compiled = ts.transpileModule(load('../../src/utils/splitCashAttempt.ts'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const reload = () => {
    const exports = {};
    runInNewContext(compiled, { exports, window });
    return exports;
  };
  const scope = ['create', 'actor', 'court', '2026-12-03', '12:00', '13:30'];
  const first = { paymentRef: 'fixture-first-ref', returnUrl: 'https://widget.test/return' };
  const initial = reload();
  assert.equal(initial.findSplitCashAttempt(scope), null);
  assert.equal(initial.resolveSplitCashAttempt(scope, () => first), first);
  const retry = reload();
  assert.equal(retry.resolveSplitCashAttempt(scope, () => assert.fail('new key for the same attempt')).paymentRef, first.paymentRef);
  assert.equal(retry.findSplitCashAttempt(scope).returnUrl, first.returnUrl);
  assert.equal(retry.findSplitCashAttempt(['create', 'another-actor', ...scope.slice(2)]), null);
});

test('the discounted training client accepts only the confirmed amount and does not reopen checkout', () => {
  const source = ts.createSourceFile('tournamentSignupApi.ts', load('../../src/utils/tournamentSignupApi.ts'),
    ts.ScriptTarget.Latest, true);
  const declaration = name => source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  const booking = declaration('apiCreateTournamentVivaBookingFromSubscription');
  const quoted = booking.body.statements.filter(node => ts.isVariableStatement(node)
    && node.declarationList.declarations.some(item => ['payment', 'expectedGroupAmount', 'settledGroup'].includes(item.name.getText(source))));
  assert.equal(quoted.length, 3);
  const code = ts.transpileModule(`(params, response, isRecord) => {
    ${declaration('normalizeConfirmedSubscriptionBookingPayment').getText(source)}
    ${quoted.map(node => node.getText(source)).join('\n')}
    return { payment, settledGroup };
  }`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const check = runInNewContext(code);
  const params = { exerciseId: 'target', product: { groupDiscountQuote: { amountMinor: 275000 } } };
  const body = { state: 'CONFIRMED', paid: true, bookingId: 'booking', paymentUrl: null, toPayMinor: 0, toPay: 0,
    paidAmountMinor: 275000, settlementState: 'CONFIRMED', subscriptionVisitCount: 0, exerciseId: 'target', transactionId: 'transaction' };
  const replay = mutation => check(params, { data: { ...body, ...mutation } }, x => x && typeof x === 'object');
  const positive = replay({});
  assert.equal(positive.settledGroup, true);
  assert.equal(positive.payment.paymentUrl, null);
  assert.equal(positive.payment.toPay, 0);
  for (const delta of [{ paidAmountMinor: 1 }, { exerciseId: 'other' }, { subscriptionVisitCount: 1 }, { transactionId: '' },
    { paymentUrl: 'https://bank.test/reopen' }, { toPayMinor: 275000, toPay: 2750 }]) {
    assert.equal(replay(delta).settledGroup, false);
  }
});

test('cash paid receipt keeps its historical amount separately from the payable balance', () => {
  const source = ts.createSourceFile('apiClient.ts', load('../../src/utils/apiClient.ts'), ts.ScriptTarget.Latest, true);
  const statement = source.statements.find(node => ts.isFunctionDeclaration(node)
    && node.name?.text === 'normalizePadelSplitPaymentResult');
  const code = ts.transpileModule(`(payload) => {
    const isRecord = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
    const pickNumeric = (value, names) => names.map(name => value[name]).find(item => typeof item === 'number') ?? null;
    const pickString = (value, names) => names.map(name => value[name]).find(item => typeof item === 'string') ?? null;
    const extractPaymentUrl = value => value.paymentUrl ?? null;
    const pickSplitPaymentTransactionId = value => value.transactionId ?? null;
    ${statement.getText(source)}
    return normalizePadelSplitPaymentResult(payload);
  }`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const normalize = runInNewContext(code);
  const paid = { paid: true, settlementState: 'CONFIRMED', bookingId: 'booking', transactionId: 'transaction',
    toPayMinor: 0, toPay: 0, paymentUrl: null, paidAmountMinor: 150000 };
  assert.equal(normalize(paid).paidAmountMinor, 150000);
  assert.equal(normalize(paid).toPay, 0);
  assert.equal(normalize({ ...paid, paymentUrl: 'https://bank.test/reopen' }), null);
  assert.equal(normalize({ ...paid, settlementState: 'PAYMENT_REQUIRED' }), null);
  assert.equal(normalize({ ...paid, paidAmountMinor: '150000' }), null);
  assert.equal(normalize({ ...paid, paidAmountMinor: undefined }).paidAmountMinor, undefined);
});
