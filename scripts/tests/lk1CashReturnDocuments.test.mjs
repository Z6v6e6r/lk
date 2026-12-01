import assert from 'node:assert/strict';
import test from 'node:test';
import { admitCashReturn, cashReturnEntry, createCashReturnPair, renderCashReturnDocument } from '../lk1_cash_return_documents.mjs';

const origin = 'https://padlhub.ru';
const url = path => new URL(path, origin);
const pair = createCashReturnPair({
  origin, assetCommit: 'a'.repeat(40), graphDigest: 'b'.repeat(64),
  files: Object.fromEntries(['bundle.js', 'bundle-dev.js', 'games.js', 'games-dev.js'].map(name => [name, Buffer.from(name)])),
});
const readback = { status: 'OPEN', assetKey: pair.key, activeGraphDigest: pair.graphDigest, generation: 'c'.repeat(32), channel: 'prod' };

test('cash return documents select only cabinet and marked invite entries', () => {
  assert.equal(cashReturnEntry(url('/lk_new?phPaymentRef=fixture-a')), 'prod');
  assert.equal(cashReturnEntry(url('/lk_dev/?phPaymentRef=fixture-a')), 'dev');
  assert.equal(cashReturnEntry(url('/game_join?phPaymentRef=fixture-a&splitJoin=paid&cabinetUrl=%2Flk_dev')), 'dev');
  for (const path of ['/game_join?phPaymentRef=fixture-a', '/lk_new', '/lk-test?phPaymentRef=fixture-a',
    '/sub_hab?phPaymentRef=fixture-a', '/matrix-games?phPaymentRef=fixture-a']) {
    assert.equal(renderCashReturnDocument(url(path), pair, readback), null);
  }
});

test('hold leaves the visible URL and saved operation untouched and runs no scripts', () => {
  for (const [path, receipt] of [
    ['/lk_new?phPaymentRef=fixture-a', null],
    ['/lk_new?phPaymentRef=fixture-a', { ...readback, status: 'HOLD' }],
    ['/lk_new?phPaymentRef=fixture-a', { ...readback, activeGraphDigest: 'c'.repeat(64) }],
    ['/lk_new?phPaymentRef=fixture-a', { ...readback, assetKey: 'c'.repeat(64) }],
    ['/lk_new?phPaymentRef=fixture-a&phPaymentRef=fixture-b', readback],
    ['/lk_new?phPaymentRef=fixture-a&channel=prod&channel=dev', readback],
    ['/lk_new?phPaymentRef=fixture-a&channel=unknown', readback],
    ['/lk_dev?phPaymentRef=fixture-a&channel=prod', readback],
    ['/game_join?phPaymentRef=fixture-a&splitJoin=paid&joinGame=fixture-b&id=fixture-c', readback],
  ]) {
    const request = url(path);
    const result = renderCashReturnDocument(request, pair, receipt, 'JOIN');
    assert.equal(result.track, 'hold');
    assert.equal(result.headers['Cache-Control'], 'private, no-store');
    assert.doesNotMatch(result.html, /<script|fixture-a|fixture-b|storage|location.replace/i);
    assert.equal(request.href, url(path).href);
  }
  const unmarked = url('/lk_new?phPaymentRef=fixture-a');
  assert.equal(renderCashReturnDocument(unmarked, pair, readback).track, 'hold');
  assert.equal(renderCashReturnDocument(unmarked, pair, readback, 'OTHER'), null);
});

test('ready documents pin both scripts to one exact pair and do not render payment parameters', () => {
  const request = url('/game_join?joinGame=fixture-game&phPaymentRef=fixture-ref&splitJoin=paid&channel=dev#return');
  const result = renderCashReturnDocument(request, pair, { ...readback, channel: 'dev' });
  assert.equal(result.track, 'dev');
  assert.equal(result.headers['Referrer-Policy'], 'no-referrer');
  assert.equal(result.headers['Cache-Control'], 'private, no-store');
  const root = origin + '/lk/cash-return-assets/' + pair.key;
  assert.ok(result.headers['Content-Security-Policy'].includes(pair.assets['games-dev.js'].integrity));
  assert.ok(result.headers['Content-Security-Policy'].includes(pair.assets['bundle-dev.js'].integrity));
  assert.ok(!result.headers['Content-Security-Policy'].includes("'unsafe-inline'"));
  for (const name of ['bundle-dev.js', 'games-dev.js']) {
    assert.ok(result.html.includes(`src="${root}/${name}?v=${pair.assetCommit}" integrity="${pair.assets[name].integrity}"`));
  }
  assert.doesNotMatch(result.html, /fixture-ref|fixture-game/);
  assert.equal(request.hash, '#return');
  assert.equal(renderCashReturnDocument(new URL(request.pathname + request.search, 'https://padlhub.su'), pair, readback).track, 'hold');
});

test('callback admission rejects stale generation even when the asset pair is unchanged', () => {
  const path = url('/lk/cash-return/prod/reconcile');
  const token = { key: pair.key, generation: readback.generation };
  assert.equal(admitCashReturn(path, 'POST', token, pair, readback), 'prod');
  assert.equal(admitCashReturn(url('/lk/cash-return/dev/reconcile'), 'POST', token, pair, readback), null);
  assert.equal(admitCashReturn(path, 'POST', token, pair, { ...readback, generation: 'd'.repeat(32) }), null);
  assert.equal(admitCashReturn(path, 'POST', token, pair, { ...readback, status: 'HOLD' }), null);
  assert.equal(admitCashReturn(url('/lk/games/split/join/reconcile'), 'POST', token, pair, readback), null);
});
