import { dashboard } from './dashboard.mjs';
import { readFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import { bitrixReport, clicks, links, raReport, summary } from './report.mjs';

const [source, campaign, ...args] = process.argv.slice(2);
const env = process.env;
const portal = env.GIFT_CERTIFICATE_LEGACY_BITRIX_WEBHOOK_BASE;

async function json(url, options) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(20000), redirect: 'error' });
  if (!response.ok) throw Error();
  const data = await response.json();
  if (data.error || data.warnings) throw Error();
  return data;
}

async function collect() {
  const targets = links(campaign);
  if (source === 'links') return targets;
  if (source === 'summary' || source === 'html') {
    const files = await Promise.all(args.map(async (file) => JSON.parse(await readFile(file, 'utf8'))));
    return summary(campaign, files);
  }
  if (source === 'clicks' && args.length === 1 && /^[1-9]\d*$/.test(args[0]) && env.UNISENDER_API_KEY) {
    const body = new URLSearchParams({
      format: 'json',
      api_key: env.UNISENDER_API_KEY,
      campaign_id: args[0],
      group: '1',
    });
    const { result } = await json('https://api.unisender.com/ru/api/getVisitedLinks', {
      method: 'POST',
      body,
    });
    return clicks(campaign, result);
  }
  if (
    source === 'bitrix' &&
    /^https:\/\/ffcteam\.bitrix24\.ru\/rest\/[1-9]\d*\/[a-zA-Z0-9_-]+\/$/.test(portal ?? '')
  ) {
    return bitrixReport(
      campaign,
      async (method, payload) => {
        await pause(550);
        return json(portal + method + '.json', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      },
      env.GIFT_CERTIFICATE_LEGACY_BITRIX_CATEGORY_IDS?.split(','),
    );
  }
  if (source === 'ra' && env.RA_READ_MONGO_URI && env.VIVA_READ_TOKEN) {
    const { MongoClient } = await import('mongodb');
    const client = new MongoClient(env.RA_READ_MONGO_URI, {
      serverSelectionTimeoutMS: 5000,
      retryWrites: false,
    });
    try {
      const cursor = client
        .db('games')
        .collection('lk_ra_boost_checkout_ops')
        .find(
          { kind: 'RA_BOOST_RB05_V1', mailOrders: { $exists: true } },
          { projection: { _id: 1, mailOrders: 1 }, readConcern: { level: 'majority' }, maxTimeMS: 15000 },
        );
      return await raReport(campaign, cursor, async (id) => {
        await pause(300);
        return json('https://api.vivacrm.ru/api/v1/transactions/' + id, {
          headers: { Authorization: 'Bearer ' + env.VIVA_READ_TOKEN },
        });
      });
    } finally {
      await client.close();
    }
  }
  throw Error();
}

try {
  const data = await collect();
  console.log(source === 'html' ? dashboard(data) : JSON.stringify(data, null, 2));
} catch {
  // Never include URLs, tokens, customer rows or API responses in the error channel.
  console.error('Нет проверенного отчёта. Проверьте параметры, доступ и формат ответа источника.');
  process.exitCode = 1;
}
