import { createHash } from 'node:crypto';

const routes = { ra_boost: '/sub_hab', gift_bitrix: '/giftcard', gift_cup: '/giftcard' };
const valid = (n) => Number.isSafeInteger(n) && n >= 0;
const check = (ok) => {
  if (!ok) throw Error('Invalid or incomplete campaign data');
};
const sku = 'aa5f492e-17d1-4f02-be28-16dad1660f84';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function links(campaign) {
  check(typeof campaign === 'string' && /^ph_20[0-9]{2}(0[1-9]|1[0-2])_[a-z]{2,20}$/.test(campaign));
  return Object.fromEntries(
    Object.entries(routes).map(([content, path]) => [
      content,
      'https://padlhub.ru' +
        path +
        '?utm_source=unisender&utm_medium=email&utm_campaign=' +
        campaign +
        '&utm_content=' +
        content,
    ]),
  );
}

export function clicks(campaign, result) {
  const expected = links(campaign);
  const { fields, data } = result;
  check(Array.isArray(data) && Array.isArray(fields));
  const indices = ['url', 'email', 'count'].map((k) => fields.indexOf(k));
  check(indices.every((i) => i >= 0));
  const visited = {};
  const unique = new Map();
  for (const row of data) {
    const [url, email, count] = indices.map((i) => row[i]);
    const link = URL.parse(url);
    if (!link || link.origin !== 'https://padlhub.ru' || link.username || link.password) continue;
    const content = link.searchParams.get('utm_content');
    if (!Object.hasOwn(expected, content)) continue;
    const target = new URL(expected[content]);
    check(
      target.pathname === link.pathname &&
        [...target.searchParams].every(
          ([key, v]) => link.searchParams.getAll(key).length === 1 && link.searchParams.get(key) === v,
        ),
    );
    check(typeof email === 'string' && email.trim() && /^[1-9]\d*$/.test(String(count)) && valid(+count));
    const set = unique.get(content) ?? new Set();
    set.add(email.trim().toLowerCase());
    unique.set(content, set);
    const total = (visited[content]?.total ?? 0) + Number(count);
    check(valid(total));
    visited[content] = { total, unique: set.size };
  }
  // An absent link could also be untracked or from another campaign. Never invent zeroes.
  return { campaign, visited };
}

function agrees(value, ...aliases) {
  return aliases.every((alias) => alias == null || alias === value);
}
function report(campaign, content) {
  links(campaign);
  return { campaign, content, paid: 0, gross: 0, refund: 0, pending: 0, review: 0 };
}

export async function raReport(campaign, rows, read) {
  const out = report(campaign, 'ra_boost');
  const seen = new Set();
  for await (const row of rows) {
    for (const [id, tag] of Object.entries(row.mailOrders)) {
      if (tag.campaign !== campaign) continue;
      check(uuid.test(id) && !seen.has(id.toLowerCase()));
      seen.add(id.toLowerCase());
      const t = await read(id);
      const client = t.client?.id ?? t.clientId;
      const owner =
        'ra-boost:rb05:' + createHash('sha256').update(['iSkq6G', client, sku].join('\0')).digest('hex');
      const line = t.products?.[0];
      if (
        typeof client !== 'string' ||
        !uuid.test(client) ||
        !agrees(client, t.clientId, t.client?.uuid, t.client?.clientId) ||
        owner !== row._id ||
        t.id !== id ||
        !agrees(id, t.uuid, t.transactionId, t.transactionUuid) ||
        !agrees(t.status, t.state, t.paymentStatus, t.transactionStatus) ||
        !Array.isArray(t.products) ||
        t.products.length !== 1 ||
        line?.id !== sku ||
        line.count !== 1 ||
        !agrees(sku, t.productId, line.productId, line.product?.id, line.uuid) ||
        line.type !== 'SUBSCRIPTION' ||
        t.paymentMethod !== 'WIDGET' ||
        t.sum !== 880000 ||
        (t.discount ?? 0) !== t.sum - t.toPay ||
        [t, line].some(
          (r) =>
            r.isCancelled ||
            r.isCanceled ||
            r.cancelled ||
            r.canceled ||
            r.cancelledAt ||
            r.canceledAt ||
            r.revoked ||
            r.isRevoked ||
            r.revokedAt ||
            (r.refundStatus && r.refundStatus !== 'NONE'),
        ) ||
        !valid(t.toPay) ||
        !t.toPay ||
        t.toPay !== tag.amount ||
        t.possibleDoublePayment ||
        t.processingStatus ||
        (t.currency != null && !['RUB', 643, '643'].includes(t.currency))
      ) {
        out.review++;
        continue;
      }
      const refund = t.refundSum ?? 0;
      if (
        ['WAITING', 'UNPAID'].includes(t.status) &&
        !t.paid &&
        !refund &&
        !t.paymentDate &&
        t.cardPaymentInfo?.status !== 'CONFIRMED'
      ) {
        out.pending++;
        continue;
      }
      const returned = ['REFUND', 'REFUNDED'].includes(t.status);
      const legs = t.paymentLegs;
      if (
        t.paid === false ||
        (t.transactionRefunds != null &&
          (!Array.isArray(t.transactionRefunds) || (t.transactionRefunds.length && !refund))) ||
        !valid(refund) ||
        refund > t.toPay ||
        (returned && refund === 0) ||
        (!returned &&
          (!['PAID', 'COMPLETED'].includes(t.status) || t.cardPaymentInfo?.status !== 'CONFIRMED')) ||
        (!refund &&
          (line.refunded || t.refunded || t.refundedAt || t.isRefunded || t.cancelled || t.revoked)) ||
        !Array.isArray(legs) ||
        legs.length !== 1 ||
        !legs.every((l) => l.source === 'CARD_ONLINE' && valid(l.amountKopecks)) ||
        legs.reduce((s, l) => s + l.amountKopecks, 0) !== t.toPay
      ) {
        out.review++;
        continue;
      }
      out.paid++;
      out.gross += t.toPay;
      out.refund += refund;
    }
  }
  return out;
}

function rub(value) {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value));
  if (!match) return null;
  const amount = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return valid(amount) && amount > 0 ? amount : null;
}

export async function bitrixReport(campaign, call, categories) {
  check(
    Array.isArray(categories) && categories.length && categories.every((id) => /^(0|[1-9]\d*)$/.test(id)),
  );
  const out = report(campaign, 'gift_bitrix');
  const tags = {
    UTM_SOURCE: 'unisender',
    UTM_MEDIUM: 'email',
    UTM_CAMPAIGN: campaign,
    UTM_CONTENT: 'gift_bitrix',
  };
  const filter = Object.fromEntries(Object.entries(tags).map(([k, v]) => ['=' + k, v]));
  const seen = new Set();
  let last = 0;
  out.partial = 0;
  for (;;) {
    const { result: deals } = await call('crm.deal.list', {
      filter: { ...filter, '>ID': last, '@CATEGORY_ID': categories },
      order: { ID: 'ASC' },
      select: ['ID', 'CATEGORY_ID', 'CURRENCY_ID', 'OPPORTUNITY', ...Object.keys(tags)],
      start: -1,
    });
    check(Array.isArray(deals));
    if (!deals.length) return out;
    for (const deal of deals) {
      const id = Number(deal.ID);
      check(valid(id) && id > last && Object.entries(tags).every(([k, v]) => deal[k] === v));
      check(categories.includes(String(deal.CATEGORY_ID)));
      last = id;
      const { result: payments } = await call('crm.item.payment.list', { entityTypeId: 2, entityId: id });
      check(Array.isArray(payments));
      let gross = 0,
        review = false;
      for (const p of payments) {
        const key = Number(p.id);
        check(valid(key) && key > 0 && !seen.has(key));
        seen.add(key);
        const {
          result: { payment },
        } = await call('sale.payment.get', { id: key });
        const amount = rub(p.sum);
        // Return markers alone cannot prove the amount refunded. Quarantine the deal.
        if (
          Number(payment.id) !== key ||
          payment.paid !== p.paid ||
          payment.currency !== 'RUB' ||
          p.currency !== 'RUB' ||
          !amount ||
          amount !== rub(payment.sum) ||
          !['Y', 'N'].includes(p.paid) ||
          payment.isReturn !== 'N' ||
          payment.payReturnDate ||
          payment.marked === 'Y'
        )
          review = true;
        else if (p.paid === 'Y') gross += amount;
      }
      const expected = rub(deal.OPPORTUNITY);
      if (review || deal.CURRENCY_ID !== 'RUB' || (gross && (!expected || gross > expected))) out.review++;
      else if (gross) {
        if (gross === expected) out.paid++;
        else out.partial++;
        out.gross += gross;
      } else out.pending++;
    }
  }
}

export function summary(campaign, inputs) {
  const names = Object.keys(links(campaign));
  const sources = new Map();
  for (const item of inputs) {
    const name = item.visited ? 'clicks' : item.content;
    check(item.campaign === campaign && !sources.has(name) && [...names, 'clicks'].includes(name));
    sources.set(name, item);
  }
  return names.map((content) => {
    const row = sources.get(content);
    const visit = sources.get('clicks')?.visited[content];
    if (visit) check(valid(visit.total) && valid(visit.unique) && visit.unique <= visit.total);
    if (row)
      check(
        [row.paid, row.gross, row.refund, row.review, row.pending].every(valid) &&
          valid(row.partial ?? 0) &&
          row.gross >= row.refund &&
          row.paid + (row.partial ?? 0) > 0 === row.gross > 0,
      );
    const money = (n) => (row ? (n / 100).toFixed(2) : null);
    return {
      campaign,
      content,
      clicks: visit?.total ?? null,
      unique: visit?.unique ?? null,
      paid: row?.paid ?? null,
      grossRub: money(row?.gross),
      refundRub: money(row?.refund),
      netRub: money(row?.gross - row?.refund),
      pending: row?.pending ?? null,
      review: row?.review ?? null,
      partial: row ? (row.partial ?? 0) : null,
      status:
        !row || !visit ? 'missing' : row.review ? 'review' : row.pending || row.partial ? 'open' : 'snapshot',
    };
  });
}
