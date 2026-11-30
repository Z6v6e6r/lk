import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { RESIDENCY_OFFER_KEY } from '../../src/residency/residencyPurchase.ts';
import * as route from '../../src/residency/residencyLifecycleRoute.ts';

const require = createRequire(import.meta.url);
const { renderToStaticMarkup } = require('react-dom/server');

function importSource(file, imports, window) {
  const source = readFileSync(new URL(`../../src/${file}`, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const module = { exports: {} };
  const mockedRequire = name => imports[name] ?? (name.endsWith('.css') ? {} : require(name));
  new Function('require', 'module', 'exports', 'window', compiled)(mockedRequire, module, module.exports, window);
  return module.exports;
}

function hooks() {
  const data = [];
  const effects = [];
  let cursor = 0;
  return {
    startRender() { cursor = 0; },
    flushEffects() { effects.splice(0).forEach(effect => effect()); },
    react: {
      useCallback: callback => callback,
      useEffect: effect => { effects.push(effect); },
      useMemo: evaluate => evaluate(),
      useRef(initial) { const index = cursor++; return data[index] ??= { current: initial }; },
      useState(initial) {
        const index = cursor++;
        if (!(index in data)) data[index] = typeof initial === 'function' ? initial() : initial;
        return [data[index], value => { data[index] = value; }];
      },
    },
  };
}

const href = path => new URL(path, 'https://padlhub.example');

test('legacy bank-return page only checks an existing attempt on mount and on click', () => {
  const h = hooks();
  const calls = [];
  const { ResidencyPurchasePage } = importSource('residency/ResidencyPurchasePage.tsx', {
    react: h.react,
    '../components/subscription-storefront/zeroCheckoutMount': {
      resumeCheckout: key => { calls.push(key); return false; }, isCheckoutOpen: () => false,
    },
    './residencyPurchase': { RESIDENCY_OFFER_KEY },
  }, { addEventListener() {}, removeEventListener() {} });
  const render = () => { h.startRender(); return ResidencyPurchasePage(); };
  assert.match(renderToStaticMarkup(render()), /Ранее начатая покупка/);
  assert.deepEqual(calls, []);
  h.flushEffects();
  const tree = render();
  const html = renderToStaticMarkup(tree);
  assert.match(html, /Сохранённая покупка не найдена/);
  assert.doesNotMatch(html, /Стать резидентом|data-ph-buy/);
  tree.props.children.props.children.find(child => child?.type === 'button').props.onClick();
  assert.deepEqual(calls, ['residency', 'residency']);
});

test('fresh storefront gesture and programmatic open go to the same lifecycle entry without an intent', () => {
  const navigations = [];
  const { startCheckout, openCheckout } = importSource('components/subscription-storefront/zeroCheckoutMount.tsx', {
    './zeroCheckoutOffers': { isCheckoutReturn: () => false },
    '../../residency/residencyPurchase': { RESIDENCY_OFFER_KEY },
    '../../residency/residencyLifecycleRoute': route,
    '../../utils/authMode': { appendCurrentAuthModeToNavigableUrl: href },
    './CheckoutAuthProvider': {}, './ZeroCheckoutDialog': {}, './zeroCheckoutSession': {},
    './zeroCheckoutIntent': { createFastIntent: () => assert.fail('fresh Residency must not start a legacy intent') },
    './zeroCheckoutPayment': { canOpenZeroOffer: () => true, hasZeroAttempt: () => false, resolveZeroOffer: () => ({ liveProductId: 'fixture' }) },
  }, { location: { assign: url => navigations.push(url) } });
  assert.throws(() => startCheckout('residency', 0, { isTrusted: false }));
  assert.deepEqual(navigations, []);
  assert.equal(startCheckout('residency', 0, { isTrusted: true }), true);
  assert.equal(openCheckout('residency'), true);
  assert.deepEqual(navigations, [href(route.residencyLifecyclePurchaseUrl()).href, href(route.residencyLifecyclePurchaseUrl()).href]);
});

function lifecycleFixture({
  order, canCreate, newSalesEnabled = false, oldCheckoutPending = false, catalogUnavailable = false,
  search = '?buyResidency=1', status = { state: 'NONE' }, attempt = null,
  reconcile = async () => assert.fail('unexpected reconcile'),
  createOrder = async () => assert.fail('opening the screen must not create an order'),
  ordersAfterCreate = [], foreignOrderId = null,
}) {
  const h = hooks();
  const calls = [];
  let created = false;
  const { ResidencyLifecyclePurchasePage } = importSource('residency/ResidencyLifecyclePurchasePage.tsx', {
    react: h.react,
    '../components/auth/AuthForm': {},
    '../context/authShared': { useAuth: () => ({ isAuthenticated: true, phone: 'synthetic' }) },
    '../utils/authMode': { appendCurrentAuthModeToNavigableUrl: href },
    '../components/subscription-storefront/zeroCheckoutPayment': { hasZeroAttempt: () => oldCheckoutPending },
    './residencyLifecycleClient.ts': {},
    './residencyLifecycleAttempt.ts': {
      readResidencyLifecycleAttempt: () => attempt,
      newResidencyLifecycleKey: () => 'synthetic-operation-key',
      saveResidencyLifecycleAttempt() {},
      clearResidencyLifecycleAttempt: () => calls.push('clear attempt'),
    },
    './residencyLifecycleRoute.ts': route,
    './residencyLifecycleTransport.ts': { residencyLifecycleClient: {
      listUnresolvedDetailed: async () => { calls.push('GET owned orders'); return { ok: true, value: { orders: created ? ordersAfterCreate : order ? [order] : [], externalCheck: null } }; },
      readCatalog: async () => { calls.push('GET catalog'); return catalogUnavailable
        ? { ok: false, failure: { status: 503, code: 'RESIDENCY_PRODUCT_TERMS_MISMATCH' } }
        : { ok: true, value: { product: { priceMinor: 79000, termDays: 30, productId: 'residency-product' } } }; },
      readStatus: async () => { calls.push('GET status'); return { ok: true, value: status }; },
      getOrder: async id => {
        calls.push('GET order ' + id);
        return id === foreignOrderId
          ? { ok: false, failure: { status: 404, code: 'RESIDENCY_ORDER_NOT_FOUND' } }
          : { ok: true, value: order };
      },
      reconcile: async (id, args) => { calls.push(['reconcile', id, { idempotencyKey: args.idempotencyKey }]);
        assert.equal('eventId' in args, false);
        return reconcile(id, args); },
      createOrder: async args => { calls.push(['create', args]); created = true; return createOrder(args); },
    } },
    './useResidencyPilotAccess': { useResidencyPilotAccess: check => !check ? { state: 'checking' } : canCreate
      ? { state: 'open', canCreate: true } : { state: 'closed' } },
    './residencyLifecyclePurchase.ts': {
      describeActiveResidency: (snapshot) => snapshot?.state === 'ACTIVE' ? 'Резидентство активно' : null,
      formatResidencyDate: () => 'fixture', formatResidencyMoney: minor => `${minor / 100} ₽`,
      resolveResidencyLifecycleDecision: () => ({ kind: 'READY', mode: 'NEW' }),
    },
  }, { location: { search } });
  const tree = () => {
    h.startRender();
    const session = ResidencyLifecyclePurchasePage({ newSalesEnabled });
    return session.type(session.props);
  };
  return {
    calls, tree, render: () => renderToStaticMarkup(tree()),
    flush: async () => { h.flushEffects(); await new Promise(setImmediate); },
  };
}

test('paused sales show the closed message without waiting for a capability read', async () => {
  const f = lifecycleFixture({ canCreate: false });
  f.render(); await f.flush();
  assert.match(f.render(), /Новые заказы недоступны/);
  assert.doesNotMatch(f.render(), /Проверяем доступ к покупке/);
  assert.deepEqual(f.calls, ['GET owned orders', 'GET status']);
});

test('stopping sales still reads and renders an owned pending order and its valid payment link', async () => {
  const f = lifecycleFixture({ canCreate: false, order: { orderId: 'existing', state: 'PENDING_PAYMENT',
    payment: { status: 'PENDING', paymentUrl: 'https://bank.example/existing' }, recovery: { state: 'AWAITING_PAYMENT' } } });
  f.render(); await f.flush();
  const html = f.render();
  assert.deepEqual(f.calls, ['GET owned orders']);
  assert.match(html, /Проверить оплату/);
  assert.match(html, /https:\/\/bank\.example\/existing/);
  assert.doesNotMatch(html, /Стать резидентом|Начать новую покупку/);
});

test('a stopped checkout still shows an independently recoverable legacy purchase after a catalog refusal', async () => {
  const f = lifecycleFixture({ canCreate: false, oldCheckoutPending: true, catalogUnavailable: true });
  f.render(); await f.flush();
  const html = f.render();
  assert.deepEqual(f.calls, ['GET owned orders', 'GET status']);
  assert.match(html, /phCheckoutReturn=residency/);
  assert.doesNotMatch(html, /Стать резидентом|Открыть прежнее оформление/);
});

test('catalog terms refusal preserves active status and suppresses the stale offer price', async () => {
  const f = lifecycleFixture({ canCreate: true, newSalesEnabled: true, catalogUnavailable: true, status: { state: 'ACTIVE' } });
  f.render(); await f.flush();
  const html = f.render();
  assert.deepEqual(f.calls, ['GET owned orders', 'GET catalog', 'GET status']);
  assert.match(html, /Условия резидентства в системе оплаты отличаются/);
  assert.match(html, /Резидентство активно/);
  assert.doesNotMatch(html, /790|Стать резидентом/);
});

test('a create-time terms refusal recovers the owned order without resubmitting the stale offer', async () => {
  const existing = {
    orderId: 'existing', state: 'PENDING_PAYMENT',
    payment: { status: 'PENDING', paymentUrl: 'https://bank.example/existing' }, recovery: { state: 'AWAITING_PAYMENT' },
  };
  const f = lifecycleFixture({
    canCreate: true, newSalesEnabled: true, ordersAfterCreate: [existing],
    createOrder: async () => ({ ok: false, failure: { status: 503, code: 'RESIDENCY_PRODUCT_TERMS_MISMATCH' } }),
  });
  f.render(); await f.flush();
  assert.match(f.render(), /Стать резидентом · 790 ₽/);
  const cta = f.tree().props.children.props.children.flat(Infinity)
    .find(child => child?.type === Symbol.for('react.fragment') && child.props.children.some?.(node => node?.type === 'button'));
  cta.props.children.find(node => node?.type === 'button').props.onClick();
  await new Promise(setImmediate);
  const html = f.render();
  assert.equal(f.calls.filter(call => call[0] === 'create').length, 1);
  assert.equal(f.calls.at(-1), 'GET owned orders');
  assert.match(html, /https:\/\/bank\.example\/existing/);
  assert.doesNotMatch(html, /Стать резидентом/);
});

test('an owner return or reopen automatically reconciles known paid activation without treating it as a callback', async () => {
  const order = {
    orderId: 'existing', state: 'PAID_ACTIVATION_PENDING',
    payment: { status: 'PAID', paymentUrl: null }, recovery: { state: 'ACTIVATION_PENDING', required: true, retryable: true },
  };
  for (const search of ['?phResidencyLifecycleReturn=1', '?buyResidency=1']) {
    const f = lifecycleFixture({ search, order, reconcile: async () => ({ ok: true, value: { order: { ...order, state: 'ACTIVE' } } }) });
    f.render(); await f.flush();
    assert.deepEqual(f.calls, ['GET owned orders', 'GET order existing', ['reconcile', 'existing', { idempotencyKey: 'synthetic-operation-key' }]]);
    assert.match(f.render(), /резидентство активно/);
  }
});

test('bank return checks a pending order again after reload without a synthetic callback event ID', async () => {
  const order = {
    orderId: 'existing', state: 'PENDING_PAYMENT',
    payment: { status: 'PENDING' }, recovery: { state: 'AWAITING_CONFIRMATION', required: true, retryable: true },
  };
  const attempt = { orderId: order.orderId, reconcileKey: 'retained-attempt-key' };
  for (const state of ['PENDING_PAYMENT', 'ACTIVE']) {
    const f = lifecycleFixture({ search: '?phResidencyLifecycleReturn=1', order, attempt,
      reconcile: async () => ({ ok: true, value: { order: { ...order, state } } }),
    });
    f.render(); await f.flush();
    assert.deepEqual(f.calls.at(-1), ['reconcile', 'existing', { idempotencyKey: 'retained-attempt-key' }]);
    assert.equal(f.render().includes('резидентство активно'), state === 'ACTIVE');
  }
});

test('bank return leaves an ambiguous result for explicit recovery and never creates a new attempt', async () => {
  const f = lifecycleFixture({ search: '?phResidencyLifecycleReturn=1', order: {
    orderId: 'existing', state: 'PENDING_PAYMENT',
    payment: { status: 'UNKNOWN' }, recovery: { state: 'UNKNOWN_OUTCOME', required: true, retryable: true },
  } });
  f.render(); await f.flush();
  assert.deepEqual(f.calls, ['GET owned orders', 'GET order existing']);
  assert.match(f.render(), /результат оплаты неизвестен/);
});

test('bank return falls back from a stale order ID to the current owner order after 404', async () => {
  const order = {
    orderId: 'existing', state: 'PAID_ACTIVATION_PENDING',
    payment: { status: 'PAID' }, recovery: { state: 'ACTIVATION_PENDING', required: true, retryable: true },
  };
  const f = lifecycleFixture({
    search: '?phResidencyLifecycleReturn=1', order, foreignOrderId: 'stale',
    attempt: { orderId: 'stale', reconcileKey: 'stale-key' },
    reconcile: async () => ({ ok: true, value: { order: { ...order, state: 'ACTIVE' } } }),
  });
  f.render(); await f.flush();
  assert.deepEqual(f.calls, ['GET owned orders', 'GET order stale', 'GET order existing',
    ['reconcile', 'existing', { idempotencyKey: 'synthetic-operation-key' }]]);
  assert.match(f.render(), /резидентство активно/);
});

test('overdue payment links are hidden in owner recovery even if the provider returned a URL', async () => {
  const f = lifecycleFixture({ order: {
    orderId: 'existing', state: 'PENDING_PAYMENT',
    payment: { status: 'PENDING', overdue: true, paymentUrl: 'https://bank.example/expired' },
    recovery: { state: 'AWAITING_PAYMENT' },
  } });
  f.render(); await f.flush();
  assert.doesNotMatch(f.render(), /bank\.example/);
  assert.match(f.render(), /Проверить оплату/);
});

test('terminal checkout states identify the reason and do not expose a payment link', async () => {
  for (const [state, status, label] of [
    ['PAYMENT_FAILED', 'FAILED', /оплата не прошла/],
    ['CANCELLED', 'NONE', /заказ отменён/],
    ['EXPIRED', 'PENDING', /срок оплаты истёк/],
  ]) {
    const f = lifecycleFixture({ order: {
      orderId: 'existing', state, terminal: true,
      payment: { status, paymentUrl: 'https://bank.example/old' },
      recovery: { state: 'TERMINAL', retryable: false },
    } });
    f.render(); await f.flush();
    assert.match(f.render(), label);
    assert.doesNotMatch(f.render(), /bank\.example/);
  }
});
