// Plan only. The offline composer and the widget never run DDL.
export const gameAccessIndexes = [
  { sparse: true, collection: 'lk_subscription_daily_booking_ops', key: { gameAccessKeys: 1 }, name: 'lk_private_game_keys_v1' },
  { sparse: true, collection: 'lk_games', key: { gameAccessExercise: 1 }, name: 'lk_private_game_exercise_v1' },
];

export async function assertGameAccessIndexes(db) {
  for (const { collection, name, key } of gameAccessIndexes) {
    const target = db.collection(collection);
    const found = (await target.indexes()).find(item => item.name === name);
    if (!found?.sparse || found.unique || found.hidden || found.partialFilterExpression || found.expireAfterSeconds != null
      || found.collation || JSON.stringify(found.key) !== JSON.stringify(key)) throw Error('Index not ready: ' + name);
    const filter = { [Object.keys(key)[0]]: { $in: ['fixture:private-game-index-check'] } };
    const plan = await target.find(filter, { projection: { _id: 1 }, hint: name, maxTimeMS: 2000 }).limit(1).explain('queryPlanner');
    const winning = JSON.stringify(plan.queryPlanner?.winningPlan || {});
    if (!winning.includes(name) || winning.includes('COLLSCAN')) throw Error('Unexpected game access lookup plan');
  }
}
