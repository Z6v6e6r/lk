import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { build } from 'esbuild';

const bundle = await build({
  entryPoints: ['src/components/games/useSubscriptionPricePreview.ts'], bundle: true,
  write: false, format: 'cjs', platform: 'node', external: ['react'], logLevel: 'silent',
  plugins: [{ name: 'synthetic-preview-api', setup(builder) {
    builder.onResolve({ filter: /utils\/apiClient$/ }, () => ({ path: 'preview-api', namespace: 'fixture' }));
    builder.onResolve({ filter: /utils\/analytics$/ }, () => ({ path: 'analytics', namespace: 'diagnostic-fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'diagnostic-fixture' }, () => ({ contents: 'export const trackClientError = (...args) => globalThis.diagnosticEvents.push(args);' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents:
      'export const apiFetchSubscriptionPricePreview = (...args) => globalThis.requestPreview(...args);' }));
  } }],
});
const target = { targetKind: 'NEW_GAME', slotId: 'slot-a', stationId: 'station-a', roomId: 'room-a',
  masterServiceId: 'service-a', subServiceIds: ['sub-a'], startsAt: '2030-01-01T07:00:00+03:00', durationMinutes: 60, shareCount: 4 };
const key = value => value.targetKind === 'EXISTING_GAME' ? JSON.stringify([value.targetKind,value.gameId,value.startsAt,value.durationMinutes]) : JSON.stringify([value.slotId, value.stationId, value.roomId, value.masterServiceId,
  [...value.subServiceIds].sort(), value.startsAt, value.durationMinutes, value.shareCount]);
const tick = () => new Promise(resolve => setImmediate(resolve));

function harness(sessionCurrent = () => true) {
  let now = Date.parse('2030-01-01T00:00:00Z');
  const startedAt = now;
  let wallClockOffsetMs = 0, monotonicOffsetMs = 0;
  let cursor = 0, dirty = false, timerId = 0;
  let effects = [];
  const hooks = [], timers = new Map(), requests = [];
  const same = (a, b) => a && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
  const diagnosticEvents = [];
  const React = {
    useRef(initial) { const index = cursor++; if (!hooks[index]) hooks[index] = { current: initial }; return hooks[index]; },
    useState(initial) {
      const index = cursor++;
      if (!hooks[index]) hooks[index] = { value: initial };
      return [hooks[index].value, value => {
        hooks[index].value = typeof value === 'function' ? value(hooks[index].value) : value;
        dirty = true;
      }];
    },
    useMemo(factory, deps) {
      const index = cursor++;
      if (!same(hooks[index]?.deps, deps)) hooks[index] = { deps, value: factory() };
      return hooks[index].value;
    },
    useEffect(callback, deps) {
      const index = cursor++;
      if (same(hooks[index]?.deps, deps)) return;
      effects.push(() => { hooks[index]?.cleanup?.(); hooks[index] = { deps, cleanup: callback() }; });
    },
  };
  const context = vm.createContext({ module: { exports: {} }, exports: {},
    require: name => { assert.equal(name, 'react'); return React; }, AbortController,
    Date: class extends Date { static now() { return now + wallClockOffsetMs; } },
    performance: { now: () => now - startedAt + monotonicOffsetMs },
    setTimeout: (callback, delay) => { timers.set(++timerId, { at: now + delay, callback }); return timerId; },
    clearTimeout: id => timers.delete(id), diagnosticEvents,
    requestPreview: (selection, ids, signal) => new Promise((resolve, reject) => {
      requests.push({ selection, ids, signal, resolve, reject });
      signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    }),
  });
  vm.runInContext(bundle.outputFiles[0].text, context);
  const hook = context.module.exports.useSubscriptionPricePreview;
  const h = { props: { sessionCurrent, target, subscriptionIds: ['subscription-a', 'subscription-b'], actorId: 'actor-a', enabled: true, availabilityLoading: false },
    requests, diagnosticEvents, result: null,
    render() {
      do {
        cursor = 0; dirty = false; effects = [];
        h.result = hook(h.props);
        effects.forEach(effect => effect());
      } while (dirty);
      return h.result;
    },
    async advance(ms) {
      const end = now + ms;
      while (true) {
        const next = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        now = next[1].at; timers.delete(next[0]); next[1].callback(); await tick(); h.render();
      }
      now = end; await tick(); h.render();
    },
    setDeviceClockOffset(ms) { wallClockOffsetMs = ms; },
    setMonotonicOffset(ms) { monotonicOffsetMs = ms; },
    async resolve(index = requests.length - 1, change = {}, envelope = { serverTimeMs: now }) {
      const request = requests[index];
      request.resolve({ error: null, data: { quotes: request.ids.map((subscriptionId, i) => ({
        subscriptionId, selectionKey: key(request.selection), status: 'AVAILABLE', basePriceMinor: 75000,
        amountMinor: i ? 25000 : 0, freeMinutes: 60, paidMinutes: 0, reasonCode: 'ALLOWED',
        evaluatedAt: now, expiresAt: now + 30000, ...change,
      })), ...envelope } });
      await tick(); h.render();
    },
    unmount() { hooks.forEach(value => value.cleanup?.()); },
  };
  h.render(); return h;
}

test('received prices survive TTL and unrelated renders without automatic reads', async () => {
  const h = harness(); await h.advance(300); await h.resolve();
  assert.equal(h.result.state, 'available'); assert.equal(h.result.bySubscriptionId['subscription-b'].amountMinor, 25000);
  await h.advance(5 * 60_000);
  h.props = { ...h.props, subscriptionIds: ['subscription-b', 'subscription-a'] }; h.render();
  assert.equal(h.result.state, 'available'); assert.equal(h.result.bySubscriptionId['subscription-b'].amountMinor, 25000);
  assert.equal(h.requests.length, 1);
});

test('new-game and join prices use server time despite device clocks being ahead or behind', async () => {
  for (const selection of [target, { targetKind: 'EXISTING_GAME', gameId: 'fixture-game', startsAt: target.startsAt, durationMinutes: 60 }]) {
    for (const offset of [132000, -132000, 86400000, -86400000]) {
      const h = harness(); h.setDeviceClockOffset(offset);
      h.props = { ...h.props, target: selection }; h.render();
      await h.advance(300); await h.resolve();
      assert.equal(h.result.state, 'available');
      assert.equal(h.result.bySubscriptionId['subscription-b'].amountMinor, 25000);
    }
  }
});

test('changing the device wall clock during a request cannot invalidate fresh server prices', async () => {
  const h = harness(); await h.advance(300);
  h.setDeviceClockOffset(86400000); await h.advance(1000); await h.resolve();
  assert.equal(h.result.state, 'available');
  h.setDeviceClockOffset(-86400000); h.render();
  assert.equal(h.result.state, 'available'); assert.equal(h.requests.length, 1);
});

test('missing or invalid server time never enables a subscription option', async () => {
  for (const serverTimeMs of [undefined, null, '1893456000000', NaN, Infinity, -1, 0, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    const h = harness(); await h.advance(300); await h.resolve(0, {}, { serverTimeMs });
    assert.equal(h.result.state, 'unavailable'); assert.equal(h.result.amountMinor, null);
  }
  const h = harness(); await h.advance(300); await h.resolve(0, {}, {});
  assert.equal(h.result.state, 'unavailable');
});

test('invalid elapsed time and an overflowing server-time estimate fail closed', async () => {
  for (const offset of [-1, NaN, Infinity]) {
    const h = harness(); await h.advance(300); h.setMonotonicOffset(offset); await h.resolve();
    assert.equal(h.result.state, 'unavailable');
  }
  const h = harness(); await h.advance(300); await h.advance(1000);
  await h.resolve(0, {}, { serverTimeMs: Number.MAX_SAFE_INTEGER });
  assert.equal(h.result.state, 'unavailable');
});

test('request duration conservatively expires slow responses without relaxing future-timestamp checks', async () => {
  const serverNow = Date.parse('2030-01-01T00:00:00Z') + 20300;
  for (const quote of [
    { evaluatedAt: serverNow, expiresAt: serverNow + 15000 },
    { evaluatedAt: serverNow - 30000, expiresAt: serverNow },
    { evaluatedAt: serverNow + 6000, expiresAt: serverNow + 36000 },
  ]) {
    const h = harness(); await h.advance(300); await h.advance(20000); await h.resolve(0, quote);
    assert.equal(h.result.state, 'unavailable');
  }
});

test('already expired or malformed responses are not retained as valid prices', async () => {
  for (const change of [{ expiresAt: 1 }, { amountMinor: -1 }, { selectionKey: 'foreign' }]) {
    const h = harness(); await h.advance(300); await h.resolve(0, change);
    assert.equal(h.result.state, 'unavailable'); await h.advance(60000); assert.equal(h.result.amountMinor, null);
  }
});

test('target, actor and subscription-list changes immediately invalidate the displayed snapshot', async () => {
  for (const change of [{ target: { ...target, roomId: 'room-b' } }, { actorId: 'actor-b' }, { subscriptionIds: ['subscription-c'] }]) {
    const h = harness(); await h.advance(300); await h.resolve();
    h.props = { ...h.props, ...change }; h.render();
    assert.equal(h.result.state, 'checking'); assert.equal(h.result.amountMinor, null);
    await h.advance(300); assert.equal(h.requests.length, 2); await h.resolve(); assert.equal(h.result.state, 'available');
  }
});

test('late old response cannot replace the current target and closing cancels requests', async () => {
  const h = harness(); await h.advance(300);
  h.props = { ...h.props, target: { ...target, roomId: 'room-b' } }; h.render();
  assert.equal(h.requests[0].signal.aborted, true);
  await h.resolve(0); assert.equal(h.result.amountMinor, null);
  await h.advance(300); h.unmount(); assert.equal(h.requests[1].signal.aborted, true); await tick();
});

test('timeout and explicit retry remain bounded, without background polling', async () => {
  const h = harness(); await h.advance(30000); assert.equal(h.result.state, 'unavailable');
  await h.advance(60000); assert.equal(h.requests.length, 1);
  h.result.refresh(); h.render(); await h.advance(300); assert.equal(h.requests.length, 2);
  await h.resolve(); assert.equal(h.result.state, 'available');
});

test('join quotes invalidate on game, date, account and options changes and ignore cancelled response',async()=>{
  const h=harness();h.props={...h.props,target:{targetKind:'EXISTING_GAME',gameId:'pay_a',startsAt:target.startsAt,durationMinutes:60}};h.render();
  await h.advance(300);await h.resolve();assert.equal(h.result.state,'available');
  h.props={...h.props,target:{...h.props.target,gameId:'pay_b'}};h.render();assert.equal(h.result.state,'checking');
  await h.advance(300);h.props={...h.props,actorId:'actor-b',availabilityLoading:true};h.render();
  assert.equal(h.requests.at(-1).signal.aborted,true);await h.resolve();assert.equal(h.result.amountMinor,null);
  await h.advance(1000);assert.equal(h.requests.length,2);
  h.props={...h.props,availabilityLoading:false,subscriptionIds:['subscription-new']};h.render();
  await h.advance(300);await h.resolve();assert.equal(h.result.state,'available');assert.deepEqual(Object.keys(h.result.bySubscriptionId),['subscription-new']);
});

 test('abort diagnostics distinguish deadline from scope disposal without claiming user cancellation', async () => {
  const h = harness(); h.render(); await h.advance(301); h.props = { ...h.props, enabled: false }; h.render();
  assert(h.diagnosticEvents.some(event => event[2].abortCause === 'scope_disposed'));
  const timeout = harness(); timeout.render(); await timeout.advance(30001);
  assert.equal(timeout.requests[0].signal.reason, 'deadline');
});

test('JOIN starts immediately while CREATE keeps the slot selection debounce', async () => {
  const h = harness();
  await h.advance(299);
  assert.equal(h.requests.length, 0);
  h.props = { ...h.props, target: { targetKind: 'EXISTING_GAME', gameId: 'existing',
    startsAt: target.startsAt, durationMinutes: 60 } };
  h.render();
  await h.advance(0);
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].selection.targetKind, 'EXISTING_GAME');
  h.unmount();
});

test('only an exact game conflict disables a new join, through refresh until verified recovery', async () => {
  for (const code of ['PRICE_PREVIEW_GAME_CHANGED', 'PRICE_PREVIEW_GAME_CANCELLED']) {
    const h = harness();
    h.props.target = { targetKind: 'EXISTING_GAME', gameId: 'fixture-game', startsAt: target.startsAt, durationMinutes: 60 };
    h.render(); await h.advance(1);
    const reject = async (status, errorCode) => {
      h.requests.at(-1).resolve({ status, error: { raw: { error: { code: errorCode } } } });
      await tick(); h.render();
    };
    await reject(409, code);
    assert.match(h.result.gameConflict, code.endsWith('CANCELLED') ? /отменена/ : /изменились/);
    assert.equal(h.result.state, 'unavailable');
    h.result.refresh(); h.render(); await h.advance(1);
    assert.ok(h.result.gameConflict);
    await reject(503, 'PRICE_PREVIEW_GAME_UNRESOLVED');
    assert.ok(h.result.gameConflict);
    h.result.refresh(); h.render(); await h.advance(1); await h.resolve();
    assert.equal(h.result.gameConflict, null);
    h.result.refresh(); h.render(); await h.advance(1); await reject(409, code);
    h.props.actorId = 'other'; h.render();
    assert.equal(h.result.gameConflict, null);
    h.props.actorId = 'actor-a'; h.props.target = { ...h.props.target, gameId: 'next' }; h.render();
    assert.equal(h.result.gameConflict, null);
    await h.advance(1); await reject(409, 'unrelated');
    assert.equal(h.result.gameConflict, null);
  }
});

test('in-flight JOIN rechecks the current selection before a new reservation or charge', async () => {
  const h = harness();
  h.props.target = { targetKind: 'EXISTING_GAME', gameId: 'fixture-game', startsAt: target.startsAt, durationMinutes: 60 };
  h.render(); await h.advance(1);
  const allow = h.result.canStartJoin;
  assert.equal(allow(), false);
  await h.resolve(); assert.equal(allow(), true);
  h.result.refresh(); h.render(); assert.equal(allow(), false);
  await h.advance(1);
  h.requests.at(-1).resolve({ status: 409, error: { raw: { error: { code: 'PRICE_PREVIEW_GAME_CHANGED' } } } });
  await tick(); h.render(); assert.equal(allow(), false);
  h.props.target = { ...h.props.target, gameId: 'next' };
  h.props.subscriptionIds = []; h.render();
  assert.equal(allow(), false);
  assert.equal(h.result.canStartJoin(), true);
  const next = h.result.canStartJoin;
  h.unmount(); assert.equal(next(), false);
});

test('temporary Residency checks retry only for the current game and stop on a usable price', async () => {
  const h = harness();
  h.props.subscriptionIds = ['right'];
  h.render(); await h.advance(300);
  const temporary = { status: 'UNAVAILABLE', amountMinor: null, reasonCode: 'RESIDENCY_BOOKING_CONTEXT_TEMPORARY' };
  await h.resolve(0, temporary);
  await h.advance(2299); assert.equal(h.requests.length, 1);
  await h.advance(1); assert.equal(h.requests.length, 2);
  await h.resolve(1, { amountMinor: 52500, paidMinutes: 60, freeMinutes: 0 });
  assert.equal(h.result.amountMinor, 52500);
  await h.advance(90000); assert.equal(h.requests.length, 2);
  h.result.refresh(); h.render(); await h.advance(300);
  await h.resolve(2, temporary);
  h.props.actorId = null; h.render(); await h.advance(30000);
  assert.equal(h.requests.length, 3);
  assert.notEqual(h.result.state, 'available');
  h.unmount();
});

test('retry budget is finite and terminal Residency refusals never trigger retry', async () => {
  for (const [reasonCode, retries] of [['RESIDENCY_BOOKING_CONTEXT_UNAVAILABLE', 4],
    ['RESIDENCY_BOOKING_PAYMENT_PROOF_CONFLICT', 0], ['SUBSCRIPTION_DATE_NOT_COVERED', 0]]) {
    const h = harness(); await h.advance(300);
    for (let i=0; i<=retries; i++) {
      await h.resolve(i, {status:'UNAVAILABLE', reasonCode, amountMinor:null});
      await h.advance(16000);
    }
    assert.equal(h.requests.length, retries + 1);
    h.unmount();
  }
});

test('a session swap with unchanged profile props cancels retries and ignores late replies', async () => {
  for (const late of [false, true]) {
    let same = true;
    const h = harness(() => same);
    h.render(); await h.advance(300);
    if (late) same = false;
    await h.resolve(0, late ? {} : {status:'UNAVAILABLE', reasonCode:'RESIDENCY_BOOKING_CONTEXT_TEMPORARY', amountMinor:null});
    same = false;
    await h.advance(30000);
    assert.equal(h.requests.length, 1);
    assert.notEqual(h.result.state, 'available');
    h.unmount();
  }
});
