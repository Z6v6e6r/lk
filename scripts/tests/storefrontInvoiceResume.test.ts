import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { parseZeroAttempt } from '../../src/components/subscription-storefront/zeroCheckoutCustody.ts';

const source = readFileSync('src/components/subscription-storefront/invoiceResume.ts', 'utf8').replace(/^import .*$/gm, '');
const script = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const invoice = { transactionId: '00000000-0000-4000-8000-000000000022', amountMinor: 75000 };
const offer = 'residency';
const attempt = {
  key: offer, state: 'pending', ...invoice, ownerBinding: 'a'.repeat(64),
  paymentRef: 'zero-00000000-0000-4000-8000-000000000021',
};
const key = 'padlhub_zero_checkout_attempt_v1:' + offer;
function fixture() {
  const values = new Map([[key, JSON.stringify(attempt)]]);
  const ctx = { token: 'test', transport: true, hidden: false, bankReturn: false, now: 50 };
  class Element {
    isConnected = true;
    offer = 'residency';
    closest() { return this; }
    getAttribute() { return this.offer; }
  }
  class Click {
    isTrusted = true;
    type = 'click';
    timeStamp = 42;
    target = new Element();
  }
  const api = {} as typeof import('../../src/components/subscription-storefront/invoiceResume');
  vm.runInNewContext(script, {
    exports: api, parseZeroAttempt, checkoutSessionToken: () => ctx.token,
    checkoutTransportMatches: () => ctx.transport, isCheckoutReturn: () => ctx.bankReturn,
    performance: { now: () => ctx.now }, window: { Element, Event: Click }, document: ctx,
    localStorage: { getItem: (name: string) => values.get(name) ?? null },
  });
  const click = new Click();
  return { ctx, click, values, capture: () => api.captureInvoiceResume(offer, click as unknown as Event, invoice) };
}

test('reopen once, and only the invoice and amount on the selected card', () => {
  const f = fixture();
  const take = f.capture()!;
  const valid = take()!;
  assert.ok(valid(invoice));
  assert.equal(take(), undefined);
  assert.equal(valid({ ...invoice, amountMinor: 79000 }), false);
  assert.equal(valid({ ...invoice, transactionId: 'replaced' }), false);
  f.values.set(key, JSON.stringify({ ...attempt, amountMinor: 79000 }));
  assert.equal(valid(invoice), false);
  assert.equal(f.capture(), undefined);
});

test('passive return, synthetic click, stale, paid, foreign and interrupted gestures never reopen', () => {
  for (const mutate of [
    (f: F) => { f.ctx.bankReturn = true; }, (f: F) => { f.ctx.hidden = true; },
    (f: F) => { f.click.isTrusted = false; }, (f: F) => { f.click.target.isConnected = false; },
    (f: F) => { f.click.target.offer = 'ra'; }, (f: F) => { f.ctx.now = 16_000; },
    (f: F) => { f.values.set(key, JSON.stringify({ ...attempt, state: 'paid' })); },
    (f: F) => { f.values.set(key, JSON.stringify({ ...attempt, ownerBinding: undefined })); },
  ]) {
    const f = fixture();
    mutate(f);
    assert.equal(f.capture()?.(), undefined);
  }
  for (const mutate of [
    (f: F) => { f.ctx.now = 16_000; },
    (f: F) => { f.ctx.token = 'different'; }, (f: F) => { f.ctx.transport = false; },
    (f: F) => { f.ctx.hidden = true; }, (f: F) => { f.values.delete(key); },
    (f: F) => { f.values.set('padlhub_subscription_code_attempt_v1:' + attempt.ownerBinding, 'changed'); },
    (f: F) => { f.values.set('padlhub_tournament_subscription_pending_refs', 'changed'); },
  ]) {
    const f = fixture(), before = f.capture()!, valid = f.capture()!()!;
    mutate(f);
    assert.equal(before(), undefined);
    assert.equal(valid(invoice), false);
  }
});
type F = ReturnType<typeof fixture>;
