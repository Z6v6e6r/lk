import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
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
  const deps = { ...policy, ENABLE_MASTER_SERVICE_AUTO_DISCOVERY: false, TENANT_KEY: 'test', API_BASE: 'https://test.invalid',
    GAME_BOOKING_UTC_OFFSET: '+03:00', moscowBookingEndIso: () => '2026-12-26T00:00:00+03:00', uniqueIds: a => a,
    masterServiceStudioPreferredSubServiceCache: new Map(), masterServiceStudioSubServicesCache: new Map(),
    bootstrapMasterService: async () => {}, isRecord: x => !!x && typeof x === 'object',
    extractPriceAmountForSubServices: data => data[id]?.from, extractPriceAmount: () => null,
    extractOneTimeCandidates: () => [], selectOneTimeIdsForPay: () => [], extractPaymentUrl: () => 'https://test.invalid',
    extractBookingIdsFromPaymentPayload: () => [], extractExerciseIdFromPaymentPayload: () => null,
    pickNumeric: data => data.toPay, pickString: () => 'synthetic',
    request: async (url, init) => {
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
  const args = { ...base, clientId: 'synthetic', baseRedirectUrl: 'https://test.invalid' };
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
  toPay = 0;
  assert.equal((await pay(args)).status, 409);
  toPay = null;
  const pending = await pay(args);
  assert.equal(pending.data.toPay, 1000);
  assert.notEqual(pending.data.paid, true);
  assert.equal(writes, 3);
  assert.ok(!policy.zavidovoCheckoutMatches({ paymentUrl: 'https://pay.vivacrm.ru/' }, 1000));
  assert.ok(!policy.zavidovoCheckoutMatches({ paymentUrl: 'https://test.invalid/', amount: 1000 }, 1000));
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
