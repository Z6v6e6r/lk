import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { clicks, links, raReport, summary } from '../mail/report.mjs';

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

test('clicks are grouped per CTA. Missing revenue does not become zero', () => {
  const data = {
    fields: ['url', 'count', 'email'],
    data: [
      [targets.ra_boost, 2, 'mock-one'],
      [targets.ra_boost, '1', 'MOCK-ONE'],
    ],
  };
  const totals = clicks(campaign, data);
  assert.deepEqual(totals.visited.ra_boost, { total: 3, unique: 1 });
  assert.ok(!JSON.stringify(totals).toLowerCase().includes('mock-one'));
  assert.equal(summary(campaign, [totals])[0].netRub, null);
  assert.throws(() => summary(campaign, [totals, totals]));
  assert.throws(() => clicks('ph_202612_other', data));
  assert.throws(() => links('invalid-code'));
});

test('two products suffice for the net amount after a gift refund', async () => {
  const { dashboard } = await import('../mail/dashboard.mjs');
  const data = clicks(campaign, {
    fields: ['url', 'count', 'email'],
    data: [
      [targets.ra_boost, 1, 'first'],
      [targets.gift_cup, 2, 'second'],
    ],
  });
  const sale = { campaign, paid: 1, pending: 0, review: 0 };
  const rows = summary(campaign, [
    data,
    { ...sale, content: 'ra_boost', gross: 880000, refund: 0 },
    { ...sale, content: 'gift_cup', gross: 500000, refund: 12345 },
  ]);
  assert.equal(rows.length, 2);
  assert.equal(rows[1].netRub, '4876.55');
  assert.match(dashboard(rows).replaceAll(/\s/g, ''), /13676,55₽/);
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
  assert.match(html, /Нет общей суммы/);
  assert.match(html, /Рабуста/);
  assert.ok(!html.includes('<script>'));
  assert.throws(() => summary(campaign, [{ campaign: 'ph_202612_other', content: 'gift_cup' }]));
});
