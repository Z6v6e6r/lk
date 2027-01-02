import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import ts from 'typescript';
import { hasVerifiedCheckoutReset, parseZeroAttempt } from '../../src/components/subscription-storefront/zeroCheckoutCustody.ts';

const source = ['storefrontInvoice','invoiceStatus','checkoutRecovery'].map(file =>
  fs.readFileSync('src/components/subscription-storefront/' + file + '.ts', 'utf8')).join('\n')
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
  const checks: unknown[] = [];
  let proofReply: unknown;
  let secondary = false;
  let lookupResult: unknown = { action: 'lookup', productId: 'synthetic', transactionId: id };
  let afterLookup = () => {};
  let monthly: Record<string,unknown> = {};
  let receipt: unknown = null;
  let confirmations=0;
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
    parseZeroAttempt, hasVerifiedCheckoutReset,
    apiConfirmTournamentSubscriptionPurchase: async (ref:string) => {
      assert.equal(ref,'zero-'+id);confirmations++;afterLookup();return {data:receipt};
    },
    resolveZeroOffer: () => ({ target, liveProductId: 'synthetic', promo: offer.endsWith('-promo') ? { productId: 'synthetic' } : null }),
    isSubHabRecoveryOffer: () => !secondary,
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
      if (url === 'https://padlhub.su/api/subscriptions/checkout-invoice') {
        assert.equal((opts.headers as Record<string,string>)['Idempotency-Key'],body.paymentRef);
        assert.equal(opts.redirect,'error');assert.equal(opts.credentials,'omit');
        if (body.action === 'reconcile') {
          checks.push(body);
          afterLookup();
          return { status: 200, json: async () => proofReply };
        }
        assert.equal(body.action,'lookup');lookups.push(body);afterLookup();
        return { status:200,json:async()=>lookupResult };
      }
      assert.equal(url, 'https://padlhub.su/api/subscriptions/checkout-status');
      calls.push(body);
      change();
      return {
        status: 200,
        json: async () => state === 'unavailable' ? { state } : ({
          ...body, ...monthly,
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
    monthly:(released:boolean,proof?:unknown)=>{monthly={monthlyOwner:true,reservationReleased:released};receipt=proof},
    confirmations:()=>confirmations,
    lookup: (result: unknown) => { lookupResult = result; },
    onLookup: (run: () => void) => { afterLookup = run; },
    locks,
    checks,
    setProof: (reply: unknown, separate = false) => { proofReply = reply; secondary = separate; },
    run: (resume = false, explicit = false) => api.recoverInvoice(offer, 'fixture', () => true, resume, explicit),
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
  const card = await f.run(), resume = await f.run(true);
  assert.equal(card.status, 'active');
  assert.equal(resume.status, 'redirect');
  for (const result of [card, resume]) {
    assert.ok('transactionId' in result);
    assert.equal(result.transactionId, id);
    assert.equal(result.amountMinor, 880000);
  }
  assert.deepEqual(f.lookups, [{action:'lookup'}, {action:'lookup'}]);
  assert.deepEqual(f.calls, [false,true].map(resume => ({
    version: 1, offer: 'ra-boost', transactionId: id, amountMinor: 880000, resume,
  })));
  assert.equal(f.store.get(weeklyKey), JSON.stringify(withoutId));
  for (const [state, expected] of [['paid','paid'],['closed','restart'],['paid-review','pending'],['review','pending']]) {
    const g = weekly(state);
    const result = await g.run();
    assert.equal(result.status, expected);
    if (expected === 'pending') assert.ok('reviewOnly' in result && result.reviewOnly);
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

test('all four direct offers recover by the original ref before a separate CUP decision; never create on retry',async()=>{
  for(const key of ['residency','ra','energy5','friendship-two-hours']){
    const attempt={...withoutId,key,amountMinor:2380000};
    const request={version:1,offer:key,paymentRef:attempt.paymentRef,amountMinor:attempt.amountMinor};
    const result={...request,productId:'synthetic',transactionId:id};
    for(const mode of ['active','closed','wrong-ref','wrong-product','changed','unknown','link','saved']){
      const f=fixture(mode==='closed'?'closed':'active',key);
      f.store.set('padlhub_zero_checkout_attempt_v1:'+key,JSON.stringify({...attempt,...(mode==='saved'?{transactionId:id}:{})}));
      f.store.set(mine,JSON.stringify({kind:'ordinary',paymentRef:attempt.paymentRef}));
      f.lookup(mode==='unknown'?null:mode==='wrong-ref'?{...result,paymentRef:'zero-'+id.slice(0,-1)+'7'}:
        mode==='wrong-product'?{...result,productId:'another'}:mode==='link'?{...result,paymentUrl:'https://fixture.invalid'}:result);
      if(mode==='changed')f.onLookup(f.switch);
      const actual=await f.run(true);
      assert.equal(actual.status,mode==='closed'?'restart':['active','saved'].includes(mode)?'redirect':'pending');
      assert.deepEqual(f.lookups,mode==='saved'?[]:[{...request,action:'lookup',...(key==='residency'?{verifyMissing:true}:{})}]);
      assert.equal(f.calls.length,['closed','active','saved'].includes(mode)?1:0);
      assert.equal(f.store.size,mode==='closed'?0:2);
    }
  }
});

test('one hour only clears after exact owner receipt or CUP proof of canonical release',async()=>{
  for(const mode of ['unknown','other','released','receipt']){
    const f=fixture('closed','friendship','friendship');
    const attempt={...withoutId,key:'friendship',amountMinor:2380000};
    f.store.set('padlhub_zero_checkout_attempt_v1:friendship',JSON.stringify(attempt));
    f.store.set(mine,JSON.stringify({kind:'ordinary',paymentRef:attempt.paymentRef,counterKey:'friendship',annual:false}));
    f.monthly(mode==='released',mode==='unknown'?null:{paymentRef:attempt.paymentRef,counterKey:'friendship',status:'FAILED',
      failed:true,paid:false,paymentUrl:null,transactionId:mode==='other'?'another':id,
      checkoutReset:{version:1,state:'PROVIDER_EXPIRED_UNPAID',paymentRef:attempt.paymentRef,transactionId:id,operationId:id,
        closureKind:'PROVIDER_CARD_EXPIRED_UNPAID',expireAcknowledged:false,terminalCardStatus:'REJECTED',declineOutcome:'EXPIRED',
        paymentIdSha256:'1'.repeat(64),paymentUrlSha256:'a'.repeat(64),verifiedAt:new Date().toISOString()}});
    const cleared=mode==='released'||mode==='receipt';
    assert.equal((await f.run()).status,cleared?'restart':'pending');
    assert.equal(f.store.size,cleared?0:2);
    assert.equal(f.confirmations(),mode==='released'?0:1);
  }
});

test('create transport accepts only a bound invoice or an explicit pre-dispatch refusal', async () => {
  const api = {} as typeof import('../../src/components/subscription-storefront/storefrontInvoice');
  const attempt = { key: 'ra', paymentRef: 'zero-' + id, amountMinor: 79000 };
  const expected = { version: 1, offer: attempt.key, paymentRef: attempt.paymentRef, amountMinor: attempt.amountMinor };
  const create = { returnUrl: 'https://padlhub.ru/sub_hab?phCheckoutReturn=ra' };
  const invoice = { ...expected, productId: 'fixture', transactionId: id };
  const refusal = { offer: 'ra', paymentRef: attempt.paymentRef, code: 'INVOICE_QUOTE_UNVERIFIED', providerAttempted: false };
  let reply: unknown = invoice, current = true, refused = 0, requests = 0;
  vm.runInNewContext(compiled, {
    exports: api, IS_DEV_RELEASE_CHANNEL: false, AbortController, setTimeout, clearTimeout,
    fetch: async (url: string, opts: RequestInit) => {
      requests++;
      assert.equal(url, 'https://padlhub.su/api/subscriptions/checkout-invoice');
      assert.equal(opts.redirect, 'error');
      assert.equal((opts.headers as Record<string,string>)['Idempotency-Key'], attempt.paymentRef);
      assert.deepEqual(JSON.parse(String(opts.body)), {...expected, action:'create', ...create});
      if (reply === null) throw Error('lost response');
      return { status: 200, json: async () => reply };
    },
  });
  const run = () => api.storefrontInvoice(attempt,'fixture','synthetic',()=>current,create,()=>refused++);
  assert.equal(await run(),id);
  for (reply of [null,{...invoice, amountMinor:1},{...invoice,extra:true},
    {...refusal,providerAttempted:true},{...refusal,paymentRef:'other'},{...refusal,offer:'other'}]) {
    assert.equal(await run(),null);
  }
  assert.equal(refused,0);
  reply = refusal;
  assert.equal(await run(),null);
  assert.equal(refused,1);
  current = false;
  assert.equal(await run(),null);
  assert.equal(requests,8);
});

test('missing Residency invoice only releases the exact pair after explicit fresh server proof', async () => {
  const k = 'padlhub_zero_checkout_attempt_v1:residency';
  const attempt = { ...withoutId, key: 'residency', amountMinor: 79000 };
  const proof = { version: 1, state: 'no-open-invoice', offer: 'residency', productId: 'synthetic',
    amountMinor: 79000, paymentRef: attempt.paymentRef, checkedAt: new Date().toISOString() };
  for (const mode of ['ok', 'wait', 'background', 'wrong-ref', 'stale', 'extra', 'changed', 'owner', 'amount', 'storage', 'old-api']) {
    const f = fixture('active', 'residency');
    f.store.set(k, JSON.stringify(attempt));
    f.store.set(mine, JSON.stringify({ kind: 'ordinary', paymentRef: attempt.paymentRef }));
    const first = { ...proof, state: 'recheck', retryAfterSeconds: 1500 } as Record<string, unknown>;
    delete first.checkedAt;
    f.lookup(mode === 'wait' ? first : mode === 'old-api' ? { state: 'unavailable' } :
      mode === 'wrong-ref' ? { ...proof, paymentRef: 'zero-' + another } :
      mode === 'amount' ? { ...proof, amountMinor: 1 } :
      mode === 'owner' ? { ...proof, productId: 'other' } :
      mode === 'stale' ? { ...proof, checkedAt: new Date(0).toISOString() } :
      mode === 'extra' ? { ...proof, transactionId: id } : proof);
    if (mode === 'changed') f.onLookup(f.switch);
    if (mode === 'storage') f.onLookup(() => f.store.set(mine, JSON.stringify({ kind: 'ordinary', transactionId: id })));
    const result = await f.run(mode !== 'background');
    assert.equal(result.status, mode === 'ok' ? 'restart' : 'pending', mode);
    if (mode === 'wait') assert.match('message' in result ? result.message : '', /25 мин/);
    assert.equal(f.store.size, mode === 'ok' ? 0 : 2, mode);
    assert.equal(f.calls.length, 0);
    assert.deepEqual(f.lookups, [{ version: 1, action: 'lookup', offer: 'residency', amountMinor: 79000,
      paymentRef: attempt.paymentRef, ...(mode === 'background' ? {} : { verifyMissing: true }) }]);
  }
});

test('monthly promo archive releases only its unchanged account and offer pair, without a new purchase', async () => {
  const paymentRef = 'zero-' + id;
  const receipt = { version: 1, state: 'VERIFIED_NO_INVOICE', productId: 'synthetic', paymentRef,
    amountMinor: 882000, verifiedAt: new Date().toISOString() };
  const entry = 'padlhub_zero_checkout_attempt_v1:friendship';
  for (const mode of ['exact', 'missing', 'wrongAmount', 'wrongProduct', 'otherRef', 'paid', 'transaction',
    'legacy', 'race', 'logout', 'otherAccount', 'known', 'extra', 'active']) {
    const f = fixture(mode === 'active' ? 'active' : 'unavailable', 'friendship', 'friendship');
    f.store.set(entry, JSON.stringify({ ...withoutId, key: 'friendship', amountMinor: 882000,
      ...(mode === 'known' ? { transactionId: id } : {}),
      ...(mode === 'otherAccount' ? { ownerBinding: another } : {}) }));
    f.store.set(mine, JSON.stringify({ kind: 'ordinary', paymentRef, counterKey: 'friendship', annual: false,
      ...(mode === 'extra' ? { paid: false } : {}) }));
    if (mode === 'legacy') f.store.set(legacy, JSON.stringify([{ counterKey: 'friendship', paymentRef }]));
    f.monthly(false, { status: 'FAILED', failed: true, paid: mode === 'paid', paymentUrl: null,
      transactionId: mode === 'transaction' ? id : null, paymentRef, counterKey: 'friendship',
      checkoutReset: mode === 'missing' ? null : { ...receipt,
        ...(mode === 'wrongAmount' ? { amountMinor: 1 } : {}),
        ...(mode === 'wrongProduct' ? { productId: 'foreign' } : {}),
        ...(mode === 'otherRef' ? { paymentRef: 'foreign' } : {}) } });
    if (mode === 'race') f.onLookup(() => f.store.set(mine, 'changed'));
    if (mode === 'logout') f.onLookup(f.switch);
    const result = await f.run(true);
    assert.equal(result.status === 'restart', mode === 'exact', mode);
    assert.equal(f.store.has(mine), mode !== 'exact', mode);
    if (mode === 'exact') assert.equal(f.store.size, 0);
    if (['known', 'otherAccount', 'extra', 'legacy', 'active'].includes(mode)) assert.equal(f.confirmations(), 0);
    assert.equal(f.lookups.length, 0);
  }
});

test('all six plans reconcile an old matching account/offer transaction without a second order', async () => {
  for (const offer of ['ra', 'residency', 'energy5', 'friendship-two-hours', 'ra-boost', 'friendship']) {
    for (const state of ['paid', 'closed', 'review', 'active', 'unavailable', 'mismatch', 'replacement']) {
      const f = fixture(state, offer);
      const k = 'padlhub_zero_checkout_attempt_v1:' + offer;
      f.store.set(k, JSON.stringify({ ...withoutId, key: offer, amountMinor: offer === 'ra-boost' ? 880000 : 2380000, transactionId: id }));
      f.store.set(mine, JSON.stringify({ kind: 'ordinary', transactionId: state === 'mismatch' ? id.slice(0,-1)+'4' : id }));
      if (state === 'replacement') f.onread(() => f.store.set(k, 'other'));
      if (offer === 'friendship') f.monthly(true);
      const r = await f.run(true, true);
      assert.equal(r.status, state === 'paid' ? 'paid' : state === 'closed' ? 'restart'
        : state === 'active' ? 'redirect' : 'pending', offer + ' ' + state);
      assert.equal(f.store.size, ['paid','closed'].includes(state) ? 0 : 2);
      assert.equal(f.lookups.length + f.checks.length, 0);
      assert.equal(f.calls.length, state === 'mismatch' ? 0 : 1);
      if (state === 'replacement') assert.equal(f.store.get(k), 'other');
    }
  }
});

test('lost direct attempt: only an explicit, fresh, exact receipt can release an unchanged owner marker', async () => {
  for (const offer of ['ra-boost', 'ra', 'energy5', 'friendship-two-hours', 'residency']) {
    for (const mode of ['clear','wait','unknown','link','wrong-amount','session','tab','stale','wrong-ref','wrong-product','locked','foreign','malformed']) {
      const f = fixture('active', offer);
      const k = 'padlhub_zero_checkout_attempt_v1:' + offer;
      f.store.set(k, JSON.stringify({ ...withoutId, key: offer, ...(mode === 'foreign' ? { ownerBinding: another } : {}) }));
      if (mode === 'locked') f.locks.add(mine);
      if (mode === 'malformed') f.store.set(mine, '{');
      const b = { version: 1, offer, paymentRef: withoutId.paymentRef, amountMinor: withoutId.amountMinor };
      const receipt = { ...b, productId: 'synthetic', state: 'no-open-invoice', checkedAt: new Date().toISOString() };
      f.setProof(mode === 'unknown' ? null : mode === 'wait' ? { ...b, productId: 'synthetic', state: 'recheck', retryAfterSeconds: 180 }
        : mode === 'link' ? { ...receipt, paymentUrl: 'https://fixture.invalid' }
        : mode === 'wrong-amount' ? { ...receipt, amountMinor: 1 }
        : mode === 'wrong-ref' ? { ...receipt, paymentRef: 'other' }
        : mode === 'wrong-product' ? { ...receipt, productId: 'other' }
        : mode === 'stale' ? { ...receipt, checkedAt: new Date(0).toISOString() } : receipt);
      f.lookup(null);
      await f.run();
      assert.equal(f.checks.length, 0);
      if (mode === 'session') f.onLookup(f.switch);
      if (mode === 'tab') f.onLookup(() => f.store.set(k, 'newer'));
      const r = await f.run(false, true);
      assert.equal(r.status, mode === 'clear' ? 'restart' : mode === 'foreign' ? 'idle' : 'pending', offer + ' ' + mode);
      assert.equal(f.store.size === 0, mode === 'clear', mode);
      if (mode === 'tab') assert.equal(f.store.get(k), 'newer');
      if (mode === 'wait') assert.match('message' in r ? r.message : '', /3 мин/);
      if (mode === 'clear') assert.deepEqual(f.checks, [{ ...b, action: 'reconcile' }]);
      assert.equal(f.calls.length, 0);
    }
  }
});

test('club and promotional checkout release only their own exact closed order and protect other markers', async () => {
  for (const offer of ['academy', 'atlanty', 'vsk', 'topocraty', 'patriots', 'ra-promo', 'friendship-promo', 'academy-promo']) {
    for (const state of ['closed', 'paid', 'active', 'wrong-id', 'unavailable', 'conflict', 'foreign']) {
      const f = fixture('active', offer);
      const k = 'padlhub_zero_checkout_attempt_v1:' + offer;
      const promo = offer.endsWith('-promo') ? 'padlhub_storefront_promo_attempt_v1:' + offer : null;
      if (promo) f.store.set(promo, 'pending');
      f.store.set(k, JSON.stringify({ ...withoutId, key: offer, transactionId: id,
        ...(state === 'foreign' ? { ownerBinding: another } : {}) }));
      f.store.set(mine, JSON.stringify({ kind: 'ordinary', paymentRef: state === 'conflict' ? 'unrelated' : withoutId.paymentRef }));
      const b = { version: 1, offer, paymentRef: withoutId.paymentRef, amountMinor: withoutId.amountMinor, transactionId: id };
      f.setProof({ ...b, state: state === 'wrong-id' ? 'closed' : state, transactionId: state === 'wrong-id' ? id.slice(0,-1)+'1' : id,
        productId: 'synthetic', checkedAt: new Date().toISOString() }, true);
      const result = await f.run(false, true);
      assert.equal(result.status, state === 'closed' ? 'restart' : state === 'paid' ? 'paid' : 'pending');
      assert.equal(f.store.has(k), !['closed','paid'].includes(state));
      assert.equal(f.store.has(mine), !['closed','paid'].includes(state));
      if (promo) assert.equal(f.store.get(promo), state === 'paid' ? 'settled' : state === 'closed' ? undefined : 'pending');
      if (state === 'active') assert.match('message' in result ? result.message : '', /ещё действует/);
      assert.equal(f.calls.length + f.lookups.length, 0);
      assert.equal(f.checks.length, ['conflict', 'foreign'].includes(state) ? 0 : 1);
    }
  }
});

test('an isolated account reference requires a journal binding and a second independent receipt', async () => {
  for (const state of ['paid', 'closed', 'review', 'active', 'bad-amount', 'stale', 'missing', 'changed']) {
    const f = fixture(state === 'bad-amount' || state === 'changed' ? 'closed' : state);
    f.store.set(mine, JSON.stringify({ kind: 'ordinary', paymentRef: withoutId.paymentRef }));
    f.setProof({ version: 1, offer: 'ra', productId: 'synthetic', paymentRef: withoutId.paymentRef,
      state: 'bound', transactionId: state === 'missing' ? undefined : id,
      amountMinor: state === 'bad-amount' ? 1 : 2380000,
      checkedAt: state === 'stale' ? new Date(0).toISOString() : new Date().toISOString() });
    if (state === 'changed') f.onread(() => f.store.set(mine, 'newer'));
    await f.run();
    assert.equal(f.checks.length, 0);
    const result = await f.run(false, true);
    assert.equal(result.status, state === 'closed' ? 'restart' : ['active', 'paid'].includes(state) ? state : 'pending', state);
    assert.equal(f.store.has(mine), !['closed', 'paid'].includes(state));
    assert.equal(f.calls.length, ['stale','missing'].includes(state) ? 0 : 1);
    if (state === 'changed') assert.equal(f.store.get(mine), 'newer');
  }
});

test('a direct cabinet purchase cannot release a managed monthly hold and vice versa', async () => {
  const f = fixture('closed', 'friendship', 'friendship');
  const raw = JSON.stringify({ kind: 'catalog', paymentRef: withoutId.paymentRef, transactionId: id });
  f.store.set(mine, raw);
  f.monthly(true);
  assert.equal((await f.run(true, true)).status, 'pending');
  assert.equal(f.store.get(mine), raw);
  assert.equal(f.calls.length + f.checks.length + f.confirmations(), 0);
});

test('stale promotional paid flags still require a matching paid receipt before settling', async () => {
  for (const state of ['paid', 'closed']) {
    const offer = 'academy-promo';
    const f = fixture('active', offer);
    const k = 'padlhub_zero_checkout_attempt_v1:' + offer;
    const promo = 'padlhub_storefront_promo_attempt_v1:' + offer;
    f.store.set(k, JSON.stringify({ ...withoutId, key: offer, state: 'paid', transactionId: id }));
    f.store.set(promo, 'pending');
    f.setProof({ version: 1, offer, paymentRef: withoutId.paymentRef, transactionId: id,
      state, amountMinor: withoutId.amountMinor, productId: 'synthetic', checkedAt: new Date().toISOString() }, true);
    assert.equal((await f.run(false, true)).status, state === 'paid' ? 'paid' : 'pending');
    assert.equal(f.store.get(promo), state === 'paid' ? 'settled' : 'pending');
    assert.equal(f.store.has(k), state !== 'paid');
  }
});
