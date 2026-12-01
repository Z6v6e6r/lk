import assert from 'node:assert/strict';
import test from 'node:test';
import { stationPublishedEnrollmentBlock, bindStationPublishedEnrollment } from '../lib/stationPublishedEnrollment.mjs';

const playerId = 'fixture-player';
const legacy = { _id: 'fixture-community', id: 'station-1', communityType: 'STATION', members: [] };
const buildLegacyMutation = {
  filter: { id: legacy.id, archived: { $ne: true }, bannedMembers: { $not: { $elemMatch: { id: playerId } } } },
  update: [{ $set: { members: { $concatArrays: ['$members', { $literal: [{ id: playerId }] }] } } }],
};
const v1 = { ...legacy, stationMembershipLifetime: { version: 1, revision: 2, players: [] } };
const streamId = '123e4567-e89b-42d3-a456-426614174000';
const v2 = {
  ...legacy,
  stationMembershipLifetime: { version: 2, streamId, revision: 5, players: [] },
  communityMessageOutbox: { version: 2, streamId, revision: 5, acceptedSequence: 4, publishedSequence: 3, intents: [] },
};

test('legacy published enrollment retains existing ban and identity predicates and does not adopt the station', () => {
  const mutation = bindStationPublishedEnrollment(legacy, playerId, buildLegacyMutation);
  assert.deepEqual(mutation.filter, { $and: [buildLegacyMutation.filter,
    { _id: legacy._id, $expr: { $eq: ['$$ROOT', { $literal: legacy }] } }] });
  assert.equal(mutation.update, buildLegacyMutation.update);
});

test('published enrollment updates adopted lifetime and assigns the published stream baseline', () => {
  const v1Mutation = bindStationPublishedEnrollment(v1, playerId, buildLegacyMutation);
  assert.deepEqual(v1Mutation.update[1].$set.stationMembershipLifetime.$literal, {
    version: 1, revision: 3, players: [{ playerId, epoch: 1, state: 'ACTIVE' }],
  });
  const v2Mutation = bindStationPublishedEnrollment(v2, playerId, buildLegacyMutation);
  assert.deepEqual(v2Mutation.update[1].$set.stationMembershipLifetime.$literal, {
    version: 2, revision: 6, streamId, players: [{ playerId, epoch: 1, state: 'ACTIVE',
      readPosition: { streamId, baselineSequence: 3, readThroughSequence: 3 } }],
  });
  assert.equal(v2Mutation.filter.$and[1].$expr.$eq[1].$literal.communityMessageOutbox, v2.communityMessageOutbox);
});

test('historical enrollment cannot reopen a previous membership or a managed community', () => {
  for (const state of ['LEFT','REMOVED','BANNED','ACTIVE']) {
    const community = { ...v1, stationMembershipLifetime: { ...v1.stationMembershipLifetime, players: [{ playerId, epoch: 2, state }] } };
    assert.equal(stationPublishedEnrollmentBlock(community, playerId), 'STATION_MEMBERSHIP_ADMISSION_REQUIRED');
    assert.throws(() => bindStationPublishedEnrollment(community, playerId, buildLegacyMutation), /STATION_MEMBERSHIP_ADMISSION_REQUIRED/);
  }
  assert.equal(stationPublishedEnrollmentBlock({ ...v1, communityType: 'CORPORATE' }, playerId), 'STATION_MEMBERSHIP_MANAGED');
  assert.equal(stationPublishedEnrollmentBlock(legacy, playerId, { lifetimeEnabled:true }), 'STATION_MEMBERSHIP_ADMISSION_REQUIRED');
  assert.equal(stationPublishedEnrollmentBlock({ ...v1, stationMembershipLifetime: null }, playerId), 'STATION_MEMBERSHIP_STATE_INVALID');
  assert.equal(stationPublishedEnrollmentBlock({ ...legacy, communityMessageOutbox: [] }, playerId), 'STATION_MEMBERSHIP_STATE_INVALID');
});
