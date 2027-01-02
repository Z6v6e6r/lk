import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';
import {
  monthlyCardOptions, billingFromStatus, canContinue, energy5BillingOptions, friendshipBillingOptions,
  scopedStorefrontStatuses, atlantyBillingOptions, ATLANTY_PLAN_ID, ATLANTY_VARIANT, normalizeStorefrontVariant,
  ATLANTY_MONTHLY_PRODUCT_ID, ATLANTY_ANNUAL_PRODUCT_ID, TOPOCRATY_PLAN_ID, TOPOCRATY_PRODUCT_ID,
  PATRIOTS_PLAN_ID, PATRIOTS_PRODUCT_ID,
  FRIENDSHIP_MONTHLY_PRODUCT_ID, FRIENDSHIP_TWO_HOURS_PRODUCT_ID, FRIENDSHIP_TWO_HOURS_DIRECTION_IDS, FRIENDSHIP_TWO_HOURS_TYPE_IDS,
  isSubHabCatalogue, parseFriendshipTwoHoursProduct, readSubHabProductPrice,
  eventStorefrontPlans, storefrontPlanKeysForSearch, subHabAdditionalPlans, subHabCataloguePlans,
} from '../../src/components/subscription-storefront/catalog.ts';
import { RA_BOOST_PRODUCT_ID } from '../../src/consts/subscriptionProductIds.ts';
import { fastOfferKey, isFastOffer } from '../../src/components/subscription-storefront/zeroCheckoutOffers.ts';

const available = { counterKey: 'ra', priceMinor: 2380000, canPurchase: true, bindingReady: true, unlimited: false, remainingCount: 12, totalLimit: 100 };

test('additional offers belong to the standard sub_hab catalogue', () => {
  assert.equal(isSubHabCatalogue('/sub_hab', ''), true);
  assert.equal(isSubHabCatalogue('/sub_hab/', '?channel=dev'), true);
  assert.equal(isSubHabCatalogue('/sub_hab', '?plans=ra,academy'), false);
  assert.equal(isSubHabCatalogue('/subsription', ''), false);
});

test('network is the default tab and the separate Orbit offer only links to its storefront', async () => {
  const { build } = await import('esbuild');
  const require = createRequire(import.meta.url);
  const { createElement } = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const { outputFiles } = await build({
    stdin: {
      contents: "export { SubscriptionStorefront } from './SubscriptionStorefront'; export { OrbitStationOffer } from './OrbitCard';",
      resolveDir: fileURLToPath(new URL('../../src/components/subscription-storefront/', import.meta.url)),
    },
    bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'automatic', external: ['react'],
    loader: { '.css': 'empty', '.svg': 'dataurl' }, define: { 'import.meta.env': '{}' },
  });
  const module = { exports: {} as Record<string, unknown> };
  vm.runInNewContext(outputFiles[0].text, { require, module });
  const { SubscriptionStorefront, OrbitStationOffer } = module.exports;
  const view = { id: 'catalogue', layout: 'sub-hab', sections: [{ id: 'network', title: 'Подписки на всю сеть', plans: [] }] };
  const render = (stationOffer?: unknown) => renderToStaticMarkup(createElement(SubscriptionStorefront, { view, stationOffer }));
  assert.doesNotMatch(render(), /role="tablist"|href="\/orbit"/);
  const html = render(createElement(OrbitStationOffer));
  assert.match(html, /role="tab"[^>]+aria-selected="true"[^>]*>Вся сеть</);
  assert.match(html, /role="tab"[^>]+aria-selected="false"[^>]*>Предложения отдельных станций</);
  const panels = html.split('role="tabpanel"');
  assert.equal(panels.length, 3);
  assert.match(panels[1], /Подписки на всю сеть/);
  assert.doesNotMatch(panels[1], /Орбита/);
  assert.match(panels[2], /^[^>]*hidden=""[^>]*>/);
  assert.match(panels[2], /Орбита/);
  assert.match(panels[2], /href="\/orbit"/);
  assert.doesNotMatch(panels[2], /data-ph-buy|buy=1|<button/);
  for (const name of ['Люберцы', 'Питер', 'Котельники', 'Ясенево', 'Щербинка']) assert.ok(panels[2].includes(name));
});

test('event catalogues separate weekly and monthly RA and limit League to two-hour Friendship', () => {
  const [resident, boost] = subHabAdditionalPlans({
    residency: null, residencyCheckout: null, raBoost: 880000, raBoostCheckout: null,
  }, []);
  const ra = { id: 'ra', label: 'РА', benefitGroups: [], billingOptions: billingFromStatus(available) };
  const friendship = { ...ra, id: 'friendship', billingOptions: friendshipBillingOptions([]) };
  const counters = [resident, friendship, { ...ra, id: 'academy' }, ra, { ...ra, id: 'energy5' }];
  const select = (query: string) => eventStorefrontPlans(query, boost, counters);
  const standard = '?plans=ra-boost,ra';
  assert.deepEqual(select(standard), [boost, ra]);
  const league = select('?plans=ra-boost%2Cra%2Cfriendship-two-hours&channel=dev')!;
  assert.deepEqual(league.map(plan => plan.label), ['РАбуста', 'РА', 'Дружба 2.0']);
  assert.deepEqual(league.flatMap(plan => plan.billingOptions.map(option => fastOfferKey(plan.id, option.id))),
    ['ra-boost', 'ra', 'friendship-two-hours']);
  assert.equal(league[0].billingOptions[0].ctaDisabled, true);
  assert.equal(league[2].billingOptions[0].ctaDisabled, true);
  assert.equal(league[2].initialBillingOptionId, 'monthly-two-hours');
  assert.equal(friendship.billingOptions.length, 3);
  assert.equal(select(''), null);
  assert.equal(select(standard + ',friendship'), null);
  assert.equal(select(standard + ',academy'), null);
});

test('sub_hab separates weekly and monthly RA and keeps both Friendship options on the last card', () => {
  const prices = { residency: null, residencyCheckout: null, raBoost: null, raBoostCheckout: null };
  const counters = storefrontPlanKeysForSearch('').map(id => ({
    id, label: id, benefitGroups: [],
    billingOptions: id === 'friendship'
      ? friendshipBillingOptions([]).filter(option => option.id !== 'annual')
      : billingFromStatus(available),
  }));
  const [resident, boost] = subHabAdditionalPlans(prices, []);
  const plans = subHabCataloguePlans(resident, boost, counters);
  assert.deepEqual(plans.map(plan => plan.id), ['residency', 'ra-boost', 'ra', 'energy5', 'friendship']);
  assert.deepEqual(plans.map(plan => plan.billingOptions.map(option => fastOfferKey(plan.id, option.id))), [
    ['residency'], ['ra-boost'], ['ra'], ['energy5'], ['friendship', 'friendship-two-hours'],
  ]);
});

test('additional offers show prices and benefits with only a matching Residency quote eligible for checkout', () => {
  const prices = { residency: 79_000, residencyCheckout: 79_000, raBoost: 880_000, raBoostCheckout: 880_000 };
  const raBenefits = [
    { id: 'daily', title: '1 час в день на выбор', items: [] },
    { id: 'booking-limit', title: 'Планирование:', kind: 'note' as const,
      items: [{ id: 'active-bookings', label: 'До 8 активных записей' }] },
  ];
  const [residency, boost] = subHabAdditionalPlans(prices, raBenefits);
  assert.equal(residency.label, 'Резидент');
  assert.equal(residency.billingOptions[0].priceMinor, 79_000);
  assert.equal(residency.billingOptions[0].ctaDisabled, false);
  assert.equal(fastOfferKey(residency.id, residency.billingOptions[0].id), 'residency');
  assert.deepEqual(residency.benefitGroups[0].items.map(item => item.badge), ['30%', '50%']);
  assert.deepEqual(residency.benefitGroups[1].items.map(item => item.label), ['Ракетка', 'Полотенце']);
  for (const residencyCheckout of [null, 89_000]) {
    const [unavailable] = subHabAdditionalPlans({ ...prices, residencyCheckout }, raBenefits);
    assert.equal(unavailable.billingOptions[0].priceMinor, null);
    assert.equal(unavailable.billingOptions[0].informationalPriceMinor, 79_000);
    assert.equal(unavailable.billingOptions[0].ctaDisabled, true);
  }

  assert.equal(boost.label, 'РАбуста');
  assert.equal(boost.billingOptions[0].priceSuffix, '/ 7 дней');
  assert.equal(boost.billingOptions[0].priceMinor, null);
  assert.equal(boost.billingOptions[0].informationalPriceMinor, 880_000);
  assert.equal(boost.billingOptions[0].ctaDisabled, true);
  assert.equal(boost.billingOptions[0].label, '7 дней');
  assert.strictEqual(boost.benefitGroups[0], raBenefits[0]);
  assert.equal(boost.benefitGroups[1].items[0].label, 'До 4 активных записей');
  assert.equal(raBenefits[1].items[0].label, 'До 8 активных записей');
  assert.equal(fastOfferKey(boost.id, boost.billingOptions[0].id), 'ra-boost');
  assert.equal(fastOfferKey('ra', boost.billingOptions[0].id), 'ra-boost');
  assert.equal(fastOfferKey('ra', 'monthly'), 'ra');
  assert.equal(isFastOffer(boost.id), true);
});

test('display prices use the exact Viva product, period and a valid current amount', () => {
  const product = { id: RA_BOOST_PRODUCT_ID, validityDays: 7, cost: 880_000 };
  assert.equal(readSubHabProductPrice(product, RA_BOOST_PRODUCT_ID, 7), 880_000);
  assert.equal(readSubHabProductPrice({ ...product, discountPrice: 850_000 }, RA_BOOST_PRODUCT_ID, 7), 850_000);
  for (const change of [{ id: 'other' }, { validityDays: 30 }, { cost: '880000' }, { cost: 0 },
    { discountPrice: 0 }, { discountPrice: 880_001 }, { discountPrice: 8.8 }]) {
    assert.equal(readSubHabProductPrice({ ...product, ...change }, RA_BOOST_PRODUCT_ID, 7), null);
  }
});

/**
 * The Viva product record the plan promises: the two free hours of open game
 * (direction 4588, type 1613) plus «Время на друзей» (direction 5278, type 839).
 */
const friendshipTwoHoursProduct = (overrides: Record<string, unknown> = {}) => ({
  id: FRIENDSHIP_TWO_HOURS_PRODUCT_ID,
  cost: 1980000,
  validityDays: 30,
  visits: 30,
  showToUser: true,
  hasDirectionLimitation: true,
  availableDirections: [{ id: 4588 }, { id: 5278 }],
  hasTypeLimitation: true,
  availableTypes: [{ id: 1613 }, { id: 839 }],
  ...overrides,
});

/** Synthetic fixture number, built at runtime to keep source free of phone literals. */
const FIXTURE_PHONE = `+${'7'}${'900000000'}`;

interface PaymentAdapterCalls {
  created: { counterKey: string | null; planType: string | null }[];
  bought: { productId: string; phone: string; retries: number | undefined }[];
  /** Provider failure returned by the direct-product purchase stub. */
  buyFailure?: { status: number; message: string } | null;
}

/** Removes top-level import declarations before transpiling the module for the VM. */
function stripImports(source: string): string {
  return source.replace(/^import[\s\S]*?from\s+'[^']+';\n/gm, '');
}

/** Loads the payment adapter in a VM with stubbed LK1 API calls. */
function loadPaymentAdapter(overrides: { atlantyMonthlyProductId?: string; atlantyAnnualProductId?: string; topocratyProductId?: string; patriotsProductId?: string; twoHourProduct?: Record<string, unknown> | null; twoHourReady?: boolean; pendingPromo?: boolean; friendshipStatus?: Record<string, unknown> } = {}): {
  resolveStorefrontBillingTarget: (planId: string, optionId: string) => unknown;
  resolveStorefrontPromoTarget: (planId: string, optionId: string) => unknown;
  validateStorefrontDirectPurchase: (target: unknown) => Promise<void>;
  createStorefrontSubscriptionPayment: (params: { planId: string; billingOptionId: string; phone: string }) => Promise<unknown>;
  describePaymentFailure: (error: { status?: number | null; message?: string | null } | null, fallback: string) => string;
  calls: PaymentAdapterCalls;
} {
  const source = stripImports(readFileSync(
    new URL('../../src/components/subscription-storefront/payment.ts', import.meta.url),
    'utf8',
  ));
  const withStubs = `const { withSubscriptionPromoLock, apiBuySubscroption, apiGetSubscriptionProduct, apiFetchTournamentSubscriptionStatus, apiConfirmTournamentSubscriptionPurchase, apiCreateTournamentSubscriptionPurchase, apiFetchProfile, appendCurrentAuthModeToNavigableUrl, resolveTournamentSubscriptionDirectProductId, parseFriendshipTwoHoursProduct, FRIENDSHIP_MONTHLY_PRODUCT_ID, FRIENDSHIP_TWO_HOURS_PRODUCT_ID, FRIENDSHIP_TWO_HOURS_PRICE_MINOR, ATLANTY_MONTHLY_PRODUCT_ID, ATLANTY_ANNUAL_PRODUCT_ID, TOPOCRATY_PRODUCT_ID, TOPOCRATY_PLAN_ID, PATRIOTS_PRODUCT_ID, PATRIOTS_PLAN_ID } = __stubs;\n${source}`;
  const compiled = ts.transpileModule(withStubs, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const calls: PaymentAdapterCalls = { created: [], bought: [] };
  const exported: Record<string, (...args: never[]) => unknown> = {};
  const stubs = {
    withSubscriptionPromoLock: async (_productId: string, _phone: string, create: () => Promise<unknown>) => {
      if (overrides.pendingPromo) throw new Error('pending');
      return create();
    },
    // The real parser runs inside the VM: the fixture is a provider record, not a verdict.
    apiGetSubscriptionProduct: async (productId: string) => (overrides.twoHourProduct === null
      ? { data: null, error: { status: 404, message: 'not found' }, status: 404 }
      : { data: overrides.twoHourProduct ?? friendshipTwoHoursProduct(), error: null, status: 200, productId }),
    apiFetchTournamentSubscriptionStatus: async () => overrides.friendshipStatus ? { data: [overrides.friendshipStatus], error: null } : ({ data: overrides.twoHourReady === false ? [] : [{ ...available, counterKey: 'friendship_two_hours', priceMinor: 1980000 }], error: null }),
    parseFriendshipTwoHoursProduct,
    FRIENDSHIP_MONTHLY_PRODUCT_ID,
    FRIENDSHIP_TWO_HOURS_PRODUCT_ID,
    FRIENDSHIP_TWO_HOURS_PRICE_MINOR: 1980000,
    apiBuySubscroption: async (productId: string, phone: string, options?: { retries?: number }) => {
      calls.bought.push({ productId, phone, retries: options?.retries });
      if (calls.buyFailure) return { data: null, error: calls.buyFailure, status: calls.buyFailure.status };
      return { data: { toPay: 2380000, paymentUrl: 'https://bank.example/pay/direct' }, error: null, status: 200 };
    },
    apiCreateTournamentSubscriptionPurchase: async (params: { counterKey?: string | null; planType?: string | null }) => {
      calls.created.push({ counterKey: params.counterKey ?? null, planType: params.planType ?? null });
      return {
        data: { paymentUrl: 'https://bank.example/pay/counter', paymentRef: params.counterKey ?? null, counterKey: params.counterKey ?? null, toPayMinor: 2380000 },
        error: null,
        status: 200,
      };
    },
    apiConfirmTournamentSubscriptionPurchase: async () => ({ data: null, error: { status: 500, message: 'not used' }, status: 500 }),
    apiFetchProfile: async () => ({ data: { phone: FIXTURE_PHONE }, error: null, status: 200 }),
    appendCurrentAuthModeToNavigableUrl: (input: URL) => input,
    resolveTournamentSubscriptionDirectProductId: (value: string) => (
      value === 'academy' ? '9eb8a7a4-c195-492a-95e4-3fb82899ac10'
        : value === 'ra' ? 'b91e14d1-fe6e-4d0b-be39-3e45ad86b759'
          : value === 'energy5' ? 'dfa72adf-233b-4285-8d69-e5eab4234fbe'
            : null
    ),
    ATLANTY_MONTHLY_PRODUCT_ID: overrides.atlantyMonthlyProductId ?? ATLANTY_MONTHLY_PRODUCT_ID,
    ATLANTY_ANNUAL_PRODUCT_ID: overrides.atlantyAnnualProductId ?? ATLANTY_ANNUAL_PRODUCT_ID,
    TOPOCRATY_PRODUCT_ID: overrides.topocratyProductId ?? TOPOCRATY_PRODUCT_ID,
    TOPOCRATY_PLAN_ID,
    PATRIOTS_PRODUCT_ID: overrides.patriotsProductId ?? PATRIOTS_PRODUCT_ID,
    PATRIOTS_PLAN_ID,
  };
  const context = {
    exports: exported,
    __stubs: stubs,
    console,
    URL,
    URLSearchParams,
    Date,
    Math,
    JSON,
    Promise,
    Error,
    setTimeout,
    clearTimeout,
    window: {
      location: {
        href: 'https://padlhub.ru/subsription',
        search: '',
        pathname: '/subsription',
        hash: '',
        origin: 'https://padlhub.ru',
      },
      history: { state: null, replaceState: () => {} },
      localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    },
    document: { title: 'Подписки' },
  };
  vm.runInNewContext(compiled, context);
  return {
    calls,
    resolveStorefrontBillingTarget: exported.resolveStorefrontBillingTarget as never,
    resolveStorefrontPromoTarget: exported.resolveStorefrontPromoTarget as never,
    validateStorefrontDirectPurchase: exported.validateStorefrontDirectPurchase as never,
    createStorefrontSubscriptionPayment: exported.createStorefrontSubscriptionPayment as never,
    describePaymentFailure: exported.describePaymentFailure as never,
  };
}

test('uses API price and inventory; no invented price for missing/invalid data', () => {
  assert.equal(billingFromStatus(available)[0].priceMinor, 2380000);
  assert.equal(billingFromStatus(available)[0].progress?.current, 12);
  for (const priceMinor of [null, NaN, -1, 0, 12.5]) assert.deepEqual(billingFromStatus({ ...available, priceMinor }), []);
});
test('blocks unavailable, unbound and stale inventory', () => {
  assert.equal(canContinue(available), true);
  assert.equal(canContinue(available, true), false);
  assert.equal(canContinue({ ...available, canPurchase: false }), false);
  assert.equal(canContinue({ ...available, bindingReady: false }), false);
  assert.equal(canContinue({ ...available, remainingCount: 0 }), false);
  assert.equal(canContinue({ ...available, remainingCount: 0, unlimited: true }), true);
});
test('storefront CTA creates the payment in the widget instead of navigating to /ab_leto', () => {
  const catalogSource = readFileSync(new URL('../../src/components/subscription-storefront/catalog.ts', import.meta.url), 'utf8');
  const pageSource = readFileSync(new URL('../../src/components/subscription-storefront/SubscriptionPage.tsx', import.meta.url), 'utf8');
  const paymentSource = readFileSync(new URL('../../src/components/subscription-storefront/payment.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(catalogSource, /ab_leto|autoPurchase|subscriptionCheckoutUrl/);
  assert.doesNotMatch(pageSource, /ab_leto|subscriptionCheckoutUrl/);
  assert.match(pageSource, /startCheckout\(key, option.priceMinor \?\? 0, gesture, option\.canResume, showSubHabOffers \? subHabPrices\.quotes\?\.\[key\] : null\)/);
  assert.doesNotMatch(pageSource, /<AuthForm/);
  assert.doesNotMatch(pageSource, /StorefrontLogin/);
  assert.match(paymentSource, /apiCreateTournamentSubscriptionPurchase/);
  assert.match(paymentSource, /apiBuySubscroption/);
  assert.match(readFileSync(new URL('../../src/components/subscription-storefront/ZeroCheckoutDialog.tsx', import.meta.url), 'utf8'), /window\.location\.assign\(result.paymentUrl\)/);
});

test('annual terms stay inside the shared checkout and gate automatic submit before claiming', () => {
  const page = readFileSync(new URL('../../src/components/subscription-storefront/SubscriptionPage.tsx', import.meta.url), 'utf8');
  const dialog = readFileSync(new URL('../../src/components/subscription-storefront/ZeroCheckoutDialog.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(page, /className="subscription-consent"/);
  assert.match(dialog, /Я ознакомился\(ась\) и согласен\(на\) с условиями годовой подписки/);
  assert.ok(dialog.indexOf("&& !terms) return;\n    fastStarted.current = true;") > 0);
});

test('storefront ships the cabinet idle-data guard and hides status errors', () => {
  const myAppSource = readFileSync(new URL('../../src/MyApp.css', import.meta.url), 'utf8');
  const block = myAppSource.slice(
    myAppSource.indexOf('body.lk-idle-data-stale'),
    myAppSource.indexOf('/* Join preview uses the same server quote'),
  ).trimEnd();
  assert.ok(block.length > 500, 'MyApp.css lost the idle-data guard block');

  const guardSource = readFileSync(
    new URL('../../src/components/subscription-storefront/storefront-idle-guard.css', import.meta.url),
    'utf8',
  );
  for (const selector of [
    '.lk-idle-data-guard', '.lk-idle-data-guard__panel', '.lk-idle-data-guard__title',
    '.lk-idle-data-guard__description', '.lk-idle-data-guard__refresh',
  ]) {
    assert.ok(guardSource.includes(selector), `storefront-idle-guard.css lost ${selector}`);
  }
  // Aside from a private font alias, copied rules stay identical to cabinet ones; otherwise the
  // widget would render the same block differently from every other LK1 page.
  const normalize = (value: string) => value.replace(/Subscription Auth RF Dewi UltraBold/g, 'RF Dewi UltraBold').replace(/\s+/g, ' ').trim();
  assert.equal(
    normalize(guardSource.slice(guardSource.indexOf('body.lk-idle-data-stale'))),
    normalize(block),
  );
  const entrySource = readFileSync(new URL('../../src/subscription-storefront.tsx', import.meta.url), 'utf8');
  assert.match(entrySource, /import '\.\/components\/subscription-storefront\/storefront-idle-guard\.css';/);

  // A failed status refresh stays silent and the 30s loop keeps retrying.
  const pageSource = readFileSync(
    new URL('../../src/components/subscription-storefront/SubscriptionPage.tsx', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(pageSource, /Не удалось обновить подписки/);
  assert.doesNotMatch(pageSource, /Повторить/);
  assert.match(pageSource, /'Загружаем подписки…'/);
  assert.match(pageSource, /void refresh\(\); \}, 30_000\)/);
});

test('storefront ships the cabinet auth styles it needs for the shared AuthForm', () => {
  const myAppSource = readFileSync(new URL('../../src/MyApp.css', import.meta.url), 'utf8');
  const authBlock = myAppSource.slice(
    myAppSource.indexOf('/* ─── AUTH ─── */'),
    myAppSource.indexOf('/* ─── CABINET HEADER ─── */'),
  ).trimEnd();
  const authSource = readFileSync(new URL('../../src/components/subscription-storefront/storefront-auth.css', import.meta.url), 'utf8');
  // The auth rules must stay a verbatim copy of MyApp.css, otherwise the widget
  // and /ab_leto would render the same AuthForm differently.
  for (const selector of ['.auth-wrapper', '.auth-card', '.auth-title', '.auth-btn', '.auth-input', '.auth-oauth-btn', '.auth-consents', '.phone-input', '.resend-row']) {
    assert.ok(authBlock.includes(selector), `MyApp.css lost ${selector}`);
    assert.ok(authSource.includes(selector), `storefront-auth.css lost ${selector}`);
  }
  assert.doesNotMatch(authSource, /@media/);
  const overlaySource = readFileSync(new URL('../../src/components/subscription-storefront/storefront-auth-overlay.css', import.meta.url), 'utf8');
  for (const selector of ['.subscription-auth-overlay', '.subscription-auth-backdrop', '.subscription-auth-block', '.subscription-auth-title', '.subscription-auth-caption']) {
    assert.ok(overlaySource.includes(selector), `storefront-auth-overlay.css lost ${selector}`);
  }
  assert.match(overlaySource, /\.subscription-auth-block \.auth-wrapper/);
});
test('T123 embeds a valid isolated loader using its own release manifests and widget lifecycle', () => {
  const html = readFileSync(new URL('../../docs/tilda-subscription-storefront.html', import.meta.url), 'utf8');
  new vm.Script(html.match(/<script>([\s\S]*?)<\/script>/)![1]);
  assert.match(html, /\/lk\/subscription-storefront\/release-dev\.json/);
  assert.match(html, /LKWidgetSubscriptionStorefront\.unmount/);
  assert.match(html, /targetId: "padlhub-subscriptions"/);
  assert.doesNotMatch(html, /autoPurchase|productId/);
});

test('LK1 status helper forwards cancellation and preserves legacy calls', async () => {
  const source = readFileSync(new URL('../../src/utils/apiClient.ts', import.meta.url), 'utf8');
  const start = source.indexOf('export async function apiFetchTournamentSubscriptionStatus(');
  const end = source.indexOf('export async function apiCreateTournamentSubscriptionPurchase(', start);
  const compiled = ts.transpileModule(source.slice(start, end), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  let received: AbortSignal | undefined;
  const exported: Record<string, (...args: unknown[]) => Promise<unknown>> = {};
  vm.runInNewContext(compiled, { exports: exported, URLSearchParams,
    getServ2Origin: () => 'https://fixture.invalid',
    normalizeTournamentSubscriptionStatuses: (value: unknown) => value,
    request: async (_path: string, options: { signal?: AbortSignal }) => {
      received = options.signal;
      return { data: [], error: null, status: 200 };
    },
  });
  const controller = new AbortController();
  await exported.apiFetchTournamentSubscriptionStatus({}, { signal: controller.signal });
  assert.equal(received, controller.signal);
  controller.abort();
  assert.equal(received?.aborted, true);
  await exported.apiFetchTournamentSubscriptionStatus();
  assert.equal(received, undefined);
});


test('friendship variants retain independent prices, inventory and availability', () => {
  const monthly = { ...available, counterKey: 'friendship', priceMinor: 980000 };
  const annual = { ...available, counterKey: 'network_friendship', priceMinor: 5680000, remainingCount: 10, totalLimit: 10, canPurchase: false };
  const options = friendshipBillingOptions([monthly, annual]);
  assert.deepEqual(options.map(option => option.id), ['monthly', 'monthly-two-hours', 'annual']);
  assert.deepEqual(options.map(option => option.priceMinor), [980000, 1980000, 5680000]);
  assert.deepEqual(options.map(option => option.ctaDisabled), [false, true, true]);
  assert.equal(options[1].progress, undefined);
  assert.equal(options[1].ctaLabel, 'Сейчас недоступно');
  assert.equal(options[2].progress?.current, 10);
  assert.equal(options[2].priceSuffix, '/ год');
  assert.ok(friendshipBillingOptions([monthly, { ...annual, canPurchase: true }], true).every(option => option.ctaDisabled));
  assert.equal(friendshipBillingOptions([monthly])[2].priceMinor, null);
  assert.equal(friendshipBillingOptions([annual])[0].ctaDisabled, true);
  for (const priceMinor of [null, NaN, -1, 0]) {
    const option = friendshipBillingOptions([{ ...annual, canPurchase: true, priceMinor }])[2];
    assert.equal(option.priceMinor, null);
    assert.equal(option.ctaDisabled, true);
  }
});

test('sub_hab two-hour card uses sale data independently of Viva booking coverage', () => {
  const product = friendshipTwoHoursProduct({
    availableDirections: [], availableTypes: [], hasDirectionLimitation: undefined, hasTypeLimitation: undefined,
  });
  assert.equal(parseFriendshipTwoHoursProduct(product, 'sub_hab'), 1980000);
  for (const change of [{ id: 'foreign' }, { cost: 1 }, { discountPrice: 1 }, { onlyInternalSale: true },
    { showToUser: false }, { currency: 'USD' }, { validityDays: 60 }]) {
    assert.equal(parseFriendshipTwoHoursProduct({ ...product, ...change }, 'sub_hab'), null);
  }
});

test('legacy two-hour checkout still checks the Viva product scope', () => {
  // The scope the plan promises in the club: open game plus «Время на друзей».
  assert.deepEqual([...FRIENDSHIP_TWO_HOURS_DIRECTION_IDS].sort((left, right) => left - right), [4588, 5278]);
  assert.deepEqual([...FRIENDSHIP_TWO_HOURS_TYPE_IDS].sort((left, right) => left - right), [839, 1613]);
  assert.equal(parseFriendshipTwoHoursProduct(friendshipTwoHoursProduct()), 1980000);
  for (const [reason, product] of [
    ['direction 5278 missing', friendshipTwoHoursProduct({ availableDirections: [{ id: 4588 }] })],
    ['type 839 missing', friendshipTwoHoursProduct({ availableTypes: [{ id: 1613 }] })],
    ['scope flag absent', friendshipTwoHoursProduct({ hasDirectionLimitation: undefined })],
    ['scope flag not boolean', friendshipTwoHoursProduct({ hasTypeLimitation: 'yes' })],
    ['scope list empty', friendshipTwoHoursProduct({ availableDirections: [] })],
    ['scope list unparsable', friendshipTwoHoursProduct({ availableTypes: [{ id: 'игра' }] })],
    ['wrong product', friendshipTwoHoursProduct({ id: 'other' })],
    ['wrong price', friendshipTwoHoursProduct({ cost: 980000 })],
    ['wrong period', friendshipTwoHoursProduct({ validityDays: 60 })],
  ] as const) {
    assert.equal(parseFriendshipTwoHoursProduct(product), null, reason);
  }
  // An unlimited scope covers every direction and type; string ids are accepted.
  assert.equal(parseFriendshipTwoHoursProduct(friendshipTwoHoursProduct({
    hasDirectionLimitation: false, hasTypeLimitation: false, availableDirections: [], availableTypes: [],
  })), 1980000);
  assert.equal(parseFriendshipTwoHoursProduct(friendshipTwoHoursProduct({
    availableDirections: ['4588', '5278'], availableTypes: ['1613', '839'],
  })), 1980000);
  for (const payload of [undefined, null, [], 'text', 0]) {
    assert.equal(parseFriendshipTwoHoursProduct(payload), null, String(payload));
  }
});

test('two-hour Friendship is purchasable only with the verified Viva product and the readiness counter', () => {
  const monthly = { ...available, counterKey: 'friendship', priceMinor: 980000 };
  const ready = { ...available, counterKey: 'friendship_two_hours', priceMinor: 1980000 };
  const price = parseFriendshipTwoHoursProduct(friendshipTwoHoursProduct());
  assert.equal(friendshipBillingOptions([monthly], false, price)[1].ctaDisabled, true);
  const option = friendshipBillingOptions([monthly, ready], false, price)[1];
  assert.equal(option.ctaDisabled, false);
  assert.equal(option.priceMinor, 1980000);
  for (const bad of [undefined, null, 980000]) {
    assert.equal(friendshipBillingOptions([monthly, ready], false, bad)[1].ctaDisabled, true);
  }
  assert.equal(friendshipBillingOptions([monthly, { ...ready, bindingReady: false }], false, price)[1].ctaDisabled, true);
  // The current server may answer an unknown explicit counter with the sport
  // fallback; neither that answer nor a same-price aggregate is readiness.
  const sportFallback = { ...ready, counterKey: 'sport' };
  assert.equal(friendshipBillingOptions(scopedStorefrontStatuses([sportFallback], 'friendship_two_hours'), false, price)[1].ctaDisabled, true);
  assert.deepEqual(scopedStorefrontStatuses([ready]), []);
});

test('storefront checks the two-hour Viva product separately from summer counters', () => {
  const source = readFileSync(new URL('../../src/components/subscription-storefront/SubscriptionPage.tsx', import.meta.url), 'utf8');
  assert.match(source, /apiGetSubscriptionProduct\(FRIENDSHIP_TWO_HOURS_PRODUCT_ID/);
  assert.match(source, /parseFriendshipTwoHoursProduct\(twoHourProduct\.data, showSubHabOffers \? 'sub_hab' : undefined\)/);
  assert.match(source, /friendshipBillingOptions\(statuses \?\? \[\], error, twoHourProductPriceMinor\)/);
});

test('two-hour card shares the eight-active-bookings limit', () => {
  const source = readFileSync(new URL('../../src/components/subscription-storefront/presentation.ts', import.meta.url), 'utf8');
  assert.match(source, /'monthly-two-hours':[\s\S]*?\bplanning,/);
  const twoHourCopy = source.slice(source.indexOf("'monthly-two-hours':"));
  assert.match(twoHourCopy, /id: 'friends-time', icon: 'friends-time', label: 'Лига «Время на друзей»'/);
  assert.doesNotMatch(twoHourCopy, /one-event-a-day|discount-only/);
});

test('payment adapter binds every sold billing option to its own LK1 counter', async () => {
  const adapter = loadPaymentAdapter();
  // VM-created objects use the VM realm prototype: copy before deep comparison.
  function target(a: ReturnType<typeof loadPaymentAdapter>, planId: string, optionId: string) {
    const resolved = a.resolveStorefrontBillingTarget(planId, optionId) as Record<string, unknown> | null;
    return resolved ? { ...resolved } : null;
  }
  assert.deepEqual(
    target(adapter, 'friendship', 'monthly'),
    { counterKey: 'friendship', directProductId: null, planType: 'friendship' },
  );
  assert.deepEqual(
    target(adapter, 'friendship', 'annual'),
    { counterKey: 'network_friendship', directProductId: null, planType: 'friendship' },
  );
  assert.deepEqual(
    target(adapter, 'ra', 'monthly'),
    { counterKey: 'ra', directProductId: 'b91e14d1-fe6e-4d0b-be39-3e45ad86b759', planType: 'friendship' },
  );
  assert.deepEqual(
    target(adapter, 'energy5', 'monthly'),
    { counterKey: 'energy5', directProductId: 'dfa72adf-233b-4285-8d69-e5eab4234fbe', planType: 'friendship' },
  );
  assert.deepEqual(
    target(adapter, 'academy', 'monthly'),
    { counterKey: 'academy', directProductId: '9eb8a7a4-c195-492a-95e4-3fb82899ac10', planType: 'friendship' },
  );
  assert.deepEqual(target(adapter, 'friendship', 'monthly-two-hours'),
    { counterKey: 'friendship_two_hours', directProductId: FRIENDSHIP_TWO_HOURS_PRODUCT_ID, planType: 'friendship' });
  for (const [planId, optionId] of [['sport', 'monthly'], ['ra', 'annual'], ['friendship', 'unknown']] as const) {
    assert.equal(adapter.resolveStorefrontBillingTarget(planId, optionId), null, `${planId}/${optionId}`);
  }

  await adapter.createStorefrontSubscriptionPayment({ planId: 'friendship', billingOptionId: 'annual', phone: FIXTURE_PHONE });
  assert.equal(adapter.calls.created.length, 1);
  assert.equal(adapter.calls.created[0].counterKey, 'network_friendship');
  assert.equal(adapter.calls.created[0].planType, 'friendship');
  assert.equal(adapter.calls.bought.length, 0);

  await adapter.createStorefrontSubscriptionPayment({ planId: 'ra', billingOptionId: 'monthly', phone: FIXTURE_PHONE });
  assert.equal(adapter.calls.bought.length, 1);
  assert.equal(adapter.calls.bought[0].productId, 'b91e14d1-fe6e-4d0b-be39-3e45ad86b759');
  assert.equal(adapter.calls.created.length, 1);

  await adapter.createStorefrontSubscriptionPayment({ planId: 'energy5', billingOptionId: 'monthly', phone: FIXTURE_PHONE });
  assert.equal(adapter.calls.bought.length, 2);
  assert.equal(adapter.calls.bought[1].productId, 'dfa72adf-233b-4285-8d69-e5eab4234fbe');
});

test('two-hour checkout rechecks the provider product scope before any transaction', async () => {
  const valid = loadPaymentAdapter();
  await valid.createStorefrontSubscriptionPayment({ planId: 'friendship', billingOptionId: 'monthly-two-hours', phone: FIXTURE_PHONE });
  assert.deepEqual(valid.calls.bought.map(item => item.productId), [FRIENDSHIP_TWO_HOURS_PRODUCT_ID]);
  assert.equal(valid.calls.bought[0].retries, 0);
  const changed = loadPaymentAdapter({ twoHourProduct: friendshipTwoHoursProduct({ cost: 980000 }) });
  await assert.rejects(changed.createStorefrontSubscriptionPayment({ planId: 'friendship', billingOptionId: 'monthly-two-hours', phone: FIXTURE_PHONE }),
    /недоступен|стоимост/i);
  assert.equal(changed.calls.bought.length, 0);
  // A product that lost «Время на друзей» must not be sold as this variant either.
  for (const [reason, product] of [
    ['direction removed', friendshipTwoHoursProduct({ availableDirections: [{ id: 4588 }] })],
    ['type removed', friendshipTwoHoursProduct({ availableTypes: [{ id: 1613 }] })],
    ['product missing', null],
  ] as const) {
    const adapter = loadPaymentAdapter({ twoHourProduct: product });
    await assert.rejects(adapter.createStorefrontSubscriptionPayment({ planId: 'friendship', billingOptionId: 'monthly-two-hours', phone: FIXTURE_PHONE }),
      /недоступен|стоимост/i, reason);
    assert.equal(adapter.calls.bought.length, 0, reason);
  }
  const notReady = loadPaymentAdapter({ twoHourReady: false });
  await assert.rejects(notReady.createStorefrontSubscriptionPayment({ planId: 'friendship', billingOptionId: 'monthly-two-hours', phone: FIXTURE_PHONE }),
    /недоступно|правила/i);
  assert.equal(notReady.calls.bought.length, 0);
});

test('five-visit pass keeps its API price and disables the CTA without one', () => {
  const pass = energy5BillingOptions({ ...available, counterKey: 'energy5', priceMinor: 1980000, unlimited: true, remainingCount: 0 });
  assert.equal(pass.length, 1);
  assert.equal(pass[0].id, 'monthly');
  assert.equal(pass[0].label, '60 дней, 5 занятий');
  assert.equal(pass[0].priceSuffix, '/ 60 дней, 5 занятий');
  assert.equal(pass[0].priceMinor, 1980000);
  assert.equal(pass[0].ctaLabel, 'Оформить абонемент');
  assert.equal(pass[0].progress, undefined);
  assert.equal(pass[0].ctaDisabled, false);
  assert.equal(energy5BillingOptions(undefined).length, 0);
  const soldOut = energy5BillingOptions({ ...available, counterKey: 'energy5', canPurchase: false });
  assert.equal(soldOut.length, 1);
  assert.equal(soldOut[0].ctaDisabled, true);
  assert.equal(soldOut[0].ctaLabel, 'Сейчас недоступно');
  for (const priceMinor of [null, 0, NaN]) {
    const unavailable = energy5BillingOptions({ ...available, counterKey: 'energy5', priceMinor, unlimited: true, remainingCount: 0 });
    assert.equal(unavailable.length, 0, `price ${priceMinor}`);
  }
  // Every 30-day variant names its period instead of a bare «мес.».
  const monthly = friendshipBillingOptions([{ ...available, counterKey: 'friendship', priceMinor: 980000 }]);
  assert.deepEqual(monthly.map(option => option.priceSuffix), ['/ 30 дней', '/ 30 дней', '/ год']);
});

test('card copy follows the approved daily-hour headings, footer note and five-visit pass', () => {
  const presentationSource = readFileSync(new URL('../../src/components/subscription-storefront/presentation.ts', import.meta.url), 'utf8');
  assert.equal((presentationSource.match(/title: '1 час в день:'/g) || []).length, 2);
  assert.equal((presentationSource.match(/title: '1 час в день на выбор:'/g) || []).length, 2);
  assert.match(presentationSource, /kind: 'note'/);
  assert.match(presentationSource, /energy5: \{\s*label: 'Абонемент «Энергия 5»',\s*shortLabel: 'Энергия',\s*labelKind: 'plain',/);
  assert.match(presentationSource, /title: 'Форматы на выбор:'/);
  assert.match(presentationSource, /label: 'До 8 активных записей одновременно'/);
  assert.doesNotMatch(presentationSource, /на 2 недели вперёд/);
  // The five-visit pass has no booking limit, so it must not reuse the note.
  const energy5Block = presentationSource.slice(
    presentationSource.indexOf('export const energy5Benefits'),
    presentationSource.indexOf('export type SummerPlanCounterKey'),
  );
  assert.match(energy5Block, /title: 'Форматы на выбор:'/);
  assert.doesNotMatch(energy5Block, /planning/);
  // The «Другие действия» menu was removed from the public page.
  const storefrontSource = readFileSync(new URL('../../src/components/subscription-storefront/SubscriptionStorefront.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(storefrontSource, /subscription-storefront__more/);
  // The back arrow overlays the hero band instead of taking its own row.
  const cssSource = readFileSync(new URL('../../src/components/subscription-storefront/subscriptions.css', import.meta.url), 'utf8');
  assert.match(cssSource, /\.subscription-storefront__canvas \{ position: relative; \}/);
  assert.match(cssSource, /\.subscription-storefront__navigation \{\s*position: absolute;/);
  // The card pager is a named switcher, not a dot indicator.
  const sectionSource = readFileSync(new URL('../../src/components/subscription-storefront/SubscriptionOfferSection.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(sectionSource, /subscription-rail-dots/);
  assert.match(sectionSource, /className="subscription-plan-switcher"/);
  assert.match(sectionSource, /plan\.shortLabel \?\? plan\.label/);
  assert.match(sectionSource, /stopPlans/);
  assert.doesNotMatch(cssSource, /\.subscription-rail-dots/);
  assert.match(cssSource, /\.subscription-plan-switcher button\[aria-current='true'\]/);
  // Phones fit the hero, one card and the switcher on a single screen.
  assert.match(cssSource, /\.subscription-storefront__canvas \{ padding: 12px; gap: 14px; \}/);
  assert.match(cssSource, /\.subscription-card__panel \{ min-height: 0; padding: 16px 14px 16px; gap: 14px; \}/);
  // Short phones trim the remaining chrome and keep the arrow off the title.
  assert.match(cssSource, /@media \(max-height: 700px\)/);
  assert.match(cssSource, /\.subscription-storefront__nav-button \{ width: 38px; height: 38px; \}/);
  // Phones anchor the pager to the bottom edge and stretch the card down to it.
  assert.match(cssSource, /\.subscription-plan-switcher \{ margin-top: auto; \}/);
  assert.match(cssSource, /\.subscription-rail-frame \{ flex: 1 1 auto; \}/);
  assert.match(cssSource, /\.subscription-plan-rail \{ height: 100%; \}/);
});


test('annual must come from its explicit response, never from aggregate fallback', () => {
  const monthly = { ...available, counterKey: 'friendship' };
  const annual = { ...available, counterKey: 'network_friendship' };
  const aggregate = scopedStorefrontStatuses([monthly, annual]);
  assert.deepEqual(aggregate, [monthly]);
  for (const explicit of [[], [monthly]]) {
    const merged = [...scopedStorefrontStatuses(explicit, 'network_friendship'), ...aggregate];
    assert.equal(friendshipBillingOptions(merged)[2].ctaDisabled, true);
    assert.equal(friendshipBillingOptions(merged)[2].priceMinor, null);
  }
  assert.deepEqual(scopedStorefrontStatuses([monthly, annual], 'network_friendship'), [annual]);
});

test('provider rejections keep their own reason and status code', async () => {
  const adapter = loadPaymentAdapter();
  assert.equal(
    adapter.describePaymentFailure({ status: 418, message: "I'm a teapot" }, 'fallback'),
    "I'm a teapot (код 418)",
  );
  assert.equal(adapter.describePaymentFailure({ status: null, message: null }, 'Не удалось создать оплату'), 'Не удалось создать оплату');
  assert.equal(adapter.describePaymentFailure(null, 'Не удалось создать оплату'), 'Не удалось создать оплату');

  adapter.calls.buyFailure = { status: 418, message: "I'm a teapot" };
  await assert.rejects(
    adapter.createStorefrontSubscriptionPayment({ planId: 'ra', billingOptionId: 'monthly', phone: FIXTURE_PHONE }),
    // The adapter lives in another VM realm, so assert on the message, not on `instanceof`.
    (error: unknown) => /I'm a teapot/.test(String((error as { message?: string })?.message)) && /418/.test(String((error as { message?: string })?.message)),
  );
});

test('review group 3: ordinary storefront omits Academy while legacy links remain unchanged', () => {
  assert.deepEqual(storefrontPlanKeysForSearch('?plans=ra,academy'), ['ra', 'academy']);
  assert.deepEqual(storefrontPlanKeysForSearch(''), ['friendship', 'ra', 'energy5']);
  assert.deepEqual(storefrontPlanKeysForSearch('?plans=unknown'), ['friendship', 'ra', 'energy5']);
});

test('atlanty page keeps two discounted direct options and drops the 2-hour placeholder', () => {
  const options = atlantyBillingOptions();
  assert.deepEqual(options.map(option => option.id), ['monthly', 'annual']);
  assert.deepEqual(options.map(option => option.priceMinor), [680000, 6800000]);
  assert.deepEqual(options.map(option => option.priceCompareMinor), [980000, 9800000]);
  assert.deepEqual(options.map(option => option.label), ['месяц', 'год']);
  assert.deepEqual(options.map(option => option.priceSuffix), ['/ 30 дней', '/ год']);
  assert.equal(options[0].ctaDisabled, undefined);
  // The buy label lives on the plan so it can switch to «Создаём оплату…» while the CTA is busy.
  assert.equal(options[0].ctaLabel, undefined);
  // The annual id is still pending, so its CTA stays closed instead of charging an unknown product.
  assert.equal(ATLANTY_ANNUAL_PRODUCT_ID, '');
  assert.equal(options[1].ctaDisabled, true);
  assert.equal(options[1].ctaLabel, 'Скоро');
  assert.equal(options[1].statusMessage, 'Годовой вариант появится в продаже позже');
  assert.equal(options.some(option => option.id === 'monthly-two-hours'), false);
});

test('atlanty variant and product ids stay the exact operator-issued values', () => {
  assert.equal(ATLANTY_MONTHLY_PRODUCT_ID, '3907d127-a6b0-419e-a933-4a2857f26356');
  assert.equal(ATLANTY_PLAN_ID, 'atlanty');
  assert.equal(ATLANTY_VARIANT, 'atlanty');
  assert.equal(normalizeStorefrontVariant('  AtLanty '), 'atlanty');
  assert.equal(normalizeStorefrontVariant(''), null);
  assert.equal(normalizeStorefrontVariant(null), null);
});

test('atlanty billing options bind to their own direct Viva products', async () => {
  const adapter = loadPaymentAdapter();
  function target(planId: string, optionId: string) {
    const resolved = adapter.resolveStorefrontBillingTarget(planId, optionId) as Record<string, unknown> | null;
    return resolved ? { ...resolved } : null;
  }
  assert.deepEqual(target('atlanty', 'monthly'), {
    counterKey: 'atlanty', directProductId: ATLANTY_MONTHLY_PRODUCT_ID, planType: 'friendship',
  });
  // Until the operator issues the annual product id, the annual option is not purchasable at all.
  assert.equal(target('atlanty', 'annual'), null);
  assert.equal(target('atlanty', 'monthly-two-hours'), null);
  assert.equal(target('atlanty', 'unknown'), null);

  await adapter.createStorefrontSubscriptionPayment({ planId: 'atlanty', billingOptionId: 'monthly', phone: FIXTURE_PHONE });
  assert.equal(adapter.calls.bought.length, 1);
  assert.equal(adapter.calls.bought[0].productId, ATLANTY_MONTHLY_PRODUCT_ID);
  // The provider create is not idempotent, so a direct product is never retried.
  assert.equal(adapter.calls.bought[0].retries, 0);
  // A direct product never creates a counter purchase.
  assert.equal(adapter.calls.created.length, 0);
});

test('atlanty fails closed when either product id is blank or whitespace', () => {
  const adapter = loadPaymentAdapter({ atlantyMonthlyProductId: '   ', atlantyAnnualProductId: '  ' });
  assert.equal(adapter.resolveStorefrontBillingTarget('atlanty', 'monthly'), null);
  assert.equal(adapter.resolveStorefrontBillingTarget('atlanty', 'annual'), null);
});

test('topocraty subscription id stays the exact operator-issued value and buys the club subscription once', async () => {
  assert.equal(TOPOCRATY_PLAN_ID, 'topocraty');
  assert.equal(TOPOCRATY_PRODUCT_ID, '14692232-12be-4218-9fa1-2d5b79b62035');
  const adapter = loadPaymentAdapter();
  assert.deepEqual(
    { ...(adapter.resolveStorefrontBillingTarget('topocraty', 'monthly') as Record<string, unknown>) },
    { counterKey: 'topocraty', directProductId: TOPOCRATY_PRODUCT_ID, planType: 'friendship' },
  );
  // One 30-day club plan only: no annual variant and no counter contour.
  assert.equal(adapter.resolveStorefrontBillingTarget('topocraty', 'annual'), null);
  assert.equal(adapter.resolveStorefrontBillingTarget('topocraty', 'monthly-two-hours'), null);

  await adapter.createStorefrontSubscriptionPayment({ planId: 'topocraty', billingOptionId: 'monthly', phone: FIXTURE_PHONE });
  assert.equal(adapter.calls.bought.length, 1);
  assert.equal(adapter.calls.bought[0].productId, TOPOCRATY_PRODUCT_ID);
  assert.equal(adapter.calls.bought[0].retries, 0);
  assert.equal(adapter.calls.created.length, 0);
});

test('topocraty fails closed when the subscription id is blank', () => {
  for (const productId of ['', '   ']) {
    const adapter = loadPaymentAdapter({ topocratyProductId: productId });
    assert.equal(adapter.resolveStorefrontBillingTarget('topocraty', 'monthly'), null);
  }
});

test('patriots checkout targets only the confirmed 30-day Viva subscription', async () => {
  assert.equal(PATRIOTS_PLAN_ID, 'patriots');
  assert.equal(PATRIOTS_PRODUCT_ID, '37ab3713-4431-4815-96ba-d7ece76a9241');
  const adapter = loadPaymentAdapter();
  assert.deepEqual(
    { ...(adapter.resolveStorefrontBillingTarget(PATRIOTS_PLAN_ID, 'monthly') as Record<string, unknown>) },
    { counterKey: PATRIOTS_PLAN_ID, directProductId: PATRIOTS_PRODUCT_ID, planType: 'friendship' },
  );
  assert.equal(adapter.resolveStorefrontBillingTarget(PATRIOTS_PLAN_ID, 'annual'), null);
  assert.equal(adapter.resolveStorefrontBillingTarget(PATRIOTS_PLAN_ID, 'monthly-two-hours'), null);
  await adapter.createStorefrontSubscriptionPayment({ planId: PATRIOTS_PLAN_ID, billingOptionId: 'monthly', phone: FIXTURE_PHONE });
  assert.equal(adapter.calls.bought.length, 1);
  assert.equal(adapter.calls.bought[0].productId, PATRIOTS_PRODUCT_ID);
  assert.equal(adapter.calls.bought[0].retries, 0);
  assert.equal(adapter.calls.created.length, 0);
});

test('patriots checkout fails closed when the Viva subscription id is absent', () => {
  const adapter = loadPaymentAdapter({ patriotsProductId: '   ' });
  assert.equal(adapter.resolveStorefrontBillingTarget(PATRIOTS_PLAN_ID, 'monthly'), null);
});

test('atlanty card is titled ДРУЖБА.АТЛАНТЫ and omits the unverified booking limit', () => {
  const source = readFileSync(new URL('../../src/components/subscription-storefront/presentation.ts', import.meta.url), 'utf8');
  assert.match(source, /label: 'ДРУЖБА\.АТЛАНТЫ'/);
  assert.match(source, /shortLabel: 'Дружба\. Атланты'/);
  assert.match(source, /atlantyPlanPresentation: SummerPlanPresentation = \{[\s\S]*?benefitGroups: friendshipBenefits\.filter\(group => group\.id !== planning\.id\),/);
  const cardSource = readFileSync(new URL('../../src/components/subscription-storefront/SubscriptionPlanCard.tsx', import.meta.url), 'utf8');
  assert.match(cardSource, /subscription-card__price-compare/);
  assert.match(cardSource, /priceCompareMinor/);
  const cssSource = readFileSync(new URL('../../src/components/subscription-storefront/subscriptions.css', import.meta.url), 'utf8');
  assert.match(cssSource, /\.subscription-card__price-compare \{[\s\S]*?text-decoration: line-through;/);
});

test('storefront page owns the atlanty variant instead of the shared catalogue', () => {
  const pageSource = readFileSync(new URL('../../src/components/subscription-storefront/SubscriptionPage.tsx', import.meta.url), 'utf8');
  assert.match(pageSource, /\(normalizeStorefrontVariant\(variant\) \?\? normalizeStorefrontVariant\(searchVariant\)\) === ATLANTY_VARIANT/);
  assert.match(pageSource, /atlantyBillingOptions\(\)/);
  assert.match(pageSource, /id: ATLANTY_PLAN_ID/);
  assert.match(pageSource, /ctaLabel: 'Оплатить'/);
  // The club card must not depend on the counter status feed at all.
  assert.match(pageSource, /if \(previewView \|\| isAtlantyVariant\) return;/);
  const entrySource = readFileSync(new URL('../../src/subscription-storefront.tsx', import.meta.url), 'utf8');
  assert.match(entrySource, /variant=\{options\.data\?\.variant\}/);
  // Blocks fail closed on a bundle that predates the variant, so the support flag must ship.
  assert.match(entrySource, /storefrontVariants: \['atlanty', 'orbit'\]/);
});

test('atlanty T123 embeds the isolated loader with the club variant', () => {
  const html = readFileSync(new URL('../../docs/tilda-atlanty-subscription.html', import.meta.url), 'utf8');
  new vm.Script(html.match(/<script>([\s\S]*?)<\/script>/)![1]);
  assert.match(html, /\/lk\/subscription-storefront\/release-dev\.json/);
  assert.match(html, /LKWidgetSubscriptionStorefront\.unmount/);
  assert.match(html, /targetId: "padlhub-subscriptions"/);
  assert.match(html, /variant: "atlanty"/);
  // A stale bundle without the variant must show the error, never the ordinary catalogue.
  assert.match(html, /storefrontVariants/);
  assert.match(html, /variants\.indexOf\("atlanty"\) !== -1/);
  assert.doesNotMatch(html, /autoPurchase|productId/);
});


test('ordinary CTA refuses a product with an unresolved promo purchase', async () => {
  const adapter = loadPaymentAdapter({ pendingPromo: true });
  await assert.rejects(adapter.createStorefrontSubscriptionPayment({ planId: 'ra', billingOptionId: 'monthly', phone: FIXTURE_PHONE }), (failure: unknown) => {
    assert.equal((failure as Error).constructor.name, 'StorefrontPaymentError');
    assert.equal((failure as Error).message, 'pending');
    return true;
  });
  assert.equal(adapter.calls.bought.length, 0);
});


test('ordinary monthly Friendship shares the pending-promo lock without bypassing the counter gateway', async () => {
  const adapter = loadPaymentAdapter();
  await adapter.createStorefrontSubscriptionPayment({ planId: 'friendship', billingOptionId: 'monthly', phone: FIXTURE_PHONE });
  assert.equal(adapter.calls.created.length, 1);
  assert.equal(adapter.calls.bought.length, 0);
  assert.equal(adapter.calls.created[0].counterKey, 'friendship');
  const pending = loadPaymentAdapter({ pendingPromo: true });
  await assert.rejects(pending.createStorefrontSubscriptionPayment({ planId: 'friendship', billingOptionId: 'monthly', phone: FIXTURE_PHONE }));
  assert.equal(pending.calls.created.length, 0);
  assert.equal(pending.calls.bought.length, 0);
});


test('monthly promo requires explicit backend capability, exact product and available inventory', async () => {
  const status = { ...available, counterKey: 'friendship', productId: FRIENDSHIP_MONTHLY_PRODUCT_ID, promoCodeSupported: true };
  const ready = loadPaymentAdapter({ friendshipStatus: status });
  const selected = ready.resolveStorefrontPromoTarget('friendship', 'monthly');
  assert.equal((selected as Record<string, unknown>).directProductId, FRIENDSHIP_MONTHLY_PRODUCT_ID);
  assert.equal((ready.resolveStorefrontBillingTarget('friendship', 'monthly') as Record<string, unknown>).directProductId, null);
  await ready.validateStorefrontDirectPurchase(selected);
  for (const patch of [{ promoCodeSupported: undefined }, { promoCodeSupported: false }, { productId: 'wrong' },
    { bindingReady: false }, { canPurchase: false }, { remainingCount: 0 }]) {
    const blocked = loadPaymentAdapter({ friendshipStatus: { ...status, ...patch } });
    await assert.rejects(blocked.validateStorefrontDirectPurchase(selected));
    assert.equal(blocked.calls.created.length + blocked.calls.bought.length, 0);
  }
  assert.equal((ready.resolveStorefrontPromoTarget('friendship', 'annual') as Record<string, unknown>).directProductId, null);
});

test('sub_hab retains the RA recovery card without selling an unavailable tariff', () => {
  for (const priceMinor of [null, 0]) {
    const status = { ...available, priceMinor };
    const options = monthlyCardOptions('ra', status, true, '30 дней');
    assert.equal(options.length, 1);
    assert.equal(fastOfferKey('ra', options[0].id), 'ra');
    assert.equal(options[0].priceMinor, null);
    assert.equal(canContinue(status), false);
    assert.deepEqual(monthlyCardOptions('ra', status, false, '30 дней'), []);
  }
  assert.deepEqual(monthlyCardOptions('ra', available, true, '30 дней'), billingFromStatus(available));
});
