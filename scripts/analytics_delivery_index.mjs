import { isDeepStrictEqual } from 'node:util';

const key = { lkDeliveryKeyV1: 1 };
const partialFilterExpression = { lkDeliveryKeyV1: { $type: 'string' } };
const name = 'lk_analytics_delivery_v1';

// Pass the intended games.events handle explicitly. Never touch pre-existing rows.
export async function analyticsDeliveryIndex(events, { apply = false } = {}) {
  if (events.collectionName !== 'events') throw Error('Wrong collection');
  const indexes = await events.indexes();
  const existing = indexes.find(index => index.name === name || isDeepStrictEqual(index.key, key));
  if (existing) {
    if (existing.name !== name || !isDeepStrictEqual(existing.key, key) || !existing.unique || existing.hidden
        || !isDeepStrictEqual(existing.partialFilterExpression, partialFilterExpression)) {
      throw Error('Incompatible analytics index');
    }
    return { ready: true, name };
  }
  if (await events.findOne({ lkDeliveryKeyV1: { $exists: true } }, { projection: { _id: 1 }, maxTimeMS: 30000 })) {
    throw Error('Found delivery keys without their unique index');
  }
  if (!apply) return { ready: false, name };
  await events.createIndex(key, { name, unique: true, partialFilterExpression });
  const result = await analyticsDeliveryIndex(events);
  if (!result.ready) throw Error('Analytics index missing after creation');
  return result;
}
