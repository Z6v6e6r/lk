import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { links, raReport, summary } from '../mail/report.mjs';

const campaign = 'ph_202612_gifts';
const targets = links(campaign);
const script = readFileSync(new URL('../../docs/mail/giftcard.html', import.meta.url), 'utf8')
  .trim()
  .slice(8, -9);
function simulate(href) {
  let redirect;
  runInNewContext(script, {
    URL,
    URLSearchParams,
    location: {
      href,
      replace: (url) => {
        redirect = url;
      },
    },
  });
  return redirect;
}

test('only the CUP mail link changes destination and no personal fields are forwarded', () => {
  assert.deepEqual(Object.keys(targets), ['ra_boost', 'gift_cup']);
  assert.equal(
    simulate(targets.gift_cup + '&email=private&code=secret'),
    'https://padlhub.su/giftcard/#' + new URL(targets.gift_cup).searchParams,
  );
  for (const href of [
    'https://padlhub.ru/giftcard',
    targets.gift_cup + '&utm_medium=x',
    targets.gift_cup.replace('gifts', 'bad1'),
    targets.gift_cup.replace('gift_cup', 'other'),
    targets.ra_boost,
    targets.gift_cup.replace('.ru', '.example'),
  ]) {
    assert.equal(simulate(href), undefined);
  }
});

test('Viva binds order, owner, SKU and actual amount. Never count mismatches or pending as revenue', async () => {
  const sku = 'aa5f492e-17d1-4f02-be28-16dad1660f84',
    clientId = randomUUID();
  const _id =
    'ra-boost:rb05:' + createHash('sha256').update(['iSkq6G', clientId, sku].join('\0')).digest('hex');
  const orders = new Map();
  const row = { _id, mailOrders: {} };
  for (const change of [
    {},
    { status: 'REFUND', refundSum: 2400 },
    { status: 'WAITING', cardPaymentInfo: null },
    { clientId: randomUUID() },
    { id: randomUUID() },
    { products: [] },
    { toPay: 0 },
    { possibleDoublePayment: true },
    { status: 'REFUND' },
    { cardPaymentInfo: { status: 'NEW' } },
    { paid: false },
    { transactionRefunds: [{}] },
    { productId: randomUUID() },
    { paymentLegs: [{ source: 'CASH', amountKopecks: 880000 }] },
  ]) {
    const id = randomUUID();
    row.mailOrders[id] = { campaign, amount: 880000 };
    orders.set(id, {
      id,
      clientId,
      status: 'PAID',
      cardPaymentInfo: { status: 'CONFIRMED' },
      products: [{ id: sku, type: 'SUBSCRIPTION', count: 1 }],
      sum: 880000,
      paymentMethod: 'WIDGET',
      toPay: 880000,
      paymentLegs: [{ source: 'CARD_ONLINE', amountKopecks: 880000 }],
      ...change,
    });
  }
  const out = await raReport(campaign, [row], (id) => orders.get(id));
  assert.deepEqual(out, {
    campaign,
    content: 'ra_boost',
    paid: 2,
    gross: 1760000,
    refund: 2400,
    pending: 1,
    review: 11,
  });
  assert.equal(summary(campaign, [out])[0].netRub, '17576.00');
  await assert.rejects(raReport(campaign, [row, row], (id) => orders.get(id)));
});

test('dashboard renders only aggregate rows and no raw payload or invented grand total', async () => {
  const { dashboard } = await import('../mail/dashboard.mjs');
  const html = dashboard(
    summary(campaign, [
      {
        campaign,
        content: 'ra_boost',
        paid: 1,
        gross: 880000,
        refund: 0,
        pending: 0,
        review: 0,
        unknown: '<script>bad</script>',
      },
    ]),
  );
  assert.match(html.replaceAll(/\s/g, ''), /8800₽/);
  assert.ok(!html.includes('Сертификаты'));
  assert.match(dashboard(summary(campaign, [])), /Нет общей суммы/);
  assert.match(html, /Рабуста/);
  assert.ok(!html.includes('<script>'));
  assert.throws(() => summary(campaign, [{ campaign: 'ph_202612_other', content: 'gift_cup' }]));
});

test('CSV export handles grouped, event and aggregate reports without storing addresses', async () => {
  const { spawnSync } = await import('node:child_process');
  const { tmpdir } = await import('node:os');
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'ra-import-'));
  const csv = join(dir, 'links.csv');
  const run = (text, extra = []) => {
    writeFileSync(csv, text, { mode: 0o600 });
    const result = spawnSync('python3', ['-B', 'scripts/mail/unisender.py', campaign, csv, ...extra], {
      encoding: 'utf8',
    });
    assert.doesNotMatch(result.stdout + result.stderr, /mock-one/i);
    if (result.status !== 0) return null;
    return JSON.parse(result.stdout).visited.ra_boost;
  };
  try {
    const url = targets.ra_boost;
    assert.deepEqual(run('\ufeffСсылка;Уникальные переходы;Переходы\r\n"' + url + '";4;7'), {
      total: 7,
      unique: 4,
    });
    assert.deepEqual(run('URL,email,count\n' + url + ',mock-one,2\n' + url + ',MOCK-ONE,1'), {
      total: 3,
      unique: 1,
    });
    assert.deepEqual(run('Email;Время перехода\nmock-one;10:10\nmock-one;11:15', ['--single-link', url]), {
      total: null,
      unique: 1,
    });
    assert.deepEqual(run('email\nmock-one', ['--single-link', url]), { total: null, unique: 1 });
    assert.equal(run('email;destination;count\nmock-one;other;5', ['--single-link', url]), null);
    assert.equal(run('email;URL ссылки;count\nmock-one;other;5', ['--single-link', url]), null);
    assert.equal(run('email\nmock-one', ['--single-link', targets.gift_cup]), null);
    for (const bad of [
      'email\nmock-one',
      'url,email\n' + url.replace('gifts', 'different') + ',mock-one',
      'url,email\n' + url + '&utm_medium=x,mock-one',
      'url,count,unique\n' + url + ',1,2',
      'url,count,unique\n' + url + ',2,1\n' + url + ',2,1',
      'url,email\n' + targets.gift_cup + ',mock-one',
    ])
      assert.equal(run(bad), null);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('release pairing refuses unreviewed deployment inputs', async () => {
  const { pairedFiles } = await import('../mail/prepare-release.mjs');
  assert.throws(() => pairedFiles(Buffer.from('different'), Buffer.alloc(0)), /Unexpected launcher/);
});
