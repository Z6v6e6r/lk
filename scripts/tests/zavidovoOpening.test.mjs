import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { zavidovoCheckout } from '../../src/utils/zavidovoCheckout.ts';

const memory = new Map();
Object.defineProperty(globalThis, 'localStorage', { value: {
  getItem: k => memory.get(k) ?? null, setItem: (k, v) => memory.set(k, v),
}, configurable: true });
const busy = new Set();
Object.defineProperty(navigator, 'locks', { value: {
  async request(key, options, fn) {
    assert.equal(options.ifAvailable, true);
    if (busy.has(key)) return fn(null);
    busy.add(key);
    try { return await fn({}); } finally { busy.delete(key); }
  },
}, configurable: true });
const page = (...content) => ({ status: 200, data: { content, number: 0, last: true, totalElements: content.length } });

import * as policy from '../../src/utils/zavidovoBooking.ts';
import { zavidovoSplitError, zavidovoMatchesExercise } from '../lib/zavidovoPolicy.mjs';
import { composeZavidovo } from '../compose_zavidovo_opening.mjs';
import { matchesLk1Catalog, gameCreateServiceTable } from '../lib/gameCreatePreparationSource.mjs';

const studioId = '35a83a42-cf68-4c1c-ba1a-7fb5f1c744e9';
const masterServiceId = '26c3e2b0-0269-4404-9a42-037d5d218a2b';
const rooms = ['82bae79d-8df6-4690-a8af-41264f0b7117', 'fd26d911-f11b-42dc-8704-3afe603bc48f',
  '2da33138-e1a0-4dee-b3ae-1fc174a69ff4', '3b701f77-7c04-405f-b583-bbf9aae76609',
  '1779c4a4-fd48-477f-bd2d-25706611172e', '7240febc-d242-4735-b90c-8c8770d842fc'];
const base = { studioId, masterServiceId, roomId: rooms[0], subServiceIds: [policy.zavidovoCourt(rooms[0])],
  date: '2026-12-25', fromTime: '23:00', toTime: '00:00', durationMinutes: 60, action: 'create',
  shareCount: 4, maxClientsCount: 4, vivaDirectionId: 4588, vivaExerciseTypeId: 1613,
  paymentMode: 'one_time', totalAmount: 1000, shareAmount: 250, exactCourtPriceVerified: true };

test('catalog binds only the two hourly selectors, keeping the eight private pairs unchanged', () => {
  const source = readFileSync('scripts/nodered_onboarding_nodes/fn_onboarding_stations.js', 'utf8');
  const { payload } = new Function('msg', source)({});
  const active = payload.stations.filter(x => x.isActive);
  const catalog = Object.fromEntries(active.map(x => [x.id, x]));
  assert.equal(matchesLk1Catalog(catalog), true);
  assert.equal(active.length, 9);
  assert.equal(Object.keys(gameCreateServiceTable).length, 8);
  assert.equal(gameCreateServiceTable[studioId], undefined);
  const station = catalog[studioId];
  assert.deepEqual([station.name, station.panoramicCourtsCount, station.singleCourtsCount], ['Завидово', 5, 1]);
  station.subServiceIds.reverse();
  assert.equal(matchesLk1Catalog(catalog), false);
  assert.throws(() => composeZavidovo([]), /Unreviewed/);
});

test('all six courts, Moscow service dates, exact closing and consecutive half hours', () => {
  for (const [i, roomId] of rooms.entries()) {
    const shareCount = i === 5 ? 2 : 4;
    for (let day = 20; day <= 25; day++) {
      for (const [fromTime, durationMinutes] of [['23:30', 30], ['23:00', 60], ['22:30', 90], ['22:00', 120]]) {
        const totalAmount = durationMinutes / 60 * 1000;
        const ctx = { ...base, roomId, shareCount, maxClientsCount: shareCount, totalAmount,
          fromTime, durationMinutes, date: '2026-12-' + day, shareAmount: totalAmount / shareCount,
          subServiceIds: [policy.zavidovoCourt(roomId)] };
        assert.equal(zavidovoSplitError(ctx, true), null);
        assert.equal(zavidovoSplitError({ ...ctx, paymentMode: 'subscription' }, true), 'ZAVIDOVO_ONE_TIME_ONLY');
      }
    }
  }
  for (const date of ['2026-12-19', '2026-12-32', null]) {
    assert.equal(zavidovoSplitError({ ...base, date }, false), 'ZAVIDOVO_CLOSED');
  }
  for (const change of [{ date: '2026-12-26' }, { studioId: 'other', roomId: 'other', masterServiceId: 'other' }]) {
    assert.equal(zavidovoSplitError({ ...base, paymentMode: 'subscription', ...change }, true), null);
  }
  for (const change of [{ studioId: 'other' }, { roomId: 'unknown' }, { subServiceIds: [] }, { roomId: rooms[5] },
    { fromTime: '23:01' }, { toTime: '00:30' }, { totalAmount: 6000 }, { shareAmount: 175 },
    { paymentMode: 'subscription' }, { transactionPaymentMethod: 'subscription' }, { pricingPolicy: {} },
    { clientSubscriptionId: 'demo' }, { exactCourtPriceVerified: false }, { maxClientsCount: 1 }, { vivaDirectionId: 0 }]) {
    assert.ok(zavidovoSplitError({ ...base, ...change }, true));
  }
});

test('joining an invitation binds real exercise identity and both Moscow endpoints', () => {
  const ctx = { ...base, exerciseId: 'example', action: 'join' };
  const ex = { id: ctx.exerciseId, studioId, roomId: ctx.roomId, timeFrom: '2026-12-25T20:00:00Z', timeTo: '2026-12-25T21:00:00Z' };
  assert.ok(zavidovoMatchesExercise(ctx, ex));
  for (const change of [{ roomId: rooms[1] }, { timeTo: '2026-12-25T22:00:00Z' }, { id: 'foreign' }]) {
    assert.ok(!zavidovoMatchesExercise(ctx, { ...ex, ...change }));
  }
});

// Execute actual LK API functions with an in-memory provider. No HTTP or booking writes.
const api = ts.createSourceFile('apiClient.ts', readFileSync('src/utils/apiClient.ts', 'utf8'), ts.ScriptTarget.Latest, true);
function client(name, deps) {
  const source = api.statements.find(s => ts.isFunctionDeclaration(s) && s.name?.text === name).getText(api);
  const js = ts.transpileModule(source.replace('export ', ''), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function(...Object.keys(deps), js + ';return ' + name)(...Object.values(deps));
}
test('whole court refuses stale price, codes, additional discounts and unexpected settlement', async () => {
  const id = base.subServiceIds[0];
  let quote = { from: 6000 }, discounts = [], toPay = 1000, writes = 0;
  const deps = { ...policy, zavidovoCheckout, readAuthToken: () => 'synthetic', ENABLE_MASTER_SERVICE_AUTO_DISCOVERY: false, TENANT_KEY: 'test', API_BASE: 'https://test.invalid',
    GAME_BOOKING_UTC_OFFSET: '+03:00', moscowBookingEndIso: () => '2026-12-26T00:00:00+03:00', uniqueIds: a => a,
    masterServiceStudioPreferredSubServiceCache: new Map(), masterServiceStudioSubServicesCache: new Map(),
    bootstrapMasterService: async () => {}, isRecord: x => !!x && typeof x === 'object',
    extractPriceAmountForSubServices: data => data[id]?.from, extractPriceAmount: () => null,
    extractOneTimeCandidates: () => [], selectOneTimeIdsForPay: () => [], extractPaymentUrl: () => 'https://test.invalid',
    extractBookingIdsFromPaymentPayload: () => [], extractExerciseIdFromPaymentPayload: () => null,
    pickNumeric: data => data.toPay, pickString: () => 'synthetic',
    request: async (url, init) => {
      if (url.includes('/bookings?')) return page();
      if (init.method === 'POST') {
        assert.match(url, /\/pay$/);
        assert.equal(init.retries, 0);
        assert.ok(!JSON.parse(init.body).promoCode);
        writes++;
        return { status: 200, data: { ...(toPay == null ? {} : { toPay }), transactionId: 'example',
          bookingIds: ['booking'], exerciseId: 'exercise', paymentUrl: 'https://pay.vivacrm.ru/example' } };
      }
      return { status: 200, data: url.includes('/price?') ? { [id]: quote } : discounts };
    } };
  deps.apiFetchMasterServicePrice = client('apiFetchMasterServicePrice', deps);
  const pay = client('apiPayMasterService', deps);
  const args = { ...base, openingSelection: { signal: new AbortController().signal, available: async () => true }, clientId: 'synthetic', baseRedirectUrl: 'https://test.invalid' };
  assert.equal((await pay(args)).status, 409);
  quote = { from: 1000, to: 2000 };
  assert.equal((await pay(args)).status, 409);
  quote = { from: 1000 };
  assert.equal((await pay({ ...args, promoCode: 'test' })).status, 409);
  assert.equal((await pay({ ...args, date: '2026-12-19' })).status, 409);
  for (discounts of [null, { unknown: true }, [{ discount: 1 }], { [id]: { discountAmount: 300 } }]) {
    assert.equal((await pay(args)).status, 409);
  }
  assert.equal(writes, 0);
  discounts = [];
  assert.equal((await pay(args)).data.toPay, 1000);
  memory.clear();
  toPay = 0;
  assert.equal((await pay(args)).status, 409);
  memory.clear();
  toPay = null;
  const pending = await pay(args);
  assert.equal(pending.data.toPay, 1000);
  assert.notEqual(pending.data.paid, true);
  assert.equal(writes, 3);
});

const snapshot = process.env.ZAVIDOVO_FLOW;
test('private rehearsal: only five function bodies change, no side effects or fallback', { skip: !snapshot }, () => {
  const original = JSON.parse(readFileSync(snapshot));
  const result = composeZavidovo(original);
  const changed = result.filter((node, i) => original[i] !== node);
  assert.equal(changed.length, 5);
  const handlers = {};
  for (const node of changed) {
    const previous = original.find(n => n.id === node.id);
    assert.deepEqual({ ...node, func: null }, { ...previous, func: null });
    handlers[node.id] = new Function('msg', 'global', 'env', 'node', node.func);
  }
  const run = (id, msg) => handlers[id](msg, new Map(), new Map(), { log() {}, warn() {} });
  const split = (ctx, payload) => run('8f7bd5b482fe9763', { statusCode: 200, _splitCtx: ctx, payload });
  for (const [price, allowed] of [[1000, true], [6000, false], [0, false]]) {
    const ctx = { ...base, step: 'ordinary_exact_price', token: 'synthetic', exactCourtPriceVerified: false };
    const output = split(ctx, { [base.subServiceIds[0]]: { from: price, to: null } });
    if (allowed) {
      assert.equal(output[0]?.method, 'POST');
      assert.equal(output[0]?._splitCtx.shareAmount, 250);
      assert.ok(output[0].url.endsWith('/timeslots'));
      const slot = { studioId, roomId: rooms[0], subServiceId: base.subServiceIds[0],
        timeFrom: '2026-12-25T23:00:00+03:00', availableDuration: 'PT1H' };
      const check = (day, change) => split({ ...output[0]._splitCtx, date: day },
        { byTrainer: { NO_TRAINER: { slots: [[{ ...slot, ...change }]] } } });
      for (const day of [20, 21, 22, 23, 24]) assert.equal(check('2026-12-' + day, {})[1]?.statusCode, 409);
      for (const delta of [{ roomId: rooms[1] }, { timeFrom: null }, { availableDuration: 'PT30M' },
        { studioId: 'other' }, { date: '2026-12-20' }]) assert.equal(check(base.date, delta)[1]?.statusCode, 409);
      const ready = check(base.date, {});
      assert.ok(ready[0]?.url.endsWith('/exercises'));
      assert.equal(ready[0].method, 'POST');
    } else assert.equal(output[1]?.statusCode, 409);
  }
  for (const change of [{ paymentMode: 'subscription' }, { transactionPaymentMethod: 'SUBSCRIPTION' },
    { date: '2026-12-19' }, { pricingPolicy: {} }]) {
    const blocked = split({ ...base, step: 'verify_room_studio', ...change }, { id: rooms[0] });
    assert.equal(blocked[1]?.statusCode, 409);
    assert.ok(!blocked[0]);
  }
  const join = { ...base, action: 'join', step: 'zavidovo_join_exercise', exerciseId: 'example' };
  for (const step of ['zavidovo_available', 'zavidovo_join_exercise']) {
    for (const statusCode of [401, 503]) {
      const failure = run('8f7bd5b482fe9763', { statusCode, _splitCtx: { ...base, step }, payload: { reason: 'internal-only' } });
      assert.equal(failure[1].statusCode, 409);
      assert.ok(!failure[0] && !JSON.stringify(failure[1].payload).includes('internal-only'));
    }
  }
  const invalid = split(join, { id: 'foreign' });
  assert.equal(invalid[1]?.statusCode, 409);
  const exercise = { id: 'example', studio: { id: studioId }, room: { id: rooms[0] },
    direction: { id: 4588 }, type: { id: 1613 }, timeFrom: '2026-12-25T20:00:00Z', timeTo: '2026-12-25T21:00:00Z' };
  const gateway = { step: 'exercise', caller: 'split', action: 'book', managedAction: 'JOIN_GAME',
    actorClientId: 'demo', clientSubscriptionId: 'demo-plan', operationId: 'demo-operation', exerciseId: exercise.id };
  const resultPorts = run('lk_subscription_booking_router_20260804', {
    statusCode: 200, payload: exercise, _subscriptionBooking: gateway,
  });
  assert.ok(resultPorts.some(m => m?.statusCode === 409 && JSON.stringify(m.payload).includes('ZAVIDOVO_ONE_TIME_ONLY')));
  assert.ok(!resultPorts.some(m => m?.method));
  const preview = { step: 'profile', target: { stationId: studioId, roomId: rooms[0], startsAt: '2026-12-25T23:00:00+03:00' } };
  run('lk_subscription_price_preview_20260908_router', { statusCode: 200, payload: { id: studioId }, _subscriptionPricePreview: preview });
  assert.equal(preview.error, 'ZAVIDOVO_ONE_TIME_ONLY');
});

const link = 'https://pay.vivacrm.ru/example';
const from = '2026-12-20T15:00:00+03:00', to = '2026-12-20T16:00:00+03:00';
const echo = { paymentUrl: link, bookingId: 'booking', exerciseId: 'exercise', transactionId: 'tx', toPay: 100000 };
const reservation = { id: 'booking', isCancelled: false, cost: 100000,
  exercise: { id: 'exercise', studio: { id: studioId }, room: { id: rooms[0] }, timeFrom: from, timeTo: to },
  transactionStatus: { transactionId: 'tx', transactionStatus: 'WAITING', cardPaymentStatus: { status: 'NEW', paymentUrl: link } } };
function scenario() {
  memory.clear();
  const state = { posts: 0, reads: 0 };
  const input = { studioId, roomId: rooms[0], clientId: 'fixture-viewer', from, to, rubles: 1000,
    current: () => true, available: async () => true,
    bookings: async () => { state.reads++; return state.posts ? page(reservation) : page(); },
    submit: async () => { state.posts++; return { data: echo, status: 200 }; } };
  return { input, state, pay: changes => zavidovoCheckout({ ...input, ...changes }) };
}
test('one POST across parallel tabs, retry and refresh, original booking and amount only', async () => {
  const { pay, state } = scenario();
  let release, entered;
  const held = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  const first = pay({ submit: async () => { state.posts++; entered(); await held; return { status: 200, data: echo }; } });
  await started;
  const second = await pay();
  release();
  assert.equal(second.status, 409);
  assert.equal((await first).data.paymentUrl, link);
  assert.equal(state.posts, 1);
  const next = await pay({ available: async () => assert.fail('occupied slot') });
  assert.equal(next.data.resumedOpening, true);
  assert.deepEqual(next.data.bookingIds, ['booking']);
  assert.equal(next.data.toPay, 1000);
  assert.equal(next.data.paid, null);
  assert.equal(state.posts, 1);
  assert.doesNotMatch(JSON.stringify([...memory]), /fixture-viewer|vivacrm|booking|example/);
});
test('lost POST reply, nested links and partial responses reconcile to a single original booking', async () => {
  for (const data of [null, link, { cardPaymentInfo: { paymentUrl: link } }, { bookingId: 'booking' }]) {
    const { state, pay } = scenario();
    const r = await pay({ submit: async () => { state.posts++; if (!data) throw Error(); return { data }; } });
    assert.equal(r.data?.paymentUrl, link);
    assert.equal(r.data.transactionId, 'tx');
    assert.equal(state.posts, 1);
    assert.equal(state.reads, 2);
  }
});
test('no automatic retry when the write is ambiguous even after reload or change of court', async () => {
  const { state, pay } = scenario();
  const options = { bookings: async () => page(), submit: async () => { state.posts++; throw Error(); } };
  assert.equal((await pay(options)).status, 409);
  for (const roomId of rooms) assert.equal((await pay({ ...options, roomId })).status, 409);
  assert.equal(state.posts, 1);
});
test('refuse incomplete reads, other courts, mismatched amounts, paid or expired and multiple matches', async () => {
  const { pay, state } = scenario();
  const t = reservation.transactionStatus;
  for (const result of [{ error: {} }, { data: { ...page().data, last: false } }, page(reservation, reservation),
    page({ ...reservation, cost: 1 }), page({ ...reservation, cost: null }),
    page({ ...reservation, transactionStatus: { ...t, paymentDueDate: '2020-01-01T00:00:00Z' } }), page({ ...reservation, exercise: { ...reservation.exercise, room: { id: rooms[1] } } }),
    page({ ...reservation, transactionStatus: { ...t, transactionStatus: 'PAID' } }),
    page({ ...reservation, transactionStatus: { ...t, cardPaymentStatus: { ...t.cardPaymentStatus, status: 'REJECTED' } } })]) {
    assert.equal((await pay({ bookings: async () => result })).status, 409);
  }
  assert.equal((await pay({ current: () => false })).status, 409);
  assert.equal((await pay({ available: async () => false })).status, 409);
  assert.equal(state.posts, 0);
});
test('no redirect for inconsistent evidence, stale identity, expired or untrusted links', async () => {
  for (const change of [{ toPay: 999 }, { amount: 0 }, { paymentUrl: 'https://pay.vivacrm.ru.evil.invalid/x' },
    { paymentUrl: 'https://other' + '@pay.vivacrm.ru/x' }, { paymentUrl: 'https://pay.vivacrm.ru/' },
    { status: 'PAID' }, { currency: 'EUR' }, { bookingIds: ['other'] }, { paymentDueDate: '2020-01-01' },
    { exerciseId: undefined, transactionId: 'other' }]) {
    const { pay, state } = scenario();
    assert.equal((await pay({ submit: async () => { state.posts++; return { status: 200, data: { ...echo, ...change } }; } })).status, 409);
  }
  const { pay, state } = scenario();
  assert.equal((await pay({ current: () => !state.posts })).status, 409);
  assert.equal(state.posts, 1);
});

test('a legacy reservation without its original callback draft never authorizes a redirect', () => {
  const source = ts.createSourceFile('paymentSync.ts', readFileSync('src/utils/paymentSync.ts', 'utf8'), ts.ScriptTarget.Latest, true);
  const fn = source.statements.find(s => ts.isFunctionDeclaration(s) && s.name?.text === 'findOpeningPaymentDraft');
  const code = ts.transpileModule(fn.getText(source).replace('export ', ''), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const store = {};
  const find = new Function('readDraftStore', code + ';return findOpeningPaymentDraft')(() => store);
  const args = ['viewer', 'booking', 'exercise', link, 1000];
  assert.equal(find(...args), null);
  store.original = { paymentRef: 'original', bookingIds: ['booking'], payload: {
    paymentRef: 'original', organizer: { id: 'viewer' }, booking: { exerciseId: 'exercise' },
    payment: { paymentRef: 'original', paid: false, amount: 1000, paymentUrl: link },
  } };
  assert.equal(find(...args), 'original');
  for (let i = 0; i < args.length; i++) assert.equal(find(...args.map((x, j) => i === j ? 'other' : x)), null);
  const ui = readFileSync('src/components/games/GamesPage.tsx', 'utf8');
  const resume = ui.slice(ui.indexOf('if (paymentResult.data?.resumedOpening'), ui.indexOf('if (paymentResult.data?.toPay', ui.indexOf('if (paymentResult.data?.resumedOpening')));
  assert.match(resume, /if \(!original[\s\S]*return;[\s\S]*enqueuePendingPaymentSync\(original[\s\S]*navigateToExternalUrl/);
});

test('partial provider reply and null cost yield a candidate only for server-verified drafts', async () => {
  const { pay, state } = scenario();
  const result = await pay({ verifiedDraftRequired: true,
    bookings: async () => ++state.reads < 5 ? page() : page({ ...reservation, cost: null }),
    submit: async () => { state.posts++; return { status: 200, data: { cardPaymentInfo: { paymentUrl: link } } }; },
  });
  assert.equal(result.data?.paymentUrl, link);
  assert.equal(result.data.transactionId, 'tx');
  assert.equal(result.data.paid, null);
  assert.equal(state.posts, 1);
});

test('late reservation becomes visible after 33s without another submit', async () => {
  const { pay, state } = scenario();
  const original = globalThis.setTimeout;
  let elapsed = 0;
  try {
    globalThis.setTimeout = (resolve, delay) => { elapsed += delay; resolve(); };
    const result = await pay({ verifiedDraftRequired: true,
      bookings: async () => elapsed < 33000 ? page() : page({ ...reservation, cost: null }),
      submit: async () => { state.posts++; throw Error('lost'); },
    });
    assert.equal(result.data?.paymentUrl, link);
    assert.ok(elapsed >= 33000 && elapsed <= 42000);
    assert.equal(state.posts, 1);
  } finally { globalThis.setTimeout = original; }
});
