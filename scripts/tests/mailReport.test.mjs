import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { bitrixReport, clicks, links, raReport, summary } from '../mail/report.mjs';

const campaign = 'ph_202612_gifts';
const targets = links(campaign);
const script = readFileSync(new URL('../../docs/mail/giftcard.html', import.meta.url), 'utf8')
  .trim()
  .slice(8, -9);
const form = 'https://b24-x4u4jd.bitrix24site.ru/crm_form_44h3p/';
function simulate(href, forms = [form]) {
  const anchors = forms.map((href) => ({ href }));
  const root = { nodeType: 1, matches: () => false, querySelectorAll: () => anchors };
  let observer, redirect;
  runInNewContext(script, {
    URL,
    URLSearchParams,
    document: { documentElement: root },
    location: {
      href,
      replace: (url) => {
        redirect = url;
      },
    },
    MutationObserver: class {
      constructor(fn) {
        observer = fn;
      }
      observe() {}
    },
  });
  if (observer) observer([{ type: 'childList', addedNodes: [root] }]);
  return { urls: anchors.map((a) => a.href), redirect };
}

test('Tilda routes only tagged links and never forwards customer data', () => {
  const foreign = form.replace('.ru/', '.ru.invalid/');
  const { urls, redirect } = simulate(targets.gift_bitrix + '&email=private&code=secret', [
    form,
    foreign,
    form + '?other',
  ]);
  assert.deepEqual(urls, [form + '?' + new URL(targets.gift_bitrix).searchParams, foreign, form + '?other']);
  assert.equal(redirect, undefined);
  assert.equal(
    simulate(targets.gift_cup + '&email=private').redirect,
    'https://padlhub.su/giftcard/#' + new URL(targets.gift_cup).searchParams,
  );
  for (const href of [
    targets.gift_cup + '&utm_medium=x',
    targets.gift_bitrix.replace('gifts', 'bad1'),
    targets.ra_boost,
    targets.gift_cup.replace('.ru', '.example'),
  ]) {
    assert.deepEqual(simulate(href), { urls: [form], redirect: undefined });
  }
});

test('all live denominations use a recognized form', { skip: !process.env.GIFT_PUBLIC_HTML }, () => {
  const html = readFileSync(process.env.GIFT_PUBLIC_HTML, 'utf8');
  const forms = [
    ...new Set([...html.matchAll(/href="(https:\/\/b24-[^"]+\/crm_form_[a-z0-9]+\/)"/g)].map((m) => m[1])),
  ];
  assert.equal(forms.length, 16);
  assert.ok(
    simulate(targets.gift_bitrix, forms).urls.every(
      (x) => new URL(x).searchParams.get('utm_campaign') === campaign,
    ),
  );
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

test('Bitrix filters exact tags, pages by ID, deduplicates, excludes uncertain refunds and unpaid deals', async () => {
  const call = async (method, args) => {
    if (method === 'crm.deal.list') {
      const start = args.filter['>ID'];
      assert.equal(args.filter['=UTM_CONTENT'], 'gift_bitrix');
      return {
        result:
          start === 3
            ? []
            : [
                {
                  ID: String(start + 1),
                  CATEGORY_ID: '9',
                  CURRENCY_ID: 'RUB',
                  OPPORTUNITY: '246.90',
                  UTM_SOURCE: 'unisender',
                  UTM_MEDIUM: 'email',
                  UTM_CONTENT: 'gift_bitrix',
                  UTM_CAMPAIGN: campaign,
                },
              ],
      };
    }
    const p = (id) => ({ id, currency: 'RUB', paid: id === 3 ? 'N' : 'Y', sum: '123.45' });
    if (method === 'crm.item.payment.list')
      return { result: args.entityId === 1 ? [p(1), p(2)] : [p(args.entityId + 1)] };
    assert.equal(method, 'sale.payment.get');
    return { result: { payment: { ...p(args.id), isReturn: args.id === 4 ? 'Y' : 'N' } } };
  };
  const b = await bitrixReport(campaign, call, ['9']);
  assert.deepEqual(b, {
    campaign,
    content: 'gift_bitrix',
    paid: 1,
    gross: 24690,
    refund: 0,
    pending: 1,
    review: 1,
    partial: 0,
  });
  assert.equal(summary(campaign, [b])[1].netRub, '246.90');
  await assert.rejects(
    bitrixReport(
      campaign,
      async (m, a) => {
        const data = await call(m, a);
        if (m === 'crm.item.payment.list') data.result.push(data.result[0]);
        return data;
      },
      ['9'],
    ),
  );
  const partial = await bitrixReport(
    campaign,
    async (m, a) => {
      const data = await call(m, a);
      if (m === 'crm.deal.list' && data.result.length) data.result[0].OPPORTUNITY = '500';
      return data;
    },
    ['9'],
  );
  assert.deepEqual([partial.paid, partial.partial, partial.gross], [0, 1, 24690]);
  await assert.rejects(bitrixReport(campaign, call, ['8']));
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
