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
function fixture(state = 'closed', offer = 'ra', counterKey = 'ra') {
  const store = new Map<string, string>();
  const locks = new Set<string>();
  const calls: Record<string, unknown>[] = [];
  const lookups: unknown[] = [];
  let lookupResult: unknown = { action: 'lookup', productId: 'synthetic', transactionId: id };
  let afterLookup = () => {};
  const target = { counterKey, directProductId: 'synthetic' };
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
    SERV2: 'https://fixture.invalid/seliger',
    RA_BOOST_PRODUCT_ID: 'synthetic',
    parseZeroAttempt,
    resolveZeroOffer: () => ({ target, liveProductId: 'synthetic' }),
    isSubHabRecoveryOffer: () => true,
    resolveStorefrontPromoTarget: () => (['ra-boost', 'residency'].includes(offer) ? null : target),
    accountAttemptKeys: async () => [mine],
    checkoutSessionToken: () => session,
    checkoutTransportMatches: () => true,
    readStorefrontCheckoutClosure: async () => (proof ? { state: 'closed' } : null),
    fetch: async (url: string, opts: RequestInit) => {
      assert.equal(locks.size, 2);
      const body = JSON.parse(String(opts.body));
      if (url === 'https://fixture.invalid/lk/subscriptions/ra-boost/purchase') {
        assert.equal(opts.method, 'POST');
        assert.equal(opts.redirect, 'error');
        assert.equal(opts.cache, 'no-store');
        assert.equal((opts.headers as Record<string,string>).Authorization, 'Bearer fixture');
        lookups.push(body);
        afterLookup();
        return { status: 200, json: async () => lookupResult };
      }
      assert.equal(url, 'https://padlhub.su/api/subscriptions/checkout-status');
      calls.push(body);
      change();
      return {
        status: 200,
        json: async () => ({
          ...body,
          state,
          productId: 'synthetic',
          amountMinor: offer === 'ra-boost' ? 880000 : 2380000,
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
    lookups,
    lookup: (result: unknown) => { lookupResult = result; },
    onLookup: (run: () => void) => { afterLookup = run; },
    locks,
    run: (resume = false) => api.recoverInvoice(offer, 'fixture', () => true, resume),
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
const weeklyKey = key + '-boost';
const withoutId = { key: 'ra-boost', ownerBinding: mine.split(':')[1], paymentRef: 'zero-' + id,
  state: 'pending', amountMinor: 880000 };
function weekly(state: string) {
  const f = fixture(state, 'ra-boost');
  f.store.set(weeklyKey, JSON.stringify(withoutId));
  f.store.set(mine, JSON.stringify({ kind: 'ordinary', paymentRef: withoutId.paymentRef }));
  return f;
}

test('lost RA Boost response uses only the journal ID and a fresh CUP decision under both locks', async () => {
  const f = weekly('active');
  assert.equal((await f.run()).status, 'active');
  assert.equal((await f.run(true)).status, 'redirect');
  assert.deepEqual(f.lookups, [{action:'lookup'}, {action:'lookup'}]);
  assert.deepEqual(f.calls, [false,true].map(resume => ({
    version: 1, offer: 'ra-boost', transactionId: id, amountMinor: 880000, resume,
  })));
  assert.equal(f.store.get(weeklyKey), JSON.stringify(withoutId));
  for (const [state, expected] of [['paid','paid'],['closed','restart'],['paid-review','pending'],['review','pending']]) {
    const g = weekly(state);
    assert.equal((await g.run()).status, expected);
    assert.equal(g.store.size, expected === 'pending' ? 2 : 0);
    assert.equal(g.calls.length, 1);
  }
  const unarchived = weekly('closed');
  unarchived.deny();
  assert.equal((await unarchived.run(true)).status,'pending');
  assert.equal(unarchived.store.size,2);
});

test('RA Boost never resumes an unbound or replaced attempt or uses an unverified lookup response', async () => {
  for (const mode of ['unbound','failed','differentRef','mixed','locked','afterLookup','session','differentProduct',
    'wrongAmount','invalid','link','unknown','replaced']) {
    const f = weekly('active');
    if (mode === 'unbound') f.store.set(weeklyKey, JSON.stringify({...withoutId,ownerBinding:undefined}));
    if (mode === 'failed') f.store.set(weeklyKey, JSON.stringify({...withoutId,state:'failed'}));
    if (mode === 'differentRef') f.store.set(mine, JSON.stringify({kind:'ordinary',paymentRef:'other'}));
    if (mode === 'mixed') f.store.set(legacy, JSON.stringify([{counterKey:'ra_boost',paymentRef:ref}]));
    if (mode === 'locked') f.locks.add(mine);
    if (mode === 'afterLookup') f.onLookup(() => f.store.set(mine,'changed'));
    if (mode === 'session') f.onLookup(f.switch);
    if (mode === 'differentProduct') f.lookup({action:'lookup',productId:'another',transactionId:id});
    if (mode === 'wrongAmount') f.store.set(weeklyKey, JSON.stringify({...withoutId,amountMinor:750000}));
    if (mode === 'invalid') f.lookup({action:'lookup',productId:'synthetic',transactionId:'not-an-id'});
    if (mode === 'link') f.lookup({action:'lookup',productId:'synthetic',transactionId:id,paymentUrl:'https://fixture.invalid'});
    if (mode === 'unknown') f.lookup(null);
    if (mode === 'replaced') f.onread(() => f.store.set(weeklyKey,'changed'));
    assert.equal((await f.run(true)).status,'pending',mode);
    assert.ok(f.store.has(weeklyKey) && f.store.has(mine),mode);
    assert.equal(f.calls.length, ['wrongAmount','replaced'].includes(mode) ? 1 : 0,mode);
  }
});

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

test('all six old reference types stay on review until an exact closed response', async () => {
  for (const offer of ['ra', 'friendship', 'friendship-two-hours', 'ra-boost', 'energy5', 'residency']) {
    const counterKey = offer === 'friendship-two-hours' ? 'friendship_two_hours' : offer.replace('-', '_');
    const before = [
      { counterKey, paymentRef: counterKey + '-summer-1789000000000-demo' },
      { counterKey: 'network_friendship', paymentRef: 'unrelated' },
    ];
    for (const state of ['review', 'closed']) {
      const f = fixture(state, offer, counterKey);
      f.store.set(legacy, JSON.stringify(before));
      assert.equal((await f.run()).status, state === 'review' ? 'pending' : 'restart');
      assert.deepEqual(JSON.parse(f.store.get(legacy)!), state === 'review' ? before : before.slice(1));
      assert.equal(f.calls.length, 1);
      assert.equal(f.calls[0].resume, false);
      assert.equal(f.calls[0].offer, offer);
    }
  }
});
test('updating a sibling preserves old, direct and unrecognized records beyond the display limit', () => {
  const text = fs.readFileSync('src/components/subscription-storefront/payment.ts', 'utf8');
  const methods = text.slice(
    text.indexOf('function changePendingEntry'),
    text.indexOf('\n}', text.indexOf('export function removePendingPaymentEntry')) + 2
  );
  const old = Array.from({ length: 15 }, (_, i) => ({
    counterKey: ['ra_boost', 'residency', 'friendship', 'other'][i % 4],
    paymentRef: 'old' + i,
    createdAt: '2026-01-01',
    extra: i,
  }));
  let raw = JSON.stringify(old);
  const exports = {} as typeof import('../../src/components/subscription-storefront/payment');
  vm.runInNewContext(
    ts.transpileModule(methods, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    {
      exports,
      PENDING_PAYMENT_STORAGE_KEY: legacy,
      window: {
        localStorage: {
          getItem: () => raw,
          setItem: (_: string, s: string) => {
            raw = s;
          },
        },
      },
    }
  );
  exports.upsertPendingPaymentEntry({
    counterKey: 'ra',
    paymentRef: 'new',
    createdAt: '2026-12-14',
    planId: 'monthly',
    campaignKey: null,
  });
  assert.equal(JSON.parse(raw).length, 16);
  exports.removePendingPaymentEntry('new');
  assert.deepEqual(JSON.parse(raw), old);
  raw = JSON.stringify([old[0], old[0]]);
  exports.removePendingPaymentEntry(old[0].paymentRef);
  assert.equal(JSON.parse(raw).length, 2);
});

function novemberRa(localState: string, remoteState: string) {
  const f = fixture(remoteState);
  f.store.set(key, JSON.stringify({ key: 'ra', ownerBinding: mine.split(':')[1], state: localState,
    paymentRef: 'zero-' + id, transactionId: id }));
  f.store.set(mine, JSON.stringify({ kind: 'ordinary', transactionId: id }));
  return f;
}

test('RA direct checkout with a pre-reference account marker reconciles the exact paid UUID', async () => {
  for (const local of ['pending', 'paid']) {
    const f = novemberRa(local, 'paid');
    assert.equal((await f.run(true)).status, 'restart');
    assert.deepEqual(f.calls, [{ version: 1, offer: 'ra', transactionId: id, resume: false }]);
    assert.equal(f.store.size, 0);
    assert.equal((await f.run()).status, 'idle');
    assert.equal(f.calls.length, 1);
  }
});

test('RA recovery preserves locks on an unverified, superseded or conflicting old pair', async () => {
  for (const mode of ['unavailable', 'review', 'paid-review', 'active', 'closed', 'other-id', 'ref', 'tab', 'session']) {
    const f = novemberRa('paid', ['other-id','ref','tab','session'].includes(mode) ? 'paid' : mode);
    if (mode === 'other-id') f.store.set(mine, JSON.stringify({kind:'ordinary', transactionId: id + 'x'}));
    if (mode === 'ref') f.store.set(mine, JSON.stringify({kind:'ordinary', transactionId:id, paymentRef:'other'}));
    if (mode === 'tab') f.onread(() => f.store.set(mine, 'newer'));
    if (mode === 'session') f.onread(f.switch);
    assert.equal((await f.run(true)).status, 'pending', mode);
    assert.ok(f.store.has(key) && f.store.has(mine));
    if (mode === 'tab') assert.equal(f.store.get(mine), 'newer');
    assert.ok(f.calls.every(c => c.resume === false));
  }
  for (const patch of [{paymentRef:'other'}, {transactionId:id + 'x'}, {kind:'promo'}, {paid:true}]) {
    const f = novemberRa('pending', 'paid');
    f.store.set(mine, JSON.stringify({kind:'ordinary',transactionId:id,...patch}));
    assert.equal((await f.run()).status, 'pending');
    assert.equal(f.calls.length, 0);
  }
});

test('legacy RA active cannot resume, missing account binding cannot be inferred', async () => {
  const active = novemberRa('pending', 'active');
  assert.equal((await active.run(true)).status, 'pending');
  assert.equal(active.calls[0].resume, false);
  assert.equal(active.store.size, 2);
  const unknown = novemberRa('pending', 'paid');
  const data = JSON.parse(unknown.store.get(key)!);
  delete data.ownerBinding;
  unknown.store.set(key, JSON.stringify(data));
  assert.equal((await unknown.run()).status, 'pending');
  assert.equal(unknown.calls.length, 0);
});
