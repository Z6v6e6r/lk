import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import ts from 'typescript';
import { parseZeroAttempt } from '../../src/components/subscription-storefront/zeroCheckoutCustody.ts';

const source = fs
  .readFileSync('src/components/subscription-storefront/checkoutRecovery.ts', 'utf8')
  .replace(/^import .*$/gm, '');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const id = '00000000-0000-4000-8000-000000000022';
const legacy = 'padlhub_tournament_subscription_pending_refs',
  key = 'padlhub_zero_checkout_attempt_v1:ra',
  ref = 'ra-summer-1789000000000-example'.slice(0, -1);
const mine = 'account:' + 'a'.repeat(64),
  another = 'b'.repeat(64);
const row = { paymentRef: ref, counterKey: 'ra', createdAt: '2026-09-10T00:00:00.000Z' };
function fixture(state = 'closed') {
  const store = new Map<string, string>();
  const locks = new Set<string>();
  const calls: Record<string, unknown>[] = [];
  const target = { counterKey: 'ra', directProductId: 'synthetic' };
  let session = 'fixture',
    change = () => {},
    proof = true;
  const api = {} as typeof import('../../src/components/subscription-storefront/checkoutRecovery');
  const localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  };
  vm.runInNewContext(compiled, {
    exports: api,
    URL,
    AbortController,
    setTimeout,
    clearTimeout,
    localStorage,
    window: { localStorage, location: { href: 'https://padlhub.ru/sub_hab' } },
    navigator: {
      locks: {
        request: async (k: string, _opts: unknown, run: (ok: boolean) => Promise<unknown>) => {
          if (locks.has(k)) return run(false);
          locks.add(k);
          try {
            return await run(true);
          } finally {
            locks.delete(k);
          }
        },
      },
    },
    IS_DEV_RELEASE_CHANNEL: false,
    parseZeroAttempt,
    resolveZeroOffer: () => ({ target }),
    isSubHabRecoveryOffer: () => true,
    resolveStorefrontPromoTarget: () => target,
    accountAttemptKeys: async () => [mine],
    checkoutSessionToken: () => session,
    checkoutTransportMatches: () => true,
    readStorefrontCheckoutClosure: async () => (proof ? { state: 'closed' } : null),
    fetch: async (url: string, opts: RequestInit) => {
      assert.equal(url, 'https://padlhub.su/api/subscriptions/checkout-status');
      assert.equal(locks.size, 2);
      const body = JSON.parse(String(opts.body));
      calls.push(body);
      change();
      return {
        status: 200,
        json: async () => ({
          ...body,
          state,
          productId: 'synthetic',
          amountMinor: 2380000,
          transactionId: id,
          checkedAt: new Date().toISOString(),
          ...(state === 'active'
            ? {
                expiresAt: new Date(Date.now() + 300000).toISOString(),
                ...(body.resume ? { paymentUrl: 'https://pay.vivacrm.ru/synthetic' } : {}),
              }
            : {}),
        }),
      };
    },
  });
  return {
    store,
    calls,
    locks,
    run: (resume = false) => api.recoverInvoice('ra', 'fixture', () => true, resume),
    switch: () => {
      session = 'different';
    },
    onread: (run: () => void) => {
      change = run;
    },
    deny: () => {
      proof = false;
    },
  };
}
test('legacy-only RA removes just the proven entry without a new purchase', async () => {
  const f = fixture(),
    other = { counterKey: 'energy5', paymentRef: 'unrelated' };
  f.store.set(legacy, JSON.stringify([row, other]));
  assert.equal((await f.run()).status, 'restart');
  assert.deepEqual(JSON.parse(f.store.get(legacy)!), [other]);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].resume, false);
});
test('unknown, review, paid without issuance, changed actor, new tab and duplicate ref retain guards', async () => {
  for (const mode of ['unavailable', 'review', 'paid-review', 'session', 'replace', 'duplicate', 'lock']) {
    const f = fixture(['session', 'replace', 'duplicate', 'lock'].includes(mode) ? 'closed' : mode);
    const raw = JSON.stringify(mode === 'duplicate' ? [row, row] : [row]);
    f.store.set(legacy, raw);
    if (mode === 'session') f.onread(f.switch);
    if (mode === 'replace') f.onread(() => f.store.set(legacy, 'newer'));
    if (mode === 'lock') f.locks.add(mine);
    assert.equal((await f.run()).status, 'pending', mode);
    assert.equal(f.store.get(legacy), mode === 'replace' ? 'newer' : raw);
  }
});
test('promo-only invoice resumes only on explicit action and requires archive acknowledgement', async () => {
  const f = fixture('active');
  f.store.set(mine, JSON.stringify({ transactionId: id }));
  assert.equal((await f.run()).status, 'active');
  assert.equal((await f.run(true)).status, 'redirect');
  const g = fixture();
  g.store.set(mine, f.store.get(mine)!);
  g.deny();
  assert.equal((await g.run()).status, 'pending');
  assert(g.store.has(mine));
});
test('different owner is parked intact, own pending restored on return', async () => {
  const f = fixture('review');
  const raw = JSON.stringify({
    state: 'pending',
    key: 'ra',
    ownerBinding: another,
    paymentRef: 'zero-' + id,
    transactionId: id,
  });
  f.store.set(key, raw);
  await f.run();
  assert.equal(f.store.get(key + ':' + another), raw);
  assert(!f.store.has(key));
  assert.equal(f.calls.length, 0);
  const ownRaw = raw.replace(another, 'a'.repeat(64));
  f.store.set(key + ':' + 'a'.repeat(64), ownRaw);
  await f.run();
  assert.equal(f.store.get(key), ownRaw);
  assert.equal(f.calls.length, 1);
});
