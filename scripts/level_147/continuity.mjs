import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

// A frozen-window comparison, not a way to infer the outcome of any payment.
// Use the operator's read-only client and the cursor of the actual service.
// Only aggregate digests leave the process. Do not copy raw records into evidence.
const names = [
  'lk_games', 'lk_game_leave_operations', 'lk_confirm_operation_receipts',
  'lk_subscription_daily_booking_ops', 'lk_paid_split_join_checkouts', 'lk_whole_court_checkout_ops',
  'lk_level_whole_court_claims', 'lk_level_whole_court_drafts', 'lk_trial_group_checkout_ops',
  'lk_padel_day_transactions',
];
const required = new Set(['lk_games', 'lk_padel_day_transactions', 'lk_subscription_daily_booking_ops']);
const digest = value => createHash('sha256').update(value).digest('hex');
const validHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export async function captureFrozen({ db, readCursor }) {
  if (db.databaseName !== 'games') throw Error('LEVEL_DATABASE_MISMATCH');
  const bytes = await readCursor();
  const data = JSON.parse(bytes);
  if (!Buffer.isBuffer(bytes) || data?.schema !== 1 || !data.tenantKey || !data.cohortFrom
    || !['intentAfterId', 'unclaimedAfterId', 'freeCancelAfterId'].every(field => {
      const value = data[field];
      return value === null || (typeof value === 'string' && value.length <= 2048
        && value.startsWith(field === 'freeCancelAfterId' ? 'lk1-free-cancel-job:' : 'lk1-product:'));
    }))
    throw Error('LEVEL_CURSOR_UNAVAILABLE');
  const known = new Set((await db.listCollections({ name: { $in: names } }, { nameOnly: true }).toArray()).map(c => c.name));
  const result = { cursor: digest(bytes), collections: {} };
  for (const name of names) {
    if (!known.has(name)) {
      if (required.has(name)) throw Error('LEVEL_COLLECTION_MISSING');
      result.collections[name] = null;
      continue;
    }
    const hash = createHash('sha256');
    let count = 0;
    // Unfinished split payments may live inside PAID games. Never filter by game status.
    const cursor = db.collection(name).find({}, { raw: true, readConcern: { level: 'majority' },
      readPreference: 'primary', sort: { _id: 1 }, batchSize: 64, maxTimeMS: 15000 });
    for await (const row of cursor) {
      if (!Buffer.isBuffer(row) || row.length < 5 || row.readInt32LE(0) !== row.length)
        throw Error('LEVEL_BSON_UNAVAILABLE');
      hash.update(row);
      count++;
    }
    result.collections[name] = { count, digest: hash.digest('hex') };
  }
  if (!bytes.equals(await readCursor())) throw Error('LEVEL_CURSOR_MOVED');
  return result;
}

export function verifyFrozen(before, after) {
  for (const sample of [before, after]) {
    const rows = sample?.collections;
    if (!validHash(sample?.cursor) || !rows || Object.keys(rows).length !== names.length
      || names.some(name => {
        const row = rows[name];
        return row === null ? required.has(name) : !Number.isSafeInteger(row?.count)
          || row.count < 0 || !validHash(row.digest);
      })) throw Error('LEVEL_INCOMPLETE_READBACK');
  }
  if (!isDeepStrictEqual(before, after)) throw Error('LEVEL_ORIGINAL_RECONCILIATION_REQUIRED');
  return { cursorUnchanged: true, journalsUnchanged: true };
}
