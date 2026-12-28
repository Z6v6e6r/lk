import fs from 'node:fs/promises';
import { MongoClient } from 'mongodb';
import { acquireLk1UnpaidScanLock, openLk1UnpaidScanCursor, scanLk1UnpaidPage } from '../lib/lk1UnpaidScanCursor.mjs';
import { lk1FreePending } from '../lib/lk1FreeCancellation.mjs';
import { buildLk1UnpaidScanQuery, createLk1VivaCancellationProvider,
  reconcileLk1UnpaidBooking } from './deployed_147/lk1UnpaidBookingCancellation.mjs';

const directory = '/var/lib/padlhub-lk1-unpaid-shadow';
const file = directory + '/shadow-cursor.json';
const env = process.env;

async function readOnlyToken() {
  const handle = await fs.open('/run/credentials/lk1-unpaid-shadow.service/viva-token',
    fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid()
      || (stat.mode & 0o077) || stat.size > 65536) throw Error('TOKEN_UNSAFE');
    return (await handle.readFile('utf8')).trim();
  } finally { await handle.close(); }
}

async function observe() {
  if (process.argv.length !== 2 || env.LK1_UNPAID_CANCEL_MODE !== 'SHADOW'
    || env.LK1_UNPAID_CANCEL_CURSOR_FILE || env.STATE_DIRECTORY !== directory
    || env.LK1_UNPAID_CANCEL_MONGO_URI) throw Error('SHADOW_CONFIG_INVALID');
  const tenantKey = env.LK1_UNPAID_CANCEL_TENANT;
  const cohortFrom = new Date(env.LK1_UNPAID_CANCEL_COHORT_FROM).toISOString();
  buildLk1UnpaidScanQuery({ tenantKey, cohortFrom });
  const lock = await acquireLk1UnpaidScanLock(file, directory);
  let client;
  try {
    const cursor = await openLk1UnpaidScanCursor({ file, tenantKey, cohortFrom });
    client = new MongoClient(env.LK1_SHADOW_READONLY_URI, {
      retryWrites: false, serverSelectionTimeoutMS: 5000, readConcern: { level: 'majority' },
    });
    const collection = client.db('games').collection('lk_subscription_daily_booking_ops');
    const api = createLk1VivaCancellationProvider({
      token: readOnlyToken,
      fetchImpl(url, options) {
        if (url.origin !== 'https://api.vivacrm.ru' || options.method !== 'GET'
          || options.body !== undefined || options.redirect !== 'error') throw Error('SHADOW_READ_ONLY');
        return fetch(url, options);
      },
    });
    const provider = Object.freeze({ readTransaction: api.readTransaction, readBooking: api.readBooking,
      readCancelOptions: api.readCancelOptions });
    const counts = new Map();
    for (const phase of ['INTENT', 'FREE', 'UNCLAIMED']) {
      await scanLk1UnpaidPage({
        phase, cursor, limit: phase === 'UNCLAIMED' ? 60 : 20, shouldStop: () => false,
        loadRows(afterId, limit) {
          const query = phase === 'FREE'
            ? { tenantKey, kind: 'LK1_FREE_CANCEL_JOB_V1', phase: { $in: lk1FreePending },
              ...(afterId ? { _id: { $gt: afterId } } : {}) }
            : buildLk1UnpaidScanQuery({ tenantKey, cohortFrom, phase, afterId });
          return collection.find(query).sort({ _id: 1 }).limit(limit).toArray();
        },
        async visit(op) {
          const result = phase === 'FREE' ? { state: 'FREE_PENDING' }
            : await reconcileLk1UnpaidBooking({ op, provider, cohortFrom, mode: 'SHADOW' });
          const key = [phase, result.state].filter(Boolean).join('/');
          counts.set(key, (counts.get(key) || 0) + 1);
        },
      });
    }
    console.log(JSON.stringify({ mode: 'SHADOW', counts: Object.fromEntries(counts) }));
  } finally {
    try { await client?.close(); } finally { await lock.close(); }
  }
}

observe().catch(error => {
  console.error(error.message === 'SCAN_LOCK_HELD' ? 'SCAN_LOCK_HELD' : 'SHADOW_STOPPED');
  process.exitCode = 78;
});
