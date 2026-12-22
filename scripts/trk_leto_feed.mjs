// Isolated corporate feed. Never run the network-wide projection or rating worker here.
import { pathToFileURL } from 'node:url';
import { buildCommunityPolicyPost, communityPolicyEvent, matchesCommunityPolicy, publishCommunityPolicyIntent } from './lib/communityPolicyProjection.mjs';
import { loadCommunitySchedule } from './lib/communitySchedule.mjs';

export const id = 'community_20261216_trk-leto';
const studio = '1ea77cbf-bc36-49a1-96d6-f35c216a409b';
const pairs = new Set(['7608:1613', '7608:2349', '7609:2349', '7610:2349']);
const scope = { _id: id, id, slug: 'trk-leto', communityType: 'CORPORATE', typeSettingsRevision: 1,
  visibility: 'CLOSED', joinRule: 'INVITE_ONLY', archived: false };
const projection = { id: 1, communityType: 1, typeSettingsRevision: 1, typeSettingsEffectiveAt: 1, typeSettings: 1, archived: 1 };

export function posts(row, schedule, nowIso) {
  const settings = row?.typeSettings;
  if (row?.id !== id || row.communityType !== 'CORPORATE' || row.typeSettingsRevision !== 1 || row.archived !== false
    || !Number.isFinite(Date.parse(row.typeSettingsEffectiveAt)) || !Number.isFinite(Date.parse(nowIso))
    || !Array.isArray(settings?.directionIds) || [...settings.directionIds].sort().join(',') !== '7608,7609,7610'
    || settings.exerciseTypeIds?.length || settings.categories?.length || settings.vivaSubscriptionId) throw Error('POLICY_DRIFT');
  const result = new Map();
  for (const raw of schedule) {
    if (raw.source !== 'VIVA_PUBLIC_SCHEDULE' || !['EVENT', 'TOURNAMENT'].includes(raw.kind)) continue;
    const event = communityPolicyEvent(raw.kind, raw);
    if (event.stationId !== studio || !pairs.has(event.directionId + ':' + event.exerciseTypeId)
      || !event.startsAt || !(event.at > Date.parse(nowIso)) || !matchesCommunityPolicy(row, event)) continue;
    // The same exercise must keep the same post ID across category label changes.
    event.kind = event.directionId === '7610' ? 'TOURNAMENT' : 'EVENT';
    const post = buildCommunityPolicyPost(row, event, nowIso);
    result.set(post._id, post);
  }
  return [...result.values()];
}

export async function run(client, db, apply = false, load = loadCommunitySchedule) {
  const communities = db.collection('lk_communities');
  const row = await communities.findOne(scope, { projection });
  if (!row) return { state: 'INACTIVE', inserted: 0 };
  const nowIso = new Date().toISOString();
  const schedule = await load({ nowIso });
  const planned = posts(row, schedule, new Date().toISOString());
  for (const raw of schedule) {
    const cancelled = raw.isCancelled === true || /^CANCELLED$|^CANCELED$/i.test(String(raw.status || '').trim());
    if (raw.source !== 'VIVA_PUBLIC_SCHEDULE' || !cancelled || !raw.id || typeof raw.id !== 'string'
      || raw.studio?.id !== studio || !pairs.has(raw.direction?.id + ':' + raw.type?.id)
      || !(Date.parse(raw.startsAt) > Date.now())) continue;
    for (const kind of ['TOURNAMENT', 'EVENT']) planned.push({ _id: 'community-policy:' +
      [id,kind,raw.id].map(encodeURIComponent).join(':'), cancel: true, exercise: raw.id });
  }
  if (planned.length > 200) throw Error('SCHEDULE_LIMIT');
  let inserted = 0;
  if (apply) for (const post of planned) {
    const session = client.startSession();
    try {
      const count = await session.withTransaction(async () => {
        const current = await communities.findOne({ ...scope, typeSettings: row.typeSettings,
          typeSettingsEffectiveAt: row.typeSettingsEffectiveAt }, { session, projection });
        if (!current || (!post.cancel && Date.parse(post.startAt) <= Date.now())) return 0;
        const feed = db.collection('lk_community_feed');
        const exercise = post.cancel ? post.exercise : post.details.exerciseId;
        const own = { _id: post._id, communityId: id, managedBy: 'community-policy-v1', policyRevision: 1,
          'details.exerciseId': exercise, 'details.stationId': studio, archived: false };
        const existing = await feed.findOne({ communityId: id, $or: [{ _id: post._id }, { relatedExerciseId: exercise },
          { relatedTournamentId: exercise }, { 'details.exerciseId': exercise }] },
        { session, projection: { _id: 1, archived: 1, managedBy: 1, sourceFingerprint: 1 } });
        if (existing && (existing.archived || existing._id !== post._id || existing.managedBy !== 'community-policy-v1')) return 0;
        if (post.cancel && !existing) return 0;
        if (existing && !post.cancel && existing.sourceFingerprint === post.sourceFingerprint) return 0;
        // Keep the claim, setOnInsert and outbox acknowledgement in one transaction.
        const bound = { collection(name) {
          if (!['lk_community_feed', 'lk_communities'].includes(name)) throw Error('INVALID_COLLECTION');
          const col = db.collection(name);
          return {
            findOne: query => col.findOne(query, { session }),
            updateOne: (query, update, options) => col.updateOne(name === 'lk_communities' ? { ...query, ...scope } : query,
              update, { ...options, session }),
          };
        } };
        const operation = existing ? { filter: { ...own, sourceFingerprint: existing.sourceFingerprint },
          update: { $set: post.cancel ? { archived: true, updatedAt: nowIso } : { body: post.body, title: post.title,
            details: post.details, startAt: post.startAt, sourceFingerprint: post.sourceFingerprint, updatedAt: nowIso } },
          options: { upsert: false } } : { filter: { _id: post._id }, update: { $setOnInsert: post }, options: { upsert: true } };
        const written = await publishCommunityPolicyIntent(bound, current, operation);
        return written.upsertedCount || 0;
      }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
      inserted += count;
    } finally { await session.endSession(); }
  }
  return { state: apply ? 'ACTIVE' : 'DRY_RUN', matched: planned.length, inserted };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { MongoClient } = await import('mongodb');
    if (!process.env.GAMES_MONGODB_DB || !process.env.GAMES_MONGODB_URI) throw Error('CONFIG');
    const client = new MongoClient(process.env.GAMES_MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
    try {
      console.log(JSON.stringify(await run(client, client.db(process.env.GAMES_MONGODB_DB),
        process.argv.length === 3 && process.argv[2] === '--apply')));
    } finally { await client.close(); }
  } catch { console.error('TRK_LETO_FEED_FAILED'); process.exitCode = 1; }
}
