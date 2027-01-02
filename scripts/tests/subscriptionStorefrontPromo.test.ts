import { parseZeroOperationLink } from '../../src/components/subscription-storefront/zeroCheckoutResume.ts';
import { hasVerifiedCheckoutReset, parseZeroAttempt } from '../../src/components/subscription-storefront/zeroCheckoutCustody.ts';
import { ORBIT_PRODUCT_ID, RA_BOOST_PRODUCT_ID } from '../../src/consts/subscriptionProductIds.ts';
import * as orbitOffer from '../../src/components/subscription-storefront/orbitOffer.ts';
import { ORBIT_PRODUCT_ID as BACKEND_ORBIT_PRODUCT_ID, ORBIT_STUDIOS as BACKEND_ORBIT_STUDIOS } from '../patch_live_lk1_orbit.mjs';
import { fastOfferKey } from '../../src/components/subscription-storefront/zeroCheckoutOffers.ts';
import * as storefrontCatalog from '../../src/components/subscription-storefront/catalog.ts';
const { isSubHabCatalogue } = storefrontCatalog;
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { isResidencyPurchaseRoute, RESIDENCY_PRODUCT_ID } from '../../src/residency/residencyPurchase.ts';
import { buildVivaOAuthReturnUrl, readPendingVivaOAuth } from '../../src/utils/vivaOAuth.ts';
import { getVivaOAuthStorageKey } from '../../src/utils/authMode.ts';

function loadModule<T>(file: string, stubs: Record<string, unknown> = {}, globals: Record<string, unknown> = {}): T {
  const source = readFileSync(new URL(`../../src/${file}`, import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from\s+['"][^'"]+['"];\n/gm, '');
  const compiled = ts.transpileModule(`const { ${Object.keys(stubs).join(', ')} } = __stubs;\n${source}`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const context = { exports: {}, __stubs: stubs, URL, URLSearchParams, require: () => ({}), ...globals };
  vm.runInNewContext(compiled, context);
  return context.exports as T;
}

const catalog = loadModule<typeof import('../../src/utils/tournamentSubscriptionCatalog')>('utils/tournamentSubscriptionCatalog.ts');
const promo = loadModule<typeof import('../../src/components/subscription-storefront/promo')>('components/subscription-storefront/promo.ts', catalog);
const { legacyZeroOffersForProduct } = loadModule<typeof import('../../src/components/subscription-storefront/zeroCheckoutProducts')>(
  'components/subscription-storefront/zeroCheckoutProducts.ts', { ...catalog, ...storefrontCatalog, ...promo, ORBIT_PRODUCT_ID, RA_BOOST_PRODUCT_ID });
const fixturePhone = `+${'7'}${'900000000'}`;

function paymentFixture() {
  const calls: { productId: string; phone: string; options: Record<string, unknown> }[] = [];
  const stored = new Map<string, string>();
  let result: unknown = { data: { paymentUrl: 'https://bank.example/promo', toPay: 490000 }, error: null };
  const locks = new Set<string>();
  let storageFails = false;
  let transportThrows = false;
  const globals = {
    window: {
      location: { href: 'https://padlhub.ru/sub_hab?offer=friendship-promo&authMode=viva&utm_source=piter' },
      localStorage: {
        removeItem: (key: string) => { stored.delete(key); },
        getItem: (key: string) => { if (storageFails) throw new Error('storage disabled'); return stored.get(key) ?? null; },
        setItem: (key: string, value: string) => { if (storageFails) throw new Error('storage disabled'); stored.set(key, value); },
      },
    },
    navigator: { locks: { request: async (key: string, _options: unknown, fn: (lock: unknown) => Promise<unknown>) => {
      if (locks.has(key)) return fn(null);
      locks.add(key);
      try { return await fn({}); } finally { locks.delete(key); }
    } } },
  };
  const adapter = loadModule<typeof import('../../src/components/subscription-storefront/promoPayment')>('components/subscription-storefront/promoPayment.ts', {
    ...promo,
    StorefrontPaymentError: Error,
    appendCurrentAuthModeToNavigableUrl: (url: URL) => url,
    apiBuySubscroption: async (productId: string, phone: string, options: Record<string, unknown>) => {
      calls.push({ productId, phone, options });
      if (transportThrows) throw new Error('timeout');
      return result;
    },
  }, globals);
  return { adapter, calls, stored, globals,
    setResult: (next: unknown) => { result = next; },
    breakStorage: () => { storageFails = true; },
    breakTransport: () => { transportThrows = true; },
  };
}

test('only explicit supported promo links select promo mode; malformed links never fall back', () => {
  assert.equal(promo.readStorefrontPromoKey('?utm_source=piter'), null);
  assert.equal(promo.readStorefrontPromoKey('?offerKey=FRIENDSHIP-PROMO'), 'friendship-promo');
  assert.equal(promo.readStorefrontPromoKey('?offer=ra-promo&offerKey=ra-promo'), 'ra-promo');
  for (const query of ['?offer=', '?offer&offerKey=friendship-promo', '?offer=ra-promo&offer=friendship-promo']) {
    assert.equal(promo.readStorefrontPromoKey(query), '');
  }
  for (const key of ['', 'sport-promo', 'energy5-promo', '__proto__', 'constructor', 'unknown']) {
    assert.equal(promo.resolveStorefrontPromo(key), null);
  }
});

test('promo cards use the existing promo products and exact display prices, never regular products', async () => {
  for (const [key, productId, priceMinor, planKey] of [
    ['friendship-promo', 'c079dc82-c716-4f0e-b9ad-6aab62fb789e', 490000, 'friendship'],
    ['academy-promo', '6bda152b-0a9c-4308-82d0-3cd4e6aa680d', 1190000, 'academy'],
    ['ra-promo', '3b4806f1-6f9a-46df-a7d7-45075b4e7274', 1190000, 'ra'],
  ] as const) {
    const offer = promo.resolveStorefrontPromo(key);
    assert.equal(offer.priceMinor, priceMinor);
    assert.equal(offer.productId, productId);
    assert.equal(offer.planKey, planKey);
    assert.equal(Number(offer.priceLabel.replace(/\D/g, '')) * 100, priceMinor);
    const f = paymentFixture();
    assert.equal((await f.adapter.createStorefrontPromoPayment(key, fixturePhone)).status, 'redirect');
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].productId, productId);
    assert.equal(f.calls[0].options.retries, 0);
    assert.equal(f.stored.size, 1);
    assert.deepEqual([...f.stored.values()], ['pending']);
    assert.ok(!JSON.stringify([...f.stored]).includes(fixturePhone));
  }
});

test('bank return preserves offer, auth, attribution and cabinet without a fabricated summer ref', async () => {
  const href = 'https://padlhub.ru/sub_hab?offerKey=ra-promo&authMode=legacy&cabinetUrl=%2Flk_new&qr=TR-001&utm_source=piter&autoPurchase=1&summerPaymentRef=old#details';
  const url = new URL(promo.buildPromoReturnUrl(href));
  assert.equal(url.pathname, '/sub_hab');
  for (const [key, value] of [['offerKey', 'ra-promo'], ['authMode', 'legacy'], ['cabinetUrl', '/lk_new'], ['qr', 'TR-001'], ['utm_source', 'piter'], ['autoPurchase', '0'], ['promoPaymentReturn', '1']]) {
    assert.equal(url.searchParams.get(key), value);
  }
  assert.equal(url.searchParams.has('summerPaymentRef'), false);
  assert.equal(url.hash, '#details');
  const f = paymentFixture();
  await f.adapter.createStorefrontPromoPayment('friendship-promo', fixturePhone);
  assert.equal(f.calls[0].options.successUrl, f.calls[0].options.failUrl);
  assert.equal(new URL(String(f.calls[0].options.successUrl)).searchParams.has('summerPaymentRef'), false);
});

test('cabinet links reject external origins, credentials and executable URLs and preserve auth mode', () => {
  const href = 'https://padlhub.ru/sub_hab?offer=friendship-promo&authMode=viva';
  for (const candidate of ['https://attacker.example/login', 'javascript:alert(1)', '//attacker.example', ['https://user:password', 'padlhub.ru/lk_new'].join('@'), 'http://padlhub.ru/lk_new']) {
    assert.equal(promo.resolvePromoCabinetUrl(href, candidate), 'https://padlhub.ru/lk_new?authMode=viva');
  }
  assert.equal(promo.resolvePromoCabinetUrl(href, '/lk_new?tab=subscriptions'), 'https://padlhub.ru/lk_new?tab=subscriptions&authMode=viva');
});

test('invalid selection, missing phone, unavailable storage or locks cannot create a payment', async () => {
  const f = paymentFixture();
  for (const key of ['friendship', 'sport-promo', 'unknown']) await assert.rejects(f.adapter.createStorefrontPromoPayment(key, fixturePhone));
  await assert.rejects(f.adapter.createStorefrontPromoPayment('friendship-promo', ''));
  f.breakStorage();
  await assert.rejects(f.adapter.createStorefrontPromoPayment('friendship-promo', fixturePhone));
  assert.equal(f.calls.length, 0);
  const noLocks = paymentFixture();
  Object.assign(noLocks.globals.navigator, { locks: undefined });
  await assert.rejects(noLocks.adapter.createStorefrontPromoPayment('friendship-promo', fixturePhone));
  assert.equal(noLocks.calls.length, 0);
});

test('network, provider, malformed and unsafe redirect responses retain the attempt and never retry', async () => {
  for (const result of [
    { error: { status: 500 }, data: null }, { error: { status: 418 }, data: null },
    { data: {} }, { data: { toPay: null } }, { data: { toPay: -1 } },
    { data: { toPay: NaN } }, { data: { toPay: 490000 } },
    { data: { paid: true, toPay: 490000 } }, { data: { paid: false, toPay: 0 } },
    { data: { paymentUrl: 'javascript:alert(1)' } }, { data: { paymentUrl: 'http://bank.example/pay' } },
    { data: { paymentUrl: ['https://user:pass', 'bank.example/pay'].join('@') } },
  ]) {
    const f = paymentFixture(); f.setResult(result);
    await assert.rejects(f.adapter.createStorefrontPromoPayment('friendship-promo', fixturePhone));
    await assert.rejects(f.adapter.createStorefrontPromoPayment('friendship-promo', fixturePhone));
    assert.equal(f.calls.length, 1);
    assert.equal(f.adapter.hasPromoPaymentAttempt('friendship-promo'), true);
  }
  const f = paymentFixture(); f.breakTransport();
  await assert.rejects(f.adapter.createStorefrontPromoPayment('friendship-promo', fixturePhone));
  assert.equal(f.calls.length, 1);
  assert.equal(f.adapter.hasPromoPaymentAttempt('friendship-promo'), true);
});

test('simultaneous tabs and reloads cannot issue another create for the same offer', async () => {
  const f = paymentFixture();
  const outcomes = await Promise.allSettled([
    f.adapter.createStorefrontPromoPayment('friendship-promo', fixturePhone),
    f.adapter.createStorefrontPromoPayment('friendship-promo', fixturePhone),
  ]);
  assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 1);
  await assert.rejects(f.adapter.createStorefrontPromoPayment('friendship-promo', fixturePhone));
  assert.equal(f.calls.length, 1);
});

test('only explicit payment evidence can settle; settled markers also block accidental repeats', async () => {
  for (const data of [{ paid: true }, { toPay: 0 }, { paid: true, toPay: 0 }]) {
    const f = paymentFixture(); f.setResult({ data });
    assert.equal((await f.adapter.createStorefrontPromoPayment('friendship-promo', fixturePhone)).status, 'settled');
    assert.deepEqual([...f.stored.values()], ['settled']);
    await assert.rejects(f.adapter.createStorefrontPromoPayment('friendship-promo', fixturePhone));
    assert.equal(f.calls.length, 1);
  }
});

test('shared API never retries a subscription create, including the default cabinet path', async () => {
  const source = readFileSync(new URL('../../src/utils/apiClient.ts', import.meta.url), 'utf8');
  const start = source.indexOf('export async function apiBuySubscroption(');
  const end = source.indexOf('const TOURNAMENT_SUBSCRIPTION_PLAN_TYPES', start);
  const calls: [string, { retries: number; auth: boolean; body: string; redirect?: string }][] = [];
  const context = { exports: {} as Pick<typeof import('../../src/utils/apiClient'), 'apiBuySubscroption'>, API_BASE: 'https://fixture.invalid', RA_BOOST_PRODUCT_ID, URL, SERV2: 'https://lk-fixture.invalid/seliger', TENANT_KEY: 'fixture', SUCCESS_URL: '/ok', FAIL_URL: '/fail',
    request: async (...args: [string, { retries: number; auth: boolean; body: string; redirect?: string }]) => { calls.push(args); return {}; },
  };
  vm.runInNewContext(ts.transpileModule(source.slice(start, end), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, context);
  await context.exports.apiBuySubscroption('product', fixturePhone);
  await context.exports.apiBuySubscroption('product', fixturePhone, { retries: 0 });
  assert.equal(calls[0][1].retries, 0);
  assert.equal(calls[1][1].retries, 0);
  assert.equal(calls[1][1].auth, true);
  assert.equal(JSON.parse(calls[1][1].body).products[0].id, 'product');
  await context.exports.apiBuySubscroption(RA_BOOST_PRODUCT_ID, fixturePhone, {
    successUrl: 'https://padlhub.ru/sub_hab?phCheckoutReturn=ra-boost', expectedAmountMinor: 750000, promoCode: 'TEST', retries: 1,
  });
  assert.equal(calls.length, 3);
  assert.equal(calls[2][0], 'https://lk-fixture.invalid/lk/subscriptions/ra-boost/purchase');
  assert.equal(calls[2][1].retries, 0);
  assert.equal(calls[2][1].auth, true);
  assert.equal(calls[2][1].redirect, 'error');
  assert.deepEqual(JSON.parse(calls[2][1].body), {
    amountMinor: 750000, returnUrl: 'https://padlhub.ru/sub_hab?phCheckoutReturn=ra-boost', promoCode: 'TEST',
  });
  const leto = storefrontCatalog.TRK_LETO_OFFER;
  await context.exports.apiBuySubscroption(leto.productId, fixturePhone, { expectedAmountMinor: 680000, retries: 1 });
  const [letoUrl, init] = calls.at(-1)!;
  assert.equal(letoUrl, 'https://lk-fixture.invalid/lk/subscriptions/trk-leto/purchase');
  assert.equal(init.retries, 0);
  assert.equal(init.redirect, 'error');
  assert.equal(init.auth, true);
  assert.deepEqual(JSON.parse(init.body), { amountMinor:680000, returnUrl:'/ok' });
  const count = calls.length;
  await assert.rejects(context.exports.apiBuySubscroption(leto.productId, fixturePhone));
  await assert.rejects(context.exports.apiBuySubscroption(leto.productId, fixturePhone, {expectedAmountMinor:680000,promoCode:'NO'}));
  assert.equal(calls.length,count);
});


/** Payment adapter with a configurable Topocrats subscription id (blank = not issued). */
function loadRegularPayment(topocratyProductId: string) {
  return loadModule<typeof import('../../src/components/subscription-storefront/payment')>('components/subscription-storefront/payment.ts', {
    ...catalog,
    FRIENDSHIP_MONTHLY_PRODUCT_ID: 'c348a02b-1ffa-4bef-9c65-39b3b27b8e25',
    ATLANTY_MONTHLY_PRODUCT_ID: '3907d127-a6b0-419e-a933-4a2857f26356',
    ATLANTY_ANNUAL_PRODUCT_ID: '',
    TOPOCRATY_PRODUCT_ID: topocratyProductId,
    TOPOCRATY_PLAN_ID: 'topocraty',
    PATRIOTS_PRODUCT_ID: '37ab3713-4431-4815-96ba-d7ece76a9241',
    VSK_PRODUCT_ID: '94e32355-1c69-462b-9f2a-77f2817cb24c',
    PATRIOTS_PLAN_ID: 'patriots',
    apiBuySubscroption: () => {}, apiConfirmTournamentSubscriptionPurchase: () => {},
    apiCreateTournamentSubscriptionPurchase: () => {}, apiFetchProfile: () => {}, appendCurrentAuthModeToNavigableUrl: (url: URL) => url,
  });
}
const regularPayment = loadRegularPayment('14692232-12be-4218-9fa1-2d5b79b62035');
const liveProductFixture = (key: string, changes: Record<string, unknown> = {}) => ({
  id: key === 'vsk' ? '94e32355-1c69-462b-9f2a-77f2817cb24c' : key === 'residency' ? '4037a3a3-e551-4f9a-a9db-1410e46b8635' : '6b98e7e3-5bd3-4e94-9dc3-7723ea52513e',
  cost: key === 'vsk' ? 680000 : key === 'residency' ? 79000 : 1980000, validityDays: 30, visits: 30,
  activationDays: key === 'vsk' || key === 'residency' ? 0 : 1, type: 'GROUP', variant: 'BY_VISITS', appliesTo: 'BOOKING',
  hasStudioLimitation: false, hasDirectionLimitation: key !== 'residency',
  availableDirections: key === 'vsk' ? [4588, 6975, 6977].map(id => ({ id })) : key === 'residency' ? [] : [4588, 5278].map(id => ({ id })),
  hasTypeLimitation: true, availableTypes: (key === 'vsk' ? [1613, 2349] : key === 'residency' ? [2572] : [1613, 839]).map(id => ({ id })),
  hasDayLimitation: false, hasTimeRangeLimitation: false, hasDayTimeLimitation: false,
  ...changes,
});

const raBoostProductFixture = () => liveProductFixture('ra-boost', {
  id: RA_BOOST_PRODUCT_ID, cost: 880000, discountPrice: null, validityDays: 7, visits: 7, validityMonths: null, freezingDays: 0,
  availableDirections: [2617, 2680, 2744, 3070, 3284, 3685, 3686, 3687, 3935, 4588, 4790, 5278,
    5280, 5502, 5503, 5504, 5505, 5506, 5507, 5549, 5550, 5551, 6181, 6306, 6326, 6859, 6977, 7291, 7692, 7694].map(id => ({ id })),
  availableTypes: [605, 839, 847, 1013, 1613, 2349].map(id => ({ id })),
});

const vivaOrbitStudioIds = [
  '0ee051b1-53e2-443f-941c-9168e7b22245',
  '1ea77cbf-bc36-49a1-96d6-f35c216a409b',
  '3b52e87f-33bb-436b-a1e3-19a3b62b4ed2',
  '588b6151-f4f5-47d9-9449-80edf8cbc748',
  'b44f9ebe-8f2d-47d0-abc5-7fdafaabc86f',
];

const orbitProductFixture = () => liveProductFixture('orbit', {
  id: '0812fb95-970a-43ad-8475-eb3c1f48f5dd', cost: 1480000, validityMonths: null, freezingDays: 0,
  hasStudioLimitation: true, availableStudios: vivaOrbitStudioIds.map(id => ({ id })),
  availableDirections: [{ id: 4588 }],
  availableTypes: [605, 839, 847, 1013, 1613, 2349].map(id => ({ id })),
});

function zeroFixture(overrides: Record<string, unknown> = {}) {
  const f = paymentFixture();
  let result: any = { data: { paymentUrl: 'https://bank.example/zero', toPay: 680000 }, error: null };
  let confirmation: any = { data: { paid: true, failed: false, status: 'PAID' } };
  let price = 980000;
  let availability = true;
  const liveProducts = { vsk: liveProductFixture('vsk'), residency: liveProductFixture('residency'), 'friendship-two-hours': liveProductFixture('friendship-two-hours'), 'ra-boost': raBoostProductFixture(), orbit: orbitProductFixture() };
  let twoHourStatus: Record<string, unknown> = { counterKey: 'friendship_two_hours', productId: liveProducts['friendship-two-hours'].id,
    priceMinor: 1980000, canPurchase: true, bindingReady: true, unlimited: true, totalLimit: 0, remainingCount: 0 };
  let patriotProduct: Record<string, unknown> = {
    id: '37ab3713-4431-4815-96ba-d7ece76a9241', cost: 680000, validityDays: 30, visits: 30,
    // Live Viva redemption scope: 5278/839 has a booking discount, not a visit debit.
    hasDirectionLimitation: true, availableDirections: [4588, 6181, 6306, 6307].map(id => ({ id })),
    hasTypeLimitation: true, availableTypes: [1613, 2349].map(id => ({ id })),
  };
  let broken = false;
  let storageFails = false;
  const writes: any[] = [], confirms: any[] = [], counterRequests: string[] = [];
  Object.assign(f.globals.window.location, { origin: 'https://padlhub.ru', pathname: '/spb2', href: 'https://padlhub.ru/spb2?authMode=viva&code=private&summerPaymentRef=foreign&utm_source=tilda#old' });
  if (overrides.TRK_LETO_OFFER) f.globals.window.location.href = 'https://padlhub.ru/trk-leto';
  Object.assign(f.globals.window, { crypto: { randomUUID: () => '00000000-0000-4000-8000-000000000001' } });
  const setItem = f.globals.window.localStorage.setItem;
  f.globals.window.localStorage.setItem = (key, value) => { if (storageFails) throw new Error('storage disabled'); setItem(key, value); };
  const adapter = loadModule<typeof import('../../src/components/subscription-storefront/zeroCheckoutPayment')>('components/subscription-storefront/zeroCheckoutPayment.ts', {
    checkoutSessionToken: () => null, ...orbitOffer, ORBIT_PRODUCT_ID, SUB_HAB_RECOVERY_ENABLED: false, SUB_HAB_CLOSURE_ENABLED: false, SUB_HAB_CANCEL_ENABLED: false, ORBIT_SALE_ENABLED: false, IS_DEV_RELEASE_CHANNEL: false,
    holdMonthlyFriendship: storefrontCatalog.holdMonthlyFriendship,
    parseFriendshipTwoHoursProduct: storefrontCatalog.parseFriendshipTwoHoursProduct,
    hasVerifiedCheckoutReset, parseZeroAttempt, parseZeroOperationLink, isSubHabCatalogue, isResidencyPurchaseRoute, RA_BOOST_PRODUCT_ID, RA_BOOST_PRICE_MINOR: 880000, RA_BOOST_SALE_ENABLED: true,
    isDirectRecoveryProduct: (id: string) => ['6b98e7e3-5bd3-4e94-9dc3-7723ea52513e', 'b91e14d1-fe6e-4d0b-be39-3e45ad86b759'].includes(id), readClosedDirectCheckout: async () => false, readOrbitCheckoutState: async () => null,
    accountAttemptKeys: async (_id: string, phone: string) => ['fixture:' + (phone === fixturePhone ? 'a' : 'b').repeat(64)],
    subscriptionPromoAttemptKey: async (id: string, phone: string) => 'fixture:' + (phone === fixturePhone ? 'a' : 'b').repeat(64),
    ...regularPayment, ...promo, ...f.adapter,
    withSubscriptionPromoLock: async (_id: string, _phone: string, create: () => Promise<unknown>) => create(),
    recordOrdinarySubscriptionAttempt: async () => {},
    readSubscriptionPromoTransactionPaid: async () => false,
    ATLANTY_ANNUAL_PRICE_MINOR: 6800000,
    ATLANTY_MONTHLY_PRICE_MINOR: 680000,
    TOPOCRATY_MONTHLY_PRICE_MINOR: 680000,
    TOPOCRATY_PLAN_ID: 'topocraty',
    PATRIOTS_MONTHLY_PRICE_MINOR: 680000,
    PATRIOTS_PLAN_ID: 'patriots',
    PATRIOTS_PRODUCT_ID: '37ab3713-4431-4815-96ba-d7ece76a9241',
    VSK_PRODUCT_ID: '94e32355-1c69-462b-9f2a-77f2817cb24c',
    SERV2: 'https://primary.invalid', TRK_LETO_OFFER: storefrontCatalog.TRK_LETO_OFFER,
    API_BASE: 'https://api.vivacrm.ru', TENANT_KEY: 'iSkq6G',
    canContinue: (row: any) => row.canPurchase && row.bindingReady && row.priceMinor > 0 && row.remainingCount > 0,
    appendCurrentAuthModeToNavigableUrl: (url: URL) => { url.searchParams.set('authMode', 'viva'); return url; },
    getServ2Origin: () => 'https://fixture.invalid',
    request: async (path: string) => {
      counterRequests.push(path);
      const live = Object.values(liveProducts).find(product => path.endsWith('/products/subscriptions/' + product.id));
      if (live) return { data: live, error: null };
      if (path.includes('counterKey=friendship_two_hours')) return { data: { plans: [twoHourStatus] } };
      if (path.includes('/products/subscriptions/')) return { data: patriotProduct, error: null };
      return { data: [{ counterKey: new URL(path, 'https://fixture.invalid').searchParams.get('counterKey'), priceMinor: price, canPurchase: availability, bindingReady: true, remainingCount: 2, totalLimit: 10, unlimited: false }] };
    },
    apiBuySubscroption: async (...args: any[]) => { writes.push(args); if (broken) throw new Error('timeout'); return result; },
    apiCreateTournamentSubscriptionPurchase: async (...args: any[]) => { writes.push(args); if (broken) throw new Error('timeout'); return { ...result, data: result.data ? { toPayMinor: price, ...result.data } : result.data }; },
    apiConfirmTournamentSubscriptionPurchase: async (...args: any[]) => { confirms.push(args); return confirmation; },
    ...overrides,
  }, { ...f.globals, setTimeout, clearTimeout });
  return { ...f, setPromoResult: f.setResult, adapter, writes, confirms, counterRequests, setResult: (value: any) => { result = value; },
    setConfirmation: (value: any) => { confirmation = value; }, setPrice: (value: number) => { price = value; },
    setLiveProduct: (key: keyof typeof liveProducts, changes: Record<string, unknown>) => { liveProducts[key] = { ...liveProducts[key], ...changes }; },
    setTwoHourStatus: (changes: Record<string, unknown>) => { twoHourStatus = { ...twoHourStatus, ...changes }; },
    setPatriotProduct: (value: Record<string, unknown>) => { patriotProduct = value; },
    unavailable: () => { availability = false; }, breakTransport: () => { broken = true; }, failWrite: () => { storageFails = true; } };
}

test('Zero Block resolves exact monthly, annual and promo products; rejects arbitrary IDs', () => {
  const f = zeroFixture();
  assert.equal(f.adapter.resolveZeroOffer('atlanty-year')?.target, null);
  assert.equal(f.adapter.resolveZeroOffer('friendship-year')?.target?.counterKey, 'network_friendship');
  assert.equal(f.adapter.resolveZeroOffer('friendship-year')?.billingOptionId, 'annual');
  assert.equal(f.adapter.resolveZeroOffer('energy5')?.period, '60 дней, 5 занятий');
  for (const key of ['constructor', '__proto__', 'sport-promo', 'unknown']) assert.equal(f.adapter.resolveZeroOffer(key), null);
});

test('Zero Block sells the Atlanty club offer from the catalogue price, never the friendship counter', async () => {
  const f = zeroFixture();
  const offer = f.adapter.resolveZeroOffer('atlanty');
  assert.equal(offer?.label, 'ДРУЖБА.АТЛАНТЫ');
  assert.equal(offer?.period, '30 дней');
  assert.equal(offer?.planId, 'atlanty');
  assert.equal(offer?.billingOptionId, 'monthly');
  assert.equal(offer?.target?.counterKey, 'atlanty');
  assert.equal(offer?.target?.directProductId, '3907d127-a6b0-419e-a933-4a2857f26356');
  // No status request: the club product has no counter and the price is the catalogue price.
  assert.equal(await f.adapter.loadZeroOfferPrice('atlanty'), 680000);
  assert.equal(f.counterRequests.length, 0);
  assert.equal(f.writes.length, 0);

  await f.adapter.createZeroPayment('atlanty', fixturePhone, 680000, () => true);
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0][0], '3907d127-a6b0-419e-a933-4a2857f26356');
  assert.equal(f.writes[0][2].retries, 0);
});

test('Zero Block sells the Topocrats club subscription by its operator-issued id, without a counter request', async () => {
  const f = zeroFixture();
  const offer = f.adapter.resolveZeroOffer('topocraty');
  assert.equal(offer?.label, 'ДРУЖБА.ТОПОКРАТЫ');
  assert.equal(offer?.period, '30 дней');
  assert.equal(offer?.planId, 'topocraty');
  assert.equal(offer?.billingOptionId, 'monthly');
  assert.equal(offer?.target?.counterKey, 'topocraty');
  assert.equal(offer?.target?.directProductId, '14692232-12be-4218-9fa1-2d5b79b62035');
  assert.equal(await f.adapter.loadZeroOfferPrice('topocraty'), 680000);
  assert.equal(f.counterRequests.length, 0);
  assert.equal(f.writes.length, 0);

  await f.adapter.createZeroPayment('topocraty', fixturePhone, 680000, () => true);
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0][0], '14692232-12be-4218-9fa1-2d5b79b62035');
  assert.equal(f.writes[0][2].retries, 0);
});

test('Zero Block fails closed before a price when the Topocrats subscription id is blank', async () => {
  const f = zeroFixture({ ...loadRegularPayment('   '), TOPOCRATY_PRODUCT_ID: '   ' });
  assert.equal(f.adapter.resolveZeroOffer('topocraty')?.target, null);
  await assert.rejects(f.adapter.loadZeroOfferPrice('topocraty'));
  // Nothing was written and no durable attempt marker was left behind.
  assert.equal(f.writes.length, 0);
  assert.equal(f.stored.size, 0);
});

test('the Topocrats Tilda block only opens an offer key the bundle resolves', () => {
  const html = readFileSync(new URL('../../docs/topocraty-tilda/6-subscription-checkout.html', import.meta.url), 'utf8');
  const offerKey = /OFFER_KEY = '([^']+)'/.exec(html)?.[1];
  assert.equal(offerKey, 'topocraty');
  assert.equal(zeroFixture().adapter.resolveZeroOffer(offerKey!)?.planId, 'topocraty');
  // Годовой тариф страницы не подменяется месячным оффером.
  assert.match(html, /\[data-ph-tk-tariff="year"\]\[aria-pressed="true"\]/);
  assert.match(html, /if \(isAnnualSelected\(\)\) return;/);
});

test('Zero Block rejects a changed Topocrats price instead of charging it', async () => {
  const f = zeroFixture();
  await assert.rejects(f.adapter.createZeroPayment('topocraty', fixturePhone, 490000, () => true));
  assert.equal(f.writes.length, 0);
});

test('Zero Block Patriots offer accepts the live redemption scope, buys once and rejects a changed price', async () => {
  const f = zeroFixture();
  const offer = f.adapter.resolveZeroOffer('patriots');
  assert.equal(offer?.label, 'ДРУЖБА.ПАТРИОТЫ');
  assert.equal(offer?.period, '30 дней');
  assert.equal(offer?.target?.directProductId, '37ab3713-4431-4815-96ba-d7ece76a9241');
  assert.equal(await f.adapter.loadZeroOfferPrice('patriots'), 680000);
  assert.equal(f.counterRequests.length, 1);
  assert.match(f.counterRequests[0], /\/products\/subscriptions\/37ab3713-4431-4815-96ba-d7ece76a9241$/);
  await assert.rejects(f.adapter.createZeroPayment('patriots', fixturePhone, 490000, () => true));
  assert.equal(f.writes.length, 0);
  await f.adapter.createZeroPayment('patriots', fixturePhone, 680000, () => true);
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0][0], '37ab3713-4431-4815-96ba-d7ece76a9241');
  assert.equal(f.writes[0][2].retries, 0);
  await assert.rejects(f.adapter.createZeroPayment('patriots', fixturePhone, 680000, () => true));
  assert.equal(f.writes.length, 1);
});

test('Zero Block Patriots offer fails before a transaction if the provider price, term or coverage differs', async () => {
  for (const change of [
    { id: 'wrong-product' }, { cost: 690000 }, { validityDays: 31 }, { visits: 29 },
    { availableDirections: [4588, 6306, 6307].map(id => ({ id })) },
    { availableDirections: [4588, 6181, 6307].map(id => ({ id })) },
    { availableDirections: [4588, 6181, 6306].map(id => ({ id })) },
    { availableDirections: [4588, 6181, 6306, 6307, 5278].map(id => ({ id })) },
    { availableTypes: [{ id: 1613 }] },
    { availableTypes: [1613, 2349, 839].map(id => ({ id })) },
    { hasDirectionLimitation: false }, { hasTypeLimitation: false },
  ]) {
    const f = zeroFixture();
    f.setPatriotProduct({
      id: '37ab3713-4431-4815-96ba-d7ece76a9241', cost: 680000, validityDays: 30, visits: 30,
      hasDirectionLimitation: true, availableDirections: [4588, 6181, 6306, 6307].map(id => ({ id })),
      hasTypeLimitation: true, availableTypes: [1613, 2349].map(id => ({ id })), ...change,
    });
    await assert.rejects(f.adapter.loadZeroOfferPrice('patriots'));
    await assert.rejects(f.adapter.createZeroPayment('patriots', fixturePhone, 680000, () => true));
    assert.equal(f.writes.length, 0);
    assert.equal(f.stored.size, 0);
  }
});

test('Zero Block Patriots never redirects to the bank if transaction amount differs or is absent', async () => {
  for (const toPay of [undefined, 690000]) {
    const f = zeroFixture();
    f.setResult({ data: { paymentUrl: 'https://bank.example/zero', toPay }, error: null });
    await assert.rejects(f.adapter.createZeroPayment('patriots', fixturePhone, 680000, () => true));
    assert.equal(f.writes.length, 1);
    assert.equal(f.stored.size, 1);
    await assert.rejects(f.adapter.createZeroPayment('patriots', fixturePhone, 680000, () => true));
    assert.equal(f.writes.length, 1);
  }
});

test('Zero Block persists ref before one counter POST; reopening and concurrent clicks never create again', async () => {
  const f = zeroFixture();
  const results = await Promise.allSettled([1, 2].map(() => f.adapter.createZeroPayment('friendship', fixturePhone, 980000, () => true)));
  assert.equal(results.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(f.writes.length, 1);
  const body = f.writes[0][0];
  assert.equal(body.counterKey, 'friendship');
  const stored = [...f.stored.values()][0];
  assert.equal(JSON.parse(stored).paymentRef, body.paymentRef);
  assert.ok(!stored.includes(fixturePhone));
  assert.ok(!stored.includes('bank.example'));
  await assert.rejects(f.adapter.createZeroPayment('friendship', fixturePhone, 980000, () => true));
  assert.equal(f.writes.length, 1);
});

test('RA mail link keeps only validated campaign dimensions through checkout', () => {
  const f = zeroFixture();
  const url = 'https://padlhub.ru/sub_hab?utm_source=unisender&utm_medium=email&utm_campaign=ph_202612_gifts&utm_content=ra_boost';
  for (const href of [url, url+'&utm_campaign=other', url+'&phCheckoutReturn=ra-boost', url.replace('ra_boost','gift_cup')]) {
    f.globals.window.location.href = href+'&code=other&utm_term=ignore';
    const target = new URL(f.adapter.buildZeroReturnUrl('ra-boost'));
    assert.equal(target.searchParams.get('utm_campaign'), href === url ? 'ph_202612_gifts' : null);
    assert.ok(!target.searchParams.has('utm_term') && !target.searchParams.has('code'));
  }
});

test('Zero Block return URL keeps landing path and safe attribution, strips unrelated auth/payment parameters', () => {
  const url = new URL(zeroFixture().adapter.buildZeroReturnUrl('friendship-year'));
  assert.equal(url.pathname, '/spb2');
  assert.equal(url.searchParams.get('phCheckoutReturn'), 'friendship-year');
  assert.equal(url.searchParams.get('authMode'), 'viva');
  assert.equal(url.searchParams.get('utm_source'), 'tilda');
  assert.equal(url.searchParams.has('code'), false);
  assert.equal(url.searchParams.has('summerPaymentRef'), false);
  assert.equal(url.hash, '');
});

test('Zero Block does not create after closing, unavailable inventory, changed price, missing locks/storage', async () => {
  for (const setup of [
    (f: ReturnType<typeof zeroFixture>) => f.unavailable(),
    (f: ReturnType<typeof zeroFixture>) => f.setPrice(1000000),
    (f: ReturnType<typeof zeroFixture>) => f.failWrite(),
    (f: ReturnType<typeof zeroFixture>) => Object.assign(f.globals.navigator, { locks: undefined }),
  ]) {
    const f = zeroFixture(); setup(f);
    await assert.rejects(f.adapter.createZeroPayment('friendship', fixturePhone, 980000, () => true));
    assert.equal(f.writes.length, 0);
  }
  const f = zeroFixture();
  await assert.rejects(f.adapter.createZeroPayment('friendship', fixturePhone, 980000, () => false));
  assert.equal(f.writes.length, 0); assert.equal(f.stored.size, 0);
});

test('Zero Block direct purchases disable retries and retain unknown outcomes, including malformed/free responses', async () => {
  for (const data of [{}, { toPay: 0 }, { paid: true, toPay: 100 }, { paymentUrl: 'javascript:alert(1)' }, { paymentUrl: 'http://bank.example/pay' }, { paymentUrl: ['https://user:pass', 'bank.example/pay'].join('@') }]) {
    const f = zeroFixture(); f.setResult({ data });
    await assert.rejects(f.adapter.createZeroPayment('academy', fixturePhone, 980000, () => true));
    assert.equal(f.writes[0][2].retries, 0);
    await assert.rejects(f.adapter.createZeroPayment('academy', fixturePhone, 980000, () => true));
    assert.equal(f.writes.length, 1);
    assert.equal(f.adapter.hasZeroAttempt('academy'), true);
  }
  const f = zeroFixture(); f.breakTransport();
  await assert.rejects(f.adapter.createZeroPayment('friendship', fixturePhone, 980000, () => true));
  assert.equal(f.adapter.hasZeroAttempt('friendship'), true);
});

test('Zero Block confirmation uses only stored exact ref; missing local evidence and direct plans do not confirm', async () => {
  const f = zeroFixture();
  await f.adapter.confirmZeroPayment('friendship');
  assert.equal(f.confirms.length, 0);
  await f.adapter.createZeroPayment('friendship', fixturePhone, 980000, () => true);
  f.setConfirmation({ data: { status: 'FAILED', failed: true, paid: false, archived: true } });
  assert.equal((await f.adapter.confirmZeroPayment('friendship')).status, 'pending');
  assert.equal(f.adapter.hasZeroAttempt('friendship'), true);
  assert.equal(f.confirms[0][0], f.writes[0][0].paymentRef);
  f.setConfirmation({ data: { status: 'PAID', paid: true, failed: false } });
  assert.equal((await f.adapter.confirmZeroPayment('friendship')).status, 'paid');
  assert.equal(f.adapter.hasZeroAttempt('friendship'), false);
  assert.equal(f.adapter.hasRecordedZeroAttempt('friendship'), true);
  await f.adapter.confirmZeroPayment('academy');
  assert.equal(f.confirms.length, 2);
});

test('Zero Block empty counter create requires confirmation, never interprets missing price as success', async () => {
  const f = zeroFixture(); f.setResult({ data: {} }); f.setConfirmation({ data: null, error: { status: 503 } });
  const result = await f.adapter.createZeroPayment('friendship', fixturePhone, 980000, () => true);
  assert.equal(result.status, 'pending');
  assert.match('message' in result ? result.message : '', /уже отправлена/);
  assert.equal(f.confirms.length, 1);
  assert.equal(JSON.parse([...f.stored.values()][0]).state, 'pending');
});

test('Zero Block promo uses the existing product/guard and returns to the landing page', async () => {
  const f = zeroFixture();
  f.setPromoResult({ data: { paymentUrl: 'https://bank.example/promo', toPay: 1190000 }, error: null });
  const result = await f.adapter.createZeroPayment('ra-promo', fixturePhone, 1190000, () => true);
  assert.equal(result.status, 'redirect');
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].productId, promo.resolveStorefrontPromo('ra-promo').productId);
  assert.equal(new URL(String(f.calls[0].options.successUrl)).searchParams.get('phCheckoutReturn'), 'ra-promo');
  assert.equal(f.stored.size, 2);
});


test('Zero Block rejects incomplete raw flags, duplicate/wrong counters and invalid inventory', () => {
  const f = zeroFixture();
  const valid = { counterKey: 'friendship', priceMinor: 980000, canPurchase: true, bindingReady: true, unlimited: false, remainingCount: 1, totalLimit: 10 };
  assert.equal(f.adapter.parseZeroPrice({ data: { plans: [valid] } }, 'friendship'), 980000);
  for (const row of [{ ...valid, canPurchase: undefined }, { ...valid, bindingReady: undefined }, { ...valid, unlimited: undefined }, { ...valid, remainingCount: 11 }, { ...valid, priceMinor: null }, { ...valid, counterKey: 'network_friendship' }]) {
    assert.throws(() => f.adapter.parseZeroPrice([row], 'friendship'));
  }
  assert.throws(() => f.adapter.parseZeroPrice([valid, valid], 'friendship'));
  assert.throws(() => f.adapter.parseZeroPrice({ ok: false, plans: [valid] }, 'friendship'));
});

test('Zero Block bounded wait rejects a stuck operation and ignores its late result', async () => {
  const f = zeroFixture();
  let finish!: (value: string) => void;
  const pending = new Promise<string>(resolve => { finish = resolve; });
  await assert.rejects(f.adapter.withZeroDeadline(pending, 5), /Время ожидания/);
  finish('late bank redirect');
  assert.equal(await f.adapter.withZeroDeadline(Promise.resolve('ready'), 20), 'ready');
});


test('Zero Block loader rejects preloaded wrong channel and legacy runtime; compatible channel resumes UI only', async () => {
  const source = readFileSync(new URL('../../docs/zero-block/padlhub-zero-block.js', import.meta.url), 'utf8');
  for (const checkoutChannel of ['dev', 'prod', undefined]) {
    let resumed = 0;
    const document = { querySelectorAll: () => [], dispatchEvent: () => {}, addEventListener: () => {}, removeEventListener: () => {}, hidden: false };
    const window: any = { document, location: { href: 'https://padlhub.ru/spb2' }, setTimeout: () => 1, clearTimeout: () => {},
      LKWidgetSubscriptionStorefront: { checkoutVersion: 1, checkoutChannel, openCheckout: () => { throw new Error('No auto-purchase'); }, resumeCheckout: () => { resumed++; }, closeCheckout: () => true } };
    vm.runInNewContext(source, { window, document, URL, URLSearchParams, AbortController, CustomEvent: class {}, setTimeout, clearTimeout });
    const instance = window.PadlHubZeroBlock.init({ offerKeys: ['ra-promo'], channel: 'prod' });
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(instance.getState('ra-promo').checkoutReady, checkoutChannel === 'prod');
    assert.equal(resumed, checkoutChannel === 'prod' ? 1 : 0);
    assert.equal(instance.destroy(), true);
  }
});


for (const key of ['residency', 'friendship-two-hours'] as const) {
  test(`Zero Block ${key} reads the exact public product and live price without admin-only fields or writes`, async () => {
    const f = zeroFixture();
    const offer = f.adapter.resolveZeroOffer(key)!;
    assert.equal(offer.liveProductId, liveProductFixture(key).id);
    assert.equal(offer.target, null);
    assert.equal(offer.billingOptionId, key === 'residency' ? 'monthly' : 'monthly-two-hours');
    const quote = await f.adapter.loadZeroOfferQuote(key);
    assert.equal(quote.priceMinor, liveProductFixture(key).cost);
    assert.equal(quote.activationDays, liveProductFixture(key).activationDays);
    f.setLiveProduct(key, { cost: 123456 });
    if (key !== 'residency') f.setTwoHourStatus({ priceMinor: 123456 });
    assert.equal(await f.adapter.loadZeroOfferPrice(key), 123456);
    assert.ok(f.counterRequests.some(url => url.endsWith('/products/subscriptions/' + offer.liveProductId)));
    assert.equal(f.writes.length, 0); assert.equal(f.stored.size, 0);
  });

  test(`Zero Block ${key} rejects malformed terms before writes or attempt markers`, async () => {
    for (const change of [{ cost: 0 }, { cost: -1 }, { cost: 1.1 }, { cost: '79000' }, { cost: NaN },
      { validityDays: 31 }, { visits: 0 }, { activationDays: undefined }, { activationDays: -1 }, { activationDays: 1.1 },
      { type: 'INDIVIDUAL' }, { variant: 'BY_MINUTES' }, { appliesTo: null }, { showToUser: false }, { productType: 'ONE_TIME' }]) {
      const f = zeroFixture(); f.setLiveProduct(key, change);
      await assert.rejects(f.adapter.loadZeroOfferPrice(key));
      await assert.rejects(f.adapter.createZeroPayment(key, fixturePhone, 79000, () => true));
      assert.equal(f.writes.length, 0); assert.equal(f.stored.size, 0);
    }
    const f = zeroFixture();
    assert.throws(() => f.adapter.parseZeroLiveProductQuote(liveProductFixture(key, { id: 'foreign' }), key));
    assert.throws(() => f.adapter.parseZeroLiveProductQuote(liveProductFixture(key), 'constructor'));
  });

  test(`Zero Block ${key} rechecks price and activation after confirmation, before the first POST`, async () => {
    for (const change of [{ cost: 1990000 }, { activationDays: 15 }]) {
      const f = zeroFixture(); const shown = await f.adapter.loadZeroOfferQuote(key);
      f.setLiveProduct(key, change);
      if (key !== 'residency' && change.cost) f.setTwoHourStatus({ priceMinor: change.cost });
      await assert.rejects(f.adapter.createZeroPayment(key, fixturePhone, shown.priceMinor, () => true, shown), /измен|подтвердить/);
      assert.equal(f.writes.length, 0); assert.equal(f.stored.size, 0);
    }
    const f = zeroFixture(); const quote = await f.adapter.loadZeroOfferQuote(key);
    await assert.rejects(f.adapter.createZeroPayment(key, fixturePhone, quote.priceMinor, () => false, quote));
    await assert.rejects(f.adapter.createZeroPayment(key, fixturePhone, quote.priceMinor, () => true));
    assert.equal(f.writes.length, 0); assert.equal(f.stored.size, 0);
  });

  test(`Zero Block ${key} uses one exact direct transaction and marker; return/confirm never purchases`, async () => {
    const f = zeroFixture(); const quote = await f.adapter.loadZeroOfferQuote(key);
    f.setResult({ data: { paymentUrl: 'https://bank.example/zero', toPay: quote.priceMinor } });
    const outcomes = await Promise.allSettled([1, 2].map(() => f.adapter.createZeroPayment(key, fixturePhone, quote.priceMinor, () => true, quote)));
    assert.equal(outcomes.filter(row => row.status === 'fulfilled').length, 1);
    assert.equal(f.writes.length, 1);
    assert.equal(f.writes[0][0], liveProductFixture(key).id);
    assert.equal(f.writes[0][2].retries, 0);
    const url = new URL(f.writes[0][2].successUrl);
    assert.equal(url.searchParams.get('phCheckoutReturn'), key);
    assert.equal(url.searchParams.has('code'), false);
    assert.equal((await f.adapter.confirmZeroPayment(key)).status, 'pending');
    assert.equal(f.confirms.length, 0); assert.equal(f.writes.length, 1);
    assert.equal(f.stored.size, 1); assert.ok(!JSON.stringify([...f.stored]).includes(fixturePhone));
    await assert.rejects(f.adapter.createZeroPayment(key, fixturePhone, quote.priceMinor, () => true, quote));
    assert.equal(f.writes.length, 1);
  });

  test(`Zero Block ${key} keeps ambiguous attempts and never redirects a mismatched transaction amount`, async () => {
    for (const data of [{ toPay: undefined }, { toPay: 1 }, { toPay: '79000' }]) {
      const f = zeroFixture(); const quote = await f.adapter.loadZeroOfferQuote(key);
      f.setResult({ data: { paymentUrl: 'https://bank.example/zero', ...data } });
      await assert.rejects(f.adapter.createZeroPayment(key, fixturePhone, quote.priceMinor, () => true, quote));
      await assert.rejects(f.adapter.createZeroPayment(key, fixturePhone, quote.priceMinor, () => true, quote));
      assert.equal(f.writes.length, 1); assert.equal(f.stored.size, 1);
    }
    const f = zeroFixture(); const quote = await f.adapter.loadZeroOfferQuote(key); f.breakTransport();
    await assert.rejects(f.adapter.createZeroPayment(key, fixturePhone, quote.priceMinor, () => true, quote));
    await assert.rejects(f.adapter.createZeroPayment(key, fixturePhone, quote.priceMinor, () => true, quote));
    assert.equal(f.writes.length, 1);
  });
}

test('new live products preserve residency-only and two-hour coverage and exact booking readiness', async () => {
  const f = zeroFixture();
  for (const change of [{ hasStudioLimitation: true }, { hasDirectionLimitation: true }, { availableTypes: [{ id: 839 }] },
    { availableTypes: [{ id: 2572 }, { id: 839 }] }]) {
    assert.throws(() => f.adapter.parseZeroLiveProductQuote(liveProductFixture('residency', change), 'residency'));
  }
  for (const change of [{ availableDirections: [{ id: 4588 }] }, { hasDirectionLimitation: undefined },
    { availableTypes: [{ id: 1613 }] }, { hasTypeLimitation: null }]) {
    assert.throws(() => f.adapter.parseZeroLiveProductQuote(liveProductFixture('friendship-two-hours', change), 'friendship-two-hours'));
  }
  for (const change of [{ counterKey: 'friendship' }, { productId: 'foreign' }, { bindingReady: false },
    { canPurchase: false }, { priceMinor: 1980001 }, { unlimited: undefined }]) {
    const f = zeroFixture(); f.setTwoHourStatus(change);
    await assert.rejects(f.adapter.loadZeroOfferPrice('friendship-two-hours'));
    await assert.rejects(f.adapter.createZeroPayment('friendship-two-hours', fixturePhone, 1980000, () => true, { priceMinor: 1980000, activationDays: 1 }));
    assert.equal(f.writes.length, 0); assert.equal(f.stored.size, 0);
  }
});

function cabinetResidencyFixture(path = '/lk_new?buyResidency=1', overrides: Record<string, unknown> = {}) {
  const f = zeroFixture(overrides);
  f.globals.window.location.href = 'https://padlhub.ru' + path;
  f.setLiveProduct('residency', {
    hasDirectionLimitation: true, availableDirections: [{ id: 7291 }],
    availableTypes: [{ id: 839 }, { id: 2572 }], validityMonths: null, freezingDays: 0,
  });
  return f;
}

test('cabinet Residency accepts current Viva terms and opens one verified invoice', async () => {
  for (const path of ['/lk_new?buyResidency=1', '/lk_new/?authMode=viva&buyResidency=1']) {
    const f = cabinetResidencyFixture(path);
    const quote = await f.adapter.loadZeroOfferQuote('residency');
    assert.equal(quote.priceMinor, 79000);
    assert.equal(f.writes.length, 0);
    f.setLiveProduct('residency', { availableTypes: [{ id: 2572 }, { id: 839 }] });
    const paymentUrl = 'https://pay.vivacrm.ru/fixture';
    f.setResult({ data: { id: 'fixture-invoice', toPay: 79000, paymentUrl } });
    const create = () => f.adapter.createZeroPayment('residency', fixturePhone, 79000, () => true, quote);
    const result = await create();
    assert.equal(result.status, 'redirect');
    if (result.status === 'redirect') assert.equal(result.paymentUrl, paymentUrl);
    await assert.rejects(create);
    assert.equal(f.writes.length, 1);
    assert.equal(f.writes[0][0], RESIDENCY_PRODUCT_ID);
    assert.equal(f.writes[0][2].retries, 0);
    assert.equal(new URL(f.writes[0][2].successUrl).searchParams.get('phCheckoutReturn'), 'residency');
  }
});

test('cabinet Residency refuses changed coverage before create and leaves other entry points isolated', async () => {
  for (const path of ['/spb2', '/lk_new?residency=1', '/lk_new?buyResidency=lifecycle',
    '/lk_new?buyResidency=1&buyResidency=1', '/lk_new?phCheckoutReturn=residency']) {
    const f = cabinetResidencyFixture(path);
    await assert.rejects(f.adapter.loadZeroOfferQuote('residency'));
  }
  for (const change of [{ availableDirections: [{ id: 7291 }, { id: 5278 }] }, { availableDirections: [{ id: 5278 }] },
    { availableTypes: [{ id: 839 }, { id: 839 }] }, { availableTypes: [{ id: 2572 }] }, { onlyInternalSale: true },
    { hasStudioLimitation: true }, { validityMonths: 1 }, { freezingDays: 1 }, { hasDayLimitation: true },
    { hasTimeRangeLimitation: true }, { hasDayTimeLimitation: true }, { cost: 80000 }, { discountPrice: 1 },
    { hasDirectionLimitation: false, availableDirections: [], availableTypes: [{ id: 2572 }] }]) {
    const f = cabinetResidencyFixture();
    const quote = await f.adapter.loadZeroOfferQuote('residency');
    f.setLiveProduct('residency', change);
    await assert.rejects(f.adapter.createZeroPayment('residency', fixturePhone, 79000, () => true, quote));
    assert.equal(f.writes.length, 0);
    assert.equal(f.stored.size, 0);
  }
});

test('cabinet Residency only resumes the existing account invoice on the payment host', async () => {
  let link = 'https://other.invalid/payment';
  let flags: Record<string, unknown> = {};
  const f = zeroFixture({ request: async (path: string) => path.includes('/transactions/')
    ? { data: { transactionStatus: 'UNPAID' } } : { data: { result: { paymentUrl: link, ...flags } } } });
  f.globals.window.location.href = 'https://padlhub.ru/lk_new?buyResidency=1';
  f.stored.set('padlhub_zero_checkout_attempt_v1:residency', JSON.stringify({
    key: 'residency', paymentRef: 'zero-' + 'a'.repeat(36), transactionId: 'fixture-invoice',
    state: 'pending', ownerBinding: 'a'.repeat(64),
  }));
  const resume = (phone: string) => f.adapter.resumeZeroPayment('residency', phone, () => true);
  assert.equal((await resume(fixturePhone)).status, 'pending');
  link = 'https://pay.vivacrm.ru/fixture';
  for (const flag of ['paid', 'failed']) {
    for (const value of ['true', 1, {}, null]) {
      flags = { [flag]: value };
      assert.equal((await resume(fixturePhone)).status, 'pending');
    }
  }
  for (const conflict of [{ toPay: 1 }, { amountMinor: 1 }, { currency: 'USD' }, { transactionId: 'other' },
    { productId: 'other' }, { state: 'REJECTED' }, { status: 'INVOICE_EXPIRED' }]) {
    flags = conflict;
    assert.equal((await resume(fixturePhone)).status, 'pending');
  }
  flags = { paid: false, failed: false };
  assert.equal((await resume('other-account')).status, 'pending');
  assert.equal((await resume(fixturePhone)).status, 'redirect');
  const storageKey = 'padlhub_zero_checkout_attempt_v1:residency';
  const original = JSON.parse(f.stored.get(storageKey)!);
  for (const change of [{ amountMinor: 1 }, { ownerBinding: undefined }]) {
    f.stored.set(storageKey, JSON.stringify({ ...original, ...change }));
    assert.equal((await resume(fixturePhone)).status, 'pending');
  }
  assert.equal(f.writes.length, 0);
});

test('cabinet Residency quarantines ambiguous invoices without redirect, resume or another create', async () => {
  const invoice = { transactionId: 'fixture-invoice', toPay: 79000, paymentUrl: 'https://pay.vivacrm.ru/fixture' };
  for (const change of [{ transactionId: undefined }, { paid: true }, { toPay: 1 }, { id: 'different' },
    { productId: 'other' }, { state: 'REJECTED' }, { status: 'INVOICE_EXPIRED' }, { currency: 'USD' },
    { paid: 'true' }, { paid: 1 }, { paid: {} }, { failed: 'false' }, { status: 'EXPIRED' },
    { paymentUrl: 'https://pay.vivacrm.ru.example.org/fixture' }, { paymentUrl: 'http://pay.vivacrm.ru/fixture' }]) {
    const f = cabinetResidencyFixture();
    const quote = await f.adapter.loadZeroOfferQuote('residency');
    f.setResult({ data: { ...invoice, ...change } });
    const create = () => f.adapter.createZeroPayment('residency', fixturePhone, 79000, () => true, quote);
    await assert.rejects(create);
    assert.equal((await f.adapter.resumeZeroPayment('residency', fixturePhone, () => true)).status, 'pending');
    await assert.rejects(create);
    assert.equal(f.writes.length, 1);
  }
});

test('sub_hab Residency ignores booking coverage and preserves the exact invoice', async () => {
  const f = zeroFixture();
  const scope = {
    hasDirectionLimitation: true,
    availableDirections: [{ id: 7291 }],
    availableTypes: [{ id: 839 }, { id: 2572 }],
    validityMonths: null,
    freezingDays: 0,
  };
  f.setLiveProduct('residency', scope);
  await assert.rejects(f.adapter.loadZeroOfferPrice('residency'));
  for (const search of ['?plans=ra,academy', '?variant=atlanty', '?offer=', '?offerKey=ra-promo']) {
    f.globals.window.location.href = 'https://padlhub.ru/sub_hab' + search;
    await assert.rejects(f.adapter.loadZeroOfferPrice('residency'));
  }
  f.globals.window.location.href = 'https://padlhub.ru/sub_hab';
  const quote = await f.adapter.loadZeroOfferQuote('residency');
  assert.equal(quote.priceMinor, 79_000);
  assert.equal(quote.activationDays, 0);
  for (const invalid of [
    { onlyInternalSale: true }, { showToUser: false }, { activationDays: 1 }, { visits: 29 },
    { id: 'foreign' }, { discountPrice: -1 }, { currency: 'USD' },
  ]) assert.throws(() => f.adapter.parseZeroLiveProductQuote(liveProductFixture('residency', { ...scope, ...invalid }), 'residency', 'sub_hab'));
  assert.equal(f.writes.length, 0);
  f.setResult({ data: { transactionId: 'fixture-residency', toPay: 79_000, paymentUrl: 'https://bank.example/zero' } });
  const result = await f.adapter.createZeroPayment('residency', fixturePhone, quote.priceMinor, () => true, quote);
  assert.equal(result.status, 'redirect');
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0][0], RESIDENCY_PRODUCT_ID);
});

test('an unverified sub_hab Residency invoice cannot be opened, resumed or recreated', async () => {
  for (const response of [
    { transactionId: 'fixture-residency', toPay: 1 },
    { transactionId: 'fixture-residency', toPay: 0, paid: true },
    { toPay: 79_000 },
  ]) {
    const f = zeroFixture();
    f.globals.window.location.href = 'https://padlhub.ru/sub_hab';
    const quote = await f.adapter.loadZeroOfferQuote('residency');
    f.setResult({ data: { ...response, paymentUrl: 'https://bank.example/zero' } });
    await assert.rejects(f.adapter.createZeroPayment('residency', fixturePhone, quote.priceMinor, () => true, quote));
    const reads = f.counterRequests.length;
    assert.equal((await f.adapter.resumeZeroPayment('residency', fixturePhone, () => true)).status, 'pending');
    assert.equal(f.counterRequests.length, reads);
    await assert.rejects(f.adapter.createZeroPayment('residency', fixturePhone, quote.priceMinor, () => true, quote));
    assert.equal(f.writes.length, 1);
  }
});

test('Zero Block adapter reads new prices through a supporting runtime and rejects old runtime without fallback', async () => {
  const source = readFileSync(new URL('../../docs/zero-block/padlhub-zero-block.js', import.meta.url), 'utf8');
  for (const support of [true, false]) {
    const opened: string[] = [], reads: string[] = [], navigation: string[] = [];
    const attributes = new Map<string, string>();
    const button = { tagName: 'BUTTON', matches: () => true,
      getAttribute: (name: string) => attributes.get(name) ?? null,
      setAttribute: (name: string, value: string) => attributes.set(name, value),
      removeAttribute: (name: string) => attributes.delete(name) };
    const document = { querySelectorAll: (selector: string) => selector.includes('.ph-buy-residency') ? [button] : [], dispatchEvent: () => {}, addEventListener: () => {}, removeEventListener: () => {}, hidden: false };
    const window: any = { document, location: { href: 'https://padlhub.ru/new', search: '', hash: '', assign: (url: string) => navigation.push(url) },
      setTimeout: () => 1, clearTimeout: () => {}, addEventListener: () => {}, removeEventListener: () => {},
      localStorage: { getItem: () => null }, sessionStorage: { getItem: () => null },
      fetch: () => { throw new Error('No raw product fetch in the adapter'); },
      LKWidgetSubscriptionStorefront: { checkoutVersion: 1, checkoutChannel: 'prod', openCheckout: (key: string) => opened.push(key),
        closeCheckout: () => true, resumeCheckout: () => {}, supportsCheckoutOffer: () => support,
        loadCheckoutOfferPrice: async (key: string) => { reads.push(key); return key === 'residency' ? 79001 : 1980000; } } };
    vm.runInNewContext(source, { window, document, URL, URLSearchParams, AbortController, CustomEvent: class {} });
    const instance = window.PadlHubZeroBlock.init({ offerKeys: ['residency', 'friendship-two-hours'], lazyCheckout: true, fallbackToCatalog: true });
    await instance.refresh();
    assert.equal(attributes.has('disabled'), !support);
    assert.equal(attributes.get('tabindex'), support ? '0' : '-1');
    for (const key of ['residency', 'friendship-two-hours']) {
      assert.equal(instance.getState(key).status, support ? 'ready' : 'error');
      if (support) { assert.equal(instance.getState(key).checkoutReady, true); assert.equal(instance.getState(key).data.remaining, null); assert.equal(instance.getState(key).data.total, null); }
      await instance.openCheckout(key);
    }
    assert.deepEqual(opened, support ? ['residency', 'friendship-two-hours'] : []);
    assert.equal(reads.length > 0, support); assert.deepEqual(navigation, []);
    assert.equal(instance.destroy(), true);
  }
});


test('new public product quotes use an explicit discounted price without computing or rounding money', async () => {
  const f = zeroFixture();
  assert.equal(f.adapter.parseZeroLiveProductQuote(liveProductFixture('residency', { discountPrice: 65432 }), 'residency').priceMinor, 65432);
  for (const discountPrice of [0, -1, 79001, '79000', 1.5, NaN]) {
    assert.throws(() => f.adapter.parseZeroLiveProductQuote(liveProductFixture('residency', { discountPrice }), 'residency'));
  }
  const options: RequestInit[] = [];
  const fresh = zeroFixture({ request: async (_url: string, init: RequestInit) => {
    options.push(init); return { data: liveProductFixture('residency') };
  } });
  await fresh.adapter.loadZeroOfferQuote('residency');
  assert.equal(options[0].cache, 'no-store');
});

test('only the explicit residency purchase and bank-return routes open checkout', () => {
  for (const query of ['?buyResidency=1', '?buyResidency=1&authMode=viva', '?phCheckoutReturn=residency']) {
    assert.equal(isResidencyPurchaseRoute(query), true);
  }
  for (const query of ['', '?residency=1&stationId=123', '?buyResidency=0', '?buyResidency=1&buyResidency=0',
    '?phCheckoutReturn=friendship', '?phCheckoutReturn=residency&phCheckoutReturn=friendship',
    '?buyResidency=1&phCheckoutReturn=foreign', '?productId=' + RESIDENCY_PRODUCT_ID]) {
    assert.equal(isResidencyPurchaseRoute(query), false);
  }
});

test('OAuth returns to the selected residency route after the cabinet callback', () => {
  const previousWindow = globalThis.window;
  const href = 'https://padlhub.ru/lk_new?buyResidency=1&authMode=viva&code=old&state=old';
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    location: { href, origin: 'https://padlhub.ru', search: new URL(href).search },
    sessionStorage: { getItem: (key: string) => storage.get(key) ?? null },
  } });
  try {
    const returnTo = buildVivaOAuthReturnUrl();
    assert.equal(isResidencyPurchaseRoute(new URL(returnTo).search), true);
    assert.equal(new URL(returnTo).searchParams.has('code'), false);
    storage.set(getVivaOAuthStorageKey(), JSON.stringify({ provider: 'yandex', state: 'fixture', codeVerifier: 'fixture',
      redirectUri: 'https://padlhub.ru/lk_new?authMode=viva', returnTo }));
    assert.equal(readPendingVivaOAuth()?.returnTo, returnTo);
  } finally {
    if (previousWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else Object.defineProperty(globalThis, 'window', { configurable: true, value: previousWindow });
  }
});


test('known paid counter payment permits a fresh renewal; uncertain legacy refs never age out', async () => {
  const f = zeroFixture();
  await f.adapter.createZeroPayment('friendship', fixturePhone, 980000, () => true);
  assert.equal(f.adapter.hasZeroAttempt('friendship'), true);
  assert.equal((await f.adapter.confirmZeroPayment('friendship')).status, 'paid');
  assert.equal(f.adapter.hasZeroAttempt('friendship'), false);
  await f.adapter.createZeroPayment('friendship', fixturePhone, 980000, () => true);
  assert.equal(f.writes.length, 2);
  assert.equal(f.adapter.hasZeroAttempt('friendship'), true);
  const legacy = zeroFixture();
  legacy.stored.set('padlhub_tournament_subscription_pending_refs', JSON.stringify([{paymentRef:'legacy-ref',counterKey:'friendship',planId:'annual',createdAt:'2000-01-01'}]));
  await assert.rejects(legacy.adapter.createZeroPayment('friendship', fixturePhone, 980000, () => true));
  assert.equal(legacy.writes.length, 0);
  assert.equal(legacy.adapter.hasZeroAttempt('friendship-year'), false);
});

test('delayed confirmation cannot overwrite a newer pending payment or authorize a third create', async () => {
  let entered!:()=>void, release!:(v: unknown)=>void;
  const started = new Promise<void>(r=>{entered=r;});
  const response = new Promise(r=>{release=r;});
  const f = zeroFixture({apiConfirmTournamentSubscriptionPurchase:()=>{entered();return response;}});
  await f.adapter.createZeroPayment('friendship',fixturePhone,980000,()=>true);
  const pending=f.adapter.confirmZeroPayment('friendship'); await started;
  const key='padlhub_zero_checkout_attempt_v1:friendship';
  const newer={key:'friendship',paymentRef:'zero-00000000-0000-4000-8000-000000000002',state:'pending'};
  f.stored.set(key,JSON.stringify(newer));
  await assert.rejects(f.adapter.createZeroPayment('friendship',fixturePhone,980000,()=>true));
  release({data:{paid:true,failed:false,status:'PAID'}});
  assert.equal((await pending).status,'pending');
  assert.deepEqual(JSON.parse(f.stored.get(key)!),newer);
  await assert.rejects(f.adapter.createZeroPayment('friendship',fixturePhone,980000,()=>true));
  assert.equal(f.writes.length,1);
});

test('every direct/counter amount and conflicting transaction id fails closed after one POST', async () => {
  for(const counter of [true,false])for(const change of [undefined,1]){
    const f=zeroFixture();if(!counter)f.setPrice(2380000);
    f.setResult({data:{paymentUrl:'https://bank.example/pay',...(counter?{toPayMinor:change}:{toPay:change})}});
    await assert.rejects(f.adapter.createZeroPayment(counter?'friendship':'academy',fixturePhone,counter?980000:2380000,()=>true));
    assert.equal(f.writes.length,1);assert.equal(f.adapter.hasZeroAttempt(counter?'friendship':'academy'),true);
  }
  const f=zeroFixture();f.setResult({data:{paymentUrl:'https://bank.example/pay',toPay:680000,id:'old-paid',transactionId:'new-pending'}});
  await assert.rejects(f.adapter.createZeroPayment('atlanty',fixturePhone,680000,()=>true));
  assert.equal(f.writes.length,1);
  assert.equal(JSON.parse([...f.stored.values()][0]).transactionId,undefined);
});


test('TRK Leto stays out of other pages and never resolves a fast, promo or annual fallback', async () => {
  const f = zeroFixture();
  const offer = storefrontCatalog.TRK_LETO_OFFER;
  assert.equal(offer.saleEnabled, true);
  for (const href of ['https://padlhub.ru/vsk','https://padlhub.ru/sub_hab?offer=trk-leto',
    'https://other.invalid/trk-leto','http://padlhub.ru/trk-leto','https://padlhub.ru/trk-leto/other']) {
    f.globals.window.location.href=href;
    assert.equal(f.adapter.canOpenZeroOffer(offer.key),false);
  }
  for(const href of ['https://padlhub.ru/trk-leto','https://www.padlhub.ru/trk-leto/?phCheckoutReturn=trk-leto']){
    f.globals.window.location.href=href;
    assert.equal(f.adapter.canOpenZeroOffer(offer.key),true);
  }
  f.globals.window.location.href='https://padlhub.ru/spb2';
  assert.equal(offer.productId, '906e163f-52c3-442d-9054-6466fe2f4d34');
  for (const key of [offer.key, offer.productId, 'trk-leto-year', 'trk-leto-promo']) {
    assert.equal(f.adapter.resolveZeroOffer(key), null);
    assert.equal(fastOfferKey(key, 'monthly'), null);
    assert.equal(fastOfferKey(key, 'annual'), null);
    await assert.rejects(f.adapter.loadZeroOfferPrice(key));
  }
});

test('TRK Leto synthetic activation uses the exact network product and refuses foreign directions', async () => {
  const offer = storefrontCatalog.TRK_LETO_OFFER;
  const product = liveProductFixture('vsk', {
    id: offer.productId, freezingDays: 0, validityMonths: null, renewalAvailable: false, timeLimitation: 'NONE',
    availableTypes: [839, 1613, 2349].map(id => ({ id })),
    availableDirections: [4588, 7291, 7608, 7610].map(id => ({ id })),
  });
  const blocked = zeroFixture();
  assert.throws(() => blocked.adapter.parseZeroLiveProductQuote(product, offer.key));
  const arrayKey = [offer.key] as unknown as string;
  assert.equal(blocked.adapter.resolveZeroOffer(arrayKey), null);
  assert.throws(() => blocked.adapter.parseZeroLiveProductQuote(product, arrayKey));
  await assert.rejects(blocked.adapter.createZeroPayment(offer.key, fixturePhone, 680000, () => true));
  assert.equal(blocked.writes.length, 0);
  const f = zeroFixture({ TRK_LETO_OFFER: { ...offer, saleEnabled: true } });
  assert.equal(f.adapter.resolveZeroOffer(offer.key)?.liveProductId, offer.productId);
  assert.equal(f.adapter.resolveZeroOffer('trk-leto-year'), null);
  assert.equal(f.adapter.parseZeroLiveProductQuote(product, offer.key).priceMinor, 680000);
  const availableDirections = [4588, 5550, 7291, 7608, 7610].map(id => ({ id }));
  const availableTypes = [839, 1013, 1613, 2349].map(id => ({ id }));
  const extended = { ...product, availableDirections, availableTypes };
  assert.equal(f.adapter.parseZeroLiveProductQuote(extended, offer.key).priceMinor, 680000);
  assert.throws(() => f.adapter.parseZeroLiveProductQuote({ ...product, availableDirections }, offer.key));
  assert.throws(() => f.adapter.parseZeroLiveProductQuote({ ...product, availableTypes }, offer.key));
  for (const change of [{ currency: 'USD' }, { id: storefrontCatalog.VSK_PRODUCT_ID }, { showToUser: false }, { cost: 6800 },
    { discountPrice: 1 }, { hasStudioLimitation: true }, { activationDays: 1 }, { visits: 29 },
    { availableTypes: [{ id: 2349 }] }, ...[6975, 6977, 7609, 4588].map(direction =>
      ({ availableDirections: [4588, 7291, 7608, direction].map(id => ({ id })) }))]) {
    assert.throws(() => f.adapter.parseZeroLiveProductQuote({ ...product, ...change }, offer.key));
  }
  assert.equal(f.writes.length, 0);
});

test('VSK sells only its exact live monthly product, without annual or arbitrary aliases', async () => {
  const f = zeroFixture();
  const offer = f.adapter.resolveZeroOffer('vsk')!;
  assert.equal(offer.label, 'Дружба.ВСК');
  assert.equal(offer.billingOptionId, 'monthly');
  assert.equal(offer.liveProductId, '94e32355-1c69-462b-9f2a-77f2817cb24c');
  for (const key of ['vsk-year', 'vsk-annual', offer.liveProductId!, 'VSK']) assert.equal(f.adapter.resolveZeroOffer(key), null);
  const quote = await f.adapter.loadZeroOfferQuote('vsk');
  assert.equal(quote.priceMinor, 680000);
  assert.equal(f.writes.length, 0);
  const outcomes = await Promise.allSettled([1, 2].map(() => f.adapter.createZeroPayment('vsk', fixturePhone, 680000, () => true, quote)));
  assert.equal(outcomes.filter(value => value.status === 'fulfilled').length, 1);
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0][0], offer.liveProductId);
  assert.equal(f.writes[0][2].retries, 0);
  assert.ok(!f.counterRequests.some(url => url.includes('counterKey=')));
  await assert.rejects(f.adapter.createZeroPayment('vsk', fixturePhone, 680000, () => true, quote));
  assert.equal(f.writes.length, 1);
});

test('VSK also accepts the original two directions in a Viva quote', async () => {
  const f = zeroFixture();
  f.setLiveProduct('vsk', { availableDirections: [{ id: 6975 }, { id: 4588 }] });
  const quote = await f.adapter.loadZeroOfferQuote('vsk');
  assert.equal(quote.priceMinor, 680000);
  assert.equal(quote.activationDays, 0);
  assert.equal(f.writes.length, 0);
});

test('VSK rejects wrong product, changed terms/scope and hidden products before purchase', async () => {
  for (const change of [{ id: 'foreign' }, { validityDays: 365 }, { visits: 31 }, { showToUser: false },
    { hasDirectionLimitation: false }, { availableDirections: [{ id: 4588 }, { id: 6180 }] },
    { availableDirections: [{ id: 4588 }, { id: 6975 }, { id: 5278 }] },
    { availableDirections: [{ id: 4588 }, { id: 6977 }] },
    { availableDirections: [{ id: 4588 }, { id: 6975 }, { id: 6977 }, { id: 6977 }] },
    { availableDirections: [{ id: 4588 }, { id: 6975 }, { id: 6977 }, { id: 5278 }] },
    { availableTypes: [{ id: 839 }, { id: 2349 }] }, { hasDayLimitation: true },
    { hasTimeRangeLimitation: true }, { hasDayTimeLimitation: true }]) {
    const f = zeroFixture(); f.setLiveProduct('vsk', change);
    await assert.rejects(f.adapter.loadZeroOfferQuote('vsk'));
    await assert.rejects(f.adapter.createZeroPayment('vsk', fixturePhone, 680000, () => true, { priceMinor: 680000, activationDays: 0 }));
    assert.equal(f.writes.length, 0); assert.equal(f.stored.size, 0);
  }
  for (const change of [{ cost: 690000 }, { activationDays: 1 }]) {
    const f = zeroFixture(), quote = await f.adapter.loadZeroOfferQuote('vsk');
    f.setLiveProduct('vsk', change);
    await assert.rejects(f.adapter.createZeroPayment('vsk', fixturePhone, 680000, () => true, quote));
    assert.equal(f.writes.length, 0);
  }
});

test('VSK retains uncertain payments and returns only to its own landing', async () => {
  const f = zeroFixture(), quote = await f.adapter.loadZeroOfferQuote('vsk');
  f.globals.window.location.href = 'https://padlhub.ru/vsk?authMode=viva&autoPurchase=1&code=fixture';
  assert.equal(new URL(f.adapter.buildZeroReturnUrl('vsk')).pathname, '/vsk');
  assert.equal(new URL(f.adapter.buildZeroReturnUrl('vsk')).searchParams.has('autoPurchase'), false);
  assert.equal((await f.adapter.confirmZeroPayment('vsk')).status, 'pending');
  assert.equal(f.writes.length, 0);
  f.breakTransport();
  await assert.rejects(f.adapter.createZeroPayment('vsk', fixturePhone, 680000, () => true, quote));
  await assert.rejects(f.adapter.createZeroPayment('vsk', fixturePhone, 680000, () => true, quote));
  assert.equal(f.writes.length, 1);
});

test('monthly hold isolates new one-hour purchases on sub_hab and preserves the original invoice', async () => {
  const f = zeroFixture({ holdMonthlyFriendship: (path: string) => storefrontCatalog.holdMonthlyFriendship(path, true) });
  for (const suffix of ['', '/', '?offer=friendship', '/?offerKey=friendship']) {
    f.globals.window.location.href = 'https://padlhub.ru/sub_hab' + suffix;
    assert.equal(f.adapter.canOpenZeroOffer('friendship'), false);
    await assert.rejects(f.adapter.loadZeroOfferQuote('friendship'), /недоступно/);
    await assert.rejects(f.adapter.createZeroPayment('friendship', fixturePhone, 980000, () => true), /недоступно/);
  }
  assert.equal(f.counterRequests.length + f.writes.length + f.stored.size, 0);
  assert.equal(f.adapter.canOpenZeroOffer('friendship-two-hours'), true);
  assert.equal(await f.adapter.loadZeroOfferPrice('friendship-two-hours'), 1980000);
  f.globals.window.location.href = 'https://padlhub.ru/ab_leto';
  await f.adapter.createZeroPayment('friendship', fixturePhone, 980000, () => true);
  const paymentRef = f.writes[0][0].paymentRef;
  f.globals.window.location.href = 'https://padlhub.ru/sub_hab';
  assert.equal(f.adapter.canOpenZeroOffer('friendship'), true);
  await assert.rejects(f.adapter.loadZeroOfferPrice('friendship'), /недоступно/);
  f.setConfirmation({ data: { paymentRef, counterKey: 'friendship', status: 'PENDING', paymentUrl: 'https://bank.example/existing' } });
  assert.equal((await f.adapter.resumeZeroPayment('friendship', fixturePhone, () => true)).status, 'redirect');
  assert.equal(f.writes.length, 1);
});

// Existing checkout continuation must never call the purchase endpoint again.
test('pending counter resumes its exact bank link despite sold-out inventory or changed card price', async () => {
  const f = zeroFixture();
  await f.adapter.createZeroPayment('friendship', fixturePhone, 980000, () => true);
  const paymentRef = f.writes[0][0].paymentRef;
  f.unavailable(); f.setPrice(999000);
  f.setConfirmation({ data: { paymentRef, counterKey: 'friendship', status: 'PENDING', paid: false, failed: false, paymentUrl: 'https://bank.example/existing' } });
  const result = await f.adapter.resumeZeroPayment('friendship', fixturePhone, () => true);
  assert.equal(result.status, 'redirect');
  assert.equal(result.paymentUrl, 'https://bank.example/existing');
  assert.equal(f.writes.length, 1);
});

test('resume checks account binding, exact ref/counter, expiry, cancellation and ambiguous results', async () => {
  const f = zeroFixture();
  await f.adapter.createZeroPayment('friendship', fixturePhone, 980000, () => true);
  const paymentRef = f.writes[0][0].paymentRef;
  const good = { paymentRef, counterKey: 'friendship', status: 'PENDING', paid: false, failed: false, paymentUrl: 'https://bank.example/existing' };
  for (const changes of [{ paymentRef: 'foreign' }, { counterKey: 'network_friendship' }, { failed: true }, { status: 'FAILED' }, { expiresAt: '2000-01-01T00:00:00Z' }, { paymentUrl: 'javascript:alert(1)' }, { paid: true }, { paymentUrl: null }]) {
    f.setConfirmation({ data: { ...good, ...changes } });
    assert.equal((await f.adapter.resumeZeroPayment('friendship', fixturePhone, () => true)).status, 'pending');
  }
  f.setConfirmation({ data: good });
  assert.equal((await f.adapter.resumeZeroPayment('friendship', 'other-account', () => true)).status, 'pending');
  assert.equal((await f.adapter.resumeZeroPayment('friendship', fixturePhone, () => false)).status, 'pending');
  f.setConfirmation({ error: { status: 503 } });
  assert.equal((await f.adapter.resumeZeroPayment('friendship', fixturePhone, () => true)).status, 'pending');
  assert.equal((await f.adapter.resumeZeroPayment('academy', fixturePhone, () => true)).status, 'pending');
  assert.equal(f.writes.length, 1);
});

test('legacy counter resume requires matching pre-existing account-scoped custody', async () => {
  const f = zeroFixture();
  await f.adapter.createZeroPayment('friendship', fixturePhone, 980000, () => true);
  const key = 'padlhub_zero_checkout_attempt_v1:friendship';
  const attempt = JSON.parse(f.stored.get(key)!); delete attempt.ownerBinding;
  f.stored.set(key, JSON.stringify(attempt));
  f.setConfirmation({ data: { paymentRef: attempt.paymentRef, counterKey: 'friendship', status: 'PENDING', paymentUrl: 'https://bank.example/existing' } });
  assert.equal((await f.adapter.resumeZeroPayment('friendship', fixturePhone, () => true)).status, 'pending');
  f.stored.set('fixture:' + 'a'.repeat(64), JSON.stringify({ kind: 'ordinary', paymentRef: attempt.paymentRef }));
  assert.equal((await f.adapter.resumeZeroPayment('friendship', fixturePhone, () => true)).status, 'redirect');
  assert.equal((await f.adapter.resumeZeroPayment('friendship', 'other-account', () => true)).status, 'pending');
  assert.equal(f.writes.length, 1);
});

test('direct resume reads authenticated transaction/operation without another purchase', async () => {
  for (const mode of ['pending', 'paid', 'failed', 'expired', 'unknown', 'account-drift', 'ref-drift']) {
    let active = true;
    const reads: any[] = [];
    const f = zeroFixture({ request: async (path: string, options: any) => {
      if (path.includes('/transactions/')) {
        reads.push([path, options]);
        return mode === 'unknown' ? { error: { status: 404 } } : { data: { transactionStatus: mode === 'paid' ? 'PAID' : 'UNPAID' } };
      }
      if (path.includes('/operations/')) {
        reads.push([path, options]);
        if (mode === 'account-drift') active = false;
        if (mode === 'ref-drift') f.stored.set('padlhub_zero_checkout_attempt_v1:academy', '{}');
        return { data: { status: 'COMPLETED', result: { paymentUrl: 'https://bank.example/direct',
          ...(mode === 'failed' ? { status: 'FAILED' } : {}), ...(mode === 'expired' ? { paymentDueDate: '2000-01-01T00:00:00Z' } : {}) } } };
      }
      return { data: [{ counterKey: 'academy', priceMinor: 980000, canPurchase: true, bindingReady: true, unlimited: true }] };
    } });
    f.setResult({ data: { transactionId: 'fixture-operation', paymentUrl: 'https://bank.example/first', toPay: 980000 } });
    await f.adapter.createZeroPayment('academy', fixturePhone, 980000, () => true);
    const result = await f.adapter.resumeZeroPayment('academy', fixturePhone, () => active);
    assert.equal(result.status, mode === 'pending' ? 'redirect' : mode === 'paid' ? 'paid' : 'pending', mode);
    assert.ok(reads.every(([, options]) => options.method === 'GET' && options.auth === true && options.retries === 0));
    assert.equal(f.writes.length, 1);
  }
});

test('resume rejects a held offer lock and rechecks session/custody after asynchronous confirm', async () => {
  let active = true;
  const f = zeroFixture({ apiConfirmTournamentSubscriptionPurchase: async (ref: string) => {
    active = false;
    return { data: { paymentRef: ref, counterKey: 'friendship', status: 'PENDING', paymentUrl: 'https://bank.example/existing' } };
  } });
  await f.adapter.createZeroPayment('friendship', fixturePhone, 980000, () => true);
  assert.equal((await f.adapter.resumeZeroPayment('friendship', fixturePhone, () => active)).status, 'pending');
  active = true;
  await f.globals.navigator.locks.request('padlhub_zero_checkout_attempt_v1:friendship', {}, async () => {
    assert.equal((await f.adapter.resumeZeroPayment('friendship', fixturePhone, () => true)).status, 'pending');
  });
  assert.equal(f.writes.length, 1);
});


test('cached real counter response without counterKey resumes exact account payment', async () => {
  const f = zeroFixture();
  await f.adapter.createZeroPayment('friendship', fixturePhone, 980000, () => true);
  const paymentRef = f.writes[0][0].paymentRef;
  f.setConfirmation({ data: { ok: true, status: 'PAYMENT_PENDING', paid: false, paymentRef, transactionId: 'existing', paymentUrl: 'https://bank.example/cached', counterKey: null } });
  assert.equal((await f.adapter.resumeZeroPayment('friendship', fixturePhone, () => true)).status, 'redirect');
  assert.equal(f.writes.length, 1);
  assert.equal(f.confirms.length, 1);
});

test('verified reset clears only exact legacy and account markers without creating a payment', async () => {
  const f = zeroFixture();
  await f.adapter.createZeroPayment('friendship', fixturePhone, 980000, () => true);
  const marker = 'padlhub_zero_checkout_attempt_v1:friendship', account = 'fixture:' + 'a'.repeat(64);
  const attempt = JSON.parse(f.stored.get(marker)!); delete attempt.ownerBinding;
  f.stored.set(marker, JSON.stringify(attempt));
  f.stored.set(account, JSON.stringify({ kind: 'ordinary', paymentRef: attempt.paymentRef }));
  const legacy = 'padlhub_tournament_subscription_pending_refs';
  f.stored.set(legacy, JSON.stringify([{ paymentRef: attempt.paymentRef, counterKey: 'friendship' }, { paymentRef: 'preserve-other', counterKey: 'academy' }]));
  const tx = '00000000-0000-4000-8000-000000000002';
  f.setConfirmation({ data: { paymentRef: attempt.paymentRef, transactionId: tx, counterKey: 'friendship', status: 'FAILED', failed: true, paid: false, paymentUrl: null,
    checkoutReset: { version: 1, state: 'PROVIDER_EXPIRED_UNPAID', paymentRef: attempt.paymentRef, transactionId: tx, operationId: '00000000-0000-4000-8000-000000000003', closureKind: 'PROVIDER_CARD_EXPIRED_UNPAID', terminalCardStatus: 'REJECTED', declineOutcome: 'EXPIRED', paymentIdSha256: 'a'.repeat(64), paymentUrlSha256: 'b'.repeat(64), expireAcknowledged: false, verifiedAt: '2026-11-01T00:00:00Z' } } });
  f.stored.set(account, JSON.stringify({ kind: 'ordinary', paymentRef: 'preserve-active' }));
  assert.equal((await f.adapter.resumeZeroPayment('friendship', fixturePhone, () => true)).status, 'pending');
  assert.ok(f.stored.has(marker));
  f.stored.set(account, JSON.stringify({ kind: 'ordinary', paymentRef: attempt.paymentRef }));
  assert.equal((await f.adapter.resumeZeroPayment('friendship', fixturePhone, () => true)).status, 'restart');
  assert.equal(f.stored.has(marker), false); assert.equal(f.stored.has(account), false);
  assert.deepEqual(JSON.parse(f.stored.get(legacy)!), [{ paymentRef: 'preserve-other', counterKey: 'academy' }]);
  assert.equal(f.writes.length, 1);
});


test('reset receipt cannot release a known different transaction or a locally paid attempt', async () => {
  for (const state of ['paid', 'pending']) {
    const f = zeroFixture(); await f.adapter.createZeroPayment('friendship', fixturePhone, 980000, () => true);
    const key = 'padlhub_zero_checkout_attempt_v1:friendship', a = JSON.parse(f.stored.get(key)!);
    a.state = state; a.transactionId = '00000000-0000-4000-8000-000000000004'; f.stored.set(key, JSON.stringify(a));
    const tx = '00000000-0000-4000-8000-000000000002';
    f.setConfirmation({ data: { paymentRef: a.paymentRef, transactionId: tx, counterKey: 'friendship', status: 'FAILED', failed: true, paid: false, paymentUrl: null,
      checkoutReset: { version: 1, state: 'PROVIDER_EXPIRED_UNPAID', closureKind: 'PROVIDER_CARD_EXPIRED_UNPAID', terminalCardStatus: 'REJECTED', declineOutcome: 'EXPIRED', paymentIdSha256: 'a'.repeat(64), paymentUrlSha256: 'b'.repeat(64), paymentRef: a.paymentRef, transactionId: tx, operationId: '00000000-0000-4000-8000-000000000003', expireAcknowledged: false, verifiedAt: '2026-11-01T00:00:00Z' } } });
    const before = f.stored.get(key);
    assert.equal((await f.adapter.resumeZeroPayment('friendship', fixturePhone, () => true)).status, state === 'paid' ? 'paid' : 'pending');
    assert.equal(f.stored.get(key), before); assert.equal(f.writes.length, 1);
  }
});

test('promo actor drift while waiting for lock does not dispatch a purchase', async () => {
  const f = paymentFixture(); let active = true;
  const acquire = f.globals.navigator.locks.request;
  f.globals.navigator.locks.request = async (...args: Parameters<typeof acquire>) => { active = false; return acquire(...args); };
  await assert.rejects(f.adapter.createStorefrontPromoPayment('friendship-promo', fixturePhone, undefined, 490000, () => active));
  assert.equal(f.calls.length, 0); assert.equal(f.stored.size, 0);
});

test('known 2.0 terminal receipt clears only matching pending custody without another purchase', async () => {
  for (const mode of ['closed', 'mismatch', 'paid', 'unknown-id', 'changed-marker']) {
    let probes = 0;
    const tx = '00000000-0000-4000-8000-000000000002';
    const f = zeroFixture({ readClosedDirectCheckout: async (_p: string, _id: string, current: () => boolean) => {
      probes++; if (mode === 'changed-marker') f.stored.set('padlhub_zero_checkout_attempt_v1:friendship-two-hours', 'replacement');
      return current();
    } });
    f.setResult({ data: { paymentUrl: 'https://bank.example/old', toPay: 1980000, transactionId: tx } });
    const quote = await f.adapter.loadZeroOfferQuote('friendship-two-hours');
    await f.adapter.createZeroPayment('friendship-two-hours', fixturePhone, 1980000, () => true, quote);
    const key = 'padlhub_zero_checkout_attempt_v1:friendship-two-hours', a = JSON.parse(f.stored.get(key)!);
    if (mode === 'paid') { a.state = 'paid'; f.stored.set(key, JSON.stringify(a)); }
    if (mode === 'unknown-id') { delete a.transactionId; f.stored.set(key, JSON.stringify(a)); }
    if (mode === 'mismatch') f.stored.set('fixture:' + 'a'.repeat(64), JSON.stringify({ kind: 'ordinary', transactionId: 'different' }));
    const result = await f.adapter.resumeZeroPayment('friendship-two-hours', fixturePhone, () => true);
    assert.equal(result.status, mode === 'closed' ? 'restart' : mode === 'paid' ? 'paid' : 'pending');
    assert.equal(f.stored.has(key), mode !== 'closed'); assert.equal(f.writes.length, 1);
    if (['mismatch', 'paid', 'unknown-id'].includes(mode)) assert.equal(probes, 0);
  }
});

function reconciliationFixture(overrides: Record<string, unknown> = {}) {
  let effect: (() => (() => void) | undefined) | undefined;
  let state: readonly string[] = [];
  let token: string | null = 'fixture-session';
  let hidden = false;
  let opened = false;
  let now = 0;
  const listeners = new Map<string, () => void>();
  const timers = new Map<number, () => void>();
  const notices: string[] = [];
  const resumes: string[] = [];
  let profiles = 0;
  const adapter = loadModule<typeof import('../../src/components/subscription-storefront/usePendingCheckoutReconciliation')>(
    'components/subscription-storefront/usePendingCheckoutReconciliation.ts', {
      useEffect: (fn: typeof effect) => { effect = fn; },
      useState: () => [state, (next: readonly string[] | ((previous: readonly string[]) => readonly string[])) => { state = typeof next === 'function' ? next(state) : next; }],
      useAuth: () => ({ isAuthenticated: true, isRestoringSession: false, isLoading: false, needsPhoneVerification: false }),
      checkoutSessionToken: () => token,
      checkoutTransportMatches: (value: string | null) => value === token && !!value,
      resolveCheckoutPhone: async () => { profiles++; return fixturePhone; },
      isSubHabDirectCheckout: () => false,
      isSubHabRecoveryOffer: () => false,
      hasCheckableSubHabAttempt: () => false,
      hasRecordedZeroAttempt: () => true,
      hasZeroAttempt: () => true,
      isCheckoutOpen: () => opened,
      isCheckoutReturn: () => false,
      resumeZeroPayment: async (key: string) => { resumes.push(key); return { status: 'pending' }; },
      ...overrides,
    }, {
      Date: { now: () => now },
      setTimeout: (fn: () => void) => { timers.set(1, fn); return 1; },
      clearTimeout: (id: number) => timers.delete(id),
      CustomEvent: class {
        type: string; options: { detail: string };
        constructor(type: string, options: { detail: string }) { this.type = type; this.options = options; }
      },
      window: {
        addEventListener: (name: string, fn: () => void) => listeners.set(name, fn),
        removeEventListener: (name: string) => listeners.delete(name),
        dispatchEvent: (event: { options: { detail: string } }) => notices.push(event.options.detail),
      },
      document: {
        get hidden() { return hidden; },
        addEventListener: (name: string, fn: () => void) => listeners.set(name, fn),
        removeEventListener: (name: string) => listeners.delete(name),
      },
    });
  return {
    start: (keys = ['friendship', 'friendship-two-hours', 'academy'], enabled = true) => {
      adapter.usePendingCheckoutReconciliation(keys, enabled);
      return effect?.();
    },
    state: () => Array.from(state), notices, resumes, profiles: () => profiles,
    setToken: (value: string | null) => { token = value; },
    setHidden: (value: boolean) => { hidden = value; },
    setOpen: (value: boolean) => { opened = value; },
    advance: () => { now += 30_000; },
    fire: (name: string) => listeners.get(name)?.(),
    timeout: () => timers.get(1)?.(),
    listeners,
  };
}
const flushReconciliation = () => new Promise<void>(resolve => setImmediate(resolve));

test('page reconciliation checks only supported visible offers and never consumes redirect/restart as a purchase', async () => {
  for (const status of ['restart', 'redirect', 'paid', 'pending']) {
    const called: string[] = [];
    const f = reconciliationFixture({ resumeZeroPayment: async (key: string) => {
      called.push(key); return { status, message: 'fixture result', paymentUrl: 'https://bank.example/should-not-open' };
    } });
    const stop = f.start(['friendship', 'ra', 'academy', 'ra-promo']);
    assert.deepEqual(f.state(), ['friendship', 'ra']);
    await flushReconciliation();
    assert.deepEqual(called, ['friendship', 'ra']);
    assert.deepEqual(f.state(), []);
    assert.equal(f.notices.length, ['restart', 'paid'].includes(status) ? 2 : 0);
    f.fire('focus'); await flushReconciliation(); assert.equal(called.length, 2);
    f.advance(); f.fire('focus'); await flushReconciliation(); assert.equal(called.length, 4);
    stop?.(); assert.equal(f.listeners.size, 0);
  }
});

test('page reconciliation skips preview, auth/transport restoration, bank return, hidden and interactive checkout', async () => {
  for (const mode of ['preview', 'auth', 'transport', 'return', 'hidden', 'open', 'legacy-only']) {
    const f = reconciliationFixture({
      ...(mode === 'auth' ? { useAuth: () => ({ isAuthenticated: true, isRestoringSession: true }) } : {}),
      ...(mode === 'transport' ? { checkoutTransportMatches: () => false } : {}),
      ...(mode === 'return' ? { isCheckoutReturn: () => true } : {}),
      ...(mode === 'legacy-only' ? { hasRecordedZeroAttempt: () => false } : {}),
    });
    f.setHidden(mode === 'hidden'); f.setOpen(mode === 'open');
    const stop = f.start(undefined, mode !== 'preview');
    await flushReconciliation();
    assert.equal(f.profiles(), 0, mode); assert.equal(f.resumes.length, 0, mode);
    stop?.();
  }
});

test('page reconciliation invalidates late confirmation after timeout, session change, hide, checkout or unmount', async () => {
  for (const mode of ['timeout', 'session', 'hidden', 'open', 'unmount']) {
    let finish!: () => void;
    let current!: () => boolean;
    const f = reconciliationFixture({ resumeZeroPayment: async (_key: string, _phone: string, guard: () => boolean) => {
      current = guard;
      await new Promise<void>(resolve => { finish = resolve; });
      return { status: 'restart', message: 'must not announce stale result' };
    } });
    const stop = f.start(['friendship']); await flushReconciliation();
    f.fire('focus'); assert.equal(f.profiles(), 1);
    if (mode === 'timeout') f.timeout();
    if (mode === 'session') f.setToken('replacement-session');
    if (mode === 'hidden') f.setHidden(true);
    if (mode === 'open') f.setOpen(true);
    if (mode === 'unmount') stop?.();
    assert.equal(current(), false, mode);
    finish(); await flushReconciliation();
    assert.equal(f.notices.length, 0, mode);
    if (mode !== 'unmount') assert.deepEqual(f.state(), []);
    stop?.();
  }
});

test('page reconciliation rejects profile session drift and makes errors retryable without deleting custody', async () => {
  const f = reconciliationFixture({ resolveCheckoutPhone: async () => { f.setToken('replacement-session'); return fixturePhone; } });
  const stop = f.start(); await flushReconciliation();
  assert.equal(f.resumes.length, 0); assert.deepEqual(f.state(), []); stop?.();
  let calls = 0;
  const failure = reconciliationFixture({ resumeZeroPayment: async () => { calls++; throw new Error('unavailable'); } });
  const stopFailure = failure.start(['friendship']); await flushReconciliation();
  assert.deepEqual(failure.state(), []); assert.equal(failure.notices.length, 0);
  failure.advance(); failure.fire('focus'); await flushReconciliation(); assert.equal(calls, 2);
  stopFailure?.();
});

test('two pending offers start together so a slow first check cannot starve the second', async () => {
  const started: string[] = [];
  let finishFirst!: () => void;
  const f = reconciliationFixture({ resumeZeroPayment: async (key: string) => {
    started.push(key);
    if (key === 'friendship') await new Promise<void>(resolve => { finishFirst = resolve; });
    return { status: 'restart', message: key };
  } });
  const stop = f.start(); await flushReconciliation();
  assert.deepEqual(started, ['friendship', 'friendship-two-hours']);
  assert.deepEqual(f.notices, ['friendship-two-hours']);
  finishFirst(); await flushReconciliation();
  assert.deepEqual(f.state(), []); assert.equal(f.notices.length, 2); stop?.();
});

test('page-load reconciliation releases an actual verified closed attempt without a second purchase', async () => {
  const payment = zeroFixture();
  await payment.adapter.createZeroPayment('friendship', fixturePhone, 980000, () => true);
  const marker = 'padlhub_zero_checkout_attempt_v1:friendship';
  const { paymentRef } = JSON.parse(payment.stored.get(marker)!);
  const transactionId = '00000000-0000-4000-8000-000000000002';
  payment.setConfirmation({ data: { paymentRef, transactionId, counterKey: 'friendship', status: 'FAILED', failed: true, paid: false, paymentUrl: null,
    checkoutReset: { version: 1, state: 'PROVIDER_EXPIRED_UNPAID', paymentRef, transactionId,
      operationId: '00000000-0000-4000-8000-000000000003', closureKind: 'PROVIDER_CARD_EXPIRED_UNPAID',
      terminalCardStatus: 'REJECTED', declineOutcome: 'EXPIRED', paymentIdSha256: 'a'.repeat(64), paymentUrlSha256: 'b'.repeat(64),
      expireAcknowledged: false, verifiedAt: '2026-11-01T00:00:00Z' } } });
  const page = reconciliationFixture({ ...payment.adapter });
  const stop = page.start(['friendship']); await flushReconciliation();
  assert.equal(payment.stored.has(marker), false);
  assert.equal(payment.writes.length, 1);
  assert.deepEqual(page.state(), []); assert.equal(page.notices.length, 1); stop?.();
});

test('StrictMode cleanup invalidates the first profile response before a remounted check', async () => {
  const finish: (() => void)[] = [];
  const page = reconciliationFixture({ resolveCheckoutPhone: async () => {
    await new Promise<void>(resolve => finish.push(resolve)); return fixturePhone;
  } });
  const firstStop = page.start(['friendship']); firstStop?.();
  const secondStop = page.start(['friendship']);
  finish[0](); finish[1](); await flushReconciliation();
  assert.deepEqual(page.resumes, ['friendship']); secondStop?.();
});

test('RA page reconciliation matches the exact owned invoice before enabling an explicit retry', async () => {
  const raProduct = 'b91e14d1-fe6e-4d0b-be39-3e45ad86b759';
  const transactionId = '00000000-0000-4000-8000-000000000002';
  let probes = 0;
  const payment = zeroFixture({ readClosedDirectCheckout: async (productId: string, id: string, current: () => boolean) => {
    probes++;
    assert.equal(productId, raProduct);
    assert.equal(id, transactionId);
    return current();
  } });
  const marker = 'padlhub_zero_checkout_attempt_v1:ra';
  payment.setPrice(2380000);
  payment.setResult({ data: { paymentUrl: 'https://bank.example/ra', toPay: 2380000, transactionId } });
  await payment.adapter.createZeroPayment('ra', fixturePhone, 2380000, () => true);
  const page = reconciliationFixture({ ...payment.adapter });
  const stop = page.start(['ra', 'ra-promo']);
  await flushReconciliation();
  assert.equal(probes, 1);
  assert.equal(payment.stored.has(marker), false);
  assert.equal(payment.writes.length, 1);
  assert.equal(page.notices.length, 1);
  stop?.();
  await payment.adapter.createZeroPayment('ra', fixturePhone, 2380000, () => true);
  assert.equal(payment.writes.length, 2);
});


test('РАбуста sends exactly the standalone weekly product once at 8 800 ₽', async () => {
  const f = zeroFixture();
  f.globals.window.location.href = 'https://padlhub.ru/sub_hab';
  assert.equal(fastOfferKey('ra-boost', 'weekly'), 'ra-boost');
  assert.equal(fastOfferKey('ra-boost', 'monthly'), null);
  assert.equal(f.adapter.resolveZeroOffer('ra-boost')?.period, '7 дней');
  assert.equal(f.adapter.resolveZeroOffer(RA_BOOST_PRODUCT_ID), null);
  assert.deepEqual([...legacyZeroOffersForProduct(RA_BOOST_PRODUCT_ID)], ['ra-boost']);
  const quote = await f.adapter.loadZeroOfferQuote('ra-boost');
  assert.equal(quote.priceMinor, 880000);
  assert.equal(quote.activationDays, 1);
  f.setResult({ data: { transactionId: 'ra-boost-fixture', toPay: 880000, paymentUrl: 'https://bank.example/weekly' } });
  assert.equal((await f.adapter.createZeroPayment('ra-boost', fixturePhone, 880000, () => true, quote)).status, 'redirect');
  await assert.rejects(f.adapter.createZeroPayment('ra-boost', fixturePhone, 880000, () => true, quote));
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0][0], RA_BOOST_PRODUCT_ID);
  assert.equal(f.writes[0][2].retries, 0);
  assert.equal(new URL(f.writes[0][2].successUrl).searchParams.get('phCheckoutReturn'), 'ra-boost');
});

test('public card quotes ignore Viva booking configuration without changing cabinet checks', async () => {
  const coverage = {
    hasStudioLimitation: true, availableStudios: [], hasTypeLimitation: false, availableTypes: undefined,
    hasDirectionLimitation: false, availableDirections: [{ id: 9999 }], hasDayLimitation: true,
    hasTimeRangeLimitation: true, hasDayTimeLimitation: true, freezingDays: 3,
  };
  const f = zeroFixture();
  f.globals.window.location.href = 'https://padlhub.ru/sub_hab';
  for (const key of ['ra-boost', 'residency', 'friendship-two-hours'] as const) {
    const before = await f.adapter.loadZeroOfferQuote(key);
    f.setLiveProduct(key, coverage);
    const after = await f.adapter.loadZeroOfferQuote(key);
    assert.deepEqual(after, before);
    f.setLiveProduct(key, { onlyInternalSale: true });
    await assert.rejects(f.adapter.loadZeroOfferQuote(key));
  }
  f.setLiveProduct('ra-boost', { onlyInternalSale: false });
  await assert.rejects(f.adapter.loadCabinetRaBoostQuote());
  f.setLiveProduct('friendship-two-hours', { onlyInternalSale: false });
  f.setTwoHourStatus({ canPurchase: false });
  await assert.rejects(f.adapter.loadZeroOfferQuote('friendship-two-hours'));
  f.setLiveProduct('friendship-two-hours', { cost: 1 });
  f.setTwoHourStatus({ canPurchase: true, priceMinor: 1 });
  await assert.rejects(f.adapter.loadZeroOfferQuote('friendship-two-hours'));
  assert.equal(f.writes.length, 0);
});

test('РАбуста accepts Viva direction and type scope changes without a hardcoded whitelist', async () => {
  const f = zeroFixture();
  f.globals.window.location.href = 'https://padlhub.ru/sub_hab';
  assert.equal((await f.adapter.loadZeroOfferQuote('ra-boost')).priceMinor, 880000);
  const product = raBoostProductFixture();
  for (const change of [
    { availableDirections: [...product.availableDirections, { id: 999999 }] },
    { availableDirections: product.availableDirections.slice(1) },
    { availableTypes: [...product.availableTypes, { id: 999999 }] },
    { availableTypes: product.availableTypes.slice(1) },
  ]) {
    const changed = zeroFixture();
    changed.globals.window.location.href = 'https://padlhub.ru/sub_hab';
    changed.setLiveProduct('ra-boost', change);
    assert.equal((await changed.adapter.loadZeroOfferQuote('ra-boost')).priceMinor, 880000);
  }
});

test('cabinet RA Boost and storefront return use the same verified invoice without another create', async () => {
  const transactionId = '00000000-0000-4000-8000-000000000033';
  const paymentUrl = 'https://pay.vivacrm.ru/fixture';
  const quote = { priceMinor: 880000, activationDays: 1 };
  let resumed = 0;
  const f = zeroFixture({
    RA_BOOST_SALE_ENABLED: false,
    SUB_HAB_RECOVERY_ENABLED: true,
    isSubHabDirectRecoveryProduct: (id: string) => id === RA_BOOST_PRODUCT_ID,
    readSubHabCheckoutState: async (id: string, tx: string, amount: number) => {
      assert.equal(id, RA_BOOST_PRODUCT_ID);
      assert.equal(tx, transactionId);
      assert.equal(amount, quote.priceMinor);
      resumed++;
      return { state: 'active', paymentUrl };
    },
  });
  f.globals.window.location.href = 'https://www.padlhub.ru/lk_new?code=private&offer=ra-promo#cabinet';
  f.setResult({ data: { transactionId, paymentUrl, toPay: quote.priceMinor } });

  await assert.rejects(f.adapter.createCabinetRaBoostPayment(fixturePhone, { ...quote, priceMinor: 870000 }, () => true));
  assert.equal(f.writes.length, 0);
  assert.equal(f.stored.size, 0);
  await assert.rejects(f.adapter.createCabinetRaBoostPayment(fixturePhone, quote, () => false));
  assert.equal(f.writes.length, 0);
  const created = await f.adapter.createCabinetRaBoostPayment(fixturePhone, quote, () => true);
  assert.equal(created.status, 'redirect');
  assert.equal(created.paymentUrl, paymentUrl);

  const [productId, phone, options] = f.writes[0];
  const returnUrl = 'https://www.padlhub.ru/sub_hab?phCheckoutReturn=ra-boost&authMode=viva';
  assert.equal(productId, RA_BOOST_PRODUCT_ID);
  assert.equal(phone, fixturePhone);
  assert.equal(options.expectedAmountMinor, quote.priceMinor);
  assert.equal(options.successUrl, returnUrl);
  assert.equal(options.failUrl, returnUrl);
  assert.equal(options.retries, 0);
  const cabinetResume = await f.adapter.createCabinetRaBoostPayment(fixturePhone, quote, () => true);
  assert.equal(cabinetResume.status, 'redirect');
  assert.equal(cabinetResume.paymentUrl, returnUrl);
  await assert.rejects(f.adapter.createCabinetRaBoostPayment('another-account', quote, () => true));
  await assert.rejects(f.adapter.createCabinetRaBoostPayment(fixturePhone, quote, () => false));
  const attempt = JSON.parse(f.stored.get('padlhub_zero_checkout_attempt_v1:ra-boost')!);
  assert.equal(attempt.transactionId, transactionId);
  assert.equal(attempt.amountMinor, quote.priceMinor);
  assert.match(attempt.ownerBinding, /^[a-f0-9]{64}$/);

  f.globals.window.location.href = returnUrl;
  assert.equal((await f.adapter.resumeZeroPayment('ra-boost', 'another-account', () => true)).status, 'pending');
  assert.equal(resumed, 0);
  const resume = await f.adapter.resumeZeroPayment('ra-boost', fixturePhone, () => true);
  assert.equal(resume.status, 'redirect');
  assert.equal(resume.paymentUrl, paymentUrl);
  assert.equal(resumed, 1);
  assert.equal(f.writes.length, 1);
});

test('cabinet keeps the invoice and suppresses redirect after account switch or logout during purchase', async () => {
  for (const nextSession of ['another-session', null]) {
    const transactionId = '00000000-0000-4000-8000-000000000033';
    let resolveInvoice!: () => void;
    let reportDispatch!: () => void;
    const dispatch = new Promise<void>(resolve => { reportDispatch = resolve; });
    const invoice = new Promise<void>(resolve => { resolveInvoice = resolve; });
    let requests = 0;
    const f = zeroFixture({
      apiBuySubscroption: async () => {
        requests++;
        reportDispatch();
        await invoice;
        return { data: { transactionId, toPay: 880000, paymentUrl: 'https://pay.vivacrm.ru/fixture' } };
      },
    });
    let session: string | null = 'original-session';
    f.globals.window.location.href = 'https://padlhub.ru/lk_new';
    const redirects: string[] = [];
    Object.assign(f.globals.window.location, { assign: (value: string) => redirects.push(value) });
    let renderState = 0;
    let onBuy!: (product: ReturnType<typeof raBoostProductFixture>) => Promise<void>;
    const errors: string[] = [];
    const product = raBoostProductFixture();
    function BuySubscroptionCard() {}
    const jsx = (component: unknown, props: { onBuy?: typeof onBuy }) => {
      if (component === BuySubscroptionCard && props.onBuy) onBuy = props.onBuy;
      return null;
    };
    const cabinet = loadModule<typeof import('../../src/components/cabinet/BuySubscription')>('components/cabinet/BuySubscription.tsx', {
      Modal: () => null, BuySubscroptionCard, RA_BOOST_PRODUCT_ID,
      useState: (initial: unknown) => [renderState++ === 0 ? [product] : initial, (value: unknown) => {
        if (typeof value === 'string') errors.push(value);
      }],
      useEffect: () => {},
      useCallback: (callback: unknown) => callback,
      useRef: (initial: unknown) => ({ current: initial }),
      checkoutSessionToken: () => session,
      checkoutTransportMatches: (token: string | null) => !!token && session === token,
      resolveCheckoutPhone: async () => fixturePhone,
      createCabinetRaBoostPayment: f.adapter.createCabinetRaBoostPayment,
      hasZeroAttempt: f.adapter.hasZeroAttempt,
      apiBuySubscroption: () => { throw Error('legacy purchase called'); },
    }, { ...f.globals, require: () => ({ jsx, jsxs: jsx }) });
    cabinet.BuySupscription({ isOpen: true, onClose: () => {}, phone: fixturePhone });
    const checkout = onBuy(product);
    await dispatch;
    session = nextSession;
    resolveInvoice();
    await checkout;
    assert.equal(requests, 1);
    assert.deepEqual(redirects, []);
    assert.deepEqual(errors, []);
    const attempt = JSON.parse(f.stored.get('padlhub_zero_checkout_attempt_v1:ra-boost')!);
    assert.equal(attempt.transactionId, transactionId);
    assert.equal(attempt.state, 'pending');
    if (session) {
      await assert.rejects(f.adapter.createCabinetRaBoostPayment('another-account', { priceMinor: 880000, activationDays: 1 }, () => true));
      assert.equal(requests, 1);
    }
  }
});

test('cabinet RA Boost rechecks a confirmed promo and retains the discounted invoice', async () => {
  const promo = { productId: RA_BOOST_PRODUCT_ID, promoCode: 'TEST', sumMinor: 880000, discountMinor: 180000, toPayMinor: 700000 };
  const id = '00000000-0000-4000-8000-000000000033';
  const paymentUrl = 'https://pay.vivacrm.ru/fixture';
  let livePromo = { ...promo, discountMinor: 100000, toPayMinor: 780000 };
  const f = zeroFixture({
    RA_BOOST_SALE_ENABLED: false,
    SUB_HAB_RECOVERY_ENABLED: false,
    previewSubscriptionPromoCode: async (product: string, phone: string, code: string) => {
      assert.equal(product, RA_BOOST_PRODUCT_ID);
      assert.equal(phone, fixturePhone);
      assert.equal(code, 'TEST');
      return livePromo;
    },
  });
  f.globals.window.location.href = 'https://www.padlhub.ru/lk_new';
  f.setResult({ data: { transactionId: id, paymentUrl, toPay: promo.toPayMinor } });
  const quote = await f.adapter.loadCabinetRaBoostQuote();
  const purchase = () => f.adapter.createCabinetRaBoostPayment(fixturePhone, quote, () => true, promo);
  await assert.rejects(purchase(), /Стоимость изменилась/);
  assert.equal(f.writes.length, 0);

  livePromo = promo;
  assert.equal((await purchase()).status, 'redirect');
  const options = f.writes[0][2];
  assert.equal(options.expectedAmountMinor, promo.toPayMinor);
  assert.equal(options.promoCode, promo.promoCode);
  assert.equal(options.retries, 0);
  assert.equal(options.successUrl, 'https://www.padlhub.ru/sub_hab?phCheckoutReturn=ra-boost&authMode=viva');
  assert.equal(JSON.parse(f.stored.get('padlhub_zero_checkout_attempt_v1:ra-boost')!).amountMinor, promo.toPayMinor);
  assert.equal((await purchase()).paymentUrl, options.successUrl);
  assert.equal(f.writes.length, 1);
});

test('РАбуста refuses variant and partner pages or drifted terms before creating an attempt', async () => {
  const quote = { priceMinor: 880000, activationDays: 1 };
  for (const page of ['/spb2', '/sub_hab?variant=atlanty', '/sub_hab?plans=ra,academy', '/sub_hab?offer=ra-promo']) {
    const f = zeroFixture();
    f.globals.window.location.href = 'https://padlhub.ru' + page;
    await assert.rejects(f.adapter.createZeroPayment('ra-boost', fixturePhone, 880000, () => true, quote));
    assert.equal(f.writes.length, 0);
    assert.equal(f.stored.size, 0);
  }
  for (const changes of [{ id: 'b91e14d1-fe6e-4d0b-be39-3e45ad86b759' }, { activationDays: 0 }, { validityDays: 30 },
    { visits: 6 }, { visits: 8 }, { visits: 30 }, { cost: 879999 }, { discountPrice: 870000 }, { onlyInternalSale: true }, { showToUser: false },
    { currency: 'USD' }, { productType: 'ONE_TIME' }]) {
    const f = zeroFixture();
    f.globals.window.location.href = 'https://padlhub.ru/sub_hab/';
    await f.adapter.loadZeroOfferQuote('ra-boost');
    f.setLiveProduct('ra-boost', changes);
    await assert.rejects(f.adapter.createZeroPayment('ra-boost', fixturePhone, 880000, () => true, quote));
    assert.equal(f.writes.length, 0);
    assert.equal(f.stored.size, 0);
  }
});

test('РАбуста activation flag blocks new charges and preserves a saved owner-bound invoice', async () => {
  const readRequests: { path: string; options: { method: string; auth: boolean } }[] = [];
  const f = zeroFixture({ RA_BOOST_SALE_ENABLED: false,
    request: async (path: string, options: { method: string; auth: boolean }) => {
      readRequests.push({ path, options });
      if (path.endsWith('/transactions/weekly-fixture/status')) return { data: { transactionStatus: 'PENDING' } };
      if (path.endsWith('/operations/weekly-fixture')) return { data: { paymentUrl: 'https://bank.example/weekly' } };
      throw new Error('Unexpected request');
    },
  });
  f.globals.window.location.href = 'https://padlhub.ru/sub_hab';
  assert.equal(f.adapter.canOpenZeroOffer('ra-boost'), false);
  await assert.rejects(f.adapter.loadZeroOfferQuote('ra-boost'));
  await assert.rejects(f.adapter.createZeroPayment('ra-boost', fixturePhone, 880000, () => true, { priceMinor: 880000, activationDays: 1 }));
  assert.equal(readRequests.length, 0);
  assert.equal(f.stored.size, 0);

  f.stored.set('padlhub_zero_checkout_attempt_v1:ra-boost', JSON.stringify({
    key: 'ra-boost', paymentRef: 'zero-00000000-0000-4000-8000-000000000001', state: 'pending',
    transactionId: 'weekly-fixture', ownerBinding: 'a'.repeat(64),
  }));
  assert.equal(f.adapter.canOpenZeroOffer('ra-boost'), true);
  assert.equal((await f.adapter.resumeZeroPayment('ra-boost', 'other-account', () => true)).status, 'pending');
  assert.equal(readRequests.length, 0);
  assert.equal((await f.adapter.resumeZeroPayment('ra-boost', fixturePhone, () => true)).status, 'redirect');
  assert.equal(readRequests.length, 2);
  assert.ok(readRequests.every(({ options }) => options.method === 'GET' && options.auth));
  assert.equal(f.writes.length, 0);
});

test('РАбуста preserves ambiguous and invalid invoices without a second purchase or a redirect', async () => {
  for (const response of [
    { toPay: 880000, paymentUrl: 'https://bank.example/unidentified' },
    { transactionId: 'weekly-fixture', toPay: 890000, paymentUrl: 'https://bank.example/mismatch' },
    { transactionId: 'weekly-fixture', toPay: 0, paid: true, paymentUrl: 'https://bank.example/contradiction' },
  ]) {
    const f = zeroFixture();
    f.globals.window.location.href = 'https://padlhub.ru/sub_hab';
    f.setResult({ data: response });
    const quote = await f.adapter.loadZeroOfferQuote('ra-boost');
    await assert.rejects(f.adapter.createZeroPayment('ra-boost', fixturePhone, 880000, () => true, quote));
    assert.equal(f.adapter.hasZeroAttempt('ra-boost'), true);
    assert.equal((await f.adapter.resumeZeroPayment('ra-boost', fixturePhone, () => true)).status, 'pending');
    await assert.rejects(f.adapter.createZeroPayment('ra-boost', fixturePhone, 880000, () => true, quote));
    assert.equal(f.writes.length, 1);
  }
});


test('status reconciliation for the two /sub_hab offers reads only owned transactions and releases confirmed paid holds', async () => {
  for (const offer of ['residency', 'ra-boost']) {
    let status = 'UNPAID';
    const reads: string[] = [];
    const payment = zeroFixture({ request: async (path: string, options: { method: string; auth: boolean }) => {
      reads.push(path);
      assert.match(path, /\/transactions\/saved-invoice\/status$/);
      assert.equal(options.method, 'GET');
      assert.equal(options.auth, true);
      return { data: { transactionStatus: status } };
    } });
    payment.globals.window.location.href = 'https://padlhub.ru/sub_hab';
    const key = 'padlhub_zero_checkout_attempt_v1:' + offer;
    const base = { key: offer, state: 'pending', paymentRef: 'zero-00000000-0000-4000-8000-000000000001' };
    payment.stored.set(key, JSON.stringify(base));
    const page = reconciliationFixture({ ...payment.adapter });
    const stop = page.start([offer]);
    await flushReconciliation();
    assert.equal(page.profiles(), 0);
    assert.deepEqual(reads, []);
    assert.equal((await payment.adapter.resumeZeroPayment(offer, fixturePhone, () => true)).status, 'pending');
    assert.deepEqual(reads, []);
    assert.equal(payment.adapter.hasZeroAttempt(offer), true);

    const linked = JSON.stringify({ ...base, transactionId: 'saved-invoice', ownerBinding: 'a'.repeat(64) });
    payment.stored.set(key, linked);
    assert.equal((await payment.adapter.resumeZeroPayment(offer, 'other-account', () => true, 'status-only')).status, 'pending');
    assert.deepEqual(reads, []);
    for (const unconfirmed of ['UNPAID', 'EXPIRED', 'FAILED']) {
      status = unconfirmed;
      page.advance();
      page.fire('focus');
      await flushReconciliation();
      assert.equal(payment.stored.get(key), linked);
      assert.deepEqual(page.notices, []);
    }
    status = 'PAID';
    page.advance();
    page.fire('focus');
    await flushReconciliation();
    assert.equal(payment.adapter.hasZeroAttempt(offer), false);
    assert.equal(JSON.parse(payment.stored.get(key)!).state, 'paid');
    assert.deepEqual(page.notices, ['Оплата подтверждена. Проверьте подписку в личном кабинете.']);
    assert.equal(reads.length, 4);
    assert.equal(payment.writes.length, 0);
    stop?.();
  }
});

test('a paid response cannot replace a newer /sub_hab checkout record', async () => {
  const key = 'padlhub_zero_checkout_attempt_v1:ra-boost';
  const base = { key: 'ra-boost', state: 'pending', paymentRef: 'zero-00000000-0000-4000-8000-000000000001',
    transactionId: 'saved-invoice', ownerBinding: 'a'.repeat(64) };
  const replacement = JSON.stringify({ ...base, transactionId: 'replacement-invoice' });
  const payment = zeroFixture({ request: async () => {
    payment.stored.set(key, replacement);
    return { data: { transactionStatus: 'PAID' } };
  } });
  payment.globals.window.location.href = 'https://padlhub.ru/sub_hab';
  payment.stored.set(key, JSON.stringify(base));
  assert.equal((await payment.adapter.resumeZeroPayment('ra-boost', fixturePhone, () => true, 'status-only')).status, 'pending');
  assert.equal(payment.stored.get(key), replacement);
  assert.equal(payment.writes.length, 0);
});

test('a rendered payment check cannot create a purchase after the attempt clears', () => {
  let pending = false;
  let bankReturn = false;
  const intents: boolean[] = [];
  const checkout = loadModule<typeof import('../../src/components/subscription-storefront/zeroCheckoutMount')>(
    'components/subscription-storefront/zeroCheckoutMount.tsx', {
      Component: class {},
      canOpenZeroOffer: () => true,
      resolveZeroOffer: () => ({ liveProductId: RA_BOOST_PRODUCT_ID }),
      hasZeroAttempt: () => pending,
      usesStrictDirectCheckout: () => true,
      isCheckoutReturn: () => bankReturn,
      createFastIntent: (_key: string, _price: number, _event: Event, resume: boolean) => { intents.push(resume); return { id: 'fixture' }; },
      checkoutSessionIdentity: () => null,
      cancelFastIntent: () => {},
    });
  assert.throws(() => checkout.startCheckout('ra-boost', 880000, new Event('click'), true), /Статус оплаты обновился/);
  assert.deepEqual(intents, []);
  pending = true;
  // The VM has no dialog implementation. Intent recording suffices to inspect routing.
  assert.throws(() => checkout.startCheckout('ra-boost', 880000, new Event('click')), /актуальный Safari или Chrome/);
  assert.deepEqual(intents, [true]);
  bankReturn = true;
  assert.throws(() => checkout.startCheckout('ra-boost', 880000, new Event('click'), true), /актуальный Safari или Chrome/);
  assert.deepEqual(intents, [true]);
});

test('Orbit checkout resolves a fixed product and creates at most one exact invoice', async () => {
  assert.equal(ORBIT_PRODUCT_ID, BACKEND_ORBIT_PRODUCT_ID);
  assert.deepEqual(orbitOffer.ORBIT_STUDIOS.map(studio => studio.id), BACKEND_ORBIT_STUDIOS);
  const f = zeroFixture({ ORBIT_SALE_ENABLED: true });
  assert.equal(f.adapter.canOpenZeroOffer('orbit'), false);
  f.globals.window.location.href = 'https://padlhub.ru/orbit?buy=1';
  assert.equal(f.adapter.canOpenZeroOffer('orbit'), true);
  assert.equal(f.adapter.resolveZeroOffer(ORBIT_PRODUCT_ID), null);
  f.setLiveProduct('orbit', {
    availableDirections: [2680, 2744, 3685, 3686, 3687, 3935, 4588, 5278, 5280].map(id => ({ id })),
  });
  const quote = await f.adapter.loadZeroOfferQuote('orbit');
  assert.equal(quote.priceMinor, 1480000);
  // A later booking configuration change must not block a confirmed sale.
  f.setLiveProduct('orbit', { availableDirections: [], availableStudios: [], availableTypes: undefined,
    hasStudioLimitation: false, hasTypeLimitation: false, hasDayLimitation: true, hasTimeRangeLimitation: true });
  assert.equal(quote.activationDays, 1);
  assert.equal(f.writes.length, 0);
  f.setResult({ data: { transactionId: 'orbit-fixture', toPay: 1480000, paymentUrl: 'https://bank.example/orbit' } });
  assert.equal((await f.adapter.createZeroPayment('orbit', fixturePhone, quote.priceMinor, () => true, quote)).status, 'redirect');
  await assert.rejects(f.adapter.createZeroPayment('orbit', fixturePhone, quote.priceMinor, () => true, quote));
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0][0], ORBIT_PRODUCT_ID);
  assert.equal(f.writes[0][2].retries, 0);
  const returned = new URL(f.writes[0][2].successUrl);
  assert.equal(returned.searchParams.get('phCheckoutReturn'), 'orbit');
  assert.equal(returned.searchParams.has('buy'), false);
});

test('Orbit fails closed on sale flag, quote drift, foreign paths and incomplete invoices', async () => {
  const href = 'https://padlhub.ru/orbit';
  const disabled = zeroFixture();
  disabled.globals.window.location.href = href;
  const quote = { priceMinor: 1480000, activationDays: 1 };
  await assert.rejects(disabled.adapter.createZeroPayment('orbit', fixturePhone, quote.priceMinor, () => true, quote));
  assert.equal(disabled.writes.length, 0);
  const enabled = zeroFixture({ ORBIT_SALE_ENABLED: true });
  for (const wrong of ['https://padlhub.ru/sub_hab', 'https://external.example/orbit']) {
    enabled.globals.window.location.href = wrong;
    await assert.rejects(enabled.adapter.loadZeroOfferQuote('orbit'));
  }
  enabled.globals.window.location.href = href;
  for (const drift of [
    { cost: 1490000 }, { discountPrice: 1 }, { activationDays: 2 }, { visits: 29 }, { validityDays: 31 },
    { id: 'foreign' }, { currency: 'USD' }, { productType: 'ONE_TIME' }, { onlyInternalSale: true }, { showToUser: false },
  ]) assert.throws(() => orbitOffer.parseOrbitProductQuote({ ...orbitProductFixture(), ...drift }));
  for (const data of [
    { toPay: 1480000, paymentUrl: 'https://bank.example/orbit' },
    { transactionId: 'orbit-fixture', toPay: 0, paid: true },
    { transactionId: 'orbit-fixture', toPay: 1500000, paymentUrl: 'https://bank.example/orbit' },
  ]) {
    const f = zeroFixture({ ORBIT_SALE_ENABLED: true });
    f.globals.window.location.href = href;
    f.setResult({ data });
    await assert.rejects(f.adapter.createZeroPayment('orbit', fixturePhone, quote.priceMinor, () => true, quote));
    assert.equal((await f.adapter.resumeZeroPayment('orbit', fixturePhone, () => true, 'status-only')).status, 'pending');
    assert.equal((await f.adapter.resumeZeroPayment('orbit', 'different-account', () => true, 'status-only')).status, 'pending');
    assert.equal(f.writes.length, 1);
  }
});

test('Orbit recovers active invoices and archives only confirmed expiry without creating a replacement', async () => {
  const transactionId = '00000000-0000-4000-8000-000000000057';
  const zeroKey = 'padlhub_zero_checkout_attempt_v1:orbit';
  const accountKey = 'fixture:' + 'a'.repeat(64);
  let state = 'active';
  let looseStatus: string | null = 'UNPAID';
  let statusUnavailable = false;
  const fixture = zeroFixture({
    ORBIT_SALE_ENABLED: true,
    readOrbitCheckoutState: async (id: string, unchanged: () => boolean) => {
      if (id !== transactionId || !unchanged()) return null;
      if (state === 'active') return { state: 'active', paymentUrl: 'https://pay.vivacrm.ru/fixture' };
      return state === 'closed' ? { state: 'closed' } : null;
    },
    request: async (path: string) => {
      if (path.includes('/status')) {
        if (statusUnavailable) return new Promise(() => {});
        return state === 'closed' ? { error: { status: 404 } }
          : { data: { transactionStatus: state === 'paid' ? 'PAID' : looseStatus ?? undefined } };
      }
      assert.ok(!path.includes('/operations/'), 'Orbit uses provider-verified active state');
      return { data: orbitProductFixture() };
    },
  });
  fixture.globals.window.location.href = 'https://padlhub.ru/orbit?phCheckoutReturn=orbit';
  fixture.setResult({ data: { transactionId, toPay: 1480000, paymentUrl: 'https://pay.vivacrm.ru/fixture' } });
  await fixture.adapter.createZeroPayment('orbit', fixturePhone, 1480000, () => true, { priceMinor: 1480000, activationDays: 1 });
  const original = fixture.stored.get(zeroKey)!;
  fixture.stored.set(accountKey, JSON.stringify({ kind: 'ordinary', transactionId }));
  const resume = (mode: 'resume' | 'status-only', phone = fixturePhone) => fixture.adapter.resumeZeroPayment('orbit', phone, () => true, mode);

  assert.equal((await resume('status-only')).status, 'pending');
  assert.equal((await resume('resume')).status, 'redirect');
  assert.equal((await resume('resume', 'different-account')).status, 'pending');
  looseStatus = null;
  assert.equal((await resume('resume')).status, 'redirect');
  statusUnavailable = true;
  const delayedStatus = await resume('resume');
  assert.equal(delayedStatus.status, 'redirect');
  if (delayedStatus.status === 'redirect') assert.equal(delayedStatus.paymentUrl, 'https://pay.vivacrm.ru/fixture');
  statusUnavailable = false;
  for (const terminal of ['REFUND', 'REFUNDED', 'FAILED', 'REJECTED', 'CANCELLED', 'EXPIRED']) {
    looseStatus = terminal;
    assert.equal((await resume('resume')).status, 'pending', terminal);
  }
  looseStatus = 'UNPAID';

  state = 'paid';
  assert.equal((await resume('resume')).status, 'paid');

  fixture.stored.set(zeroKey, original);
  state = 'unknown';
  assert.equal((await resume('resume')).status, 'pending');
  assert.equal(fixture.stored.get(zeroKey), original);

  state = 'closed';
  assert.equal((await resume('status-only')).status, 'restart');
  assert.equal(fixture.stored.has(zeroKey), false);
  assert.equal(fixture.stored.has(accountKey), false);
  assert.equal(fixture.writes.length, 1);
});

test('Orbit can be sold without booking metadata, but never with a changed amount', () => {
  const offer = { id: ORBIT_PRODUCT_ID, cost: 1480000, validityDays: 30, visits: 30, activationDays: 1 };
  assert.deepEqual(orbitOffer.parseOrbitProductQuote(offer), { priceMinor: 1480000, activationDays: 1 });
  assert.throws(() => orbitOffer.parseOrbitProductQuote({ ...offer, cost: 1490000 }));
});

test('sub_hab RA selector keeps monthly RA and weekly RA Boost on distinct offer keys', () => {
  assert.equal(fastOfferKey('ra', 'monthly'), 'ra');
  assert.equal(fastOfferKey('ra', 'weekly'), 'ra-boost');
  assert.equal(fastOfferKey('friendship', 'weekly'), null);
});

test('RA Boost and Residency coupons save the same invoice as regular checkout and recover it without another create', async () => {
  for (const [offer, productId, price] of [
    ['ra-boost', RA_BOOST_PRODUCT_ID, 880000],
    ['residency', RESIDENCY_PRODUCT_ID, 79000],
  ] as const) {
    type Proof = { state: 'closed' } | { state: 'active'; paymentUrl: string } | null;
    const tx = '00000000-0000-4000-8000-000000000033';
    const paymentUrl = 'https://pay.vivacrm.ru/fixture';
    const discount = 1000;
    const coupon = { productId, promoCode: 'TEST', sumMinor: price, discountMinor: discount, toPayMinor: price - discount };
    let currentCoupon = { ...coupon, discountMinor: discount + 1, toPayMinor: coupon.toPayMinor - 1 };
    let proof: Proof = null;
    let providerStatus: string | null = 'UNPAID';
    let lookups = 0;
    const f = zeroFixture({
      SUB_HAB_RECOVERY_ENABLED: true,
      usesInvoiceJournal: (k:string) => k === 'residency',
      checkoutSessionToken: () => 'synthetic', checkoutTransportMatches: () => true,
      recordOrdinarySubscriptionAttempt: async (_:string, _phone:string, evidence:object) => {
        f.stored.set('fixture:'+'a'.repeat(64), JSON.stringify({kind:'ordinary',...evidence}));
      },
      storefrontInvoice: async (attempt:{amountMinor?:number}, actual:string, _token:string, current:()=>boolean, create:{promoCode?:string;returnUrl:string}) => {
        assert.equal(current(),true);
        assert.equal(actual,RESIDENCY_PRODUCT_ID);
        assert.equal(attempt.amountMinor,coupon.toPayMinor);
        f.writes.push([actual,fixturePhone,{promoCode:create.promoCode,successUrl:create.returnUrl}]);
        return tx;
      },
      readCreatedInvoice: async (_key:string, actual:string, id:string, amount:number, _token:string, current:()=>boolean) => {
        assert.equal(current(),true);assert.equal(actual,productId);assert.equal(id,tx);assert.equal(amount,coupon.toPayMinor);
        return { status:'redirect',paymentUrl };
      },
      isSubHabDirectRecoveryProduct: (candidate: string) => candidate === productId,
      readSubHabCheckoutState: async (actualProduct: string, actualTx: string, amount: number, current: () => boolean) => {
        assert.equal(actualProduct, productId);
        assert.equal(actualTx, tx);
        assert.equal(amount, coupon.toPayMinor);
        assert.equal(current(), true);
        lookups++;
        return proof;
      },
      previewSubscriptionPromoCode: async () => currentCoupon,
      request: async (path: string) => {
        if (path.endsWith('/status')) return { data: { transactionStatus: providerStatus } };
        return { data: offer === 'ra-boost' ? raBoostProductFixture() : liveProductFixture('residency') };
      },
    });
    f.globals.window.location.href = 'https://padlhub.ru/sub_hab';
    f.setResult({ data: { transactionId: tx, paymentUrl, toPay: coupon.toPayMinor } });
    const quote = await f.adapter.loadZeroOfferQuote(offer);
    await assert.rejects(f.adapter.createZeroPayment(offer, fixturePhone, coupon.toPayMinor, () => true, quote, coupon), /Стоимость изменилась/);
    assert.equal(f.writes.length, 0);
    currentCoupon = coupon;
    const redirects = await Promise.allSettled([
      f.adapter.createZeroPayment(offer, fixturePhone, coupon.toPayMinor, () => true, quote, coupon),
      f.adapter.createZeroPayment(offer, fixturePhone, quote.priceMinor, () => true, quote),
    ]);
    assert.equal(redirects[0].status, 'fulfilled');
    assert.equal(redirects[1].status, 'rejected');
    assert.equal(f.writes.length, 1);
    assert.equal(f.writes[0][0], productId);
    assert.equal(f.writes[0][2].promoCode, 'TEST');
    assert.equal(f.writes[0][2].expectedAmountMinor, offer === 'ra-boost' ? coupon.toPayMinor : undefined);
    assert.match(f.writes[0][2].successUrl, new RegExp('phCheckoutReturn=' + offer));
    const key = 'padlhub_zero_checkout_attempt_v1:' + offer;
    assert.equal(JSON.parse(f.stored.get(key)!).amountMinor, coupon.toPayMinor);
    assert.doesNotMatch(f.stored.get(key)!, /TEST|pay\.vivacrm/);
    await f.adapter.resumeZeroPayment(offer, 'other-account', () => true);
    assert.equal(lookups, 0);
    assert.equal((await f.adapter.resumeZeroPayment(offer, fixturePhone, () => true)).status, 'pending');
    proof = { state: 'active', paymentUrl };
    assert.equal((await f.adapter.resumeZeroPayment(offer, fixturePhone, () => true, 'status-only')).status, 'pending');
    assert.equal((await f.adapter.resumeZeroPayment(offer, fixturePhone, () => true)).status, 'redirect');
    providerStatus = 'REJECTED';
    assert.equal((await f.adapter.resumeZeroPayment(offer, fixturePhone, () => true)).status, 'pending');
    proof = { state: 'closed' };
    assert.equal((await f.adapter.resumeZeroPayment(offer, fixturePhone, () => true, 'status-only')).status, 'restart');
    assert.equal(f.stored.has(key), false);
    assert.equal(f.writes.length, 1);
  }
});

test('RA Boost releases only the browser attempt rejected before provider create', async () => {
  const fixture = zeroFixture({
    SUB_HAB_RECOVERY_ENABLED: true,
    isSubHabDirectRecoveryProduct: (candidate: string) => candidate === RA_BOOST_PRODUCT_ID,
    request: async () => ({ data: raBoostProductFixture() }),
  });
  fixture.globals.window.location.href = 'https://padlhub.ru/sub_hab';
  const offer = 'ra-boost';
  const quote = await fixture.adapter.loadZeroOfferQuote(offer);
  fixture.setResult({error:{raw:{code:'RA_BOOST_ALREADY_ACTIVE',providerAttempted:false}}});
  await assert.rejects(fixture.adapter.createZeroPayment(offer, fixturePhone, quote.priceMinor, () => true, quote), /после окончания срока/);
  assert.equal(fixture.adapter.hasZeroAttempt(offer), false);
  assert.equal(fixture.stored.size, 0);
  fixture.setResult({error:{raw:{code:'RA_BOOST_PROVIDER_UNKNOWN'}}});
  await assert.rejects(fixture.adapter.createZeroPayment(offer, fixturePhone, quote.priceMinor, () => true, quote), /Не удалось подтвердить результат/);
  assert.equal(fixture.adapter.hasZeroAttempt(offer), true);
  assert.equal(fixture.writes.length, 2);
});

test('sub_hab managed coupon does not report paid without the exact server receipt', async () => {
  const productId = regularPayment.resolveStorefrontPromoTarget('friendship', 'monthly')!.directProductId!;
  const amount = 980000;
  const coupon = { productId, promoCode: 'TEST', sumMinor: amount, discountMinor: 1000, toPayMinor: amount - 1000 };
  const f = zeroFixture({ previewSubscriptionPromoCode: async () => coupon });
  f.globals.window.location.href = 'https://padlhub.ru/sub_hab';
  f.setResult({ data: {} });
  f.setConfirmation({ data: null, error: { status: 503 } });
  assert.equal((await f.adapter.createZeroPayment('friendship', fixturePhone, coupon.toPayMinor, () => true, undefined, coupon)).status, 'pending');
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0][0].counterKey, 'friendship');
  const paymentRef = f.writes[0][0].paymentRef;
  const tx = '00000000-0000-4000-8000-000000000033';
  for (const extra of [{ paymentRef: 'wrong-ref' }, { counterKey: 'ra' }, { toPayMinor: 980000 }, { transactionId: null }]) {
    f.setConfirmation({ data: { ...coupon, status: 'PAID', paid: true, paymentRef, counterKey: 'friendship', transactionId: tx, ...extra } });
    assert.equal((await f.adapter.resumeZeroPayment('friendship', fixturePhone, () => true)).status, 'pending');
    assert.equal(f.adapter.hasZeroAttempt('friendship'), true);
  }
  const managed = { paymentRef, counterKey: 'friendship', transactionId: tx, expiresAt: new Date(Date.now() + 60_000).toISOString() };
  f.setConfirmation({ data: { ...managed, status: 'PAID', paid: true, toPayMinor: 0 } });
  assert.equal((await f.adapter.resumeZeroPayment('friendship', fixturePhone, () => true)).status, 'pending');
  f.setConfirmation({ data: { ...managed, status: 'PAYMENT_PENDING', paid: false, toPayMinor: coupon.toPayMinor, paymentUrl: 'https://bank.example/saved' } });
  assert.equal((await f.adapter.resumeZeroPayment('friendship', fixturePhone, () => true)).status, 'redirect');
  f.setConfirmation({ data: { ...managed, transactionId: 'other-transaction', status: 'PAID', paid: true, toPayMinor: 0 } });
  assert.equal((await f.adapter.resumeZeroPayment('friendship', fixturePhone, () => true)).status, 'pending');
  f.setConfirmation({ data: { ...managed, status: 'PAID', paid: true, toPayMinor: 0 } });
  assert.equal((await f.adapter.resumeZeroPayment('friendship', fixturePhone, () => true)).status, 'paid');
  assert.equal(f.writes.length, 1);
});

test('Leto invoice requires an exact single reference and never equates the browser marker to issuance', async () => {
  const offer = { ...storefrontCatalog.TRK_LETO_OFFER, saleEnabled: true };
  const transactionId = '00000000-0000-4000-8000-000000000022';
  const product = liveProductFixture('vsk', {
    id: offer.productId, freezingDays: 0, validityMonths: null, renewalAvailable: false, timeLimitation: 'NONE',
    availableTypes: [839, 1613, 2349].map(id => ({ id })),
    availableDirections: [4588, 7291, 7608, 7610].map(id => ({ id })),
  });
  const create = () => zeroFixture({ TRK_LETO_OFFER: offer,
    request: async (url: string) => ({ data: url.endsWith('/status') ? { transactionStatus: 'PAID' } : product }),
  });
  const refusal = zeroFixture({ TRK_LETO_OFFER: offer,
    request: async () => ({ data: product }),
    recordOrdinarySubscriptionAttempt: async (_id: string, _phone: string, evidence: object) => {
      refusal.globals.window.localStorage.setItem('fixture:' + 'a'.repeat(64), JSON.stringify({kind:'ordinary', ...evidence}));
    },
  });
  const denied = {code:'TRK_LETO_UNAVAILABLE',providerAttempted:false};
  for (const status of [409, 503]) {
    refusal.setResult({error:{status,raw:denied}});
    await assert.rejects(refusal.adapter.createZeroPayment(offer.key,fixturePhone,680000,()=>true,{priceMinor:680000,activationDays:0}));
    assert.equal(refusal.adapter.hasZeroAttempt(offer.key), status !== 409);
    assert.equal(refusal.stored.size, status === 409 ? 0 : 2);
  }
  const positive = { productId: offer.productId, state: 'UNPAID', transactionId, paid: false, toPay: 680000, paymentUrl: 'https://pay.vivacrm.ru/zero' };
  const quote = { priceMinor: 680000, activationDays: 0 };
  for (const change of [{ transactionId: null }, { transactionId: 'other' }, { paid: true }, { toPay: 0, paid: true },
    { toPay: 6800 }, { paymentUrl: null }, { paymentUrl: 'https://other.invalid/bank' }, { id: 'foreign' }]) {
    const f = create();
    f.setResult({ data: { ...positive, ...change } });
    await assert.rejects(f.adapter.createZeroPayment(offer.key, fixturePhone, 680000, () => true, quote));
    assert.equal(f.writes.length, 1);
    await assert.rejects(f.adapter.createZeroPayment(offer.key, fixturePhone, 680000, () => true, quote));
    assert.equal(f.writes.length, 1);
  }
  const f = create();
  f.setResult({ data: positive });
  assert.equal((await f.adapter.createZeroPayment(offer.key, fixturePhone, 680000, () => true, quote)).status, 'redirect');
  assert.equal((await f.adapter.resumeZeroPayment(offer.key, fixturePhone, () => true, 'status-only')).status, 'pending');
  assert.equal(f.writes.length, 1);
});

test('Leto bank return reads the primary only, restores lost markers and never creates an order', async () => {
  const offer = { ...storefrontCatalog.TRK_LETO_OFFER, saleEnabled: true };
  const transactionId = '00000000-0000-4000-8000-000000000022';
  const base = { productId: offer.productId, transactionId, toPay: 680000 };
  const unpaid = { ...base, state: 'UNPAID', paid: false };
  const paymentUrl = 'https://pay.vivacrm.ru/only';
  let data: object = unpaid;
  const calls: any[] = [];
  const f = zeroFixture({ TRK_LETO_OFFER: offer,
    request: async (url: string, options: RequestInit & {auth: boolean; retries: number}) => {
      assert.equal(url, 'https://primary.invalid/lk/subscriptions/trk-leto/purchase');
      assert.equal(options.auth, true); assert.equal(options.retries, 0); assert.equal(options.redirect, 'error');
      calls.push(JSON.parse(String(options.body))); return { data };
    },
  });
  const read = (open = false, phone = fixturePhone) => f.adapter.resumeZeroPayment(offer.key, phone, () => true, open ? 'resume' : 'status-only');
  assert.equal((await read()).status, 'pending');
  assert.equal(f.stored.size, 2);
  assert.deepEqual(calls[0], { action: 'status', amountMinor: 680000 });
  data = { ...unpaid, paymentUrl };
  assert.equal((await read(true, 'other')).status, 'pending');
  assert.equal(calls.length, 1);
  f.globals.window.localStorage.removeItem('fixture:' + 'a'.repeat(64));
  assert.equal((await read(true)).status, 'redirect');
  assert.deepEqual(calls[1], { action: 'resume', amountMinor: 680000, transactionId });
  assert.equal(f.stored.size, 2);
  assert(!JSON.stringify([...f.stored]).includes(paymentUrl));
  for (const change of [{ paymentUrl: 'https://other.invalid' }, { transactionId: transactionId.replace(/22$/, '33') },
    { state: 'ACTIVE' }, { productId: 'other' }, { toPay: 1 }]) {
    data = { ...unpaid, paymentUrl, ...change };
    assert.equal((await read(true)).status, 'pending'); assert.equal(f.stored.size, 2);
  }
  data = { ...base, state: 'ACTIVE' };
  assert.equal((await read()).status, 'paid');
  for (const state of ['REFUNDED', 'EXPIRED', 'INVOICE_EXPIRED']) {
    data = unpaid; await read();
    data = { ...base, state };
    assert.equal((await read(true)).status, 'restart'); assert.equal(f.stored.size, 0);
  }
  assert.equal(f.writes.length, 0);
});

test('cabinet bank return verifies even a cached paid attempt through CUP, never creates or reopens', async () => {
  const transactionId = '00000000-0000-4000-8000-000000000001';
  const key = 'padlhub_zero_checkout_attempt_v1:residency';
  for (const state of ['pending', 'paid']) {
    let calls = 0, token = 'session', confirmed = false, change = false;
    const f = zeroFixture({
      checkoutSessionToken: () => token, checkoutTransportMatches: (value: string) => value === token,
      readInvoiceStatus: async (input: any, product: string, session: string, resume: boolean, current: () => boolean) => {
        calls++;
        assert.equal(input.transactionId, transactionId);
        assert.equal(input.amountMinor, 79000);
        assert.equal(product, RESIDENCY_PRODUCT_ID);
        assert.equal(resume, false);
        assert.ok(current() && session === token);
        if (change) token = 'next';
        return confirmed ? { status: 'paid' } : { status: 'redirect', paymentUrl: 'https://bank.invalid' };
      },
    });
    f.globals.window.location.href = 'https://padlhub.ru/lk_new?phCheckoutReturn=residency';
    const attempt = { key: 'residency', state, paymentRef: 'zero-' + 'a'.repeat(36), ownerBinding: 'a'.repeat(64), amountMinor: 79000 };
    const check = (phone = fixturePhone) => f.adapter.resumeZeroPayment('residency', phone, () => true, 'status-only');
    f.stored.set(key, JSON.stringify(attempt));
    assert.equal((await check()).status, 'pending');
    f.stored.set(key, JSON.stringify({ ...attempt, transactionId }));
    assert.equal((await check('other')).status, 'pending');
    assert.equal(calls, 0);
    assert.equal((await check()).status, 'pending');
    confirmed = change = true;
    assert.equal((await check()).status, 'pending');
    change = false;
    assert.equal((await check()).status, 'paid');
    assert.equal(calls, 3);
    assert.equal(f.writes.length + f.confirms.length, 0);
  }
});

test('cabinet registers the verified invoice for recovery without waiting for the status reply', async () => {
  const calls: unknown[][] = [];
  const f = cabinetResidencyFixture(undefined, {
    checkoutSessionToken: () => 'session', checkoutTransportMatches: () => true,
    readInvoiceStatus: (...args: unknown[]) => { calls.push(args); return new Promise(() => {}); },
  });
  const quote = await f.adapter.loadZeroOfferQuote('residency');
  const id = '00000000-0000-4000-8000-000000000001';
  f.setResult({ data: { id, toPay: 79000, paymentUrl: 'https://pay.vivacrm.ru/fixture' } });
  assert.equal((await f.adapter.createZeroPayment('residency', fixturePhone, 79000, () => true, quote)).status, 'redirect');
  assert.equal(f.writes.length, 1);
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0].slice(0, 4))), [
    { offer: 'residency', transactionId: id, amountMinor: 79000 }, RESIDENCY_PRODUCT_ID, 'session', false,
  ]);
});

test('a pending purchase from another tab cancels the fast claim and shows a manual check for each offer', async () => {
  const values: unknown[] = [];
  let cursor = 0;
  let cancelled = 0;
  const effects: Array<() => void> = [];
  type Click = (event: { nativeEvent: { isTrusted: boolean } }) => void;
  const buttons = new Map<string, Click>();
  const calls: string[] = [];
  const pending = { status: 'pending', message: 'pending' };
  const jsx = (type: unknown, props: { children?: string; onClick: Click }) => {
    if (type === 'button') buttons.set(String(props.children), props.onClick);
    return null;
  };
  const globals = { document: { hidden: false, addEventListener() {} },
    window: { location: { search: '', href: 'https://padlhub.ru/sub_hab' }, addEventListener() {} },
    require: () => ({ jsx, jsxs: jsx }) };
  const dialog = loadModule<typeof import('../../src/components/subscription-storefront/ZeroCheckoutDialog')>(
    'components/subscription-storefront/ZeroCheckoutDialog.tsx', {
      useState: (initial: unknown) => {
        const i = cursor++;
        if (i >= values.length) values.push(typeof initial === 'function' ? initial() : initial);
        return [values[i], (next: unknown) => { values[i] = next; }];
      },
      useRef: (current: unknown) => ({ current }), useEffect: (effect: () => void) => effects.push(effect),
      useCallback: (fn: unknown) => fn, useMemo: (fn: () => unknown) => fn(),
      useAuth: () => ({ isAuthenticated: true }), useCheckoutAuthEvent: () => ({}), resolveZeroOffer: () => ({}),
      hasZeroAttempt: () => true, isCheckoutReturn: () => false, isCabinetResidency: () => false,
      isSubHabRecoveryOffer: (k: string) => k === 'ra-boost', usesStrictDirectCheckout: () => false,
      cancelFastIntent: () => { cancelled++; }, canCancelSavedSubHabCheckout: () => false,
      resolvePromoCabinetUrl: () => '/', CABINET_URL: '/', TRK_LETO_OFFER: { key: 'leto' }, ORBIT_OFFER_KEY: 'orbit',
      ZERO_CHECKOUT_RETURN: 'phCheckoutReturn', ZERO_PENDING_MESSAGE: 'pending', PATRIOTS_PLAN_ID: 'patriots',
      SUB_HAB_RECOVERY_ENABLED: true, RA_BOOST_CREATE_DEADLINE_MS: 42000,
      checkoutSessionToken: () => 'synthetic', resolveCheckoutPhone: async () => fixturePhone,
      withZeroDeadline: (value: unknown) => value,
      recoverInvoice: async (_key: string, _phone: string, _active: unknown, reopen: boolean) => {
        calls.push(reopen ? 'reopen' : 'check');
        return pending;
      },
      resumeZeroPayment: async (_key: string, _phone: string, _active: unknown, mode: string) => {
        calls.push(mode);
        return pending;
      },
      createZeroPayment: async () => { calls.push('create'); return pending; },
    }, globals);
  for (const offerKey of ['ra-boost', 'orbit', 'academy', 'ra-promo', 'friendship-year']) {
    values.length = 0; effects.length = 0; buttons.clear(); calls.length = 0; cancelled = 0;
    const render = () => {
      cursor = 0;
      dialog.ZeroCheckoutDialog({ offerKey, fast: { id: 'synthetic', initialIdentity: null },
        onBusy() {}, onClose() {} });
    };
    render();
    effects.forEach(run => run());
    assert.equal(cancelled, 1, offerKey);
    buttons.clear();
    render();
    assert.deepEqual(calls, [], offerKey);
    assert.ok(![...buttons.keys()].some(b => /^(Оплатить|Перейти к оплате)/.test(b)), offerKey);
    const canResume = offerKey === 'ra-boost' || offerKey === 'orbit';
    const action = buttons.get(canResume ? 'Продолжить оплату' : 'Проверить статус оплаты');
    assert.ok(action, offerKey);
    const click = { nativeEvent: { isTrusted: true } };
    action(click);
    action(click);
    await new Promise<void>(resolve => setImmediate(resolve));
    // A pending direct invoice gets one additional status lookup, never a new purchase.
    const expected = offerKey === 'ra-boost' ? ['reopen'] : [canResume ? 'resume' : 'status-only', 'check'];
    assert.deepEqual(calls, expected, offerKey);
    if (offerKey === 'ra-boost') {
      const check = buttons.get('Сверить предыдущую покупку');
      assert.ok(check);
      check(click);
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.deepEqual(calls, ['reopen', 'check']);
    }
  }
});
