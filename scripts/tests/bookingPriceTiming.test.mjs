import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const read = file => fs.readFileSync('src/utils/' + file + '.ts', 'utf8');
const compile = source => ts.transpileModule(source, {compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
}}).outputText;
const compiled = compile(read('useBookingPriceTiming'));

function fixture() {
  const events = [], slots = [], frames = new Set(), listeners = new Set();
  const document = {hidden:false, addEventListener: (_,fn) => listeners.add(fn),
    removeEventListener: (_,fn) => listeners.delete(fn)};
  let index, time = 0, effects;
  const react = {
    useRef(initial) { return slots[index++] ??= {current:initial}; },
    useLayoutEffect(callback, deps) {
      const i = index++, last = slots[i];
      if (deps && last?.deps && deps.every((d,j) => last.deps[j] === d)) return;
      effects.push(() => { last?.cleanup?.(); slots[i] = {deps, cleanup:callback()}; });
    },
  };
  const exports = {};
  new Function('exports','require','document','performance','requestAnimationFrame','cancelAnimationFrame',compiled)(
    exports, name => name === 'react' ? react : {trackBookingPriceTiming: (...args) => events.push(args)},
    document, {now:() => time}, fn => { frames.add(fn); return fn; }, fn => frames.delete(fn));
  const panel = {isConnected:true, querySelector: selector => selector.split(', ').includes(panel.enabled)};
  return {events, panel, render(surface, card, actor, outcome) {
    index = 0; effects = [];
    exports.useBookingPriceTiming(surface, card, actor, outcome).current = panel;
    effects.forEach(effect => effect());
  }, frame(t) { time = t; for (const fn of [...frames]) { frames.delete(fn); fn(); } },
  hide() { listeners.forEach(fn => fn()); }, close() { slots.forEach(slot => slot.cleanup?.()); } };
}

test('game starts at card presentation, never counts stale options or a disabled button, emits once', () => {
  const f = fixture();
  const render = state => f.render('game_invite','card','actor',state);
  render('no_subscription'); f.frame(15);
  render('loading'); f.frame(380);
  render('ready'); f.frame(510);
  assert.deepEqual(f.events, []);
  f.panel.enabled = '.game-split-subscription-option--preview:enabled';
  render('ready'); f.frame(720); render('ready'); f.frame(890);
  assert.deepEqual(f.events, [['game_invite','ready',720]]);
});

test('one-time payment is distinguished from usable subscriptions and failures', () => {
  for (const outcome of ['no_subscription','unavailable','error']) {
    const f = fixture();
    f.panel.enabled = '.game-join-split-pay-option-primary:enabled';
    f.render('game_details','card','actor','loading');
    f.render('game_details','card','actor',outcome); f.frame(1400);
    assert.deepEqual(f.events, [['game_details',outcome,1400]]);
  }
});

test('training ignores guest session and cancelled card, records checkout errors without a profile', () => {
  const f = fixture();
  f.panel.enabled = '.tournament-signup-payment-option:enabled';
  f.render('training',null,null,null); f.frame(30000);
  f.render('training','first','actor','ready');
  f.render('training','second',null,null); f.frame(31000);
  f.render('training','second','actor','ready'); f.frame(31400);
  f.render('training','third',null,'error'); f.frame(32100);
  assert.deepEqual(f.events, [['training','ready',1400], ['training','error',700]]);
});

test('account changes, hidden tabs, disposal and removed panels cancel pending measurements', () => {
  for (const cancel of [f => f.hide(), f => f.close(), f => { f.panel.isConnected = false; },
    f => f.render('training','card','other','ready')]) {
    const f = fixture();
    f.panel.enabled = '.tournament-signup-payment-option:enabled';
    f.render('training','card','actor','ready'); cancel(f); f.frame(800);
    assert.deepEqual(f.events, []);
  }
});

test('minimal transport omits browser, Firebase and session context, uses no retry or fallback', async () => {
  const source = read('analytics');
  const code = compile(source.slice(source.indexOf('export function trackBookingPriceTiming('),
    source.indexOf('export function trackAnalyticsEvent(')));
  const calls = [];
  for (const disabled of [true,false]) {
    const exports = {};
    new Function('exports','ANALYTICS_DISABLED','isLkIdleRequestPaused','isAnalyticsTemporarilyDisabled',
      'resolveAnalyticsEndpoints','fetch',code)(exports, disabled, () => false, () => false, () => ['first','second'],
      async (...args) => { calls.push(args); throw Error('offline'); });
    exports.trackBookingPriceTiming('training','ready',1880.3);
    exports.trackBookingPriceTiming('training','ready',NaN);
  }
  await Promise.resolve();
  assert.equal(calls.length, 1);
  const [[url, options]] = calls;
  assert.equal(url,'first');
  assert.equal(options.credentials,'omit');
  assert.equal(options.referrerPolicy,'no-referrer');
  const {timestamp,...envelope} = JSON.parse(options.body);
  assert.ok(Date.parse(timestamp));
  assert.deepEqual(envelope, {event:'booking_price_timing',payload:{surface:'training',outcome:'ready',duration_ms:1880}});
});

test('cabinet invitation and standalone entry both carry the invitation identity', () => {
  const cabinet = fs.readFileSync('src/MyApp.tsx','utf8');
  assert.match(cabinet, /openGameId=\{joinRouteData.gameId\}\s+inviteGameId=\{joinRouteData.gameId\}/);
  const games = fs.readFileSync('src/games.tsx','utf8');
  assert.match(games, /inviteGameId=\{data\?\.joinGameId\?\.trim\(\) \|\| null\}/);
});

test('GAME matrix times the enabled price of the corresponding method only', () => {
  for (const [outcome, selector] of [
    ['ready', '.matrix-option:not(.matrix-option--full) input:enabled'],
    ['no_subscription', '.matrix-option--full input:enabled'],
  ]) {
    const f = fixture();
    f.render('game_details','card','actor','loading');
    f.panel.enabled = selector;
    f.render('game_details','card','actor',outcome);
    f.frame(810);
    assert.deepEqual(f.events, [['game_details',outcome,810]]);
  }
});
