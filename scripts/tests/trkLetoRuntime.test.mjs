import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadCommunitySchedule } from '../lib/communitySchedule.mjs';
import { id, posts, run } from '../trk_leto_feed.mjs';
import { prepareSelector } from '../prepare_trk_leto_launcher.mjs';

const now = '2030-01-02T03:04:05Z';
const community = { id, communityType: 'CORPORATE', typeSettingsRevision: 1, archived: false,
  typeSettings: { directionIds: ['7608','7609','7610'], categories: [], exerciseTypeIds: [] }, typeSettingsEffectiveAt: '2026-12-16T08:00:00Z' };
const event = { id: 'exercise', kind: 'EVENT', source: 'VIVA_PUBLIC_SCHEDULE', startsAt: '2031-02-01T10:00:00Z',
  studio: { id: '1ea77cbf-bc36-49a1-96d6-f35c216a409b' }, type: { id: 2349 }, direction: { id: 7608 } };
test('Feed refuses other revisions, other audiences, cancellations, history and mismatched pairs', () => {
  for (const diff of [{ id: 'foreign' }, { communityType: 'STATION' }, { typeSettingsRevision: 2 },
    { typeSettings: { ...community.typeSettings, categories: ['tournament'] } }]) {
    assert.throws(() => posts({ ...community, ...diff }, [event], now));
  }
  for (const diff of [{ direction: { id: 6975 } }, { type: { id: 839 } }, { stationId: 'foreign' },
    { isCancelled: true }, { startsAt: now }, { startsAt: '2020-12-16T00:00:00Z' }, { source: 'local' }]) {
    assert.deepEqual(posts(community, [{ ...event, ...diff }], now), []);
  }
  for (const directionId of [7608,7609,7610]) {
    const raw = { ...event, direction: { id: directionId }, participants: [{ id: 'private-test-member' }] };
    const plan = posts(community, [raw,raw], now);
    assert.equal(plan.length, 1);
    assert.equal(plan[0].communityId, id);
    assert(!JSON.stringify(plan).includes('private-test-member'));
  }
});
test('Inactive and dry runs never write. Transaction retains one post and never edits membership', async () => {
  const calls = [], session = { withTransaction: fn => fn(), endSession: () => {} };
  const client = { startSession: () => session };
  let saved = null, row = null;
  const db = { collection: name => ({
    findOne: query => {
      if (name === 'lk_community_feed') return saved;
      assert.equal(query._id, id); assert.equal(query.visibility, 'CLOSED'); assert.equal(query.joinRule, 'INVITE_ONLY');
      return row;
    },
    updateOne: (q, u, opts) => {
      assert.equal(opts.session, session);
      calls.push(name);
      if (name === 'lk_community_feed') {
        if (u.$set) {
          assert.equal(q.communityId,id); assert.equal(q._id,saved._id);
          assert.equal(opts.upsert,false); Object.assign(saved,u.$set); return { acknowledged:true, modifiedCount:1 };
        }
        assert.equal(u.$setOnInsert.communityId, id); assert.equal(opts.upsert, true);
        saved = u.$setOnInsert; return { acknowledged: true, upsertedCount: 1 };
      }
      assert.equal(q._id, id); assert.equal(q.typeSettingsRevision, 1);
      assert.deepEqual(Object.keys(u.$push || u.$pull), ['communityPolicyOutbox']);
      return { matchedCount: 1, acknowledged: true };
    },
  }) };
  const startsAt = new Date(Date.now()+3600000).toISOString();
  const load = async () => [{ ...event, startsAt }];
  assert.equal((await run(client,db,true,load)).state,'INACTIVE');
  row = community;
  assert.equal((await run(client,db,false,load)).inserted,0);
  assert.equal(calls.length,0);
  assert.equal((await run(client,db,true,load)).inserted,1);
  assert.equal((await run(client,db,true,load)).inserted,0);
  assert.deepEqual(calls,['lk_communities','lk_community_feed','lk_communities']);
  await run(client,db,true,async () => [{ ...event, startsAt, title: 'Updated' }]);
  assert.equal(saved.title,'Updated');
  await run(client,db,true,async () => [{ ...event, startsAt, status:'CANCELLED' }]);
  assert.equal(saved.archived,true);
  saved.archived = false;
  await run(client,db,true,async () => [{ ...event, startsAt, isCancelled:true }]);
  assert.equal(saved.archived,true);
  await run(client,db,true,load);
  assert.equal(saved.archived,true);
  saved = { _id:'manual' };
  await run(client,db,true,load);
  assert.deepEqual(saved,{ _id:'manual' });
});
test('Launcher refuses other selectors and changed inputs', () => {
  assert.throws(() => prepareSelector('foreign','before','after'));
  const root = process.env.TRK_LETO_REHEARSAL;
  if (!root) return;
  const [selector, before, candidate] = ['v3/selector.before','pre-final/input/source.flow.json','closed-v3/candidate.json']
    .map(file => fs.readFileSync(root + '/' + file));
  const result = prepareSelector(selector,before,candidate);
  assert.equal(result,fs.readFileSync(root+'/v3/selector.next','utf8'));
  assert.throws(() => prepareSelector(selector, candidate, before));
  assert.throws(() => prepareSelector(selector, before, Buffer.concat([candidate,Buffer.from(' ')])));
});

test('Public feed recognizes cancellation with one L', async () => {
  const rows = await loadCommunitySchedule({ nowIso: now, horizonDays: 1,
    fetchImpl: async () => ({ ok: true, json: async () => [{ ...event, isCanceled: true }] }) });
  assert.equal(rows[0].isCancelled, true);
});
